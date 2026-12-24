import * as THREE from 'three';
import type { V2 } from '../../sim/vec';
import { arrowhead, mark, polyline, sampleSegment } from './inkShapes';
import { InkBuffer, inkMesh, inkUniforms, type InkView, type StrokeStyle } from './inkStroke';
import { inkHex, rimHex } from './inkPalette';

/**
 * Map ink for the renderer's simple route overlays (renderer.ts drawOverlays): a front's rally
 * route (city exit → rally point → target) with a tail anchor and an arrowhead, supply lines
 * (dashed red when cut) and supply rings. Replaces 1 px GL lines and cone heads so these read like
 * the other 5.0 map ink (render/overlay/inkStroke.ts). One mesh, rebuilt by the owner only when
 * its inputs change.
 */

export interface RouteSpec {
  readonly pts: readonly V2[];
  readonly color: string;
  readonly dashed: boolean;
  readonly alpha: number;
  /** Arrowhead at the last point and a dot at the first. */
  readonly anchored: boolean;
  /** Half width of the stroke in px (default HALF_PX): the supply overlay's flow. */
  readonly halfPx?: number;
}

export interface RingSpec {
  readonly at: V2;
  readonly radius: number;
  readonly color: string;
  readonly alpha: number;
  /** 6.0 weapon range rings (selectionOverlays.ts): dashed for the minimum range. */
  readonly dashed?: boolean;
}

const LIFT = 2.5;
const BIAS = 0.006;
const HALF_PX = 1.1;
const SAMPLE_M = 12;

export class RouteInk {
  readonly mesh: THREE.Mesh;
  private readonly uniforms = inkUniforms(1, BIAS);
  private readonly view: InkView = { ppm: 1, rimK: 1.4 };
  private readonly buf: InkBuffer;
  private sig = NaN;

  constructor(heightAt: (x: number, z: number) => number) {
    this.mesh = inkMesh(this.uniforms, this.view, 5);
    this.buf = new InkBuffer(heightAt, LIFT);
  }

  /** Geometry rebuilds so far (unchanged inputs do not rebuild). */
  get rebuilds(): number {
    return this.buf.commits;
  }

  /** Per frame: the zoom (pixel widths). */
  setZoom(ppm: number): void {
    this.view.ppm = ppm;
  }

  /** Routes and rings to draw; the geometry is rebuilt only when they changed (rounded to 1 m). */
  set(routes: readonly RouteSpec[], rings: readonly RingSpec[]): void {
    const h = signature(routes, rings);
    if (h === this.sig) return;
    this.sig = h;
    const b = this.buf;
    b.reset();
    for (const r of routes) drawRoute(b, r);
    for (const g of rings) drawRing(b, g);
    b.commit(this.mesh);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.removeFromParent();
  }
}

function styleOf(color: string, alpha: number, dashed: boolean): StrokeStyle {
  return { ink: inkHex(color), rim: rimHex(color), alpha, dash: dashed ? 'dash' : 'solid', taperPx: 0 };
}

function drawRoute(b: InkBuffer, r: RouteSpec): void {
  if (r.pts.length < 2) return;
  const pts: V2[] = [];
  for (let i = 1; i < r.pts.length; i++) pts.push(...sampleSegment(r.pts[i - 1], r.pts[i], SAMPLE_M).slice(i > 1 ? 1 : 0));
  const st = styleOf(r.color, r.alpha, r.dashed);
  const headLen = r.anchored ? 11 : 0;
  polyline(b, pts, { half: r.halfPx ?? HALF_PX }, { ...st, headPx: headLen });
  if (!r.anchored) return;
  const tip = pts[pts.length - 1];
  const back = pts[Math.max(0, pts.length - 3)];
  const d = Math.hypot(tip.x - back.x, tip.z - back.z) || 1;
  arrowhead(b, tip, { x: (tip.x - back.x) / d, z: (tip.z - back.z) / d }, headLen, 4.5, { ...st, dash: 'solid' });
  // Tail anchor: a small round dot where the route starts.
  mark(b, pts[0], { x: 1, z: 0 }, [[-2.6, 1.2], [-1.6, 2.4], [0, 2.8], [1.6, 2.4], [2.6, 1.2]], { ...st, dash: 'solid' });
}

function drawRing(b: InkBuffer, g: RingSpec): void {
  const n = Math.max(24, Math.min(96, Math.round(g.radius / 6)));
  const pts = Array.from({ length: n + 1 }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    return { x: g.at.x + Math.cos(a) * g.radius, z: g.at.z + Math.sin(a) * g.radius };
  });
  polyline(b, pts, { half: 1.0 }, { ...styleOf(g.color, Math.max(g.alpha, 0.6), g.dashed === true), rimK: 1.1 });
}

function mix(h: number, v: number): number {
  return Math.imul(h ^ (v | 0), 16777619) >>> 0;
}

function hashStr(h: number, t: string): number {
  for (let i = 0; i < t.length; i++) h = mix(h, t.charCodeAt(i));
  return h;
}

function signature(routes: readonly RouteSpec[], rings: readonly RingSpec[]): number {
  let h = mix(2166136261, routes.length * 131 + rings.length);
  for (const r of routes) {
    h = hashStr(mix(h, (r.dashed ? 1 : 0) + (r.anchored ? 2 : 0) + Math.round(r.alpha * 100) * 4 + Math.round((r.halfPx ?? 0) * 10) * 1024), r.color);
    for (const p of r.pts) h = mix(mix(h, Math.round(p.x)), Math.round(p.z));
  }
  for (const g of rings) h = hashStr(mix(mix(mix(h, Math.round(g.at.x)), Math.round(g.at.z)), Math.round(g.radius) * 2 + (g.dashed ? 1 : 0)), g.color);
  return h;
}
