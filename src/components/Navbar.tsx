import React from 'react';
import { Cloud, CloudOff } from 'lucide-react';

export type TabKey = 'analyze' | 'history' | 'folders' | 'api';

interface NavbarProps {
  activeTab: TabKey;
  onSelectTab: (tab: TabKey) => void;
  missionsCount: number;
  roundsCount: number;
  activeKeysCount: number;
  cloudUserEmail?: string | null;
  onCloudAction?: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  activeTab,
  onSelectTab,
  missionsCount,
  roundsCount,
  activeKeysCount,
  cloudUserEmail = null,
  onCloudAction,
}) => {
  const tabs: Array<{ key: TabKey; label: string; count?: number }> = [
    { key: 'analyze', label: 'Analisar Round' },
    { key: 'history', label: 'Histórico', count: roundsCount },
    { key: 'folders', label: 'Regras e Gabarito', count: missionsCount },
    { key: 'api', label: 'Chaves de IA', count: activeKeysCount },
  ];

  return (
    <header className="sticky top-0 z-40 w-full bg-[#090d16] border-b border-slate-800/80">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-wrap sm:flex-nowrap items-center justify-between sm:h-14 gap-x-4">
        {/* Zone 1: Wordmark */}
        <button
          type="button"
          onClick={() => onSelectTab('analyze')}
          className="order-1 h-12 sm:h-auto flex items-baseline gap-2.5 text-left shrink-0 focus:outline-none"
        >
          <span className="font-display font-bold text-[17px] tracking-tight text-white">
            FrancoDroid
          </span>
          <span className="text-[11px] font-mono font-medium uppercase tracking-widest text-slate-400">
            BIOGLOW
          </span>
        </button>

        {/* Zone 2: Clean Underline Navigation */}
        <nav className="order-3 sm:order-2 w-full sm:w-auto grid grid-cols-4 sm:flex items-center sm:h-14 gap-1 sm:gap-6 border-t border-slate-800/70 sm:border-0">
          {tabs.map((tab) => {
            const isActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => onSelectTab(tab.key)}
                className={`relative sm:h-full py-2.5 sm:py-0 px-1 text-[11px] sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5 border-b-2 ${
                  isActive
                    ? 'border-cyan-400 text-white'
                    : 'border-transparent text-slate-400 hover:text-slate-100'
                }`}
              >
                <span className="truncate">{tab.label}</span>
                {typeof tab.count === 'number' && tab.count > 0 && (
                  <span
                    className={`font-mono text-[11px] ${
                      isActive ? 'text-cyan-400' : 'text-slate-500'
                    }`}
                  >
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single Cloud CTA */}
        <div className="order-2 sm:order-3 shrink-0">
          {onCloudAction && (
            <button
              type="button"
              onClick={onCloudAction}
              title={
                cloudUserEmail
                  ? `Nuvem ativa (${cloudUserEmail})`
                  : 'Conectar conta Google para salvar rounds na nuvem'
              }
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap ${
                cloudUserEmail
                  ? 'bg-emerald-950/40 border-emerald-700/50 text-emerald-300 hover:bg-emerald-950/70'
                  : 'bg-[#111827] border-slate-700/80 text-slate-200 hover:border-slate-500'
              }`}
            >
              {cloudUserEmail ? (
                <Cloud className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : (
                <CloudOff className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              )}
              <span>{cloudUserEmail ? 'Nuvem ativa' : 'Conectar Google'}</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
