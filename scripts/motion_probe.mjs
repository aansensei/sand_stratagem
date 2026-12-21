// Counts heading reversals, stop and go toggles and sprite flips per squad, on both board orientations
const root = new URL('../', import.meta.url).href;
const { FACTIONS, UNIT_ORDER } = await import(root + 'js/core/constants.js');
const { buildScenario, createEngine } = await import(root + 'js/sim/scenario.js');
const { draftArmy, placeFormation } = await import(root + 'js/data/armyPresets.js');
const { buildWatchScenario } = await import(root + 'js/ai/watchBattle.js');

const live = (u) => u.alive && !u.routed && !u.fled && !u.dockedWall;
// The walking flag can be delayed or smoothed, so stop and go is also counted from real displacement
const real = { toggles: 0 };
const sum = { seconds: 0, moving: 0, reversals: 0, toggles: 0, flips: 0, pingpong: 0 };
const why = {};
const sources = {};

function run(engine) {
  const state = new Map();
  const select = engine.selectTarget.bind(engine);
  const seen = new Map();
  let current = null; const way = new Map(), target = new Map();
  engine.selectTarget = (u) => { current = u.id; const t = select(u); seen.set(u.id, t); const id = t ? t.kind + (t.unit?.id ?? '') : 'none'; const old = target.get(u.id); target.set(u.id, { id, changed: old && old.id !== id ? engine.tick : old?.changed ?? -99 }); return t; };
  const next = engine.findNextWaypoint.bind(engine);
  engine.findNextWaypoint = (x, y, ...rest) => { const wp = next(x, y, ...rest); if (wp && current !== null) { const dx = wp.x - x, dy = wp.y - y, old = way.get(current); way.set(current, { dx, dy, flipped: old && old.dx * dx + old.dy * dy < 0 ? engine.tick : old?.flipped ?? -99 }); } return wp; };
  while (!engine.finished && engine.tick < 5400) {
    engine.stepTick();
    for (const u of engine.units) {
      if (!live(u)) continue;
      const s = state.get(u.id) || { dx: 0, dy: 0, moving: false, mirrored: null, trail: [], lastFlip: -99 };
      sum.seconds += 1 / 30;
      const dx = u.x - u.prevX, dy = u.y - u.prevY, len = Math.hypot(dx, dy);
      const stepping = len > 0.004;
      if (s.stepping !== undefined && stepping !== s.stepping) real.toggles++;
      s.stepping = stepping;
      const moving = Boolean(u.isMoving);
      if (moving !== s.moving) sum.toggles++;
      s.moving = moving;
      if (len > 0.004) {
        sum.moving += 1 / 30;
        if (s.dx * dx + s.dy * dy < -0.5 * len * Math.hypot(s.dx, s.dy)) {
          sum.reversals++;
          const t = seen.get(u.id);
          const source = engine.tick - (target.get(u.id)?.changed ?? -99) <= 2 ? 'target changed' : engine.tick - (way.get(u.id)?.flipped ?? -99) <= 2 ? 'path point jumped back' : 'pushed by crowd';
          sources[source] = (sources[source] || 0) + 1;
          const key = `${t ? t.kind : 'none'}${t?.kind === 'UNIT' ? (t.dist <= engine.getUnitEffectiveRange(u) ? ' in range' : ' far') : ''}${u._detour && engine.tick < u._detour.until ? ' detour' : ''}${u.isMoving ? '' : ' separation'}`;
          why[key] = (why[key] || 0) + 1;
        }
        s.dx = dx; s.dy = dy;
      }
      const facing = u.facing ?? (u.faction === FACTIONS.HAN ? 0 : Math.PI);
      const mirrored = Math.cos(facing) < -0.35;
      if (s.mirrored !== null && mirrored !== s.mirrored) {
        sum.flips++;
        if (engine.tick - s.lastFlip < 20) sum.pingpong++;
        s.lastFlip = engine.tick;
      }
      s.mirrored = mirrored;
      state.set(u.id, s);
    }
  }
}

for (const seed of ['SK-1', 'SK-2', 'SK-3']) {
  const { stage, doctrine, chuPlan } = buildScenario('skirmish', seed);
  const counts = draftArmy(stage.playerGold, stage.playerProvisions, undefined, 'BALANCED');
  const units = [];
  for (const type of UNIT_ORDER) for (let i = 0; i < (counts[type] || 0); i++) units.push({ id: 'h' + units.length, faction: FACTIONS.HAN, type, col: 0, row: 0 });
  run(createEngine({ stage, doctrine, seed, hanDeployments: placeFormation(stage, units, 'LINE', 'HAN'), chuDeployments: chuPlan.placements }));
}
for (const [a, b, seed] of [['BALANCED', 'BALANCED', 'W-1'], ['AGGRESSIVE', 'CAUTIOUS', 'W-2'], ['SENSEI', 'BALANCED', 'W-3']]) {
  run(createEngine(buildWatchScenario({ attackerTemper: a, enemyTemper: b }, seed)));
}
const per = (n) => +(n / sum.seconds * 60).toFixed(1);
console.log('per squad minute: reversals', per(sum.reversals), '| stop/go', per(sum.toggles), '| sprite flips', per(sum.flips), '| flips within 0.7s', per(sum.pingpong));
console.log('reversal causes', Object.entries(why).sort((a, b) => b[1] - a[1]).slice(0, 7));
console.log('reversal sources', sources);
console.log('by real position: stop/go', per(real.toggles));
