// The watch commanders' neural network. It reads the battle as the commander sees it and picks a play,
// whether to hold back a ready stratagem, and whether to call reserves early. Weights come from trainCommander.mjs.
import { FACTIONS, UNIT_STATS, UNIT_TYPES } from '../core/constants.js';

export const COMMANDER_PLAYS = ['DEFAULT', 'FOCUS', 'ASSAULT', 'FLANK', 'REGROUP'];
export const COMMANDER_INPUTS = [
  'attacking', 'ownLeft', 'edge', 'ownHp', 'foeHp', 'ownMorale', 'apart', 'contact', 'ownRiders',
  'ownShooters', 'foeRiders', 'foeShooters', 'foeSpears', 'exposedShooters', 'gatesDown', 'flagThreat', 'elapsed',
];
const INPUTS = COMMANDER_INPUTS.length;
const HIDDEN = 10;
const OUTPUTS = COMMANDER_PLAYS.length + 2;
const OUTPUT_AT = (INPUTS + 1) * HIDDEN;
export const COMMANDER_SIZE = OUTPUT_AT + (HIDDEN + 1) * OUTPUTS;

// Hidden weights start random and output weights at zero, so an untrained commander follows the written rules
export function startCommander(gauss) {
  return Array.from({ length: COMMANDER_SIZE }, (_, i) => (i < OUTPUT_AT ? gauss() * 0.7 : 0));
}

export function makeCommanderBrain(genome) {
  return { net: Float64Array.from({ length: COMMANDER_SIZE }, (_, i) => Math.max(-4, Math.min(4, genome[i] ?? 0))) };
}

export function thinkCommander(brain, inputs) {
  const { net } = brain;
  const hidden = new Float64Array(HIDDEN);
  for (let h = 0, at = 0; h < HIDDEN; h++, at += INPUTS + 1) {
    let sum = net[at + INPUTS];
    for (let i = 0; i < INPUTS; i++) sum += net[at + i] * inputs[i];
    hidden[h] = Math.tanh(sum);
  }
  return Array.from({ length: OUTPUTS }, (_, o) => {
    const at = OUTPUT_AT + o * (HIDDEN + 1);
    let sum = net[at + HIDDEN];
    for (let h = 0; h < HIDDEN; h++) sum += net[at + h] * hidden[h];
    return Math.tanh(sum);
  });
}

const share = (list, test) => (list.length ? list.filter(test).length / list.length : 0);
const mean = (list, value) => (list.length ? list.reduce((n, u) => n + value(u), 0) / list.length : 0);
const strength = (list) => list.reduce((n, u) => n + UNIT_STATS[u.type].atk * (u.hp / u.maxHp), 0);
const middle = (list) => ({ x: mean(list, (u) => u.x), y: mean(list, (u) => u.y) });
const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Shooters with fewer than two blade squads beside them
export function exposedShooters(seen) {
  return seen.filter((u) => UNIT_STATS[u.type].isRanged && seen.filter((o) => !UNIT_STATS[o.type].isRanged && apart(o, u) < 3).length < 2);
}

export function commanderInputs(engine, faction, own, seen) {
  const flag = { x: engine.stage.flagPos.col + 0.5, y: engine.stage.flagPos.row + 0.5 };
  const attacking = faction === FACTIONS.HAN;
  const gates = engine.stage.gates;
  const mine = strength(own);
  const theirs = strength(seen);
  return [
    attacking ? 1 : 0,
    own.length / Math.max(1, engine.initialCounts[faction]),
    mine / Math.max(1, mine + theirs),
    mean(own, (u) => u.hp / u.maxHp),
    mean(seen, (u) => u.hp / u.maxHp),
    mean(own, (u) => u.morale / u.maxMorale),
    seen.length && own.length ? Math.min(1, apart(middle(own), middle(seen)) / 12) : 1,
    share(own, (u) => seen.some((e) => apart(u, e) < 2.5)),
    share(own, (u) => UNIT_STATS[u.type].isMounted),
    share(own, (u) => UNIT_STATS[u.type].isRanged),
    share(seen, (u) => UNIT_STATS[u.type].isMounted),
    share(seen, (u) => UNIT_STATS[u.type].isRanged),
    share(seen, (u) => u.type === UNIT_TYPES.SPEARMEN),
    Math.min(1, exposedShooters(seen).length / 4),
    gates.length ? gates.filter((g) => g.breached).length / gates.length : 1,
    (attacking ? own : seen).some((u) => apart(u, flag) < 5) ? 1 : 0,
    Math.min(1, engine.elapsed / 180),
  ];
}
