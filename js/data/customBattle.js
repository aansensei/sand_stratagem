// Custom Battle scenario builder, 24x14 map reachability validator, and safe SS2 share codes.

import { GRID_COLS, GRID_ROWS, HAN_DEPLOY_MAX_COL, TERRAIN, TERRAIN_CONFIG, UNIT_STATS } from '../core/constants.js';
import { SeededRNG } from '../core/rng.js';
import { buildWeatherForecast } from '../sim/weather.js';
import { buildAmbushSpots, placeDefenderAmbushes } from '../sim/ambush.js';
import { DOCTRINES, selectDoctrineForStage } from '../ai/aiDoctrine.js';
import { composeEnemyArmy } from '../ai/aiComposer.js';
import { deployEnemyArmy } from '../ai/aiDeployer.js';
import { buildStageInstance } from './stages.js';
import { normalizeCustomOptions, applyCustomMapOptions, applyCustomRules, mirrorStage } from './customOptions.js';
import { DEFENDER_UNITS, draftArmy, placeFormation } from './armyPresets.js';

const CODE_TERRAINS = [
  TERRAIN.PLAIN,
  TERRAIN.FOREST,
  TERRAIN.HILL,
  TERRAIN.RIVER,
  TERRAIN.FORD,
  TERRAIN.MOAT,
  TERRAIN.STAIRS,
  TERRAIN.WALL,
  TERRAIN.GATE,
  TERRAIN.RUBBLE,
];

const SHARE_PREFIX = 'SS2-';

export const AI_DIFFICULTIES = Object.freeze({
  RECRUIT: { id: 'RECRUIT', budgetMult: 0.78 },
  STANDARD: { id: 'STANDARD', budgetMult: 1.0 },
  VETERAN: { id: 'VETERAN', budgetMult: 1.24 },
});

export function createBlankCustomGrid() {
  const grid = Array.from({ length: GRID_ROWS }, () => Array(GRID_COLS).fill(TERRAIN.PLAIN));
  for (let r = 0; r < GRID_ROWS; r++) {
    grid[r][13] = r === 4 || r === 9 ? TERRAIN.GATE : TERRAIN.WALL;
    if (r >= 2 && r <= 11 && r % 4 === 2) grid[r][14] = TERRAIN.STAIRS;
  }
  return {
    grid,
    flagPos: { col: 21, row: 6 },
  };
}

export function extractGatesFromGrid(grid) {
  const gates = [];
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      if (grid[r]?.[c] === TERRAIN.GATE) {
        gates.push({
          col: c,
          row: r,
          maxHp: TERRAIN_CONFIG[TERRAIN.GATE].baseHp,
          hp: TERRAIN_CONFIG[TERRAIN.GATE].baseHp,
          breached: false,
        });
      }
    }
  }
  return gates;
}

// Validates dimensions, deployable Han shoreline, Flag tile, and siege reachability from col 0..HAN_DEPLOY_MAX_COL to Flag.
export function validateCustomMap(grid, flagPos) {
  if (!Array.isArray(grid) || grid.length !== GRID_ROWS || grid.some((r) => !Array.isArray(r) || r.length !== GRID_COLS)) {
    return { valid: false, reasonKey: 'custom.err_bounds' };
  }
  if (!flagPos || flagPos.col <= HAN_DEPLOY_MAX_COL || flagPos.col >= GRID_COLS || flagPos.row < 0 || flagPos.row >= GRID_ROWS) {
    return { valid: false, reasonKey: 'custom.err_flag_zone' };
  }
  const flagT = grid[flagPos.row][flagPos.col];
  if (flagT === TERRAIN.RIVER || flagT === TERRAIN.WALL || flagT === TERRAIN.GATE || flagT === TERRAIN.MOAT) {
    return { valid: false, reasonKey: 'custom.err_flag_blocked' };
  }

  let hanTiles = 0;
  const visited = new Uint8Array(GRID_COLS * GRID_ROWS);
  const queue = [];
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c <= HAN_DEPLOY_MAX_COL; c++) {
      const t = grid[r][c];
      if (t !== TERRAIN.RIVER && t !== TERRAIN.WALL && t !== TERRAIN.GATE && t !== TERRAIN.MOAT) {
        hanTiles++;
        const idx = r * GRID_COLS + c;
        visited[idx] = 1;
        queue.push(idx);
      }
    }
  }
  if (hanTiles < 4) return { valid: false, reasonKey: 'custom.err_han_zone' };

  const targetIdx = flagPos.row * GRID_COLS + flagPos.col;
  let head = 0;
  while (head < queue.length) {
    const curr = queue[head++];
    if (curr === targetIdx) return { valid: true, reasonKey: null };
    const cc = curr % GRID_COLS;
    const cr = Math.floor(curr / GRID_COLS);
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nc = cc + dc;
      const nr = cr + dr;
      if (nc < 0 || nc >= GRID_COLS || nr < 0 || nr >= GRID_ROWS) continue;
      const nIdx = nr * GRID_COLS + nc;
      if (visited[nIdx]) continue;
      const nt = grid[nr][nc];
      // Walkable plains/hills/forests/fords/rubble/stairs, bridgeable moats, and breachable gates or outer walls form assault routes
      if (nt === TERRAIN.RIVER) continue;
      visited[nIdx] = 1;
      queue.push(nIdx);
    }
  }
  return { valid: false, reasonKey: 'custom.err_unreachable' };
}

function encodeRleGrid(grid) {
  let out = '';
  let prev = -1;
  let count = 0;
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      const code = Math.max(0, CODE_TERRAINS.indexOf(grid[r][c]));
      if (code === prev && count < 35) {
        count++;
      } else {
        if (prev !== -1) out += `${prev}${count.toString(36)}`;
        prev = code;
        count = 1;
      }
    }
  }
  if (prev !== -1) out += `${prev}${count.toString(36)}`;
  return out;
}

function decodeRleGrid(str) {
  if (typeof str !== 'string' || str.length % 2 !== 0 || str.length > 700) return null;
  const cells = [];
  for (let i = 0; i < str.length; i += 2) {
    const tIdx = parseInt(str[i], 10);
    const run = parseInt(str[i + 1], 36);
    if (!Number.isFinite(tIdx) || tIdx < 0 || tIdx >= CODE_TERRAINS.length || !Number.isFinite(run) || run < 1) {
      return null;
    }
    const t = CODE_TERRAINS[tIdx];
    for (let k = 0; k < run; k++) {
      cells.push(t);
      if (cells.length > GRID_COLS * GRID_ROWS) return null;
    }
  }
  if (cells.length !== GRID_COLS * GRID_ROWS) return null;
  const grid = [];
  for (let r = 0; r < GRID_ROWS; r++) {
    grid.push(cells.slice(r * GRID_COLS, (r + 1) * GRID_COLS));
  }
  return grid;
}

// Encodes custom battle configuration into a compact, safe SS2 share string.
export function encodeCustomShareCode(cfg) {
  const source = cfg.source === 'CAMPAIGN' || cfg.source === 'EDITOR' ? cfg.source : 'SEEDED';
  const seed = String(cfg.seed || 'CHU-2026').replace(/[^A-Z0-9-]/gi, '').toUpperCase().slice(0, 12) || 'CHU-2026';
  const stageId = String(cfg.stageId || 'baoxie').replace(/[^a-z0-9_]/gi, '').slice(0, 28) || 'baoxie';
  const hanGold = Math.max(200, Math.min(4000, Math.round(Number(cfg.playerGold) || 1200)));
  const hanProv = Math.max(100, Math.min(2000, Math.round(Number(cfg.playerProvisions) || 550)));
  const chuGold = Math.max(200, Math.min(4000, Math.round(Number(cfg.enemyBudget) || 1200)));
  const diff = AI_DIFFICULTIES[cfg.aiDiff] ? cfg.aiDiff : 'STANDARD';
  const doc = cfg.doctrineId && DOCTRINES[cfg.doctrineId] ? cfg.doctrineId : 'AUTO';
  const days = Math.max(0, Math.min(3, Math.round(Number(cfg.besiegeDays) || 0)));
  const fc = cfg.flagPos ? Math.max(HAN_DEPLOY_MAX_COL + 1, Math.min(GRID_COLS - 1, Number(cfg.flagPos.col))) : 21;
  const fr = cfg.flagPos ? Math.max(0, Math.min(GRID_ROWS - 1, Number(cfg.flagPos.row))) : 6;
  const mapPart = source === 'EDITOR' && cfg.grid ? encodeRleGrid(cfg.grid) : '';

  const extras = normalizeCustomOptions(cfg);
  if (!extras) return '';
  const payload = [source, seed, stageId, hanGold, hanProv, chuGold, diff, doc, days, fc, fr, mapPart, JSON.stringify(extras)].join('|');
  const b64 = typeof btoa === 'function' ? btoa(payload) : Buffer.from(payload, 'utf8').toString('base64');
  return SHARE_PREFIX + b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Safely decodes and bounds checks an SS2 share code. Returns null on any invalid syntax or out-of-range value.
export function decodeCustomShareCode(code) {
  if (typeof code !== 'string') return null;
  const trimmed = code.trim();
  if (!trimmed.startsWith(SHARE_PREFIX) || trimmed.length > 8192) return null;
  const body = trimmed.slice(SHARE_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(body)) return null;

  try {
    const std = body.replace(/-/g, '+').replace(/_/g, '/');
    const pad = std.length % 4 ? '='.repeat(4 - (std.length % 4)) : '';
    const raw = typeof atob === 'function' ? atob(std + pad) : Buffer.from(std + pad, 'base64').toString('utf8');
    const parts = raw.split('|');
    if (parts.length !== 12 && parts.length !== 13) return null;
    const extras = normalizeCustomOptions(parts.length === 13 ? JSON.parse(parts[12]) : {});
    if (!extras) return null;

    const [source, seed, stageId, hgStr, hpStr, cgStr, diff, doc, daysStr, fcStr, frStr, mapPart] = parts;
    if (!['SEEDED', 'CAMPAIGN', 'EDITOR'].includes(source)) return null;
    if (!/^[A-Z0-9-]{3,12}$/.test(seed)) return null;
    if (!/^[a-z0-9_]{1,32}$/.test(stageId)) return null;

    const playerGold = Math.max(200, Math.min(4000, parseInt(hgStr, 10) || 1200));
    const playerProvisions = Math.max(100, Math.min(2000, parseInt(hpStr, 10) || 550));
    const enemyBudget = Math.max(200, Math.min(4000, parseInt(cgStr, 10) || 1200));
    const aiDiff = AI_DIFFICULTIES[diff] ? diff : 'STANDARD';
    const doctrineId = doc === 'AUTO' || DOCTRINES[doc] ? doc : 'AUTO';
    const besiegeDays = Math.max(0, Math.min(3, parseInt(daysStr, 10) || 0));
    const flagCol = Math.max(HAN_DEPLOY_MAX_COL + 1, Math.min(GRID_COLS - 1, parseInt(fcStr, 10) || 21));
    const flagRow = Math.max(0, Math.min(GRID_ROWS - 1, parseInt(frStr, 10) || 6));

    let grid = null;
    if (source === 'EDITOR') {
      grid = decodeRleGrid(mapPart);
      if (!grid) return null;
      if (!validateCustomMap(grid, { col: flagCol, row: flagRow }).valid) return null;
    }

    return {
      ...extras,
      source,
      seed,
      stageId,
      playerGold,
      playerProvisions,
      enemyBudget,
      aiDiff,
      doctrineId,
      besiegeDays,
      flagPos: { col: flagCol, row: flagRow },
      grid,
    };
  } catch {
    return null;
  }
}

// Builds a deterministic BattleEngine-ready custom scenario.
export function buildCustomScenario(cfg) {
  const options = normalizeCustomOptions(cfg);
  if (!options) throw new Error('Invalid custom battle options');
  const seed = cfg.seed || 'CHU-2026';
  const rng = new SeededRNG(seed);
  const diff = AI_DIFFICULTIES[cfg.aiDiff] || AI_DIFFICULTIES.STANDARD;
  const scaledEnemyBudget = Math.round((cfg.enemyBudget || 1200) * diff.budgetMult);

  let stage;
  if (cfg.source === 'EDITOR' && cfg.grid) {
    const clonedGrid = cfg.grid.map((r) => r.slice());
    stage = {
      id: 'custom_editor',
      nameKey: 'custom.title',
      subtitleKey: 'custom.source_editor',
      briefKey: 'stage.skirmish.brief',
      playerGold: cfg.playerGold || 1200,
      playerProvisions: cfg.playerProvisions || 550,
      enemyBudget: scaledEnemyBudget,
      allowedDoctrines: Object.keys(DOCTRINES),
      grid: clonedGrid,
      gates: extractGatesFromGrid(clonedGrid),
      flagPos: { ...(cfg.flagPos || { col: 21, row: 6 }) },
    };
  } else {
    const baseId = cfg.source === 'CAMPAIGN' ? cfg.stageId || 'baoxie' : 'skirmish';
    const inst = buildStageInstance(baseId, rng);
    stage = {
      ...inst,
      playerGold: cfg.playerGold ?? inst.playerGold,
      playerProvisions: cfg.playerProvisions ?? inst.playerProvisions,
      enemyBudget: scaledEnemyBudget,
    };
  }

  applyCustomMapOptions(stage, options, cfg.source);
  if (cfg.source === 'SEEDED' && options.preset !== 'FORTRESS') stage.gates = extractGatesFromGrid(stage.grid);
  const doctrine =
    cfg.doctrineId && cfg.doctrineId !== 'AUTO' && DOCTRINES[cfg.doctrineId]
      ? DOCTRINES[cfg.doctrineId]
      : selectDoctrineForStage(stage, rng.fork('doctrine'));
  stage.weatherForecast = buildWeatherForecast(stage, seed);
  stage.ambushSpots = options.ambushSpots || buildAmbushSpots(stage, seed);
  applyCustomRules(stage, options);
  const composed = composeEnemyArmy(stage.enemyBudget, doctrine, rng.fork('composer'));
  if (options.chuArmy !== 'AUTO') {
    const counts = draftArmy(stage.enemyBudget, Infinity, DEFENDER_UNITS, options.chuArmy);
    composed.roster = Object.entries(counts).flatMap(([type, count]) => Array(count).fill(type));
    composed.spentGold = composed.roster.reduce((n, type) => n + UNIT_STATS[type].goldCost, 0);
  }
  const deployed = deployEnemyArmy(stage, composed.roster, doctrine, rng.fork('deployer'));
  if (options.chuFormation !== 'AUTO') deployed.placements = placeFormation(stage, deployed.placements, options.chuFormation, 'CHU');
  placeDefenderAmbushes(stage, deployed.placements);
  if (options.mirror) {
    stage = mirrorStage(stage);
    deployed.placements = deployed.placements.map((p) => ({ ...p, row: 13 - p.row }));
    deployed.focusFlank = deployed.focusFlank === 'north' ? 'south' : 'north';
    deployed.scoutHintKey = deployed.focusFlank === 'north' ? doctrine.scoutNorthKey : doctrine.scoutSouthKey;
  }

  return {
    stage,
    doctrine,
    chuPlan: {
      ...deployed,
      roster: composed.roster,
      spentGold: composed.spentGold,
    },
  };
}
