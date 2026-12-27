import * as THREE from 'three';
import type { Faction, Zone } from '../sim/types';
import type { V2 } from '../sim/vec';
import type { World } from '../sim/world';
import type { ScreenOverlay } from './screenOverlay';
import { drawOrder, drawZone } from './overlay/orderInk';
import { hex6, InkBuffer, inkMesh, inkUniforms, swapGeometry, type InkView } from './overlay/inkStroke';
import type { CounterMask } from './overlay/counterMask';
import { mark } from './overlay/inkShapes';

/**
 * The HQ's own lines on the map (staff-map ink in screen pixels with anti-aliased edges: render/overlay/orderInk.ts draws
 * the shapes, render/overlay/inkStroke.ts the strokes). All zones share one merged mesh (one draw call), rebuilt only when
 * a zone changes; a second small mesh previews the directive being placed (click / drag) by the player:
 *   attack   red-orange arrow to the objective (a line: arrowheads toward the enemy)
 *   defend   solid ivory line with ticks on the enemy side
 *   fortify  brass line with small crenels (castle ticks) on the enemy side
 *   fallBack dashed steel-blue line
 * Fortified zones (permanent works) are a stencil: a double rail flanking the line with small concrete blocks on the
 * enemy side; cancelled zones fade to a thin dashed ghost.
 */

/** How a directive being placed is drawn (ui/hqPanel.ts DIRECTIVE_TONE). */
export type OrderKind = 'auto' | 'attack' | 'defend' | 'fortify' | 'fallBack';

export const ORDER_COLOR: Record<OrderKind, string> = {
  auto: '#d8cfb8', attack: '#e0662e', defend: '#f1e6c8', fortify: '#d9a640', fallBack: '#8fb4d8',
};

/** Same default as the sim: a point order becomes a line ±240 m through it, square to the capital bearing. */
const POINT_LINE_HALF_M = 240;
/** Spectators see every faction a little thinner; the main effort a little heavier. */
const SPECTATOR_K = 0.75;
const LIFT = 3.5;
/** Depth pull toward the camera (NDC units, depthBias.ts): rides over trees and roofs. */
const BIAS = 0.008;
const REBUILD_MIN_MS = 300;

/** What an order looks like on the map (flat x,z), shared by the 3D mesh and the minimap. */
export interface OrderShape {
  readonly kind: OrderKind;
  readonly line: { a: V2; b: V2 } | null;
  /** attack: `from` → objective; fallBack: `from` → its new line (null when already there). */
  readonly arrow: { from: V2; to: V2 } | null;
  /** Unit normal of the line toward the enemy (away from the own capital). */
  readonly enemy: V2;
  /** Label anchor (line centre or objective). */
  readonly anchor: V2;
}

/**
 * Shape of an order: along `line` when it is known, else along a line derived here (the preview, before the command lands).
 */
export function orderShape(kind: OrderKind, a: V2, b: V2 | null, line: { a: V2; b: V2 } | null, from: V2 | null, home: V2): OrderShape | null {
  if (kind === 'auto') return null;
  let ln = line;
  if (!ln && b) ln = { a, b };
  if (!ln && kind !== 'attack') {
    const along = Math.atan2(a.z - home.z, a.x - home.x) + Math.PI / 2;
    const dx = Math.cos(along) * POINT_LINE_HALF_M;
    const dz = Math.sin(along) * POINT_LINE_HALF_M;
    ln = { a: { x: a.x - dx, z: a.z - dz }, b: { x: a.x + dx, z: a.z + dz } };
  }
  const anchor = ln ? { x: (ln.a.x + ln.b.x) / 2, z: (ln.a.z + ln.b.z) / 2 } : a;
  let enemy = { x: anchor.x - home.x, z: anchor.z - home.z };
  if (ln) {
    const tx = ln.b.x - ln.a.x;
    const tz = ln.b.z - ln.a.z;
    const l = Math.hypot(tx, tz) || 1;
    const n = { x: -tz / l, z: tx / l };
    enemy = n.x * enemy.x + n.z * enemy.z >= 0 ? n : { x: -n.x, z: -n.z };
  } else {
    const l = Math.hypot(enemy.x, enemy.z) || 1;
    enemy = { x: enemy.x / l, z: enemy.z / l };
  }
  let arrow: OrderShape['arrow'] = null;
  if (from && kind === 'attack' && !ln && Math.hypot(a.x - from.x, a.z - from.z) > 40) arrow = { from, to: a };
  if (from && kind === 'fallBack' && ln) {
    const to = closestOnSegment(from, ln.a, ln.b);
    if (Math.hypot(to.x - from.x, to.z - from.z) > 60) arrow = { from, to };
  }
  return { kind, line: ln, arrow, enemy, anchor };
}

function closestOnSegment(p: V2, a: V2, b: V2): V2 {
  const vx = b.x - a.x;
  const vz = b.z - a.z;
  const l2 = vx * vx + vz * vz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.z - a.z) * vz) / l2)) : 0;
  return { x: a.x + vx * t, z: a.z + vz * t };
}


export const ZONE_COLOR = '#c9c2ae';
const ZONE_FADED = '#9a968a';

function mix(h: number, v: number): number {
  return Math.imul(h ^ (v | 0), 16777619) >>> 0;
}

export interface OrderPreview {
  readonly kind: OrderKind;
  readonly a: V2;
  readonly b: V2 | null;
  readonly from: V2 | null;
  readonly home: V2;
  readonly color: string;
}

export class OrderLines {
  readonly group = new THREE.Group();
  private readonly standing: THREE.Mesh;
  private readonly preview: THREE.Mesh;
  private readonly uniforms = inkUniforms(1, BIAS);
  private readonly previewUniforms = inkUniforms(0.8, BIAS);
  private readonly view: InkView = { ppm: 1, rimK: 1 };
  /** Reused across rebuilds (render/overlay/inkBuffer.ts). */
  private readonly standingBuf: InkBuffer;
  private readonly previewBuf: InkBuffer;
  /** Standing-order geometry rebuilds so far (a frozen battle must not rebuild). */
  get rebuilds(): number {
    return this.standingBuf.commits;
  }
  private sig = NaN;
  private rebuiltAt = -1e9;
  private previewSig = '';
  /** Stencil caption of a fortified zone (set by the HUD; null = none). */
  zoneLabel: ((faction: number, zone: Zone) => string) | null = null;

  constructor(private readonly heightAt: (x: number, z: number) => number) {
    this.standing = inkMesh(this.uniforms, this.view, 5);
    this.preview = inkMesh(this.previewUniforms, this.view, 6);
    this.standingBuf = new InkBuffer(heightAt, LIFT);
    this.previewBuf = new InkBuffer(heightAt, LIFT);
    this.preview.visible = false;
    this.group.add(this.standing, this.preview);
  }

  /** Unit-counter screen mask (render/overlay/counterMask.ts): the ink fades where counters sit. */
  setCounterMask(mask: CounterMask | null): void {
    this.view.mask = mask;
  }

  /** The fortified zones. Per frame: zoom (pixel widths), alpha, and a rebuild when an order or line changed (throttled). */
  sync(w: World, playerId: number, spectator: boolean, visible: boolean, ppm: number): void {
    this.view.ppm = ppm;
    // Spectating, every faction's orders are drawn: thinner and lighter at the overview so they do
    // not dominate the map. Never weaker when the camera comes closer.
    this.view.widthK = spectator ? (ppm < 1 ? 0.7 : 0.85) : 1;
    this.uniforms.uAlpha.value = spectator && ppm < 1 ? 0.82 : 1;
    this.standing.visible = visible;
    if (!visible) return;
    let h = mix(2166136261, spectator ? 7 : playerId + 11);
    for (const f of w.factions) {
      if ((!spectator && f.id !== playerId) || !f.alive) continue;
      h = mix(h, f.id + 101);
      for (const z of f.zones ?? []) h = mix(mix(h, z.id * 2 + (z.cancelled ? 1 : 0) + 7919), Math.round(z.a.x + z.b.z));
    }
    if (h === this.sig) return;
    const now = performance.now();
    if (now - this.rebuiltAt < REBUILD_MIN_MS && Number.isFinite(this.sig)) return;
    this.rebuiltAt = now;
    this.sig = h;
    const b = this.standingBuf;
    b.reset();
    for (const f of w.factions) {
      if ((!spectator && f.id !== playerId) || !f.alive) continue;
      const home = w.hqPos(f.id);
      for (const z of f.zones ?? []) drawZone(b, z, home, spectator ? SPECTATOR_K : 1, ZONE_COLOR, ZONE_FADED);
    }
    swapGeometry(this.standing, b);
  }

  /** Order being placed (null clears). Cheap: rebuilt only when the rounded input changes. */
  setPreview(p: OrderPreview | null): void {
    if (!p) {
      this.preview.visible = false;
      this.previewSig = '';
      return;
    }
    const r = (v: V2 | null): string => (v ? `${Math.round(v.x)},${Math.round(v.z)}` : '-');
    const sig = `${p.kind}|${r(p.a)}|${r(p.b)}|${r(p.from)}|${p.color}`;
    this.preview.visible = true;
    if (sig === this.previewSig) return;
    this.previewSig = sig;
    const b = this.previewBuf;
    b.reset();
    const sh = orderShape(p.kind, p.a, p.b, null, p.from, p.home);
    if (sh) drawOrder(b, sh, ORDER_COLOR[sh.kind], hex6(p.color), 1);
    else mark(b, p.a, { x: 1, z: 0 }, [[-6, 6], [6, 6]], { ink: ORDER_COLOR.auto, rim: '#1c1f1b', alpha: 0.9 });
    swapGeometry(this.preview, b);
  }

  /** Stamp each of the player's zones with its caption (2D overlay). */
  drawLabels(o: ScreenOverlay, w: World, playerId: number, spectator: boolean, visible: boolean): void {
    if (!visible || spectator || !this.zoneLabel) return;
    const f = w.factions[playerId];
    if (!f?.alive) return;
    const g = o.ctx;
    const P = { x: 0, y: 0 };
    g.font = `700 ${12}px "Big Shoulders Stencil Display", "Oswald", "Microsoft YaHei", sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    this.drawZoneLabels(o, f, P);
  }

  /** Small stencil caption at the far end of each standing zone (cancelled ones are not captioned). */
  private drawZoneLabels(o: ScreenOverlay, f: Faction, P: { x: number; y: number }): void {
    const g = o.ctx;
    for (const z of f.zones ?? []) {
      if (z.cancelled || !this.zoneLabel) continue;
      if (!o.project(z.b.x, this.heightAt(z.b.x, z.b.z) + 6, z.b.z, P) || !o.onScreen(P)) continue;
      const text = this.zoneLabel(f.id, z);
      const tw = g.measureText(text).width + 10;
      g.save();
      g.translate(P.x, P.y - 14);
      g.fillStyle = 'rgba(39, 44, 39, 0.82)';
      g.fillRect(-tw / 2, -8, tw, 16);
      g.strokeStyle = ZONE_COLOR;
      g.lineWidth = 1;
      g.setLineDash([3, 2]);
      g.strokeRect(-tw / 2 + 1.5, -6.5, tw - 3, 13);
      g.fillStyle = '#e9e2cc';
      g.fillText(text, 0, 1);
      g.restore();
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
