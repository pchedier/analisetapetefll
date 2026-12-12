import React, { useRef, useState } from 'react';
import {
  FolderPlus,
  CheckCircle2,
  Trash2,
  ArrowRight,
  AlertCircle,
  AlertTriangle,
  Image as ImageIcon,
  Link2,
  ExternalLink,
  Loader2,
  CloudDownload,
  BookOpen,
  FileUp,
  RotateCcw,
  ChevronDown,
  ChevronUp,
  Search,
} from 'lucide-react';
import { parseFolderRelativePath, validateMissionReference } from '../utils/folderParser';
import { StorageService } from '../services/storageService';
import { BIOGLOW_OFFICIAL_MISSIONS } from '../data/bioglowMissions';
import { DEFAULT_BIOGLOW_RULEBOOK } from '../data/bioglowRulebook';
import { TEAM_DRIVE_GABARITO_URL } from '../data/teamConfig';
import {
  FolderMissionReference,
  Mission,
  ReferencePhotoItem,
  RulebookKnowledge,
} from '../types/fll';
import { hasBackendServer, loadStaticTeamGabarito } from '../services/clientAiEngine';

interface RejectedFileInfo {
  path: string;
  reason: string;
}

interface RulebookGabaritoViewProps {
  references: Record<string, FolderMissionReference>;
  rulebookKnowledge?: RulebookKnowledge;
  onUploadRulebookPdf?: (file: File) => Promise<void>;
  onResetRulebook?: () => Promise<void>;
  onReferencesUpdated: (updated: Record<string, FolderMissionReference>) => void;
  onNavigateToAnalyze: () => void;
  onShowToast: (message: string, type: 'success' | 'error' | 'info') => void;
}

async function compressImageToBase64(file: File, maxDimension = 640): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      try {
        let width = img.width;
        let height = img.height;
        if (width > maxDimension || height > maxDimension) {
          if (width >= height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
          URL.revokeObjectURL(objectUrl);
          resolve(dataUrl);
          return;
        }
      } catch {
        // fallback
      }
      URL.revokeObjectURL(objectUrl);
      resolve('');
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve('');
    };
    img.src = objectUrl;
  });
}

export const RulebookGabaritoView: React.FC<RulebookGabaritoViewProps> = ({
  references,
  rulebookKnowledge = DEFAULT_BIOGLOW_RULEBOOK,
  onUploadRulebookPdf,
  onResetRulebook,
  onReferencesUpdated,
  onNavigateToAnalyze,
  onShowToast,
}) => {
  const folderInputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isImportingDrive, setIsImportingDrive] = useState(false);
  const [isUploadingPdf, setIsUploadingPdf] = useState(false);
  const [isResettingRulebook, setIsResettingRulebook] = useState(false);
  const [showRulebookDetails, setShowRulebookDetails] = useState(true);
  const [ruleSearch, setRuleSearch] = useState('');
  const [driveUrlInput, setDriveUrlInput] = useState(TEAM_DRIVE_GABARITO_URL);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [rejectedFiles, setRejectedFiles] = useState<RejectedFileInfo[]>([]);

  const handleRulebookPdfSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onUploadRulebookPdf) return;
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      onShowToast('Envie apenas o arquivo PDF oficial do Livro de Regras.', 'error');
      return;
    }
    setIsUploadingPdf(true);
    try {
      await onUploadRulebookPdf(file);
      setShowRulebookDetails(true);
    } catch (err: any) {
      onShowToast(err?.message || 'Erro ao extrair regras do PDF oficial.', 'error');
    } finally {
      setIsUploadingPdf(false);
    }
  };

  const handleResetRulebookClick = async () => {
    if (!onResetRulebook) return;
    setIsResettingRulebook(true);
    try {
      await onResetRulebook();
    } catch (err: any) {
      onShowToast(err?.message || 'Não foi possível restaurar o livro padrão.', 'error');
    } finally {
      setIsResettingRulebook(false);
    }
  };

  const handleImportFromDriveLink = async (customUrl?: string) => {
    const targetUrl = (customUrl ?? driveUrlInput).trim();
    if (!targetUrl) {
      onShowToast('Cole o link da pasta pública do Google Drive.', 'error');
      return;
    }

    setIsImportingDrive(true);
    setRejectedFiles([]);
    try {
      let data: {
        references: Record<string, FolderMissionReference>;
        missionCount: number;
        photoCount: number;
        rejectedPaths?: string[];
        error?: string;
      };

      if (await hasBackendServer()) {
        const res = await fetch('./api/gabarito/import-drive-link', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ driveUrl: targetUrl }),
        });
        const json = await res.json();
        if (!res.ok || !json?.references) {
          throw new Error(json?.error || 'Não foi possível carregar o gabarito deste link.');
        }
        data = json;
      } else {
        const isTeamDriveUrl =
          targetUrl.includes('1ZzuH-M0neR9q8A8Qmj-Qxte30FNn51_8') ||
          targetUrl === TEAM_DRIVE_GABARITO_URL;
        if (!isTeamDriveUrl) {
          throw new Error(
            'No modo estático, apenas a pasta oficial da equipe pode ser importada por link. Use "Selecionar Pasta Local".'
          );
        }
        data = await loadStaticTeamGabarito();
      }

      const mergedRefs = { ...references, ...data.references };
      onReferencesUpdated(mergedRefs);
      if (Array.isArray(data.rejectedPaths) && data.rejectedPaths.length > 0) {
        setRejectedFiles(
          data.rejectedPaths.map((p: string) => ({
            path: p,
            reason: 'Subpasta ou imagem fora do padrão no Drive.',
          }))
        );
      }

      onShowToast(
        `Gabarito carregado! ${data.missionCount} missões (${data.photoCount} fotos).`,
        'success'
      );
    } catch (err: any) {
      onShowToast(err?.message || 'Erro ao importar gabarito do Google Drive.', 'error');
    } finally {
      setIsImportingDrive(false);
    }
  };

  const missionKeys = Object.keys(references).sort();
  const totalPhotos = missionKeys.reduce((acc, code) => {
    const item = references[code];
    return acc + item.completaFiles.length + item.parcialFiles.length + item.incompletaFiles.length;
  }, 0);

  const invalidMissions = missionKeys.filter((code) => !validateMissionReference(references[code]).isValid);

  const handleFolderSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setIsProcessing(true);
    setRejectedFiles([]);

    const newReferences: Record<string, FolderMissionReference> = { ...references };
    const autoMissions: Mission[] = [];
    const rejected: RejectedFileInfo[] = [];
    const touchedMissions = new Set<string>();

    let loadedCount = 0;

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (!file.type.startsWith('image/') && !file.name.match(/\.(jpg|jpeg|png|webp|bmp)$/i)) {
        continue;
      }

      const relativePath = file.webkitRelativePath || file.name;
      const parsed = parseFolderRelativePath(relativePath);

      if (!parsed.isValid) {
        rejected.push({
          path: relativePath,
          reason: parsed.errorReason || 'Estrutura de pastas fora do padrão oficial.',
        });
        continue;
      }

      const { missionCode, state, points, tierLabel, tierKey, fileName } = parsed;
      touchedMissions.add(missionCode);

      if (!newReferences[missionCode]) {
        const officialMission = BIOGLOW_OFFICIAL_MISSIONS.find((m) => m.code === missionCode);
        newReferences[missionCode] = {
          missionCode,
          completaFiles: [],
          parcialFiles: [],
          incompletaFiles: [],
          pointTiers: {},
        };

        autoMissions.push(
          officialMission || {
            id: `m_${missionCode.toLowerCase()}`,
            code: missionCode,
            name: `Missão ${missionCode}`,
            description: `Critérios baseados na pasta de fotos de referência ${missionCode}`,
            maxScore: 30,
            partialScore: 15,
            criteria: [],
            zone: 'Tapete Geral',
            estimatedDurationSeconds: 20,
          }
        );
      }

      if (!newReferences[missionCode].pointTiers) {
        newReferences[missionCode].pointTiers = {};
      }

      const objectUrl = URL.createObjectURL(file);
      const existingInTier = newReferences[missionCode].pointTiers![tierKey]?.files.length || 0;
      const base64 = existingInTier < 2 ? await compressImageToBase64(file) : undefined;

      const photoItem: ReferencePhotoItem = {
        name: fileName,
        url: base64 || objectUrl,
        base64: base64 || undefined,
        points,
        tierLabel,
      };

      const officialMax =
        BIOGLOW_OFFICIAL_MISSIONS.find((m) => m.code === missionCode)?.maxScore || 30;
      const officialPartial =
        BIOGLOW_OFFICIAL_MISSIONS.find((m) => m.code === missionCode)?.partialScore || 15;

      const tiers = newReferences[missionCode].pointTiers!;
      if (!tiers[tierKey]) {
        tiers[tierKey] = {
          label: tierLabel,
          points:
            points !== undefined
              ? points
              : state === 'completa'
              ? officialMax
              : state === 'parcial'
              ? officialPartial
              : 0,
          files: [],
        };
      }
      tiers[tierKey].files.push(photoItem);

      if (state === 'completa') {
        newReferences[missionCode].completaFiles.push(photoItem);
      } else if (state === 'parcial') {
        newReferences[missionCode].parcialFiles.push(photoItem);
      } else {
        newReferences[missionCode].incompletaFiles.push(photoItem);
      }

      loadedCount++;
    }

    if (autoMissions.length > 0) {
      const existing = StorageService.getMissions();
      const merged = [...existing];
      autoMissions.forEach((m) => {
        if (!merged.some((x) => x.code === m.code)) {
          merged.push(m);
        }
      });
      StorageService.saveMissions(merged);
    }

    if (folderInputRef.current) {
      folderInputRef.current.value = '';
    }

    setRejectedFiles(rejected);
    onReferencesUpdated(newReferences);
    setIsProcessing(false);

    if (loadedCount === 0 && rejected.length > 0) {
      onShowToast(
        'Nenhuma imagem importada! Use pastas no formato M01/completa, M02/20 pontos.',
        'error'
      );
      return;
    }

    if (rejected.length > 0) {
      onShowToast(
        `${loadedCount} fotos importadas (${rejected.length} arquivos fora do padrão ignorados).`,
        'info'
      );
    } else if (loadedCount > 0) {
      const incompleteTouched = Array.from(touchedMissions).filter(
        (code) => !validateMissionReference(newReferences[code]).isValid
      );
      if (incompleteTouched.length > 0) {
        onShowToast(
          `Importado, mas faltam estados diferentes em: ${incompleteTouched.join(', ')}.`,
          'info'
        );
      } else {
        onShowToast(
          `Gabarito validado! ${loadedCount} fotos em ${Object.keys(newReferences).length} missões.`,
          'success'
        );
      }
    }
  };

  const confirmClearAll = () => {
    if (folderInputRef.current) {
      folderInputRef.current.value = '';
    }
    setRejectedFiles([]);
    onReferencesUpdated({});
    setShowClearConfirm(false);
    onShowToast('Gabarito de fotos limpo.', 'info');
  };

  const handleRemoveMission = (code: string) => {
    const next = { ...references };
    delete next[code];
    onReferencesUpdated(next);
    onShowToast(`Missão ${code} removida do gabarito.`, 'info');
  };

  const missionRulesList = Object.values(rulebookKnowledge.missions || {}).sort((a, b) =>
    a.code.localeCompare(b.code)
  );
  const filteredMissionRules = missionRulesList.filter((r) => {
    const q = ruleSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      r.code.toLowerCase().includes(q) ||
      r.name.toLowerCase().includes(q) ||
      r.zone.toLowerCase().includes(q) ||
      r.scoringRules.toLowerCase().includes(q) ||
      r.initialState.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-white">
            Livro de Regras e Gabarito Visual
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Critérios oficiais BIOGLOW embutidos na IA, upload de PDF oficial e fotos de comparação da equipe.
          </p>
        </div>

        <button
          type="button"
          onClick={onNavigateToAnalyze}
          className="px-4 py-2 rounded-md bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5 shrink-0 transition-colors"
        >
          <span>Voltar para Análise</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* SECTION 1: Official Rulebook */}
      <section className="fd-surface rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <BookOpen className="w-5 h-5 text-cyan-400 shrink-0" />
            <div>
              <h2 className="text-sm font-semibold text-white">
                Livro de Regras Oficial (BIOGLOW)
              </h2>
              <p className="text-xs font-mono text-slate-400 mt-0.5 tabular-nums">
                {rulebookKnowledge.source === 'built_in_plus_pdf' && rulebookKnowledge.pdfFileName
                  ? `Banco Oficial + PDF (${rulebookKnowledge.pdfFileName})`
                  : 'Banco Oficial Embutido'}
                {' · '}
                {missionRulesList.length} missões · {rulebookKnowledge.generalRules.length} regras gerais
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              ref={pdfInputRef}
              type="file"
              accept=".pdf,application/pdf"
              onChange={handleRulebookPdfSelect}
              className="hidden"
            />
            {onUploadRulebookPdf && (
              <button
                type="button"
                disabled={isUploadingPdf}
                onClick={() => pdfInputRef.current?.click()}
                className="px-3.5 py-2 rounded-md bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5 transition-colors"
              >
                {isUploadingPdf ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Extraindo PDF...</span>
                  </>
                ) : (
                  <>
                    <FileUp className="w-3.5 h-3.5" />
                    <span>Enviar PDF Oficial (.pdf)</span>
                  </>
                )}
              </button>
            )}
            {rulebookKnowledge.source === 'built_in_plus_pdf' && onResetRulebook && (
              <button
                type="button"
                disabled={isResettingRulebook}
                onClick={() => void handleResetRulebookClick()}
                className="px-3 py-2 rounded-md bg-[#090d16] hover:bg-slate-800 border border-slate-700/80 text-slate-300 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{isResettingRulebook ? 'Restaurando...' : 'Restaurar Padrão'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowRulebookDetails((v) => !v)}
              className="px-3 py-2 rounded-md bg-[#090d16] hover:bg-slate-800 border border-slate-700/80 text-slate-300 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
            >
              <span>{showRulebookDetails ? 'Recolher' : 'Inspecionar'}</span>
              {showRulebookDetails ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>

        {rulebookKnowledge.pdfSummaryNotes && (
          <div className="px-5 py-3 bg-[#090d16] border-b border-slate-800/80 text-xs text-slate-300">
            <span className="font-semibold text-cyan-300 mr-2">Notas do PDF oficial:</span>
            {rulebookKnowledge.pdfSummaryNotes}
          </div>
        )}

        {showRulebookDetails && (
          <div className="p-5 space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="fd-surface-inset rounded-md p-4 space-y-2">
                <h3 className="font-semibold text-white">Regras Gerais do Tapete</h3>
                <ul className="space-y-1.5 text-slate-300 leading-relaxed">
                  {rulebookKnowledge.generalRules.map((rule, i) => (
                    <li key={i}>
                      <span className="font-mono text-cyan-400 mr-1.5 tabular-nums">{i + 1}.</span>
                      {rule}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="fd-surface-inset rounded-md p-4 space-y-2">
                <h3 className="font-semibold text-white">Bases Intercambiáveis (M13, M14, M15)</h3>
                <ul className="space-y-1.5 text-slate-300 leading-relaxed">
                  {rulebookKnowledge.interchangeableDockRules.map((rule, i) => (
                    <li key={i}>
                      <span className="font-mono text-emerald-400 mr-1.5">·</span>
                      {rule}
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={ruleSearch}
                onChange={(e) => setRuleSearch(e.target.value)}
                placeholder="Filtrar missão por código, zona ou regra (ex: M04, grilo, folha, M15)..."
                className="w-full bg-[#090d16] border border-slate-700/80 rounded-md pl-9 pr-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
              />
            </div>

            <div className="overflow-x-auto border border-slate-800/80 rounded-md">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#090d16] border-b border-slate-800/80 text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                    <th className="py-2.5 px-3 w-20">Missão</th>
                    <th className="py-2.5 px-3 w-48">Nome / Zona</th>
                    <th className="py-2.5 px-3">Estado Inicial</th>
                    <th className="py-2.5 px-3">Pontuação Oficial</th>
                    <th className="py-2.5 px-3">Armadilhas / Rigor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {filteredMissionRules.map((mr) => (
                    <tr key={mr.code} className="hover:bg-[#090d16]/60 align-top">
                      <td className="py-3 px-3 font-mono font-bold text-cyan-300 whitespace-nowrap">
                        {mr.code}
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-semibold text-white">{mr.name}</div>
                        <div className="text-[11px] text-slate-400 mt-0.5">{mr.zone}</div>
                        {(mr.hasEquipmentConstraint || mr.interchangeableDock) && (
                          <div className="text-[11px] font-mono text-amber-300 mt-1">
                            {mr.interchangeableDock ? 'Base variável' : 'Sem equipamento'}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-slate-300 leading-relaxed">{mr.initialState}</td>
                      <td className="py-3 px-3 text-slate-200 leading-relaxed">{mr.scoringRules}</td>
                      <td className="py-3 px-3 text-amber-200/90 leading-relaxed">{mr.commonTraps}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* SECTION 2: Gabarito de Imagens (Drive / Local Folder) */}
      <section className="fd-surface rounded-lg p-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800/80 pb-4">
          <div>
            <h2 className="text-sm font-semibold text-white">
              Gabarito de Imagens por Missão (Opcional)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Fotos de exemplo organizadas por pontuação (ex: M01/completa, M02/20 pontos) para reforçar a comparação visual.
            </p>
          </div>

          <a
            href={TEAM_DRIVE_GABARITO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs font-medium text-cyan-400 hover:text-cyan-300 inline-flex items-center gap-1.5 shrink-0"
          >
            <span>Abrir Drive da Equipe</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>

        {/* Concise warnings if any */}
        {rejectedFiles.length > 0 && (
          <div className="rounded-md border border-rose-700/60 bg-rose-950/25 px-4 py-3 flex items-start justify-between gap-3 text-xs">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold text-rose-200">
                  {rejectedFiles.length} {rejectedFiles.length === 1 ? 'arquivo ignorado' : 'arquivos ignorados'} por nome de pasta fora do padrão (ex: M01/completa).
                </p>
                <p className="text-rose-200/75 font-mono text-[11px]">
                  Exemplos: {rejectedFiles.slice(0, 3).map((r) => r.path).join(' · ')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setRejectedFiles([])}
              className="text-rose-300 hover:text-white shrink-0"
            >
              Fechar
            </button>
          </div>
        )}

        {invalidMissions.length > 0 && (
          <div className="rounded-md border border-amber-700/60 bg-amber-950/20 px-4 py-3 flex items-start gap-2.5 text-xs">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <p className="text-amber-200">
              Recomendado ter ao menos 2 estados diferentes (ex: completa e incompleta) em: {invalidMissions.join(', ')}.
            </p>
          </div>
        )}

        {/* Drive link + Local folder row */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
          <div className="lg:col-span-7 fd-surface-inset rounded-md p-4 flex flex-col justify-between gap-3">
            <div className="text-xs font-medium text-white">Importar via Link do Google Drive</div>
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1">
                <Link2 className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="url"
                  value={driveUrlInput}
                  onChange={(e) => setDriveUrlInput(e.target.value)}
                  placeholder="Cole o link da pasta do Drive..."
                  className="w-full bg-[#111827] border border-slate-700/80 rounded-md pl-9 pr-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 font-mono focus:outline-none focus:border-cyan-400"
                />
              </div>
              <button
                type="button"
                disabled={isImportingDrive}
                onClick={() => handleImportFromDriveLink()}
                className="px-4 py-2 rounded-md bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 text-slate-950 font-semibold text-xs inline-flex items-center justify-center gap-1.5 shrink-0 transition-colors"
              >
                {isImportingDrive ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Carregando...</span>
                  </>
                ) : (
                  <>
                    <CloudDownload className="w-3.5 h-3.5" />
                    <span>Carregar Gabarito</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div
            onClick={() => folderInputRef.current?.click()}
            className="lg:col-span-5 fd-surface-inset rounded-md p-4 border-dashed hover:border-cyan-500/60 cursor-pointer flex items-center gap-3 transition-colors"
          >
            <input
              ref={folderInputRef}
              type="file"
              // @ts-ignore
              webkitdirectory=""
              directory=""
              multiple
              onChange={handleFolderSelect}
              className="hidden"
            />
            <FolderPlus className="w-5 h-5 text-cyan-400 shrink-0" />
            <div className="text-xs">
              <div className="font-semibold text-white">
                {isProcessing ? 'Processando fotos locais...' : 'Selecionar Pasta Local'}
              </div>
              <div className="text-slate-400 mt-0.5">
                Estrutura: <span className="font-mono text-slate-300">M01/completa</span>,{' '}
                <span className="font-mono text-slate-300">M01/incompleta</span>
              </div>
            </div>
          </div>
        </div>

        {/* Loaded Missions Summary */}
        {missionKeys.length > 0 && (
          <div className="space-y-4 pt-2 border-t border-slate-800/80">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs">
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                <span className="font-semibold text-white">Gabarito Ativo</span>
                <span className="text-slate-500">·</span>
                <span className="font-mono text-slate-400 tabular-nums">
                  {missionKeys.length} missões · {totalPhotos} fotos
                </span>
              </div>

              {showClearConfirm ? (
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-rose-300">Apagar gabarito local?</span>
                  <button
                    type="button"
                    onClick={confirmClearAll}
                    className="px-2.5 py-1 rounded-md bg-rose-500 hover:bg-rose-400 text-white font-semibold"
                  >
                    Sim
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowClearConfirm(false)}
                    className="px-2.5 py-1 rounded-md bg-slate-800 text-slate-300"
                  >
                    Não
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowClearConfirm(true)}
                  className="text-xs text-slate-400 hover:text-rose-400 inline-flex items-center gap-1 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Limpar Gabarito</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {missionKeys.map((code) => {
                const item = references[code];
                const validation = validateMissionReference(item);
                const officialMission = BIOGLOW_OFFICIAL_MISSIONS.find((m) => m.code === code);
                const allPhotos = [
                  ...item.completaFiles,
                  ...item.parcialFiles,
                  ...item.incompletaFiles,
                ];

                return (
                  <div
                    key={code}
                    className={`fd-surface-inset rounded-md p-3.5 space-y-2.5 ${
                      validation.isValid ? '' : 'border-amber-600/50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-xs">
                          <span className="font-mono font-bold text-cyan-300">{code}</span>
                          <span className="text-slate-600">·</span>
                          <span className="font-medium text-white truncate">
                            {officialMission?.name || `Missão ${code}`}
                          </span>
                        </div>
                        <p className="text-[11px] font-mono text-slate-400 mt-0.5 tabular-nums">
                          {validation.tierCount} níveis · {validation.photoCount} fotos
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleRemoveMission(code)}
                        title={`Remover ${code}`}
                        className="p-1 text-slate-500 hover:text-rose-400 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {item.pointTiers && Object.keys(item.pointTiers).length > 0 && (
                      <div className="space-y-1">
                        {Object.entries(item.pointTiers)
                          .sort(([, a], [, b]) => b.points - a.points)
                          .map(([tKey, tier]) => (
                            <div
                              key={tKey}
                              className="flex items-center justify-between text-[11px] font-mono text-slate-300 tabular-nums"
                            >
                              <span className="truncate pr-2">{tier.label}</span>
                              <span className="text-slate-400 shrink-0">
                                {tier.points} pts ({tier.files.length})
                              </span>
                            </div>
                          ))}
                      </div>
                    )}

                    <div className="flex items-center gap-1.5 overflow-x-auto pt-1">
                      {allPhotos.slice(0, 4).map((p, idx) =>
                        p.url ? (
                          <img
                            key={idx}
                            src={p.url}
                            alt={p.name}
                            className="w-9 h-9 object-cover rounded border border-slate-700/80 bg-[#090d16] shrink-0"
                          />
                        ) : (
                          <div
                            key={idx}
                            className="w-9 h-9 rounded border border-slate-800 bg-[#090d16] flex items-center justify-center shrink-0"
                          >
                            <ImageIcon className="w-3.5 h-3.5 text-slate-600" />
                          </div>
                        )
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
