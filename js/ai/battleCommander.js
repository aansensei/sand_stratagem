// Both watch commanders perceive through their own squads and issue the public player orders.
import { FACTIONS, UNIT_STATS, UNIT_TYPES, GRID_COLS, GRID_ROWS } from '../core/constants.js';
import { SeededRNG } from '../core/rng.js';
import { evaluateFeignedRetreat, shouldOpenGate } from './unitTactics.js';
import { COMMANDER_PLAYS, commanderInputs, exposedShooters, makeCommanderBrain, thinkCommander } from '../ml/commanderBrain.js';
import { COMMANDER_BRAINS } from '../ml/commanderWeights.js';

const active = (u) => u.alive && !u.routed && !u.fled && !u.isSiegeTrain;
const point = (x, y) => ({ kind: 'TILE', x, y });
const step = (target, stance = 'STEADY', trigger = 'IMMEDIATE', seconds = 0) => ({ target, stance, trigger: { kind: trigger, seconds } });
const center = (units) => units.length ? { x: units.reduce((n, u) => n + u.x, 0) / units.length, y: units.reduce((n, u) => n + u.y, 0) / units.length } : { x: 12, y: 7 };
const quantize = (v) => Math.round(v * 0.5) * 2;
const PLAN_LOCK_TICKS = 180;
// How often the network rereads the battle, and how much better a play must score to replace the current one
const NET_TICKS = 150;
const NET_MARGIN = 0.15;

export class BattleCommander {
  constructor(engine, faction, { temper = 'BALANCED' } = {}) {
    this.engine = engine; this.faction = faction; this.temper = temper;
    this.enemy = faction === FACTIONS.HAN ? FACTIONS.CHU : FACTIONS.HAN;
    this.rng = new SeededRNG(`${engine.rng.seedString}:${faction}:${temper}:commander`);
    this.flankRow = this.rng.next() < .5 ? 1.5 : GRID_ROWS - 1.5;
    this.signatures = new Map(); this.positions = new Map(); this.patrol = new Set(); this.history = [];
    this.lastActiveTick = 0; this.maxIdleTicks = 0; this.thought = { plan: 'SCOUT', reason: 'KNOW_TERRAIN' };
    this.planLockedUntil = 0;
    this.committedPlan = null;
    this.sortieState = { active: false, returning: false, untilTick: 0, returnPoint: null };
    this.brain = COMMANDER_BRAINS[temper] ? makeCommanderBrain(COMMANDER_BRAINS[temper]) : null;
    this.play = 'DEFAULT';
    this.holdStratagem = false;
    this.earlyReserve = false;
  }

  get bold() { return this.temper === 'AGGRESSIVE' || this.temper === 'SENSEI'; }

  observe() {
    this.own = this.engine.units.filter((u) => u.faction === this.faction && active(u));
    this.seen = this.engine.units.filter((u) => u.faction !== this.faction && active(u) && this.engine.ambushSystem.canSee(this.faction, u));
    // A completed diversion march returns control to the computer commander.
    for (const u of this.own) {
      if (u.manualOverride && u.playerOrder?.arrived && !u.ambushWaiting && !u.withdrawal) {
        this.engine.issueOrder([u.id], { kind: 'RESUME', faction: this.faction });
      }
    }
    let moving = false;
    for (const u of this.own) {
      const old = this.positions.get(u.id);
      if (!old || Math.hypot(u.x - old.x, u.y - old.y) > .04 || u.lastStrikeTick >= this.engine.tick - 30) moving = true;
      this.positions.set(u.id, { x: u.x, y: u.y });
    }
    if (moving || !this.own.length || this.own.every((u) => u.ambushWaiting)) this.lastActiveTick = this.engine.tick;
    this.maxIdleTicks = Math.max(this.maxIdleTicks, this.engine.tick - this.lastActiveTick);
  }

  safePoint(x, y, type = 'INFANTRY') {
    const choices = [];
    for (let row = 0; row < GRID_ROWS; row++) for (let col = 0; col < GRID_COLS; col++) {
      if (!this.engine.isTilePassable(col, row, type, this.faction)) continue;
      choices.push({ x: col + .5, y: row + .5, score: Math.hypot(col + .5 - x, row + .5 - y) });
    }
    choices.sort((a, b) => a.score - b.score || a.y - b.y || a.x - b.x);
    return point(choices[0]?.x ?? .5, choices[0]?.y ?? .5);
  }

  _stepSignature(steps) {
    return JSON.stringify(steps.map((s) => ({
      kind: s.target?.kind,
      columnId: s.target?.columnId,
      x: s.target?.x != null ? quantize(s.target.x) : null,
      y: s.target?.y != null ? quantize(s.target.y) : null,
      stance: s.stance,
      trigger: s.trigger?.kind,
    })));
  }

  plan(id, steps, force = false) {
    // A column held back for a surprise takes no orders from the ordinary plan
    if (this.heldColumn === id || this.ridingColumn === id) return;
    const col = this.engine.commandSystem.column(id, this.faction); if (!col) return;
    const signature = this._stepSignature(steps);
    if (!force && this.signatures.get(id) === signature) return;
    this.signatures.set(id, signature);
    Object.assign(col, { steps, cursor: 0, started: false, stepTick: this.engine.tick, completedTick: this.engine.tick, _slotCache: null });
    const ids = this.own.filter((u) => col.unitIds.includes(u.id) && !u.ambushWaiting && u.withdrawal?.kind !== 'FEIGNED_RETREAT').map((u) => u.id);
    if (ids.length) this.engine.issueOrder(ids, { kind: 'RESUME', faction: this.faction });
  }

  think(plan, reason) {
    if (this.quiet) return;
    if (this.thought.plan !== plan || this.thought.reason !== reason) this.history.push({ tick: this.engine.tick, plan, reason });
    if (this.history.length > 60) this.history.shift();
    this.thought = { plan, reason };
  }

  chooseGate() {
    const gates = this.engine.stage.gates.filter((g) => !g.breached);
    if (!gates.length) { this.breachGate = null; return null; }
    if (this.breachGate && !this.breachGate.breached && this.engine.tick < this.planLockedUntil) {
      return this.breachGate;
    }
    const front = center(this.own.filter((u) => !UNIT_STATS[u.type].isRanged));
    const scored = gates.map((gate) => ({
      gate,
      score: gate.hp / gate.maxHp * 3 + Math.hypot(front.x - gate.col - .5, front.y - gate.row - .5) * .25 + this.seen.filter((u) => Math.hypot(u.x - gate.col - .5, u.y - gate.row - .5) < 3).length,
    }));
    scored.sort((a, b) => a.score - b.score || a.gate.col - b.gate.col || a.gate.row - b.gate.row);
    const previous = scored.find((s) => s.gate === this.breachGate);
    if (!previous || previous.score > scored[0].score + 2.5) this.breachGate = scored[0].gate;
    return this.breachGate;
  }

  _pickFlankRow() {
    // Steer cavalry around spearmen concentrations onto the lighter wing
    const topSpears = this.seen.filter((u) => u.type === UNIT_TYPES.SPEARMEN && u.y < GRID_ROWS * 0.5).length;
    const botSpears = this.seen.filter((u) => u.type === UNIT_TYPES.SPEARMEN && u.y >= GRID_ROWS * 0.5).length;
    if (topSpears > botSpears + 1) return GRID_ROWS - 1.5;
    if (botSpears > topSpears + 1) return 1.5;
    return this.flankRow;
  }

  _archerSupportPoint(frontUnits, fallbackPt) {
    const dir = this.faction === FACTIONS.HAN ? -1 : 1;
    const anchor = frontUnits.length ? center(frontUnits) : fallbackPt;
    const bx = Math.max(1.2, Math.min(GRID_COLS - 1.2, anchor.x + dir * 2.6));
    return this.safePoint(bx, anchor.y, 'ARCHER');
  }

  attack() {
    const e = this.engine;
    const gate = this.chooseGate();
    const objective = e.objective;
    let destination = point(e.stage.flagPos.col + .5, e.stage.flagPos.row + .5);
    if (objective.type === 'HOLD_POINT') destination = point(objective.holdPoint.col + .5, objective.holdPoint.row + .5);
    if (objective.type === 'ESCORT_TRAIN') destination = point(objective.targetPos.col + .5, objective.targetPos.row + .5);
    if (objective.type === 'BURN_GRANARIES') {
      const granary = e.granaries.find((g) => !g.burned);
      if (granary) destination = point(granary.col + .5, granary.row + .5);
    }
    const commander = this.seen.find((u) => u.isCommander);
    if (objective.type === 'KILL_COMMANDER' && commander) destination = { kind: 'COMMANDER', x: commander.x, y: commander.y };

    const nextPlanKey = objective.type === 'SURVIVE_RELIEF'
      ? 'HOLD'
      : gate ? `BREACH_${gate.col}_${gate.row}` : 'STORM';

    // Commit to a chosen plan for at least PLAN_LOCK_TICKS so columns do not flip back and forth
    if (this.committedPlan && this.committedPlan !== nextPlanKey && e.tick < this.planLockedUntil) {
      if (this.committedPlan.startsWith('BREACH_') && gate) {
        return;
      }
      if (this.committedPlan === 'STORM' && !gate) {
        return;
      }
    }
    if (this.committedPlan !== nextPlanKey) {
      this.committedPlan = nextPlanKey;
      this.planLockedUntil = e.tick + PLAN_LOCK_TICKS;
      this.flankRow = this._pickFlankRow();
    }

    const frontUnits = this.own.filter((u) => !UNIT_STATS[u.type].isRanged && !UNIT_STATS[u.type].isMounted && !UNIT_STATS[u.type].isEngine);
    if (objective.type === 'SURVIVE_RELIEF') {
      this.think('HOLD', 'WAIT_RELIEF');
      const home = this.safePoint(5.5, 7.5);
      this.plan(1, [step(home, 'CAUTIOUS')]);
      this.plan(3, [step(this._archerSupportPoint(frontUnits, home), 'CAUTIOUS')]);
      this.plan(4, [step(this.safePoint(2.5, 7.5), 'CAUTIOUS')]);
      this.plan(5, [step(home, 'STEADY')]);
      return;
    }

    if (gate) {
      const target = { kind: 'GATE', x: gate.col + .5, y: gate.row + .5 };
      const front = this.safePoint(gate.col - 1.8, gate.row + .5);
      this.think(e.elapsed < 10 ? 'SCOUT' : 'BREACH', e.elapsed < 10 ? 'KNOW_TERRAIN' : 'WEAK_GATE');
      // Melee line leads and escorts engines toward the focused gate
      this.plan(1, [step(front, this.temper === 'CAUTIOUS' ? 'CAUTIOUS' : 'STEADY'), step(target, this.bold ? 'CHARGE' : 'STEADY'), step(destination)]);
      this.plan(4, [step(target), step(destination)]);
      // Archers stay behind the melee front line at firing range
      const archerPt = this.safePoint(Math.max(1.5, gate.col - 4.2), gate.row + .5, 'ARCHER');
      this.plan(3, [step(archerPt, 'STEADY'), step(this.safePoint(destination.x - 3.5, destination.y, 'ARCHER'), 'STEADY')]);
      // Cavalry swings wide along the flank row away from spearmen
      const probe = this.safePoint(Math.max(2.5, gate.col - 2.5), this.flankRow, 'CAVALRY');
      this.plan(2, [step(probe, 'STEADY'), step(target, 'CHARGE'), step(destination)]);
    } else {
      this.think('STORM', objective.type === 'KILL_COMMANDER' ? 'FIND_COMMANDER' : 'TAKE_OBJECTIVE');
      this.plan(1, [step(destination, this.temper === 'AGGRESSIVE' ? 'CHARGE' : 'STEADY')]);
      this.plan(2, [step(this.safePoint(Math.max(2, destination.x - 2.5), this.flankRow, 'CAVALRY')), step(destination, 'CHARGE')]);
      this.plan(3, [step(this._archerSupportPoint(frontUnits, destination), 'STEADY')]);
      this.plan(4, [step(destination)]);
    }
    this.plan(5, [step(gate ? { kind: 'GATE', x: gate.col + .5, y: gate.row + .5 } : destination, this.temper === 'AGGRESSIVE' ? 'CHARGE' : 'STEADY')]);
  }

  defend() {
    const e = this.engine;
    const gates = e.stage.gates;
    const homeGate = gates.filter((g) => !g.breached).sort((a, b) => a.col - b.col || a.row - b.row)[0];
    const flag = point(e.stage.flagPos.col + .5, e.stage.flagPos.row + .5);
    const holdPt = this.safePoint(homeGate ? homeGate.col + 1.5 : flag.x - 2, homeGate ? homeGate.row + .5 : flag.y);
    const flagThreat = this.seen.filter((u) => Math.hypot(u.x - flag.x, u.y - flag.y) < 4);
    const unguarded = this.seen.filter((u) => UNIT_STATS[u.type].isRanged && this.seen.filter((other) => !UNIT_STATS[other.type].isRanged && Math.hypot(u.x - other.x, u.y - other.y) < 3).length < 2);

    // Handle active sortie group returning together
    if (this.sortieState.active) {
      const raiders = this.own.filter((u) => u.columnId === 2);
      const hpRatio = raiders.length ? raiders.reduce((n, u) => n + u.hp / u.maxHp, 0) / raiders.length : 0;
      if (!this.sortieState.returning && (e.tick >= this.sortieState.untilTick || hpRatio < 0.65 || !unguarded.length)) {
        this.sortieState.returning = true;
        this.think('HOLD', 'SORTIE_RETURN');
        this.plan(2, [step(this.sortieState.returnPoint || holdPt, 'STEADY')], true);
      } else if (this.sortieState.returning) {
        const rp = this.sortieState.returnPoint || holdPt;
        const returned = !raiders.length || raiders.every((u) => Math.hypot(u.x - rp.x, u.y - rp.y) <= 2.2);
        if (returned || e.tick >= this.sortieState.untilTick + 180) {
          this.sortieState.active = false;
          this.sortieState.returning = false;
          this.planLockedUntil = e.tick + PLAN_LOCK_TICKS;
        }
      }
    }

    let nextPlan = 'HOLD';
    if (flagThreat.length || (gates.length && gates.every((g) => g.breached))) nextPlan = 'FALLBACK';
    else if (!this.sortieState.active && unguarded.length) {
      const raiders = this.own.filter((u) => u.columnId === 2);
      const gateDecision = homeGate
        ? shouldOpenGate(e, homeGate, { temper: this.temper, candidateUnits: raiders })
        : { open: this.temper !== 'CAUTIOUS' || this.seen.length < this.own.length * 0.7 };
      if (gateDecision.open) nextPlan = 'SALLY';
    }

    // Keep current defensive plan for at least PLAN_LOCK_TICKS unless flag is directly threatened
    if (this.committedPlan && this.committedPlan !== nextPlan && nextPlan !== 'FALLBACK' && e.tick < this.planLockedUntil) {
      return;
    }
    this.committedPlan = nextPlan;
    this.planLockedUntil = e.tick + PLAN_LOCK_TICKS;

    const archerPost = this.safePoint(Math.min(GRID_COLS - 1.2, holdPt.x + 2.2), holdPt.y, 'ARCHER');
    if (nextPlan === 'FALLBACK') {
      this.think('FALLBACK', 'KEEP_THREAT');
      this.plan(1, [step(flag, 'STEADY')]);
      this.plan(2, [step(flag, 'CHARGE')]);
      this.plan(3, [step(this.safePoint(Math.min(GRID_COLS - 1.2, flag.x + 1.5), flag.y, 'ARCHER'), 'STEADY')]);
    } else if (nextPlan === 'SALLY') {
      const victim = unguarded.slice().sort((a, b) => Number(Boolean(UNIT_STATS[b.type].isArtillery)) - Number(Boolean(UNIT_STATS[a.type].isArtillery)))[0];
      const target = UNIT_STATS[victim.type].isEngine ? { kind: 'ENGINE', x: victim.x, y: victim.y } : point(victim.x, victim.y);
      const flankY = this._pickFlankRow();
      this.think(this.temper === 'AGGRESSIVE' ? 'SALLY' : 'FLANK', 'ENGINES_EXPOSED');
      this.sortieState = { active: true, returning: false, untilTick: e.tick + 210, returnPoint: this.safePoint(holdPt.x + 1, flankY, 'CAVALRY') };
      this.plan(2, [step(this.safePoint(Math.min(GRID_COLS - 1.5, victim.x + 2), flankY, 'CAVALRY')), step(target, 'CHARGE')]);
      this.plan(1, [step(holdPt, 'STEADY')]);
      this.plan(3, [step(archerPost, 'STEADY')]);
    } else {
      this.think('HOLD', this.seen.length ? 'FRONT_PRESSURE' : 'KNOW_TERRAIN');
      this.plan(1, [step(holdPt, 'STEADY')]);
      if (!this.sortieState.active) this.plan(2, [step(this.safePoint(holdPt.x + 1, this.flankRow, 'CAVALRY'), 'CAUTIOUS')]);
      this.plan(3, [step(archerPost, 'STEADY')]);
    }
    this.plan(4, [step(this.safePoint(flag.x - 1.5, flag.y), 'CAUTIOUS')]);
    this.plan(5, [step(holdPt, 'STEADY')]);
  }

  // Lightning war: mass on the weaker wing, drive the horse through into the enemy rear, and pin the front with foot
  blitz() {
    const forward = this.faction === FACTIONS.HAN ? 1 : -1;
    if (!this.wing) {
      // Spears are what stops horse, so they weigh double when choosing where to break through
      const weight = (top) => this.seen.filter((u) => (u.y < GRID_ROWS / 2) === top).reduce((n, u) => n + (u.type === UNIT_TYPES.SPEARMEN ? 2 : 1), 0);
      this.wing = weight(true) <= weight(false) ? 2.5 : GRID_ROWS - 2.5;
    }
    const home = center(this.own);
    const enemy = center(this.seen);
    const shooters = this.seen.filter((u) => UNIT_STATS[u.type].isRanged && !this.engine.isOnWall(u)).sort((a, b) => (b.x - a.x) * forward || a.id.localeCompare(b.id));
    const flag = point(this.engine.stage.flagPos.col + .5, this.engine.stage.flagPos.row + .5);
    const rear = shooters[0] ? point(shooters[0].x, shooters[0].y) : this.faction === FACTIONS.HAN ? flag : point(enemy.x, enemy.y);
    const gate = this.faction === FACTIONS.HAN ? this.chooseGate() : null;
    const door = gate ? { kind: 'GATE', x: gate.col + .5, y: gate.row + .5 } : null;
    const corner = this.safePoint(Math.max(1.5, Math.min(GRID_COLS - 1.5, enemy.x)), this.wing, 'CAVALRY');
    const horse = this.own.filter((u) => UNIT_STATS[u.type].isMounted);
    // Once the horse is past the corner it stays committed to the rear, so it never turns back to it
    if (horse.length && (center(horse).x - corner.x) * forward >= -1) this.broke = true;
    this.think('BLITZ', 'BREAKTHROUGH');
    if (door) {
      this.plan(1, [step(door, 'CHARGE'), step(rear, 'CHARGE')]);
      this.plan(2, [step(door, 'CHARGE'), step(rear, 'CHARGE')]);
      this.plan(4, [step(door, 'STEADY'), step(flag, 'STEADY')]);
    } else {
      this.plan(2, this.broke ? [step(rear, 'CHARGE')] : [step(corner, 'CHARGE'), step(rear, 'CHARGE')]);
      const pin = this.safePoint(home.x + forward * 2.5, home.y);
      this.plan(1, [step(this.broke ? point(enemy.x, enemy.y) : pin, this.broke ? 'CHARGE' : 'STEADY')]);
      this.plan(4, [step(flag, 'STEADY')]);
    }
    this.plan(3, [step(this.safePoint(home.x + forward * 2, this.wing, 'ARCHER'), 'STEADY')]);
    this.plan(5, [step(door || rear, 'CHARGE')]);
  }

  // AanSensei's instincts stand in for the ordinary plan: all in when behind with a chance left, pounce on a
  // stray squad, lie in wait early, then strike like lightning. Returns false for every other commander.
  instinct() {
    if (this.temper !== 'SENSEI') return false;
    const strength = (list) => list.reduce((n, u) => n + UNIT_STATS[u.type].atk * (u.hp / u.maxHp), 0);
    const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const mine = strength(this.own);
    const theirs = strength(this.seen);
    const thinned = this.own.length < this.engine.initialCounts[this.faction] * .75;
    // Intact walls are worth more than a charge, so a defender only goes all in once a gate has fallen
    const exposed = this.faction === FACTIONS.HAN || !this.engine.stage.gates.length || this.engine.stage.gates.some((g) => g.breached);
    if (thinned && exposed && mine < theirs && mine >= theirs * .4) this.allIn = true;
    const home = center(this.own);
    const reachable = this.seen.filter((u) => !this.engine.isOnWall(u)).sort((a, b) => apart(a, home) - apart(b, home) || a.id.localeCompare(b.id));
    if (this.allIn) {
      const gate = this.faction === FACTIONS.HAN ? this.chooseGate() : null;
      const foe = this.seen.find((u) => u.isCommander) || reachable[0];
      const flag = point(this.engine.stage.flagPos.col + .5, this.engine.stage.flagPos.row + .5);
      const target = gate ? { kind: 'GATE', x: gate.col + .5, y: gate.row + .5 } : foe ? point(foe.x, foe.y) : flag;
      this.think('ALL_IN', 'LAST_CHANCE');
      for (let id = 1; id <= 5; id++) this.plan(id, [step(target, 'CHARGE')]);
      for (const u of this.own.filter((unit) => unit.ambushWaiting)) this.engine.signalColumn(u.columnId || 1, this.faction);
      return true;
    }
    if (this.faction === FACTIONS.CHU) {
      // Defending, the walls stay manned while the horse lies in wait, and it strikes once shooters stand unguarded
      const prey = reachable.find((u) => UNIT_STATS[u.type].isRanged && this.seen.filter((other) => other !== u && !UNIT_STATS[other.type].isRanged && apart(other, u) < 3).length < 2);
      this.heldColumn = 2;
      this.defend();
      this.heldColumn = null;
      if (prey) {
        this.think('BLITZ', 'BREAKTHROUGH');
        const corner = this.safePoint(prey.x, prey.y < GRID_ROWS / 2 ? 2.5 : GRID_ROWS - 2.5, 'CAVALRY');
        this.plan(2, [step(corner, 'CHARGE'), step(point(prey.x, prey.y), 'CHARGE')]);
      } else {
        this.think('LURK', 'WAIT_PREY');
        const home = this.engine.stage.flagPos;
        this.plan(2, [step(this.safePoint(home.col - 2, this.flankRow, 'CAVALRY'), 'CAUTIOUS')]);
      }
      return true;
    }
    const stray = mine >= theirs * .7 && reachable.find((u) => apart(u, home) < 7 && this.seen.filter((other) => other !== u && apart(other, u) < 2.5).length < 2);
    if (stray) {
      this.think('FLANK', 'STRAY_PREY');
      const target = point(stray.x, stray.y);
      this.plan(2, [step(target, 'CHARGE')]);
      this.plan(1, [step(target, 'CHARGE')]);
      return true;
    }
    if (this.engine.elapsed < 30 && !this.seen.some((e) => this.own.some((u) => apart(u, e) < 4))) {
      this.think('LURK', 'WAIT_PREY');
      for (let id = 1; id <= 5; id++) this.plan(id, [step(this.safePoint(home.x, home.y), 'CAUTIOUS')]);
      return true;
    }
    this.blitz();
    return true;
  }

  consult() {
    if (!this.brain || this.engine.tick % NET_TICKS) return;
    const out = thinkCommander(this.brain, commanderInputs(this.engine, this.faction, this.own, this.seen));
    let best = 0;
    for (let i = 1; i < COMMANDER_PLAYS.length; i++) if (out[i] > out[best] + NET_MARGIN) best = i;
    const current = COMMANDER_PLAYS.indexOf(this.play);
    const next = COMMANDER_PLAYS[out[best] > out[current] + NET_MARGIN ? best : current];
    if (next !== this.play) {
      // Leaving a play hands every column back to the written plan at once
      this.play = next; this.committedPlan = null; this.signatures.clear(); this.sortieState.active = false;
    }
    this.holdStratagem = out[COMMANDER_PLAYS.length] > 0.5;
    this.earlyReserve = out[COMMANDER_PLAYS.length + 1] > 0.5;
  }

  rules() {
    if (!this.instinct()) { if (this.faction === FACTIONS.HAN) this.attack(); else this.defend(); }
  }

  // Carries out the network's chosen play. Returns false when the field offers nothing to do it with
  playOut() {
    const flag = point(this.engine.stage.flagPos.col + .5, this.engine.stage.flagPos.row + .5);
    const home = center(this.own);
    const gates = this.engine.stage.gates.filter((g) => !g.breached);
    const walled = this.faction === FACTIONS.CHU && gates.length > 0;
    // A garrison only marches out when the gate rule agrees the field is safe enough
    const mayLeave = !walled || shouldOpenGate(this.engine, gates[0], { temper: this.temper, candidateUnits: this.own.filter((u) => u.columnId === 2) }).open;
    const byNear = (a, b) => Math.hypot(a.x - home.x, a.y - home.y) - Math.hypot(b.x - home.x, b.y - home.y) || a.id.localeCompare(b.id);
    const reachable = this.seen.filter((u) => !this.engine.isOnWall(u)).sort(byNear);

    if (this.play === 'FOCUS') {
      const prey = reachable.slice().sort((a, b) => a.hp / a.maxHp * 4 + Math.hypot(a.x - home.x, a.y - home.y) - (b.hp / b.maxHp * 4 + Math.hypot(b.x - home.x, b.y - home.y)) || a.id.localeCompare(b.id))[0];
      if (!prey || !mayLeave) return false;
      const target = point(prey.x, prey.y);
      for (const id of [1, 2, 4, 5]) this.plan(id, [step(target, 'CHARGE')]);
      this.plan(3, [step(this._archerSupportPoint(this.own.filter((u) => !UNIT_STATS[u.type].isRanged), target), 'STEADY')]);
    } else if (this.play === 'ASSAULT') {
      if (!mayLeave) return false;
      const gate = this.faction === FACTIONS.HAN ? this.chooseGate() : null;
      const foe = center(reachable.length ? reachable : this.seen);
      const target = gate ? { kind: 'GATE', x: gate.col + .5, y: gate.row + .5 } : this.faction === FACTIONS.HAN ? flag : this.safePoint(foe.x, foe.y);
      for (let id = 1; id <= 5; id++) this.plan(id, [step(target, 'CHARGE')]);
      for (const u of this.own.filter((unit) => unit.ambushWaiting)) this.engine.signalColumn(u.columnId || 1, this.faction);
    } else if (this.play === 'FLANK') {
      const prey = exposedShooters(this.seen).filter((u) => !this.engine.isOnWall(u)).sort(byNear)[0] || reachable[reachable.length - 1];
      if (!prey || !mayLeave || !this.own.some((u) => u.columnId === 2)) return false;
      this.ridingColumn = 2; this.quiet = true;
      this.rules();
      this.ridingColumn = null; this.quiet = false;
      const corner = this.safePoint(prey.x, prey.y < GRID_ROWS / 2 ? 2.5 : GRID_ROWS - 2.5, 'CAVALRY');
      this.plan(2, [step(corner, 'CHARGE'), step(point(prey.x, prey.y), 'CHARGE')]);
    } else {
      const gate = gates.slice().sort((a, b) => a.col - b.col || a.row - b.row)[0];
      const post = walled ? this.safePoint(gate.col + 1.5, gate.row + .5) : this.faction === FACTIONS.HAN ? this.safePoint(home.x - 2, home.y) : this.safePoint(flag.x - 2, flag.y);
      for (const id of [1, 2, 4, 5]) this.plan(id, [step(post, 'CAUTIOUS')]);
      this.plan(3, [step(this._archerSupportPoint([], post), 'CAUTIOUS')]);
    }
    this.think(`NET_${this.play}`, 'NET_READ');
    return true;
  }

  reserves() {
    const groups = this.faction === FACTIONS.HAN ? this.engine.reserves.han : this.engine.reserves.chu;
    const committed = groups.filter((g) => g.called || g.released).length;
    const underPressure = this.seen.length > this.own.length * .65 || this.own.length < this.engine.initialCounts[this.faction] * .65;
    if (this.engine.elapsed < (!this.own.length || this.allIn || this.earlyReserve ? 0 : committed ? 125 : underPressure ? 30 : 65)) return;
    const next = groups.find((g) => !g.called && !g.released && !g.cancelled);
    if (next) {
      const target = this.chooseGate();
      this.engine.callFactionReserve(this.faction, next.id, target?.row ?? this.engine.stage.flagPos.row);
      this.history.push({ tick: this.engine.tick, plan: 'RESERVE', reason: 'FRONT_PRESSURE' });
    }
  }

  stratagems() {
    const e = this.engine; const manager = e.getFactionStratagems(this.faction); if (!manager || e.tick % 150 || this.holdStratagem) return;
    const injured = this.own.slice().sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0];
    const cluster = this.seen.slice().sort((a, b) => this.seen.filter((u) => Math.hypot(u.x - b.x, u.y - b.y) < 2.6).length - this.seen.filter((u) => Math.hypot(u.x - a.x, u.y - a.y) < 2.6).length)[0];
    for (const id of manager.selected) {
      if (!manager.canUse(id, e)) continue;
      let target = null; let ready = false;
      if (id === 'FIRE_ATTACK') {
        const camp = this.faction === FACTIONS.HAN && e.reserves.chu.find((g) => !g.cancelled && !g.released && g.camp.hp > 0)?.camp;
        const ownGranary = this.faction === FACTIONS.CHU && cluster && e.granaries.some((g) => !g.burned && Math.hypot(g.col + .5 - cluster.x, g.row + .5 - cluster.y) <= 3.1);
        if (!ownGranary && !e.weather.active.some((w) => w.kind === 'RAIN') && (camp || cluster && this.seen.length >= 2)) { target = camp ? { x: camp.col + .5, y: camp.row + .5 } : cluster; ready = true; }
      } else if (id === 'VOLLEY' || id === 'CHU_SONGS') { target = cluster; ready = Boolean(cluster && (id === 'VOLLEY' ? this.seen.length >= 2 : this.seen.some((u) => u.morale < u.maxMorale * .65 || u.hp < u.maxHp * .65))); }
      else if (id === 'TRIAGE' || id === 'SMOKE') { target = injured; ready = Boolean(injured && injured.hp < injured.maxHp * .55 && this.seen.length); }
      else if (id === 'RALLY') { target = this.own.find((u) => u.morale < u.maxMorale * .55); ready = Boolean(target); }
      else if (id === 'REST') { target = this.own.find((u) => u.stamina < 25); ready = Boolean(target); }
      else if (id === 'RESUPPLY') { target = this.own.find((u) => u.ammo !== null && u.ammo <= 3); ready = Boolean(target); }
      else if (id === 'FORTIFY') { target = center(this.own.filter((u) => this.seen.some((v) => Math.hypot(u.x - v.x, u.y - v.y) < 3))); ready = this.own.some((u) => this.seen.some((v) => Math.hypot(u.x - v.x, u.y - v.y) < 3)); }
      else if (id === 'NIGHT_RAID') ready = e.elapsed > 15 && this.seen.length >= 2;
      else if (id === 'FEIGNED_RETREAT') ready = evaluateFeignedRetreat(e, this.faction).ok;
      else if (id === 'AMBUSH') ready = this.own.some((u) => u.ambushHidden && this.seen.some((v) => Math.hypot(u.x - v.x, u.y - v.y) < 4.5));
      else if (id === 'DECOY' && cluster) { target = this.safePoint(cluster.x + (this.faction === FACTIONS.HAN ? -1.5 : 1.5), cluster.y + 1.5); ready = this.seen.length >= 2; }
      else if (id === 'SABOTAGE' && this.faction === FACTIONS.HAN) { const gate = e.stage.gates.find((g) => !g.breached && this.own.some((u) => Math.hypot(u.x - g.col - .5, u.y - g.row - .5) <= 2.5)); if (gate) { target = { x: gate.col + .5, y: gate.row + .5 }; ready = true; } }
      else if (id === 'CUT_WATER') { const moat = [...e.moats.values()].find((m) => !m.bridged && this.own.some((u) => Math.hypot(u.x - m.col - .5, u.y - m.row - .5) < 3)); if (moat) { target = { x: moat.col + .5, y: moat.row + .5 }; ready = true; } }
      else if (id === 'REVEAL') { const hint = e.ambushSystem.hints.find((h) => { const spot = e.ambushSystem.spots.find((s) => s.id === h.spotId); return spot && this.own.some((u) => Math.hypot(u.x - spot.col - .5, u.y - spot.row - .5) < 6); }); if (hint) { const spot = e.ambushSystem.spots.find((s) => s.id === hint.spotId); target = { x: spot.col + .5, y: spot.row + .5 }; ready = true; } }
      if (ready && e.activateFactionStratagem(this.faction, id, target ? { x: target.x, y: target.y } : null)) break;
    }
  }

  preventIdle() {
    const e = this.engine;
    for (const id of this.patrol) {
      const unit = this.own.find((u) => u.id === id);
      if (!unit || unit.playerOrder?.kind !== 'MOVE') { if (unit) e.issueOrder([id], { kind: 'RESUME', faction: this.faction }); this.patrol.delete(id); }
    }
    if (e.tick - this.lastActiveTick < 450 || !this.own.length || this.own.every((u) => u.ambushWaiting)) return;
    e._ensureConnectivity();
    for (const u of this.own.filter((unit) => !unit.ambushWaiting && !unit.dockedWall)) {
      const index = Math.floor(u.y) * GRID_COLS + Math.floor(u.x);
      const comp = e.isOnWall(u) ? e._compWall : this.faction === FACTIONS.CHU ? e._compChu : UNIT_STATS[u.type].isFoot ? e._compClimb : e._compOpen;
      const candidates = [];
      for (let row = 0; row < GRID_ROWS; row++) for (let col = 0; col < GRID_COLS; col++) {
        const distance = Math.hypot(u.x - col - .5, u.y - row - .5);
        if (distance < .8 || comp[index] < 0 || comp[row * GRID_COLS + col] !== comp[index] || !e.isTilePassable(col, row, u.type, this.faction)) continue;
        candidates.push({ x: col + .5, y: row + .5, distance });
      }
      candidates.sort((a, b) => a.distance - b.distance || a.y - b.y);
      if (candidates[0]) { e.issueOrder([u.id], { kind: 'MOVE', faction: this.faction, x: candidates[0].x, y: candidates[0].y }); this.patrol.add(u.id); return; }
    }
  }

  act() {
    if (!this.own.length) { this.reserves(); return; }
    this.consult();
    if (this.play === 'DEFAULT' || !this.playOut()) this.rules();
    for (const u of this.own.filter((unit) => unit.ambushWaiting)) if (this.seen.some((enemy) => Math.hypot(enemy.x - u.x, enemy.y - u.y) < 4.5) || this.faction === FACTIONS.HAN && this.engine.elapsed > 18) this.engine.signalColumn(u.columnId || 1, this.faction);
    this.reserves(); this.stratagems(); this.preventIdle();
  }
}

export class CommanderDuel {
  constructor(engine, configs) {
    this.engine = engine; this.HAN = new BattleCommander(engine, FACTIONS.HAN, configs.HAN); this.CHU = new BattleCommander(engine, FACTIONS.CHU, configs.CHU); this.log = [];
    const listener = engine.listeners.stratagem;
    engine.listeners.stratagem = (event) => { this.log.push({ tick: engine.tick, faction: event.faction || FACTIONS.HAN, id: event.id }); listener?.(event); };
  }
  step() {
    if (this.engine.tick % 30) return;
    this.HAN.observe(); this.CHU.observe();
    const order = (this.engine.tick / 30) % 2 ? [this.CHU, this.HAN] : [this.HAN, this.CHU];
    for (const commander of order) commander.act();
  }
}
