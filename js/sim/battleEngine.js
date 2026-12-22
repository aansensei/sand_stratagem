// Fixed-timestep (30 Hz) auto-battle simulation engine.
// Decoupled from DOM and Canvas so identical inputs produce identical results
// in both the browser and Node.

import {
  BATTLE_PHASES,
  battleTimeLimit,
  CAPTURE,
  COMBAT_PACING,
  DEATH_GROUND_BUFF,
  FACTIONS,
  getCounterMultiplier,
  GRID_COLS,
  GRID_ROWS,
  MAX_BATTLE_TICKS,
  OBJECTIVE_TYPES,
  PALETTE,
  SIEGE_CONSTANTS,
  SIM_FIXED_DT,
  SIM_TICK_RATE,
  STAMINA,
  TERRAIN,
  TERRAIN_CONFIG,
  UNIT_COUNTERS,
  UNIT_STATS,
  UNIT_TYPES,
} from '../core/constants.js';
import { SeededRNG } from '../core/rng.js';
import { StratagemManager } from './stratagems.js';
import { BattlefieldWeather } from './weather.js';
import { CommandSystem, ORDER_KINDS } from './commands.js';
import { computeFormationSlots } from './formation.js';
import { AmbushSystem } from './ambush.js';
import { chooseTarget, fieldBonus, inReach, recordThreat, reliefTarget, shouldOpenGate, unitTarget, visible } from '../ai/unitTactics.js';
import { brainsFor } from '../ml/generals.js';

const SALLY_OPEN_SEC = 3.2;
// How far from its post a squad that has finished marching goes to help a neighbour
const POST_LEASH = 4;
const SALLY_COOLDOWN_SEC = 5.5;
// A fighting squad whose foe drifts just out of reach keeps its footing briefly instead of shuffling after it
const FOOTING_SLACK = 0.6;
const FOOTING_TICKS = 30;
const FACING_MIRROR_ENTER = -0.5;
const FACING_MIRROR_EXIT = 0.25;
const FACING_FLIP_DWELL_TICKS = 22;

function unitTickSlot(u) {
  if (typeof u._slotHash === 'number') return u._slotHash;
  const s = String(u.id ?? '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  u._slotHash = h & 3;
  return u._slotHash;
}
const WALL_COVER_MULT = 0.55;
const NEIGHBOUR_MORALE_WINDOW_TICKS = 5 * SIM_TICK_RATE;
const NEIGHBOUR_MORALE_CAP_5S = 20;
const WAVERING_FLOOR = 16;
const WAVERING_ENTER_RATIO = 0.28;
const WAVERING_EXIT_RATIO = 0.42;
const ARMY_ROUT_WINDOW_TICKS = 3 * SIM_TICK_RATE;
const ARMY_ROUT_MAX_PCT_3S = 0.15;
const RALLY_CLEAR_DIST = 4.5;
const RALLY_MIN_HP_RATIO = 0.22;
const RALLY_THRESHOLD = 38;

function speedProfileKey(type) {
  const s = UNIT_STATS[type];
  if (!s) return 'INFANTRY';
  if (s.isMounted) return 'CAVALRY';
  if (s.isEngine) return 'SIEGE_RAM';
  if (type === UNIT_TYPES.ARCHER) return 'ARCHER';
  return 'INFANTRY';
}

// Checks whether deploying a Han unit at (col, row) triggers Back-to-the-River (Death Ground).
// True when there is a RIVER tile directly west of the unit.
export function isDeathGroundTile(stage, col, row) {
  if (!stage || !stage.grid) return false;
  if (col <= 0 || col >= GRID_COLS || row < 0 || row >= GRID_ROWS) return false;
  const tile = stage.grid[row][col];
  if (tile === TERRAIN.RIVER || tile === TERRAIN.WALL || tile === TERRAIN.GATE) return false;
  return stage.grid[row][col - 1] === TERRAIN.RIVER;
}

function normalizeTarget(targetPos) {
  if (!targetPos) return null;
  return { x: Number(targetPos.x), y: Number(targetPos.y) };
}

function normalizeScheduledInputs(scheduledInputs) {
  if (!Array.isArray(scheduledInputs) || scheduledInputs.length === 0) return [];
  return scheduledInputs
    .map((entry, index) => ({
      tick: Math.max(0, Math.floor(Number(entry.tick) || 0)),
      id: entry.id,
      target: normalizeTarget(entry.target ?? (entry.x !== undefined && entry.y !== undefined ? { x: entry.x, y: entry.y } : null)),
      unitIds: Array.isArray(entry.unitIds) ? entry.unitIds.slice() : null,
      unitOrder: entry.order ? { ...entry.order } : null,
      unitId: entry.unitId || null,
      seqIndex: index,
    }))
    .sort((a, b) => a.tick - b.tick || a.seqIndex - b.seqIndex);
}

const STALL_TICKS = 90 * SIM_TICK_RATE;
const ANTI_STALL_INTERVAL_TICKS = 20 * SIM_TICK_RATE;

export class BattleEngine {
  constructor({
    stage,
    hanDeployments,
    chuDeployments,
    doctrine,
    besiegeDays = 0,
    starving = false,
    seed = 'BATTLE-DEFAULT',
    rng = null,
    scheduledInputs = null,
    selectedStratagems = undefined,
    warPlans = [],
    watchMode = false,
    enemySelectedStratagems = undefined,
    watchCommanders = null,
    listeners = {},
  }) {
    this.stage = {
      ...stage,
      grid: stage.grid.map((row) => row.slice()),
      gates: stage.gates.map((g) => ({ ...g })),
      flagPos: { ...stage.flagPos },
    };
    this.doctrine = doctrine;
    this.besiegeDays = besiegeDays;
    this.starving = starving;
    this.listeners = { ...listeners };
    this.watchMode = watchMode;
    this._nextGroupId = 1;
    this._moveGroups = new Map();
    this.rng = rng ? rng.fork('battle') : new SeededRNG(seed).fork('battle');
    this.stratagems = new StratagemManager(selectedStratagems);
    this.enemyStratagems = watchMode ? new StratagemManager(enemySelectedStratagems, FACTIONS.CHU) : null;
    this.weather = new BattlefieldWeather(stage.weatherForecast);

    this.tickRate = SIM_TICK_RATE;
    this.maxTicks = battleTimeLimit(stage);
    this.fixedDt = SIM_FIXED_DT;
    this.tick = 0;
    this.lastActionTick = 0;
    this._lastCombatTick = 0;
    this._lastNudgeTick = 0;
    this.phase = BATTLE_PHASES.APPROACH;
    this.elapsed = 0;
    const isFullBattle =
      hanDeployments.length + chuDeployments.length >= 24 ||
      (Boolean(stage.campaign?.aiProfile) && hanDeployments.length + chuDeployments.length >= 12);
    this._pacing = isFullBattle ? COMBAT_PACING.BATTLE : COMBAT_PACING.SKIRMISH;
    this.finished = false;
    this.winner = null;
    this.victoryReason = null;
    this.flagCaptureProgress = 0;
    this.captureState = 'IDLE';
    this.momentum = 0;
    this.maxMomentum = 100;

    this.inputLog = [];
    this._scheduledInputs = normalizeScheduledInputs(scheduledInputs);
    this._scheduledCursor = 0;

    // Apply pre-battle siege days to gates
    const gateMult = Math.max(
      0.35,
      1 - besiegeDays * SIEGE_CONSTANTS.GATE_HP_REDUCTION_PER_DAY
    );
    for (const g of this.stage.gates) {
      g.hp = Math.round(g.maxHp * gateMult);
      g.breached = g.hp <= 0;
      g.sallyOpenTimer = 0;
      g.sallyCooldown = 0;
    }
    // Each side is led by its general's learned brain; training swaps them
    this.brains = brainsFor(this.stage, watchCommanders);
    this.wallCol = this.stage.gates.length > 0 ? Math.min(...this.stage.gates.map((g) => g.col)) : 9;

    this.walls = new Map();
    this.moats = new Map();
    const wallHp = this._pacing === COMBAT_PACING.BATTLE ? 960 : (TERRAIN_CONFIG[TERRAIN.WALL].baseHp || 480);
    for (let r = 0; r < GRID_ROWS; r++) {
      for (let c = 0; c < GRID_COLS; c++) {
        const t = this.stage.grid[r][c];
        if (t === TERRAIN.WALL) {
          this.walls.set(`${c},${r}`, {
            col: c,
            row: r,
            maxHp: wallHp,
            hp: wallHp,
            collapsed: false,
          });
        } else if (t === TERRAIN.MOAT) {
          this.moats.set(`${c},${r}`, {
            col: c,
            row: r,
            fillProgress: 0,
            fillNeeded: 2.5,
            bridged: false,
          });
        }
      }
    }

    this.ladders = [];
    this._nextLadderId = 1;
    this._ladderEdgeMap = new Map();
    this._towerBridgeMap = new Map();
    this.projectiles = [];
    this._nextProjId = 1;
    this.wallDefenseStock = this.walls.size > 0 ? Math.max(4, Math.round(this.walls.size * 0.45)) : 0;
    this._wallDefenseCooldowns = new Map();
    this._wallDefSubTick = 0;
    this._ladderWallsCacheTick = -1;
    this._ladderWallTargets = [];
    this.wallEngines = [];
    this._initWallEngines();

    const cellCount = GRID_COLS * GRID_ROWS;
    this._gateByIdx = new Array(cellCount).fill(null);
    for (const g of this.stage.gates) {
      this._gateByIdx[g.row * GRID_COLS + g.col] = g;
    }
    this._wallByIdx = new Array(cellCount).fill(null);
    for (const w of this.walls.values()) {
      this._wallByIdx[w.row * GRID_COLS + w.col] = w;
    }
    this._moatByIdx = new Array(cellCount).fill(null);
    for (const m of this.moats.values()) {
      this._moatByIdx[m.row * GRID_COLS + m.col] = m;
    }
    this._climbEdgeSet = new Set();
    this._intactGates = this.stage.gates.filter((g) => !g.breached);
    this._intactGatesTick = -1;

    this.objective = this._initObjective(this.stage);
    this.granaries = this.objective.granaries || [];
    this.signalRevealed = false;
    this.secondaryPoints = this._initSecondaryPoints();

    this.units = [];
    this._routTicks = {
      [FACTIONS.HAN]: [],
      [FACTIONS.CHU]: [],
    };
    this.commanderId = null;
    this._initUnits(hanDeployments, chuDeployments);
    this.initialCounts = {
      [FACTIONS.HAN]: hanDeployments.length,
      [FACTIONS.CHU]: chuDeployments.length,
    };
    this._bucketGrid = Array.from({ length: cellCount }, () => []);
    this._activeHan = [];
    this._activeChu = [];
    this._bfsVisited = new Uint8Array(cellCount);
    this._bfsDist = new Int16Array(cellCount);
    this._bfsQueue = new Int16Array(cellCount);
    this._compOpen = new Int16Array(cellCount);
    this._compChu = new Int16Array(cellCount);
    this._compChuMounted = new Int16Array(cellCount);
    this._compClimb = new Int16Array(cellCount);
    this._compWall = new Int16Array(cellCount);
    this._connectivityKey = '';
    this._connectivityDirty = true;
    this._hasSiegeTowers = hanDeployments.some((d) => d.type === UNIT_TYPES.SIEGE_TOWER);
    this._hasGenerals =
      hanDeployments.some((d) => d.type === UNIT_TYPES.GENERAL) ||
      chuDeployments.some((d) => d.type === UNIT_TYPES.GENERAL);
    this._flowCache = new Map();
    this._routedFlowCache = new Map();
    this._bucketsTick = -1;
    this._hasDynamicClimbers = false;
    this._sepOut = { vx: 0, vy: 0 };
    this._wpOut = { x: 0, y: 0, gatesOnPath: [] };
    this.commandSystem = new CommandSystem(this, warPlans);
    this.ambushSystem = new AmbushSystem(this);
    this.watchMode = watchMode;
  }

  _initObjective(stage) {
    const raw = stage.campaign?.objective || stage.objective || { type: OBJECTIVE_TYPES.TAKE_TENT };
    const type = raw.type || OBJECTIVE_TYPES.TAKE_TENT;
    const obj = { type };
    if (type === OBJECTIVE_TYPES.BURN_GRANARIES) {
      obj.granaries = (raw.granaries || []).map((g, i) => ({
        id: i,
        col: g.col,
        row: g.row,
        hp: g.hp || 160,
        maxHp: g.hp || 160,
        burned: false,
      }));
    } else if (type === OBJECTIVE_TYPES.HOLD_POINT && raw.point) {
      obj.holdPoint = {
        id: 'primary_hold',
        kind: raw.point.kind || 'GATEHOUSE',
        col: raw.point.col,
        row: raw.point.row,
        x: raw.point.col + 0.5,
        y: raw.point.row + 0.5,
        radius: raw.point.radius || 1.75,
        seconds: raw.point.seconds || 16,
        progress: 0,
        state: 'IDLE',
      };
    } else if (type === OBJECTIVE_TYPES.ESCORT_TRAIN && raw.targetPos) {
      obj.targetPos = {
        col: raw.targetPos.col,
        row: raw.targetPos.row,
        x: raw.targetPos.col + 0.5,
        y: raw.targetPos.row + 0.5,
        radius: raw.targetPos.radius || 1.8,
      };
    } else if (type === OBJECTIVE_TYPES.SURVIVE_RELIEF) {
      obj.surviveSeconds = raw.surviveSeconds || 65;
    }
    return obj;
  }

  _initSecondaryPoints() {
    const points = [];
    const primaryHold = this.objective?.holdPoint;
    let gateCount = 0;
    for (let i = 0; i < this.stage.gates.length && gateCount < 2; i++) {
      const g = this.stage.gates[i];
      if (g.breached || g.col > this.wallCol + 2) continue;
      if (primaryHold && primaryHold.col === g.col && primaryHold.row === g.row) continue;
      gateCount++;
      points.push({
        id: `gatehouse_${i}`,
        kind: 'GATEHOUSE',
        col: g.col,
        row: g.row,
        x: g.col + 0.35,
        y: g.row + 0.5,
        radius: 1.18,
        seconds: this._pacing === COMBAT_PACING.BATTLE ? 38 : 18,
        progress: 0,
        state: 'IDLE',
        done: false,
        gate: g,
      });
    }

    // Add one Signal Tower strongpoint on a mid-field hill or open flank
    let sigTile = null;
    let bestSigScore = -Infinity;
    for (let r = 1; r < GRID_ROWS - 1; r++) {
      for (let c = 9; c <= Math.min(13, this.wallCol); c++) {
        const t = this.stage.grid[r][c];
        if (t !== TERRAIN.HILL && t !== TERRAIN.PLAIN) continue;
        if (this.stage.flagPos.col === c && this.stage.flagPos.row === r) continue;
        if (primaryHold && Math.hypot(primaryHold.col - c, primaryHold.row - r) < 2.5) continue;
        if (points.some((p) => Math.hypot(p.col - c, p.row - r) < 2.8)) continue;
        const edgeDist = Math.min(r, GRID_ROWS - 1 - r);
        const score = (t === TERRAIN.HILL ? 4 : 0) + (edgeDist <= 4 ? 2 : 0) - Math.abs(c - 11) * 0.4;
        if (score > bestSigScore) {
          bestSigScore = score;
          sigTile = { col: c, row: r };
        }
      }
    }
    if (sigTile) {
      points.push({
        id: 'signal_tower',
        kind: 'SIGNAL_TOWER',
        col: sigTile.col,
        row: sigTile.row,
        x: sigTile.col + 0.5,
        y: sigTile.row + 0.5,
        radius: 1.55,
        seconds: 7,
        progress: 0,
        state: 'IDLE',
        done: false,
      });
    }
    return points;
  }

  _initWallEngines() {
    if (this.walls.size === 0) return;
    // Place defender wall engines on bastion corner towers and watchtower wall tiles
    for (const w of this.walls.values()) {
      const isCorner = (w.row === 0 || w.row === GRID_ROWS - 1) && w.col > this.wallCol;
      if (isCorner) {
        this.wallEngines.push({
          col: w.col,
          row: w.row,
          hp: 160,
          maxHp: 160,
          alive: true,
          cooldown: 1.5,
          range: 8.5,
          minRange: 2.2,
          atk: 24,
        });
      }
    }
  }

  _initUnits(hanDeployments, chuDeployments) {
    const chuMoralePenalty = this.besiegeDays * SIEGE_CONSTANTS.ENEMY_MORALE_REDUCTION_PER_DAY;
    const hanStarvePenalty = this.starving ? SIEGE_CONSTANTS.STARVATION_MORALE_PENALTY : 0;

    let ladderIndex = 0;
    const hasWalls = this.walls.size > 0;
    for (const d of hanDeployments) {
      const stats = UNIT_STATS[d.type];
      const deathGround = isDeathGroundTile(this.stage, d.col, d.row);
      const startMorale = Math.max(
        25,
        deathGround ? stats.morale : stats.morale - hanStarvePenalty
      );
      const startX = d.col + 0.5;
      const startY = d.row + 0.5;
      const animPhase = this.rng.next() * Math.PI * 2;
      const getsLadder =
        d.hasLadder === true ||
        (d.hasLadder !== false && hasWalls && stats.canCarryLadder && ladderIndex++ % 2 === 0);

      const scaledMaxHp = Math.round(stats.maxHp * this._pacing.HP_MULT);
      this.units.push({
        id: d.id,
        faction: FACTIONS.HAN,
        type: d.type,
        x: startX,
        y: startY,
        prevX: startX,
        prevY: startY,
        facing: 0,
        prevFacing: 0,
        hp: scaledMaxHp,
        maxHp: scaledMaxHp,
        morale: startMorale,
        maxMorale: stats.morale,
        stamina: STAMINA.MAX,
        maxStamina: STAMINA.MAX,
        fatigueState: 'FRESH',
        _nudgeUntilTick: -1,
        attackTimer: 0.2,
        alive: true,
        routed: false,
        fled: false,
        wavering: false,
        routReason: null,
        routedTicks: 0,
        rallyCount: 0,
        withdrawal: null,
        _attackedSelf: false,
        _lastAttackedTick: -999,
        _lastAttackReason: 'losses',
        _neighbourLosses: [],
        deathGround,
        concealed: this.stage.grid[d.row][d.col] === TERRAIN.FOREST,
        ambushBuffTimer: 0,
        ambushShockReady: false,
        hitFlash: 0,
        animPhase,
        prevAnimPhase: animPhase,
        targetId: null,
        isMoving: false,
        hasLadder: Boolean(getsLadder),
        ammo: stats.ammo ?? null,
        aimTarget: d.aimTarget ?? null,
        dockedWall: null,
        playerOrder: null,
        _generalAura: false,
      });
    }

    for (const d of chuDeployments) {
      const stats = UNIT_STATS[d.type];
      const startMorale = Math.max(35, stats.morale - chuMoralePenalty);
      const startX = d.col + 0.5;
      const startY = d.row + 0.5;
      const animPhase = this.rng.next() * Math.PI * 2;

      const scaledChuMaxHp = Math.round(stats.maxHp * this._pacing.HP_MULT);
      this.units.push({
        id: d.id,
        faction: FACTIONS.CHU,
        type: d.type,
        x: startX,
        y: startY,
        prevX: startX,
        prevY: startY,
        facing: Math.PI,
        prevFacing: Math.PI,
        hp: scaledChuMaxHp,
        maxHp: scaledChuMaxHp,
        morale: startMorale,
        maxMorale: stats.morale,
        stamina: STAMINA.MAX,
        maxStamina: STAMINA.MAX,
        fatigueState: 'FRESH',
        _nudgeUntilTick: -1,
        attackTimer: 0.25,
        alive: true,
        routed: false,
        fled: false,
        wavering: false,
        routReason: null,
        routedTicks: 0,
        rallyCount: 0,
        withdrawal: null,
        _attackedSelf: false,
        _lastAttackedTick: -999,
        _lastAttackReason: 'losses',
        _neighbourLosses: [],
        deathGround: false,
        concealed: this.stage.grid[d.row][d.col] === TERRAIN.FOREST,
        ambushBuffTimer: 0,
        ambushShockReady: false,
        hitFlash: 0,
        animPhase,
        prevAnimPhase: animPhase,
        targetId: null,
        isMoving: false,
        hasLadder: false,
        ammo: stats.ammo ?? null,
        aimTarget: null,
        dockedWall: null,
        _generalAura: false,
      });
    }

    // Emit opening callouts for Death Ground or Starvation
    for (const u of this.units) {
      if (u.faction === FACTIONS.HAN && u.deathGround) {
        this.emitCallout('callout.death_ground', u.x, u.y - 0.35, PALETTE.deathGroundGlow);
      }
    }
    if (this.starving && this.units.some((u) => u.faction === FACTIONS.HAN)) {
      const firstHan = this.units.find((u) => u.faction === FACTIONS.HAN);
      this.emitCallout('callout.starving', firstHan.x, firstHan.y - 0.45, PALETTE.moraleLow);
    }

    if (this.objective.type === OBJECTIVE_TYPES.KILL_COMMANDER) {
      const chuUnits = this.units.filter((u) => u.faction === FACTIONS.CHU);
      const cmdr =
        chuUnits.find((u) => u.type === UNIT_TYPES.GENERAL) ||
        chuUnits
          .slice()
          .sort((a, b) => {
            const ra = UNIT_STATS[a.type].isRanged ? 0 : 1;
            const rb = UNIT_STATS[b.type].isRanged ? 0 : 1;
            if (ra !== rb) return rb - ra;
            return b.maxHp - a.maxHp;
          })[0];
      if (cmdr) {
        cmdr.isCommander = true;
        if (!this.watchMode) {
          cmdr.maxHp = Math.round(cmdr.maxHp * 5.2);
          cmdr.hp = cmdr.maxHp;
          cmdr.maxMorale = Math.max(cmdr.maxMorale, 300);
          cmdr.morale = cmdr.maxMorale;
        }
        if (this.stage.campaign) {
          const keepCol = Math.min(GRID_COLS - 2, Math.max(this.walls.size > 0 ? this.wallCol + 5 : 19, this.stage.flagPos.col));
          const keepRow = this.stage.flagPos.row;
          const kt = this.stage.grid[keepRow]?.[keepCol];
          if (kt && kt !== TERRAIN.WALL && kt !== TERRAIN.RIVER && kt !== TERRAIN.MOAT && kt !== TERRAIN.GATE) {
            cmdr.x = keepCol + 0.5;
            cmdr.y = keepRow + 0.5;
            cmdr.prevX = cmdr.x;
            cmdr.prevY = cmdr.y;
          }
        }
        this.commanderId = cmdr.id;
      }
    }

    if (this.objective.type === OBJECTIVE_TYPES.ESCORT_TRAIN) {
      const spawnRows = [6, 8, 5, 9, 4, 10];
      let spawned = 0;
      for (const sr of spawnRows) {
        if (spawned >= 2) break;
        for (let sc = 1; sc <= 3; sc++) {
          const t = this.stage.grid[sr]?.[sc];
          if (t !== TERRAIN.PLAIN && t !== TERRAIN.FORD && t !== TERRAIN.HILL) continue;
          if (this.units.some((u) => Math.floor(u.x) === sc && Math.floor(u.y) === sr)) continue;
          const sx = sc + 0.5;
          const sy = sr + 0.5;
          const st = UNIT_STATS[UNIT_TYPES.SIEGE_RAM];
          this.units.push({
            id: `han_train_${++spawned}`,
            faction: FACTIONS.HAN,
            type: UNIT_TYPES.SIEGE_RAM,
            isSiegeTrain: true,
            x: sx,
            y: sy,
            prevX: sx,
            prevY: sy,
            facing: 0,
            prevFacing: 0,
            hp: 950,
            maxHp: 950,
            morale: 120,
            maxMorale: 120,
            stamina: STAMINA.MAX,
            maxStamina: STAMINA.MAX,
            fatigueState: 'FRESH',
            _nudgeUntilTick: -1,
            attackTimer: 0.2,
            alive: true,
            routed: false,
            fled: false,
            wavering: false,
            routReason: null,
            routedTicks: 0,
            rallyCount: 0,
            withdrawal: null,
            _attackedSelf: false,
            _lastAttackedTick: -999,
            _lastAttackReason: 'losses',
            _neighbourLosses: [],
            deathGround: false,
            concealed: false,
            ambushBuffTimer: 0,
            ambushShockReady: false,
            hitFlash: 0,
            animPhase: spawned,
            prevAnimPhase: spawned,
            targetId: null,
            isMoving: false,
            hasLadder: false,
            ammo: null,
            aimTarget: null,
            dockedWall: null,
            playerOrder: null,
            _generalAura: false,
            startTrainX: sx,
            speed: st.speed,
          });
          break;
        }
      }
    }
  }

  emitEvent(name, payload) {
    if (name === 'hit') recordThreat(this, payload.attacker, payload.defender);
    if (name !== 'callout' && name !== 'battleEnd') this.lastActionTick = this.tick;
    if (
      name === 'hit' ||
      name === 'gateHit' ||
      name === 'gateBreach' ||
      name === 'wallCollapsed' ||
      name === 'wallSapped' ||
      name === 'granaryBurned'
    ) {
      this._lastCombatTick = this.tick;
    }
    if (this.listeners && typeof this.listeners[name] === 'function') {
      this.listeners[name](payload);
    }
  }

  emitCallout(i18nKey, x, y, color = '#f5e6c8') {
    this.emitEvent('callout', { key: i18nKey, x, y, color });
  }

  // Adds earned Command Momentum clamped between 0 and maxMomentum.
  addMomentum(amount) {
    this.momentum = Math.max(0, Math.min(this.maxMomentum || 100, (this.momentum || 0) + amount));
  }

  // Issues a tactical command to living squads of the chosen faction and records it in inputLog.
  issueOrder(unitIds, order) {
    if (this.finished || !Array.isArray(unitIds) || unitIds.length === 0 || !order) return false;
    const appliedIds = this._applyOrderInternal(unitIds, order);
    if (appliedIds.length === 0) return false;
    this.inputLog.push({
      tick: this.tick,
      id: 'ORDER',
      target: null,
      unitIds: appliedIds,
      order: { ...order },
    });
    return true;
  }

  signalColumn(id, faction = FACTIONS.HAN) {
    if (this.finished || !this.commandSystem.signal(id, faction)) return false;
    this.ambushSystem.signal(this.commandSystem.column(id, faction));
    this.inputLog.push({ tick: this.tick, id: 'SIGNAL', target: { x: id, y: faction === FACTIONS.HAN ? 0 : 1 } });
    return true;
  }

  _applyOrderInternal(unitIds, order) {
    if (order.kind === 'MOVE' && (!Number.isFinite(order.x) || !Number.isFinite(order.y) || order.x < 0 || order.x >= GRID_COLS || order.y < 0 || order.y >= GRID_ROWS)) return [];
    const idSet = new Set(unitIds);
    const faction = order.faction || FACTIONS.HAN;
    const eligible = [];
    for (const u of this.units) {
      if (!u.alive || u.fled || (u.routed && order.kind !== 'RALLY') || u.faction !== faction || !idSet.has(u.id)) continue;
      eligible.push(u);
    }
    if (eligible.length === 0) return [];

    const passCheck = (col, row, type, fac) => this.isTilePassable(col, row, type, fac);
    const hasCoords = Number.isFinite(order.x) && Number.isFinite(order.y);
    let slotMap = null;
    let groupId = null;

    if (order.kind === 'MOVE' && hasCoords) {
      const slots = computeFormationSlots(eligible, { x: Number(order.x), y: Number(order.y) }, {
        facing: Number.isFinite(order.facing) ? Number(order.facing) : null,
        width: Number.isFinite(order.width) ? Number(order.width) : null,
        isTilePassable: passCheck,
      });
      slotMap = new Map(slots.map((s) => [s.unitId, s]));
      if (eligible.length > 1) {
        groupId = this._nextGroupId++;
        const minSpeed = Math.min(...eligible.map((u) => UNIT_STATS[u.type].speed));
        this._moveGroups.set(groupId, { ids: eligible.map((u) => u.id), minSpeed });
      }
    } else if (order.kind === 'FALL_BACK' && eligible.length > 1) {
      const dir = faction === FACTIONS.HAN ? -1 : 1;
      const cx = eligible.reduce((n, u) => n + u.x, 0) / eligible.length;
      const cy = eligible.reduce((n, u) => n + u.y, 0) / eligible.length;
      const targetX = Math.max(1.2, Math.min(GRID_COLS - 1.2, cx + dir * 4.5));
      const slots = computeFormationSlots(eligible, { x: targetX, y: cy }, {
        facing: faction === FACTIONS.HAN ? 0 : Math.PI,
        isTilePassable: passCheck,
      });
      slotMap = new Map(slots.map((s) => [s.unitId, s]));
      groupId = this._nextGroupId++;
      const minSpeed = Math.min(...eligible.map((u) => UNIT_STATS[u.type].speed));
      this._moveGroups.set(groupId, { ids: eligible.map((u) => u.id), minSpeed });
    } else if (['ATTACK_MOVE', 'CHARGE', 'FLANK_LEFT', 'FLANK_RIGHT'].includes(order.kind) && hasCoords && eligible.length > 1) {
      const slots = computeFormationSlots(eligible, { x: Number(order.x), y: Number(order.y) }, {
        facing: Number.isFinite(order.facing) ? Number(order.facing) : null,
        width: Number.isFinite(order.width) ? Number(order.width) : null,
        isTilePassable: passCheck,
      });
      slotMap = new Map(slots.map((s) => [s.unitId, s]));
    }

    const appliedIds = [];
    for (const u of eligible) {
      if (ORDER_KINDS.includes(order.kind) && !['MOVE', 'FOCUS', 'HOLD', 'FALL_BACK'].includes(order.kind)) {
        const slot = slotMap?.get(u.id);
        const unitOrder = slot ? { ...order, x: slot.x, y: slot.y, facing: slot.facing } : order;
        if (this.commandSystem.apply(u, unitOrder)) appliedIds.push(u.id);
        continue;
      }
      u.manualOverride = order.source !== 'PLAN';
      u.tacticalOrder = null;
      u.orderLabel = order.kind;
      u.orderReason = null;
      u.holdFire = false;
      if (u.ambushWaiting && ['FOCUS', 'ADVANCE'].includes(order.kind)) this.ambushSystem.releaseUnits([u]);
      u.ambushWaiting = false;
      if (order.kind === 'ADVANCE') {
        u.playerOrder = null;
        u.withdrawal = null;
        u._orderGroupId = null;
      } else if (order.kind === 'HOLD') {
        u.playerOrder = { kind: 'HOLD', x: u.x, y: u.y, facing: u.facing };
        u.withdrawal = null;
        u._orderGroupId = null;
      } else if (order.kind === 'FALL_BACK') {
        const slot = slotMap?.get(u.id);
        const destX = slot ? slot.x : (u.faction === FACTIONS.HAN ? Math.max(1.2, u.x - 4.5) : Math.min(GRID_COLS - 1.2, u.x + 4.5));
        const destY = slot ? slot.y : u.y;
        const facing = slot ? slot.facing : (u.faction === FACTIONS.HAN ? 0 : Math.PI);
        u.playerOrder = { kind: 'FALL_BACK', x: destX, y: destY, facing, groupId };
        u.withdrawal = { kind: 'FALL_BACK', x: destX, y: destY };
        u._orderGroupId = groupId;
      } else if (order.kind === 'MOVE') {
        const slot = slotMap?.get(u.id);
        const destX = slot ? slot.x : Number(order.x);
        const destY = slot ? slot.y : Number(order.y);
        const facing = slot ? slot.facing : null;
        u.playerOrder = { kind: 'MOVE', x: destX, y: destY, facing, groupId };
        u.withdrawal = null;
        u._orderGroupId = groupId;
      } else if (order.kind === 'FOCUS') {
        u.playerOrder = {
          kind: 'FOCUS',
          targetId: order.targetId || null,
          x: order.x != null ? Number(order.x) : null,
          y: order.y != null ? Number(order.y) : null,
        };
        u.withdrawal = null;
        u._orderGroupId = null;
      } else {
        continue;
      }
      appliedIds.push(u.id);
    }
    if (order.kind === 'FALL_BACK' && appliedIds.length > 0) {
      this.emitEvent('banner', { key: 'banner.withdraw_order', faction, kind: 'FALL_BACK' });
    }
    return appliedIds;
  }

  // Records a ground bombardment point for a Trebuchet unit and logs it for deterministic replay.
  issueArtilleryAim(unitId, x, y) {
    if (this.finished) return false;
    const ok = this.setArtilleryTarget(unitId, x, y);
    if (ok) {
      this.inputLog.push({
        tick: this.tick,
        id: 'AIM',
        target: x != null && y != null ? { x: Number(x), y: Number(y) } : null,
        unitId,
      });
    }
    return ok;
  }

  // Sets a Trebuchet aim target directly without appending to inputLog.
  setArtilleryTarget(unitId, x, y) {
    const u = this.units.find((unit) => unit.id === unitId && unit.alive);
    if (!u || u.type !== UNIT_TYPES.TREBUCHET) return false;
    u.aimTarget = x != null && y != null ? { x: Number(x), y: Number(y) } : null;
    return true;
  }

  // Damages a destructible wall tile and turns it into passable rubble when collapsed.
  damageWall(col, row, dmg) {
    const key = `${col},${row}`;
    const wall = this.walls.get(key);
    if (!wall || wall.collapsed) return false;
    wall.hp = Math.max(0, wall.hp - dmg);
    this.emitEvent('wallHit', { wall, dmg });
    if (wall.hp > 0) return false;

    wall.collapsed = true;
    this.walls.delete(key);
    this._wallByIdx[row * GRID_COLS + col] = null;
    this.stage.grid[row][col] = TERRAIN.RUBBLE;
    this.ladders = this.ladders.filter((l) => l.col !== col || l.row !== row);
    for (const u of this.units) {
      if (u.dockedWall && u.dockedWall.col === col && u.dockedWall.row === row) {
        u.dockedWall = null;
      }
    }
    for (const eng of this.wallEngines) {
      if (eng.col === col && eng.row === row) eng.alive = false;
    }
    this._connectivityKey = '';
    this.emitEvent('wallCollapse', { col, row });
    this.emitCallout('callout.wall_breached', col + 0.5, row + 0.25, '#e2a354');
    this.addMomentum(12);
    this._forEachNearbyUnit(col + 0.5, row + 0.5, 4.0, (ally) => {
      if (ally.alive && !ally.routed && ally.faction === FACTIONS.CHU) {
        this.applyMoraleDamage(ally, 8, col + 0.5, row + 0.5, { isNeighbour: true, reason: 'losses' });
      }
    });
    return true;
  }

  // Activates a stratagem at the current simulation tick and records it in the input log.
  // @returns {boolean} true if activated.
  getFactionStratagems(faction) { return faction === FACTIONS.HAN ? this.stratagems : this.enemyStratagems; }

  activateFactionStratagem(faction, id, targetPos = null) {
    if (faction === FACTIONS.HAN) return this.activateStratagem(id, targetPos);
    if (this.finished || !this.enemyStratagems?.activate(id, targetPos, this)) return false;
    this.inputLog.push({ tick: this.tick, id: 'FACTION_STRATAGEM', target: normalizeTarget(targetPos), order: { faction, stratagem: id } });
    if (id === 'REVEAL' && targetPos) this.ambushSystem.flare(faction, targetPos, 5);
    return true;
  }

  activateStratagem(id, targetPos = null) {
    if (this.finished) return false;
    const normalizedTarget = normalizeTarget(targetPos);
    const ok = this.stratagems.activate(id, normalizedTarget, this);
    if (ok) {
      if (id === 'REVEAL' && normalizedTarget) this.ambushSystem.flare(FACTIONS.HAN, normalizedTarget, 5);
      this.inputLog.push({
        tick: this.tick,
        id,
        target: normalizedTarget,
      });
    }
    return ok;
  }

  getInputLog() {
    return this.inputLog.map((entry) => {
      const out = {
        tick: entry.tick,
        id: entry.id,
        target: entry.target ? { x: entry.target.x, y: entry.target.y } : null,
      };
      if (entry.unitIds) out.unitIds = entry.unitIds.slice();
      if (entry.order) out.order = { ...entry.order };
      if (entry.unitId) out.unitId = entry.unitId;
      return out;
    });
  }

  getTerrainAt(x, y) {
    const c = x < 0 ? 0 : x >= GRID_COLS ? GRID_COLS - 1 : x | 0;
    const r = y < 0 ? 0 : y >= GRID_ROWS ? GRID_ROWS - 1 : y | 0;
    return this.stage.grid[r][c];
  }

  getGateAt(col, row) {
    if (col < 0 || col >= GRID_COLS || row < 0 || row >= GRID_ROWS) return null;
    return this._gateByIdx[row * GRID_COLS + col];
  }

  isGatePassable(col, row, faction = null) {
    const gate = this.getGateAt(col, row);
    if (!gate) return false;
    // An open sally gate lets either side through, so a fast attacker can force the way in.
    return gate.breached || gate.sallyOpenTimer > 0;
  }

  isOnWall(unit) {
    return this.getTerrainAt(unit.x, unit.y) === TERRAIN.WALL;
  }

  isWallOrShutGate(col, row) {
    if (col < 0 || col >= GRID_COLS || row < 0 || row >= GRID_ROWS) return false;
    const t = this.stage.grid[row][col];
    if (t === TERRAIN.WALL) return true;
    if (t === TERRAIN.GATE) return !this.isGatePassable(col, row);
    return false;
  }

  // Returns true when height difference or an intervening wall/shut gate blocks melee combat.
  isMeleeBlocked(attacker, defender) {
    const attackerOnWall = this.isOnWall(attacker);
    const defenderOnWall = this.isOnWall(defender);
    if (attackerOnWall !== defenderOnWall) return true;

    const ac = Math.floor(attacker.x);
    const ar = Math.floor(attacker.y);
    const dc = Math.floor(defender.x);
    const dr = Math.floor(defender.y);

    if (!attackerOnWall && Math.abs(ac - dc) === 1 && Math.abs(ar - dr) === 1) {
      if (this.isWallOrShutGate(ac, dr) || this.isWallOrShutGate(dc, ar)) return true;
    }

    const samples = 12;
    for (let i = 1; i < samples; i++) {
      const s = i / samples;
      const sx = attacker.x + (defender.x - attacker.x) * s;
      const sy = attacker.y + (defender.y - attacker.y) * s;
      const sc = Math.floor(sx);
      const sr = Math.floor(sy);
      if (sc === ac && sr === ar) continue;
      if (sc === dc && sr === dr) continue;
      const t = this.stage.grid[sr]?.[sc];
      if (!attackerOnWall && t === TERRAIN.WALL) return true;
      if (t === TERRAIN.GATE && !this.isGatePassable(sc, sr)) return true;
    }
    return false;
  }

  isTilePassable(col, row, unitType, faction = null) {
    if (col < 0 || col >= GRID_COLS || row < 0 || row >= GRID_ROWS) return false;
    const t = this.stage.grid[row][col];
    if (t === TERRAIN.RIVER) return false;
    if (t === TERRAIN.MOAT) return Boolean(this._moatByIdx[row * GRID_COLS + col]?.bridged);
    if (t === TERRAIN.STAIRS) return Boolean(UNIT_STATS[unitType]?.isFoot);
    if (t === TERRAIN.WALL) return unitType === UNIT_TYPES.ARCHER;
    if (t === TERRAIN.GATE) return this.isGatePassable(col, row, faction);
    return true;
  }

  _hasClimbEdge(c1, r1, c2, r2) {
    if (this._climbEdgeSet.size === 0) return false;
    const a = r1 * GRID_COLS + c1;
    const b = r2 * GRID_COLS + c2;
    return this._climbEdgeSet.has((a << 10) | b) || this._climbEdgeSet.has((b << 10) | a);
  }

  canTraverseEdge(c1, r1, c2, r2, unitType, allowIntactGates = false, allowClimb = false, faction = null) {
    if (c2 < 0 || c2 >= GRID_COLS || r2 < 0 || r2 >= GRID_ROWS) return false;
    const t2 = this.stage.grid[r2][c2];
    const t1 = this.stage.grid[r1]?.[c1];
    const stats = UNIT_STATS[unitType];
    if (!stats) return false;

    if (t2 === TERRAIN.WALL) {
      if (!stats.isFoot) return false;
      if (t1 === TERRAIN.WALL || t1 === TERRAIN.STAIRS) return true;
      if (allowClimb && this._hasClimbEdge(c1, r1, c2, r2)) return true;
      return false;
    }
    if (t1 === TERRAIN.WALL && t2 !== TERRAIN.WALL && t2 !== TERRAIN.STAIRS) {
      if (!allowClimb || !this._hasClimbEdge(c1, r1, c2, r2)) return false;
    }
    if (t2 === TERRAIN.GATE && allowIntactGates) return true;
    return this.isTilePassable(c2, r2, unitType, faction);
  }

  canStepBetween(fromX, fromY, toX, toY, unitType, allowClimb = true, faction = null) {
    const fc = Math.floor(fromX);
    const fr = Math.floor(fromY);
    const tc = Math.floor(toX);
    const tr = Math.floor(toY);
    if (fc === tc && fr === tr) {
      const t = this.stage.grid[tr]?.[tc];
      if (t === TERRAIN.WALL) return Boolean(UNIT_STATS[unitType]?.isFoot);
      return this.isTilePassable(tc, tr, unitType, faction);
    }
    if (Math.abs(fc - tc) + Math.abs(fr - tr) === 1) {
      return this.canTraverseEdge(fc, fr, tc, tr, unitType, false, allowClimb, faction);
    }
    if (fc !== tc && fr !== tr) {
      return (
        this.canTraverseEdge(fc, fr, tc, fr, unitType, false, allowClimb, faction) &&
        this.canTraverseEdge(fc, fr, fc, tr, unitType, false, allowClimb, faction) &&
        this.canTraverseEdge(tc, fr, tc, tr, unitType, false, allowClimb, faction)
      );
    }
    return false;
  }

  _rebuildSpatialBuckets() {
    for (let i = 0; i < this._bucketGrid.length; i++) {
      this._bucketGrid[i].length = 0;
    }
    this._activeHan.length = 0;
    this._activeChu.length = 0;
    for (const u of this.units) {
      if (!u.alive || u.fled) continue;
      const c = Math.max(0, Math.min(GRID_COLS - 1, Math.floor(u.x)));
      const r = Math.max(0, Math.min(GRID_ROWS - 1, Math.floor(u.y)));
      const idx = r * GRID_COLS + c;
      u._cellIdx = idx;
      u._isOnWall = this.stage.grid[r][c] === TERRAIN.WALL;
      this._bucketGrid[idx].push(u);
      if (!u.routed) {
        if (u.faction === FACTIONS.HAN) this._activeHan.push(u);
        else this._activeChu.push(u);
      }
    }
    this._bucketsTick = this.tick;
  }

  _ensureBuckets() {
    if (this._bucketsTick !== this.tick) this._rebuildSpatialBuckets();
  }

  _forEachNearbyUnit(x, y, radius, fn) {
    this._ensureBuckets();
    const c0 = Math.max(0, Math.floor(x - radius));
    const c1 = Math.min(GRID_COLS - 1, Math.floor(x + radius));
    const r0 = Math.max(0, Math.floor(y - radius));
    const r1 = Math.min(GRID_ROWS - 1, Math.floor(y + radius));
    for (let r = r0; r <= r1; r++) {
      const rowOffset = r * GRID_COLS;
      for (let c = c0; c <= c1; c++) {
        const bucket = this._bucketGrid[rowOffset + c];
        for (let i = 0; i < bucket.length; i++) {
          fn(bucket[i]);
        }
      }
    }
  }

  getConnectivitySignature() {
    let sig = '';
    for (let i = 0; i < this.stage.gates.length; i++) {
      const g = this.stage.gates[i];
      sig += g.breached ? '2' : g.sallyOpenTimer > 0 ? '1' : '0';
    }
    sig += `|w:${this.walls.size}|l:${this._ladderEdgeMap.size}|t:${this._towerBridgeMap.size}`;
    if (this.moats.size > 0) {
      let mBits = 0;
      for (const m of this.moats.values()) if (m.bridged) mBits++;
      sig += `|m:${mBits}`;
    }
    return sig;
  }

  _rebuildEdgeMaps() {
    this._ladderEdgeMap.clear();
    this._towerBridgeMap.clear();
    this._climbEdgeSet.clear();
    if (this.ladders.length > 0) {
      for (const l of this.ladders) {
        if (!l.active) continue;
        this._ladderEdgeMap.set(`${l.fromCol},${l.fromRow}|${l.col},${l.row}`, l);
        const a = l.fromRow * GRID_COLS + l.fromCol;
        const b = l.row * GRID_COLS + l.col;
        this._climbEdgeSet.add((a << 10) | b);
      }
    }
    if (this._hasSiegeTowers) {
      for (const u of this.units) {
        if (u.alive && !u.routed && u.type === UNIT_TYPES.SIEGE_TOWER && u.dockedWall) {
          const d = u.dockedWall;
          this._towerBridgeMap.set(`${d.fromCol},${d.fromRow}|${d.col},${d.row}`, u);
          const a = d.fromRow * GRID_COLS + d.fromCol;
          const b = d.row * GRID_COLS + d.col;
          this._climbEdgeSet.add((a << 10) | b);
        }
      }
    }
  }

  _fillComponents(targetArr, edgeFn) {
    targetArr.fill(-1);
    let compId = 0;
    const queue = this._bfsQueue;
    const total = GRID_COLS * GRID_ROWS;
    for (let start = 0; start < total; start++) {
      if (targetArr[start] !== -1) continue;
      const sc = start % GRID_COLS;
      const sr = Math.floor(start / GRID_COLS);
      const t = this.stage.grid[sr][sc];
      if (t === TERRAIN.RIVER) continue;
      if (t === TERRAIN.MOAT && !this.moats.get(`${sc},${sr}`)?.bridged) continue;
      if (t === TERRAIN.GATE && !edgeFn(sc, sr, sc, sr)) continue;
      if (t === TERRAIN.WALL && !edgeFn(sc, sr, sc, sr)) continue;
      targetArr[start] = compId;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      while (head < tail) {
        const curr = queue[head++];
        const cc = curr % GRID_COLS;
        const cr = Math.floor(curr / GRID_COLS);
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nc = cc + dc;
          const nr = cr + dr;
          if (nc < 0 || nc >= GRID_COLS || nr < 0 || nr >= GRID_ROWS) continue;
          const nIdx = nr * GRID_COLS + nc;
          if (targetArr[nIdx] !== -1 || !edgeFn(cc, cr, nc, nr)) continue;
          targetArr[nIdx] = compId;
          queue[tail++] = nIdx;
        }
      }
      compId++;
    }
  }

  _ensureConnectivity() {
    if (!this._connectivityDirty && this._connectivityKey !== '') return;
    this._connectivityDirty = false;
    this._rebuildEdgeMaps();
    const key = this.getConnectivitySignature();
    if (key === this._connectivityKey) return;
    this._connectivityKey = key;
    this._flowCache.clear();
    this._routedFlowCache.clear();
    this._hasDynamicClimbers = this._ladderEdgeMap.size > 0 || this._towerBridgeMap.size > 0;
    this._fillComponents(this._compOpen, (c1, r1, c2, r2) => this.isTilePassable(c2, r2, UNIT_TYPES.CAVALRY, FACTIONS.HAN));
    this._fillComponents(this._compChuMounted, (c1, r1, c2, r2) => this.canTraverseEdge(c1, r1, c2, r2, UNIT_TYPES.CAVALRY, true, false, FACTIONS.CHU));
    this._fillComponents(
      this._compChu,
      (c1, r1, c2, r2) => this.canTraverseEdge(c1, r1, c2, r2, UNIT_TYPES.INFANTRY, true, true, FACTIONS.CHU)
    );
    this._fillComponents(
      this._compClimb,
      (c1, r1, c2, r2) => this.canTraverseEdge(c1, r1, c2, r2, UNIT_TYPES.INFANTRY, false, true, FACTIONS.HAN)
    );
    this._fillComponents(this._compWall, (c1, r1, c2, r2) => this.isTilePassable(c2, r2, UNIT_TYPES.ARCHER, FACTIONS.HAN));
  }

  canUnitReach(u, goalX, goalY, allowIntactGates = false) {
    this._ensureConnectivity();
    const uc = Math.max(0, Math.min(GRID_COLS - 1, Math.floor(u.x)));
    const ur = Math.max(0, Math.min(GRID_ROWS - 1, Math.floor(u.y)));
    const gc = Math.max(0, Math.min(GRID_COLS - 1, Math.floor(goalX)));
    const gr = Math.max(0, Math.min(GRID_ROWS - 1, Math.floor(goalY)));
    const uIdx = ur * GRID_COLS + uc;
    const gIdx = gr * GRID_COLS + gc;
    if (u.type === UNIT_TYPES.ARCHER && this.isOnWall(u) && this.stage.grid[gr][gc] === TERRAIN.WALL) {
      return this._compWall[uIdx] !== -1 && this._compWall[uIdx] === this._compWall[gIdx];
    }
    const comp = allowIntactGates
      ? (UNIT_STATS[u.type]?.isFoot ? this._compChu : this._compChuMounted)
      : UNIT_STATS[u.type]?.isFoot
        ? this._compClimb
        : this._compOpen;
    return comp[uIdx] !== -1 && comp[uIdx] === comp[gIdx];
  }

  hasReachableAdjacent(u, col, row, allowIntactGates = false) {
    this._ensureConnectivity();
    const uc = Math.max(0, Math.min(GRID_COLS - 1, Math.floor(u.x)));
    const ur = Math.max(0, Math.min(GRID_ROWS - 1, Math.floor(u.y)));
    const comp = allowIntactGates
      ? (UNIT_STATS[u.type]?.isFoot ? this._compChu : this._compChuMounted)
      : UNIT_STATS[u.type]?.isFoot
        ? this._compClimb
        : this._compOpen;
    const uComp = comp[ur * GRID_COLS + uc];
    if (uComp === -1) return false;
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nc = col + dc;
      const nr = row + dr;
      if (nc < 0 || nc >= GRID_COLS || nr < 0 || nr >= GRID_ROWS) continue;
      if (comp[nr * GRID_COLS + nc] === uComp) return true;
    }
    return false;
  }

  _getGoalFlowField(goalX, goalY, unitType, allowIntactGates, allowIntactGateGoal, stopInRange) {
    this._ensureConnectivity();
    const gc = goalX < 0 ? 0 : goalX >= GRID_COLS ? GRID_COLS - 1 : goalX | 0;
    const gr = goalY < 0 ? 0 : goalY >= GRID_ROWS ? GRID_ROWS - 1 : goalY | 0;
    const isFoot = Boolean(UNIT_STATS[unitType]?.isFoot);
    const isArcher = unitType === UNIT_TYPES.ARCHER;
    const rangeTag = stopInRange > 0 ? Math.round(stopInRange * 10) : 0;
    const roleTag = isArcher ? 2 : isFoot ? 1 : 0;
    const key =
      (gc << 20) |
      (gr << 15) |
      (roleTag << 12) |
      ((allowIntactGates ? 1 : 0) << 11) |
      ((allowIntactGateGoal ? 1 : 0) << 10) |
      (rangeTag & 1023);
    const cached = this._flowCache.get(key);
    if (cached) return cached;

    const total = GRID_COLS * GRID_ROWS;
    const nextIdx = new Int16Array(total).fill(-1);
    const dist = this._bfsDist;
    dist.fill(-1);
    const queue = this._bfsQueue;
    let head = 0;
    let tail = 0;

    const factionTag = allowIntactGates ? FACTIONS.CHU : FACTIONS.HAN;
    const canWalk = (c, r) =>
      this.isTilePassable(c, r, unitType, factionTag) ||
      (isFoot && this.stage.grid[r][c] === TERRAIN.WALL) ||
      (allowIntactGates && this.stage.grid[r][c] === TERRAIN.GATE);

    // Reverse step check: can a unit move FROM (nc, nr) TO (cc, cr)?
    const canReverseStep = (nc, nr, cc, cr) =>
      this.canTraverseEdge(nc, nr, cc, cr, unitType, allowIntactGates, isFoot, factionTag);

    if (rangeTag > 0) {
      const limit = stopInRange * 0.92;
      for (let r = 0; r < GRID_ROWS; r++) {
        for (let c = 0; c < GRID_COLS; c++) {
          if (!canWalk(c, r)) continue;
          if (Math.hypot(goalX - (c + 0.5), goalY - (r + 0.5)) <= limit) {
            const idx = r * GRID_COLS + c;
            dist[idx] = 0;
            nextIdx[idx] = idx;
            queue[tail++] = idx;
          }
        }
      }
    } else {
      const goalIdx = gr * GRID_COLS + gc;
      const goalTerrain = this.stage.grid[gr][gc];
      if (allowIntactGateGoal && (goalTerrain === TERRAIN.GATE || goalTerrain === TERRAIN.WALL || goalTerrain === TERRAIN.MOAT)) {
        dist[goalIdx] = 0;
        nextIdx[goalIdx] = goalIdx;
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nc = gc + dc;
          const nr = gr + dr;
          if (nc < 0 || nc >= GRID_COLS || nr < 0 || nr >= GRID_ROWS) continue;
          if (!this.isTilePassable(nc, nr, unitType, factionTag)) continue;
          const idx = nr * GRID_COLS + nc;
          dist[idx] = 1;
          nextIdx[idx] = goalIdx;
          queue[tail++] = idx;
        }
      } else if (canWalk(gc, gr)) {
        dist[goalIdx] = 0;
        nextIdx[goalIdx] = goalIdx;
        queue[tail++] = goalIdx;
      }
    }

    while (head < tail) {
      const curr = queue[head++];
      const cc = curr % GRID_COLS;
      const cr = Math.floor(curr / GRID_COLS);
      const nextDist = dist[curr] + 1;
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nc = cc + dc;
        const nr = cr + dr;
        if (nc < 0 || nc >= GRID_COLS || nr < 0 || nr >= GRID_ROWS) continue;
        const nIdx = nr * GRID_COLS + nc;
        if (dist[nIdx] !== -1 || !canReverseStep(nc, nr, cc, cr)) continue;
        dist[nIdx] = nextDist;
        nextIdx[nIdx] = curr;
        queue[tail++] = nIdx;
      }
    }

    const field = { nextIdx };
    this._flowCache.set(key, field);
    return field;
  }

  // Computes the next passable waypoint toward (goalX, goalY), or null if unreachable.
  findNextWaypoint(startX, startY, goalX, goalY, unitType, options = false, allowIntactGatesArg = false, stopInRangeArg = 0) {
    let allowIntactGateGoal = false;
    let allowIntactGates = false;
    let stopInRange = 0;
    if (typeof options === 'boolean') {
      allowIntactGateGoal = options;
      allowIntactGates = Boolean(allowIntactGatesArg);
      stopInRange = stopInRangeArg > 0 ? stopInRangeArg : 0;
    } else if (options) {
      allowIntactGateGoal = Boolean(options.allowIntactGateGoal);
      allowIntactGates = Boolean(options.allowIntactGates);
      stopInRange = options.stopInRange > 0 ? options.stopInRange : 0;
    }
    const sc = Math.max(0, Math.min(GRID_COLS - 1, Math.floor(startX)));
    const sr = Math.max(0, Math.min(GRID_ROWS - 1, Math.floor(startY)));
    const startIdx = sr * GRID_COLS + sc;

    const flow = this._getGoalFlowField(
      goalX,
      goalY,
      unitType,
      allowIntactGates,
      allowIntactGateGoal,
      stopInRange
    );

    const nxt = flow.nextIdx[startIdx];
    if (nxt === -1) return null;
    if (nxt === startIdx) {
      if (stopInRange > 0) return null;
      return { x: goalX, y: goalY, gatesOnPath: [] };
    }

    const nc = nxt % GRID_COLS;
    const nr = Math.floor(nxt / GRID_COLS);
    const gatesOnPath = [];
    if (this.stage.grid[nr][nc] === TERRAIN.GATE) {
      gatesOnPath.push({ col: nc, row: nr });
    } else {
      const nxt2 = flow.nextIdx[nxt];
      if (nxt2 !== -1 && nxt2 !== nxt) {
        const c2 = nxt2 % GRID_COLS;
        const r2 = Math.floor(nxt2 / GRID_COLS);
        if (this.stage.grid[r2][c2] === TERRAIN.GATE) {
          gatesOnPath.push({ col: c2, row: r2 });
        }
      }
    }
    return { x: nc + 0.5, y: nr + 0.5, gatesOnPath };
  }

  getActiveGates() {
    if (this._intactGatesTick !== this.tick) {
      this._intactGates = this.stage.gates.filter((g) => !g.breached);
      this._intactGatesTick = this.tick;
    }
    return this._intactGates;
  }

  getUnitEffectiveRange(u) {
    const stats = UNIT_STATS[u.type];
    let range = stats.range;
    const terrain = this.getTerrainAt(u.x, u.y);
    if (stats.isRanged && TERRAIN_CONFIG[terrain].archerRangeBonus) {
      range *= 1 + TERRAIN_CONFIG[terrain].archerRangeBonus;
    }
    return range;
  }

  updateConcealment() {
    this._ensureBuckets();
    for (const u of this.units) {
      if (!u.alive || u.routed) {
        u.concealed = false;
        continue;
      }
      if (u.revealedUntil > this.tick) { u.concealed = false; continue; }
      if ((this.getFactionStratagems(u.faction)?.nightRaidTimer > 0 || u.smokeUntil > this.tick)) {
        u.concealed = true;
        continue;
      }
      const terrain = this.getTerrainAt(u.x, u.y);
      if (terrain !== TERRAIN.FOREST) {
        u.concealed = false;
        continue;
      }
      let spotted = false;
      this._forEachNearbyUnit(u.x, u.y, 2.2, (other) => {
        if (spotted || !other.alive || other.routed || other.faction === u.faction) return;
        if (Math.hypot(other.x - u.x, other.y - u.y) <= 2.05) {
          spotted = true;
        }
      });
      u.concealed = !spotted;
    }
  }

  // How many squads have each squad as their foe, which the learned weights read as focus fire
  _countAim() {
    for (const u of this.units) u._aimedBy = 0;
    for (const u of this.units) {
      if (!u.alive || u.routed || u._aimId == null) continue;
      const foe = this._unitById.get(u._aimId);
      if (foe) foe._aimedBy += 1;
    }
  }

  _postRelief(u) {
    const post = u.playerOrder;
    const near = (e) => Math.hypot(e.x - post.x, e.y - post.y) <= POST_LEASH;
    u._postFoe = reliefTarget(this, u, near, u._postFoe);
    if (u._postFoe) return unitTarget(u, u._postFoe);
    const dist = Math.hypot(post.x - u.x, post.y - u.y);
    return dist > 0.55 ? { kind: 'REPOSITION', x: post.x, y: post.y, dist } : null;
  }

  selectTarget(u) {
    this._ensureBuckets();
    const stats = UNIT_STATS[u.type];
    const allowIntactGates = u.faction === FACTIONS.CHU;
    const intactGates = this.getActiveGates();
    const effectiveRange = this.getUnitEffectiveRange(u);
    const heldTarget = () => {
      if (u.holdFire) return null;
      if (u.type === UNIT_TYPES.TREBUCHET) {
        if ((u.ammo ?? 0) <= 0) return null;
        if (u.aimTarget) {
          const dist = Math.hypot(u.aimTarget.x - u.x, u.aimTarget.y - u.y);
          return dist <= effectiveRange && dist >= (stats.minRange || 0)
            ? { kind: 'GROUND', x: u.aimTarget.x, y: u.aimTarget.y, dist } : null;
        }
      }
      return chooseTarget(this, u, { key: 'hold', hold: true, bonus: e => fieldBonus(this, u, e) });
    };

    // A squad that has marched to its post fights in reach, helps a neighbour, then walks back
    if (!u.holdFire && u.playerOrder?.kind === 'HOLD' && (u.playerOrder.waiting || u.playerOrder.arrived && !this.watchMode)) {
      return heldTarget() || this._postRelief(u);
    }

    // Player tactical orders override default targeting until resolved
    if (u.playerOrder && (u.manualOverride || !u.tacticalOrder || u.playerOrder.kind !== 'HOLD')) {
      const po = u.playerOrder;
      if (po.kind === 'MOVE' || po.kind === 'FALL_BACK') {
        const d = Math.hypot(po.x - u.x, po.y - u.y);
        if (d <= 0.26) {
          if (Number.isFinite(po.facing)) u.facing = po.facing;
          u.playerOrder = { kind: 'HOLD', x: po.x, y: po.y, facing: u.facing, arrived: true };
          u.withdrawal = null;
          u._orderGroupId = null;
        } else {
          // Fight an enemy directly blocking the path without cancelling the move order
          if (po.kind === 'MOVE' && !u.holdFire) {
            const ux = (po.x - u.x) / d;
            const uy = (po.y - u.y) / d;
            let blocker = null;
            let bestBDist = 1.25;
            const prevBlocker = u._moveBlockerId ? this._unitById?.get(u._moveBlockerId) : null;
            if (prevBlocker && visible(this, u, prevBlocker)) {
              const pdx = prevBlocker.x - u.x, pdy = prevBlocker.y - u.y;
              const pd = Math.hypot(pdx, pdy);
              if (pd <= 1.55 && inReach(this, u, prevBlocker, pd) && pdx * ux + pdy * uy >= -0.25 && Math.abs(pdx * uy - pdy * ux) <= 0.85) {
                blocker = prevBlocker;
                bestBDist = pd;
              }
            }
            if (!blocker) {
              this._forEachNearbyUnit(u.x, u.y, 1.25, (e) => {
                if (!visible(this, u, e)) return;
                const dx = e.x - u.x, dy = e.y - u.y;
                const ed = Math.hypot(dx, dy);
                if (ed > bestBDist || !inReach(this, u, e, ed)) return;
                // Only actual contact on the forward movement corridor interrupts a move.
                if (dx * ux + dy * uy < -.15 || Math.abs(dx * uy - dy * ux) > .6) return;
                bestBDist = ed;
                blocker = e;
              });
            }
            u._moveBlockerId = blocker ? blocker.id : null;
            if (blocker) return unitTarget(u, blocker);
          } else {
            u._moveBlockerId = null;
          }
          return { kind: 'REPOSITION', x: po.x, y: po.y, dist: d, groupId: po.groupId || null };
        }
      } else if (po.kind === 'FOCUS' && po.targetId) {
        const tgt = this.units.find((e) => e.id === po.targetId && e.faction !== u.faction && e.alive && !e.routed && !e.concealed && (!this.watchMode || this.ambushSystem.canSee(u.faction, e)));
        if (!tgt) {
          u.playerOrder = { kind: 'HOLD', x: u.x, y: u.y, facing: u.facing };
        } else {
          return { kind: 'UNIT', unit: tgt, x: tgt.x, y: tgt.y, dist: Math.hypot(tgt.x - u.x, tgt.y - u.y) };
        }
      }
    }

    const autonomous = this.watchMode && !u.manualOverride && !u.holdFire && !u.ambushWaiting &&
      ['ATTACK_MOVE', 'CHARGE', 'FLANK_LEFT', 'FLANK_RIGHT'].includes(u.tacticalOrder?.kind) &&
      (u.tacticalOrder.reached || u.playerOrder?.arrived || Math.hypot(u.x - u.tacticalOrder.x, u.y - u.tacticalOrder.y) < 0.65 || this.tick < (u._planBlockedUntil || 0));
    if (autonomous) {
      u.tacticalOrder.reached = true;
      const contact = chooseTarget(this, u, { key: 'advance', bonus: e => fieldBonus(this, u, e) });
      if (contact) { u.playerOrder = null; return contact; }
    }
    // Finished assault columns use field objectives and breach routes when no opponent can be reached.
    if (!autonomous && u.playerOrder?.kind === 'HOLD' && (u.manualOverride || !u.tacticalOrder)) return heldTarget();
    const decoy = this.getFactionStratagems(u.faction === FACTIONS.HAN ? FACTIONS.CHU : FACTIONS.HAN)?.activeDecoy;
    if (decoy) {
      const dist = Math.hypot(decoy.x - u.x, decoy.y - u.y);
      const decoyLimit = u._followingDecoy ? decoy.radius + 1.2 : decoy.radius;
      if (dist <= decoyLimit) {
        u._followingDecoy = true;
        return { kind: 'DECOY', x: decoy.x, y: decoy.y, dist };
      }
    }
    u._followingDecoy = false;
    // AI watch plans can respond to nearby fights, but human plans and guard posts cannot.
    const plan = u.tacticalOrder;
    if (this.watchMode && !u.manualOverride && !u.holdFire && ['ATTACK_MOVE', 'CHARGE'].includes(plan?.kind)) {
      const foe = reliefTarget(this, u, e => Math.hypot(e.x - plan.x, e.y - plan.y) <= 6.5, u._reliefFoe);
      u._reliefFoe = foe;
      if (foe && (!u.playerOrder || u.playerOrder.kind === 'HOLD')) {
        u.playerOrder = null;
        return unitTarget(u, foe);
      }
    } else {
      u._reliefFoe = null;
    }
    const commandTarget = autonomous ? null : this.commandSystem.target(u);
    if (commandTarget) return commandTarget;
    if (!autonomous && u.playerOrder?.kind === 'HOLD') return heldTarget();

    // Docked siege towers act as fixed assault bridges onto the wall parapet.
    if (u.type === UNIT_TYPES.SIEGE_TOWER && u.dockedWall) {
      return null;
    }

    // Han Siege Towers prioritize reaching intact outer wall tiles.
    if (u.faction === FACTIONS.HAN && u.type === UNIT_TYPES.SIEGE_TOWER && this.walls.size > 0) {
      let bestWall = null;
      let bestDist = Infinity;
      for (const w of this.walls.values()) {
        if (!this.hasReachableAdjacent(u, w.col, w.row, false)) continue;
        const alreadyDocked = this.units.some(
          (other) => other.alive && other.dockedWall && other.dockedWall.col === w.col && other.dockedWall.row === w.row
        );
        if (alreadyDocked) continue;
        const d = Math.hypot(w.col + 0.5 - u.x, w.row + 0.5 - u.y);
        if (d < bestDist) {
          bestDist = d;
          bestWall = w;
        }
      }
      if (bestWall) {
        return { kind: 'WALL', wall: bestWall, x: bestWall.col + 0.5, y: bestWall.row + 0.5, dist: bestDist };
      }
    }

    // Han Engineers bridge moats blocking approach, then sap reachable outer walls or gates.
    if (u.faction === FACTIONS.HAN && u.type === UNIT_TYPES.ENGINEER) {
      const adjacentEnemy = this._activeChu.find(
          (e) => e.alive && !e.routed && !e.concealed && (e._isOnWall ?? this.isOnWall(e)) === (u._isOnWall ?? this.isOnWall(u)) && Math.hypot(e.x - u.x, e.y - u.y) <= 1.25
        );
      if (!adjacentEnemy) {
        let bestStruct = null;
        let bestStructDist = Infinity;
        for (const w of this.walls.values()) {
          if (!this.hasReachableAdjacent(u, w.col, w.row, false)) continue;
          const d = Math.hypot(w.col + 0.5 - u.x, w.row + 0.5 - u.y);
          if (d < bestStructDist) {
            bestStructDist = d;
            bestStruct = { kind: 'WALL', wall: w, x: w.col + 0.5, y: w.row + 0.5, dist: d };
          }
        }
        for (const g of intactGates) {
          if (!this.hasReachableAdjacent(u, g.col, g.row, false)) continue;
          const d = Math.hypot(g.col + 0.5 - u.x, g.row + 0.5 - u.y);
          if (d < bestStructDist) {
            bestStructDist = d;
            bestStruct = { kind: 'GATE', gate: g, x: g.col + 0.5, y: g.row + 0.5, dist: d };
          }
        }
        if (bestStruct) return bestStruct;

        let bestMoat = null;
        let bestMoatDist = Infinity;
        for (const m of this.moats.values()) {
          if (m.bridged || !this.hasReachableAdjacent(u, m.col, m.row, false)) continue;
          const d = Math.hypot(m.col + 0.5 - u.x, m.row + 0.5 - u.y);
          if (d < bestMoatDist) {
            bestMoatDist = d;
            bestMoat = m;
          }
        }
        if (bestMoat) {
          return { kind: 'MOAT', moat: bestMoat, x: bestMoat.col + 0.5, y: bestMoat.row + 0.5, dist: bestMoatDist };
        }
      }
    }

    // Trebuchet honors manual aim point or selects high value structures and clusters within arc range.
    if (u.type === UNIT_TYPES.TREBUCHET) {
      if ((u.ammo ?? 0) <= 0) return null;
      const minR = stats.minRange || 0;
      if (u.aimTarget) {
        const d = Math.hypot(u.aimTarget.x - u.x, u.aimTarget.y - u.y);
        return { kind: 'GROUND', x: u.aimTarget.x, y: u.aimTarget.y, dist: d };
      }
      let bestArt = null;
      let bestArtScore = -Infinity;
      const enemies = u.faction === FACTIONS.HAN ? this._activeChu : this._activeHan;
      if (u.faction === FACTIONS.HAN) {
        for (const eng of this.wallEngines) {
          if (!eng.alive) continue;
          const ex = eng.col + 0.5;
          const ey = eng.row + 0.5;
          const d = Math.hypot(ex - u.x, ey - u.y);
          if (d < minR) continue;
          const score = 14 - d * 0.6;
          if (score > bestArtScore) {
            bestArtScore = score;
            bestArt = { kind: 'GROUND', x: ex, y: ey, dist: d };
          }
        }
        for (const g of intactGates) {
          const gx = g.col + 0.5;
          const gy = g.row + 0.5;
          const d = Math.hypot(gx - u.x, gy - u.y);
          if (d < minR) continue;
          const score = 12 - d * 0.55;
          if (score > bestArtScore) {
            bestArtScore = score;
            bestArt = { kind: 'GROUND', x: gx, y: gy, dist: d };
          }
        }
      }
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (!e.alive || e.routed || e.concealed) continue;
      if (this.watchMode && !this.ambushSystem.canSee(u.faction, e)) continue;
        const d = Math.hypot(e.x - u.x, e.y - u.y);
        if (d < minR) continue;
        let cluster = 0;
        this._forEachNearbyUnit(e.x, e.y, stats.splashRadius || 1.35, (near) => {
          if (near.alive && !near.routed && near.faction === e.faction) cluster++;
        });
        const bonus = (this.isOnWall(e) ? 3.5 : 0) + (UNIT_STATS[e.type]?.isEngine ? 5 : 0);
        const score = cluster * 3.0 + bonus - d * 0.55;
        if (score > bestArtScore && (d <= effectiveRange || !bestArt)) {
          bestArtScore = score;
          bestArt = { kind: 'GROUND', x: e.x, y: e.y, dist: d };
        }
      }
      if (bestArt) return bestArt;
    }

    // Han Siege Trains march straight to the breakthrough zone (battering gates if blocked)
    if (u.isSiegeTrain && this.objective.targetPos) {
      const tp = this.objective.targetPos;
      if (!this.canUnitReach(u, tp.col, tp.row, false) && intactGates.length > 0) {
        let nearestGate = null;
        let bestDist = Infinity;
        for (const g of intactGates) {
          if (!this.hasReachableAdjacent(u, g.col, g.row, false)) continue;
          const d = Math.hypot(g.col + 0.5 - u.x, g.row + 0.5 - u.y);
          if (d < bestDist) {
            bestDist = d;
            nearestGate = g;
          }
        }
        if (nearestGate) {
          return { kind: 'GATE', gate: nearestGate, x: nearestGate.col + 0.5, y: nearestGate.row + 0.5, dist: bestDist };
        }
      }
      return { kind: 'FLAG', x: tp.x, y: tp.y, dist: Math.hypot(tp.x - u.x, tp.y - u.y) };
    }

    // Han Siege Rams prioritize reachable intact gates above all else
    if (u.faction === FACTIONS.HAN && u.type === UNIT_TYPES.SIEGE_RAM && intactGates.length > 0) {
      let nearestGate = null;
      let bestDist = Infinity;
      for (const g of intactGates) {
        if (!this.hasReachableAdjacent(u, g.col, g.row, false)) continue;
        const d = Math.hypot(g.col + 0.5 - u.x, g.row + 0.5 - u.y);
        if (d < bestDist) {
          bestDist = d;
          nearestGate = g;
        }
      }
      if (nearestGate) {
        return { kind: 'GATE', gate: nearestGate, x: nearestGate.col + 0.5, y: nearestGate.row + 0.5, dist: bestDist };
      }
    }

    const uIdx = u._cellIdx ?? (Math.max(0, Math.min(GRID_ROWS - 1, Math.floor(u.y))) * GRID_COLS + Math.max(0, Math.min(GRID_COLS - 1, Math.floor(u.x))));
    const comp = allowIntactGates
      ? (stats.isFoot ? this._compChu : this._compChuMounted)
      : stats.isFoot ? this._compClimb : this._compOpen;
    const uComp = comp[uIdx];
    let bestEnemy = chooseTarget(this, u, { bonus: e => fieldBonus(this, u, e) });

    // Ladder bearing foot soldiers march to intact outer walls when gates block or parapet foes hold walls.
    if (u.faction === FACTIONS.HAN && u.hasLadder && this.walls.size > 0 && (!bestEnemy || (intactGates.length > 0 && bestEnemy.dist > 3.2))) {
      if (this._ladderWallsCacheTick !== this.tick) {
        this._ladderWallsCacheTick = this.tick;
        const cachedWalls = [];
        for (const w of this.walls.values()) {
          if (w.col > this.wallCol + 3) continue;
          let foeNear = 0;
          this._forEachNearbyUnit(w.col + 0.5, w.row + 0.5, 2.5, (other) => {
            if (other.alive && !other.routed && other.faction === FACTIONS.CHU && this.isOnWall(other)) foeNear++;
          });
          cachedWalls.push({ w, foeNear });
        }
        this._ladderWallTargets = cachedWalls;
      }

      let bestWall = null;
      let bestWallScore = -Infinity;
      for (let i = 0; i < this._ladderWallTargets.length; i++) {
        const { w, foeNear } = this._ladderWallTargets[i];
        let adjOk = false;
        if (w.col > 0 && comp[w.row * GRID_COLS + (w.col - 1)] === uComp) adjOk = true;
        else if (w.col + 1 < GRID_COLS && comp[w.row * GRID_COLS + (w.col + 1)] === uComp) adjOk = true;
        else if (w.row > 0 && comp[(w.row - 1) * GRID_COLS + w.col] === uComp) adjOk = true;
        else if (w.row + 1 < GRID_ROWS && comp[(w.row + 1) * GRID_COLS + w.col] === uComp) adjOk = true;
        if (!adjOk) continue;
        const d = Math.hypot(w.col + 0.5 - u.x, w.row + 0.5 - u.y);
        const s = -d + foeNear * 1.4;
        if (s > bestWallScore) {
          bestWallScore = s;
          bestWall = w;
        }
      }
      if (bestWall) {
        const wd = Math.hypot(bestWall.col + 0.5 - u.x, bestWall.row + 0.5 - u.y);
        return { kind: 'WALL', wall: bestWall, x: bestWall.col + 0.5, y: bestWall.row + 0.5, dist: wd };
      }
    }

    // Han foot stormers near an advancing Siege Tower shelter behind it until it docks.
    if (u.faction === FACTIONS.HAN && stats.isFoot && !stats.isRanged && !u.hasLadder && !u.isSiegeTrain && this._hasSiegeTowers && intactGates.length > 0 && !bestEnemy) {
      let nearestTower = null;
      let nearestTowerDist = 4.8;
      for (let i = 0; i < this._activeHan.length; i++) {
        const ally = this._activeHan[i];
        if (!ally.alive || ally.routed || ally.type !== UNIT_TYPES.SIEGE_TOWER || ally.dockedWall) continue;
        const d = Math.hypot(ally.x - u.x, ally.y - u.y);
        if (d < nearestTowerDist) {
          nearestTowerDist = d;
          nearestTower = ally;
        }
      }
      if (nearestTower) {
        const ex = Math.max(0.6, nearestTower.x - 1.15);
        const ey = nearestTower.y;
        const d = Math.hypot(ex - u.x, ey - u.y);
        if (d <= 0.45) return null;
        return { kind: 'FLAG', x: ex, y: ey, dist: d };
      }
    }

    // If Han melee unit has no reachable enemy and intact gates remain, attack nearest reachable gate
    if (u.faction === FACTIONS.HAN && !stats.isRanged && intactGates.length > 0 && !bestEnemy) {
      let nearestGate = null;
      let bestDist = Infinity;
      for (const g of intactGates) {
        if (!this.hasReachableAdjacent(u, g.col, g.row, false)) continue;
        const d = Math.hypot(g.col + 0.5 - u.x, g.row + 0.5 - u.y);
        if (d < bestDist) {
          bestDist = d;
          nearestGate = g;
        }
      }
      if (nearestGate) {
        return { kind: 'GATE', gate: nearestGate, x: nearestGate.col + 0.5, y: nearestGate.row + 0.5, dist: bestDist };
      }
    }

    // Han units target unburned granaries on BURN_GRANARIES stages when reachable
    if (u.faction === FACTIONS.HAN && this.granaries.length > 0) {
      let bestGran = null;
      let bestGranDist = Infinity;
      for (const g of this.granaries) {
        if (g.burned) continue;
        if (!stats.isRanged && !this.hasReachableAdjacent(u, g.col, g.row, false) && !this.canUnitReach(u, g.col, g.row, false)) continue;
        const d = Math.hypot(g.col + 0.5 - u.x, g.row + 0.5 - u.y);
        if (d < bestGranDist) {
          bestGranDist = d;
          bestGran = g;
        }
      }
      if (bestGran && (!bestEnemy || bestGranDist <= effectiveRange + 1.2 || bestEnemy.dist > 2.4)) {
        return { kind: 'GRANARY', granary: bestGran, x: bestGran.col + 0.5, y: bestGran.row + 0.5, dist: bestGranDist };
      }
    }

    // Han units advance toward a reachable objective strongpoint or Command Flag once gates are open or defenders yield
    const anyGateBreached = intactGates.length < this.stage.gates.length || this.stage.gates.length === 0;
    const goalTile =
      this.objective.type === OBJECTIVE_TYPES.HOLD_POINT && this.objective.holdPoint
        ? this.objective.holdPoint
        : this.objective.type === OBJECTIVE_TYPES.ESCORT_TRAIN && this.objective.targetPos
          ? this.objective.targetPos
          : this.stage.flagPos;
    const fc = goalTile.col;
    const fr = goalTile.row;
    const canReachFlag = stats.isRanged || (uComp !== -1 && comp[fr * GRID_COLS + fc] === uComp);
    if (u.faction === FACTIONS.HAN && canReachFlag && (anyGateBreached || !bestEnemy || this.objective.type === OBJECTIVE_TYPES.HOLD_POINT)) {
      const flagX = fc + 0.5;
      const flagY = fr + 0.5;
      const flagDist = Math.hypot(flagX - u.x, flagY - u.y);
      if (!bestEnemy || (flagDist < 3.0 && bestEnemy.dist > 1.8)) {
        bestEnemy = { kind: 'FLAG', x: flagX, y: flagY, dist: flagDist };
      }
    }

    return bestEnemy;
  }

  _triggerGeneralFall(unit) {
    if (unit.type !== UNIT_TYPES.GENERAL || unit._generalFellEmitted) return;
    unit._generalFellEmitted = true;
    const shock = Math.min(22, UNIT_STATS.GENERAL.fallMoraleShock || 22);
    this.emitCallout('callout.general_fall', unit.x, unit.y - 0.4, PALETTE.moraleLow);
    this._forEachNearbyUnit(unit.x, unit.y, 5.5, (ally) => {
      if (!ally.alive || ally.routed || ally.faction !== unit.faction || ally.id === unit.id) return;
      if (Math.hypot(ally.x - unit.x, ally.y - unit.y) <= 5.5) {
        this.applyMoraleDamage(ally, shock, unit.x, unit.y, { isNeighbour: true, reason: 'general_down' });
      }
    });
  }

  applyMoraleDamage(target, amount, sourceX, sourceY, meta = null) {
    if (!target.alive || target.routed || target.isSiegeTrain) return;
    const isNeighbour = Boolean(meta?.isNeighbour);
    const reason = meta?.reason || (isNeighbour ? 'losses' : target._lastAttackReason || 'losses');

    if (!isNeighbour) {
      target._attackedSelf = true;
      target._lastAttackedTick = this.tick;
      if (meta?.reason) target._lastAttackReason = meta.reason;
    }

    if (target._generalAura) {
      amount *= 1 - UNIT_STATS.GENERAL.auraMoraleResist;
    }
    if (target.deathGround && DEATH_GROUND_BUFF.immuneToRout) {
      target.morale = Math.max(20, target.morale - amount * 0.4);
      return;
    }

    if (isNeighbour) {
      const log = target._neighbourLosses || (target._neighbourLosses = []);
      let write = 0;
      let used = 0;
      for (let i = 0; i < log.length; i++) {
        if (this.tick - log[i].tick <= NEIGHBOUR_MORALE_WINDOW_TICKS) {
          log[write++] = log[i];
          used += log[i].amount;
        }
      }
      log.length = write;
      const room = Math.max(0, NEIGHBOUR_MORALE_CAP_5S - used);
      amount = Math.min(amount, room);
      if (amount <= 0) return;
      log.push({ tick: this.tick, amount });
    }

    const enterWaver = Math.max(WAVERING_FLOOR + 4, target.maxMorale * WAVERING_ENTER_RATIO);
    const isHealthy = target.hp > target.maxHp * 0.6;
    if (isHealthy && (isNeighbour || !target._attackedSelf)) {
      target.morale = Math.max(WAVERING_FLOOR, target.morale - amount);
      if (target.morale <= enterWaver) target.wavering = true;
      return;
    }

    target.morale = Math.max(0, target.morale - amount);
    if (target.morale > 0) {
      if (target.morale <= enterWaver) target.wavering = true;
      return;
    }

    const total = this.initialCounts[target.faction] || 1;
    if (total >= 7 && !meta?.forceRout) {
      const maxIn3s = Math.max(1, Math.floor(total * ARMY_ROUT_MAX_PCT_3S));
      const rTicks = this._routTicks[target.faction];
      let write = 0;
      for (let i = 0; i < rTicks.length; i++) {
        if (this.tick - rTicks[i] <= ARMY_ROUT_WINDOW_TICKS) {
          rTicks[write++] = rTicks[i];
        }
      }
      rTicks.length = write;
      if (rTicks.length >= maxIn3s) {
        target.morale = 10;
        target.wavering = true;
        return;
      }
    }

    if (target.isCommander && target.hp > target.maxHp * 0.25 && !meta?.forceRout) {
      target.morale = WAVERING_FLOOR;
      target.wavering = true;
      return;
    }

    target.routed = true;
    target.wavering = false;
    target.withdrawal = null;
    target.concealed = false;
    target.routReason = reason;
    target.routedTicks = 0;
    this._routTicks[target.faction].push(this.tick);
    this.emitCallout(`callout.routed_${reason}`, target.x, target.y - 0.35, PALETTE.moraleLow);
    this.emitEvent('rout', { unit: target, sourceX, sourceY, reason });
    if (target.faction === FACTIONS.CHU) this.addMomentum(8);
    this._triggerGeneralFall(target);

    // Localized morale penalty to nearby allies (capped over 5s)
    this._forEachNearbyUnit(target.x, target.y, 2.7, (ally) => {
      if (!ally.alive || ally.routed || ally.faction !== target.faction || ally.id === target.id) return;
      if (Math.hypot(ally.x - target.x, ally.y - target.y) <= 2.6) {
        this.applyMoraleDamage(ally, 7, target.x, target.y, { isNeighbour: true, reason: 'losses' });
      }
    });
  }

  resolveAttack(attacker, target) {
    attacker.lastStrikeTick = this.tick;
    if (attacker.ambushHidden) this.ambushSystem.exposed(attacker, 'ATTACK');
    if (attacker.ambushStrikeReady && target.kind === 'UNIT') {
      target.unit.stunnedUntil = this.tick + 30; attacker.ambushStrikeReady = false;
      this.emitCallout('ambush.stagger', target.unit.x, target.unit.y - .4, '#b8902f');
    }
    const stats = UNIT_STATS[attacker.type];
    const terrainA = this.getTerrainAt(attacker.x, attacker.y);
    attacker.concealed = false;
    this._updateFacing(attacker, Math.atan2(target.y - attacker.y, target.x - attacker.x), { attack: true });
    const generalAtkMult = attacker._generalAura ? 1 + UNIT_STATS.GENERAL.auraAtkBonus : 1.0;

    if (target.kind === 'DECOY') {
      if (stats.isRanged) {
        this.emitEvent('arrow', {
          fromX: attacker.x,
          fromY: attacker.y,
          toX: target.x,
          toY: target.y,
          faction: attacker.faction,
        });
      }
      return;
    }

    if (attacker.type === UNIT_TYPES.TREBUCHET) {
      if ((attacker.ammo ?? 0) <= 0) return;
      attacker.ammo -= 1;
      const dist = Math.hypot(target.x - attacker.x, target.y - attacker.y);
      const flightTime = Math.max(0.75, Math.min(1.65, dist * 0.135));
      this.projectiles.push({
        id: this._nextProjId++,
        kind: 'STONE',
        faction: attacker.faction,
        fromX: attacker.x,
        fromY: attacker.y,
        x: attacker.x,
        y: attacker.y,
        prevX: attacker.x,
        prevY: attacker.y,
        toX: target.x,
        toY: target.y,
        progress: 0,
        flightTime,
        splashRadius: stats.splashRadius || 1.35,
        atk: stats.atk * generalAtkMult * (attacker.deathGround ? DEATH_GROUND_BUFF.atkMult : 1),
        structureDamage: (stats.structureDamage || 95) * generalAtkMult,
        moraleShock: stats.moraleShock || 22,
        splashFriendly: true,
        attackerType: attacker.type,
      });
      this.emitEvent('stoneLaunch', { fromX: attacker.x, fromY: attacker.y, toX: target.x, toY: target.y, faction: attacker.faction });
      if (attacker.ammo === 0) {
        this.emitCallout('callout.out_of_ammo', attacker.x, attacker.y - 0.35, PALETTE.parchment);
      }
      return;
    }

    if (target.kind === 'WALL' && attacker.type === UNIT_TYPES.ENGINEER) {
      const sapDmg = (stats.wallSapDamage || 38) * generalAtkMult * (attacker.deathGround ? DEATH_GROUND_BUFF.atkMult : 1);
      this.damageWall(target.wall.col, target.wall.row, sapDmg);
      return;
    }

    if (target.kind === 'GRANARY') {
      const gran = target.granary;
      if (!gran || gran.burned) return;
      const granRoleMult = stats.isEngineer ? 2.0 : stats.isRanged ? 0.85 : stats.isMounted ? 0.45 : 1.35;
      let dmg = stats.atk * granRoleMult * generalAtkMult * this._pacing.DMG_MULT;
      if (stats.isRanged && this.walls.size > 0 && this.getActiveGates().length === this.stage.gates.length && this.stage.gates.length > 0) {
        dmg *= 0.25;
      }
      if (attacker.deathGround) dmg *= DEATH_GROUND_BUFF.atkMult;
      gran.hp = Math.max(0, gran.hp - dmg);
      if (stats.isRanged) {
        this.emitEvent('arrow', { fromX: attacker.x, fromY: attacker.y, toX: target.x, toY: target.y, faction: attacker.faction });
      } else {
        this.emitEvent('hit', { attacker, defender: { x: target.x, y: target.y, faction: FACTIONS.CHU }, dmg, isRanged: false, isFlank: false });
      }
      if (gran.hp <= 0 && !gran.burned) {
        gran.burned = true;
        this.emitCallout('callout.granary_burned', gran.col + 0.5, gran.row + 0.2, '#d96b27');
        this.addMomentum(10);
      }
      return;
    }

    if (target.kind === 'GATE') {
      const gate = target.gate;
      if (gate.breached) return;
      let dmg = stats.atk * stats.gateDamageMult * generalAtkMult;
      if (attacker.deathGround) dmg *= DEATH_GROUND_BUFF.atkMult;
      gate.hp = Math.max(0, gate.hp - dmg);
      this.emitEvent('gateHit', { gate, dmg, attacker });

      if (gate.hp <= 0 && !gate.breached) {
        gate.breached = true;
        this._connectivityDirty = true;
        this._connectivityKey = '';
        this.emitEvent('gateBreach', { gate });
        this.emitCallout('callout.gate_breached', gate.col + 0.5, gate.row + 0.2, '#e2a354');
        this.addMomentum(12);

        // Losing a City Gate shocks defenders near the gate
        for (const u of this.units) {
          if (u.alive && !u.routed && u.faction === FACTIONS.CHU && Math.hypot(u.x - (gate.col + 0.5), u.y - (gate.row + 0.5)) <= 7.5) {
            this.applyMoraleDamage(u, 12, gate.col + 0.5, gate.row + 0.5, { isNeighbour: true, reason: 'gate_lost' });
          }
        }
      }
      return;
    }

    if (attacker.type === UNIT_TYPES.GREAT_CROSSBOW && target.kind === 'UNIT') {
      const dx = target.x - attacker.x;
      const dy = target.y - attacker.y;
      const dist = Math.hypot(dx, dy) || 1;
      const ux = dx / dist;
      const uy = dy / dist;
      const rayLen = dist + (stats.pierceLength || 3.4);
      const endX = Math.max(0.2, Math.min(GRID_COLS - 0.2, attacker.x + ux * rayLen));
      const endY = Math.max(0.2, Math.min(GRID_ROWS - 0.2, attacker.y + uy * rayLen));
      const enemies = attacker.faction === FACTIONS.HAN ? this._activeChu : this._activeHan;
      const hits = [];
      for (const e of enemies) {
        if (!e.alive || e.routed || e.concealed) continue;
        const rx = e.x - attacker.x;
        const ry = e.y - attacker.y;
        const proj = rx * ux + ry * uy;
        if (proj < 0.4 || proj > rayLen) continue;
        const perp = Math.abs(rx * -uy + ry * ux);
        if (perp <= 0.5) hits.push({ unit: e, proj });
      }
      hits.sort((a, b) => a.proj - b.proj);
      const maxTargets = stats.pierceMaxTargets || 4;
      const falloffs = [1.0, 0.85, 0.7, 0.55];
      const inFile = hits.length >= 2;
      for (let i = 0; i < Math.min(maxTargets, hits.length); i++) {
        const hitUnit = hits[i].unit;
        const defStats = UNIT_STATS[hitUnit.type];
        const terrainD = this.getTerrainAt(hitUnit.x, hitUnit.y);
        let bdmg = stats.atk * falloffs[i] * generalAtkMult * this.getCoverMult(attacker, hitUnit);
        bdmg *= TERRAIN_CONFIG[terrainA].archerDmgMult || 1.0;
        bdmg *= TERRAIN_CONFIG[terrainD].arrowDmgMult || 1.0;
        const counterMult = getCounterMultiplier(attacker.type, hitUnit.type, { inFile, dist });
        bdmg *= counterMult;
        if (dist < 1.8 && hitUnit.type !== UNIT_TYPES.SIEGE_TOWER && hitUnit.type !== UNIT_TYPES.GENERAL) {
          bdmg *= 0.25;
        }
        let shieldBlock = 1.0;
        if (defStats.frontalArrowReduction >= 0.45) {
          const hitAngle = Math.atan2(hitUnit.y - attacker.y, hitUnit.x - attacker.x);
          let aDiff = Math.abs(hitAngle - hitUnit.facing);
          if (aDiff > Math.PI) aDiff = Math.PI * 2 - aDiff;
          if (aDiff >= 1.95) {
            shieldBlock = 1 - defStats.frontalArrowReduction * 0.85;
            bdmg *= shieldBlock;
          }
        }
        if (attacker.deathGround) bdmg *= DEATH_GROUND_BUFF.atkMult;
        const atkStam = this.getStaminaEffects(attacker);
        const dmgScale = this._pacing.RANGED_DMG_MULT ?? this._pacing.DMG_MULT;
        bdmg = Math.max(shieldBlock < 1 ? 2 : 6, bdmg - defStats.armor * 0.45) * dmgScale * atkStam.dmgMult;
        if (hitUnit.deathGround) bdmg *= DEATH_GROUND_BUFF.dmgTakenMult;
        hitUnit.hp = Math.max(0, hitUnit.hp - bdmg);
        hitUnit.hitFlash = 0.2;
        this.emitEvent('hit', { attacker, defender: hitUnit, dmg: bdmg, isRanged: true, isFlank: false, isCounter: counterMult >= 1.25 });
        this.applyMoraleDamage(hitUnit, (stats.moraleShock || 14) * falloffs[i] * shieldBlock * this._pacing.MORALE_SHOCK_MULT, attacker.x, attacker.y, { isNeighbour: false, reason: 'losses' });
        if (hitUnit.hp <= 0) {
          hitUnit.alive = false;
          this.emitEvent('death', { unit: hitUnit });
          this._triggerGeneralFall(hitUnit);
        }
      }
      this.emitEvent('greatBolt', { fromX: attacker.x, fromY: attacker.y, toX: endX, toY: endY, faction: attacker.faction });
      return;
    }

    if (target.kind !== 'UNIT' || !target.unit.alive) return;
    const defender = target.unit;
    if (!stats.isRanged && this.isMeleeBlocked(attacker, defender)) return;
    const defStats = UNIT_STATS[defender.type];
    const terrainD = this.getTerrainAt(defender.x, defender.y);

    // Angle check for Flanking / Rear Charge
    const attackAngle = Math.atan2(defender.y - attacker.y, defender.x - attacker.x);
    let angleDiff = Math.abs(attackAngle - defender.facing);
    if (angleDiff > Math.PI) angleDiff = Math.PI * 2 - angleDiff;
    const isFlankOrRear = angleDiff < 1.95;

    let dmg = stats.atk * generalAtkMult * this.getCoverMult(attacker, defender);
    let moraleShock = stats.moraleShock;

    if (attacker.deathGround) {
      dmg *= DEATH_GROUND_BUFF.atkMult;
    }

    if (stats.isRanged) {
      dmg *= TERRAIN_CONFIG[terrainA].archerDmgMult || 1.0;
      dmg *= TERRAIN_CONFIG[terrainD].arrowDmgMult || 1.0;
      if (this.getFactionStratagems(defender.faction)?.nightRaidTimer > 0) {
        dmg *= 0.5;
      }

      if (!isFlankOrRear && defStats.frontalArrowReduction) {
        dmg *= 1 - defStats.frontalArrowReduction;
      }

      if (defStats.isFoot) {
        let bestShieldCover = 0;
        const ownCover = defStats.allyArrowCoverReduction || 0;
        this._forEachNearbyUnit(defender.x, defender.y, 1.8, (ally) => {
          if (!ally.alive || ally.routed || ally.faction !== defender.faction || ally.id === defender.id) return;
          const allyStats = UNIT_STATS[ally.type];
          const allyCover = allyStats?.allyArrowCoverRadius || 0;
          if (!allyCover) return;
          const allyRed = allyStats.allyArrowCoverReduction || 0;
          if (allyRed <= ownCover) return;
          if (Math.hypot(ally.x - defender.x, ally.y - defender.y) <= allyCover) {
            bestShieldCover = Math.max(bestShieldCover, allyRed);
          }
        });
        if (bestShieldCover > 0) {
          dmg *= 1 - bestShieldCover;
        }
      }

      if (target.dist < 1.35) {
        dmg *= stats.meleePenalty ?? 0.5;
      }
      if (attacker.type === UNIT_TYPES.ARCHER && defStats.armor >= 5) {
        dmg = Math.max(4, dmg - defStats.armor * 0.4);
      }

      this.emitEvent('arrow', {
        fromX: attacker.x,
        fromY: attacker.y,
        toX: defender.x,
        toY: defender.y,
        faction: attacker.faction,
      });
    } else {
      if (terrainA === TERRAIN.HILL && terrainD !== TERRAIN.HILL) {
        dmg *= 1 + (TERRAIN_CONFIG[TERRAIN.HILL].downhillChargeBonus || 0.2);
      }

      if (stats.isMounted) {
        if (terrainA === TERRAIN.FORD) dmg *= 0.72;
        if (isFlankOrRear) {
          dmg *= stats.flankDamageMult;
          moraleShock *= stats.flankMoraleShockMult;
          this.emitCallout('callout.flank', defender.x, defender.y - 0.35, '#e2a354');
        } else if (defStats.antiCavalryBracedMult >= 1.5) {
          dmg *= stats.frontalInfantryPenalty || 0.55;
          this.emitCallout('callout.braced', defender.x, defender.y - 0.35, PALETTE.hanPrimary);
        }
      } else if (isFlankOrRear) {
        dmg *= 1.18;
        moraleShock *= 1.3;
      }

      if (stats.antiCavalryBracedMult && defStats.isMounted && !isFlankOrRear) {
        dmg *= stats.antiCavalryBracedMult;
      }

      const armorAfterPierce = defStats.armor * (1 - (stats.armorPierce || 0));
      const effectiveArmor = isFlankOrRear ? armorAfterPierce * 0.45 : armorAfterPierce;
      dmg = Math.max(4, dmg - effectiveArmor);
    }

    if (defender.deathGround) {
      dmg *= DEATH_GROUND_BUFF.dmgTakenMult;
    }

    const counterMult = getCounterMultiplier(attacker.type, defender.type, { dist: target.dist });
    dmg *= counterMult;
    if (counterMult >= 1.25) moraleShock *= 1.15;

    if (attacker.ambushShockReady) {
      moraleShock += 18;
      dmg *= 1.25;
      attacker.ambushShockReady = false;
    }
    if (this.getFactionStratagems(defender.faction)?.feignedRetreat?.phase === 'RETREAT') {
      dmg *= 0.65;
    }

    const atkStam = this.getStaminaEffects(attacker);
    const dmgScale = stats.isRanged ? (this._pacing.RANGED_DMG_MULT ?? this._pacing.DMG_MULT) : this._pacing.DMG_MULT;
    dmg *= dmgScale * atkStam.dmgMult;
    if (defender.fortifyUntil > this.tick) dmg *= 0.65;
    if (!this.watchMode && defender.isCommander && this.stage.campaign && this.phase !== BATTLE_PHASES.KEEP_STORM) {
      dmg *= 0.35;
    }
    moraleShock *= this._pacing.MORALE_SHOCK_MULT;

    defender.hp = Math.max(0, defender.hp - dmg);
    defender.hitFlash = 0.2;
    this.emitEvent('hit', { attacker, defender, dmg, isRanged: stats.isRanged, isFlank: isFlankOrRear, isCounter: counterMult >= 1.25 });

    this.applyMoraleDamage(defender, moraleShock, attacker.x, attacker.y, {
      isNeighbour: false,
      reason: isFlankOrRear ? 'flanked' : 'losses',
    });

    if (defender.hp <= 0) {
      defender.alive = false;
      this.emitEvent('death', { unit: defender });
      if (defender.faction === FACTIONS.CHU) this.addMomentum(8);
      this._triggerGeneralFall(defender);
      this._forEachNearbyUnit(defender.x, defender.y, 2.5, (ally) => {
        if (!ally.alive || ally.routed || ally.faction !== defender.faction) return;
        if (Math.hypot(ally.x - defender.x, ally.y - defender.y) <= 2.3) {
          this.applyMoraleDamage(ally, 6, defender.x, defender.y, { isNeighbour: true, reason: 'losses' });
        }
      });
    }
  }

  // Flat shots lobbed across an intact rampart from open ground lose force.
  getCoverMult(attacker, defender) {
    if (!UNIT_STATS[attacker.type].isRanged || !this.stage.gates.some((g) => !g.breached)) return 1;
    const terrain = this.getTerrainAt(attacker.x, attacker.y);
    if (terrain === TERRAIN.WALL || terrain === TERRAIN.HILL) return 1;
    const crosses =
      (attacker.x < this.wallCol && defender.x > this.wallCol + 0.5) ||
      (attacker.x > this.wallCol + 0.5 && defender.x < this.wallCol);
    return crosses ? WALL_COVER_MULT : 1;
  }

  getStaminaEffects(u) {
    const s = u?.stamina ?? STAMINA.MAX;
    if (s < STAMINA.EXHAUSTED_THRESHOLD) return { dmgMult: 0.72, cooldownMult: 1.4, speedMult: 0.8 };
    if (s < STAMINA.WINDED_THRESHOLD) return { dmgMult: 0.86, cooldownMult: 1.22, speedMult: 0.9 };
    if (s >= 80) return { dmgMult: 1.08, cooldownMult: 0.96, speedMult: 1.02 };
    return { dmgMult: 1.0, cooldownMult: 1.0, speedMult: 1.0 };
  }

  getSpeedMult(u) {
    let mult = this.getStaminaEffects(u).speedMult * this.weather.speedMult(u) * this.commandSystem.speedMult(u);
    // Opening maps allow a little more time to read the front without adding squad health.
    if (this._pacing === COMBAT_PACING.BATTLE && !this.stage.customBattle && this.stage.campaign?.order >= 1 && this.stage.campaign.order <= 10 && this.objective.type !== OBJECTIVE_TYPES.HOLD_POINT) mult *= .8;
    if (this.getFactionStratagems(u.faction)?.nightRaidTimer > 0) {
      mult *= 1.35;
    }
    const opposing = this.getFactionStratagems(u.faction === FACTIONS.HAN ? FACTIONS.CHU : FACTIONS.HAN);
    if (opposing?.mudZones?.length > 0) {
      for (const mz of opposing.mudZones) {
        if (Math.hypot(u.x - mz.x, u.y - mz.y) <= mz.radius) {
          mult *= 0.58;
          break;
        }
      }
    }
    if (u.isSiegeTrain) {
      mult *= 0.44;
      for (let i = 0; i < this._activeChu.length; i++) {
        const e = this._activeChu[i];
        if (!e.alive || e.routed) continue;
        if (e.x >= u.x - 0.5 && Math.hypot(e.x - u.x, e.y - u.y) <= 3.8) {
          mult *= 0.15;
          break;
        }
      }
    }
    return mult;
  }

  _updateFacing(u, desiredAngle, { force = false, attack = false } = {}) {
    if (!Number.isFinite(desiredAngle)) return;
    if (force || !Number.isFinite(u.facing)) {
      u.facing = desiredAngle;
      u._pendingFlipTick = null;
      u._pendingFlipSide = null;
      return;
    }
    const curCos = Math.cos(u.facing);
    const curMirrored = curCos < -0.35;
    const desCos = Math.cos(desiredAngle);
    const wantsFlip = curMirrored ? desCos > FACING_MIRROR_EXIT : desCos < FACING_MIRROR_ENTER;
    const staysAmbiguous = curMirrored ? desCos > -0.35 && desCos <= FACING_MIRROR_EXIT : desCos < -0.35 && desCos >= FACING_MIRROR_ENTER;
    if (attack && staysAmbiguous) return;
    if (wantsFlip) {
      if (u._pendingFlipSide !== !curMirrored || u._pendingFlipTick === null || u._pendingFlipTick === undefined) {
        u._pendingFlipSide = !curMirrored;
        u._pendingFlipTick = this.tick;
        return;
      }
      if (this.tick - u._pendingFlipTick < FACING_FLIP_DWELL_TICKS) return;
      u._pendingFlipTick = null;
      u._pendingFlipSide = null;
      u.facing = desiredAngle;
      return;
    }
    if (staysAmbiguous) {
      u._pendingFlipTick = null;
      u._pendingFlipSide = null;
      return;
    }
    u._pendingFlipTick = null;
    u._pendingFlipSide = null;
    const diff = Math.atan2(Math.sin(desiredAngle - u.facing), Math.cos(desiredAngle - u.facing));
    if (Math.abs(diff) > 0.08) {
      u.facing = u.facing + diff * (attack ? 0.5 : 0.28);
    }
  }

  // A squad walks as soon as it covers ground and stands once it has stayed put for a few ticks
  _updateMovingState(u, stepDist, forceStop = false) {
    if (!forceStop && stepDist >= 0.005) {
      u.isMoving = true;
      u._stopTicks = 0;
      return;
    }
    u._stopTicks = (u._stopTicks || 0) + 1;
    if (forceStop || u._stopTicks >= 5) {
      u.isMoving = false;
      u._moveVx = 0;
      u._moveVy = 0;
    }
  }

  _stepGates() {
    const dt = this.fixedDt;
    const temper = this.commanders?.CHU?.temper || 'BALANCED';
    for (const g of this.stage.gates) {
      const wasOpen = (g.sallyOpenTimer || 0) > 0;
      const gateKey = `${g.col},${g.row}`;
      const occupied = this.units.some((u) => u.alive && !u.fled && Math.floor(u.x) === g.col && Math.floor(u.y) === g.row);
      let chuOnGate = false;
      let chuCrossingNear = false;
      this._forEachNearbyUnit(g.col + 0.5, g.row + 0.5, 2.2, (u) => {
        if (!u.alive || u.fled || u.faction !== FACTIONS.CHU) return;
        if (Math.floor(u.x) === g.col && Math.floor(u.y) === g.row) chuOnGate = true;
        if (u._wantsGateKey === gateKey) chuCrossingNear = true;
      });
      g.sallyOpenTimer = Math.max(0, (g.sallyOpenTimer || 0) - dt);
      if (occupied && !g.breached && g.sallyOpenTimer <= dt) {
        g.sallyOpenTimer = dt * 3;
      } else if (!g.breached && g.sallyOpenTimer > dt * 8 && !chuOnGate && !chuCrossingNear && g.sallyOpenedTick !== undefined && this.tick - g.sallyOpenedTick >= 24) {
        // Close promptly once Chu units are clear and nobody is crossing.
        const decision = shouldOpenGate(this, g, { temper, gateKey });
        if (!decision.open && decision.reason !== 'NO_SALLY_FORCE') {
          g.sallyOpenTimer = Math.min(g.sallyOpenTimer, dt * 4);
        }
      }
      g.sallyCooldown = Math.max(0, (g.sallyCooldown || 0) - dt);
      const isOpenNow = g.sallyOpenTimer > 0;
      if (wasOpen !== isOpenNow) this._connectivityDirty = true;
      if (g.breached || g.sallyOpenTimer > 0 || g.sallyCooldown > 0) continue;

      const wantsCross = this.units.some(
        (u) =>
          u.alive &&
          !u.fled &&
          u.faction === FACTIONS.CHU &&
          u._wantsGateKey === gateKey &&
          Math.hypot(u.x - (g.col + 0.5), u.y - (g.row + 0.5)) <= 2.1
      );
      if (!wantsCross) continue;
      const decision = shouldOpenGate(this, g, { temper, gateKey });
      if (!decision.open) continue;
      g.sallyOpenTimer = SALLY_OPEN_SEC;
      g.sallyCooldown = SALLY_COOLDOWN_SEC;
      g.sallyOpenedTick = this.tick;
      this._connectivityDirty = true;
      if (decision.reason !== 'CLEAR') {
        this.emitCallout('callout.gate_sally', g.col + 0.5, g.row + 0.2, PALETTE.chuAccent);
      }
    }
  }

  _moveWithCollision(u, vx, vy, dt, allowOutOfBounds = false) {
    const minX = allowOutOfBounds ? -0.6 : 0.3;
    const maxX = allowOutOfBounds ? GRID_COLS + 0.6 : GRID_COLS - 0.3;
    const minY = allowOutOfBounds ? -0.6 : 0.3;
    const maxY = allowOutOfBounds ? GRID_ROWS + 0.6 : GRID_ROWS - 0.3;

    const nextX = Math.max(minX, Math.min(maxX, u.x + vx * dt));
    const nextY = Math.max(minY, Math.min(maxY, u.y + vy * dt));
    const nc = Math.floor(nextX);
    const nr = Math.floor(nextY);
    const inBounds = nc >= 0 && nc < GRID_COLS && nr >= 0 && nr < GRID_ROWS;

    if (!inBounds && allowOutOfBounds) {
      u.x = nextX;
      u.y = nextY;
      return;
    }

    // A reserve spawned on stairs may leave toward a legal neighbour without admitting new engines onto stairs.
    const startCol = Math.floor(u.x), startRow = Math.floor(u.y);
    const leavingStairs = this.stage.grid[startRow]?.[startCol] === TERRAIN.STAIRS && !UNIT_STATS[u.type].isFoot &&
      nc === startCol && nr === startRow &&
      this.canTraverseEdge(startCol, startRow, startCol + Math.sign(vx), startRow + Math.sign(vy), u.type, false, false, u.faction);
    if (leavingStairs || this.canStepBetween(u.x, u.y, nextX, nextY, u.type, true, u.faction)) {
      u.x = nextX;
      u.y = nextY;
    } else if (this.isTilePassable(nc, Math.floor(u.y), u.type, u.faction)) {
      u.x = nextX;
    } else if (this.isTilePassable(Math.floor(u.x), nr, u.type, u.faction)) {
      u.y = nextY;
    }
  }

  _isChokepointTile(col, row) {
    if (col < 0 || col >= GRID_COLS || row < 0 || row >= GRID_ROWS) return false;
    const t = this.stage.grid[row][col];
    if (t === TERRAIN.GATE || t === TERRAIN.FORD || t === TERRAIN.STAIRS) return true;
    for (let i = 0; i < this.ladders.length; i++) {
      const l = this.ladders[i];
      if (l.active && l.col === col && l.row === row) return true;
    }
    return false;
  }

  _shouldYieldAtChokepoint(u, wpX, wpY) {
    const nc = Math.floor(wpX);
    const nr = Math.floor(wpY);
    if (!this._isChokepointTile(nc, nr)) return 0;
    const uc = Math.floor(u.x);
    const ur = Math.floor(u.y);
    if (uc === nc && ur === nr) return 0;
    const uOnWall = u._isOnWall ?? this.isOnWall(u);
    const myDist = Math.hypot(wpX - u.x, wpY - u.y);
    let yieldLevel = 0;
    this._forEachNearbyUnit(wpX, wpY, 1.3, (other) => {
      if (yieldLevel === 2) return;
      if (other.id === u.id || !other.alive || other.fled || other.routed || other.faction !== u.faction) return;
      if ((other._isOnWall ?? this.isOnWall(other)) !== uOnWall) return;
      const oc = Math.floor(other.x);
      const or = Math.floor(other.y);
      const otherDist = Math.hypot(wpX - other.x, wpY - other.y);
      const between = Math.hypot(other.x - u.x, other.y - u.y);
      // A stopped squad cannot reserve a crossing indefinitely.
      const progress = Math.hypot(other.x - other.prevX, other.y - other.prevY);
      if ((!this.stage.campaign || this.watchMode) && (!other.isMoving || progress < 0.005)) return;
      if ((oc === nc && or === nr) || (otherDist + 0.14 < myDist && between < 0.95)) {
        yieldLevel = between < 0.78 ? 2 : Math.max(yieldLevel, 1);
      }
    });
    return yieldLevel;
  }

  _getGroupPaceMult(u, target) {
    const gid = u._orderGroupId;
    if (!gid || !this._moveGroups.has(gid)) return 1;
    const group = this._moveGroups.get(gid);
    let maxRem = target.dist;
    let activeMovers = 0;
    for (let i = 0; i < group.ids.length; i++) {
      const id = group.ids[i];
      const member = this._unitById?.get(id);
      if (!member || !member.alive || member.fled || member.routed) continue;
      if (member._orderGroupId !== gid || !member.playerOrder) continue;
      if (member.playerOrder.kind !== 'MOVE' && member.playerOrder.kind !== 'FALL_BACK') continue;
      if (UNIT_STATS[member.type]?.isEngine && !UNIT_STATS[u.type]?.isEngine) continue;
      const rem = Math.hypot(member.playerOrder.x - member.x, member.playerOrder.y - member.y);
      if (rem > 0.35) {
        activeMovers++;
        if (rem > maxRem) maxRem = rem;
      }
    }
    if (activeMovers <= 1) return 1;
    const lead = maxRem - target.dist;
    if (lead <= 1.4) return 1;
    if (lead >= 3.2) return 0.48;
    return Math.max(0.48, 1 - (lead - 1.4) * 0.28);
  }

  _applySeparation(u, vx, vy, isSettled = false) {
    const uOnWall = u._isOnWall ?? this.isOnWall(u);
    const minSep = isSettled ? 0.56 : 0.62;
    const minSepSq = minSep * minSep;
    const speed = Math.hypot(vx, vy);
    const dirX = speed > 0.05 ? vx / speed : 0;
    const dirY = speed > 0.05 ? vy / speed : 0;
    const scanR = isSettled ? 0.65 : 0.85;
    let pushX = 0;
    let pushY = 0;
    this._forEachNearbyUnit(u.x, u.y, scanR, (other) => {
      if (other.id === u.id || !other.alive || other.fled) return;
      if ((other._isOnWall ?? this.isOnWall(other)) !== uOnWall) return;
      const sx = u.x - other.x;
      const sy = u.y - other.y;
      const sdSq = sx * sx + sy * sy;
      if (sdSq < 0.000001) {
        const tie = u.id < other.id ? 1 : -1;
        pushX += tie * 0.5;
        return;
      }
      if (sdSq < minSepSq) {
        const sd = Math.sqrt(sdSq);
        const strength = isSettled ? 0.55 : 1.05;
        const push = ((minSep - sd) / minSep) * strength;
        pushX += (sx / sd) * push;
        pushY += (sy / sd) * push;
      } else if (!isSettled && speed > 0.15 && other.faction === u.faction && sdSq < 1.05 * 1.05) {
        const sd = Math.sqrt(sdSq);
        const toOtherX = -sx / sd;
        const toOtherY = -sy / sd;
        const forwardDot = toOtherX * dirX + toOtherY * dirY;
        if (forwardDot > 0.55) {
          const cross = dirX * toOtherY - dirY * toOtherX;
          const side = Math.abs(cross) > 0.05 ? (cross > 0 ? -1 : 1) : (u.id < other.id ? 1 : -1);
          const tangX = -dirY * side;
          const tangY = dirX * side;
          const avoid = ((1.05 - sd) / (1.05 - minSep)) * speed * 0.35;
          pushX += tangX * avoid;
          pushY += tangY * avoid;
        }
      }
    });
    if (isSettled && Math.hypot(pushX, pushY) < 0.08) {
      pushX = 0;
      pushY = 0;
    } else if (!isSettled && speed > 0.05) {
      // Damp backward separation so crowds slow or slide squads instead of bouncing them back.
      const backDot = pushX * dirX + pushY * dirY;
      if (backDot < -speed * 0.1) {
        const remove = backDot + speed * 0.1;
        pushX -= dirX * remove;
        pushY -= dirY * remove;
      }
      const pushMag = Math.hypot(pushX, pushY);
      const maxPush = Math.max(0.25, speed * 0.72);
      if (pushMag > maxPush) {
        const scale = maxPush / pushMag;
        pushX *= scale;
        pushY *= scale;
      }
    }
    this._sepOut.vx = vx + pushX;
    this._sepOut.vy = vy + pushY;
    return this._sepOut;
  }

  _getRoutedFlowField(faction, unitType) {
    this._ensureConnectivity();
    const isFoot = Boolean(UNIT_STATS[unitType]?.isFoot);
    const isArcher = unitType === UNIT_TYPES.ARCHER;
    const key = `${faction}|${isArcher ? 2 : isFoot ? 1 : 0}`;
    const cached = this._routedFlowCache.get(key);
    if (cached) return cached;

    const total = GRID_COLS * GRID_ROWS;
    const homeCol = faction === FACTIONS.HAN ? 0 : GRID_COLS - 1;
    const allowIntactGates = faction === FACTIONS.CHU;
    const canWalk = (c, r) =>
      this.isTilePassable(c, r, unitType) ||
      (isFoot && this.stage.grid[r][c] === TERRAIN.WALL) ||
      (allowIntactGates && this.stage.grid[r][c] === TERRAIN.GATE);

    const buildFromSeeds = (seeds) => {
      const nextIdx = new Int16Array(total).fill(-1);
      const dist = this._bfsDist;
      dist.fill(-1);
      const queue = this._bfsQueue;
      let head = 0;
      let tail = 0;
      for (const idx of seeds) {
        dist[idx] = 0;
        nextIdx[idx] = idx;
        queue[tail++] = idx;
      }
      while (head < tail) {
        const curr = queue[head++];
        const cc = curr % GRID_COLS;
        const cr = Math.floor(curr / GRID_COLS);
        const nd = dist[curr] + 1;
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nc = cc + dc;
          const nr = cr + dr;
          if (nc < 0 || nc >= GRID_COLS || nr < 0 || nr >= GRID_ROWS) continue;
          const nIdx = nr * GRID_COLS + nc;
          if (dist[nIdx] !== -1 || !this.canTraverseEdge(nc, nr, cc, cr, unitType, allowIntactGates, isFoot)) continue;
          dist[nIdx] = nd;
          nextIdx[nIdx] = curr;
          queue[tail++] = nIdx;
        }
      }
      return nextIdx;
    };

    const homeSeeds = [];
    for (let r = 0; r < GRID_ROWS; r++) {
      if (canWalk(homeCol, r)) homeSeeds.push(r * GRID_COLS + homeCol);
    }
    const homeNext = buildFromSeeds(homeSeeds);

    const borderSeeds = [];
    for (let c = 0; c < GRID_COLS; c++) {
      if (canWalk(c, 0)) borderSeeds.push(c);
      if (canWalk(c, GRID_ROWS - 1)) borderSeeds.push((GRID_ROWS - 1) * GRID_COLS + c);
    }
    const borderNext = buildFromSeeds(borderSeeds);

    const result = { homeNext, borderNext };
    this._routedFlowCache.set(key, result);
    return result;
  }

  _tryRallyRouted(u, dt) {
    u.routedTicks = (u.routedTicks || 0) + 1;
    if (u.hp < u.maxHp * RALLY_MIN_HP_RATIO || (u.rallyCount || 0) >= 2) return false;
    if (u.x < 1.4 || u.x > GRID_COLS - 1.4 || u.y < 1.4 || u.y > GRID_ROWS - 1.4) return false;
    if (u.hitFlash > 0) return false;

    let enemyNear = false;
    let allyNear = 0;
    let generalNear = false;
    this._forEachNearbyUnit(u.x, u.y, 5.5, (other) => {
      if (!other.alive || other.routed || other.fled) return;
      const d = Math.hypot(other.x - u.x, other.y - u.y);
      if (other.faction !== u.faction) {
        if (d <= RALLY_CLEAR_DIST) enemyNear = true;
      } else {
        if (d <= 3.5) allyNear++;
        if (other.type === UNIT_TYPES.GENERAL && d <= 5.5) generalNear = true;
      }
    });
    if (enemyNear) return false;

    const rate = 4.5 + (generalNear ? 4.0 : 0) + (allyNear >= 2 ? 2.0 : 0);
    u.morale = Math.min(u.maxMorale, u.morale + rate * dt);
    if (u.routedTicks >= 60 && u.morale >= RALLY_THRESHOLD) {
      u.routed = false;
      u.fled = false;
      u.wavering = false;
      u.routReason = null;
      u.rallyCount = (u.rallyCount || 0) + 1;
      this.emitEvent('rally', { unit: u });
      this.emitCallout('callout.rallied', u.x, u.y - 0.35, u.faction === FACTIONS.HAN ? PALETTE.hanAccent : PALETTE.chuAccent);
      return true;
    }
    return false;
  }

  _stepRoutedUnit(u, stats, dt) {
    if (this._tryRallyRouted(u, dt)) {
      u.isMoving = false;
      return;
    }
    const fleeSpeed = stats.speed * 1.15;
    const curC = Math.max(0, Math.min(GRID_COLS - 1, Math.floor(u.x)));
    const curR = Math.max(0, Math.min(GRID_ROWS - 1, Math.floor(u.y)));
    const homeCol = u.faction === FACTIONS.HAN ? 0 : GRID_COLS - 1;
    const homeDir = u.faction === FACTIONS.HAN ? -1 : 1;

    if (curC === homeCol && this.isTilePassable(curC, curR, u.type)) {
      u.facing = homeDir < 0 ? Math.PI : 0;
      this._moveWithCollision(u, homeDir * fleeSpeed, 0, dt, true);
      u.isMoving = true;
      if (u.x < -0.35 || u.x > GRID_COLS + 0.35) u.fled = true;
      return;
    }

    const { homeNext, borderNext } = this._getRoutedFlowField(u.faction, u.type);
    const startIdx = curR * GRID_COLS + curC;
    let nxt = homeNext[startIdx];
    let usingBorder = false;
    if (nxt === -1) {
      nxt = borderNext[startIdx];
      usingBorder = true;
    }

    if (nxt === -1) {
      u.isMoving = false;
      return;
    }

    if (usingBorder && nxt === startIdx && (curR === 0 || curR === GRID_ROWS - 1)) {
      const edgeDir = curR === 0 ? -1 : 1;
      u.facing = edgeDir < 0 ? -Math.PI / 2 : Math.PI / 2;
      this._moveWithCollision(u, 0, edgeDir * fleeSpeed, dt, true);
      u.isMoving = true;
      if (u.y < -0.35 || u.y > GRID_ROWS + 0.35) u.fled = true;
      return;
    }

    const nc = nxt % GRID_COLS;
    const nr = Math.floor(nxt / GRID_COLS);
    if (u.faction === FACTIONS.CHU && this.stage.grid[nr][nc] === TERRAIN.GATE) {
      u._wantsGateKey = `${nc},${nr}`;
    } else {
      const activeFlow = usingBorder ? borderNext : homeNext;
      const nxt2 = activeFlow[nxt];
      if (nxt2 !== -1 && nxt2 !== nxt) {
        const c2 = nxt2 % GRID_COLS;
        const r2 = Math.floor(nxt2 / GRID_COLS);
        if (u.faction === FACTIONS.CHU && this.stage.grid[r2][c2] === TERRAIN.GATE) {
          u._wantsGateKey = `${c2},${r2}`;
        }
      }
    }

    const dx = nc + 0.5 - u.x;
    const dy = nr + 0.5 - u.y;
    const len = Math.hypot(dx, dy);
    if (len > 0.02) {
      const vx = (dx / len) * fleeSpeed;
      const vy = (dy / len) * fleeSpeed;
      this._moveWithCollision(u, vx, vy, dt, false);
      this._updateFacing(u, Math.atan2(vy, vx));
      this._updateMovingState(u, Math.hypot(u.x - u.prevX, u.y - u.prevY));
    } else {
      this._updateMovingState(u, 0, true);
    }
  }

  _snapshotRenderState() {
    for (const u of this.units) {
      u.prevX = u.x;
      u.prevY = u.y;
      u.prevFacing = u.facing;
      u.prevAnimPhase = u.animPhase;
    }
    this.stratagems.snapshotForRender();
    this.enemyStratagems?.snapshotForRender();
  }

  _applyScheduledInputsForCurrentTick() {
    while (
      this._scheduledCursor < this._scheduledInputs.length &&
      this._scheduledInputs[this._scheduledCursor].tick <= this.tick
    ) {
      const entry = this._scheduledInputs[this._scheduledCursor++];
      if (entry.id === 'ORDER' && entry.unitIds && entry.unitOrder) {
        this.issueOrder(entry.unitIds, entry.unitOrder);
      } else if (entry.id === 'AIM' && entry.unitId) {
        this.issueArtilleryAim(entry.unitId, entry.target?.x ?? null, entry.target?.y ?? null);
      } else {
        if (entry.id === 'FACTION_STRATAGEM') this.activateFactionStratagem(entry.unitOrder.faction, entry.unitOrder.stratagem, entry.target);
        else if (entry.id === 'SIGNAL') this.signalColumn(entry.target.x, entry.target.y ? FACTIONS.CHU : FACTIONS.HAN);
        else if (entry.id === 'RESERVE') this.callFactionReserve?.(entry.unitOrder?.faction || FACTIONS.HAN, entry.target.x, entry.target.y);
        else this.activateStratagem(entry.id, entry.target);
      }
    }
  }

  _updateGeneralAuras() {
    if (!this._hasGenerals) return;
    const auraR = UNIT_STATS.GENERAL.auraRadius || 4.2;
    for (const u of this.units) u._generalAura = false;
    for (const g of this.units) {
      if (!g.alive || g.routed || g.type !== UNIT_TYPES.GENERAL) continue;
      this._forEachNearbyUnit(g.x, g.y, auraR + 0.2, (ally) => {
        if (!ally.alive || ally.routed || ally.faction !== g.faction) return;
        if (Math.hypot(ally.x - g.x, ally.y - g.y) <= auraR) {
          ally._generalAura = true;
        }
      });
    }
  }

  _stepProjectiles(dt) {
    if (this.projectiles.length === 0) return;
    const survivors = [];
    for (const p of this.projectiles) {
      p.prevX = p.x;
      p.prevY = p.y;
      p.progress += dt / Math.max(0.25, p.flightTime);
      const t = Math.min(1, p.progress);
      p.x = p.fromX + (p.toX - p.fromX) * t;
      p.y = p.fromY + (p.toY - p.fromY) * t;
      if (p.progress < 1) {
        survivors.push(p);
        continue;
      }
      this._resolveProjectileImpact(p);
    }
    this.projectiles = survivors;
  }

  _resolveProjectileImpact(p) {
    const ix = p.toX;
    const iy = p.toY;
    if (p.kind === 'STONE') {
      for (const g of this.stage.gates) {
        if (g.breached) continue;
        if (Math.hypot(g.col + 0.5 - ix, g.row + 0.5 - iy) <= 1.05) {
          g.hp = Math.max(0, g.hp - p.structureDamage);
          this.emitEvent('gateHit', { gate: g, dmg: p.structureDamage });
          if (g.hp <= 0 && !g.breached) {
            g.breached = true;
            this._connectivityDirty = true;
            this._connectivityKey = '';
            this.emitEvent('gateBreach', { gate: g });
            this.emitCallout('callout.gate_breached', g.col + 0.5, g.row + 0.2, '#e2a354');
          }
        }
      }
      const wallHits = [];
      for (const w of this.walls.values()) {
        if (Math.hypot(w.col + 0.5 - ix, w.row + 0.5 - iy) <= 1.05) {
          wallHits.push([w.col, w.row]);
        }
      }
      for (const [wc, wr] of wallHits) {
        this.damageWall(wc, wr, p.structureDamage);
      }
      for (const eng of this.wallEngines) {
        if (!eng.alive) continue;
        if (Math.hypot(eng.col + 0.5 - ix, eng.row + 0.5 - iy) <= 1.1) {
          eng.hp = Math.max(0, eng.hp - p.structureDamage);
          if (eng.hp <= 0) eng.alive = false;
        }
      }
      const granWallShield =
        this.walls.size > 0 && this.getActiveGates().length === this.stage.gates.length && this.stage.gates.length > 0
          ? 0.12
          : 1.0;
      for (const gran of this.granaries) {
        if (gran.burned) continue;
        if (Math.hypot(gran.col + 0.5 - ix, gran.row + 0.5 - iy) <= 1.3) {
          gran.hp = Math.max(0, gran.hp - p.structureDamage * 0.85 * granWallShield);
          if (gran.hp <= 0) {
            gran.burned = true;
            this.emitCallout('callout.granary_burned', gran.col + 0.5, gran.row + 0.2, '#d96b27');
          }
        }
      }
    }

    const r = p.splashRadius || 0.75;
    this._forEachNearbyUnit(ix, iy, r + 0.3, (target) => {
      if (!target.alive || target.fled) return;
      const d = Math.hypot(target.x - ix, target.y - iy);
      if (d > r) return;
      const isFriendly = target.faction === p.faction;
      if (isFriendly && !p.splashFriendly) return;
      const falloff = Math.max(0.35, 1 - (d / r) * 0.65);
      const defStats = UNIT_STATS[target.type];
      const friendMult = isFriendly ? 0.55 : 1.0;
      const counterMult = !isFriendly && p.attackerType ? getCounterMultiplier(p.attackerType, target.type) : 1.0;
      let dmg = Math.max(6, (p.atk - defStats.armor * 0.3) * falloff * friendMult * counterMult) * this._pacing.DMG_MULT;
      if (target.fortifyUntil > this.tick) dmg *= 0.65;
      if (target.deathGround) dmg *= DEATH_GROUND_BUFF.dmgTakenMult;
      target.hp = Math.max(0, target.hp - dmg);
      target.hitFlash = 0.22;
      this.emitEvent('hit', { attacker: null, defender: target, dmg, isRanged: true, isFlank: false, isCounter: counterMult >= 1.25 });
      this.applyMoraleDamage(target, (p.moraleShock || 14) * falloff * friendMult * this._pacing.MORALE_SHOCK_MULT, ix, iy, { isNeighbour: false, reason: 'losses' });
      if (target.hp <= 0) {
        target.alive = false;
        this.emitEvent('death', { unit: target });
        this._triggerGeneralFall(target);
      }
    });
    this.emitEvent('artilleryImpact', { x: ix, y: iy, radius: r, kind: p.kind });
  }

  _stepSiegeWork(u, stats, dt) {
    if (!u.alive || u.routed || u.faction !== FACTIONS.HAN) return;
    const uc = Math.max(0, Math.min(GRID_COLS - 1, Math.floor(u.x)));
    const ur = Math.max(0, Math.min(GRID_ROWS - 1, Math.floor(u.y)));

    if (u.type === UNIT_TYPES.ENGINEER && this.moats.size > 0) {
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const mc = uc + dc;
        const mr = ur + dr;
        if (mc < 0 || mc >= GRID_COLS || mr < 0 || mr >= GRID_ROWS) continue;
        const m = this._moatByIdx[mr * GRID_COLS + mc];
        if (m && !m.bridged) {
          m.fillProgress += dt * (stats.moatFillRate || 1.0);
          if (m.fillProgress >= m.fillNeeded) {
            m.bridged = true;
            this._connectivityKey = '';
            this.emitEvent('moatBridged', { col: m.col, row: m.row });
            this.emitCallout('callout.moat_bridged', m.col + 0.5, m.row + 0.2, PALETTE.hanAccent);
            this.addMomentum(5);
          }
          break;
        }
      }
    }

    if (u.type === UNIT_TYPES.SIEGE_TOWER && !u.dockedWall && this.stage.grid[ur][uc] !== TERRAIN.WALL) {
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const wc = uc + dc;
        const wr = ur + dr;
        if (wc < 0 || wc >= GRID_COLS || wr < 0 || wr >= GRID_ROWS) continue;
        const w = this._wallByIdx[wr * GRID_COLS + wc];
        if (!w || w.collapsed) continue;
        const occupied = this.units.some(
          (other) => other.alive && other.dockedWall && other.dockedWall.col === wc && other.dockedWall.row === wr
        );
        if (occupied) continue;
        u.dockedWall = { col: wc, row: wr, fromCol: uc, fromRow: ur };
        this._connectivityKey = '';
        this.emitEvent('towerDocked', { unit: u, col: wc, row: wr });
        this.emitCallout('callout.tower_docked', wc + 0.5, wr + 0.2, PALETTE.hanAccent);
        this.addMomentum(6);
        break;
      }
    }

    if (u.hasLadder && this.walls.size > 0 && this.stage.grid[ur][uc] !== TERRAIN.WALL) {
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const wc = uc + dc;
        const wr = ur + dr;
        if (wc < 0 || wc >= GRID_COLS || wr < 0 || wr >= GRID_ROWS) continue;
        const w = this._wallByIdx[wr * GRID_COLS + wc];
        if (!w || w.collapsed) continue;
        const exists = this.ladders.some((l) => l.active && l.col === wc && l.row === wr && l.fromCol === uc && l.fromRow === ur);
        if (!exists) {
          u.hasLadder = false;
          const ladder = {
            id: this._nextLadderId++,
            col: wc,
            row: wr,
            fromCol: uc,
            fromRow: ur,
            hp: 90,
            maxHp: 90,
            active: true,
            pushProgress: 0,
          };
          this.ladders.push(ladder);
          this._connectivityKey = '';
          this.emitEvent('ladderPlanted', { ladder, unit: u });
          this.emitCallout('callout.ladder_planted', wc + 0.5, wr + 0.25, PALETTE.hanAccent);
          this.addMomentum(4);
          break;
        }
      }
    }
  }

  _stepLadders(dt) {
    if (this.ladders.length === 0) return;
    let changed = false;
    const kept = [];
    for (const l of this.ladders) {
      if (!l.active || !this.walls.has(`${l.col},${l.row}`)) {
        changed = true;
        continue;
      }
      let chuPushers = 0;
      let hanClimbers = 0;
      this._forEachNearbyUnit(l.col + 0.5, l.row + 0.5, 1.35, (u) => {
        if (!u.alive || u.routed) return;
        const d = Math.hypot(u.x - (l.col + 0.5), u.y - (l.row + 0.5));
        if (d > 1.25) return;
        if (u.faction === FACTIONS.CHU && this.isOnWall(u)) chuPushers++;
        else if (u.faction === FACTIONS.HAN && d <= 0.95) hanClimbers++;
      });
      if (chuPushers > 0) {
        const rate = (hanClimbers > 0 ? 0.12 : 0.28) * Math.min(2, chuPushers);
        l.pushProgress = Math.min(1, l.pushProgress + dt * rate);
      } else {
        l.pushProgress = Math.max(0, l.pushProgress - dt * 0.08);
      }
      if (l.pushProgress >= 1) {
        l.active = false;
        changed = true;
        this.emitEvent('ladderPushed', { ladder: l });
        this.emitCallout('callout.ladder_pushed', l.col + 0.5, l.row + 0.2, PALETTE.chuAccent);
        continue;
      }
      kept.push(l);
    }
    this.ladders = kept;
    if (changed) this._connectivityKey = '';
  }

  _stepWallDefenses(dt) {
    for (const [key, timer] of this._wallDefenseCooldowns.entries()) {
      const next = timer - dt;
      if (next <= 0) this._wallDefenseCooldowns.delete(key);
      else this._wallDefenseCooldowns.set(key, next);
    }
    if (this.wallDefenseStock <= 0 || this.walls.size === 0) return;
    this._wallDefSubTick = (this._wallDefSubTick + 1) % 3;
    if (this._wallDefSubTick !== 0) return;

    for (const w of this.walls.values()) {
      if (this.wallDefenseStock <= 0) break;
      const wKey = `${w.col},${w.row}`;
      if (this._wallDefenseCooldowns.has(wKey)) continue;
      const c0 = Math.max(0, w.col - 1);
      const c1 = Math.min(GRID_COLS - 1, w.col + 1);
      const r0 = Math.max(0, w.row - 1);
      const r1 = Math.min(GRID_ROWS - 1, w.row + 1);
      let hasUnit = false;
      for (let r = r0; r <= r1 && !hasUnit; r++) {
        const off = r * GRID_COLS;
        for (let c = c0; c <= c1; c++) {
          if (this._bucketGrid[off + c].length > 0) {
            hasUnit = true;
            break;
          }
        }
      }
      if (!hasUnit) continue;

      const wx = w.col + 0.5;
      const wy = w.row + 0.5;
      let crewed = false;
      let v1 = null;
      let v2 = null;
      let v3 = null;
      for (let r = r0; r <= r1; r++) {
        const off = r * GRID_COLS;
        for (let c = c0; c <= c1; c++) {
          const bucket = this._bucketGrid[off + c];
          for (let i = 0; i < bucket.length; i++) {
            const u = bucket[i];
            if (!u.alive || u.routed) continue;
            const d = Math.hypot(u.x - wx, u.y - wy);
            if (u.faction === FACTIONS.CHU && this.isOnWall(u) && d <= 1.9) {
              crewed = true;
            } else if (u.faction === FACTIONS.HAN && !this.isOnWall(u) && d <= 1.35) {
              if (!v1) v1 = u;
              else if (!v2) v2 = u;
              else if (!v3) v3 = u;
            }
          }
        }
      }
      if (!crewed || !v1) continue;

      this.wallDefenseStock -= 1;
      this._wallDefenseCooldowns.set(wKey, 7.5);
      const targets = v3 ? [v1, v2, v3] : v2 ? [v1, v2] : [v1];
      for (let i = 0; i < targets.length; i++) {
        const v = targets[i];
        let dmg = 22;
        if (v.deathGround) dmg *= DEATH_GROUND_BUFF.dmgTakenMult;
        v.hp = Math.max(0, v.hp - dmg);
        v.hitFlash = 0.2;
        this.emitEvent('hit', { attacker: null, defender: v, dmg, isRanged: true, isFlank: false });
        this.applyMoraleDamage(v, 10, wx, wy, { isNeighbour: false, reason: 'losses' });
        if (v.hp <= 0) {
          v.alive = false;
          this.emitEvent('death', { unit: v });
          this._triggerGeneralFall(v);
        }
      }
      this.emitEvent('wallDefenseDrop', { col: w.col, row: w.row, x: wx, y: wy });
      this.emitCallout('callout.boiling_oil', wx, wy - 0.3, PALETTE.chuAccent);
    }
  }

  _stepWallEngines(dt) {
    for (const eng of this.wallEngines) {
      if (!eng.alive) continue;
      if (!this._wallByIdx[eng.row * GRID_COLS + eng.col]) {
        eng.alive = false;
        continue;
      }
      eng.cooldown = Math.max(0, eng.cooldown - dt);
      if (eng.cooldown > 0) continue;

      const ex = eng.col + 0.5;
      const ey = eng.row + 0.5;
      let crewed = false;
      this._forEachNearbyUnit(ex, ey, 1.85, (u) => {
        if (u.alive && !u.routed && u.faction === FACTIONS.CHU && Math.hypot(u.x - ex, u.y - ey) <= 1.85) {
          crewed = true;
        }
      });
      if (!crewed) continue;

      let best = null;
      let bestScore = -Infinity;
      for (const h of this._activeHan) {
        if (!h.alive || h.routed || h.concealed) continue;
        if (this.watchMode && !this.ambushSystem.canSee(FACTIONS.CHU, h)) continue;
        const d = Math.hypot(h.x - ex, h.y - ey);
        if (d < eng.minRange || d > eng.range) continue;
        const st = UNIT_STATS[h.type];
        const prio = st?.isEngine ? 8 : st?.isRanged ? 3 : 0;
        const score = prio - d * 0.5;
        if (score > bestScore) {
          bestScore = score;
          best = h;
        }
      }
      if (!best) continue;
      eng.cooldown = 3.8;
      const d = Math.hypot(best.x - ex, best.y - ey);
      this.projectiles.push({
        id: this._nextProjId++,
        kind: 'WALL_BOLT',
        faction: FACTIONS.CHU,
        fromX: ex,
        fromY: ey,
        x: ex,
        y: ey,
        prevX: ex,
        prevY: ey,
        toX: best.x,
        toY: best.y,
        progress: 0,
        flightTime: Math.max(0.45, Math.min(1.05, d * 0.1)),
        splashRadius: 0.72,
        atk: eng.atk,
        structureDamage: 0,
        moraleShock: 10,
        splashFriendly: false,
      });
      this.emitEvent('stoneLaunch', { fromX: ex, fromY: ey, toX: best.x, toY: best.y, faction: FACTIONS.CHU });
    }
  }

  _stepHorseArcherKite(u, target, moveSpeed, dt) {
    const dx = u.x - target.x;
    const dy = u.y - target.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const candDirs = [
      [ux, uy],
      [ux * 0.7 - uy * 0.7, uy * 0.7 + ux * 0.7],
      [ux * 0.7 + uy * 0.7, uy * 0.7 - ux * 0.7],
      [-uy, ux],
      [uy, -ux],
    ];
    const hasPrev = Boolean(u._moveVx || u._moveVy);
    const prevMag = hasPrev ? Math.hypot(u._moveVx, u._moveVy) : 0;
    let bestDir = null;
    let bestScore = -Infinity;
    for (let i = 0; i < candDirs.length; i++) {
      const [cx, cy] = candDirs[i];
      const nx = Math.max(0.35, Math.min(GRID_COLS - 0.35, u.x + cx * moveSpeed * dt));
      const ny = Math.max(0.35, Math.min(GRID_ROWS - 0.35, u.y + cy * moveSpeed * dt));
      if (!this.canStepBetween(u.x, u.y, nx, ny, u.type, false, u.faction)) continue;
      // Prefer directions aligned with current kite velocity to prevent corner ping-pong.
      const align = prevMag > 0.05 ? (cx * u._moveVx + cy * u._moveVy) / prevMag : 0;
      const score = (align < -0.25 ? align * 3.0 : align * 1.2) - i * 0.15;
      if (score > bestScore) {
        bestScore = score;
        bestDir = [cx, cy];
      }
    }
    if (bestDir) {
      const [cx, cy] = bestDir;
      const sep = this._applySeparation(u, cx * moveSpeed * 0.88, cy * moveSpeed * 0.88);
      let cmdVx = sep.vx;
      let cmdVy = sep.vy;
      if (prevMag > 0.05) {
        const newMag = Math.hypot(cmdVx, cmdVy);
        if (newMag > 0.05) {
          const dot = (u._moveVx * cmdVx + u._moveVy * cmdVy) / (prevMag * newMag);
          const blend = dot < 0.2 ? 0.32 : 0.6;
          cmdVx = u._moveVx + (cmdVx - u._moveVx) * blend;
          cmdVy = u._moveVy + (cmdVy - u._moveVy) * blend;
        }
      }
      this._moveWithCollision(u, cmdVx, cmdVy, dt, false);
      const stepDist = Math.hypot(u.x - u.prevX, u.y - u.prevY);
      u._moveVx = stepDist >= 0.003 ? (u.x - u.prevX) / dt : cmdVx * 0.5;
      u._moveVy = stepDist >= 0.003 ? (u.y - u.prevY) / dt : cmdVy * 0.5;
      this._updateMovingState(u, stepDist);
      return;
    }
    this._updateMovingState(u, 0, false);
  }

  // Advances the battle by exactly one fixed 30 Hz tick (1/30 s).
  stepTick() {
    if (this.finished) return;

    this.commanders?.step();
    this._snapshotRenderState();
    this._applyScheduledInputsForCurrentTick();

    const dt = this.fixedDt;
    this.tick += 1;
    this.elapsed = this.tick / this.tickRate;

    this.weather.step(this);
    this.commandSystem.step();

    this.stratagems.update(dt, this);
    this.enemyStratagems?.update(dt, this);
    this._rebuildSpatialBuckets();
    if ((this.tick & 3) === 0) {
      for (let i = 0; i < this.units.length; i++) {
        const unit = this.units[i];
        unit._threatensHanBackline = false;
        unit._threatensChuBackline = false;
      }
      for (let i = 0; i < this.units.length; i++) {
        const unit = this.units[i];
        if (!unit.alive || unit.routed) continue;
        const us = UNIT_STATS[unit.type];
        if (!us?.isEngine && !us?.isRanged) continue;
        const isHan = unit.faction === FACTIONS.HAN;
        this._forEachNearbyUnit(unit.x, unit.y, 3.0, (foe) => {
          if (!foe.alive || foe.routed || foe.faction === unit.faction) return;
          if (isHan) foe._threatensHanBackline = true;
          else foe._threatensChuBackline = true;
        });
      }
    }
    if (!this._unitById || this._unitById.size !== this.units.length) { this._unitById = new Map(this.units.map((unit) => [unit.id, unit])); }
    if (this._activeHan.some((u) => u.hitFlash > 0) || this._activeChu.some((u) => u.hitFlash > 0)) {
      this.addMomentum(1.4 * dt);
    }
    this._countAim();
    this._ensureConnectivity();
    this.updateConcealment();
    this.ambushSystem.update();
    this._updateGeneralAuras();
    this._stepGates();
    this._stepLadders(dt);
    this._stepWallDefenses(dt);
    this._stepWallEngines(dt);
    this._stepProjectiles(dt);

    for (const u of this.units) {
      if (!u.alive || u.fled) continue;
      if (u.stunnedUntil > this.tick) { u.isMoving = false; continue; }
      u._wantsGateKey = null;
      u._lastBfs = null;
      u.animPhase += dt * 5.2;
      if (u.hitFlash > 0) u.hitFlash = Math.max(0, u.hitFlash - dt);
      if (u.ambushBuffTimer > 0) u.ambushBuffTimer = Math.max(0, u.ambushBuffTimer - dt);
      if (u.attackTimer > 0) u.attackTimer = Math.max(0, u.attackTimer - dt);

      const stats = UNIT_STATS[u.type];
      const terrain = this.getTerrainAt(u.x, u.y);
      const terrainSpeed = TERRAIN_CONFIG[terrain].moveSpeedMult[speedProfileKey(u.type)] || 0.7;
      const ambushMult = u.ambushBuffTimer > 0 ? 1.5 : 1.0;
      const waverMult = u.wavering ? 0.88 : 1.0;
      const moveSpeed = stats.speed * terrainSpeed * ambushMult * waverMult * this.getSpeedMult(u);

      // Routed behavior: flee toward nearest passable edge exit
      if (u.routed) {
        this._stepRoutedUnit(u, stats, dt);
        continue;
      }

      // Passive morale recovery when untouched; wavering squads recover cleanly when clear of hits
      if (u.morale < u.maxMorale && u.hitFlash <= 0) {
        const untouched = this.tick - (u._lastAttackedTick ?? -999) > 45;
        const rate = (u.wavering && untouched ? 2.2 : 0.65) + (u._generalAura ? 1.1 : 0);
        u.morale = Math.min(u.maxMorale, u.morale + rate * dt);
      }
      if (u.wavering && u.morale >= Math.max(WAVERING_FLOOR + 12, u.maxMorale * WAVERING_EXIT_RATIO)) {
        u.wavering = false;
        this.emitCallout('callout.recovered', u.x, u.y - 0.35, u.faction === FACTIONS.HAN ? PALETTE.hanAccent : PALETTE.chuAccent);
      }

      if (u.faction === FACTIONS.HAN && (u.hasLadder || u.type === UNIT_TYPES.ENGINEER || u.type === UNIT_TYPES.SIEGE_TOWER)) {
        this._stepSiegeWork(u, stats, dt);
      }
      if (u.type === UNIT_TYPES.SIEGE_TOWER && u.dockedWall) {
        this._updateMovingState(u, 0, true);
        continue;
      }

      const target = this.selectTarget(u);
      u._aimId = target?.kind === 'UNIT' ? target.unit.id : null;
      if (!u.playerOrder && !u.tacticalOrder && !u.ambushWaiting) u.orderLabel = target?.kind === 'UNIT' ? 'FOCUS' : target ? 'ADVANCE' : 'HOLD';
      if (target?.kind === 'WAIT' || (u.holdFire && target?.kind !== 'REPOSITION')) {
        this._updateMovingState(u, 0, true);
        this._stepStamina(u, stats, dt, false, false, terrain);
        continue;
      }
      if (!target) {
        this._updateMovingState(u, 0, u.playerOrder?.kind === 'HOLD');
        this._stepStamina(u, stats, dt, false, false, terrain);
        continue;
      }

      const effectiveRange = this.getUnitEffectiveRange(u);

      const meleeBlocked = !stats.isRanged && target.kind === 'UNIT' && this.isMeleeBlocked(u, target.unit);
      const structureReach = target.kind === 'WALL' || target.kind === 'GATE';
      const inRange = target.dist <= (structureReach ? Math.max(effectiveRange, 1.35) : effectiveRange);
      const aboveMinRange = !stats.minRange || target.dist >= stats.minRange;
      const canAttackWall = target.kind === 'WALL' && u.type === UNIT_TYPES.ENGINEER;
      const actionableTarget = target.kind !== 'FLAG' && target.kind !== 'REPOSITION' && target.kind !== 'MOAT' && (target.kind !== 'WALL' || canAttackWall);

      let didAttack = false;
      // A foe that is standing, or fighting hand to hand, is worth waiting for. A shooter on the move is kiting
      const footing = actionableTarget && target.kind === 'UNIT' && !(UNIT_STATS[target.unit.type].isRanged && target.unit.isMoving) ? target.unit.id : null;
      if (actionableTarget && inRange && aboveMinRange && !meleeBlocked) {
        u._footing = footing;
        u._footingTick = this.tick;
        this._updateFacing(u, Math.atan2(target.y - u.y, target.x - u.x), { attack: true });
        if (u.attackTimer <= 0) {
          this.resolveAttack(u, target);
          u.attackTimer = stats.attackCooldown * this.getStaminaEffects(u).cooldownMult;
          didAttack = true;
        }
        const brain = this.brains[u.faction];
        const footRangedRetreat = u.playerOrder?.kind !== 'MOVE' && stats.isRanged && !stats.isArtillery && !u._isOnWall && u.playerOrder?.kind !== 'HOLD' && target.kind === 'UNIT' && !UNIT_STATS[target.unit.type].isRanged && target.dist < (brain?.footKite ?? 1.65) && u.attackTimer > 0.35;
        if ((u.playerOrder?.kind !== 'HOLD' && u.playerOrder?.kind !== 'MOVE' && stats.kitesMelee && target.kind === 'UNIT' && !UNIT_STATS[target.unit.type].isRanged && target.dist < (brain?.horseKite ?? 2.1)) || footRangedRetreat) {
          this._stepHorseArcherKite(u, target, stats.kitesMelee ? moveSpeed : moveSpeed * 0.45, dt);
        } else {
          // Keep attacking squads planted and let moving state settle without flicker.
          this._updateMovingState(u, 0, false);
        }
      } else if (footing !== null && u._footing === footing && this.tick - u._footingTick <= FOOTING_TICKS && !meleeBlocked && aboveMinRange && target.dist <= effectiveRange + FOOTING_SLACK) {
        this._updateMovingState(u, 0, false);
      } else {
        // Wall archers hold their parapet during combat unless ordered to reposition along walls
        if (target.kind !== 'REPOSITION' && u.type === UNIT_TYPES.ARCHER && terrain === TERRAIN.WALL && target.dist <= effectiveRange * 1.65) {
          this._updateMovingState(u, 0, true);
          this._updateFacing(u, Math.atan2(target.y - u.y, target.x - u.x), { attack: true });
          this._stepStamina(u, stats, dt, false, false, terrain);
          continue;
        }
        if (u.type === UNIT_TYPES.TREBUCHET && target.dist < (stats.minRange || 0)) {
          this._updateMovingState(u, 0, true);
          this._stepStamina(u, stats, dt, false, false, terrain);
          continue;
        }

        const allowGateGoal = target.kind === 'GATE' || target.kind === 'WALL' || target.kind === 'MOAT';
        const allowIntactGates = u.faction === FACTIONS.CHU;
        const stopInRange = stats.isRanged && target.kind !== 'REPOSITION' && target.kind !== 'FLAG'
          ? ((!this.stage.campaign || this.watchMode) && effectiveRange > 1.8 ? effectiveRange * 0.85 : effectiveRange)
          : 0;
        let wp = null;
        const cachedWp = u._cachedWp;
        if (
          cachedWp &&
          this.tick < cachedWp.until &&
          cachedWp.connectivity === this._connectivityKey &&
          Math.hypot(cachedWp.tx - target.x, cachedWp.ty - target.y) <= 1.2 &&
          Math.hypot(cachedWp.x - u.x, cachedWp.y - u.y) > 0.35
        ) {
          wp = cachedWp;
        } else {
          wp = this.findNextWaypoint(u.x, u.y, target.x, target.y, u.type, allowGateGoal, allowIntactGates, stopInRange);
          if (wp) {
            u._cachedWp = { x: wp.x, y: wp.y, gatesOnPath: wp.gatesOnPath, tx: target.x, ty: target.y, connectivity: this._connectivityKey, until: this.tick + 12 };
          } else {
            u._cachedWp = null;
          }
        }
        if (u._detour) {
          const detDist = Math.hypot(u.x - u._detour.x, u.y - u._detour.y);
          if (this.tick >= u._detour.until || detDist <= 0.38) {
            u._detour = null;
          } else {
            if (detDist + 0.04 < u._detour.bestDist) {
              u._detour.bestDist = detDist;
              u._detour.stallTicks = 0;
            } else {
              u._detour.stallTicks = (u._detour.stallTicks || 0) + 1;
            }
            if (u._detour.stallTicks >= 12) {
              u._detour = null;
            } else {
              wp = u._detour;
            }
          }
        }
        if ((!this.stage.campaign || this.watchMode) && this.stage.gates.length && (u._blockedTicks || 0) >= 45 && wp && !u._detour) {
          const tdx = target.x - u.x;
          const tdy = target.y - u.y;
          const tlen = Math.hypot(tdx, tdy) || 1;
          const tux = tdx / tlen;
          const tuy = tdy / tlen;
          let best = null, bestScore = Infinity;
          let bestFwd = null, bestFwdScore = Infinity;
          for (let k = 0; k < 8; k++) {
            const angle = k * Math.PI / 4;
            const x = u.x + Math.cos(angle) * 0.9, y = u.y + Math.sin(angle) * 0.9;
            if (!this.canStepBetween(u.x, u.y, x, y, u.type, true, u.faction)) continue;
            let crowd = 0;
            this._forEachNearbyUnit(x, y, 0.7, other => { if (other !== u && other.alive && !other.fled) crowd += Math.max(0, 0.7 - Math.hypot(other.x - x, other.y - y)); });
            const score = Math.hypot(target.x - x, target.y - y) + crowd * 4;
            const forwardDot = Math.cos(angle) * tux + Math.sin(angle) * tuy;
            if (forwardDot >= -0.15 && score < bestFwdScore) {
              bestFwdScore = score;
              bestFwd = { x, y, until: this.tick + 45, bestDist: Math.hypot(x - u.x, y - u.y), stallTicks: 0 };
            }
            if (score < bestScore) {
              bestScore = score;
              best = { x, y, until: this.tick + 45, bestDist: Math.hypot(x - u.x, y - u.y), stallTicks: 0 };
            }
          }
          const chosen = bestFwd || best;
          if (chosen) { u._detour = chosen; wp = chosen; }
          u._blockedTicks = 0;
        }

        if (!wp) {
          if (this.watchMode && !u.manualOverride && target.kind === 'REPOSITION' && u.tacticalOrder?.kind !== 'GUARD' && !u.ambushWaiting) u._planBlockedUntil = this.tick + 90;
          if (target.kind === 'UNIT') {
            u._unreachable = { id: target.unit.id, until: this.tick + 90, connectivity: this._connectivityKey };
            u._tacticsChoice = null;
          }
          u.orderReason = 'order.reason.path';
          this._updateMovingState(u, 0, false);
          this._stepStamina(u, stats, dt, false, false, terrain);
          continue;
        }
        if (u.faction === FACTIONS.CHU && wp.gatesOnPath?.length > 0) {
          u._wantsGateKey = `${wp.gatesOnPath[0].col},${wp.gatesOnPath[0].row}`;
        }

        const dx = wp.x - u.x;
        const dy = wp.y - u.y;
        const len = Math.hypot(dx, dy);
        let effSpeed = moveSpeed;
        if (target.kind === 'REPOSITION') {
          if (u._orderGroupId) effSpeed *= this._getGroupPaceMult(u, target);
          if (target.dist < 0.45) effSpeed *= Math.max(0.55, target.dist / 0.45);
        }
        const yieldLevel = this._shouldYieldAtChokepoint(u, wp.x, wp.y);
        if (yieldLevel === 2) effSpeed = 0;
        else if (yieldLevel === 1) effSpeed *= 0.22;

        if (len > 0.02 && effSpeed > 0.02) {
          let steerX = dx / len;
          let steerY = dy / len;
          // Cavalry rides around spearmen instead of straight into braced pikes
          if (stats.isMounted && !stats.isRanged) {
            const tgtId = target.unit?.id;
            let avoidX = 0;
            let avoidY = 0;
            this._forEachNearbyUnit(u.x, u.y, 2.5, (other) => {
              if (!other.alive || other.routed || other.faction === u.faction || other.type !== UNIT_TYPES.SPEARMEN) return;
              if (other.id === tgtId) return;
              const ox = other.x - u.x;
              const oy = other.y - u.y;
              const od = Math.hypot(ox, oy);
              if (od < 0.05 || od > 2.4) return;
              const dot = (ox / od) * steerX + (oy / od) * steerY;
              if (dot > 0.25) {
                const cross = steerX * oy - steerY * ox;
                const side = cross >= 0 ? -1 : 1;
                const w = ((2.4 - od) / 2.4) * 1.15;
                avoidX += (-steerY * side) * w;
                avoidY += (steerX * side) * w;
              }
            });
            if (Math.hypot(avoidX, avoidY) > 0.01) {
              const nx = steerX + avoidX;
              const ny = steerY + avoidY;
              const nlen = Math.hypot(nx, ny) || 1;
              steerX = nx / nlen;
              steerY = ny / nlen;
            }
          }
          // Ground archers keep friendly melee between themselves and the enemy
          if (stats.isRanged && !stats.isArtillery && !u._isOnWall && !u.playerOrder && !u.tacticalOrder && target.kind === 'UNIT' && target.dist > effectiveRange) {
            if (((this.tick + unitTickSlot(u)) & 3) === 0) {
              const allies = u.faction === FACTIONS.HAN ? this._activeHan : this._activeChu;
              let meleeAhead = false;
              let meleeBehind = false;
              const fwd = u.faction === FACTIONS.HAN ? 1 : -1;
              for (let ai = 0; ai < allies.length; ai++) {
                const ally = allies[ai];
                if (!ally.alive || ally.routed || UNIT_STATS[ally.type]?.isRanged || UNIT_STATS[ally.type]?.isEngine) continue;
                if (Math.abs(ally.y - u.y) > 4.5) continue;
                const rel = (ally.x - u.x) * fwd;
                if (rel >= 0.4) { meleeAhead = true; break; }
                else if (rel > -3.2) meleeBehind = true;
              }
              u._waitForScreen = !meleeAhead && meleeBehind;
            }
            if (u._waitForScreen) effSpeed *= 0.25;
          }
          const desVx = steerX * effSpeed;
          const desVy = steerY * effSpeed;
          const sep = this._applySeparation(u, desVx, desVy, false);
          let cmdVx = sep.vx;
          let cmdVy = sep.vy;
          if (u._moveVx || u._moveVy) {
            const prevMag = Math.hypot(u._moveVx, u._moveVy);
            const newMag = Math.hypot(cmdVx, cmdVy);
            if (prevMag > 0.05 && newMag > 0.05) {
              const dot = (u._moveVx * cmdVx + u._moveVy * cmdVy) / (prevMag * newMag);
              const blend = dot < 0.2 ? 0.35 : 0.65;
              cmdVx = u._moveVx + (cmdVx - u._moveVx) * blend;
              cmdVy = u._moveVy + (cmdVy - u._moveVy) * blend;
            }
          }
          this._moveWithCollision(u, cmdVx, cmdVy, dt, false);
          const stepDist = Math.hypot(u.x - u.prevX, u.y - u.prevY);
          u._moveVx = stepDist >= 0.003 ? (u.x - u.prevX) / dt : cmdVx * 0.5;
          u._moveVy = stepDist >= 0.003 ? (u.y - u.prevY) / dt : cmdVy * 0.5;
          // Derive facing from intended movement rather than crowd separation pushes.
          if (stepDist >= 0.004) {
            this._updateFacing(u, Math.atan2(dy, dx));
          }
          this._updateMovingState(u, stepDist);
          u._blockedTicks = stepDist >= 0.005 ? 0 : (u._blockedTicks || 0) + 1;
        } else {
          this._updateMovingState(u, 0, false);
        }
        // Spearmen hurl short-range javelins at kiting horse archers while closing
        if (
          u.type === UNIT_TYPES.SPEARMEN &&
          target.kind === 'UNIT' &&
          UNIT_STATS[target.unit.type]?.kitesMelee &&
          target.dist <= 4.0 &&
          u.attackTimer <= 0
        ) {
          const javTarget = target.unit;
          const javDmg = 24 * this._pacing.DMG_MULT * this.getStaminaEffects(u).dmgMult;
          javTarget.hp = Math.max(0, javTarget.hp - javDmg);
          javTarget.hitFlash = 0.2;
          u.attackTimer = 1.6 * this.getStaminaEffects(u).cooldownMult;
          didAttack = true;
          this.emitEvent('arrow', { fromX: u.x, fromY: u.y, toX: javTarget.x, toY: javTarget.y, faction: u.faction });
          this.emitEvent('hit', { attacker: u, defender: javTarget, dmg: javDmg, isRanged: true, isFlank: false, isCounter: true });
          this.applyMoraleDamage(javTarget, 9 * this._pacing.MORALE_SHOCK_MULT, u.x, u.y, { isNeighbour: false, reason: 'losses' });
          if (javTarget.hp <= 0) {
            javTarget.alive = false;
            this.emitEvent('death', { unit: javTarget });
            this._triggerGeneralFall(javTarget);
          }
        }
      }
      this._stepStamina(u, stats, dt, didAttack, u.isMoving, terrain);
    }

    this._stepCapture(dt);
    this._updatePhase();
    this._stepAntiStall();
    this._checkWinLoss();
  }

  _stepStamina(u, stats, dt, didAttack, isMoving, terrain) {
    if (u.stamina == null) u.stamina = STAMINA.MAX;
    let delta = 0;
    if (didAttack) {
      delta -= stats.isRanged ? STAMINA.DRAIN_RANGED : STAMINA.DRAIN_MELEE;
    } else if (isMoving) {
      const climbing = terrain === TERRAIN.WALL || terrain === TERRAIN.STAIRS || u._isOnWall;
      delta -= climbing ? STAMINA.DRAIN_CLIMB : STAMINA.DRAIN_MOVE;
    } else if (u.hitFlash <= 0) {
      delta += STAMINA.RECOVER_IDLE + (u._generalAura ? STAMINA.RECOVER_AURA : 0);
    }
    u.stamina = Math.max(0, Math.min(STAMINA.MAX, u.stamina + delta * dt));
    u.fatigueState = u.stamina < STAMINA.EXHAUSTED_THRESHOLD
      ? 'EXHAUSTED'
      : u.stamina < STAMINA.WINDED_THRESHOLD
        ? 'WINDED'
        : 'FRESH';
  }

  _updatePhase() {
    if (this.finished) return;
    if (this.phase === BATTLE_PHASES.APPROACH) {
      const anyClash = this._lastCombatTick > 0 || this.ladders.length > 0 || this.elapsed >= 38;
      if (anyClash) {
        this.phase = BATTLE_PHASES.WALL_CLASH;
        this.emitEvent('phaseChange', { phase: this.phase });
        this.emitEvent('banner', { key: 'banner.phase.wall_clash', faction: FACTIONS.HAN, kind: 'PHASE' });
      }
      return;
    }
    if (this.phase === BATTLE_PHASES.WALL_CLASH) {
      const intactGates = this.getActiveGates();
      const gateFell = intactGates.length < this.stage.gates.length;
      const wallEntered = this.walls.size > 0 && this._activeHan.some((u) => u.x >= this.wallCol + 3);
      const enterKeep =
        (this.walls.size > 0 && (gateFell || wallEntered || this.elapsed >= 140)) ||
        (this.walls.size === 0 && this.elapsed >= 120);
      if (enterKeep) {
        this.phase = BATTLE_PHASES.KEEP_STORM;
        this.emitEvent('phaseChange', { phase: this.phase });
        this.emitEvent('banner', { key: 'banner.phase.keep_storm', faction: FACTIONS.CHU, kind: 'PHASE' });
      }
    }
  }

  _stepAntiStall() {
    if (this.finished) return;
    if (this.tick - this._lastCombatTick < ANTI_STALL_INTERVAL_TICKS) return;
    if (this.tick - this._lastNudgeTick < ANTI_STALL_INTERVAL_TICKS) return;
    this._lastNudgeTick = this.tick;

    if (typeof this._triggerNextReserveWave === 'function' && this._triggerNextReserveWave('STALL')) {
      return;
    }

    let nudged = 0;
    const candidates = this._activeChu.filter((u) => u.alive && !u.routed && !UNIT_STATS[u.type].isArtillery && u.type !== UNIT_TYPES.ARCHER);
    for (const u of candidates) {
      if (nudged >= 3) break;
      u._nudgeUntilTick = this.tick + 12 * SIM_TICK_RATE;
      nudged++;
    }
    if (nudged === 0) {
      for (const u of this._activeHan) {
        if (nudged >= 3) break;
        if (!u.alive || u.routed || u.playerOrder?.kind === 'HOLD' || UNIT_STATS[u.type].isArtillery) continue;
        u._nudgeUntilTick = this.tick + 12 * SIM_TICK_RATE;
        nudged++;
      }
    }
    if (nudged > 0) {
      const anchor = this._activeChu[0] || this._activeHan[0];
      if (anchor) this.emitCallout('callout.probing_push', anchor.x, anchor.y - 0.4, PALETTE.chuAccent);
    }
  }

  // Advances by one fixed tick. Kept for callers invoking step().
  step() {
    this.stepTick();
  }

  // Runs the battle synchronously until completion and returns the summary.
  runToCompletion(maxTicks = MAX_BATTLE_TICKS + 10) {
    while (!this.finished && this.tick < maxTicks) {
      this.stepTick();
    }
    return this.getSummary();
  }

  _stepStrongpoint(sp, dt, { checkMeleeBlocked = true, requireFoot = false, calloutStart = null, calloutContested = null } = {}) {
    let han = 0;
    let chu = 0;
    this._forEachNearbyUnit(sp.x, sp.y, sp.radius + 0.25, (u) => {
      if (!u.alive || u.routed || u.fled || UNIT_STATS[u.type].isEngine) return;
      if (requireFoot && u.faction === FACTIONS.HAN && !UNIT_STATS[u.type].isFoot) return;
      if (Math.hypot(u.x - sp.x, u.y - sp.y) > sp.radius) return;
      if (checkMeleeBlocked && this.isMeleeBlocked(u, sp)) return;
      if (u.faction === FACTIONS.HAN) han++;
      else chu++;
    });

    const state = han === 0 ? 'IDLE' : chu > 0 ? 'CONTESTED' : 'TAKING';
    if (state !== sp.state && state !== 'IDLE') {
      const key = state === 'TAKING' ? calloutStart : calloutContested;
      if (key) this.emitCallout(key, sp.x, sp.y - 0.9, state === 'TAKING' ? PALETTE.hanAccent : PALETTE.chuAccent);
    }
    sp.state = state;

    if (state === 'TAKING') {
      this.lastActionTick = this.tick;
      this._lastCombatTick = this.tick;
      sp.progress += dt * (1 + 0.14 * (Math.min(han, 4) - 1));
    } else if (state === 'CONTESTED') {
      this._lastCombatTick = this.tick;
    } else if (state === 'IDLE') {
      sp.progress = Math.max(0, sp.progress - dt * 0.5);
    }
    return state;
  }

  // Attackers fill the bar while they stand in the circle and no defender does. A defender inside
  // freezes it, and an empty circle drains it. Siege engines cannot hold ground.
  _stepCapture(dt) {
    if (this.objective.type === OBJECTIVE_TYPES.TAKE_TENT) {
      const tent = {
        x: this.stage.flagPos.col + 0.5,
        y: this.stage.flagPos.row + 0.5,
        radius: CAPTURE.RADIUS,
        progress: this.flagCaptureProgress,
        state: this.captureState,
      };
      this._stepStrongpoint(tent, dt, {
        checkMeleeBlocked: true,
        calloutStart: 'callout.capture_start',
        calloutContested: 'callout.capture_contested',
      });
      this.captureState = tent.state;
      this.flagCaptureProgress = tent.progress;
      if (this.flagCaptureProgress >= CAPTURE.SECONDS) {
        this.emitCallout('callout.flag_captured', tent.x, tent.y - 0.35, PALETTE.hanAccent);
        this._finishBattle(FACTIONS.HAN, 'FLAG');
        return;
      }
    } else if (this.objective.type === OBJECTIVE_TYPES.HOLD_POINT && this.objective.holdPoint) {
      const hp = this.objective.holdPoint;
      this._stepStrongpoint(hp, dt, {
        checkMeleeBlocked: hp.kind !== 'GATEHOUSE',
        requireFoot: hp.kind === 'GATEHOUSE',
        calloutStart: 'callout.hold_start',
        calloutContested: 'callout.capture_contested',
      });
      if (hp.progress >= hp.seconds) {
        this.emitCallout('callout.point_held', hp.x, hp.y - 0.35, PALETTE.hanAccent);
        this._finishBattle(FACTIONS.HAN, 'HOLD_POINT');
        return;
      }
    }

    for (const sp of this.secondaryPoints) {
      if (sp.done) continue;
      if (sp.kind === 'GATEHOUSE' && sp.gate?.breached) {
        sp.done = true;
        continue;
      }
      this._stepStrongpoint(sp, dt, { checkMeleeBlocked: sp.kind !== 'GATEHOUSE', requireFoot: sp.kind === 'GATEHOUSE' });
      if (sp.progress >= sp.seconds) {
        sp.done = true;
        if (sp.kind === 'GATEHOUSE' && sp.gate && !sp.gate.breached) {
          sp.gate.breached = true;
          sp.gate.hp = 0;
          this._connectivityKey = '';
          this.emitEvent('gateBreach', { gate: sp.gate });
          this.emitCallout('callout.gatehouse_captured', sp.gate.col + 0.5, sp.gate.row + 0.2, PALETTE.hanAccent);
          this.emitEvent('banner', { key: 'banner.gatehouse_open', faction: FACTIONS.HAN, kind: 'SECONDARY' });
        } else if (sp.kind === 'SIGNAL_TOWER') {
          this.signalRevealed = true;
          for (const u of this.units) {
            if (u.faction === FACTIONS.CHU && u.alive) {
              u.concealed = false;
              u.spottedUntilTick = MAX_BATTLE_TICKS;
            }
          }
          this.emitCallout('callout.signal_captured', sp.x, sp.y - 0.35, PALETTE.hanAccent);
          this.emitEvent('banner', { key: 'banner.signal_revealed', faction: FACTIONS.HAN, kind: 'SECONDARY' });
        }
      }
    }
  }

  // Nothing has been struck by either side for a long while, so the battle is decided early.
  _isStalled() {
    return this.tick - this.lastActionTick > STALL_TICKS;
  }

  _checkObjectiveWinLoss() {
    const obj = this.objective;
    if (obj.type === OBJECTIVE_TYPES.KILL_COMMANDER && this.commanderId) {
      const cmdr = this.units.find((u) => u.id === this.commanderId);
      if (!cmdr || !cmdr.alive || cmdr.fled) {
        this.emitCallout('callout.commander_slain', cmdr ? cmdr.x : this.stage.flagPos.col + 0.5, cmdr ? cmdr.y - 0.35 : this.stage.flagPos.row, PALETTE.hanAccent);
        this._finishBattle(FACTIONS.HAN, 'COMMANDER');
        return true;
      }
    } else if (obj.type === OBJECTIVE_TYPES.BURN_GRANARIES && this.granaries.length > 0) {
      if (this.granaries.every((g) => g.burned)) {
        this._finishBattle(FACTIONS.HAN, 'GRANARIES');
        return true;
      }
    } else if (obj.type === OBJECTIVE_TYPES.ESCORT_TRAIN && obj.targetPos) {
      const trains = this.units.filter((u) => u.isSiegeTrain && u.alive);
      if (trains.length === 0) {
        this._finishBattle(FACTIONS.CHU, 'TRAIN_LOST');
        return true;
      }
      const tp = obj.targetPos;
      if (trains.some((tr) => Math.hypot(tr.x - tp.x, tr.y - tp.y) <= tp.radius)) {
        this.emitCallout('callout.train_arrived', tp.x, tp.y - 0.35, PALETTE.hanAccent);
        this._finishBattle(FACTIONS.HAN, 'SIEGE_TRAIN');
        return true;
      }
    } else if (obj.type === OBJECTIVE_TYPES.SURVIVE_RELIEF) {
      const hanHolding = this.units.some((u) => u.faction === FACTIONS.HAN && u.alive && !u.routed);
      if (!hanHolding) {
        this._finishBattle(FACTIONS.CHU, 'DEFEAT');
        return true;
      }
      if (this.elapsed >= obj.surviveSeconds) {
        this.emitCallout('callout.relief_arrived', 3.5, 7.0, PALETTE.hanAccent);
        this._finishBattle(FACTIONS.HAN, 'RELIEF');
        return true;
      }
    }
    return false;
  }

  _checkWinLoss() {
    if (this._checkObjectiveWinLoss()) return;
    const activeHan = this.units.filter(
      (u) => u.faction === FACTIONS.HAN && u.alive && !u.routed && !u.isSiegeTrain
    ).length;
    const activeChu = this.units.filter(
      (u) => u.faction === FACTIONS.CHU && u.alive && !u.routed
    ).length;

    if (activeChu === 0) {
      if (typeof this._triggerNextReserveWave === 'function' && this._triggerNextReserveWave('WIPED')) return;
      this._finishBattle(FACTIONS.HAN, 'ROUT');
    } else if (activeHan === 0) {
      this._finishBattle(FACTIONS.CHU, 'DEFEAT');
    } else if (this.tick >= this.maxTicks || this._isStalled()) {
      this._finishBattle(
        activeHan >= activeChu ? FACTIONS.HAN : FACTIONS.CHU,
        activeHan >= activeChu ? 'ROUT' : 'TIMEOUT'
      );
    }
  }

  _finishBattle(winner, reason) {
    if (this.finished) return;
    this.finished = true;
    this.winner = winner;
    this.victoryReason = reason;
    this.emitEvent('battleEnd', this.getSummary());
  }

  getObjectiveStatus() {
    const obj = this.objective;
    const maxSec = obj.type === OBJECTIVE_TYPES.SURVIVE_RELIEF ? Math.min(obj.surviveSeconds, this.maxTicks / this.tickRate) : this.maxTicks / this.tickRate;
    const timeLeftSec = Math.max(0, maxSec - this.elapsed);
    if (obj.type === OBJECTIVE_TYPES.KILL_COMMANDER) {
      const cmdr = this.commanderId ? this.units.find((u) => u.id === this.commanderId) : null;
      const hpPct = cmdr && cmdr.alive ? Math.round((cmdr.hp / cmdr.maxHp) * 100) : 0;
      return {
        type: obj.type,
        ratio: cmdr && cmdr.alive ? 1 - cmdr.hp / cmdr.maxHp : 1,
        progressParams: { pct: hpPct },
        timeLeftSec,
        totalSec: maxSec,
      };
    }
    if (obj.type === OBJECTIVE_TYPES.BURN_GRANARIES) {
      const burned = this.granaries.filter((g) => g.burned).length;
      const total = Math.max(1, this.granaries.length);
      return {
        type: obj.type,
        ratio: burned / total,
        progressParams: { done: burned, total },
        timeLeftSec,
        totalSec: maxSec,
      };
    }
    if (obj.type === OBJECTIVE_TYPES.HOLD_POINT && obj.holdPoint) {
      const hp = obj.holdPoint;
      return {
        type: obj.type,
        ratio: Math.min(1, hp.progress / hp.seconds),
        progressParams: { sec: Math.floor(hp.progress), total: hp.seconds },
        timeLeftSec,
        totalSec: maxSec,
      };
    }
    if (obj.type === OBJECTIVE_TYPES.ESCORT_TRAIN && obj.targetPos) {
      const trains = this.units.filter((u) => u.isSiegeTrain && u.alive);
      const tp = obj.targetPos;
      let bestRatio = 0;
      for (const tr of trains) {
        const startDist = Math.max(1, Math.hypot(tp.x - (tr.startTrainX || 1.5), tp.y - 7));
        const rem = Math.hypot(tp.x - tr.x, tp.y - tr.y);
        bestRatio = Math.max(bestRatio, Math.max(0, Math.min(1, 1 - rem / startDist)));
      }
      return {
        type: obj.type,
        ratio: bestRatio,
        progressParams: { pct: Math.round(bestRatio * 100), alive: trains.length },
        timeLeftSec,
        totalSec: maxSec,
      };
    }
    if (obj.type === OBJECTIVE_TYPES.SURVIVE_RELIEF) {
      const ratio = Math.min(1, this.elapsed / Math.max(1, obj.surviveSeconds));
      return {
        type: obj.type,
        ratio,
        progressParams: { sec: Math.min(obj.surviveSeconds, Math.floor(this.elapsed)), total: obj.surviveSeconds },
        timeLeftSec,
        totalSec: maxSec,
      };
    }
    return {
      type: OBJECTIVE_TYPES.TAKE_TENT,
      ratio: Math.min(1, this.flagCaptureProgress / CAPTURE.SECONDS),
      progressParams: { pct: Math.round((this.flagCaptureProgress / CAPTURE.SECONDS) * 100) },
      timeLeftSec,
      totalSec: maxSec,
    };
  }

  getLiveCounts() {
    const hanActive = this.units.filter((u) => u.faction === FACTIONS.HAN && u.alive && !u.routed && !u.isSiegeTrain).length;
    const chuActive = this.units.filter((u) => u.faction === FACTIONS.CHU && u.alive && !u.routed).length;
    return {
      hanActive,
      hanTotal: this.initialCounts[FACTIONS.HAN],
      chuActive,
      chuTotal: this.initialCounts[FACTIONS.CHU],
    };
  }

  getSummary() {
    const counts = this.getLiveCounts();
    return {
      winner: this.winner,
      victoryReason: this.victoryReason,
      ticks: this.tick,
      elapsed: this.elapsed,
      hanTotal: counts.hanTotal,
      hanSurvivors: counts.hanActive,
      hanCasualties: counts.hanTotal - counts.hanActive,
      chuTotal: counts.chuTotal,
      chuDefeated: counts.chuTotal - counts.chuActive,
      doctrineId: this.doctrine.id,
      stratagemInputs: this.getInputLog(),
      selectedStratagems: [...this.stratagems.selected],
    };
  }
}
