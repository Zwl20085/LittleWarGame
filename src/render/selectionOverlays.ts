import * as THREE from 'three';
import type { Match } from '../sim/sim';
import type { V2 } from '../sim/vec';
import type { RingSpec, RouteInk, RouteSpec } from './overlay/routeInk';
import { facingArcs } from './armourArcInk';

/** Which overlays are on and who is looking (a view of GameRenderer's state). */
export interface OverlayView {
  readonly fronts: boolean;
  readonly supply: boolean;
  readonly ranges: boolean;
  readonly selected: ReadonlySet<number>;
  readonly playerId: number;
  readonly spectator: boolean;
}

/** 6.0 stage D: the supply overlay's inks. */
const SUPPLY_INK = { route: ['#7fbf6a', '#e0a040', '#c8463c'], dump: '#e0c070', pocketOwn: '#c8463c', pocketEnemy: '#7fbf6a', enemy: '#b98ad8' } as const;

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
  private playerId = -1;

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
    this.playerId = v.spectator ? -1 : v.playerId;
    this.ink(v, routeInk);
    this.destinations(v.selected);
  }

  /** 5.0 map ink (overlay/routeInk.ts): supply lines and rings. */
  private ink(v: OverlayView, routeInk: RouteInk): void {
    const w = this.match.world;
    const routes = this.routes;
    const rings = this.rings;
    routes.length = 0;
    rings.length = 0;
    if (v.supply) {
      for (const n of this.match.supplyNodes[v.playerId] ?? []) {
        if (n.parent) routes.push({ pts: [n.parent, n.pos], color: n.cut ? '#a63f36' : '#e0c070', dashed: n.cut, alpha: 0.9, anchored: false });
        if (n.radius > 0) rings.push({ at: n.pos, radius: n.radius, color: '#e0c070', alpha: 0.35 });
      }
      this.supplyView(v.playerId, routes, rings);
    }
    if (v.ranges) this.ranges(v.selected);
    facingArcs((id) => w.unitAlive(id), v.selected, routes); // 6.0 stage E: front / rear arc of a selected vehicle (armourArcInk.ts)
    routeInk.set(routes, rings);
  }

  /**
   * 6.0 stage D: the supply overlay (sim/supplyView.ts). Feed routes by state (open green, interdicted amber dashed,
   * cut red dashed; more trucks on it = stronger), depots and forward dumps as rings, pockets as outlines (ours red,
   * the enemy's green; dashed while leaky), the neck of a pressed way home, and faintly the enemy's known feed
   * routes with the bridges and junctions on them. A handful of polylines: the same cost on every tier.
   */
  private supplyView(player: number, routes: RouteSpec[], rings: RingSpec[]): void {
    const sv = this.match.supplyViews?.[player];
    if (!sv) return;
    for (const r of sv.routes) routes.push({ pts: r.pts, color: SUPPLY_INK.route[r.state], dashed: r.state !== 0, alpha: Math.min(1, 0.6 + 0.08 * r.flow), anchored: true, halfPx: 1 + Math.min(2.5, 0.35 * r.flow) });
    // Sea lanes, in the same colours (sim/naval/seaSupply.ts).
    for (const l of this.match.world.factions[player]?.navy?.lanes ?? []) if (l.path.length > 1) routes.push({ pts: l.path, color: SUPPLY_INK.route[l.link], dashed: l.link !== 0, alpha: 0.85, anchored: true, halfPx: 1.6 });
    for (const d of sv.depots) rings.push({ at: d.at, radius: 26, color: d.linked ? SUPPLY_INK.route[0] : SUPPLY_INK.route[2], alpha: d.stock > 0 ? 0.9 : 0.4, dashed: !d.linked });
    for (const d of sv.dumps) { rings.push({ at: d.at, radius: 12, color: SUPPLY_INK.dump, alpha: d.stock > 0 ? 0.95 : 0.4 }); rings.push({ at: d.at, radius: 5, color: SUPPLY_INK.dump, alpha: 0.95 }); }
    for (const p of sv.pockets) {
      const color = p.own ? SUPPLY_INK.pocketOwn : SUPPLY_INK.pocketEnemy;
      for (let i = 0; i + 3 < p.edges.length; i += 4) routes.push({ pts: [{ x: p.edges[i], z: p.edges[i + 1] }, { x: p.edges[i + 2], z: p.edges[i + 3] }], color, dashed: !p.sealed, alpha: 0.45 + 0.5 * p.seal, anchored: false });
    }
    for (const n of sv.necks) { rings.push({ at: n.at, radius: Math.max(20, n.widthM / 2), color: SUPPLY_INK.route[1], alpha: 0.9, dashed: true }); }
    // the out-of-supply pip: a small red ring on each unit of ours that is cut off
    for (const id of sv.cut.slice(0, 200)) { const u = this.match.world.unitAlive(id); if (u) rings.push({ at: u.pos, radius: 7, color: SUPPLY_INK.route[2], alpha: 0.95 }); }
    for (const r of sv.enemyRoutes) routes.push({ pts: r.pts, color: SUPPLY_INK.enemy, dashed: true, alpha: 0.38, anchored: false });
    for (const p of sv.enemyPoints) rings.push({ at: p.at, radius: p.kind === 'bridge' || p.kind === 'ford' ? 22 : 15, color: SUPPLY_INK.enemy, alpha: 0.6 });
  }

  /** 6.0: weapon range rings as map ink (a 2 px anti-aliased stroke with a rim) instead of 1 px GL lines. */
  private ranges(selected: ReadonlySet<number>): void {
    const w = this.match.world;
    for (const id of selected) {
      const u = w.unitAlive(id);
      if (!u?.primary) continue;
      for (const r of [u.primary.range, u.primary.minRange]) {
        if (r <= 0) continue;
        const min = r === u.primary.minRange;
        this.rings.push({ at: u.pos, radius: r, color: min ? '#a63f36' : '#f4ecd9', alpha: 0.8, dashed: min });
      }
    }
  }

  /** Manual task destinations of selected units. */
  private destinations(selected: ReadonlySet<number>): void {
    const w = this.match.world;
    for (const id of selected) {
      const u = w.unitAlive(id);
      if (u?.ship && u.owner === this.playerId && u.ship.pathIdx < u.ship.path.length) {
        const way = [u.pos, ...u.ship.path.slice(u.ship.pathIdx)];
        for (let i = 0; i + 1 < way.length; i++) this.group.add(this.line(this.along(way[i], way[i + 1], 1.5), '#9fd08a', true, 0.8));
      }
      if (!u?.manual) continue;
      const m = u.manual;
      const dest = m.type === 'move' || m.type === 'attackMove' ? m.dest : m.type === 'hold' ? m.pos : null;
      if (dest) this.group.add(this.line(this.along(u.pos, dest, 1.5), m.type === 'attackMove' ? '#e08050' : '#9fd08a', true, 0.8));
    }
  }

  private lift(p: V2, dy = 2): THREE.Vector3 {
    return new THREE.Vector3(p.x, this.match.world.terrain.surfaceAt(p.x, p.z) + dy, p.z);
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
