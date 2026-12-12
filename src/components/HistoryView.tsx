import React, { useState, useRef } from 'react';
import {
  Search,
  Trash2,
  X,
  Trophy,
  Cloud,
  Download,
  Upload,
  CheckCircle2,
  LogOut,
} from 'lucide-react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
} from 'recharts';
import { Round, Mission } from '../types/fll';
import { formatSeconds, computeMissionEvolutionData } from '../utils/fllCalculations';
import { StorageService } from '../services/storageService';

interface HistoryViewProps {
  rounds: Round[];
  missions: Mission[];
  trainingCount?: number;
  cloudUserEmail?: string | null;
  onConnectCloud?: () => void;
  onDisconnectCloud?: () => void;
  onImportBackup?: (jsonText: string) => void;
  onEditRound: (round: Round) => void;
  onDeleteRound: (id: string) => void;
  onShowToast: (message: string, type: 'success' | 'error' | 'info') => void;
}

export const HistoryView: React.FC<HistoryViewProps> = ({
  rounds,
  missions,
  trainingCount = 0,
  cloudUserEmail = null,
  onConnectCloud,
  onDisconnectCloud,
  onImportBackup,
  onDeleteRound,
  onShowToast,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [sortBy, setSortBy] = useState<'date_desc' | 'score_desc' | 'time_asc'>('date_desc');
  const [selectedForCompare, setSelectedForCompare] = useState<string[]>([]);
  const [isCompareModalOpen, setIsCompareModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'rounds' | 'mission_evolution'>('rounds');
  const [selectedMissionCode, setSelectedMissionCode] = useState<string>(
    missions[0]?.code || 'M01'
  );
  const [roundToDeleteId, setRoundToDeleteId] = useState<string | null>(null);
  const backupInputRef = useRef<HTMLInputElement>(null);

  const bestScore = rounds.length > 0 ? Math.max(...rounds.map((r) => r.totalScore)) : 0;
  const averageScore =
    rounds.length > 0
      ? Math.round(rounds.reduce((sum, r) => sum + r.totalScore, 0) / rounds.length)
      : 0;

  const handleExportBackup = () => {
    try {
      const json = StorageService.exportFullBackup();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `francodroid-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      onShowToast('Backup completo (Histórico + Treinos da IA) baixado!', 'success');
    } catch {
      onShowToast('Não foi possível exportar o backup.', 'error');
    }
  };

  const handleBackupFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      onImportBackup?.(text);
    } catch {
      onShowToast('Erro ao ler arquivo de backup.', 'error');
    }
  };

  const filteredRounds = rounds
    .filter((r) => {
      const q = searchTerm.toLowerCase();
      if (!q) return true;
      return (
        (r.operator && r.operator.toLowerCase().includes(q)) ||
        (r.strategy && r.strategy.toLowerCase().includes(q)) ||
        (r.notes && r.notes.toLowerCase().includes(q)) ||
        `round ${r.roundNumber}`.includes(q)
      );
    })
    .sort((a, b) => {
      if (sortBy === 'score_desc') return b.totalScore - a.totalScore;
      if (sortBy === 'time_asc') return a.totalTimeSeconds - b.totalTimeSeconds;
      return b.createdAt - a.createdAt;
    });

  const toggleCompare = (id: string) => {
    setSelectedForCompare((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length >= 2) {
        onShowToast('Selecione até 2 rounds para comparar.', 'info');
        return [prev[1], id];
      }
      return [...prev, id];
    });
  };

  const roundsToCompare = rounds.filter((r) => selectedForCompare.includes(r.id));
  const missionEvolutionData = computeMissionEvolutionData(rounds, selectedMissionCode);
  const missionAvgScore =
    missionEvolutionData.length > 0
      ? Math.round(
          (missionEvolutionData.reduce((acc, item) => acc + item.pontos, 0) /
            missionEvolutionData.length) *
            10
        ) / 10
      : 0;
  const missionBestScore =
    missionEvolutionData.length > 0
      ? Math.max(...missionEvolutionData.map((item) => item.pontos))
      : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-white">
            Histórico de Rounds
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Registros oficiais da equipe, comparação entre saídas e evolução por missão.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <input
            ref={backupInputRef}
            type="file"
            accept=".json,application/json"
            onChange={handleBackupFileSelected}
            className="hidden"
          />
          <button
            type="button"
            onClick={handleExportBackup}
            className="px-3 py-1.5 rounded-md bg-[#111827] hover:bg-slate-800 border border-slate-700/80 text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
          >
            <Download className="w-3.5 h-3.5 text-cyan-400" />
            <span>Exportar JSON</span>
          </button>
          <button
            type="button"
            onClick={() => backupInputRef.current?.click()}
            className="px-3 py-1.5 rounded-md bg-[#111827] hover:bg-slate-800 border border-slate-700/80 text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
          >
            <Upload className="w-3.5 h-3.5 text-emerald-400" />
            <span>Restaurar</span>
          </button>
          {cloudUserEmail ? (
            <button
              type="button"
              onClick={onDisconnectCloud}
              className="px-3 py-1.5 rounded-md bg-emerald-950/30 border border-emerald-700/50 text-emerald-300 text-xs font-medium inline-flex items-center gap-1.5"
              title={`Conectado: ${cloudUserEmail}`}
            >
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              <span>{cloudUserEmail}</span>
              <LogOut className="w-3.5 h-3.5 ml-1 text-slate-400 hover:text-rose-300" />
            </button>
          ) : (
            onConnectCloud && (
              <button
                type="button"
                onClick={onConnectCloud}
                className="px-3.5 py-1.5 rounded-md bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5 transition-colors"
              >
                <Cloud className="w-3.5 h-3.5" />
                <span>Conectar Google</span>
              </button>
            )
          )}
        </div>
      </div>

      {/* 4-column KPI strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="fd-surface rounded-lg p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Total de Rounds
          </div>
          <div className="font-mono text-2xl font-bold text-white mt-1 tabular-nums">
            {rounds.length}
          </div>
        </div>
        <div className="fd-surface rounded-lg p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Maior Pontuação
          </div>
          <div className="font-mono text-2xl font-bold text-cyan-300 mt-1 tabular-nums">
            {bestScore} pts
          </div>
        </div>
        <div className="fd-surface rounded-lg p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Média da Equipe
          </div>
          <div className="font-mono text-2xl font-bold text-emerald-300 mt-1 tabular-nums">
            {averageScore} pts
          </div>
        </div>
        <div className="fd-surface rounded-lg p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Correções na IA
          </div>
          <div className="font-mono text-2xl font-bold text-white mt-1 tabular-nums">
            {trainingCount}
          </div>
        </div>
      </div>

      {/* View Switcher & Compare Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex p-1 rounded-md bg-[#111827] border border-slate-800/80">
          <button
            type="button"
            onClick={() => setActiveTab('rounds')}
            className={`px-3.5 py-1.5 rounded text-xs font-medium transition-colors ${
              activeTab === 'rounds'
                ? 'bg-slate-800 text-cyan-300'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Rounds Salvos ({filteredRounds.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('mission_evolution')}
            className={`px-3.5 py-1.5 rounded text-xs font-medium transition-colors ${
              activeTab === 'mission_evolution'
                ? 'bg-slate-800 text-cyan-300'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Evolução por Missão
          </button>
        </div>

        {selectedForCompare.length > 0 && (
          <div className="flex items-center gap-3 text-xs">
            <span className="font-mono text-cyan-300 tabular-nums">
              {selectedForCompare.length}/2 selecionados
            </span>
            <button
              type="button"
              onClick={() => setSelectedForCompare([])}
              className="text-slate-400 hover:text-white"
            >
              Limpar
            </button>
            {selectedForCompare.length === 2 && (
              <button
                type="button"
                onClick={() => setIsCompareModalOpen(true)}
                className="px-3.5 py-1.5 rounded-md bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-semibold"
              >
                Comparar Rounds
              </button>
            )}
          </div>
        )}
      </div>

      {activeTab === 'rounds' && (
        <div className="fd-surface rounded-lg overflow-hidden">
          <div className="p-3.5 border-b border-slate-800/80 flex flex-col sm:flex-row items-center gap-3">
            <div className="relative flex-1 w-full">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Buscar por round, piloto ou anotação..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full bg-[#090d16] border border-slate-700/80 rounded-md pl-9 pr-3 py-2 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
              />
            </div>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as any)}
              className="w-full sm:w-auto bg-[#090d16] border border-slate-700/80 rounded-md px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-cyan-400"
            >
              <option value="date_desc">Mais recentes</option>
              <option value="score_desc">Maior pontuação</option>
              <option value="time_asc">Menor tempo</option>
            </select>
          </div>

          {filteredRounds.length === 0 ? (
            <div className="p-12 text-center space-y-2">
              <Trophy className="w-8 h-8 text-slate-600 mx-auto" />
              <p className="text-sm font-semibold text-white">Nenhum round registrado ainda</p>
              <p className="text-xs text-slate-400">
                Analise um vídeo ou foto na aba principal e clique em Salvar Round.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-800/70">
              {filteredRounds.map((round) => {
                const isSelected = selectedForCompare.includes(round.id);
                return (
                  <div
                    key={round.id}
                    className={`p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-colors ${
                      isSelected ? 'bg-cyan-950/20' : 'hover:bg-[#090d16]/50'
                    }`}
                  >
                    <div className="flex items-start sm:items-center gap-3 min-w-0">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleCompare(round.id)}
                        className="mt-1 sm:mt-0 rounded border-slate-700 bg-[#090d16] text-cyan-400 focus:ring-0 cursor-pointer"
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-mono font-bold text-white tabular-nums">
                            Round #{round.roundNumber}
                          </span>
                          <span className="text-slate-600">·</span>
                          <span className="font-mono text-slate-400 tabular-nums">
                            {new Date(round.createdAt).toLocaleDateString('pt-BR')} ·{' '}
                            {new Date(round.createdAt).toLocaleTimeString('pt-BR', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                          <span className="text-slate-600">·</span>
                          <span className="text-slate-300">{round.operator || 'Equipe FrancoDroid'}</span>
                          <span className="text-slate-600">·</span>
                          <span className="font-mono text-slate-400 tabular-nums">
                            {formatSeconds(round.totalTimeSeconds)}
                          </span>
                        </div>
                        {round.notes && (
                          <p className="text-xs text-slate-400 mt-1 truncate max-w-2xl">
                            {round.notes}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
                      <span className="font-mono text-xl font-bold text-cyan-300 tabular-nums">
                        {round.totalScore} <span className="text-xs font-normal text-slate-400">pts</span>
                      </span>

                      {roundToDeleteId === round.id ? (
                        <div className="flex items-center gap-1.5 text-xs">
                          <button
                            type="button"
                            onClick={() => {
                              onDeleteRound(round.id);
                              setRoundToDeleteId(null);
                            }}
                            className="px-2.5 py-1 rounded bg-rose-500 text-white font-semibold"
                          >
                            Excluir
                          </button>
                          <button
                            type="button"
                            onClick={() => setRoundToDeleteId(null)}
                            className="px-2 py-1 rounded bg-slate-800 text-slate-300"
                          >
                            Cancelar
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setRoundToDeleteId(round.id)}
                          title="Excluir round"
                          className="p-1.5 text-slate-500 hover:text-rose-400 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {activeTab === 'mission_evolution' && (
        <div className="fd-surface rounded-lg p-5 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-white">
                Desempenho de {selectedMissionCode} ao Longo dos Rounds
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Considera somente rounds em que {selectedMissionCode} foi registrada.
              </p>
            </div>

            <select
              value={selectedMissionCode}
              onChange={(e) => setSelectedMissionCode(e.target.value)}
              className="bg-[#090d16] border border-slate-700/80 rounded-md px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-400"
            >
              {(missions.length > 0 ? missions : [{ code: 'M01', name: 'Exploração Orbital' }]).map(
                (m) => (
                  <option key={m.code} value={m.code}>
                    {m.code} — {m.name}
                  </option>
                )
              )}
            </select>
          </div>

          {missionEvolutionData.length > 0 && (
            <div className="flex items-center gap-6 text-xs font-mono tabular-nums border-b border-slate-800/80 pb-3">
              <span className="text-slate-400">
                Aparições: <strong className="text-white">{missionEvolutionData.length}</strong>
              </span>
              <span className="text-cyan-300">
                Média: <strong>{missionAvgScore} pts</strong>
              </span>
              <span className="text-emerald-300">
                Máx: <strong>{missionBestScore} pts</strong>
              </span>
            </div>
          )}

          {missionEvolutionData.length === 0 ? (
            <div className="h-56 flex flex-col items-center justify-center text-center border border-dashed border-slate-800 rounded-md bg-[#090d16]">
              <p className="text-xs font-medium text-slate-300">
                {selectedMissionCode} ainda não pontuou em nenhum round salvo.
              </p>
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={missionEvolutionData}>
                  <XAxis dataKey="round" stroke="#64748b" fontSize={11} />
                  <YAxis stroke="#64748b" fontSize={11} />
                  <Tooltip
                    formatter={(value: unknown) => [`${Number(value) || 0} pts`, 'Pontuação']}
                    labelFormatter={(label) => `Round ${String(label).replace(/^R/, '#')}`}
                    contentStyle={{
                      backgroundColor: '#111827',
                      borderRadius: '6px',
                      border: '1px solid #334155',
                      color: '#fff',
                      fontSize: '12px',
                    }}
                  />
                  <Line
                    type="monotone"
                    dataKey="pontos"
                    name="Pontos"
                    stroke="#22d3ee"
                    strokeWidth={2}
                    dot={{ fill: '#22d3ee', r: 4 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      )}

      {isCompareModalOpen && roundsToCompare.length === 2 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80">
          <div className="fd-surface rounded-lg p-5 max-w-xl w-full space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
              <h3 className="text-sm font-semibold text-white">Comparativo de Rounds</h3>
              <button
                type="button"
                onClick={() => setIsCompareModalOpen(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-4">
              {roundsToCompare.map((r) => (
                <div key={r.id} className="fd-surface-inset rounded-md p-4 space-y-2">
                  <div className="flex items-center justify-between font-mono text-xs">
                    <span className="font-bold text-white">Round #{r.roundNumber}</span>
                    <span className="font-bold text-cyan-300 tabular-nums">{r.totalScore} pts</span>
                  </div>
                  <div className="text-xs text-slate-400 space-y-1">
                    <div>
                      Tempo:{' '}
                      <strong className="font-mono text-white tabular-nums">
                        {formatSeconds(r.totalTimeSeconds)}
                      </strong>
                    </div>
                    <div>
                      Piloto: <strong className="text-white">{r.operator}</strong>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={() => setIsCompareModalOpen(false)}
                className="px-4 py-2 rounded-md bg-cyan-400 text-slate-950 text-xs font-semibold"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
