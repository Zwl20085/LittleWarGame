import { ARMS } from '../sim/groups/salvoPlan';
import * as THREE from 'three';
import { attackAxes, sideNormal, type AttackAxisView, type DrawnLine } from '../sim/drawnOrders';
import { missionLive, type FireMission, type FireShape } from '../sim/fireTable';
import type { V2 } from '../sim/vec';
import type { World } from '../sim/world';
import type { ScreenOverlay } from './screenOverlay';
import type { CounterMask } from './overlay/counterMask';
import { arrowhead, mark, polyline, sampleSegment, tick } from './overlay/inkShapes';
import { hex6, InkBuffer, inkMesh, inkUniforms, swapGeometry, type InkView, type StrokeStyle } from './overlay/inkStroke';
import { edgeHex, inkHex, rimHex } from './overlay/inkPalette';

/**
 * 6.0 drawn orders on the map (docs/V6_DESIGN.md 3.2), in the staff-map ink of render/overlay:
 *  - a defence line: a brass double line along the drawn polyline with teeth on the enemy side, dashed until its
 *    works are finished, red-dashed while blocked;
 *  - an attack axis: a thick arrow from the tail through its waypoints to the objective, coloured by the task's state
 *    (forming = brass, active = red-orange, blocked = grey-violet, done = green, failed = dark grey), with a bar across
 *    the tail (the start line);
 *  - the preview of the order being drawn: the polyline, ghost marks where works will stand (crosses where the ground
 *    refuses one) and bad segments in red.
 *  - fire missions (own only; the player's red, the HQ's brass): the shape hatched, dashed while it waits.
 * One merged mesh for the standing orders (rebuilt only when their signature changes), one for the preview. Labels
 * (units and state) are drawn on the 2D overlay; the HUD supplies the text.
 */

const LIFT = 3.6;
const BIAS = 0.0085;
const SAMPLE_M = 8;
const DARK = '#1c1f1b';

export const AXIS_COLOR: Record<string, string> = {
  proposed: '#d9a640', forming: '#d9a640', enRoute: '#e0662e', active: '#e0662e', blocked: '#8d7fa8', done: '#6fa565', failed: '#6b6a66',
};
export const LINE_COLOR = { building: '#d9a640', done: '#c9c2ae', blocked: '#c8553d', bad: '#c8553d', ghost: '#f1e6c8' } as const;

export interface DrawnPreview {
  readonly tool: 'line' | 'arrow' | 'barrage';
  readonly points: readonly V2[];
  /** Line tool: enemy side, segments the ground refuses, and the ghost sites. */
  readonly side?: number;
  /** Barrage tool: the shape, and how far its shells scatter beyond it (m, the 95 % ring). */
  readonly shape?: FireShape;
  readonly scatterM?: number;
  readonly badSegments?: readonly number[];
  readonly sites?: readonly { readonly pos: V2; readonly facing: number; readonly ok: boolean; readonly kind: string; readonly start?: V2; readonly end?: V2 }[];
}

export interface DrawnSelection { readonly kind: 'line' | 'arrow' | 'barrage'; readonly id: number }

function mix(h: number, v: number): number {
  return Math.imul(h ^ (v | 0), 16777619) >>> 0;
}

const dense = (pts: readonly V2[]): V2[] => pts.slice(1).flatMap((b, i) => sampleSegment(pts[i], b, SAMPLE_M).slice(i === 0 ? 0 : 1));

function drawLine(b: InkBuffer, l: Pick<DrawnLine, 'points' | 'side' | 'state'>, k: number, selected: boolean): void {
  const hex = l.state === 'done' ? LINE_COLOR.done : l.state === 'blocked' ? LINE_COLOR.blocked : LINE_COLOR.building;
  const st: StrokeStyle = { ink: inkHex(hex), rim: rimHex(hex), rimK: 1.1, alpha: 0.95, dash: l.state === 'done' ? 'solid' : 'dash' };
  const pts = dense(l.points);
  const rail = (selected ? 4.2 : 3.2) * k;
  for (const o of [rail, -rail]) polyline(b, pts, { half: (selected ? 1.5 : 1.0) * k, shift: o }, st);
  const solid: StrokeStyle = { ...st, dash: 'solid' };
  for (let i = 1; i < l.points.length; i++) {
    const a = l.points[i - 1];
    const c = l.points[i];
    const len = Math.hypot(c.x - a.x, c.z - a.z);
    const en = sideNormal(a, c, l.side);
    const n = Math.max(1, Math.floor(len / 24));
    // Teeth on the enemy side (the fortify order's crenels, closer set).
    for (let j = 0; j < n; j++) {
      const t = (j + 0.5) / n;
      tick(b, { x: a.x + (c.x - a.x) * t, z: a.z + (c.z - a.z) * t }, en, rail + 1.5 * k, rail + 7 * k, 2.2 * k, solid);
    }
  }
  for (const p of [l.points[0], l.points[l.points.length - 1]]) mark(b, p, { x: 1, z: 0 }, [[-4 * k, 4 * k], [4 * k, 4 * k]], solid);
}

function drawAxis(b: InkBuffer, pts: readonly V2[], hex: string, factionHex: string, k: number, selected: boolean, dashed: boolean): void {
  if (pts.length < 2) return;
  const ink = inkHex(hex, 0.8, 0.7);
  const st: StrokeStyle = { ink, rim: edgeHex(factionHex), rimK: 1.4, alpha: 0.95, dash: dashed ? 'dash' : 'solid', taperPx: 10 };
  const half = (selected ? 5.2 : 4.2) * k;
  const d = dense(pts);
  const headLen = 6 * half + 8;
  const halfs = d.map((_, i) => half * (0.5 + 0.5 * Math.min(1, (i / Math.max(1, d.length - 1)) * 1.3)));
  polyline(b, d, { half: halfs }, { ...st, headPx: headLen });
  const a = pts[pts.length - 2];
  const c = pts[pts.length - 1];
  const l = Math.hypot(c.x - a.x, c.z - a.z) || 1;
  arrowhead(b, c, { x: (c.x - a.x) / l, z: (c.z - a.z) / l }, headLen, 2.6 * half + 2, { ...st, dash: 'solid' });
  // The start line: a bar across the tail.
  const l0 = Math.hypot(pts[1].x - pts[0].x, pts[1].z - pts[0].z) || 1;
  const n0 = { x: -(pts[1].z - pts[0].z) / l0, z: (pts[1].x - pts[0].x) / l0 };
  tick(b, pts[0], n0, -14 * k, 14 * k, 1.6 * k, { ink, rim: DARK, rimK: 0.9, alpha: 0.95 });
  // Waypoints: small lozenges.
  for (const p of pts.slice(1, -1)) mark(b, p, { x: 1, z: 0 }, [[-5 * k, 0.4], [0, 5 * k], [5 * k, 0.4]], { ink, rim: DARK, rimK: 0.9, alpha: 0.95 });
}

export const BARRAGE_COLOR = '#c8553d';
/** Corners of a barrage's shape, grown by `by` metres (a circle as a ring of points). */
function outline(s: FireShape, by: number): V2[] {
  const dx = s.b.x - s.a.x;
  const dz = s.b.z - s.a.z;
  const l = Math.hypot(dx, dz);
  const c = { x: (s.a.x + s.b.x) / 2, z: (s.a.z + s.b.z) / 2 };
  if (l < 1) return Array.from({ length: 25 }, (_, i) => ({ x: c.x + Math.cos((i * Math.PI) / 12) * (s.halfW + by), z: c.z + Math.sin((i * Math.PI) / 12) * (s.halfW + by) }));
  const u = { x: dx / l, z: dz / l };
  const at = (p: number, q: number): V2 => ({ x: c.x + u.x * p - u.z * q, z: c.z + u.z * p + u.x * q });
  const p = l / 2 + by;
  const q = s.halfW + by;
  return [at(-p, -q), at(p, -q), at(p, q), at(-p, q), at(-p, -q)];
}
/** A fire mission: its outline, hatched; `scatter`: a dotted second outline where its shells may still fall. */
function drawBarrage(b: InkBuffer, s: FireShape, hex: string, selected: boolean, dashed: boolean, scatter = 0): void {
  const st: StrokeStyle = { ink: inkHex(hex), rim: rimHex(hex), rimK: 1, alpha: 0.95, dash: dashed ? 'dash' : 'solid' };
  polyline(b, dense(outline(s, 0)), { half: selected ? 2 : 1.3 }, st);
  const l = Math.hypot(s.b.x - s.a.x, s.b.z - s.a.z);
  const round = l < 1;
  const u = round ? { x: 1, z: 0 } : { x: (s.b.x - s.a.x) / l, z: (s.b.z - s.a.z) / l };
  const c = { x: (s.a.x + s.b.x) / 2, z: (s.a.z + s.b.z) / 2 };
  const L = round ? s.halfW : l / 2;
  for (let p = -L + 7; p < L; p += 14) {
    const q = round ? Math.sqrt(Math.max(0, s.halfW * s.halfW - p * p)) : s.halfW;
    if (q < 3) continue;
    const at = (v: number): V2 => ({ x: c.x + u.x * p - u.z * v, z: c.z + u.z * p + u.x * v });
    polyline(b, sampleSegment(at(-q), at(q), SAMPLE_M), { half: 0.6 }, { ...st, alpha: 0.6, dash: 'solid' });
  }
  if (scatter > 0) polyline(b, dense(outline(s, scatter)), { half: 0.9 }, { ...st, alpha: 0.75, dash: 'dot' });
}

export class DrawnInk {
  readonly group = new THREE.Group();
  private readonly standing: THREE.Mesh;
  private readonly preview: THREE.Mesh;
  private readonly uniforms = inkUniforms(1, BIAS);
  private readonly previewUniforms = inkUniforms(0.85, BIAS);
  private readonly view: InkView = { ppm: 1, rimK: 1 };
  private readonly standingBuf: InkBuffer;
  private readonly previewBuf: InkBuffer;
  private sig = NaN;
  private previewSig = '';
  /** The drawn object the player clicked (drawn heavier; Delete cancels it). */
  selected: DrawnSelection | null = null;
  /** Orders issued but not yet in the sim's state (a paused game applies commands on its next tick): drawn as ghosts. */
  pending: { readonly tool: 'line' | 'arrow' | 'barrage'; readonly points: readonly V2[]; readonly side: number; readonly shape?: FireShape }[] = [];
  /** Label texts (set by the HUD; null = no labels). */
  lineLabel: ((l: DrawnLine) => string) | null = null;
  axisLabel: ((a: AttackAxisView) => string) | null = null;
  fireLabel: ((m: FireMission) => string) | null = null;

  constructor(private readonly heightAt: (x: number, z: number) => number) {
    this.standing = inkMesh(this.uniforms, this.view, 6);
    this.preview = inkMesh(this.previewUniforms, this.view, 7);
    this.standingBuf = new InkBuffer(heightAt, LIFT);
    this.previewBuf = new InkBuffer(heightAt, LIFT);
    this.preview.visible = false;
    this.group.add(this.standing, this.preview);
  }

  setCounterMask(mask: CounterMask | null): void {
    this.view.mask = mask;
  }

  /** Per frame: zoom, and a rebuild when a drawn order changed. Spectators see every faction's. */
  sync(w: World, playerId: number, spectator: boolean, visible: boolean, ppm: number): void {
    this.view.ppm = ppm;
    this.view.widthK = spectator ? 0.85 : 1;
    this.standing.visible = visible;
    if (!visible) return;
    let h = mix(2166136261, spectator ? 7 : playerId + 11);
    h = mix(h, this.selected ? (this.selected.kind === 'line' ? 1 : this.selected.kind === 'arrow' ? 2 : 3) * 100000 + this.selected.id : 0);
    for (const p of this.pending) h = mix(mix(h, p.points.length + (p.tool === 'line' ? 50 : 90)), Math.round(p.points[0].x + p.points[p.points.length - 1].z));
    for (const f of w.factions) {
      if ((!spectator && f.id !== playerId) || !f.alive) continue;
      for (const l of f.drawn?.lines ?? []) h = mix(mix(mix(h, l.id * 8 + l.state.length), l.points.length), Math.round(l.points[0].x + l.points[0].z));
      for (const t of f.command.tasks.list) {
        h = mix(mix(mix(h, t.id * 16 + t.state.length + 3), t.axis.length), Math.round(t.axis[0].x + t.axis[t.axis.length - 1].z));
      }
      if (f.id === playerId && !spectator) for (const m of f.command.fire?.missions ?? []) if (missionLive(m)) h = mix(mix(h, m.id * 8 + m.state.length + 5), Math.round(m.shape.a.x + m.shape.b.z));
      if (f.id === playerId && !spectator && f.salvo) h = mix(mix(h, (f.salvo.fired.salvo + f.salvo.fired.missile) * 64 + f.salvo.shots.length), f.salvo.asks.reduce((n, a) => n + a.id, 7));
    }
    if (h === this.sig) return;
    this.sig = h;
    const b = this.standingBuf;
    b.reset();
    for (const f of w.factions) {
      if ((!spectator && f.id !== playerId) || !f.alive) continue;
      const fc = hex6(f.color);
      const mine = f.id === playerId && !spectator;
      for (const l of f.drawn?.lines ?? []) drawLine(b, l, 1, mine && this.selected?.kind === 'line' && this.selected.id === l.id);
      for (const a of attackAxes(f)) drawAxis(b, a.points, AXIS_COLOR[a.state] ?? AXIS_COLOR.active, fc, 1, mine && this.selected?.kind === 'arrow' && this.selected.id === a.id, a.state === 'forming' || a.state === 'failed');
      if (!mine) continue;
      for (const m of f.command.fire?.missions ?? []) if (missionLive(m)) drawBarrage(b, m.shape, m.kind === 'player' ? BARRAGE_COLOR : LINE_COLOR.building, this.selected?.kind === 'barrage' && this.selected.id === m.id, m.state === 'waiting');
      // (rocket salvos: solid while they fall, dashed while the order waits for a battery)
      for (const s of f.salvo?.shots ?? []) drawBarrage(b, { a: s.at, b: s.at, halfW: s.spread || ARMS[s.arm].beatenM }, s.byPlayer ? BARRAGE_COLOR : LINE_COLOR.building, false, false);
      for (const a of f.salvo?.asks ?? []) drawBarrage(b, { a: a.at, b: a.at, halfW: a.spread || ARMS[a.arm].beatenM }, BARRAGE_COLOR, false, true);
      for (const p of this.pending) {
        if (p.tool === 'barrage') { if (p.shape) drawBarrage(b, p.shape, BARRAGE_COLOR, false, true); }
        else if (p.tool === 'line') drawLine(b, { points: p.points as V2[], side: p.side as 1 | -1, state: 'planned' }, 0.8, false);
        else drawAxis(b, p.points, AXIS_COLOR.forming, fc, 0.8, false, true);
      }
    }
    swapGeometry(this.standing, b);
  }

  /** The order being drawn (null clears). Rebuilt only when it changes. */
  setPreview(p: DrawnPreview | null, factionColor = '#d8cfb8'): void {
    if (!p || p.points.length === 0) {
      this.preview.visible = false;
      this.previewSig = '';
      return;
    }
    const r = (v: V2): string => `${Math.round(v.x)},${Math.round(v.z)}`;
    const sig = `${p.shape ? `${r(p.shape.a)};${r(p.shape.b)};${Math.round(p.shape.halfW)};${Math.round(p.scatterM ?? 0)}` : ''}${p.tool}|${p.side}|${p.points.map(r).join(';')}|${p.badSegments?.join(',')}|${p.sites?.length}|${p.sites?.filter((s) => s.ok).length}|${p.sites?.[0]?.kind}`;
    this.preview.visible = true;
    if (sig === this.previewSig) return;
    this.previewSig = sig;
    const b = this.previewBuf;
    b.reset();
    const pts = p.points;
    if (p.tool === 'barrage') { if (p.shape) drawBarrage(b, p.shape, BARRAGE_COLOR, false, false, p.scatterM ?? 0); }
    else if (pts.length === 1) mark(b, pts[0], { x: 1, z: 0 }, [[-6, 6], [6, 6]], { ink: LINE_COLOR.ghost, rim: DARK, alpha: 0.9 });
    else if (p.tool === 'arrow') drawAxis(b, pts, AXIS_COLOR.active, hex6(factionColor), 1, false, false);
    else {
      const bad = new Set(p.badSegments ?? []);
      for (let i = 1; i < pts.length; i++) {
        const hex = bad.has(i - 1) ? LINE_COLOR.bad : LINE_COLOR.ghost;
        polyline(b, sampleSegment(pts[i - 1], pts[i], SAMPLE_M), { half: 1.6 }, { ink: inkHex(hex, 0.9, 0.8), rim: DARK, rimK: 1, alpha: 0.95, dash: bad.has(i - 1) ? 'dot' : 'solid' });
        const en = sideNormal(pts[i - 1], pts[i], p.side ?? 1);
        const m = { x: (pts[i - 1].x + pts[i].x) / 2, z: (pts[i - 1].z + pts[i].z) / 2 };
        // One arrowhead per segment toward the enemy side.
        if (!bad.has(i - 1)) mark(b, m, en, [[4, 5], [6, 6], [10, 3], [16, 0.35]], { ink: inkHex(LINE_COLOR.building), rim: DARK, rimK: 0.9, alpha: 0.9 });
      }
      for (const v of pts) mark(b, v, { x: 1, z: 0 }, [[-3.5, 3.5], [3.5, 3.5]], { ink: LINE_COLOR.ghost, rim: DARK, alpha: 0.95 });
      for (const s of p.sites ?? []) {
        const f = { x: Math.cos(s.facing), z: Math.sin(s.facing) };
        if (!s.ok) {
          // A cross: the ground refuses this work.
          const red: StrokeStyle = { ink: LINE_COLOR.bad, rim: DARK, rimK: 0.8, alpha: 0.95 };
          mark(b, s.pos, { x: 0.707, z: 0.707 }, [[-6, 1.1], [6, 1.1]], red);
          mark(b, s.pos, { x: 0.707, z: -0.707 }, [[-6, 1.1], [6, 1.1]], red);
        } else if (s.kind === 'trench' && s.start && s.end) {
          polyline(b, [s.start, s.end], { half: 2.2 }, { ink: inkHex('#8a6f3e', 1, 1), rim: DARK, rimK: 0.6, alpha: 0.8 });
        } else if (s.kind === 'minefield') {
          const st: StrokeStyle = { ink: inkHex('#c8553d', 0.9, 0.8), rim: DARK, rimK: 0.6, alpha: 0.8, dash: 'dot' };
          const a = { x: s.pos.x - f.z * 22, z: s.pos.z + f.x * 22 };
          const c = { x: s.pos.x + f.z * 22, z: s.pos.z - f.x * 22 };
          polyline(b, sampleSegment(a, c, SAMPLE_M), { half: 3 }, st);
        } else {
          // A building: a block, larger for a bunker, a chevron for a gun position.
          const big = s.kind === 'bunker' ? 7 : 5;
          const st: StrokeStyle = { ink: inkHex(LINE_COLOR.ghost), rim: DARK, rimK: 1, alpha: 0.95 };
          if (s.kind === 'at_emplacement') mark(b, s.pos, f, [[-5, 6], [-2, 5], [3, 2.5], [7, 0.35]], st);
          else mark(b, s.pos, f, [[-big, big], [big, big]], st);
        }
      }
    }
    swapGeometry(this.preview, b);
  }

  /** Caption of each of the player's drawn orders (2D overlay). */
  drawLabels(o: ScreenOverlay, w: World, playerId: number, spectator: boolean, visible: boolean): void {
    if (!visible || spectator) return;
    const f = w.factions[playerId];
    if (!f?.alive) return;
    const g = o.ctx;
    const P = { x: 0, y: 0 };
    g.font = `700 ${12}px "Big Shoulders Stencil Display", "Oswald", "Microsoft YaHei", sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    // (command priority: a command of level high carries one amber bar at the plate's left edge, an urgent one two red bars)
    const plate = (at: V2, text: string, edge: string, level?: string): void => {
      if (!text || !o.project(at.x, this.heightAt(at.x, at.z) + 6, at.z, P) || !o.onScreen(P)) return;
      const tw = g.measureText(text).width + 12;
      g.save();
      g.translate(P.x, P.y - 18);
      g.fillStyle = 'rgba(39, 44, 39, 0.86)';
      g.fillRect(-tw / 2, -9, tw, 18);
      g.strokeStyle = edge;
      g.lineWidth = 2;
      g.strokeRect(-tw / 2 + 1, -8, tw - 2, 16);
      g.fillStyle = '#f1e6c8';
      g.fillText(text, 0, 1);
      if (level === 'high' || level === 'urgent') {
        g.fillStyle = level === 'urgent' ? '#e86050' : '#e0b040';
        g.fillRect(-tw / 2 - 5, -9, 3, 18);
        if (level === 'urgent') g.fillRect(-tw / 2 - 10, -9, 3, 18);
      }
      g.restore();
    };
    if (this.lineLabel) for (const l of f.drawn?.lines ?? []) plate(l.points[l.points.length >> 1], this.lineLabel(l), l.state === 'blocked' ? LINE_COLOR.blocked : LINE_COLOR.building, l.level);
    if (this.fireLabel) for (const m of f.command.fire?.missions ?? []) if (missionLive(m)) plate({ x: (m.shape.a.x + m.shape.b.x) / 2, z: (m.shape.a.z + m.shape.b.z) / 2 }, this.fireLabel(m), m.kind === 'player' ? BARRAGE_COLOR : LINE_COLOR.building);
    if (this.axisLabel) {
      for (const a of attackAxes(f)) {
        if (a.points.length < 2) continue;
        const i = Math.max(0, a.points.length - 2);
        const m = { x: (a.points[i].x + a.points[i + 1].x) / 2, z: (a.points[i].z + a.points[i + 1].z) / 2 };
        plate(m, this.axisLabel(a), AXIS_COLOR[a.state] ?? AXIS_COLOR.active, a.level);
      }
    }
  }

  dispose(): void {
    for (const m of [this.standing, this.preview]) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.group.removeFromParent();
  }
}
