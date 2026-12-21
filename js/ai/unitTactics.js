// Shared deterministic squad tactics for both armies.
import { FACTIONS, getCounterMultiplier, GRID_COLS, UNIT_STATS, UNIT_TYPES } from '../core/constants.js';
import { targetUtility } from './commandUtility.js';
import { BRAIN_SCALE, brainScore } from '../ml/squadBrain.js';

const MEMORY = 75;
const REPLAN = 30;
const SUPPORT_REPLAN = 12;
const SUPPORT_RADIUS = 5;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const lookup = (engine, id) => engine._unitById?.get(id) || (engine._unitById ? null : engine.units.find(u => u.id === id));
export const unitTarget = (u, e) => ({ kind: 'UNIT', unit: e, x: e.x, y: e.y, dist: distance(u, e) });
export function visible(engine, u, e) {
  return e && e.alive && !e.routed && !e.concealed && e.faction !== u.faction &&
    (!engine.watchMode || engine.ambushSystem.canSee(u.faction, e));
}
export function canEngage(engine, u, e) {
  if (!visible(engine, u, e)) return false;
  if ((!engine.stage.campaign || engine.watchMode) && u._unreachable?.id === e.id && engine.tick < u._unreachable.until && u._unreachable.connectivity === engine._connectivityKey) return false;
  if (UNIT_STATS[u.type].isRanged) {
    if (engine.stage.campaign && !engine.watchMode) return true;
    if (inReach(engine, u, e)) return true;
    // The flow field searches reachable firing cells instead of requiring entry into the enemy tile.
    if (engine.canUnitReach(u, e.x, e.y, u.faction === FACTIONS.CHU)) return true;
    const paths = u._firingPaths || (u._firingPaths = new Map());
    const cache = paths.get(e.id);
    if (cache && engine.tick - cache.tick < REPLAN && cache.connectivity === engine._connectivityKey) return cache.ok;
    const ok = Boolean(engine.findNextWaypoint(u.x, u.y, e.x, e.y, u.type, false, u.faction === FACTIONS.CHU, engine.getUnitEffectiveRange(u)));
    paths.set(e.id, { tick: engine.tick, connectivity: engine._connectivityKey, ok });
    return ok;
  }
  return engine.canUnitReach(u, e.x, e.y, u.faction === FACTIONS.CHU);
}
export function inReach(engine, u, e, d = distance(u, e)) {
  const stats = UNIT_STATS[u.type];
  return d <= engine.getUnitEffectiveRange(u) && d >= (stats.minRange || 0) &&
    (stats.isRanged || !engine.isMeleeBlocked(u, e));
}
export function recordThreat(engine, attacker, defender) {
  if (!attacker || !defender?.type || attacker.faction === defender.faction || attacker.id == null) return;
  defender._threatId = attacker.id;
  defender._threatTick = engine.tick;
}
function recentThreat(engine, u) {
  return engine.tick - (u._threatTick ?? -999) <= MEMORY ? lookup(engine, u._threatId) : null;
}
function flankBonus(u, e) {
  const angle = Math.atan2(u.y - e.y, u.x - e.x);
  return Number.isFinite(e.facing) ? (1 - Math.cos(angle - e.facing)) * 0.9 : 0;
}

// Local help is based on observed damage, not knowledge of unseen enemies.
export function supportTargets(engine, u) {
  const cached = u._supportCache;
  if (cached && engine.tick - cached.tick < SUPPORT_REPLAN) return cached.targets;
  const found = new Map();
  engine._forEachNearbyUnit(u.x, u.y, SUPPORT_RADIUS, ally => {
    if (ally === u || !ally.alive || ally.routed || ally.faction !== u.faction || distance(ally, u) > SUPPORT_RADIUS) return;
    const foe = recentThreat(engine, ally);
    if (!canEngage(engine, u, foe) || distance(u, foe) > Math.max(6.5, engine.getUnitEffectiveRange(u) + 1.5)) return;
    const fragile = UNIT_STATS[ally.type].isEngine || UNIT_STATS[ally.type].isRanged;
    const urgency = 2.1 + (fragile ? 1.7 : 0) + (1 - ally.hp / ally.maxHp) * 1.8 + flankBonus(u, foe);
    if (urgency > (found.get(foe.id)?.urgency ?? 0)) found.set(foe.id, { foe, urgency });
  });
  const targets = [...found.values()].sort((a, b) => b.urgency - a.urgency);
  u._supportCache = { tick: engine.tick, targets };
  return targets;
}

// Relief is bounded by the caller's role leash and by actual engagement distance.
export function reliefTarget(engine, u, allowed = () => true, continuing = null) {
  if (u.holdFire || u.withdrawal || u.isCommander || UNIT_STATS[u.type].isEngine ||
    (!continuing && engine.tick - (u.lastStrikeTick ?? -999) < 45)) return null;
  let best = null, bestScore = -Infinity;
  for (const { foe, urgency } of supportTargets(engine, u)) {
    if (!canEngage(engine, u, foe) || !allowed(foe) || ((foe._aimedBy || 0) >= 4 && foe !== continuing)) continue;
    const d = distance(u, foe);
    if (d > 6.5) continue;
    const score = urgency + targetUtility(u, foe, d) - d * .65 - (foe._aimedBy || 0) * .8 + (u._aimId === foe.id ? 1.8 : 0);
    if (foe === continuing) return foe;
    if (score > bestScore) { bestScore = score; best = foe; }
  }
  return best;
}

// Only re-score nearby opponents on a fixed tick interval. Fall back to the army
// list when no local opponent can be reached, so empty wings still advance.
export function chooseTarget(engine, u, { key = 'field', eligible = () => true, bonus = () => 0, hold = false } = {}) {
  engine._ensureConnectivity();
  const stats = UNIT_STATS[u.type];
  const threat = recentThreat(engine, u);
  const accept = (e, d) => canEngage(engine, u, e) && eligible(e, d) && (!hold || inReach(engine, u, e, d));
  const cache = u._tacticsChoice;
  const crossbowContact = (u.type === UNIT_TYPES.CAVALRY && cache?.foe?.type === UNIT_TYPES.GREAT_CROSSBOW) ||
    (u.type === UNIT_TYPES.GREAT_CROSSBOW && cache?.foe?.type === UNIT_TYPES.CAVALRY);
  const interval = crossbowContact ? 3 : (engine.stage.campaign && !engine.watchMode ? 18 : REPLAN);
  if (cache && cache.key === key && engine.tick - cache.tick < interval && cache.connectivity === engine._connectivityKey &&
      cache.foe && accept(cache.foe, distance(u, cache.foe)) &&
      !(threat && threat !== cache.foe && visible(engine, u, threat) && inReach(engine, u, threat) && !inReach(engine, u, cache.foe))) return unitTarget(u, cache.foe);
  if (cache && cache.key === key && engine.tick - cache.tick < interval && cache.connectivity === engine._connectivityKey &&
      cache.threat === threat?.id && !cache.foe) return null;
  const support = new Map(supportTargets(engine, u).map(({ foe, urgency }) => [foe.id, urgency]));
  const brain = engine.brains[u.faction];
  let best = null, bestScore = -Infinity;
  const scoreEnemy = e => {
    if (!visible(engine, u, e)) return;
    const d = distance(u, e);
    if (!accept(e, d)) return;
    let score = -d * 2.2 + targetUtility(u, e, d) + bonus(e, d);
    // Cavalry must close on the nearest crossbow file rather than follow a distant ally's attacker.
    if ((u.type === UNIT_TYPES.CAVALRY && e.type === UNIT_TYPES.GREAT_CROSSBOW) ||
        (u.type === UNIT_TYPES.GREAT_CROSSBOW && e.type === UNIT_TYPES.CAVALRY)) {
      if (brain && score + BRAIN_SCALE > bestScore) score += brainScore(brain, u, e, d);
      if (score > bestScore) { best = e; bestScore = score; }
      return;
    }
    score += Math.max(-2, Math.min(4, (getCounterMultiplier(u.type, e.type, { dist: d }) - 1) * 2.6));
    score += (1 - e.hp / e.maxHp) * 1.7;
    if (inReach(engine, u, e, d)) score += 1.8;
    if (threat === e && (inReach(engine, u, e, d) || d < 3.5 || stats.isRanged)) score += 5.5;
    if (threat === e && inReach(engine, u, e, d) && cache?.foe && !inReach(engine, u, cache.foe)) score += 3;
    score += (support.get(e.id) || 0) * .8;
    score -= Math.min(5.0, Math.max(0, (e._aimedBy || 0) - (u._aimId === e.id ? 2 : 1)) * 1.35);
    if (u._aimId === e.id) score += (engine.stage.campaign && !engine.watchMode ? 6.3 : 7.5);
    if (brain && score + BRAIN_SCALE > bestScore) score += brainScore(brain, u, e, d);
    if (score > bestScore) { best = e; bestScore = score; }
  };
  const localRadius = hold ? engine.getUnitEffectiveRange(u) : Math.max(7, engine.getUnitEffectiveRange(u) + 3);
  engine._forEachNearbyUnit(u.x, u.y, localRadius, e => {
    if (distance(u, e) <= localRadius) scoreEnemy(e);
  });
  // Keep a valid distant commitment in the comparison rather than dropping it at the local radius.
  if (cache?.foe && distance(u, cache.foe) > localRadius && !hold) scoreEnemy(cache.foe);
  if (!hold && !best) {
    const enemies = u.faction === FACTIONS.HAN ? engine._activeChu : engine._activeHan;
    for (const e of enemies) scoreEnemy(e);
  }
  u._tacticsChoice = { key, tick: engine.tick, connectivity: engine._connectivityKey, threat: threat?.id, foe: best };
  return best ? unitTarget(u, best) : null;
}

export function fieldBonus(engine, u, e) {
  const stats = UNIT_STATS[u.type];
  let score = 0;
  if (stats.isMounted && !stats.isRanged) {
    if (e.type === UNIT_TYPES.ARCHER || UNIT_STATS[e.type].isArtillery || e.type === UNIT_TYPES.SIEGE_RAM) score += 3.6;
    if (e.type === UNIT_TYPES.SPEARMEN) score -= 7.5;
  }
  if (!stats.isRanged && !stats.isMounted && !stats.isEngine &&
    (u.faction === FACTIONS.HAN ? e._threatensHanBackline : e._threatensChuBackline)) score += 3.6;
  if (stats.isRanged && UNIT_STATS[e.type].isMounted) score += 1.4;
  if (stats.isFoot && u._isOnWall === e._isOnWall) score += .8;
  if (u.faction === FACTIONS.CHU && engine.doctrine.id === 'XIANG_YU_VANGUARD' && e.type === UNIT_TYPES.SIEGE_RAM) score += 3.5;
  if (u.faction === FACTIONS.HAN && e.isCommander) score += 4.5;
  return score;
}

export const GATE_TEMPER_THRESHOLDS = {
  AGGRESSIVE: { maxEnemyRatio: 1.5, minExposedDist: 9.5, pursuerSafeDist: 1.4, maxColumn: 4 },
  SENSEI: { maxEnemyRatio: 1.35, minExposedDist: 9.0, pursuerSafeDist: 1.7, maxColumn: 3 },
  BALANCED: { maxEnemyRatio: 1.15, minExposedDist: 8.5, pursuerSafeDist: 1.8, maxColumn: 3 },
  CAUTIOUS: { maxEnemyRatio: 0.85, minExposedDist: 7.5, pursuerSafeDist: 2.3, maxColumn: 2 },
};

function squadPower(u) {
  const st = UNIT_STATS[u.type];
  const ratio = u.maxHp > 0 ? Math.max(0.15, u.hp / u.maxHp) : 1;
  return ratio * (st?.isMounted ? 1.1 : 1);
}

// Decides whether a defending city gate should open right now.
export function shouldOpenGate(engine, gate, { temper = 'BALANCED', gateKey = null, candidateUnits = null } = {}) {
  const key = gateKey || `${gate.col},${gate.row}`;
  const gx = gate.col + 0.5;
  const gy = gate.row + 0.5;
  const cfg = GATE_TEMPER_THRESHOLDS[temper] || GATE_TEMPER_THRESHOLDS.BALANCED;

  let manualOpen = false;
  let returningCount = 0;
  const returningList = [];
  const nearInside = [];
  engine._forEachNearbyUnit(gx, gy, 6.5, (u) => {
    if (!u.alive || u.fled || u.faction !== FACTIONS.CHU) return;
    const d = Math.hypot(u.x - gx, u.y - gy);
    if (u._wantsGateKey === key && d <= 2.2 && u.manualOverride && u.playerOrder) {
      manualOpen = true;
      return;
    }
    if (u.routed) return;
    const isReturning = u.x < gx + 0.25 && (u._sortieState === 'RETREATING' || u.withdrawal || u.playerOrder?.kind === 'FALL_BACK');
    if (isReturning && d <= 2.6) {
      returningCount++;
      returningList.push(u);
      return;
    }
    if (u.x >= gx - 0.3 && u.aiRole !== 'GARRISON_ARCHER' && !(u._isOnWall ?? engine.isOnWall(u))) {
      nearInside.push(u);
    }
  });
  if (manualOpen) return { open: true, reason: 'MANUAL' };

  let ramWaiting = false;
  const outsideClose = [];
  let enemyPowerNear = 0;
  let pursuerOnHeels = false;
  const exposedCandidates = [];
  const scanR = cfg.minExposedDist;
  engine._forEachNearbyUnit(gx, gy, scanR, (e) => {
    if (!e.alive || e.routed || e.fled || e.concealed || e.faction !== FACTIONS.HAN) return;
    if (engine.watchMode && !engine.ambushSystem.canSee(FACTIONS.CHU, e)) return;
    const d = Math.hypot(e.x - gx, e.y - gy);
    const st = UNIT_STATS[e.type];
    if (e.type === UNIT_TYPES.SIEGE_RAM && d <= 4.5 && e.x <= gx + 0.6) {
      ramWaiting = true;
    }
    if (e.x <= gx + 0.5 && d <= 5.5 && !st?.isRanged) {
      enemyPowerNear += squadPower(e);
      if (d <= 4.2) outsideClose.push(e);
    }
    if (returningCount > 0 && !st?.isRanged && d <= cfg.pursuerSafeDist) {
      pursuerOnHeels = true;
    } else if (returningCount > 0 && !st?.isRanged) {
      for (let i = 0; i < returningList.length; i++) {
        if (Math.hypot(e.x - returningList[i].x, e.y - returningList[i].y) <= 1.35) {
          pursuerOnHeels = true;
          break;
        }
      }
    }
    if ((st?.isRanged || st?.isEngine) && d <= cfg.minExposedDist && e.x <= gx + 0.5) {
      exposedCandidates.push(e);
    }
  });

  if (returningCount > 0) {
    if (!pursuerOnHeels && !ramWaiting) return { open: true, reason: 'RETURN' };
    return { open: false, reason: ramWaiting ? 'RAM_OUTSIDE' : 'PURSUERS_CLOSE' };
  }

  if (ramWaiting) return { open: false, reason: 'RAM_OUTSIDE' };

  const sallyForce = Array.isArray(candidateUnits) && candidateUnits.length > 0
    ? candidateUnits.filter((u) => u.alive && !u.routed && !u.fled && u.aiRole !== 'GARRISON_ARCHER' && !(u._isOnWall ?? engine.isOnWall(u)))
    : nearInside;
  if (sallyForce.length === 0) return { open: false, reason: 'NO_SALLY_FORCE' };

  let sallyPower = 0;
  for (let i = 0; i < sallyForce.length; i++) sallyPower += squadPower(sallyForce[i]);

  if (outsideClose.length >= cfg.maxColumn && enemyPowerNear > sallyPower * cfg.maxEnemyRatio) {
    return { open: false, reason: 'COLUMN_OUTSIDE' };
  }
  if (outsideClose.length > 0 && enemyPowerNear > sallyPower * cfg.maxEnemyRatio) {
    return { open: false, reason: 'OUTNUMBERED' };
  }

  let hasExposed = false;
  for (let i = 0; i < exposedCandidates.length; i++) {
    const tgt = exposedCandidates[i];
    let escorts = 0;
    engine._forEachNearbyUnit(tgt.x, tgt.y, 3.0, (ally) => {
      if (escorts >= 2 || !ally.alive || ally.routed || ally.faction !== FACTIONS.HAN) return;
      if (UNIT_STATS[ally.type]?.isRanged || UNIT_STATS[ally.type]?.isEngine) return;
      escorts++;
    });
    if (escorts < 2) {
      hasExposed = true;
      break;
    }
  }

  if (hasExposed) return { open: true, reason: 'EXPOSED_TARGET' };
  if (outsideClose.length === 0) return { open: true, reason: 'CLEAR' };
  if (outsideClose.length <= Math.max(1, sallyForce.length) && enemyPowerNear <= sallyPower * cfg.maxEnemyRatio) {
    return { open: true, reason: 'FAVORABLE' };
  }
  return { open: false, reason: 'HOLD_GATE' };
}

// Evaluates whether a feigned retreat is justified and returns only eligible baiting squads.
export function evaluateFeignedRetreat(engine, faction, { candidateId = null } = {}) {
  const dir = faction === FACTIONS.HAN ? -1 : 1;
  const enemyFaction = faction === FACTIONS.HAN ? FACTIONS.CHU : FACTIONS.HAN;
  const allies = faction === FACTIONS.HAN ? (engine._activeHan || engine.units) : (engine._activeChu || engine.units);
  const enemies = enemyFaction === FACTIONS.HAN ? (engine._activeHan || engine.units) : (engine._activeChu || engine.units);

  const validEnemies = [];
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (!e.alive || e.routed || e.fled || e.concealed || e.faction !== enemyFaction) continue;
    if (engine.watchMode && !engine.ambushSystem.canSee(faction, e)) continue;
    const st = UNIT_STATS[e.type];
    if (!st || st.isEngine || (st.isRanged && !st.kitesMelee)) continue;
    if (e._isOnWall ?? engine.isOnWall(e)) continue;
    validEnemies.push(e);
  }
  if (!validEnemies.length) return { ok: false, reason: 'NO_PURSUER', baiters: [], followers: [], punishers: [] };

  const baiters = [];
  const followerSet = new Set();
  const baitZones = [];
  for (let i = 0; i < allies.length; i++) {
    const u = allies[i];
    if (!u.alive || u.routed || u.fled || u.dockedWall || u.faction !== faction) continue;
    if (candidateId && u.id !== candidateId) continue;
    const st = UNIT_STATS[u.type];
    if (!st || st.isEngine || (st.isRanged && !st.kitesMelee)) continue;
    if (u._isOnWall ?? engine.isOnWall(u)) continue;
    if (u.aiRole === 'GARRISON_ARCHER' || u.ambushWaiting || u.ambushHidden) continue;

    // Must have room behind to pull back at least 1.8 tiles onto passable terrain.
    const rawDestX = u.x + dir * 2.3;
    const destX = Math.max(1.2, Math.min(GRID_COLS - 1.2, rawDestX));
    if (Math.abs(destX - u.x) < 1.8) continue;
    if (!engine.isTilePassable(Math.floor(destX), Math.floor(u.y), u.type, faction)) continue;
    const midX = u.x + dir * 1.1;
    if (!engine.canStepBetween(u.x, u.y, midX, u.y, u.type, true, faction)) continue;

    let hasFollower = false;
    for (let j = 0; j < validEnemies.length; j++) {
      const e = validEnemies[j];
      const d = Math.hypot(e.x - u.x, e.y - u.y);
      if (d > 3.8) continue;
      if (!engine.canUnitReach(e, u.x, u.y, e.faction === FACTIONS.CHU)) continue;
      const fx = Math.cos(e.facing ?? (e.faction === FACTIONS.HAN ? 0 : Math.PI));
      const fy = Math.sin(e.facing ?? (e.faction === FACTIONS.HAN ? 0 : Math.PI));
      const towardDot = d > 0.05 ? ((u.x - e.x) * fx + (u.y - e.y) * fy) / d : 1;
      const advancing = d <= 2.3 || e._aimId === u.id || towardDot > 0.2;
      if (!advancing) continue;
      if (!engine.canUnitReach(e, destX, u.y, e.faction === FACTIONS.CHU)) continue;
      hasFollower = true;
      followerSet.add(e);
    }
    if (!hasFollower) continue;
    baiters.push(u);
    baitZones.push({ x: destX, y: u.y });
  }
  if (!baiters.length) return { ok: false, reason: 'NO_CONTACT_OR_PURSUER', baiters: [], followers: [], punishers: [] };

  const baiterSet = new Set(baiters);
  const punishers = [];
  for (let i = 0; i < allies.length; i++) {
    const a = allies[i];
    if (!a.alive || a.routed || a.fled || a.faction !== faction || baiterSet.has(a)) continue;
    const st = UNIT_STATS[a.type];
    if (!st || st.isEngine) continue;
    const isAmbush = Boolean(a.ambushHidden || a.ambushWaiting || a.aiRole === 'AMBUSH_RESERVE');
    const isRanged = Boolean(st.isRanged);
    const isFreshFlank = !isRanged && a.hp >= a.maxHp * 0.65;
    if (!isAmbush && !isRanged && !isFreshFlank) continue;
    const reach = isAmbush ? 7.5 : isRanged ? engine.getUnitEffectiveRange(a) + 1.5 : 6.5;
    for (let k = 0; k < baitZones.length; k++) {
      if (Math.hypot(a.x - baitZones[k].x, a.y - baitZones[k].y) <= reach) {
        punishers.push(a);
        break;
      }
    }
  }
  if (!punishers.length) return { ok: false, reason: 'NO_PUNISHER', baiters, followers: [...followerSet], punishers: [] };

  return { ok: true, reason: 'READY', baiters, followers: [...followerSet], punishers };
}
