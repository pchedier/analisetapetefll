import { BIOGLOW_OFFICIAL_MISSIONS } from '../data/bioglowMissions';
import { applyRulebookConsistencyChecks, DEFAULT_MAT_DOCK_CONFIG } from '../data/bioglowRulebook';
import type {
  AnalysisReportTotals,
  MatDockConfig,
  MissionStatus,
} from '../types/fll';
import { normalizeConfidencePercent, normalizeMissionCode, parseScoreNumber } from './aiFailoverPlan';

export interface StageAMissionObservation {
  missionCode: string;
  status?: string;
  visualState?: string;
  estimatedScore?: number;
  confidence?: number;
  evidenceDescription?: string;
  conditionsMet?: string[];
  conditionsNotMet?: string[];
  uncertainties?: string[];
  referenceUsed?: string;
  improvementSuggestion?: string;
  timestampEstimate?: string;
  needsVerification?: boolean;
  verificationQuestion?: string;
  ruleReference?: string;
}

export interface StageBScoredMission {
  missionCode: string;
  status: MissionStatus;
  estimatedScore: number;
  maxScore: number;
  confidence: number;
  evidenceDescription: string;
  conditionsMet: string[];
  conditionsNotMet: string[];
  uncertainties: string[];
  criteriaApplied: string[];
  scoreJustification: string;
  referenceUsed: string;
  improvementSuggestion?: string;
  scoreConflictResolved: boolean;
  timestampEstimate?: string;
  needsVerification: boolean;
  verificationQuestion?: string;
  ruleReference?: string;
}

export interface ScoringEngineContext {
  allowedMissions?: Array<{ code: string; maxScore: number; validScores?: number[]; name?: string }>;
  dockConfig?: MatDockConfig;
  captureMode?: 'full_round' | 'execution';
  hasGabarito?: boolean;
  gabaritoIndexLabelsByCode?: Record<string, string[]>;
  rulebookSourceLabel?: string;
}

const DEFAULT_META_BY_CODE = new Map(
  BIOGLOW_OFFICIAL_MISSIONS.map((m) => [
    m.code.toUpperCase(),
    { code: m.code.toUpperCase(), maxScore: m.maxScore, validScores: m.validScores, name: m.name },
  ])
);

function normalizeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((x) => String(x || '').trim()).filter(Boolean);
}

function stripAccents(str: string): string {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function isNegatedClause(text: string): boolean {
  const n = stripAccents(text);
  return (
    /\bnao\b/.test(n) ||
    /\bnem\b/.test(n) ||
    /\bnenhum(?:a)?\b/.test(n) ||
    /\bsem\s+(?:tocar|mover|acionar|soltar|abrir|levantar|erguer|baixar|estender|remover|inserir|encaixar|inverter|pontuar)\b/.test(
      n
    ) ||
    /\bainda\s+(?:no|na|em|pres[oa]|fechad|abaixad|erguid|inicial)\b/.test(n) ||
    /\bpermanec(?:eu|e)\s+(?:no|na|pres|fechad|abaixad|inicial|intact)/.test(n) ||
    /\bfalhou\b/.test(n)
  );
}

function hasPositiveMatch(lines: string[], regex: RegExp): boolean {
  return lines.some((line) => regex.test(stripAccents(line)) && !isNegatedClause(line));
}

function hasAnyClause(lines: string[], regex: RegExp): boolean {
  return lines.some((line) => regex.test(stripAccents(line)));
}

function extractSeedCount(lines: string[]): number {
  let maxFound = 0;
  for (const line of lines) {
    const n = stripAccents(line);
    if (isNegatedClause(line) && !n.includes('nao toc')) continue;
    const digitMatches = n.match(/\b([1-3])\s*(?:semente|vagem|fragmento|peca)/g);
    if (digitMatches) {
      for (const m of digitMatches) {
        const d = Number(m.match(/[1-3]/)?.[0] || 0);
        if (d > maxFound) maxFound = d;
      }
    }
    if (/\btres\s+(?:semente|vagem|fragmento)|todas\s+as\s+(?:3|tres)\s+(?:semente|vagem|fragmento)|\b3\/3\b/.test(n)) {
      maxFound = Math.max(maxFound, 3);
    } else if (/\bduas\s+(?:semente|vagem|fragmento)|\b2\/3\b/.test(n)) {
      maxFound = Math.max(maxFound, 2);
    } else if (/\buma\s+(?:semente|vagem|fragmento)|\b1\/3\b/.test(n)) {
      maxFound = Math.max(maxFound, 1);
    }
  }
  return Math.min(3, maxFound);
}

function clampToValidScores(rawScore: number, maxScore: number, validScores?: number[]): number {
  const clamped = Math.max(0, Math.min(maxScore || 40, Math.round(rawScore)));
  if (Array.isArray(validScores) && validScores.length > 0 && !validScores.includes(clamped)) {
    return validScores.reduce((prev, curr) =>
      Math.abs(curr - clamped) < Math.abs(prev - clamped) ? curr : prev
    );
  }
  return clamped;
}

/**
 * Deterministic Stage B evaluation:
 * Computes official BIOGLOW score from structured conditions observed in Stage A,
 * resolves conflicts where Stage A reported 0 pts despite positive visual conditions,
 * and flags genuine uncertainties as `inconclusive` instead of silently awarding 0.
 */
export function evaluateMissionStageB(
  rawObs: StageAMissionObservation,
  ctx: ScoringEngineContext = {}
): StageBScoredMission {
  const code = normalizeMissionCode(rawObs.missionCode);
  const metaMap = new Map(
    (ctx.allowedMissions && ctx.allowedMissions.length > 0
      ? ctx.allowedMissions
      : Array.from(DEFAULT_META_BY_CODE.values())
    ).map((m) => [m.code.toUpperCase(), m])
  );
  const meta = metaMap.get(code) || DEFAULT_META_BY_CODE.get(code) || {
    code,
    maxScore: 30,
    validScores: [0, 10, 20, 30],
    name: code,
  };

  const dockConfig = ctx.dockConfig || DEFAULT_MAT_DOCK_CONFIG;
  const captureMode = ctx.captureMode || 'full_round';
  const evidenceDescription =
    String(rawObs.evidenceDescription || '').trim() || 'Estado identificado na análise visual.';

  const conditionsMet = normalizeStringList(rawObs.conditionsMet);
  const conditionsNotMet = normalizeStringList(rawObs.conditionsNotMet);
  const uncertainties = normalizeStringList(rawObs.uncertainties);

  const positiveLines = [
    ...conditionsMet,
    // Also split evidence sentences carefully when Stage A didn't populate conditionsMet
    ...evidenceDescription
      .split(/[.;|]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  ];

  const negativeLines = [...conditionsNotMet];
  const rawAiScore = parseScoreNumber(rawObs.estimatedScore);
  const clampedAiScore = clampToValidScores(rawAiScore, meta.maxScore, meta.validScores);
  const rawStatus = stripAccents(rawObs.visualState || rawObs.status || '');

  let deterministicScore: number | null = null;
  const criteriaApplied: string[] = [];
  let constraintZeroReason = '';

  // ==================== OFFICIAL BIOGLOW MISSION RULES ====================
  if (code === 'M01') {
    const droneOffMat =
      hasPositiveMatch(
        positiveLines,
        /drone.*(?:levant|fora|nao toc|suspend|elev|ergu|retir)|(?:levant|elev|retir).*drone|drone\s+off/
      ) || positiveLines.some((l) => /drone.*nao\s+esta\s+(?:mais\s+)?tocando\s+o\s+tapete/.test(stripAccents(l)));
    const lidarFlipped = hasPositiveMatch(
      positiveLines,
      /lidar.*(?:invert|virad|marcador|vermelh|area)|marcador\s+vermelho.*area/
    );
    if (droneOffMat) {
      deterministicScore = 20;
      criteriaApplied.push('Drone levantado sem tocar o tapete (+20 pts)');
      if (lidarFlipped) {
        deterministicScore = 30;
        criteriaApplied.push('Bônus: Mapa LiDAR invertido com marcador vermelho na área (+10 pts)');
      }
    } else if (conditionsMet.length > 0 && lidarFlipped && clampedAiScore === 0) {
      constraintZeroReason = 'Bônus LiDAR (+10) exige primeiro que o drone não esteja tocando o tapete.';
    }
  } else if (code === 'M02') {
    const seedsDetached = extractSeedCount(positiveLines);
    const hasSeedVerb = hasPositiveMatch(
      positiveLines,
      /(?:semente|vagem).*(?:solt|cai|nao toc|fora|desprend|explod)|(?:solt|derrub|desprend).*(?:semente|vagem)/
    );
    if (seedsDetached > 0) {
      deterministicScore = Math.min(30, seedsDetached * 10);
      criteriaApplied.push(`${seedsDetached} semente(s) sem tocar o pendúnculo (${deterministicScore} pts)`);
    } else if (hasSeedVerb && clampedAiScore > 0) {
      deterministicScore = clampToValidScores(clampedAiScore, 30, [0, 10, 20, 30]);
      criteriaApplied.push(`Semente(s) solta(s) do pendúnculo (${deterministicScore} pts)`);
    }
  } else if (code === 'M03') {
    const flagDown = hasPositiveMatch(
      positiveLines,
      /bandeira.*(?:baix|abaix|caid|recolh|desc)|(?:baix|abaix).*bandeira/
    );
    const rockReturned = hasPositiveMatch(
      positiveLines,
      /(?:pedra|rocha).*(?:devolvid|retorn|posic(?:ao)?\s+inicial|fechad|voltou)/
    );
    if (flagDown) {
      deterministicScore = rockReturned ? 30 : 20;
      criteriaApplied.push('Bandeira da pesquisa baixada (+20 pts)');
      if (rockReturned) criteriaApplied.push('Bônus: pedra devolvida à posição inicial (+10 pts)');
    }
  } else if (code === 'M04') {
    const cricketOut =
      hasAnyClause(
        [...negativeLines, evidenceDescription],
        /grilo.*(?:caiu|fora|saiu|derrub|nao esta no habitat)|saiu\s+do\s+habitat/
      ) && !hasPositiveMatch(positiveLines, /grilo.*(?:no\s+habitat|posicao\s+inicial|no\s+topo)/);

    if (cricketOut) {
      deterministicScore = 0;
      constraintZeroReason = 'Regra M04: se o grilo-esperança sair do habitat ao final da partida, a pontuação é 0 pts.';
      criteriaApplied.push('Penalidade/restrição: grilo fora do habitat (0 pts)');
    } else {
      const leafCountDirect = extractSeedCount(
        positiveLines.filter((l) => stripAccents(l).includes('folha'))
      );
      const twoLeaves =
        leafCountDirect >= 2 ||
        hasPositiveMatch(positiveLines, /(?:2|duas|ambas)\s+folha|segunda\s+folha.*(?:remov|fora)/);
      const oneLeaf =
        leafCountDirect >= 1 ||
        hasPositiveMatch(positiveLines, /(?:1|uma)\s+folha.*(?:remov|fora|nao toc)|folha.*(?:removida|fora do ninho)/);
      const cricketInPlace = !hasAnyClause(negativeLines, /grilo.*fora/);

      if (twoLeaves && cricketInPlace) {
        deterministicScore = 30;
        criteriaApplied.push('2 folhas removidas sem tocar o ninho com grilo na posição (+30 pts)');
      } else if (oneLeaf) {
        deterministicScore = 10;
        criteriaApplied.push('1 folha removida sem tocar o ninho (+10 pts)');
      }
    }
  } else if (code === 'M05') {
    const fullExt = hasPositiveMatch(
      positiveLines,
      /raiz.*(?:completamente|totalmente|todo|100%).*estend|(?:completamente|totalmente).*estend.*raiz/
    );
    const partialExt = hasPositiveMatch(
      positiveLines,
      /raiz.*(?:parcial|meio|empurr|estend)|estend.*raiz/
    );
    if (fullExt) {
      deterministicScore = 20;
      criteriaApplied.push('Raiz completamente estendida (+20 pts)');
    } else if (partialExt) {
      deterministicScore = 10;
      criteriaApplied.push('Raiz parcialmente estendida (+10 pts)');
    }
  } else if (code === 'M06') {
    const antTouching = hasPositiveMatch(
      positiveLines,
      /formiga.*(?:toc|sobre|encost).*ninho|formiga\s+no\s+ninho/
    );
    const antNotTouching =
      hasAnyClause(
        negativeLines,
        /formiga.*(?:nao\s+(?:esta\s+)?(?:mais\s+)?toc|fora|longe)|sem\s+formiga\s+tocando/
      ) ||
      hasAnyClause(
        [evidenceDescription],
        /formiga\s+(?:longe|fora\s+do\s+ninho|nao\s+(?:esta\s+)?(?:mais\s+)?toc)/
      );
    const fragCount = extractSeedCount(
      positiveLines.filter((l) => /fragmento|folha|peca/.test(stripAccents(l)))
    );
    if (antNotTouching) {
      deterministicScore = 0;
      constraintZeroReason = 'Regra M06: os fragmentos só pontuam se a formiga estiver tocando o ninho.';
      criteriaApplied.push('Pré-requisito não cumprido: formiga fora do ninho (0 pts)');
    } else if (fragCount > 0 && (antTouching || positiveLines.some((l) => /formiga/.test(stripAccents(l)) && !isNegatedClause(l)))) {
      deterministicScore = Math.min(30, fragCount * 10);
      criteriaApplied.push(`Formiga tocando o ninho + ${fragCount} fragmento(s) dentro do ninho (${deterministicScore} pts)`);
    } else if (antTouching && fragCount === 0 && clampedAiScore > 0) {
      deterministicScore = clampToValidScores(clampedAiScore, 30, [0, 10, 20, 30]);
      criteriaApplied.push(`Formiga + fragmentos no ninho (${deterministicScore} pts)`);
    }
  } else if (code === 'M07') {
    const myceliumExtended = hasPositiveMatch(
      positiveLines,
      /micelio.*(?:completamente|totalmente|estend|abert)|(?:estend|empurr).*micelio/
    );
    const opponentConnected = hasPositiveMatch(
      positiveLines,
      /(?:adversar|outra\s+mesa|duas\s+mesas|raiz.*conex)/
    );
    if (myceliumExtended) {
      deterministicScore = opponentConnected ? 30 : 20;
      criteriaApplied.push('Micélio completamente estendido (+20 pts)');
      if (opponentConnected) criteriaApplied.push('Conexão com mesa adversária (+10 pts)');
    }
  } else if (code === 'M08') {
    const vineDown =
      hasPositiveMatch(
        positiveLines,
        /trepadeira.*(?:desenrol|tocando\s+o\s+tapete|toc.*tapete|abaix|solt|no\s+tapete)/
      ) || positiveLines.some((l) => /emaranhado.*(?:concluid|pontu|tapete)/.test(stripAccents(l)) && !isNegatedClause(l));
    if (vineDown) {
      deterministicScore = 30;
      criteriaApplied.push('Trepadeira desenrolada e tocando o tapete (+30 pts)');
    }
  } else if (code === 'M09') {
    let m09 = 0;
    if (hasPositiveMatch(positiveLines, /plataforma.*(?:elev|levant|ergu|sub)/)) {
      m09 += 10;
      criteriaApplied.push('Plataforma de pesquisa elevada (+10 pts)');
    }
    if (hasPositiveMatch(positiveLines, /(?:armadilha|camera).*(?:instal|encaix|posic|coloc)/)) {
      m09 += 10;
      criteriaApplied.push('Armadilha fotográfica instalada (+10 pts)');
    }
    if (
      hasPositiveMatch(
        positiveLines,
        /semente.*(?:nao\s+esta\s+(?:mais\s+)?tocando|fora\s+da\s+arvore|solta|caid|retir)/
      )
    ) {
      m09 += 10;
      criteriaApplied.push('Semente não está mais tocando a árvore (+10 pts)');
    }
    if (m09 > 0) deterministicScore = m09;
  } else if (code === 'M10') {
    const spiderOk = hasPositiveMatch(positiveLines, /aranha.*(?:inicial|intact|posic|no\s+lugar)/);
    const snailOk = hasPositiveMatch(positiveLines, /caramujo.*(?:inicial|intact|posic|no\s+lugar)/);
    if (spiderOk || snailOk) {
      const m10 = (spiderOk ? 10 : 0) + (snailOk ? 10 : 0);
      if (m10 > 0) {
        deterministicScore = m10;
        if (spiderOk) criteriaApplied.push('Habitat da aranha na posição inicial (+10 pts)');
        if (snailOk) criteriaApplied.push('Habitat do caramujo na posição inicial (+10 pts)');
      }
    }
  } else if (code === 'M11') {
    const coverDown = hasPositiveMatch(
      positiveLines,
      /(?:cobertura|tampa).*(?:abaix|desc|tocando\s+o\s+tapete|abert.*tapete)/
    );
    if (coverDown) {
      deterministicScore = 20;
      criteriaApplied.push('Cobertura da raiz abaixada tocando o tapete (+20 pts)');
    }
  } else if (code === 'M12') {
    let m12 = 0;
    if (
      hasPositiveMatch(
        positiveLines,
        /bengala.*(?:erguid|levant|vertical|toc.*arvore)|(?:ergu|levant).*bengala/
      )
    ) {
      m12 += 20;
      criteriaApplied.push('Bengala totalmente erguida tocando a árvore (+20 pts)');
    }
    if (hasPositiveMatch(positiveLines, /(?:tirante|suporte).*(?:volta\s+do\s+poste|poste|encaix)/)) {
      m12 += 10;
      criteriaApplied.push('Suporte do tirante em volta do poste (+10 pts)');
    }
    if (m12 > 0) deterministicScore = m12;
  } else if (code === 'M13') {
    const treesRaised = hasPositiveMatch(
      positiveLines,
      /(?:especie-chave|especie\s+chave|arvore(?:s)?\s+joven(?:s)?).*(?:icada|elevad|levant|sub|plataforma)/
    );
    if (treesRaised) {
      deterministicScore = 30;
      criteriaApplied.push('Espécie-chave na plataforma e árvores jovens içadas (+30 pts)');
    }
  } else if (code === 'M14') {
    const seedCount = extractSeedCount(positiveLines);
    const insideStation = hasPositiveMatch(
      positiveLines,
      /semente.*(?:estacao|replant|caixa|grade|dentro)|estacao.*semente/
    );
    const touchingMat = hasPositiveMatch(positiveLines, /(?:tocando\s+o\s+tapete|toc.*tapete)/);
    if (seedCount > 0 && insideStation) {
      const perSeed = touchingMat ? 10 : 5;
      deterministicScore = Math.min(30, seedCount * perSeed);
      criteriaApplied.push(
        `${seedCount} semente(s) na estação (${perSeed} pts cada${touchingMat ? ' com bônus de toque no tapete' : ''})`
      );
    }
  } else if (code === 'M15') {
    let m15 = 0;
    const roofUp = hasPositiveMatch(positiveLines, /cobertura.*(?:elev|levant|sub)/);
    const skylightOn = hasPositiveMatch(positiveLines, /claraboia.*(?:instal|encaix|posic|no\s+topo)/);
    const hatchOpen = hasPositiveMatch(positiveLines, /escotilha.*(?:abert|abaix|toc.*tapete)/);
    if (roofUp) {
      m15 += 10;
      criteriaApplied.push('Cobertura elevada (+10 pts)');
    }
    if (skylightOn) {
      m15 += 10;
      criteriaApplied.push('Claraboia instalada (+10 pts)');
    }
    if (hatchOpen) {
      m15 += 10;
      criteriaApplied.push('Escotilha de compostagem aberta tocando o tapete (+10 pts)');
    }
    if (m15 > 0) {
      const dockBonus =
        (dockConfig.m15 === 'mina' && roofUp) ||
        (dockConfig.m15 === 'cidade' && skylightOn) ||
        (dockConfig.m15 === 'fazenda' && hatchOpen) ||
        hasPositiveMatch(positiveLines, /bonus\s+ambiental/);
      if (dockBonus) {
        m15 += 10;
        criteriaApplied.push(
          `Bônus Ambiental da base ${dockConfig.m15 === 'auto' ? 'identificada' : dockConfig.m15.toUpperCase()} (+10 pts)`
        );
      }
      deterministicScore = Math.min(40, m15);
    }
  }

  // Decide final reconciled score (Stage B overrides 0 pts conflict if visual conditions prove completion!)
  let resolvedScore = clampedAiScore;
  let scoreConflictResolved = false;

  if (constraintZeroReason) {
    if (clampedAiScore > 0) scoreConflictResolved = true;
    resolvedScore = 0;
  } else if (deterministicScore !== null && deterministicScore > 0 && clampedAiScore === 0) {
    resolvedScore = deterministicScore;
    scoreConflictResolved = true;
  } else if (deterministicScore !== null && conditionsMet.length > 0 && deterministicScore !== clampedAiScore) {
    // When AI itemized conditions explicitly, trust the rulebook arithmetic over guesswork
    resolvedScore = deterministicScore;
    scoreConflictResolved = clampedAiScore === 0 || Math.abs(deterministicScore - clampedAiScore) >= 10;
  }

  resolvedScore = clampToValidScores(resolvedScore, meta.maxScore, meta.validScores);

  // Run rulebook sanity checks (e.g. M07 solo cap, M10 in execution mode, M15 dock check)
  const checked = applyRulebookConsistencyChecks(
    {
      missionCode: code,
      estimatedScore: resolvedScore,
      evidenceDescription,
      needsVerification: Boolean(rawObs.needsVerification) || uncertainties.length > 0,
      verificationQuestion: rawObs.verificationQuestion,
      ruleReference: rawObs.ruleReference,
    },
    dockConfig,
    captureMode
  );

  if (checked.estimatedScore !== resolvedScore) {
    scoreConflictResolved = true;
  }
  resolvedScore = clampToValidScores(checked.estimatedScore, meta.maxScore, meta.validScores);

  let needsVerification = Boolean(
    checked.needsVerification ||
      uncertainties.length > 0 ||
      (code === 'M07' && clampedAiScore === 30 && resolvedScore === 20)
  );
  if (code === 'M07' && clampedAiScore === 30 && resolvedScore === 20 && !checked.verificationQuestion) {
    checked.verificationQuestion =
      'M07 ajustada de 30 para 20 pts (bônus de +10 exige conexão com a mesa adversária). Confirmar pelo vídeo.';
  }
  if (scoreConflictResolved && !checked.verificationQuestion) {
    checked.verificationQuestion =
      'Motor BIOGLOW recalculou a pontuação automaticamente pelas condições visuais relatadas. Confirme pelo vídeo.';
  }

  // Status resolution including 'inconclusive' (never force ambiguous/occluded cases silently to 'failed')
  let finalStatus: MissionStatus = 'failed';
  const hasUncertaintySignal =
    rawStatus.includes('inconclusiv') ||
    uncertainties.length > 0 ||
    (needsVerification && resolvedScore === 0);

  if (resolvedScore >= meta.maxScore && meta.maxScore > 0) {
    finalStatus = 'completed';
  } else if (resolvedScore > 0) {
    finalStatus = 'partial';
  } else if (rawStatus === 'not_attempted' || rawStatus === 'not_completed_untouched') {
    finalStatus = 'not_attempted';
  } else if (hasUncertaintySignal && !constraintZeroReason) {
    finalStatus = 'inconclusive';
    needsVerification = true;
  } else {
    finalStatus = 'failed';
  }

  if (criteriaApplied.length === 0) {
    if (resolvedScore > 0) {
      criteriaApplied.push(`Critério visual BIOGLOW ${code}: ${resolvedScore}/${meta.maxScore} pts`);
    } else if (finalStatus === 'inconclusive') {
      criteriaApplied.push(`Análise inconclusiva — verificação manual necessária`);
    } else {
      criteriaApplied.push(`Nenhum critério pontuável atingido (0/${meta.maxScore} pts)`);
    }
  }

  const gabaritoLabels = ctx.gabaritoIndexLabelsByCode?.[code];
  const referenceUsed =
    String(rawObs.referenceUsed || '').trim() ||
    (gabaritoLabels && gabaritoLabels.length > 0
      ? `Gabarito (${gabaritoLabels[0]}) + Livro BIOGLOW`
      : ctx.rulebookSourceLabel || 'Livro Oficial BIOGLOW');

  const justificationParts: string[] = [];
  if (scoreConflictResolved) {
    justificationParts.push(
      constraintZeroReason ||
        `Conflito corrigido pelo Motor BIOGLOW: relato indicava condições cumpridas, pontuação ajustada de ${clampedAiScore} para ${resolvedScore} pts.`
    );
  } else if (finalStatus === 'inconclusive') {
    justificationParts.push(
      uncertainties[0] ||
        checked.verificationQuestion ||
        'Evidência visual parcial/obstruída na câmera — marcada como inconclusiva em vez de zerar.'
    );
  } else {
    justificationParts.push(criteriaApplied.join(' + '));
  }

  const confidence = normalizeConfidencePercent(rawObs.confidence, ctx.hasGabarito ? 78 : 62);

  return {
    missionCode: code,
    status: finalStatus,
    estimatedScore: resolvedScore,
    maxScore: meta.maxScore,
    confidence,
    evidenceDescription,
    conditionsMet,
    conditionsNotMet,
    uncertainties,
    criteriaApplied,
    scoreJustification: justificationParts.join(' '),
    referenceUsed,
    improvementSuggestion: rawObs.improvementSuggestion ? String(rawObs.improvementSuggestion).trim() : undefined,
    scoreConflictResolved,
    timestampEstimate: rawObs.timestampEstimate ? String(rawObs.timestampEstimate) : undefined,
    needsVerification,
    verificationQuestion: checked.verificationQuestion,
    ruleReference: checked.ruleReference || `${code} — ${meta.name || 'BIOGLOW'}`,
  };
}

export function computeReportTotals(missions: StageBScoredMission[]): AnalysisReportTotals {
  let totalScore = 0;
  let completedCount = 0;
  let partialCount = 0;
  let failedCount = 0;
  let inconclusiveCount = 0;
  let conflictsResolvedCount = 0;

  for (const m of missions) {
    totalScore += Number(m.estimatedScore) || 0;
    if (m.status === 'completed') completedCount++;
    else if (m.status === 'partial') partialCount++;
    else if (m.status === 'inconclusive') inconclusiveCount++;
    else if (m.status === 'failed') failedCount++;
    if (m.scoreConflictResolved) conflictsResolvedCount++;
  }

  return {
    totalScore,
    completedCount,
    partialCount,
    failedCount,
    inconclusiveCount,
    conflictsResolvedCount,
  };
}
