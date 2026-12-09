import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AiKeySlot,
  buildFailoverRouteQueue,
  computeVideoSegments,
  detectAiProviderFromKey,
  mergeSegmentAnalyses,
} from './aiFailoverPlan';
import {
  applyRulebookConsistencyChecks,
  buildRulebookRefereePromptSection,
  DEFAULT_BIOGLOW_RULEBOOK,
} from '../data/bioglowRulebook';

test('detectAiProviderFromKey accurately identifies Gemini, Groq, and OpenRouter keys', () => {
  assert.equal(detectAiProviderFromKey('AIzaSyFakeKey123456789'), 'gemini');
  assert.equal(detectAiProviderFromKey('gsk_abc123456789xyz'), 'groq');
  assert.equal(detectAiProviderFromKey('sk-or-v1-abc123456789'), 'openrouter');
  assert.equal(detectAiProviderFromKey('unknown-key-format'), 'gemini');
});

test('computeVideoSegments optimizes windows across robot_action and final_mat modes', () => {
  // Short clip <= 55s stays 1 part
  const shortRun = computeVideoSegments({
    totalDurationSec: 45,
    captureMode: 'robot_action',
  });
  assert.equal(shortRun.length, 1);
  assert.equal(shortRun[0].startSec, 0);
  assert.equal(shortRun[0].endSec, 45);

  // 2-minute FLL round splits into 3 lightweight parts with overlap
  const twoMinRun = computeVideoSegments({
    totalDurationSec: 120,
    captureMode: 'robot_action',
  });
  assert.equal(twoMinRun.length, 3);
  assert.equal(twoMinRun[0].startSec, 0);
  assert.equal(twoMinRun[2].endSec, 120);
  assert.ok(twoMinRun[1].startSec < twoMinRun[0].endSec, 'expected small overlap between parts');

  // Instant trim window narrows segments cleanly without re-encoding
  const trimmedRun = computeVideoSegments({
    totalDurationSec: 150,
    trimStartSec: 40,
    trimEndSec: 80,
    captureMode: 'robot_action',
  });
  assert.equal(trimmedRun.length, 1);
  assert.equal(trimmedRun[0].startSec, 40);
  assert.equal(trimmedRun[0].endSec, 80);

  // Final mat mode from a 120s video focuses only on closing 14s
  const finalOnly = computeVideoSegments({
    totalDurationSec: 120,
    captureMode: 'final_mat',
  });
  assert.equal(finalOnly.length, 1);
  assert.equal(finalOnly[0].startSec, 106);
  assert.equal(finalOnly[0].endSec, 120);
});

test('buildFailoverRouteQueue keeps sticky working route first and pushes cooled-down routes behind backups', () => {
  const slots: AiKeySlot[] = [
    { id: 1, label: 'Chave Principal', apiKey: 'AIzaPrimary', provider: 'gemini', autoDetected: true },
    { id: 2, label: 'Chave Reserva 1', apiKey: 'AIzaBackupGem', provider: 'gemini', autoDetected: true },
    { id: 3, label: 'Chave Reserva 2', apiKey: 'sk-or-backup', provider: 'openrouter', autoDetected: true },
  ];

  const modelsBySlotId = {
    1: ['gemini-2.5-flash', 'gemini-3.1-flash-lite-preview'],
    2: ['gemini-2.5-flash-lite', 'gemma-3-27b-it'],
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

  assert.equal(queue[0].routeKey, 'slot2:gemini:gemini-2.5-flash-lite');
  assert.equal(queue[1].routeKey, 'slot2:gemini:gemma-3-27b-it');
  assert.equal(queue[2].routeKey, 'slot3:openrouter:google/gemma-3-27b-it:free');
  // Cooled down Slot 1 models go to the tail as last-resort retries
  assert.equal(queue[3].slotId, 1);
  assert.equal(queue[4].slotId, 1);
});

test('mergeSegmentAnalyses deduplicates overlapping missions, sums total, and keeps verification flags', () => {
  const merged = mergeSegmentAnalyses(
    [
      {
        startSec: 0,
        endSec: 45,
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
        startSec: 43.2,
        endSec: 90,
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
});

test('BIOGLOW rulebook prompt injection and consistency checks catch solo M07, M14 floor-touch, and M15 docks', () => {
  const prompt = buildRulebookRefereePromptSection(
    DEFAULT_BIOGLOW_RULEBOOK,
    { m13: 'mina', m14: 'fazenda', m15: 'cidade' },
    ['M10', 'M13', 'M14', 'M15']
  );
  assert.match(prompt, /M15.*CIDADE/i);
  assert.match(prompt, /Claraboia totalmente instalada/i);
  assert.match(prompt, /Estado Inicial/i);
  assert.match(prompt, /needsVerification/i);

  const m07Solo = applyRulebookConsistencyChecks(
    {
      missionCode: 'M07',
      estimatedScore: 30,
      evidenceDescription: 'Fungo estendido na mesa da equipe',
    },
    { m13: 'auto', m14: 'auto', m15: 'auto' }
  );
  assert.equal(m07Solo.needsVerification, true);

  const m14Ambiguous = applyRulebookConsistencyChecks(
    {
      missionCode: 'M14',
      estimatedScore: 20,
      evidenceDescription: 'Duas sementes colocadas dentro da estação',
    },
    { m13: 'auto', m14: 'fazenda', m15: 'auto' }
  );
  assert.equal(m14Ambiguous.needsVerification, true);

  const m15AutoBonus = applyRulebookConsistencyChecks(
    {
      missionCode: 'M15',
      estimatedScore: 40,
      evidenceDescription: 'Todos os 3 itens concluídos',
    },
    { m13: 'auto', m14: 'auto', m15: 'auto' }
  );
  assert.equal(m15AutoBonus.needsVerification, true);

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
