// Live drawing of the campaign field mechanics: spikes, fires, watchtowers, the dam and its flood lane,
// relief markers and night mist. Before the battle it reads the stage; during it, the engine state.

import { GRID_COLS, GRID_ROWS } from '../core/constants.js';
import { CHU, GOLD, INK, reseed, tower } from './ink.js';

const WATER = '62,104,116';
const FIRE = '214,98,38';

function cellPath(g, proj, col, row, inset = 0) {
  const corners = proj.corners(col + inset, row + inset, col + 1 - inset, row + 1 - inset);
  g.beginPath();
  corners.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.closePath();
}

function healthBar(g, x, y, c, ratio) {
  g.lineCap = 'round';
  g.lineWidth = Math.max(4, c * 0.11);
  g.strokeStyle = `rgba(${INK},0.75)`;
  g.beginPath();
  g.moveTo(x - c * 0.4, y);
  g.lineTo(x + c * 0.4, y);
  g.stroke();
  if (ratio <= 0) return;
  g.lineWidth = Math.max(2.5, c * 0.07);
  g.strokeStyle = `rgb(${CHU})`;
  g.beginPath();
  g.moveTo(x - c * 0.4, y);
  g.lineTo(x - c * 0.4 + c * 0.8 * ratio, y);
  g.stroke();
}

function drawSpikes(g, proj, col, row) {
  const [x, y] = proj.center(col, row);
  const s = proj.c * 0.11;
  g.strokeStyle = `rgba(${INK},0.85)`;
  g.lineWidth = Math.max(1.5, proj.c * 0.04);
  g.lineCap = 'round';
  g.beginPath();
  for (const [dx, dy] of [[-0.24, -0.18], [0.2, -0.22], [0, 0.04], [-0.22, 0.24], [0.24, 0.2]]) {
    const cx = x + dx * proj.c;
    const cy = y + dy * proj.c;
    g.moveTo(cx - s, cy + s);
    g.lineTo(cx, cy - s);
    g.lineTo(cx + s, cy + s);
    g.moveTo(cx - s * 0.8, cy - s * 0.2);
    g.lineTo(cx + s * 0.8, cy + s * 0.6);
  }
  g.stroke();
}

function drawFire(g, proj, col, row, time) {
  const [x, y] = proj.center(col, row);
  const c = proj.c;
  g.fillStyle = `rgba(${FIRE},0.24)`;
  cellPath(g, proj, col, row, 0.04);
  g.fill();
  for (let i = 0; i < 3; i++) {
    const flick = Math.sin(time * 9 + col * 2.3 + row + i * 2.1);
    const bx = x + (i - 1) * c * 0.24;
    const by = y + c * 0.28;
    const h = c * (0.42 + flick * 0.09);
    g.fillStyle = i === 1 ? `rgba(${GOLD},0.92)` : `rgba(${FIRE},0.9)`;
    g.beginPath();
    g.moveTo(bx - c * 0.11, by);
    g.quadraticCurveTo(bx - c * 0.09, by - h * 0.55, bx + flick * c * 0.05, by - h);
    g.quadraticCurveTo(bx + c * 0.13, by - h * 0.45, bx + c * 0.11, by);
    g.closePath();
    g.fill();
  }
}

function drawFlood(g, proj, tiles, released, time) {
  g.save();
  for (const { col, row } of tiles) {
    cellPath(g, proj, col, row, released ? 0 : 0.1);
    if (released) {
      g.fillStyle = `rgba(${WATER},0.86)`;
      g.fill();
      const [x, y] = proj.center(col, row);
      g.strokeStyle = 'rgba(233,223,201,0.55)';
      g.lineWidth = Math.max(1, proj.c * 0.035);
      g.beginPath();
      const drift = Math.sin(time * 2 + row) * proj.c * 0.08;
      g.moveTo(x - proj.c * 0.28 + drift, y);
      g.quadraticCurveTo(x + drift, y - proj.c * 0.12, x + proj.c * 0.28 + drift, y);
      g.stroke();
    } else {
      g.strokeStyle = `rgba(${WATER},0.6)`;
      g.lineWidth = Math.max(1, proj.c * 0.03);
      g.setLineDash([proj.c * 0.14, proj.c * 0.12]);
      g.stroke();
    }
  }
  g.restore();
}

function drawDam(g, proj, pos, ratio) {
  const [x, y] = proj.center(pos.col, pos.row);
  const c = proj.c;
  g.fillStyle = `rgb(${INK})`;
  for (let i = -2; i <= 2; i++) g.fillRect(x + i * c * 0.14 - c * 0.045, y - c * 0.3, c * 0.09, c * 0.56);
  g.fillStyle = `rgb(${WATER})`;
  g.fillRect(x - c * 0.36, y - c * 0.12, c * 0.72, c * 0.09);
  if (ratio !== null) healthBar(g, x, y + c * 0.36, c, ratio);
}

// A red pennant with the seconds left, or the word of a gate that calls the column.
function drawRelief(g, proj, spawns, label) {
  for (const spawn of spawns) {
    const [x, y] = proj.center(spawn.col, spawn.row);
    const c = proj.c;
    g.strokeStyle = `rgb(${INK})`;
    g.lineWidth = Math.max(1.5, c * 0.04);
    g.beginPath();
    g.moveTo(x, y + c * 0.3);
    g.lineTo(x, y - c * 0.32);
    g.stroke();
    g.fillStyle = `rgba(${CHU},0.9)`;
    g.beginPath();
    g.moveTo(x, y - c * 0.32);
    g.lineTo(x + c * 0.34, y - c * 0.21);
    g.lineTo(x, y - c * 0.08);
    g.closePath();
    g.fill();
    if (label) {
      g.font = `700 ${Math.max(10, Math.round(c * 0.24))}px 'Be Vietnam Pro', sans-serif`;
      g.textAlign = 'center';
      g.lineWidth = 3;
      g.strokeStyle = 'rgba(233,223,201,0.95)';
      g.strokeText(label, x, y + c * 0.46);
      g.fillStyle = `rgb(${CHU})`;
      g.fillText(label, x, y + c * 0.46);
    }
  }
}

// Draws everything that lies on the ground, beneath the units.
export function drawMechanics(g, stage, engine, proj, time) {
  for (const camp of engine?.reserves?.camps || []) {
    const [x, y] = proj.center(camp.col, camp.row);
    g.save(); g.strokeStyle = '#b83025'; g.fillStyle = camp.hp ? '#b8902f' : '#564e46';
    g.beginPath(); g.moveTo(x, y - proj.c * .45); g.lineTo(x + proj.c * .4, y + proj.c * .3); g.lineTo(x - proj.c * .4, y + proj.c * .3); g.closePath(); g.fill(); g.stroke();
    healthBar(g, x, y + proj.c * .45, proj.c, camp.hp / camp.maxHp); g.restore();
  }
  for (const group of [...(engine?.reserves?.han || []), ...(engine?.reserves?.chu || [])]) {
    if (!group.warned || group.released || group.cancelled) continue;
    const spot = group.spot || group.camp;
    const [x, y] = proj.center(spot.col, spot.row);
    g.save(); g.strokeStyle = group.camp ? '#b83025' : '#247a68'; g.lineWidth = 3; g.beginPath(); g.arc(x, y, proj.c * (1 + .1 * Math.sin(time * 6)), 0, Math.PI * 2); g.stroke(); g.restore();
  }
  const forecast = engine?.weather?.events || stage.weatherForecast || [];
  for (const event of forecast) {
    const active = engine?.weather.active.includes(event);
    const warning = event.warned && !event.started;
    if (engine && !active && !warning) continue;
    if (event.kind === 'RAIN') {
      if (active) {
        g.fillStyle = 'rgba(62,104,116,0.1)';
        g.fillRect(0, 0, proj.width, proj.height);
      }
      continue;
    }
    g.save();
    g.strokeStyle = event.kind === 'FOREST_FIRE' ? '#d66226' : event.kind === 'FLOOD' ? '#3e6874' : '#80684a';
    g.fillStyle = event.kind === 'FOREST_FIRE' ? 'rgba(214,98,38,.2)' : 'rgba(62,104,116,.16)';
    const [x, y] = proj.center(event.col, event.row);
    g.lineWidth = warning ? 3 : 1.5;
    g.setLineDash(active ? [] : [5, 4]);
    g.beginPath();
    g.arc(x, y, event.radius * proj.c, 0, Math.PI * 2);
    g.fill(); g.stroke();
    if (active && event.kind === 'FOREST_FIRE') drawFire(g, proj, event.col, event.row, time);
    g.restore();
  }
  const mechanics = stage.campaign?.mechanics;
  if (!mechanics?.length) return;

  for (const m of mechanics) {
    if (m.type === 'FLOOD_SLUICE') {
      const released = Boolean(engine?.sluice?.released);
      const flooded = Boolean(engine?.sluice?.flooded);
      // A lane whose surge has passed is plain riverbed again and needs no marking
      if (flooded || !released) drawFlood(g, proj, m.laneTiles, flooded, time);
      const breakable = m.mode === 'BREAKABLE_SLUICE' && !released;
      drawDam(g, proj, m.sluicePos, breakable ? (engine ? engine.sluice.hp / engine.sluice.maxHp : 1) : null);
    } else if (m.type === 'CALTROPS') {
      const spikes = engine ? engine.caltrops.filter((s) => !s.cleared) : m.tiles;
      for (const { col, row } of spikes) drawSpikes(g, proj, col, row);
    } else if (m.type === 'FIRE_ZONE') {
      if (!engine) {
        for (const { col, row } of m.tiles) {
          cellPath(g, proj, col, row, 0.16);
          g.fillStyle = `rgba(${FIRE},0.2)`;
          g.fill();
        }
      }
    } else if (m.type === 'REINFORCEMENTS') {
        continue;
    } else if (m.type === 'WATCHTOWER') {
      const towers = engine ? engine.watchtowers : m.towers.map((tw) => ({ ...tw, maxHp: tw.hp, alive: true }));
      for (const tw of towers) {
        if (!tw.alive) continue;
        const [x, y] = proj.center(tw.col, tw.row);
        g.save();
        g.strokeStyle = `rgba(${CHU},0.28)`;
        g.lineWidth = Math.max(1, proj.c * 0.03);
        g.setLineDash([proj.c * 0.18, proj.c * 0.14]);
        g.beginPath();
        g.arc(x, y, (tw.revealRadius || 4) * proj.c, 0, Math.PI * 2);
        g.stroke();
        g.restore();
        reseed('watchtower', tw.col, tw.row);
        tower(g, x, y, proj.c * 1.05);
        healthBar(g, x, y + proj.c * 0.42, proj.c, tw.hp / tw.maxHp);
      }
    }
  }

  for (const f of engine?.activeFires ?? []) drawFire(g, proj, f.col, f.row, time);
}

let mistLayer = null;

// Night mist darkens the table and leaves a soft lit circle around every squad of the player.
export function drawNight(g, stage, units, proj) {
  const mist = stage.campaign?.mechanics?.find((m) => m.type === 'NIGHT_MIST');
  if (!mist) return;
  const [x0, y0] = proj.point(0, 0);
  const [x1, y1] = proj.point(GRID_COLS, GRID_ROWS);
  const left = Math.min(x0, x1);
  const top = Math.min(y0, y1);
  const width = Math.ceil(Math.abs(x1 - x0));
  const height = Math.ceil(Math.abs(y1 - y0));

  mistLayer ??= document.createElement('canvas');
  if (mistLayer.width !== width || mistLayer.height !== height) {
    mistLayer.width = width;
    mistLayer.height = height;
  }
  const m = mistLayer.getContext('2d');
  m.globalCompositeOperation = 'source-over';
  m.clearRect(0, 0, width, height);
  m.fillStyle = 'rgba(16,20,30,0.44)';
  m.fillRect(0, 0, width, height);
  m.globalCompositeOperation = 'destination-out';

  const radius = (mist.sightRadius || 3.5) * proj.c;
  for (const u of units) {
    if (u.faction !== 'HAN' || u.alive === false || u.routed) continue;
    const [x, y] = proj.point(u.x, u.y);
    const light = m.createRadialGradient(x - left, y - top, radius * 0.55, x - left, y - top, radius);
    light.addColorStop(0, 'rgba(0,0,0,1)');
    light.addColorStop(1, 'rgba(0,0,0,0)');
    m.fillStyle = light;
    m.fillRect(x - left - radius, y - top - radius, radius * 2, radius * 2);
  }
  g.drawImage(mistLayer, left, top, width, height);
}
