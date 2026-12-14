import {
  AiKeySlot,
  AiSlotProvider,
  detectAiProviderFromKey,
} from '../utils/aiFailoverPlan';

export const AI_KEY_VAULT_STORAGE_KEY = 'francodroid_ai_key_vault_v2';

// Legacy keys retained for seamless migration & backwards compatibility
export const GEMINI_API_KEY_STORAGE_KEY = 'francodroid_user_gemini_api_key';
export const GROQ_API_KEY_STORAGE_KEY = 'francodroid_user_groq_api_key';
export const OPENROUTER_API_KEY_STORAGE_KEY = 'francodroid_user_openrouter_api_key';

function defaultSlot(id: 1 | 2 | 3): AiKeySlot {
  return {
    id,
    label: id === 1 ? 'Chave Principal' : `Chave Reserva ${id - 1}`,
    apiKey: '',
    provider: 'gemini',
    autoDetected: true,
    enabled: true,
    preferredModel: 'auto',
  };
}

export function loadAiKeyVault(): AiKeySlot[] {
  const base: AiKeySlot[] = [defaultSlot(1), defaultSlot(2), defaultSlot(3)];
  if (typeof window === 'undefined') return base;

  try {
    const raw = localStorage.getItem(AI_KEY_VAULT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length === 3) {
        return ([1, 2, 3] as const).map((slotId, idx) => {
          const item = parsed[idx] || {};
          const key = String(item.apiKey || '').trim();
          const autoDetected = item.autoDetected !== false;
          const provider: AiSlotProvider =
            autoDetected && key
              ? detectAiProviderFromKey(key)
              : item.provider === 'groq' || item.provider === 'openrouter' || item.provider === 'gemini'
              ? item.provider
              : key
              ? detectAiProviderFromKey(key)
              : 'gemini';
          return {
            id: slotId,
            label: slotId === 1 ? 'Chave Principal' : `Chave Reserva ${slotId - 1}`,
            apiKey: key,
            provider,
            autoDetected,
            enabled: item.enabled !== false,
            preferredModel: String(item.preferredModel || 'auto'),
          };
        });
      }
    }

    // One-time migration from legacy 3 individual keys
    const oldGemini = (localStorage.getItem(GEMINI_API_KEY_STORAGE_KEY) || '').trim();
    const oldOpenRouter = (localStorage.getItem(OPENROUTER_API_KEY_STORAGE_KEY) || '').trim();
    const oldGroq = (localStorage.getItem(GROQ_API_KEY_STORAGE_KEY) || '').trim();

    const legacyFound: Array<{ apiKey: string; provider: AiSlotProvider }> = [];
    if (oldGemini) legacyFound.push({ apiKey: oldGemini, provider: 'gemini' });
    if (oldOpenRouter) legacyFound.push({ apiKey: oldOpenRouter, provider: 'openrouter' });
    if (oldGroq) legacyFound.push({ apiKey: oldGroq, provider: 'groq' });

    if (legacyFound.length > 0) {
      legacyFound.slice(0, 3).forEach((entry, idx) => {
        base[idx] = {
          ...base[idx],
          apiKey: entry.apiKey,
          provider: entry.provider,
          autoDetected: true,
          enabled: true,
        };
      });
      saveAiKeyVault(base);
    }
  } catch {
    // ignore storage read errors
  }

  return base;
}

export function saveAiKeyVault(slots: AiKeySlot[]): void {
  if (typeof window === 'undefined') return;
  try {
    const normalized: AiKeySlot[] = ([1, 2, 3] as const).map((id, idx) => {
      const src = slots[idx] || defaultSlot(id);
      const apiKey = String(src.apiKey || '').trim();
      const autoDetected = src.autoDetected !== false;
      const provider =
        autoDetected && apiKey ? detectAiProviderFromKey(apiKey) : src.provider || 'gemini';
      return {
        id,
        label: id === 1 ? 'Chave Principal' : `Chave Reserva ${id - 1}`,
        apiKey,
        provider,
        autoDetected,
        enabled: src.enabled !== false,
        preferredModel: src.preferredModel || 'auto',
      };
    });

    localStorage.setItem(AI_KEY_VAULT_STORAGE_KEY, JSON.stringify(normalized));

    // Mirror first enabled & configured key of each provider type for backward compatibility
    const firstGem = normalized.find((s) => s.enabled !== false && s.apiKey && s.provider === 'gemini')?.apiKey || '';
    const firstOr = normalized.find((s) => s.enabled !== false && s.apiKey && s.provider === 'openrouter')?.apiKey || '';
    const firstGroq = normalized.find((s) => s.enabled !== false && s.apiKey && s.provider === 'groq')?.apiKey || '';

    if (firstGem) localStorage.setItem(GEMINI_API_KEY_STORAGE_KEY, firstGem);
    else localStorage.removeItem(GEMINI_API_KEY_STORAGE_KEY);

    if (firstOr) localStorage.setItem(OPENROUTER_API_KEY_STORAGE_KEY, firstOr);
    else localStorage.removeItem(OPENROUTER_API_KEY_STORAGE_KEY);

    if (firstGroq) localStorage.setItem(GROQ_API_KEY_STORAGE_KEY, firstGroq);
    else localStorage.removeItem(GROQ_API_KEY_STORAGE_KEY);
  } catch {
    // ignore storage write errors
  }
}

export function getActiveVaultSlots(): AiKeySlot[] {
  return loadAiKeyVault().filter((s) => s.enabled !== false && Boolean(s.apiKey.trim()));
}

export function hasAnyVaultKey(): boolean {
  return getActiveVaultSlots().length > 0;
}
