// Teaches the watch commanders by duels played headlessly, with the cross entropy method on the network weights.
//   node js/ml/trainCommander.mjs [temper ...]   learns the tempers given, or all four
//   node js/ml/trainCommander.mjs collect        writes the kept genomes into commanderWeights.js
// Each temper learns against all four written commanders from both sides. A genome is kept, as
// js/ml/commander-<temper>.json, only if it beats the current one on unseen seeds.
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { FACTIONS } from '../core/constants.js';
import { ARMY_PRESETS } from '../data/armyPresets.js';
import { buildWatchScenario } from '../ai/watchBattle.js';
import { createEngine } from '../sim/scenario.js';
import { makeCommanderBrain, startCommander } from './commanderBrain.js';
import { COMMANDER_BRAINS } from './commanderWeights.js';

const TEMPERS = ['BALANCED', 'AGGRESSIVE', 'CAUTIOUS', 'SENSEI'];
const PRESETS = Object.keys(ARMY_PRESETS);
const POPULATION = 32;
const ELITE = 8;
const GENERATIONS = Number(process.env.GENERATIONS || 12);

// One duel with the genome commanding the chosen side. The foe follows the written rules
function duel({ weights, side, temper, foe, seed, preset }) {
  const han = side === FACTIONS.HAN;
  const config = { source: 'SEEDED', seed, playerGold: 1400, playerProvisions: 650, enemyBudget: 1300, attackerTemper: han ? temper : foe, enemyTemper: han ? foe : temper, hanArmy: preset, chuArmy: preset };
  const scene = buildWatchScenario(config, seed);
  const engine = createEngine({ ...scene, chuDeployments: scene.chuPlan.placements, watchMode: true });
  engine.commanders.HAN.brain = null;
  engine.commanders.CHU.brain = null;
  if (weights) engine.commanders[side].brain = makeCommanderBrain(weights);
  engine.runToCompletion();
  const other = han ? FACTIONS.CHU : FACTIONS.HAN;
  const left = (faction) => {
    const units = engine.units.filter((u) => u.faction === faction);
    return units.reduce((sum, u) => sum + (u.alive && !u.routed ? u.hp / u.maxHp : 0), 0) / Math.max(1, units.length);
  };
  const won = engine.winner === side;
  return { score: left(side) - left(other) + (won ? 0.5 : -0.5), won };
}

function matches(temper, rounds, label) {
  const list = [];
  for (let round = rounds[0]; round < rounds[1]; round++) {
    for (const side of [FACTIONS.HAN, FACTIONS.CHU]) {
      TEMPERS.forEach((foe, i) => {
        // Every other round both sides draft a set army shape, otherwise each temper drafts its own
        const preset = round % 2 ? PRESETS[(round + i) % PRESETS.length] : 'AUTO';
        list.push({ side, temper, foe, preset, seed: `${label}-${temper}-${round}-${side}-${foe}` });
      });
    }
  }
  return list;
}

function pool() {
  const workers = Array.from({ length: Math.max(1, os.cpus().length - (process.env.CI ? 0 : 3)) }, () => new Worker(new URL(import.meta.url)));
  return {
    run(jobs) {
      const results = Array(jobs.length);
      let next = 0;
      let done = 0;
      return new Promise((resolve, reject) => {
        const feed = (worker) => {
          if (next >= jobs.length) return;
          const index = next++;
          worker.once('message', (result) => {
            results[index] = result;
            if (++done === jobs.length) resolve(results);
            else feed(worker);
          });
          worker.postMessage(jobs[index]);
        };
        for (const worker of workers) {
          worker.removeAllListeners('error');
          worker.on('error', reject);
          feed(worker);
        }
      });
    },
    close: () => Promise.all(workers.map((worker) => worker.terminate())),
  };
}

const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
const average = (list) => list.reduce((a, b) => a + b, 0) / list.length;
const percent = (list) => Math.round((list.filter((r) => r.won).length / list.length) * 100);

async function evolve(workers, temper, start) {
  let mean = [...start];
  let spread = mean.map(() => 0.5);
  for (let g = 0; g < GENERATIONS; g++) {
    const games = matches(temper, [g * 2, g * 2 + 2], 'train');
    const candidates = Array.from({ length: POPULATION }, () => mean.map((m, i) => Math.max(-4, Math.min(4, m + gauss() * spread[i]))));
    const results = await workers.run(candidates.flatMap((weights) => games.map((game) => ({ ...game, weights }))));
    const table = candidates.map((weights, c) => {
      const own = results.slice(c * games.length, (c + 1) * games.length);
      return { weights, score: average(own.map((r) => r.score)), wins: percent(own) };
    });
    const elite = table.sort((a, b) => b.score - a.score).slice(0, ELITE);
    const centre = mean.map((_, i) => average(elite.map((e) => e.weights[i])));
    spread = spread.map((s, i) => Math.max(0.12, 0.4 * s + 0.6 * Math.sqrt(average(elite.map((e) => (e.weights[i] - centre[i]) ** 2)))));
    mean = mean.map((m, i) => 0.3 * m + 0.7 * centre[i]);
    console.log(`${temper} gen ${g + 1}/${GENERATIONS} elite score ${average(elite.map((e) => e.score)).toFixed(3)} wins ${Math.round(average(elite.map((e) => e.wins)))}%`);
  }
  return mean.map((x) => +x.toFixed(3));
}

// The same unseen battles with the new genome and with the current one
async function check(workers, temper, genome, old) {
  const games = matches(temper, [0, 16], 'unseen');
  const results = await workers.run([old, genome].flatMap((weights) => games.map((game) => ({ ...game, weights }))));
  const before = results.slice(0, games.length);
  const after = results.slice(games.length);
  const gains = after.map((r, i) => r.score - before[i].score);
  const gain = average(gains);
  const error = Math.sqrt(average(gains.map((x) => (x - gain) ** 2)) / gains.length);
  console.log(`CHECK ${temper}: ${games.length} battles, gain ${gain.toFixed(3)} (error ${error.toFixed(3)}), wins ${percent(before)}% -> ${percent(after)}%`);
  return gain > 2 * error;
}

const keptFile = (temper) => new URL(`./commander-${temper}.json`, import.meta.url);

function collect() {
  const brains = { ...COMMANDER_BRAINS };
  for (const temper of TEMPERS) if (existsSync(keptFile(temper))) brains[temper] = JSON.parse(readFileSync(keptFile(temper), 'utf8'));
  writeFileSync(new URL('./commanderWeights.js', import.meta.url), `// Genomes found by trainCommander.mjs, one per commander temper. A temper without one follows the written rules.\nexport const COMMANDER_BRAINS = ${JSON.stringify(brains)};\n`);
  console.log('written', Object.keys(brains).join(' ') || 'none');
}

async function main(tempers) {
  if (tempers[0] === 'collect') return collect();
  const workers = pool();
  for (const temper of tempers.length ? tempers : TEMPERS) {
    const old = COMMANDER_BRAINS[temper] || null;
    const learned = await evolve(workers, temper, old || startCommander(gauss));
    if (await check(workers, temper, learned, old)) {
      writeFileSync(keptFile(temper), JSON.stringify(learned));
      console.log(`${temper} kept`);
    }
  }
  await workers.close();
  if (!tempers.length) collect();
}

if (!isMainThread) {
  parentPort.on('message', (job) => parentPort.postMessage(duel(job)));
} else {
  await main(process.argv.slice(2));
}
