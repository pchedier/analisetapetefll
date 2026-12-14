import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AiKeySlot,
  buildFailoverRouteQueue,
  computeVideoSegments,
  detectAiProviderFromKey,
  extractRawMissionsArray,
  hasObservedMatActivityOrChanges,
  mergeSegmentAnalyses,
  normalizeCaptureMode,
  normalizeConfidencePercent,
  normalizeMissionCode,
  parseScoreNumber,
} from './aiFailoverPlan';
import {
  applyRulebookConsistencyChecks,
  BIOGLOW_MAT_SPATIAL_MAP,
  buildRulebookRefereePromptSection,
  DEFAULT_BIOGLOW_RULEBOOK,
} from '../data/bioglowRulebook';

test('detectAiProviderFromKey accurately identifies Gemini, Groq, and OpenRouter keys', () => {
  assert.equal(detectAiProviderFromKey('AIzaSyFakeKey123456789'), 'gemini');
  assert.equal(detectAiProviderFromKey('gsk_abc123456789xyz'), 'groq');
  assert.equal(detectAiProviderFromKey('sk-or-v1-abc123456789'), 'openrouter');
  assert.equal(detectAiProviderFromKey('unknown-key-format'), 'gemini');
});

test('normalizeCaptureMode maps legacy and current mode keys cleanly', () => {
  assert.equal(normalizeCaptureMode('full_round'), 'full_round');
  assert.equal(normalizeCaptureMode('final_mat'), 'full_round');
  assert.equal(normalizeCaptureMode('execution'), 'execution');
  assert.equal(normalizeCaptureMode('robot_action'), 'execution');
});

test('computeVideoSegments covers full >1-minute videos cleanly in lean chunks across full_round and execution', () => {
  // Short clip <= 22s stays 1 part
  const shortRun = computeVideoSegments({
    totalDurationSec: 20,
    captureMode: 'execution',
  });
  assert.equal(shortRun.length, 1);
  assert.equal(shortRun[0].startSec, 0);
  assert.equal(shortRun[0].endSec, 20);

  // 72s (>1 min) video splits cleanly into 4 ~18s parts with overlap
  const seventyTwoSec = computeVideoSegments({
    totalDurationSec: 72,
    captureMode: 'full_round',
  });
  assert.equal(seventyTwoSec.length, 4);
  assert.equal(seventyTwoSec[0].startSec, 0);
  assert.equal(seventyTwoSec[3].endSec, 72);
  assert.ok(seventyTwoSec[1].startSec < seventyTwoSec[0].endSec, 'expected overlap');

  // 2m30s (150s) official round splits into 9 lean parts covering entire round
  const fullRound150 = computeVideoSegments({
    totalDurationSec: 150,
    captureMode: 'full_round',
  });
  assert.equal(fullRound150.length, 9);
  assert.equal(fullRound150[0].startSec, 0);
  assert.equal(fullRound150[8].endSec, 150);

  // 4-minute long practice video (240s) splits cleanly into <=20s parts (14 parts)
  const fourMinVideo = computeVideoSegments({
    totalDurationSec: 240,
    captureMode: 'execution',
  });
  assert.equal(fourMinVideo.length, 14);
  assert.equal(fourMinVideo[0].startSec, 0);
  assert.equal(fourMinVideo[13].endSec, 240);

  // 10-minute long video (600s) caps at 24 parts covering full 0..600s without exceeding chunk limits
  const tenMinVideo = computeVideoSegments({
    totalDurationSec: 600,
    captureMode: 'full_round',
  });
  assert.equal(tenMinVideo.length, 24);
  assert.equal(tenMinVideo[0].startSec, 0);
  assert.equal(tenMinVideo[23].endSec, 600);

  // Instant trim window narrows segments cleanly without re-encoding
  const trimmedRun = computeVideoSegments({
    totalDurationSec: 150,
    trimStartSec: 40,
    trimEndSec: 60,
    captureMode: 'execution',
  });
  assert.equal(trimmedRun.length, 1);
  assert.equal(trimmedRun[0].startSec, 40);
  assert.equal(trimmedRun[0].endSec, 60);
});

test('buildFailoverRouteQueue keeps sticky working route first, skips disabled slots, and pushes cooled-down routes behind backups', () => {
  const slots: AiKeySlot[] = [
    { id: 1, label: 'Chave Principal', apiKey: 'AIzaPrimary', provider: 'gemini', autoDetected: true, enabled: true },
    { id: 2, label: 'Chave Reserva 1', apiKey: 'AIzaBackupGem', provider: 'gemini', autoDetected: true, enabled: true },
    { id: 3, label: 'Chave Reserva 2', apiKey: 'sk-or-backup', provider: 'openrouter', autoDetected: true, enabled: false },
  ];

  const modelsBySlotId = {
    1: ['gemini-2.5-flash', 'gemini-3.1-flash-lite-preview'],
    2: ['gemini-2.5-flash-lite', 'gemma-4-31b-it'],
    3: ['google/gemma-3-27b-it:free'],
  };

  // Suppose Slot 1's models both cooled down (503/429) and Slot 2's lite worked on Part 1 -> sticky!
  const cooled = new Set(['slot1:gemini:gemini-2.5-flash', 'slot1:gemini:gemini-3.1-flash-lite-preview']);
  const queue = buildFailoverRouteQueue({
    slots,
    modelsBySlotId,
    stickyRouteKey: 'slot2:gemini:gemini-2.5-flash-lite',
    isCooledDown: (k) => cooled.has(k),
  });

  // Disabled Slot 3 is completely omitted
  assert.equal(queue.some((q) => q.slotId === 3), false);
  assert.equal(queue[0].routeKey, 'slot2:gemini:gemini-2.5-flash-lite');
  assert.equal(queue[1].routeKey, 'slot2:gemini:gemma-4-31b-it');
  // Cooled down Slot 1 models go to the tail as last-resort retries
  assert.equal(queue[2].slotId, 1);
  assert.equal(queue[3].slotId, 1);
});

test('mergeSegmentAnalyses preserves missions & tracks modelsUsedHistory when swapping providers mid-round', () => {
  const merged = mergeSegmentAnalyses(
    [
      {
        startSec: 0,
        endSec: 45,
        successfulModel: 'Chave 1 (gemini:gemini-3.5-flash)',
        sanitized: {
          estimatedTotalScore: 50,
          totalTimeFormatted: '00:45',
          totalTimeSeconds: 45,
          overallConfidence: 82,
          summary: 'M01 e M02 iniciadas',
          trajectoryNotes: 'Saída oeste',
          mechanismNotes: 'Garra',
          usedGabarito: true,
          trainingRulesApplied: 1,
          missionsDetected: [
            {
              missionCode: 'M01',
              status: 'partial',
              estimatedScore: 20,
              evidenceDescription: 'Drone levantado',
              confidence: 80,
            },
            {
              missionCode: 'M02',
              status: 'completed',
              estimatedScore: 30,
              evidenceDescription: '3 sementes soltas',
              confidence: 90,
            },
          ],
        },
      },
      {
        startSec: 43,
        endSec: 90,
        successfulModel: 'Chave 2 (openrouter:qwen/qwen2.5-vl-72b-instruct:free)',
        sanitized: {
          estimatedTotalScore: 60,
          totalTimeFormatted: '01:30',
          totalTimeSeconds: 90,
          overallConfidence: 88,
          summary: 'Bônus M01 + M08 concluída',
          trajectoryNotes: 'Centro',
          mechanismNotes: 'Braço',
          usedGabarito: true,
          trainingRulesApplied: 1,
          missionsDetected: [
            {
              missionCode: 'M01',
              status: 'completed',
              estimatedScore: 30,
              evidenceDescription: 'Drone levantado + LiDAR vermelho',
              confidence: 92,
            },
            {
              missionCode: 'M08',
              status: 'completed',
              estimatedScore: 30,
              evidenceDescription: 'Trepadeira próxima ao tapete',
              confidence: 68,
              needsVerification: true,
              verificationQuestion: 'A trepadeira encosta no tapete?',
              ruleReference: 'M08 — Trepadeira tocando o tapete',
            },
          ],
        },
      },
    ],
    90,
    true,
    1
  );

  // M01 upgraded to 30, M02 kept at 30, M08 added 30 -> 90 pts
  assert.equal(merged.estimatedTotalScore, 90);
  assert.equal(merged.missionsDetected.length, 3);
  assert.equal(merged.missionsDetected.find((m) => m.missionCode === 'M01')?.estimatedScore, 30);
  const m08 = merged.missionsDetected.find((m) => m.missionCode === 'M08');
  assert.equal(m08?.needsVerification, true);
  assert.match(m08?.verificationQuestion || '', /tapete/i);
  assert.equal(merged.partsAnalyzed, 2);
  assert.deepEqual(merged.modelsUsedHistory, [
    'Chave 1 (gemini:gemini-3.5-flash)',
    'Chave 2 (openrouter:qwen/qwen2.5-vl-72b-instruct:free)',
  ]);
});

test('BIOGLOW spatial map, Full Round vs Execution rules, and consistency checks behave strictly', () => {
  assert.match(BIOGLOW_MAT_SPATIAL_MAP, /OESTE/i);
  assert.match(BIOGLOW_MAT_SPATIAL_MAP, /BASES INTERCAMBIÁVEIS/i);

  const fullRoundPrompt = buildRulebookRefereePromptSection(
    DEFAULT_BIOGLOW_RULEBOOK,
    { m13: 'mina', m14: 'fazenda', m15: 'cidade' },
    ['M10', 'M13', 'M14', 'M15'],
    'full_round'
  );
  assert.match(fullRoundPrompt, /ROUND COMPLETO/i);
  assert.match(fullRoundPrompt, /M15.*CIDADE/i);
  assert.match(fullRoundPrompt, /MAPA DE POSIÇÕES/i);
  assert.match(fullRoundPrompt, /needsVerification/i);

  const execPrompt = buildRulebookRefereePromptSection(
    DEFAULT_BIOGLOW_RULEBOOK,
    { m13: 'mina', m14: 'fazenda', m15: 'cidade' },
    ['M10', 'M13', 'M14', 'M15'],
    'execution'
  );
  assert.match(execPrompt, /MODO EXECUÇÃO/i);
  assert.match(execPrompt, /NUNCA inclua missões fora do quadro ou intocadas/i);

  // Untouched M10 flagged in execution mode, accepted cleanly when intact in full_round mode
  const m10InExec = applyRulebookConsistencyChecks(
    {
      missionCode: 'M10',
      estimatedScore: 20,
      evidenceDescription: 'Aranha e caracol permanecem intactos no local inicial',
    },
    { m13: 'auto', m14: 'auto', m15: 'auto' },
    'execution'
  );
  assert.equal(m10InExec.needsVerification, true);

  const m10InFull = applyRulebookConsistencyChecks(
    {
      missionCode: 'M10',
      estimatedScore: 20,
      evidenceDescription: 'Aranha e caracol permanecem intactos no local inicial',
    },
    { m13: 'auto', m14: 'auto', m15: 'auto' },
    'full_round'
  );
  assert.equal(Boolean(m10InFull.needsVerification), false);

  const m15ExplicitCity = applyRulebookConsistencyChecks(
    {
      missionCode: 'M15',
      estimatedScore: 40,
      evidenceDescription: 'Cobertura, claraboia e escotilha concluídas',
    },
    { m13: 'mina', m14: 'fazenda', m15: 'cidade' }
  );
  assert.equal(m15ExplicitCity.needsVerification, false);
  assert.match(m15ExplicitCity.ruleReference || '', /Cidade/i);
});

test('normalizeMissionCode handles shorthand, underscores, brackets, titles, and bare numbers cleanly', () => {
  assert.equal(normalizeMissionCode('M01'), 'M01');
  assert.equal(normalizeMissionCode('m1'), 'M01');
  assert.equal(normalizeMissionCode('M08_Emaranhado'), 'M08');
  assert.equal(normalizeMissionCode('[M04]'), 'M04');
  assert.equal(normalizeMissionCode('M04 - Folhas da Sorte'), 'M04');
  assert.equal(normalizeMissionCode('Missão 8'), 'M08');
  assert.equal(normalizeMissionCode('Missao01'), 'M01');
  assert.equal(normalizeMissionCode('15'), 'M15');
  assert.equal(normalizeMissionCode('GERAL'), 'GERAL');
});

test('parseScoreNumber, normalizeConfidencePercent, and extractRawMissionsArray handle model output variations', () => {
  assert.equal(parseScoreNumber(30), 30);
  assert.equal(parseScoreNumber('30 pts'), 30);
  assert.equal(parseScoreNumber('+20 pontos'), 20);
  assert.equal(parseScoreNumber('10,5'), 10.5);
  assert.equal(parseScoreNumber(undefined), 0);

  assert.equal(normalizeConfidencePercent(0.95), 95);
  assert.equal(normalizeConfidencePercent(1), 100);
  assert.equal(normalizeConfidencePercent(88), 88);
  assert.equal(normalizeConfidencePercent('0.82'), 82);
  assert.equal(normalizeConfidencePercent(undefined, 72), 72);

  assert.equal(extractRawMissionsArray({ missionsDetected: [{ missionCode: 'M01' }] }).length, 1);
  assert.equal(extractRawMissionsArray({ missions: [{ missionCode: 'M02' }] }).length, 1);
  assert.equal(extractRawMissionsArray({ detectedMissions: [{ missionCode: 'M03' }] }).length, 1);
  assert.equal(extractRawMissionsArray({}).length, 0);
});

test('hasObservedMatActivityOrChanges flags narrative contradictions when missionsDetected is empty', () => {
  assert.equal(
    hasObservedMatActivityOrChanges({
      robotActionsObserved: [
        'O robô vermelho está parado próximo à M01 e M02.',
        'O robô branco/preto aparece na zona Leste próximo às bases M13-M15.',
      ],
      matZonesAudit: 'Movimentação entre Launch Oeste e bases Leste.',
      summary: 'Robô se deslocou da zona oeste para leste.',
    }),
    true
  );

  assert.equal(
    hasObservedMatActivityOrChanges({
      robotActionsObserved: ['Nenhum movimento observado na gravação; o robô permaneceu completamente imóvel durante todo o trecho.'],
      summary: 'Sem atividade na mesa.',
    }),
    false
  );
});

