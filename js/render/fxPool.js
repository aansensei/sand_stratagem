// Object-Pooled VFX Manager (fxPool.js):
//  - Quadratic Bezier arching arrow volleys
//  - Procedural ink-splatter hit particles & burning siege smoke
//  - Live-localized floating combat callouts (resolved via i18n.t() at draw time)
//  - Subtle screen shake impulse on gate breaches

import { FACTIONS, PALETTE } from '../core/constants.js';
import { t } from '../core/i18n.js';

const MAX_ARROWS = 160;
const MAX_PARTICLES = 320;
const MAX_CALLOUTS = 40;
const MAX_BEAMS = 72;
const MAX_SCARS = 140;

// Places rectangular label boxes cleanly in screen space with zero pairwise overlap.
export function resolveCalloutBoxes(entries, width, height) {
  const placed = [];
  for (const item of entries) {
    const hw = item.w * 0.5;
    const hh = item.h * 0.5;
    let x = Math.max(hw + 4, Math.min(width - hw - 4, item.x));
    let y = Math.max(hh + 4, Math.min(height - hh - 4, item.y));
    let placedOk = false;
    for (let ring = 0; ring < 24 && !placedOk; ring++) {
      const candidates =
        ring === 0
          ? [[x, y]]
          : [
              [x, y - ring * item.h],
              [x + (ring % 2 ? 1 : -1) * Math.ceil(ring / 2) * (item.w * 0.65), y - Math.floor(ring / 3) * item.h],
              [x, y + ring * item.h],
            ];
      for (const [cx0, cy0] of candidates) {
        const cx = Math.max(hw + 4, Math.min(width - hw - 4, cx0));
        const cy = Math.max(hh + 4, Math.min(height - hh - 4, cy0));
        const hits = placed.some((b) => Math.abs(b.x - cx) < (b.w + item.w) * 0.5 && Math.abs(b.y - cy) < (b.h + item.h) * 0.5);
        if (!hits) {
          x = cx;
          y = cy;
          placedOk = true;
          break;
        }
      }
    }
    placed.push({ ...item, x, y });
  }
  return placed;
}

export class FxPool {
  constructor() {
    this.arrows = Array.from({ length: MAX_ARROWS }, () => ({ active: false }));
    this.particles = Array.from({ length: MAX_PARTICLES }, () => ({ active: false }));
    this.callouts = Array.from({ length: MAX_CALLOUTS }, () => ({ active: false }));
    this.beams = Array.from({ length: MAX_BEAMS }, () => ({ active: false }));
    this.scars = [];
    this.shakeTime = 0;
    this.shakeIntensity = 0;
  }

  reset() {
    for (const a of this.arrows) a.active = false;
    for (const p of this.particles) p.active = false;
    for (const c of this.callouts) c.active = false;
    for (const b of this.beams) b.active = false;
    this.scars.length = 0;
    this.shakeTime = 0;
    this.shakeIntensity = 0;
  }

  spawnScar(x, y, kind = 'fallen', color = PALETTE.ink, radius = 0.28) {
    if (this.scars.length >= MAX_SCARS) this.scars.shift();
    this.scars.push({
      x,
      y,
      kind,
      color,
      radius,
      angle: Math.random() * Math.PI * 2,
    });
  }

  spawnGreatBolt(fromX, fromY, toX, toY, faction) {
    const slot = this.beams.find((b) => !b.active) || this.beams[0];
    slot.active = true;
    slot.kind = 'bolt';
    slot.fromX = fromX;
    slot.fromY = fromY;
    slot.toX = toX;
    slot.toY = toY;
    slot.faction = faction;
    slot.elapsed = 0;
    slot.duration = 0.28;
  }

  spawnImpactRing(x, y, radius, color = PALETTE.chuAccent) {
    const slot = this.beams.find((b) => !b.active) || this.beams[0];
    slot.active = true;
    slot.kind = 'ring';
    slot.x = x;
    slot.y = y;
    slot.radius = radius;
    slot.color = color;
    slot.elapsed = 0;
    slot.duration = 0.45;
  }

  // A brush crescent where a blade lands, only when a slot is free so bolts and rings are never cut short
  spawnSlash(x, y, angle, heavy = false) {
    const slot = this.beams.find((b) => !b.active);
    if (!slot) return;
    slot.active = true;
    slot.kind = 'slash';
    slot.x = x;
    slot.y = y;
    slot.angle = angle;
    slot.radius = heavy ? 0.6 : 0.46;
    slot.flip = Math.random() < 0.5 ? 1 : -1;
    slot.elapsed = 0;
    slot.duration = 0.22;
  }

  spawnCounterMark(x, y) {
    const slot = this.beams.find((b) => !b.active) || this.beams[0];
    slot.active = true;
    slot.kind = 'counter';
    slot.x = x;
    slot.y = y;
    slot.elapsed = 0;
    slot.duration = 0.34;
  }

  triggerShake(intensity = 6, duration = 0.32) {
    this.shakeIntensity = Math.max(this.shakeIntensity, intensity);
    this.shakeTime = Math.max(this.shakeTime, duration);
  }

  spawnArrow(fromX, fromY, toX, toY, faction) {
    const slot = this.arrows.find((a) => !a.active);
    if (!slot) return;
    const dist = Math.hypot(toX - fromX, toY - fromY);
    slot.active = true;
    slot.fromX = fromX;
    slot.fromY = fromY;
    slot.toX = toX;
    slot.toY = toY;
    slot.lift = Math.min(1.65, 0.35 + dist * 0.24);
    slot.elapsed = 0;
    slot.duration = Math.max(0.2, Math.min(0.55, dist * 0.1));
    slot.faction = faction;
  }

  spawnInkSplatter(x, y, color = PALETTE.ink, count = 8) {
    let spawned = 0;
    for (const p of this.particles) {
      if (p.active) continue;
      const angle = Math.random() * Math.PI * 2;
      const speed = 0.55 + Math.random() * 1.45;
      p.active = true;
      p.kind = 'ink';
      p.x = x;
      p.y = y;
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed;
      p.rise = 0;
      p.size = 2 + Math.random() * 4.2;
      p.elapsed = 0;
      p.duration = 0.28 + Math.random() * 0.26;
      p.color = color;
      spawned++;
      if (spawned >= count) break;
    }
  }

  spawnSmoke(x, y, count = 6, isFire = false) {
    let spawned = 0;
    for (const p of this.particles) {
      if (p.active) continue;
      p.active = true;
      p.kind = 'smoke';
      p.x = x + (Math.random() - 0.5) * 0.45;
      p.y = y + (Math.random() - 0.5) * 0.35;
      p.vx = (Math.random() - 0.5) * 0.28;
      p.vy = (Math.random() - 0.5) * 0.2;
      p.rise = 0.35 + Math.random() * 0.45;
      p.size = 5 + Math.random() * 7;
      p.elapsed = 0;
      p.duration = 0.7 + Math.random() * 0.75;
      p.color = isFire && Math.random() < 0.42 ? '#d96b27' : '#2d2621';
      spawned++;
      if (spawned >= count) break;
    }
  }

  spawnCallout(i18nKey, x, y, color = '#f5e6c8', params = null) {
    const dup = this.callouts.some(
      (c) => c.active && c.key === i18nKey && c.elapsed < 0.6 && Math.hypot(c.x - x, c.y - y) < 2.6
    );
    if (dup) return;
    const slot = this.callouts.find((c) => !c.active) || this.callouts[0];
    slot.stack = this.callouts.filter((c) => c.active && c !== slot && c.elapsed < 0.8 && Math.abs(c.x - x) < 1.4 && Math.abs(c.y - y) < 0.8).length;
    slot.active = true;
    slot.key = i18nKey;
    slot.params = params;
    slot.x = x;
    slot.y = y;
    slot.elapsed = 0;
    slot.duration = 1.45;
    slot.color = color;
  }

  update(dt) {
    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - dt);
      if (this.shakeTime === 0) this.shakeIntensity = 0;
    }

    for (const a of this.arrows) {
      if (!a.active) continue;
      a.elapsed += dt;
      if (a.elapsed >= a.duration) {
        a.active = false;
      }
    }

    for (const p of this.particles) {
      if (!p.active) continue;
      p.elapsed += dt;
      if (p.elapsed >= p.duration) {
        p.active = false;
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.kind === 'ink') {
        p.vx *= 0.92;
        p.vy *= 0.92;
      } else {
        p.size += dt * 4.5;
      }
    }

    for (const c of this.callouts) {
      if (!c.active) continue;
      c.elapsed += dt;
      if (c.elapsed >= c.duration) {
        c.active = false;
      }
    }

    for (const b of this.beams) {
      if (!b.active) continue;
      b.elapsed += dt;
      if (b.elapsed >= b.duration) {
        b.active = false;
      }
    }
  }

  getShakeOffset() {
    if (this.shakeTime <= 0) return { x: 0, y: 0 };
    const mag = this.shakeIntensity * (this.shakeTime / 0.32);
    return {
      x: (Math.random() - 0.5) * mag * 2,
      y: (Math.random() - 0.5) * mag * 2,
    };
  }

  // Ground scars rendered beneath squads: fallen shields, broken splinters, and soot craters.
  renderGround(ctx, proj) {
    if (this.scars.length === 0) return;
    const c = proj.c;
    ctx.save();
    for (const s of this.scars) {
      const [px, py] = proj.point(s.x, s.y);
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(s.angle);
      if (s.kind === 'crater') {
        ctx.fillStyle = 'rgba(34, 28, 24, 0.34)';
        ctx.beginPath();
        ctx.ellipse(0, 0, s.radius * c, s.radius * 0.65 * c, 0, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = s.color === PALETTE.hanPrimary ? 'rgba(28, 94, 82, 0.32)' : 'rgba(140, 38, 30, 0.32)';
        ctx.beginPath();
        ctx.ellipse(0, 0, c * 0.24, c * 0.14, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(20, 17, 16, 0.45)';
        ctx.lineWidth = Math.max(1.2, c * 0.03);
        ctx.beginPath();
        ctx.moveTo(-c * 0.16, -c * 0.05);
        ctx.lineTo(c * 0.16, c * 0.05);
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  // Positions are stored in grid units; arcs and rising motion are applied in screen space.
  render(ctx, proj) {
    const c = proj.c;

    for (const p of this.particles) {
      if (!p.active) continue;
      const alpha = Math.max(0, 1 - p.elapsed / p.duration);
      const [px, py] = proj.point(p.x, p.y);
      ctx.save();
      ctx.globalAlpha = p.kind === 'smoke' ? alpha * 0.52 : alpha * 0.85;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(px, py - p.rise * p.elapsed * c, p.size * (c / 64), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    for (const a of this.arrows) {
      if (!a.active) continue;
      const u = Math.min(1, a.elapsed / a.duration);
      const [ax, ay] = proj.point(a.fromX, a.fromY);
      const [bx, by] = proj.point(a.toX, a.toY);
      const at = (s) => [ax + (bx - ax) * s, ay + (by - ay) * s - 2 * s * (1 - s) * a.lift * c];
      const [tailX, tailY] = at(Math.max(0, u - 0.18));
      const [headX, headY] = at(u);

      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(28, 20, 14, 0.92)';
      ctx.lineWidth = Math.max(1.4, c * 0.04);
      ctx.beginPath();
      ctx.moveTo(tailX, tailY);
      ctx.lineTo(headX, headY);
      ctx.stroke();
      ctx.strokeStyle = a.faction === FACTIONS.HAN ? PALETTE.hanPrimary : PALETTE.chuPrimary;
      ctx.lineWidth = Math.max(2.4, c * 0.08);
      ctx.beginPath();
      ctx.moveTo(tailX, tailY);
      ctx.lineTo(tailX + (headX - tailX) * 0.25, tailY + (headY - tailY) * 0.25);
      ctx.stroke();
      ctx.restore();
    }

    for (const b of this.beams) {
      if (!b.active) continue;
      const p = b.elapsed / b.duration;
      const alpha = Math.max(0, 1 - p);
      ctx.save();
      ctx.globalAlpha = alpha;
      if (b.kind === 'bolt') {
        const [fx, fy] = proj.point(b.fromX, b.fromY);
        const [tx, ty] = proj.point(b.toX, b.toY);
        ctx.strokeStyle = b.faction === FACTIONS.HAN ? PALETTE.hanPrimary : PALETTE.chuPrimary;
        ctx.lineWidth = Math.max(3, c * 0.09);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(fx, fy);
        ctx.lineTo(tx, ty);
        ctx.stroke();
        ctx.strokeStyle = '#f5e6c8';
        ctx.lineWidth = Math.max(1.2, c * 0.035);
        ctx.stroke();
      } else if (b.kind === 'slash') {
        const [sx, sy] = proj.point(b.x, b.y);
        const heading = Math.atan2(proj.screenY(b.angle), proj.screenX(b.angle));
        const from = heading - 1.25 * b.flip;
        const to = from + 2.5 * b.flip * Math.min(1, p * 2.2);
        ctx.lineCap = 'round';
        ctx.strokeStyle = '#1f1915';
        // A blade mark stays solid for most of its short life
        ctx.globalAlpha = Math.min(1, alpha * 2);
        ctx.lineWidth = Math.max(3, c * 0.17 * (1 - p * 0.6));
        ctx.beginPath();
        ctx.arc(sx - Math.cos(heading) * c * 0.2, sy - Math.sin(heading) * c * 0.2, b.radius * c, from, to, b.flip < 0);
        ctx.stroke();
        ctx.strokeStyle = '#f5e6c8';
        ctx.lineWidth = Math.max(1.4, c * 0.065 * (1 - p * 0.6));
        ctx.stroke();
      } else if (b.kind === 'counter') {
        const [cx, cy] = proj.point(b.x, b.y);
        const s = c * (0.28 + p * 0.14);
        ctx.strokeStyle = '#f2c14e';
        ctx.lineWidth = Math.max(2.4, c * 0.075 * (1 - p * 0.5));
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(cx - s, cy - s * 0.85);
        ctx.lineTo(cx + s, cy + s * 0.85);
        ctx.moveTo(cx + s * 0.7, cy - s * 0.7);
        ctx.lineTo(cx - s * 0.7, cy + s * 0.7);
        ctx.stroke();
      } else {
        const [rx, ry] = proj.point(b.x, b.y);
        ctx.strokeStyle = b.color;
        ctx.lineWidth = Math.max(2.2, c * 0.07 * alpha);
        ctx.beginPath();
        ctx.arc(rx, ry, Math.max(0.2, b.radius * p) * c, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    const pendingCallouts = [];
    for (const callout of this.callouts) {
      if (!callout.active) continue;
      const progress = callout.elapsed / callout.duration;
      const alpha = progress < 0.7 ? 1 : Math.max(0, (1 - progress) / 0.3);
      const [px, py] = proj.point(callout.x, callout.y);
      const rise = callout.elapsed * 0.48 * c;
      const text = t(callout.key, callout.params);
      const fontSize = Math.max(13, Math.round(c * 0.32));
      ctx.font = `800 ${fontSize}px "Alegreya SC", Georgia, serif`;
      const w = ctx.measureText(text).width + 10;
      const h = fontSize + 7;
      pendingCallouts.push({ callout, text, fontSize, alpha, x: px, y: py - rise, w, h });
    }
    const resolved = resolveCalloutBoxes(pendingCallouts, proj.width, proj.height);
    for (const box of resolved) {
      ctx.save();
      ctx.globalAlpha = box.alpha;
      ctx.font = `800 ${box.fontSize}px "Alegreya SC", Georgia, serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 4;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(20, 15, 12, 0.92)';
      ctx.strokeText(box.text, box.x, box.y);
      ctx.fillStyle = box.callout.color;
      ctx.fillText(box.text, box.x, box.y);
      ctx.restore();
    }
  }
}
