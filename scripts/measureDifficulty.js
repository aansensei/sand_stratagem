// Runs complete real battles in workers using identical fixed seeds for every budget comparison.
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { writeFile, readFile } from 'node:fs/promises';
import { CAMPAIGN_STAGES } from '../js/data/campaign.js';
import { buildScenario, createEngine } from '../js/sim/scenario.js';
import { BenchmarkCommander, benchmarkStep } from './benchmarkPolicy.js';
import { FACTIONS } from '../js/core/constants.js';
import { COMBAT_PACING, SIM_TICK_RATE } from '../js/core/constants.js';

if (!isMainThread) {
  parentPort.on('message', ({ stageId, sample, scale = 1, playerScale = 1, enemyBudget, playerGold, playerProvisions, measurementBudget, useDam = true }) => {
    const seed = `BAL-${String(sample).padStart(4, '0')}`;
    const def = CAMPAIGN_STAGES.find((s) => s.id === stageId);
    const original = def.enemyBudget;
    def.enemyBudget = enemyBudget ?? Math.round(original * scale);
    const { stage, doctrine, chuPlan } = buildScenario(stageId, seed);
    stage.playerGold = playerGold ?? Math.round(stage.playerGold * playerScale);
    if (playerProvisions !== undefined) stage.playerProvisions = playerProvisions;
    def.enemyBudget = original;
    const commander = new BenchmarkCommander(stage);
    const engine = createEngine({ stage, doctrine, seed, hanDeployments: commander.hanDeployments, chuDeployments: chuPlan.placements });
    while (!engine.finished) {
      if (useDam) benchmarkStep(engine);
      engine.stepTick();
    }
    const summary = engine.getSummary();
    parentPort.postMessage({ stageId, sample, seed, measurementBudget, enemyBudget: enemyBudget ?? Math.round(original * scale), playerGold: stage.playerGold, playerProvisions: stage.playerProvisions, win: summary.winner === FACTIONS.HAN, ticks: engine.tick, reason: summary.victoryReason });
  });
} else {
  const arg = (name, fallback) => process.argv.find((s) => s.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
  const samples = Math.max(20, Number(arg('samples', 20)));
  const workers = Math.max(1, Math.min(12, Number(arg('workers', Math.max(1, availableParallelism() - 2)))));
  const stageIds = arg('stages', '').split(',').filter(Boolean);
  const stages = CAMPAIGN_STAGES.filter((s) => !stageIds.length || stageIds.includes(s.id));
  const scale = Number(arg('scale', 1));
  const playerScale = Number(arg('player-scale', 1));
  const output = arg('output', 'handoff/difficulty-baseline.json');
  const useDam = arg('dam', 'true') === 'true';
  if (!stages.length || !Number.isInteger(samples) || !Number.isInteger(workers) || !Number.isFinite(scale) || scale <= 0 || !Number.isFinite(playerScale) || playerScale <= 0) throw new Error('Invalid measurement options');
  const results = [];
  if (arg('resume', 'false') === 'true') {
    try {
      const previous = JSON.parse(await readFile(output, 'utf8'));
      if (previous.samples !== samples || previous.scale !== scale || previous.playerScale !== playerScale) throw new Error('Checkpoint uses different settings');
      results.push(...previous.results.filter((r) => stages.some((s) => s.id === r.stageId)));
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const jobs = stages.flatMap((s) => Array.from({ length: samples }, (_, sample) => ({ stageId: s.id, sample, scale, playerScale, useDam }))).filter((job) => !results.some((r) => r.stageId === job.stageId && r.sample === job.sample));
  const started = Date.now();
  const report = () => ({ policy: `Starter roster, automatic deployment, no player orders, no stratagems, no siege days${useDam ? ', player dam opened once six Chu squads stand in the marked channel' : ''}. Measures this policy, not human skill.`, samples, scale, playerScale, pacing: COMBAT_PACING.BATTLE, elapsedSeconds: (Date.now() - started) / 1000,
    stages: stages.map((s) => {
      const rows = results.filter((r) => r.stageId === s.id);
      const times = rows.map((r) => r.ticks / SIM_TICK_RATE).sort((a, b) => a - b);
      return { stageId: s.id, order: s.campaign.order, enemyBudget: Math.round(s.enemyBudget * scale), playerGold: Math.round(s.playerGold * playerScale), wins: rows.filter((r) => r.win).length, samples: rows.length,
        minSeconds: times[0] ?? null, medianSeconds: times.length ? (times[Math.floor((times.length - 1) / 2)] + times[Math.floor(times.length / 2)]) / 2 : null, maxSeconds: times.at(-1) ?? null };
    }), results });
  let checkpoint = Promise.resolve();
  await Promise.all(Array.from({ length: Math.min(workers, jobs.length) }, () => new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: {} });
    worker.on('error', reject);
    const next = () => {
      const job = jobs.shift();
      if (job) worker.postMessage(job);
      else worker.terminate().then(resolve, reject);
    };
    worker.on('message', async (result) => {
      results.push(result);
      const snapshot = JSON.stringify(report(), null, 2) + '\n';
      checkpoint = checkpoint.then(() => writeFile(output, snapshot));
      if (results.filter((r) => r.stageId === result.stageId).length === samples) {
        const row = results.filter((r) => r.stageId === result.stageId);
        console.log(`${result.stageId}: ${row.filter((r) => r.win).length}/${samples}`);
      }
      next();
    });
    next();
  })));
  results.sort((a, b) => stages.findIndex((s) => s.id === a.stageId) - stages.findIndex((s) => s.id === b.stageId) || a.sample - b.sample);
  await checkpoint;
  await writeFile(output, JSON.stringify(report(), null, 2) + '\n');
  console.log(`Saved ${output}`);
}
