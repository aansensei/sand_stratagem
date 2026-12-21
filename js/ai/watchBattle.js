// Watch setup pays for both rosters and can mirror a map along its north south axis.
import { buildCustomScenario } from '../data/customBattle.js';
import { StarterArmy } from './armyDraft.js';
import { SeededRNG } from '../core/rng.js';
import { reservePolicy } from '../sim/reserves.js';
import { mirrorStage } from '../data/customOptions.js';
import { DEFENDER_UNITS, draftArmy, placeFormation } from '../data/armyPresets.js';
import { FACTIONS, UNIT_ORDER, UNIT_STATS } from '../core/constants.js';

export function mirrorWatchStage(stage) {
  return mirrorStage(stage);
}

export function chooseWatchStratagems(temper, faction, seed) {
  const pools = {
    AGGRESSIVE: ['DECOY', 'AMBUSH', 'FIRE_ATTACK', 'NIGHT_RAID', 'CHU_SONGS', 'VOLLEY', faction === 'HAN' ? 'SABOTAGE' : 'FORTIFY'],
    CAUTIOUS: ['FORTIFY', 'TRIAGE', 'RESUPPLY', 'SMOKE', 'RALLY', 'REVEAL', 'CUT_WATER'],
    BALANCED: ['DECOY', 'RALLY', 'FIRE_ATTACK', 'CHU_SONGS', 'FEIGNED_RETREAT', 'VOLLEY', 'AMBUSH'],
    SENSEI: ['AMBUSH', 'DECOY', 'FEIGNED_RETREAT', 'NIGHT_RAID', 'CHU_SONGS', 'VOLLEY', 'FIRE_ATTACK'],
  };
  return new SeededRNG(`${seed}:${faction}:loadout`).shuffle(pools[temper] || pools.BALANCED).slice(0, 5);
}

function hasAnyCounts(counts) {
  return Boolean(counts && UNIT_ORDER.some((type) => (counts[type] || 0) > 0));
}

function buildPlacementsFromCounts(stage, counts, formation, faction) {
  const units = [];
  let idx = 0;
  let spentGold = 0;
  for (const type of faction === FACTIONS.CHU ? DEFENDER_UNITS : UNIT_ORDER) {
    const n = Math.max(0, Math.floor(counts[type] || 0));
    for (let i = 0; i < n; i++) {
      spentGold += UNIT_STATS[type].goldCost;
      units.push({ id: `${faction.toLowerCase()}_w_${idx++}`, faction, type, col: 0, row: 0 });
    }
  }
  return { placements: placeFormation(stage, units, formation, faction), spentGold };
}

export function buildWatchScenario(config, seed = config.seed || 'WATCH-2026') {
  const style = (temper) => temper === 'AGGRESSIVE' || temper === 'SENSEI' ? 'HORSE' : temper === 'CAUTIOUS' ? 'ARCHERS' : 'BALANCED';
  const shape = (temper) => temper === 'AGGRESSIVE' ? 'WEDGE' : temper === 'CAUTIOUS' ? 'TURTLE' : temper === 'SENSEI' ? 'BLITZ' : 'CRANE';
  const attackers = config.attackerTemper || 'BALANCED'; const defenders = config.enemyTemper || 'BALANCED';
  const chuFormation = !config.chuFormation || config.chuFormation === 'AUTO' ? shape(defenders) : config.chuFormation;
  const hanFormation = !config.hanFormation || config.hanFormation === 'AUTO' ? shape(attackers) : config.hanFormation;
  const scene = buildCustomScenario({ ...config, seed, aiDiff: 'STANDARD', chuArmy: !config.chuArmy || config.chuArmy === 'AUTO' ? style(defenders) : config.chuArmy, chuFormation: chuFormation === 'BLITZ' ? 'LINE' : chuFormation });
  // The lightning war shape belongs to watch commanders, so it is laid over the built scenario
  if (chuFormation === 'BLITZ') scene.chuPlan.placements = placeFormation(scene.stage, scene.chuPlan.placements, 'BLITZ', FACTIONS.CHU);

  if (hasAnyCounts(config.chuCounts)) {
    const builtChu = buildPlacementsFromCounts(scene.stage, config.chuCounts, chuFormation, FACTIONS.CHU);
    scene.chuPlan.placements = builtChu.placements;
    scene.chuPlan.spentGold = builtChu.spentGold;
  }

  const draft = new StarterArmy(scene.stage);
  const hanArmy = !config.hanArmy || config.hanArmy === 'AUTO' ? style(attackers) : config.hanArmy;
  if (hasAnyCounts(config.hanCounts)) {
    draft.recruited = { ...config.hanCounts };
  } else {
    draft.recruited = draftArmy(scene.stage.playerGold, scene.stage.playerProvisions, undefined, hanArmy);
  }
  draft._autoDeployHan();
  draft.hanDeployments = placeFormation(scene.stage, draft.hanDeployments, hanFormation);
  const front = draft.hanDeployments.slice(); const hanReserveGroups = [];
  for (let i = 0; i < reservePolicy(scene.stage).han && front.length > 3; i++) hanReserveGroups.push({ types: front.splice(-3).map((u) => u.type) });
  for (const spot of scene.stage.ambushSpots.filter((s) => s.col < 10).slice(0, 1)) {
    const unit = front.find((u) => u.type === 'INFANTRY');
    const free = !front.some((u) => u.col === spot.col && u.row === spot.row) && !['WALL', 'GATE', 'RIVER', 'MOAT'].includes(scene.stage.grid[spot.row][spot.col]);
    if (unit && free) Object.assign(unit, { col: spot.col, row: spot.row, x: spot.col + .5, y: spot.row + .5, ambushSpotId: spot.id });
  }
  return { ...scene, seed, hanDeployments: front, chuDeployments: scene.chuPlan.placements, hanReserveGroups,
    selectedStratagems: config.hanSkills || chooseWatchStratagems(attackers, 'HAN', seed), enemySelectedStratagems: config.chuSkills || chooseWatchStratagems(defenders, 'CHU', seed),
    watchMode: true, watchCommanders: { HAN: { temper: attackers }, CHU: { temper: defenders } },
    spending: { HAN: scene.stage.playerGold - draft._getRemainingGold(), CHU: scene.chuPlan.spentGold },
  };
}
