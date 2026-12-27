import type { V2 } from '../sim/vec';
import type { ScreenOverlay } from './screenOverlay';

/** What the mark shows: the group's centre and spread, and the area of its task (a segment with a depth), if it has one. */
export interface GroupMarkSpec { label?: string; centre: V2; r: number; area: { a: V2; b: V2; depthM: number } | null; color: string }

const LIFT = 2;
const RING_STEPS = 48;
const EDGE_STEP_M = 40;
const WIDTH_PX = 2.5;
/** The names of all groups: only in the far view (the renderer's own `far`: under 1 px a metre), this many at most. */
const NAMES = { farPpm: 1, max: 24 } as const;

/**
 * 6.0 battle groups: the map mark of the group the player has selected in the groups panel (ui/groupsPanel.ts) —
 * a ring round its units, the outline of its task area, and a dashed line from one to the other. Draped over the
 * ground and stroked on the 2D overlay (over the map, under the panels); the points are rebuilt only when the spec changes.
 */
export class GroupMark {
  private sig = '';
  private color = '#fff';
  /** The group's name, written at its centre (the map labels of the old fronts are not drawn with the groups). */
  private label = '';
  private top: [number, number, number] = [0, 0, 0];
  /** Polylines in world space (x, y, z triples); `dashed` for the link. */
  private lines: { pts: number[]; dashed: boolean }[] = [];
  private readonly tmp = { x: 0, y: 0 };
  private names: { label: string; color: string; x: number; y: number; z: number; w?: number }[] = [];
  private readonly boxes: number[] = [];

  constructor(private readonly heightAt: (x: number, z: number) => number) {}

  private line(pts: readonly V2[], closed: boolean, dashed = false): void {
    const out: number[] = [];
    const n = pts.length;
    const push = (x: number, z: number): void => { out.push(x, this.heightAt(x, z) + LIFT, z); };
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / EDGE_STEP_M));
      for (let k = 0; k < steps; k++) push(a.x + ((b.x - a.x) * k) / steps, a.z + ((b.z - a.z) * k) / steps);
    }
    const last = closed ? pts[0] : pts[n - 1];
    push(last.x, last.z);
    this.lines.push({ pts: out, dashed });
  }

  set(spec: GroupMarkSpec | null): void {
    const r = (v: V2): string => `${Math.round(v.x / 5)},${Math.round(v.z / 5)}`;
    const sig = spec ? `${spec.label ?? ''}|${r(spec.centre)}|${Math.round(spec.r / 5)}|${spec.area ? `${r(spec.area.a)}|${r(spec.area.b)}|${spec.area.depthM}` : '-'}|${spec.color}` : '';
    if (sig === this.sig) return;
    this.sig = sig;
    this.lines = [];
    if (!spec) return;
    this.color = spec.color;
    this.label = spec.label ?? '';
    this.top = [spec.centre.x, this.heightAt(spec.centre.x, spec.centre.z) + LIFT, spec.centre.z];
    const ring: V2[] = [];
    for (let i = 0; i < RING_STEPS; i++) { const a = (i / RING_STEPS) * Math.PI * 2; ring.push({ x: spec.centre.x + Math.cos(a) * spec.r, z: spec.centre.z + Math.sin(a) * spec.r }); }
    this.line(ring, true);
    const ar = spec.area;
    if (!ar) return;
    // the area: the segment a - b widened by half its depth all round (a point: a square of its depth)
    const dx = ar.b.x - ar.a.x;
    const dz = ar.b.z - ar.a.z;
    const len = Math.hypot(dx, dz);
    const ux = len > 1 ? dx / len : 1;
    const uz = len > 1 ? dz / len : 0;
    const h = ar.depthM * 0.5;
    const c = (p: V2, along: number, across: number): V2 => ({ x: p.x + ux * along * h - uz * across * h, z: p.z + uz * along * h + ux * across * h });
    this.line([c(ar.a, -1, 1), c(ar.b, 1, 1), c(ar.b, 1, -1), c(ar.a, -1, -1)], true);
    const mid = { x: (ar.a.x + ar.b.x) / 2, z: (ar.a.z + ar.b.z) / 2 };
    const d = Math.hypot(mid.x - spec.centre.x, mid.z - spec.centre.z);
    if (d > spec.r) this.line([{ x: spec.centre.x + ((mid.x - spec.centre.x) / d) * spec.r, z: spec.centre.z + ((mid.z - spec.centre.z) / d) * spec.r }, mid], false, true);
  }

  /**
   * The names of all the side's groups, most important first. Drawn in the FAR view only (under NAMES.farPpm pixels
   * a metre, where single units are no longer told apart), never near; at most NAMES.max of them, and none that
   * would cover one already written.
   */
  setNames(list: readonly { label: string; at: V2; color: string }[]): void {
    this.names = list.map((n) => ({ label: n.label, color: n.color, x: n.at.x, y: this.heightAt(n.at.x, n.at.z) + LIFT, z: n.at.z }));
  }

  /** Call after the unit counters: the names lie over them, each on a dark plate. */
  drawNames(o: ScreenOverlay, ppm: number): void {
    if (this.names.length === 0 || ppm >= NAMES.farPpm) return;
    const g = o.ctx;
    g.save();
    g.setLineDash([]);
    g.font = '600 12px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const boxes = this.boxes;
    boxes.length = 0;
    const W = g.canvas.clientWidth || g.canvas.width;
    const H = g.canvas.clientHeight || g.canvas.height;
    let n = 0;
    for (const m of this.names) {
      if (n >= NAMES.max) break;
      if (!o.project(m.x, m.y, m.z, this.tmp)) continue;
      const x = this.tmp.x;
      const y = this.tmp.y - 22;
      if (x < 0 || y < 0 || x > W || y > H) continue;
      const hw = (m.w ??= g.measureText(m.label).width / 2 + 4);
      let free = true;
      for (let i = 0; i < boxes.length; i += 3) if (Math.abs(boxes[i] - x) < boxes[i + 2] + hw && Math.abs(boxes[i + 1] - y) < 20) { free = false; break; }
      if (!free) continue;
      boxes.push(x, y, hw);
      g.fillStyle = 'rgba(24,20,14,0.78)';
      g.fillRect(x - hw, y - 9, hw * 2, 18);
      g.fillStyle = m.color;
      g.fillText(m.label, x, y + 1);
      n++;
    }
    g.restore();
  }

  /** Stroke the mark (call between the overlay's begin and the labels). */
  draw(o: ScreenOverlay): void {
    if (this.lines.length === 0) return;
    const g = o.ctx;
    g.save();
    g.lineJoin = 'round';
    for (const pass of [0, 1]) {
      g.strokeStyle = pass === 0 ? 'rgba(20,16,10,0.55)' : this.color;
      g.lineWidth = pass === 0 ? WIDTH_PX + 2 : WIDTH_PX;
      for (const l of this.lines) {
        g.setLineDash(l.dashed ? [8, 6] : []);
        g.beginPath();
        let pen = false;
        for (let i = 0; i < l.pts.length; i += 3) {
          // (a point behind the camera breaks the stroke)
          if (!o.project(l.pts[i], l.pts[i + 1], l.pts[i + 2], this.tmp)) { pen = false; continue; }
          if (pen) g.lineTo(this.tmp.x, this.tmp.y);
          else g.moveTo(this.tmp.x, this.tmp.y);
          pen = true;
        }
        g.stroke();
      }
    }
    if (this.label && o.project(this.top[0], this.top[1], this.top[2], this.tmp)) {
      g.setLineDash([]);
      g.font = '600 13px system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'bottom';
      g.lineWidth = 3;
      g.strokeStyle = 'rgba(20,16,10,0.7)';
      g.strokeText(this.label, this.tmp.x, this.tmp.y - 26);
      g.fillStyle = this.color;
      g.fillText(this.label, this.tmp.x, this.tmp.y - 26);
    }
    g.restore();
  }

  dispose(): void { this.set(null); }
}
