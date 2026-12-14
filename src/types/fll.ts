export type MissionStatus =
  | 'not_attempted'
  | 'failed'
  | 'partial'
  | 'completed'
  | 'inconclusive'
  | 'not_visible';

export type MissionVisibility = 'visible' | 'partially_visible' | 'not_visible';

export type GabaritoComparisonStatus =
  | 'matched_complete'
  | 'matched_partial'
  | 'matched_incomplete'
  | 'uncertain'
  | 'no_reference';

export interface ScoringCriterion {
  id: string;
  description: string;
  points: number;
}

export interface Mission {
  id: string;
  code: string; // e.g. "M01"
  name: string;
  description: string;
  visualGuide?: string;
  validScores?: number[];
  maxScore: number;
  partialScore?: number;
  criteria: ScoringCriterion[];
  zone?: string; // e.g. "Lado Esquerdo", "Centro", "Área de Lançamento"
  recommendedAttachment?: string; // e.g. "Garra Frontal", "Empurrador"
  estimatedDurationSeconds?: number;
  riskLevel?: 'Baixo' | 'Médio' | 'Alto';
}

export interface AiTrainingExample {
  id: string;
  createdAt: string;
  missionCode: string;
  mistakeType: 'false_positive' | 'wrong_score' | 'missed_mission' | 'confused_mission' | 'other';
  aiPredictedSummary: string;
  expectedSummary: string;
  userExplanation: string;
  snapshotBase64?: string;
}

export interface MissionResult {
  missionId: string;
  missionCode: string;
  status: MissionStatus;
  score: number;
  attempts: number;
  timeSpentSeconds: number;
  notes?: string;
  selectedCriteriaIds?: string[];
}

export interface Round {
  id: string;
  roundNumber: number;
  date: string; // ISO string
  operator: string;
  strategy: string;
  totalTimeSeconds: number; // typically up to 150s (2m30s)
  totalScore: number;
  notes?: string;
  missionResults: MissionResult[];
  penaltyCount?: number;
  penaltyPoints?: number;
  createdAt: number;
  verifiedByAi?: boolean;
}

export interface RobotSettings {
  robotName: string;
  driveBase: string;
  largeMotors: string;
  mediumMotors: string;
  sensors: string;
  clawsAndAttachments: string[];
  operators: string[];
  strategies: string[];
  targetScore: number;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  googleSheetsWebhook?: string;
}

export type DockLocation = 'auto' | 'mina' | 'cidade' | 'fazenda';

export interface MatDockConfig {
  m13: DockLocation;
  m14: DockLocation;
  m15: DockLocation;
}

export interface RulebookMissionRule {
  code: string;
  name: string;
  zone: string;
  initialState: string;
  scoringRules: string;
  commonTraps: string;
  hasEquipmentConstraint: boolean;
  interchangeableDock?: boolean;
  validScores?: number[];
  zeroPointConditions?: string;
  simultaneousConditions?: string;
  visualDifferentiation?: string;
}

export interface RulebookKnowledge {
  source: 'built_in' | 'built_in_plus_pdf';
  pdfFileName?: string;
  updatedAt: string;
  generalRules: string[];
  interchangeableDockRules: string[];
  missions: Record<string, RulebookMissionRule>;
  pdfSummaryNotes?: string;
}

export interface AiMissionEvidence {
  missionId?: string;
  missionCode: string;
  status: MissionStatus;
  visibility?: MissionVisibility;
  matRegion?: string;
  boundingBox?: [number, number, number, number];
  evidenceSnapshotBase64?: string;
  estimatedScore: number;
  maxScore?: number;
  confidence: number; // 0 to 100
  evidenceDescription: string;
  conditionsMet?: string[];
  conditionsNotMet?: string[];
  uncertainties?: string[];
  criteriaApplied?: string[];
  scoreJustification?: string;
  referenceUsed?: string;
  gabaritoComparisonNotes?: string;
  gabaritoComparisonStatus?: GabaritoComparisonStatus;
  improvementSuggestion?: string;
  scoreConflictResolved?: boolean;
  timestampEstimate?: string;
  mechanismObservations?: string;
  needsVerification?: boolean;
  verificationQuestion?: string;
  ruleReference?: string;
}

export interface ReferencePhotoItem {
  name: string;
  url: string;
  base64?: string;
  points?: number;
  tierLabel?: string;
}

export interface FolderMissionReference {
  missionCode: string;
  completaFiles: ReferencePhotoItem[];
  parcialFiles: ReferencePhotoItem[];
  incompletaFiles: ReferencePhotoItem[];
  pointTiers?: Record<
    string,
    {
      label: string;
      points: number;
      files: ReferencePhotoItem[];
    }
  >;
}

export interface AnalysisReportTotals {
  totalScore: number;
  completedCount: number;
  partialCount: number;
  failedCount: number;
  inconclusiveCount: number;
  notVisibleCount: number;
  conflictsResolvedCount: number;
}

export interface AiAnalysisResult {
  id: string;
  analyzedAt: string;
  imagePreviewUrl?: string;
  robotActionsObserved?: string[];
  matZonesAudit?: string;
  summary: string;
  overallConfidence: number;
  trajectoryNotes: string;
  mechanismNotes: string;
  estimatedTotalScore: number;
  missionsDetected: AiMissionEvidence[];
  notVisibleMissions?: AiMissionEvidence[];
  reportTotals?: AnalysisReportTotals;
  doubtsList?: string[];
  improvementSuggestions?: string[];
  rawFeedback?: string;
}

export interface StrategyRouteNode {
  missionId: string;
  order: number;
  estimatedTimeSeconds: number;
  expectedScore: number;
  attachmentNeeded?: string;
  risk: 'Baixo' | 'Médio' | 'Alto';
}

export interface DriveReferenceFile {
  id: string;
  name: string;
  mimeType: string;
  thumbnailLink?: string;
  webViewLink?: string;
  missionCode?: string; // e.g. M01
  state?: 'completed' | 'partial' | 'failed'; // ground truth state
  notes?: string;
  base64Data?: string;
}

export interface DriveFolderConfig {
  folderId: string;
  folderName: string;
  folderUrl?: string;
  lastSynced?: string;
}

export interface StrategyPlan {
  id: string;
  name: string;
  description: string;
  targetTimeSeconds: number;
  runs: {
    runNumber: number;
    name: string; // e.g. "Saída 1 - Missões 01 e 02"
    attachmentUsed: string;
    missionIds: string[];
    estimatedRunTimeSeconds: number;
    notes: string;
  }[];
}
