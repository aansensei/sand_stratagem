// Numbered arrows, formation ghost markers, and unmistakable selected squad overlays.
import { t } from '../core/i18n.js';
import { FACTIONS } from '../core/constants.js';

export function drawCommandPlans(g, proj, columns, units) {
  for (const column of columns) {
    const members = units.filter((u) => (u.faction || FACTIONS.HAN) === (column.faction || FACTIONS.HAN) && column.unitIds.includes(u.id) && u.alive !== false);
    if (!members.length) continue;
    let previous = { x: members.reduce((n, u) => n + u.x, 0) / members.length, y: members.reduce((n, u) => n + u.y, 0) / members.length };
    g.save(); g.strokeStyle = column.color; g.fillStyle = column.color; g.lineWidth = 2; g.setLineDash([6, 4]);
    for (const [index, step] of column.steps.entries()) {
      if (index < (column.cursor || 0)) continue;
      let target = step.target;
      if (target.kind === 'COLUMN') {
        const other = columns.find((c) => c.id === target.columnId && c.faction === column.faction);
        const friends = other ? units.filter((u) => other.unitIds.includes(u.id)) : [];
        if (!friends.length) continue;
        target = { x: friends.reduce((n, u) => n + u.x, 0) / friends.length, y: friends.reduce((n, u) => n + u.y, 0) / friends.length };
      }
      const [ax, ay] = proj.point(previous.x, previous.y); const [bx, by] = proj.point(target.x, target.y);
      g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke();
      const angle = Math.atan2(by - ay, bx - ax);
      g.beginPath(); g.moveTo(bx, by); g.lineTo(bx - 10 * Math.cos(angle - .5), by - 10 * Math.sin(angle - .5)); g.lineTo(bx - 10 * Math.cos(angle + .5), by - 10 * Math.sin(angle + .5)); g.closePath(); g.fill();
      g.font = 'bold 11px sans-serif'; g.textAlign = 'center'; g.fillText(`${column.id}.${index + 1}`, bx, by - 12);
      previous = target;
    }
    g.restore();
  }
}

export function drawFormationGhosts(g, proj, slots, dragLine = null) {
  if (!Array.isArray(slots) || !slots.length) return;
  g.save();
  if (dragLine && dragLine.a && dragLine.b) {
    const [ax, ay] = proj.point(dragLine.a.x, dragLine.a.y);
    const [bx, by] = proj.point(dragLine.b.x, dragLine.b.y);
    g.strokeStyle = 'rgba(20, 122, 104, 0.85)';
    g.lineWidth = 2.5;
    g.setLineDash([6, 4]);
    g.beginPath();
    g.moveTo(ax, ay);
    g.lineTo(bx, by);
    g.stroke();
    g.setLineDash([]);
  }
  const r = Math.max(7, proj.c * 0.28);
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const [sx, sy] = proj.point(slot.x, slot.y);
    g.fillStyle = 'rgba(36, 122, 104, 0.26)';
    g.strokeStyle = '#186254';
    g.lineWidth = 2;
    g.beginPath();
    g.arc(sx, sy, r, 0, Math.PI * 2);
    g.fill();
    g.stroke();

    if (Number.isFinite(slot.facing)) {
      const [fx, fy] = proj.point(slot.x + Math.cos(slot.facing) * 0.48, slot.y + Math.sin(slot.facing) * 0.48);
      const ang = Math.atan2(fy - sy, fx - sx);
      const tipX = sx + Math.cos(ang) * (r + 7);
      const tipY = sy + Math.sin(ang) * (r + 7);
      g.fillStyle = '#186254';
      g.beginPath();
      g.moveTo(tipX, tipY);
      g.lineTo(tipX - 6 * Math.cos(ang - 0.55), tipY - 6 * Math.sin(ang - 0.55));
      g.lineTo(tipX - 6 * Math.cos(ang + 0.55), tipY - 6 * Math.sin(ang + 0.55));
      g.closePath();
      g.fill();
    }
  }
  g.restore();
}

export function drawSelectedOrderLines(g, proj, units, selectedIds) {
  if (!selectedIds || selectedIds.size === 0) return;
  const selected = [];
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.alive !== false && !u.fled && selectedIds.has(u.id)) selected.push(u);
  }
  if (!selected.length) return;

  g.save();
  const ringR = Math.max(10, proj.c * 0.42);
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < selected.length; i++) {
    const u = selected[i];
    const [ux, uy] = proj.point(u.x, u.y);
    sumX += ux;
    sumY += uy;

    // Bright double selection ring around every selected squad
    g.strokeStyle = '#fff5d6';
    g.lineWidth = 4;
    g.beginPath();
    g.arc(ux, uy, ringR, 0, Math.PI * 2);
    g.stroke();
    g.strokeStyle = '#1a8b74';
    g.lineWidth = 2.2;
    g.beginPath();
    g.arc(ux, uy, ringR, 0, Math.PI * 2);
    g.stroke();

    // Destination line for active MOVE, FALL_BACK, FOCUS, or tactical order
    const dest = u.playerOrder && Number.isFinite(u.playerOrder.x) && Number.isFinite(u.playerOrder.y)
      ? { x: u.playerOrder.x, y: u.playerOrder.y, kind: u.playerOrder.kind }
      : u.tacticalOrder && Number.isFinite(u.tacticalOrder.x) && Number.isFinite(u.tacticalOrder.y)
        ? { x: u.tacticalOrder.x, y: u.tacticalOrder.y, kind: u.tacticalOrder.kind }
        : null;
    if (dest && dest.kind !== 'HOLD' && Math.hypot(dest.x - u.x, dest.y - u.y) > 0.28) {
      const [dx, dy] = proj.point(dest.x, dest.y);
      const isAttack = dest.kind === 'FOCUS' || dest.kind === 'CHARGE' || dest.kind === 'ATTACK_MOVE';
      g.strokeStyle = isAttack ? 'rgba(187, 80, 56, 0.85)' : 'rgba(26, 139, 116, 0.85)';
      g.lineWidth = 2;
      g.setLineDash([5, 4]);
      g.beginPath();
      g.moveTo(ux, uy);
      g.lineTo(dx, dy);
      g.stroke();
      g.setLineDash([]);
      g.fillStyle = isAttack ? '#bb5038' : '#1a8b74';
      g.beginPath();
      g.arc(dx, dy, Math.max(4, proj.c * 0.14), 0, Math.PI * 2);
      g.fill();
    }
  }

  // Group count badge near the top of the selection centroid
  const cx = sumX / selected.length;
  const cy = sumY / selected.length - ringR - 14;
  const label = String(selected.length);
  g.font = 'bold 13px sans-serif';
  const tw = Math.max(22, g.measureText(label).width + 12);
  g.fillStyle = '#186254';
  g.strokeStyle = '#fff5d6';
  g.lineWidth = 2;
  g.beginPath();
  g.roundRect(cx - tw * 0.5, cy - 11, tw, 22, 11);
  g.fill();
  g.stroke();
  g.fillStyle = '#fff5d6';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(label, cx, cy + 0.5);
  g.restore();
}

export function drawColumnBadges(g, proj, units, columns, selected, zoom, showBoth = false) {
  const written = [];
  for (const unit of units) {
    if ((!showBoth && unit.faction !== FACTIONS.HAN) || unit.alive === false || unit.fled) continue;
    const col = columns.find((c) => (c.faction || FACTIONS.HAN) === unit.faction && c.unitIds.includes(unit.id));
    if (!col) continue;
    const [x, y] = proj.point(unit.x, unit.y);
    g.save(); g.fillStyle = col.color; g.beginPath(); g.arc(x + proj.c * .3, y - proj.c * .35, Math.max(5, proj.c * .13), 0, Math.PI * 2); g.fill();
    g.fillStyle = '#f1e9d6'; g.font = 'bold 9px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(col.id), x + proj.c * .3, y - proj.c * .35);
    // Order words show when zoomed in or for a lone selection, so a group never stacks them
    if (unit.orderLabel && (zoom >= 2 || (selected?.size === 1 && selected.has(unit.id)))) {
      g.font = '10px sans-serif'; g.strokeStyle = '#f1e9d6'; g.lineWidth = 3;
      const text = t(unit.orderReason || `order.${unit.orderLabel}`);
      // Neighbours carrying the same order share one label instead of stacking it over the figures
      const width = g.measureText(text).width;
      const top = y + proj.c * .52;
      if (!written.some((w) => w.text === text && Math.abs(w.x - x) < Math.max(width, proj.c * 1.4) && Math.abs(w.y - top) < Math.max(14, proj.c * .7))) {
        written.push({ text, x, y: top });
        g.strokeText(text, x, top); g.fillStyle = '#141110'; g.fillText(text, x, top);
      }
    }
    g.restore();
  }
}
