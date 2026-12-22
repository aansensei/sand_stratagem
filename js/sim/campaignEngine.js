// Battle engine for the story campaign: a defender AI that holds, sallies, feints and ambushes,
// the sally gate, the field mechanics of each stage and the tallies that decide the seals.
// Runs on the same fixed tick as BattleEngine and uses no randomness of its own.

import {
  BATTLE_PHASES,
  FACTIONS,
  GRID_COLS,
  GRID_ROWS,
  MAX_BATTLE_TICKS,
  PALETTE,
  STAMINA,
  TERRAIN,
  UNIT_STATS,
  UNIT_TYPES,
} from '../core/constants.js';
import { BattleEngine } from './battleEngine.js';
import { prepareReserveOptions, ReserveController } from './reserves.js';
import { chooseDefenderPlan } from '../ai/commandUtility.js';
import { chooseTarget, canEngage, evaluateFeignedRetreat, reliefTarget, shouldOpenGate, unitTarget } from '../ai/unitTactics.js';

const FOREST_SIGHT = 2.05;
const SPOTTED_TICKS = 90;
// An open camp is raided once Han comes this close to the flag, and stays raided until Han backs off further
const CAMP_ALARM_RADIUS = 6;
const CAMP_CLEAR_RADIUS = 8;
// Defenders are sent until their strength is this many times the raiders', so one scout never empties the walls
const DEFENSE_RATIO = 2;
// Extra tiles a raider counts as away for each defender already on it, which spreads defenders along the raid
const CROWDING_COST = 1.2;
const DEFENSE_TICKS = 15;

const living = (u) => u.alive && !u.routed;

export class CampaignEngine extends BattleEngine {
  constructor(opts) {
    opts = prepareReserveOptions(opts);
    super(opts);
    this.aiProfile = this.stage.campaign.aiProfile || {};
    this.mechanics = this.stage.campaign.mechanics || [];
    this.garrisonCount = this.initialCounts[FACTIONS.CHU];

    this.spawnedReinforcements = new Set();
    this.activeFires = [];
    this.triggeredFires = new Set();
    this.watchtowers = [];
    this.caltrops = [];
    this.sluice = null;
    this.nightMist = null;
    this.lastStand = false;
    this.ambushRevealed = false;
    this.tally = {
      fireDeaths: 0,
      songsRouts: 0,
      songsAfterBreach: false,
      towersDestroyed: 0,
      caltropsCleared: 0,
      cavalryCaltropHits: 0,
      floodChuHits: 0,
      reinforcementTick: null,
      archersLostToRelief: 0,
    };

    for (const m of this.mechanics) {
      if (m.type === 'WATCHTOWER') {
        for (const tw of m.towers) this.watchtowers.push({ ...tw, maxHp: tw.hp, alive: true });
      } else if (m.type === 'CALTROPS') {
        for (const tile of m.tiles) this.caltrops.push({ col: tile.col, row: tile.row, clearProgress: 0, cleared: false, cfg: m });
      } else if (m.type === 'FLOOD_SLUICE') {
        this.sluice = { ...m, maxHp: m.hp || 180, hp: m.hp || 180, released: false, flooded: false };
      } else if (m.type === 'NIGHT_MIST') {
        this.nightMist = m;
      }
    }

    for (const tw of this.watchtowers) {
      if (this.stage.grid[tw.row]?.[tw.col] === TERRAIN.WALL && !this.wallEngines.some((e) => e.col === tw.col && e.row === tw.row)) {
        this.wallEngines.push({
          col: tw.col,
          row: tw.row,
          hp: tw.hp || 150,
          maxHp: tw.hp || 150,
          alive: true,
          cooldown: 1.5,
          range: 8.5,
          minRange: 2.0,
          atk: 22,
        });
      }
    }

    this._initCommandState();
    this._assignRoles();
    this.ambushSystem.assignDefenders(opts.chuDeployments);
    this._initReserveWaves(opts);
  }

  _initReserveWaves(opts = {}) {
    this.reserves = new ReserveController(this, opts);
    this._reserveWaves = this.reserves.chu;
  }

  _triggerNextReserveWave() {
    return this.reserves.releaseNextChu();
  }

  _stepReserveWaves() {
    this.reserves.step();
  }

  callReserve(groupId, row) {
    if (this.finished || !this.reserves.callHan(groupId, row)) return false;
    this.inputLog.push({ tick: this.tick, id: 'RESERVE', target: { x: groupId, y: row } });
    return true;
  }

  callFactionReserve(faction, groupId, row) {
    if (faction === FACTIONS.HAN) return this.callReserve(groupId, row);
    if (this.finished || !this.reserves.call(faction, groupId, row)) return false;
    this.inputLog.push({ tick: this.tick, id: 'RESERVE', target: { x: groupId, y: row }, order: { faction } });
    return true;
  }

  _initCommandState() {
    this._initialWallCount = this.walls.size;
    this._outerWallCol = this.wallCol;
    let keepCol = -1;
    for (const w of this.walls.values()) {
      if (w.col >= this._outerWallCol + 4) {
        if (keepCol === -1 || w.col < keepCol) keepCol = w.col;
      }
    }
    this._keepWallCol = keepCol;
    this._keepFallbackTriggered = false;
    this._exposedRanged = [];
    this._parapetThreats = [];
    this._collapsedBreaches = [];
    this._commandEvalTick = -10;
    this._sortieCooldownGlobalTick = 0;
    this._sortieRetreatBannerTick = -200;
    this._counterBatteryCalloutTick = -200;
  }

  _assignRoles() {
    let feintsLeft = this.aiProfile.feintCount || 0;
    let reservesLeft = 2;
    const quickSally = this.aiProfile.sallyDelaySec !== undefined && this.aiProfile.sallyDelaySec <= 15;

    for (const u of this.units) {
      if (u.faction !== FACTIONS.CHU) continue;
      u.homeX = u.x;
      u.homeY = u.y;
      u.spottedUntilTick = -1;
      u.caltropSlowTimer = 0;
      u.ambushBurstTimer = 0;
      u._sortieState = 'IDLE';
      u._sortieUntilTick = 0;
      u._sortieCooldownTick = 0;
      u._sortieTargetId = null;
      u._sortieGate = null;
      u._retreatTarget = null;
      u._plugAssigned = false;

      const terrain = this.getTerrainAt(u.x, u.y);
      const gateDist = this.stage.gates.length
        ? Math.min(...this.stage.gates.map((g) => Math.hypot(g.col + 0.5 - u.x, g.row + 0.5 - u.y)))
        : 99;
      const outside = u.x < this.wallCol;

      if (u.type === UNIT_TYPES.ARCHER && (terrain === TERRAIN.WALL || (terrain === TERRAIN.HILL && !outside))) {
        Object.assign(u, { aiRole: 'GARRISON_ARCHER', maxChase: 1.5 });
      } else if (feintsLeft > 0 && outside && u.type !== UNIT_TYPES.ARCHER) {
        Object.assign(u, { aiRole: 'FEINT_BAIT', maxChase: 3.2, feintState: 'HOLD', feintTimer: 0 });
        feintsLeft--;
    } else if ((terrain === TERRAIN.FOREST || (this.doctrine.id === 'DECEPTIVE_TRAP' && u.x > this.wallCol)) && this.ambushSystem.spotAt(u.x, u.y)) {
        Object.assign(u, { aiRole: 'AMBUSH_RESERVE', maxChase: 4.8, ambushSprung: false });
      } else if (this.doctrine.id === 'XIANG_YU_VANGUARD' || (UNIT_STATS[u.type]?.isMounted && (outside || quickSally))) {
        Object.assign(u, { aiRole: 'SALLY_VANGUARD', maxChase: 6.5, sallyTriggered: outside || this.aiProfile.sallyDelaySec === 0 });
      } else if (UNIT_STATS[u.type]?.isFoot && !UNIT_STATS[u.type]?.isRanged && (gateDist <= 2.8 || terrain === TERRAIN.FORD)) {
        Object.assign(u, { aiRole: 'GATE_GUARD', maxChase: this.aiProfile.maxChaseGateGuard || 1.8 });
      } else if (reservesLeft > 0 && u.x > this.wallCol) {
        Object.assign(u, { aiRole: 'RESERVE', maxChase: 5.0, reserveTriggered: false });
        reservesLeft--;
      } else {
        Object.assign(u, { aiRole: 'GATE_GUARD', maxChase: this.aiProfile.maxChaseGateGuard || 2.2 });
      }
    }
  }

  get damReady() {
    return Boolean(this.sluice && this.sluice.mode === 'PLAYER_DAM' && !this.sluice.released && !this.finished);
  }

  activateStratagem(id, targetPos = null) {
    if (id === 'DAM') {
      if (!this.damReady) return false;
      this.inputLog.push({ tick: this.tick, id, target: null });
      this._releaseFlood();
      return true;
    }
    const routed = () => this.units.filter((u) => u.faction === FACTIONS.CHU && u.routed).length;
    const before = routed();
    const ok = super.activateStratagem(id, targetPos);
    if (ok && id === 'CHU_SONGS') {
      this.tally.songsRouts = routed() - before;
      this.tally.songsAfterBreach = this.stage.gates.some((g) => g.breached);
    }
    return ok;
  }

  isTilePassable(col, row, unitType, faction = null) {
    if (this.watchtowers?.some((tw) => tw.alive && tw.col === col && tw.row === row)) return false;
    return super.isTilePassable(col, row, unitType, faction);
  }

  getUnitEffectiveRange(u) {
    let range = super.getUnitEffectiveRange(u);
    if (!UNIT_STATS[u.type].isRanged) return range;
    if (this.nightMist) range *= this.nightMist.rangedRangeMult || 0.8;
    if (!this.watchMode && u.faction === FACTIONS.CHU && this.watchtowers.some((tw) => tw.alive && Math.hypot(tw.col + 0.5 - u.x, tw.row + 0.5 - u.y) <= 2.5)) {
      range *= 1.15;
    }
    return range;
  }

  getSpeedMult(u) {
    let mult = super.getSpeedMult(u);
    if (u.caltropSlowTimer > 0) mult *= u.caltropSlowMult;
    if (u.ambushBurstTimer > 0) mult *= 1.25;
    if (u.feintState === 'WITHDRAW') mult *= 1.05;
    return mult;
  }

  getConnectivitySignature() {
    let sig = super.getConnectivitySignature();
    if (this.watchtowers.length > 0) {
      sig += '|w:' + this.watchtowers.map((tw) => (tw.alive ? '1' : '0')).join('');
    }
    if (this.sluice) {
      sig += '|s:' + (this.sluice.flooded ? '1' : '0');
    }
    return sig;
  }

  updateConcealment() {
    this._ensureBuckets();
    for (const u of this.units) {
      u.concealed = false;
      if (!living(u)) continue;
      if (u.revealedUntil > this.tick) continue;
      if (u.smokeUntil > this.tick) { u.concealed = true; continue; }
      if (this.signalRevealed && u.faction === FACTIONS.CHU) continue;
      const near = (x, y, radius) => Math.hypot(x - u.x, y - u.y) <= radius;
      const lit =
        (this.getFactionStratagems(u.faction)?.nightRaidTimer > 0) ||
        this.activeFires.some((f) => near(f.col + 0.5, f.row + 0.5, f.lightRadius)) ||
        (u.faction === FACTIONS.HAN && this.watchtowers.some((tw) => tw.alive && near(tw.col + 0.5, tw.row + 0.5, tw.revealRadius || 4.0))) ||
        u.spottedUntilTick >= this.tick;
      if (lit) {
        if (this.getFactionStratagems(u.faction)?.nightRaidTimer > 0) u.concealed = true;
        continue;
      }

      const forest = this.getTerrainAt(u.x, u.y) === TERRAIN.FOREST;
      if (!forest && !this.nightMist) continue;
      const sight = forest ? FOREST_SIGHT : this.nightMist.sightRadius || 3.5;
      let spotted = false;
      this._forEachNearbyUnit(u.x, u.y, sight + 0.2, (o) => {
        if (!spotted && living(o) && o.faction !== u.faction && near(o.x, o.y, sight)) {
          spotted = true;
        }
      });
      u.concealed = !spotted;
    }
  }

  resolveAttack(attacker, target) {
    if (target.kind === 'WATCHTOWER') {
      const tw = target.tower;
      if (!tw.alive) return;
      const stats = UNIT_STATS[attacker.type];
      tw.hp = Math.max(0, tw.hp - stats.atk * (stats.isRanged ? 1.0 : 1.8));
      this._strikeEvent(attacker, tw.col + 0.5, tw.row + 0.5);
      if (tw.hp <= 0) {
        tw.alive = false;
        this.tally.towersDestroyed++;
        this.emitCallout('callout.tower_down', tw.col + 0.5, tw.row + 0.2, '#e2a354');
      }
      return;
    }
    if (target.kind === 'SLUICE') {
      const sl = this.sluice;
      if (!sl || sl.released) return;
      const stats = UNIT_STATS[attacker.type];
      sl.hp = Math.max(0, sl.hp - stats.atk * (stats.isRanged ? 0.8 : 1.5));
      this._strikeEvent(attacker, target.x, target.y);
      if (sl.hp <= 0) this._releaseFlood();
      return;
    }

    const victim = target.kind === 'UNIT' ? target.unit : null;
    const wasAlive = victim?.alive;
    super.resolveAttack(attacker, target);
    if (attacker.faction === FACTIONS.HAN) attacker.spottedUntilTick = this.tick + SPOTTED_TICKS;
    if (wasAlive && !victim.alive && victim.type === UNIT_TYPES.ARCHER && attacker.reinforcement) this.tally.archersLostToRelief++;
  }

  _strikeEvent(attacker, x, y) {
    this._updateFacing(attacker, Math.atan2(y - attacker.y, x - attacker.x), { attack: true });
    if (UNIT_STATS[attacker.type].isRanged) {
      this.emitEvent('arrow', { fromX: attacker.x, fromY: attacker.y, toX: x, toY: y, faction: attacker.faction });
    }
  }

  selectTarget(u) {
    // Marching orders are obeyed as given. A standing attacker still shoots a tower or sluice in reach
    const marching = u.playerOrder?.kind === 'MOVE' || u.playerOrder?.kind === 'FALL_BACK';
    const ordered = u.faction === FACTIONS.CHU && (u.playerOrder || u.tacticalOrder);
    if (this.watchMode || u.holdFire || marching || ordered) return super.selectTarget(u);
    return u.faction === FACTIONS.HAN ? this._selectAttackerTarget(u) : this._selectDefenderTarget(u);
  }

  _selectAttackerTarget(u) {
    const reach = super.getUnitEffectiveRange(u);
    const tower = this.watchtowers.find((tw) => tw.alive && Math.hypot(tw.col + 0.5 - u.x, tw.row + 0.5 - u.y) <= reach + 1.2);
    if (tower && (u.type === UNIT_TYPES.ARCHER || u.type === UNIT_TYPES.CAVALRY)) {
      const x = tower.col + 0.5;
      const y = tower.row + 0.5;
      return { kind: 'WATCHTOWER', tower, x, y, dist: Math.hypot(x - u.x, y - u.y) };
    }
    const sl = this.sluice;
    if (sl && sl.mode === 'BREAKABLE_SLUICE' && !sl.released && u.type !== UNIT_TYPES.SIEGE_RAM) {
      const x = sl.sluicePos.col + 0.5;
      const y = sl.sluicePos.row + 0.5;
      const dist = Math.hypot(x - u.x, y - u.y);
      if (dist <= 4.5) return { kind: 'SLUICE', x, y, dist };
    }
    return super.selectTarget(u);
  }

  _moveOrder(u, x, y) {
    return { kind: 'REPOSITION', x, y, dist: Math.hypot(x - u.x, y - u.y) };
  }

  _unitTarget(u, e) {
    return { kind: 'UNIT', unit: e, x: e.x, y: e.y, dist: Math.hypot(e.x - u.x, e.y - u.y) };
  }

  // Han squads standing in the camp: anywhere behind the walls, or close to the flag or hold point on open ground
  _campIntruders(seen) {
    if (this._campTick === this.tick) return this._campList;
    this._campTick = this.tick;
    const walled = this.stage.gates.length > 0;
    const radius = this._campList?.length ? CAMP_CLEAR_RADIUS : CAMP_ALARM_RADIUS;
    const spots = [this.stage.flagPos, this.objective.holdPoint].filter(Boolean);
    this._campList = seen.filter((e) => !e.routed && (walled
      ? e.x >= this._outerWallCol + 1
      : spots.some((p) => Math.hypot(e.x - p.col - 0.5, e.y - p.row - 0.5) <= radius)));
    return this._campList;
  }

  _assignDefenders(seen) {
    if (this._defenseTick !== undefined && this.tick - this._defenseTick < DEFENSE_TICKS) return;
    this._defenseTick = this.tick;
    const previous = this._defenseOrders || new Map();
    this._defenseOrders = new Map();
    const intruders = this._campIntruders(seen);
    if (!intruders.length) return;
    const strength = (u) => UNIT_STATS[u.type].atk * (u.hp / u.maxHp);
    let need = intruders.reduce((sum, e) => sum + strength(e), 0) * DEFENSE_RATIO;
    const load = new Map();
    const free = [];
    for (const u of this._activeChu) {
      if (!u.alive || u.routed || u.playerOrder || u.tacticalOrder || u.holdFire || UNIT_STATS[u.type].isArtillery || (u.aiRole === 'GARRISON_ARCHER' && u._isOnWall)) continue;
      let nearest = Infinity;
      for (const e of intruders) nearest = Math.min(nearest, Math.hypot(e.x - u.x, e.y - u.y));
      if (u.isCommander && nearest > 4.5) continue;
      // Squads already answering the raid are picked first so the same ones stay on it
      free.push({ u, nearest, rank: previous.has(u.id) ? nearest - 100 : nearest });
    }
    free.sort((a, b) => a.rank - b.rank || a.u.id - b.u.id);
    for (const { u, nearest } of free) {
      if (need <= 0 && nearest > 3) continue;
      const comp = UNIT_STATS[u.type].isFoot ? this._compChu : this._compChuMounted;
      const own = comp[u._cellIdx];
      const ranged = UNIT_STATS[u.type].isRanged;
      let best = null;
      let bestCost = Infinity;
      for (const e of intruders) {
        if (!ranged && (own === -1 || comp[e._cellIdx] !== own)) continue;
        const cost = Math.hypot(e.x - u.x, e.y - u.y) + CROWDING_COST * (load.get(e.id) || 0);
        if (cost < bestCost) {
          bestCost = cost;
          best = e;
        }
      }
      if (!best) continue;
      load.set(best.id, (load.get(best.id) || 0) + 1);
      this._defenseOrders.set(u.id, best);
      need -= strength(u);
    }
  }

  // A defender sent against a raid drops its post, ambush or waiting order until the raid is over
  _raidTarget(u, seen) {
    this._assignDefenders(seen);
    const foe = this._defenseOrders.get(u.id);
    if (!foe || !foe.alive || foe.routed || foe.concealed) return null;
    u.sallyTriggered = u.reserveTriggered = u.ambushSprung = true;
    u._sortieState = 'IDLE';
    u.withdrawal = null;
    return this._unitTarget(u, foe);
  }

  // Assign local relief separately from the existing camp alarm. Keep at least one
  // guard assigned to each gate, and no more than half the eligible force on relief.
  _assignLocalRelief() {
    if (this._reliefTick != null && this.tick - this._reliefTick < 12) return;
    this._reliefTick = this.tick;
    const previous = this._localRelief || new Map();
    this._localRelief = new Map();
    const guards = this._activeChu.filter(u => living(u) && u.aiRole === 'GATE_GUARD');
    const posts = new Map();
    const post = u => {
      let nearest = null, d = Infinity;
      for (const gate of this.stage.gates) {
        const gd = Math.hypot(u.homeX - gate.col - .5, u.homeY - gate.row - .5);
        if (gd < d) { d = gd; nearest = gate; }
      }
      return nearest || 'field';
    };
    for (const u of guards) posts.set(post(u), (posts.get(post(u)) || 0) + 1);
    const eligible = this._activeChu.filter(u => living(u) && !u.playerOrder && !u.tacticalOrder && !u.holdFire &&
      !u.concealed && !u.withdrawal && !u.isCommander && !UNIT_STATS[u.type].isEngine &&
      ['GATE_GUARD', 'RESERVE', 'SALLY_VANGUARD'].includes(u.aiRole) && (!u._sortieState || u._sortieState === 'IDLE') &&
      !this._defenseOrders?.has(u.id));
    const load = new Map();
    let budget = Math.ceil(eligible.length / 2);
    eligible.sort((a, b) => Number(previous.has(b.id)) - Number(previous.has(a.id)));
    for (const u of eligible) {
      if (!budget) break;
      if (u.aiRole === 'GATE_GUARD' && (posts.get(post(u)) || 0) <= 1) continue;
      const cap = Math.min(6.5, Math.max(4.5, (u.maxChase || 0) + 2.5));
      const allowed = e => Math.hypot(e.x - u.homeX, e.y - u.homeY) <= cap && (load.get(e.id) || 0) < 2;
      const foe = reliefTarget(this, u, allowed, previous.get(u.id)?.foe);
      if (!foe) continue;
      this._localRelief.set(u.id, { foe, cap });
      load.set(foe.id, (load.get(foe.id) || 0) + 1);
      if (u.aiRole === 'GATE_GUARD') posts.set(post(u), posts.get(post(u)) - 1);
      budget--;
    }
  }

  _localReliefTarget(u) {
    this._assignLocalRelief();
    const order = this._localRelief.get(u.id);
    if (!order || !canEngage(this, u, order.foe) || u.withdrawal || u.concealed ||
      Math.hypot(order.foe.x - u.homeX, order.foe.y - u.homeY) > order.cap) return null;
    return unitTarget(u, order.foe);
  }

  _selectDefenderTarget(u) {
    const decoy = this.stratagems.activeDecoy;
    if (decoy && Math.hypot(decoy.x - u.x, decoy.y - u.y) <= decoy.radius) {
      return { kind: 'DECOY', x: decoy.x, y: decoy.y, dist: Math.hypot(decoy.x - u.x, decoy.y - u.y) };
    }

    this._ensureBuckets();
    const seen = this._seenHan || this._activeHan.filter((e) => !e.concealed);
    const nearUnit = (e, radius) => Math.hypot(e.x - u.x, e.y - u.y) <= radius;

    const raid = this._raidTarget(u, seen);
    if (raid) return raid;

    // Later commanders contest distant fords while early garrisons keep their simpler defense.
    const point = this.objective.holdPoint;
    if (this.stage.campaign.order >= 16 && point && point.x < this.wallCol - 4 && this.elapsed >= 10 && !UNIT_STATS[u.type].isRanged && !UNIT_STATS[u.type].isEngine && !u.isCommander) {
      const threat = seen.find((enemy) => nearUnit(enemy, 1.8));
      if (threat) return this._unitTarget(u, threat);
      if (Math.hypot(u.x - point.x, u.y - point.y) > point.radius * .6) return this._moveOrder(u, point.x, point.y);
      u.homeX = point.x; u.homeY = point.y; u.maxChase = 4.5;
    }

    // Long Ju marches the vanguard into the riverbed during the opening seconds.
    if (
      this.aiProfile.commanderStyle === 'LONG_JU_VANGUARD_CROSSING' &&
      !this.sluice?.released &&
      this.elapsed < 16 &&
      (u.aiRole === 'SALLY_VANGUARD' || u.aiRole === 'GATE_GUARD') &&
      !seen.some((e) => nearUnit(e, 1.8))
    ) {
      const laneCols = (this.sluice?.laneTiles?.map((lt) => lt.col) || [10, 11]).filter((col) => col >= 9 && col <= 11);
      const cols = laneCols.length ? laneCols : [10, 11];
      const targetX = (Math.min(...cols) + Math.max(...cols)) / 2 + 0.5;
      if (u.x > targetX + 1.0) {
        return this._moveOrder(u, targetX, Math.max(2.0, Math.min(GRID_ROWS - 3.0, u.homeY)));
      }
    }

    const fx = this.stage.flagPos.col + 0.5;
    const fy = this.stage.flagPos.row + 0.5;
    let flagThreat = this._cachedFlagThreat;
    if (this._defenderCacheTick !== this.tick) {
      this._defenderCacheTick = this.tick;
      flagThreat = seen.find((e) => Math.hypot(e.x - fx, e.y - fy) <= 2.6) || null;
      this._cachedFlagThreat = flagThreat;
      this._cachedBreached = this.stage.gates.some((g) => g.breached);
      this._cachedGateWeak =
        this._cachedBreached || this.stage.gates.some((g) => g.hp < g.maxHp * (this.aiProfile.reserveGateHpPct || 0.6));
      this._cachedRamNear = seen.some((e) => e.type === UNIT_TYPES.SIEGE_RAM && e.x >= this.wallCol - 4.5);
    }
    if (flagThreat && u.aiRole !== 'GARRISON_ARCHER' && Math.hypot(u.x - fx, u.y - fy) <= 6.0) {
      return this._unitTarget(u, flagThreat);
    }

    const breached = this._cachedBreached;
    const gateWeak = this._cachedGateWeak;

    if (u.aiRole === 'AMBUSH_RESERVE' && !u.ambushSprung) {
      const hold = this.aiProfile.ambushHoldDist || 3.5;
      const baited = seen.some((e) => nearUnit(e, hold) || e.x > u.x - 0.5);
      if (!baited && !gateWeak && this.elapsed < 22 && u.concealed) return null;
      u.ambushSprung = true;
      u.ambushBurstTimer = 3.0;
      if (u.concealed && !this.ambushRevealed) {
        this.ambushRevealed = true;
        this.emitCallout('callout.ambush_sprung', u.x, u.y - 0.35, PALETTE.chuAccent);
      }
    }

    const localRelief = this._localReliefTarget(u);
    if (localRelief) { u._wasRelieving = true; return localRelief; }
    if (u._wasRelieving && ((u.aiRole === 'RESERVE' && !u.reserveTriggered) || (u.aiRole === 'SALLY_VANGUARD' && !u.sallyTriggered))) {
      if (Math.hypot(u.x - u.homeX, u.y - u.homeY) > .55) return this._moveOrder(u, u.homeX, u.homeY);
      u._wasRelieving = false;
    }

    if (u.aiRole === 'RESERVE' && !u.reserveTriggered) {
      // Bombardment with no melee escort near the walls draws the reserve out.
      const shelled =
        this.elapsed >= 16 &&
        seen.some((e) => UNIT_STATS[e.type].isRanged) &&
        !this.units.some((e) => e.faction === FACTIONS.HAN && living(e) && !UNIT_STATS[e.type].isRanged && e.x >= this.wallCol - 3.5);
        if (!gateWeak && !flagThreat && !shelled && this.commandPlan !== 'RESERVE' && this.elapsed < 26) return null;
      u.reserveTriggered = true;
      if (this.stage.gates.length > 0) {
        const weakest = this.stage.gates.slice().sort((a, b) => a.hp - b.hp)[0];
        u.homeX = weakest.col + 0.8;
        u.homeY = weakest.row + 0.5;
      }
    }

    if (u.aiRole === 'SALLY_VANGUARD' && !u.sallyTriggered) {
      const ramNear = this._cachedRamNear;
      if (this.elapsed < (this.aiProfile.sallyDelaySec || 12) && !ramNear && !gateWeak) return null;
      const intactGates = this.getActiveGates();
      if (intactGates.length > 0 && !this._cachedBreached) {
        const nearestGate = intactGates.slice().sort((a, b) => Math.hypot(a.col + 0.5 - u.x, a.row + 0.5 - u.y) - Math.hypot(b.col + 0.5 - u.x, b.row + 0.5 - u.y))[0];
        const style = this.aiProfile.commanderStyle || '';
        const temper = style === 'CHEN_YU_SALLY' || style === 'WEI_BAO_FLANK_RELIEF' ? 'AGGRESSIVE' : style === 'ZANG_TU_CITADEL' ? 'CAUTIOUS' : 'BALANCED';
        if (!shouldOpenGate(this, nearestGate, { temper, candidateUnits: [u] }).open) return null;
      }
      u.sallyTriggered = true;
    }

    if (u.aiRole === 'FEINT_BAIT') {
      if (u.feintState === 'HOLD') {
        const feint = evaluateFeignedRetreat(this, FACTIONS.CHU, { candidateId: u.id });
        if (feint.ok && (u.hp < u.maxHp * 0.78 || seen.some((e) => nearUnit(e, 3.2)))) {
          u.feintTimer += this.fixedDt;
          if (u.feintTimer >= 2.0 || u.hp < u.maxHp * 0.8) {
            u.feintState = 'WITHDRAW';
            u.feintTimer = 6.0;
            u.homeX = Math.min(GRID_COLS - 2, this.wallCol + 1.5);
            if (this.stage.gates.length > 0) u.homeY = this.stage.gates[0].row + 0.5;
            u.withdrawal = { kind: 'FEIGNED_RETREAT', x: u.homeX, y: u.homeY };
            this.emitCallout('callout.feint_retreat', u.x, u.y - 0.35, PALETTE.chuAccent);
            this.emitEvent('banner', { key: 'banner.withdraw_feint', faction: FACTIONS.CHU, kind: 'FEIGNED_RETREAT' });
          }
        } else {
          u.feintTimer = 0;
        }
      } else if (u.feintState === 'WITHDRAW') {
        u.feintTimer -= this.fixedDt;
        if (u.feintTimer > 0 && Math.hypot(u.homeX - u.x, u.homeY - u.y) > 0.8) {
          u.withdrawal = { kind: 'FEIGNED_RETREAT', x: u.homeX, y: u.homeY };
          return this._moveOrder(u, u.homeX, u.homeY);
        }
        u.feintState = 'FIGHT';
        u.withdrawal = null;
        u.maxChase = 5.0;
      }
    }

    if (u._sortieState === 'ATTACKING') {
      const targetUnit = this._activeHan.find((e) => e.id === u._sortieTargetId && living(e) && !e.concealed);
      let closeEscorts = 0;
      for (let i = 0; i < seen.length; i++) {
        const e = seen[i];
        if (!UNIT_STATS[e.type]?.isRanged && Math.hypot(e.x - u.x, e.y - u.y) <= 2.6) closeEscorts++;
      }
      const timedOut = this.tick >= u._sortieUntilTick;
      const hurtOrSwarmed = u.hp < u.maxHp * 0.65 || (closeEscorts >= 2 && this.tick >= u._sortieUntilTick - 120);
      if (!targetUnit || timedOut || hurtOrSwarmed) {
        const g = u._sortieGate || this.stage.gates[0];
        if (g) {
          // Recall the entire sortie group together so raiders return as one unit
          const groupMembers = u._sortieGroupId
            ? this._activeChu.filter((m) => m.alive && !m.routed && m._sortieGroupId === u._sortieGroupId && m._sortieState === 'ATTACKING')
            : [u];
          for (let gi = 0; gi < groupMembers.length; gi++) {
            const m = groupMembers[gi];
            const offsetY = (gi - (groupMembers.length - 1) * 0.5) * 0.85;
            m._sortieState = 'RETREATING';
            m._retreatTarget = {
              x: Math.min(GRID_COLS - 1.5, g.col + 1.4),
              y: Math.max(0.8, Math.min(GRID_ROWS - 0.8, g.row + 0.5 + offsetY)),
            };
            m.withdrawal = { kind: 'SORTIE_RETURN', x: m._retreatTarget.x, y: m._retreatTarget.y };
          }
          if (this.tick - this._sortieRetreatBannerTick >= 150) {
            this._sortieRetreatBannerTick = this.tick;
            this.emitEvent('banner', { key: 'banner.withdraw_sortie', faction: FACTIONS.CHU, kind: 'SORTIE_RETURN' });
          }
          return this._moveOrder(u, u._retreatTarget.x, u._retreatTarget.y);
        }
        u._sortieState = 'IDLE';
        u.withdrawal = null;
      } else {
        return this._unitTarget(u, targetUnit);
      }
    } else if (u._sortieState === 'RETREATING') {
      const rt = u._retreatTarget || { x: u.homeX, y: u.homeY };
      const safeCol = (u._sortieGate?.col ?? this._outerWallCol) + 0.75;
      if (u.x >= safeCol || this.tick >= u._sortieUntilTick + 150) {
        u._sortieState = 'IDLE';
        u._sortieCooldownTick = this.tick + 240;
        u.withdrawal = null;
      } else {
        u.withdrawal = { kind: 'SORTIE_RETURN', x: rt.x, y: rt.y };
        return this._moveOrder(u, rt.x, rt.y);
      }
    }

    const isRanged = UNIT_STATS[u.type].isRanged;
    const uIdx = u._cellIdx;
    const style = this.aiProfile.commanderStyle || '';
    const counterWeight = style === 'ZANG_TU_CITADEL' ? 7.0 : 5.2;
    const reach = this.getUnitEffectiveRange(u);
    const reliefPress = this.objective?.type === 'SURVIVE_RELIEF' && this.elapsed >= 4;
    const gateGuardCap = u._nudgeUntilTick > this.tick
      ? 24
      : u.isCommander
        ? (this.phase === BATTLE_PHASES.KEEP_STORM ? 4.5 : 1.8)
        : reliefPress
          ? 24
          : breached || gateWeak
            ? Math.max(u.maxChase, 4.2)
            : Math.max(u.maxChase, 2.8);
    const best = chooseTarget(this, u, {
      key: 'defender:' + u.aiRole + ':' + gateGuardCap,
      eligible: (e, d) => {
        if (u.aiRole === 'GARRISON_ARCHER' && d > reach + .5) return false;
        if (u.aiRole === 'GATE_GUARD' && Math.hypot(e.x - u.homeX, e.y - u.homeY) > gateGuardCap + .6) return false;
        return true;
      },
      bonus: (e) => {
        let score = 0;
        if (u.aiRole === 'GARRISON_ARCHER') {
          if (e.type === UNIT_TYPES.SIEGE_RAM || e.type === UNIT_TYPES.SIEGE_TOWER) score += 4.2;
          if (e.type === UNIT_TYPES.TREBUCHET || e.type === UNIT_TYPES.GREAT_CROSSBOW) score += counterWeight;
          if (this.getTerrainAt(e.x, e.y) === TERRAIN.FORD) score += 2.5;
        }
        if (isRanged && UNIT_STATS[e.type].isArtillery) score += counterWeight * .7;
        if (u.aiRole === 'SALLY_VANGUARD' && e.type === UNIT_TYPES.SIEGE_RAM) score += 4.5;
        if (UNIT_STATS[u.type].isMounted && (e.type === UNIT_TYPES.ARCHER || e.type === UNIT_TYPES.SIEGE_RAM || UNIT_STATS[e.type].isArtillery)) score += 3.5;
        return score;
      }
    });
    if (best && isRanged && UNIT_STATS[best.unit.type].isArtillery && this.tick - this._counterBatteryCalloutTick >= 300) {
      this._counterBatteryCalloutTick = this.tick;
      this.emitCallout('callout.counter_battery', u.x, u.y - .35, PALETTE.chuAccent);
    }

    // Shift idle or underengaged parapet archers along walls toward ladders, towers, or climbers
    if (u.aiRole === 'GARRISON_ARCHER' && u._isOnWall && this._parapetThreats.length > 0 && (!best || best.dist > reach)) {
      let nearestThreat = null;
      let nearestDist = 8.0;
      for (const th of this._parapetThreats) {
        if (this._compWall[uIdx] !== -1 && this._compWall[th.row * GRID_COLS + th.col] !== this._compWall[uIdx]) continue;
        const td = Math.hypot(th.x - u.x, th.y - u.y);
        if (td > 1.2 && td < nearestDist) {
          nearestDist = td;
          nearestThreat = th;
        }
      }
      if (nearestThreat) {
        return this._moveOrder(u, nearestThreat.col + 0.5, nearestThreat.row + 0.5);
      }
    }

    if (!best && (u.aiRole !== 'GARRISON_ARCHER' || this._keepFallbackTriggered) && Math.hypot(u.homeX - u.x, u.homeY - u.y) > 0.55) {
      return this._moveOrder(u, u.homeX, u.homeY);
    }
    if (u.withdrawal?.kind === 'KEEP_FALLBACK' && Math.hypot(u.homeX - u.x, u.homeY - u.y) <= 0.85) {
      u.withdrawal = null;
    }
    return best;
  }

  _updateCommandAI() {
    const style = this.aiProfile.commanderStyle || '';
    const dt = this.fixedDt;

    // 1. Temporary barricade erection at newly breached outer gates when clear of Han troops
    for (const g of this.stage.gates) {
      if (!g.breached || g._barricaded || g._barricadeAttempted) continue;
      const tileBucket = this._bucketGrid[g.row * GRID_COLS + g.col];
      if (tileBucket.some((u) => u.alive && !u.routed && u.faction === FACTIONS.HAN)) continue;
      let builder = null;
      for (const u of this._activeChu) {
        if (u.routed || !UNIT_STATS[u.type]?.isFoot || UNIT_STATS[u.type]?.isRanged) continue;
        if (Math.hypot(u.x - (g.col + 0.5), u.y - (g.row + 0.5)) <= 2.35 && u.x >= g.col - 0.1) {
          builder = u;
          break;
        }
      }
      if (!builder) continue;
      g._barricadeProgress = (g._barricadeProgress || 0) + dt * 0.5;
      if (g._barricadeProgress >= 1.0) {
        g.breached = false;
        g.hp = Math.round(g.maxHp * 0.35);
        g._barricaded = true;
        g._barricadeAttempted = true;
        this._connectivityKey = '';
        this._intactGatesTick = -1;
        this.emitCallout('callout.barricade_up', g.col + 0.5, g.row + 0.2, PALETTE.chuAccent);
      }
    }

    if (this.tick - this._commandEvalTick < 5) return;
    this._commandEvalTick = this.tick;

    const seen = this._seenHan || this._activeHan.filter((e) => !e.concealed);
    this._exposedRanged = [];
    for (const e of seen) {
      const st = UNIT_STATS[e.type];
      if (!st?.isRanged && e.type !== UNIT_TYPES.TREBUCHET && e.type !== UNIT_TYPES.GREAT_CROSSBOW) continue;
      let meleeEscorts = 0;
      for (const ally of this._activeHan) {
        if (ally.routed || UNIT_STATS[ally.type]?.isRanged) continue;
        if (Math.hypot(ally.x - e.x, ally.y - e.y) <= 3.1) {
          meleeEscorts++;
          if (meleeEscorts >= 2) break;
        }
      }
      if (meleeEscorts <= 1) this._exposedRanged.push(e);
    }

    if (this._planTick === undefined || this.tick - this._planTick >= 180) {
      this._planTick = this.tick;
      this.commandDecision = chooseDefenderPlan(style, {
        exposed: Math.min(3, this._exposedRanged.length),
        pressure: seen.filter((u) => u.x >= this._outerWallCol - 2).length,
        breached: this.stage.gates.some((g) => g.breached),
        flagThreat: seen.some((u) => Math.hypot(u.x - this.stage.flagPos.col - 0.5, u.y - this.stage.flagPos.row - 0.5) <= 4),
        reserves: this._activeChu.filter((u) => u.aiRole === 'RESERVE' && !u.reserveTriggered).length,
        flankGates: this.getActiveGates().length,
      });
      if (this.commandPlan !== this.commandDecision.plan) {
        this.commandPlan = this.commandDecision.plan;
        this.emitEvent('banner', { key: `commander.plan.${this.commandPlan}`, faction: FACTIONS.CHU, kind: 'PLAN' });
      }
    }

    this._parapetThreats = [];
    for (const l of this.ladders) {
      if (l.active) this._parapetThreats.push({ col: l.col, row: l.row, x: l.col + 0.5, y: l.row + 0.5, kind: 'LADDER' });
    }
    for (const h of seen) {
      if (this.isOnWall(h)) {
        const hc = Math.max(0, Math.min(GRID_COLS - 1, Math.floor(h.x)));
        const hr = Math.max(0, Math.min(GRID_ROWS - 1, Math.floor(h.y)));
        this._parapetThreats.push({ col: hc, row: hr, x: h.x, y: h.y, kind: 'CLIMBER' });
      }
    }

    // 2. Detect newly collapsed outer walls and dispatch reserves to plug breaches
    const lostWalls = this._initialWallCount - this.walls.size;
    if (lostWalls > this._collapsedBreaches.length) {
      for (let r = 0; r < GRID_ROWS; r++) {
        for (let c = Math.max(1, this._outerWallCol - 1); c < GRID_COLS - 2; c++) {
          if (this.stage.grid[r][c] !== TERRAIN.RUBBLE) continue;
          if (this._collapsedBreaches.some((b) => b.col === c && b.row === r)) continue;
          this._collapsedBreaches.push({ col: c, row: r });
          const plugger = this._activeChu.find(
            (u) => !u.routed && !u._plugAssigned && (u.aiRole === 'RESERVE' || u.aiRole === 'GATE_GUARD') && UNIT_STATS[u.type]?.isFoot
          );
          if (plugger) {
            plugger._plugAssigned = true;
            plugger.reserveTriggered = true;
            plugger.homeX = Math.min(GRID_COLS - 2, c + 0.8);
            plugger.homeY = r + 0.5;
            this.emitCallout('callout.plug_breach', plugger.x, plugger.y - 0.35, PALETTE.chuAccent);
          }
        }
      }
    }

    // 3. Fallback from outer wall to inner keep when outer perimeter crumbles
    const outerGatesBreached = this.stage.gates.filter((g) => g.col <= this._outerWallCol + 2 && g.breached).length;
    if (
      this._keepWallCol > this._outerWallCol + 3 &&
      !this._keepFallbackTriggered &&
      style !== 'XIANG_YU_LAST_STAND' &&
      (outerGatesBreached >= 2 || lostWalls >= 2)
    ) {
      this._keepFallbackTriggered = true;
      const keepWallTiles = [];
      for (const w of this.walls.values()) {
        if (w.col >= this._keepWallCol) keepWallTiles.push(w);
      }
      const keepGate = this.stage.gates.find((g) => g.col >= this._keepWallCol && !g.breached);
      let wi = 0;
      for (const u of this._activeChu) {
        if (u.routed || u._sortieState !== 'IDLE') continue;
        if (u.aiRole === 'GARRISON_ARCHER' && keepWallTiles.length > 0 && u.x < this._keepWallCol) {
          const kw = keepWallTiles[wi++ % keepWallTiles.length];
          u.homeX = kw.col + 0.5;
          u.homeY = kw.row + 0.5;
          u.withdrawal = { kind: 'KEEP_FALLBACK', x: u.homeX, y: u.homeY };
        } else if (UNIT_STATS[u.type]?.isFoot && u.x < this._keepWallCol) {
          u.homeX = keepGate ? keepGate.col + 1.0 : Math.min(GRID_COLS - 2, this._keepWallCol + 1.2);
          u.homeY = keepGate ? keepGate.row + 0.5 : this.stage.flagPos.row + 0.5;
          u.withdrawal = { kind: 'KEEP_FALLBACK', x: u.homeX, y: u.homeY };
        }
      }
      this.emitCallout('callout.fall_back_keep', this._keepWallCol + 0.5, this.stage.flagPos.row + 0.3, PALETTE.chuAccent);
      this.emitEvent('banner', { key: 'banner.withdraw_keep', faction: FACTIONS.CHU, kind: 'KEEP_FALLBACK' });
    }

    // 4. Open-gate & flank sorties against exposed Han artillery or unguarded archers
    const sortieTriggerTick = style === 'CHEN_YU_SALLY' || style === 'WEI_BAO_FLANK_RELIEF' ? 120 : 210;
    const intactGates = this.getActiveGates();
    if (
      this._exposedRanged.length > 0 &&
      (this.commandPlan === 'SALLY' || this.commandPlan === 'FLANK') &&
      intactGates.length > 0 &&
      this.tick >= sortieTriggerTick &&
      this.tick >= this._sortieCooldownGlobalTick
    ) {
      const candidates = this._activeChu.filter(
        (u) =>
          !u.routed &&
          u._sortieState === 'IDLE' &&
          this.tick >= (u._sortieCooldownTick || 0) &&
          u.aiRole !== 'GARRISON_ARCHER' &&
          u.x >= this._outerWallCol &&
          (UNIT_STATS[u.type]?.isMounted || style === 'CHEN_YU_SALLY')
      );
      if (candidates.length > 0) {
        const raidSize = style === 'CHEN_YU_SALLY' || style === 'WEI_BAO_FLANK_RELIEF' ? Math.min(4, candidates.length) : Math.min(2, candidates.length);
        const flankMode = this.commandPlan === 'FLANK';
        const target = this._exposedRanged[0];
        const sortedGates = intactGates.slice().sort((a, b) => {
          if (flankMode) {
            const ea = Math.abs(a.row - (GRID_ROWS - 1) / 2);
            const eb = Math.abs(b.row - (GRID_ROWS - 1) / 2);
            return eb - ea;
          }
          return Math.hypot(a.col + 0.5 - target.x, a.row + 0.5 - target.y) - Math.hypot(b.col + 0.5 - target.x, b.row + 0.5 - target.y);
        });
        const gate = sortedGates[0];
        const gateTemper = style === 'CHEN_YU_SALLY' || style === 'WEI_BAO_FLANK_RELIEF' ? 'AGGRESSIVE' : style === 'ZANG_TU_CITADEL' ? 'CAUTIOUS' : 'BALANCED';
        if (!shouldOpenGate(this, gate, { temper: gateTemper, candidateUnits: candidates.slice(0, raidSize) }).open) return;
        let isMountedSortie = false;
        const sortieGroupId = (this._nextSortieGroupId = (this._nextSortieGroupId || 0) + 1);
        for (let i = 0; i < raidSize; i++) {
          const s = candidates[i];
          const tgt = this._exposedRanged[i % this._exposedRanged.length];
          s._sortieState = 'ATTACKING';
          s._sortieGroupId = sortieGroupId;
          s._sortieTargetId = tgt.id;
          s._sortieGate = gate;
          s._sortieUntilTick = this.tick + 210;
          s.sallyTriggered = true;
          s.reserveTriggered = true;
          if (UNIT_STATS[s.type]?.isMounted) isMountedSortie = true;
        }
        this._sortieCooldownGlobalTick = this.tick + 270;
        this.emitCallout(isMountedSortie && flankMode ? 'callout.flank_sortie' : 'callout.defender_sortie', gate.col + 0.5, gate.row + 0.2, PALETTE.chuAccent);
      }
    }
  }

  stepTick() {
    if (this.finished) return;
    this._rebuildSpatialBuckets();
    this._seenHan = this._activeHan.filter((e) => !e.concealed && (!this.watchMode || this.ambushSystem.canSee(FACTIONS.CHU, e)));
    if (!this.watchMode) this._updateCommandAI();
    this._stepReserveWaves();
    this._stepReinforcements();
    this._stepFlood();
    this._stepFires();
    this._stepCaltrops();
    if (!this.watchMode) this._stepLastStand();
    super.stepTick();
  }

  // Seconds left before a timed relief column arrives, or null when none is pending.
  reliefCountdown(m) {
    if (m.type !== 'REINFORCEMENTS' || this.spawnedReinforcements.has(m)) return null;
    return Math.max(0, (m.tick - this.tick) / this.tickRate);
  }

  // Scripted relief now comes from the paid garrison reserve controller.
  _stepReinforcements() {}

  getLiveCounts() {
    const counts = super.getLiveCounts();
    for (const [faction, groups] of [['han', this.reserves?.han || []], ['chu', this.reserves?.chu || []]]) {
      counts[`${faction}Active`] += groups.filter((g) => !g.released && !g.cancelled).reduce((n, g) => n + g.units.length, 0);
    }
    return counts;
  }

  _ignite(col, row, remaining, spreadLeft, lightRadius) {
    this.activeFires.push({ col, row, remaining, spreadLeft, spreadTimer: 6.0, lightRadius });
  }

  _stepFires() {
    if (this.weather.active.some((event) => event.kind === 'RAIN')) { this.activeFires.length = 0; return; }
    const dt = this.fixedDt;
    this.mechanics.forEach((m, i) => {
      if (m.type !== 'FIRE_ZONE' || this.triggeredFires.has(i)) return;
      const lit =
        (m.trigger === 'TIMER' && this.tick >= (m.igniteTick || 0)) ||
        (m.trigger === 'GATE_BREACH' && this.stage.gates.some((g) => g.breached));
      if (!lit) return;
      this.triggeredFires.add(i);
      for (const tile of m.tiles) this._ignite(tile.col, tile.row, m.durationSec || 18, m.spreadSteps || 0, m.lightRadius || 1.2);
    });

    for (let i = this.activeFires.length - 1; i >= 0; i--) {
      const f = this.activeFires[i];
      f.remaining -= dt;
      if (f.spreadLeft > 0) {
        f.spreadTimer -= dt;
        if (f.spreadTimer <= 0) {
          f.spreadLeft = 0;
          for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const col = f.col + dc;
            const row = f.row + dr;
            if (this.stage.grid[row]?.[col] !== TERRAIN.FOREST) continue;
            if (this.activeFires.some((o) => o.col === col && o.row === row)) continue;
            this._ignite(col, row, 14, 0, 1.2);
            this.emitCallout('callout.fire_spread', col + 0.5, row + 0.2, PALETTE.chuAccent);
          }
        }
      }
      for (const u of this.units) {
        if (!living(u) || Math.floor(u.x) !== f.col || Math.floor(u.y) !== f.row) continue;
        u.hp = Math.max(0, u.hp - 7 * dt);
        this.applyMoraleDamage(u, 5 * dt, f.col + 0.5, f.row + 0.5, { isNeighbour: false, reason: 'losses' });
        if (u.hp <= 0) {
          u.alive = false;
          if (u.faction === FACTIONS.HAN) this.tally.fireDeaths++;
          this.emitEvent('death', { unit: u });
        }
      }
      if (f.remaining <= 0) this.activeFires.splice(i, 1);
    }
  }

  // Spikes wound and slow the cavalry of both sides until infantry standing on them clear the tile.
  _stepCaltrops() {
    const dt = this.fixedDt;
    for (const u of this.units) {
      u.caltropSlowTimer = Math.max(0, (u.caltropSlowTimer || 0) - dt);
      u.ambushBurstTimer = Math.max(0, (u.ambushBurstTimer || 0) - dt);
    }
    for (const spikes of this.caltrops) {
      if (spikes.cleared) continue;
      let clearing = false;
      for (const u of this.units) {
        if (!living(u) || Math.floor(u.x) !== spikes.col || Math.floor(u.y) !== spikes.row) continue;
        if (u.type === UNIT_TYPES.INFANTRY) clearing = true;
        else if (UNIT_STATS[u.type]?.isMounted && u.caltropSlowTimer <= 0) {
          u.hp = Math.max(0, u.hp - spikes.cfg.cavDamage);
          this.applyMoraleDamage(u, spikes.cfg.cavMoraleShock, spikes.col + 0.5, spikes.row + 0.5, { isNeighbour: false, reason: 'losses' });
          u.caltropSlowTimer = spikes.cfg.slowSec;
          u.caltropSlowMult = spikes.cfg.slowMult ?? 0.4;
          if (u.hp <= 0) u.alive = false;
          if (u.faction === FACTIONS.HAN) this.tally.cavalryCaltropHits++;
          this.emitCallout('callout.caltrops_hit', u.x, u.y - 0.35, PALETTE.moraleLow);
        }
      }
      if (!clearing) continue;
      spikes.clearProgress += dt;
      if (spikes.clearProgress >= spikes.cfg.clearTimeSec) {
        spikes.cleared = true;
        this.tally.caltropsCleared++;
        this.emitCallout('callout.caltrops_cleared', spikes.col + 0.5, spikes.row + 0.2, PALETTE.hanAccent);
      }
    }
  }

  _stepLastStand() {
    if (!this.aiProfile.lastStandThreshold || this.lastStand) return;
    const holding = this.units.filter((u) => u.faction === FACTIONS.CHU && living(u));
    if (holding.length === 0 || holding.length > this.garrisonCount * this.aiProfile.lastStandThreshold) return;
    this.lastStand = true;
    for (const u of holding) u.morale = Math.min(u.maxMorale, u.morale + 25);
    this.emitCallout('callout.last_stand', this.stage.flagPos.col + 0.5, this.stage.flagPos.row, PALETTE.chuAccent);
  }

  // Turns the marked lane into deep river, hurting whoever stands in it and washing them onto a bank.
  // A lane with floodSeconds runs dry again once the surge has passed.
  _releaseFlood() {
    const sl = this.sluice;
    if (!sl || sl.released) return;
    sl.released = true;
    sl.flooded = true;
    const lane = sl.laneTiles.filter((lt) => lt.row >= 0 && lt.row < GRID_ROWS && lt.col >= 0 && lt.col < GRID_COLS);
    sl.dryLane = lane.map((lt) => ({ col: lt.col, row: lt.row, terrain: this.stage.grid[lt.row][lt.col] }));
    if (sl.floodSeconds) sl.recedeTick = this.tick + Math.round(sl.floodSeconds * this.tickRate);
    for (const lt of lane) this.stage.grid[lt.row][lt.col] = TERRAIN.RIVER;
    this._connectivityKey = '';
    for (const u of this.units) {
      if (!u.alive || u.fled || !lane.some((lt) => Math.floor(u.x) === lt.col && Math.floor(u.y) === lt.row)) continue;
      if (!u.routed) {
        // The player opened the dam on purpose, so the surge hits Chu. Han squads in the channel are only washed back.
        const struck = sl.mode !== 'PLAYER_DAM' || u.faction === FACTIONS.CHU;
        if (struck) {
          u.hp = Math.max(0, u.hp - (sl.burstDamage || 32));
          this.applyMoraleDamage(u, sl.burstMoraleShock || 18, u.x, u.y, { isNeighbour: false, reason: 'losses' });
        }
        if (u.faction === FACTIONS.CHU) this.tally.floodChuHits++;
      }
      this._washAshore(u, sl.mode === 'PLAYER_DAM');
      if (u.hp <= 0) {
        u.alive = false;
        this.emitEvent('death', { unit: u });
        this._triggerGeneralFall(u);
      }
    }
    this.emitEvent('flood', { tiles: sl.laneTiles });
    this.emitCallout('callout.flood_released', sl.sluicePos.col + 0.5, sl.sluicePos.row + 0.4, PALETTE.hanAccent);
  }

  // The surge carries a squad onto dry ground. A player dam drives every caught squad onto the western bank,
  // which splits the Chu army. Other floods keep each squad on the nearest bank, its own side when two are equally near.
  _washAshore(u, splitWest = false) {
    const ownSide = u.faction === FACTIONS.HAN ? -1 : 1;
    const pick = (westOnly) => {
      let best = null;
      let bestScore = Infinity;
      for (let row = 0; row < GRID_ROWS; row++) {
        for (let col = 0; col < GRID_COLS; col++) {
          if (westOnly && col > 8) continue;
          const terrain = this.stage.grid[row][col];
          if (terrain === TERRAIN.WALL || terrain === TERRAIN.GATE || terrain === TERRAIN.STAIRS || !this.isTilePassable(col, row, u.type, u.faction)) continue;
          const dist = Math.hypot(col + 0.5 - u.x, row + 0.5 - u.y);
          const score = westOnly ? dist : dist - ownSide * (col + 0.5 - u.x) * 0.01;
          if (score < bestScore) {
            bestScore = score;
            best = { col, row };
          }
        }
      }
      return best;
    };
    const best = (splitWest && pick(true)) || pick(false);
    if (!best) return;
    u.x = best.col + 0.5;
    u.y = best.row + 0.5;
    u._cachedWp = null;
    u._detour = null;
  }

  _stepFlood() {
    const sl = this.sluice;
    if (!sl?.flooded || sl.recedeTick === undefined || this.tick < sl.recedeTick) return;
    sl.flooded = false;
    for (const lt of sl.dryLane) this.stage.grid[lt.row][lt.col] = lt.terrain;
    this._connectivityKey = '';
    this.emitEvent('floodReceded', { tiles: sl.laneTiles });
    this.emitCallout('callout.flood_receded', sl.sluicePos.col + 0.5, sl.sluicePos.row + 0.4, PALETTE.hanAccent);
  }

  // The fortress wins when the clock runs out unless a primary objective completed.
  _checkWinLoss() {
    if (this._checkObjectiveWinLoss()) return;
    const holding = (faction) => this.reserves.hasPending(faction) || this.units.some((u) => u.faction === faction && living(u) && !u.isSiegeTrain);
    if (!holding(FACTIONS.CHU)) this._finishBattle(FACTIONS.HAN, 'ROUT');
    else if (!holding(FACTIONS.HAN)) this._finishBattle(FACTIONS.CHU, 'DEFEAT');
    else if (this.tick >= this.maxTicks || this._isStalled()) this._finishBattle(FACTIONS.CHU, 'TIMEOUT');
  }
}
