import React, { useState, useEffect } from 'react';
import {
  Check,
  Eye,
  EyeOff,
  ExternalLink,
  Loader2,
  Trash2,
  AlertCircle,
  CheckCircle2,
  ArrowRight,
} from 'lucide-react';
import {
  AiKeySlot,
  AiSlotProvider,
  detectAiProviderFromKey,
  providerDisplayName,
} from '../utils/aiFailoverPlan';
import { loadAiKeyVault, saveAiKeyVault } from '../services/aiKeyVault';
import { validateAnyAiKey } from '../services/clientAiEngine';

interface AiKeysViewProps {
  onVaultChanged: (slots: AiKeySlot[]) => void;
  onNavigateToAnalyze: () => void;
  onShowToast: (message: string, type: 'success' | 'error' | 'info') => void;
}

const GEMINI_PRIORITY_OPTIONS = [
  { id: 'auto', label: 'Automático (Maior precisão + backup anti-503)' },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Alta precisão)' },
  { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash (Padrão vídeo)' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Alta velocidade)' },
  { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite (Reserva rápida)' },
  { id: 'gemma-4-31b-it', label: 'Gemma 4 31B (Backup visão)' },
];

export const AiKeysView: React.FC<AiKeysViewProps> = ({
  onVaultChanged,
  onNavigateToAnalyze,
  onShowToast,
}) => {
  const [slots, setSlots] = useState<AiKeySlot[]>(() => loadAiKeyVault());
  const [visibleMap, setVisibleMap] = useState<Record<number, boolean>>({});
  const [validatingMap, setValidatingMap] = useState<Record<number, boolean>>({});
  const [statusMap, setStatusMap] = useState<
    Record<number, { state: 'idle' | 'valid' | 'invalid'; message?: string }>
  >({});

  useEffect(() => {
    const loaded = loadAiKeyVault();
    setSlots(loaded);
    const initialStatuses: Record<number, { state: 'idle' | 'valid' | 'invalid'; message?: string }> = {};
    for (const s of loaded) {
      if (s.apiKey.trim()) {
        initialStatuses[s.id] = {
          state: 'valid',
          message: `Salva (${providerDisplayName(s.provider)})`,
        };
      }
    }
    setStatusMap(initialStatuses);
  }, []);

  const persistSlots = (nextSlots: AiKeySlot[]) => {
    setSlots(nextSlots);
    saveAiKeyVault(nextSlots);
    onVaultChanged(nextSlots);
  };

  const handleKeyInputChange = (slotId: 1 | 2 | 3, value: string) => {
    const next = slots.map((s) => {
      if (s.id !== slotId) return s;
      const trimmed = value.trim();
      const detected = trimmed && s.autoDetected ? detectAiProviderFromKey(trimmed) : s.provider;
      return { ...s, apiKey: value, provider: detected };
    });
    setSlots(next);
    setStatusMap((prev) => ({ ...prev, [slotId]: { state: 'idle' } }));
  };

  const handleProviderChange = (slotId: 1 | 2 | 3, mode: 'auto' | AiSlotProvider) => {
    const next = slots.map((s) => {
      if (s.id !== slotId) return s;
      if (mode === 'auto') {
        const detected = s.apiKey.trim() ? detectAiProviderFromKey(s.apiKey) : 'gemini';
        return { ...s, autoDetected: true, provider: detected };
      }
      return { ...s, autoDetected: false, provider: mode };
    });
    persistSlots(next);
  };

  const handlePreferredModelChange = (slotId: 1 | 2 | 3, modelId: string) => {
    const next = slots.map((s) => (s.id === slotId ? { ...s, preferredModel: modelId } : s));
    persistSlots(next);
  };

  const handleValidateAndSave = async (slotId: 1 | 2 | 3) => {
    const target = slots.find((s) => s.id === slotId);
    if (!target) return;
    const trimmed = target.apiKey.trim();

    if (!trimmed) {
      handleClearSlot(slotId);
      return;
    }

    setValidatingMap((prev) => ({ ...prev, [slotId]: true }));
    const effectiveProvider = target.autoDetected ? detectAiProviderFromKey(trimmed) : target.provider;

    try {
      const check = await validateAnyAiKey(trimmed, effectiveProvider);
      if (check.valid) {
        const updated = slots.map((s) =>
          s.id === slotId ? { ...s, apiKey: trimmed, provider: check.provider } : s
        );
        persistSlots(updated);
        setStatusMap((prev) => ({
          ...prev,
          [slotId]: { state: 'valid', message: check.message },
        }));
        onShowToast(`${target.label}: ${check.message}`, check.quotaWarning ? 'info' : 'success');
      } else {
        setStatusMap((prev) => ({
          ...prev,
          [slotId]: { state: 'invalid', message: check.message },
        }));
        onShowToast(check.message, 'error');
      }
    } finally {
      setValidatingMap((prev) => ({ ...prev, [slotId]: false }));
    }
  };

  const handleClearSlot = (slotId: 1 | 2 | 3) => {
    const next = slots.map((s) =>
      s.id === slotId
        ? { ...s, apiKey: '', autoDetected: true, enabled: true, provider: 'gemini' as AiSlotProvider }
        : s
    );
    persistSlots(next);
    setStatusMap((prev) => ({ ...prev, [slotId]: { state: 'idle' } }));
    onShowToast(`Chave ${slotId} removida.`, 'info');
  };

  const handleToggleEnabled = (slotId: 1 | 2 | 3) => {
    const target = slots.find((s) => s.id === slotId);
    const nextEnabled = target?.enabled === false;
    const next = slots.map((s) => (s.id === slotId ? { ...s, enabled: nextEnabled } : s));
    persistSlots(next);
    onShowToast(
      `Chave ${slotId} ${nextEnabled ? 'ativada para uso nas análises.' : 'desativada temporariamente.'}`,
      'info'
    );
  };

  const activeCount = slots.filter((s) => s.enabled !== false && Boolean(s.apiKey.trim())).length;

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-white">
            Chaves de IA e Failover Automático
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Configure até 3 chaves (Gemini, OpenRouter ou Groq). Ao trocar de modelo ou chave, nenhuma informação do vídeo é perdida.
          </p>
        </div>

        {activeCount > 0 && (
          <button
            type="button"
            onClick={onNavigateToAnalyze}
            className="px-4 py-2 rounded-md bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5 shrink-0 transition-colors"
          >
            <span>Analisar Round</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      <div className="space-y-4">
        {slots.map((slot) => {
          const isPrimary = slot.id === 1;
          const isVisible = Boolean(visibleMap[slot.id]);
          const isBusy = Boolean(validatingMap[slot.id]);
          const status = statusMap[slot.id] || { state: 'idle' };
          const hasStored = Boolean(slot.apiKey.trim());

          return (
            <div key={slot.id} className="fd-surface rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 text-sm">
                  <span className="font-mono text-xs font-bold text-cyan-400 tabular-nums">
                    0{slot.id}
                  </span>
                  <h2 className="font-semibold text-white">
                    {isPrimary ? 'Chave Principal' : `Chave Reserva ${slot.id - 1}`}
                  </h2>
                  <span className="text-slate-600">·</span>
                  <span className="text-xs font-mono text-slate-400">
                    {providerDisplayName(slot.provider)}
                  </span>
                </div>

                <div className="text-xs flex items-center gap-3">
                  {hasStored && (
                    <button
                      type="button"
                      onClick={() => handleToggleEnabled(slot.id)}
                      className={`px-2.5 py-1 rounded border font-medium transition-colors ${
                        slot.enabled === false
                          ? 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                          : 'bg-emerald-950/40 border-emerald-700/60 text-emerald-300 hover:bg-emerald-950/60'
                      }`}
                    >
                      {slot.enabled === false ? 'Desativada' : 'Ativa'}
                    </button>
                  )}
                  {status.state === 'valid' && (
                    <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>{status.message || 'Conectada'}</span>
                    </span>
                  )}
                  {status.state === 'invalid' && (
                    <span className="inline-flex items-center gap-1 text-rose-400 font-medium">
                      <AlertCircle className="w-3.5 h-3.5" />
                      <span>{status.message || 'Inválida'}</span>
                    </span>
                  )}
                  {status.state === 'idle' && !hasStored && (
                    <span className="text-slate-500">Vazia</span>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-8 relative">
                  <input
                    type={isVisible ? 'text' : 'password'}
                    value={slot.apiKey}
                    onChange={(e) => handleKeyInputChange(slot.id, e.target.value)}
                    placeholder="Cole uma chave Gemini (AIza...), OpenRouter (sk-or-...) ou Groq (gsk_...)"
                    className="w-full bg-[#090d16] border border-slate-700/80 rounded-md pl-3.5 pr-10 py-2.5 text-xs text-slate-100 placeholder:text-slate-500 font-mono focus:outline-none focus:border-cyan-400"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setVisibleMap((prev) => ({ ...prev, [slot.id]: !isVisible }))
                    }
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-white"
                    aria-label={isVisible ? 'Ocultar chave' : 'Mostrar chave'}
                  >
                    {isVisible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>

                <div className="sm:col-span-4">
                  <select
                    value={slot.autoDetected ? 'auto' : slot.provider}
                    onChange={(e) =>
                      handleProviderChange(slot.id, e.target.value as 'auto' | AiSlotProvider)
                    }
                    className="w-full bg-[#090d16] border border-slate-700/80 rounded-md px-3 py-2.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-400"
                  >
                    <option value="auto">Provedor: Automático</option>
                    <option value="gemini">Google Gemini</option>
                    <option value="openrouter">OpenRouter Vision</option>
                    <option value="groq">Groq Vision</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  {slot.provider === 'gemini' && hasStored && (
                    <select
                      value={slot.preferredModel || 'auto'}
                      onChange={(e) => handlePreferredModelChange(slot.id, e.target.value)}
                      className="bg-[#090d16] border border-slate-700/80 rounded-md px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-400"
                    >
                      {GEMINI_PRIORITY_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  )}

                  {hasStored && (
                    <button
                      type="button"
                      onClick={() => handleClearSlot(slot.id)}
                      className="text-slate-400 hover:text-rose-400 inline-flex items-center gap-1 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Remover</span>
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  disabled={isBusy || !slot.apiKey.trim()}
                  onClick={() => void handleValidateAndSave(slot.id)}
                  className="px-4 py-2 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed border border-slate-700 text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors"
                >
                  {isBusy ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" />
                      <span>Validando...</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Validar e Salvar</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <div className="fd-surface-inset rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-400">
        <span>
          Combine chaves Gemini de contas diferentes ou OpenRouter/Groq para alternância automática sem perder trechos.
        </span>
        <div className="flex flex-wrap items-center gap-4 shrink-0 font-medium text-cyan-400">
          <a
            href="https://aistudio.google.com/app/apikey"
            target="_blank"
            rel="noreferrer"
            className="hover:underline inline-flex items-center gap-1"
          >
            <span>Google AI Studio</span>
            <ExternalLink className="w-3 h-3" />
          </a>
          <a
            href="https://openrouter.ai/keys"
            target="_blank"
            rel="noreferrer"
            className="hover:underline inline-flex items-center gap-1"
          >
            <span>OpenRouter</span>
            <ExternalLink className="w-3 h-3" />
          </a>
          <a
            href="https://console.groq.com/keys"
            target="_blank"
            rel="noreferrer"
            className="hover:underline inline-flex items-center gap-1"
          >
            <span>Groq</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      </div>
    </div>
  );
};
