// Shared paid army drafts and terrain aware formation placement for setup and play.
import { FACTIONS, GRID_ROWS, GRID_COLS, HAN_DEPLOY_MAX_COL, UNIT_ORDER, UNIT_STATS, TERRAIN } from '../core/constants.js';

export const ARMY_PRESETS = Object.freeze({
  BALANCED: ['INFANTRY', 'SPEARMEN', 'ARCHER', 'CAVALRY', 'ARCHER', 'ENGINEER', 'SIEGE_RAM', 'GENERAL'],
  SPEARS: ['SPEARMEN', 'SPEARMEN', 'SPEARMEN', 'SPEARMEN', 'SPEARMEN', 'ARCHER', 'HEAVY_SHIELD', 'ENGINEER', 'SIEGE_RAM'],
  ARCHERS: ['ARCHER', 'ARCHER', 'ARCHER', 'ARCHER', 'ARCHER', 'HEAVY_SHIELD', 'SPEARMEN', 'ENGINEER', 'SIEGE_RAM'],
  HORSE: ['CAVALRY', 'CAVALRY', 'HORSE_ARCHER', 'CAVALRY', 'SPEARMEN', 'ARCHER', 'SIEGE_RAM'],
  SIEGE: ['SIEGE_RAM', 'TREBUCHET', 'GREAT_CROSSBOW', 'SIEGE_RAM', 'HEAVY_SHIELD', 'ENGINEER', 'ARCHER'],
});
export const FORMATIONS = ['WEDGE', 'LINE', 'CRANE', 'TURTLE', 'SCREEN', 'HAMMER', 'TRAIN', 'AMBUSH'];

// A garrison has no wall to break or climb, so it never buys rams, towers or ladder engineers
export const DEFENDER_UNITS = UNIT_ORDER.filter((type) => !['SIEGE_RAM', 'SIEGE_TOWER', 'ENGINEER'].includes(type));

export function draftArmy(gold, provisions, allowed = UNIT_ORDER, preset = 'BALANCED') {
  const counts = Object.fromEntries(UNIT_ORDER.map((type) => [type, 0]));
  const cycle = (ARMY_PRESETS[preset] || ARMY_PRESETS.BALANCED).filter((type) => allowed.includes(type));
  if (!cycle.length) cycle.push(...allowed.filter((type) => UNIT_STATS[type]));
  let changed = true;
  while (changed && Object.values(counts).reduce((a, b) => a + b, 0) < 60) {
    changed = false;
    for (const type of cycle) {
      const stats = UNIT_STATS[type];
      const limit = type === 'GENERAL' ? 1 : stats.isEngine && preset !== 'SIEGE' ? 4 : 60;
      if (counts[type] >= limit || stats.goldCost > gold || stats.provisionsCost > provisions) continue;
      counts[type]++; gold -= stats.goldCost; provisions -= stats.provisionsCost; changed = true;
    }
  }
  return counts;
}

function point(kind, index, count, stats = {}) {
  const row = 1 + index % 12;
  const depth = Math.floor(index / 12);
  const edge = Math.abs(row - 6.5);
  if (kind === 'WEDGE') return { col: 8 - Math.round(edge * .8) - depth, row };
  if (kind === 'LINE') return { col: 8 - depth, row };
  if (kind === 'CRANE') return { col: 3 + Math.round(edge * .8) - depth, row };
  if (kind === 'TURTLE') return { col: 4 + index % 4, row: 3 + Math.floor(index / 4) % 8 };
  if (kind === 'SCREEN') return { col: stats.isRanged ? 6 - depth : 8 - depth, row };
  if (kind === 'HAMMER') return { col: stats.isMounted ? 8 - depth : 5 - depth, row: stats.isMounted ? (index % 2 ? 1 : 12) : row };
  if (kind === 'TRAIN') return { col: stats.isEngine ? 3 - depth : 7 - depth, row: 4 + index % 6 };
  return { col: 5 + index % 4, row: index % 2 ? 2 : 11 };
}

// The lightning war shape: horse packed into a spearhead on one wing, foot pinning the middle, shooters behind the spearhead
function blitzPoint(index, stats) {
  if (stats.isMounted) return { col: 9 - index % 3, row: 1 + index % 4 };
  if (stats.isEngine) return { col: 3, row: 4 + index % 5 };
  if (stats.isRanged) return { col: 5 - index % 2, row: 3 + index % 6 };
  return { col: 7 - Math.floor(index / 24), row: 5 + index % 7 };
}

export function placeFormation(stage, units, kind = 'LINE', faction = FACTIONS.HAN) {
  const used = new Set();
  return units.map((unit, index) => {
    const stats = UNIT_STATS[unit.type];
    const desired = kind === 'BLITZ' ? blitzPoint(index, stats) : point(kind, index, units.length, stats);
    if (faction === FACTIONS.CHU) desired.col = GRID_COLS - 1 - desired.col;
    const candidates = [];
    for (let row = 0; row < GRID_ROWS; row++) for (let col = faction === FACTIONS.HAN ? 0 : 15; col <= (faction === FACTIONS.HAN ? HAN_DEPLOY_MAX_COL : 23); col++) {
      const terrain = stage.grid[row][col];
      if (used.has(`${col},${row}`) || [TERRAIN.RIVER, TERRAIN.MOAT, TERRAIN.GATE].includes(terrain) || terrain === TERRAIN.WALL && !(stats.isRanged && !stats.isEngine)) continue;
      const concealBonus = kind === 'AMBUSH' && terrain === TERRAIN.FOREST ? -8 : 0;
      candidates.push({ col, row, score: Math.abs(col - desired.col) * 2 + Math.abs(row - desired.row) + concealBonus });
    }
    candidates.sort((a, b) => a.score - b.score || a.row - b.row || a.col - b.col);
    const at = candidates[0];
    if (!at) return null;
    used.add(`${at.col},${at.row}`);
    const placed = { ...unit, col: at.col, row: at.row, x: at.col + .5, y: at.row + .5 };
    delete placed.ambushSpotId;
    return placed;
  }).filter(Boolean);
}

export function formationPicture(kind) {
  const dots = Array.from({ length: 18 }, (_, i) => {
    const p = point(kind, i, 18, { isRanged: i % 3 === 0, isMounted: i % 3 === 1, isEngine: i % 3 === 2 });
    return `<circle cx="${12 + p.col * 9}" cy="${10 + p.row * 5}" r="2.5" fill="${i % 3 ? '#247a68' : '#b8902f'}"/>`;
  }).join('');
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 80"><rect width="100" height="80" rx="5" fill="#e9dfc9"/>${dots}</svg>`)}`;
}
