import React, { useState, useRef, useEffect } from 'react';
import {
  Video,
  Camera,
  Upload,
  CheckCircle2,
  AlertCircle,
  Scissors,
  Square,
  Plus,
  Minus,
  Trash2,
  Save,
  Copy,
  Check,
  Brain,
  ChevronDown,
  ChevronUp,
  Send,
  Loader2,
  Key,
  CloudDownload,
  RefreshCw,
  AlertTriangle,
  BookOpen,
  Layers,
  X,
  Circle,
} from 'lucide-react';
import { FolderMissionReference } from './FolderReferenceView';
import {
  Round,
  MissionResult,
  MissionStatus,
  AiTrainingExample,
  MatDockConfig,
  RulebookKnowledge,
  DockLocation,
} from '../types/fll';
import { BIOGLOW_OFFICIAL_MISSIONS } from '../data/bioglowMissions';
import {
  DEFAULT_BIOGLOW_RULEBOOK,
  DEFAULT_MAT_DOCK_CONFIG,
  DOCK_LABELS,
  M15_BONUS_BY_DOCK,
} from '../data/bioglowRulebook';
import { validateMissionReference } from '../utils/folderParser';
import {
  AiKeySlot,
  CaptureAnalysisMode,
  computeVideoSegments,
  formatTimeMMSS,
  normalizeCaptureMode,
  providerDisplayName,
} from '../utils/aiFailoverPlan';
import {
  AnalysisTelemetry,
  analyzeMediaClientSide,
  clearVideoAnalysisCheckpoint,
  formatClientGeminiError,
  getVideoAnalysisCheckpoint,
  hasBackendServer,
  probeBrowserVideoDuration,
} from '../services/clientAiEngine';

interface RoundCaptureViewProps {
  references: Record<string, FolderMissionReference>;
  activeKeySlots: AiKeySlot[];
  serverGeminiConfigured?: boolean;
  isLoadingDriveGabarito?: boolean;
  trainingExamples: AiTrainingExample[];
  rulebookKnowledge?: RulebookKnowledge;
  dockConfig?: MatDockConfig;
  onDockConfigChange?: (next: MatDockConfig) => void;
  onQuickSavePrimaryKey: (apiKey: string) => Promise<boolean>;
  onLoadTeamDriveGabarito?: () => Promise<void>;
  onSaveTrainingExamples: (
    examples: Array<Omit<AiTrainingExample, 'id' | 'createdAt'>>
  ) => Promise<void>;
  onDeleteTrainingExample: (id: string) => Promise<void>;
  onNavigateToFolders: () => void;
  onNavigateToApi: () => void;
  onSaveToHistory: (round: Round) => void;
  onShowToast: (message: string, type: 'success' | 'error' | 'info') => void;
}

interface DetectedMissionItem {
  missionCode: string;
  status: 'completed' | 'partial' | 'failed' | 'not_attempted';
  estimatedScore: number;
  timestampEstimate?: string;
  evidenceDescription: string;
  confidence?: number;
  needsVerification?: boolean;
  verificationQuestion?: string;
  ruleReference?: string;
}

interface AnalysisResultData {
  estimatedTotalScore: number;
  totalTimeFormatted: string;
  totalTimeSeconds: number;
  overallConfidence: number;
  summary: string;
  trajectoryNotes: string;
  mechanismNotes: string;
  missionsDetected: DetectedMissionItem[];
  modelUsed?: string;
  modelsUsedHistory?: string[];
  usedGabarito?: boolean;
  trainingRulesApplied?: number;
  partsAnalyzed?: number;
  totalExpectedParts?: number;
  completedPartsCount?: number;
  pendingPartsCount?: number;
  resumedPartsCount?: number;
  gabaritoWarning?: string;
}

export const RoundCaptureView: React.FC<RoundCaptureViewProps> = ({
  references,
  activeKeySlots,
  serverGeminiConfigured = false,
  isLoadingDriveGabarito = false,
  trainingExamples,
  rulebookKnowledge = DEFAULT_BIOGLOW_RULEBOOK,
  dockConfig: externalDockConfig,
  onDockConfigChange,
  onQuickSavePrimaryKey,
  onLoadTeamDriveGabarito,
  onSaveTrainingExamples,
  onDeleteTrainingExample,
  onNavigateToFolders,
  onNavigateToApi,
  onSaveToHistory,
  onShowToast,
}) => {
  const [localDockConfig, setLocalDockConfig] = useState<MatDockConfig>(DEFAULT_MAT_DOCK_CONFIG);
  const dockConfig = externalDockConfig || localDockConfig;
  const updateDock = (key: keyof MatDockConfig, value: DockLocation) => {
    const next = { ...dockConfig, [key]: value };
    setLocalDockConfig(next);
    onDockConfigChange?.(next);
  };
  const [captureMode, setCaptureMode] = useState<CaptureAnalysisMode>('full_round');
  const [quickKey, setQuickKey] = useState('');
  const [isValidatingQuickKey, setIsValidatingQuickKey] = useState(false);

  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [mediaPreviewUrl, setMediaPreviewUrl] = useState<string | null>(null);
  const [photoFiles, setPhotoFiles] = useState<File[]>([]);
  const [photoUrls, setPhotoUrls] = useState<string[]>([]);
  const [activePhotoIndex, setActivePhotoIndex] = useState<number>(0);
  const [isVideo, setIsVideo] = useState(false);
  const [videoDuration, setVideoDuration] = useState<number>(0);
  const [videoResolution, setVideoResolution] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [trimStartSec, setTrimStartSec] = useState<number>(0);
  const [trimEndSec, setTrimEndSec] = useState<number>(0);

  // Live in-app camera recording state
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [isRecordingLive, setIsRecordingLive] = useState(false);
  const [recordElapsedSec, setRecordElapsedSec] = useState(0);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const [informedMissions, setInformedMissions] = useState<string[]>([]);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisPercent, setAnalysisPercent] = useState(0);
  const [analysisStep, setAnalysisStep] = useState('Iniciando...');
  const [telemetry, setTelemetry] = useState<AnalysisTelemetry | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [lastErrorMsg, setLastErrorMsg] = useState<string | null>(null);
  const [checkpointTick, setCheckpointTick] = useState(0);

  const [result, setResult] = useState<AnalysisResultData | null>(null);
  const [originalAiMissions, setOriginalAiMissions] = useState<DetectedMissionItem[]>([]);
  const [editableMissions, setEditableMissions] = useState<DetectedMissionItem[]>([]);
  const [editableTime, setEditableTime] = useState<number>(150);
  const [operatorName, setOperatorName] = useState<string>('Piloto FrancoDroid');
  const [strategyName, setStrategyName] = useState<string>('Round Test Nacional');
  const [copiedSummary, setCopiedSummary] = useState(false);

  const [addMissionCode, setAddMissionCode] = useState<string>('');
  const [addMissionScore, setAddMissionScore] = useState<number>(0);

  const [showTrainingDrawer, setShowTrainingDrawer] = useState(false);
  const [trainingNote, setTrainingNote] = useState('');
  const [attachSnapshot, setAttachSnapshot] = useState(true);
  const [isSubmittingTraining, setIsSubmittingTraining] = useState(false);
  const [trainingSaved, setTrainingSaved] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const addPhotoInputRef = useRef<HTMLInputElement>(null);
  const previewVideoRef = useRef<HTMLVideoElement>(null);
  const previewImgRef = useRef<HTMLImageElement>(null);
  const liveCameraVideoRef = useRef<HTMLVideoElement>(null);
  const liveStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const recordStartedAtRef = useRef<number>(0);
  const scoreSheetRef = useRef<HTMLDivElement>(null);
  const activeAbortRef = useRef<AbortController | null>(null);

  const configuredKeys = activeKeySlots.filter((s) => Boolean(s.apiKey.trim()));
  const hasAiAccess = configuredKeys.length > 0 || serverGeminiConfigured;
  const validGabaritoKeys = Object.keys(references)
    .filter((code) => validateMissionReference(references[code]).isValid)
    .sort();

  const mediaSizeMb = isVideo
    ? (mediaFile ? mediaFile.size / (1024 * 1024) : 0)
    : photoFiles.reduce((acc, f) => acc + f.size, 0) / (1024 * 1024);
  const normalizedMode = normalizeCaptureMode(captureMode);
  const editableScore = editableMissions.reduce(
    (sum, m) => sum + (Number(m.estimatedScore) || 0),
    0
  );

  // Plan preview for selected video & trim window
  const plannedSegments =
    isVideo && videoDuration > 0
      ? computeVideoSegments({
          totalDurationSec: videoDuration,
          trimStartSec,
          trimEndSec: trimEndSec > trimStartSec ? trimEndSec : videoDuration,
          captureMode,
        })
      : [];

  const verificationPendingCount = editableMissions.filter((m) => m.needsVerification).length;

  void checkpointTick;
  const activeCheckpoint =
    isVideo && mediaFile
      ? getVideoAnalysisCheckpoint(
          mediaFile,
          informedMissions,
          captureMode,
          trimStartSec,
          trimEndSec > trimStartSec ? trimEndSec : videoDuration,
          dockConfig
        )
      : null;

  useEffect(() => {
    return () => {
      if (mediaPreviewUrl) URL.revokeObjectURL(mediaPreviewUrl);
    };
  }, [mediaPreviewUrl]);

  useEffect(() => {
    return () => {
      photoUrls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [photoUrls]);

  const stopCameraTracks = () => {
    if (recordTimerRef.current) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (liveStreamRef.current) {
      liveStreamRef.current.getTracks().forEach((t) => t.stop());
      liveStreamRef.current = null;
    }
    if (liveCameraVideoRef.current) {
      liveCameraVideoRef.current.srcObject = null;
    }
  };

  useEffect(() => {
    return () => {
      stopCameraTracks();
    };
  }, []);

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isAnalyzing) {
        e.preventDefault();
        e.returnValue = 'Análise em andamento.';
        return e.returnValue;
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isAnalyzing]);

  const loadSingleVideo = async (file: File, forcedDurationSec = 0) => {
    if (mediaPreviewUrl) URL.revokeObjectURL(mediaPreviewUrl);
    photoUrls.forEach((u) => URL.revokeObjectURL(u));

    const url = URL.createObjectURL(file);
    setPhotoFiles([]);
    setPhotoUrls([]);
    setActivePhotoIndex(0);
    setIsVideo(true);
    setMediaFile(file);
    setMediaPreviewUrl(url);
    setVideoDuration(forcedDurationSec);
    setTrimStartSec(0);
    setTrimEndSec(forcedDurationSec > 0 ? Math.round(forcedDurationSec) : 0);
    setVideoResolution({ w: 0, h: 0 });
    setResult(null);
    setOriginalAiMissions([]);
    setEditableMissions([]);
    setLastErrorMsg(null);
    setTrainingSaved(false);
    setTrainingNote('');

    const probed = await probeBrowserVideoDuration(file);
    const bestDur = probed > 0 ? probed : forcedDurationSec;
    if (bestDur > 0) {
      setVideoDuration(bestDur);
      setTrimStartSec(0);
      setTrimEndSec(Math.round(bestDur));
    }
  };

  const loadPhotoFiles = (incoming: File[], append = false) => {
    const imagesOnly = incoming.filter(
      (f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|bmp)$/i.test(f.name)
    );
    if (imagesOnly.length === 0) return;

    if (!append && mediaPreviewUrl) {
      URL.revokeObjectURL(mediaPreviewUrl);
      setMediaPreviewUrl(null);
    }

    const baseFiles = append && !isVideo ? photoFiles : [];
    const baseUrls = append && !isVideo ? photoUrls : [];
    if (!append) {
      photoUrls.forEach((u) => URL.revokeObjectURL(u));
    }

    const slotsLeft = Math.max(0, 8 - baseFiles.length);
    const added = imagesOnly.slice(0, slotsLeft);
    if (added.length === 0) {
      onShowToast('Máximo de 8 fotos por análise atingido.', 'info');
      return;
    }

    const nextFiles = [...baseFiles, ...added];
    const nextUrls = [...baseUrls, ...added.map((f) => URL.createObjectURL(f))];

    setIsVideo(false);
    setPhotoFiles(nextFiles);
    setPhotoUrls(nextUrls);
    setActivePhotoIndex(append ? nextFiles.length - 1 : 0);
    setMediaFile(nextFiles[0]);
    setVideoDuration(0);
    setTrimStartSec(0);
    setTrimEndSec(0);
    setVideoResolution({ w: 0, h: 0 });
    setResult(null);
    setOriginalAiMissions([]);
    setEditableMissions([]);
    setLastErrorMsg(null);
    setTrainingSaved(false);
    setTrainingNote('');
    if (normalizedMode === 'execution') {
      setCaptureMode('full_round');
    }
  };

  const handleRemovePhotoAt = (idx: number) => {
    const targetUrl = photoUrls[idx];
    if (targetUrl) URL.revokeObjectURL(targetUrl);
    const nextFiles = photoFiles.filter((_, i) => i !== idx);
    const nextUrls = photoUrls.filter((_, i) => i !== idx);
    setPhotoFiles(nextFiles);
    setPhotoUrls(nextUrls);
    setMediaFile(nextFiles[0] || null);
    setActivePhotoIndex((prev) => Math.max(0, Math.min(prev, nextFiles.length - 1)));
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list: File[] = Array.from(e.target.files || []);
    e.target.value = '';
    if (list.length === 0) return;

    const firstVid = list.find(
      (f) => f.type.startsWith('video/') || /\.(mp4|mov|webm|m4v|avi|mkv)$/i.test(f.name)
    );
    if (firstVid) {
      void loadSingleVideo(firstVid);
    } else {
      loadPhotoFiles(list, false);
    }
  };

  const handleAddPhotosChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list: File[] = Array.from(e.target.files || []);
    e.target.value = '';
    if (list.length > 0) loadPhotoFiles(list, true);
  };

  const handleOpenLiveCamera = async () => {
    setCameraError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      cameraInputRef.current?.click();
      return;
    }
    try {
      stopCameraTracks();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      liveStreamRef.current = stream;
      setIsCameraOpen(true);
      setIsRecordingLive(false);
      setRecordElapsedSec(0);
      window.setTimeout(() => {
        if (liveCameraVideoRef.current) {
          liveCameraVideoRef.current.srcObject = stream;
          void liveCameraVideoRef.current.play().catch(() => {});
        }
      }, 60);
    } catch {
      setCameraError('Permissão da câmera negada ou indisponível neste navegador — use Câmera Nativa.');
      onShowToast('Não foi possível abrir a câmera direta; use Câmera Nativa.', 'info');
    }
  };

  const handleStartLiveRecording = () => {
    const stream = liveStreamRef.current;
    if (!stream || typeof MediaRecorder === 'undefined') {
      cameraInputRef.current?.click();
      return;
    }
    recordedChunksRef.current = [];
    const preferredTypes = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
    const supportedType = preferredTypes.find((t) => MediaRecorder.isTypeSupported(t));
    const recorder = supportedType
      ? new MediaRecorder(stream, { mimeType: supportedType, videoBitsPerSecond: 2_500_000 })
      : new MediaRecorder(stream);

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) recordedChunksRef.current.push(ev.data);
    };
    recorder.onstop = () => {
      const elapsed = Math.max(2, Math.round((Date.now() - recordStartedAtRef.current) / 1000));
      const mime = recorder.mimeType || 'video/webm';
      const ext = mime.includes('mp4') ? 'mp4' : 'webm';
      const blob = new Blob(recordedChunksRef.current, { type: mime });
      recordedChunksRef.current = [];
      stopCameraTracks();
      setIsRecordingLive(false);
      setIsCameraOpen(false);
      if (blob.size > 0) {
        const recordedFile = new File([blob], `round-${Date.now()}.${ext}`, { type: mime });
        void loadSingleVideo(recordedFile, elapsed);
        onShowToast(`Vídeo de ${formatTimeMMSS(elapsed)} gravado e pronto para análise!`, 'success');
      }
    };

    mediaRecorderRef.current = recorder;
    recordStartedAtRef.current = Date.now();
    setRecordElapsedSec(0);
    setIsRecordingLive(true);
    recorder.start(1000);
    recordTimerRef.current = window.setInterval(() => {
      setRecordElapsedSec(Math.floor((Date.now() - recordStartedAtRef.current) / 1000));
    }, 500);
  };

  const handleStopLiveRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  const handleCloseLiveCamera = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.onstop = null;
      mediaRecorderRef.current.stop();
    }
    recordedChunksRef.current = [];
    stopCameraTracks();
    setIsRecordingLive(false);
    setIsCameraOpen(false);
  };

  const handleVideoMetadata = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const el = e.currentTarget;
    if (el.duration && isFinite(el.duration) && el.duration > 0) {
      setVideoDuration(el.duration);
      setTrimStartSec((prev) => Math.min(prev, Math.max(0, el.duration - 2)));
      setTrimEndSec((prev) => (prev <= 0 || prev > el.duration ? Math.round(el.duration) : prev));
    }
    if (el.videoWidth && el.videoHeight) {
      setVideoResolution({ w: el.videoWidth, h: el.videoHeight });
    }
  };

  const toggleInformedMission = (code: string) => {
    setInformedMissions((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code].sort()
    );
  };

  const handleCancelAnalysis = () => {
    activeAbortRef.current?.abort();
    activeAbortRef.current = null;
    setIsAnalyzing(false);
    setAnalysisPercent(0);
    setTelemetry(null);
    onShowToast('Análise pausada. Partes concluídas permanecem salvas.', 'info');
  };

  const handleAnalyze = async (resetCheckpoint = false) => {
    if (!hasAiAccess) {
      onShowToast('Conecte pelo menos 1 chave de IA antes de analisar.', 'error');
      return;
    }
    if (!mediaFile) {
      onShowToast('Envie um vídeo ou foto da mesa para pontuar.', 'error');
      return;
    }

    setLastErrorMsg(null);
    setIsAnalyzing(true);
    setAnalysisPercent(4);
    setAnalysisStep('Iniciando pipeline otimizado...');
    setTelemetry(null);
    setElapsedSeconds(0);
    setTrainingSaved(false);

    const ctrl = new AbortController();
    activeAbortRef.current = ctrl;

    const startMs = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startMs) / 1000));
    }, 1000);

    try {
      const effectiveEnd = trimEndSec > trimStartSec ? trimEndSec : videoDuration;
      const resData = await analyzeMediaClientSide({
        mediaFile,
        mediaFiles: isVideo ? [mediaFile] : photoFiles.length > 0 ? photoFiles : [mediaFile],
        isVideo,
        videoDuration,
        trimStartSec,
        trimEndSec: effectiveEnd,
        captureMode: normalizedMode,
        informedMissions,
        references,
        trainingExamples,
        rulebook: rulebookKnowledge,
        dockConfig,
        slotsOverride: configuredKeys,
        resetCheckpoint,
        signal: ctrl.signal,
        onProgress: (pct, msg, tele) => {
          setAnalysisPercent(pct);
          setAnalysisStep(msg);
          if (tele) setTelemetry(tele);
        },
      });

      const detected = resData.missionsDetected || [];
      setAnalysisPercent(100);
      setAnalysisStep('Pontuação calculada!');
      setResult(resData);
      setOriginalAiMissions(detected.map((m) => ({ ...m })));
      setEditableMissions(detected.map((m) => ({ ...m })));
      setEditableTime(resData.totalTimeSeconds || Math.round(effectiveEnd - trimStartSec) || 150);

      if ((resData.pendingPartsCount || 0) > 0) {
        onShowToast(
          `${resData.completedPartsCount}/${resData.totalExpectedParts} partes concluídas! Troque/adicione uma chave se precisar finalizar o resto.`,
          'info'
        );
      } else {
        onShowToast(`Análise concluída: ${resData.estimatedTotalScore} pontos identificados.`, 'success');
      }

      window.setTimeout(() => {
        scoreSheetRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 100);
    } catch (err: any) {
      if (err?.message === 'ABORTED' || err?.name === 'AbortError') return;

      // Fallback to server FFmpeg pipeline ONLY if browser could not decode video codec and server is online
      const rawTxt = String(err?.message || '').toLowerCase();
      if (
        isVideo &&
        (rawTxt.includes('decodificar') || rawTxt.includes('abrir este vídeo')) &&
        (await hasBackendServer())
      ) {
        onShowToast('Este vídeo usa codec incompatível no navegador — tente converter para MP4 H.264.', 'error');
      }

      const formatted = formatClientGeminiError(err);
      setLastErrorMsg(formatted);
      onShowToast(formatted, 'error');
    } finally {
      window.clearInterval(timer);
      activeAbortRef.current = null;
      setIsAnalyzing(false);
      setCheckpointTick((t) => t + 1);
    }
  };

  const startManualScoring = () => {
    const windowSpan =
      isVideo && videoDuration > 0
        ? Math.max(5, Math.round((trimEndSec > trimStartSec ? trimEndSec : videoDuration) - trimStartSec))
        : 150;
    const prefilled: DetectedMissionItem[] = informedMissions.map((code) => {
      const m = BIOGLOW_OFFICIAL_MISSIONS.find((bm) => bm.code === code);
      return {
        missionCode: code,
        status: 'completed',
        estimatedScore: m?.maxScore || 20,
        timestampEstimate: formatTimeMMSS(windowSpan),
        evidenceDescription: 'Marcado manualmente pelo operador.',
        confidence: 100,
      };
    });
    const manualRes: AnalysisResultData = {
      modelUsed: 'manual',
      estimatedTotalScore: prefilled.reduce((s, m) => s + m.estimatedScore, 0),
      totalTimeFormatted: formatTimeMMSS(windowSpan),
      totalTimeSeconds: windowSpan,
      overallConfidence: 100,
      summary: 'Registro manual do round test.',
      trajectoryNotes: '',
      mechanismNotes: '',
      missionsDetected: prefilled,
      usedGabarito: false,
    };
    setResult(manualRes);
    setOriginalAiMissions([]);
    setEditableMissions(prefilled);
    setEditableTime(windowSpan);
    setLastErrorMsg(null);
    setTrainingSaved(false);
    scoreSheetRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const handleConfirmMissionVerification = (idx: number) => {
    setEditableMissions((prev) =>
      prev.map((m, i) => (i === idx ? { ...m, needsVerification: false } : m))
    );
  };

  const handleUpdateMissionScore = (idx: number, nextScore: number) => {
    setTrainingSaved(false);
    setEditableMissions((prev) =>
      prev.map((m, i) => {
        if (i !== idx) return m;
        const meta = BIOGLOW_OFFICIAL_MISSIONS.find((bm) => bm.code === m.missionCode);
        const max = meta?.maxScore ?? 40;
        const clamped = Math.max(0, Math.min(max, Math.round(nextScore)));
        const nextStatus: DetectedMissionItem['status'] =
          clamped >= max && max > 0 ? 'completed' : clamped > 0 ? 'partial' : 'failed';
        return { ...m, estimatedScore: clamped, status: nextStatus, needsVerification: false };
      })
    );
  };

  const handleRemoveMission = (idx: number) => {
    setTrainingSaved(false);
    setEditableMissions((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleAddMission = () => {
    if (!addMissionCode) return;
    if (editableMissions.some((m) => m.missionCode === addMissionCode)) {
      onShowToast(`${addMissionCode} já está na súmula.`, 'info');
      return;
    }
    const meta = BIOGLOW_OFFICIAL_MISSIONS.find((bm) => bm.code === addMissionCode);
    const max = meta?.maxScore ?? 30;
    const score = Math.max(0, Math.min(max, addMissionScore));
    const status: DetectedMissionItem['status'] =
      score <= 0 ? 'failed' : score >= max ? 'completed' : 'partial';

    setTrainingSaved(false);
    setEditableMissions((prev) =>
      [
        ...prev,
        {
          missionCode: addMissionCode,
          status,
          estimatedScore: score,
          evidenceDescription: 'Adicionada manualmente pelo operador.',
          confidence: 100,
        },
      ].sort((a, b) => a.missionCode.localeCompare(b.missionCode))
    );
    setAddMissionCode('');
    setAddMissionScore(0);
  };

  const computeCorrectionDiffs = () => {
    if (!result || result.modelUsed === 'manual') return [];
    const diffs: Array<{
      missionCode: string;
      mistakeType: AiTrainingExample['mistakeType'];
      aiPredictedSummary: string;
      expectedSummary: string;
    }> = [];

    const origMap = new Map<string, DetectedMissionItem>(
      originalAiMissions.map((m) => [m.missionCode, m])
    );
    const currMap = new Map<string, DetectedMissionItem>(
      editableMissions.map((m) => [m.missionCode, m])
    );

    origMap.forEach((orig, code) => {
      if (!currMap.has(code)) {
        diffs.push({
          missionCode: code,
          mistakeType: 'false_positive',
          aiPredictedSummary: `IA pontuou ${code} (${orig.estimatedScore} pts)`,
          expectedSummary: `${code} NÃO foi executada (0 pts)`,
        });
      }
    });

    currMap.forEach((curr, code) => {
      const orig = origMap.get(code);
      if (orig && orig.estimatedScore !== curr.estimatedScore) {
        diffs.push({
          missionCode: code,
          mistakeType: 'wrong_score',
          aiPredictedSummary: `IA deu ${orig.estimatedScore} pts em ${code}`,
          expectedSummary: `Correto em ${code}: ${curr.estimatedScore} pts`,
        });
      } else if (!orig) {
        diffs.push({
          missionCode: code,
          mistakeType: 'missed_mission',
          aiPredictedSummary: `IA não viu ${code}`,
          expectedSummary: `${code} realizou ${curr.estimatedScore} pts`,
        });
      }
    });

    return diffs;
  };

  const correctionDiffs = computeCorrectionDiffs();
  const hasTrainingInput = correctionDiffs.length > 0 || trainingNote.trim().length > 0;

  const captureSnapshot = (): string | undefined => {
    try {
      const el = isVideo ? previewVideoRef.current : previewImgRef.current;
      if (!el) return undefined;
      const w = isVideo ? (el as HTMLVideoElement).videoWidth : (el as HTMLImageElement).naturalWidth;
      const h = isVideo ? (el as HTMLVideoElement).videoHeight : (el as HTMLImageElement).naturalHeight;
      if (!w || !h) return undefined;
      const scale = Math.min(1, 480 / Math.max(w, h));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(2, Math.round(w * scale));
      canvas.height = Math.max(2, Math.round(h * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return undefined;
      ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.7);
    } catch {
      return undefined;
    }
  };

  const handleSaveTrainingCorrection = async () => {
    if (!hasTrainingInput) {
      onShowToast('Edite alguma missão ou escreva uma regra antes de enviar.', 'info');
      return;
    }
    setIsSubmittingTraining(true);
    try {
      const snapshot = attachSnapshot ? captureSnapshot() : undefined;
      const explanation = trainingNote.trim();
      const payload: Array<Omit<AiTrainingExample, 'id' | 'createdAt'>> =
        correctionDiffs.length > 0
          ? correctionDiffs.map((d, idx) => ({
              ...d,
              userExplanation: explanation,
              snapshotBase64: idx === 0 ? snapshot : undefined,
            }))
          : [
              {
                missionCode: editableMissions[0]?.missionCode || 'GERAL',
                mistakeType: 'other',
                aiPredictedSummary: `IA pontuou ${result?.estimatedTotalScore ?? 0} pts`,
                expectedSummary: 'Regra de arbitragem da equipe',
                userExplanation: explanation,
                snapshotBase64: snapshot,
              },
            ];

      await onSaveTrainingExamples(payload);
      setTrainingSaved(true);
      onShowToast('Regra salva para próximas análises!', 'success');
    } catch (err: any) {
      onShowToast(err?.message || 'Falha ao salvar regra de treino.', 'error');
    } finally {
      setIsSubmittingTraining(false);
    }
  };

  const handleSaveRound = () => {
    const missionResults: MissionResult[] = editableMissions.map((m) => ({
      missionId: `m_${m.missionCode.toLowerCase()}`,
      missionCode: m.missionCode,
      status: m.status as MissionStatus,
      score: Number(m.estimatedScore) || 0,
      attempts: 1,
      timeSpentSeconds: Math.max(
        5,
        Math.round((Number(editableTime) || 60) / Math.max(1, editableMissions.length))
      ),
      notes: `${m.timestampEstimate ? `[${m.timestampEstimate}] ` : ''}${m.evidenceDescription}`,
    }));

    const round: Round = {
      id: `round_${Date.now()}`,
      roundNumber: 0,
      date: new Date().toISOString().slice(0, 16),
      operator: operatorName.trim() || 'Piloto FrancoDroid',
      strategy:
        strategyName.trim() ||
        (normalizedMode === 'full_round' ? 'Round Completo (Tapete)' : 'Execução do Robô'),
      totalTimeSeconds: Number(editableTime) || 150,
      totalScore: Number(editableScore) || 0,
      notes: result?.summary || 'Registro manual do round test.',
      missionResults,
      createdAt: Date.now(),
      verifiedByAi: Boolean(result && result.modelUsed !== 'manual'),
    };

    onSaveToHistory(round);
  };

  const handleCopySummary = () => {
    const summaryText = `FrancoDroid FLL: ${editableScore} pts (${formatTimeMMSS(editableTime)}) · ${editableMissions
      .map((m) => `${m.missionCode}:${m.estimatedScore}`)
      .join(', ')}`;
    navigator.clipboard.writeText(summaryText);
    setCopiedSummary(true);
    window.setTimeout(() => setCopiedSummary(false), 1800);
    onShowToast('Pontuação copiada!', 'success');
  };

  const availableMissions = BIOGLOW_OFFICIAL_MISSIONS.filter(
    (bm) => !editableMissions.some((em) => em.missionCode === bm.code)
  );
  const selectedAddMeta = BIOGLOW_OFFICIAL_MISSIONS.find((bm) => bm.code === addMissionCode);

  return (
    <div className="space-y-6">
      {/* Page Title & Quick Readiness Strip */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-800 pb-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-white">
            Registrar Round Test
          </h1>
          <p className="text-sm text-slate-400">
            Grave o round na mesa, envie um vídeo longo (&gt;1 min) ou várias fotos do tapete para automatizar a súmula.
          </p>
        </div>

        {/* Compact Status Line (No Pill Clutter) */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
          <button
            type="button"
            onClick={onNavigateToApi}
            className="inline-flex items-center gap-1.5 text-slate-300 hover:text-cyan-300 transition-colors"
          >
            <Key className="w-3.5 h-3.5 text-cyan-400" />
            <span>
              {configuredKeys.length > 0
                ? `${configuredKeys.length} ${configuredKeys.length === 1 ? 'chave de IA ativa' : 'chaves de IA (com failover)'}`
                : serverGeminiConfigured
                ? 'IA do Servidor ativa'
                : 'Nenhuma chave de IA'}
            </span>
          </button>

          <span className="text-slate-700">·</span>

          <button
            type="button"
            onClick={onNavigateToFolders}
            className="inline-flex items-center gap-1.5 text-cyan-300 hover:underline font-medium"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>
              {rulebookKnowledge.source === 'built_in_plus_pdf'
                ? 'Livro de Regras: Oficial + PDF'
                : 'Livro de Regras: BIOGLOW'}
            </span>
          </button>

          <span className="text-slate-700">·</span>

          {validGabaritoKeys.length > 0 ? (
            <button
              type="button"
              onClick={onNavigateToFolders}
              className="text-emerald-400 hover:underline font-medium"
            >
              Gabarito ativo ({validGabaritoKeys.length} {validGabaritoKeys.length === 1 ? 'missão' : 'missões'})
            </button>
          ) : onLoadTeamDriveGabarito ? (
            <button
              type="button"
              disabled={isLoadingDriveGabarito}
              onClick={() => void onLoadTeamDriveGabarito()}
              className="inline-flex items-center gap-1.5 text-amber-300 hover:text-amber-200 font-medium"
            >
              {isLoadingDriveGabarito ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CloudDownload className="w-3.5 h-3.5" />
              )}
              <span>{isLoadingDriveGabarito ? 'Carregando gabarito...' : 'Carregar gabarito da equipe'}</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Inline Fast Key Setup ONLY if neither server Gemini nor user keys are ready */}
      {!hasAiAccess && (
        <div className="fd-surface rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-amber-500/40 bg-amber-950/15">
          <div className="space-y-0.5 text-xs">
            <p className="font-semibold text-amber-200">
              Conecte sua Chave Principal de IA para analisar vídeos/fotos
            </p>
            <p className="text-slate-400">
              Aceita Google Gemini, OpenRouter ou Groq. Você pode adicionar mais 2 chaves reserva na aba Chaves de IA.
            </p>
          </div>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!quickKey.trim()) return;
              setIsValidatingQuickKey(true);
              const ok = await onQuickSavePrimaryKey(quickKey.trim());
              if (ok) setQuickKey('');
              setIsValidatingQuickKey(false);
            }}
            className="flex items-center gap-2 shrink-0 w-full sm:w-auto"
          >
            <input
              type="password"
              value={quickKey}
              onChange={(e) => setQuickKey(e.target.value)}
              placeholder="Cole sua chave AIza... / sk-or-... / gsk_..."
              className="flex-1 sm:w-64 bg-[#0b1120] border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
            />
            <button
              type="submit"
              disabled={isValidatingQuickKey || !quickKey.trim()}
              className="px-3.5 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 font-semibold text-xs shrink-0"
            >
              {isValidatingQuickKey ? 'Testando...' : 'Conectar'}
            </button>
          </form>
        </div>
      )}

      {/* Focused 2-Column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN: Capture, Instant Cut, Scope & Execution */}
        <div className="lg:col-span-7 space-y-4">
          <div className="fd-surface rounded-xl p-5 space-y-4">
            {/* Mode Switcher: Round Completo vs Execução */}
            <div className="space-y-2">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="inline-grid grid-cols-2 p-1 rounded-lg bg-[#0b1120] border border-slate-800 w-full sm:w-auto">
                  <button
                    type="button"
                    disabled={isAnalyzing}
                    onClick={() => setCaptureMode('full_round')}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium flex items-center justify-center gap-1.5 transition-colors ${
                      normalizedMode === 'full_round'
                        ? 'bg-slate-800 text-cyan-300'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    <span>Round Completo</span>
                  </button>
                  <button
                    type="button"
                    disabled={isAnalyzing || (!isVideo && photoFiles.length > 0)}
                    onClick={() => setCaptureMode('execution')}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 ${
                      normalizedMode === 'execution'
                        ? 'bg-slate-800 text-cyan-300'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Video className="w-3.5 h-3.5" />
                    <span>Execução</span>
                  </button>
                </div>

                {isVideo && plannedSegments.length > 0 && (
                  <span className="text-xs font-mono tabular-nums text-slate-400">
                    {plannedSegments.length === 1
                      ? '1 bloco leve'
                      : `${plannedSegments.length} partes (~${Math.round(
                          plannedSegments.reduce((s, p) => s + p.spanSec, 0) / plannedSegments.length
                        )}s) · checkpoint ativo`}
                  </span>
                )}
              </div>

              <p className="text-[11px] text-slate-400 leading-snug">
                {normalizedMode === 'full_round'
                  ? 'Varre o tapete inteiro (M01–M15), incluindo M10 intacta e bases intercambiáveis — ideal para vídeo do round ou várias fotos da mesa.'
                  : 'Pontua somente o que o robô ou seus anexos tocaram, moveram ou entregaram no vídeo (ignora peças intocadas).'}
              </p>
            </div>

            {/* Hidden File, Multi-Photo & Native Camera Inputs */}
            <input
              ref={fileInputRef}
              type="file"
              accept="video/*,image/*"
              multiple
              disabled={isAnalyzing}
              onChange={handleFileChange}
              className="hidden"
            />
            <input
              ref={addPhotoInputRef}
              type="file"
              accept="image/*"
              multiple
              disabled={isAnalyzing}
              onChange={handleAddPhotosChange}
              className="hidden"
            />
            <input
              ref={cameraInputRef}
              type="file"
              accept="video/*,image/*"
              capture="environment"
              disabled={isAnalyzing}
              onChange={handleFileChange}
              className="hidden"
            />

            {/* Live In-App Camera Recorder */}
            {isCameraOpen ? (
              <div className="space-y-3">
                <div className="relative aspect-video bg-black rounded-lg overflow-hidden border border-slate-700">
                  <video
                    ref={liveCameraVideoRef}
                    muted
                    playsInline
                    autoPlay
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute top-3 left-3 flex items-center gap-2 bg-slate-950/85 border border-slate-700 rounded-md px-2.5 py-1 text-xs font-mono tabular-nums text-white">
                    <Circle
                      className={`w-2.5 h-2.5 ${
                        isRecordingLive ? 'text-rose-500 fill-rose-500 animate-pulse' : 'text-slate-400 fill-slate-400'
                      }`}
                    />
                    <span>{isRecordingLive ? `REC ${formatTimeMMSS(recordElapsedSec)}` : 'Câmera pronta'}</span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {!isRecordingLive ? (
                    <button
                      type="button"
                      onClick={handleStartLiveRecording}
                      className="flex-1 py-2 px-4 rounded-lg bg-rose-500 hover:bg-rose-400 text-white font-semibold text-xs flex items-center justify-center gap-2"
                    >
                      <Circle className="w-3.5 h-3.5 fill-white" />
                      <span>Iniciar Gravação do Round</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleStopLiveRecording}
                      className="flex-1 py-2 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs flex items-center justify-center gap-2"
                    >
                      <Square className="w-3.5 h-3.5 fill-slate-950" />
                      <span>Encerrar e Usar Vídeo ({formatTimeMMSS(recordElapsedSec)})</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleCloseLiveCamera}
                    className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            ) : mediaPreviewUrl || photoUrls.length > 0 ? (
              <div className="space-y-3">
                <div className="relative aspect-video bg-black rounded-lg overflow-hidden border border-slate-800">
                  {isVideo && mediaPreviewUrl ? (
                    <video
                      ref={previewVideoRef}
                      src={mediaPreviewUrl}
                      controls={!isAnalyzing}
                      onLoadedMetadata={handleVideoMetadata}
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <img
                      ref={previewImgRef}
                      src={photoUrls[activePhotoIndex] || photoUrls[0] || mediaPreviewUrl || ''}
                      alt="Foto do tapete BIOGLOW"
                      className="w-full h-full object-contain"
                    />
                  )}
                </div>

                {/* Multi-Photo Strip when photos are loaded */}
                {!isVideo && photoUrls.length > 0 && (
                  <div className="flex items-center gap-2 overflow-x-auto pb-1">
                    {photoUrls.map((url, idx) => (
                      <div
                        key={url}
                        className={`relative w-16 h-12 rounded-md overflow-hidden border shrink-0 cursor-pointer ${
                          activePhotoIndex === idx ? 'border-cyan-400' : 'border-slate-700 opacity-75 hover:opacity-100'
                        }`}
                        onClick={() => setActivePhotoIndex(idx)}
                      >
                        <img src={url} alt={`Ângulo ${idx + 1}`} className="w-full h-full object-cover" />
                        {!isAnalyzing && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRemovePhotoAt(idx);
                            }}
                            title="Remover foto"
                            className="absolute top-0.5 right-0.5 w-4 h-4 rounded-sm bg-slate-950/85 text-slate-200 hover:text-rose-400 flex items-center justify-center"
                          >
                            <X className="w-2.5 h-2.5" />
                          </button>
                        )}
                      </div>
                    ))}
                    {!isAnalyzing && photoFiles.length < 8 && (
                      <button
                        type="button"
                        onClick={() => addPhotoInputRef.current?.click()}
                        className="h-12 px-3 rounded-md border border-dashed border-slate-700 hover:border-cyan-400 text-xs text-slate-300 hover:text-cyan-300 shrink-0 flex items-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>+ Foto</span>
                      </button>
                    )}
                  </div>
                )}

                {/* Metadata & Replace Controls */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                  <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
                    <span className="text-slate-200 truncate max-w-[180px] font-sans font-medium">
                      {isVideo
                        ? mediaFile?.name
                        : `${photoFiles.length} ${photoFiles.length === 1 ? 'foto do tapete' : 'fotos da mesa'}`}
                    </span>
                    <span>·</span>
                    <span>{mediaSizeMb.toFixed(1)} MB</span>
                    {videoDuration > 0 && (
                      <>
                        <span>·</span>
                        <span>{formatTimeMMSS(videoDuration)}</span>
                      </>
                    )}
                    {videoResolution.w > 0 && (
                      <>
                        <span>·</span>
                        <span>
                          {videoResolution.w}×{videoResolution.h}
                        </span>
                      </>
                    )}
                  </div>

                  {!isAnalyzing && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleOpenLiveCamera()}
                        className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-medium inline-flex items-center gap-1"
                      >
                        <Video className="w-3 h-3 text-rose-400" />
                        <span>Gravar</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-medium"
                      >
                        Trocar Mídia
                      </button>
                    </div>
                  )}
                </div>

                {/* Zero-Wait Time Window Trim Control (Only when video > 4s) */}
                {isVideo && videoDuration > 4 && !isAnalyzing && (
                  <div className="fd-surface-inset rounded-lg p-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5 font-medium text-slate-200">
                        <Scissors className="w-3.5 h-3.5 text-cyan-400" />
                        <span>Recorte de Tempo Instantâneo (sem espera)</span>
                      </div>
                      <span className="font-mono tabular-nums text-cyan-300">
                        {formatTimeMMSS(trimStartSec)} → {formatTimeMMSS(trimEndSec || videoDuration)} (
                        {formatTimeMMSS(Math.max(1, (trimEndSec || videoDuration) - trimStartSec))})
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <label className="space-y-1 block">
                        <div className="flex justify-between text-slate-400">
                          <span>Início do trecho</span>
                          <button
                            type="button"
                            onClick={() => {
                              if (previewVideoRef.current) previewVideoRef.current.currentTime = trimStartSec;
                            }}
                            className="text-cyan-400 hover:underline font-mono tabular-nums"
                          >
                            Ver {formatTimeMMSS(trimStartSec)}
                          </button>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={Math.max(0, Math.floor((trimEndSec || videoDuration) - 2))}
                          step={1}
                          value={trimStartSec}
                          onChange={(e) => setTrimStartSec(Number(e.target.value))}
                          className="w-full accent-cyan-400"
                        />
                      </label>

                      <label className="space-y-1 block">
                        <div className="flex justify-between text-slate-400">
                          <span>Fim do trecho</span>
                          <button
                            type="button"
                            onClick={() => {
                              const target = trimEndSec || videoDuration;
                              if (previewVideoRef.current) previewVideoRef.current.currentTime = target;
                            }}
                            className="text-cyan-400 hover:underline font-mono tabular-nums"
                          >
                            Ver {formatTimeMMSS(trimEndSec || videoDuration)}
                          </button>
                        </div>
                        <input
                          type="range"
                          min={Math.min(Math.ceil(videoDuration), trimStartSec + 2)}
                          max={Math.ceil(videoDuration)}
                          step={1}
                          value={trimEndSec || Math.ceil(videoDuration)}
                          onChange={(e) => setTrimEndSec(Number(e.target.value))}
                          className="w-full accent-cyan-400"
                        />
                      </label>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div
                onClick={() => fileInputRef.current?.click()}
                className="aspect-video rounded-lg border border-dashed border-slate-700 hover:border-cyan-500/60 bg-[#0b1120] flex flex-col items-center justify-center p-6 text-center cursor-pointer transition-colors"
              >
                <Upload className="w-7 h-7 text-cyan-400 mb-3" />
                <p className="text-sm font-semibold text-white">
                  Gravar Vídeo, Enviar Round (&gt;1 min) ou Fotos da Mesa
                </p>
                <p className="text-xs text-slate-400 mt-1 max-w-md">
                  Vídeos longos de 1m a 5m são divididos em blocos leves com troca automática de IA e sem perda de progresso. Você também pode enviar até 8 fotos de vários ângulos do tapete.
                </p>
                {cameraError && (
                  <p className="text-[11px] text-amber-300 mt-2">{cameraError}</p>
                )}
                <div
                  className="flex flex-wrap items-center justify-center gap-2 mt-4"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => void handleOpenLiveCamera()}
                    className="px-3.5 py-2 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/50 text-xs font-medium text-rose-200 flex items-center gap-1.5"
                  >
                    <Circle className="w-3 h-3 fill-rose-400 text-rose-400" />
                    <span>Gravar Vídeo</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-white"
                  >
                    Vídeo ou Fotos
                  </button>
                  <button
                    type="button"
                    onClick={() => cameraInputRef.current?.click()}
                    className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 flex items-center gap-1.5"
                  >
                    <Camera className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Câmera Nativa</span>
                  </button>
                </div>
              </div>
            )}

            {/* Optional Mission Filter */}
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-300">
                  Missões analisadas (opcional)
                </span>
                <span className="font-mono text-slate-400">
                  {informedMissions.length === 0
                    ? 'Automático (M01–M15)'
                    : `Foco: ${informedMissions.join(', ')}`}
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={isAnalyzing}
                  onClick={() => setInformedMissions([])}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
                    informedMissions.length === 0
                      ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-300'
                      : 'bg-[#0b1120] border-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  Automático
                </button>
                {BIOGLOW_OFFICIAL_MISSIONS.map((m) => {
                  const selected = informedMissions.includes(m.code);
                  return (
                    <button
                      key={m.code}
                      type="button"
                      disabled={isAnalyzing}
                      onClick={() => toggleInformedMission(m.code)}
                      title={`${m.code}: ${m.name}`}
                      className={`px-2 py-1 rounded-md font-mono text-xs border transition-colors ${
                        selected
                          ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200 font-semibold'
                          : 'bg-[#0b1120] border-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      {m.code}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Interchangeable Docks Selector (M13, M14, M15) */}
            <div className="fd-surface-inset rounded-lg p-3.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium text-slate-200">
                  Bases Intercambiáveis (M13–M15)
                </span>
                <span className="text-[11px] text-slate-400">
                  Define onde cada base está para validar o bônus da M15
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 text-xs">
                {(['m13', 'm14', 'm15'] as const).map((key) => {
                  const label = key.toUpperCase();
                  return (
                    <label key={key} className="space-y-1">
                      <span className="font-mono text-[11px] text-cyan-300 block">{label}</span>
                      <select
                        disabled={isAnalyzing}
                        value={dockConfig[key]}
                        onChange={(e) => updateDock(key, e.target.value as DockLocation)}
                        className="w-full bg-[#0b1120] border border-slate-700 rounded-md px-2 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-400"
                      >
                        {(['auto', 'mina', 'cidade', 'fazenda'] as DockLocation[]).map((loc) => (
                          <option key={loc} value={loc}>
                            {DOCK_LABELS[loc]}
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                })}
              </div>
              {dockConfig.m15 !== 'auto' && (
                <p className="text-[11px] text-emerald-300 leading-snug">
                  {M15_BONUS_BY_DOCK[dockConfig.m15]}
                </p>
              )}
            </div>

            {/* Active Checkpoint Resume Notice */}
            {activeCheckpoint && !isAnalyzing && (
              <div className="fd-surface-inset rounded-lg p-3.5 border-cyan-500/40 bg-cyan-950/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5 text-xs">
                  <p className="font-semibold text-cyan-200">
                    Progresso salvo: {activeCheckpoint.completedCount}/{activeCheckpoint.totalParts} partes já analisadas
                  </p>
                  <p className="text-slate-400">
                    Você pode continuar exatamente de onde parou sem gastar cota novamente, mesmo após trocar de chave.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      clearVideoAnalysisCheckpoint(mediaFile);
                      setCheckpointTick((t) => t + 1);
                      void handleAnalyze(true);
                    }}
                    className="px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs flex items-center gap-1"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Reiniciar</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleAnalyze(false)}
                    className="px-3 py-1.5 rounded-md bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs"
                  >
                    Continuar ({activeCheckpoint.remainingCount} restante{activeCheckpoint.remainingCount > 1 ? 's' : ''})
                  </button>
                </div>
              </div>
            )}

            {/* Live Progress Bar & Telemetry */}
            {isAnalyzing && (
              <div className="fd-surface-inset rounded-lg p-4 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-cyan-300 truncate pr-2">
                    {analysisStep}
                  </span>
                  <span className="font-mono text-slate-300 shrink-0">
                    {analysisPercent}% · {formatTimeMMSS(elapsedSeconds)}
                  </span>
                </div>
                <div className="w-full h-1.5 bg-slate-800 rounded-sm overflow-hidden">
                  <div
                    className="h-full bg-cyan-400 transition-all duration-300"
                    style={{ width: `${Math.max(4, Math.min(100, analysisPercent))}%` }}
                  />
                </div>
                {telemetry && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                    <span>
                      {telemetry.totalParts
                        ? `Parte ${telemetry.currentPart || 1}/${telemetry.totalParts}`
                        : 'Processando'}
                      {telemetry.activeSlotId
                        ? ` · Chave ${telemetry.activeSlotId} (${providerDisplayName(telemetry.activeProvider || 'gemini')})`
                        : ''}
                    </span>
                    <button
                      type="button"
                      onClick={handleCancelAnalysis}
                      className="text-rose-400 hover:text-rose-300 font-sans font-medium inline-flex items-center gap-1"
                    >
                      <Square className="w-3 h-3" />
                      <span>Pausar / Cancelar</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Error Alert */}
            {lastErrorMsg && !isAnalyzing && (
              <div className="fd-surface-inset rounded-lg p-3.5 border-rose-500/40 bg-rose-950/20 flex items-start gap-2.5 text-xs">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <div className="space-y-1 flex-1">
                  <p className="text-rose-200 font-medium">{lastErrorMsg}</p>
                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={onNavigateToApi}
                      className="text-cyan-300 hover:underline font-medium"
                    >
                      Adicionar Chave Reserva
                    </button>
                    <button
                      type="button"
                      onClick={startManualScoring}
                      className="text-slate-300 hover:underline"
                    >
                      Preencher Súmula Manual
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Action Buttons */}
            {!isAnalyzing && (
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={!mediaFile || !hasAiAccess}
                  onClick={() => void handleAnalyze(false)}
                  className="flex-1 py-2.5 px-4 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:bg-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed text-slate-950 font-semibold text-sm transition-colors"
                >
                  {activeCheckpoint
                    ? `Continuar Análise (${activeCheckpoint.completedCount}/${activeCheckpoint.totalParts} salvas)`
                    : isVideo
                    ? normalizedMode === 'full_round'
                      ? 'Analisar Round Completo (Vídeo)'
                      : 'Analisar Execução (Vídeo)'
                    : photoFiles.length > 1
                    ? `Analisar ${photoFiles.length} Fotos do Tapete`
                    : 'Analisar Foto do Tapete'}
                </button>
                <button
                  type="button"
                  onClick={startManualScoring}
                  className="py-2.5 px-4 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-sm font-medium transition-colors"
                >
                  Marcar Manual
                </button>
              </div>
            )}
          </div>
        </div>

        {/* RIGHT COLUMN: Official BIOGLOW Score Sheet */}
        <div ref={scoreSheetRef} className="lg:col-span-5 space-y-4">
          <div className="fd-surface rounded-xl p-5 space-y-4">
            <div className="flex items-start justify-between border-b border-slate-800 pb-3.5">
              <div>
                <span className="text-xs font-medium text-slate-400 block">
                  Súmula Oficial BIOGLOW
                </span>
                <div className="flex items-baseline gap-2 mt-1">
                  <span
                    className={`text-4xl font-bold font-mono ${
                      result ? 'text-emerald-400' : 'text-slate-500'
                    }`}
                  >
                    {result ? editableScore : '—'}
                  </span>
                  <span className="text-sm font-mono text-slate-400">pts</span>
                </div>
              </div>

              {result && (
                <div className="text-right text-xs space-y-1">
                  <button
                    type="button"
                    onClick={handleCopySummary}
                    className="inline-flex items-center gap-1 text-slate-300 hover:text-cyan-300"
                  >
                    {copiedSummary ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedSummary ? 'Copiado' : 'Copiar'}</span>
                  </button>
                  {(result.modelsUsedHistory && result.modelsUsedHistory.length > 0
                    ? result.modelsUsedHistory.join(' -> ')
                    : result.modelUsed) && (
                    <p
                      title={result.modelsUsedHistory?.join(' -> ') || result.modelUsed}
                      className="font-mono text-[11px] text-slate-400 max-w-[200px] truncate"
                    >
                      {result.modelsUsedHistory && result.modelsUsedHistory.length > 1
                        ? `${result.modelsUsedHistory.length} IAs: ${result.modelsUsedHistory.join(' → ')}`
                        : result.modelsUsedHistory?.[0] || result.modelUsed}
                    </p>
                  )}
                </div>
              )}
            </div>

            {!result ? (
              <div className="py-8 text-center space-y-2">
                <p className="text-sm font-medium text-slate-300">
                  Nenhuma pontuação calculada ainda
                </p>
                <p className="text-xs text-slate-500 max-w-xs mx-auto">
                  Envie o vídeo/foto à esquerda e clique em "Calcular Pontos", ou clique em Marcar Manual.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {result.gabaritoWarning && (
                  <p className="text-xs text-amber-300 bg-amber-950/25 border border-amber-700/40 rounded-lg p-2.5 leading-relaxed">
                    {result.gabaritoWarning}
                  </p>
                )}

                {/* Quick Editable Round Metadata */}
                <div className="grid grid-cols-3 gap-2 text-xs">
                  <label className="space-y-1">
                    <span className="text-slate-400 block">Tempo (s)</span>
                    <input
                      type="number"
                      min={0}
                      max={300}
                      value={editableTime}
                      onChange={(e) => setEditableTime(Math.max(0, Number(e.target.value) || 0))}
                      className="w-full bg-[#0b1120] border border-slate-700 rounded-md px-2.5 py-1.5 font-mono text-white focus:outline-none focus:border-cyan-400"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400 block">Piloto</span>
                    <input
                      type="text"
                      value={operatorName}
                      onChange={(e) => setOperatorName(e.target.value)}
                      className="w-full bg-[#0b1120] border border-slate-700 rounded-md px-2.5 py-1.5 text-white focus:outline-none focus:border-cyan-400"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400 block">Saída / Rota</span>
                    <input
                      type="text"
                      value={strategyName}
                      onChange={(e) => setStrategyName(e.target.value)}
                      className="w-full bg-[#0b1120] border border-slate-700 rounded-md px-2.5 py-1.5 text-white focus:outline-none focus:border-cyan-400"
                    />
                  </label>
                </div>

                {verificationPendingCount > 0 && (
                  <div className="rounded-lg p-2.5 border border-amber-500/40 bg-amber-950/20 flex items-center gap-2 text-xs text-amber-200">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>
                      {verificationPendingCount}{' '}
                      {verificationPendingCount === 1
                        ? 'lance com dúvida visual — confirme abaixo'
                        : 'lances com dúvida visual — confirme abaixo'}
                    </span>
                  </div>
                )}

                {/* Detected Missions List */}
                <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                  {editableMissions.length === 0 ? (
                    <div className="text-xs text-slate-300 py-4 px-3 text-center border border-dashed border-slate-800 rounded-lg space-y-1.5">
                      <p className="font-medium text-amber-300">Nenhuma missão pontuada detectada.</p>
                      {result.summary && (
                        <p className="text-[11px] text-slate-400 leading-relaxed">{result.summary}</p>
                      )}
                      <p className="text-[11px] text-slate-500">
                        Você pode adicionar missões abaixo ou clicar em "Calcular Pontos" novamente.
                      </p>
                    </div>
                  ) : (
                    editableMissions.map((m, idx) => {
                      const meta = BIOGLOW_OFFICIAL_MISSIONS.find((bm) => bm.code === m.missionCode);
                      const validOptions = meta?.validScores || [0, meta?.maxScore || 20];
                      return (
                        <div
                          key={m.missionCode}
                          className={`fd-surface-inset rounded-lg p-3 space-y-2 ${
                            m.needsVerification ? 'border-amber-500/50 bg-amber-950/15' : ''
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 text-xs">
                                <span className="font-mono font-bold text-cyan-300">
                                  {m.missionCode}
                                </span>
                                <span className="font-medium text-white truncate">
                                  {meta?.name || m.missionCode}
                                </span>
                                {m.needsVerification && (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-300 shrink-0">
                                    <AlertTriangle className="w-3 h-3 text-amber-400" />
                                    Confirmar lance
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                                {m.timestampEstimate ? `${m.timestampEstimate} · ` : ''}
                                {m.evidenceDescription}
                              </p>
                            </div>

                            <button
                              type="button"
                              onClick={() => handleRemoveMission(idx)}
                              className="p-1 text-slate-500 hover:text-rose-400 shrink-0"
                              title="Remover missão"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          {m.needsVerification && (
                            <div className="rounded-md bg-[#0b1120] border border-amber-500/35 p-2.5 space-y-2 text-[11px]">
                              <p className="text-amber-200 leading-snug">
                                {m.verificationQuestion ||
                                  'Ângulo visual no limite do tapete — confirme a pontuação oficial desta missão.'}
                              </p>
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                {m.ruleReference && (
                                  <span className="text-slate-400 font-mono text-[10px]">
                                    {m.ruleReference}
                                  </span>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleConfirmMissionVerification(idx)}
                                  className="px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-[11px] shrink-0"
                                >
                                  Confirmar {m.estimatedScore} pts
                                </button>
                              </div>
                            </div>
                          )}

                          <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-800/80">
                            <div className="flex flex-wrap gap-1">
                              {validOptions.map((val) => (
                                <button
                                  key={val}
                                  type="button"
                                  onClick={() => handleUpdateMissionScore(idx, val)}
                                  className={`px-2 py-0.5 rounded font-mono text-[11px] border transition-colors ${
                                    m.estimatedScore === val
                                      ? val > 0
                                        ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300 font-bold'
                                        : 'bg-rose-500/20 border-rose-500 text-rose-300 font-bold'
                                      : 'bg-[#0b1120] border-slate-800 text-slate-400 hover:text-white'
                                  }`}
                                >
                                  {val}
                                </button>
                              ))}
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleUpdateMissionScore(idx, m.estimatedScore - 5)}
                                className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
                              >
                                <Minus className="w-3 h-3" />
                              </button>
                              <span className="font-mono text-xs font-bold text-white w-10 text-center">
                                {m.estimatedScore}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleUpdateMissionScore(idx, m.estimatedScore + 5)}
                                className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Add Missing Mission */}
                {availableMissions.length > 0 && (
                  <div className="flex items-center gap-2 pt-1">
                    <select
                      value={addMissionCode}
                      onChange={(e) => {
                        const code = e.target.value;
                        setAddMissionCode(code);
                        const meta = BIOGLOW_OFFICIAL_MISSIONS.find((bm) => bm.code === code);
                        setAddMissionScore(meta?.maxScore || 20);
                      }}
                      className="flex-1 min-w-0 bg-[#0b1120] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-400"
                    >
                      <option value="">+ Adicionar missão...</option>
                      {availableMissions.map((m) => (
                        <option key={m.code} value={m.code}>
                          {m.code} — {m.name} (máx {m.maxScore} pts)
                        </option>
                      ))}
                    </select>
                    {addMissionCode && selectedAddMeta && (
                      <select
                        value={addMissionScore}
                        onChange={(e) => setAddMissionScore(Number(e.target.value))}
                        className="bg-[#0b1120] border border-slate-700 rounded-lg px-2 py-1.5 font-mono text-xs text-white"
                      >
                        {(selectedAddMeta.validScores || [0, selectedAddMeta.maxScore]).map((v) => (
                          <option key={v} value={v}>
                            {v} pts
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      disabled={!addMissionCode}
                      onClick={handleAddMission}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-semibold text-white shrink-0"
                    >
                      Incluir
                    </button>
                  </div>
                )}

                {/* Collapsible AI Correction Feedback */}
                {result.modelUsed !== 'manual' && (
                  <div className="border-t border-slate-800 pt-3">
                    <button
                      type="button"
                      onClick={() => setShowTrainingDrawer((v) => !v)}
                      className="w-full flex items-center justify-between text-xs text-slate-300 hover:text-white"
                    >
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <Brain className="w-3.5 h-3.5 text-cyan-400" />
                        <span>
                          Ensinar correção à IA ({trainingExamples.length} regras ativas)
                        </span>
                      </span>
                      {showTrainingDrawer ? (
                        <ChevronUp className="w-4 h-4 text-slate-400" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-slate-400" />
                      )}
                    </button>

                    {showTrainingDrawer && (
                      <div className="mt-3 space-y-2.5 text-xs">
                        {correctionDiffs.length > 0 && (
                          <div className="text-[11px] text-emerald-300 space-y-0.5 bg-emerald-950/20 border border-emerald-800/40 rounded-md p-2">
                            {correctionDiffs.map((d, i) => (
                              <div key={i}>
                                {d.missionCode}: {d.aiPredictedSummary} → {d.expectedSummary}
                              </div>
                            ))}
                          </div>
                        )}
                        <textarea
                          rows={2}
                          value={trainingNote}
                          onChange={(e) => setTrainingNote(e.target.value)}
                          placeholder="Explique o critério visual para a IA não errar nos próximos rounds..."
                          className="w-full bg-[#0b1120] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
                        />
                        <div className="flex items-center justify-between gap-2">
                          <label className="flex items-center gap-1.5 text-[11px] text-slate-400 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={attachSnapshot}
                              onChange={(e) => setAttachSnapshot(e.target.checked)}
                              className="rounded border-slate-700 bg-[#0b1120]"
                            />
                            <span>Anexar imagem atual</span>
                          </label>
                          <button
                            type="button"
                            disabled={isSubmittingTraining || !hasTrainingInput || trainingSaved}
                            onClick={() => void handleSaveTrainingCorrection()}
                            className="px-3 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-medium text-cyan-300 inline-flex items-center gap-1.5"
                          >
                            {trainingSaved ? (
                              <>
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                                <span>Salva</span>
                              </>
                            ) : (
                              <>
                                <Send className="w-3 h-3" />
                                <span>{isSubmittingTraining ? 'Salvando...' : 'Salvar Regra'}</span>
                              </>
                            )}
                          </button>
                        </div>

                        {trainingExamples.length > 0 && (
                          <div className="space-y-1 max-h-28 overflow-y-auto pt-1 border-t border-slate-800">
                            {trainingExamples.slice(0, 6).map((ex) => (
                              <div
                                key={ex.id}
                                className="flex items-center justify-between gap-2 text-[11px] text-slate-400"
                              >
                                <span className="truncate">
                                  <strong className="font-mono text-cyan-400">{ex.missionCode}</strong>:{' '}
                                  {ex.expectedSummary}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => void onDeleteTrainingExample(ex.id)}
                                  className="text-slate-500 hover:text-rose-400 shrink-0"
                                  title="Apagar regra"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Save Round CTA */}
                <button
                  type="button"
                  onClick={handleSaveRound}
                  className="w-full py-2.5 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition-colors"
                >
                  <Save className="w-4 h-4" />
                  <span>Salvar Round no Histórico ({editableScore} pts)</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
