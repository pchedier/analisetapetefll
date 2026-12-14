import type { GabaritoComparisonStatus, MissionVisibility } from '../types/fll';

export type AiSlotProvider = 'gemini' | 'openrouter' | 'groq';

export interface AiKeySlot {
  id: 1 | 2 | 3;
  label: string;
  apiKey: string;
  provider: AiSlotProvider;
  autoDetected: boolean;
  enabled?: boolean;
  preferredModel?: string;
}

export interface VideoSegmentWindow {
  index: number;
  startSec: number;
  endSec: number;
  spanSec: number;
}

export type CaptureAnalysisMode = 'full_round' | 'execution' | 'robot_action' | 'final_mat';

export function normalizeCaptureMode(mode?: CaptureAnalysisMode): 'full_round' | 'execution' {
  if (mode === 'execution' || mode === 'robot_action') return 'execution';
  return 'full_round';
}

export function normalizeMissionCode(raw: unknown): string {
  const txt = String(raw || '').trim().toUpperCase();
  const match = txt.match(/(?:^|[^A-Z0-9])(?:M|MISS[AÃ]O|MISSION)[\s_:-]*0?(\d{1,2})(?=$|[^0-9])/);
  if (match?.[1]) {
    const num = Number(match[1]);
    if (num >= 1 && num <= 15) return `M${String(num).padStart(2, '0')}`;
  }
  const bare = txt.match(/^\s*0?(\d{1,2})\s*$/);
  if (bare?.[1]) {
    const num = Number(bare[1]);
    if (num >= 1 && num <= 15) return `M${String(num).padStart(2, '0')}`;
  }
  return txt;
}

export function parseScoreNumber(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  const txt = String(raw ?? '').trim().replace(',', '.');
  if (!txt) return 0;
  const match = txt.match(/-?\d+(?:\.\d+)?/);
  if (!match) return 0;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : 0;
}

export function normalizeConfidencePercent(raw: unknown, fallback = 70): number {
  const n = parseScoreNumber(raw);
  if (!raw && raw !== 0) return fallback;
  if (n <= 0) return String(raw).trim() === '0' ? 0 : fallback;
  const scaled = n > 0 && n <= 1 ? n * 100 : n;
  return Math.max(0, Math.min(100, Math.round(scaled)));
}

export function extractRawMissionsArray(rawParsed: any): any[] {
  if (!rawParsed || typeof rawParsed !== 'object') return [];
  if (Array.isArray(rawParsed.missionsDetected)) return rawParsed.missionsDetected;
  if (Array.isArray(rawParsed.missions)) return rawParsed.missions;
  if (Array.isArray(rawParsed.detectedMissions)) return rawParsed.detectedMissions;
  return [];
}

/**
 * Checks whether the AI's own narrative fields report concrete physical state changes or robot actions
 * on a mission, while ignoring generic idle notes.
 */
export function hasObservedMatActivityOrChanges(rawParsed: any): boolean {
  if (!rawParsed || typeof rawParsed !== 'object') return false;
  const combined = [
    ...(Array.isArray(rawParsed.robotActionsObserved) ? rawParsed.robotActionsObserved : []),
    rawParsed.matZonesAudit,
    rawParsed.summary,
    rawParsed.trajectoryNotes,
    rawParsed.mechanismNotes,
  ]
    .map((v) => String(v || '').trim())
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (!combined) return false;

  const explicitlyZeroOnly =
    /nenhum movimento|permaneceu completamente im[oó]vel durante todo|n[aã]o saiu da base em nenhum instante|sem evid[eê]ncia visual de altera[cç][aã]o/;
  if (explicitlyZeroOnly.test(combined)) return false;

  // Explicit mission reference M01..M15 paired with physical movement/state verbs
  if (/\bm0?[1-9]\b|\bm1[0-5]\b/.test(combined)) {
    const activeVerbs =
      /mov|desloc|sa[ií]u|empurr|pux|acion|ergu|levant|solt|abert|elevad|abaix|encaix|entreg|troc|parou pr[oó]ximo|foi at[eé]|percorr|mudou|alterad|conclu|pontu|sement|trepadeira|drone|rocha|folha|formiga|fungo|plataforma|bengala|claraboia|escotilha|restaura|estac/;
    if (activeVerbs.test(combined)) return true;
  }

  const movementOrZoneChange =
    /(?:saiu da|sa[ií]da|deslocou|percorreu|cruzou|atravessou|empurrou|puxou|acionou|levantou|ergueu|abaixou|soltou|abriu|encaixou|colocou|removeu|moviment|interagi|pr[oó]ximo [aà]s?\s*m\d|zona oeste|zona leste|centro|bases?\s*m1[3-5]|mudou de posi|trocou de rob[oô]|rob[oô] branco|segundo rob[oô])/;

  return movementOrZoneChange.test(combined);
}

export interface RouteCandidate {
  slotId: 1 | 2 | 3;
  provider: AiSlotProvider;
  apiKey: string;
  model: string;
  routeKey: string;
}

export function detectAiProviderFromKey(rawKey: string): AiSlotProvider {
  const k = String(rawKey || '').trim();
  if (k.startsWith('gsk_')) return 'groq';
  if (k.startsWith('sk-or-')) return 'openrouter';
  return 'gemini';
}

export function providerDisplayName(provider: AiSlotProvider): string {
  if (provider === 'groq') return 'Groq Vision';
  if (provider === 'openrouter') return 'OpenRouter';
  return 'Google Gemini';
}

export function formatTimeMMSS(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

/**
 * Computes optimal non-heavy segments for long FLL videos within a chosen trim window.
 */
export function computeVideoSegments(params: {
  totalDurationSec: number;
  trimStartSec?: number;
  trimEndSec?: number;
  captureMode: CaptureAnalysisMode;
}): VideoSegmentWindow[] {
  const safeTotal = Math.max(2, Number(params.totalDurationSec) || 30);
  const rawStart = Math.max(0, Number(params.trimStartSec ?? 0) || 0);
  const clampedStart = Math.min(rawStart, Math.max(0, safeTotal - 1));
  const rawEnd =
    params.trimEndSec !== undefined && params.trimEndSec > clampedStart
      ? Number(params.trimEndSec)
      : safeTotal;
  const clampedEnd = Math.min(safeTotal, Math.max(clampedStart + 1, rawEnd));
  const windowDur = clampedEnd - clampedStart;

  if (params.captureMode === 'final_mat') {
    const focusStart = windowDur > 14 ? Math.max(clampedStart, clampedEnd - 14) : clampedStart;
    return [
      {
        index: 0,
        startSec: focusStart,
        endSec: clampedEnd,
        spanSec: Math.max(1, clampedEnd - focusStart),
      },
    ];
  }

  const partCount = windowDur <= 22 ? 1 : Math.min(24, Math.ceil(windowDur / 18));

  const segLen = windowDur / partCount;
  const overlapSec = partCount > 1 ? 2.0 : 0;
  const segments: VideoSegmentWindow[] = [];

  for (let i = 0; i < partCount; i++) {
    const startSec = i === 0 ? clampedStart : Math.max(clampedStart, clampedStart + i * segLen - overlapSec);
    const endSec = i === partCount - 1 ? clampedEnd : Math.min(clampedEnd, clampedStart + (i + 1) * segLen);
    segments.push({
      index: i,
      startSec: Number(startSec.toFixed(2)),
      endSec: Number(endSec.toFixed(2)),
      spanSec: Number(Math.max(1, endSec - startSec).toFixed(2)),
    });
  }

  return segments;
}

export function buildFailoverRouteQueue(params: {
  slots: AiKeySlot[];
  modelsBySlotId: Record<number, string[]>;
  stickyRouteKey?: string | null;
  isCooledDown?: (routeKey: string) => boolean;
}): RouteCandidate[] {
  const activeSlots = params.slots
    .filter((s) => s.enabled !== false && Boolean(s.apiKey && s.apiKey.trim()))
    .sort((a, b) => a.id - b.id);

  const candidates: RouteCandidate[] = [];
  const seen = new Set<string>();

  for (const slot of activeSlots) {
    const rawModels = params.modelsBySlotId[slot.id] || [];
    const orderedModels = slot.preferredModel && slot.preferredModel !== 'auto'
      ? [slot.preferredModel, ...rawModels.filter((m) => m !== slot.preferredModel)]
      : rawModels;

    for (const model of orderedModels) {
      const routeKey = `slot${slot.id}:${slot.provider}:${model}`;
      if (seen.has(routeKey)) continue;
      seen.add(routeKey);
      candidates.push({
        slotId: slot.id,
        provider: slot.provider,
        apiKey: slot.apiKey.trim(),
        model,
        routeKey,
      });
    }
  }

  const checkCool = params.isCooledDown || (() => false);

  const sticky = params.stickyRouteKey
    ? candidates.find((c) => c.routeKey === params.stickyRouteKey && !checkCool(c.routeKey))
    : undefined;

  const healthy = candidates.filter((c) => c.routeKey !== sticky?.routeKey && !checkCool(c.routeKey));
  const cooled = candidates.filter((c) => c.routeKey !== sticky?.routeKey && checkCool(c.routeKey));

  return [...(sticky ? [sticky] : []), ...healthy, ...cooled];
}

export interface SanitizedMissionDetection {
  missionCode: string;
  status: 'completed' | 'partial' | 'failed' | 'not_attempted' | 'inconclusive' | 'not_visible';
  visibility?: MissionVisibility;
  matRegion?: string;
  boundingBox?: [number, number, number, number];
  frameIndex?: number;
  evidenceSnapshotBase64?: string;
  estimatedScore: number;
  maxScore?: number;
  timestampEstimate?: string;
  evidenceDescription: string;
  conditionsMet?: string[];
  conditionsNotMet?: string[];
  uncertainties?: string[];
  criteriaApplied?: string[];
  scoreJustification?: string;
  referenceUsed?: string;
  gabaritoComparisonNotes?: string;
  gabaritoComparisonStatus?: GabaritoComparisonStatus;
  improvementSuggestion?: string;
  scoreConflictResolved?: boolean;
  confidence: number;
  needsVerification?: boolean;
  verificationQuestion?: string;
  ruleReference?: string;
  equipmentTouching?: boolean;
}

export interface SanitizedSegmentAnalysis {
  robotActionsObserved?: string[];
  matZonesAudit?: string;
  estimatedTotalScore: number;
  totalTimeFormatted: string;
  totalTimeSeconds: number;
  overallConfidence: number;
  summary: string;
  trajectoryNotes: string;
  mechanismNotes: string;
  missionsDetected: SanitizedMissionDetection[];
  notVisibleMissions?: SanitizedMissionDetection[];
  usedGabarito: boolean;
  usedVideoClip?: boolean;
  trainingRulesApplied: number;
  gabaritoWarning?: string;
}

function statusPriority(status: SanitizedMissionDetection['status']): number {
  if (status === 'completed') return 5;
  if (status === 'partial') return 4;
  if (status === 'failed') return 3;
  if (status === 'inconclusive') return 2;
  if (status === 'not_attempted') return 1;
  return 0; // not_visible
}

/**
 * Merges completed segments into one unified FLL score sheet without duplicating scores,
 * preserving concrete visible evidence over later `not_visible` segments.
 */
export function mergeSegmentAnalyses(
  partResults: Array<{ startSec: number; endSec: number; successfulModel?: string; sanitized: SanitizedSegmentAnalysis }>,
  totalDurationSec: number,
  hasGabarito: boolean,
  trainingRulesApplied: number
) {
  const mergedMap = new Map<string, SanitizedMissionDetection>();
  const notVisibleMap = new Map<string, SanitizedMissionDetection>();
  const modelsUsedHistory: string[] = [];

  partResults.forEach(({ startSec, endSec, successfulModel, sanitized }, idx) => {
    if (successfulModel && !modelsUsedHistory.includes(successfulModel)) {
      modelsUsedHistory.push(successfulModel);
    }

    const tag =
      partResults.length > 1
        ? `[Parte ${idx + 1}: ${formatTimeMMSS(startSec)}–${formatTimeMMSS(endSec)}]`
        : '';

    const visibleList = Array.isArray(sanitized?.missionsDetected) ? sanitized.missionsDetected : [];
    const hiddenList = Array.isArray(sanitized?.notVisibleMissions) ? sanitized.notVisibleMissions : [];

    for (const hm of hiddenList) {
      const code = normalizeMissionCode(hm.missionCode);
      if (!code) continue;
      if (!mergedMap.has(code) && !notVisibleMap.has(code)) {
        notVisibleMap.set(code, {
          ...hm,
          missionCode: code,
          status: 'not_visible',
          visibility: 'not_visible',
          estimatedScore: 0,
        });
      }
    }

    for (const rawItem of visibleList) {
      const code = normalizeMissionCode(rawItem.missionCode);
      if (!code) continue;

      if (rawItem.status === 'not_visible' || rawItem.visibility === 'not_visible') {
        if (!mergedMap.has(code) && !notVisibleMap.has(code)) {
          notVisibleMap.set(code, {
            ...rawItem,
            missionCode: code,
            status: 'not_visible',
            visibility: 'not_visible',
            estimatedScore: 0,
          });
        }
        continue;
      }

      // Concrete visible detection supersedes prior not_visible
      notVisibleMap.delete(code);

      const candidate: SanitizedMissionDetection = {
        ...rawItem,
        missionCode: code,
        needsVerification: Boolean(rawItem.needsVerification),
        verificationQuestion: rawItem.verificationQuestion ? String(rawItem.verificationQuestion) : undefined,
        ruleReference: rawItem.ruleReference ? String(rawItem.ruleReference) : undefined,
        timestampEstimate: rawItem.timestampEstimate
          ? tag
            ? `${tag} ${rawItem.timestampEstimate}`
            : rawItem.timestampEstimate
          : tag || undefined,
      };

      const prev = mergedMap.get(code);
      if (!prev) {
        mergedMap.set(code, candidate);
      } else {
        const prevScore = Number(prev.estimatedScore) || 0;
        const currScore = Number(candidate.estimatedScore) || 0;
        const currPrio = statusPriority(candidate.status);
        const prevPrio = statusPriority(prev.status);
        const currBeatsPrev =
          currScore > prevScore ||
          (currScore === prevScore &&
            (currPrio > prevPrio ||
              (currPrio === prevPrio &&
                Number(candidate.confidence || 0) >= Number(prev.confidence || 0))));

        if (currBeatsPrev) {
          const combinedEvidence =
            prev.evidenceDescription && candidate.evidenceDescription !== prev.evidenceDescription
              ? `${candidate.evidenceDescription} (${prev.timestampEstimate || 'antes'}: ${prev.evidenceDescription})`
              : candidate.evidenceDescription;
          mergedMap.set(code, {
            ...candidate,
            needsVerification: candidate.needsVerification,
            verificationQuestion: candidate.verificationQuestion,
            ruleReference: candidate.ruleReference || prev.ruleReference,
            evidenceSnapshotBase64: candidate.evidenceSnapshotBase64 || prev.evidenceSnapshotBase64,
            boundingBox: candidate.boundingBox || prev.boundingBox,
            matRegion: candidate.matRegion || prev.matRegion,
            gabaritoComparisonNotes: candidate.gabaritoComparisonNotes || prev.gabaritoComparisonNotes,
            gabaritoComparisonStatus: candidate.gabaritoComparisonStatus || prev.gabaritoComparisonStatus,
            criteriaApplied:
              candidate.criteriaApplied && candidate.criteriaApplied.length > 0
                ? candidate.criteriaApplied
                : prev.criteriaApplied,
            referenceUsed: candidate.referenceUsed || prev.referenceUsed,
            improvementSuggestion: candidate.improvementSuggestion || prev.improvementSuggestion,
            evidenceDescription: combinedEvidence.slice(0, 480),
          });
        } else if (!prev.evidenceSnapshotBase64 && candidate.evidenceSnapshotBase64) {
          mergedMap.set(code, {
            ...prev,
            evidenceSnapshotBase64: candidate.evidenceSnapshotBase64,
          });
        }
      }
    }
  });

  const mergedMissions = Array.from(mergedMap.values()).sort((a, b) =>
    a.missionCode.localeCompare(b.missionCode)
  );
  const notVisibleMissions = Array.from(notVisibleMap.values()).sort((a, b) =>
    a.missionCode.localeCompare(b.missionCode)
  );
  const totalScore = mergedMissions.reduce((s, m) => s + (Number(m.estimatedScore) || 0), 0);
  const avgConf =
    partResults.length > 0
      ? Math.round(
          partResults.reduce((s, p) => s + (Number(p.sanitized?.overallConfidence) || 70), 0) /
            partResults.length
        )
      : 70;
  const finalSec = totalDurationSec > 0 ? Math.round(totalDurationSec) : 0;

  const mergedActions: string[] = [];
  for (const p of partResults) {
    const acts = Array.isArray(p.sanitized?.robotActionsObserved) ? p.sanitized.robotActionsObserved : [];
    const timeTag =
      partResults.length > 1
        ? `[${formatTimeMMSS(p.startSec)}–${formatTimeMMSS(p.endSec)}] `
        : '';
    for (const act of acts) {
      const clean = String(act || '').trim();
      const labeled = clean && timeTag && !clean.startsWith('[') ? `${timeTag}${clean}` : clean;
      if (labeled && !mergedActions.includes(labeled)) {
        mergedActions.push(labeled);
      }
    }
  }

  const mergedAudit = partResults
    .map((p) => String(p.sanitized?.matZonesAudit || '').trim())
    .filter(Boolean)
    .join(' | ')
    .slice(0, 700);

  const reportTotals = {
    totalScore,
    completedCount: mergedMissions.filter((m) => m.status === 'completed').length,
    partialCount: mergedMissions.filter((m) => m.status === 'partial').length,
    failedCount: mergedMissions.filter((m) => m.status === 'failed').length,
    inconclusiveCount: mergedMissions.filter((m) => m.status === 'inconclusive').length,
    notVisibleCount: notVisibleMissions.length,
    conflictsResolvedCount: mergedMissions.filter((m) => m.scoreConflictResolved).length,
  };

  const doubtsList = mergedMissions
    .filter((m) => m.needsVerification || m.status === 'inconclusive')
    .map((m) => `${m.missionCode}: ${m.verificationQuestion || m.uncertainties?.[0] || 'Confirmar condição visual no vídeo.'}`);

  const improvementSuggestions = mergedMissions
    .map((m) => (m.improvementSuggestion ? `${m.missionCode}: ${m.improvementSuggestion}` : ''))
    .filter(Boolean);

  return {
    robotActionsObserved: mergedActions.slice(0, 24),
    matZonesAudit: mergedAudit || undefined,
    estimatedTotalScore: totalScore,
    totalTimeFormatted: formatTimeMMSS(finalSec),
    totalTimeSeconds: finalSec,
    overallConfidence: avgConf,
    summary:
      partResults.length === 1
        ? String(partResults[0]?.sanitized?.summary || 'Análise concluída.')
        : `Análise em ${partResults.length} partes — ${partResults
            .map((p, i) => `Parte ${i + 1}: ${p.sanitized?.summary || 'analisada'}`)
            .join(' | ')}`.slice(0, 1200),
    trajectoryNotes: partResults
      .map((p) => p.sanitized?.trajectoryNotes)
      .filter(Boolean)
      .join(' ')
      .slice(0, 600),
    mechanismNotes: partResults
      .map((p) => p.sanitized?.mechanismNotes)
      .filter(Boolean)
      .join(' ')
      .slice(0, 600),
    missionsDetected: mergedMissions,
    notVisibleMissions,
    reportTotals,
    doubtsList,
    improvementSuggestions,
    usedGabarito: hasGabarito,
    usedRealVideo: partResults.some((p) => Boolean(p.sanitized?.usedVideoClip)),
    trainingRulesApplied,
    partsAnalyzed: partResults.length,
    modelsUsedHistory,
    gabaritoWarning: hasGabarito
      ? undefined
      : 'Análise feita pelo Livro de Regras BIOGLOW (sem fotos de gabarito). Confira antes de salvar.',
  };
}
