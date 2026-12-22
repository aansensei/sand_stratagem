import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWatchScenario } from '../js/ai/watchBattle.js';
import { createEngine } from '../js/sim/scenario.js';
import { COMMANDER_PLAYS, COMMANDER_SIZE, commanderInputs, makeCommanderBrain, startCommander, thinkCommander } from '../js/ml/commanderBrain.js';
import { COMMANDER_BRAINS } from '../js/ml/commanderWeights.js';

function duel(brain) {
  const seed = 'NET-1';
  const scene = buildWatchScenario({ source: 'SEEDED', seed, playerGold: 1400, playerProvisions: 650, enemyBudget: 1300 }, seed);
  const engine = createEngine({ ...scene, chuDeployments: scene.chuPlan.placements, watchMode: true });
  engine.commanders.HAN.brain = brain;
  engine.commanders.CHU.brain = brain;
  return engine;
}

// A genome whose only opinion is a standing preference for one play
function insists(play) {
  const genome = Array(COMMANDER_SIZE).fill(0);
  const outputs = COMMANDER_PLAYS.length + 2;
  const perOutput = 11;
  genome[COMMANDER_SIZE - (outputs - COMMANDER_PLAYS.indexOf(play)) * perOutput + perOutput - 1] = 4;
  return genome;
}

test('an untrained commander network plays exactly like the written rules', () => {
  const plain = duel(null);
  const untrained = duel(makeCommanderBrain(startCommander(() => 0.5)));
  plain.runToCompletion();
  untrained.runToCompletion();
  assert.equal(untrained.winner, plain.winner);
  assert.equal(untrained.tick, plain.tick);
  assert.deepEqual(untrained.units.map((u) => [u.x, u.y, u.hp]), plain.units.map((u) => [u.x, u.y, u.hp]));
});

test('every input stays between 0 and 1 through a whole duel', () => {
  const engine = duel(null);
  while (!engine.finished) {
    engine.stepTick();
    if (engine.tick % 150) continue;
    for (const commander of [engine.commanders.HAN, engine.commanders.CHU]) {
      commander.observe();
      for (const value of commanderInputs(engine, commander.faction, commander.own, commander.seen)) {
        assert.ok(value >= 0 && value <= 1, `input out of range: ${value}`);
      }
    }
  }
});

test('a network that insists on a play takes it and names it', () => {
  const engine = duel(makeCommanderBrain(insists('ASSAULT')));
  for (let i = 0; i < 600; i++) engine.stepTick();
  assert.equal(engine.commanders.HAN.play, 'ASSAULT');
  assert.equal(engine.commanders.HAN.thought.plan, 'NET_ASSAULT');
});

test('every trained genome has the size the network expects', () => {
  for (const [temper, genome] of Object.entries(COMMANDER_BRAINS)) {
    assert.equal(genome.length, COMMANDER_SIZE, temper);
    assert.equal(thinkCommander(makeCommanderBrain(genome), Array(17).fill(0.5)).length, COMMANDER_PLAYS.length + 2);
  }
});
