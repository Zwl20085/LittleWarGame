import * as THREE from 'three';
import { COMMAND6_AB } from '../sim/groups/contracts';
import type { Faction, OperationKind } from '../sim/types';
import type { V2 } from '../sim/vec';
import type { World } from '../sim/world';
import { arrowhead, cumulative, polyline, tangentAt, tick } from './overlay/inkShapes';
import { InkBuffer, inkMesh, inkUniforms, setInkTowns, swapGeometry, type InkView, type StrokeStyle } from './overlay/inkStroke';
import type { CounterMask } from './overlay/counterMask';
import { edgeHex, inkHex, rimHex } from './overlay/inkPalette';

/**
 * Operation arrows: each army group's manoeuvre (`Front.opRoute`) drawn as a broad staff-map arrow
 * draped on the terrain in the faction's ink: a light translucent wash that deepens gently toward its edge
 * (no outline), widening from tail to head, wide for a frontal push and narrower and bowed for
 * a flank; a dotted ink line for infiltration; a ruled siege line with ticks toward the invested
 * place. A plan not yet under way (forming up) is a long-dashed ink line with a head. Pincers are
 * two converging arrows. The washes fade over towns so streets and roofs stay readable
 * (render/overlay/inkStroke.ts, inkShaders.ts).
 *
 * All routes live in one merged mesh (one draw call) rebuilt only when a route changes; the
 * per-frame work is a numeric signature check plus the zoom (fade, pixel scale).
 */

const KIND_CODE: Record<OperationKind, number> = { frontal: 0, flank: 0, pincer: 0, infiltrate: 1, siege: 2 };
/** Band width (m) per operation (the width says the kind of move); spectators see all a little narrower. */
const WIDTH_M: Record<OperationKind, number> = { frontal: 42, flank: 30, pincer: 30, infiltrate: 13, siege: 16 };
const SPECTATOR_K = 0.7;
/** Washes are never narrower than this many px per metre (42 m frontal >= ~9 px at 1440p). */
const WASH_MIN_PX_PER_M = 0.22;
/** Core half-width (px at 1440p) of the ink-line operations. */
const INK_HALF_PX: Partial<Record<OperationKind | 'plan', number>> = { infiltrate: 1.5, siege: 1.5, plan: 1.1 };
/** Rim (dark ink edge) strength of a siege line: it must not read like a road, river or rail. */
const SIEGE_RIM_K = 1.3;
/** Wash fill opacity of an executing move (deepening ~1.5x toward the edge). */
const FILL = 0.33;
/** 6.0: the ink of an arm's outline and of a shoulder's bracket (px half-width). */
const OUTLINE_HALF_PX = 1.6;
/** A shoulder's bracket: its ends turn this far toward the corridor (m). */
const BRACKET_M = 45;
const LIFT = 3;
const STEP = 6;
/** Tail taper (px). */
const TAPER_PX = 20;
/** Siege tick spacing (m) and length (px). */
const SIEGE_TICK_M = 11;
const SIEGE_TICK_PX = 8;
/** Depth pull toward the camera (NDC units, depthBias.ts): rides over trees and roofs. */
const BIAS = 0.006;
/** Minimum real time between arrow geometry rebuilds. */
const REBUILD_MIN_MS = 400;

export class OpArrows {
  readonly mesh: THREE.Mesh;
  private readonly uniforms = inkUniforms(1, BIAS);
  private readonly view: InkView = { ppm: 1, rimK: 1 };
  private sig = NaN;
  private rebuiltAt = -1e9;
  private townsSet = false;
  /** Reused across rebuilds (render/overlay/inkBuffer.ts). */
  private readonly buf: InkBuffer;
  /** Geometry rebuilds so far (a frozen battle must not rebuild). */
  get rebuilds(): number {
    return this.buf.commits;
  }

  constructor(heightAt: (x: number, z: number) => number) {
    this.mesh = inkMesh(this.uniforms, this.view, 4);
    this.buf = new InkBuffer(heightAt, LIFT);
  }

  /** Unit-counter screen mask (render/overlay/counterMask.ts): the ink fades where counters sit. */
  setCounterMask(mask: CounterMask | null): void {
    this.view.mask = mask;
  }

  /** Per frame: zoom fade and pixel scale. */
  update(ppm: number): void {
    // The broad washes step back once the camera is down among the troops; the ink lines (siege,
    // plan, infiltration) keep their strength at every zoom.
    const t = Math.min(1, Math.max(0, (ppm - 1.5) / 3));
    this.uniforms.uWashK.value = 1 - 0.6 * t;
    this.uniforms.uAlpha.value = 0.92;
    this.view.ppm = ppm;
  }

  /** Rebuild when any drawn route changed (player's faction, or all factions when spectating). */
  sync(w: World, playerId: number, spectator: boolean, visible: boolean): void {
    this.mesh.visible = visible;
    if (!visible) return;
    if (!this.townsSet) {
      this.townsSet = true;
      setInkTowns(this.uniforms, w.terrain.def.towns.map((t) => ({ x: t.x, z: t.z, r: t.r })));
    }
    let h = mix(2166136261, spectator ? 7 : playerId + 11);
    for (const f of w.factions) {
      if (!spectator && f.id !== playerId) continue;
      if (!f.alive) continue;
      for (const s of routesOf(f)) {
        const r = s.opRoute;
        if (!r || r.length < 2) continue;
        h = mix(h, f.id * 16 + s.id);
        h = mix(h, KIND_CODE[s.op] * 4 + (s.op === 'flank' ? 1 : 0) + (isPlanning(s) ? 8 : 0));
        h = mix(h, s.part ? s.part.length : 0);
        for (const p of r) h = mix(mix(h, Math.round(p.x)), Math.round(p.z));
      }
    }
    if (h === this.sig) return;
    // Routes shift a little on every group think; rebuilding the geometry more than a few times
    // a second is wasted work the eye cannot see.
    const now = performance.now();
    if (now - this.rebuiltAt < REBUILD_MIN_MS) return;
    this.rebuiltAt = now;
    this.sig = h;
    this.rebuild(w, playerId, spectator);
  }

  private rebuild(w: World, playerId: number, spectator: boolean): void {
    const b = this.buf;
    b.reset();
    for (const f of w.factions) {
      if ((!spectator && f.id !== playerId) || !f.alive) continue;
      const ink = inkHex(f.color);
      const rim = rimHex(f.color);
      for (const s of routesOf(f)) {
        if (!s.opRoute || s.opRoute.length < 2) continue;
        const pts = routeCurve(s);
        if (pts.length < 2) continue;
        const plan = isPlanning(s);
        const k = spectator ? SPECTATOR_K : 1;
        // Sieges keep their weight when spectating: the ticked ink line is the only sign of the investment.
        // (6.0: the pieces of the HQ's operation in thin ink over the arms' washes)
        if (s.part === 'shoulder') { polyline(b, s.opRoute, { half: OUTLINE_HALF_PX }, { ink: edgeHex(f.color), rim, rimK: 1.6, alpha: 0.97 }); continue; }
        if (s.part) { inkArrow(b, pts, (INK_HALF_PX.plan ?? 1) * 1.3, { ink: edgeHex(f.color), rim, rimK: 1.8, alpha: 0.95, dash: s.part === 'second' ? 'longDash' : 'solid' }); continue; }
        if (s.op === 'siege') siegeLine(b, pts, INK_HALF_PX.siege ?? 1, { ink, rim, rimK: SIEGE_RIM_K, alpha: plan ? 0.65 : 0.95 });
        else if (s.op === 'infiltrate') inkArrow(b, pts, (INK_HALF_PX.infiltrate ?? 1) * k, { ink, rim, rimK: 1.5, alpha: plan ? 0.7 : 0.95, dash: 'dot' });
        // A plan still forming up is an intent, not a mass on the move: a long-dashed ink line with a head.
        else if (plan) inkArrow(b, pts, (INK_HALF_PX.plan ?? 1) * k, { ink, rim, rimK: 1.8, alpha: 0.85, dash: 'longDash' });
        // (6.0: an arm of the HQ's operation is an OUTLINED arrow in the side's dark ink, no fill: the pale wash of the
        // old fronts read as a river on the map, the blue side's most of all)
        else if (COMMAND6_AB.on) outlineArrow(b, pts, WIDTH_M[s.op] * 1.6 * k, { ink: edgeHex(f.color), rim, rimK: 1.6, alpha: 0.97 }, f.id * 7 + s.id);
        else washArrow(b, pts, WIDTH_M[s.op] * k, { ink, rim, alpha: FILL, washMinPxPerM: WASH_MIN_PX_PER_M }, f.id * 7 + s.id);
      }
    }
    swapGeometry(this.mesh, b);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.removeFromParent();
  }
}

/** What an arrow is drawn from. `part` (6.0): a piece of the HQ's operation drawn in thin ink, not as an arm's wash. */
/** One arrow to draw: an old front's manoeuvre, or a part of the force plan's operation (its own shape: no front type in it). */
interface Route { id: number; op: OperationKind; opRoute: V2[]; opPhase: string; wing: -1 | 0 | 1; part?: 'first' | 'second' | 'shoulder' }

/** Positions of a group are rounded to this (m), so that the ink is not rebuilt at every step of a march. */
const PART_GRID_M = 20;

/**
 * The manoeuvres to draw. Old structure: each front's route. 6.0 battle groups (COMMAND6_AB.on): the HQ's operation
 * as the force plan committed to it (`Faction.forcePlan`), read from its memory and the register only:
 *   the arms          one broad arrow along the way of each arm, from its entry to the objective (`op.option`)
 *   first echelon     a thin solid arrow from each group with an `attack:` task of the operation to its ground
 *   second echelon    a long-dashed arrow from each group with an `exploit:` or `feed:` task to its ground
 *   shoulders         a line along the ground of each `shoulder:` task
 * The fronts' routes are not drawn (nothing moves along them any more).
 */
function routesOf(f: Faction): Route[] {
  if (!COMMAND6_AB.on) return f.fronts;
  const m = f.forcePlan;
  const o = m?.op?.option;
  if (!m || !o) return [];
  const out: Route[] = [];
  const arm = (id: number, axis: readonly V2[] | undefined, entry: V2 | undefined): void => {
    const pts = [...(entry ? [entry] : []), ...(axis ?? [])];
    if (pts.length >= 2) out.push({ id, op: o.kind === 'envelop' ? 'pincer' : 'frontal', opRoute: pts, opPhase: '', wing: 0 } as Route);
  };
  arm(1, o.axis, o.entry);
  arm(2, o.axis2, o.entry2);
  const grid = (p: V2): V2 => ({ x: Math.round(p.x / PART_GRID_M) * PART_GRID_M, z: Math.round(p.z / PART_GRID_M) * PART_GRID_M });
  for (const g of f.groups?.list ?? []) {
    const key = m.given[g.id];
    const t = g.task;
    if (!key || !t || t.byPlayer || g.members.length === 0) continue;
    const [kind, opt] = key.split(':');
    if (Number(opt) !== o.id) continue;
    const part: Route['part'] | null = kind === 'attack' ? 'first' : kind === 'exploit' || kind === 'feed' ? 'second' : kind === 'shoulder' ? 'shoulder' : null;
    if (!part) continue;
    const mid = { x: (t.area.a.x + t.area.b.x) / 2, z: (t.area.a.z + t.area.b.z) / 2 };
    let pts = part === 'shoulder' ? [grid(t.area.a), grid(t.area.b)] : [grid(g.centre), grid(mid)];
    if (part === 'shoulder') {
      // a short bracket: the line of the shoulder with both ends turned toward the corridor (the operation's entry)
      const [p, q] = pts;
      const l = Math.hypot(q.x - p.x, q.z - p.z) || 1;
      let n = { x: -(q.z - p.z) / l, z: (q.x - p.x) / l };
      if ((o.entry.x - mid.x) * n.x + (o.entry.z - mid.z) * n.z < 0) n = { x: -n.x, z: -n.z };
      pts = [{ x: p.x + n.x * BRACKET_M, z: p.z + n.z * BRACKET_M }, p, q, { x: q.x + n.x * BRACKET_M, z: q.z + n.z * BRACKET_M }];
    }
    if (part !== 'shoulder' && Math.hypot(pts[1].x - pts[0].x, pts[1].z - pts[0].z) < 2 * PART_GRID_M) continue;
    out.push({ id: 16 + g.id, op: 'frontal', opRoute: pts, opPhase: '', wing: 0, part } as Route);
  }
  return out;
}

/** Not yet under way: drawn paler and dashed, as a plan rather than an executing move. */
function isPlanning(s: Route): boolean {
  return s.opPhase === 'form';
}

/** The route as an evenly sampled smooth curve (flat x,z); flanks bow out if given a straight line. */
function routeCurve(s: Route): V2[] {
  const raw: V2[] = [];
  for (const p of s.opRoute) {
    const last = raw[raw.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.z - last.z) > 2) raw.push(p);
  }
  if (raw.length < 2) return [];
  const a = raw[0];
  const e = raw[raw.length - 1];
  const span = Math.hypot(e.x - a.x, e.z - a.z);
  if (s.op === 'flank' && raw.length === 2) {
    const k = 0.22 * (s.wing === 1 ? -1 : 1);
    raw.splice(1, 0, { x: (a.x + e.x) / 2 - (e.z - a.z) * k, z: (a.z + e.z) / 2 + (e.x - a.x) * k });
  }
  if (raw.length === 2) {
    const n = Math.max(2, Math.ceil(span / STEP));
    return Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + ((e.x - a.x) * i) / n, z: a.z + ((e.z - a.z) * i) / n }));
  }
  const closed = s.op === 'siege' && span < 8;
  const c = new THREE.CatmullRomCurve3(raw.map((p) => new THREE.Vector3(p.x, 0, p.z)), closed, 'centripetal');
  const n = Math.max(4, Math.ceil(c.getLength() / STEP));
  return c.getSpacedPoints(n).map((p) => ({ x: p.x, z: p.z }));
}

/** Small sideways drift of the pen (m), never at the tail or the head. */
function drifted(pts: V2[], cum: number[], seed: number): V2[] {
  const total = cum[cum.length - 1];
  const amp = Math.min(6, total * 0.012);
  return pts.map((p, i) => {
    const t = tangentAt(pts, i);
    const d = amp * Math.sin(cum[i] * 0.011 + seed * 1.7) * Math.sin((Math.PI * cum[i]) / Math.max(1, total));
    return { x: p.x - t.z * d, z: p.z + t.x * d };
  });
}

/** Unit direction of the last stretch of a route (where the head points). */
function headDir(pts: V2[], cum: number[]): { tip: V2; dir: V2 } {
  const tip = pts[pts.length - 1];
  const back = pointBack(pts, cum, Math.min(cum[cum.length - 1] * 0.25, 40));
  const dl = Math.hypot(tip.x - back.x, tip.z - back.z) || 1;
  return { tip, dir: { x: (tip.x - back.x) / dl, z: (tip.z - back.z) / dl } };
}

/** Broad wash arrow `width` m wide: the body widens from half at the tail, barbed head at the end. */
function washArrow(b: InkBuffer, raw: V2[], width: number, st: StrokeStyle, seed: number): void {
  const cum = cumulative(raw);
  const total = cum[cum.length - 1];
  const w = Math.min(width, total / 5);
  const pts = drifted(raw, cum, seed);
  const headLen = w * 2.1;
  // Widening from tail to head, with the slight (<= 7 %) wobble of a hand-drawn band (no ruler-straight sides).
  const halfs = cum.map((u) => (w / 2) * (0.5 + 0.5 * Math.min(1, (u / Math.max(1, total - headLen)) * 1.4)) * (1 + 0.045 * Math.sin(u * 0.029 + seed) + 0.025 * Math.sin(u * 0.087 + seed * 2.1)));
  polyline(b, pts, { half: halfs }, { ...st, taperPx: TAPER_PX, headPx: headLen });
  const { tip, dir } = headDir(pts, cum);
  arrowhead(b, tip, dir, headLen, w * 1.15, { ...st, dash: 'solid' });
}

/**
 * A staff-map arrow in outline, `width` m wide at the head's base: two ink edges that widen from the tail, a notched
 * tail, a barbed head; nothing inside. The ink is px wide at every zoom, the shape is in metres.
 */
function outlineArrow(b: InkBuffer, raw: V2[], width: number, st: StrokeStyle, seed: number): void {
  const cum = cumulative(raw);
  const total = cum[cum.length - 1];
  const w = Math.min(width, total / 4);
  const pts = drifted(raw, cum, seed);
  const headLen = w * 1.5;
  const left: V2[] = [];
  const right: V2[] = [];
  let base = pts[0];
  for (let i = 0; i < pts.length; i++) {
    if (cum[i] > total - headLen) break;
    const t = tangentAt(pts, i);
    const h = (w / 2) * (0.55 + 0.45 * Math.min(1, cum[i] / Math.max(1, total - headLen)));
    left.push({ x: pts[i].x - t.z * h, z: pts[i].z + t.x * h });
    right.push({ x: pts[i].x + t.z * h, z: pts[i].z - t.x * h });
    base = pts[i];
  }
  if (left.length < 2) return;
  const { tip, dir } = headDir(pts, cum);
  const barb = (k: number): V2 => ({ x: base.x - dir.z * w * 0.95 * k, z: base.z + dir.x * w * 0.95 * k });
  const half = OUTLINE_HALF_PX;
  const t0 = tangentAt(pts, 0);
  const notch = { x: pts[0].x + t0.x * w * 0.35, z: pts[0].z + t0.z * w * 0.35 };
  // one closed pen stroke: tail notch, left edge, head, right edge back to the notch
  polyline(b, [notch, ...left, barb(1), tip, barb(-1), ...right.reverse(), notch], { half }, st);
}

/** Thin ink arrow (infiltration dotted, a plan long-dashed): small head. */
function inkArrow(b: InkBuffer, raw: V2[], half: number, st: StrokeStyle): void {
  const cum = cumulative(raw);
  const headLen = 9 * half + 3;
  polyline(b, raw, { half }, { ...st, taperPx: TAPER_PX, headPx: headLen });
  const { tip, dir } = headDir(raw, cum);
  arrowhead(b, tip, dir, headLen, 3.6 * half + 1, { ...st, dash: 'solid', alpha: 0.95 });
}

/** The point `d` metres back from the end of a polyline. */
function pointBack(pts: V2[], cum: number[], d: number): V2 {
  const target = cum[cum.length - 1] - d;
  for (let i = 1; i < pts.length; i++) {
    if (cum[i] >= target) {
      const t = (target - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]);
      return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, z: pts[i - 1].z + (pts[i].z - pts[i - 1].z) * t };
    }
  }
  return pts[0];
}

/** Siege works: a ruled ink line, ticks pointing in toward the invested place. */
function siegeLine(b: InkBuffer, pts: V2[], half: number, st: StrokeStyle): void {
  polyline(b, pts, { half }, st);
  let cx = 0;
  let cz = 0;
  for (const p of pts) {
    cx += p.x / pts.length;
    cz += p.z / pts.length;
  }
  const cum = cumulative(pts);
  let next = SIEGE_TICK_M / 2;
  for (let i = 0; i < pts.length; i++) {
    if (cum[i] < next) continue;
    next += SIEGE_TICK_M;
    const t = tangentAt(pts, i);
    let n = { x: -t.z, z: t.x };
    if (n.x * (cx - pts[i].x) + n.z * (cz - pts[i].z) < 0) n = { x: -n.x, z: -n.z };
    tick(b, pts[i], n, half * 0.5, half + SIEGE_TICK_PX, 1.05, st);
  }
}

function mix(h: number, v: number): number {
  return Math.imul(h ^ (v | 0), 16777619) >>> 0;
}
