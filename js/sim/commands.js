// Columns execute written plans on simulation ticks and share orders with human and AI commanders.
import { FACTIONS, GRID_COLS, GRID_ROWS, UNIT_STATS } from '../core/constants.js';
import { computeFormationSlots } from './formation.js';

export const COLUMN_COLORS = ['#bb5038', '#247a68', '#416d9c', '#987432', '#815c9e'];
export const STANCES = ['STEADY', 'CHARGE', 'CAUTIOUS', 'HOLD_FIRE', 'AMBUSH'];
export const TRIGGERS = ['IMMEDIATE', 'SIGNAL', 'ENEMY_ZONE', 'GATE_BROKEN', 'LADDER_UP', 'DELAY', 'BELOW_HALF'];
export const ORDER_KINDS = ['MOVE', 'ATTACK_MOVE', 'FOCUS', 'HOLD', 'GUARD', 'FLANK_LEFT', 'FLANK_RIGHT', 'CHARGE', 'HOLD_FIRE', 'CLIMB', 'FALL_BACK', 'RESUME', 'RALLY', 'AMBUSH'];
export const TARGET_KINDS = ['TILE', 'GATE', 'WALL', 'ENGINE', 'COMMANDER', 'COLUMN'];
const active = (u) => u.alive && !u.routed && !u.fled;
const position = (target) => target && Number.isFinite(target.x) && Number.isFinite(target.y) && target.x >= 0 && target.x < GRID_COLS && target.y >= 0 && target.y < GRID_ROWS;

export function columnForType(type) {
  const stats = UNIT_STATS[type];
  return stats.isEngine || stats.isEngineer ? 4 : stats.isRanged ? 3 : stats.isMounted ? 2 : 1;
}

export function createWarPlan(units = [], faction = FACTIONS.HAN) {
  return { faction, columns: Array.from({ length: 5 }, (_, i) => ({ id: i + 1, name: '', color: COLUMN_COLORS[i], unitIds: units.filter((u) => columnForType(u.type) === i + 1).map((u) => u.id), steps: [] })) };
}

export function validateWarPlan(plan) {
  if (!plan || !Array.isArray(plan.columns) || !plan.columns.length || plan.columns.length > 5) return false;
  const ids = new Set(); const units = new Set();
  return plan.columns.every((c) => {
    if (!Number.isInteger(c.id) || c.id < 1 || c.id > 5 || ids.has(c.id) || !Array.isArray(c.unitIds) || !Array.isArray(c.steps) || c.steps.length > 3) return false;
    ids.add(c.id);
    if (c.unitIds.some((id) => typeof id !== 'string' || units.has(id) || (units.add(id), false))) return false;
    return c.steps.every((step) => TARGET_KINDS.includes(step.target?.kind) && STANCES.includes(step.stance) && TRIGGERS.includes(step.trigger?.kind) && (step.target.kind === 'COLUMN' ? Number.isInteger(step.target.columnId) && step.target.columnId >= 1 && step.target.columnId <= 5 : position(step.target)) && (!step.trigger.seconds || Number.isFinite(step.trigger.seconds) && step.trigger.seconds >= 0 && step.trigger.seconds <= 600));
  });
}

export class CommandSystem {
  constructor(engine, plans = []) {
    this.engine = engine;
    this.columns = [];
    for (const faction of [FACTIONS.HAN, FACTIONS.CHU]) {
      const plan = plans.find((p) => p.faction === faction) || createWarPlan(engine.units.filter((u) => u.faction === faction), faction);
      if (!validateWarPlan(plan)) throw new Error('Invalid war plan');
      for (const raw of plan.columns) {
        const column = { ...raw, faction, name: String(raw.name || '').slice(0, 24), color: COLUMN_COLORS[raw.id - 1], unitIds: raw.unitIds.slice(), steps: raw.steps.map((s) => ({ ...s, target: { ...s.target }, trigger: { ...s.trigger } })), cursor: 0, started: false, signal: 0, lastSignal: 0, stepTick: 0, completedTick: 0 };
        column.initialHp = engine.units.filter((u) => u.faction === faction && raw.unitIds.includes(u.id)).reduce((n, u) => n + u.maxHp, 0);
        this.columns.push(column);
        for (const u of engine.units) if (u.faction === faction && column.unitIds.includes(u.id)) u.columnId = column.id;
      }
    }
  }

  column(id, faction = FACTIONS.HAN) { return this.columns.find((c) => c.id === id && c.faction === faction); }
  members(column) { return this.engine.units.filter((u) => u.faction === column.faction && column.unitIds.includes(u.id) && active(u)); }
  signal(id, faction) {
    const c = this.column(id, faction); if (!c) return false; c.signal++;
    if (c.started && c.steps[c.cursor]?.stance === 'AMBUSH') { c.cursor++; c.started = false; c.completedTick = this.engine.tick; }
    return true;
  }

  resolve(target, faction) {
    const e = this.engine;
    if (target.kind === 'COLUMN') {
      const col = this.column(target.columnId, faction); const allies = col ? this.members(col) : [];
      if (!allies.length) return null;
      return { x: allies.reduce((n, u) => n + u.x, 0) / allies.length, y: allies.reduce((n, u) => n + u.y, 0) / allies.length };
    }
    if (target.kind === 'COMMANDER' || target.kind === 'ENGINE') {
      const enemy = e.units.filter((u) => active(u) && !u.concealed && u.faction !== faction && (!e.watchMode || e.ambushSystem.canSee(faction, u)) && (target.kind === 'COMMANDER' ? u.isCommander || UNIT_STATS[u.type].isGeneral : UNIT_STATS[u.type].isEngine)).sort((a, b) => Math.hypot(a.x - target.x, a.y - target.y) - Math.hypot(b.x - target.x, b.y - target.y))[0];
      if (enemy) return { x: enemy.x, y: enemy.y, targetId: enemy.id };
      if (target.kind === 'COMMANDER') return null;
      const machine = faction === FACTIONS.HAN && e.wallEngines.find((w) => w.alive && Math.hypot(w.col + .5 - target.x, w.row + .5 - target.y) <= 2);
      if (!machine) return null;
      return { x: machine.col + .5, y: machine.row + .5 };
    }
    return position(target) ? { x: target.x, y: target.y } : null;
  }

  trigger(column, step, units) {
    const e = this.engine; const trigger = step.trigger;
    if (trigger.kind === 'IMMEDIATE') return true;
    if (trigger.kind === 'SIGNAL') return column.signal > column.lastSignal;
    if (trigger.kind === 'DELAY') return e.tick - column.completedTick >= (trigger.seconds || 0) * e.tickRate;
    if (trigger.kind === 'BELOW_HALF') return units.reduce((n, u) => n + u.hp, 0) < column.initialHp * .5;
    const target = position(trigger) ? trigger : this.resolve(step.target, column.faction);
    if (trigger.kind === 'ENEMY_ZONE') return target && e.units.some((u) => active(u) && !u.concealed && u.faction !== column.faction && (!e.watchMode || e.ambushSystem.canSee(column.faction, u)) && Math.hypot(u.x - target.x, u.y - target.y) <= (trigger.radius || 3));
    if (trigger.kind === 'GATE_BROKEN') return e.stage.gates.some((g) => g.breached && (!target || Math.hypot(g.col + .5 - target.x, g.row + .5 - target.y) <= 2));
    if (trigger.kind === 'LADDER_UP') return e.ladders.some((l) => l.active && (!target || Math.hypot(l.col + .5 - target.x, l.row + .5 - target.y) <= 2));
    return false;
  }

  step() {
    for (const c of this.columns) {
      const step = c.steps[c.cursor]; if (!step) continue;
      if (c.targetId && !this.engine.units.some((u) => u.id === c.targetId && active(u)) && c.cursor < c.steps.length - 1) { c.cursor++; c.started = false; c.completedTick = this.engine.tick; c.targetId = null; c._slotCache = null; continue; }
      const units = this.members(c).filter((u) => !u.manualOverride);
      if (!units.length) continue;
      if (!c.started) {
        if (!this.trigger(c, step, units)) {
          for (const u of units) { u.tacticalOrder = null; if (!u.playerOrder?.waiting) u.playerOrder = { kind: 'HOLD', x: u.x, y: u.y, facing: u.facing, waiting: true }; u.orderLabel = 'WAIT'; u.orderReason = 'order.reason.trigger'; }
          continue;
        }
        c.started = true; c.stepTick = this.engine.tick; c.lastSignal = c.signal; c._slotCache = null;
      }
      const target = this.resolve(step.target, c.faction);
      if (!target) { for (const u of units) { u.orderLabel = 'WAIT'; u.orderReason = 'order.reason.not_visible'; } continue; }
      c.targetId = target.targetId || null;
      const orderKind = step.target.kind === 'COLUMN' ? 'GUARD' : target.targetId ? 'FOCUS' : step.target.kind === 'WALL' ? 'CLIMB' : step.stance === 'AMBUSH' ? 'AMBUSH' : step.stance === 'CHARGE' ? 'CHARGE' : 'ATTACK_MOVE';

      // Spread column members into deterministic formation slots instead of one shared point.
      const useSlots = !target.targetId && step.target.kind !== 'WALL' && units.length > 1;
      let slotMap = null;
      if (useSlots) {
        const slotKey = `${c.cursor}|${Math.round(target.x * 2)}|${Math.round(target.y * 2)}|${units.length}`;
        if (!c._slotCache || c._slotCache.key !== slotKey) {
          const slots = computeFormationSlots(units, target, {
            isTilePassable: (col, row, type, faction) => this.engine.isTilePassable(col, row, type, faction),
          });
          c._slotCache = { key: slotKey, map: new Map(slots.map((s) => [s.unitId, s])) };
        }
        slotMap = c._slotCache.map;
      }

      for (const u of units) {
        const slot = slotMap?.get(u.id);
        let destX = slot ? slot.x : target.x;
        let destY = slot ? slot.y : target.y;
        // A formation point suitable for infantry may lie beyond a horse or engine crossing.
        if (this.engine.watchMode && !target.targetId && step.target.kind === 'TILE') {
          const key = `${destX}|${destY}|${this.engine._connectivityKey}`;
          if (u._reachablePost?.key !== key) {
            let best = null, score = Infinity;
            for (let row = 0; row < GRID_ROWS; row++) for (let col = 0; col < GRID_COLS; col++) {
              const d = (col + .5 - destX) ** 2 + (row + .5 - destY) ** 2;
              if (d >= score || !this.engine.isTilePassable(col, row, u.type, u.faction) || !this.engine.canUnitReach(u, col + .5, row + .5, u.faction === FACTIONS.CHU)) continue;
              best = { x: col + .5, y: row + .5 }; score = d;
            }
            u._reachablePost = { key, point: best };
          }
          if (u._reachablePost.point) { destX = u._reachablePost.point.x; destY = u._reachablePost.point.y; }
        }
        const facing = slot ? slot.facing : null;
        this.apply(u, { kind: orderKind, ...target, x: destX, y: destY, facing, target: step.target, stance: step.stance, source: 'PLAN' });
      }
      const arrived = units.every((u) => {
        const slot = slotMap?.get(u.id);
        const sx = slot ? slot.x : target.x;
        const sy = slot ? slot.y : target.y;
        return Math.hypot(u.x - sx, u.y - sy) <= 1.5;
      });
      const gate = step.target.kind === 'GATE' && this.engine.stage.gates.find((g) => Math.hypot(g.col + .5 - target.x, g.row + .5 - target.y) < 1);
      const wall = step.target.kind === 'WALL' && this.engine.walls.get(`${Math.floor(target.x)},${Math.floor(target.y)}`);
      const done = gate ? gate.breached : wall ? units.every((u) => this.engine.isOnWall(u)) : target.targetId ? !this.engine.units.some((u) => u.id === target.targetId && active(u)) : arrived && this.engine.tick - c.stepTick >= 60;
      if (done && c.cursor < c.steps.length - 1) { c.cursor++; c.started = false; c.completedTick = this.engine.tick; c._slotCache = null; }
    }
  }

  apply(u, order) {
    const e = this.engine;
    if (!ORDER_KINDS.includes(order.kind)) return false;
    if (['MOVE', 'ATTACK_MOVE', 'CHARGE', 'FLANK_LEFT', 'FLANK_RIGHT', 'CLIMB', 'AMBUSH'].includes(order.kind) && !position(order)) return false;
    if (order.kind === 'GUARD' && !this.column(order.target?.columnId, u.faction)) return false;
    if (u.ambushWaiting && ['CHARGE', 'ATTACK_MOVE', 'FOCUS'].includes(order.kind)) this.engine.ambushSystem?.releaseUnits([u]);
    if (order.kind !== 'AMBUSH') u.ambushWaiting = false;
    u.manualOverride = order.source !== 'PLAN';
    u.orderLabel = order.kind; u.orderReason = null;
    u.holdFire = order.kind === 'HOLD_FIRE' || order.stance === 'HOLD_FIRE';
    if (order.kind === 'RESUME') { u.manualOverride = false; u.tacticalOrder = null; u.playerOrder = null; u._orderGroupId = null; return true; }
    if (order.kind === 'RALLY') {
      const danger = e.units.some((other) => active(other) && other.faction !== u.faction && !other.concealed && Math.hypot(other.x - u.x, other.y - u.y) < 4.5);
      if (danger || u.hp < u.maxHp * .22) { u.orderReason = 'order.reason.rally'; return true; }
      u.routed = false; u.wavering = false; u.morale = Math.max(u.morale, 38); u.tacticalOrder = null; u.withdrawal = null; u._orderGroupId = null; u.playerOrder = { kind: 'HOLD', x: u.x, y: u.y, facing: u.facing }; return true;
    }
    if (order.kind === 'HOLD_FIRE' || order.kind === 'HOLD') { u.tacticalOrder = null; u._orderGroupId = null; u.playerOrder = { kind: 'HOLD', x: u.x, y: u.y, facing: u.facing }; return true; }
    if (order.kind === 'FALL_BACK') { const dir = u.faction === FACTIONS.HAN ? -1 : 1; u.playerOrder = { kind: 'FALL_BACK', x: Math.max(.5, Math.min(GRID_COLS - .5, u.x + dir * 4.5)), y: u.y }; u.withdrawal = { ...u.playerOrder }; u.tacticalOrder = null; return true; }
    if (order.kind === 'FOCUS') { u.playerOrder = { kind: 'FOCUS', targetId: order.targetId }; u.tacticalOrder = null; return true; }
    if (order.kind === 'MOVE') { u.playerOrder = { kind: 'MOVE', x: order.x, y: order.y, facing: Number.isFinite(order.facing) ? order.facing : null }; u.tacticalOrder = null; return true; }
    const samePost = u.tacticalOrder?.kind === order.kind && u.tacticalOrder.x === order.x && u.tacticalOrder.y === order.y;
    u.tacticalOrder = { ...order, reached: samePost && u.tacticalOrder.reached }; u.playerOrder = null; u.withdrawal = null;
    return true;
  }

  target(u) {
    const order = u.tacticalOrder; if (!order) return null;
    const e = this.engine;
    let target = order.kind === 'GUARD' ? (position(order) ? { x: order.x, y: order.y } : this.resolve(order.target, u.faction)) : { x: order.x, y: order.y };
    if (!target) { u.orderReason = 'order.reason.guard'; return { kind: 'WAIT', x: u.x, y: u.y, dist: 0 }; }
    if (order.kind.startsWith('FLANK') && !order.flankReached) {
      const y = order.kind === 'FLANK_LEFT' ? 1.5 : GRID_ROWS - 1.5;
      if (Math.abs(u.y - y) < 1) order.flankReached = true;
      else target = { x: u.x, y };
    }
    const dist = Math.hypot(u.x - target.x, u.y - target.y);
    const gate = e.stage.gates.find((g) => !g.breached && Math.hypot(g.col + .5 - target.x, g.row + .5 - target.y) < 1.2);
    if (gate && order.kind !== 'GUARD') return { kind: 'GATE', gate, x: gate.col + .5, y: gate.row + .5, dist: Math.hypot(u.x - (gate.col + .5), u.y - (gate.row + .5)) };
    if (order.target?.kind === 'ENGINE' && u.type === 'TREBUCHET') return { kind: 'GROUND', ...target, dist };
    if (order.kind === 'CLIMB' && !UNIT_STATS[u.type].isEngineer && (!UNIT_STATS[u.type].isFoot || !u.hasLadder && !e.ladders.some((l) => l.active && Math.hypot(l.col + .5 - target.x, l.row + .5 - target.y) < 2))) {
      u.orderReason = 'order.reason.ladder'; return { kind: 'WAIT', x: u.x, y: u.y, dist: 0 };
    }
    if (order.kind === 'CLIMB') {
      const wall = e.walls.get(`${Math.floor(target.x)},${Math.floor(target.y)}`);
      if (wall) return { kind: 'WALL', wall, ...target, dist };
    }
    if (dist < 0.55) {
      order.reached = true;
      u._planEngaging = false;
      if (Number.isFinite(order.facing)) u.facing = order.facing;
      if (order.kind === 'AMBUSH') { u.ambushWaiting = true; u.holdFire = true; u.playerOrder = { kind: 'HOLD', x: target.x, y: target.y, facing: u.facing }; return { kind: 'WAIT', x: u.x, y: u.y, dist: 0 }; }
      if (order.kind === 'GUARD') u.playerOrder = { kind: 'HOLD', x: target.x, y: target.y, facing: u.facing };
      if (['ATTACK_MOVE', 'CHARGE', 'FLANK_LEFT', 'FLANK_RIGHT'].includes(order.kind)) u.playerOrder = { kind: 'HOLD', x: target.x, y: target.y, facing: u.facing, arrived: true };
      return null;
    }
    const baseRange = e.getUnitEffectiveRange(u);
    const engageRadius = u._planEngaging ? baseRange + 1.8 : baseRange + 0.8;
    const enemyNear = e.units.some((other) => active(other) && !other.concealed && other.faction !== u.faction && (!e.watchMode || e.ambushSystem.canSee(u.faction, other)) && Math.hypot(other.x - u.x, other.y - u.y) <= engageRadius);
    if (enemyNear && !['CLIMB', 'GUARD'].includes(order.kind) && !u.holdFire) {
      u._planEngaging = true;
      return null;
    }
    u._planEngaging = false;
    return { kind: 'REPOSITION', x: target.x, y: target.y, dist };
  }

  speedMult(u) { return u.tacticalOrder?.stance === 'CAUTIOUS' ? .8 : u.tacticalOrder?.kind === 'CHARGE' ? 1.15 : 1; }
}
