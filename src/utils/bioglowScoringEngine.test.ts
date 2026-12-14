import test from 'node:test';
import assert from 'node:assert/strict';
import { computeReportTotals, evaluateMissionStageB, reconcileScopedMissions } from './bioglowScoringEngine';
import { buildIndexedGabaritoMap, MISSION_VISUAL_CHECKLISTS, selectGabaritoReferencesForMissions } from '../data/gabaritoKnowledge';
import { mergeSegmentAnalyses } from './aiFailoverPlan';

test('Stage B overrides 0-pt AI estimate when M01 visual conditions are fulfilled', () => {
  const scored = evaluateMissionStageB({
    missionCode: 'M01',
    status: 'failed',
    visibility: 'visible',
    estimatedScore: 0,
    confidence: 82,
    conditionsMet: [
      'O drone não está mais tocando o tapete',
      'Mapa LiDAR completamente invertido com marcador vermelho dentro da área',
    ],
    evidenceDescription: 'Drone levantado fora do tapete e placa LiDAR invertida.',
  });

  assert.equal(scored.estimatedScore, 30);
  assert.equal(scored.status, 'completed');
  assert.equal(scored.scoreConflictResolved, true);
  assert.ok(scored.criteriaApplied.length >= 2);
});

test('Stage B blocks M01 LiDAR bonus when drone still touches mat and blocks M03 rock bonus when flag stays up', () => {
  const m01Blocked = evaluateMissionStageB({
    missionCode: 'M01',
    visibility: 'visible',
    estimatedScore: 10,
    conditionsMet: ['Mapa LiDAR invertido com marcador vermelho na área'],
    conditionsNotMet: ['Drone ainda está tocando o tapete'],
    evidenceDescription: 'LiDAR invertido, mas drone permanece no tapete.',
  });
  assert.equal(m01Blocked.estimatedScore, 0);
  assert.equal(m01Blocked.status, 'failed');

  const m03Blocked = evaluateMissionStageB({
    missionCode: 'M03',
    visibility: 'visible',
    estimatedScore: 10,
    conditionsMet: ['Pedra devolvida à posição inicial'],
    conditionsNotMet: ['Bandeira de pesquisa permanece erguida'],
    evidenceDescription: 'Rocha voltou mas bandeira não foi baixada.',
  });
  assert.equal(m03Blocked.estimatedScore, 0);
  assert.equal(m03Blocked.status, 'failed');
});

test('Stage B resolves 0-pt conflict on M02 seed detachment from narrative conditions', () => {
  const scored = evaluateMissionStageB({
    missionCode: 'M02',
    visibility: 'visible',
    estimatedScore: 0,
    conditionsMet: ['2 sementes soltas fora do pendúnculo verde'],
    evidenceDescription: 'Duas sementes caíram do pendúnculo após impacto do anexo.',
  });

  assert.equal(scored.estimatedScore, 20);
  assert.equal(scored.status, 'partial');
  assert.equal(scored.scoreConflictResolved, true);
});

test('Stage B enforces M04 cricket penalty (0 pts if cricket fell out of habitat)', () => {
  const scored = evaluateMissionStageB({
    missionCode: 'M04',
    visibility: 'visible',
    estimatedScore: 30,
    conditionsMet: ['2 folhas removidas fora do ninho'],
    conditionsNotMet: ['Grilo-esperança saiu do habitat e caiu fora'],
    evidenceDescription: 'Duas folhas removidas, porém o grilo saiu do habitat.',
  });

  assert.equal(scored.estimatedScore, 0);
  assert.equal(scored.status, 'failed');
  assert.equal(scored.scoreConflictResolved, true);
});

test('Stage B enforces equipment touching restriction on M05/M09/M15', () => {
  const m05Touched = evaluateMissionStageB({
    missionCode: 'M05',
    visibility: 'visible',
    estimatedScore: 20,
    equipmentTouching: true,
    conditionsMet: ['Raiz completamente estendida'],
    evidenceDescription: 'Raiz estendida mas o anexo do robô permanece encostado no modelo.',
  });
  assert.equal(m05Touched.estimatedScore, 0);
  assert.equal(m05Touched.status, 'failed');
  assert.equal(m05Touched.scoreConflictResolved, true);
});

test('Stage B rejects proximity-only claims without observable physical state change', () => {
  const proxOnly = evaluateMissionStageB({
    missionCode: 'M08',
    visibility: 'visible',
    estimatedScore: 30,
    conditionsMet: [],
    evidenceDescription: 'O robô passou perto da árvore M08 durante o trajeto.',
  });
  assert.equal(proxOnly.estimatedScore, 0);
  assert.equal(proxOnly.status, 'inconclusive');
  assert.equal(proxOnly.needsVerification, true);
});

test('Stage B enforces Visibility Gate (not_visible stays 0 pts with standard message, distinct from failed)', () => {
  const nv = evaluateMissionStageB({
    missionCode: 'M12',
    visibility: 'not_visible',
    status: 'not_visible',
    estimatedScore: 30,
    evidenceDescription: 'Fora do enquadramento desta foto.',
  });
  assert.equal(nv.status, 'not_visible');
  assert.equal(nv.visibility, 'not_visible');
  assert.equal(nv.estimatedScore, 0);
  assert.equal(nv.scoreJustification, 'NÃO VISÍVEL — SEM EVIDÊNCIA VISUAL SUFICIENTE');
  assert.equal(nv.needsVerification, false);
});

test('Stage B keeps M05 mutually exclusive partial vs complete (20 pts max, never 30)', () => {
  const scored = evaluateMissionStageB({
    missionCode: 'M05',
    estimatedScore: 30,
    conditionsMet: ['A raiz está completamente estendida até o limite'],
    evidenceDescription: 'Raiz completamente estendida.',
  });

  assert.equal(scored.estimatedScore, 20);
  assert.equal(scored.status, 'completed');
});

test('Stage B enforces M06 ant touching prerequisite', () => {
  const blocked = evaluateMissionStageB({
    missionCode: 'M06',
    estimatedScore: 20,
    conditionsMet: ['2 fragmentos de folha dentro do ninho'],
    conditionsNotMet: ['Formiga não está tocando o ninho'],
    evidenceDescription: 'Fragmentos dentro, formiga longe do ninho.',
  });
  assert.equal(blocked.estimatedScore, 0);
  assert.equal(blocked.status, 'failed');

  const valid = evaluateMissionStageB({
    missionCode: 'M06',
    estimatedScore: 0,
    conditionsMet: ['Formiga está tocando o ninho', '3 fragmentos de folha contidos dentro do ninho'],
    evidenceDescription: 'Formiga encostada no ninho com 3 fragmentos dentro.',
  });
  assert.equal(valid.estimatedScore, 30);
  assert.equal(valid.status, 'completed');
  assert.equal(valid.scoreConflictResolved, true);
});

test('Stage B prevents M07 opponent bonus in solo recording', () => {
  const scored = evaluateMissionStageB({
    missionCode: 'M07',
    estimatedScore: 30,
    conditionsMet: ['Micélio completamente estendido'],
    evidenceDescription: 'O robô estendeu totalmente o micélio branco.',
  });

  assert.equal(scored.estimatedScore, 20);
  assert.equal(scored.needsVerification, true);
});

test('Stage B calculates M14 base + mat-touch bonus and M15 dock environmental bonus accurately', () => {
  const m14 = evaluateMissionStageB({
    missionCode: 'M14',
    estimatedScore: 0,
    conditionsMet: ['2 sementes dentro da estação de replantio', 'Sementes tocando o tapete'],
    evidenceDescription: '2 sementes dentro da caixa tocando o tapete.',
  });
  assert.equal(m14.estimatedScore, 20);
  assert.equal(m14.scoreConflictResolved, true);

  const m15 = evaluateMissionStageB(
    {
      missionCode: 'M15',
      estimatedScore: 20,
      conditionsMet: ['Cobertura elevada', 'Claraboia instalada'],
      evidenceDescription: 'Cobertura levantada e claraboia azul encaixada.',
    },
    { dockConfig: { m13: 'auto', m14: 'auto', m15: 'cidade' } }
  );
  assert.equal(m15.estimatedScore, 30);
});

test('Stage B marks ambiguous occluded observation with 0 score as inconclusive instead of failed', () => {
  const scored = evaluateMissionStageB({
    missionCode: 'M08',
    visualState: 'inconclusive',
    estimatedScore: 0,
    uncertainties: ['O chassi do robô tapou a ponta da trepadeira no último quadro.'],
    evidenceDescription: 'Robô passou na árvore mas ângulo obstruído não confirma toque no tapete.',
  });

  assert.equal(scored.status, 'inconclusive');
  assert.equal(scored.needsVerification, true);
  assert.equal(scored.estimatedScore, 0);
});

test('reconcileScopedMissions separates visible missions and marks absent informed missions as not_visible', () => {
  const m01 = evaluateMissionStageB({
    missionCode: 'M01',
    visibility: 'visible',
    estimatedScore: 20,
    conditionsMet: ['Drone levantado sem tocar o tapete'],
  });
  const m04Hidden = evaluateMissionStageB({
    missionCode: 'M04',
    visibility: 'not_visible',
    status: 'not_visible',
    estimatedScore: 0,
  });

  const { visibleMissions, notVisibleMissions } = reconcileScopedMissions(
    [m01, m04Hidden],
    ['M01', 'M03', 'M04']
  );

  assert.equal(visibleMissions.length, 1);
  assert.equal(visibleMissions[0].missionCode, 'M01');
  assert.deepEqual(
    notVisibleMissions.map((m) => m.missionCode),
    ['M03', 'M04']
  );

  const totals = computeReportTotals(visibleMissions, notVisibleMissions);
  assert.equal(totals.totalScore, 20);
  assert.equal(totals.partialCount, 1);
  assert.equal(totals.notVisibleCount, 2);
});

test('mergeSegmentAnalyses merges multi-segment observations without double-counting and supersedes not_visible when mission appears later', () => {
  const merged = mergeSegmentAnalyses(
    [
      {
        startSec: 0,
        endSec: 18,
        sanitized: {
          estimatedTotalScore: 0,
          totalTimeFormatted: '00:18',
          totalTimeSeconds: 18,
          overallConfidence: 80,
          summary: 'M08 ainda fora de quadro no trecho 1.',
          trajectoryNotes: '',
          mechanismNotes: '',
          usedGabarito: true,
          trainingRulesApplied: 0,
          missionsDetected: [],
          notVisibleMissions: [
            {
              missionCode: 'M08',
              status: 'not_visible',
              visibility: 'not_visible',
              estimatedScore: 0,
              evidenceDescription: 'Fora de quadro.',
              confidence: 0,
            },
          ],
        },
      },
      {
        startSec: 16,
        endSec: 36,
        sanitized: {
          estimatedTotalScore: 30,
          totalTimeFormatted: '00:36',
          totalTimeSeconds: 36,
          overallConfidence: 90,
          summary: 'M08 concluída no trecho 2.',
          trajectoryNotes: '',
          mechanismNotes: '',
          usedGabarito: true,
          trainingRulesApplied: 0,
          missionsDetected: [
            {
              missionCode: 'M08',
              status: 'completed',
              visibility: 'visible',
              estimatedScore: 30,
              evidenceDescription: 'Trepadeira desenrolada tocando o tapete.',
              evidenceSnapshotBase64: 'data:image/jpeg;base64,TESTPROOF',
              confidence: 92,
            },
          ],
        },
      },
    ],
    36,
    true,
    0
  );

  assert.equal(merged.estimatedTotalScore, 30);
  assert.equal(merged.missionsDetected.length, 1);
  assert.equal(merged.missionsDetected[0].status, 'completed');
  assert.equal(merged.missionsDetected[0].evidenceSnapshotBase64, 'data:image/jpeg;base64,TESTPROOF');
  assert.equal(merged.notVisibleMissions.length, 0);
  assert.equal(merged.reportTotals.notVisibleCount, 0);
});

test('gabaritoKnowledge indexes all 15 missions and selects focused contrasting pairs per target mission', () => {
  assert.equal(Object.keys(MISSION_VISUAL_CHECKLISTS).length, 15);
  assert.match(MISSION_VISUAL_CHECKLISTS.M08.confusionTwins.join(','), /M09/);

  const b64 = (ch: string) => ch.repeat(48);
  const map = buildIndexedGabaritoMap({
    M02: {
      missionCode: 'M02',
      completaFiles: [],
      parcialFiles: [],
      incompletaFiles: [],
      pointTiers: {
        '30': { label: '30 pontos', points: 30, files: [{ name: 'a.jpg', url: `data:image/jpeg;base64,${b64('A')}`, base64: b64('A') }] },
        '10': { label: '10 pontos', points: 10, files: [{ name: 'b.jpg', url: `data:image/jpeg;base64,${b64('B')}`, base64: b64('B') }] },
        '0': { label: '0 pontos', points: 0, files: [{ name: 'c.jpg', url: `data:image/jpeg;base64,${b64('C')}`, base64: b64('C') }] },
      },
    },
    M11: {
      missionCode: 'M11',
      completaFiles: [],
      parcialFiles: [],
      incompletaFiles: [],
      pointTiers: {
        '20': { label: '20 pontos', points: 20, files: [{ name: 'd.jpg', url: `data:image/jpeg;base64,${b64('D')}`, base64: b64('D') }] },
        '0': { label: '0 pontos', points: 0, files: [{ name: 'e.jpg', url: `data:image/jpeg;base64,${b64('E')}`, base64: b64('E') }] },
      },
    },
  });

  assert.equal(map.get('M02')?.[0]?.state, 'completa');
  assert.equal(map.get('M11')?.[0]?.state, 'completa');
  const selectedOnlyM02 = selectGabaritoReferencesForMissions(map, ['M02'], 4);
  assert.equal(selectedOnlyM02.every((r) => r.missionCode === 'M02'), true);
  assert.equal(selectedOnlyM02.length, 3);
});

test('computeReportTotals summarizes all 5 statuses accurately', () => {
  const list = [
    evaluateMissionStageB({
      missionCode: 'M01',
      estimatedScore: 30,
      conditionsMet: ['Drone fora do tapete', 'LiDAR invertido com marcador vermelho'],
    }),
    evaluateMissionStageB({
      missionCode: 'M02',
      estimatedScore: 0,
      conditionsMet: ['1 semente solta do pendúnculo'],
    }),
    evaluateMissionStageB({
      missionCode: 'M08',
      visualState: 'inconclusive',
      estimatedScore: 0,
      uncertainties: ['Ângulo lateral obstruído'],
    }),
    evaluateMissionStageB({
      missionCode: 'M11',
      estimatedScore: 0,
      conditionsNotMet: ['Cobertura permaneceu erguida'],
    }),
  ];

  const hidden = [
    evaluateMissionStageB({
      missionCode: 'M14',
      visibility: 'not_visible',
      status: 'not_visible',
      estimatedScore: 0,
    }),
  ];

  const totals = computeReportTotals(list, hidden);
  assert.equal(totals.totalScore, 40);
  assert.equal(totals.completedCount, 1);
  assert.equal(totals.partialCount, 1);
  assert.equal(totals.inconclusiveCount, 1);
  assert.equal(totals.failedCount, 1);
  assert.equal(totals.notVisibleCount, 1);
  assert.equal(totals.conflictsResolvedCount, 1);
});
