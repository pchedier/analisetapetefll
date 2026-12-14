import React, { useState, useEffect } from 'react';
import type { User } from 'firebase/auth';
import { Navbar, TabKey } from './components/Navbar';
import { MatchAnalyzerView } from './components/MatchAnalyzerView';
import { AiKeysView } from './components/AiKeysView';
import { RulebookGabaritoView } from './components/RulebookGabaritoView';
import { HistoryView } from './components/HistoryView';
import { ToastContainer, ToastMessage } from './components/Toast';
import { StorageService } from './services/storageService';
import { CloudSyncService } from './services/cloudSyncService';
import { loadAiKeyVault, saveAiKeyVault } from './services/aiKeyVault';
import { AiKeySlot, detectAiProviderFromKey } from './utils/aiFailoverPlan';
import {
  getServerHealthStatus,
  hasBackendServer,
  loadMatDockConfig,
  loadRulebookKnowledge,
  loadStaticTeamGabarito,
  resetRulebookKnowledge,
  saveMatDockConfig,
  uploadOfficialRulebookPdf,
  validateAnyAiKey,
} from './services/clientAiEngine';
import { DEFAULT_BIOGLOW_RULEBOOK } from './data/bioglowRulebook';
import { TEAM_DRIVE_GABARITO_URL } from './data/teamConfig';
import {
  AiTrainingExample,
  FolderMissionReference,
  MatDockConfig,
  Mission,
  Round,
  RulebookKnowledge,
} from './types/fll';

const LOCAL_FOLDER_STORAGE_KEY = 'francodroid_fll_folder_refs_v2';

export default function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('analyze');
  const [rounds, setRounds] = useState<Round[]>(() => StorageService.getRounds());
  const [trainingExamples, setTrainingExamples] = useState<AiTrainingExample[]>(() =>
    StorageService.getAiTraining()
  );
  const [missions] = useState<Mission[]>(() => StorageService.getMissions());
  const [keySlots, setKeySlots] = useState<AiKeySlot[]>(() => loadAiKeyVault());
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [isLoadingDriveGabarito, setIsLoadingDriveGabarito] = useState(false);
  const [cloudUser, setCloudUser] = useState<User | null>(null);
  const [serverGeminiConfigured, setServerGeminiConfigured] = useState(false);
  const [rulebookKnowledge, setRulebookKnowledge] = useState<RulebookKnowledge>(DEFAULT_BIOGLOW_RULEBOOK);
  const [dockConfig, setDockConfig] = useState<MatDockConfig>(() => loadMatDockConfig());

  const [folderReferences, setFolderReferences] = useState<Record<string, FolderMissionReference>>(() => {
    try {
      const data = localStorage.getItem(LOCAL_FOLDER_STORAGE_KEY);
      if (!data) return {};
      const parsed = JSON.parse(data) as Record<string, FolderMissionReference>;
      for (const code of Object.keys(parsed)) {
        const ref = parsed[code];
        const b64ByName = new Map<string, string>();
        if (ref.pointTiers) {
          for (const tk of Object.keys(ref.pointTiers)) {
            ref.pointTiers[tk].files = (ref.pointTiers[tk].files || []).map((f) => {
              if (f.base64) b64ByName.set(`${tk}|${f.name}`, f.base64);
              return { ...f, url: f.base64 || f.url || '' };
            });
          }
        }
        const rehydrate = (arr: any[]) =>
          (arr || []).map((f) => {
            if (f.base64) return { ...f, url: f.base64 };
            const match = Array.from(b64ByName.entries()).find(([k]) => k.endsWith(`|${f.name}`));
            const b64 = match?.[1];
            return b64 ? { ...f, base64: b64, url: b64 } : f;
          });
        ref.completaFiles = rehydrate(ref.completaFiles);
        ref.parcialFiles = rehydrate(ref.parcialFiles);
        ref.incompletaFiles = rehydrate(ref.incompletaFiles);
      }
      return parsed;
    } catch {
      return {};
    }
  });

  const showToast = (message: string, type: 'success' | 'error' | 'info' = 'info') => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev, { id, type, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  };

  const dismissToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  useEffect(() => {
    let active = true;
    getServerHealthStatus().then((health) => {
      if (active) setServerGeminiConfigured(health.geminiConfigured);
    });
    loadRulebookKnowledge().then((kb) => {
      if (active) setRulebookKnowledge(kb);
    });
    CloudSyncService.bootstrapServerSync().then(({ rounds: mergedRounds, training: mergedTraining }) => {
      if (!active) return;
      setRounds(mergedRounds);
      setTrainingExamples(mergedTraining);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let unsubCloud: (() => void) | null = null;
    const unsubAuth = CloudSyncService.subscribeAuth((user) => {
      setCloudUser(user);
      if (unsubCloud) {
        unsubCloud();
        unsubCloud = null;
      }
      if (user) {
        unsubCloud = CloudSyncService.subscribeCloudCollections(user, {
          onRoundsSynced: (mergedRounds) => setRounds(mergedRounds),
          onTrainingSynced: (mergedTraining) => setTrainingExamples(mergedTraining),
        });
      }
    });

    return () => {
      unsubAuth();
      if (unsubCloud) unsubCloud();
    };
  }, []);

  useEffect(() => {
    const wasCleared = localStorage.getItem('francodroid_gabarito_cleared') === '1';
    if (wasCleared) return;

    hasBackendServer().then(async (hasServer) => {
      let mergedRefs: Record<string, FolderMissionReference> = { ...folderReferences };

      if (hasServer && Object.keys(mergedRefs).length === 0) {
        try {
          const r = await fetch('./api/gabarito');
          const d = await r.json();
          if (d?.references && Object.keys(d.references).length > 0) {
            mergedRefs = { ...mergedRefs, ...d.references };
          }
        } catch {}
      }

      // Always enrich any missing missions from bundled static team-gabarito.json (M01-M13)
      if (Object.keys(mergedRefs).length < 12) {
        try {
          const staticGab = await loadStaticTeamGabarito();
          if (staticGab?.references) {
            let added = false;
            for (const code of Object.keys(staticGab.references)) {
              if (!mergedRefs[code]) {
                mergedRefs[code] = staticGab.references[code];
                added = true;
              }
            }
            if (added || Object.keys(folderReferences).length === 0) {
              setFolderReferences(mergedRefs);
              try {
                localStorage.setItem(LOCAL_FOLDER_STORAGE_KEY, JSON.stringify(mergedRefs));
              } catch {}
            }
          }
        } catch {}
      } else if (Object.keys(folderReferences).length === 0 && Object.keys(mergedRefs).length > 0) {
        setFolderReferences(mergedRefs);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleUpdateReferences = (updated: Record<string, FolderMissionReference>) => {
    setFolderReferences(updated);
    try {
      if (Object.keys(updated).length === 0) {
        localStorage.setItem('francodroid_gabarito_cleared', '1');
      } else {
        localStorage.removeItem('francodroid_gabarito_cleared');
      }
    } catch {}

    const serialize = (includeBase64: boolean, compactDedupe = false) => {
      const result: Record<string, any> = {};
      Object.keys(updated).forEach((k) => {
        const item = updated[k];
        const hasTiers = Boolean(item.pointTiers && Object.keys(item.pointTiers).length > 0);
        const mapFile = (f: any, storeB64: boolean) => ({
          name: f.name,
          url: storeB64 && f.base64 ? '' : f.url && !String(f.url).startsWith('blob:') ? f.url : '',
          base64: storeB64 ? f.base64 : undefined,
          points: f.points,
          tierLabel: f.tierLabel,
        });

        const serializedTiers: Record<string, any> = {};
        if (item.pointTiers) {
          Object.entries(item.pointTiers).forEach(([tKey, tVal]) => {
            serializedTiers[tKey] = {
              label: tVal.label,
              points: tVal.points,
              files: tVal.files.map((f) => mapFile(f, includeBase64)),
            };
          });
        }

        const storeLegacyB64 = includeBase64 && (!compactDedupe || !hasTiers);
        result[k] = {
          missionCode: item.missionCode,
          completaFiles: item.completaFiles.map((f) => mapFile(f, storeLegacyB64)),
          parcialFiles: item.parcialFiles.map((f) => mapFile(f, storeLegacyB64)),
          incompletaFiles: item.incompletaFiles.map((f) => mapFile(f, storeLegacyB64)),
          pointTiers: serializedTiers,
        };
      });
      return result;
    };

    try {
      localStorage.setItem(LOCAL_FOLDER_STORAGE_KEY, JSON.stringify(serialize(true, true)));
    } catch {
      try {
        localStorage.setItem(LOCAL_FOLDER_STORAGE_KEY, JSON.stringify(serialize(false, true)));
      } catch {}
    }

    hasBackendServer().then((hasServer) => {
      if (!hasServer) return;
      fetch('./api/gabarito', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ references: serialize(true, false) }),
      }).catch(() => {});
    });
  };

  const handleQuickSavePrimaryKey = async (rawKey: string): Promise<boolean> => {
    const trimmed = rawKey.trim();
    if (!trimmed) return false;
    const provider = detectAiProviderFromKey(trimmed);
    const check = await validateAnyAiKey(trimmed, provider);
    if (check.valid) {
      const nextSlots = loadAiKeyVault().map((s) =>
        s.id === 1
          ? { ...s, apiKey: trimmed, provider: check.provider, autoDetected: true }
          : s
      );
      saveAiKeyVault(nextSlots);
      setKeySlots(nextSlots);
      showToast(check.message, check.quotaWarning ? 'info' : 'success');
      return true;
    }
    showToast(check.message, 'error');
    return false;
  };

  const handleLoadTeamDriveGabarito = async () => {
    setIsLoadingDriveGabarito(true);
    try {
      let data: {
        references: Record<string, FolderMissionReference>;
        missionCount: number;
        photoCount: number;
        error?: string;
      };
      if (await hasBackendServer()) {
        const res = await fetch('./api/gabarito/import-drive-link', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ driveUrl: TEAM_DRIVE_GABARITO_URL }),
        });
        const json = await res.json();
        if (!res.ok || !json?.references) {
          throw new Error(json?.error || 'Falha ao carregar gabarito do Google Drive.');
        }
        data = json;
      } else {
        data = await loadStaticTeamGabarito();
      }

      handleUpdateReferences({ ...folderReferences, ...data.references });
      showToast(
        `Gabarito carregado! ${data.missionCount} missões (${data.photoCount} fotos).`,
        'success'
      );
    } catch (err: any) {
      showToast(err?.message || 'Erro ao carregar gabarito do Drive.', 'error');
    } finally {
      setIsLoadingDriveGabarito(false);
    }
  };

  const handleConnectCloud = async () => {
    try {
      const user = await CloudSyncService.signInWithGoogle();
      showToast(`Nuvem conectada (${user.email}).`, 'success');
    } catch (err: any) {
      if (err?.code === 'auth/popup-closed-by-user') return;
      if (err?.code === 'auth/unauthorized-domain') {
        showToast(
          `Adicione "${window.location.hostname}" em Domínios Autorizados do Firebase para usar login Google aqui.`,
          'info'
        );
        return;
      }
      showToast(err?.message || 'Não foi possível conectar com Google.', 'error');
    }
  };

  const handleDisconnectCloud = async () => {
    try {
      await CloudSyncService.signOutCloud();
      showToast('Sincronização na nuvem pausada.', 'info');
    } catch {
      showToast('Erro ao desconectar.', 'error');
    }
  };

  const handleSaveToHistory = async (roundToSave: Round) => {
    try {
      const { updated, newRound } = await CloudSyncService.saveRoundEverywhere(
        roundToSave,
        cloudUser
      );
      setRounds(updated);
      showToast(`Round #${newRound.roundNumber} salvo (${newRound.totalScore} pts)!`, 'success');
      setActiveTab('history');
    } catch {
      setRounds(StorageService.getRounds());
      showToast('Round salvo localmente.', 'info');
      setActiveTab('history');
    }
  };

  const handleDeleteRound = async (id: string) => {
    try {
      const updated = await CloudSyncService.deleteRoundEverywhere(id, cloudUser);
      setRounds(updated);
      showToast('Round removido.', 'info');
    } catch {
      setRounds(StorageService.getRounds());
      showToast('Round removido localmente.', 'info');
    }
  };

  const handleSaveTrainingExamples = async (
    examplesToSend: Array<Omit<AiTrainingExample, 'id' | 'createdAt'>>
  ) => {
    const updated = await CloudSyncService.saveTrainingEverywhere(examplesToSend, cloudUser);
    setTrainingExamples(updated);
  };

  const handleDeleteTrainingExample = async (id: string) => {
    const updated = await CloudSyncService.deleteTrainingEverywhere(id, cloudUser);
    setTrainingExamples(updated);
  };

  const handleImportBackup = async (jsonText: string) => {
    const res = StorageService.importFullBackup(jsonText);
    if (!res.success) {
      showToast(res.message, 'error');
      return;
    }
    const latestRounds = StorageService.getRounds();
    const latestTraining = StorageService.getAiTraining();
    setRounds(latestRounds);
    setTrainingExamples(latestTraining);

    await CloudSyncService.pushRoundsToServer(latestRounds, StorageService.getDeletedRoundIds());
    await CloudSyncService.pushTrainingToServer(latestTraining, StorageService.getDeletedTrainingIds());
    if (cloudUser) {
      await CloudSyncService.pushAllLocalToCloud(latestRounds, latestTraining, cloudUser).catch(() => {});
    }
    showToast(res.message, 'success');
  };

  const handleUpdateDockConfig = (next: MatDockConfig) => {
    setDockConfig(next);
    saveMatDockConfig(next);
  };

  const handleUploadRulebookPdf = async (file: File) => {
    const geminiKey = keySlots.find((s) => s.provider === 'gemini' && Boolean(s.apiKey.trim()))?.apiKey.trim();
    const updated = await uploadOfficialRulebookPdf(file, geminiKey);
    setRulebookKnowledge(updated);
    showToast(`PDF "${updated.pdfFileName || file.name}" treinado na IA com sucesso!`, 'success');
  };

  const handleResetRulebook = async () => {
    const restored = await resetRulebookKnowledge();
    setRulebookKnowledge(restored);
    showToast('Livro de Regras restaurado para o banco oficial BIOGLOW.', 'info');
  };

  const activeKeysCount = keySlots.filter((s) => s.enabled !== false && Boolean(s.apiKey.trim())).length;

  return (
    <div className="min-h-screen bg-[#090d16] text-slate-100 flex flex-col selection:bg-cyan-500/30 selection:text-cyan-200">
      <Navbar
        activeTab={activeTab}
        onSelectTab={(tab) => setActiveTab(tab)}
        missionsCount={Object.keys(folderReferences).length}
        roundsCount={rounds.length}
        activeKeysCount={activeKeysCount}
        cloudUserEmail={cloudUser?.email || null}
        onCloudAction={() => {
          if (cloudUser) {
            setActiveTab('history');
          } else {
            void handleConnectCloud();
          }
        }}
      />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8">
        {activeTab === 'analyze' && (
          <MatchAnalyzerView
            references={folderReferences}
            activeKeySlots={keySlots}
            serverGeminiConfigured={serverGeminiConfigured}
            isLoadingDriveGabarito={isLoadingDriveGabarito}
            trainingExamples={trainingExamples}
            rulebookKnowledge={rulebookKnowledge}
            dockConfig={dockConfig}
            onDockConfigChange={handleUpdateDockConfig}
            onQuickSavePrimaryKey={handleQuickSavePrimaryKey}
            onLoadTeamDriveGabarito={handleLoadTeamDriveGabarito}
            onSaveTrainingExamples={handleSaveTrainingExamples}
            onDeleteTrainingExample={handleDeleteTrainingExample}
            onNavigateToFolders={() => setActiveTab('folders')}
            onNavigateToApi={() => setActiveTab('api')}
            onSaveToHistory={handleSaveToHistory}
            onShowToast={showToast}
          />
        )}

        {activeTab === 'history' && (
          <HistoryView
            rounds={rounds}
            missions={missions}
            trainingCount={trainingExamples.length}
            cloudUserEmail={cloudUser?.email || null}
            onConnectCloud={handleConnectCloud}
            onDisconnectCloud={handleDisconnectCloud}
            onImportBackup={handleImportBackup}
            onEditRound={() => setActiveTab('analyze')}
            onDeleteRound={handleDeleteRound}
            onShowToast={showToast}
          />
        )}

        {activeTab === 'folders' && (
          <RulebookGabaritoView
            references={folderReferences}
            rulebookKnowledge={rulebookKnowledge}
            onUploadRulebookPdf={handleUploadRulebookPdf}
            onResetRulebook={handleResetRulebook}
            onReferencesUpdated={handleUpdateReferences}
            onNavigateToAnalyze={() => setActiveTab('analyze')}
            onShowToast={showToast}
          />
        )}

        {activeTab === 'api' && (
          <AiKeysView
            onVaultChanged={(nextSlots) => setKeySlots(nextSlots)}
            onNavigateToAnalyze={() => setActiveTab('analyze')}
            onShowToast={showToast}
          />
        )}
      </main>

      <footer className="w-full max-w-7xl mx-auto px-4 sm:px-6 py-5 border-t border-slate-800/80 text-xs text-slate-500 flex flex-col sm:flex-row items-center justify-between gap-2">
        <span className="font-medium text-slate-400">FrancoDroid FLL Analytics</span>
        <span>Temporada BIOGLOW · Nacional</span>
      </footer>

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
