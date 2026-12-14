import type { AiTrainingExample, FolderMissionReference, MatDockConfig, ReferencePhotoItem, RulebookKnowledge } from '../types/fll';
import { BIOGLOW_OFFICIAL_MISSIONS } from '../data/bioglowMissions';
import {
  buildRulebookRefereePromptSection,
  DEFAULT_BIOGLOW_RULEBOOK,
  DEFAULT_MAT_DOCK_CONFIG,
} from '../data/bioglowRulebook';
import {
  buildIndexedGabaritoMap,
  formatMissionChecklistPrompt,
  MISSION_VISUAL_CHECKLISTS,
  selectGabaritoReferencesForMissions,
} from '../data/gabaritoKnowledge';
import { classifyTierState } from '../utils/folderParser';
import {
  AiKeySlot,
  AiSlotProvider,
  buildFailoverRouteQueue,
  CaptureAnalysisMode,
  computeVideoSegments,
  detectAiProviderFromKey,
  extractRawMissionsArray,
  formatTimeMMSS,
  mergeSegmentAnalyses,
  normalizeCaptureMode,
  normalizeConfidencePercent,
  normalizeMissionCode,
  parseScoreNumber,
  providerDisplayName,
  RouteCandidate,
  SanitizedMissionDetection,
  SanitizedSegmentAnalysis,
} from '../utils/aiFailoverPlan';
import { computeReportTotals, evaluateMissionStageB, reconcileScopedMissions } from '../utils/bioglowScoringEngine';
import { getActiveVaultSlots } from './aiKeyVault';

export const SERVER_GEMINI_KEY_TOKEN = '__SERVER__';
const RULEBOOK_LOCAL_STORAGE_KEY = 'francodroid_bioglow_rulebook_v1';
const MAT_DOCK_CONFIG_STORAGE_KEY = 'francodroid_mat_dock_config_v1';

export function loadMatDockConfig(): MatDockConfig {
  if (typeof window === 'undefined') return { ...DEFAULT_MAT_DOCK_CONFIG };
  try {
    const raw = localStorage.getItem(MAT_DOCK_CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_MAT_DOCK_CONFIG };
    const parsed = JSON.parse(raw);
    const valid = (v: unknown) =>
      v === 'mina' || v === 'cidade' || v === 'fazenda' || v === 'auto' ? v : 'auto';
    return {
      m13: valid(parsed?.m13),
      m14: valid(parsed?.m14),
      m15: valid(parsed?.m15),
    };
  } catch {
    return { ...DEFAULT_MAT_DOCK_CONFIG };
  }
}

export function saveMatDockConfig(config: MatDockConfig): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(MAT_DOCK_CONFIG_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // ignore storage quota
  }
}

export function saveLocalRulebookKnowledge(kb: RulebookKnowledge): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(RULEBOOK_LOCAL_STORAGE_KEY, JSON.stringify(kb));
  } catch {
    // ignore storage quota
  }
}

export async function loadRulebookKnowledge(): Promise<RulebookKnowledge> {
  if (await hasBackendServer()) {
    try {
      const res = await fetch('./api/rulebook', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      const kb = (data?.knowledge || data) as RulebookKnowledge | null;
      if (res.ok && kb?.missions) {
        saveLocalRulebookKnowledge(kb);
        return kb;
      }
    } catch {
      // fallback to local
    }
  }
  if (typeof window !== 'undefined') {
    try {
      const raw = localStorage.getItem(RULEBOOK_LOCAL_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.missions) return parsed as RulebookKnowledge;
      }
    } catch {
      // fallback to built-in
    }
  }
  return DEFAULT_BIOGLOW_RULEBOOK;
}

export async function uploadOfficialRulebookPdf(
  file: File,
  optionalUserGeminiKey?: string
): Promise<RulebookKnowledge> {
  if (!(await hasBackendServer())) {
    throw new Error('O envio de PDF oficial requer o servidor backend ativo.');
  }
  const formData = new FormData();
  formData.append('file', file);
  if (optionalUserGeminiKey && optionalUserGeminiKey !== SERVER_GEMINI_KEY_TOKEN) {
    formData.append('apiKey', optionalUserGeminiKey);
  }
  const res = await fetch('./api/rulebook/pdf', {
    method: 'POST',
    body: formData,
  });
  const data = await res.json().catch(() => ({}));
  const kb = (data?.knowledge || data?.rulebook) as RulebookKnowledge | undefined;
  if (!res.ok || !kb?.missions) {
    throw new Error(data?.error || `Falha ao processar o PDF oficial (HTTP ${res.status}).`);
  }
  saveLocalRulebookKnowledge(kb);
  return kb;
}

export async function resetRulebookKnowledge(): Promise<RulebookKnowledge> {
  if (await hasBackendServer()) {
    try {
      const res = await fetch('./api/rulebook/reset', { method: 'POST' });
      const data = await res.json().catch(() => null);
      const kb = (data?.knowledge || data) as RulebookKnowledge | null;
      if (res.ok && kb?.missions) {
        saveLocalRulebookKnowledge(kb);
        return kb;
      }
    } catch {
      // fallback below
    }
  }
  saveLocalRulebookKnowledge(DEFAULT_BIOGLOW_RULEBOOK);
  return DEFAULT_BIOGLOW_RULEBOOK;
}

export interface ServerHealthStatus {
  hasServer: boolean;
  geminiConfigured: boolean;
}

let serverHealthPromise: Promise<ServerHealthStatus> | null = null;

export async function getServerHealthStatus(forceRefresh = false): Promise<ServerHealthStatus> {
  if (typeof window === 'undefined') return { hasServer: false, geminiConfigured: false };
  if (window.location.protocol === 'file:') return { hasServer: false, geminiConfigured: false };

  if (!serverHealthPromise || forceRefresh) {
    serverHealthPromise = (async () => {
      try {
        const ctrl = new AbortController();
        const timer = window.setTimeout(() => ctrl.abort(), 1600);
        const res = await fetch('./api/health', {
          method: 'GET',
          cache: 'no-store',
          signal: ctrl.signal,
        });
        window.clearTimeout(timer);

        const ctype = (res.headers.get('content-type') || '').toLowerCase();
        if (!res.ok || !ctype.includes('application/json')) {
          return { hasServer: false, geminiConfigured: false };
        }
        const data = await res.json();
        return {
          hasServer: data?.status === 'ok',
          geminiConfigured: Boolean(data?.geminiConfigured),
        };
      } catch {
        return { hasServer: false, geminiConfigured: false };
      }
    })();
  }

  return serverHealthPromise;
}

export async function hasBackendServer(forceRefresh = false): Promise<boolean> {
  const health = await getServerHealthStatus(forceRefresh);
  return health.hasServer;
}

const DEFAULT_GEMINI_FALLBACK = [
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemma-4-31b-it',
  'gemini-3.8-flash',
];

function extractErrorText(err: unknown): string {
  const raw = typeof err === 'string' ? err : String((err as any)?.message || err || '');
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') || trimmed.includes('"error"')) {
    try {
      const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (parsed?.error?.message) {
          const code = parsed.error.code ? `[${parsed.error.code}] ` : '';
          const status = parsed.error.status ? ` (${parsed.error.status})` : '';
          return `${code}${parsed.error.message}${status}`;
        }
      }
    } catch {
      // ignore parse failure
    }
  }
  return raw;
}

export function isTransientOverloadError(err: unknown): boolean {
  const text = extractErrorText(err).toLowerCase();
  const status = Number((err as any)?.status || (err as any)?.code || 0);
  return (
    status === 503 ||
    status === 429 ||
    status === 502 ||
    status === 504 ||
    text.includes('503') ||
    text.includes('unavailable') ||
    text.includes('high demand') ||
    text.includes('overloaded') ||
    text.includes('try again later') ||
    text.includes('temporarily') ||
    text.includes('resource_exhausted') ||
    text.includes('429') ||
    text.includes('rate limit') ||
    text.includes('tempo limite') ||
    text.includes('abort')
  );
}

export function isPayloadOrTokenLimitError(err: unknown): boolean {
  const text = extractErrorText(err).toLowerCase();
  const status = Number((err as any)?.status || (err as any)?.code || 0);
  return (
    status === 413 ||
    text.includes('413') ||
    text.includes('payload') ||
    text.includes('too large') ||
    text.includes('token count') ||
    text.includes('tokens per minute') ||
    text.includes('request entity') ||
    text.includes('context length') ||
    text.includes('exceeds the maximum') ||
    text.includes('request_too_large')
  );
}

export function isAuthOrInvalidKeyError(err: unknown): boolean {
  const text = extractErrorText(err).toLowerCase();
  return (
    text.includes('api_key_invalid') ||
    text.includes('permission_denied') ||
    text.includes('invalid api key') ||
    text.includes('unauthorized') ||
    text.includes('[401]') ||
    text.includes('http 401') ||
    text.includes('[403]')
  );
}

export function formatClientGeminiError(err: unknown): string {
  const extracted = extractErrorText(err);
  const lower = extracted.toLowerCase();

  if (isAuthOrInvalidKeyError(err)) {
    return 'Chave de IA inválida ou sem permissão. Confira na aba "Chaves de IA".';
  }
  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand') || lower.includes('overloaded')) {
    return 'Todas as chaves/modelos ativos estão com pico temporário de acesso (erro 503). As partes já analisadas ficaram salvas — aguarde ~15s ou adicione uma Chave Reserva e clique em Continuar.';
  }
  if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('quota') || lower.includes('rate limit')) {
    return 'Cota gratuita atingida nas chaves disponíveis. As partes concluídas foram salvas — aguarde ~20s ou adicione uma Chave Reserva e clique em Continuar.';
  }
  if (isPayloadOrTokenLimitError(err)) {
    return 'Esta rota de IA atingiu limite de tokens no momento. Tente novamente ou use uma chave alternativa — o progresso salvo continua intacto.';
  }
  return extracted || 'Falha ao processar análise com a IA.';
}

function extractJsonObjectFromText(rawText: string): any {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) {
    throw new Error('A IA retornou resposta vazia.');
  }
  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      return JSON.parse(match[0]);
    }
    throw new Error('A IA retornou uma resposta fora do formato JSON esperado.');
  }
}

// Per-key model discovery caches (5 min TTL)
const geminiModelCache = new Map<string, { ts: number; models: string[] }>();
const groqModelCache = new Map<string, { ts: number; models: string[] }>();
let openRouterModelCache: { ts: number; models: string[] } | null = null;

function rankBrowserGeminiModels(rawModels: any[]): string[] {
  const excluded = ['embedding', 'tts', 'transcribe', 'live', 'image', 'banana', 'lyria', 'veo', 'omni', 'decision', 'deep-research', 'robotics', 'computer-use', 'gemini-1.', 'gemini-2.0', 'thinking', '-pro', 'carbon', 'neon', 'argon'];
  const preferred = ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.1-flash-lite-preview', 'gemma-4-31b-it', 'gemini-3.8-flash', 'gemini-4-hydrogen'];
  const valid: string[] = [];
  for (const m of rawModels || []) {
    const methods: string[] = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
    if (!methods.includes('generateContent')) continue;
    const clean = String(m?.name || '').replace(/^models\//, '').trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (!lower.startsWith('gemini-') && !lower.startsWith('gemma-4-')) continue;
    if (excluded.some((kw) => lower.includes(kw))) continue;
    valid.push(clean);
  }
  const uniq = Array.from(new Set(valid));
  uniq.sort((a, b) => {
    const ia = preferred.indexOf(a);
    const ib = preferred.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return b.localeCompare(a);
  });
  return uniq.length > 0 ? uniq.slice(0, 8) : [...DEFAULT_GEMINI_FALLBACK];
}

async function discoverGeminiModelsDirect(userApiKey: string): Promise<string[]> {
  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 6500);
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', {
      method: 'GET',
      headers: { 'x-goog-api-key': userApiKey },
      signal: ctrl.signal,
    });
    window.clearTimeout(timer);
    if (!res.ok) return [...DEFAULT_GEMINI_FALLBACK];
    const data = await res.json().catch(() => ({}));
    return rankBrowserGeminiModels(data?.models || []);
  } catch {
    return [...DEFAULT_GEMINI_FALLBACK];
  }
}

async function discoverGeminiModelsForKey(apiKey: string): Promise<string[]> {
  const trimmed = apiKey.trim();
  const useServerKey = !trimmed || trimmed === SERVER_GEMINI_KEY_TOKEN;
  const cacheKey = useServerKey ? SERVER_GEMINI_KEY_TOKEN : trimmed;
  const cacheHit = geminiModelCache.get(cacheKey);
  if (cacheHit && Date.now() - cacheHit.ts < 5 * 60 * 1000) {
    return cacheHit.models;
  }

  const health = await getServerHealthStatus();
  if (!health.hasServer && !useServerKey) {
    const directModels = await discoverGeminiModelsDirect(trimmed);
    geminiModelCache.set(cacheKey, { ts: Date.now(), models: directModels });
    return directModels;
  }

  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 7000);
    const res = await fetch('./api/ai/gemini/discover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        useServerKey,
        apiKey: useServerKey ? undefined : trimmed,
      }),
      signal: ctrl.signal,
    });
    window.clearTimeout(timer);

    const ctype = (res.headers.get('content-type') || '').toLowerCase();
    if ((!res.ok || !ctype.includes('application/json')) && !useServerKey && (res.status === 404 || res.status === 405 || !ctype.includes('application/json'))) {
      const directModels = await discoverGeminiModelsDirect(trimmed);
      geminiModelCache.set(cacheKey, { ts: Date.now(), models: directModels });
      return directModels;
    }

    if (!res.ok) return [...DEFAULT_GEMINI_FALLBACK];
    const data = await res.json().catch(() => ({}));
    const result: string[] = Array.isArray(data?.models) && data.models.length > 0
      ? data.models
      : [...DEFAULT_GEMINI_FALLBACK];
    geminiModelCache.set(cacheKey, { ts: Date.now(), models: result });
    return result;
  } catch {
    if (!useServerKey) {
      return discoverGeminiModelsDirect(trimmed);
    }
    return [...DEFAULT_GEMINI_FALLBACK];
  }
}

const GROQ_EXCLUDED_TEXT_ONLY = [
  'whisper',
  'tts',
  'orpheus',
  'guard',
  'embed',
  'compound',
  'deepseek',
  'llama-3.3',
  'llama-3.1',
  'llama3-',
  'mixtral',
  'gpt-oss',
  'allam',
];

function scoreGroqVisionModel(modelObj: any): number {
  const id = String(modelObj?.id || '').toLowerCase();
  if (!id || GROQ_EXCLUDED_TEXT_ONLY.some((kw) => id.includes(kw))) return -1;

  const hasVisionFlag =
    modelObj?.vision === true ||
    modelObj?.capabilities?.vision === true ||
    (Array.isArray(modelObj?.input_modalities) && modelObj.input_modalities.includes('image'));

  if (id === 'qwen/qwen3.8-27b') return 1;
  if (id.includes('qwen') && (id.includes('vl') || id.includes('3.8'))) return 2;
  if (hasVisionFlag) return 3;
  if (id.includes('vision') || id.includes('-vl') || id.includes('pixtral')) return 4;
  if (id.includes('llama-4')) return 5;
  if (id.includes('kimi') || id.includes('gemma-3')) return 6;
  return -1;
}

async function discoverGroqVisionModels(apiKey: string): Promise<string[]> {
  const trimmed = apiKey.trim();
  const cached = groqModelCache.get(trimmed);
  if (cached && Date.now() - cached.ts < 5 * 60 * 1000) {
    return cached.models;
  }

  const fallback = ['meta-llama/llama-4-scout-17b-16e-instruct', 'qwen/qwen3.8-27b'];
  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${trimmed}` },
      signal: ctrl.signal,
    });
    window.clearTimeout(timer);
    if (!res.ok) return fallback;
    const data = await res.json().catch(() => ({}));
    const list: any[] = Array.isArray(data?.data) ? data.data : [];
    const scored = list
      .filter((m) => m?.active !== false)
      .map((m) => ({ id: String(m?.id || ''), rank: scoreGroqVisionModel(m) }))
      .filter((x) => x.rank > 0 && x.id)
      .sort((a, b) => a.rank - b.rank)
      .map((x) => x.id);

    const unique = Array.from(new Set(scored)).slice(0, 4);
    groqModelCache.set(trimmed, { ts: Date.now(), models: unique });
    return unique;
  } catch {
    return fallback;
  }
}

async function discoverOpenRouterVisionModels(): Promise<string[]> {
  if (openRouterModelCache && Date.now() - openRouterModelCache.ts < 5 * 60 * 1000) {
    return openRouterModelCache.models;
  }
  const fallback = [
    'google/gemma-3-27b-it:free',
    'qwen/qwen2.5-vl-72b-instruct:free',
    'nvidia/nemotron-nano-12b-v2-vl:free',
    'openrouter/free',
  ];
  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch('https://openrouter.ai/api/v1/models', { signal: ctrl.signal });
    window.clearTimeout(timer);
    if (!res.ok) return fallback;
    const data = await res.json().catch(() => ({}));
    const list: any[] = Array.isArray(data?.data) ? data.data : [];
    const freeVision = list
      .filter((m) => {
        const id = String(m?.id || '');
        const mods: string[] = Array.isArray(m?.architecture?.input_modalities)
          ? m.architecture.input_modalities
          : [];
        return id.endsWith(':free') && mods.includes('image');
      })
      .map((m) => String(m.id))
      .sort((a, b) => {
        const rank = (id: string) =>
          id.includes('gemma-3-27b') ? 0 : id.includes('qwen') && id.includes('vl') ? 1 : id.includes('gemma') ? 2 : 3;
        return rank(a) - rank(b);
      })
      .slice(0, 4);

    const combined = Array.from(new Set([...freeVision, 'openrouter/free']));
    openRouterModelCache = { ts: Date.now(), models: combined };
    return combined;
  } catch {
    return fallback;
  }
}

async function validateGeminiKeyDirect(
  apiKey: string
): Promise<{ valid: boolean; message: string; quotaWarning?: boolean }> {
  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 7000);
    const checkRes = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', {
      method: 'GET',
      headers: { 'x-goog-api-key': apiKey },
      signal: ctrl.signal,
    });
    window.clearTimeout(timer);
    if (checkRes.ok) {
      return { valid: true, message: 'Chave Google Gemini conectada (modo direto)!' };
    }
    const errData: any = await checkRes.json().catch(() => ({}));
    const errMsg = String(errData?.error?.message || '');
    if (checkRes.status === 429 || errMsg.includes('RESOURCE_EXHAUSTED')) {
      return { valid: true, quotaWarning: true, message: 'Chave válida! Cota temporariamente ocupada.' };
    }
    if (checkRes.status === 503) {
      return { valid: true, quotaWarning: true, message: 'Chave Gemini reconhecida (pico 503 no Google).' };
    }
    return { valid: false, message: errMsg || 'Chave Gemini inválida ou sem permissão.' };
  } catch {
    return { valid: false, message: 'Falha de conexão ao validar chave Gemini.' };
  }
}

async function validateGeminiKeyViaServer(
  rawKey: string
): Promise<{ valid: boolean; message: string; quotaWarning?: boolean }> {
  const apiKey = rawKey.trim();
  const useServerKey = !apiKey || apiKey === SERVER_GEMINI_KEY_TOKEN;
  if (!useServerKey && (apiKey.length < 16 || /\s/.test(apiKey))) {
    return { valid: false, message: 'Chave Gemini inválida ou incompleta.' };
  }

  const health = await getServerHealthStatus();
  if (!health.hasServer) {
    if (useServerKey) {
      return { valid: false, message: 'Servidor offline e nenhuma chave Gemini pessoal informada.' };
    }
    return validateGeminiKeyDirect(apiKey);
  }

  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 7500);
    const r = await fetch('./api/ai/validate-key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        useServerKey,
        apiKey: useServerKey ? undefined : apiKey,
      }),
      signal: ctrl.signal,
    });
    window.clearTimeout(timer);
    const ctype = (r.headers.get('content-type') || '').toLowerCase();
    if ((!ctype.includes('application/json') || r.status === 404 || r.status === 405) && !useServerKey) {
      return validateGeminiKeyDirect(apiKey);
    }
    if (!ctype.includes('application/json')) {
      return { valid: false, message: 'Servidor indisponível para validar a chave Gemini.' };
    }
    const json = await r.json();
    return {
      valid: Boolean(json?.valid),
      message: json?.message || (json?.valid ? 'Chave Gemini conectada!' : 'Chave inválida.'),
      quotaWarning: Boolean(json?.quotaWarning),
    };
  } catch {
    if (!useServerKey) return validateGeminiKeyDirect(apiKey);
    return { valid: false, message: 'Falha de conexão com o servidor ao validar chave Gemini.' };
  }
}

export async function validateGroqKeyDirect(
  rawKey: string
): Promise<{ valid: boolean; message: string; quotaWarning?: boolean }> {
  const key = rawKey.trim();
  if (!key || key.length < 16 || /\s/.test(key)) {
    return { valid: false, message: 'Chave Groq inválida (começa com gsk_).' };
  }
  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 6500);
    const res = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${key}` },
      signal: ctrl.signal,
    });
    window.clearTimeout(timer);
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      const list: any[] = Array.isArray(data?.data) ? data.data : [];
      const visionIds = list
        .filter((m) => m?.active !== false && scoreGroqVisionModel(m) > 0)
        .map((m) => String(m.id));
      if (visionIds.length > 0) {
        return { valid: true, message: `Groq conectada (Vision: ${visionIds[0]}).` };
      }
      return {
        valid: true,
        quotaWarning: true,
        message: 'Groq conectada, mas sem modelo Vision listado no momento (use como reserva).',
      };
    }
    return { valid: false, message: `Chave Groq recusada (HTTP ${res.status}).` };
  } catch {
    return { valid: false, message: 'Falha de conexão com a API Groq.' };
  }
}

export async function validateOpenRouterKeyDirect(
  rawKey: string
): Promise<{ valid: boolean; message: string; quotaWarning?: boolean }> {
  const key = rawKey.trim();
  if (!key || key.length < 16 || /\s/.test(key)) {
    return { valid: false, message: 'Chave OpenRouter inválida (começa com sk-or-).' };
  }
  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 6500);
    const res = await fetch('https://openrouter.ai/api/v1/auth/key', {
      headers: { Authorization: `Bearer ${key}` },
      signal: ctrl.signal,
    });
    window.clearTimeout(timer);
    if (res.ok) {
      return { valid: true, message: 'OpenRouter conectada! Modelos gratuitos de visão prontos.' };
    }
    return { valid: false, message: `Chave OpenRouter recusada (HTTP ${res.status}).` };
  } catch {
    return { valid: false, message: 'Falha de conexão com a API OpenRouter.' };
  }
}

export async function validateAnyAiKey(
  rawKey: string,
  explicitProvider?: AiSlotProvider
): Promise<{ valid: boolean; provider: AiSlotProvider; message: string; quotaWarning?: boolean }> {
  const provider = explicitProvider || detectAiProviderFromKey(rawKey);
  if (provider === 'groq') {
    const res = await validateGroqKeyDirect(rawKey);
    return { ...res, provider };
  }
  if (provider === 'openrouter') {
    const res = await validateOpenRouterKeyDirect(rawKey);
    return { ...res, provider };
  }
  const serverRes = await validateGeminiKeyViaServer(rawKey);
  return { ...serverRes, provider: 'gemini' };
}

export async function loadStaticTeamGabarito(): Promise<{
  missionCount: number;
  photoCount: number;
  references: Record<string, FolderMissionReference>;
}> {
  const res = await fetch('./team-gabarito.json', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error('Arquivo estático do gabarito da equipe não encontrado.');
  }
  const raw = await res.json();
  const rawRefs: Record<string, any> = raw?.references || {};
  const hydrated: Record<string, FolderMissionReference> = {};
  let totalPhotos = 0;

  for (const code of Object.keys(rawRefs)) {
    const src = rawRefs[code];
    const ref: FolderMissionReference = {
      missionCode: code,
      completaFiles: [],
      parcialFiles: [],
      incompletaFiles: [],
      pointTiers: {},
    };

    const tiers = src?.pointTiers || {};
    for (const tierKey of Object.keys(tiers)) {
      const t = tiers[tierKey];
      const files: ReferencePhotoItem[] = (Array.isArray(t?.files) ? t.files : []).map((f: any) => ({
        name: String(f.name || 'foto.jpg'),
        url: String(f.base64 || f.url || ''),
        base64: f.base64 ? String(f.base64) : undefined,
        points: typeof f.points === 'number' ? f.points : Number(t?.points) || 0,
        tierLabel: String(f.tierLabel || t?.label || tierKey),
      }));

      ref.pointTiers![tierKey] = {
        label: String(t?.label || tierKey),
        points: Number(t?.points) || 0,
        files,
      };

      const state = classifyTierState(code, String(t?.label || tierKey), Number(t?.points) || 0);
      if (state === 'completa') ref.completaFiles.push(...files);
      else if (state === 'parcial') ref.parcialFiles.push(...files);
      else ref.incompletaFiles.push(...files);

      totalPhotos += files.length;
    }

    hydrated[code] = ref;
  }

  return {
    missionCount: Object.keys(hydrated).length,
    photoCount: totalPhotos,
    references: hydrated,
  };
}

/**
 * Compresses an uploaded smartphone photo to a crisp max-1280px JPEG so analysis is fast and payload-safe.
 */
async function compressPhotoForAnalysis(file: File, maxDim = 1280, quality = 0.82): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      try {
        let w = img.naturalWidth || img.width || 1280;
        let h = img.naturalHeight || img.height || 720;
        if (w > maxDim || h > maxDim) {
          if (w >= h) {
            h = Math.max(2, Math.round((h * maxDim) / w));
            w = maxDim;
          } else {
            w = Math.max(2, Math.round((w * maxDim) / h));
            h = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas indisponível');
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        URL.revokeObjectURL(url);
        resolve(dataUrl.split(';base64,')[1] || '');
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Não foi possível abrir a imagem selecionada.'));
    };
    img.src = url;
  });
}

export function probeBrowserVideoDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    const url = URL.createObjectURL(file);
    let finished = false;
    const done = (dur: number) => {
      if (finished) return;
      finished = true;
      URL.revokeObjectURL(url);
      video.removeAttribute('src');
      resolve(Number.isFinite(dur) && dur > 0 ? dur : 0);
    };
    const handleMeta = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        done(video.duration);
        return;
      }
      // Handle WebM/Android recordings with Infinity duration metadata
      if (video.duration === Infinity) {
        video.ontimeupdate = () => {
          video.ontimeupdate = null;
          const resolvedDur =
            Number.isFinite(video.duration) && video.duration > 0 ? video.duration : video.currentTime;
          video.currentTime = 0;
          done(resolvedDur);
        };
        try {
          video.currentTime = 1e6;
        } catch {
          done(0);
        }
      }
    };
    video.onloadedmetadata = handleMeta;
    video.ondurationchange = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        done(video.duration);
      }
    };
    video.onerror = () => done(0);
    window.setTimeout(() => done(0), 10000);
    video.src = url;
  });
}

function isCanvasFrameMostlyBlack(ctx: CanvasRenderingContext2D, w: number, h: number): boolean {
  try {
    const sampleW = Math.min(32, w);
    const sampleH = Math.min(24, h);
    const data = ctx.getImageData(0, 0, sampleW, sampleH).data;
    // Actually sample across the full frame using step
    const full = ctx.getImageData(0, 0, w, h).data;
    const stepX = Math.max(1, Math.floor(w / 12));
    const stepY = Math.max(1, Math.floor(h / 9));
    let maxVal = 0;
    for (let y = 0; y < h; y += stepY) {
      for (let x = 0; x < w; x += stepX) {
        const idx = (y * w + x) * 4;
        const m = Math.max(full[idx], full[idx + 1], full[idx + 2]);
        if (m > maxVal) maxVal = m;
        if (maxVal >= 12) return false;
      }
    }
    void data;
    return maxVal < 12;
  } catch {
    return false;
  }
}

async function extractVideoSegmentKeyframes(
  file: File,
  startSec: number,
  endSec: number,
  targetFrames: number,
  signal?: AbortSignal,
  targetWidth = 800,
  jpegQuality = 0.8
): Promise<Array<{ timestampSec: number; base64Data: string }>> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';

    const objectUrl = URL.createObjectURL(file);
    const frames: Array<{ timestampSec: number; base64Data: string }> = [];
    let settled = false;

    const cleanup = () => {
      URL.revokeObjectURL(objectUrl);
      video.removeAttribute('src');
      video.load();
    };

    if (signal?.aborted) {
      cleanup();
      reject(new Error('ABORTED'));
      return;
    }

    const abortHandler = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('ABORTED'));
    };
    signal?.addEventListener('abort', abortHandler, { once: true });

    let started = false;

    const loadGuardTimer = window.setTimeout(() => {
      if (settled || started) return;
      settled = true;
      signal?.removeEventListener('abort', abortHandler);
      cleanup();
      reject(new Error('O navegador demorou para abrir este vídeo (>25s). Tente outro formato MP4 padrão.'));
    }, 25000);

    video.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(loadGuardTimer);
      signal?.removeEventListener('abort', abortHandler);
      cleanup();
      reject(new Error('O navegador não conseguiu decodificar este vídeo (codec não suportado). Tente MP4 H.264.'));
    };

    const runExtraction = async () => {
      if (settled || started) return;
      if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) return;
      started = true;
      window.clearTimeout(loadGuardTimer);
      try {
        // Wake up hardware decoder on mobile/desktop Chrome & Safari with a tiny muted play/pause pulse
        try {
          await video.play();
          video.pause();
        } catch {
          // autoplay policy may block in background tabs; seek still works
        }

        const probedDur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        const safeDur = Math.max(1, probedDur || endSec || 30);
        const rawStart = Math.max(0, Math.min(startSec, safeDur - 0.5));
        const clampedStart = rawStart === 0 && safeDur > 2 ? 0.12 : rawStart;
        const clampedEnd = Math.max(clampedStart + 0.5, Math.min(endSec, safeDur));
        const span = clampedEnd - clampedStart;

        const frameCount = Math.max(2, Math.min(targetFrames, Math.ceil(span / 1.5) + 1));
        const step = frameCount > 1 ? span / (frameCount - 1) : 0;

        const srcW = video.videoWidth || 640;
        const srcH = video.videoHeight || 360;
        const targetW = Math.min(targetWidth, srcW);
        const targetH = Math.max(2, Math.round((srcH * targetW) / srcW));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('Canvas indisponível para extrair quadros.');

        let nonBlackCount = 0;
        for (let i = 0; i < frameCount; i++) {
          if (signal?.aborted) throw new Error('ABORTED');
          const t = Math.min(safeDur - 0.12, clampedStart + i * step);

          if (Math.abs(video.currentTime - t) < 0.04) {
            await new Promise((r) => window.setTimeout(r, 60));
          } else {
            await new Promise<void>((resSeek) => {
              let done = false;
              const finishSeek = () => {
                if (done) return;
                done = true;
                video.removeEventListener('seeked', finishSeek);
                resSeek();
              };
              video.addEventListener('seeked', finishSeek, { once: true });
              video.currentTime = t;
              window.setTimeout(finishSeek, 1800);
            });
            await new Promise((r) => window.setTimeout(r, 30));
          }

          ctx.drawImage(video, 0, 0, targetW, targetH);
          if (isCanvasFrameMostlyBlack(ctx, targetW, targetH)) {
            await new Promise((r) => window.setTimeout(r, 120));
            ctx.drawImage(video, 0, 0, targetW, targetH);
          }
          if (!isCanvasFrameMostlyBlack(ctx, targetW, targetH)) {
            nonBlackCount++;
          }

          const dataUrl = canvas.toDataURL('image/jpeg', jpegQuality);
          const b64 = dataUrl.split(';base64,')[1] || '';
          if (b64) {
            frames.push({ timestampSec: t, base64Data: b64 });
          }
        }

        if (frames.length === 0 || nonBlackCount === 0) {
          throw new Error(
            'Não foi possível capturar imagem nítida deste vídeo no navegador (quadros pretos/codec incompatível). Converta para MP4 H.264 ou envie uma foto final da mesa.'
          );
        }

        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', abortHandler);
        cleanup();
        resolve(frames);
      } catch (err) {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', abortHandler);
        cleanup();
        reject(err);
      }
    };

    video.onloadeddata = () => {
      void runExtraction();
    };
    video.oncanplay = () => {
      void runExtraction();
    };
    video.onloadedmetadata = () => {
      void runExtraction();
    };
    video.src = objectUrl;
    video.load();
    if (video.readyState >= 2) {
      void runExtraction();
    }
  });
}

/**
 * Extracts keyframes across ALL uncached segments of a >1-minute video in ONE single video load/decoder session
 * so long 2m30s-5m00s videos don't re-decode from scratch for every part.
 */
async function extractVideoSegmentKeyframesBatch(
  file: File,
  tasks: Array<{ key: string; startSec: number; endSec: number; targetFrames: number }>,
  signal?: AbortSignal,
  targetWidth = 720,
  jpegQuality = 0.76,
  onTaskStart?: (taskIndex: number, totalTasks: number) => void
): Promise<Map<string, Array<{ timestampSec: number; base64Data: string }>>> {
  if (tasks.length === 0) return new Map();

  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';

    const objectUrl = URL.createObjectURL(file);
    let settled = false;

    const cleanup = () => {
      URL.revokeObjectURL(objectUrl);
      video.removeAttribute('src');
      video.load();
    };

    if (signal?.aborted) {
      cleanup();
      reject(new Error('ABORTED'));
      return;
    }

    const abortHandler = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('ABORTED'));
    };
    signal?.addEventListener('abort', abortHandler, { once: true });

    let started = false;
    let zeroTrackTimer: number | null = null;
    const clearTimers = () => {
      window.clearTimeout(loadGuardTimer);
      if (zeroTrackTimer !== null) {
        window.clearTimeout(zeroTrackTimer);
        zeroTrackTimer = null;
      }
    };

    const loadGuardTimer = window.setTimeout(() => {
      if (settled || started) return;
      settled = true;
      clearTimers();
      signal?.removeEventListener('abort', abortHandler);
      cleanup();
      reject(new Error('O navegador demorou para abrir este vídeo (>12s). Usando conversor do servidor.'));
    }, 12000);

    video.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimers();
      signal?.removeEventListener('abort', abortHandler);
      cleanup();
      reject(new Error('O navegador não conseguiu decodificar este vídeo (codec não suportado).'));
    };

    const runBatch = async () => {
      if (settled || started) return;
      if (video.readyState >= 1 && (video.videoWidth <= 0 || video.videoHeight <= 0) && zeroTrackTimer === null) {
        zeroTrackTimer = window.setTimeout(() => {
          if (settled || started) return;
          if (video.videoWidth <= 0 || video.videoHeight <= 0) {
            settled = true;
            clearTimers();
            signal?.removeEventListener('abort', abortHandler);
            cleanup();
            reject(new Error('Codec de vídeo sem imagem visível no navegador (videoWidth=0).'));
          }
        }, 2500);
      }
      if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) return;
      started = true;
      clearTimers();

      try {
        try {
          await video.play();
          video.pause();
        } catch {
          // ignore autoplay block
        }

        const probedDur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        const maxTaskEnd = Math.max(...tasks.map((t) => t.endSec), 30);
        const safeDur = Math.max(1, probedDur || maxTaskEnd);

        const srcW = video.videoWidth || 640;
        const srcH = video.videoHeight || 360;
        const targetW = Math.min(targetWidth, srcW);
        const targetH = Math.max(2, Math.round((srcH * targetW) / srcW));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('Canvas indisponível para extrair quadros.');

        const resultMap = new Map<string, Array<{ timestampSec: number; base64Data: string }>>();
        let nonBlackTotal = 0;

        for (let tIdx = 0; tIdx < tasks.length; tIdx++) {
          if (signal?.aborted) throw new Error('ABORTED');
          onTaskStart?.(tIdx, tasks.length);

          const task = tasks[tIdx];
          const rawStart = Math.max(0, Math.min(task.startSec, safeDur - 0.5));
          const clampedStart = rawStart === 0 && safeDur > 2 ? 0.12 : rawStart;
          const clampedEnd = Math.max(clampedStart + 0.5, Math.min(task.endSec, safeDur));
          const span = clampedEnd - clampedStart;

          const frameCount = Math.max(2, Math.min(task.targetFrames, Math.ceil(span / 1.5) + 1));
          const step = frameCount > 1 ? span / (frameCount - 1) : 0;
          const segFrames: Array<{ timestampSec: number; base64Data: string }> = [];

          for (let i = 0; i < frameCount; i++) {
            if (signal?.aborted) throw new Error('ABORTED');
            const seekT = Math.min(safeDur - 0.12, clampedStart + i * step);

            if (Math.abs(video.currentTime - seekT) < 0.04) {
              await new Promise((r) => window.setTimeout(r, 45));
            } else {
              await new Promise<void>((resSeek) => {
                let done = false;
                const finishSeek = () => {
                  if (done) return;
                  done = true;
                  video.removeEventListener('seeked', finishSeek);
                  resSeek();
                };
                video.addEventListener('seeked', finishSeek, { once: true });
                video.currentTime = seekT;
                window.setTimeout(finishSeek, 1800);
              });
              await new Promise((r) => window.setTimeout(r, 25));
            }

            ctx.drawImage(video, 0, 0, targetW, targetH);
            if (isCanvasFrameMostlyBlack(ctx, targetW, targetH)) {
              await new Promise((r) => window.setTimeout(r, 110));
              ctx.drawImage(video, 0, 0, targetW, targetH);
            }
            if (!isCanvasFrameMostlyBlack(ctx, targetW, targetH)) {
              nonBlackTotal++;
            }

            const dataUrl = canvas.toDataURL('image/jpeg', jpegQuality);
            const b64 = dataUrl.split(';base64,')[1] || '';
            if (b64) {
              segFrames.push({ timestampSec: seekT, base64Data: b64 });
            }
          }

          resultMap.set(task.key, segFrames);
        }

        if (nonBlackTotal === 0) {
          throw new Error(
            'Não foi possível capturar imagem nítida deste vídeo no navegador (quadros pretos/codec incompatível). Converta para MP4 H.264 ou envie fotos da mesa.'
          );
        }

        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', abortHandler);
        cleanup();
        resolve(resultMap);
      } catch (err) {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', abortHandler);
        cleanup();
        reject(err);
      }
    };

    video.onloadeddata = () => void runBatch();
    video.oncanplay = () => void runBatch();
    video.onloadedmetadata = () => void runBatch();
    video.src = objectUrl;
    video.load();
    if (video.readyState >= 2) void runBatch();
  });
}

async function extractVideoFramesViaServer(params: {
  file: File;
  trimStartSec?: number;
  trimEndSec?: number;
  fallbackDurationSec?: number;
  captureMode: CaptureAnalysisMode;
  signal?: AbortSignal;
  onProgress: (percent: number, message: string) => void;
}): Promise<{
  durationSec: number;
  segments: Array<{
    index: number;
    startSec: number;
    endSec: number;
    frames: Array<{ timestampSec: number; base64Data: string }>;
  }>;
}> {
  const { file, trimStartSec = 0, trimEndSec = 0, fallbackDurationSec = 0, captureMode, signal, onProgress } = params;
  const DIRECT_LIMIT_BYTES = 16 * 1024 * 1024;
  const CHUNK_SIZE_BYTES = 4 * 1024 * 1024;

  const abortCheck = () => {
    if (signal?.aborted) throw new Error('ABORTED');
  };

  let response: Response;
  const ctrl = new AbortController();
  const relay = () => ctrl.abort();
  signal?.addEventListener('abort', relay, { once: true });
  const timeoutId = window.setTimeout(() => ctrl.abort(), 150000);

  try {
    if (file.size <= DIRECT_LIMIT_BYTES) {
      onProgress(20, 'Extraindo quadros no servidor FFmpeg (compatibilidade universal)...');
      const fd = new FormData();
      fd.append('media', file);
      fd.append('trimStartSec', String(trimStartSec));
      fd.append('trimEndSec', String(trimEndSec));
      fd.append('fallbackDurationSec', String(fallbackDurationSec));
      fd.append('captureMode', captureMode);
      response = await fetch('./api/video/extract-frames', {
        method: 'POST',
        body: fd,
        signal: ctrl.signal,
      });
    } else {
      abortCheck();
      onProgress(18, 'Preparando envio seguro do vídeo para o servidor FFmpeg...');
      const initRes = await fetch('./api/ai/upload/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: file.name || 'video.mp4',
          mimeType: file.type || 'video/mp4',
        }),
        signal: ctrl.signal,
      });
      const initJson = await initRes.json().catch(() => ({}));
      if (!initRes.ok || !initJson?.uploadId) {
        throw new Error(initJson?.error || 'Falha ao iniciar envio do vídeo para o servidor.');
      }

      const uploadId = String(initJson.uploadId);
      const totalBytes = file.size;
      let offset = 0;
      while (offset < totalBytes) {
        abortCheck();
        const end = Math.min(totalBytes, offset + CHUNK_SIZE_BYTES);
        const slice = file.slice(offset, end);
        const pctSend = 18 + Math.round((offset / Math.max(1, totalBytes)) * 8);
        const mbSent = Math.round((offset / (1024 * 1024)) * 10) / 10;
        const mbTot = Math.round((totalBytes / (1024 * 1024)) * 10) / 10;
        onProgress(pctSend, `Enviando vídeo ao servidor FFmpeg (${mbSent}/${mbTot} MB)...`);

        const chunkFd = new FormData();
        chunkFd.append('uploadId', uploadId);
        chunkFd.append('chunk', slice, `chunk_${offset}.bin`);

        const chunkRes = await fetch('./api/ai/upload/chunk', {
          method: 'POST',
          body: chunkFd,
          signal: ctrl.signal,
        });
        const chunkJson = await chunkRes.json().catch(() => ({}));
        if (!chunkRes.ok) {
          throw new Error(chunkJson?.error || 'Falha ao enviar parte do vídeo para FFmpeg.');
        }
        offset = end;
      }

      onProgress(28, 'Decodificando vídeo com FFmpeg no servidor...');
      response = await fetch('./api/video/extract-frames', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uploadId,
          trimStartSec,
          trimEndSec,
          fallbackDurationSec,
          captureMode,
        }),
        signal: ctrl.signal,
      });
    }

    const data = await response.json().catch(() => ({}));
    if (!response.ok || !Array.isArray(data?.segments) || data.segments.length === 0) {
      throw new Error(data?.error || `Falha ao extrair quadros do vídeo no servidor (HTTP ${response.status}).`);
    }

    return {
      durationSec: Number(data.durationSec) || fallbackDurationSec || 30,
      segments: data.segments,
    };
  } catch (err: any) {
    if (signal?.aborted) throw new Error('ABORTED');
    if (err?.name === 'AbortError') {
      throw new Error('Tempo limite excedido ao processar vídeo no servidor FFmpeg.');
    }
    throw err;
  } finally {
    window.clearTimeout(timeoutId);
    signal?.removeEventListener('abort', relay);
  }
}

interface PreparedServerSegmentInfo {
  index: number;
  startSec: number;
  endSec: number;
  hasVideoClip: boolean;
  mp4SizeBytes: number;
  keyframes: Array<{ timestampSec: number; base64Data: string }>;
}

async function prepareVideoOnServer(params: {
  file: File;
  trimStartSec?: number;
  trimEndSec?: number;
  fallbackDurationSec?: number;
  captureMode: CaptureAnalysisMode;
  signal?: AbortSignal;
  onProgress: (percent: number, message: string) => void;
}): Promise<{
  sessionId: string;
  durationSec: number;
  segments: PreparedServerSegmentInfo[];
}> {
  const { file, trimStartSec = 0, trimEndSec = 0, fallbackDurationSec = 0, captureMode, signal, onProgress } = params;
  const DIRECT_LIMIT_BYTES = 16 * 1024 * 1024;
  const CHUNK_SIZE_BYTES = 4 * 1024 * 1024;

  const abortCheck = () => {
    if (signal?.aborted) throw new Error('ABORTED');
  };

  let response: Response;
  const ctrl = new AbortController();
  const relay = () => ctrl.abort();
  signal?.addEventListener('abort', relay, { once: true });
  const timeoutId = window.setTimeout(() => ctrl.abort(), 240000);

  try {
    if (file.size <= DIRECT_LIMIT_BYTES) {
      onProgress(20, 'Preparando vídeo real + quadros HD no servidor FFmpeg...');
      const fd = new FormData();
      fd.append('media', file);
      fd.append('trimStartSec', String(trimStartSec));
      fd.append('trimEndSec', String(trimEndSec));
      fd.append('fallbackDurationSec', String(fallbackDurationSec));
      fd.append('captureMode', captureMode);
      response = await fetch('./api/video/prepare-analysis', {
        method: 'POST',
        body: fd,
        signal: ctrl.signal,
      });
    } else {
      abortCheck();
      onProgress(18, 'Preparando envio em partes seguras para o servidor FFmpeg...');
      const initRes = await fetch('./api/ai/upload/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: file.name || 'video.mp4',
          mimeType: file.type || 'video/mp4',
        }),
        signal: ctrl.signal,
      });
      const initJson = await initRes.json().catch(() => ({}));
      if (!initRes.ok || !initJson?.uploadId) {
        throw new Error(initJson?.error || 'Falha ao iniciar envio do vídeo para o servidor.');
      }

      const uploadId = String(initJson.uploadId);
      const totalBytes = file.size;
      let offset = 0;
      while (offset < totalBytes) {
        abortCheck();
        const end = Math.min(totalBytes, offset + CHUNK_SIZE_BYTES);
        const slice = file.slice(offset, end);
        const pctSend = 18 + Math.round((offset / Math.max(1, totalBytes)) * 8);
        const mbSent = Math.round((offset / (1024 * 1024)) * 10) / 10;
        const mbTot = Math.round((totalBytes / (1024 * 1024)) * 10) / 10;
        onProgress(pctSend, `Enviando vídeo ao servidor FFmpeg (${mbSent}/${mbTot} MB)...`);

        const chunkFd = new FormData();
        chunkFd.append('uploadId', uploadId);
        chunkFd.append('chunk', slice, `chunk_${offset}.bin`);

        const chunkRes = await fetch('./api/ai/upload/chunk', {
          method: 'POST',
          body: chunkFd,
          signal: ctrl.signal,
        });
        const chunkJson = await chunkRes.json().catch(() => ({}));
        if (!chunkRes.ok) {
          throw new Error(chunkJson?.error || 'Falha ao enviar parte do vídeo para FFmpeg.');
        }
        offset = end;
      }

      onProgress(28, 'Gerando clipes MP4 + quadros em alta definição no FFmpeg...');
      response = await fetch('./api/video/prepare-analysis', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uploadId,
          trimStartSec,
          trimEndSec,
          fallbackDurationSec,
          captureMode,
        }),
        signal: ctrl.signal,
      });
    }

    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data?.sessionId || !Array.isArray(data?.segments) || data.segments.length === 0) {
      throw new Error(data?.error || `Falha ao preparar vídeo para análise (HTTP ${response.status}).`);
    }

    return {
      sessionId: String(data.sessionId),
      durationSec: Number(data.durationSec) || fallbackDurationSec || 30,
      segments: data.segments,
    };
  } catch (err: any) {
    if (signal?.aborted) throw new Error('ABORTED');
    if (err?.name === 'AbortError') {
      throw new Error('Tempo limite excedido ao preparar vídeo no servidor FFmpeg.');
    }
    throw err;
  } finally {
    window.clearTimeout(timeoutId);
    signal?.removeEventListener('abort', relay);
  }
}

async function stitchLabeledImagesIntoGrid(
  items: Array<{ label: string; base64Data: string }>,
  cols = 2,
  cellWidth = 620,
  jpegQuality = 0.8
): Promise<string> {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0].base64Data;

  const effectiveCols = Math.min(cols, items.length);
  const rows = Math.max(1, Math.ceil(items.length / effectiveCols));
  const loadedImgs = await Promise.all(
    items.map(
      (item) =>
        new Promise<{ img: HTMLImageElement; label: string }>((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve({ img, label: item.label });
          img.onerror = () => reject(new Error('Falha ao combinar imagens para análise.'));
          img.src = `data:image/jpeg;base64,${item.base64Data}`;
        })
    )
  );

  const firstImg = loadedImgs[0]?.img;
  const aspect = firstImg && firstImg.naturalWidth > 0 ? firstImg.naturalHeight / firstImg.naturalWidth : 9 / 16;
  const cellHeight = Math.min(540, Math.max(160, Math.round(cellWidth * aspect)));

  const canvas = document.createElement('canvas');
  canvas.width = effectiveCols * cellWidth;
  canvas.height = rows * cellHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas indisponível para combinar imagens.');

  ctx.fillStyle = '#070b14';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  loadedImgs.forEach(({ img, label }, idx) => {
    const col = idx % effectiveCols;
    const row = Math.floor(idx / effectiveCols);
    const x = col * cellWidth;
    const y = row * cellHeight;
    ctx.drawImage(img, x, y, cellWidth, cellHeight);
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.55)';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, cellWidth - 2, cellHeight - 2);

    const shortLabel = label.slice(0, 34);
    ctx.font = 'bold 14px monospace';
    const textW = ctx.measureText(shortLabel).width;
    ctx.fillStyle = 'rgba(2, 6, 23, 0.86)';
    ctx.fillRect(x + 8, y + 8, textW + 14, 24);
    ctx.fillStyle = '#67e8f9';
    ctx.fillText(shortLabel, x + 15, y + 24);
  });

  const dataUrl = canvas.toDataURL('image/jpeg', jpegQuality);
  return dataUrl.split(';base64,')[1] || '';
}

async function cropEvidenceFromBase64(
  base64Jpeg: string,
  boundingBox?: [number, number, number, number]
): Promise<string | undefined> {
  if (typeof document === 'undefined' || !base64Jpeg) return undefined;
  const cleanB64 = base64Jpeg.includes(';base64,') ? base64Jpeg.split(';base64,')[1] : base64Jpeg;
  if (!cleanB64) return undefined;
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const iw = img.naturalWidth || img.width || 960;
        const ih = img.naturalHeight || img.height || 540;
        let sx = 0;
        let sy = 0;
        let sw = iw;
        let sh = ih;
        if (boundingBox && boundingBox.length === 4) {
          const [ymin, xmin, ymax, xmax] = boundingBox;
          const pad = 60;
          const pymin = Math.max(0, ymin - pad);
          const pxmin = Math.max(0, xmin - pad);
          const pymax = Math.min(1000, ymax + pad);
          const pxmax = Math.min(1000, xmax + pad);
          sx = Math.floor((pxmin / 1000) * iw);
          sy = Math.floor((pymin / 1000) * ih);
          sw = Math.max(120, Math.ceil(((pxmax - pxmin) / 1000) * iw));
          sh = Math.max(90, Math.ceil(((pymax - pymin) / 1000) * ih));
          if (sx + sw > iw) sx = Math.max(0, iw - sw);
          if (sy + sh > ih) sy = Math.max(0, ih - sh);
        }
        const maxOutW = 480;
        const scale = sw > maxOutW ? maxOutW / sw : 1;
        const dw = Math.max(160, Math.round(sw * scale));
        const dh = Math.max(90, Math.round(sh * scale));
        const canvas = document.createElement('canvas');
        canvas.width = dw;
        canvas.height = dh;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(undefined);
          return;
        }
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);
        resolve(canvas.toDataURL('image/jpeg', 0.78));
      } catch {
        resolve(undefined);
      }
    };
    img.onerror = () => resolve(undefined);
    img.src = `data:image/jpeg;base64,${cleanB64}`;
  });
}

async function attachVisualProofCrops(
  sanitized: SanitizedSegmentAnalysis,
  frameBase64List: string[],
  pass1MetaByCode: Map<string, { frameIndex?: number; boundingBox?: [number, number, number, number]; matRegion?: string }>
): Promise<SanitizedSegmentAnalysis> {
  if (!frameBase64List || frameBase64List.length === 0 || sanitized.missionsDetected.length === 0) {
    return sanitized;
  }
  const updated = await Promise.all(
    sanitized.missionsDetected.map(async (m) => {
      if (m.status === 'not_visible' || m.visibility === 'not_visible') return m;
      const p1 = pass1MetaByCode.get(m.missionCode);
      const chosenBox = m.boundingBox || p1?.boundingBox;
      const rawIdx =
        typeof m.frameIndex === 'number'
          ? m.frameIndex
          : typeof p1?.frameIndex === 'number'
          ? p1.frameIndex
          : frameBase64List.length - 1;
      const safeIdx = Math.max(0, Math.min(frameBase64List.length - 1, Math.round(rawIdx)));
      const sourceB64 = frameBase64List[safeIdx];
      const cropUrl = sourceB64 ? await cropEvidenceFromBase64(sourceB64, chosenBox) : undefined;
      return {
        ...m,
        matRegion: m.matRegion || p1?.matRegion,
        boundingBox: chosenBox,
        frameIndex: safeIdx,
        evidenceSnapshotBase64: cropUrl || m.evidenceSnapshotBase64,
      };
    })
  );
  return { ...sanitized, missionsDetected: updated };
}

function sanitizeSegmentOutput(
  rawParsed: any,
  allowedMissions: Array<{ code: string; maxScore: number; validScores?: number[]; name?: string }>,
  hasGabarito: boolean,
  trainingRulesApplied: number,
  informedCodes: string[],
  dockConfig: MatDockConfig = DEFAULT_MAT_DOCK_CONFIG,
  captureMode: 'full_round' | 'execution' = 'full_round',
  usedVideoClip = false,
  gabaritoIndexLabelsByCode: Record<string, string[]> = {},
  rulebookSourceLabel = 'Livro Oficial BIOGLOW'
): SanitizedSegmentAnalysis {
  const missionMap = new Map(allowedMissions.map((m) => [m.code.toUpperCase(), m]));
  const rawList = extractRawMissionsArray(rawParsed);
  const scoredCandidates = [];

  for (const item of rawList) {
    const code = normalizeMissionCode(item?.missionCode);
    if (!missionMap.has(code)) continue;

    const rawStatus = String(item?.status || '').toLowerCase();
    const rawScore = parseScoreNumber(item?.estimatedScore);
    const hasConditions = Array.isArray(item?.conditionsMet) && item.conditionsMet.length > 0;
    const hasUncertainties = Array.isArray(item?.uncertainties) && item.uncertainties.length > 0;
    if (
      rawStatus === 'not_attempted' &&
      rawScore <= 0 &&
      !hasConditions &&
      !hasUncertainties &&
      informedCodes.length === 0
    ) {
      continue;
    }

    const scored = evaluateMissionStageB(
      {
        missionCode: code,
        status: rawStatus,
        visualState: item?.visualState,
        visibility: item?.visibility,
        matRegion: item?.matRegion ? String(item.matRegion) : undefined,
        boundingBox: Array.isArray(item?.boundingBox) ? item.boundingBox : undefined,
        frameIndex: typeof item?.frameIndex === 'number' ? item.frameIndex : undefined,
        estimatedScore: rawScore,
        confidence: normalizeConfidencePercent(item?.confidence, hasGabarito ? 76 : 60),
        evidenceDescription: String(item?.evidenceDescription || '').trim(),
        conditionsMet: Array.isArray(item?.conditionsMet) ? item.conditionsMet : undefined,
        conditionsNotMet: Array.isArray(item?.conditionsNotMet) ? item.conditionsNotMet : undefined,
        uncertainties: Array.isArray(item?.uncertainties) ? item.uncertainties : undefined,
        referenceUsed: item?.referenceUsed ? String(item.referenceUsed) : undefined,
        gabaritoComparisonNotes: item?.gabaritoComparisonNotes ? String(item.gabaritoComparisonNotes) : undefined,
        gabaritoComparisonStatus: item?.gabaritoComparisonStatus ? String(item.gabaritoComparisonStatus) : undefined,
        equipmentTouching: item?.equipmentTouching === true,
        improvementSuggestion: item?.improvementSuggestion ? String(item.improvementSuggestion) : undefined,
        timestampEstimate: item?.timestampEstimate ? String(item.timestampEstimate) : undefined,
        needsVerification: Boolean(item?.needsVerification),
        verificationQuestion: item?.verificationQuestion ? String(item.verificationQuestion) : undefined,
        ruleReference: item?.ruleReference ? String(item.ruleReference) : undefined,
      },
      {
        allowedMissions,
        dockConfig,
        captureMode,
        hasGabarito,
        gabaritoIndexLabelsByCode,
        rulebookSourceLabel,
      }
    );

    scoredCandidates.push(scored);
  }

  const { visibleMissions, notVisibleMissions } = reconcileScopedMissions(
    scoredCandidates,
    informedCodes,
    rulebookSourceLabel
  );

  const computedTotalScore = visibleMissions.reduce((sum, m) => sum + (Number(m.estimatedScore) || 0), 0);
  const totalTimeSeconds = Math.max(0, Math.min(600, Math.round(parseScoreNumber(rawParsed?.totalTimeSeconds))));

  const robotActionsObserved = Array.isArray(rawParsed?.robotActionsObserved)
    ? rawParsed.robotActionsObserved.map((s: any) => String(s || '').trim()).filter(Boolean).slice(0, 12)
    : [];
  const matZonesAudit = String(rawParsed?.matZonesAudit || '').trim() || undefined;

  return {
    robotActionsObserved,
    matZonesAudit,
    estimatedTotalScore: computedTotalScore,
    totalTimeFormatted: String(rawParsed?.totalTimeFormatted || '00:00'),
    totalTimeSeconds,
    overallConfidence: normalizeConfidencePercent(rawParsed?.overallConfidence, hasGabarito ? 76 : 60),
    summary: String(rawParsed?.summary || 'Análise concluída.'),
    trajectoryNotes: String(rawParsed?.trajectoryNotes || ''),
    mechanismNotes: String(rawParsed?.mechanismNotes || ''),
    missionsDetected: visibleMissions as SanitizedMissionDetection[],
    notVisibleMissions: notVisibleMissions as SanitizedMissionDetection[],
    usedGabarito: hasGabarito,
    usedVideoClip: Boolean(usedVideoClip || rawParsed?.__usedVideoClip),
    trainingRulesApplied,
    gabaritoWarning: hasGabarito
      ? undefined
      : 'Análise feita pelo Livro de Regras BIOGLOW (sem fotos de gabarito). Confira antes de salvar.',
  };
}

// ============================================================================
// Persistent Resumable Checkpoints (Survives Key Swaps & Reloads!)
// ============================================================================

const CHECKPOINT_STORAGE_KEY = 'francodroid_video_checkpoint_v5';

interface PersistedSegmentResult {
  index: number;
  startSec: number;
  endSec: number;
  successfulModel: string;
  sanitized: SanitizedSegmentAnalysis;
}

interface PersistedCheckpointRecord {
  key: string;
  totalParts: number;
  updatedAt: number;
  segments: PersistedSegmentResult[];
}

const memoryCheckpoints = new Map<string, PersistedCheckpointRecord>();
const memoryFrameCache = new Map<string, Array<{ timestampSec: number; base64Data: string }>>();

function readCheckpointMapFromStorage(): Record<string, PersistedCheckpointRecord> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(CHECKPOINT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeCheckpointToStorage(record: PersistedCheckpointRecord): void {
  memoryCheckpoints.set(record.key, record);
  if (typeof window === 'undefined') return;
  try {
    const all = readCheckpointMapFromStorage();
    all[record.key] = record;
    // Keep only 5 most recent incomplete checkpoints so localStorage stays tiny
    const sorted = Object.values(all)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 5);
    const trimmed: Record<string, PersistedCheckpointRecord> = {};
    for (const r of sorted) trimmed[r.key] = r;
    localStorage.setItem(CHECKPOINT_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage quota
  }
}

function deleteCheckpointFromStorage(key: string): void {
  memoryCheckpoints.delete(key);
  if (typeof window === 'undefined') return;
  try {
    const all = readCheckpointMapFromStorage();
    if (all[key]) {
      delete all[key];
      localStorage.setItem(CHECKPOINT_STORAGE_KEY, JSON.stringify(all));
    }
  } catch {
    // ignore
  }
}

export function buildVideoCheckpointBaseKey(
  file: File,
  informedMissions: string[],
  captureMode: CaptureAnalysisMode = 'full_round',
  trimStartSec = 0,
  trimEndSec = 0,
  dockConfig: MatDockConfig = DEFAULT_MAT_DOCK_CONFIG
): string {
  const normalized = normalizeCaptureMode(captureMode);
  const cleaned = informedMissions
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean)
    .sort()
    .join(',');
  const dockTag = `d:${dockConfig.m13}-${dockConfig.m14}-${dockConfig.m15}`;
  return `${file.name}|${file.size}|${file.lastModified}|${normalized}|${Math.round(trimStartSec)}-${Math.round(trimEndSec)}|${dockTag}|${cleaned}`;
}

export function getVideoAnalysisCheckpoint(
  file: File | null | undefined,
  informedMissions: string[],
  captureMode: CaptureAnalysisMode = 'full_round',
  trimStartSec = 0,
  trimEndSec = 0,
  dockConfig: MatDockConfig = DEFAULT_MAT_DOCK_CONFIG
): {
  totalParts: number;
  completedCount: number;
  remainingCount: number;
  completedIndices: number[];
} | null {
  if (!file) return null;
  const prefix = `${buildVideoCheckpointBaseKey(file, informedMissions, captureMode, trimStartSec, trimEndSec, dockConfig)}|`;

  const candidates: PersistedCheckpointRecord[] = [
    ...Array.from(memoryCheckpoints.values()),
    ...Object.values(readCheckpointMapFromStorage()),
  ];

  for (const rec of candidates) {
    if (rec?.key?.startsWith(prefix) && rec.segments.length > 0 && rec.segments.length < rec.totalParts) {
      return {
        totalParts: rec.totalParts,
        completedCount: rec.segments.length,
        remainingCount: Math.max(0, rec.totalParts - rec.segments.length),
        completedIndices: rec.segments.map((s) => s.index).sort((a, b) => a - b),
      };
    }
  }
  return null;
}

export function clearVideoAnalysisCheckpoint(file: File | null | undefined): void {
  if (!file) return;
  const filePrefix = `${file.name}|${file.size}|${file.lastModified}|`;
  for (const k of Array.from(memoryCheckpoints.keys())) {
    if (k.startsWith(filePrefix)) memoryCheckpoints.delete(k);
  }
  if (typeof window === 'undefined') return;
  try {
    const all = readCheckpointMapFromStorage();
    let changed = false;
    for (const k of Object.keys(all)) {
      if (k.startsWith(filePrefix)) {
        delete all[k];
        changed = true;
      }
    }
    if (changed) {
      localStorage.setItem(CHECKPOINT_STORAGE_KEY, JSON.stringify(all));
    }
  } catch {
    // ignore
  }
}

export type AnalysisPipelineStage = 'upload' | 'video_prep' | 'visual_ai' | 'scoring';

export interface AnalysisTelemetry {
  stage?: AnalysisPipelineStage;
  activeSlotId?: 1 | 2 | 3;
  activeProvider?: AiSlotProvider;
  activeModel?: string;
  currentPart?: number;
  totalParts?: number;
  completedParts?: number;
}

export async function analyzeMediaClientSide(params: {
  mediaFile: File;
  mediaFiles?: File[];
  isVideo: boolean;
  videoDuration: number;
  trimStartSec?: number;
  trimEndSec?: number;
  captureMode: CaptureAnalysisMode;
  informedMissions: string[];
  references: Record<string, FolderMissionReference>;
  trainingExamples: AiTrainingExample[];
  rulebook?: RulebookKnowledge;
  dockConfig?: MatDockConfig;
  slotsOverride?: AiKeySlot[];
  resetCheckpoint?: boolean;
  forceAlternativeRoute?: boolean;
  signal?: AbortSignal;
  onProgress: (percent: number, message: string, telemetry?: AnalysisTelemetry) => void;
}) {
  const {
    mediaFile,
    mediaFiles,
    isVideo,
    captureMode,
    informedMissions,
    references,
    trainingExamples,
    forceAlternativeRoute = false,
    signal,
    onProgress,
  } = params;
  const effectiveMediaFiles = mediaFiles && mediaFiles.length > 0 ? mediaFiles : [mediaFile];
  const normalizedMode = normalizeCaptureMode(captureMode);
  const effectiveRulebook = params.rulebook || DEFAULT_BIOGLOW_RULEBOOK;
  const effectiveDockConfig = params.dockConfig || DEFAULT_MAT_DOCK_CONFIG;
  const rulebookSourceLabel =
    effectiveRulebook.source === 'built_in_plus_pdf' && effectiveRulebook.pdfFileName
      ? `PDF Oficial "${effectiveRulebook.pdfFileName}"`
      : 'Livro Oficial BIOGLOW';

  onProgress(6, 'Verificando servidor e chaves ativas...', { stage: 'upload' });
  const health = await getServerHealthStatus();
  const userSlots = (params.slotsOverride || getActiveVaultSlots()).filter(
    (s) => s.enabled !== false && Boolean(s.apiKey.trim())
  );
  const builtInServerSlot: AiKeySlot = {
    id: 1,
    label: 'Servidor Gemini',
    apiKey: SERVER_GEMINI_KEY_TOKEN,
    provider: 'gemini',
    autoDetected: true,
    enabled: true,
    preferredModel: 'auto',
  };

  let activeSlots: AiKeySlot[] = userSlots;
  if (activeSlots.length === 0) {
    if (health.hasServer && health.geminiConfigured) {
      activeSlots = [builtInServerSlot];
    } else {
      throw new Error('Adicione ou ative pelo menos 1 chave de IA na aba "Chaves de IA" antes de analisar.');
    }
  }

  const cleanedInformed = informedMissions.map((c) => c.trim().toUpperCase()).filter(Boolean);
  const activeMissions =
    cleanedInformed.length > 0
      ? BIOGLOW_OFFICIAL_MISSIONS.filter((m) => cleanedInformed.includes(m.code.toUpperCase()))
      : BIOGLOW_OFFICIAL_MISSIONS;
  const allowedCodesList = activeMissions.map((m) => m.code.toUpperCase());

  // Indexed Visual Gabarito Knowledge Map (ALL tiers across ALL missions)
  const indexedGabaritoMap = buildIndexedGabaritoMap(references);
  const gabaritoIndexLabelsByCode: Record<string, string[]> = {};
  for (const [code, entries] of Array.from(indexedGabaritoMap.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    if (!allowedCodesList.includes(code)) continue;
    gabaritoIndexLabelsByCode[code] = entries.map(
      (e) => `${e.tierLabel} (${e.points} pts · ${e.state})`
    );
  }
  const hasGabarito = Object.keys(gabaritoIndexLabelsByCode).length > 0;

  const buildFocusedReferenceParts = (targetCodes: string[], maxImages = 8): any[] => {
    if (!hasGabarito) return [];
    const selected = selectGabaritoReferencesForMissions(indexedGabaritoMap, targetCodes, maxImages);
    const partsOut: any[] = [];
    const scopeList = targetCodes.length > 0 ? targetCodes : Object.keys(gabaritoIndexLabelsByCode);
    const indexLines = scopeList
      .filter((c) => gabaritoIndexLabelsByCode[c]?.length)
      .slice(0, 15)
      .map((c) => `- ${c}: ${gabaritoIndexLabelsByCode[c].join(' | ')}`)
      .join('\n');
    if (indexLines) {
      partsOut.push({
        text: `ÍNDICE DOS GABARITOS DA EQUIPE (${selected.length} imagens contrastantes selecionadas):\n${indexLines}`,
      });
    }
    for (const r of selected) {
      const data = r.base64.includes(';base64,') ? r.base64.split(';base64,')[1] || r.base64 : r.base64;
      partsOut.push({
        text: `[GABARITO OFICIAL ${r.state.toUpperCase()}] ${r.missionCode} (${r.tierLabel} = ${r.points} pts) — compare posição, altura e encaixe com a mídia do usuário:`,
      });
      partsOut.push({ inlineData: { mimeType: 'image/jpeg', data } });
    }
    return partsOut;
  };

  // Fallback general references (only used when Pass 1 did not run or failed cleanly)
  const referenceParts = buildFocusedReferenceParts(cleanedInformed, 6);

  // Training corrections learned by the team
  const relevantTraining = trainingExamples
    .filter((t) => t.missionCode === 'GERAL' || allowedCodesList.includes(t.missionCode.toUpperCase()))
    .slice(0, 10);
  const trainingParts: any[] = [];
  let trainingPromptSection = '';

  if (relevantTraining.length > 0) {
    const lines = relevantTraining.map(
      (t, i) =>
        `${i + 1}. [${t.missionCode}] Erro: "${t.aiPredictedSummary}" -> Correto: "${t.expectedSummary}"${
          t.userExplanation ? ` | Regra: ${t.userExplanation}` : ''
        }`
    );
    trainingPromptSection = `\nREGRAS APRENDIDAS PELA EQUIPE (OBRIGATÓRIO):\n${lines.join('\n')}\n`;
    const snapEx = relevantTraining.find((t) => Boolean(t.snapshotBase64));
    if (snapEx?.snapshotBase64) {
      const sp = snapEx.snapshotBase64.split(';base64,');
      const snapMime = sp[0].replace('data:', '') || 'image/jpeg';
      const snapData = sp[1] || snapEx.snapshotBase64;
      trainingParts.push({
        text: `[EXEMPLO DE CORREÇÃO] ${snapEx.missionCode}: ${snapEx.expectedSummary}. ${snapEx.userExplanation}`,
      });
      trainingParts.push({ inlineData: { mimeType: snapMime, data: snapData } });
    }
  }

  const modeInstruction =
    normalizedMode === 'execution'
      ? `MODO EXECUÇÃO DO ROBÔ (COMPARAR INÍCIO × MEIO × FIM — SOMENTE O QUE O ROBÔ TOCOU/MOVEU):
1. Observe primeiro em "robotActionsObserved" o trajeto real do robô/anexos e quais peças mudaram fisicamente de posição.
2. REGRA DE CHASSI & ZONA DE LANÇAMENTO: Mãos na Zona de Lançamento (Launch) são normais entre saídas. Se o chassi tapou o momento do impacto mas a peça mudou claramente de posição nos quadros seguintes, pontue pela mudança física comprovada.
3. PROXIMIDADE NÃO PONTUA: NUNCA dê pontos apenas porque o robô passou perto de uma missão sem evidência de alteração física da peça!
4. NÃO invente missões fora do enquadramento e NÃO marque M10 intacta sem contato.`
      : `MODO ROUND COMPLETO (TAPETE VISÍVEL — SEM ALUCINAR MISSÕES FORA DE QUADRO):
1. Observe primeiro em "robotActionsObserved" tudo o que o robô executou ou o estado estático visível.
2. Audite em "matZonesAudit" quais regiões aparecem (Oeste, Centro/Árvore, Leste, Bases M13-M15) e quais ficaram fora da câmera.
3. Avalie em "missionsDetected" SOMENTE as missões que possuem evidência visual suficiente nesta mídia (inclua M10 somente se Aranha/Caramujo aparecerem visivelmente na imagem). Se não aparece na câmera, NÃO invente (ou devolva visibility="not_visible" com 0 pts se solicitada).`;

  const scopeInstruction =
    cleanedInformed.length > 0
      ? `ESCOPO INFORMADO PELO OPERADOR: Avalie EXCLUSIVAMENTE [${cleanedInformed.join(', ')}]. Para qualquer uma que NÃO esteja visível no enquadramento, marque status="not_visible", visibility="not_visible", estimatedScore=0.`
      : normalizedMode === 'execution'
      ? `ESCOPO AUTOMÁTICO (EXECUÇÃO): avalie apenas missões visíveis entre M01 e M15 que tenham mudança física comprovada pelo robô.`
      : `ESCOPO AUTOMÁTICO (ROUND COMPLETO): avalie apenas missões entre M01 e M15 que estejam visivelmente presentes na mídia (proibido inventar missões fora de quadro).`;

  const compactGuide = activeMissions
    .map(
      (m) =>
        `${m.code} (${m.name}, válidos:[${(m.validScores || [0, m.maxScore]).join(',')}]): ${
          m.visualGuide || m.description || ''
        }`
    )
    .join('\n');

  const rulebookRefereeSection = buildRulebookRefereePromptSection(
    effectiveRulebook,
    effectiveDockConfig,
    allowedCodesList,
    normalizedMode
  );

  const JSON_SCHEMA_HINT = `
RESPONDA ESTRITAMENTE COM UM ÚNICO OBJETO JSON VÁLIDO (sem markdown) neste formato:
{
  "robotActionsObserved": ["trajeto e alteração física 1 observada"],
  "matZonesAudit": "Visível: ... | Fora do enquadramento: ...",
  "estimatedTotalScore": number,
  "totalTimeFormatted": "MM:SS",
  "totalTimeSeconds": number,
  "overallConfidence": number (0 a 100),
  "summary": "resumo curto em português",
  "trajectoryNotes": "observações rápidas",
  "mechanismNotes": "observações rápidas",
  "missionsDetected": [
    {
      "missionCode": "M01",
      "status": "completed" | "partial" | "failed" | "inconclusive" | "not_visible",
      "visibility": "visible" | "partially_visible" | "not_visible",
      "matRegion": "Oeste | Centro | Leste | Base M13-M15",
      "frameIndex": number (índice 0-based do quadro/foto onde a missão aparece melhor),
      "boundingBox": [ymin, xmin, ymax, xmax] (0 a 1000),
      "estimatedScore": number,
      "timestampEstimate": "00:12",
      "evidenceDescription": "descrição objetiva da posição física dos objetos vista na mídia",
      "conditionsMet": ["condição cumprida 1"],
      "conditionsNotMet": ["condição não cumprida se houver"],
      "uncertainties": ["oclusão ou dúvida visual se houver"],
      "referenceUsed": "gabarito comparado ou regra do PDF",
      "gabaritoComparisonNotes": "diferença ou semelhança exata (altura/posição/encaixe) vs gabarito",
      "gabaritoComparisonStatus": "matched_complete" | "matched_partial" | "matched_incomplete" | "uncertain" | "no_reference",
      "equipmentTouching": boolean,
      "improvementSuggestion": "dica prática para o robô",
      "confidence": number (0 a 100),
      "needsVerification": boolean,
      "verificationQuestion": "pergunta curta se needsVerification=true",
      "ruleReference": "regra BIOGLOW aplicada"
    }
  ]
}`;

  const PASS1_JSON_HINT = `
RESPONDA ESTRITAMENTE COM UM ÚNICO OBJETO JSON VÁLIDO (sem markdown):
{
  "robotActionsObserved": ["movimento/ação física real vista na mídia"],
  "matZonesAudit": "Regiões visíveis na imagem vs fora do enquadramento",
  "outOfFrameZones": ["região fora da câmera"],
  "visibleMissions": [
    {
      "missionCode": "M01",
      "visibility": "visible" | "partially_visible",
      "matRegion": "Oeste | Centro | Leste | Base M13-M15",
      "frameIndex": number,
      "boundingBox": [ymin, xmin, ymax, xmax],
      "initialObservation": "posição e estado físico observado nesta missão"
    }
  ]
}`;

  const pass1ObjectSignatures = activeMissions
    .map((m) => {
      const code = m.code.toUpperCase();
      const spec = MISSION_VISUAL_CHECKLISTS[code];
      return spec ? `- ${code}: ${spec.keyObjects}` : `- ${code}: ${m.name}`;
    })
    .join('\n');

  const buildPass1Prompt = (segmentNote = '') => `
ETAPA 1 — INVENTÁRIO VISUAL RESTRITO (SEM GABARITOS ANEXOS).
${segmentNote ? `MÍDIA: ${segmentNote}\n` : ''}Códigos possíveis: [${allowedCodesList.join(', ')}].
GUIA RÁPIDO DE IDENTIFICAÇÃO DE PEÇAS (não invente missões fora do quadro!):
${pass1ObjectSignatures}
TAREFA:
1. Observe SOMENTE as fotos/quadros da mídia do usuário (0..N-1).
2. Liste em "visibleMissions" APENAS as missões cujos modelos LEGO físicos realmente aparecem dentro do enquadramento (mesmo parcialmente).
3. É ESTRITAMENTE PROIBIDO inventar ou supor missões que estão fora da imagem. Se a foto não mostra o tapete da FLL ou não mostra nenhuma missão, devolva "visibleMissions": [].
4. Informe frameIndex (0-based), boundingBox [ymin, xmin, ymax, xmax] entre 0 e 1000, matRegion e initialObservation objetiva.
${PASS1_JSON_HINT}
`;

  const buildPrompt = (segmentNote = '', alreadyDetectedSummary = '', focusedCodes: string[] = []) => {
    const checklistTxt = formatMissionChecklistPrompt(focusedCodes.length > 0 ? focusedCodes : allowedCodesList);
    return `
Árbitro oficial FIRST LEGO League (Temporada BIOGLOW) — ETAPA 2 (AUDITORIA COM GABARITO & LIVRO DE REGRAS).
${segmentNote ? `TRECHO / MÍDIA ANALISADA: ${segmentNote}\n` : ''}${alreadyDetectedSummary ? `CONTEXTO PRESERVADO DAS PARTES ANTERIORES (não duplicar pontuação):\n${alreadyDetectedSummary}\n\n` : ''}${focusedCodes.length > 0 ? `MISSÕES IDENTIFICADAS NA ETAPA 1 COMO VISÍVEIS NO ENQUADRAMENTO: [${focusedCodes.join(', ')}] (não invente outras fora deste enquadramento!).\n` : ''}${modeInstruction}
${scopeInstruction}

FLUXO OBRIGATÓRIO DE 6 ETAPAS POR MISSÃO:
1) Identificação visual: confirme se a missão está realmente no enquadramento (visibility).
2) Localização: registre matRegion, frameIndex e boundingBox [ymin, xmin, ymax, xmax].
3) Comparação com Gabarito: compare posição, altura, orientação, peças levantadas/abaixadas/soltas/encaixadas contra os gabaritos anexos considerando perspectiva e iluminação, e preencha "gabaritoComparisonNotes" e "gabaritoComparisonStatus".
4) Regra PDF BIOGLOW: aplique literalmente as condições, bônus, pré-requisitos e restrição de equipamento ("equipmentTouching").
5) Validação anti-erro: proximidade sem mudança física NÃO pontua; obstrução real => status "inconclusive" (score=0, needsVerification=true); fora do quadro => "not_visible" (0 pts) ou omitida.
6) Resultado estruturado com conditionsMet, conditionsNotMet e uncertainties.

${hasGabarito ? `GABARITOS ATIVOS: compare com precisão contra as imagens de referência anexas (COMPLETA × PARCIAL × 0 PONTOS).` : 'Avalie estritamente pelo Livro de Regras oficial abaixo.'}
${checklistTxt ? `\nCHECKLIST VISUAL ESPECÍFICO DAS MISSÕES EM FOCO:\n${checklistTxt}\n` : ''}
${trainingPromptSection}
${rulebookRefereeSection}
VALORES VÁLIDOS DE PONTUAÇÃO:
${compactGuide}
`;
  };

  const buildSlimPrompt = (segmentNote = '', alreadyDetectedSummary = '') => `
Árbitro FLL BIOGLOW (${normalizedMode === 'execution' ? 'EXECUÇÃO: pontue somente missões visíveis com alteração física real pelo robô' : 'ROUND COMPLETO: pontue somente missões visíveis no tapete, sem inventar off-frame'}).
${segmentNote ? `MÍDIA: ${segmentNote}\n` : ''}${alreadyDetectedSummary ? `JÁ DETECTADAS ANTES: ${alreadyDetectedSummary}\n` : ''}${scopeInstruction}
Bases: M13=${effectiveDockConfig.m13}, M14=${effectiveDockConfig.m14}, M15=${effectiveDockConfig.m15}.
${trainingPromptSection}
REGRAS & PONTOS:
${compactGuide}
`;

  // Discover available vision models for every configured key slot upfront (cached)
  onProgress(8, `Preparando ${activeSlots.length} chave(s) de IA...`);
  const modelsBySlotId: Record<number, string[]> = {};
  await Promise.all(
    activeSlots.map(async (slot) => {
      if (slot.provider === 'gemini') {
        modelsBySlotId[slot.id] = await discoverGeminiModelsForKey(slot.apiKey);
      } else if (slot.provider === 'groq') {
        modelsBySlotId[slot.id] = await discoverGroqVisionModels(slot.apiKey);
      } else {
        modelsBySlotId[slot.id] = await discoverOpenRouterVisionModels();
      }
    })
  );

  // Per-run cooldown + sticky working route across segments
  const routeCooldownUntil = new Map<string, number>();
  let stickyRouteKey: string | null = null;
  const isCooledDown = (rk: string) => (routeCooldownUntil.get(rk) || 0) > Date.now();
  const markRouteCooldown = (rk: string, err: unknown) => {
    if (isAuthOrInvalidKeyError(err)) {
      routeCooldownUntil.set(rk, Date.now() + 600_000);
      return;
    }
    const msg = extractErrorText(err).toLowerCase();
    const isMissing = msg.includes('404') || msg.includes('not_found') || msg.includes('does not exist');
    const isQuota = msg.includes('429') || msg.includes('quota') || msg.includes('resource_exhausted');
    const ms = isMissing ? 180_000 : isQuota ? 45_000 : 20_000;
    routeCooldownUntil.set(rk, Date.now() + ms);
  };

  const packMediaPartsUltraSlim = async (mediaParts: any[]): Promise<any[]> => {
    const entries: Array<{ label: string; base64Data: string }> = [];
    let pendingLabel = '';
    for (const p of mediaParts) {
      if (p?.text) pendingLabel = String(p.text);
      else if (p?.inlineData?.data) {
        entries.push({
          label: pendingLabel || `Quadro ${entries.length + 1}`,
          base64Data: String(p.inlineData.data),
        });
        pendingLabel = '';
      }
    }
    if (entries.length === 0) return mediaParts;
    const cols = entries.length > 2 ? 2 : entries.length;
    const cellW = entries.length > 4 ? 520 : 600;
    const combinedB64 = await stitchLabeledImagesIntoGrid(entries, cols, cellW, 0.72);
    return [
      {
        text: `PAINEL DE QUADROS HD (${entries.map((e, idx) => `#${idx + 1}: ${e.label}`).join(' | ')}):`,
      },
      { inlineData: { mimeType: 'image/jpeg', data: combinedB64 } },
    ];
  };

  const callGeminiDirectBrowser = async (
    model: string,
    apiKey: string,
    parts: any[],
    promptStr: string,
    abortSig: AbortSignal
  ): Promise<any> => {
    const cleanKey = apiKey.trim();
    if (!cleanKey || cleanKey === SERVER_GEMINI_KEY_TOKEN) {
      throw new Error('Este ambiente estático (sem servidor ativo) exige uma chave de IA configurada em "Chaves de IA".');
    }
    const isGemma = model.startsWith('gemma-');
    const apiParts = parts.map((p) => {
      if (p?.text) return { text: String(p.text).slice(0, 35000) };
      if (p?.inlineData?.data) {
        return { inlineData: { mimeType: p.inlineData.mimeType || 'image/jpeg', data: p.inlineData.data } };
      }
      return null;
    }).filter(Boolean);
    apiParts.push({
      text: isGemma
        ? `Árbitro FLL BIOGLOW. Códigos permitidos: [${allowedCodesList.join(', ')}].\n${promptStr}\n${JSON_SCHEMA_HINT}`
        : `${promptStr}\n${JSON_SCHEMA_HINT}`,
    });

    const body: any = {
      contents: [{ role: 'user', parts: apiParts }],
      generationConfig: isGemma
        ? { temperature: 0.1 }
        : { temperature: 0.1, responseMimeType: 'application/json' },
    };

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cleanKey,
        },
        signal: abortSig,
        body: JSON.stringify(body),
      }
    );
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      const errObj: any = new Error(data?.error?.message || `HTTP ${res.status}`);
      errObj.status = data?.error?.code || res.status;
      throw errObj;
    }
    const rawText = String(data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
    return extractJsonObjectFromText(rawText);
  };

  const executeGeminiCandidate = async (
    candidate: RouteCandidate,
    mediaParts: any[],
    promptText: string,
    skipReferences: boolean,
    ultraSlim = false,
    slimPromptText?: string,
    preparedVideo?: { sessionId: string; segmentIndex: number; hasVideoClip: boolean },
    customRefParts?: any[],
    passMode: 'pass1_inventory' | 'pass2_audit' = 'pass2_audit'
  ): Promise<any> => {
    const isGemma = candidate.model.startsWith('gemma-');
    const useSlimNow = ultraSlim;
    const activeRefSource = customRefParts !== undefined ? customRefParts : referenceParts;
    const compactRefs = skipReferences || useSlimNow ? [] : activeRefSource;
    const compactTrain = skipReferences || useSlimNow ? [] : trainingParts;
    const activePrompt = useSlimNow && slimPromptText ? slimPromptText : promptText;
    const usesServerKeyOnly = !candidate.apiKey || candidate.apiKey === SERVER_GEMINI_KEY_TOKEN;

    const ctrl = new AbortController();
    const abortRelay = () => ctrl.abort();
    signal?.addEventListener('abort', abortRelay, { once: true });
    const timer = window.setTimeout(() => ctrl.abort(), 75000);

    try {
      if (!health.hasServer) {
        const directMedia = useSlimNow ? await packMediaPartsUltraSlim(mediaParts) : mediaParts;
        const directParts = [
          { text: 'MÍDIA REAL DO ROUND (analise quadros cronológicos do início ao fim):' },
          ...directMedia,
          ...([...compactRefs, ...compactTrain].length > 0
            ? [{ text: 'REFERÊNCIAS GABARITO:' }, ...compactRefs, ...compactTrain]
            : []),
        ];
        const parsed = await callGeminiDirectBrowser(candidate.model, candidate.apiKey, directParts, activePrompt, ctrl.signal);
        window.clearTimeout(timer);
        signal?.removeEventListener('abort', abortRelay);
        return parsed;
      }

      if (preparedVideo && preparedVideo.sessionId && !useSlimNow && !isGemma) {
        const res = await fetch('./api/ai/gemini/analyze-prepared-segment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            sessionId: preparedVideo.sessionId,
            segmentIndex: preparedVideo.segmentIndex,
            model: candidate.model,
            useServerKey: usesServerKeyOnly,
            apiKey: usesServerKeyOnly ? undefined : candidate.apiKey,
            allowedCodesList,
            captureMode: normalizedMode,
            passMode,
            promptText: activePrompt,
            extraParts: passMode === 'pass1_inventory' ? [] : [...compactRefs, ...compactTrain],
          }),
        });
        const ctype = (res.headers.get('content-type') || '').toLowerCase();
        if ((res.status === 405 || res.status === 404 || !ctype.includes('application/json')) && !usesServerKeyOnly) {
          const directParts = [{ text: 'MÍDIA REAL DO ROUND:' }, ...mediaParts, ...compactRefs, ...compactTrain];
          const parsed = await callGeminiDirectBrowser(candidate.model, candidate.apiKey, directParts, activePrompt, ctrl.signal);
          window.clearTimeout(timer);
          signal?.removeEventListener('abort', abortRelay);
          return parsed;
        }
        window.clearTimeout(timer);
        signal?.removeEventListener('abort', abortRelay);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const errObj: any = new Error(data?.error || `HTTP ${res.status}`);
          errObj.status = data?.code || res.status;
          throw errObj;
        }
        const parsed = data?.parsedData ?? {};
        if (parsed && typeof parsed === 'object') {
          parsed.__usedVideoClip = Boolean(data?.usedVideoClip);
        }
        return parsed;
      }

      const activeMedia = useSlimNow ? await packMediaPartsUltraSlim(mediaParts) : mediaParts;
      const buildBodyJson = (partsList: any[], promptStr: string) => {
        const multimodalParts = [
          ...partsList,
          {
            text: isGemma
              ? `Árbitro FLL BIOGLOW. Códigos permitidos: [${allowedCodesList.join(', ')}].\n${promptStr}\n${passMode === 'pass1_inventory' ? PASS1_JSON_HINT : JSON_SCHEMA_HINT}`
              : promptStr,
          },
        ];
        return JSON.stringify({
          model: candidate.model,
          useServerKey: usesServerKeyOnly,
          apiKey: usesServerKeyOnly ? undefined : candidate.apiKey,
          allowedCodesList,
          captureMode: normalizedMode,
          passMode,
          parts: multimodalParts,
        });
      };

      let finalMediaPartsForSend = [
        { text: 'MÍDIA REAL DO ROUND (analise primeiro os quadros da mídia do usuário):' },
        ...activeMedia,
        ...([...compactRefs, ...compactTrain].length > 0
          ? [
              {
                text: 'REFERÊNCIAS DE APOIO / GABARITO (EXEMPLOS ESTÁTICOS — USE APENAS PARA COMPARAR ESTADO FÍSICO DAS MISSÕES VISÍVEIS):',
              },
              ...compactRefs,
              ...compactTrain,
            ]
          : []),
      ];

      let bodyJson = buildBodyJson(finalMediaPartsForSend, activePrompt);

      if (!useSlimNow && bodyJson.length > 3_400_000) {
        const slimMedia = await packMediaPartsUltraSlim(mediaParts);
        finalMediaPartsForSend = [{ text: 'MÍDIA DO ROUND (quadros HD):' }, ...slimMedia];
        bodyJson = buildBodyJson(finalMediaPartsForSend, slimPromptText || activePrompt);
      }

      const res = await fetch('./api/ai/gemini/generate-part', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: bodyJson,
      });
      const ctype = (res.headers.get('content-type') || '').toLowerCase();
      if ((res.status === 405 || res.status === 404 || !ctype.includes('application/json')) && !usesServerKeyOnly) {
        const parsed = await callGeminiDirectBrowser(candidate.model, candidate.apiKey, finalMediaPartsForSend, activePrompt, ctrl.signal);
        window.clearTimeout(timer);
        signal?.removeEventListener('abort', abortRelay);
        return parsed;
      }

      window.clearTimeout(timer);
      signal?.removeEventListener('abort', abortRelay);

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errObj: any = new Error(data?.error || `HTTP ${res.status}`);
        errObj.status = data?.code || res.status;
        throw errObj;
      }
      return data?.parsedData ?? {};
    } catch (err: any) {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', abortRelay);
      if (signal?.aborted) throw new Error('ABORTED');
      if (err?.name === 'AbortError') {
        throw new Error(`Tempo limite (75s) no modelo ${candidate.model}`);
      }
      throw err;
    }
  };

  const executeOpenAiCompatibleCandidate = async (
    candidate: RouteCandidate,
    mediaParts: any[],
    promptText: string,
    skipReferences: boolean,
    ultraSlim = false,
    slimPromptText?: string,
    customRefParts?: any[],
    passMode: 'pass1_inventory' | 'pass2_audit' = 'pass2_audit'
  ): Promise<any> => {
    const endpoint =
      candidate.provider === 'groq'
        ? 'https://api.groq.com/openai/v1/chat/completions'
        : 'https://openrouter.ai/api/v1/chat/completions';

    const buildOpenAiBody = async (slimMode: boolean) => {
      const maxRefImgs = skipReferences || slimMode ? 0 : candidate.provider === 'groq' ? 0 : 2;
      let refAdded = 0;
      const activeRefSource = customRefParts !== undefined ? customRefParts : referenceParts;
      const rawItems: any[] = [
        {
          type: 'text',
          text: `Você é um árbitro rigoroso da FLL (BIOGLOW). Modo: ${normalizedMode === 'execution' ? 'EXECUÇÃO' : 'ROUND COMPLETO'}. Códigos permitidos: [${allowedCodesList.join(', ')}].\n${passMode === 'pass1_inventory' ? PASS1_JSON_HINT : JSON_SCHEMA_HINT}`,
        },
      ];

      if (!skipReferences && !slimMode) {
        for (const p of [...activeRefSource, ...trainingParts]) {
          if (p?.text) {
            if (refAdded < maxRefImgs || String(p.text).startsWith('[EXEMPLO')) {
              rawItems.push({ type: 'text', text: p.text });
            }
          } else if (p?.inlineData?.data && refAdded < maxRefImgs) {
            refAdded++;
            rawItems.push({
              type: 'image_url',
              image_url: { url: `data:${p.inlineData.mimeType || 'image/jpeg'};base64,${p.inlineData.data}` },
            });
          }
        }
      }

      rawItems.push({ type: 'text', text: 'MÍDIA DO ROUND:' });
      const effectiveParts = slimMode ? await packMediaPartsUltraSlim(mediaParts) : mediaParts;
      const mediaImageEntries: Array<{ label: string; base64Data: string }> = [];
      let pendingLabel = '';
      for (const p of effectiveParts) {
        if (p?.text) pendingLabel = String(p.text);
        else if (p?.inlineData?.data) {
          mediaImageEntries.push({
            label: pendingLabel || `Quadro ${mediaImageEntries.length + 1}`,
            base64Data: String(p.inlineData.data),
          });
          pendingLabel = '';
        }
      }

      if (candidate.provider === 'groq' && mediaImageEntries.length > 3) {
        const combinedB64 = await stitchLabeledImagesIntoGrid(mediaImageEntries, 2, 540, 0.72);
        rawItems.push({
          type: 'text',
          text: `PAINEL COMBINADO COM TODAS AS ${mediaImageEntries.length} IMAGENS (${mediaImageEntries.map((e, i) => `#${i + 1}: ${e.label}`).join(' | ')}):`,
        });
        rawItems.push({
          type: 'image_url',
          image_url: { url: `data:image/jpeg;base64,${combinedB64}` },
        });
      } else {
        for (const p of effectiveParts) {
          if (p?.text) rawItems.push({ type: 'text', text: p.text });
          else if (p?.inlineData?.data) {
            rawItems.push({
              type: 'image_url',
              image_url: { url: `data:${p.inlineData.mimeType || 'image/jpeg'};base64,${p.inlineData.data}` },
            });
          }
        }
      }

      const chosenPrompt =
        slimMode || candidate.provider === 'groq'
          ? slimPromptText || promptText
          : promptText;
      rawItems.push({ type: 'text', text: chosenPrompt });

      const contentItems: any[] = [];
      for (const item of rawItems) {
        const prev = contentItems[contentItems.length - 1];
        if (item.type === 'text' && prev?.type === 'text') {
          prev.text = `${prev.text}\n${item.text}`;
        } else {
          contentItems.push(item);
        }
      }

      return JSON.stringify({
        model: candidate.model,
        messages: [{ role: 'user', content: contentItems }],
        temperature: 0.1,
        max_tokens: 2600,
      });
    };

    let bodyJson = await buildOpenAiBody(ultraSlim);
    const maxBudget = candidate.provider === 'groq' ? 2_400_000 : 4_200_000;
    if (!ultraSlim && bodyJson.length > maxBudget) {
      bodyJson = await buildOpenAiBody(true);
    }

    const ctrl = new AbortController();
    const abortRelay = () => ctrl.abort();
    signal?.addEventListener('abort', abortRelay, { once: true });
    const timer = window.setTimeout(() => ctrl.abort(), 42000);

    try {
      const payloadObj = JSON.parse(bodyJson);
      let res: Response | null = null;
      if (health.hasServer) {
        res = await fetch('./api/ai/provider-vision', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            provider: candidate.provider,
            apiKey: candidate.apiKey,
            payload: payloadObj,
          }),
        });
        const ctype = (res.headers.get('content-type') || '').toLowerCase();
        if (res.status === 404 || res.status === 405 || !ctype.includes('application/json')) {
          res = null;
        }
      }

      if (!res) {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${candidate.apiKey}`,
        };
        if (candidate.provider === 'openrouter') {
          headers['HTTP-Referer'] = window.location.origin;
          headers['X-Title'] = 'FrancoDroid FLL Analytics';
        }
        res = await fetch(endpoint, {
          method: 'POST',
          headers,
          signal: ctrl.signal,
          body: bodyJson,
        });
      }

      window.clearTimeout(timer);
      signal?.removeEventListener('abort', abortRelay);

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error?.message || data?.error || `HTTP ${res.status}`);
      }
      const rawText = String(data?.choices?.[0]?.message?.content || '');
      const parsed = extractJsonObjectFromText(rawText);
      if (passMode === 'pass1_inventory') {
        if (!parsed || typeof parsed !== 'object' || (!Array.isArray(parsed.visibleMissions) && !Array.isArray(parsed.missionsDetected))) {
          throw new Error(`Modelo ${candidate.model} não retornou inventário visual.`);
        }
        return parsed;
      }
      const list = extractRawMissionsArray(parsed);
      if (!parsed || typeof parsed !== 'object' || (list.length === 0 && !Array.isArray(parsed.missionsDetected) && !Array.isArray(parsed.missions))) {
        throw new Error(`Modelo ${candidate.model} retornou resposta incompleta sem missões.`);
      }
      if (!Array.isArray(parsed.missionsDetected)) {
        parsed.missionsDetected = list;
      }
      return parsed;
    } catch (err) {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', abortRelay);
      throw err;
    }
  };

  /**
   * ETAPA 1 (Visual Inventory — NO Gabarito photos attached) + ETAPA 2 (Focused Gabarito Comparison + 6-Step Audit)
   */
  const runPass1VisualInventory = async (
    mediaPartsOrLoader: any[] | (() => Promise<any[]>),
    segmentNote: string,
    progressPct: number,
    stepTitle: string,
    telemetryBase: AnalysisTelemetry,
    preparedVideo?: { sessionId: string; segmentIndex: number; hasVideoClip: boolean }
  ): Promise<{
    succeeded: boolean;
    visibleCodes: string[];
    metaByCode: Map<string, { frameIndex?: number; boundingBox?: [number, number, number, number]; matRegion?: string }>;
    outOfFrameZones: string[];
    summary: string;
    matZonesAudit: string;
    robotActionsObserved: string[];
    candidate?: RouteCandidate;
  }> => {
    const emptyResult = {
      succeeded: false,
      visibleCodes: [] as string[],
      metaByCode: new Map<string, { frameIndex?: number; boundingBox?: [number, number, number, number]; matRegion?: string }>(),
      outOfFrameZones: [] as string[],
      summary: '',
      matZonesAudit: '',
      robotActionsObserved: [] as string[],
    };

    const queue = buildFailoverRouteQueue({
      slots: activeSlots,
      modelsBySlotId,
      stickyRouteKey,
      isCooledDown,
    });
    if (queue.length === 0) return emptyResult;

    const pass1Prompt = buildPass1Prompt(segmentNote);
    let resolvedParts: any[] | null = Array.isArray(mediaPartsOrLoader) ? mediaPartsOrLoader : null;

    for (let i = 0; i < Math.min(2, queue.length); i++) {
      if (signal?.aborted) throw new Error('ABORTED');
      const cand = queue[i];
      onProgress(
        Math.min(92, progressPct),
        `${stepTitle} · Etapa 1 (Inventário visual sem gabarito · ${cand.model})...`,
        {
          ...telemetryBase,
          activeSlotId: cand.slotId,
          activeProvider: cand.provider,
          activeModel: cand.model,
        }
      );
      try {
        const canUseClip =
          health.hasServer &&
          cand.provider === 'gemini' &&
          Boolean(preparedVideo?.sessionId) &&
          !cand.model.startsWith('gemma-');
        let parsed: any;
        if (canUseClip) {
          parsed = await executeGeminiCandidate(cand, [], pass1Prompt, true, false, undefined, preparedVideo, [], 'pass1_inventory');
        } else {
          if (!resolvedParts) {
            resolvedParts = typeof mediaPartsOrLoader === 'function' ? await mediaPartsOrLoader() : [];
          }
          parsed =
            cand.provider === 'gemini'
              ? await executeGeminiCandidate(cand, resolvedParts, pass1Prompt, true, false, undefined, preparedVideo, [], 'pass1_inventory')
              : await executeOpenAiCompatibleCandidate(cand, resolvedParts, pass1Prompt, true, false, undefined, [], 'pass1_inventory');
        }

        const rawVisible = Array.isArray(parsed?.visibleMissions)
          ? parsed.visibleMissions
          : extractRawMissionsArray(parsed);
        const visibleSet = new Set<string>();
        const metaByCode = new Map<string, { frameIndex?: number; boundingBox?: [number, number, number, number]; matRegion?: string }>();
        for (const item of rawVisible) {
          const code = normalizeMissionCode(item?.missionCode);
          if (!allowedCodesList.includes(code)) continue;
          const vis = String(item?.visibility || 'visible').toLowerCase();
          if (vis === 'not_visible' || vis === 'nao_visivel') continue;
          visibleSet.add(code);
          let box: [number, number, number, number] | undefined;
          if (Array.isArray(item?.boundingBox) && item.boundingBox.length === 4) {
            const nums = item.boundingBox.map((n: any) => Number(n));
            if (nums.every((n: number) => Number.isFinite(n))) {
              box = [nums[0], nums[1], nums[2], nums[3]];
            }
          }
          metaByCode.set(code, {
            frameIndex: typeof item?.frameIndex === 'number' ? item.frameIndex : undefined,
            boundingBox: box,
            matRegion: item?.matRegion ? String(item.matRegion) : undefined,
          });
        }
        stickyRouteKey = cand.routeKey;
        return {
          succeeded: true,
          visibleCodes: Array.from(visibleSet).sort(),
          metaByCode,
          outOfFrameZones: Array.isArray(parsed?.outOfFrameZones) ? parsed.outOfFrameZones.map(String) : [],
          summary: String(parsed?.matZonesAudit || ''),
          matZonesAudit: String(parsed?.matZonesAudit || ''),
          robotActionsObserved: Array.isArray(parsed?.robotActionsObserved) ? parsed.robotActionsObserved.map(String) : [],
          candidate: cand,
        };
      } catch (err: any) {
        if (signal?.aborted || String(err?.message || '') === 'ABORTED') throw new Error('ABORTED');
        markRouteCooldown(cand.routeKey, err);
      }
    }

    return emptyResult;
  };

  /**
   * Walks the entire multi-key + multi-model failover queue for ONE segment or image.
   * Performs genuine contradiction audit ONLY when AI reports positive conditionsMet with 0 pts,
   * without forcing off-frame/zero rounds into fake scores.
   */
  const executeWithZeroLossFailover = async (
    mediaPartsOrLoader: any[] | (() => Promise<any[]>),
    promptText: string,
    progressPct: number,
    stepTitle: string,
    telemetryBase: AnalysisTelemetry,
    skipReferences = false,
    slimPromptText?: string,
    preparedVideo?: { sessionId: string; segmentIndex: number; hasVideoClip: boolean },
    focusedRefParts?: any[],
    expectedVisibleCount = 0
  ): Promise<{ parsedData: any; candidate: RouteCandidate }> => {
    let queue = buildFailoverRouteQueue({
      slots: activeSlots,
      modelsBySlotId,
      stickyRouteKey,
      isCooledDown,
    });

    if (forceAlternativeRoute && queue.length > 1) {
      queue = [...queue.slice(1), queue[0]];
    }

    if (queue.length === 0) {
      throw new Error('Nenhum modelo de visão disponível nas chaves configuradas.');
    }

    let cachedResolvedMediaParts: any[] | null = Array.isArray(mediaPartsOrLoader) ? mediaPartsOrLoader : null;
    const resolveMediaParts = async (): Promise<any[]> => {
      if (cachedResolvedMediaParts) return cachedResolvedMediaParts;
      cachedResolvedMediaParts =
        typeof mediaPartsOrLoader === 'function' ? await mediaPartsOrLoader() : [];
      return cachedResolvedMediaParts;
    };

    let lastErr: unknown = null;
    let sawTransient = false;
    let sawPayloadLimit = false;
    let bestZeroFallback: { parsedData: any; candidate: RouteCandidate } | null = null;

    const invokeCandidate = async (
      cand: RouteCandidate,
      skipRefs: boolean,
      ultraSlim: boolean,
      overridePrompt?: string
    ) => {
      const pText = overridePrompt || promptText;
      const canUsePreparedServerClip =
        health.hasServer &&
        cand.provider === 'gemini' &&
        Boolean(preparedVideo?.sessionId) &&
        !ultraSlim &&
        !cand.model.startsWith('gemma-');
      if (canUsePreparedServerClip) {
        return executeGeminiCandidate(cand, [], pText, skipRefs, ultraSlim, slimPromptText, preparedVideo, focusedRefParts, 'pass2_audit');
      }
      const mParts = await resolveMediaParts();
      return cand.provider === 'gemini'
        ? executeGeminiCandidate(cand, mParts, pText, skipRefs, ultraSlim, slimPromptText, preparedVideo, focusedRefParts, 'pass2_audit')
        : executeOpenAiCompatibleCandidate(cand, mParts, pText, skipRefs, ultraSlim, slimPromptText, focusedRefParts, 'pass2_audit');
    };

    const runConsistencyAuditIfNeeded = async (
      cand: RouteCandidate,
      initialParsed: any
    ): Promise<{ parsedData: any; shouldTryNextRoute: boolean }> => {
      const rawList = extractRawMissionsArray(initialParsed);
      const validDetected = rawList.filter((m) => {
        const code = normalizeMissionCode(m?.missionCode);
        return allowedCodesList.includes(code);
      });

      // Contradiction 1: Stage A reported concrete conditionsMet yet scored 0, or Pass 1 saw visible missions but Stage 2 dropped all of them
      const hasConditionScoreContradiction = validDetected.some(
        (m) => Array.isArray(m?.conditionsMet) && m.conditionsMet.length > 0 && parseScoreNumber(m?.estimatedScore) === 0
      );
      const droppedPass1Visible = expectedVisibleCount > 0 && validDetected.length === 0;

      if (!hasConditionScoreContradiction && !droppedPass1Visible) {
        return { parsedData: initialParsed, shouldTryNextRoute: false };
      }

      onProgress(
        Math.min(95, progressPct + 4),
        `${stepTitle} · Auditoria de coerência (${cand.model})...`,
        {
          ...telemetryBase,
          activeSlotId: cand.slotId,
          activeProvider: cand.provider,
          activeModel: cand.model,
        }
      );

      const rescuePrompt = `${promptText}

VERIFICAÇÃO DE COERÊNCIA INTERNA:
${
  droppedPass1Visible
    ? `Na Etapa 1 foram vistas ${expectedVisibleCount} missões no enquadramento, mas nenhuma foi retornada na Etapa 2. Avalie objetivamente cada missão visível (completed, partial, failed ou inconclusive) sem inventar missões fora do quadro.`
    : `Você listou conditionsMet cumpridas em uma missão porém estimou 0 pts. Revise se todas as condições ou pré-requisitos do PDF BIOGLOW foram cumpridos e devolva pontuação coerente com a evidência visual.`
}`;

      try {
        const rescueData = await invokeCandidate(cand, skipReferences, false, rescuePrompt);
        const rescueList = extractRawMissionsArray(rescueData).filter((m) =>
          allowedCodesList.includes(normalizeMissionCode(m?.missionCode))
        );
        if (rescueList.length > 0 || !droppedPass1Visible) {
          return { parsedData: rescueData, shouldTryNextRoute: false };
        }
      } catch {
        // Keep initial observation cleanly
      }

      return { parsedData: initialParsed, shouldTryNextRoute: droppedPass1Visible };
    };

    for (let i = 0; i < queue.length; i++) {
      if (signal?.aborted) throw new Error('ABORTED');
      const cand = queue[i];
      const provName = providerDisplayName(cand.provider);
      const keyBadge =
        cand.apiKey === SERVER_GEMINI_KEY_TOKEN ? 'Servidor Gemini' : `Chave ${cand.slotId} (${provName})`;
      onProgress(
        Math.min(95, progressPct + Math.min(8, i)),
        `${stepTitle} · ${keyBadge} · ${cand.model}`,
        {
          ...telemetryBase,
          activeSlotId: cand.slotId,
          activeProvider: cand.provider,
          activeModel: cand.model,
        }
      );

      try {
        let parsedData: any;
        try {
          parsedData = await invokeCandidate(cand, skipReferences, false);
        } catch (firstTryErr: any) {
          if (signal?.aborted || String(firstTryErr?.message || '') === 'ABORTED') throw new Error('ABORTED');
          if (isPayloadOrTokenLimitError(firstTryErr)) {
            sawPayloadLimit = true;
            onProgress(
              Math.min(95, progressPct + Math.min(8, i)),
              `${stepTitle} · Compactando envio (${cand.model})...`,
              {
                ...telemetryBase,
                activeSlotId: cand.slotId,
                activeProvider: cand.provider,
                activeModel: cand.model,
              }
            );
            parsedData = await invokeCandidate(cand, true, true);
          } else {
            throw firstTryErr;
          }
        }

        const listAfterRaw = extractRawMissionsArray(parsedData);
        if (!parsedData || typeof parsedData !== 'object' || (!Array.isArray(parsedData.missionsDetected) && listAfterRaw.length === 0)) {
          throw new Error(`Resposta incompleta de ${cand.model} (sem lista de missões).`);
        }
        if (!Array.isArray(parsedData.missionsDetected)) {
          parsedData.missionsDetected = listAfterRaw;
        }

        const audited = await runConsistencyAuditIfNeeded(cand, parsedData);
        parsedData = audited.parsedData;

        if (
          audited.shouldTryNextRoute &&
          queue.slice(i + 1).some((nextCand) => !isCooledDown(nextCand.routeKey))
        ) {
          if (!bestZeroFallback) {
            bestZeroFallback = { parsedData, candidate: cand };
          }
          throw new Error(`${cand.model} omitiu missões visíveis da Etapa 1 — verificando outro modelo.`);
        }

        stickyRouteKey = cand.routeKey;
        return { parsedData, candidate: cand };
      } catch (err: any) {
        if (signal?.aborted || String(err?.message || '') === 'ABORTED') throw new Error('ABORTED');
        lastErr = err;
        if (!String(err?.message || '').includes('verificando outro modelo')) {
          markRouteCooldown(cand.routeKey, err);
        }
        if (stickyRouteKey === cand.routeKey) stickyRouteKey = null;

        if (isPayloadOrTokenLimitError(err)) sawPayloadLimit = true;
        if (isTransientOverloadError(err)) sawTransient = true;

        if (i < queue.length - 1) {
          await new Promise((r) => window.setTimeout(r, 250));
        }
      }
    }

    if (bestZeroFallback) {
      return bestZeroFallback;
    }

    // Retry pass across healthy/diverse slots (uses ultra-slim automatically if any limit was seen)
    const useSlimOnRetry = sawPayloadLimit || isPayloadOrTokenLimitError(lastErr);

    if ((sawTransient || useSlimOnRetry) && !signal?.aborted) {
      const retrySlice = queue.slice(0, Math.min(3, queue.length));
      onProgress(
        Math.min(95, progressPct + 4),
        useSlimOnRetry
          ? 'Reenviando em modo ultracompacto...'
          : 'Pico temporário nas APIs — tentando rota alternativa em 3s...',
        telemetryBase
      );
      await new Promise((r) => window.setTimeout(r, useSlimOnRetry ? 600 : 3200));
      for (const cand of retrySlice) {
        if (signal?.aborted) throw new Error('ABORTED');
        try {
          const parsedData = await invokeCandidate(cand, useSlimOnRetry ? true : skipReferences, useSlimOnRetry);
          stickyRouteKey = cand.routeKey;
          return { parsedData, candidate: cand };
        } catch (retryErr) {
          lastErr = retryErr;
        }
      }

      // If user slots hit transient limits and server has GEMINI_API_KEY, rescue cleanly via server route
      if (health.geminiConfigured && userSlots.length > 0 && !signal?.aborted) {
        const serverModels = await discoverGeminiModelsForKey(SERVER_GEMINI_KEY_TOKEN);
        for (const srvModel of serverModels.slice(0, 2)) {
          if (signal?.aborted) throw new Error('ABORTED');
          const srvCand: RouteCandidate = {
            slotId: 3,
            provider: 'gemini',
            apiKey: SERVER_GEMINI_KEY_TOKEN,
            model: srvModel,
            routeKey: `server:gemini:${srvModel}`,
          };
          try {
            onProgress(
              Math.min(95, progressPct + 6),
              `${stepTitle} · Resgate Servidor Gemini · ${srvModel}`,
              {
                ...telemetryBase,
                activeProvider: 'gemini',
                activeModel: srvModel,
              }
            );
            const parsedData = await invokeCandidate(srvCand, useSlimOnRetry, useSlimOnRetry);
            return { parsedData, candidate: srvCand };
          } catch (srvErr) {
            lastErr = srvErr;
          }
        }
      }
    }

    throw new Error(formatClientGeminiError(lastErr));
  };

  const allowedSanitizeList = activeMissions.map((m) => ({
    code: m.code,
    name: m.name,
    maxScore: m.maxScore || 30,
    validScores: m.validScores,
  }));

  // 1. PHOTO / MULTI-ANGLE MAT SNAPSHOTS PATH
  if (!isVideo) {
    const photoBatch = effectiveMediaFiles.slice(0, 8);
    onProgress(
      24,
      photoBatch.length > 1
        ? `Otimizando ${photoBatch.length} fotos da mesa...`
        : 'Otimizando foto da mesa...',
      { stage: 'video_prep', currentPart: 1, totalParts: 1, completedParts: 0 }
    );
    const maxDim = photoBatch.length > 2 ? 960 : 1180;
    const photoQuality = photoBatch.length > 2 ? 0.78 : 0.82;
    const compressedList = await Promise.all(
      photoBatch.map((pf) => compressPhotoForAnalysis(pf, maxDim, photoQuality))
    );

    const photoMediaParts: any[] = [];
    compressedList.forEach((b64, idx) => {
      if (photoBatch.length > 1) {
        photoMediaParts.push({
          text: `FOTO ${idx + 1}/${compressedList.length} DO TAPETE (${photoBatch[idx].name || `Ângulo ${idx + 1}`}) — combine as evidências de todas as fotos:`,
        });
      }
      photoMediaParts.push({ inlineData: { mimeType: 'image/jpeg', data: b64 } });
    });

    const photoNote =
      photoBatch.length > 1
        ? `${photoBatch.length} fotos do tapete tiradas de ângulos diferentes (#0..#${photoBatch.length - 1}). Integre todas as visões sem duplicar a mesma missão; NÃO invente missões fora do enquadramento.`
        : 'Foto única do tapete da mesa BIOGLOW.';

    // ETAPA 1 — Inventário Visual sem gabarito anexo
    const pass1 = await runPass1VisualInventory(
      photoMediaParts,
      photoNote,
      34,
      photoBatch.length > 1 ? `Analisando ${photoBatch.length} fotos` : 'Analisando foto',
      { stage: 'visual_ai', currentPart: 1, totalParts: 1, completedParts: 0 }
    );

    const focusedCodesForPass2 =
      pass1.succeeded && pass1.visibleCodes.length > 0
        ? Array.from(new Set([...pass1.visibleCodes, ...cleanedInformed])).filter((c) => allowedCodesList.includes(c))
        : cleanedInformed.length > 0
        ? cleanedInformed
        : pass1.succeeded
        ? []
        : allowedCodesList;

    const focusedRefParts =
      focusedCodesForPass2.length > 0 ? buildFocusedReferenceParts(focusedCodesForPass2, 6) : [];

    let parsedData: any;
    let candidate: RouteCandidate;

    // Short-circuit cleanly when Pass 1 confirmed zero visible FLL missions and user requested specific missions (or non-mat image)
    if (pass1.succeeded && pass1.visibleCodes.length === 0 && (cleanedInformed.length > 0 || pass1.outOfFrameZones.length > 0)) {
      parsedData = {
        robotActionsObserved: pass1.robotActionsObserved,
        matZonesAudit: pass1.matZonesAudit || 'Nenhuma missão FLL BIOGLOW identificada no enquadramento.',
        estimatedTotalScore: 0,
        totalTimeFormatted: '00:00',
        totalTimeSeconds: 0,
        overallConfidence: 82,
        summary:
          cleanedInformed.length > 0
            ? `Nenhuma das missões solicitadas (${cleanedInformed.join(', ')}) aparece visivelmente no enquadramento desta foto.`
            : 'Nenhuma missão oficial da FLL BIOGLOW está visível no enquadramento desta mídia.',
        trajectoryNotes: '',
        mechanismNotes: '',
        missionsDetected: [],
      };
      candidate = pass1.candidate || activeSlots.map((s) => ({
        slotId: s.id,
        provider: s.provider,
        apiKey: s.apiKey,
        model: s.preferredModel || 'gemini-2.5-flash',
        routeKey: `slot${s.id}:${s.provider}`,
      }))[0];
    } else {
      const stepRes = await executeWithZeroLossFailover(
        photoMediaParts,
        buildPrompt(photoNote, '', focusedCodesForPass2),
        52,
        photoBatch.length > 1 ? `Etapa 2 · Auditoria com gabarito (${photoBatch.length} fotos)` : 'Etapa 2 · Auditoria com gabarito',
        { stage: 'visual_ai', currentPart: 1, totalParts: 1, completedParts: 0 },
        focusedRefParts.length === 0,
        buildSlimPrompt(photoNote),
        undefined,
        focusedRefParts,
        pass1.visibleCodes.length
      );
      parsedData = stepRes.parsedData;
      candidate = stepRes.candidate;
    }

    onProgress(92, 'Motor BIOGLOW: validando regras do PDF, gabarito e provas visuais...', {
      stage: 'scoring',
      currentPart: 1,
      totalParts: 1,
      completedParts: 1,
    });
    const baseSanitized = sanitizeSegmentOutput(
      parsedData,
      allowedSanitizeList,
      hasGabarito,
      relevantTraining.length,
      cleanedInformed,
      effectiveDockConfig,
      normalizedMode,
      false,
      gabaritoIndexLabelsByCode,
      rulebookSourceLabel
    );
    const sanitized = await attachVisualProofCrops(baseSanitized, compressedList, pass1.metaByCode);
    const reportTotals = computeReportTotals(
      sanitized.missionsDetected as any,
      (sanitized.notVisibleMissions || []) as any
    );
    const doubtsList = sanitized.missionsDetected
      .filter((m) => m.needsVerification || m.status === 'inconclusive')
      .map((m) => `${m.missionCode}: ${m.verificationQuestion || m.uncertainties?.[0] || 'Confirmar condição visual na imagem.'}`);
    const improvementSuggestions = sanitized.missionsDetected
      .map((m) => (m.improvementSuggestion ? `${m.missionCode}: ${m.improvementSuggestion}` : ''))
      .filter(Boolean);
    const modelLabel =
      candidate.apiKey === SERVER_GEMINI_KEY_TOKEN
        ? `Servidor Gemini (${candidate.model})`
        : `Chave ${candidate.slotId} (${candidate.provider}:${candidate.model})`;
    return {
      ...sanitized,
      reportTotals,
      doubtsList,
      improvementSuggestions,
      modelUsed: modelLabel,
      modelsUsedHistory: [modelLabel],
      usedRealVideo: false,
      totalExpectedParts: 1,
      completedPartsCount: 1,
      pendingPartsCount: 0,
      resumedPartsCount: 0,
      resolvedVideoDurationSec: undefined as number | undefined,
    };
  }

  // 2. VIDEO PATH (Real MP4 Video Clips for Gemini + Crisp 960px Individual Keyframes for Fallback & Checkpoints)
  onProgress(14, 'Lendo duração e preparando vídeo...');
  const browserProbedDur = params.videoDuration > 0 ? params.videoDuration : await probeBrowserVideoDuration(mediaFile);
  let totalDur = Math.max(2, browserProbedDur || 30);
  let trimStart = Math.max(0, Math.min(params.trimStartSec ?? 0, totalDur - 1));
  let trimEnd =
    params.trimEndSec !== undefined && params.trimEndSec > trimStart
      ? Math.min(totalDur, params.trimEndSec)
      : totalDur;

  let segments = computeVideoSegments({
    totalDurationSec: totalDur,
    trimStartSec: trimStart,
    trimEndSec: trimEnd,
    captureMode: normalizedMode,
  });

  const buildVideoContextForDuration = (durSec: number) => {
    const tStart = Math.max(0, Math.min(params.trimStartSec ?? 0, durSec - 1));
    const tEnd =
      params.trimEndSec !== undefined && params.trimEndSec > tStart
        ? Math.min(durSec, params.trimEndSec)
        : durSec;
    const segs = computeVideoSegments({
      totalDurationSec: durSec,
      trimStartSec: tStart,
      trimEndSec: tEnd,
      captureMode: normalizedMode,
    });
    const bKey = buildVideoCheckpointBaseKey(
      mediaFile,
      cleanedInformed,
      normalizedMode,
      tStart,
      tEnd,
      effectiveDockConfig
    );
    const ckKey = `${bKey}|${segs.length}`;
    return { tStart, tEnd, segs, ckKey };
  };

  let checkpointKey = `${buildVideoCheckpointBaseKey(
    mediaFile,
    cleanedInformed,
    normalizedMode,
    trimStart,
    trimEnd,
    effectiveDockConfig
  )}|${segments.length}`;

  if (params.resetCheckpoint) {
    deleteCheckpointFromStorage(checkpointKey);
  }

  const completedMap = new Map<number, PersistedSegmentResult>();
  const hydrateCheckpoint = (ckKey: string, expectedTotalParts: number) => {
    completedMap.clear();
    const storedAll = readCheckpointMapFromStorage();
    const existingRecord = memoryCheckpoints.get(ckKey) || storedAll[ckKey];
    if (existingRecord && existingRecord.totalParts === expectedTotalParts) {
      for (const seg of existingRecord.segments) {
        completedMap.set(seg.index, seg);
      }
    }
  };
  hydrateCheckpoint(checkpointKey, segments.length);

  const partResults: Array<{ startSec: number; endSec: number; successfulModel?: string; sanitized: SanitizedSegmentAnalysis }> = [];
  const failedSegments: string[] = [];
  let lastSegErr: unknown = null;
  let resumedCount = 0;
  let lastUsedLabel = '';

  const saveProgressCheckpoint = () => {
    const rec: PersistedCheckpointRecord = {
      key: checkpointKey,
      totalParts: segments.length,
      updatedAt: Date.now(),
      segments: Array.from(completedMap.values()).sort((a, b) => a.index - b.index),
    };
    writeCheckpointToStorage(rec);
  };

  // Prepare real MP4 clips + 960px keyframes on backend FFmpeg when available (so Gemini watches actual motion!)
  let preparedSessionId = '';
  const preparedSegMeta = new Map<number, PreparedServerSegmentInfo>();

  const hasPendingWork = segments.some((seg) => !completedMap.has(seg.index));
  if (hasPendingWork && health.hasServer) {
    try {
      const prepared = await prepareVideoOnServer({
        file: mediaFile,
        trimStartSec: params.trimStartSec ?? 0,
        trimEndSec: params.trimEndSec ?? 0,
        fallbackDurationSec: browserProbedDur,
        captureMode: normalizedMode,
        signal,
        onProgress: (pct, msg) =>
          onProgress(pct, msg, {
            stage: 'video_prep',
            currentPart: 1,
            totalParts: segments.length,
            completedParts: completedMap.size,
          }),
      });
      preparedSessionId = prepared.sessionId;
      totalDur = Math.max(2, prepared.durationSec || totalDur);
      const updatedCtx = buildVideoContextForDuration(totalDur);
      trimStart = updatedCtx.tStart;
      trimEnd = updatedCtx.tEnd;
      segments = updatedCtx.segs;
      checkpointKey = updatedCtx.ckKey;
      if (params.resetCheckpoint) {
        deleteCheckpointFromStorage(checkpointKey);
      }
      hydrateCheckpoint(checkpointKey, segments.length);

      for (const pSeg of prepared.segments) {
        preparedSegMeta.set(pSeg.index, pSeg);
        if (pSeg.keyframes && pSeg.keyframes.length > 0) {
          memoryFrameCache.set(`${checkpointKey}|kf960|${pSeg.index}`, pSeg.keyframes);
        }
      }
    } catch (prepErr: any) {
      if (signal?.aborted || String(prepErr?.message || '') === 'ABORTED') {
        throw new Error('ABORTED');
      }
      console.warn('[FrancoDroid AI] Aviso ao preparar MP4 no servidor, usando extração direta de quadros HD:', prepErr?.message);
    }
  }

  // Extract 6 crisp individual 960px frames only if no server prepared keyframes exist (e.g. static site mode)
  const fallbackFrameCount = 6;
  const missingStaticTasks = segments
    .filter((seg) => !completedMap.has(seg.index) && !preparedSegMeta.has(seg.index))
    .map((seg) => ({
      key: `${checkpointKey}|kf960|${seg.index}`,
      startSec: seg.startSec,
      endSec: seg.endSec,
      targetFrames: fallbackFrameCount,
    }))
    .filter((t) => {
      const cachedF = memoryFrameCache.get(t.key);
      return !cachedF || cachedF.length === 0;
    });

  if (missingStaticTasks.length > 0) {
    try {
      const batchFrames = await extractVideoSegmentKeyframesBatch(
        mediaFile,
        missingStaticTasks,
        signal,
        960,
        0.82,
        (taskIdx, totalTasks) => {
          const pct = 18 + Math.round(((taskIdx + 0.5) / Math.max(1, totalTasks)) * 14);
          onProgress(
            pct,
            totalTasks === 1
              ? `Extraindo ${fallbackFrameCount} quadros HD (960px)...`
              : `Preparando quadros HD da Parte ${taskIdx + 1}/${totalTasks}...`,
            {
              stage: 'video_prep',
              currentPart: taskIdx + 1,
              totalParts: segments.length,
              completedParts: completedMap.size,
            }
          );
        }
      );
      batchFrames.forEach((fList, fKey) => {
        if (fList.length > 0) memoryFrameCache.set(fKey, fList);
      });
    } catch (browserDecodeErr: any) {
      if (signal?.aborted || String(browserDecodeErr?.message || '') === 'ABORTED') {
        throw new Error('ABORTED');
      }
      if (!health.hasServer) throw browserDecodeErr;
      const rescued = await extractVideoFramesViaServer({
        file: mediaFile,
        trimStartSec: params.trimStartSec ?? 0,
        trimEndSec: params.trimEndSec ?? 0,
        fallbackDurationSec: browserProbedDur,
        captureMode: normalizedMode,
        signal,
        onProgress: (pct, msg) =>
          onProgress(pct, msg, {
            stage: 'video_prep',
            currentPart: 1,
            totalParts: segments.length,
            completedParts: completedMap.size,
          }),
      });
      for (const sSeg of rescued.segments) {
        if (sSeg.frames?.length > 0) {
          memoryFrameCache.set(`${checkpointKey}|kf960|${sSeg.index}`, sSeg.frames);
        }
      }
    }
  }

  const isSingleSegment = segments.length === 1;

  for (let i = 0; i < segments.length; i++) {
    if (signal?.aborted) throw new Error('ABORTED');
    const seg = segments[i];

    const cached = completedMap.get(seg.index);
    if (cached) {
      resumedCount++;
      lastUsedLabel = cached.successfulModel || lastUsedLabel;
      onProgress(
        32 + Math.round(((i + 1) / segments.length) * 60),
        `Parte ${i + 1}/${segments.length} já salva — retomando sem refazer...`,
        {
          stage: 'visual_ai',
          currentPart: i + 1,
          totalParts: segments.length,
          completedParts: completedMap.size,
        }
      );
      partResults.push({
        startSec: cached.startSec,
        endSec: cached.endSec,
        successfulModel: cached.successfulModel,
        sanitized: cached.sanitized,
      });
      continue;
    }

    const label = `${formatTimeMMSS(seg.startSec)}–${formatTimeMMSS(seg.endSec)}`;
    const basePct = 32 + Math.round((i / segments.length) * 58);
    const isLastSeg = i === segments.length - 1;

    const pMeta = preparedSegMeta.get(seg.index);
    const frameKey = `${checkpointKey}|kf960|${seg.index}`;

    const loadSegmentFrameParts = async (): Promise<any[]> => {
      let frames = (pMeta?.keyframes && pMeta.keyframes.length > 0 ? pMeta.keyframes : undefined) || memoryFrameCache.get(frameKey);
      if ((!frames || frames.length === 0) && preparedSessionId) {
        try {
          const rf = await fetch(`./api/video/prepared-frames/${encodeURIComponent(preparedSessionId)}/${seg.index}`, {
            signal,
          });
          if (rf.ok) {
            const j = await rf.json().catch(() => ({}));
            if (Array.isArray(j?.keyframes) && j.keyframes.length > 0) {
              const kfList = j.keyframes as Array<{ timestampSec: number; base64Data: string }>;
              frames = kfList;
              memoryFrameCache.set(frameKey, kfList);
            }
          }
        } catch {
          // fallback to browser decode below
        }
      }
      if (!frames || frames.length === 0) {
        frames = await extractVideoSegmentKeyframes(mediaFile, seg.startSec, seg.endSec, 6, signal, 960, 0.82);
        memoryFrameCache.set(frameKey, frames);
      }

      const partsOut: any[] = [];
      frames.slice(0, 6).forEach((kf, kfIdx, arr) => {
        const role =
          kfIdx === 0
            ? 'INÍCIO DO TRECHO'
            : kfIdx === arr.length - 1
            ? 'FIM DO TRECHO (estado final visível)'
            : `INSTANTE #${kfIdx + 1}`;
        partsOut.push({
          text: `${role} (${formatTimeMMSS(kf.timestampSec)}):`,
        });
        partsOut.push({ inlineData: { mimeType: 'image/jpeg', data: kf.base64Data } });
      });
      return partsOut;
    };

    const priorSummaryMap = new Map<string, number>();
    const priorActions: string[] = [];
    for (const prevSeg of partResults) {
      for (const m of prevSeg.sanitized.missionsDetected) {
        const cur = priorSummaryMap.get(m.missionCode) || 0;
        if (m.estimatedScore >= cur) priorSummaryMap.set(m.missionCode, m.estimatedScore);
      }
      if (Array.isArray(prevSeg.sanitized.robotActionsObserved)) {
        priorActions.push(...prevSeg.sanitized.robotActionsObserved.slice(-2));
      }
    }
    const alreadyDetectedSummary = [
      priorSummaryMap.size > 0
        ? `Missões anteriores: ${Array.from(priorSummaryMap.entries())
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([c, pts]) => `${c} (${pts} pts)`)
            .join(', ')}`
        : '',
      priorActions.length > 0 ? `Últimas ações: ${priorActions.slice(-4).join(' -> ')}` : '',
    ]
      .filter(Boolean)
      .join(' | ');

    const segmentDesc =
      normalizedMode === 'full_round'
        ? isSingleSegment
          ? `Round completo (${label}). Analise o vídeo/quadros HD do início ao fim e audite apenas as missões visíveis no tapete.`
          : isLastSeg
          ? `Parte FINAL ${i + 1}/${segments.length} (${label}). Registre ações finais e audite as missões visíveis no enquadramento.`
          : `Parte ${i + 1}/${segments.length} (${label}). Liste as missões visíveis e realizadas neste trecho.`
        : isSingleSegment
        ? `Execução (${label}). Liste EXCLUSIVAMENTE as missões visíveis que o robô tocou/moveu comparando início vs movimento vs fim.`
        : `Parte ${i + 1}/${segments.length} (${label}) da execução. Liste EXCLUSIVAMENTE as missões visíveis tocadas ou movidas pelo robô neste trecho.`;

    try {
      const preparedVideoRef =
        preparedSessionId && pMeta?.hasVideoClip
          ? { sessionId: preparedSessionId, segmentIndex: seg.index, hasVideoClip: true }
          : undefined;

      // ETAPA 1 — Inventário Visual sem gabarito neste trecho
      const pass1 = await runPass1VisualInventory(
        loadSegmentFrameParts,
        segmentDesc,
        basePct + 2,
        isSingleSegment ? `Analisando vídeo (${label})` : `Parte ${i + 1}/${segments.length} (${label})`,
        {
          stage: 'visual_ai',
          currentPart: i + 1,
          totalParts: segments.length,
          completedParts: completedMap.size,
        },
        preparedVideoRef
      );

      const focusedCodesForSeg =
        pass1.succeeded && pass1.visibleCodes.length > 0
          ? Array.from(new Set([...pass1.visibleCodes, ...cleanedInformed])).filter((c) => allowedCodesList.includes(c))
          : cleanedInformed.length > 0
          ? cleanedInformed
          : pass1.succeeded
          ? []
          : allowedCodesList;

      const focusedSegRefs =
        focusedCodesForSeg.length > 0 ? buildFocusedReferenceParts(focusedCodesForSeg, 6) : [];

      const promptText = buildPrompt(segmentDesc, alreadyDetectedSummary, focusedCodesForSeg);

      const { parsedData, candidate } = await executeWithZeroLossFailover(
        preparedVideoRef ? loadSegmentFrameParts : await loadSegmentFrameParts(),
        promptText,
        basePct + 5,
        isSingleSegment ? `Etapa 2 · Auditoria (${label})` : `Parte ${i + 1}/${segments.length} · Etapa 2`,
        {
          stage: 'visual_ai',
          currentPart: i + 1,
          totalParts: segments.length,
          completedParts: completedMap.size,
        },
        focusedSegRefs.length === 0,
        buildSlimPrompt(segmentDesc, alreadyDetectedSummary),
        preparedVideoRef,
        focusedSegRefs,
        pass1.visibleCodes.length
      );

      onProgress(
        Math.min(96, basePct + Math.round(58 / Math.max(1, segments.length))),
        `Motor BIOGLOW validando critérios da Parte ${i + 1}/${segments.length}...`,
        {
          stage: 'scoring',
          currentPart: i + 1,
          totalParts: segments.length,
          completedParts: completedMap.size + 1,
        }
      );

      const baseSanitized = sanitizeSegmentOutput(
        parsedData,
        allowedSanitizeList,
        hasGabarito,
        relevantTraining.length,
        cleanedInformed,
        effectiveDockConfig,
        normalizedMode,
        Boolean(parsedData?.__usedVideoClip),
        gabaritoIndexLabelsByCode,
        rulebookSourceLabel
      );

      // Attach visual proof thumbnail crops from cached segment keyframes
      const segFrames =
        (pMeta?.keyframes && pMeta.keyframes.length > 0 ? pMeta.keyframes : undefined) ||
        memoryFrameCache.get(frameKey) ||
        [];
      const segFrameB64s = segFrames.map((f) => f.base64Data).filter(Boolean);
      const sanitized = await attachVisualProofCrops(baseSanitized, segFrameB64s, pass1.metaByCode);

      const usedLabel =
        candidate.apiKey === SERVER_GEMINI_KEY_TOKEN
          ? `Servidor Gemini (${candidate.model})`
          : `Chave ${candidate.slotId} (${candidate.provider}:${candidate.model})`;
      lastUsedLabel = usedLabel;

      completedMap.set(seg.index, {
        index: seg.index,
        startSec: seg.startSec,
        endSec: seg.endSec,
        successfulModel: usedLabel,
        sanitized,
      });
      saveProgressCheckpoint();

      partResults.push({
        startSec: seg.startSec,
        endSec: seg.endSec,
        successfulModel: usedLabel,
        sanitized,
      });
    } catch (segErr: any) {
      if (signal?.aborted || String(segErr?.message || '') === 'ABORTED') throw new Error('ABORTED');
      lastSegErr = segErr;
      failedSegments.push(`Parte ${i + 1}`);
    }
  }

  if (partResults.length === 0) {
    throw lastSegErr instanceof Error ? lastSegErr : new Error(formatClientGeminiError(lastSegErr));
  }

  if (failedSegments.length === 0) {
    deleteCheckpointFromStorage(checkpointKey);
  }

  const windowSpan = Math.max(2, Math.round(trimEnd - trimStart));
  const merged = mergeSegmentAnalyses(partResults, windowSpan, hasGabarito, relevantTraining.length);

  if (failedSegments.length > 0) {
    const partialMsg = `${partResults.length}/${segments.length} partes concluídas (${failedSegments.join(', ')} pendentes: ${formatClientGeminiError(lastSegErr)}). As partes prontas foram salvas — troque ou adicione uma chave reserva e clique em "Continuar Partes Restantes" sem perder nada!`;
    merged.gabaritoWarning = merged.gabaritoWarning ? `${partialMsg} · ${merged.gabaritoWarning}` : partialMsg;
  }

  const historyList =
    merged.modelsUsedHistory && merged.modelsUsedHistory.length > 0
      ? merged.modelsUsedHistory
      : lastUsedLabel
      ? [lastUsedLabel]
      : ['video-native-gemini'];

  return {
    ...merged,
    modelUsed: historyList.join(' -> '),
    modelsUsedHistory: historyList,
    totalExpectedParts: segments.length,
    completedPartsCount: partResults.length,
    pendingPartsCount: failedSegments.length,
    resumedPartsCount: resumedCount,
    resolvedVideoDurationSec: Math.round(totalDur),
  };
}
