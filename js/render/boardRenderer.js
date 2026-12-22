// War table renderer: projects the 14x9 grid onto the view (turned a quarter in tall views),
// paints the static landscape from the stage map, and draws the live gate, flag and markers.

import { CAPTURE, FACTIONS, GRID_COLS, GRID_ROWS, HAN_DEPLOY_MAX_COL, TERRAIN } from '../core/constants.js';
import {
  CHU,
  GOLD,
  HAN,
  INK,
  OCHRE,
  PAPER,
  between,
  brush,
  gate,
  hill,
  oval,
  paper,
  peak,
  pine,
  rampart,
  rand,
  reseed,
  river,
  rock,
  tent,
  tower,
  tuft,
  vignette,
  wash,
} from './ink.js';
import { makeSprite } from './figures.js';

export function createProjection(width, height) {
  const narrow = Math.min(width, height) < 520;
  const margin = narrow ? { x: 4, top: 8, bottom: 8 } : { x: 20, top: Math.min(96, height * 0.12), bottom: 28 };
  const usableH = height - margin.top - margin.bottom;
  const fit = (across, down) => Math.min((width - margin.x * 2) / across, usableH / down);
  const portrait = fit(GRID_ROWS, GRID_COLS) > fit(GRID_COLS, GRID_ROWS) * 1.04;
  const across = portrait ? GRID_ROWS : GRID_COLS;
  const down = portrait ? GRID_COLS : GRID_ROWS;
  const c = Math.max(8, fit(across, down));
  const ox = (width - c * across) / 2;
  const oy = margin.top + (usableH - c * down) / 2;

  const point = (x, y) => (portrait ? [ox + y * c, oy + (GRID_COLS - x) * c] : [ox + x * c, oy + y * c]);
  const toGrid = (px, py) =>
    portrait ? { x: GRID_COLS - (py - oy) / c, y: (px - ox) / c } : { x: (px - ox) / c, y: (py - oy) / c };
  const cellAt = (px, py) => {
    const { x, y } = toGrid(px, py);
    const col = Math.floor(x);
    const row = Math.floor(y);
    if (col < 0 || col >= GRID_COLS || row < 0 || row >= GRID_ROWS) return null;
    return { col, row, x, y };
  };

  return {
    width,
    height,
    portrait,
    compact: narrow,
    c,
    point,
    toGrid,
    cellAt,
    center: (col, row) => point(col + 0.5, row + 0.5),
    // Horizontal screen component of a grid heading, used to mirror figures.
    screenX: (angle) => (portrait ? Math.sin(angle) : Math.cos(angle)),
    screenY: (angle) => (portrait ? -Math.cos(angle) : Math.sin(angle)),
    corners: (c0, r0, c1, r1) => [point(c0, r0), point(c1, r0), point(c1, r1), point(c0, r1)],
  };
}

const isWallish = (grid, col, row) => grid[row]?.[col] === TERRAIN.WALL;

// Orders wall cells into polylines so each stretch of rampart is one continuous stroke.
function wallChains(grid) {
  const key = (col, row) => `${col},${row}`;
  const cells = new Map();
  grid.forEach((line, row) => line.forEach((terrain, col) => terrain === TERRAIN.WALL && cells.set(key(col, row), { col, row, links: [] })));

  const link = (a, b) => {
    a.links.push(b);
    b.links.push(a);
  };
  for (const cell of cells.values()) {
    const { col, row } = cell;
    for (const [dx, dy] of [[1, 0], [0, 1]]) {
      const next = cells.get(key(col + dx, row + dy));
      if (next) link(cell, next);
    }
    for (const dx of [1, -1]) {
      const next = cells.get(key(col + dx, row + 1));
      if (next && !isWallish(grid, col + dx, row) && !isWallish(grid, col, row + 1)) link(cell, next);
    }
  }

  const used = new Set();
  const edge = (a, b) => [key(a.col, a.row), key(b.col, b.row)].sort().join('|');
  const walk = (start) => {
    const chain = [start];
    let current = start;
    for (;;) {
      const next = current.links.find((n) => !used.has(edge(current, n)));
      if (!next) return chain;
      used.add(edge(current, next));
      chain.push(next);
      current = next;
    }
  };

  const chains = [];
  const ordered = [...cells.values()].sort((a, b) => a.links.length - b.links.length);
  for (const cell of ordered) {
    if (!cell.links.length) chains.push([cell]);
    while (cell.links.some((n) => !used.has(edge(cell, n)))) chains.push(walk(cell));
  }
  return chains;
}

// Chain ends reach toward an adjacent gate or the map edge; free ends receive a watchtower.
function rampartPath(grid, chain) {
  const points = chain.map(({ col, row }) => [col + 0.5, row + 0.5]);
  const towers = [];
  const reach = (cell, index) => {
    const { col, row } = cell;
    const gateSide = [[0, -1], [0, 1], [-1, 0], [1, 0]].find(([dx, dy]) => grid[row + dy]?.[col + dx] === TERRAIN.GATE);
    let extension = null;
    if (gateSide) extension = [col + 0.5 + gateSide[0] * 0.55, row + 0.5 + gateSide[1] * 0.55];
    else if (row === 0 && chain.length > 1 && chain[index === 0 ? 1 : chain.length - 2].row !== row) extension = [col + 0.5, -0.1];
    else if (row === GRID_ROWS - 1 && chain.length > 1 && chain[index === 0 ? 1 : chain.length - 2].row !== row) extension = [col + 0.5, GRID_ROWS + 0.1];
    else if (chain[index].links.length === 1) towers.push({ col, row });
    if (extension) index === 0 ? points.unshift(extension) : points.push(extension);
  };
  const first = chain[0];
  const last = chain[chain.length - 1];
  reach(last, chain.length - 1);
  if (chain.length > 1) reach(first, 0);
  if (points.length === 1) points.push([points[0][0] + 0.01, points[0][1] + 0.4]);
  return { points, towers };
}

// Groups touching water cells and traces one spine through each body of water.
function waterSpines(grid) {
  const wet = (col, row) => grid[row]?.[col] === TERRAIN.RIVER || grid[row]?.[col] === TERRAIN.FORD;
  const seen = new Set();
  const spines = [];
  for (let row = 0; row < GRID_ROWS; row++) {
    for (let col = 0; col < GRID_COLS; col++) {
      if (!wet(col, row) || seen.has(`${col},${row}`)) continue;
      const body = [];
      const queue = [[col, row]];
      seen.add(`${col},${row}`);
      while (queue.length) {
        const [x, y] = queue.pop();
        body.push([x, y]);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            const nx = x + dx;
            const ny = y + dy;
            if (wet(nx, ny) && !seen.has(`${nx},${ny}`)) {
              seen.add(`${nx},${ny}`);
              queue.push([nx, ny]);
            }
          }
        }
      }
      const xs = body.map((p) => p[0]);
      const ys = body.map((p) => p[1]);
      const tall = Math.max(...ys) - Math.min(...ys) >= Math.max(...xs) - Math.min(...xs);
      const main = tall ? 1 : 0;
      const cross = tall ? 0 : 1;
      const from = Math.min(...body.map((p) => p[main]));
      const to = Math.max(...body.map((p) => p[main]));
      const spine = [];
      for (let k = from; k <= to; k++) {
        const slice = body.filter((p) => p[main] === k);
        if (!slice.length) continue;
        const mean = slice.reduce((sum, p) => sum + p[cross], 0) / slice.length + 0.5 + between(-0.12, 0.12);
        spine.push(tall ? [mean, k + 0.5] : [k + 0.5, mean]);
      }
      const extend = (point, delta) => (tall ? [point[0] + between(-0.15, 0.15), point[1] + delta] : [point[0] + delta, point[1] + between(-0.15, 0.15)]);
      spine.unshift(extend(spine[0], -0.62));
      spine.push(extend(spine[spine.length - 1], 0.62));
      spines.push(spine);
    }
  }
  return spines;
}

// Paints everything that never changes during a battle.
export function paintTerrain(g, stage, proj, key) {
  const { width: w, height: h, c, portrait, compact } = proj;
  const { grid } = stage;
  const towardHan = portrait ? [0, 1] : [-1, 0];
  const top = Math.min(proj.point(0, 0)[1], proj.point(GRID_COLS, 0)[1]);

  reseed(key, 'paper');
  paper(g, w, h);

  reseed(key, 'zones');
  const firstWall = Math.min(GRID_COLS - 3, ...stage.gates.map((gt) => gt.col));
  wash(g, proj.corners(0, 0.05, HAN_DEPLOY_MAX_COL + 1, GRID_ROWS - 0.05), HAN, 0.1, 6, 0.08);
  wash(g, proj.corners(firstWall + 0.6, 0.1, GRID_COLS, GRID_ROWS - 0.1), OCHRE, 0.24, 8, 0.1);
  for (let i = 0; i < 26; i++) {
    const [x, y] = proj.point(between(0.5, GRID_COLS - 0.5), between(0.5, GRID_ROWS - 0.5));
    wash(g, oval(x, y, c * between(0.5, 1.5), c * between(0.25, 0.7)), i % 2 ? OCHRE : '122,126,92', between(0.05, 0.12), 6, 0.6);
  }

  if (!compact && top > 48) {
    reseed(key, 'peaks');
    peak(g, w * 0.34, top + c * 0.1, c * 3.4, c * 0.9, 0.26);
    peak(g, w * 0.66, top + c * 0.06, c * 3.2, c * 0.85, 0.24);
    peak(g, w * 0.14, top + c * 0.3, c * 4.4, c * 1.4, 0.46);
    peak(g, w * 0.87, top + c * 0.34, c * 4.8, c * 1.55, 0.5);
    wash(g, oval(w / 2, top + c * 0.16, w * 0.55, c * 0.4), '238,230,210', 0.92, 10, 0.3);
  }

  reseed(key, 'grass');
  for (let i = 0; i < 90; i++) {
    const [x, y] = proj.point(rand() * GRID_COLS, rand() * GRID_ROWS);
    tuft(g, x, y, c * 0.2);
  }
  for (let i = 0; i < 14; i++) {
    const col = Math.floor(rand() * GRID_COLS);
    const row = Math.floor(rand() * GRID_ROWS);
    if (grid[row][col] !== TERRAIN.PLAIN) continue;
    const [x, y] = proj.center(col, row);
    rock(g, x + between(-0.4, 0.4) * c, y + between(0.2, 0.45) * c, c * between(0.12, 0.22));
  }

  reseed(key, 'water');
  for (const spine of waterSpines(grid)) river(g, spine.map(([x, y]) => proj.point(x, y)), c, towardHan);
  grid.forEach((line, row) =>
    line.forEach((terrain, col) => {
      if (terrain !== TERRAIN.FORD) return;
      reseed(key, 'ford', col, row);
      const [x, y] = proj.center(col, row);
      wash(g, oval(x, y, c * 0.52, c * 0.34), '206,190,156', 0.82, 8, 0.4);
      for (let i = 0; i < 4; i++) {
        const step = (i - 1.5) * c * 0.3;
        const [sx, sy] = portrait ? [x + between(-0.08, 0.08) * c, y - step] : [x + step, y + between(-0.08, 0.08) * c];
        rock(g, sx, sy + c * 0.08, c * between(0.2, 0.28));
      }
    })
  );

  // Moats, wall stairs, and rubble patches.
  grid.forEach((line, row) =>
    line.forEach((terrain, col) => {
      if (terrain === TERRAIN.MOAT) {
        reseed(key, 'moat', col, row);
        const [x, y] = proj.center(col, row);
        wash(g, oval(x, y, c * 0.48, c * 0.42), '48,68,78', 0.56, 5, 0.3);
        g.strokeStyle = `rgba(${INK},0.34)`;
        g.lineWidth = Math.max(1.2, c * 0.035);
        g.strokeRect(x - c * 0.42, y - c * 0.42, c * 0.84, c * 0.84);
      } else if (terrain === TERRAIN.STAIRS) {
        const [x, y] = proj.center(col, row);
        wash(g, oval(x, y, c * 0.42, c * 0.38), '136,123,105', 0.48, 4, 0.2);
        g.strokeStyle = `rgba(${INK},0.46)`;
        g.lineWidth = Math.max(1.4, c * 0.04);
        for (let s = -2; s <= 2; s++) {
          const sy = y + s * c * 0.12;
          g.beginPath();
          g.moveTo(x - c * 0.28, sy);
          g.lineTo(x + c * 0.28, sy);
          g.stroke();
        }
      } else if (terrain === TERRAIN.RUBBLE) {
        reseed(key, 'rubble', col, row);
        const [x, y] = proj.center(col, row);
        wash(g, oval(x, y, c * 0.44, c * 0.36), '126,112,96', 0.45, 5, 0.3);
        for (let i = 0; i < 4; i++) {
          rock(g, x + between(-0.26, 0.26) * c, y + between(-0.22, 0.22) * c, c * between(0.14, 0.22));
        }
      }
    })
  );

  // Faint corner ticks mark the cells without boxing them in.
  g.strokeStyle = `rgba(${INK},0.16)`;
  g.lineWidth = 1;
  g.beginPath();
  for (let col = 0; col <= GRID_COLS; col++) {
    for (let row = 0; row <= GRID_ROWS; row++) {
      const [x, y] = proj.point(col, row);
      g.moveTo(x - 3, y);
      g.lineTo(x + 3, y);
      g.moveTo(x, y - 3);
      g.lineTo(x, y + 3);
    }
  }
  g.stroke();

  const towers = [];
  reseed(key, 'walls');
  for (const chain of wallChains(grid)) {
    const path = rampartPath(grid, chain);
    towers.push(...path.towers);
    rampart(g, path.points.map(([x, y]) => proj.point(x, y)), c, towardHan);
  }

  const cover = [];
  grid.forEach((line, row) =>
    line.forEach((terrain, col) => {
      if (terrain === TERRAIN.FOREST || terrain === TERRAIN.HILL) cover.push({ terrain, col, row });
    })
  );
  cover.push(...towers.map(({ col, row }) => ({ terrain: 'TOWER', col, row })));
  cover.sort((a, b) => proj.center(a.col, a.row)[1] - proj.center(b.col, b.row)[1]);

  for (const { terrain, col, row } of cover) {
    reseed(key, terrain, col, row);
    const [x, y] = proj.center(col, row);
    if (terrain === TERRAIN.HILL) hill(g, x, y, c);
    else if (terrain === 'TOWER') tower(g, x, y, c);
    else {
      wash(g, oval(x, y + c * 0.18, c * 0.52, c * 0.34), '96,108,84', 0.26, 6, 0.5);
      pine(g, x - c * between(0.24, 0.34), y + c * between(0.02, 0.16), c * between(0.52, 0.74));
      pine(g, x + c * between(0.22, 0.34), y + c * between(-0.08, 0.08), c * between(0.44, 0.64));
      pine(g, x + c * between(-0.06, 0.12), y + c * between(0.4, 0.48), c * between(0.46, 0.6));
    }
  }

  const flag = stage.flagPos;
  reseed(key, 'camp');
  const [fx, fy] = proj.center(flag.col, flag.row);
  tent(g, fx, fy, c);

  vignette(g, w, h, 0.22);
}

const gateSprites = new Map();

function gateSprite(c, density, breached) {
  const id = `${Math.round(c)}|${density.toFixed(2)}|${breached}`;
  if (!gateSprites.has(id)) {
    if (gateSprites.size > 8) gateSprites.clear();
    gateSprites.set(
      id,
      makeSprite(c * 2.4, density, (g) => {
        reseed('gate', breached);
        gate(g, c * 1.2, c * 1.4, c, { breached });
      })
    );
  }
  return gateSprites.get(id);
}

// Live siege geometry: collapsed wall rubble, wall cracks, moat bridges, ladders, and artillery stones.
export function drawSiegeObjects(g, engine, proj, time, alpha = 1) {
  if (!engine) return;
  const { c } = proj;

  // Bridged or partially filled moats
  if (engine.moats) {
    for (const m of engine.moats.values()) {
      const [x, y] = proj.center(m.col, m.row);
      if (m.bridged) {
        g.fillStyle = '#9b7b4f';
        g.strokeStyle = `rgba(${INK},0.75)`;
        g.lineWidth = Math.max(1.2, c * 0.03);
        g.fillRect(x - c * 0.42, y - c * 0.3, c * 0.84, c * 0.6);
        g.strokeRect(x - c * 0.42, y - c * 0.3, c * 0.84, c * 0.6);
        for (let p = -0.26; p <= 0.28; p += 0.18) {
          g.beginPath();
          g.moveTo(x + p * c, y - c * 0.3);
          g.lineTo(x + p * c, y + c * 0.3);
          g.stroke();
        }
      } else if (m.fillProgress > 0.02) {
        const ratio = Math.min(1, m.fillProgress / (m.fillNeeded || 2.5));
        g.fillStyle = 'rgba(182,155,112,0.85)';
        g.fillRect(x - c * 0.36, y + c * 0.3, c * 0.72 * ratio, c * 0.12);
      }
    }
  }

  // Collapsed wall rubble overlays and active wall damage cracks
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let col = 0; col < GRID_COLS; col++) {
      if (engine.stage.grid[r][col] === TERRAIN.RUBBLE && !engine.walls.has(`${col},${r}`)) {
        const wKey = `${col},${r}`;
        const [x, y] = proj.center(col, r);
        // Paint rubble patch if tile originally held a wall or tower
        g.fillStyle = '#cfc0a2';
        g.beginPath();
        g.ellipse(x, y, c * 0.48, c * 0.42, 0, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = '#7c6e5f';
        for (let i = 0; i < 4; i++) {
          const ox = ((i % 2) * 2 - 1) * c * 0.18;
          const oy = (i < 2 ? -1 : 1) * c * 0.14;
          g.beginPath();
          g.arc(x + ox, y + oy, c * 0.1, 0, Math.PI * 2);
          g.fill();
        }
        void wKey;
      }
    }
  }
  if (engine.walls) {
    for (const w of engine.walls.values()) {
      const ratio = w.hp / (w.maxHp || 420);
      if (ratio >= 0.96) continue;
      const [x, y] = proj.center(w.col, w.row);
      g.strokeStyle = `rgba(${INK},${0.55 + (1 - ratio) * 0.4})`;
      g.lineWidth = Math.max(1.5, c * 0.045);
      g.beginPath();
      g.moveTo(x - c * 0.28, y - c * 0.24);
      g.lineTo(x + c * 0.04, y + c * 0.03);
      g.lineTo(x + c * 0.26, y - c * 0.1);
      if (ratio < 0.65) {
        g.moveTo(x + c * 0.04, y + c * 0.03);
        g.lineTo(x - c * 0.16, y + c * 0.3);
        g.moveTo(x - c * 0.22, y + c * 0.12);
        g.lineTo(x + c * 0.18, y + c * 0.24);
      }
      if (ratio < 0.32) {
        g.moveTo(x - c * 0.06, y - c * 0.34);
        g.lineTo(x + c * 0.12, y + c * 0.34);
        g.moveTo(x + c * 0.26, y + c * 0.08);
        g.lineTo(x - c * 0.3, y - c * 0.04);
      }
      g.stroke();
    }
  }

  // Defender wall ballistae / engines
  if (engine.wallEngines) {
    for (const eng of engine.wallEngines) {
      if (!eng.alive) continue;
      const [x, y] = proj.center(eng.col, eng.row);
      g.save();
      g.strokeStyle = `rgb(${CHU})`;
      g.lineWidth = Math.max(2, c * 0.055);
      g.beginPath();
      g.arc(x, y - c * 0.12, c * 0.16, 0, Math.PI * 2);
      g.stroke();
      g.beginPath();
      g.moveTo(x - c * 0.22, y - c * 0.12);
      g.lineTo(x + c * 0.08, y - c * 0.12);
      g.stroke();
      g.restore();
    }
  }

  // Active scaling ladders
  if (engine.ladders) {
    for (const l of engine.ladders) {
      if (!l.active) continue;
      const [fx, fy] = proj.center(l.fromCol, l.fromRow);
      const [tx, ty] = proj.center(l.col, l.row);
      const mx = fx + (tx - fx) * 0.15;
      const my = fy + (ty - fy) * 0.15;
      const dx = tx - mx;
      const dy = ty - my;
      const len = Math.hypot(dx, dy) || 1;
      const nx = (-dy / len) * c * 0.12;
      const ny = (dx / len) * c * 0.12;
      g.save();
      g.strokeStyle = '#6a4626';
      g.lineWidth = Math.max(2, c * 0.055);
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(mx + nx, my + ny);
      g.lineTo(tx + nx, ty + ny);
      g.moveTo(mx - nx, my - ny);
      g.lineTo(tx - nx, ty - ny);
      for (let s = 0.2; s <= 0.85; s += 0.2) {
        const rx = mx + dx * s;
        const ry = my + dy * s;
        g.moveTo(rx + nx, ry + ny);
        g.lineTo(rx - nx, ry - ny);
      }
      g.stroke();
      const climberNear = engine.units.some(
        (u) => u.alive && !u.routed && u.faction === FACTIONS.HAN && Math.hypot(u.x - (l.fromCol + 0.5), u.y - (l.fromRow + 0.5)) <= 1.25
      );
      if (climberNear) {
        const climbS = (time * 1.4) % 1;
        g.fillStyle = `rgb(${HAN})`;
        g.beginPath();
        g.arc(mx + dx * climbS, my + dy * climbS, c * 0.08, 0, Math.PI * 2);
        g.fill();
      }
      if (l.pushProgress > 0.05) {
        g.strokeStyle = `rgb(${CHU})`;
        g.lineWidth = Math.max(2.5, c * 0.06);
        g.beginPath();
        g.arc(tx, ty, c * 0.24, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * l.pushProgress);
        g.stroke();
      }
      g.restore();
    }
  }

  // Docked Siege Tower drawbridges
  for (const u of engine.units) {
    if (!u.alive || u.routed || !u.dockedWall) continue;
    const [fx, fy] = proj.point(u.x, u.y);
    const [tx, ty] = proj.center(u.dockedWall.col, u.dockedWall.row);
    g.save();
    g.strokeStyle = '#5c3d22';
    g.lineWidth = Math.max(5, c * 0.2);
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(fx, fy);
    g.lineTo(tx, ty);
    g.stroke();
    g.restore();
  }

  // Defender active sortie and planned withdrawal arrows
  for (const u of engine.units) {
    if (!u.alive || u.routed) continue;
    let tx = null;
    let ty = null;
    let isWithdrawal = false;
    if (u.withdrawal) {
      tx = u.withdrawal.x;
      ty = u.withdrawal.y;
      isWithdrawal = true;
    } else if (u._sortieState === 'ATTACKING' && u._sortieTargetId) {
      const tgt = engine.units.find((e) => e.id === u._sortieTargetId && e.alive);
      if (tgt) {
        tx = tgt.x;
        ty = tgt.y;
      }
    }
    if (tx == null) continue;
    const [sx, sy] = proj.point(u.x, u.y);
    const [ex, ey] = proj.point(tx, ty);
    const distPx = Math.hypot(ex - sx, ey - sy);
    if (distPx < 4) continue;
    g.save();
    const color = isWithdrawal
      ? u.faction === FACTIONS.HAN ? `rgba(${HAN},0.85)` : `rgba(${GOLD},0.9)`
      : `rgba(${CHU},0.55)`;
    g.strokeStyle = color;
    g.fillStyle = color;
    g.lineWidth = Math.max(isWithdrawal ? 2.1 : 1.5, c * (isWithdrawal ? 0.055 : 0.045));
    g.setLineDash([c * 0.16, c * 0.1]);
    g.beginPath();
    g.moveTo(sx, sy);
    g.lineTo(ex, ey);
    g.stroke();
    if (isWithdrawal) {
      g.setLineDash([]);
      const ang = Math.atan2(ey - sy, ex - sx);
      const head = Math.max(6, c * 0.22);
      g.beginPath();
      g.moveTo(ex, ey);
      g.lineTo(ex - head * Math.cos(ang - 0.45), ey - head * Math.sin(ang - 0.45));
      g.lineTo(ex - head * Math.cos(ang + 0.45), ey - head * Math.sin(ang + 0.45));
      g.closePath();
      g.fill();
    }
    g.restore();
  }

  // Flying Trebuchet stones & heavy parapet bolts
  if (engine.projectiles) {
    for (const p of engine.projectiles) {
      const x = p.prevX !== undefined ? p.prevX + (p.x - p.prevX) * alpha : p.x;
      const y = p.prevY !== undefined ? p.prevY + (p.y - p.prevY) * alpha : p.y;
      const [px, py] = proj.point(x, y);
      const t = Math.max(0, Math.min(1, p.progress));
      const arcLift = p.kind === 'STONE' ? 4 * t * (1 - t) * c * 1.45 : 4 * t * (1 - t) * c * 0.45;
      // Ground shadow
      g.fillStyle = `rgba(${INK},0.22)`;
      g.beginPath();
      g.ellipse(px, py + c * 0.06, c * (p.kind === 'STONE' ? 0.16 : 0.1), c * 0.07, 0, 0, Math.PI * 2);
      g.fill();
      // Projectile body
      g.save();
      g.translate(px, py - arcLift);
      if (p.kind === 'STONE') {
        g.fillStyle = '#574e46';
        g.strokeStyle = `rgb(${INK})`;
        g.lineWidth = Math.max(1.4, c * 0.04);
        g.beginPath();
        g.arc(0, 0, c * 0.14, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      } else {
        const ang = Math.atan2(p.toY - p.fromY, p.toX - p.fromX);
        g.rotate(ang);
        g.strokeStyle = `rgb(${CHU})`;
        g.lineWidth = Math.max(2.2, c * 0.065);
        g.beginPath();
        g.moveTo(-c * 0.2, 0);
        g.lineTo(c * 0.2, 0);
        g.stroke();
      }
      g.restore();
    }
  }
  void time;
}

// Gates stand above the cached terrain so their state and health stay live.
export function drawGates(g, gates, proj, density) {
  const { c } = proj;
  for (const gt of gates) {
    const [x, y] = proj.center(gt.col, gt.row);
    // A gate swung open for a sally is drawn faint, with a gold arc that shrinks until it shuts.
    const open = !gt.breached && gt.sallyOpenTimer > 0;
    g.globalAlpha = open ? 0.45 : 1;
    g.drawImage(gateSprite(c, density, gt.breached), x - c * 1.2, y - c * 1.4, c * 2.4, c * 2.4);
    g.globalAlpha = 1;
    if (gt.breached) continue;
    if (open) {
      g.strokeStyle = `rgb(${GOLD})`;
      g.lineWidth = Math.max(2.5, c * 0.07);
      g.beginPath();
      g.arc(x, y, c * 0.56, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * gt.sallyOpenTimer) / 3);
      g.stroke();
    }
    const ratio = Math.max(0, Math.min(1, gt.hp / gt.maxHp));
    g.lineCap = 'round';
    g.lineWidth = Math.max(4, c * 0.11);
    g.strokeStyle = `rgba(${INK},0.75)`;
    g.beginPath();
    g.moveTo(x - c * 0.5, y + c * 0.72);
    g.lineTo(x + c * 0.5, y + c * 0.72);
    g.stroke();
    if (ratio > 0) {
      g.lineWidth = Math.max(2.5, c * 0.07);
      g.strokeStyle = `rgb(${CHU})`;
      g.beginPath();
      g.moveTo(x - c * 0.5, y + c * 0.72);
      g.lineTo(x - c * 0.5 + c * ratio, y + c * 0.72);
      g.stroke();
    }
  }
}

function drawStrongpointCircle(g, proj, gx, gy, radiusTiles, ratio, state, baseColor = CHU) {
  const { c } = proj;
  const [fx, fy] = proj.point(gx, gy);
  const radius = c * radiusTiles;
  const contested = state === 'CONTESTED';
  g.save();
  g.beginPath();
  g.arc(fx, fy, radius, 0, Math.PI * 2);
  g.fillStyle = `rgba(${state === 'TAKING' ? HAN : baseColor},0.11)`;
  g.fill();
  g.setLineDash([c * 0.22, c * 0.16]);
  g.lineWidth = Math.max(1.5, c * 0.045);
  g.strokeStyle = contested ? `rgb(${GOLD})` : `rgba(${baseColor},0.72)`;
  g.stroke();
  g.setLineDash([]);
  if (ratio > 0) {
    g.beginPath();
    g.arc(fx, fy, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, ratio));
    g.lineWidth = Math.max(4, c * 0.14);
    g.lineCap = 'round';
    g.strokeStyle = `rgb(${contested ? GOLD : HAN})`;
    g.stroke();

    // Horizontal progress bar beneath the strongpoint center
    const bw = c * 1.1;
    const bh = Math.max(3, c * 0.09);
    const bx = fx - bw / 2;
    const by = fy + c * 0.45;
    g.fillStyle = `rgba(${INK},0.72)`;
    g.fillRect(bx - 1, by - 1, bw + 2, bh + 2);
    g.fillStyle = `rgb(${contested ? GOLD : HAN})`;
    g.fillRect(bx, by, bw * Math.min(1, ratio), bh);
  }
  g.restore();
}

export function drawObjectives(g, stage, engine, proj, time) {
  const { c } = proj;
  const obj = engine?.objective || stage.campaign?.objective || { type: 'TAKE_TENT' };

  // Primary HOLD_POINT circle (if not TAKE_TENT)
  const hold = obj.holdPoint || (obj.type === 'HOLD_POINT' && obj.point ? { ...obj.point, x: obj.point.col + 0.5, y: obj.point.row + 0.5, progress: 0, state: 'IDLE' } : null);
  if (hold) {
    const ratio = (hold.progress || 0) / Math.max(1, hold.seconds || 16);
    drawStrongpointCircle(g, proj, hold.x, hold.y, hold.radius || 1.75, ratio, hold.state || 'IDLE', GOLD);
  }

  // Primary ESCORT_TRAIN breakthrough zone
  const tp = obj.targetPos;
  if (obj.type === 'ESCORT_TRAIN' && tp) {
    const [tx, ty] = proj.point(tp.col + 0.5, tp.row + 0.5);
    const r = (tp.radius || 1.8) * c;
    g.save();
    g.strokeStyle = `rgba(${HAN},${0.65 + Math.sin(time * 4) * 0.2})`;
    g.fillStyle = `rgba(${HAN},0.1)`;
    g.lineWidth = Math.max(2, c * 0.06);
    g.setLineDash([c * 0.2, c * 0.12]);
    g.beginPath();
    g.arc(tx, ty, r, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.restore();
  }

  // Primary BURN_GRANARIES targets
  const granaries = engine?.granaries || obj.granaries || [];
  for (const gr of granaries) {
    const [gx, gy] = proj.center(gr.col, gr.row);
    g.save();
    if (gr.burned) {
      g.fillStyle = `rgba(${INK},0.35)`;
      g.beginPath();
      g.ellipse(gx, gy, c * 0.42, c * 0.28, 0, 0, Math.PI * 2);
      g.fill();
    } else {
      g.fillStyle = '#c89b54';
      g.strokeStyle = `rgb(${INK})`;
      g.lineWidth = Math.max(1.8, c * 0.05);
      g.fillRect(gx - c * 0.34, gy - c * 0.2, c * 0.68, c * 0.46);
      g.strokeRect(gx - c * 0.34, gy - c * 0.2, c * 0.68, c * 0.46);
      // Roof
      g.fillStyle = '#7e3022';
      g.beginPath();
      g.moveTo(gx - c * 0.42, gy - c * 0.18);
      g.lineTo(gx, gy - c * 0.48);
      g.lineTo(gx + c * 0.42, gy - c * 0.18);
      g.closePath();
      g.fill();
      g.stroke();
      const maxHp = gr.maxHp || gr.hp || 160;
      const ratio = Math.max(0, Math.min(1, (gr.hp ?? maxHp) / maxHp));
      const bw = c * 0.72;
      g.fillStyle = `rgba(${INK},0.75)`;
      g.fillRect(gx - bw / 2, gy + c * 0.32, bw, Math.max(3, c * 0.08));
      g.fillStyle = '#d96b27';
      g.fillRect(gx - bw / 2, gy + c * 0.32, bw * ratio, Math.max(3, c * 0.08));
    }
    g.restore();
  }

  // Secondary strongpoints (Gatehouse & Signal Tower)
  if (engine?.secondaryPoints) {
    for (const sp of engine.secondaryPoints) {
      if (sp.done) continue;
      const ratio = sp.progress / Math.max(1, sp.seconds);
      drawStrongpointCircle(g, proj, sp.x, sp.y, sp.radius, ratio, sp.state, OCHRE);
      if (sp.kind === 'SIGNAL_TOWER') {
        const [sx, sy] = proj.point(sp.x, sp.y);
        g.save();
        g.fillStyle = `rgb(${INK})`;
        g.strokeStyle = `rgb(${GOLD})`;
        g.lineWidth = Math.max(1.4, c * 0.04);
        g.beginPath();
        g.moveTo(sx, sy - c * 0.35);
        g.lineTo(sx + c * 0.18, sy + c * 0.15);
        g.lineTo(sx - c * 0.18, sy + c * 0.15);
        g.closePath();
        g.fill();
        g.stroke();
        g.restore();
      }
    }
  }
}

export function drawFlag(g, stage, proj, time, capture = null, activeTent = true) {
  const { c } = proj;
  const [fx, fy] = proj.center(stage.flagPos.col, stage.flagPos.row);

  if (activeTent) {
    drawStrongpointCircle(g, proj, stage.flagPos.col + 0.5, stage.flagPos.row + 0.5, CAPTURE.RADIUS, capture?.ratio || 0, capture?.state || 'IDLE', CHU);
  }
  const x = fx + c * 0.3;
  const base = fy + c * 0.34;
  const height = c * 1.2;
  g.strokeStyle = `rgb(${INK})`;
  g.lineCap = 'round';
  g.lineWidth = Math.max(2, c * 0.05);
  g.beginPath();
  g.moveTo(x, base);
  g.lineTo(x, base - height);
  g.stroke();

  const wave = (t) => Math.sin(time * 4 - t * 4.5) * c * 0.06 * t;
  const length = c * 0.72;
  g.beginPath();
  g.moveTo(x, base - height);
  for (let i = 1; i <= 8; i++) g.lineTo(x + (length * i) / 8, base - height + c * 0.04 * (i / 8) + wave(i / 8));
  g.lineTo(x + length * 0.72, base - height + c * 0.22 + wave(0.72));
  for (let i = 8; i >= 1; i--) g.lineTo(x + (length * i) / 8, base - height + c * 0.44 - c * 0.03 * (i / 8) + wave(i / 8));
  g.lineTo(x, base - height + c * 0.44);
  g.closePath();
  g.fillStyle = `rgb(${CHU})`;
  g.fill();
  g.lineWidth = Math.max(1, c * 0.028);
  g.stroke();
  g.fillStyle = `rgb(${GOLD})`;
  g.beginPath();
  g.arc(x, base - height, c * 0.055, 0, Math.PI * 2);
  g.fill();
}

// Corner brackets brushed around one cell.
export function drawCellMark(g, proj, col, row, color, { fill = 0, alpha = 0.95, inset = 0.04 } = {}) {
  const corners = proj.corners(col + inset, row + inset, col + 1 - inset, row + 1 - inset);
  if (fill > 0) {
    g.fillStyle = `rgba(${color},${fill})`;
    g.beginPath();
    corners.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.fill();
  }
  g.strokeStyle = `rgba(${color},${alpha})`;
  g.lineWidth = Math.max(2, proj.c * 0.055);
  g.lineCap = 'round';
  g.beginPath();
  corners.forEach(([x, y], i) => {
    const [ax, ay] = corners[(i + 1) % 4];
    const [bx, by] = corners[(i + 3) % 4];
    g.moveTo(x + (ax - x) * 0.3, y + (ay - y) * 0.3);
    g.lineTo(x, y);
    g.lineTo(x + (bx - x) * 0.3, y + (by - y) * 0.3);
  });
  g.stroke();
}

// Deployment aids: valid cells, the Han boundary and cells that grant death ground.
export function drawDeployZone(g, proj, cells, time) {
  const pulse = 0.5 + Math.sin(time * 3) * 0.12;
  for (const { col, row, deathGround } of cells) {
    const [x, y] = proj.center(col, row);
    g.fillStyle = deathGround ? `rgba(${GOLD},${pulse})` : `rgba(${HAN},0.36)`;
    g.beginPath();
    g.arc(x, y, proj.c * (deathGround ? 0.1 : 0.06), 0, Math.PI * 2);
    g.fill();
  }
  reseed('deploy-line');
  for (let row = 0; row < GRID_ROWS; row++) {
    brush(g, [proj.point(HAN_DEPLOY_MAX_COL + 1, row + 0.14), proj.point(HAN_DEPLOY_MAX_COL + 1, row + 0.72)], Math.max(3, proj.c * 0.07), {
      color: HAN,
      alpha: 0.85,
      dry: 0.45,
    });
  }
}

export function drawTargetArea(g, proj, x, y, radius, color) {
  const [px, py] = proj.point(x, y);
  const r = radius * proj.c;
  g.save();
  g.fillStyle = `rgba(${color},0.1)`;
  g.strokeStyle = `rgba(${color},0.85)`;
  g.lineWidth = Math.max(2, proj.c * 0.05);
  g.setLineDash([proj.c * 0.24, proj.c * 0.16]);
  g.beginPath();
  g.arc(px, py, r, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  g.restore();
}

// Soft banks of mist that drift slowly over the table.
export function makeMist(width, height, density) {
  return makeSprite(
    Math.max(width, height) * 0.55,
    Math.min(1, density),
    (g, size) => {
      reseed('mist');
      for (let i = 0; i < 9; i++) wash(g, oval(size * between(0.25, 0.75), size * between(0.4, 0.6), size * between(0.16, 0.3), size * between(0.04, 0.09)), PAPER, 0.3, 7, 0.5);
    },
    { halo: false }
  );
}

export function drawMinimap(g, stage, units, bounds, width, height) {
  g.clearRect(0, 0, width, height);
  g.fillStyle = '#e5d8bc';
  g.fillRect(0, 0, width, height);

  const cw = width / GRID_COLS;
  const ch = height / GRID_ROWS;
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      const t = stage.grid[r][c];
      if (t === TERRAIN.PLAIN) continue;
      if (t === TERRAIN.RIVER) g.fillStyle = '#4f737f';
      else if (t === TERRAIN.MOAT) g.fillStyle = '#395763';
      else if (t === TERRAIN.FORD) g.fillStyle = '#8aa19d';
      else if (t === TERRAIN.FOREST) g.fillStyle = '#607358';
      else if (t === TERRAIN.HILL) g.fillStyle = '#b49c73';
      else if (t === TERRAIN.STAIRS) g.fillStyle = '#887b69';
      else if (t === TERRAIN.RUBBLE) g.fillStyle = '#9f8b71';
      else if (t === TERRAIN.WALL) g.fillStyle = '#47403a';
      else if (t === TERRAIN.GATE) {
        const gt = stage.gates.find((x) => x.col === c && x.row === r);
        g.fillStyle = gt?.breached ? '#9f8b71' : '#7b492c';
      }
      g.fillRect(c * cw, r * ch, Math.ceil(cw), Math.ceil(ch));
    }
  }

  // Flag marker
  g.fillStyle = `rgb(${CHU})`;
  g.fillRect(stage.flagPos.col * cw, stage.flagPos.row * ch, Math.max(3, cw), Math.max(3, ch));

  // Unit dots
  const dotR = Math.max(1.8, Math.min(cw, ch) * 0.36);
  for (const u of units) {
    if (u.alive === false || u.fled || u.routed) continue;
    if (u.concealed && u.faction === 'CHU') continue;
    g.fillStyle = u.faction === 'HAN' ? `rgb(${HAN})` : `rgb(${CHU})`;
    g.beginPath();
    g.arc(u.x * cw, u.y * ch, dotR, 0, Math.PI * 2);
    g.fill();
  }

  // Viewport box
  if (bounds) {
    const vx = Math.max(0, bounds.minX) * cw;
    const vy = Math.max(0, bounds.minY) * ch;
    const vw = (Math.min(GRID_COLS, bounds.maxX) - Math.max(0, bounds.minX)) * cw;
    const vh = (Math.min(GRID_ROWS, bounds.maxY) - Math.max(0, bounds.minY)) * ch;
    g.strokeStyle = `rgb(${INK})`;
    g.lineWidth = 1.5;
    g.strokeRect(vx + 0.5, vy + 0.5, Math.max(4, vw - 1), Math.max(4, vh - 1));
  }
}

export function drawMist(g, sprite, proj, time) {
  const { width: w, height: h } = proj;
  const size = Math.max(w, h) * 0.55;
  [
    [0.18, 9, 0.9],
    [0.66, -6, 0.6],
  ].forEach(([level, speed, alpha], i) => {
    const span = w + size;
    const x = ((((time * speed + i * span * 0.45) % span) + span) % span) - size;
    g.globalAlpha = alpha * 0.5;
    g.drawImage(sprite, x, h * level - size / 2, size, size);
    g.globalAlpha = 1;
  });
}
