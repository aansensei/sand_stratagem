import test from 'node:test';
import assert from 'node:assert/strict';
import { FACTIONS, GRID_COLS, GRID_ROWS, HAN_DEPLOY_MAX_COL, MAX_BATTLE_TICKS, SIM_TICK_RATE, TERRAIN, UNIT_TYPES } from '../js/core/constants.js';
import { DICTIONARY } from '../js/core/i18n.js';
import { isUnlocked, judgeSeals, loadProgress, recordVictory } from '../js/core/progress.js';
import { CAMPAIGN_CHAPTERS, CAMPAIGN_STAGES } from '../js/data/campaign.js';
import { isDeathGroundTile } from '../js/sim/battleEngine.js';
import { buildScenario, createEngine } from '../js/sim/scenario.js';
import { buildStageInstance } from '../js/data/stages.js';

import { SeededRNG } from '../js/core/rng.js';

function battle(stageId, army, seed = 'CHU-2024') {
  const { stage, doctrine, chuPlan } = buildScenario(stageId, seed);
  const hanDeployments = army.map(([type, col, row], i) => ({ id: `han_${i}`, faction: FACTIONS.HAN, type, col, row }));
  return { stage, engine: createEngine({ stage, hanDeployments, chuDeployments: chuPlan.placements, doctrine, seed }) };
}

test('every campaign battle has a full map, both languages and a seal it can award', () => {
  assert.equal(CAMPAIGN_STAGES.length, 24);
  for (const stage of CAMPAIGN_STAGES) {
    const inst = buildStageInstance(stage.id, new SeededRNG('MAP-CHK'));
    assert.equal(inst.grid.length, GRID_ROWS, stage.id);
    assert.ok(inst.grid.every((row) => row.length === GRID_COLS), stage.id);
    const { winKey, lossKey, seal3 } = stage.campaign;
    for (const key of [stage.nameKey, stage.subtitleKey, stage.briefKey, winKey, lossKey, seal3.descKey]) {
      assert.ok(DICTIONARY.vi[key] && DICTIONARY.en[key], `${stage.id}: ${key}`);
    }
    const { engine } = battle(stage.id, [[UNIT_TYPES.INFANTRY, 3, 4]]);
    const summary = engine.runToCompletion();
    assert.ok(summary.winner, stage.id);
    assert.doesNotThrow(() => judgeSeals(stage, { engine, summary: { ...summary, winner: FACTIONS.HAN }, scouted: false, provisionsLeft: 0 }));
  }
  for (const chapter of CAMPAIGN_CHAPTERS) assert.ok(CAMPAIGN_STAGES.some((s) => s.id === chapter.bossStageId));
});

test('Death Ground seals are reachable on their maps', () => {
  for (const [stageId, needed] of [['hanyuan_island', 2], ['jingxing', 4]]) {
    const { stage } = buildScenario(stageId, 'CHU-1');
    let tiles = 0;
    for (let row = 0; row < GRID_ROWS; row++) for (let col = 0; col <= HAN_DEPLOY_MAX_COL; col++) if (isDeathGroundTile(stage, col, row)) tiles++;
    assert.ok(tiles >= needed, `${stageId} has ${tiles}`);
  }
});

test('only the first battle is open and a victory opens the next', () => {
  const progress = loadProgress();
  const [first, second, third] = CAMPAIGN_STAGES;
  assert.equal(isUnlocked(progress, first.id), true);
  assert.equal(isUnlocked(progress, second.id), false);
  recordVictory(progress, first, { hanSurvivors: 3, hanTotal: 4, elapsed: 20 }, [true, true, false]);
  assert.equal(isUnlocked(progress, second.id), true);
  assert.equal(isUnlocked(progress, third.id), false);
  recordVictory(progress, first, { hanSurvivors: 1, hanTotal: 4, elapsed: 30 }, [true, false, true]);
  assert.deepEqual(progress.records[first.id].seals, [true, true, true]);
});

test('the fortress wins when the clock runs out', () => {
  const { engine } = battle('chencang', [[UNIT_TYPES.INFANTRY, 3, 4]]);
  engine.tick = MAX_BATTLE_TICKS - 1;
  engine.stepTick();
  assert.equal(engine.winner, FACTIONS.CHU);
  assert.equal(engine.victoryReason, 'TIMEOUT');
});

test('a move order is walked to the end, even inside weapon range', () => {
  const { engine } = battle('chencang', [[UNIT_TYPES.INFANTRY, 0, 0]]);
  const archer = engine.units.find((u) => u.faction === FACTIONS.CHU);
  Object.assign(archer, { type: UNIT_TYPES.ARCHER, x: 12.5, y: 2.5 });
  engine.selectTarget = (u) => (u === archer ? { kind: 'REPOSITION', x: 12.5, y: 5.5, dist: Math.abs(5.5 - u.y) } : null);
  for (let i = 0; i < 120; i++) engine.stepTick();
  assert.ok(Math.abs(archer.y - 5.5) < 0.2, `stopped at ${archer.y}`);
});

test('the dam is a logged player input that floods the lane once', () => {
  const { stage, engine } = battle('weishui_dam', [[UNIT_TYPES.INFANTRY, 3, 4]]);
  assert.equal(engine.damReady, true);
  engine.stepTick();
  const sluice = stage.campaign.mechanics.find((m) => m.type === 'FLOOD_SLUICE');
  const lane = sluice.laneTiles;
  const dry = lane.map(({ col, row }) => engine.stage.grid[row][col]);
  assert.equal(engine.activateStratagem('DAM'), true);
  assert.equal(engine.activateStratagem('DAM'), false);
  assert.deepEqual(engine.getInputLog(), [{ tick: 1, id: 'DAM', target: null }]);
  assert.ok(lane.every(({ col, row }) => engine.stage.grid[row][col] === TERRAIN.RIVER));
  assert.ok(lane.every(({ col }) => col > HAN_DEPLOY_MAX_COL));
  const floodTicks = Math.round(sluice.floodSeconds * SIM_TICK_RATE);
  for (let i = 0; i < floodTicks + 2; i++) engine.stepTick();
  assert.equal(engine.sluice.flooded, false);
  assert.deepEqual(lane.map(({ col, row }) => engine.stage.grid[row][col]), dry);
});
