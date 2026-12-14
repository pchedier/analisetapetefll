import test from 'node:test';
import assert from 'node:assert/strict';
import { computeReportTotals, evaluateMissionStageB } from './bioglowScoringEngine';

test('Stage B overrides 0-pt AI estimate when M01 visual conditions are fulfilled', () => {
  const scored = evaluateMissionStageB({
    missionCode: 'M01',
    status: 'failed',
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

test('Stage B resolves 0-pt conflict on M02 seed detachment from narrative conditions', () => {
  const scored = evaluateMissionStageB({
    missionCode: 'M02',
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
    estimatedScore: 30,
    conditionsMet: ['2 folhas removidas fora do ninho'],
    conditionsNotMet: ['Grilo-esperança saiu do habitat e caiu fora'],
    evidenceDescription: 'Duas folhas removidas, porém o grilo saiu do habitat.',
  });

  assert.equal(scored.estimatedScore, 0);
  assert.equal(scored.status, 'failed');
  assert.equal(scored.scoreConflictResolved, true);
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
  // 10 (roof) + 10 (skylight) + 10 (cidade bonus for skylight) = 30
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

test('computeReportTotals summarizes all statuses accurately', () => {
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

  const totals = computeReportTotals(list);
  assert.equal(totals.totalScore, 40);
  assert.equal(totals.completedCount, 1);
  assert.equal(totals.partialCount, 1);
  assert.equal(totals.inconclusiveCount, 1);
  assert.equal(totals.failedCount, 1);
  assert.equal(totals.conflictsResolvedCount, 1);
});
