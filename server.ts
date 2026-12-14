import express, { Request, Response, NextFunction } from 'express';
import { GoogleGenAI, Type, MediaResolution, ThinkingLevel } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import multer from 'multer';
import { execFile } from 'child_process';
import { promisify } from 'util';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import 'dotenv/config';
import { parseFolderRelativePath } from './src/utils/folderParser.ts';
import { BIOGLOW_OFFICIAL_MISSIONS } from './src/data/bioglowMissions.ts';
import { DEFAULT_BIOGLOW_RULEBOOK } from './src/data/bioglowRulebook.ts';
import type { RulebookKnowledge } from './src/types/fll.ts';
import { TEAM_DRIVE_GABARITO_URL } from './src/data/teamConfig.ts';
import {
  computeVideoSegments,
  extractRawMissionsArray,
  normalizeConfidencePercent,
  normalizeMissionCode,
  parseScoreNumber,
  type CaptureAnalysisMode,
} from './src/utils/aiFailoverPlan.ts';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

// Persistent storage directory for rounds history, AI training, and cached gabarito
const dataDir = path.join(__dirname, 'data');
const trainingFilePath = path.join(dataDir, 'ai-training-feedback.json');
const roundsFilePath = path.join(dataDir, 'rounds-history.json');
const gabaritoFilePath = path.join(dataDir, 'gabarito-references.json');
const rulebookFilePath = path.join(dataDir, 'rulebook-knowledge.json');
fs.mkdirSync(dataDir, { recursive: true });

interface StoredTrainingExample {
  id: string;
  createdAt: string;
  missionCode: string;
  mistakeType: 'false_positive' | 'wrong_score' | 'missed_mission' | 'confused_mission' | 'other';
  aiPredictedSummary: string;
  expectedSummary: string;
  userExplanation: string;
  snapshotBase64?: string;
}

interface StoredRound {
  id: string;
  roundNumber: number;
  date: string;
  operator: string;
  strategy: string;
  totalTimeSeconds: number;
  totalScore: number;
  notes?: string;
  missionResults: any[];
  createdAt: number;
  verifiedByAi?: boolean;
}

interface AnalysisJobState {
  jobId: string;
  stage: 'queued' | 'optimizing' | 'uploading_gemini' | 'analyzing_ai' | 'done' | 'error' | 'cancelled';
  progress: number;
  message: string;
  analysis?: any;
  error?: string;
  createdAt: number;
  updatedAt?: number;
}

interface PendingUploadSession {
  uploadId: string;
  filePath: string;
  fileName: string;
  mimeType: string;
  totalBytesReceived: number;
  createdAt: number;
}

interface PreparedVideoSegment {
  index: number;
  startSec: number;
  endSec: number;
  mp4Path: string;
  mp4SizeBytes: number;
  keyframes: Array<{ timestampSec: number; base64Data: string }>;
}

interface PreparedVideoSession {
  sessionId: string;
  sessionDir: string;
  durationSec: number;
  width: number;
  height: number;
  codecName: string;
  segments: PreparedVideoSegment[];
  createdAt: number;
}

const analysisJobs = new Map<string, AnalysisJobState>();
const pendingUploads = new Map<string, PendingUploadSession>();
const preparedVideoSessions = new Map<string, PreparedVideoSession>();

// Cleanup finished jobs (>15m), abandoned chunked uploads (>30m), and prepared video sessions (>25m)
setInterval(() => {
  const jobCutoff = Date.now() - 15 * 60 * 1000;
  for (const [id, job] of analysisJobs.entries()) {
    if (job.createdAt < jobCutoff) {
      analysisJobs.delete(id);
    }
  }
  const uploadCutoff = Date.now() - 30 * 60 * 1000;
  for (const [uid, sess] of pendingUploads.entries()) {
    if (sess.createdAt < uploadCutoff) {
      pendingUploads.delete(uid);
      fs.promises.unlink(sess.filePath).catch(() => {});
    }
  }
  const prepCutoff = Date.now() - 25 * 60 * 1000;
  for (const [sid, vsess] of preparedVideoSessions.entries()) {
    if (vsess.createdAt < prepCutoff) {
      preparedVideoSessions.delete(sid);
      fs.promises.rm(vsess.sessionDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}, 60 * 1000).unref();

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const tmpPath = `${filePath}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

function readTrainingExamples(): StoredTrainingExample[] {
  try {
    if (!fs.existsSync(trainingFilePath)) return [];
    const raw = fs.readFileSync(trainingFilePath, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function normalizeTrainingItem(item: any, idx = 0): StoredTrainingExample | null {
  if (!item || (!item.expectedSummary && !item.userExplanation)) return null;
  return {
    id: String(item.id || `train_${Date.now()}_${idx}`),
    createdAt: String(item.createdAt || new Date().toISOString()),
    missionCode: String(item.missionCode || 'GERAL').toUpperCase(),
    mistakeType: item.mistakeType || 'other',
    aiPredictedSummary: String(item.aiPredictedSummary || '').slice(0, 500),
    expectedSummary: String(item.expectedSummary || '').slice(0, 500),
    userExplanation: String(item.userExplanation || '').slice(0, 1000),
    snapshotBase64:
      typeof item.snapshotBase64 === 'string' && item.snapshotBase64.length < 360_000
        ? item.snapshotBase64
        : undefined,
  };
}

function mergeAndWriteTrainingExamples(
  incomingRaw: any[],
  deletedIdsRaw: string[] = []
): StoredTrainingExample[] {
  const deletedSet = new Set(deletedIdsRaw.map(String));
  const existing = readTrainingExamples().filter((e) => !deletedSet.has(e.id));

  const byId = new Map<string, StoredTrainingExample>();
  for (const item of existing) {
    byId.set(item.id, item);
  }

  incomingRaw.forEach((raw, idx) => {
    const norm = normalizeTrainingItem(raw, idx);
    if (!norm || deletedSet.has(norm.id)) return;
    const prev = byId.get(norm.id);
    byId.set(norm.id, {
      ...norm,
      snapshotBase64: norm.snapshotBase64 || prev?.snapshotBase64,
    });
  });

  // Sort newest first, keep up to 500 text rules (never silently drop recent/valid team rules)
  const sorted = Array.from(byId.values())
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 500);

  let snapshotsKept = 0;
  const prunedSnapshots = sorted.map((item) => {
    if (item.snapshotBase64) {
      if (snapshotsKept < 20) {
        snapshotsKept++;
        return item;
      }
      return { ...item, snapshotBase64: undefined };
    }
    return item;
  });

  writeJsonAtomic(trainingFilePath, prunedSnapshots);
  return prunedSnapshots;
}

function readStoredRounds(): StoredRound[] {
  try {
    if (!fs.existsSync(roundsFilePath)) return [];
    const raw = fs.readFileSync(roundsFilePath, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function mergeAndWriteRounds(incomingRaw: any[], deletedIdsRaw: string[] = []): StoredRound[] {
  const deletedSet = new Set(deletedIdsRaw.map(String));
  const existing = readStoredRounds().filter((r) => !deletedSet.has(r.id));

  const byId = new Map<string, StoredRound>();
  for (const r of existing) {
    byId.set(r.id, r);
  }

  for (const raw of incomingRaw) {
    if (!raw || !raw.id || deletedSet.has(String(raw.id))) continue;
    const id = String(raw.id);
    const prev = byId.get(id);
    const createdAtNum = Number(raw.createdAt) || prev?.createdAt || Date.now();
    byId.set(id, {
      id,
      roundNumber: Number(raw.roundNumber) || prev?.roundNumber || 0,
      date: String(raw.date || prev?.date || new Date(createdAtNum).toISOString().slice(0, 16)),
      operator: String(raw.operator || prev?.operator || 'Piloto FrancoDroid').slice(0, 100),
      strategy: String(raw.strategy || prev?.strategy || 'Análise IA').slice(0, 160),
      totalTimeSeconds: Math.max(0, Math.min(600, Number(raw.totalTimeSeconds) || 0)),
      totalScore: Math.max(0, Math.min(1000, Number(raw.totalScore) || 0)),
      notes: String(raw.notes ?? prev?.notes ?? '').slice(0, 2500),
      missionResults: Array.isArray(raw.missionResults) ? raw.missionResults.slice(0, 20) : [],
      createdAt: createdAtNum,
      verifiedByAi: raw.verifiedByAi !== undefined ? Boolean(raw.verifiedByAi) : prev?.verifiedByAi,
    });
  }

  const merged = Array.from(byId.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  writeJsonAtomic(roundsFilePath, merged);
  return merged;
}

// Temp disk storage for uploaded videos/photos (supports up to 105 MB)
const uploadDir = path.join(os.tmpdir(), 'francodroid-uploads');
fs.mkdirSync(uploadDir, { recursive: true });

const upload = multer({
  dest: uploadDir,
  limits: {
    fileSize: 105 * 1024 * 1024,
    fieldSize: 25 * 1024 * 1024,
  },
});

app.use(express.json({ limit: '30mb' }));
app.use(express.urlencoded({ extended: true, limit: '30mb' }));

// Health check endpoint
app.get('/api/health', (_req: Request, res: Response) => {
  const trainingCount = readTrainingExamples().length;
  res.json({
    status: 'ok',
    team: 'FrancoDroid FLL Analytics',
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    maxUploadMb: 100,
    trainingExamplesCount: trainingCount,
  });
});

// App configuration and public URL endpoint
app.get('/api/config', (_req: Request, res: Response) => {
  res.json({
    appUrl: process.env.APP_URL || '',
  });
});

// ==================== PERSISTENT ROUNDS HISTORY ENDPOINTS ====================

app.get('/api/rounds', (_req: Request, res: Response) => {
  const rounds = readStoredRounds();
  res.json({
    count: rounds.length,
    rounds,
  });
});

app.post('/api/rounds', (req: Request, res: Response): void => {
  try {
    const incoming = Array.isArray(req.body?.rounds) ? req.body.rounds : [];
    const deletedIds = Array.isArray(req.body?.deletedIds) ? req.body.deletedIds : [];
    const merged = mergeAndWriteRounds(incoming, deletedIds);
    res.json({
      success: true,
      count: merged.length,
      rounds: merged,
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Erro ao sincronizar histórico de rounds.' });
  }
});

app.delete('/api/rounds/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  const updated = readStoredRounds().filter((r) => r.id !== id);
  writeJsonAtomic(roundsFilePath, updated);
  res.json({ success: true, count: updated.length, rounds: updated });
});

// ==================== REAL AI TRAINING MEMORY ENDPOINTS ====================

app.get('/api/ai/training', (_req: Request, res: Response) => {
  const examples = readTrainingExamples();
  res.json({
    count: examples.length,
    examples,
  });
});

app.post('/api/ai/training', (req: Request, res: Response): void => {
  try {
    const incoming = Array.isArray(req.body?.examples) ? req.body.examples : [];
    const deletedIds = Array.isArray(req.body?.deletedIds) ? req.body.deletedIds : [];
    const syncOnly = Boolean(req.body?.syncOnly);

    if (incoming.length === 0 && !syncOnly && deletedIds.length === 0) {
      res.status(400).json({ error: 'Nenhuma correção enviada para treinamento.' });
      return;
    }

    const merged = mergeAndWriteTrainingExamples(incoming, deletedIds);
    res.json({
      success: true,
      savedCount: incoming.length,
      totalCount: merged.length,
      examples: merged,
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Erro ao salvar treinamento da IA.' });
  }
});

app.delete('/api/ai/training/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  const existing = readTrainingExamples();
  const updated = existing.filter((e) => e.id !== id);
  writeJsonAtomic(trainingFilePath, updated);
  res.json({ success: true, totalCount: updated.length, examples: updated });
});

// ==================== FLL BIOGLOW RULEBOOK KNOWLEDGE & PDF TRAINING ====================

function cloneDefaultRulebook(): RulebookKnowledge {
  return JSON.parse(JSON.stringify(DEFAULT_BIOGLOW_RULEBOOK));
}

function readRulebookKnowledge(): RulebookKnowledge {
  const base = cloneDefaultRulebook();
  try {
    if (!fs.existsSync(rulebookFilePath)) return base;
    const raw = fs.readFileSync(rulebookFilePath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return base;
    // Always serve fresh in-code DEFAULT_BIOGLOW_RULEBOOK unless user explicitly uploaded an official PDF
    if (parsed.source !== 'built_in_plus_pdf') return base;
    const mergedMissions = { ...base.missions };
    if (parsed.missions && typeof parsed.missions === 'object') {
      for (const code of Object.keys(parsed.missions)) {
        const up = code.trim().toUpperCase();
        if (mergedMissions[up] && parsed.missions[code]) {
          mergedMissions[up] = { ...mergedMissions[up], ...parsed.missions[code], code: up };
        }
      }
    }
    return {
      source: parsed.source === 'built_in_plus_pdf' ? 'built_in_plus_pdf' : 'built_in',
      pdfFileName: typeof parsed.pdfFileName === 'string' ? parsed.pdfFileName : undefined,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : base.updatedAt,
      generalRules:
        Array.isArray(parsed.generalRules) && parsed.generalRules.length > 0
          ? parsed.generalRules.map(String).slice(0, 20)
          : base.generalRules,
      interchangeableDockRules:
        Array.isArray(parsed.interchangeableDockRules) && parsed.interchangeableDockRules.length > 0
          ? parsed.interchangeableDockRules.map(String).slice(0, 10)
          : base.interchangeableDockRules,
      missions: mergedMissions,
      pdfSummaryNotes: typeof parsed.pdfSummaryNotes === 'string' ? parsed.pdfSummaryNotes : undefined,
    };
  } catch {
    return base;
  }
}

app.get('/api/rulebook', (_req: Request, res: Response) => {
  res.json({ knowledge: readRulebookKnowledge() });
});

app.post('/api/rulebook/reset', (_req: Request, res: Response) => {
  const fresh = cloneDefaultRulebook();
  writeJsonAtomic(rulebookFilePath, fresh);
  res.json({ success: true, knowledge: fresh });
});

app.post('/api/rulebook/pdf', upload.single('file'), async (req: Request, res: Response): Promise<void> => {
  const uploadedFile = (req as any).file as Express.Multer.File | undefined;
  try {
    if (!uploadedFile) {
      res.status(400).json({ error: 'Envie um arquivo PDF oficial do Livro de Regras.' });
      return;
    }

    const cleanName = path.basename(String(uploadedFile.originalname || 'livro-regras.pdf')).slice(0, 120);
    const mime = String(uploadedFile.mimetype || '').toLowerCase();
    if (!cleanName.toLowerCase().endsWith('.pdf') && !mime.includes('pdf')) {
      res.status(400).json({ error: 'Formato inválido. Apenas arquivos PDF (.pdf) são aceitos.' });
      return;
    }

    if (uploadedFile.size <= 0 || uploadedFile.size > 20 * 1024 * 1024) {
      res.status(400).json({ error: 'O PDF deve ter entre 1 KB e 20 MB.' });
      return;
    }

    const fileBuffer = await fs.promises.readFile(uploadedFile.path);
    const headerSlice = fileBuffer.subarray(0, 1024).toString('latin1');
    if (!headerSlice.includes('%PDF-')) {
      res.status(400).json({ error: 'O arquivo enviado não possui assinatura válida de PDF.' });
      return;
    }

    const resolvedKey = resolveGeminiKeyFromRequest(true, req.body?.apiKey);
    if (!resolvedKey) {
      res.status(503).json({ error: 'Nenhuma chave Gemini configurada para ler o PDF oficial.' });
      return;
    }

    const aiClient = createServerGeminiClient(resolvedKey);
    const pdfBase64 = fileBuffer.toString('base64');
    const candidateModels = ['gemini-4-hydrogen', 'gemini-3.5-flash', 'gemini-3.1-flash-lite'];

    const extractionPrompt = `Você é o Árbitro Chefe oficial da FIRST LEGO League Challenge (Temporada BIOGLOW).
Leia INTEGRALMENTE este PDF oficial do Livro de Regras do Robot Game / Updates e extraia em português um manual técnico rigoroso para treinar uma IA de visão computacional a pontuar rounds com ZERO ERROS.

Foque especialmente em:
1. Regras gerais do tapete, estado inicial dos modelos, início/home, restrições de equipamento ("No Equipment"), critério exato de "tocando o tapete" vs "dentro/contido", M10 e Benefício da Dúvida.
2. Regras completas das Bases Intercambiáveis (M13, M14, M15) e o critério exato do Bônus Ambiental da M15 para Mina, Cidade e Fazenda.
3. Para cada missão (M01 a M15) presente no documento: estado inicial exato, condições exatas de pontuação, valores válidos, pegadinhas comuns e se possui restrição de equipamento.`;

    let extractedRaw: any = null;
    let usedModel = '';
    let lastErr: any = null;

    for (const modelName of candidateModels) {
      try {
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`Tempo limite ao ler PDF com ${modelName}`)), 45000)
        );
        const resp: any = await Promise.race([
          aiClient.models.generateContent({
            model: modelName,
            contents: {
              parts: [
                { inlineData: { mimeType: 'application/pdf', data: pdfBase64 } },
                { text: extractionPrompt },
              ],
            },
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  generalRules: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  interchangeableDockRules: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  pdfSummaryNotes: { type: Type.STRING },
                  missionUpdates: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        code: { type: Type.STRING },
                        initialState: { type: Type.STRING },
                        scoringRules: { type: Type.STRING },
                        commonTraps: { type: Type.STRING },
                        hasEquipmentConstraint: { type: Type.BOOLEAN },
                      },
                      required: ['code', 'initialState', 'scoringRules', 'commonTraps'],
                    },
                  },
                },
                required: ['generalRules', 'missionUpdates'],
              },
            },
          }),
          timeoutPromise,
        ]);

        const txt = String(resp?.text || '').trim();
        if (!txt) throw new Error(`Modelo ${modelName} retornou resposta vazia ao ler PDF.`);
        extractedRaw = extractJsonObjectSafe(txt);
        usedModel = modelName;
        break;
      } catch (err: any) {
        lastErr = err;
      }
    }

    if (!extractedRaw) {
      throw lastErr || new Error('Não foi possível extrair as regras deste PDF no momento.');
    }

    const knowledge = cloneDefaultRulebook();
    knowledge.source = 'built_in_plus_pdf';
    knowledge.pdfFileName = cleanName;
    knowledge.updatedAt = new Date().toISOString();

    if (Array.isArray(extractedRaw.generalRules) && extractedRaw.generalRules.length > 0) {
      const pdfGeneral = extractedRaw.generalRules
        .map((s: any) => String(s || '').trim())
        .filter(Boolean)
        .slice(0, 12);
      if (pdfGeneral.length > 0) {
        knowledge.generalRules = Array.from(new Set([...pdfGeneral, ...knowledge.generalRules])).slice(0, 16);
      }
    }

    if (Array.isArray(extractedRaw.interchangeableDockRules) && extractedRaw.interchangeableDockRules.length > 0) {
      const pdfDocks = extractedRaw.interchangeableDockRules
        .map((s: any) => String(s || '').trim())
        .filter(Boolean)
        .slice(0, 6);
      if (pdfDocks.length > 0) {
        knowledge.interchangeableDockRules = Array.from(
          new Set([...pdfDocks, ...knowledge.interchangeableDockRules])
        ).slice(0, 8);
      }
    }

    if (extractedRaw.pdfSummaryNotes) {
      knowledge.pdfSummaryNotes = String(extractedRaw.pdfSummaryNotes).trim().slice(0, 1500);
    }

    let updatedMissionCount = 0;
    const rawMissions = Array.isArray(extractedRaw.missionUpdates) ? extractedRaw.missionUpdates : [];
    for (const item of rawMissions) {
      const codeMatch = String(item?.code || '').toUpperCase().match(/M\d{2}/);
      if (!codeMatch) continue;
      const code = codeMatch[0];
      const baseMission = knowledge.missions[code];
      if (!baseMission) continue;
      knowledge.missions[code] = {
        ...baseMission,
        initialState: String(item.initialState || baseMission.initialState).trim().slice(0, 600),
        scoringRules: String(item.scoringRules || baseMission.scoringRules).trim().slice(0, 900),
        commonTraps: String(item.commonTraps || baseMission.commonTraps).trim().slice(0, 600),
        hasEquipmentConstraint:
          typeof item.hasEquipmentConstraint === 'boolean'
            ? item.hasEquipmentConstraint
            : baseMission.hasEquipmentConstraint,
      };
      updatedMissionCount++;
    }

    writeJsonAtomic(rulebookFilePath, knowledge);
    res.json({
      success: true,
      knowledge,
      extractedMissionCount: updatedMissionCount,
      extractedRulesCount: knowledge.generalRules.length,
      modelUsed: usedModel,
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Falha ao processar o PDF oficial do Livro de Regras.' });
  } finally {
    if (uploadedFile?.path) {
      fs.promises.unlink(uploadedFile.path).catch(() => {});
    }
  }
});

// ==================== PUBLIC GOOGLE DRIVE GABARITO IMPORTER ====================

function extractDriveFolderId(input: string): string {
  const trimmed = String(input || '').trim();
  const folderMatch = trimmed.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (folderMatch?.[1]) return folderMatch[1];
  const idMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (idMatch?.[1]) return idMatch[1];
  if (/^[a-zA-Z0-9_-]{12,}$/.test(trimmed)) return trimmed;
  return '';
}

interface DriveEntryItem {
  id: string;
  name: string;
  isFolder: boolean;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await fn(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

async function listPublicDriveFolderEntries(folderId: string, retries = 1): Promise<DriveEntryItem[]> {
  const url = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}#list`;
  let lastErr: Error | null = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const resp = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FrancoDroidFLL/1.0)' },
        signal: AbortSignal.timeout(15000),
      });
      if (!resp.ok) {
        if ((resp.status === 429 || resp.status >= 500) && attempt < retries) {
          await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
          continue;
        }
        throw new Error(
          resp.status === 403 || resp.status === 404
            ? 'Esta pasta do Google Drive não está pública com link ("Qualquer pessoa com o link").'
            : `Erro ${resp.status} ao acessar pasta do Google Drive.`
        );
      }
      const html = await resp.text();
      if (html.includes('accounts.google.com/ServiceLogin') && !html.includes('flip-entry')) {
        throw new Error(
          'A pasta do Google Drive exige login privado. Altere o compartilhamento para "Qualquer pessoa com o link".'
        );
      }
      const blocks = html.split('class="flip-entry"').slice(1);
      return blocks
        .map((b) => {
          const id = b.match(/id="entry-([^"]+)"/)?.[1]?.trim() || '';
          const rawName = b.match(/class="flip-entry-title">([^<]+)</)?.[1]?.trim() || '';
          const name = rawName
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"');
          const isFolder = b.includes('drive/folders/');
          return { id, name, isFolder };
        })
        .filter((item) => Boolean(item.id && item.name));
    } catch (err: any) {
      lastErr = err instanceof Error ? err : new Error(String(err));
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
        continue;
      }
    }
  }

  throw lastErr || new Error('Tempo esgotado ao ler pasta do Google Drive.');
}

async function fetchDriveThumbnailBase64(fileId: string, retries = 1): Promise<string> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const thumbUrl = `https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=w480`;
      const resp = await fetch(thumbUrl, {
        signal: AbortSignal.timeout(12000),
      });
      if (!resp.ok) {
        if ((resp.status === 429 || resp.status >= 500) && attempt < retries) {
          await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
          continue;
        }
        return '';
      }
      const mime = resp.headers.get('content-type') || 'image/jpeg';
      if (!mime.startsWith('image/')) return '';
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.byteLength < 200 || buf.byteLength > 600_000) return '';
      return `data:${mime};base64,${buf.toString('base64')}`;
    } catch {
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
        continue;
      }
      return '';
    }
  }
  return '';
}

function readStoredGabarito(): Record<string, any> {
  try {
    if (!fs.existsSync(gabaritoFilePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(gabaritoFilePath, 'utf-8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

app.get('/api/gabarito', (_req: Request, res: Response) => {
  const references = readStoredGabarito();
  res.json({
    missionCount: Object.keys(references).length,
    references,
    teamDriveUrl: TEAM_DRIVE_GABARITO_URL,
  });
});

app.post('/api/gabarito', (req: Request, res: Response): void => {
  try {
    const references =
      req.body?.references && typeof req.body.references === 'object' ? req.body.references : {};
    writeJsonAtomic(gabaritoFilePath, references);
    res.json({ success: true, missionCount: Object.keys(references).length });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Erro ao salvar gabarito no servidor.' });
  }
});

app.post('/api/gabarito/import-drive-link', async (req: Request, res: Response): Promise<void> => {
  try {
    const driveUrl = String(req.body?.driveUrl || TEAM_DRIVE_GABARITO_URL).trim();
    const folderId = extractDriveFolderId(driveUrl);
    if (!folderId) {
      res.status(400).json({
        error: 'Link do Google Drive inválido. Cole o link completo da pasta compartilhada.',
      });
      return;
    }

    const rootEntries = await listPublicDriveFolderEntries(folderId);
    const missionFolders = rootEntries.filter((e) => e.isFolder);
    if (missionFolders.length === 0) {
      res.status(400).json({
        error:
          'Nenhuma subpasta de missão (M01..M15) encontrada nesta pasta do Drive ou a pasta não está pública.',
      });
      return;
    }

    const references: Record<string, any> = {};
    const rejectedPaths: string[] = [];
    const warnings: string[] = [];
    let totalPhotosImported = 0;

    // Step 1: Read mission folders with bounded concurrency (avoids Google Drive throttling)
    const missionSubListings = await mapWithConcurrency(missionFolders, 4, async (mf) => {
      try {
        const subs = await listPublicDriveFolderEntries(mf.id);
        return { missionFolder: mf, subs };
      } catch (err: any) {
        warnings.push(`Falha ao ler ${mf.name}: ${err?.message || 'timeout'}`);
        return { missionFolder: mf, subs: [] as DriveEntryItem[] };
      }
    });

    // Step 2: List image files in every subfolder with bounded concurrency
    const tierListingTasks: Array<{
      missionName: string;
      tierName: string;
      tierFolderId: string;
    }> = [];

    for (const { missionFolder, subs } of missionSubListings) {
      for (const sub of subs) {
        if (sub.isFolder) {
          tierListingTasks.push({
            missionName: missionFolder.name,
            tierName: sub.name,
            tierFolderId: sub.id,
          });
        } else if (/\.(jpg|jpeg|png|webp|bmp|heic)$/i.test(sub.name)) {
          rejectedPaths.push(`${missionFolder.name}/${sub.name}`);
        }
      }
    }

    const tierResults = await mapWithConcurrency(tierListingTasks, 5, async (task) => {
      try {
        const files = await listPublicDriveFolderEntries(task.tierFolderId);
        const images = files.filter(
          (f) => !f.isFolder && /\.(jpg|jpeg|png|webp|bmp|heic)$/i.test(f.name)
        );
        return { ...task, images };
      } catch (err: any) {
        warnings.push(`Falha ao ler ${task.missionName}/${task.tierName}: ${err?.message || 'timeout'}`);
        return { ...task, images: [] as DriveEntryItem[] };
      }
    });

    // Step 3: Validate & fetch up to 2 compact JPEG thumbnails per tier with bounded concurrency
    const downloadJobs: Array<{
      missionCode: string;
      state: 'completa' | 'parcial' | 'incompleta';
      points: number;
      tierLabel: string;
      tierKey: string;
      fileName: string;
      fileId: string;
    }> = [];

    for (const tr of tierResults) {
      if (tr.images.length === 0) continue;
      const sampleRelPath = `Drive/${tr.missionName}/${tr.tierName}/${tr.images[0].name}`;
      const parsed = parseFolderRelativePath(sampleRelPath);
      if (!parsed.isValid) {
        rejectedPaths.push(`${tr.missionName}/${tr.tierName}`);
        continue;
      }

      const officialMeta = BIOGLOW_OFFICIAL_MISSIONS.find((m) => m.code === parsed.missionCode);
      const pts =
        parsed.points !== undefined
          ? parsed.points
          : parsed.state === 'completa'
          ? officialMeta?.maxScore || 30
          : parsed.state === 'parcial'
          ? officialMeta?.partialScore || 15
          : 0;

      // Take up to 2 crisp reference photos per tier to stay lightweight & fast
      tr.images.slice(0, 2).forEach((imgFile) => {
        downloadJobs.push({
          missionCode: parsed.missionCode,
          state: parsed.state,
          points: pts,
          tierLabel: parsed.tierLabel,
          tierKey: parsed.tierKey,
          fileName: imgFile.name,
          fileId: imgFile.id,
        });
      });
    }

    const downloaded = await mapWithConcurrency(downloadJobs, 6, async (job) => ({
      ...job,
      base64: await fetchDriveThumbnailBase64(job.fileId),
    }));

    for (const item of downloaded) {
      if (!item.base64) continue;
      if (!references[item.missionCode]) {
        references[item.missionCode] = {
          missionCode: item.missionCode,
          completaFiles: [],
          parcialFiles: [],
          incompletaFiles: [],
          pointTiers: {},
        };
      }
      const missionRef = references[item.missionCode];
      if (!missionRef.pointTiers[item.tierKey]) {
        missionRef.pointTiers[item.tierKey] = {
          label: item.tierLabel,
          points: item.points,
          files: [],
        };
      }
      const photoObj = {
        name: item.fileName,
        url: item.base64,
        base64: item.base64,
        points: item.points,
        tierLabel: item.tierLabel,
      };
      missionRef.pointTiers[item.tierKey].files.push(photoObj);
      if (item.state === 'completa') missionRef.completaFiles.push(photoObj);
      else if (item.state === 'parcial') missionRef.parcialFiles.push(photoObj);
      else missionRef.incompletaFiles.push(photoObj);
      totalPhotosImported++;
    }

    const missionCount = Object.keys(references).length;
    if (missionCount === 0) {
      res.status(400).json({
        error:
          'Não foi possível importar fotos válidas desta pasta do Drive. Confira se a pasta está pública ("Qualquer pessoa com o link") e organizada como M01/completa, M02/20 pontos, etc.',
      });
      return;
    }

    writeJsonAtomic(gabaritoFilePath, references);

    res.json({
      success: true,
      missionCount,
      photoCount: totalPhotosImported,
      rejectedPaths,
      warnings,
      references,
      sourceUrl: driveUrl,
    });
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || 'Falha ao carregar gabarito do Google Drive.',
    });
  }
});

// ==================== DYNAMIC GEMINI MODEL DISCOVERY & FAST KEY VALIDATION ====================

const discoveredModelsCache = new Map<string, { models: string[]; fetchedAt: number }>();

function hashApiKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
}

function createServerGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function resolveGeminiKeyFromRequest(useServerKey: boolean, userApiKey?: unknown): string {
  if (!useServerKey && typeof userApiKey === 'string') {
    const trimmed = userApiKey.trim();
    if (trimmed && trimmed !== '__SERVER__' && trimmed.length < 512) {
      return trimmed;
    }
  }
  return (process.env.GEMINI_API_KEY || '').trim();
}

const EXCLUDED_MODEL_KEYWORDS = [
  'embedding',
  'tts',
  'transcribe',
  'live',
  'image',
  'banana',
  'lyria',
  'veo',
  'omni',
  'decision',
  'deep-research',
  'robotics',
  'computer-use',
  'learnlm',
  'aqa',
  'bison',
  'gecko',
  'gemini-1.0',
  'gemini-1.5',
  'gemini-2.0',
  'thinking',
  '-pro',
  'carbon',
  'neon',
  'argon',
];

const PREFERRED_MODEL_ORDER = [
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.1-flash-lite-preview',
  'gemma-4-31b-it',
  'gemma-4-26b-a4b-it',
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-4-hydrogen',
];

function rankAndFilterGeminiModels(rawModels: any[]): string[] {
  const validNames: string[] = [];

  for (const m of rawModels || []) {
    const methods: string[] = Array.isArray(m?.supportedGenerationMethods)
      ? m.supportedGenerationMethods
      : [];
    if (!methods.includes('generateContent')) continue;

    const cleanName = String(m?.name || '')
      .replace(/^models\//, '')
      .trim();
    if (!cleanName) continue;
    const lower = cleanName.toLowerCase();
    const isGemini = lower.startsWith('gemini-');
    const isGemma4 = lower.startsWith('gemma-4-');
    const isGemma3Vision = lower.startsWith('gemma-3-') && (lower.includes('27b') || lower.includes('12b'));
    if (!isGemini && !isGemma4 && !isGemma3Vision) continue;
    if (EXCLUDED_MODEL_KEYWORDS.some((kw) => lower.includes(kw))) continue;

    validNames.push(cleanName);
  }

  const deduped = Array.from(new Set(validNames));

  deduped.sort((a, b) => {
    const ia = PREFERRED_MODEL_ORDER.indexOf(a);
    const ib = PREFERRED_MODEL_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    const aFlash = a.includes('flash') ? 0 : a.startsWith('gemma-') ? 2 : 1;
    const bFlash = b.includes('flash') ? 0 : b.startsWith('gemma-') ? 2 : 1;
    if (aFlash !== bFlash) return aFlash - bFlash;
    return b.localeCompare(a);
  });

  return deduped;
}

const DEFAULT_SERVER_FALLBACK_MODELS = [
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemma-4-31b-it',
  'gemini-3.8-flash',
];

async function discoverAvailableGeminiModels(apiKey: string): Promise<string[]> {
  const cacheKey = hashApiKey(apiKey);
  const cached = discoveredModelsCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < 10 * 60 * 1000 && cached.models.length > 0) {
    return cached.models.slice(0, 8);
  }

  try {
    const resp = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', {
      method: 'GET',
      headers: {
        'x-goog-api-key': apiKey,
        'User-Agent': 'aistudio-build',
      },
      signal: AbortSignal.timeout(6000),
    });
    if (resp.ok) {
      const data: any = await resp.json().catch(() => ({}));
      const ranked = rankAndFilterGeminiModels(data?.models || []);
      if (ranked.length > 0) {
        const top = ranked.slice(0, 6);
        const lite35 = ranked.find((m) => m.includes('3.5-flash-lite'));
        if (lite35 && !top.includes(lite35)) top.push(lite35);
        const lite31 = ranked.find((m) => m.includes('3.1-flash-lite'));
        if (lite31 && !top.includes(lite31)) top.push(lite31);
        const gemma4 = ranked.find((m) => m.startsWith('gemma-4-31b')) || ranked.find((m) => m.startsWith('gemma-4-'));
        if (gemma4 && !top.includes(gemma4)) top.push(gemma4);
        const finalList = Array.from(new Set(top)).slice(0, 8);
        discoveredModelsCache.set(cacheKey, { models: finalList, fetchedAt: Date.now() });
        console.log('[FrancoDroid AI] Modelos priorizados (precisão -> backup):', finalList);
        return finalList;
      }
    }
  } catch (err: any) {
    console.warn('[FrancoDroid AI] Aviso ao listar modelos:', err?.message || err);
  }

  return [...DEFAULT_SERVER_FALLBACK_MODELS];
}

app.post('/api/ai/validate-key', async (req: Request, res: Response): Promise<void> => {
  try {
    const useServerKey = Boolean(req.body?.useServerKey);
    const keyToTest = resolveGeminiKeyFromRequest(useServerKey, req.body?.apiKey);
    if (!keyToTest) {
      res.status(400).json({ valid: false, message: 'Nenhuma chave Gemini fornecida.' });
      return;
    }

    const checkRes = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', {
      method: 'GET',
      headers: {
        'x-goog-api-key': keyToTest,
        'User-Agent': 'aistudio-build',
      },
      signal: AbortSignal.timeout(6500),
    });

    if (checkRes.ok) {
      const data: any = await checkRes.json().catch(() => ({}));
      const ranked = rankAndFilterGeminiModels(data?.models || []);
      if (ranked.length > 0) {
        discoveredModelsCache.set(hashApiKey(keyToTest), {
          models: ranked,
          fetchedAt: Date.now(),
        });
      }
      res.json({
        valid: true,
        message: 'Chave Google Gemini conectada!',
      });
      return;
    }

    const errData: any = await checkRes.json().catch(() => ({}));
    const errMsg = String(errData?.error?.message || '');

    if (checkRes.status === 429 || errMsg.includes('RESOURCE_EXHAUSTED')) {
      res.json({
        valid: true,
        quotaWarning: true,
        message: 'Chave válida! Cota temporariamente ocupada; você já pode salvar e usar.',
      });
      return;
    }

    if (checkRes.status === 503) {
      res.json({
        valid: true,
        quotaWarning: true,
        message: 'Chave Gemini reconhecida (pico temporário 503 no Google).',
      });
      return;
    }

    res.status(401).json({
      valid: false,
      message: errMsg || 'Chave de API inválida ou sem permissão.',
    });
  } catch (error: any) {
    console.warn('Erro ao validar chave Gemini');
    res.status(500).json({
      valid: false,
      message: error?.message || 'Erro ao conectar à API do Google.',
    });
  }
});

app.post('/api/ai/gemini/discover', async (req: Request, res: Response): Promise<void> => {
  try {
    const useServerKey = Boolean(req.body?.useServerKey);
    const resolvedKey = resolveGeminiKeyFromRequest(useServerKey, req.body?.apiKey);
    if (!resolvedKey) {
      res.status(503).json({
        error: 'Nenhuma chave Gemini configurada no servidor.',
        models: DEFAULT_SERVER_FALLBACK_MODELS,
      });
      return;
    }

    const models = await discoverAvailableGeminiModels(resolvedKey);
    res.json({
      models,
      usedServerKey: resolvedKey === (process.env.GEMINI_API_KEY || '').trim(),
    });
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || 'Falha ao listar modelos Gemini no servidor.',
      models: DEFAULT_SERVER_FALLBACK_MODELS,
    });
  }
});

const PROHIBITED_DEPRECATED_GEMINI_PREFIXES = [
  'gemini-1.0',
  'gemini-1.5',
  'gemini-2.0',
  'gemini-pro',
];

function extractJsonObjectSafe(rawText: string): any {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned || '{}');
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      return JSON.parse(match[0]);
    }
    throw new Error('A IA retornou uma resposta fora do formato JSON esperado.');
  }
}

app.post('/api/ai/gemini/generate-part', async (req: Request, res: Response): Promise<void> => {
  try {
    const useServerKey = Boolean(req.body?.useServerKey);
    const resolvedKey = resolveGeminiKeyFromRequest(useServerKey, req.body?.apiKey);
    if (!resolvedKey) {
      res.status(503).json({
        error: 'Nenhuma chave Gemini configurada no servidor.',
        code: 503,
      });
      return;
    }

    const rawModel = String(req.body?.model || '').replace(/^models\//, '').trim();
    if (!/^[a-zA-Z0-9._:-]{2,100}$/.test(rawModel)) {
      res.status(400).json({ error: 'Nome de modelo Gemini inválido.', code: 400 });
      return;
    }
    const lowerModel = rawModel.toLowerCase();
    if (PROHIBITED_DEPRECATED_GEMINI_PREFIXES.some((p) => lowerModel === p || lowerModel.startsWith(`${p}-`))) {
      res.status(400).json({ error: `Modelo ${rawModel} descontinuado.`, code: 400 });
      return;
    }

    const rawParts = Array.isArray(req.body?.parts) ? req.body.parts : [];
    if (rawParts.length === 0 || rawParts.length > 80) {
      res.status(400).json({ error: 'Conteúdo da requisição inválido.', code: 400 });
      return;
    }

    const sanitizedParts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
    for (const part of rawParts) {
      if (part && typeof part.text === 'string') {
        sanitizedParts.push({ text: part.text.slice(0, 40000) });
      } else if (
        part &&
        part.inlineData &&
        typeof part.inlineData.mimeType === 'string' &&
        typeof part.inlineData.data === 'string'
      ) {
        const mime = part.inlineData.mimeType.trim().toLowerCase();
        if (!mime.startsWith('image/') && !mime.startsWith('video/')) {
          res.status(400).json({ error: 'Tipo de mídia não suportado.', code: 400 });
          return;
        }
        sanitizedParts.push({
          inlineData: {
            mimeType: mime,
            data: part.inlineData.data,
          },
        });
      }
    }

    if (sanitizedParts.length === 0) {
      res.status(400).json({ error: 'Nenhuma parte válida enviada para análise.', code: 400 });
      return;
    }

    const allowedCodesList: string[] = Array.isArray(req.body?.allowedCodesList)
      ? req.body.allowedCodesList.map((c: any) => String(c).trim().toUpperCase()).filter(Boolean).slice(0, 20)
      : [];
    const rawCaptureMode = String(req.body?.captureMode || 'full_round').toLowerCase();
    const isExecutionMode = rawCaptureMode === 'execution' || rawCaptureMode === 'robot_action';
    const passMode = String(req.body?.passMode || 'pass2_audit');

    const modeSystemClause = isExecutionMode
      ? 'MODO EXECUÇÃO DO ROBÔ: compare INÍCIO × MEIO × FIM na mídia e avalie SOMENTE missões que apareçam na imagem/vídeo E tenham evidência física visível de toque, movimento ou alteração pelo robô. NUNCA pontue apenas porque o robô passou perto sem comprovar alteração na peça! NÃO inclua M10 intacta sem contato e NUNCA invente missões fora do enquadramento.'
      : 'MODO ROUND COMPLETO (TAPETE VISÍVEL): audite em "matZonesAudit" apenas as zonas visíveis na mídia (Oeste M01-M04, Centro/Árvore M05-M10, Leste M11-M12, Bases M13-M15). Avalie SOMENTE missões visivelmente identificáveis dentro do enquadramento. Só inclua M10 se os modelos da Aranha/Caramujo estiverem realmente visíveis na foto/vídeo. Se uma missão não aparece na imagem, NÃO a invente (ou marque visibility="not_visible" com score=0 se foi solicitada).';

    const aiClient = createServerGeminiClient(resolvedKey);
    const isGemma = rawModel.startsWith('gemma-');

    const buildConfig = (advanced: boolean) => {
      if (isGemma) return { temperature: 0.1 };
      if (passMode === 'pass1_inventory') {
        const pass1Cfg: any = {
          temperature: 0.1,
          systemInstruction: `Você está na ETAPA 1 (INVENTÁRIO VISUAL RESTRITO — SEM GABARITO). Liste EXCLUSIVAMENTE as missões da FLL BIOGLOW (dentre [${allowedCodesList.join(', ')}]) cujos modelos LEGO ou peças realmente APAREÇAM dentro do enquadramento desta imagem/quadros. É PROIBIDO presumir, adivinhar ou listar missões fora da câmera. Para cada missão visível, informe visibility ("visible" ou "partially_visible"), matRegion, frameIndex (0-based), boundingBox [ymin, xmin, ymax, xmax] de 0 a 1000, e initialObservation descrevendo exatamente a posição física dos objetos vistos.`,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              robotActionsObserved: { type: Type.ARRAY, items: { type: Type.STRING } },
              matZonesAudit: { type: Type.STRING },
              outOfFrameZones: { type: Type.ARRAY, items: { type: Type.STRING } },
              visibleMissions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    missionCode: { type: Type.STRING },
                    visibility: { type: Type.STRING },
                    matRegion: { type: Type.STRING },
                    frameIndex: { type: Type.NUMBER },
                    boundingBox: { type: Type.ARRAY, items: { type: Type.NUMBER } },
                    initialObservation: { type: Type.STRING },
                  },
                  required: ['missionCode', 'visibility', 'initialObservation'],
                },
              },
              missionsDetected: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    missionCode: { type: Type.STRING },
                    visibility: { type: Type.STRING },
                    status: { type: Type.STRING },
                    estimatedScore: { type: Type.NUMBER },
                    evidenceDescription: { type: Type.STRING },
                  },
                },
              },
            },
            required: ['robotActionsObserved', 'matZonesAudit', 'visibleMissions'],
          },
        };
        if (advanced) {
          pass1Cfg.mediaResolution = MediaResolution.MEDIA_RESOLUTION_HIGH;
        }
        return pass1Cfg;
      }

      const cfg: any = {
        temperature: 0.1,
        systemInstruction: `Você é o Árbitro Chefe oficial da FIRST LEGO League (Temporada BIOGLOW), rigorosamente treinado no Livro de Regras oficial e nos gabaritos visuais da equipe. ${modeSystemClause} REGRA ZERO-ALUCINAÇÃO: uma missão SÓ pode receber status "completed", "partial" ou "failed" com evidência visual suficiente na mídia. Se estiver obstruída/borrada/ângulo duvidoso, use status "inconclusive" (score=0, needsVerification=true). Se NÃO aparecer no enquadramento, NÃO invente (use visibility="not_visible", status="not_visible", score=0). Códigos válidos: [${allowedCodesList.join(', ')}]. Retorne estritamente JSON válido.`,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            robotActionsObserved: {
              type: Type.ARRAY,
              description:
                'Lista cronológica apenas do trajeto e interações realmente observadas na mídia.',
              items: { type: Type.STRING },
            },
            matZonesAudit: {
              type: Type.STRING,
              description:
                'Resumo das regiões visíveis vs regiões fora do enquadramento.',
            },
            estimatedTotalScore: { type: Type.NUMBER },
            totalTimeFormatted: { type: Type.STRING },
            totalTimeSeconds: { type: Type.NUMBER },
            overallConfidence: { type: Type.NUMBER },
            summary: { type: Type.STRING },
            trajectoryNotes: { type: Type.STRING },
            mechanismNotes: { type: Type.STRING },
            missionsDetected: {
              type: Type.ARRAY,
              description:
                'Apenas missões com evidência visual na mídia (ou not_visible se explicitamente solicitada fora de quadro).',
              items: {
                type: Type.OBJECT,
                properties: {
                  missionCode: { type: Type.STRING },
                  status: { type: Type.STRING },
                  visibility: {
                    type: Type.STRING,
                    description: '"visible" | "partially_visible" | "not_visible"',
                  },
                  matRegion: { type: Type.STRING },
                  frameIndex: {
                    type: Type.NUMBER,
                    description: 'Índice 0-based do quadro/foto da mídia onde o estado final aparece mais nítido.',
                  },
                  boundingBox: {
                    type: Type.ARRAY,
                    description: 'Coordenadas normalizadas [ymin, xmin, ymax, xmax] entre 0 e 1000 da região da missão.',
                    items: { type: Type.NUMBER },
                  },
                  estimatedScore: { type: Type.NUMBER },
                  timestampEstimate: { type: Type.STRING },
                  evidenceDescription: { type: Type.STRING },
                  conditionsMet: {
                    type: Type.ARRAY,
                    description: 'Condições visuais objetivas cumpridas nesta missão conforme o Livro BIOGLOW.',
                    items: { type: Type.STRING },
                  },
                  conditionsNotMet: {
                    type: Type.ARRAY,
                    description: 'Condições não cumpridas ou restrições violadas observadas.',
                    items: { type: Type.STRING },
                  },
                  uncertainties: {
                    type: Type.ARRAY,
                    description: 'Oclusões, perspectiva inclinada ou dúvidas visuais observadas.',
                    items: { type: Type.STRING },
                  },
                  referenceUsed: {
                    type: Type.STRING,
                    description: 'Referência do gabarito ou regra do livro comparada.',
                  },
                  gabaritoComparisonNotes: {
                    type: Type.STRING,
                    description: 'Comparação específica de posição/altura/orientação entre a mídia e o gabarito visual.',
                  },
                  gabaritoComparisonStatus: {
                    type: Type.STRING,
                    description: '"matched_complete" | "matched_partial" | "matched_incomplete" | "uncertain" | "no_reference"',
                  },
                  equipmentTouching: {
                    type: Type.BOOLEAN,
                    description: 'True apenas se equipamento/peça do robô estiver tocando o modelo desta missão.',
                  },
                  improvementSuggestion: {
                    type: Type.STRING,
                  },
                  confidence: { type: Type.NUMBER },
                  needsVerification: { type: Type.BOOLEAN },
                  verificationQuestion: { type: Type.STRING },
                  ruleReference: { type: Type.STRING },
                },
                required: ['missionCode', 'status', 'visibility', 'estimatedScore', 'evidenceDescription'],
              },
            },
          },
          required: ['robotActionsObserved', 'matZonesAudit', 'estimatedTotalScore', 'missionsDetected', 'summary'],
        },
      };
      if (advanced) {
        cfg.mediaResolution = MediaResolution.MEDIA_RESOLUTION_HIGH;
        if (rawModel.includes('4-hydrogen') || (rawModel.includes('3.5-flash') && !rawModel.includes('lite'))) {
          cfg.thinkingConfig = { thinkingLevel: ThinkingLevel.MEDIUM };
        } else if (
          rawModel.includes('flash-lite') ||
          rawModel.includes('3.1-flash') ||
          rawModel.includes('3-flash') ||
          rawModel.includes('3.8-flash') ||
          rawModel.includes('3.7-flash')
        ) {
          cfg.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }
      }
      return cfg;
    };

    const modelTimeoutMs = rawModel.includes('3.8-flash') || rawModel.includes('3.7-flash') ? 28000 : 55000;
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(
        () => reject(new Error(`Tempo limite (${Math.round(modelTimeoutMs / 1000)}s) no modelo ${rawModel}`)),
        modelTimeoutMs
      )
    );

    let response: any;
    try {
      response = await Promise.race([
        aiClient.models.generateContent({
          model: rawModel,
          contents: { parts: sanitizedParts },
          config: buildConfig(true),
        }),
        timeoutPromise,
      ]);
    } catch (firstErr: any) {
      const msg = String(firstErr?.message || '');
      if (
        !isGemma &&
        (msg.includes('INVALID_ARGUMENT') ||
          msg.includes('400') ||
          msg.toLowerCase().includes('thinking') ||
          msg.toLowerCase().includes('mediaresolution'))
      ) {
        response = await Promise.race([
          aiClient.models.generateContent({
            model: rawModel,
            contents: { parts: sanitizedParts },
            config: buildConfig(false),
          }),
          timeoutPromise,
        ]);
      } else {
        throw firstErr;
      }
    }

    const rawResponseText = String(response?.text || '').trim();
    if (!rawResponseText) {
      throw new Error(`Modelo ${rawModel} retornou resposta vazia.`);
    }
    const parsedData = extractJsonObjectSafe(rawResponseText);
    const extractedList = extractRawMissionsArray(parsedData);
    if (!parsedData || typeof parsedData !== 'object') {
      throw new Error(`Modelo ${rawModel} retornou JSON inválido.`);
    }
    if (passMode === 'pass1_inventory') {
      if (!Array.isArray(parsedData.visibleMissions)) {
        if (Array.isArray(parsedData.missionsDetected)) {
          parsedData.visibleMissions = parsedData.missionsDetected;
        } else if (extractedList.length > 0) {
          parsedData.visibleMissions = extractedList;
        } else {
          throw new Error(`Modelo ${rawModel} retornou JSON incompleto sem lista de missões visíveis.`);
        }
      }
      if (!Array.isArray(parsedData.missionsDetected)) {
        parsedData.missionsDetected = parsedData.visibleMissions;
      }
    } else if (!Array.isArray(parsedData.missionsDetected)) {
      if (extractedList.length > 0 || Array.isArray(parsedData.missions) || Array.isArray(parsedData.detectedMissions)) {
        parsedData.missionsDetected = extractedList;
      } else {
        throw new Error(`Modelo ${rawModel} retornou JSON incompleto sem lista de missões.`);
      }
    }

    res.json({
      parsedData,
      model: rawModel,
      usedServerKey: resolvedKey === (process.env.GEMINI_API_KEY || '').trim(),
    });
  } catch (err: any) {
    const rawMsg = extractGeminiRawErrorText(err);
    const statusFromErr = Number(err?.status || err?.code || 0);
    let httpStatus = statusFromErr >= 400 && statusFromErr < 600 ? statusFromErr : 0;
    if (!httpStatus) {
      const lower = rawMsg.toLowerCase();
      if (lower.includes('401') || lower.includes('403') || lower.includes('api_key_invalid') || lower.includes('permission_denied')) {
        httpStatus = 401;
      } else if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota')) {
        httpStatus = 429;
      } else if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand') || lower.includes('tempo limite')) {
        httpStatus = 503;
      } else if (lower.includes('404') || lower.includes('not_found')) {
        httpStatus = 404;
      } else {
        httpStatus = 500;
      }
    }
    res.status(httpStatus).json({
      error: rawMsg || 'Falha ao consultar Gemini no servidor.',
      code: httpStatus,
    });
  }
});

// Segregated backend proxy for OpenRouter / Groq Vision providers (never mixes keys across providers)
app.post('/api/ai/provider-vision', async (req: Request, res: Response): Promise<void> => {
  try {
    const provider = String(req.body?.provider || '').trim().toLowerCase();
    const apiKey = String(req.body?.apiKey || '').trim();
    const payload = req.body?.payload;

    if (!apiKey || apiKey.length < 12 || apiKey.length > 512) {
      res.status(401).json({ error: 'Chave de provedor inválida.', code: 401 });
      return;
    }

    let endpoint = '';
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    };

    if (provider === 'groq') {
      endpoint = 'https://api.groq.com/openai/v1/chat/completions';
    } else if (provider === 'openrouter') {
      endpoint = 'https://openrouter.ai/api/v1/chat/completions';
      headers['HTTP-Referer'] = String(req.headers.origin || 'https://francodroid-fll.local');
      headers['X-Title'] = 'FrancoDroid FLL Analytics';
    } else {
      res.status(400).json({ error: 'Provedor não suportado para proxy.', code: 400 });
      return;
    }

    if (!payload || typeof payload !== 'object' || !payload.model || !Array.isArray(payload.messages)) {
      res.status(400).json({ error: 'Payload inválido para visão.', code: 400 });
      return;
    }

    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(42000),
    });

    const data: any = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      res.status(upstream.status).json({
        error: data?.error?.message || `HTTP ${upstream.status}`,
        code: upstream.status,
      });
      return;
    }

    res.json(data);
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || 'Falha ao consultar provedor externo.',
      code: 500,
    });
  }
});

// ==================== SERVER-SIDE FFPROBE & FFMPEG VIDEO PIPELINE ====================

interface VideoProbeInfo {
  hasVideo: boolean;
  durationSec: number;
  width: number;
  height: number;
  codecName: string;
}

function formatSecShort(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

async function probeVideoWithFfprobe(inputPath: string): Promise<VideoProbeInfo | null> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-show_entries',
        'stream=codec_type,codec_name,width,height',
        '-of',
        'json',
        inputPath,
      ],
      { timeout: 12000 }
    );
    const parsed = JSON.parse(stdout || '{}');
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const videoStream = streams.find((s: any) => s.codec_type === 'video');
    const durationSec = Number(parsed?.format?.duration) || 0;

    return {
      hasVideo: Boolean(videoStream),
      durationSec: isFinite(durationSec) && durationSec > 0 ? durationSec : 0,
      width: Number(videoStream?.width) || 0,
      height: Number(videoStream?.height) || 0,
      codecName: String(videoStream?.codec_name || ''),
    };
  } catch (err: any) {
    console.warn('[FrancoDroid FFprobe] Falha ao inspecionar vídeo:', err?.message);
    return null;
  }
}

async function optimizeVideoWithFfmpeg(
  inputPath: string,
  durationSec = 0
): Promise<{ outputPath: string; sizeBytes: number } | null> {
  const outputPath = `${inputPath}_opt.mp4`;
  // Short clips (< 6s) use 6fps; normal clips use 3fps @ 720px ultrafast -> ~5x fewer tokens, super fast Gemini response
  const targetFps = durationSec > 0 && durationSec < 6 ? 6 : 3;
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        inputPath,
        '-vf',
        `scale='min(720,iw)':-2,fps=${targetFps}`,
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-crf',
        '28',
        '-pix_fmt',
        'yuv420p',
        '-an',
        '-movflags',
        '+faststart',
        outputPath,
      ],
      { timeout: 35000 }
    );
    const stat = await fs.promises.stat(outputPath);
    if (stat.size > 1000) {
      return { outputPath, sizeBytes: stat.size };
    }
    return null;
  } catch (err: any) {
    console.warn('[FrancoDroid FFmpeg] Aviso ao otimizar vídeo, usando original:', err?.message);
    fs.promises.unlink(outputPath).catch(() => {});
    return null;
  }
}

interface VideoSegmentSpec {
  index: number;
  startSec: number;
  endSec: number;
  filePath: string;
  sizeBytes: number;
}

async function splitVideoIntoSegmentsWithFfmpeg(
  inputPath: string,
  totalDurationSec: number,
  maxSegmentSec = 30,
  overlapSec = 2
): Promise<VideoSegmentSpec[]> {
  const safeDuration = Math.max(2, totalDurationSec);
  const maxParts = 4;
  // Dynamically widen segment duration if video is super long so we never exceed 4 fast parts
  const minRequiredLen = Math.ceil((safeDuration + overlapSec * (maxParts - 1)) / maxParts);
  const segLen = Math.max(maxSegmentSec, minRequiredLen);
  const step = Math.max(8, segLen - overlapSec);

  const windows: Array<{ index: number; startSec: number; endSec: number }> = [];
  let cursor = 0;
  while (cursor < safeDuration && windows.length < maxParts) {
    const end = Math.min(safeDuration, cursor + segLen);
    windows.push({ index: windows.length, startSec: cursor, endSec: end });
    if (end >= safeDuration - 0.5) break;
    cursor += step;
  }

  const encoded = await mapWithConcurrency(windows, 2, async (w) => {
    const segPath = `${inputPath}_part${w.index + 1}.mp4`;
    const clipLen = Math.max(1.5, w.endSec - w.startSec);
    try {
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-ss',
          w.startSec.toFixed(2),
          '-i',
          inputPath,
          '-t',
          clipLen.toFixed(2),
          '-vf',
          "scale='min(720,iw)':-2,fps=2",
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '29',
          '-pix_fmt',
          'yuv420p',
          '-an',
          '-movflags',
          '+faststart',
          segPath,
        ],
        { timeout: 30000 }
      );
      const stat = await fs.promises.stat(segPath);
      if (stat.size > 1000) {
        return {
          index: w.index,
          startSec: w.startSec,
          endSec: w.endSec,
          filePath: segPath,
          sizeBytes: stat.size,
        } as VideoSegmentSpec;
      }
      fs.promises.unlink(segPath).catch(() => {});
      return null;
    } catch (err: any) {
      console.warn(`[FrancoDroid FFmpeg] Falha ao gerar parte ${w.index + 1}:`, err?.message);
      fs.promises.unlink(segPath).catch(() => {});
      return null;
    }
  });

  return encoded
    .filter((s): s is VideoSegmentSpec => Boolean(s))
    .sort((a, b) => a.index - b.index);
}

async function extractStoryboardWithFfmpeg(
  inputPath: string,
  totalDurationSec: number
): Promise<{ filePath: string; sizeBytes: number } | null> {
  const outPath = `${inputPath}_storyboard.jpg`;
  const safeDur = Math.max(3, totalDurationSec || 60);
  const fpsExpr = (9 / safeDur).toFixed(4);
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        inputPath,
        '-vf',
        `fps=${fpsExpr},scale=384:-2,tile=3x3`,
        '-frames:v',
        '1',
        '-q:v',
        '4',
        outPath,
      ],
      { timeout: 35000 }
    );
    const stat = await fs.promises.stat(outPath);
    if (stat.size > 1000) {
      return { filePath: outPath, sizeBytes: stat.size };
    }
    fs.promises.unlink(outPath).catch(() => {});
    return null;
  } catch (err: any) {
    console.warn('[FrancoDroid FFmpeg] Falha ao gerar storyboard:', err?.message);
    fs.promises.unlink(outPath).catch(() => {});
    return null;
  }
}

async function probeOrFallbackDuration(
  inputPath: string,
  probe: VideoProbeInfo | null
): Promise<number> {
  if (probe?.durationSec && probe.durationSec > 0) return probe.durationSec;
  try {
    const res = await execFileAsync(
      'ffmpeg',
      ['-i', inputPath, '-f', 'null', '-'],
      { timeout: 20000, maxBuffer: 2 * 1024 * 1024 }
    ).catch((err: any) => ({ stdout: err?.stdout || '', stderr: err?.stderr || '' }));
    const stderr = String(res?.stderr || '');
    const matches = Array.from(stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g));
    const last = matches[matches.length - 1];
    if (last) {
      const hrs = Number(last[1]) || 0;
      const mins = Number(last[2]) || 0;
      const secs = Number(last[3]) || 0;
      const total = hrs * 3600 + mins * 60 + secs;
      if (isFinite(total) && total > 0) return total;
    }
  } catch {
    // ignore fallback duration failure
  }
  return 0;
}

async function extractSingleFrameWithFfmpeg(
  inputPath: string,
  seekSec: number,
  widthPx = 680
): Promise<string | null> {
  const safeSeek = Math.max(0, Number(seekSec) || 0);
  const scaleExpr = `scale='min(${widthPx},iw)':-2`;

  const tryFastSeek = async (t: number): Promise<string | null> => {
    try {
      const { stdout } = await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-ss',
          t.toFixed(2),
          '-i',
          inputPath,
          '-frames:v',
          '1',
          '-vf',
          scaleExpr,
          '-q:v',
          '5',
          '-f',
          'image2pipe',
          '-vcodec',
          'mjpeg',
          'pipe:1',
        ],
        { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024, timeout: 14000 }
      );
      if (Buffer.isBuffer(stdout) && stdout.length > 800) {
        return stdout.toString('base64');
      }
      return null;
    } catch {
      return null;
    }
  };

  const first = await tryFastSeek(safeSeek);
  if (first) return first;
  if (safeSeek > 0.6) {
    const earlier = await tryFastSeek(Math.max(0, safeSeek - 0.8));
    if (earlier) return earlier;
  }
  return null;
}

async function extractSegmentFramesBatchFfmpeg(
  inputPath: string,
  seg: { index: number; startSec: number; endSec: number },
  safeDur: number,
  targetFrames: number,
  widthPx = 680
): Promise<Array<{ timestampSec: number; base64Data: string }>> {
  const rawStart = Math.max(0, Math.min(seg.startSec, safeDur - 0.4));
  const clampedStart = rawStart === 0 && safeDur > 2 ? 0.12 : rawStart;
  const clampedEnd = Math.max(clampedStart + 0.5, Math.min(seg.endSec, safeDur));
  const span = clampedEnd - clampedStart;
  const frameCount = Math.max(2, Math.min(targetFrames, Math.ceil(span / 1.5) + 1));
  const step = frameCount > 1 ? span / (frameCount - 1) : 0;

  // Fast 1-process FFmpeg extraction using pre-input seek (-ss before -i)
  const resolvedUploadDir = path.resolve(uploadDir);
  const framesDir = path.resolve(
    resolvedUploadDir,
    `ff_frames_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`
  );
  if (framesDir.startsWith(resolvedUploadDir + path.sep)) {
    fs.mkdirSync(framesDir, { recursive: true });
    try {
      const fps = Math.max(0.15, Math.min(4, (frameCount - 0.1) / Math.max(0.8, span)));
      const outPattern = path.join(framesDir, 'f_%02d.jpg');
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-ss',
          clampedStart.toFixed(2),
          '-i',
          inputPath,
          '-t',
          (span + 0.4).toFixed(2),
          '-vf',
          `fps=${fps.toFixed(4)},scale='min(${widthPx},iw)':-2`,
          '-frames:v',
          String(frameCount),
          '-q:v',
          '5',
          outPattern,
        ],
        { timeout: 25000 }
      );
      const files = (await fs.promises.readdir(framesDir)).filter((f) => f.endsWith('.jpg')).sort();
      const extracted: Array<{ timestampSec: number; base64Data: string }> = [];
      for (let i = 0; i < files.length; i++) {
        const fPath = path.resolve(framesDir, files[i]);
        if (!fPath.startsWith(framesDir + path.sep)) continue;
        const buf = await fs.promises.readFile(fPath);
        if (buf.length > 800) {
          const approxTs = Math.min(safeDur - 0.1, clampedStart + i * step);
          extracted.push({ timestampSec: approxTs, base64Data: buf.toString('base64') });
        }
      }
      if (extracted.length >= 2) {
        return extracted;
      }
    } catch (err: any) {
      console.warn('[FrancoDroid FFmpeg 1-Pass Frames] Aviso:', err?.message);
    } finally {
      fs.promises.rm(framesDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // Fallback per-timestamp seek for edge containers
  const timestamps: number[] = [];
  for (let i = 0; i < frameCount; i++) {
    timestamps.push(Math.min(Math.max(0, safeDur - 0.2), clampedStart + i * step));
  }

  const fastResults = await mapWithConcurrency(timestamps, 3, async (ts) => {
    const b64 = await extractSingleFrameWithFfmpeg(inputPath, ts, widthPx);
    return b64 ? { timestampSec: ts, base64Data: b64 } : null;
  });

  return fastResults.filter(
    (item): item is { timestampSec: number; base64Data: string } => Boolean(item)
  );
}

function buildReferenceImagesFromStored(
  storedGab: Record<string, any>,
  allowedCodes: string[]
): Array<{ missionCode: string; tierLabel: string; points: number; base64: string }> {
  const result: Array<{ missionCode: string; tierLabel: string; points: number; base64: string }> = [];
  for (const code of Object.keys(storedGab || {}).sort()) {
    if (allowedCodes.length > 0 && !allowedCodes.includes(code.toUpperCase())) continue;
    const item = storedGab[code];
    if (!item?.pointTiers) continue;
    for (const tierVal of Object.values(item.pointTiers) as any[]) {
      const sample = Array.isArray(tierVal?.files)
        ? tierVal.files.find((f: any) => typeof f?.base64 === 'string' && f.base64.length > 50)
        : null;
      if (sample) {
        result.push({
          missionCode: code.toUpperCase(),
          tierLabel: String(tierVal.label || ''),
          points: Number(tierVal.points) || 0,
          base64: sample.base64,
        });
      }
    }
  }
  return result;
}

async function waitForGeminiFileActive(ai: GoogleGenAI, fileName: string, timeoutMs = 75000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const fileInfo = await ai.files.get({ name: fileName });
    if (fileInfo.state === 'ACTIVE') {
      return fileInfo;
    }
    if (fileInfo.state === 'FAILED') {
      throw new Error('O Google Gemini não conseguiu decodificar este formato de vídeo.');
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error('Tempo esgotado aguardando processamento do vídeo na API do Gemini.');
}

// ==================== STRICT OUTPUT SANITIZER ====================

function normalizeServerMissionCode(raw: unknown): string {
  return normalizeMissionCode(raw);
}

function sanitizeAnalysisOutput(
  rawParsed: any,
  allowedMissions: Array<{ code: string; maxScore: number; validScores?: number[] }>,
  hasGabarito: boolean,
  trainingRulesApplied: number,
  informedCodes: string[]
) {
  const missionMap = new Map(allowedMissions.map((m) => [m.code.toUpperCase(), m]));
  const rawList = extractRawMissionsArray(rawParsed);

  const deduped = new Map<string, any>();

  for (const item of rawList) {
    const code = normalizeServerMissionCode(item?.missionCode);
    if (!missionMap.has(code)) continue;

    const rawStatus = String(item?.status || '').toLowerCase();
    const rawScore = parseScoreNumber(item?.estimatedScore);
    if (rawStatus === 'not_attempted' && rawScore <= 0 && informedCodes.length === 0) {
      continue;
    }

    const meta = missionMap.get(code)!;
    let clampedScore = Math.max(0, Math.min(meta.maxScore || 40, Math.round(rawScore)));

    if (
      Array.isArray(meta.validScores) &&
      meta.validScores.length > 0 &&
      !meta.validScores.includes(clampedScore)
    ) {
      clampedScore = meta.validScores.reduce((prev, curr) =>
        Math.abs(curr - clampedScore) < Math.abs(prev - clampedScore) ? curr : prev
      );
    }

    const confidence = normalizeConfidencePercent(item?.confidence, hasGabarito ? 75 : 55);

    let status: 'completed' | 'partial' | 'failed' | 'not_attempted' = 'failed';
    if (clampedScore <= 0) {
      status = rawStatus === 'not_attempted' ? 'not_attempted' : 'failed';
    } else if (meta.maxScore > 0 && clampedScore >= meta.maxScore) {
      status = 'completed';
    } else {
      status = 'partial';
    }

    const candidate = {
      missionCode: code,
      status,
      estimatedScore: clampedScore,
      timestampEstimate: item?.timestampEstimate ? String(item.timestampEstimate) : undefined,
      evidenceDescription:
        String(item?.evidenceDescription || '').trim() ||
        'Estado identificado na análise visual.',
      confidence,
    };

    const prev = deduped.get(code);
    if (!prev || candidate.confidence > prev.confidence) {
      deduped.set(code, candidate);
    }
  }

  const sanitizedMissions = Array.from(deduped.values()).sort((a, b) =>
    a.missionCode.localeCompare(b.missionCode)
  );

  const computedTotalScore = sanitizedMissions.reduce(
    (sum, m) => sum + (Number(m.estimatedScore) || 0),
    0
  );

  const totalTimeSeconds = Math.max(
    0,
    Math.min(300, Math.round(parseScoreNumber(rawParsed?.totalTimeSeconds)))
  );

  return {
    estimatedTotalScore: computedTotalScore,
    totalTimeFormatted: String(rawParsed?.totalTimeFormatted || '00:00'),
    totalTimeSeconds,
    overallConfidence: normalizeConfidencePercent(rawParsed?.overallConfidence, hasGabarito ? 78 : 58),
    summary: String(rawParsed?.summary || 'Análise concluída.'),
    trajectoryNotes: String(rawParsed?.trajectoryNotes || ''),
    mechanismNotes: String(rawParsed?.mechanismNotes || ''),
    missionsDetected: sanitizedMissions,
    usedGabarito: hasGabarito,
    trainingRulesApplied,
    gabaritoWarning: hasGabarito
      ? undefined
      : 'Análise feita sem fotos de gabarito (apenas com o Livro de Regras BIOGLOW). Confira e corrija qualquer erro antes de salvar ou treinar a IA.',
  };
}

function extractGeminiRawErrorText(err: any): string {
  const raw = typeof err === 'string' ? err : String(err?.message || err || '');
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') || trimmed.includes('"error"')) {
    try {
      const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (parsed?.error?.message) {
          const code = parsed.error.code ? `[${parsed.error.code}] ` : '';
          const status = parsed.error.status ? ` (${parsed.error.status})` : '';
          return `${code}${parsed.error.message}${status}`;
        }
      }
    } catch {
      // keep raw message
    }
  }
  return raw;
}

function isTransientServerOverload(err: any): boolean {
  const text = extractGeminiRawErrorText(err).toLowerCase();
  const status = Number(err?.status || err?.code || 0);
  return (
    status === 503 ||
    status === 429 ||
    status === 502 ||
    status === 504 ||
    text.includes('503') ||
    text.includes('unavailable') ||
    text.includes('high demand') ||
    text.includes('overloaded') ||
    text.includes('try again later') ||
    text.includes('temporarily') ||
    text.includes('resource_exhausted') ||
    text.includes('429') ||
    text.includes('tempo limite')
  );
}

function formatFriendlyGeminiError(err: any): string {
  const extracted = extractGeminiRawErrorText(err);
  const lower = extracted.toLowerCase();

  if (
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('[401]') ||
    lower.includes('[403]')
  ) {
    return 'Sua chave da API Gemini parece inválida ou sem permissão. Verifique-a na aba "Configurar IA".';
  }
  if (
    lower.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('overloaded')
  ) {
    return 'Os servidores do Gemini estão com pico temporário de acesso (erro 503 — alta demanda). Tentamos automaticamente os modelos alternativos, mas todos estão ocupados agora. Aguarde ~15–30 segundos e clique em Analisar novamente.';
  }
  if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('quota')) {
    return 'Cota gratuita da API Gemini temporariamente atingida. Aguarde ~20 segundos ou corte o trecho para usar menos tokens.';
  }
  if (
    lower.includes('payload size exceeds') ||
    lower.includes('token count') ||
    lower.includes('too large') ||
    lower.includes('413')
  ) {
    return 'Os dados enviados (vídeo + fotos do gabarito) excederam o limite de tokens da API gratuita. Tente informar as missões feitas ou cortar um trecho menor.';
  }
  if (lower.includes('404') || lower.includes('not_found')) {
    return 'O modelo selecionado não está disponível na sua conta Gemini no momento. Tente novamente em instantes.';
  }
  if (lower.includes('tempo limite')) {
    return extracted;
  }
  return extracted || 'Falha ao processar análise com a IA.';
}

// ==================== MULTI-PART RESULT MERGER ====================

function mergePartAnalyses(
  partResults: Array<{ startSec: number; endSec: number; sanitized: any }>,
  totalDurationSec: number,
  hasGabarito: boolean,
  trainingRulesApplied: number
) {
  const mergedMap = new Map<string, any>();

  partResults.forEach(({ startSec, endSec, sanitized }, idx) => {
    const tag = `[Parte ${idx + 1}: ${formatSecShort(startSec)}–${formatSecShort(endSec)}]`;
    const list = Array.isArray(sanitized?.missionsDetected) ? sanitized.missionsDetected : [];

    for (const m of list) {
      const code = String(m.missionCode || '').toUpperCase();
      if (!code) continue;

      const candidate = {
        ...m,
        timestampEstimate: m.timestampEstimate ? `${tag} ${m.timestampEstimate}` : tag,
      };

      const prev = mergedMap.get(code);
      if (!prev) {
        mergedMap.set(code, candidate);
      } else {
        // Prefer higher achieved score; on tie, prefer later part (final board state) or higher confidence
        const prevScore = Number(prev.estimatedScore) || 0;
        const currScore = Number(candidate.estimatedScore) || 0;
        if (
          currScore > prevScore ||
          (currScore === prevScore && Number(candidate.confidence || 0) >= Number(prev.confidence || 0))
        ) {
          const combinedEvidence =
            prev.evidenceDescription && candidate.evidenceDescription !== prev.evidenceDescription
              ? `${candidate.evidenceDescription} (${prev.timestampEstimate}: ${prev.evidenceDescription})`
              : candidate.evidenceDescription;
          mergedMap.set(code, {
            ...candidate,
            evidenceDescription: combinedEvidence.slice(0, 450),
          });
        }
      }
    }
  });

  const mergedMissions = Array.from(mergedMap.values()).sort((a, b) =>
    a.missionCode.localeCompare(b.missionCode)
  );
  const totalScore = mergedMissions.reduce(
    (sum, m) => sum + (Number(m.estimatedScore) || 0),
    0
  );
  const avgConf =
    partResults.length > 0
      ? Math.round(
          partResults.reduce((s, p) => s + (Number(p.sanitized?.overallConfidence) || 70), 0) /
            partResults.length
        )
      : 70;

  const finalSec = totalDurationSec > 0 ? Math.round(totalDurationSec) : 0;
  const partSummaries = partResults
    .map(
      (p, i) =>
        `Parte ${i + 1} (${formatSecShort(p.startSec)}–${formatSecShort(p.endSec)}): ${
          p.sanitized?.summary || 'analisada'
        }`
    )
    .join(' | ');

  return {
    estimatedTotalScore: totalScore,
    totalTimeFormatted: formatSecShort(finalSec),
    totalTimeSeconds: finalSec,
    overallConfidence: avgConf,
    summary: `Análise consolidada em ${partResults.length} partes — ${partSummaries}`.slice(0, 1200),
    trajectoryNotes: partResults
      .map((p) => p.sanitized?.trajectoryNotes)
      .filter(Boolean)
      .join(' ')
      .slice(0, 600),
    mechanismNotes: partResults
      .map((p) => p.sanitized?.mechanismNotes)
      .filter(Boolean)
      .join(' ')
      .slice(0, 600),
    missionsDetected: mergedMissions,
    usedGabarito: hasGabarito,
    trainingRulesApplied,
    partsAnalyzed: partResults.length,
    gabaritoWarning: hasGabarito
      ? undefined
      : 'Análise em partes feita sem fotos de gabarito (apenas com o Livro de Regras BIOGLOW). Confira e corrija qualquer erro antes de salvar.',
  };
}

// ==================== ASYNC ANALYSIS RUNNER ====================

async function runAnalysisJob(
  jobId: string,
  params: {
    uploadedFile?: { path: string; originalname: string; mimetype: string; size: number };
    legacyMediaInput?: string;
    rawMimeType?: string;
    missions: any[];
    informedMissions: string[];
    referenceBase: any[];
    referenceImages: any[];
    useServerGabarito?: boolean;
    splitMode?: 'auto' | 'parts' | 'single';
    clientTrainingExamples?: any[];
    preferredGeminiModel?: string;
    apiKey: string;
  }
) {
  const job = analysisJobs.get(jobId);
  if (!job) return;

  const tempFilesToCleanup: string[] = [];
  if (params.uploadedFile?.path) tempFilesToCleanup.push(params.uploadedFile.path);
  const remoteFilesToDelete: string[] = [];

  const aiClient = createServerGeminiClient(params.apiKey);

  const updateJob = (patch: Partial<AnalysisJobState>) => {
    const current = analysisJobs.get(jobId);
    if (!current || current.stage === 'cancelled') return;
    analysisJobs.set(jobId, { ...current, ...patch, updatedAt: Date.now() });
  };

  try {
    let detectedMime = params.rawMimeType || params.uploadedFile?.mimetype || 'video/mp4';
    const isVideoUpload = Boolean(params.uploadedFile) && detectedMime.startsWith('video/');

    const cleanedInformed: string[] = Array.isArray(params.informedMissions)
      ? params.informedMissions.map((c: any) => String(c).trim().toUpperCase()).filter(Boolean)
      : [];

    const activeMissionsToAnalyze =
      cleanedInformed.length > 0
        ? params.missions.filter((m: any) =>
            cleanedInformed.includes(String(m.code).toUpperCase())
          )
        : params.missions;

    const allowedCodesList: string[] = activeMissionsToAnalyze.map((m: any) =>
      String(m.code).toUpperCase()
    );

    // Resolve gabarito photos from request or disk cache; cap concisely to keep latency & tokens fast
    let rawRefImages = Array.isArray(params.referenceImages) ? params.referenceImages : [];
    if (rawRefImages.length === 0 && params.useServerGabarito !== false) {
      rawRefImages = buildReferenceImagesFromStored(readStoredGabarito(), allowedCodesList);
    }

    const refImageCap = cleanedInformed.length > 0 ? 8 : 5;
    const relevantRefImages = rawRefImages
      .filter((r: any) => allowedCodesList.includes(String(r?.missionCode || '').toUpperCase()))
      .slice(0, refImageCap);

    const referenceParts: any[] = [];
    if (relevantRefImages.length > 0) {
      referenceParts.push({
        text: 'FOTOS DO GABARITO DA EQUIPE (use para comparar o estado final):',
      });

      for (const refImg of relevantRefImages) {
        if (!refImg?.base64) continue;
        let refMime = 'image/jpeg';
        let refData = String(refImg.base64);
        if (refData.includes(';base64,')) {
          const split = refData.split(';base64,');
          refMime = split[0].replace('data:', '') || 'image/jpeg';
          refData = split[1];
        }
        referenceParts.push({
          text: `[GABARITO] ${refImg.missionCode} | Pasta: "${refImg.tierLabel}" | Pontos: ${refImg.points}`,
        });
        referenceParts.push({
          inlineData: {
            mimeType: refMime,
            data: refData,
          },
        });
      }
    }

    const hasGabarito = relevantRefImages.length > 0;

    // Load REAL persisted team training feedback
    const allTraining =
      Array.isArray(params.clientTrainingExamples) && params.clientTrainingExamples.length > 0
        ? mergeAndWriteTrainingExamples(params.clientTrainingExamples)
        : readTrainingExamples();
    const relevantTraining = allTraining
      .filter(
        (t) =>
          t.missionCode === 'GERAL' || allowedCodesList.includes(t.missionCode.toUpperCase())
      )
      .slice(0, 12);

    const trainingParts: any[] = [];
    let trainingPromptSection = '';

    if (relevantTraining.length > 0) {
      const lines = relevantTraining.map(
        (t, i) =>
          `${i + 1}. [${t.missionCode}] Erro: "${t.aiPredictedSummary}" -> Correto: "${t.expectedSummary}"${
            t.userExplanation ? ` | Regra: ${t.userExplanation}` : ''
          }`
      );
      trainingPromptSection = `
*** APRENDIZADO DA EQUIPE (OBRIGATÓRIO) ***:
${lines.join('\n')}
`;

      let visualSnapsAdded = 0;
      for (const t of relevantTraining) {
        if (t.snapshotBase64 && visualSnapsAdded < 1) {
          let snapMime = 'image/jpeg';
          let snapData = t.snapshotBase64;
          if (snapData.includes(';base64,')) {
            const sp = snapData.split(';base64,');
            snapMime = sp[0].replace('data:', '') || 'image/jpeg';
            snapData = sp[1];
          }
          trainingParts.push({
            text: `[EXEMPLO DE CORREÇÃO] ${t.missionCode}: ${t.expectedSummary}. ${t.userExplanation}`,
          });
          trainingParts.push({
            inlineData: {
              mimeType: snapMime,
              data: snapData,
            },
          });
          visualSnapsAdded++;
        }
      }
    }

    const scopeInstruction =
      cleanedInformed.length > 0
        ? `O OPERADOR INFORMOU APENAS: [${cleanedInformed.join(', ')}]. Avalie EXCLUSIVAMENTE estas missões.`
        : `MODO AUTOMÁTICO ANTI-ALUCINAÇÃO:
1. Todos os 15 modelos LEGO ficam no tapete. Modelo parado ao fundo NÃO conta!
2. SÓ inclua em "missionsDetected" se o robô REALMENTE tocou/alterou aquele modelo no vídeo.
3. NUNCA inclua M10 automaticamente.`;

    const gabaritoNote = hasGabarito
      ? `GABARITO ATIVO (${relevantRefImages.length} fotos anexadas): compare estado final com as fotos.`
      : `SEM GABARITO: avalie pelo guia abaixo sem dar bônus sem evidência visível.`;

    // Compact 1-line-per-mission rules summary (~8x smaller token footprint -> faster AI response)
    const compactMissionsGuide = activeMissionsToAnalyze
      .map(
        (m: any) =>
          `${m.code} (${m.name}, válidos:[${(m.validScores || [0, m.maxScore]).join(',')}]): ${
            m.visualGuide || m.description || ''
          }`
      )
      .join('\n');

    const buildPromptForMedia = (segmentNote = '') => `
Árbitro FLL (Temporada BIOGLOW).
${segmentNote ? `TRECHO: ${segmentNote}\n` : ''}${scopeInstruction}
${gabaritoNote}
${trainingPromptSection}
REGRAS DAS MISSÕES:
${compactMissionsGuide}

DETALHES CRÍTICOS:
- M01: Drone fora do tapete = 20 pts; + peça vermelha LiDAR dentro da caixinha = 30 pts.
- M02: Haste verde curva centro-esquerda (NÃO confundir com M08 trepadeira). 1=10, 2=20, 3=30 pts.
`;

    // Helper: build Gemini mediaPart (inlineData <= 10 MB, Files API > 10 MB)
    const buildMediaPartFromFile = async (
      filePath: string,
      sizeBytes: number,
      mimeType: string,
      displayName: string
    ) => {
      if (sizeBytes <= 10 * 1024 * 1024) {
        const buf = await fs.promises.readFile(filePath);
        return {
          inlineData: {
            mimeType,
            data: buf.toString('base64'),
          },
        };
      }

      const remoteFile = await aiClient.files.upload({
        file: filePath,
        config: {
          mimeType,
          displayName,
        },
      });
      if (!remoteFile?.name) {
        throw new Error('Falha ao registrar vídeo na API de Arquivos do Gemini.');
      }
      remoteFilesToDelete.push(remoteFile.name);
      const activeFile = await waitForGeminiFileActive(aiClient, remoteFile.name, 60000);
      return {
        fileData: {
          fileUri: activeFile.uri,
          mimeType: activeFile.mimeType || mimeType,
        },
      };
    };

    // Helper: run Gemini inference with fast timeouts, multi-model 503 failover, and clean 400 fallback
    const runGeminiOnMediaPart = async (
      mediaPart: any,
      promptText: string,
      progressBase: number,
      stepPrefix: string,
      options: { isMultiPart?: boolean; pinnedModel?: string } = {}
    ): Promise<{ parsedData: any; successfulModel: string }> => {
      const multimodalParts = [
        ...referenceParts,
        ...trainingParts,
        { text: 'MÍDIA DO ROUND:' },
        mediaPart,
        { text: promptText },
      ];

      const discovered = await discoverAvailableGeminiModels(params.apiKey);
      const prefModel =
        params.preferredGeminiModel && params.preferredGeminiModel !== 'auto'
          ? String(params.preferredGeminiModel).trim()
          : '';
      const rawPool = options.pinnedModel
        ? [options.pinnedModel, ...discovered.filter((m) => m !== options.pinnedModel)]
        : prefModel
        ? [prefModel, ...discovered.filter((m) => m !== prefModel)]
        : discovered;
      const isVideoMedia = String(
        mediaPart?.inlineData?.mimeType || mediaPart?.fileData?.mimeType || ''
      ).startsWith('video/');
      const filteredPool = isVideoMedia
        ? rawPool.filter((m) => !m.startsWith('gemma-'))
        : rawPool;
      const baseModels = Array.from(new Set(filteredPool)).slice(0, 6);

      const perModelTimeoutMs = options.isMultiPart ? 38000 : 50000;
      let lastError: any = null;
      const attemptErrors: string[] = [];
      let sawTransient503 = false;

      const tryServerModel = async (
        modelCandidate: string,
        pct: number,
        statusMessage: string
      ): Promise<{ parsedData: any; successfulModel: string }> => {
        if (analysisJobs.get(jobId)?.stage === 'cancelled') {
          throw new Error('ABORTED');
        }

        updateJob({
          stage: 'analyzing_ai',
          progress: Math.min(96, pct),
          message: statusMessage,
        });

        const isGemma = modelCandidate.startsWith('gemma-');

        const buildRequestConfig = (includeAdvancedParams: boolean) => {
          if (isGemma) {
            return { temperature: 0.1 };
          }
          const cfg: any = {
            systemInstruction: `Você é um árbitro rigoroso da FLL (BIOGLOW). Retorne estritamente JSON válido. Nunca invente missões não executadas no vídeo. Códigos permitidos: [${allowedCodesList.join(', ')}].`,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                estimatedTotalScore: { type: Type.NUMBER },
                totalTimeFormatted: { type: Type.STRING },
                totalTimeSeconds: { type: Type.NUMBER },
                overallConfidence: { type: Type.NUMBER },
                summary: { type: Type.STRING },
                trajectoryNotes: { type: Type.STRING },
                mechanismNotes: { type: Type.STRING },
                missionsDetected: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      missionCode: { type: Type.STRING },
                      status: { type: Type.STRING },
                      estimatedScore: { type: Type.NUMBER },
                      timestampEstimate: { type: Type.STRING },
                      evidenceDescription: { type: Type.STRING },
                      confidence: { type: Type.NUMBER },
                    },
                    required: ['missionCode', 'status', 'estimatedScore', 'evidenceDescription'],
                  },
                },
              },
              required: [
                'estimatedTotalScore',
                'totalTimeFormatted',
                'totalTimeSeconds',
                'overallConfidence',
                'summary',
                'trajectoryNotes',
                'mechanismNotes',
                'missionsDetected',
              ],
            },
          };

          if (includeAdvancedParams) {
            const targetRes = options.isMultiPart
              ? MediaResolution.MEDIA_RESOLUTION_LOW
              : MediaResolution.MEDIA_RESOLUTION_MEDIUM;
            if (modelCandidate === 'gemini-4-hydrogen' || modelCandidate === 'gemini-3.8-flash') {
              cfg.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
              cfg.mediaResolution = targetRes;
            } else if (modelCandidate === 'gemini-3.1-flash-lite') {
              cfg.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
              cfg.mediaResolution = targetRes;
            }
          }
          return cfg;
        };

        const partsToSend = isGemma
          ? [
              ...referenceParts,
              ...trainingParts,
              { text: 'MÍDIA DO ROUND:' },
              mediaPart,
              {
                text: `Você é um árbitro rigoroso da FLL (BIOGLOW). Códigos permitidos: [${allowedCodesList.join(', ')}].\n${promptText}\nResponda SOMENTE com JSON válido contendo: estimatedTotalScore, totalTimeFormatted, totalTimeSeconds, overallConfidence, summary, trajectoryNotes, mechanismNotes, missionsDetected.`,
              },
            ]
          : multimodalParts;

        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(
            () =>
              reject(
                new Error(
                  `Tempo limite (${Math.round(perModelTimeoutMs / 1000)}s) no modelo ${modelCandidate}`
                )
              ),
            perModelTimeoutMs
          )
        );

        let response: any;
        try {
          const generatePromise = aiClient.models.generateContent({
            model: modelCandidate,
            contents: { parts: partsToSend },
            config: buildRequestConfig(true),
          });
          response = await Promise.race([generatePromise, timeoutPromise]);
        } catch (firstErr: any) {
          const firstMsg = String(firstErr?.message || '');
          const isArgError =
            !isGemma &&
            (firstMsg.includes('INVALID_ARGUMENT') ||
              firstMsg.includes('400') ||
              firstMsg.toLowerCase().includes('thinking') ||
              firstMsg.toLowerCase().includes('mediaresolution'));

          if (!isArgError) throw firstErr;

          const retryPromise = aiClient.models.generateContent({
            model: modelCandidate,
            contents: { parts: partsToSend },
            config: buildRequestConfig(false),
          });
          response = await Promise.race([retryPromise, timeoutPromise]);
        }

        const rawJson = (response.text ?? '{}')
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();
        let parsedData: any;
        try {
          parsedData = JSON.parse(rawJson);
        } catch {
          const m = rawJson.match(/\{[\s\S]*\}/);
          if (!m) throw new Error('Resposta fora do formato JSON esperado.');
          parsedData = JSON.parse(m[0]);
        }
        console.log(`[FrancoDroid AI] Sucesso (${stepPrefix}) com ${modelCandidate}!`);
        return { parsedData, successfulModel: modelCandidate };
      };

      for (let i = 0; i < baseModels.length; i++) {
        if (analysisJobs.get(jobId)?.stage === 'cancelled') {
          throw new Error('ABORTED');
        }
        const modelCandidate = baseModels[i];
        try {
          return await tryServerModel(
            modelCandidate,
            progressBase + i * 2,
            `${stepPrefix} (${modelCandidate})...`
          );
        } catch (err: any) {
          lastError = err;
          const msg = extractGeminiRawErrorText(err);
          attemptErrors.push(`${modelCandidate}: ${msg}`);
          console.warn(`[FrancoDroid AI] Falha (${stepPrefix}) ${modelCandidate}:`, msg);
          if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
            break;
          }
          if (isTransientServerOverload(err)) {
            sawTransient503 = true;
            if (i < baseModels.length - 1) {
              updateJob({
                stage: 'analyzing_ai',
                progress: Math.min(95, progressBase + i * 2 + 1),
                message: `Modelo ${modelCandidate} ocupado (503) — alternando para ${baseModels[i + 1]}...`,
              });
              await new Promise((r) => setTimeout(r, 1200));
            }
          }
        }
      }

      if (sawTransient503 && analysisJobs.get(jobId)?.stage !== 'cancelled') {
        const retryQueue = [...baseModels]
          .sort((a, b) => (a.includes('lite') ? 0 : 1) - (b.includes('lite') ? 0 : 1))
          .slice(0, 2);

        updateJob({
          stage: 'analyzing_ai',
          progress: Math.min(95, progressBase + 4),
          message: 'Servidores Gemini com pico temporário (503). Aguardando 2,5s para nova tentativa...',
        });
        await new Promise((r) => setTimeout(r, 2500));

        for (let j = 0; j < retryQueue.length; j++) {
          if (analysisJobs.get(jobId)?.stage === 'cancelled') {
            throw new Error('ABORTED');
          }
          const retryModel = retryQueue[j];
          try {
            return await tryServerModel(
              retryModel,
              progressBase + 6 + j,
              `Tentando novamente (${retryModel})...`
            );
          } catch (retryErr: any) {
            lastError = retryErr;
            const retryMsg = extractGeminiRawErrorText(retryErr);
            attemptErrors.push(`${retryModel} (retry): ${retryMsg}`);
            if (j < retryQueue.length - 1 && isTransientServerOverload(retryErr)) {
              await new Promise((r) => setTimeout(r, 1400));
            }
          }
        }
      }

      if (attemptErrors.length > 1) {
        const non404 = attemptErrors.find((e) => !e.includes('404') && !e.includes('NOT_FOUND'));
        if (non404) {
          throw new Error(non404);
        }
      }
      throw lastError || new Error('Falha ao analisar mídia com a IA.');
    };

    const allowedSanitizeList = activeMissionsToAnalyze.map((m: any) => ({
      code: String(m.code),
      maxScore: Number(m.maxScore) || 30,
      validScores: Array.isArray(m.validScores) ? m.validScores : undefined,
    }));

    let finalAnalysisPayload: any = null;

    if (params.uploadedFile) {
      let probedDuration = 0;

      if (isVideoUpload) {
        updateJob({
          stage: 'optimizing',
          progress: 30,
          message: 'Verificando integridade e duração do vídeo...',
        });
        const probe = await probeVideoWithFfprobe(params.uploadedFile.path);
        if (!probe || !probe.hasVideo) {
          throw new Error(
            'Este arquivo não possui trilha de vídeo válida ou está corrompido. Regrave em MP4 padrão.'
          );
        }
        probedDuration = probe.durationSec || 0;
      }

      const splitMode = params.splitMode || 'auto';
      const shouldSplitInitially =
        isVideoUpload &&
        probedDuration > 18 &&
        (splitMode === 'parts' || (splitMode === 'auto' && probedDuration > 40));

      const analyzeInParts = async (targetDurationSec: number) => {
        // For <= 85s videos (including 1-minute HEVC/.mov), extract ONE crisp 3x3 JPEG storyboard via FFmpeg first!
        if (targetDurationSec <= 85) {
          updateJob({
            stage: 'optimizing',
            progress: 36,
            message: `Gerando painel cronológico leve (${formatSecShort(targetDurationSec)})...`,
          });
          const sb = await extractStoryboardWithFfmpeg(params.uploadedFile!.path, targetDurationSec);
          if (sb) {
            tempFilesToCleanup.push(sb.filePath);
            const sbBuf = await fs.promises.readFile(sb.filePath);
            const sbPart = {
              inlineData: {
                mimeType: 'image/jpeg',
                data: sbBuf.toString('base64'),
              },
            };
            const { parsedData, successfulModel } = await runGeminiOnMediaPart(
              sbPart,
              buildPromptForMedia(
                `Painel cronológico 3x3 (9 quadros) do vídeo completo (${formatSecShort(targetDurationSec)}). Leia da esquerda para direita, de cima para baixo.`
              ),
              50,
              'Analisando painel do vídeo',
              { isMultiPart: true }
            );
            const sanitized = sanitizeAnalysisOutput(
              parsedData,
              allowedSanitizeList,
              hasGabarito,
              relevantTraining.length,
              cleanedInformed
            );
            if (sanitized.totalTimeSeconds === 0) {
              sanitized.totalTimeSeconds = Math.round(targetDurationSec);
              sanitized.totalTimeFormatted = formatSecShort(targetDurationSec);
            }
            return {
              modelUsed: successfulModel,
              merged: sanitized,
            };
          }
        }

        updateJob({
          stage: 'optimizing',
          progress: 36,
          message: `Dividindo vídeo (${formatSecShort(targetDurationSec)}) em partes leves...`,
        });

        const segLen = targetDurationSec <= 45 ? Math.max(15, Math.ceil(targetDurationSec / 2) + 2) : 30;
        const segments = await splitVideoIntoSegmentsWithFfmpeg(
          params.uploadedFile!.path,
          targetDurationSec,
          segLen,
          2
        );
        segments.forEach((s) => tempFilesToCleanup.push(s.filePath));

        if (segments.length === 0) {
          throw new Error(
            'Não foi possível dividir este formato de vídeo no servidor. Tente cortar um trecho pelo Cortador Integrado.'
          );
        }

        const partResults: Array<{ startSec: number; endSec: number; sanitized: any }> = [];
        let lastModelUsed = '';
        let partialInterruptionMsg = '';

        const processOneSegment = async (seg: VideoSegmentSpec, pinnedModel?: string) => {
          const partLabel = `Parte ${seg.index + 1}/${segments.length} (${formatSecShort(seg.startSec)}–${formatSecShort(seg.endSec)})`;
          const progressBase = 44 + Math.round((seg.index / segments.length) * 46);
          const segMediaPart = await buildMediaPartFromFile(
            seg.filePath,
            seg.sizeBytes,
            'video/mp4',
            `part_${seg.index + 1}.mp4`
          );

          const { parsedData, successfulModel } = await runGeminiOnMediaPart(
            segMediaPart,
            buildPromptForMedia(
              `${partLabel} de ${formatSecShort(targetDurationSec)}.`
            ),
            progressBase,
            `Analisando ${partLabel}`,
            { isMultiPart: true, pinnedModel }
          );

          const sanitized = sanitizeAnalysisOutput(
            parsedData,
            allowedSanitizeList,
            hasGabarito,
            relevantTraining.length,
            cleanedInformed
          );
          return {
            successfulModel,
            result: { startSec: seg.startSec, endSec: seg.endSec, sanitized },
          };
        };

        // Run Part 1 first to discover and pin the fastest working Gemini model
        const firstRes = await processOneSegment(segments[0]);
        lastModelUsed = firstRes.successfulModel;
        partResults.push(firstRes.result);

        // Run remaining Parts 2..N sequentially with brief cooldown to avoid concurrent 503/429 spikes on free keys
        const remainingSegments = segments.slice(1);
        for (let b = 0; b < remainingSegments.length; b++) {
          if (analysisJobs.get(jobId)?.stage === 'cancelled') return null;
          await new Promise((r) => setTimeout(r, 750));
          if (analysisJobs.get(jobId)?.stage === 'cancelled') return null;

          const seg = remainingSegments[b];
          updateJob({
            stage: 'analyzing_ai',
            progress: Math.min(92, 52 + Math.round(((b + 1) / segments.length) * 40)),
            message: `Analisando Parte ${seg.index + 1} de ${segments.length} (${lastModelUsed})...`,
          });

          try {
            const segRes = await processOneSegment(seg, lastModelUsed);
            lastModelUsed = segRes.successfulModel;
            partResults.push(segRes.result);
          } catch (segErr: any) {
            const errMsg = formatFriendlyGeminiError(segErr);
            partialInterruptionMsg = `Partes analisadas: ${partResults.length}/${segments.length} (trecho interrompido: ${errMsg})`;
            console.warn('[FrancoDroid AI] Parte falhou após partes anteriores:', errMsg);
          }
        }

        partResults.sort((a, b) => a.startSec - b.startSec);
        const merged = mergePartAnalyses(
          partResults,
          targetDurationSec,
          hasGabarito,
          relevantTraining.length
        );
        if (partialInterruptionMsg) {
          merged.gabaritoWarning = merged.gabaritoWarning
            ? `${partialInterruptionMsg} · ${merged.gabaritoWarning}`
            : partialInterruptionMsg;
        }

        return {
          modelUsed: lastModelUsed || 'gemini-3.8-flash',
          merged,
        };
      };

      if (shouldSplitInitially) {
        const resParts = await analyzeInParts(probedDuration);
        if (!resParts) return;
        finalAnalysisPayload = {
          id: `ai_${Date.now()}`,
          analyzedAt: new Date().toISOString(),
          modelUsed: resParts.modelUsed,
          ...resParts.merged,
        };
      } else {
        let activeFilePath = params.uploadedFile.path;
        let activeSizeBytes = params.uploadedFile.size;

        if (isVideoUpload && (activeSizeBytes > 800 * 1024 || detectedMime !== 'video/mp4')) {
          updateJob({
            stage: 'optimizing',
            progress: 38,
            message: `Otimizando vídeo (${(activeSizeBytes / (1024 * 1024)).toFixed(1)} MB) para envio rápido...`,
          });

          const opt = await optimizeVideoWithFfmpeg(activeFilePath, probedDuration);
          if (analysisJobs.get(jobId)?.stage === 'cancelled') return;

          if (opt && opt.sizeBytes < activeSizeBytes * 0.95) {
            tempFilesToCleanup.push(opt.outputPath);
            activeFilePath = opt.outputPath;
            activeSizeBytes = opt.sizeBytes;
            detectedMime = 'video/mp4';
            console.log(
              `[FrancoDroid FFmpeg] Vídeo otimizado: ${(params.uploadedFile.size / (1024 * 1024)).toFixed(1)} MB -> ${(activeSizeBytes / (1024 * 1024)).toFixed(2)} MB`
            );
          }
        }

        if (activeSizeBytes > 10 * 1024 * 1024) {
          updateJob({
            stage: 'uploading_gemini',
            progress: 50,
            message: `Enviando vídeo (${(activeSizeBytes / (1024 * 1024)).toFixed(1)} MB) para a API Gemini...`,
          });
        }

        const mediaPart = await buildMediaPartFromFile(
          activeFilePath,
          activeSizeBytes,
          detectedMime,
          params.uploadedFile.originalname || 'fll_round_media'
        );

        try {
          const { parsedData, successfulModel } = await runGeminiOnMediaPart(
            mediaPart,
            buildPromptForMedia(),
            60,
            'Analisando vídeo com IA'
          );

          const sanitized = sanitizeAnalysisOutput(
            parsedData,
            allowedSanitizeList,
            hasGabarito,
            relevantTraining.length,
            cleanedInformed
          );

          if (probedDuration > 0 && sanitized.totalTimeSeconds === 0) {
            sanitized.totalTimeSeconds = Math.round(probedDuration);
            sanitized.totalTimeFormatted = formatSecShort(probedDuration);
          }

          finalAnalysisPayload = {
            id: `ai_${Date.now()}`,
            analyzedAt: new Date().toISOString(),
            modelUsed: successfulModel,
            ...sanitized,
          };
        } catch (singleErr: any) {
          const msgLower = String(singleErr?.message || '').toLowerCase();
          const canAutoFallbackSplit =
            isVideoUpload &&
            probedDuration >= 10 &&
            splitMode !== 'single' &&
            !msgLower.includes('api_key_invalid') &&
            !msgLower.includes('permission_denied') &&
            (msgLower.includes('token') ||
              msgLower.includes('payload') ||
              msgLower.includes('too large') ||
              msgLower.includes('413') ||
              msgLower.includes('503') ||
              msgLower.includes('unavailable') ||
              msgLower.includes('high demand') ||
              msgLower.includes('tempo limite') ||
              msgLower.includes('resource_exhausted') ||
              msgLower.includes('429'));

          if (!canAutoFallbackSplit) {
            throw singleErr;
          }

          console.log('[FrancoDroid AI] Fallback automático: dividindo vídeo em partes menores...');
          const resParts = await analyzeInParts(probedDuration);
          if (!resParts) return;
          finalAnalysisPayload = {
            id: `ai_${Date.now()}`,
            analyzedAt: new Date().toISOString(),
            modelUsed: resParts.modelUsed,
            ...resParts.merged,
          };
        }
      }
    } else if (params.legacyMediaInput) {
      let base64Data = String(params.legacyMediaInput);
      if (base64Data.includes(';base64,')) {
        const parts = base64Data.split(';base64,');
        detectedMime = parts[0].replace('data:', '') || detectedMime;
        base64Data = parts[1];
      }
      const mediaPart = {
        inlineData: {
          mimeType: detectedMime,
          data: base64Data,
        },
      };
      const { parsedData, successfulModel } = await runGeminiOnMediaPart(
        mediaPart,
        buildPromptForMedia(),
        60,
        'Analisando imagem com IA'
      );
      const sanitized = sanitizeAnalysisOutput(
        parsedData,
        allowedSanitizeList,
        hasGabarito,
        relevantTraining.length,
        cleanedInformed
      );
      finalAnalysisPayload = {
        id: `ai_${Date.now()}`,
        analyzedAt: new Date().toISOString(),
        modelUsed: successfulModel,
        ...sanitized,
      };
    }

    if (analysisJobs.get(jobId)?.stage === 'cancelled') return;

    updateJob({
      stage: 'done',
      progress: 100,
      message: 'Análise concluída!',
      analysis: finalAnalysisPayload,
    });
  } catch (err: any) {
    if (err?.message === 'ABORTED') return;
    console.error('[FrancoDroid AI Job Error]:', err);
    updateJob({
      stage: 'error',
      progress: 0,
      message: 'Erro na análise',
      error: formatFriendlyGeminiError(err),
    });
  } finally {
    for (const f of tempFilesToCleanup) {
      fs.promises.unlink(f).catch(() => {});
    }
    for (const rf of remoteFilesToDelete) {
      aiClient.files.delete({ name: rf }).catch(() => {});
    }
  }
}

// ==================== CHUNKED UPLOAD ENDPOINTS (BYPASSES PROXY BODY LIMITS) ====================

app.post('/api/ai/upload/init', (req: Request, res: Response): void => {
  try {
    const fileName = String(req.body?.fileName || 'video.mp4').slice(0, 140);
    const mimeType = String(req.body?.mimeType || 'video/mp4').slice(0, 80);
    const uploadId = `upl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const filePath = path.join(uploadDir, `${uploadId}.bin`);
    fs.writeFileSync(filePath, Buffer.alloc(0));

    pendingUploads.set(uploadId, {
      uploadId,
      filePath,
      fileName,
      mimeType,
      totalBytesReceived: 0,
      createdAt: Date.now(),
    });

    res.json({ success: true, uploadId });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Erro ao preparar envio em partes.' });
  }
});

app.post(
  '/api/ai/upload/chunk',
  (req: Request, res: Response, next: NextFunction) => {
    upload.single('chunk')(req, res, (err: any) => {
      if (err) {
        res.status(400).json({ error: err?.message || 'Erro ao receber pedaço do vídeo.' });
        return;
      }
      next();
    });
  },
  async (req: Request, res: Response): Promise<void> => {
    const tempChunkPath = req.file?.path;
    try {
      const uploadId = String(req.body?.uploadId || '').trim();
      const session = pendingUploads.get(uploadId);
      if (!session || !req.file) {
        if (tempChunkPath) fs.promises.unlink(tempChunkPath).catch(() => {});
        res.status(400).json({ error: 'Sessão de envio inválida ou expirada.' });
        return;
      }

      const chunkBuf = await fs.promises.readFile(req.file.path);
      const MAX_CHUNKED_UPLOAD_BYTES = 500 * 1024 * 1024;
      if (session.totalBytesReceived + chunkBuf.byteLength > MAX_CHUNKED_UPLOAD_BYTES) {
        if (tempChunkPath) fs.promises.unlink(tempChunkPath).catch(() => {});
        res.status(413).json({ error: 'O vídeo ultrapassa o limite máximo de 500 MB.' });
        return;
      }
      await fs.promises.appendFile(session.filePath, chunkBuf);
      session.totalBytesReceived += chunkBuf.byteLength;
      if (tempChunkPath) fs.promises.unlink(tempChunkPath).catch(() => {});

      res.json({
        success: true,
        receivedBytes: session.totalBytesReceived,
      });
    } catch (err: any) {
      if (tempChunkPath) fs.promises.unlink(tempChunkPath).catch(() => {});
      res.status(500).json({ error: err?.message || 'Falha ao gravar parte do vídeo.' });
    }
  }
);

// Multer middleware wrapper for direct small uploads
const handleMediaUpload = (req: Request, res: Response, next: NextFunction) => {
  if (req.is('multipart/form-data')) {
    upload.single('media')(req, res, (err: any) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({
            error:
              'O arquivo ultrapassa o limite de 100 MB. Use o Cortador de Vídeo integrado para recortar um trecho.',
          });
          return;
        }
        res.status(400).json({ error: err.message || 'Erro ao receber arquivo de mídia.' });
        return;
      }
      next();
    });
  } else {
    next();
  }
};

// Start Async AI Analysis Job (returns jobId immediately -> never hits 60s HTTP gateway timeout!)
app.post('/api/ai/analyze-mat', handleMediaUpload, (req: Request, res: Response): void => {
  let bodyPayload: any = req.body || {};
  if (typeof req.body?.payload === 'string') {
    try {
      bodyPayload = JSON.parse(req.body.payload);
    } catch {
      if (req.file?.path) fs.promises.unlink(req.file.path).catch(() => {});
      res.status(400).json({ error: 'Metadados da análise inválidos.' });
      return;
    }
  }

  const {
    uploadId = '',
    video,
    image,
    mimeType: rawMimeType,
    missions = [],
    informedMissions = [],
    referenceBase = [],
    referenceImages = [],
    useServerGabarito = true,
    splitMode = 'auto',
    clientTrainingExamples = [],
    preferredGeminiModel = 'auto',
    userApiKey = '',
  } = bodyPayload;

  let resolvedFile:
    | { path: string; originalname: string; mimetype: string; size: number }
    | undefined = req.file
    ? {
        path: req.file.path,
        originalname: req.file.originalname,
        mimetype: req.file.mimetype,
        size: req.file.size,
      }
    : undefined;

  if (!resolvedFile && uploadId) {
    const sess = pendingUploads.get(String(uploadId));
    if (sess && fs.existsSync(sess.filePath) && sess.totalBytesReceived > 0) {
      pendingUploads.delete(sess.uploadId);
      resolvedFile = {
        path: sess.filePath,
        originalname: sess.fileName,
        mimetype: sess.mimeType,
        size: sess.totalBytesReceived,
      };
    }
  }

  const legacyMediaInput = video || image;

  if (!resolvedFile && !legacyMediaInput) {
    res.status(400).json({ error: 'Nenhum vídeo ou foto foi enviado para análise.' });
    return;
  }

  const apiKey = (userApiKey && String(userApiKey).trim()) || process.env.GEMINI_API_KEY;
  if (!apiKey) {
    if (resolvedFile?.path) fs.promises.unlink(resolvedFile.path).catch(() => {});
    res.status(503).json({
      error: 'Nenhuma chave Gemini API configurada. Cole sua chave acima para analisar.',
    });
    return;
  }

  const jobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  analysisJobs.set(jobId, {
    jobId,
    stage: 'queued',
    progress: 28,
    message: 'Arquivo recebido! Preparando análise...',
    createdAt: Date.now(),
  });

  void runAnalysisJob(jobId, {
    uploadedFile: resolvedFile,
    legacyMediaInput,
    rawMimeType,
    missions,
    informedMissions,
    referenceBase,
    referenceImages,
    useServerGabarito,
    splitMode,
    clientTrainingExamples,
    preferredGeminiModel,
    apiKey,
  });

  res.status(202).json({
    success: true,
    jobId,
    stage: 'queued',
  });
});

// Poll Async AI Analysis Job Status
app.get('/api/ai/jobs/:jobId', (req: Request, res: Response): void => {
  const job = analysisJobs.get(req.params.jobId);
  if (!job) {
    res.status(404).json({ error: 'Trabalho de análise não encontrado ou expirado.' });
    return;
  }
  res.json(job);
});

// Cancel Async AI Analysis Job
app.delete('/api/ai/jobs/:jobId', (req: Request, res: Response): void => {
  const job = analysisJobs.get(req.params.jobId);
  if (job) {
    analysisJobs.set(req.params.jobId, {
      ...job,
      stage: 'cancelled',
      message: 'Análise cancelada pelo usuário.',
    });
  }
  res.json({ success: true });
});

// Universal Server-Side FFmpeg Keyframe Extraction (Rescues iPhone HEVC/.mov, MKV, AVI, WebM or black-frame browser decodes)
app.post('/api/video/extract-frames', handleMediaUpload, async (req: Request, res: Response): Promise<void> => {
  const resolvedUploadDir = path.resolve(uploadDir);
  let inputPath: string | null = null;

  try {
    const rawBody = req.body || {};
    const uploadId = String(rawBody.uploadId || '').trim();
    if (req.file?.path) {
      inputPath = req.file.path;
    } else if (uploadId) {
      const sess = pendingUploads.get(uploadId);
      if (sess) {
        const candidatePath = path.resolve(sess.filePath);
        if (
          candidatePath.startsWith(resolvedUploadDir + path.sep) &&
          fs.existsSync(candidatePath) &&
          sess.totalBytesReceived > 0
        ) {
          pendingUploads.delete(uploadId);
          inputPath = candidatePath;
        }
      }
    }

    if (!inputPath || !path.resolve(inputPath).startsWith(resolvedUploadDir + path.sep)) {
      res.status(400).json({ error: 'Nenhum vídeo válido foi enviado para extração.' });
      return;
    }

    const probe = await probeVideoWithFfprobe(inputPath);
    if (!probe || !probe.hasVideo) {
      res.status(422).json({
        error: 'Este arquivo não contém uma trilha de vídeo decodificável pelo FFmpeg.',
      });
      return;
    }

    const fallbackHintDur = Math.max(0, Number(rawBody.fallbackDurationSec) || 0);
    const measuredDur = await probeOrFallbackDuration(inputPath, probe);
    const totalDurationSec = Math.max(2, measuredDur || fallbackHintDur || 30);

    const trimStartSec = Math.max(0, Number(rawBody.trimStartSec) || 0);
    const rawTrimEnd = Number(rawBody.trimEndSec);
    const trimEndSec = isFinite(rawTrimEnd) && rawTrimEnd > trimStartSec ? rawTrimEnd : totalDurationSec;
    const rawMode = String(rawBody.captureMode || 'full_round') as CaptureAnalysisMode;

    const segments = computeVideoSegments({
      totalDurationSec,
      trimStartSec,
      trimEndSec,
      captureMode: rawMode,
    });

    const targetFrames = segments.length === 1 ? 12 : 8;
    const widthPx = segments.length === 1 ? 760 : 660;

    const extractedSegments: Array<{
      index: number;
      startSec: number;
      endSec: number;
      frames: Array<{ timestampSec: number; base64Data: string }>;
    }> = [];

    for (const seg of segments) {
      const frames = await extractSegmentFramesBatchFfmpeg(
        inputPath,
        seg,
        totalDurationSec,
        targetFrames,
        widthPx
      );
      extractedSegments.push({
        index: seg.index,
        startSec: seg.startSec,
        endSec: seg.endSec,
        frames,
      });
    }

    const totalExtracted = extractedSegments.reduce((acc, s) => acc + s.frames.length, 0);
    if (totalExtracted === 0) {
      res.status(422).json({
        error: 'O servidor FFmpeg não conseguiu extrair quadros válidos deste vídeo.',
      });
      return;
    }

    res.json({
      success: true,
      durationSec: Number(totalDurationSec.toFixed(2)),
      width: probe.width,
      height: probe.height,
      codecName: probe.codecName,
      segments: extractedSegments,
    });
  } catch (err: any) {
    console.error('[FrancoDroid /api/video/extract-frames]:', err?.message || err);
    res.status(500).json({
      error: err?.message || 'Erro interno ao processar vídeo no servidor FFmpeg.',
    });
  } finally {
    if (inputPath) {
      fs.promises.unlink(inputPath).catch(() => {});
    }
  }
});

// ==================== VIDEO-NATIVE ANALYSIS PIPELINE (REAL MP4 CLIPS + CRISP KEYFRAMES) ====================

app.post('/api/video/prepare-analysis', handleMediaUpload, async (req: Request, res: Response): Promise<void> => {
  const resolvedUploadDir = path.resolve(uploadDir);
  let inputPath: string | null = null;
  let sessionDir: string | null = null;

  try {
    const rawBody = req.body || {};
    const uploadId = String(rawBody.uploadId || '').trim();
    if (req.file?.path) {
      inputPath = req.file.path;
    } else if (uploadId) {
      const sess = pendingUploads.get(uploadId);
      if (sess) {
        const candidatePath = path.resolve(sess.filePath);
        if (
          candidatePath.startsWith(resolvedUploadDir + path.sep) &&
          fs.existsSync(candidatePath) &&
          sess.totalBytesReceived > 0
        ) {
          pendingUploads.delete(uploadId);
          inputPath = candidatePath;
        }
      }
    }

    if (!inputPath || !path.resolve(inputPath).startsWith(resolvedUploadDir + path.sep)) {
      res.status(400).json({ error: 'Nenhum vídeo válido foi enviado para preparo.' });
      return;
    }

    const probe = await probeVideoWithFfprobe(inputPath);
    if (!probe || !probe.hasVideo) {
      res.status(422).json({
        error: 'Este arquivo não contém uma trilha de vídeo decodificável.',
      });
      return;
    }

    const fallbackHintDur = Math.max(0, Number(rawBody.fallbackDurationSec) || 0);
    const measuredDur = await probeOrFallbackDuration(inputPath, probe);
    const totalDurationSec = Math.max(2, measuredDur || fallbackHintDur || 30);

    const trimStartSec = Math.max(0, Number(rawBody.trimStartSec) || 0);
    const rawTrimEnd = Number(rawBody.trimEndSec);
    const trimEndSec = isFinite(rawTrimEnd) && rawTrimEnd > trimStartSec ? rawTrimEnd : totalDurationSec;
    const rawMode = String(rawBody.captureMode || 'full_round') as CaptureAnalysisMode;

    const segmentsSpec = computeVideoSegments({
      totalDurationSec,
      trimStartSec,
      trimEndSec,
      captureMode: rawMode,
    });

    const sessionId = `vprep_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const candidateSessionDir = path.resolve(resolvedUploadDir, sessionId);
    if (!candidateSessionDir.startsWith(resolvedUploadDir + path.sep)) {
      res.status(500).json({ error: 'Erro ao criar diretório temporário seguro.' });
      return;
    }
    sessionDir = candidateSessionDir;
    fs.mkdirSync(sessionDir, { recursive: true });

    const preparedSegments = await mapWithConcurrency(segmentsSpec, 3, async (seg): Promise<PreparedVideoSegment> => {
      const clipSpan = Math.max(1.2, seg.endSec - seg.startSec);
      const mp4Path = path.resolve(sessionDir!, `seg_${seg.index}.mp4`);
      if (!mp4Path.startsWith(sessionDir! + path.sep)) {
        throw new Error('Caminho de segmento inválido.');
      }
      const targetFps = clipSpan <= 14 ? 4 : 3;

      let mp4SizeBytes = 0;
      try {
        await execFileAsync(
          'ffmpeg',
          [
            '-y',
            '-ss',
            Math.max(0, seg.startSec).toFixed(2),
            '-i',
            inputPath!,
            '-t',
            clipSpan.toFixed(2),
            '-vf',
            `scale='min(720,iw)':-2,fps=${targetFps}`,
            '-c:v',
            'libx264',
            '-preset',
            'ultrafast',
            '-crf',
            '25',
            '-pix_fmt',
            'yuv420p',
            '-an',
            '-movflags',
            '+faststart',
            mp4Path,
          ],
          { timeout: 45000 }
        );
        const st = await fs.promises.stat(mp4Path).catch(() => null);
        mp4SizeBytes = st && st.size > 1000 ? st.size : 0;
      } catch (err: any) {
        console.warn(`[FrancoDroid prepare-analysis] Falha MP4 seg ${seg.index}:`, err?.message);
        mp4SizeBytes = 0;
      }

      // Extract 6 crisp 960px chronological keyframes in 1 pass (kept on server for analyze-prepared-segment & on-demand fallback)
      const keyframes = await extractSegmentFramesBatchFfmpeg(inputPath!, seg, totalDurationSec, 6, 960);

      return {
        index: seg.index,
        startSec: seg.startSec,
        endSec: seg.endSec,
        mp4Path: mp4SizeBytes > 0 ? mp4Path : '',
        mp4SizeBytes,
        keyframes,
      };
    });

    const totalKeyframes = preparedSegments.reduce((s, seg) => s + seg.keyframes.length, 0);
    const totalClips = preparedSegments.filter((s) => s.mp4SizeBytes > 0).length;
    if (totalKeyframes === 0 && totalClips === 0) {
      fs.promises.rm(sessionDir, { recursive: true, force: true }).catch(() => {});
      res.status(422).json({ error: 'Não foi possível extrair clipe nem quadros válidos deste vídeo.' });
      return;
    }

    preparedVideoSessions.set(sessionId, {
      sessionId,
      sessionDir,
      durationSec: Number(totalDurationSec.toFixed(2)),
      width: probe.width,
      height: probe.height,
      codecName: probe.codecName,
      segments: preparedSegments,
      createdAt: Date.now(),
    });

    res.json({
      success: true,
      sessionId,
      durationSec: Number(totalDurationSec.toFixed(2)),
      width: probe.width,
      height: probe.height,
      codecName: probe.codecName,
      segments: preparedSegments.map((s) => ({
        index: s.index,
        startSec: s.startSec,
        endSec: s.endSec,
        hasVideoClip: s.mp4SizeBytes > 0,
        mp4SizeBytes: s.mp4SizeBytes,
        keyframeCount: s.keyframes.length,
        // Omit full-res JPEGs when MP4 is ready to keep response <10 KB; fallback fetches /api/video/prepared-frames on demand
        keyframes: s.mp4SizeBytes > 0 ? [] : s.keyframes,
      })),
    });
  } catch (err: any) {
    console.error('[FrancoDroid /api/video/prepare-analysis]:', err?.message || err);
    if (sessionDir) {
      fs.promises.rm(sessionDir, { recursive: true, force: true }).catch(() => {});
    }
    res.status(500).json({
      error: err?.message || 'Erro ao preparar vídeo para análise.',
    });
  } finally {
    if (inputPath) {
      fs.promises.unlink(inputPath).catch(() => {});
    }
  }
});

app.get('/api/video/prepared-frames/:sessionId/:segmentIndex', (req: Request, res: Response): void => {
  const sessionId = String(req.params.sessionId || '').trim();
  const segmentIndex = Number(req.params.segmentIndex);
  const session = preparedVideoSessions.get(sessionId);
  const seg = session?.segments.find((s) => s.index === segmentIndex);
  if (!session || !seg) {
    res.status(404).json({ error: 'Quadros da sessão expirados ou não encontrados.' });
    return;
  }
  res.json({
    sessionId,
    segmentIndex,
    keyframes: seg.keyframes,
  });
});

app.post('/api/ai/gemini/analyze-prepared-segment', async (req: Request, res: Response): Promise<void> => {
  const remoteFilesToDelete: string[] = [];
  let aiClient: GoogleGenAI | null = null;

  try {
    const useServerKey = Boolean(req.body?.useServerKey);
    const resolvedKey = resolveGeminiKeyFromRequest(useServerKey, req.body?.apiKey);
    if (!resolvedKey) {
      res.status(503).json({ error: 'Nenhuma chave Gemini configurada.', code: 503 });
      return;
    }

    const sessionId = String(req.body?.sessionId || '').trim();
    const segmentIndex = Number(req.body?.segmentIndex);
    const session = preparedVideoSessions.get(sessionId);
    const seg = session?.segments.find((s) => s.index === segmentIndex);
    if (!session || !seg) {
      res.status(404).json({
        error: 'Sessão de vídeo expirada ou segmento não encontrado. Reenvie o vídeo para analisar.',
        code: 404,
      });
      return;
    }

    const rawModel = String(req.body?.model || '').replace(/^models\//, '').trim();
    if (!/^[a-zA-Z0-9._:-]{2,100}$/.test(rawModel)) {
      res.status(400).json({ error: 'Nome de modelo Gemini inválido.', code: 400 });
      return;
    }
    const lowerModel = rawModel.toLowerCase();
    if (PROHIBITED_DEPRECATED_GEMINI_PREFIXES.some((p) => lowerModel === p || lowerModel.startsWith(`${p}-`))) {
      res.status(400).json({ error: `Modelo ${rawModel} descontinuado.`, code: 400 });
      return;
    }

    const allowedCodesList: string[] = Array.isArray(req.body?.allowedCodesList)
      ? req.body.allowedCodesList.map((c: any) => String(c).trim().toUpperCase()).filter(Boolean).slice(0, 20)
      : [];
    const rawCaptureMode = String(req.body?.captureMode || 'full_round').toLowerCase();
    const isExecutionMode = rawCaptureMode === 'execution' || rawCaptureMode === 'robot_action';
    const passMode = String(req.body?.passMode || 'pass2_audit');
    const promptText = String(req.body?.promptText || '').slice(0, 40000);
    const rawExtraParts =
      passMode === 'pass1_inventory'
        ? []
        : Array.isArray(req.body?.extraParts)
        ? req.body.extraParts.slice(0, 28)
        : [];

    aiClient = createServerGeminiClient(resolvedKey);
    const isGemma = rawModel.startsWith('gemma-');
    const resolvedUploadDir = path.resolve(uploadDir);

    let cachedInlineVideoBase64: string | null = null;
    let uploadedVideoUri: { uri: string; mimeType: string } | null = null;

    if (!isGemma && seg.mp4Path && fs.existsSync(seg.mp4Path)) {
      const resolvedMp4 = path.resolve(seg.mp4Path);
      if (!resolvedMp4.startsWith(resolvedUploadDir + path.sep)) {
        res.status(403).json({ error: 'Caminho de vídeo inválido.', code: 403 });
        return;
      }
      if (seg.mp4SizeBytes <= 9.5 * 1024 * 1024) {
        const videoBuf = await fs.promises.readFile(resolvedMp4);
        cachedInlineVideoBase64 = videoBuf.toString('base64');
      } else {
        const remoteFile = await aiClient.files.upload({
          file: resolvedMp4,
          config: {
            mimeType: 'video/mp4',
            displayName: `fll_seg_${seg.index}.mp4`,
          },
        });
        if (!remoteFile?.name) {
          throw new Error('Falha ao enviar trecho MP4 para a API de Arquivos Gemini.');
        }
        remoteFilesToDelete.push(remoteFile.name);
        const activeFile = await waitForGeminiFileActive(aiClient, remoteFile.name, 65000);
        if (!activeFile.uri) {
          throw new Error('Falha ao obter URI do trecho MP4 na API Gemini.');
        }
        uploadedVideoUri = {
          uri: activeFile.uri,
          mimeType: activeFile.mimeType || 'video/mp4',
        };
      }
    }

    const clipSpan = Math.max(1.2, seg.endSec - seg.startSec);
    const desiredVideoFps = clipSpan <= 14 ? 4 : 3;

    // Build parts placing the ACTUAL ROUND VIDEO + ALL 6 CRISP KEYFRAMES FIRST, before reference Gabarito photos
    const buildPartsForCall = (includeVideoMeta: boolean): any[] => {
      const parts: any[] = [];

      if (cachedInlineVideoBase64 || uploadedVideoUri) {
        parts.push({
          text: `VÍDEO REAL DO ROUND (${formatSecShort(seg.startSec)}–${formatSecShort(seg.endSec)}): observe o deslocamento completo do robô e as mudanças físicas reais no tapete e modelos LEGO entre o início e o fim:`,
        });
        const videoPart: any = cachedInlineVideoBase64
          ? { inlineData: { mimeType: 'video/mp4', data: cachedInlineVideoBase64 } }
          : { fileData: { fileUri: uploadedVideoUri!.uri, mimeType: uploadedVideoUri!.mimeType } };
        if (includeVideoMeta) {
          videoPart.videoMetadata = { fps: desiredVideoFps };
        }
        parts.push(videoPart);
      }

      seg.keyframes.forEach((kf, kIdx) => {
        const role =
          kIdx === 0
            ? 'INÍCIO'
            : kIdx === seg.keyframes.length - 1
            ? 'FIM DO TRECHO'
            : `MEIO ${kIdx}/${seg.keyframes.length - 2}`;
        parts.push({
          text: `QUADRO HD #${kIdx} (${kIdx + 1}/${seg.keyframes.length}) — ${role} (${formatSecShort(kf.timestampSec)}):`,
        });
        parts.push({ inlineData: { mimeType: 'image/jpeg', data: kf.base64Data } });
      });

      if (rawExtraParts.length > 0) {
        parts.push({
          text: 'MATERIAL DE APOIO / GABARITO DE REFERÊNCIA (EXEMPLOS ESTÁTICOS DE OUTRO MOMENTO — NÃO CONFUNDIR COM O VÍDEO ACIMA):',
        });
        for (const part of rawExtraParts) {
          if (part && typeof part.text === 'string') {
            parts.push({ text: part.text.slice(0, 12000) });
          } else if (
            part &&
            part.inlineData &&
            typeof part.inlineData.mimeType === 'string' &&
            typeof part.inlineData.data === 'string'
          ) {
            const mime = part.inlineData.mimeType.trim().toLowerCase();
            if (mime.startsWith('image/')) {
              parts.push({ inlineData: { mimeType: mime, data: part.inlineData.data } });
            }
          }
        }
      }

      parts.push({ text: promptText });
      return parts;
    };

    const modeClause = isExecutionMode
      ? 'MODO EXECUÇÃO DO ROBÔ: compare INÍCIO × MEIO × FIM nos quadros HD e no vídeo. Avalie SOMENTE missões que apareçam na mídia E que o robô/anexos realmente tocaram, moveram ou alteraram com mudança física comprovada. NUNCA pontue apenas porque o robô passou perto sem mudança visível da peça! NÃO inclua M10 intacta sem contato.'
      : 'MODO ROUND COMPLETO (TAPETE VISÍVEL): faça uma auditoria visual apenas das regiões visíveis no enquadramento (Oeste M01-M04, Centro/Árvore M05-M10, Leste M11-M12, Bases M13-M15). Só inclua M10 se a aranha/caramujo estiverem realmente visíveis na câmera. Missões fora da câmera NÃO devem ser inventadas.';

    const buildConfig = (advanced: boolean) => {
      if (isGemma) return { temperature: 0.1 };
      if (passMode === 'pass1_inventory') {
        const pass1Cfg: any = {
          temperature: 0.1,
          systemInstruction: `Você está na ETAPA 1 (INVENTÁRIO VISUAL RESTRITO — SEM GABARITO). Assista ao vídeo e quadros HD #0..#${Math.max(0, seg.keyframes.length - 1)} e liste EXCLUSIVAMENTE as missões dentre [${allowedCodesList.join(', ')}] que REALMENTE aparecem na imagem. Proibido adivinhar missões fora do enquadramento.`,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              robotActionsObserved: { type: Type.ARRAY, items: { type: Type.STRING } },
              matZonesAudit: { type: Type.STRING },
              outOfFrameZones: { type: Type.ARRAY, items: { type: Type.STRING } },
              visibleMissions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    missionCode: { type: Type.STRING },
                    visibility: { type: Type.STRING },
                    matRegion: { type: Type.STRING },
                    frameIndex: { type: Type.NUMBER },
                    boundingBox: { type: Type.ARRAY, items: { type: Type.NUMBER } },
                    initialObservation: { type: Type.STRING },
                  },
                  required: ['missionCode', 'visibility', 'initialObservation'],
                },
              },
            },
            required: ['robotActionsObserved', 'matZonesAudit', 'visibleMissions'],
          },
        };
        if (advanced) {
          pass1Cfg.mediaResolution = MediaResolution.MEDIA_RESOLUTION_HIGH;
        }
        return pass1Cfg;
      }

      const cfg: any = {
        temperature: 0.1,
        systemInstruction: `Você é o Árbitro Chefe oficial da FIRST LEGO League (Temporada BIOGLOW), analisando o VÍDEO REAL + quadros HD cronológicos #0..#${Math.max(0, seg.keyframes.length - 1)} deste trecho. ${modeClause}
REGRAS ANTI-ALUCINAÇÃO CRÍTICAS:
1. PROIBIDO INVENTAR MISSÕES: só avalie missões com evidência visual suficiente na mídia. Se não aparece na câmera, não inclua (ou marque visibility="not_visible", status="not_visible", score=0 se solicitada).
2. PROXIMIDADE NÃO PONTUA: passar perto de uma missão NÃO concede pontos sem evidência visual de alteração física do modelo (comparando QUADRO INICIAL vs FIM ou observando estado final claro).
3. Se o chassi tapou parte do movimento mas a peça mudou de posição no QUADRO FINAL, pontue com base na mudança visível. Se a peça final continuar obstruída ou borrada, use status="inconclusive" (score=0, needsVerification=true).
4. Compare obrigatoriamente com os gabaritos visuais anexos (posição, altura, orientação) e preencha gabaritoComparisonNotes, gabaritoComparisonStatus, boundingBox e frameIndex (0..${Math.max(0, seg.keyframes.length - 1)}).
Códigos válidos: [${allowedCodesList.join(', ')}]. Retorne estritamente JSON válido.`,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            robotActionsObserved: {
              type: Type.ARRAY,
              description:
                'Cronologia observada do trajeto do robô e alterações físicas reais nos modelos.',
              items: { type: Type.STRING },
            },
            matZonesAudit: {
              type: Type.STRING,
              description:
                'Auditoria apenas das regiões visíveis vs regiões fora do enquadramento.',
            },
            estimatedTotalScore: { type: Type.NUMBER },
            totalTimeFormatted: { type: Type.STRING },
            totalTimeSeconds: { type: Type.NUMBER },
            overallConfidence: { type: Type.NUMBER },
            summary: { type: Type.STRING },
            trajectoryNotes: { type: Type.STRING },
            mechanismNotes: { type: Type.STRING },
            missionsDetected: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  missionCode: { type: Type.STRING },
                  status: { type: Type.STRING },
                  visibility: { type: Type.STRING },
                  matRegion: { type: Type.STRING },
                  frameIndex: { type: Type.NUMBER },
                  boundingBox: { type: Type.ARRAY, items: { type: Type.NUMBER } },
                  estimatedScore: { type: Type.NUMBER },
                  timestampEstimate: { type: Type.STRING },
                  evidenceDescription: { type: Type.STRING },
                  conditionsMet: {
                    type: Type.ARRAY,
                    description: 'Condições visuais objetivas cumpridas nesta missão conforme o Livro BIOGLOW.',
                    items: { type: Type.STRING },
                  },
                  conditionsNotMet: {
                    type: Type.ARRAY,
                    description: 'Condições não cumpridas ou restrições violadas observadas.',
                    items: { type: Type.STRING },
                  },
                  uncertainties: {
                    type: Type.ARRAY,
                    description: 'Oclusões, dúvidas visuais ou limites difíceis de confirmar pela câmera.',
                    items: { type: Type.STRING },
                  },
                  referenceUsed: {
                    type: Type.STRING,
                    description: 'Referência do gabarito ou regra do livro comparada.',
                  },
                  gabaritoComparisonNotes: {
                    type: Type.STRING,
                  },
                  gabaritoComparisonStatus: {
                    type: Type.STRING,
                  },
                  equipmentTouching: {
                    type: Type.BOOLEAN,
                  },
                  improvementSuggestion: {
                    type: Type.STRING,
                  },
                  confidence: { type: Type.NUMBER },
                  needsVerification: { type: Type.BOOLEAN },
                  verificationQuestion: { type: Type.STRING },
                  ruleReference: { type: Type.STRING },
                },
                required: ['missionCode', 'status', 'visibility', 'estimatedScore', 'evidenceDescription'],
              },
            },
          },
          required: ['robotActionsObserved', 'matZonesAudit', 'estimatedTotalScore', 'missionsDetected', 'summary'],
        },
      };
      if (advanced) {
        cfg.mediaResolution = MediaResolution.MEDIA_RESOLUTION_HIGH;
        if (rawModel.includes('4-hydrogen') || (rawModel.includes('3.5-flash') && !rawModel.includes('lite'))) {
          cfg.thinkingConfig = { thinkingLevel: ThinkingLevel.MEDIUM };
        } else if (
          rawModel.includes('flash-lite') ||
          rawModel.includes('3.1-flash') ||
          rawModel.includes('3-flash') ||
          rawModel.includes('3.8-flash') ||
          rawModel.includes('3.7-flash')
        ) {
          cfg.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }
      }
      return cfg;
    };

    const timeoutMs = rawModel.includes('3.8-flash') || rawModel.includes('3.7-flash') ? 45000 : 80000;
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`Tempo limite (${Math.round(timeoutMs / 1000)}s) no modelo ${rawModel}`)), timeoutMs)
    );

    let response: any;
    try {
      response = await Promise.race([
        aiClient.models.generateContent({
          model: rawModel,
          contents: { parts: buildPartsForCall(!isGemma) },
          config: buildConfig(true),
        }),
        timeoutPromise,
      ]);
    } catch (firstErr: any) {
      const msg = String(firstErr?.message || '').toLowerCase();
      if (
        !isGemma &&
        (msg.includes('invalid_argument') ||
          msg.includes('400') ||
          msg.includes('thinking') ||
          msg.includes('mediaresolution') ||
          msg.includes('videometadata') ||
          msg.includes('fps'))
      ) {
        response = await Promise.race([
          aiClient.models.generateContent({
            model: rawModel,
            contents: { parts: buildPartsForCall(false) },
            config: buildConfig(false),
          }),
          timeoutPromise,
        ]);
      } else {
        throw firstErr;
      }
    }

    const rawResponseText = String(response?.text || '').trim();
    if (!rawResponseText) {
      throw new Error(`Modelo ${rawModel} retornou resposta vazia.`);
    }
    const parsedData = extractJsonObjectSafe(rawResponseText);
    const extractedList = extractRawMissionsArray(parsedData);
    if (!parsedData || typeof parsedData !== 'object') {
      throw new Error(`Modelo ${rawModel} retornou JSON inválido.`);
    }
    if (!Array.isArray(parsedData.missionsDetected)) {
      if (extractedList.length > 0 || Array.isArray(parsedData.missions) || Array.isArray(parsedData.detectedMissions)) {
        parsedData.missionsDetected = extractedList;
      } else {
        throw new Error(`Modelo ${rawModel} retornou JSON incompleto sem lista de missões.`);
      }
    }

    res.json({
      parsedData,
      model: rawModel,
      usedVideoClip: Boolean(!isGemma && seg.mp4Path),
      usedServerKey: resolvedKey === (process.env.GEMINI_API_KEY || '').trim(),
    });
  } catch (err: any) {
    const rawMsg = extractGeminiRawErrorText(err);
    const statusFromErr = Number(err?.status || err?.code || 0);
    let httpStatus = statusFromErr >= 400 && statusFromErr < 600 ? statusFromErr : 0;
    if (!httpStatus) {
      const lower = rawMsg.toLowerCase();
      if (lower.includes('401') || lower.includes('403') || lower.includes('api_key_invalid') || lower.includes('permission_denied')) {
        httpStatus = 401;
      } else if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota')) {
        httpStatus = 429;
      } else if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand') || lower.includes('tempo limite')) {
        httpStatus = 503;
      } else if (lower.includes('404') || lower.includes('not_found')) {
        httpStatus = 404;
      } else if (lower.includes('413') || lower.includes('too large') || lower.includes('payload') || lower.includes('token count')) {
        httpStatus = 413;
      } else {
        httpStatus = 500;
      }
    }
    res.status(httpStatus).json({
      error: rawMsg || 'Falha ao analisar clipe de vídeo no Gemini.',
      code: httpStatus,
    });
  } finally {
    if (aiClient) {
      for (const rf of remoteFilesToDelete) {
        aiClient.files.delete({ name: rf }).catch(() => {});
      }
    }
  }
});

// Explicit API 404 JSON guard so /api/* routes never fall through to Vite/static middleware (preventing 405/HTML leaks)
app.all('/api/*', (req: Request, res: Response) => {
  res.status(404).json({
    error: `Rota de API não encontrada (${req.method} ${req.path}).`,
    code: 404,
  });
});

// Configure Vite middleware in development or serve static in production
async function startServer() {
  if (!isProd) {
    // Replace any lingering VitePWA dev-sw.js in user browsers so stale cached JS never persists
    app.get('/dev-sw.js', (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.type('application/javascript').send(`
        self.addEventListener('install', () => self.skipWaiting());
        self.addEventListener('activate', (event) => {
          event.waitUntil(
            caches.keys()
              .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
              .then(() => self.registration.unregister())
              .then(() => self.clients.matchAll({ type: 'window' }))
              .then((clients) => clients.forEach((client) => client.navigate(client.url)))
          );
        });
      `);
    });
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('sw.js') || filePath.endsWith('registerSW.js') || filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          }
        },
      })
    );
    app.get('*', (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, () => {
    console.log(
      `FrancoDroid FLL Analytics rodando na porta ${PORT} [env=${isProd ? 'prod' : 'dev'}]`
    );
  });
}

startServer();
