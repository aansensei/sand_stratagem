// The benchmark uses the same paid starter army policy as watch mode.
import { FACTIONS } from '../js/core/constants.js';
export { StarterArmy as BenchmarkCommander } from '../js/ai/armyDraft.js';

// The one battlefield input the benchmark gives: it opens a player dam once Chu squads crowd the fords,
// which is the moment the stage briefing and its third seal both describe
export function benchmarkStep(engine) {
  if (!engine.damReady || engine.elapsed < 4) return;
  const lane = engine.sluice.laneTiles;
  const caught = engine.units.filter((u) => u.faction === FACTIONS.CHU && u.alive && !u.routed && lane.some((lt) => Math.floor(u.x) === lt.col && Math.floor(u.y) === lt.row)).length;
  if (caught >= 6) engine.activateStratagem('DAM');
}
