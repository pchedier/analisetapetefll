import React, { useState, useRef, useEffect } from 'react';
import {
  Video,
  Camera,
  Upload,
  Plus,
  Minus,
  Trash2,
  Save,
  Copy,
  Check,
  Loader2,
  Key,
  AlertTriangle,
  Square,
  X,
  CheckCircle2,
  Eye,
  GraduationCap,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import {
  AiTrainingExample,
  AnalysisReportTotals,
  DockLocation,
  FolderMissionReference,
  GabaritoComparisonStatus,
  MatDockConfig,
  MissionResult,
  MissionStatus,
  MissionVisibility,
  Round,
  RulebookKnowledge,
} from '../types/fll';
import { computeReportTotals } from '../utils/bioglowScoringEngine';
import { BIOGLOW_OFFICIAL_MISSIONS } from '../data/bioglowMissions';
import {
  DEFAULT_BIOGLOW_RULEBOOK,
  DEFAULT_MAT_DOCK_CONFIG,
  DOCK_LABELS,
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
  probeBrowserVideoDuration,
} from '../services/clientAiEngine';

interface MatchAnalyzerViewProps {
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
  status: 'completed' | 'partial' | 'failed' | 'inconclusive' | 'not_attempted' | 'not_visible';
  visibility?: MissionVisibility;
  matRegion?: string;
  evidenceSnapshotBase64?: string;
  estimatedScore: number;
  maxScore?: number;
  timestampEstimate?: string;
  evidenceDescription: string;
  conditionsMet?: string[];
  conditionsNotMet?: string[];
  uncertainties?: string[];
  criteriaApplied?: string[] | string;
  scoreJustification?: string;
  referenceUsed?: string;
  gabaritoComparisonNotes?: string;
  gabaritoComparisonStatus?: GabaritoComparisonStatus;
  improvementSuggestion?: string;
  scoreConflictResolved?: boolean;
  confidence?: number;
  needsVerification?: boolean;
  verificationQuestion?: string;
  ruleReference?: string;
}

interface AnalysisResultData {
  robotActionsObserved?: string[];
  matZonesAudit?: string;
  estimatedTotalScore: number;
  totalTimeFormatted: string;
  totalTimeSeconds: number;
  overallConfidence: number;
  summary: string;
  trajectoryNotes: string;
  mechanismNotes: string;
  missionsDetected: DetectedMissionItem[];
  notVisibleMissions?: DetectedMissionItem[];
  reportTotals?: AnalysisReportTotals;
  doubtsList?: string[];
  improvementSuggestions?: string[];
  modelUsed?: string;
  modelsUsedHistory?: string[];
  usedGabarito?: boolean;
  usedRealVideo?: boolean;
  trainingRulesApplied?: number;
  partsAnalyzed?: number;
  totalExpectedParts?: number;
  completedPartsCount?: number;
  pendingPartsCount?: number;
  resumedPartsCount?: number;
  resolvedVideoDurationSec?: number;
  gabaritoWarning?: string;
}

export const MatchAnalyzerView: React.FC<MatchAnalyzerViewProps> = ({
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
  const [trimStartSec, setTrimStartSec] = useState<number>(0);
  const [trimEndSec, setTrimEndSec] = useState<number>(0);

  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [isRecordingLive, setIsRecordingLive] = useState(false);
  const [recordElapsedSec, setRecordElapsedSec] = useState(0);

  const [informedMissions, setInformedMissions] = useState<string[]>([]);
  const [showMissionFilter, setShowMissionFilter] = useState(false);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisPercent, setAnalysisPercent] = useState(0);
  const [analysisStep, setAnalysisStep] = useState('');
  const [telemetry, setTelemetry] = useState<AnalysisTelemetry | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [lastErrorMsg, setLastErrorMsg] = useState<string | null>(null);
  const [checkpointTick, setCheckpointTick] = useState(0);

  const [result, setResult] = useState<AnalysisResultData | null>(null);
  const [originalAiMissions, setOriginalAiMissions] = useState<DetectedMissionItem[]>([]);
  const [editableMissions, setEditableMissions] = useState<DetectedMissionItem[]>([]);
  const [editableTime, setEditableTime] = useState<number>(150);
  const [operatorName, setOperatorName] = useState<string>('Piloto FrancoDroid');
  const [strategyName, setStrategyName] = useState<string>('Round Test');
  const [copiedSummary, setCopiedSummary] = useState(false);

  const [addMissionCode, setAddMissionCode] = useState<string>('');
  const [addMissionScore, setAddMissionScore] = useState<number>(0);

  const [showTrainingDrawer, setShowTrainingDrawer] = useState(false);
  const [trainingNote, setTrainingNote] = useState('');
  const [attachSnapshot, setAttachSnapshot] = useState(true);
  const [isSubmittingTraining, setIsSubmittingTraining] = useState(false);
  const [trainingSaved, setTrainingSaved] = useState(false);

  const videoUploadRef = useRef<HTMLInputElement>(null);
  const photoUploadRef = useRef<HTMLInputElement>(null);
  const addPhotoInputRef = useRef<HTMLInputElement>(null);
  const fallbackCamRef = useRef<HTMLInputElement>(null);
  const previewVideoRef = useRef<HTMLVideoElement>(null);
  const previewImgRef = useRef<HTMLImageElement>(null);
  const liveCameraVideoRef = useRef<HTMLVideoElement>(null);
  const liveStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const recordStartedAtRef = useRef<number>(0);
  const activeAbortRef = useRef<AbortController | null>(null);

  const [lightboxImage, setLightboxImage] = useState<{ src: string; title: string } | null>(null);
  const [showNotVisibleList, setShowNotVisibleList] = useState(true);

  const configuredKeys = activeKeySlots.filter(
    (s) => s.enabled !== false && Boolean(s.apiKey.trim())
  );
  const hasAiAccess = configuredKeys.length > 0 || serverGeminiConfigured;
  const validGabaritoKeys = Object.keys(references).filter(
    (code) => validateMissionReference(references[code]).isValid
  );
  const normalizedMode = normalizeCaptureMode(captureMode);
  const editableScore = editableMissions.reduce(
    (sum, m) => (m.status === 'not_visible' ? sum : sum + (Number(m.estimatedScore) || 0)),
    0
  );
  const liveTotals = computeReportTotals(
    editableMissions as any,
    ((result?.notVisibleMissions || []) as any)
  );
  const verificationPendingCount = editableMissions.filter((m) => m.needsVerification).length;

  const plannedSegments =
    isVideo && videoDuration > 0
      ? computeVideoSegments({
          totalDurationSec: videoDuration,
          trimStartSec,
          trimEndSec: trimEndSec > trimStartSec ? trimEndSec : videoDuration,
          captureMode,
        })
      : [];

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
      photoUrls.forEach((u) => URL.revokeObjectURL(u));
      if (recordTimerRef.current) window.clearInterval(recordTimerRef.current);
      if (liveStreamRef.current) liveStreamRef.current.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isAnalyzing) return;
    setElapsedSeconds(0);
    const id = window.setInterval(() => setElapsedSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [isAnalyzing]);

  const stopCameraStream = () => {
    if (recordTimerRef.current) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    if (liveStreamRef.current) {
      liveStreamRef.current.getTracks().forEach((t) => t.stop());
      liveStreamRef.current = null;
    }
    setIsRecordingLive(false);
    setIsCameraOpen(false);
  };

  const resetAnalysisWorkspace = () => {
    setResult(null);
    setEditableMissions([]);
    setOriginalAiMissions([]);
    setLastErrorMsg(null);
    setTrainingSaved(false);
    setShowTrainingDrawer(false);
  };

  const loadVideoFile = async (file: File) => {
    if (mediaPreviewUrl) URL.revokeObjectURL(mediaPreviewUrl);
    photoUrls.forEach((u) => URL.revokeObjectURL(u));
    const url = URL.createObjectURL(file);
    setMediaFile(file);
    setMediaPreviewUrl(url);
    setPhotoFiles([]);
    setPhotoUrls([]);
    setActivePhotoIndex(0);
    setIsVideo(true);
    setVideoDuration(0);
    setTrimStartSec(0);
    setTrimEndSec(0);
    resetAnalysisWorkspace();

    const probed = await probeBrowserVideoDuration(file);
    if (probed > 0) {
      setVideoDuration(probed);
      setTrimStartSec(0);
      setTrimEndSec(probed);
    }
  };

  const loadPhotoFiles = (incoming: File[]) => {
    const validImgs = incoming.filter(
      (f) => f.type.startsWith('image/') || /\.(jpg|jpeg|png|webp|heic)$/i.test(f.name)
    );
    if (validImgs.length === 0) {
      onShowToast('Selecione fotos válidas da mesa.', 'error');
      return;
    }
    if (mediaPreviewUrl) URL.revokeObjectURL(mediaPreviewUrl);
    photoUrls.forEach((u) => URL.revokeObjectURL(u));

    const capped = validImgs.slice(0, 8);
    const urls = capped.map((f) => URL.createObjectURL(f));
    setMediaFile(capped[0]);
    setMediaPreviewUrl(urls[0]);
    setPhotoFiles(capped);
    setPhotoUrls(urls);
    setActivePhotoIndex(0);
    setIsVideo(false);
    setVideoDuration(0);
    setTrimStartSec(0);
    setTrimEndSec(0);
    resetAnalysisWorkspace();
  };

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    stopCameraStream();
    const files = Array.from(fileList);
    const first = files[0];
    const isVid =
      first.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv|avi|3gp)$/i.test(first.name);
    if (isVid) {
      await loadVideoFile(first);
    } else {
      loadPhotoFiles(files);
    }
  };

  const handleAddMorePhotos = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const extras = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
    if (extras.length === 0) return;
    const room = Math.max(0, 8 - photoFiles.length);
    if (room === 0) {
      onShowToast('Máximo de 8 fotos por análise.', 'info');
      return;
    }
    const added = extras.slice(0, room);
    const addedUrls = added.map((f) => URL.createObjectURL(f));
    setPhotoFiles((prev) => [...prev, ...added]);
    setPhotoUrls((prev) => [...prev, ...addedUrls]);
    setActivePhotoIndex(photoFiles.length);
    resetAnalysisWorkspace();
  };

  const handleRemovePhotoAt = (idx: number) => {
    const nextFiles = photoFiles.filter((_, i) => i !== idx);
    const removedUrl = photoUrls[idx];
    if (removedUrl) URL.revokeObjectURL(removedUrl);
    const nextUrls = photoUrls.filter((_, i) => i !== idx);
    if (nextFiles.length === 0) {
      setMediaFile(null);
      setMediaPreviewUrl(null);
      setPhotoFiles([]);
      setPhotoUrls([]);
      setActivePhotoIndex(0);
      resetAnalysisWorkspace();
      return;
    }
    setPhotoFiles(nextFiles);
    setPhotoUrls(nextUrls);
    setMediaFile(nextFiles[0]);
    setMediaPreviewUrl(nextUrls[0]);
    setActivePhotoIndex(Math.min(idx, nextFiles.length - 1));
  };

  const handleOpenLiveCamera = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      fallbackCamRef.current?.click();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      liveStreamRef.current = stream;
      setIsCameraOpen(true);
      setRecordElapsedSec(0);
      window.setTimeout(() => {
        if (liveCameraVideoRef.current) {
          liveCameraVideoRef.current.srcObject = stream;
          liveCameraVideoRef.current.play().catch(() => {});
        }
      }, 60);
    } catch {
      fallbackCamRef.current?.click();
    }
  };

  const handleStartLiveRecording = () => {
    const stream = liveStreamRef.current;
    if (!stream) return;
    const candidates = [
      'video/mp4;codecs=avc1',
      'video/mp4',
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ];
    const mimeType = candidates.find((c) => {
      try {
        return MediaRecorder.isTypeSupported(c);
      } catch {
        return false;
      }
    });
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    recordedChunksRef.current = [];
    recordStartedAtRef.current = Date.now();
    setRecordElapsedSec(0);
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) recordedChunksRef.current.push(ev.data);
    };
    recorder.onstop = async () => {
      const recMime = recorder.mimeType || 'video/webm';
      const ext = recMime.includes('mp4') ? 'mp4' : 'webm';
      const blob = new Blob(recordedChunksRef.current, { type: recMime });
      const file = new File([blob], `gravacao-round-${Date.now()}.${ext}`, { type: recMime });
      stopCameraStream();
      await loadVideoFile(file);
    };
    mediaRecorderRef.current = recorder;
    recorder.start(1000);
    setIsRecordingLive(true);
    recordTimerRef.current = window.setInterval(() => {
      setRecordElapsedSec(Math.round((Date.now() - recordStartedAtRef.current) / 1000));
    }, 500);
  };

  const handleStopLiveRecording = () => {
    if (recordTimerRef.current) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  const toggleMissionFilter = (code: string) => {
    setInformedMissions((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]
    );
  };

  const handleQuickSaveKeySubmit = async () => {
    if (!quickKey.trim()) return;
    setIsValidatingQuickKey(true);
    try {
      const ok = await onQuickSavePrimaryKey(quickKey);
      if (ok) setQuickKey('');
    } finally {
      setIsValidatingQuickKey(false);
    }
  };

  const runAnalysis = async (forceResetCheckpoint = false, forceAlternativeRoute = false) => {
    if (!mediaFile && photoFiles.length === 0) {
      onShowToast('Envie um vídeo ou fotos do tapete primeiro.', 'error');
      return;
    }
    if (!hasAiAccess) {
      onShowToast('Configure uma chave de IA antes de analisar.', 'error');
      onNavigateToApi();
      return;
    }

    const ctrl = new AbortController();
    activeAbortRef.current = ctrl;
    setIsAnalyzing(true);
    setLastErrorMsg(null);
    setAnalysisPercent(5);
    setAnalysisStep('Preparando análise...');
    setTelemetry(null);

    try {
      const effectiveDur = videoDuration || 30;
      const effectiveEnd = trimEndSec > trimStartSec ? trimEndSec : effectiveDur;

      const res = await analyzeMediaClientSide({
        mediaFile: mediaFile || photoFiles[0],
        mediaFiles: !isVideo && photoFiles.length > 0 ? photoFiles : undefined,
        isVideo,
        videoDuration: effectiveDur,
        trimStartSec: isVideo ? trimStartSec : undefined,
        trimEndSec: isVideo ? effectiveEnd : undefined,
        captureMode,
        informedMissions,
        references,
        trainingExamples,
        rulebook: rulebookKnowledge,
        dockConfig,
        resetCheckpoint: forceResetCheckpoint,
        forceAlternativeRoute,
        signal: ctrl.signal,
        onProgress: (pct, msg, tel) => {
          setAnalysisPercent(pct);
          setAnalysisStep(msg);
          if (tel) setTelemetry(tel);
        },
      });

      if (res.resolvedVideoDurationSec && res.resolvedVideoDurationSec > 0 && videoDuration <= 0) {
        setVideoDuration(res.resolvedVideoDurationSec);
        setTrimStartSec(0);
        setTrimEndSec(res.resolvedVideoDurationSec);
      }

      const detected = (res.missionsDetected || []) as DetectedMissionItem[];
      setResult(res as AnalysisResultData);
      setOriginalAiMissions(detected);
      setEditableMissions(detected);
      if (res.totalTimeSeconds && res.totalTimeSeconds > 0) {
        setEditableTime(res.totalTimeSeconds);
      } else if (isVideo && effectiveDur > 0) {
        setEditableTime(Math.round(effectiveEnd - trimStartSec));
      }

      if (res.pendingPartsCount && res.pendingPartsCount > 0) {
        onShowToast(
          `Resultado parcial (${res.completedPartsCount}/${res.totalExpectedParts} partes): ${res.estimatedTotalScore} pts.`,
          'info'
        );
      } else {
        onShowToast(`Análise concluída: ${res.estimatedTotalScore} pts detectados.`, 'success');
      }
    } catch (err: any) {
      if (err?.message === 'ABORTED') {
        onShowToast('Análise cancelada. Progresso concluído preservado.', 'info');
      } else {
        const msg = formatClientGeminiError(err);
        setLastErrorMsg(msg);
        onShowToast(msg, 'error');
      }
    } finally {
      activeAbortRef.current = null;
      setIsAnalyzing(false);
      setCheckpointTick((t) => t + 1);
    }
  };

  const stepMissionScore = (code: string, dir: -1 | 1) => {
    const meta = BIOGLOW_OFFICIAL_MISSIONS.find((m) => m.code === code);
    const valid = meta?.validScores || [0, meta?.maxScore || 30];
    setEditableMissions((prev) =>
      prev.map((m) => {
        if (m.missionCode !== code) return m;
        const idx = valid.indexOf(m.estimatedScore);
        let nextScore = m.estimatedScore;
        if (idx === -1) {
          nextScore = dir > 0 ? valid[valid.length - 1] : valid[0];
        } else {
          const nextIdx = Math.max(0, Math.min(valid.length - 1, idx + dir));
          nextScore = valid[nextIdx];
        }
        const maxS = meta?.maxScore || valid[valid.length - 1] || 30;
        const nextStatus: DetectedMissionItem['status'] =
          nextScore <= 0 ? 'failed' : nextScore >= maxS ? 'completed' : 'partial';
        return {
          ...m,
          estimatedScore: nextScore,
          status: nextStatus,
          needsVerification: false,
        };
      })
    );
  };

  const confirmVerification = (code: string) => {
    setEditableMissions((prev) =>
      prev.map((m) =>
        m.missionCode === code
          ? { ...m, needsVerification: false, confidence: Math.max(85, m.confidence || 80) }
          : m
      )
    );
  };

  const removeMissionRow = (code: string) => {
    setEditableMissions((prev) => prev.filter((m) => m.missionCode !== code));
  };

  const handleAddMission = () => {
    const code = addMissionCode.trim().toUpperCase();
    if (!code) return;
    const meta = BIOGLOW_OFFICIAL_MISSIONS.find((m) => m.code === code);
    if (!meta) return;
    const valid = meta.validScores || [0, meta.maxScore];
    const score = valid.includes(addMissionScore) ? addMissionScore : meta.maxScore;
    const status: DetectedMissionItem['status'] =
      score <= 0 ? 'failed' : score >= meta.maxScore ? 'completed' : 'partial';

    setEditableMissions((prev) => {
      const filtered = prev.filter((m) => m.missionCode !== code);
      return [
        ...filtered,
        {
          missionCode: code,
          status,
          estimatedScore: score,
          evidenceDescription: 'Adicionada manualmente na súmula.',
          confidence: 100,
        },
      ].sort((a, b) => a.missionCode.localeCompare(b.missionCode));
    });
    setAddMissionCode('');
  };

  const handleSaveRound = () => {
    const notVisibleList = result?.notVisibleMissions || [];
    const missionResults: MissionResult[] = BIOGLOW_OFFICIAL_MISSIONS.map((m) => {
      const hit = editableMissions.find((e) => e.missionCode === m.code);
      if (!hit) {
        const hiddenHit = notVisibleList.find((nv) => nv.missionCode === m.code);
        return {
          missionId: m.id,
          missionCode: m.code,
          status: (hiddenHit ? 'not_visible' : 'not_attempted') as MissionStatus,
          score: 0,
          attempts: 0,
          timeSpentSeconds: 0,
          notes: hiddenHit?.scoreJustification,
        };
      }
      return {
        missionId: m.id,
        missionCode: m.code,
        status: hit.status as MissionStatus,
        score: hit.estimatedScore,
        attempts: hit.status === 'not_visible' ? 0 : 1,
        timeSpentSeconds: 0,
        notes: hit.evidenceDescription,
      };
    });

    const newRound: Round = {
      id: `rnd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      roundNumber: 0,
      date: new Date().toISOString().slice(0, 16),
      operator: operatorName.trim() || 'Piloto FrancoDroid',
      strategy:
        strategyName.trim() ||
        (normalizedMode === 'execution' ? 'Execução por IA' : 'Round Completo IA'),
      totalTimeSeconds: Math.max(0, Number(editableTime) || 0),
      totalScore: editableScore,
      notes: result?.summary || '',
      missionResults,
      createdAt: Date.now(),
      verifiedByAi: true,
    };

    onSaveToHistory(newRound);
  };

  const handleCopySummary = async () => {
    const lines = [
      `FrancoDroid FLL BIOGLOW · ${editableScore} pts · ${formatTimeMMSS(editableTime)}`,
      ...editableMissions.map(
        (m) => `- ${m.missionCode}: ${m.estimatedScore} pts (${m.evidenceDescription})`
      ),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedSummary(true);
      window.setTimeout(() => setCopiedSummary(false), 1800);
    } catch {
      onShowToast('Não foi possível copiar para a área de transferência.', 'error');
    }
  };

  const captureCurrentSnapshot = (): string | undefined => {
    try {
      const sourceEl = isVideo ? previewVideoRef.current : previewImgRef.current;
      if (!sourceEl) return undefined;
      const w = isVideo
        ? (sourceEl as HTMLVideoElement).videoWidth
        : (sourceEl as HTMLImageElement).naturalWidth;
      const h = isVideo
        ? (sourceEl as HTMLVideoElement).videoHeight
        : (sourceEl as HTMLImageElement).naturalHeight;
      if (!w || !h) return undefined;
      const targetW = Math.min(640, w);
      const targetH = Math.max(2, Math.round((h * targetW) / w));
      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return undefined;
      ctx.drawImage(sourceEl, 0, 0, targetW, targetH);
      return canvas.toDataURL('image/jpeg', 0.72);
    } catch {
      return undefined;
    }
  };

  const buildPendingCorrections = () => {
    const origMap = new Map<string, DetectedMissionItem>(
      originalAiMissions.map((m) => [m.missionCode, m])
    );
    const editMap = new Map<string, DetectedMissionItem>(
      editableMissions.map((m) => [m.missionCode, m])
    );
    const allCodes = Array.from(new Set([...origMap.keys(), ...editMap.keys()])).sort();
    const diffs: Array<{
      missionCode: string;
      mistakeType: AiTrainingExample['mistakeType'];
      aiPredictedSummary: string;
      expectedSummary: string;
    }> = [];

    for (const c of allCodes) {
      const o = origMap.get(c);
      const e = editMap.get(c);
      if (o && !e) {
        diffs.push({
          missionCode: c,
          mistakeType: 'false_positive',
          aiPredictedSummary: `${c} marcada com ${o.estimatedScore} pts`,
          expectedSummary: `${c} NÃO foi feita neste round (0 pts)`,
        });
      } else if (!o && e) {
        diffs.push({
          missionCode: c,
          mistakeType: 'missed_mission',
          aiPredictedSummary: `${c} omitida pela IA`,
          expectedSummary: `${c} pontuou ${e.estimatedScore} pts`,
        });
      } else if (o && e && o.estimatedScore !== e.estimatedScore) {
        diffs.push({
          missionCode: c,
          mistakeType: 'wrong_score',
          aiPredictedSummary: `${c}: ${o.estimatedScore} pts`,
          expectedSummary: `${c}: ${e.estimatedScore} pts`,
        });
      }
    }
    return diffs;
  };

  const handleSubmitTraining = async () => {
    const diffs = buildPendingCorrections();
    const note = trainingNote.trim();
    if (diffs.length === 0 && !note) {
      onShowToast('Edite a pontuação de uma missão ou escreva uma instrução para ensinar a IA.', 'info');
      return;
    }

    setIsSubmittingTraining(true);
    try {
      const snap = attachSnapshot ? captureCurrentSnapshot() : undefined;
      const toSend: Array<Omit<AiTrainingExample, 'id' | 'createdAt'>> =
        diffs.length > 0
          ? diffs.map((d, idx) => ({
              ...d,
              userExplanation: note || 'Correção feita pelo operador na súmula.',
              snapshotBase64: idx === 0 ? snap : undefined,
            }))
          : [
              {
                missionCode: 'GERAL',
                mistakeType: 'other',
                aiPredictedSummary: result?.summary || 'Análise geral',
                expectedSummary: note,
                userExplanation: note,
                snapshotBase64: snap,
              },
            ];

      await onSaveTrainingExamples(toSend);
      setTrainingSaved(true);
      setTrainingNote('');
      onShowToast(`${toSend.length} regra(s) salva(s) na memória da IA!`, 'success');
    } catch {
      onShowToast('Erro ao salvar treinamento da IA.', 'error');
    } finally {
      setIsSubmittingTraining(false);
    }
  };

  const unaddedMissions = BIOGLOW_OFFICIAL_MISSIONS.filter(
    (m) => !editableMissions.some((e) => e.missionCode === m.code)
  );

  return (
    <div className="space-y-6">
      {/* Page Header & Mode Switch */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">
            Analisar Round
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Envie vídeo completo, trecho rápido ou fotos do tapete. A IA assiste ao vídeo real e confere as regras BIOGLOW.
          </p>
        </div>

        {/* Mode Segmented Toggle */}
        <div
          role="group"
          aria-label="Modo de análise"
          className="inline-flex bg-[#0e1422] border border-slate-800 rounded-lg p-1 self-start md:self-auto"
        >
          <button
            type="button"
            onClick={() => setCaptureMode('full_round')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors ${
              normalizedMode === 'full_round'
                ? 'bg-cyan-500 text-slate-950'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Round Completo (Tapete Todo)
          </button>
          <button
            type="button"
            onClick={() => setCaptureMode('execution')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors ${
              normalizedMode === 'execution'
                ? 'bg-cyan-500 text-slate-950'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Execução (Só o que o robô moveu)
          </button>
        </div>
      </div>

      {/* Quick Inline Key Prompt Only When Missing */}
      {!hasAiAccess && (
        <div className="fd-surface rounded-lg p-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-3 border-amber-500/40">
          <div className="flex items-center gap-2 text-xs text-amber-300 shrink-0">
            <Key className="w-4 h-4" />
            <span className="font-semibold">Nenhuma chave de IA ativa</span>
          </div>
          <input
            type="password"
            value={quickKey}
            onChange={(e) => setQuickKey(e.target.value)}
            placeholder="Cole chave Gemini (AIza...), OpenRouter (sk-or-...) ou Groq (gsk_...)"
            className="flex-1 bg-[#090d16] border border-slate-700 rounded-md px-3 py-2 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
          />
          <button
            type="button"
            disabled={isValidatingQuickKey || !quickKey.trim()}
            onClick={handleQuickSaveKeySubmit}
            className="px-4 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 font-semibold text-xs shrink-0"
          >
            {isValidatingQuickKey ? 'Validando...' : 'Ativar Chave'}
          </button>
        </div>
      )}

      {/* Main 12-Col Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN (7 Cols): Capture, Stage, Trim, Settings & Analyze Action */}
        <div className="lg:col-span-7 space-y-4">
          <div className="fd-surface rounded-xl overflow-hidden">
            {/* Capture Toolbar */}
            <div className="px-4 py-3 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2 bg-[#0e1422]">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={videoUploadRef}
                  type="file"
                  accept="video/*"
                  className="hidden"
                  onChange={(e) => {
                    void handleFilesSelected(e.target.files);
                    e.target.value = '';
                  }}
                />
                <input
                  ref={photoUploadRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    void handleFilesSelected(e.target.files);
                    e.target.value = '';
                  }}
                />
                <input
                  ref={fallbackCamRef}
                  type="file"
                  accept="video/*,image/*"
                  capture="environment"
                  className="hidden"
                  onChange={(e) => {
                    void handleFilesSelected(e.target.files);
                    e.target.value = '';
                  }}
                />
                <input
                  ref={addPhotoInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    handleAddMorePhotos(e.target.files);
                    e.target.value = '';
                  }}
                />

                <button
                  type="button"
                  onClick={() => videoUploadRef.current?.click()}
                  className="px-3 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-white inline-flex items-center gap-1.5"
                >
                  <Video className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Enviar Vídeo</span>
                </button>
                <button
                  type="button"
                  onClick={() => photoUploadRef.current?.click()}
                  className="px-3 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-white inline-flex items-center gap-1.5"
                >
                  <Upload className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Fotos do Tapete</span>
                </button>
                <button
                  type="button"
                  onClick={isCameraOpen ? stopCameraStream : handleOpenLiveCamera}
                  className={`px-3 py-1.5 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 ${
                    isCameraOpen
                      ? 'bg-rose-950/50 border-rose-500/50 text-rose-200'
                      : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-white'
                  }`}
                >
                  <Camera className="w-3.5 h-3.5 text-cyan-300" />
                  <span>{isCameraOpen ? 'Fechar Câmera' : 'Gravar Agora'}</span>
                </button>
              </div>

              {(mediaFile || photoFiles.length > 0) && (
                <span className="text-xs font-mono text-slate-400">
                  {isVideo
                    ? `${videoDuration > 0 ? formatTimeMMSS(videoDuration) : 'Vídeo'} · ${(
                        (mediaFile?.size || 0) /
                        (1024 * 1024)
                      ).toFixed(1)} MB`
                    : `${photoFiles.length} foto(s)`}
                </span>
              )}
            </div>

            {/* 16:9 Media Stage */}
            <div className="relative aspect-video bg-[#060911] flex items-center justify-center overflow-hidden">
              {isCameraOpen ? (
                <>
                  <video
                    ref={liveCameraVideoRef}
                    playsInline
                    muted
                    className="w-full h-full object-contain"
                  />
                  <div className="absolute bottom-4 inset-x-0 flex items-center justify-center gap-3">
                    {!isRecordingLive ? (
                      <button
                        type="button"
                        onClick={handleStartLiveRecording}
                        className="px-5 py-2 rounded-md bg-rose-600 hover:bg-rose-500 text-white font-semibold text-xs shadow-lg"
                      >
                        Iniciar Gravação
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={handleStopLiveRecording}
                        className="px-5 py-2 rounded-md bg-slate-900/90 border border-rose-500 text-white font-semibold text-xs inline-flex items-center gap-2"
                      >
                        <Square className="w-3.5 h-3.5 fill-rose-500 text-rose-500" />
                        <span className="font-mono">{formatTimeMMSS(recordElapsedSec)}</span>
                        <span>Parar</span>
                      </button>
                    )}
                  </div>
                </>
              ) : isVideo && mediaPreviewUrl ? (
                <video
                  ref={previewVideoRef}
                  src={mediaPreviewUrl}
                  controls
                  playsInline
                  className="w-full h-full object-contain"
                />
              ) : !isVideo && photoUrls.length > 0 ? (
                <img
                  ref={previewImgRef}
                  src={photoUrls[activePhotoIndex] || photoUrls[0]}
                  alt="Mesa FLL BIOGLOW"
                  className="w-full h-full object-contain"
                />
              ) : (
                <div className="text-center px-6 py-8 max-w-md space-y-4">
                  <svg
                    viewBox="0 0 120 72"
                    className="w-24 h-14 mx-auto text-slate-700"
                    fill="none"
                    aria-hidden="true"
                  >
                    <rect x="4" y="4" width="112" height="64" rx="6" stroke="currentColor" strokeWidth="2" strokeDasharray="4 4" />
                    <path d="M48 25L74 36L48 47V25Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
                  </svg>
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-slate-200">
                      Envie o vídeo do robô ou fotos do tapete
                    </p>
                    <p className="text-xs text-slate-400">
                      Suporta MP4, MOV (iPhone), WebM, vídeos longos (&gt;1 min) e até 8 ângulos de foto.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => videoUploadRef.current?.click()}
                      className="px-4 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs"
                    >
                      Escolher Vídeo
                    </button>
                    <button
                      type="button"
                      onClick={() => photoUploadRef.current?.click()}
                      className="px-4 py-2 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-medium text-xs"
                    >
                      Escolher Fotos
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Multi-photo Thumbnails */}
            {!isVideo && photoUrls.length > 0 && (
              <div className="px-4 py-2.5 border-t border-slate-800/80 flex items-center gap-2 overflow-x-auto bg-[#0e1422]">
                {photoUrls.map((url, idx) => (
                  <div key={url} className="relative shrink-0">
                    <button
                      type="button"
                      onClick={() => setActivePhotoIndex(idx)}
                      className={`w-16 h-11 rounded overflow-hidden border ${
                        activePhotoIndex === idx ? 'border-cyan-400' : 'border-slate-700 opacity-75'
                      }`}
                    >
                      <img src={url} alt={`Foto ${idx + 1}`} className="w-full h-full object-cover" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemovePhotoAt(idx)}
                      className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-slate-900 border border-slate-600 text-slate-200 flex items-center justify-center hover:text-rose-400"
                      aria-label="Remover foto"
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </div>
                ))}
                {photoUrls.length < 8 && (
                  <button
                    type="button"
                    onClick={() => addPhotoInputRef.current?.click()}
                    className="h-11 px-3 rounded border border-dashed border-slate-700 hover:border-cyan-400 text-xs text-slate-400 hover:text-cyan-300 shrink-0 inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Ângulo</span>
                  </button>
                )}
              </div>
            )}

            {/* Video Trim Range (instant window selection) */}
            {isVideo && videoDuration > 4 && (
              <div className="px-4 py-3 border-t border-slate-800/80 bg-[#0e1422] space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-300 font-medium">
                    Trecho selecionado:{' '}
                    <span className="font-mono text-cyan-300">
                      {formatTimeMMSS(trimStartSec)} – {formatTimeMMSS(trimEndSec || videoDuration)}
                    </span>
                  </span>
                  <span className="font-mono text-slate-400">
                    {plannedSegments.length > 1
                      ? `${plannedSegments.length} partes automáticas (sem estourar API)`
                      : 'Envio direto com vídeo MP4 real'}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <label className="flex items-center gap-2 text-slate-400">
                    <span className="shrink-0">Início</span>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(1, Math.floor(videoDuration) - 2)}
                      value={Math.floor(trimStartSec)}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setTrimStartSec(v);
                        if (trimEndSec <= v) setTrimEndSec(videoDuration);
                        if (previewVideoRef.current) previewVideoRef.current.currentTime = v;
                      }}
                      className="w-full accent-cyan-400"
                    />
                  </label>
                  <label className="flex items-center gap-2 text-slate-400">
                    <span className="shrink-0">Fim</span>
                    <input
                      type="range"
                      min={Math.min(Math.floor(videoDuration), Math.floor(trimStartSec) + 2)}
                      max={Math.ceil(videoDuration)}
                      value={Math.ceil(trimEndSec || videoDuration)}
                      onChange={(e) => setTrimEndSec(Number(e.target.value))}
                      className="w-full accent-cyan-400"
                    />
                  </label>
                </div>
              </div>
            )}
          </div>

          {/* Pre-Analysis Configuration Surface (Docks + Mission Scope + Context) */}
          <div className="fd-surface rounded-xl p-4 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {(['m13', 'm14', 'm15'] as const).map((dk) => (
                <label key={dk} className="block space-y-1">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                    Base {dk.toUpperCase()}
                  </span>
                  <select
                    value={dockConfig[dk]}
                    onChange={(e) => updateDock(dk, e.target.value as DockLocation)}
                    className="w-full bg-[#090d16] border border-slate-700/80 rounded-md px-2.5 py-2 text-xs text-slate-200 focus:outline-none focus:border-cyan-400"
                  >
                    {(['auto', 'mina', 'cidade', 'fazenda'] as DockLocation[]).map((loc) => (
                      <option key={loc} value={loc}>
                        {DOCK_LABELS[loc]}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>

            <div className="pt-3 border-t border-slate-800/80 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setShowMissionFilter((v) => !v)}
                  className="text-slate-300 hover:text-white font-medium inline-flex items-center gap-1.5"
                >
                  <span>
                    Escopo de missões:{' '}
                    <strong className="font-mono text-cyan-300">
                      {informedMissions.length === 0
                        ? 'Automático (M01–M15)'
                        : informedMissions.join(', ')}
                    </strong>
                  </span>
                  {showMissionFilter ? (
                    <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                  )}
                </button>

                <div className="flex items-center gap-3 text-slate-400">
                  <span>
                    Regras:{' '}
                    <button
                      type="button"
                      onClick={onNavigateToFolders}
                      className="text-slate-200 hover:text-cyan-300 underline-offset-2 hover:underline"
                    >
                      {rulebookKnowledge.source === 'built_in_plus_pdf' ? 'PDF Oficial' : 'BIOGLOW'}
                    </button>
                  </span>
                  <span>·</span>
                  <span>
                    Gabarito:{' '}
                    {validGabaritoKeys.length > 0 ? (
                      <button
                        type="button"
                        onClick={onNavigateToFolders}
                        className="font-mono text-emerald-400 hover:underline"
                      >
                        {validGabaritoKeys.length} missões
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isLoadingDriveGabarito}
                        onClick={onLoadTeamDriveGabarito}
                        className="text-cyan-400 hover:underline disabled:opacity-50"
                      >
                        {isLoadingDriveGabarito ? 'Carregando...' : 'Carregar do Drive'}
                      </button>
                    )}
                  </span>
                </div>
              </div>

              {showMissionFilter && (
                <div className="pt-1 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setInformedMissions([])}
                    className={`px-2.5 py-1 rounded text-[11px] font-mono border ${
                      informedMissions.length === 0
                        ? 'bg-cyan-500/15 border-cyan-400 text-cyan-300'
                        : 'bg-[#090d16] border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    TODAS
                  </button>
                  {BIOGLOW_OFFICIAL_MISSIONS.map((m) => {
                    const selected = informedMissions.includes(m.code);
                    return (
                      <button
                        key={m.code}
                        type="button"
                        onClick={() => toggleMissionFilter(m.code)}
                        className={`px-2 py-1 rounded text-[11px] font-mono border transition-colors ${
                          selected
                            ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                            : 'bg-[#090d16] border-slate-800 text-slate-400 hover:text-white'
                        }`}
                      >
                        {m.code}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Primary Analyze CTA & Live Progress */}
          <div className="space-y-3">
            {isAnalyzing ? (
              <div className="fd-surface rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 text-sm font-medium text-white min-w-0">
                    <Loader2 className="w-4 h-4 animate-spin text-cyan-400 shrink-0" />
                    <span className="truncate">{analysisStep || 'Analisando mídia...'}</span>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="font-mono text-xs text-slate-400">
                      {formatTimeMMSS(elapsedSeconds)} · {analysisPercent}%
                    </span>
                    <button
                      type="button"
                      onClick={() => activeAbortRef.current?.abort()}
                      className="px-2.5 py-1 rounded bg-slate-800 hover:bg-rose-950/60 border border-slate-700 text-xs text-slate-200"
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
                <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-cyan-400 transition-all duration-300"
                    style={{ width: `${Math.max(4, analysisPercent)}%` }}
                  />
                </div>
                <div className="grid grid-cols-4 gap-1.5 pt-1 text-[10px] font-mono">
                  {(
                    [
                      { id: 'upload', label: '1. Envio' },
                      { id: 'video_prep', label: '2. Quadros' },
                      { id: 'visual_ai', label: '3. Visão IA' },
                      { id: 'scoring', label: '4. Regras' },
                    ] as const
                  ).map((stepItem, idx) => {
                    const order = ['upload', 'video_prep', 'visual_ai', 'scoring'];
                    const activeIdx = Math.max(0, order.indexOf(telemetry?.stage || 'upload'));
                    const isDone = idx < activeIdx;
                    const isCurrent = idx === activeIdx;
                    return (
                      <div
                        key={stepItem.id}
                        className={`px-2 py-1 rounded border text-center truncate ${
                          isCurrent
                            ? 'border-cyan-500/60 bg-cyan-500/10 text-cyan-300'
                            : isDone
                            ? 'border-emerald-600/40 bg-emerald-950/20 text-emerald-400'
                            : 'border-slate-800 bg-[#090d16] text-slate-500'
                        }`}
                      >
                        {stepItem.label}
                      </div>
                    );
                  })}
                </div>
                {telemetry?.activeModel && (
                  <p className="text-[11px] font-mono text-slate-400">
                    {telemetry.totalParts && telemetry.totalParts > 1
                      ? `Parte ${telemetry.currentPart}/${telemetry.totalParts} · `
                      : ''}
                    {telemetry.activeProvider ? `${providerDisplayName(telemetry.activeProvider)} · ` : ''}
                    {telemetry.activeModel}
                  </p>
                )}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={!mediaFile && photoFiles.length === 0}
                  onClick={() => void runAnalysis(false)}
                  className="flex-1 min-w-[220px] py-3 px-5 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 font-bold text-sm transition-colors"
                >
                  {activeCheckpoint
                    ? `Continuar Partes Restantes (${activeCheckpoint.completedCount}/${activeCheckpoint.totalParts})`
                    : normalizedMode === 'execution'
                    ? 'Analisar Execução do Robô'
                    : 'Analisar Round Completo'}
                </button>

                {activeCheckpoint && mediaFile && (
                  <button
                    type="button"
                    onClick={() => {
                      clearVideoAnalysisCheckpoint(mediaFile);
                      void runAnalysis(true);
                    }}
                    className="py-3 px-4 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200"
                  >
                    Reanalisar do zero
                  </button>
                )}
              </div>
            )}

            {lastErrorMsg && !isAnalyzing && (
              <div className="fd-surface rounded-lg p-3.5 border-rose-500/40 text-xs text-rose-200 flex items-start justify-between gap-3">
                <span>{lastErrorMsg}</span>
                <button
                  type="button"
                  onClick={onNavigateToApi}
                  className="text-cyan-300 hover:underline shrink-0 font-medium"
                >
                  Ver Chaves
                </button>
              </div>
            )}
          </div>
        </div>

        {/* RIGHT COLUMN (5 Cols): Score Sheet (Súmula), AI Observation Trace & Training */}
        <div className="lg:col-span-5 fd-surface rounded-xl p-5 space-y-5">
          {/* Score Header */}
          <div className="flex items-start justify-between gap-4 border-b border-slate-800/80 pb-4">
            <div>
              <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                Súmula Oficial · {normalizedMode === 'execution' ? 'Execução' : 'Round Completo'}
              </span>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="font-mono text-4xl font-bold text-cyan-300">
                  {editableScore}
                </span>
                <span className="text-sm text-slate-400 font-medium">pts</span>
              </div>
              {result && (
                <p className="text-[11px] font-mono text-slate-400 mt-1">
                  Confiança {result.overallConfidence}%
                  {isVideo ? ` · ${result.usedRealVideo ? 'Vídeo MP4 real' : 'Quadros HD'}` : ''}
                  {` · ${result.modelUsed || 'IA BIOGLOW'}`}
                </p>
              )}
            </div>

            {result && (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={isAnalyzing}
                  onClick={() => {
                    if (mediaFile) clearVideoAnalysisCheckpoint(mediaFile);
                    void runAnalysis(true, true);
                  }}
                  className="px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 disabled:opacity-40"
                >
                  Reanalisar
                </button>
                <button
                  type="button"
                  onClick={handleCopySummary}
                  className="px-3 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 inline-flex items-center gap-1.5"
                >
                  {copiedSummary ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Copiado</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 text-slate-400" />
                      <span>Copiar</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>

          {result && (
            <div className="grid grid-cols-5 gap-1.5 text-center border-b border-slate-800/80 pb-3">
              <div className="fd-surface-inset rounded-md py-2 px-1">
                <div className="font-mono text-sm font-bold text-emerald-400 tabular-nums">
                  {liveTotals.completedCount}
                </div>
                <div className="text-[10px] text-slate-400">Concluídas</div>
              </div>
              <div className="fd-surface-inset rounded-md py-2 px-1">
                <div className="font-mono text-sm font-bold text-cyan-300 tabular-nums">
                  {liveTotals.partialCount}
                </div>
                <div className="text-[10px] text-slate-400">Parciais</div>
              </div>
              <div className="fd-surface-inset rounded-md py-2 px-1">
                <div className="font-mono text-sm font-bold text-rose-400 tabular-nums">
                  {liveTotals.failedCount}
                </div>
                <div className="text-[10px] text-slate-400">Não concl.</div>
              </div>
              <div className="fd-surface-inset rounded-md py-2 px-1">
                <div className="font-mono text-sm font-bold text-amber-300 tabular-nums">
                  {liveTotals.inconclusiveCount}
                </div>
                <div className="text-[10px] text-slate-400">Inconclus.</div>
              </div>
              <div className="fd-surface-inset rounded-md py-2 px-1">
                <div className="font-mono text-sm font-bold text-slate-400 tabular-nums">
                  {liveTotals.notVisibleCount ?? (result.notVisibleMissions?.length || 0)}
                </div>
                <div className="text-[10px] text-slate-500">Não visíveis</div>
              </div>
            </div>
          )}

          {!result ? (
            <div className="py-12 text-center space-y-2">
              <p className="text-sm font-medium text-slate-300">
                Nenhuma análise executada ainda
              </p>
              <p className="text-xs text-slate-500 max-w-xs mx-auto">
                Envie um vídeo ou foto à esquerda e clique em Analisar. As ações vistas no tapete e a pontuação detalhada aparecerão aqui.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {/* What the AI Observed (robotActionsObserved + matZonesAudit) */}
              {(result.robotActionsObserved?.length || result.matZonesAudit || result.summary) && (
                <div className="fd-surface-inset rounded-lg p-3.5 space-y-2 text-xs">
                  <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                    <Eye className="w-3.5 h-3.5 text-cyan-400" />
                    <span>O que a IA observou na mídia</span>
                  </div>
                  {result.robotActionsObserved && result.robotActionsObserved.length > 0 && (
                    <ol className="list-decimal list-inside space-y-1 text-slate-300">
                      {result.robotActionsObserved.map((act, idx) => (
                        <li key={idx} className="leading-relaxed">
                          {act}
                        </li>
                      ))}
                    </ol>
                  )}
                  {result.matZonesAudit && (
                    <p className="text-[11px] text-slate-400 pt-1 border-t border-slate-800/80">
                      <strong className="text-slate-300">Varredura do tapete:</strong> {result.matZonesAudit}
                    </p>
                  )}
                  {(!result.robotActionsObserved?.length && result.summary) && (
                    <p className="text-slate-300 leading-relaxed">{result.summary}</p>
                  )}
                </div>
              )}

              {/* Verification Required Notice */}
              {verificationPendingCount > 0 && (
                <div className="fd-surface-inset rounded-lg p-3 border-amber-500/40 text-xs text-amber-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>
                    {verificationPendingCount} missão(ões) marcada(s) para conferência visual abaixo.
                  </span>
                </div>
              )}

              {/* Detected Missions Hairline List */}
              {editableMissions.length === 0 ? (
                <div className="py-5 px-4 fd-surface-inset rounded-lg text-xs text-slate-400 text-center space-y-3">
                  <div className="space-y-1">
                    <p className="font-medium text-slate-200">
                      Nenhuma missão pontuada visível detectada neste enquadramento.
                    </p>
                    <p>
                      A IA não inventa missões fora da câmera. Se quiser, tente outro modelo ou inclua manualmente abaixo.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      disabled={isAnalyzing}
                      onClick={() => {
                        if (mediaFile) clearVideoAnalysisCheckpoint(mediaFile);
                        void runAnalysis(true, true);
                      }}
                      className="px-3.5 py-1.5 rounded-md bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 font-semibold text-xs"
                    >
                      Reanalisar com Outro Modelo
                    </button>
                    {normalizedMode === 'execution' && (
                      <button
                        type="button"
                        disabled={isAnalyzing}
                        onClick={() => setCaptureMode('full_round')}
                        className="px-3 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-medium"
                      >
                        Trocar para Round Completo
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="divide-y divide-slate-800/80 border-y border-slate-800/80">
                  {editableMissions.map((item) => {
                    const meta = BIOGLOW_OFFICIAL_MISSIONS.find(
                      (m) => m.code === item.missionCode
                    );
                    const maxS = item.maxScore || meta?.maxScore || 30;
                    const statusText =
                      item.status === 'completed'
                        ? 'Concluída'
                        : item.status === 'partial'
                        ? 'Parcialmente concluída'
                        : item.status === 'inconclusive'
                        ? 'Inconclusiva'
                        : item.status === 'not_visible'
                        ? 'Não visível'
                        : 'Não concluída';
                    const statusColor =
                      item.status === 'completed'
                        ? 'text-emerald-400'
                        : item.status === 'partial'
                        ? 'text-cyan-300'
                        : item.status === 'inconclusive'
                        ? 'text-amber-300'
                        : item.status === 'not_visible'
                        ? 'text-slate-500'
                        : 'text-rose-400';
                    const criteriaText = Array.isArray(item.criteriaApplied)
                      ? item.criteriaApplied.join(' + ')
                      : item.criteriaApplied || item.scoreJustification;
                    const visibilityLabel =
                      item.visibility === 'partially_visible'
                        ? 'Parcialmente visível'
                        : item.visibility === 'not_visible'
                        ? 'Fora de quadro'
                        : 'Visível';

                    return (
                      <div key={item.missionCode} className="py-3 space-y-2">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-start gap-2.5 min-w-0 flex-1">
                            {item.evidenceSnapshotBase64 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setLightboxImage({
                                    src: item.evidenceSnapshotBase64!,
                                    title: `${item.missionCode} · ${meta?.name || 'Prova Visual'}`,
                                  })
                                }
                                className="w-20 h-14 rounded overflow-hidden border border-slate-700/80 hover:border-cyan-400 shrink-0 bg-[#060911] transition-colors"
                                title="Ampliar recorte da evidência visual"
                              >
                                <img
                                  src={item.evidenceSnapshotBase64}
                                  alt={`Prova ${item.missionCode}`}
                                  className="w-full h-full object-cover"
                                />
                              </button>
                            )}
                            <div className="min-w-0 space-y-1 flex-1">
                              <div className="flex items-center gap-1.5 text-xs flex-wrap">
                                <span className="font-mono font-bold text-cyan-300">
                                  {item.missionCode}
                                </span>
                                <span className="font-semibold text-white truncate">
                                  {meta?.name || item.missionCode}
                                </span>
                                <span className={`font-mono text-[10px] font-semibold ${statusColor}`}>
                                  · {statusText}
                                </span>
                                <span className="font-mono text-[10px] text-slate-400">
                                  · {visibilityLabel}
                                  {item.matRegion ? ` (${item.matRegion})` : ''}
                                </span>
                                {item.scoreConflictResolved && (
                                  <span className="font-mono text-[10px] text-emerald-300">
                                    · Regra corrigiu
                                  </span>
                                )}
                                {item.timestampEstimate && (
                                  <span className="font-mono text-[11px] text-slate-400">
                                    · {item.timestampEstimate}
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-slate-300 leading-relaxed">
                                {item.evidenceDescription}
                              </p>
                              {item.gabaritoComparisonNotes && (
                                <p className="text-[11px] text-cyan-200/85 leading-relaxed">
                                  <strong className="text-cyan-300">Gabarito:</strong>{' '}
                                  {item.gabaritoComparisonNotes}
                                </p>
                              )}
                              {criteriaText && (
                                <p className="text-[11px] text-slate-400 leading-relaxed">
                                  <strong className="text-slate-300">Regra aplicada:</strong>{' '}
                                  {criteriaText}
                                </p>
                              )}
                              <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono text-slate-500">
                                {item.referenceUsed && <span>Ref: {item.referenceUsed}</span>}
                                {typeof item.confidence === 'number' && (
                                  <span>· Confiança {item.confidence}%</span>
                                )}
                              </div>
                              {item.improvementSuggestion && (
                                <p className="text-[11px] text-cyan-300/90">
                                  Dica robô: {item.improvementSuggestion}
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => stepMissionScore(item.missionCode, -1)}
                              className="w-6 h-6 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 flex items-center justify-center"
                              aria-label={`Diminuir ${item.missionCode}`}
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <span className="font-mono text-xs font-bold text-white min-w-[3.2rem] text-center tabular-nums">
                              {item.estimatedScore}
                              <span className="text-slate-500 font-normal">/{maxS}</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => stepMissionScore(item.missionCode, 1)}
                              className="w-6 h-6 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 flex items-center justify-center"
                              aria-label={`Aumentar ${item.missionCode}`}
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeMissionRow(item.missionCode)}
                              className="p-1 text-slate-500 hover:text-rose-400"
                              aria-label={`Remover ${item.missionCode}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {item.needsVerification && (
                          <div className="pl-3 border-l-2 border-amber-400/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-200">
                            <span>
                              {item.verificationQuestion || 'Confirmar condição desta missão pelo vídeo.'}
                              {item.ruleReference ? ` (${item.ruleReference})` : ''}
                            </span>
                            <button
                              type="button"
                              onClick={() => confirmVerification(item.missionCode)}
                              className="px-2 py-0.5 rounded bg-amber-400/15 hover:bg-amber-400/25 border border-amber-400/40 text-amber-200 font-semibold shrink-0"
                            >
                              Confirmar
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Dedicated Block for Missions Not Visible in Framing */}
              {result.notVisibleMissions && result.notVisibleMissions.length > 0 && (
                <div className="fd-surface-inset rounded-lg p-3 space-y-2 text-xs border-slate-800">
                  <button
                    type="button"
                    onClick={() => setShowNotVisibleList((v) => !v)}
                    className="w-full flex items-center justify-between text-left text-slate-400 hover:text-slate-200 font-medium"
                  >
                    <span>
                      Não visíveis na mídia — Sem evidência visual suficiente ({result.notVisibleMissions.length})
                    </span>
                    {showNotVisibleList ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                  {showNotVisibleList && (
                    <div className="divide-y divide-slate-800/70 pt-1">
                      {result.notVisibleMissions.map((nv) => {
                        const meta = BIOGLOW_OFFICIAL_MISSIONS.find((m) => m.code === nv.missionCode);
                        return (
                          <div key={nv.missionCode} className="py-1.5 flex items-center justify-between gap-2 text-[11px]">
                            <div className="min-w-0">
                              <span className="font-mono font-bold text-slate-400">{nv.missionCode}</span>{' '}
                              <span className="text-slate-300">{meta?.name || nv.missionCode}</span>
                              <p className="text-[10px] text-slate-500 truncate">
                                {nv.scoreJustification || 'NÃO VISÍVEL — SEM EVIDÊNCIA VISUAL SUFICIENTE'}
                              </p>
                            </div>
                            <span className="font-mono text-[10px] text-slate-500 shrink-0">0 pts</span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Doubts & Robot Improvement Suggestions */}
              {((result.doubtsList && result.doubtsList.length > 0) ||
                (result.improvementSuggestions && result.improvementSuggestions.length > 0)) && (
                <div className="fd-surface-inset rounded-lg p-3.5 space-y-2.5 text-xs">
                  {result.doubtsList && result.doubtsList.length > 0 && (
                    <div className="space-y-1">
                      <div className="font-semibold text-amber-300">
                        Dúvidas e pontos inconclusivos
                      </div>
                      <ul className="list-disc list-inside space-y-0.5 text-slate-300">
                        {result.doubtsList.map((d, idx) => (
                          <li key={idx}>{d}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {result.improvementSuggestions && result.improvementSuggestions.length > 0 && (
                    <div className="space-y-1 pt-1 border-t border-slate-800/80">
                      <div className="font-semibold text-cyan-300">
                        Sugestões de melhoria no robô e estratégia
                      </div>
                      <ul className="list-disc list-inside space-y-0.5 text-slate-300">
                        {result.improvementSuggestions.map((s, idx) => (
                          <li key={idx}>{s}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {/* Add Missing Mission */}
              {unaddedMissions.length > 0 && (
                <div className="flex items-center gap-2">
                  <select
                    value={addMissionCode}
                    onChange={(e) => {
                      const code = e.target.value;
                      setAddMissionCode(code);
                      const found = BIOGLOW_OFFICIAL_MISSIONS.find((m) => m.code === code);
                      setAddMissionScore(found?.maxScore || 20);
                    }}
                    className="flex-1 bg-[#090d16] border border-slate-700/80 rounded-md px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-400"
                  >
                    <option value="">+ Adicionar missão manual...</option>
                    {unaddedMissions.map((m) => (
                      <option key={m.code} value={m.code}>
                        {m.code} · {m.name} (máx {m.maxScore})
                      </option>
                    ))}
                  </select>
                  {addMissionCode && (
                    <>
                      <select
                        value={addMissionScore}
                        onChange={(e) => setAddMissionScore(Number(e.target.value))}
                        className="w-20 bg-[#090d16] border border-slate-700/80 rounded-md px-2 py-1.5 text-xs font-mono text-white"
                      >
                        {(
                          BIOGLOW_OFFICIAL_MISSIONS.find((m) => m.code === addMissionCode)
                            ?.validScores || [0, 20]
                        ).map((v) => (
                          <option key={v} value={v}>
                            {v} pts
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={handleAddMission}
                        className="px-3 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-white"
                      >
                        Incluir
                      </button>
                    </>
                  )}
                </div>
              )}

              {/* Metadata & Save Round Footer */}
              <div className="pt-2 border-t border-slate-800/80 space-y-3">
                <div className="grid grid-cols-3 gap-2">
                  <label className="block space-y-1">
                    <span className="text-[10px] font-mono uppercase text-slate-400">Piloto</span>
                    <input
                      type="text"
                      value={operatorName}
                      onChange={(e) => setOperatorName(e.target.value)}
                      className="w-full bg-[#090d16] border border-slate-700/80 rounded-md px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-400"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[10px] font-mono uppercase text-slate-400">Saída / Nota</span>
                    <input
                      type="text"
                      value={strategyName}
                      onChange={(e) => setStrategyName(e.target.value)}
                      className="w-full bg-[#090d16] border border-slate-700/80 rounded-md px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-400"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[10px] font-mono uppercase text-slate-400">Tempo (s)</span>
                    <input
                      type="number"
                      min={0}
                      max={600}
                      value={editableTime}
                      onChange={(e) => setEditableTime(Number(e.target.value) || 0)}
                      className="w-full bg-[#090d16] border border-slate-700/80 rounded-md px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-cyan-400"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSaveRound}
                    className="flex-1 py-2.5 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs inline-flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>Salvar Round no Histórico</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowTrainingDrawer((v) => !v)}
                    className="py-2.5 px-3 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5"
                  >
                    <GraduationCap className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Corrigir / Treinar IA</span>
                  </button>
                </div>

                {/* AI Training Drawer */}
                {showTrainingDrawer && (
                  <div className="fd-surface-inset rounded-lg p-3.5 space-y-3 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-white">
                        Ensinar correção à IA ({trainingExamples.length} regras salvas)
                      </span>
                      {trainingSaved && (
                        <span className="text-emerald-400 inline-flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Salvo
                        </span>
                      )}
                    </div>
                    <textarea
                      rows={2}
                      value={trainingNote}
                      onChange={(e) => setTrainingNote(e.target.value)}
                      placeholder="Ex: Na câmera de lado, a trepadeira da M08 encostando no tapete verde vale 30 pts..."
                      className="w-full bg-[#090d16] border border-slate-700 rounded-md p-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <label className="inline-flex items-center gap-1.5 text-slate-400 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={attachSnapshot}
                          onChange={(e) => setAttachSnapshot(e.target.checked)}
                          className="accent-cyan-400"
                        />
                        <span>Anexar imagem atual como exemplo visual</span>
                      </label>
                      <button
                        type="button"
                        disabled={isSubmittingTraining}
                        onClick={handleSubmitTraining}
                        className="px-3.5 py-1.5 rounded-md bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 font-semibold"
                      >
                        {isSubmittingTraining ? 'Salvando...' : 'Salvar Treino'}
                      </button>
                    </div>
                    {trainingExamples.length > 0 && (
                      <div className="pt-2 border-t border-slate-800 space-y-1.5 max-h-36 overflow-y-auto">
                        {trainingExamples.slice(0, 6).map((ex) => (
                          <div
                            key={ex.id}
                            className="flex items-center justify-between gap-2 text-[11px] text-slate-400"
                          >
                            <span className="truncate">
                              <strong className="font-mono text-cyan-300">{ex.missionCode}</strong> ·{' '}
                              {ex.expectedSummary}
                            </span>
                            <button
                              type="button"
                              onClick={() => void onDeleteTrainingExample(ex.id)}
                              className="text-slate-500 hover:text-rose-400 shrink-0"
                              aria-label="Excluir regra"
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
            </div>
          )}
        </div>
      </div>

      {/* Cropped Visual Evidence Lightbox */}
      {lightboxImage && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxImage(null)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="fd-surface rounded-xl max-w-2xl w-full overflow-hidden border border-slate-700"
          >
            <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between text-xs">
              <span className="font-mono font-semibold text-cyan-300">{lightboxImage.title}</span>
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                className="text-slate-400 hover:text-white"
                aria-label="Fechar ampliação"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="bg-[#060911] p-2 flex items-center justify-center">
              <img
                src={lightboxImage.src}
                alt={lightboxImage.title}
                className="max-h-[75vh] w-auto object-contain rounded"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
