import { BIOGLOW_OFFICIAL_MISSIONS } from '../data/bioglowMissions';
import {
  applyRulebookConsistencyChecks,
  DEFAULT_BIOGLOW_RULEBOOK,
  DEFAULT_MAT_DOCK_CONFIG,
} from '../data/bioglowRulebook';
import type {
  AnalysisReportTotals,
  GabaritoComparisonStatus,
  MatDockConfig,
  MissionStatus,
  MissionVisibility,
} from '../types/fll';
import { normalizeConfidencePercent, normalizeMissionCode, parseScoreNumber } from './aiFailoverPlan';

export interface StageAMissionObservation {
  missionCode: string;
  status?: string;
  visualState?: string;
  visibility?: MissionVisibility | string;
  matRegion?: string;
  boundingBox?: number[];
  frameIndex?: number;
  evidenceSnapshotBase64?: string;
  estimatedScore?: number;
  confidence?: number;
  evidenceDescription?: string;
  conditionsMet?: string[];
  conditionsNotMet?: string[];
  uncertainties?: string[];
  referenceUsed?: string;
  gabaritoComparisonNotes?: string;
  gabaritoComparisonStatus?: GabaritoComparisonStatus | string;
  equipmentTouching?: boolean;
  improvementSuggestion?: string;
  timestampEstimate?: string;
  needsVerification?: boolean;
  verificationQuestion?: string;
  ruleReference?: string;
}

export interface StageBScoredMission {
  missionCode: string;
  status: MissionStatus;
  visibility: MissionVisibility;
  matRegion?: string;
  boundingBox?: [number, number, number, number];
  frameIndex?: number;
  evidenceSnapshotBase64?: string;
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
  gabaritoComparisonNotes?: string;
  gabaritoComparisonStatus?: GabaritoComparisonStatus;
  equipmentTouching?: boolean;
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
  BIOGLOW_OFFICIAL_MISSIONS.map((m) => {
    const upper = m.code.toUpperCase();
    return [
      upper,
      {
        code: upper,
        maxScore: m.maxScore,
        validScores: m.validScores,
        name: m.name,
        hasEquipmentConstraint: Boolean(DEFAULT_BIOGLOW_RULEBOOK.missions[upper]?.hasEquipmentConstraint),
      },
    ];
  })
);

const EQUIPMENT_CONSTRAINT_CODES = new Set(
  Object.values(DEFAULT_BIOGLOW_RULEBOOK.missions)
    .filter((m) => m.hasEquipmentConstraint)
    .map((m) => m.code.toUpperCase())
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

function normalizeBoundingBox(raw: unknown): [number, number, number, number] | undefined {
  if (!Array.isArray(raw) || raw.length !== 4) return undefined;
  const nums = raw.map((n) => Number(n));
  if (nums.some((n) => !Number.isFinite(n))) return undefined;
  const ymin = Math.max(0, Math.min(999, Math.round(nums[0])));
  const xmin = Math.max(0, Math.min(999, Math.round(nums[1])));
  const ymax = Math.max(ymin + 1, Math.min(1000, Math.round(nums[2])));
  const xmax = Math.max(xmin + 1, Math.min(1000, Math.round(nums[3])));
  return [ymin, xmin, ymax, xmax];
}

function normalizeVisibility(raw: unknown, rawStatus: string): MissionVisibility {
  const v = stripAccents(String(raw || ''));
  if (v === 'not_visible' || v === 'nao_visivel' || v === 'nao visivel' || rawStatus === 'not_visible' || rawStatus === 'nao_visivel') {
    return 'not_visible';
  }
  if (v === 'partially_visible' || v === 'parcialmente_visivel' || v === 'parcial') {
    return 'partially_visible';
  }
  return 'visible';
}

function normalizeGabaritoComparisonStatus(raw: unknown): GabaritoComparisonStatus | undefined {
  const s = stripAccents(String(raw || ''));
  if (!s) return undefined;
  if (s === 'matched_complete' || s === 'matches_complete' || s === 'completa') return 'matched_complete';
  if (s === 'matched_partial' || s === 'matches_partial' || s === 'parcial') return 'matched_partial';
  if (
    s === 'matched_incomplete' ||
    s === 'matches_zero' ||
    s === 'incompleta' ||
    s === 'zero' ||
    s === '0_pontos'
  ) {
    return 'matched_incomplete';
  }
  if (s === 'uncertain' || s === 'incerto' || s === 'inconclusivo') return 'uncertain';
  if (s === 'no_reference' || s === 'not_applicable' || s === 'nao_aplicavel') return 'no_reference';
  return undefined;
}

const NOT_VISIBLE_JUSTIFICATION = 'NÃO VISÍVEL — SEM EVIDÊNCIA VISUAL SUFICIENTE';

/**
 * Deterministic Stage B evaluation:
 * 1. Enforces strict Visibility Gate (`not_visible` missions are NEVER scored or forced to `failed`).
 * 2. Enforces anti-false-positive guards (proximity-only, equipment contact, missing prerequisites).
 * 3. Computes official BIOGLOW score from structured conditions observed in Stage A.
 * 4. Separates `inconclusive` (occluded/ambiguous) from `failed` (clearly untouched/zero-point).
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
  const fallbackMeta = DEFAULT_META_BY_CODE.get(code);
  const meta = metaMap.get(code) || fallbackMeta || {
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
  const rawStatus = stripAccents(rawObs.visualState || rawObs.status || '');
  const visibility = normalizeVisibility(rawObs.visibility, rawStatus);
  const boundingBox = normalizeBoundingBox(rawObs.boundingBox);
  const frameIndex =
    typeof rawObs.frameIndex === 'number' && Number.isFinite(rawObs.frameIndex) && rawObs.frameIndex >= 0
      ? Math.round(rawObs.frameIndex)
      : undefined;
  const matRegion = rawObs.matRegion ? String(rawObs.matRegion).trim() : undefined;
  const gabaritoComparisonNotes = rawObs.gabaritoComparisonNotes
    ? String(rawObs.gabaritoComparisonNotes).trim()
    : undefined;
  const gabaritoComparisonStatus = normalizeGabaritoComparisonStatus(rawObs.gabaritoComparisonStatus);
  const gabaritoLabels = ctx.gabaritoIndexLabelsByCode?.[code];
  const referenceUsed =
    String(rawObs.referenceUsed || '').trim() ||
    (gabaritoLabels && gabaritoLabels.length > 0
      ? `Gabarito (${gabaritoLabels[0]}) + Livro BIOGLOW`
      : ctx.rulebookSourceLabel || 'Livro Oficial BIOGLOW');

  // ==================== 1. STRICT VISIBILITY GATE ====================
  const normEv = stripAccents(evidenceDescription);
  const explicitOutOfFrameText =
    /(?:fora do enquadramento|nao aparece n[ao] (?:foto|imagem|video|midia)|nao visivel n[ao] (?:foto|imagem|video|midia)|fora da camera|fora do campo de visao|sem evidencia visual suficiente)/.test(
      normEv
    ) && conditionsMet.length === 0;

  if (visibility === 'not_visible' || explicitOutOfFrameText) {
    return {
      missionCode: code,
      status: 'not_visible',
      visibility: 'not_visible',
      matRegion,
      boundingBox,
      frameIndex,
      evidenceSnapshotBase64: undefined,
      estimatedScore: 0,
      maxScore: meta.maxScore,
      confidence: 0,
      evidenceDescription: explicitOutOfFrameText
        ? evidenceDescription
        : `${code} não aparece no enquadramento desta mídia.`,
      conditionsMet: [],
      conditionsNotMet: [],
      uncertainties: [],
      criteriaApplied: [NOT_VISIBLE_JUSTIFICATION],
      scoreJustification: NOT_VISIBLE_JUSTIFICATION,
      referenceUsed,
      gabaritoComparisonNotes: gabaritoComparisonNotes || 'Sem comparação — modelo fora do enquadramento.',
      gabaritoComparisonStatus: 'no_reference',
      scoreConflictResolved: false,
      timestampEstimate: rawObs.timestampEstimate ? String(rawObs.timestampEstimate) : undefined,
      needsVerification: false,
      ruleReference: `${code} — ${meta.name || 'BIOGLOW'}`,
    };
  }

  const positiveLines = [
    ...conditionsMet,
    ...evidenceDescription
      .split(/[.;|]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  ];

  const negativeLines = [...conditionsNotMet];
  const rawAiScore = parseScoreNumber(rawObs.estimatedScore);
  const clampedAiScore = clampToValidScores(rawAiScore, meta.maxScore, meta.validScores);
  const confidence = normalizeConfidencePercent(rawObs.confidence, ctx.hasGabarito ? 76 : 62);

  let deterministicScore: number | null = null;
  const criteriaApplied: string[] = [];
  let constraintZeroReason = '';

  // ==================== 2. ANTI-FALSE-POSITIVE GUARDS ====================
  const equipmentTouchedFlag =
    rawObs.equipmentTouching === true ||
    (EQUIPMENT_CONSTRAINT_CODES.has(code) &&
      hasPositiveMatch(
        [...negativeLines, evidenceDescription],
        /(?:equipamento|robo|garra|anexo).*(?:esta\s+tocando|tocando\s+o\s+modelo|encostado\s+no\s+modelo)|violacao.*equipamento/
      ));

  const proximityOnlyPhrasing =
    /(?:passou\s+perto|passou\s+ao\s+lado|chegou\s+perto|parou\s+proximo|estacionou\s+perto|apenas\s+proximo|movimentou-se\s+perto)/.test(
      normEv
    ) &&
    conditionsMet.length === 0 &&
    !/(?:levant|solt|abaix|estend|ergu|encaix|remov|invert|desenrol|icada|abert|instal|devolvid|tocando\s+o\s+tapete)/.test(
      normEv
    );

  const severeLowConfidenceAmbiguity =
    confidence < 45 && conditionsMet.length === 0 && (uncertainties.length > 0 || clampedAiScore > 0);

  if (equipmentTouchedFlag && EQUIPMENT_CONSTRAINT_CODES.has(code)) {
    constraintZeroReason = `Regra ${code}: equipamento da equipe está tocando o modelo da missão ao final da análise (0 pts).`;
    criteriaApplied.push('Restrição do PDF violada: equipamento tocando o modelo (0 pts)');
  } else if (proximityOnlyPhrasing) {
    constraintZeroReason = `Apenas proximidade do robô perto de ${code} sem alteração física visível no modelo não pontua.`;
    criteriaApplied.push('Bloqueado: proximidade do robô sem evidência de mudança física no modelo');
  }

  // ==================== 3. OFFICIAL BIOGLOW MISSION RULES ====================
  if (!constraintZeroReason) {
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
      } else if (lidarFlipped) {
        deterministicScore = 0;
        constraintZeroReason = 'Regra M01: o bônus do mapa LiDAR (+10) só conta se o drone também não estiver tocando o tapete.';
        criteriaApplied.push('Pré-requisito não cumprido: drone ainda toca o tapete (0 pts)');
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
      } else if (rockReturned && !flagDown) {
        deterministicScore = 0;
        constraintZeroReason = 'Regra M03: o bônus da pedra (+10) exige que a bandeira de pesquisa esteja baixada primeiro.';
        criteriaApplied.push('Pré-requisito não cumprido: bandeira permanece erguida (0 pts)');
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
  }

  let resolvedScore = clampedAiScore;
  let scoreConflictResolved = false;

  if (constraintZeroReason) {
    if (clampedAiScore > 0) scoreConflictResolved = true;
    resolvedScore = 0;
  } else if (severeLowConfidenceAmbiguity) {
    if (clampedAiScore > 0) scoreConflictResolved = true;
    resolvedScore = 0;
  } else if (deterministicScore !== null && deterministicScore > 0 && clampedAiScore === 0) {
    resolvedScore = deterministicScore;
    scoreConflictResolved = true;
  } else if (deterministicScore !== null && conditionsMet.length > 0 && deterministicScore !== clampedAiScore) {
    resolvedScore = deterministicScore;
    scoreConflictResolved = clampedAiScore === 0 || Math.abs(deterministicScore - clampedAiScore) >= 10;
  }

  resolvedScore = clampToValidScores(resolvedScore, meta.maxScore, meta.validScores);

  const checked = applyRulebookConsistencyChecks(
    {
      missionCode: code,
      estimatedScore: resolvedScore,
      evidenceDescription,
      needsVerification: Boolean(rawObs.needsVerification) || uncertainties.length > 0 || visibility === 'partially_visible',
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
      visibility === 'partially_visible' ||
      proximityOnlyPhrasing ||
      severeLowConfidenceAmbiguity ||
      (code === 'M07' && clampedAiScore === 30 && resolvedScore === 20)
  );
  if (code === 'M07' && clampedAiScore === 30 && resolvedScore === 20 && !checked.verificationQuestion) {
    checked.verificationQuestion =
      'M07 ajustada de 30 para 20 pts (bônus de +10 exige conexão com a mesa adversária). Confirmar pelo vídeo.';
  }
  if (scoreConflictResolved && !checked.verificationQuestion) {
    checked.verificationQuestion =
      constraintZeroReason ||
      'Motor BIOGLOW recalculou a pontuação automaticamente pelas condições visuais relatadas. Confirme pela imagem/vídeo.';
  }

  // ==================== 4. 5-CLASS STATUS RESOLUTION ====================
  let finalStatus: MissionStatus = 'failed';
  const hasUncertaintySignal =
    rawStatus.includes('inconclusiv') ||
    rawStatus.includes('uncertain') ||
    gabaritoComparisonStatus === 'uncertain' ||
    uncertainties.length > 0 ||
    severeLowConfidenceAmbiguity ||
    proximityOnlyPhrasing ||
    (visibility === 'partially_visible' && resolvedScore === 0) ||
    (needsVerification && resolvedScore === 0);

  if (resolvedScore >= meta.maxScore && meta.maxScore > 0) {
    finalStatus = 'completed';
  } else if (resolvedScore > 0) {
    finalStatus = 'partial';
  } else if (rawStatus === 'not_attempted' || rawStatus === 'not_completed_untouched') {
    finalStatus = 'not_attempted';
  } else if (hasUncertaintySignal && !equipmentTouchedFlag && conditionsNotMet.length === 0) {
    finalStatus = 'inconclusive';
    needsVerification = true;
  } else {
    finalStatus = 'failed';
  }

  if (criteriaApplied.length === 0) {
    if (resolvedScore > 0) {
      criteriaApplied.push(`Critério visual BIOGLOW ${code}: ${resolvedScore}/${meta.maxScore} pts`);
    } else if (finalStatus === 'inconclusive') {
      criteriaApplied.push(`Análise inconclusiva — verificação visual necessária`);
    } else {
      criteriaApplied.push(`Nenhum critério pontuável atingido (0/${meta.maxScore} pts)`);
    }
  }

  const justificationParts: string[] = [];
  if (scoreConflictResolved) {
    justificationParts.push(
      constraintZeroReason ||
        `Conflito corrigido pelo Motor BIOGLOW: relato indicava condições cumpridas, pontuação ajustada de ${clampedAiScore} para ${resolvedScore} pts.`
    );
  } else if (finalStatus === 'inconclusive') {
    justificationParts.push(
      constraintZeroReason ||
        uncertainties[0] ||
        checked.verificationQuestion ||
        'Evidência visual parcial/obstruída na câmera — marcada como inconclusiva em vez de inventar ou zerar.'
    );
  } else {
    justificationParts.push(criteriaApplied.join(' + '));
  }

  return {
    missionCode: code,
    status: finalStatus,
    visibility,
    matRegion,
    boundingBox,
    frameIndex,
    evidenceSnapshotBase64: rawObs.evidenceSnapshotBase64,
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
    gabaritoComparisonNotes,
    gabaritoComparisonStatus,
    equipmentTouching: equipmentTouchedFlag || undefined,
    improvementSuggestion: rawObs.improvementSuggestion ? String(rawObs.improvementSuggestion).trim() : undefined,
    scoreConflictResolved,
    timestampEstimate: rawObs.timestampEstimate ? String(rawObs.timestampEstimate) : undefined,
    needsVerification,
    verificationQuestion: checked.verificationQuestion,
    ruleReference: checked.ruleReference || `${code} — ${meta.name || 'BIOGLOW'}`,
  };
}

/**
 * Separates visible evaluated missions from out-of-frame `not_visible` missions,
 * and adds explicit `not_visible` entries for any user-informed mission absent from the media.
 */
export function reconcileScopedMissions(
  scored: StageBScoredMission[],
  informedCodes: string[],
  rulebookSourceLabel?: string
): {
  visibleMissions: StageBScoredMission[];
  notVisibleMissions: StageBScoredMission[];
} {
  const visibleMap = new Map<string, StageBScoredMission>();
  const notVisibleMap = new Map<string, StageBScoredMission>();

  for (const item of scored) {
    const code = normalizeMissionCode(item.missionCode);
    if (item.status === 'not_visible' || item.visibility === 'not_visible') {
      if (!visibleMap.has(code) && !notVisibleMap.has(code)) {
        notVisibleMap.set(code, item);
      }
    } else {
      notVisibleMap.delete(code);
      visibleMap.set(code, item);
    }
  }

  for (const rawInformed of informedCodes) {
    const code = normalizeMissionCode(rawInformed);
    if (!code) continue;
    if (!visibleMap.has(code) && !notVisibleMap.has(code)) {
      const meta = DEFAULT_META_BY_CODE.get(code);
      notVisibleMap.set(code, {
        missionCode: code,
        status: 'not_visible',
        visibility: 'not_visible',
        estimatedScore: 0,
        maxScore: meta?.maxScore || 30,
        confidence: 0,
        evidenceDescription: `Missão informada (${code}) não aparece no enquadramento desta foto/vídeo.`,
        conditionsMet: [],
        conditionsNotMet: [],
        uncertainties: [],
        criteriaApplied: [NOT_VISIBLE_JUSTIFICATION],
        scoreJustification: NOT_VISIBLE_JUSTIFICATION,
        referenceUsed: rulebookSourceLabel || 'Livro Oficial BIOGLOW',
        gabaritoComparisonNotes: 'Sem evidência visual suficiente no enquadramento.',
        gabaritoComparisonStatus: 'no_reference',
        scoreConflictResolved: false,
        needsVerification: false,
        ruleReference: `${code} — ${meta?.name || 'BIOGLOW'}`,
      });
    }
  }

  return {
    visibleMissions: Array.from(visibleMap.values()).sort((a, b) => a.missionCode.localeCompare(b.missionCode)),
    notVisibleMissions: Array.from(notVisibleMap.values()).sort((a, b) => a.missionCode.localeCompare(b.missionCode)),
  };
}

export function computeReportTotals(
  missions: StageBScoredMission[],
  notVisibleMissions: StageBScoredMission[] = []
): AnalysisReportTotals {
  let totalScore = 0;
  let completedCount = 0;
  let partialCount = 0;
  let failedCount = 0;
  let inconclusiveCount = 0;
  let notVisibleCount = 0;
  let conflictsResolvedCount = 0;

  for (const m of missions) {
    if (m.status === 'not_visible') {
      notVisibleCount++;
      continue;
    }
    totalScore += Number(m.estimatedScore) || 0;
    if (m.status === 'completed') completedCount++;
    else if (m.status === 'partial') partialCount++;
    else if (m.status === 'inconclusive') inconclusiveCount++;
    else if (m.status === 'failed') failedCount++;
    if (m.scoreConflictResolved) conflictsResolvedCount++;
  }

  for (const nm of notVisibleMissions) {
    if (nm.status === 'not_visible') notVisibleCount++;
  }

  return {
    totalScore,
    completedCount,
    partialCount,
    failedCount,
    inconclusiveCount,
    notVisibleCount,
    conflictsResolvedCount,
  };
}
