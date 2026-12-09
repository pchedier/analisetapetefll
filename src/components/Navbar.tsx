import React from 'react';
import { Cloud, CloudOff } from 'lucide-react';

export type TabKey = 'analyze' | 'api' | 'history' | 'folders';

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
    { key: 'analyze', label: 'Round Test' },
    { key: 'api', label: 'Chaves de IA', count: activeKeysCount },
    { key: 'history', label: 'Histórico', count: roundsCount },
    { key: 'folders', label: 'Gabarito', count: missionsCount },
  ];

  return (
    <header className="sticky top-0 z-40 w-full bg-[#0b1120]/95 backdrop-blur-sm border-b border-slate-800">
      <div className="max-w-6xl mx-auto px-3 sm:px-6 flex flex-wrap sm:flex-nowrap items-center justify-between sm:h-14 gap-x-3">
        {/* Zone 1: Wordmark */}
        <button
          type="button"
          onClick={() => onSelectTab('analyze')}
          className="order-1 h-12 sm:h-auto flex items-baseline gap-2 text-left shrink-0 focus:outline-none"
        >
          <span className="font-bold text-base tracking-tight text-white">
            FrancoDroid
          </span>
          <span className="text-[11px] sm:text-xs font-mono text-slate-400">
            BIOGLOW
          </span>
        </button>

        {/* Zone 2: Primary Navigation (4-col bar on mobile, centered row on sm+) */}
        <nav className="order-3 sm:order-2 w-full sm:w-auto grid grid-cols-4 sm:flex items-center gap-1 sm:gap-2 border-t border-slate-800/70 sm:border-0 py-1.5 sm:py-0">
          {tabs.map((tab) => {
            const isActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => onSelectTab(tab.key)}
                className={`px-1.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-1 sm:gap-1.5 ${
                  isActive
                    ? 'bg-slate-800 text-cyan-300 border border-slate-700'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/50 border border-transparent'
                }`}
              >
                <span className="truncate">{tab.label}</span>
                {typeof tab.count === 'number' && tab.count > 0 && (
                  <span
                    className={`font-mono text-[10px] sm:text-[11px] shrink-0 ${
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

        {/* Zone 3: Single Cloud Sync Action */}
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
              className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                cloudUserEmail
                  ? 'bg-emerald-950/50 border-emerald-700/60 text-emerald-300 hover:bg-emerald-950/80'
                  : 'bg-slate-800/80 border-slate-700 text-slate-200 hover:bg-slate-800'
              }`}
            >
              {cloudUserEmail ? (
                <Cloud className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : (
                <CloudOff className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              )}
              <span>
                {cloudUserEmail ? 'Nuvem Ativa' : 'Entrar Google'}
              </span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
