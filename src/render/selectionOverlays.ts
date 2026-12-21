import * as THREE from 'three';
import type { Match } from '../sim/sim';
import type { V2 } from '../sim/vec';
import type { RingSpec, RouteInk, RouteSpec } from './overlay/routeInk';

/** Which overlays are on and who is looking (a view of GameRenderer's state). */
export interface OverlayView {
  readonly fronts: boolean;
  readonly supply: boolean;
  readonly ranges: boolean;
  readonly selected: ReadonlySet<number>;
  readonly playerId: number;
  readonly spectator: boolean;
}

/** Rebuild interval of the overlay lines (s of real time) while nothing they show changes. */
const REBUILD_S = 0.25;

/**
 * Route, supply and range lines (moved from renderer.ts): the rally routes, supply lines and rings
 * go to the map ink (RouteInk); weapon ranges and manual task destinations of the selection are
 * lines in `group`. Rebuilt a few times a second, not every frame, and at once when the key changes.
 */
export class SelectionOverlays {
  readonly group = new THREE.Group();
  private readonly materials = new Map<string, THREE.Material>();
  private readonly routes: RouteSpec[] = [];
  private readonly rings: RingSpec[] = [];
  private timer = 0;
  private key = '';

  constructor(private readonly match: Match) {}

  /** `routeInk` takes the rally routes, supply lines and rings. */
  draw(realDt: number, v: OverlayView, routeInk: RouteInk): void {
    const key = `${v.fronts}|${v.supply}|${v.ranges}|${[...v.selected].join(',')}`;
    this.timer -= realDt;
    if (this.timer > 0 && key === this.key) return;
    this.timer = REBUILD_S;
    this.key = key;
    // Geometry is rebuilt; materials come from a cache and stay alive. (Disposing them released
    // their shader programs, and the next rebuild recompiled them — a synchronous link stall
    // four times a second.)
    for (const o of this.group.children) (o as THREE.Mesh).geometry?.dispose();
    this.group.clear();
    const f = this.match.world.factions[v.playerId];
    if (!f) return;
    this.ink(v, f.alive, routeInk);
    if (v.ranges) this.ranges(v.selected);
    this.destinations(v.selected);
  }

  /** 5.0 map ink (overlay/routeInk.ts): rally routes (player only, not when spectating), supply lines and rings. */
  private ink(v: OverlayView, alive: boolean, routeInk: RouteInk): void {
    const w = this.match.world;
    const routes = this.routes;
    const rings = this.rings;
    routes.length = 0;
    rings.length = 0;
    const f = w.factions[v.playerId];
    if (v.fronts && alive && !v.spectator) {
      const exit = w.cityOf(f.id).exit;
      for (const s of f.fronts) {
        const main = s.id === f.mainFront;
        routes.push({ pts: [exit, s.rally, s.targetPos], color: main ? '#f4ecd9' : '#d8cfb8', dashed: true, alpha: main ? 0.95 : 0.6, anchored: true });
      }
    }
    if (v.supply) {
      for (const n of this.match.supplyNodes[v.playerId] ?? []) {
        if (n.parent) routes.push({ pts: [n.parent, n.pos], color: n.cut ? '#a63f36' : '#e0c070', dashed: n.cut, alpha: 0.9, anchored: false });
        if (n.radius > 0) rings.push({ at: n.pos, radius: n.radius, color: '#e0c070', alpha: 0.35 });
      }
    }
    routeInk.set(routes, rings);
  }

  private ranges(selected: ReadonlySet<number>): void {
    const w = this.match.world;
    for (const id of selected) {
      const u = w.unitAlive(id);
      if (!u?.primary) continue;
      for (const r of [u.primary.range, u.primary.minRange]) {
        if (r <= 0) continue;
        const pts: THREE.Vector3[] = [];
        for (let k = 0; k <= 72; k++) {
          const a = (k / 72) * Math.PI * 2;
          pts.push(this.lift({ x: u.pos.x + Math.cos(a) * r, z: u.pos.z + Math.sin(a) * r }, 1.5));
        }
        this.group.add(this.line(pts, r === u.primary.minRange ? '#a63f36' : '#f4ecd9', r === u.primary.minRange, 0.8));
      }
    }
  }

  /** Manual task destinations of selected units. */
  private destinations(selected: ReadonlySet<number>): void {
    const w = this.match.world;
    for (const id of selected) {
      const u = w.unitAlive(id);
      if (!u?.manual) continue;
      const m = u.manual;
      const dest = m.type === 'move' || m.type === 'attackMove' ? m.dest : m.type === 'hold' ? m.pos : null;
      if (dest) this.group.add(this.line(this.along(u.pos, dest, 1.5), m.type === 'attackMove' ? '#e08050' : '#9fd08a', true, 0.8));
    }
  }

  private lift(p: V2, dy = 2): THREE.Vector3 {
    return new THREE.Vector3(p.x, this.match.world.terrain.heightAt(p.x, p.z) + dy, p.z);
  }

  private along(a: V2, b: V2, dy = 2): THREE.Vector3[] {
    const n = Math.max(2, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 15));
    return Array.from({ length: n + 1 }, (_, k) => this.lift({ x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n }, dy));
  }

  private line(pts: THREE.Vector3[], color: string, dashed: boolean, opacity = 0.9): THREE.Line {
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = this.material(`${dashed ? 'dash' : 'line'}|${color}|${opacity}`, () => dashed
      ? new THREE.LineDashedMaterial({ color, dashSize: 6, gapSize: 4, transparent: true, opacity, depthTest: false })
      : new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthTest: false }));
    const l = new THREE.Line(geo, mat);
    if (dashed) l.computeLineDistances();
    l.renderOrder = 5;
    return l;
  }

  /** Overlay materials are shared and kept for the match (a handful of colour / style keys). */
  private material(key: string, make: () => THREE.Material): THREE.Material {
    let m = this.materials.get(key);
    if (!m) {
      m = make();
      this.materials.set(key, m);
    }
    return m;
  }
}
