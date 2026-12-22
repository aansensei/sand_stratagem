// Unit and stratagem drawing. Squads are pre-painted sprites placed with render interpolation
// (alpha in [0, 1]); simulation state is read and never mutated.

import { FACTIONS, UNIT_TYPES, UNIT_STATS } from '../core/constants.js';
import { t } from '../core/i18n.js';
import { CHU, GOLD, HAN, INK, OCHRE, PAPER } from './ink.js';
import { hiddenBlot, makeSprite, pennant, squad } from './figures.js';

const VARIANTS = 3;
const sprites = new Map();

function sprite(id, c, density, paint, options) {
  const key = `${id}|${Math.round(c * 2)}|${density.toFixed(2)}`;
  if (!sprites.has(key)) {
    if (sprites.size > 180) sprites.clear();
    sprites.set(key, makeSprite(c * 2, density, paint, options));
  }
  return sprites.get(key);
}

const squadSprite = (u, variant, c, density) =>
  sprite(`${u.type}|${u.faction}|${variant}`, c, density, (g) => squad(g, u.type, u.faction, c, c * 1.15, c, variant));

function variantOf(id) {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % VARIANTS;
}

function bar(g, x, y, width, ratio, color, thickness) {
  g.lineCap = 'round';
  g.strokeStyle = `rgba(${INK},0.72)`;
  g.lineWidth = thickness + 2;
  g.beginPath();
  g.moveTo(x - width / 2, y);
  g.lineTo(x + width / 2, y);
  g.stroke();
  if (ratio <= 0) return;
  g.strokeStyle = `rgb(${color})`;
  g.lineWidth = thickness;
  g.beginPath();
  g.moveTo(x - width / 2, y);
  g.lineTo(x - width / 2 + width * ratio, y);
  g.stroke();
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const mirrorStates = new WeakMap();
const MIRROR_ENTER = -0.5;
const MIRROR_EXIT = 0.25;
const MIRROR_DWELL_SEC = 0.5;

function getMirroredWithHysteresis(u, sx, time) {
  const prev = mirrorStates.get(u);
  if (!prev) {
    const mirrored = sx < -0.35;
    mirrorStates.set(u, { mirrored, pendingSince: null, pendingVal: mirrored });
    return mirrored;
  }
  const want = prev.mirrored ? (sx > MIRROR_EXIT ? false : true) : (sx < MIRROR_ENTER ? true : false);
  if (want === prev.mirrored) {
    prev.pendingSince = null;
    prev.pendingVal = prev.mirrored;
    return prev.mirrored;
  }
  if (prev.pendingVal !== want || prev.pendingSince === null) {
    prev.pendingVal = want;
    prev.pendingSince = time;
    return prev.mirrored;
  }
  if (time - prev.pendingSince >= MIRROR_DWELL_SEC) {
    prev.mirrored = want;
    prev.pendingSince = null;
  }
  return prev.mirrored;
}

// Close view strokes animate feet, braced weapons, bow releases and victory salutes over cached art.
function drawSquadMotion(g, unit, c, time, tick, winner) {
  const stats = UNIT_STATS[unit.type]; if (stats.isEngine || unit.routed) return;
  const cheering = unit.faction === winner; const phase = time * 9 + unit.animPhase;
  const firing = stats.isRanged && tick - unit.lastStrikeTick < 12;
  const bracing = !unit.isMoving && ['HOLD', 'GUARD', 'AMBUSH', 'HOLD_FIRE'].includes(unit.orderLabel);
  g.strokeStyle = `rgb(${INK})`; g.lineWidth = Math.max(1, c * .025); g.lineCap = 'round';
  for (let i = 0; i < 3; i++) {
    const x = (i * .2 - .16) * c; const y = (i === 1 ? .03 : .25) * c;
    if (unit.isMoving) {
      const stride = Math.sin(phase + i) * c * (stats.isMounted ? .06 : .04);
      g.beginPath(); g.moveTo(x - c * .035, y - c * .03); g.lineTo(x - c * .06 + stride, y + c * .04); g.moveTo(x + c * .035, y - c * .03); g.lineTo(x + c * .06 - stride, y + c * .04); g.stroke();
    }
    if (cheering || bracing || firing) {
      const lift = cheering ? -.35 - Math.abs(Math.sin(phase * .6 + i)) * .12 : firing ? -.2 : -.08;
      g.beginPath(); g.moveTo(x, y - c * .16); g.lineTo(x + c * .14, y + c * lift); g.stroke();
      if (firing) { g.beginPath(); g.moveTo(x + c * .14, y - c * .3); g.quadraticCurveTo(x + c * .24, y - c * .18, x + c * .14, y - c * .07); g.moveTo(x + c * .14, y - c * .3); g.lineTo(x + c * (.12 - Math.sin(phase) * .025), y - c * .18); g.lineTo(x + c * .14, y - c * .07); g.stroke(); }
      else { g.beginPath(); g.moveTo(x + c * .1, y + c * lift + c * .1); g.lineTo(x + c * .25, y + c * lift - c * .14); g.stroke(); }
    }
  }
}

export function renderUnits(g, units, proj, time, options = {}) {
  const { scouted = false, isPrepPhase = false, alpha = 1, density = 2, draggingUnitId = null, selectedIds = null, viewerFaction = FACTIONS.HAN, revealConcealed = false, motion = true, zoom = 1, tick = 0, winner = null } = options;
  const { c } = proj;

  const items = [];
  for (const u of units) {
    if (u.alive === false || u.fled) continue;
    if (!isPrepPhase && u.concealed && u.faction !== viewerFaction && !revealConcealed) continue;
    const interpolate = !isPrepPhase && u.prevX !== undefined;
    const x = interpolate ? u.prevX + (u.x - u.prevX) * alpha : u.x;
    const y = interpolate ? u.prevY + (u.y - u.prevY) * alpha : u.y;
    const [px, py] = proj.point(x, y);
    items.push({ u, px, py });
  }
  items.sort((a, b) => a.py - b.py);

  for (const { u, px, py } of items) {
    if (isPrepPhase && u.faction === FACTIONS.CHU && u.concealedInPrep && !scouted) {
      g.globalAlpha = 0.86 + Math.sin(time * 2.4 + px) * 0.12;
      g.drawImage(sprite('hidden', c, density, (ctx) => hiddenBlot(ctx, c, c, c), { halo: false }), px - c, py - c, c * 2, c * 2);
      g.globalAlpha = 1;
      continue;
    }

    const isHan = u.faction === FACTIONS.HAN;
    const moving = !isPrepPhase && u.isMoving;
    const phase = Number.isFinite(u.animPhase) ? u.animPhase : 0;
    const bob = moving ? Math.abs(Math.sin(time * 9 + phase)) * c * 0.06 : Math.sin(time * 1.8 + phase) * c * 0.008;
    const facing = u.facing ?? (isHan ? 0 : Math.PI);
    const mirrored = getMirroredWithHysteresis(u, proj.screenX(facing), time);

    if (moving) {
      // Hooves raise a taller, thicker trail of dust than marching feet
      const mounted = UNIT_STATS[u.type]?.isMounted;
      const puffs = mounted ? 5 : 3;
      for (let i = 0; i < puffs; i++) {
        const drift = (time * (mounted ? 2.1 : 1.6) + i / puffs + phase) % 1;
        g.fillStyle = `rgba(${OCHRE},${0.45 * (1 - drift)})`;
        g.beginPath();
        g.arc(px + (mirrored ? 1 : -1) * c * (0.3 + drift * (mounted ? 0.55 : 0.3)), py + c * (0.3 - drift * (mounted ? 0.24 : 0.12)), c * (mounted ? 0.11 : 0.07) * (0.5 + drift * 0.7), 0, Math.PI * 2);
        g.fill();
      }
    }

    if (!isPrepPhase && selectedIds?.has(u.id) && !u.routed) {
      g.save();
      g.strokeStyle = `rgb(${HAN})`;
      g.lineWidth = Math.max(2.2, c * 0.06);
      g.beginPath();
      g.ellipse(px, py + c * 0.28, c * 0.54, c * 0.21, 0, 0, Math.PI * 2);
      g.stroke();
      const orderTarget = u.aimTarget || (u.playerOrder && u.playerOrder.x != null ? u.playerOrder : null);
      if (orderTarget) {
        const [ox, oy] = proj.point(orderTarget.x, orderTarget.y);
        g.strokeStyle = u.aimTarget ? `rgb(${GOLD})` : `rgba(${HAN},0.78)`;
        g.lineWidth = Math.max(1.6, c * 0.045);
        g.setLineDash([c * 0.16, c * 0.1]);
        g.beginPath();
        g.moveTo(px, py);
        g.lineTo(ox, oy);
        g.stroke();
        g.setLineDash([]);
        g.beginPath();
        g.arc(ox, oy, c * 0.12, 0, Math.PI * 2);
        g.stroke();
      }
      g.restore();
    }

    if (u.deathGround && !u.routed) {
      g.strokeStyle = `rgba(${GOLD},${0.65 + Math.sin(time * 5) * 0.3})`;
      g.lineWidth = Math.max(2.5, c * 0.07);
      g.beginPath();
      g.ellipse(px, py + c * 0.28, c * 0.5, c * 0.17, 0, 0, Math.PI * 2);
      g.stroke();
    }
    if (!isPrepPhase && u.wavering && !u.routed) {
      g.save();
      g.strokeStyle = `rgba(224, 179, 65, ${0.55 + Math.sin(time * 12 + px) * 0.35})`;
      g.lineWidth = Math.max(2, c * 0.055);
      g.setLineDash([c * 0.1, c * 0.08]);
      g.beginPath();
      g.ellipse(px, py + c * 0.28, c * 0.52, c * 0.19, 0, 0, Math.PI * 2);
      g.stroke();
      g.restore();
    }
    if (u.ambushBuffTimer > 0) {
      g.save();
      g.strokeStyle = `rgb(${HAN})`;
      g.lineWidth = Math.max(2, c * 0.05);
      g.setLineDash([c * 0.14, c * 0.1]);
      g.lineDashOffset = -time * c;
      g.beginPath();
      g.ellipse(px, py + c * 0.28, c * 0.56, c * 0.22, 0, 0, Math.PI * 2);
      g.stroke();
      g.restore();
    }
    if (!isPrepPhase && (u.type === UNIT_TYPES.GENERAL || u.isCommander) && !u.routed) {
      g.save();
      g.strokeStyle = `rgba(${GOLD},${0.45 + Math.sin(time * 3) * 0.15})`;
      g.lineWidth = Math.max(1.8, c * 0.045);
      g.beginPath();
      g.ellipse(px, py + c * 0.28, c * 0.65, c * 0.26, 0, 0, Math.PI * 2);
      g.stroke();
      if (u.isCommander) {
        const cy = py - c * 0.68;
        g.fillStyle = `rgb(${GOLD})`;
        g.strokeStyle = `rgb(${INK})`;
        g.lineWidth = Math.max(1.2, c * 0.03);
        g.beginPath();
        g.moveTo(px - c * 0.16, cy + c * 0.08);
        g.lineTo(px - c * 0.18, cy - c * 0.08);
        g.lineTo(px - c * 0.06, cy);
        g.lineTo(px, cy - c * 0.14);
        g.lineTo(px + c * 0.06, cy);
        g.lineTo(px + c * 0.18, cy - c * 0.08);
        g.lineTo(px + c * 0.16, cy + c * 0.08);
        g.closePath();
        g.fill();
        g.stroke();
      }
      g.restore();
    }
    if (!isPrepPhase && u.isSiegeTrain) {
      g.save();
      g.strokeStyle = `rgb(${HAN})`;
      g.lineWidth = Math.max(2.2, c * 0.06);
      g.beginPath();
      g.ellipse(px, py + c * 0.28, c * 0.6, c * 0.23, 0, 0, Math.PI * 2);
      g.stroke();
      g.restore();
    }

    g.save();
    if (u.concealed) g.globalAlpha = isHan ? 0.68 : 0.42;
    else if (u.routed) g.globalAlpha = 0.55;
    if (u.id === draggingUnitId) g.globalAlpha = 0.8;
    // A striking squad lunges at its foe and a shooting squad kicks back
    let lungeX = 0;
    let lungeY = 0;
    const strike = (tick - (u.lastStrikeTick ?? -99) + alpha) / 10;
    const stats = UNIT_STATS[u.type];
    if (!isPrepPhase && motion && !u.routed && !stats?.isEngine && strike >= 0 && strike < 1) {
      const push = Math.sin(strike * Math.PI) * c * (stats?.isRanged ? -0.07 : stats?.isMounted ? 0.22 : 0.16);
      lungeX = proj.screenX(facing) * push;
      lungeY = proj.screenY(facing) * push;
    }
    g.translate(px + lungeX, py - bob + lungeY);
    if (mirrored) g.scale(-1, 1);
    if (u.routed) g.rotate(-0.16);
    const hit = u.hitFlash > 0 ? 1.1 : 1;
    g.scale(hit, hit);
    g.drawImage(squadSprite(u, variantOf(u.id), c, density), -c, -c * 1.15, c * 2, c * 2);
    if (!isPrepPhase && motion && zoom >= 1.8) drawSquadMotion(g, u, c, time, tick, winner);
    if (!isPrepPhase && u.hasLadder && !u.routed) {
      g.strokeStyle = '#6a4626';
      g.lineWidth = Math.max(1.8, c * 0.05);
      g.beginPath();
      g.moveTo(-c * 0.32, c * 0.18);
      g.lineTo(c * 0.26, -c * 0.28);
      g.stroke();
    }
    g.restore();

    if (!isPrepPhase && u.maxHp) {
      const width = c * 0.7;
      const thickness = Math.max(2.4, c * 0.06);
      bar(g, px, py + c * 0.42, width, clamp01(u.hp / u.maxHp), isHan ? HAN : CHU, thickness);
      if (u.maxMorale) {
        const moraleColor = u.wavering ? '217,107,39' : GOLD;
        bar(g, px, py + c * 0.42 + thickness + 3, width, clamp01(u.morale / u.maxMorale), moraleColor, Math.max(1.6, thickness * 0.6));
      }
    }

    if (!isPrepPhase && u.routed) {
      // Rout icon (broken white pennant) + compact reason label
      const by = py - c * 0.62;
      g.save();
      g.strokeStyle = `rgb(${INK})`;
      g.lineWidth = Math.max(1.6, c * 0.04);
      g.beginPath();
      g.moveTo(px - c * 0.08, by + c * 0.18);
      g.lineTo(px - c * 0.08, by - c * 0.16);
      g.stroke();
      g.fillStyle = '#f5efe2';
      g.strokeStyle = '#d9483b';
      g.lineWidth = Math.max(1.4, c * 0.035);
      g.beginPath();
      g.moveTo(px - c * 0.07, by - c * 0.15);
      g.lineTo(px + c * 0.18, by - c * 0.06);
      g.lineTo(px + c * 0.04, by + c * 0.01);
      g.lineTo(px + c * 0.14, by + c * 0.08);
      g.lineTo(px - c * 0.07, by + c * 0.08);
      g.closePath();
      g.fill();
      g.stroke();

      const reasonKey = `rout.reason.${u.routReason || 'losses'}`;
      const label = t(reasonKey);
      const fs = Math.max(9, Math.round(c * 0.23));
      g.font = `700 ${fs}px "Be Vietnam Pro", sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'bottom';
      g.lineWidth = 3;
      g.strokeStyle = 'rgba(20, 15, 12, 0.88)';
      g.strokeText(label, px, by - c * 0.2);
      g.fillStyle = '#f7c6be';
      g.fillText(label, px, by - c * 0.2);
      g.restore();
    } else if (!isPrepPhase && u.wavering) {
      // Wavering tremble badge above unit
      const jx = Math.sin(time * 24 + px) * c * 0.035;
      const by = py - c * 0.62;
      g.save();
      g.fillStyle = '#e0b341';
      g.strokeStyle = `rgb(${INK})`;
      g.lineWidth = Math.max(1.4, c * 0.035);
      g.beginPath();
      g.moveTo(px + jx, by - c * 0.16);
      g.lineTo(px + jx + c * 0.13, by + c * 0.1);
      g.lineTo(px + jx - c * 0.13, by + c * 0.1);
      g.closePath();
      g.fill();
      g.stroke();
      g.fillStyle = `rgb(${INK})`;
      g.font = `800 ${Math.max(9, Math.round(c * 0.22))}px sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('!', px + jx, by + c * 0.01);
      g.restore();
    } else if (!isPrepPhase && u.withdrawal) {
      // Orderly planned withdrawal chevron badge (distinct from rout)
      const by = py - c * 0.6;
      g.save();
      g.fillStyle = isHan ? `rgb(${HAN})` : `rgb(${GOLD})`;
      g.strokeStyle = `rgb(${INK})`;
      g.lineWidth = Math.max(1.4, c * 0.035);
      g.beginPath();
      g.arc(px, by, c * 0.14, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      g.strokeStyle = '#f5efe2';
      g.lineWidth = Math.max(1.6, c * 0.04);
      g.beginPath();
      if (isHan) {
        g.moveTo(px + c * 0.04, by - c * 0.06);
        g.lineTo(px - c * 0.05, by);
        g.lineTo(px + c * 0.04, by + c * 0.06);
      } else {
        g.moveTo(px - c * 0.04, by - c * 0.06);
        g.lineTo(px + c * 0.05, by);
        g.lineTo(px - c * 0.04, by + c * 0.06);
      }
      g.stroke();
      g.restore();
    }
  }
}

export function renderStratagemEffects(g, stratagems, proj, time, alpha = 1) {
  if (!stratagems) return;
  const { c } = proj;

  const decoy = stratagems.activeDecoy;
  if (decoy) {
    const [x, y] = proj.point(decoy.x, decoy.y);
    g.save();
    g.strokeStyle = `rgba(${GOLD},${0.5 + Math.sin(time * 6) * 0.2})`;
    g.fillStyle = `rgba(${GOLD},0.08)`;
    g.lineWidth = Math.max(2, c * 0.05);
    g.setLineDash([c * 0.2, c * 0.14]);
    g.beginPath();
    g.arc(x, y, decoy.radius * c, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.restore();
    for (let i = 0; i < 5; i++) {
      const rise = (time * 0.5 + i / 5) % 1;
      g.fillStyle = `rgba(${INK},${0.28 * (1 - rise)})`;
      g.beginPath();
      g.arc(x + Math.sin(i * 2.4 + time) * c * 0.3, y - rise * c * 1.4, c * (0.12 + rise * 0.22), 0, Math.PI * 2);
      g.fill();
    }
    const banners = sprite('decoy', c, 2, (ctx) => {
      pennant(ctx, c * 0.6, c * 1.4, c * 0.9, HAN);
      pennant(ctx, c * 1.05, c * 1.55, c * 1.05, HAN);
    });
    g.drawImage(banners, x - c, y - c * 1.15, c * 2, c * 2);
  }

  for (const fz of stratagems.fireZones || []) {
    const [fx, fy] = proj.point(fz.x, fz.y);
    const pulse = 0.22 + Math.sin(time * 9 + fx) * 0.06;
    g.save();
    g.fillStyle = `rgba(217, 107, 39, ${pulse})`;
    g.strokeStyle = 'rgba(217, 107, 39, 0.72)';
    g.lineWidth = Math.max(1.8, c * 0.05);
    g.beginPath();
    g.arc(fx, fy, fz.radius * c, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.restore();
  }

  for (const mz of stratagems.mudZones || []) {
    const [mx, my] = proj.point(mz.x, mz.y);
    g.save();
    g.fillStyle = 'rgba(60, 98, 109, 0.24)';
    g.strokeStyle = 'rgba(60, 98, 109, 0.65)';
    g.lineWidth = Math.max(1.5, c * 0.04);
    g.setLineDash([c * 0.16, c * 0.12]);
    g.beginPath();
    g.arc(mx, my, mz.radius * c, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.restore();
  }

  for (const wave of stratagems.chuSongsWaves) {
    const elapsed = wave.prevElapsed !== undefined ? wave.prevElapsed + (wave.elapsed - wave.prevElapsed) * alpha : wave.elapsed;
    const progress = Math.min(1, elapsed / wave.duration);
    const [x, y] = proj.point(wave.x, wave.y);
    const fade = Math.max(0, 1 - progress);
    for (let ring = 0; ring < 3; ring++) {
      const reach = Math.max(0, progress - ring * 0.16);
      g.strokeStyle = `rgba(${CHU},${fade * (0.8 - ring * 0.22)})`;
      g.lineWidth = Math.max(2, c * (0.1 - ring * 0.025));
      g.beginPath();
      g.arc(x, y, wave.radius * c * (0.2 + 0.8 * reach), 0, Math.PI * 2);
      g.stroke();
    }
    g.fillStyle = `rgba(${PAPER},${fade * 0.9})`;
    for (let i = 0; i < 6; i++) {
      const angle = i * 1.05 + time * 0.6;
      const d = wave.radius * c * (0.25 + progress * 0.6);
      g.font = `${Math.round(c * 0.5)}px serif`;
      g.fillStyle = `rgba(${CHU},${fade})`;
      g.fillText(i % 2 ? '♪' : '♫', x + Math.cos(angle) * d, y + Math.sin(angle) * d - progress * c);
    }
  }
}
