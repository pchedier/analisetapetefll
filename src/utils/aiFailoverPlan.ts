export type AiSlotProvider = 'gemini' | 'openrouter' | 'groq';

export interface AiKeySlot {
  id: 1 | 2 | 3;
  label: string;
  apiKey: string;
  provider: AiSlotProvider;
  autoDetected: boolean;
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
  const match = txt.match(/(?:^|\b)(?:M|MISS[AÃ]O|MISSION)\s*0?(\d{1,2})\b/);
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
 * Both "Round Completo" and "Execução" cover the full chosen window so nothing is skipped!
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

  // Legacy 'final_mat' keeps tail-window compatibility only if explicitly called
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

  // Split any video > 45s into lean ~42s parts (up to 8 parts for 5m+ videos) so >1m videos never exceed payloads or time out
  const partCount = windowDur <= 45 ? 1 : Math.min(8, Math.ceil(windowDur / 42));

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

/**
 * Builds an ordered multi-key + multi-model execution queue:
 * - Starts with a healthy sticky route if one proved reliable on an earlier segment
 * - Walks Slot 1 -> Slot 2 -> Slot 3 cleanly
 * - Keeps cooled-down (recently 429/503) routes at the back so working keys take over immediately
 */
export function buildFailoverRouteQueue(params: {
  slots: AiKeySlot[];
  modelsBySlotId: Record<number, string[]>;
  stickyRouteKey?: string | null;
  isCooledDown?: (routeKey: string) => boolean;
}): RouteCandidate[] {
  const activeSlots = params.slots
    .filter((s) => Boolean(s.apiKey && s.apiKey.trim()))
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

  // Move sticky working route to #1 if NOT cooled down
  const sticky = params.stickyRouteKey
    ? candidates.find((c) => c.routeKey === params.stickyRouteKey && !checkCool(c.routeKey))
    : undefined;

  const healthy = candidates.filter((c) => c.routeKey !== sticky?.routeKey && !checkCool(c.routeKey));
  const cooled = candidates.filter((c) => c.routeKey !== sticky?.routeKey && checkCool(c.routeKey));

  return [...(sticky ? [sticky] : []), ...healthy, ...cooled];
}

export interface SanitizedMissionDetection {
  missionCode: string;
  status: 'completed' | 'partial' | 'failed' | 'not_attempted';
  estimatedScore: number;
  timestampEstimate?: string;
  evidenceDescription: string;
  confidence: number;
  needsVerification?: boolean;
  verificationQuestion?: string;
  ruleReference?: string;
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
  usedGabarito: boolean;
  trainingRulesApplied: number;
  gabaritoWarning?: string;
}

/**
 * Merges completed segments into one unified FLL score sheet without duplicating scores
 * or dropping missions observed in earlier segments—even across different AI models/providers.
 */
export function mergeSegmentAnalyses(
  partResults: Array<{ startSec: number; endSec: number; successfulModel?: string; sanitized: SanitizedSegmentAnalysis }>,
  totalDurationSec: number,
  hasGabarito: boolean,
  trainingRulesApplied: number
) {
  const mergedMap = new Map<string, SanitizedMissionDetection>();
  const modelsUsedHistory: string[] = [];

  partResults.forEach(({ startSec, endSec, successfulModel, sanitized }, idx) => {
    if (successfulModel && !modelsUsedHistory.includes(successfulModel)) {
      modelsUsedHistory.push(successfulModel);
    }

    const tag =
      partResults.length > 1
        ? `[Parte ${idx + 1}: ${formatTimeMMSS(startSec)}–${formatTimeMMSS(endSec)}]`
        : '';
    const list = Array.isArray(sanitized?.missionsDetected) ? sanitized.missionsDetected : [];

    for (const m of list) {
      const code = String(m.missionCode || '').toUpperCase();
      if (!code) continue;

      const candidate: SanitizedMissionDetection = {
        ...m,
        needsVerification: Boolean(m.needsVerification),
        verificationQuestion: m.verificationQuestion ? String(m.verificationQuestion) : undefined,
        ruleReference: m.ruleReference ? String(m.ruleReference) : undefined,
        timestampEstimate: m.timestampEstimate
          ? tag
            ? `${tag} ${m.timestampEstimate}`
            : m.timestampEstimate
          : tag || undefined,
      };

      const prev = mergedMap.get(code);
      if (!prev) {
        mergedMap.set(code, candidate);
      } else {
        const prevScore = Number(prev.estimatedScore) || 0;
        const currScore = Number(candidate.estimatedScore) || 0;
        if (
          currScore > prevScore ||
          (currScore === prevScore && Number(candidate.confidence || 0) >= Number(prev.confidence || 0))
        ) {
          const combinedEvidence =
            prev.evidenceDescription && candidate.evidenceDescription !== prev.evidenceDescription
              ? `${candidate.evidenceDescription} (${prev.timestampEstimate || 'antes'}: ${prev.evidenceDescription})`
              : candidate.evidenceDescription;
          mergedMap.set(code, {
            ...candidate,
            needsVerification: candidate.needsVerification,
            verificationQuestion: candidate.verificationQuestion,
            ruleReference: candidate.ruleReference || prev.ruleReference,
            evidenceDescription: combinedEvidence.slice(0, 450),
          });
        }
      }
    }
  });

  const mergedMissions = Array.from(mergedMap.values()).sort((a, b) =>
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
    for (const act of acts) {
      const clean = String(act || '').trim();
      if (clean && !mergedActions.includes(clean)) {
        mergedActions.push(clean);
      }
    }
  }

  const mergedAudit = partResults
    .map((p) => String(p.sanitized?.matZonesAudit || '').trim())
    .filter(Boolean)
    .join(' | ')
    .slice(0, 700);

  return {
    robotActionsObserved: mergedActions.slice(0, 18),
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
    usedGabarito: hasGabarito,
    trainingRulesApplied,
    partsAnalyzed: partResults.length,
    modelsUsedHistory,
    gabaritoWarning: hasGabarito
      ? undefined
      : 'Análise feita pelo Livro de Regras BIOGLOW (sem fotos de gabarito). Confira antes de salvar.',
  };
}
