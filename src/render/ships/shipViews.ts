import * as THREE from 'three';
import { BATTERY, harbourOf, homeWorks, specOf } from '../../sim/naval/ships';
import { SEA_TRADE } from '../../sim/naval/seaTrade';
import { placeOwner } from '../../sim/settlements';
import type { Unit, V3 } from '../../sim/types';
import { dist } from '../../sim/vec';
import type { World } from '../../sim/world';
import type { ScreenOverlay } from '../screenOverlay';
import { hardwareSurface } from '../hardwareSurface';
import { coastalGun, homeGun, landingCraft, shipModel, type ShipModel } from './shipModels';
import { drawAnchor, drawShipGlyph } from './shipGlyph';

/** Radians a second a turret trains. */
const TRAIN = 0.9;
/** Seconds a sinking ship is seen going down. */
const SINK_S = 16;
/** Pixels per metre from which the guns and the wake are drawn, and from which the hull alone does (above: no sign over it). */
const DETAIL_PPM = 0.35;
/** Above it the hull is drawn with its small parts (a port is a pixel at 2.4). */
const FINE_PPM = 1.2;
const SIGN_UNTIL_PPM = 2.4;
const PORT_UNTIL_PPM = 1.6;

interface ShipView {
  readonly id: number;
  readonly model: ShipModel;
  readonly group: THREE.Group;
  readonly hull: THREE.Mesh;
  readonly turrets: THREE.Mesh[];
  readonly yaw: number[];
  readonly wake: THREE.Mesh;
  readonly wakeMat: THREE.MeshStandardMaterial;
  readonly ring: THREE.Mesh;
  x: number;
  z: number;
  heading: number;
  speed: number;
  visible: boolean;
  /** She sails off over the edge of the map (a merchant ship). */
  leaves: boolean;
  /** Seconds since she was lost (-1: afloat). */
  sinking: number;
  smoke: number;
}
interface GunView { readonly group: THREE.Group; readonly gun: THREE.Mesh; yaw: number; readonly rest: number; readonly row: HeavyRow | null }
/** The heavy guns of a home port: their bases stand, the guns train together. */
interface HeavyRow { readonly group: THREE.Group; readonly guns: THREE.InstancedMesh }
const ONE = new THREE.Vector3(1, 1, 1);
/** So many landing craft are drawn at most. */
const CRAFT_MOST = 96;

const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const turn = (from: number, to: number, step: number): number => from + Math.max(-step, Math.min(step, wrap(to - from)));

/** Foam spreading from the bow and streaming off the stern, as an alpha picture (u along the ship, the bow at 1). */
function wakeTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const g = c.getContext('2d')!;
  const img = g.createImageData(c.width, c.height);
  let s = 7;
  const noise = (): number => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const grain = Array.from({ length: 64 * 32 }, noise);
  const n = (u: number, v: number): number => grain[(Math.floor(v * 32) % 32) * 64 + (Math.floor(u * 64) % 64)];
  for (let j = 0; j < c.height; j++) {
    for (let i = 0; i < c.width; i++) {
      const u = i / (c.width - 1);
      const v = Math.abs(j / (c.height - 1) - 0.5) * 2;
      const back = 1 - u;
      // Two arms opening from the bow, and the churned water right astern.
      const arm = 0.12 + 0.8 * back;
      const a = Math.exp(-(((v - arm) / (0.035 + 0.07 * back)) ** 2)) * (0.85 - 0.75 * back);
      const churn = back > 0.38 ? Math.exp(-((v / (0.1 + 0.12 * back)) ** 2)) * (1 - back) * 1.25 : 0;
      const k = Math.min(1, (a + churn) * (0.55 + 0.75 * n(u, j / c.height))) * Math.min(1, u * 5);
      const o = (j * c.width + i) * 4;
      img.data[o] = img.data[o + 1] = img.data[o + 2] = 255;
      img.data[o + 3] = Math.round(255 * k);
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** What it asks of the effects (effects.ts). */
export interface ShipFx { smoke(x: number, y: number, z: number): void; burst(recipe: string, x: number, y: number, z: number, scale: number): void }

const paint = (): THREE.MeshStandardMaterial => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.12, side: THREE.DoubleSide });

/**
 * The ships and the guns of the ports (world.ships, Place.battery). A dozen or two of single objects: hull, band of the side's
 * colour, turrets that train on `Unit.turret`, wake, a ring when selected; a lost ship lists, goes down by the stern and burns.
 */
export class ShipViews {
  readonly group = new THREE.Group();
  private readonly views = new Map<number, ShipView>();
  private readonly guns = new Map<string, GunView>();
  private readonly mat = hardwareSurface(paint(), 'ship');
  /** Turrets, coast guns and piers: the same paint without the marks of a hull in the water. */
  private readonly fitMat = hardwareSurface(paint(), 'fitting');
  private readonly bandMats = new Map<number, THREE.MeshStandardMaterial>();
  private readonly ringMat = new THREE.MeshBasicMaterial({ color: '#f4ecd9', transparent: true, opacity: 0.85, depthWrite: false });
  private readonly wakeTex = wakeTexture();
  /** The sides of the map: nothing of a ship, and no wake, is drawn over the frame and the table. */
  private readonly sides: THREE.Plane[];
  private readonly level: number;
  private readonly v3 = new THREE.Vector3();
  private readonly P = { x: 0, y: 0 };
  /** The landing craft (units whose `rail` is at stage `craft`): made when the first is seen. */
  private craft: { readonly foot: THREE.InstancedMesh; readonly wheels: THREE.InstancedMesh; readonly band: THREE.InstancedMesh; readonly wake: THREE.InstancedMesh } | null = null;
  private afloat = new Map<number, { x: number; z: number }>();
  private readonly tint = new THREE.Color();
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly euler = new THREE.Euler();

  constructor(private readonly world: World, private readonly units: { readonly selected: Set<number>; readonly hovered: number | null }, private readonly fx: ShipFx) {
    this.level = world.map.sea?.level ?? 0;
    const { width, depth } = world.terrain;
    this.sides = [new THREE.Plane(new THREE.Vector3(1, 0, 0), 0), new THREE.Plane(new THREE.Vector3(-1, 0, 0), width), new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), new THREE.Plane(new THREE.Vector3(0, 0, -1), depth)];
    this.mat.clippingPlanes = this.fitMat.clippingPlanes = this.ringMat.clippingPlanes = this.sides;
    this.mat.clipShadows = this.fitMat.clipShadows = true;
  }

  private band(owner: number): THREE.MeshStandardMaterial {
    let m = this.bandMats.get(owner);
    if (!m) this.bandMats.set(owner, (m = new THREE.MeshStandardMaterial({ color: this.world.factions[owner]?.color ?? '#888888', roughness: 0.7, clippingPlanes: this.sides })));
    return m;
  }

  private create(u: Unit): ShipView {
    const model = shipModel(u.def.id);
    const group = new THREE.Group();
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, shadow: boolean): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = shadow;
      m.receiveShadow = shadow;
      group.add(m);
      return m;
    };
    const hull = add(model.hull, this.mat, true);
    add(model.band, this.band(u.owner), false);
    const turrets = model.turret ? model.mounts.map((mt) => {
      const m = add(model.turret!, this.fitMat, true);
      m.position.set(mt.x, mt.y, 0);
      m.rotation.y = mt.aft ? Math.PI : 0;
      return m;
    }) : [];
    const L = model.lengthM;
    const wakeGeo = new THREE.PlaneGeometry(L * 2.1, model.beamM * 5).rotateX(-Math.PI / 2);
    const wakeMat = new THREE.MeshStandardMaterial({ map: this.wakeTex, transparent: true, opacity: 0, depthWrite: false, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, clippingPlanes: this.sides });
    const wake = add(wakeGeo, wakeMat, false);
    wake.position.set(-L * 0.55, 0.3, 0);
    wake.renderOrder = 2;
    const ring = add(new THREE.RingGeometry(0.965, 1, 56).rotateX(-Math.PI / 2), this.ringMat, false);
    ring.scale.set(L * 0.62, 1, model.beamM * 1.5);
    ring.position.y = 0.6;
    ring.renderOrder = 3;
    ring.visible = false;
    this.group.add(group);
    const v: ShipView = { id: u.id, model, group, hull, turrets, yaw: model.mounts.map((m) => (m.aft ? Math.PI : 0)), wake, wakeMat, ring, x: u.pos.x, z: u.pos.z, heading: u.heading, speed: u.speedNow, visible: false, leaves: false, sinking: -1, smoke: 0 };
    this.views.set(u.id, v);
    return v;
  }

  sync(alpha: number, dt: number, playerId: number, fog: boolean, ppm: number): void {
    const w = this.world;
    if (!w.map.sea) return;
    const fogOn = fog && w.factions[playerId]?.alive !== false;
    const near = ppm > DETAIL_PPM;
    for (const u of w.ships) {
      if (u.hp <= 0) continue;
      const v = this.views.get(u.id) ?? this.create(u);
      v.visible = !(fogOn && !w.shown(playerId, u));
      v.group.visible = v.visible;
      const task = u.ship?.task;
      v.leaves = task?.kind === 'leave' && dist(u.pos, task.at) < SEA_TRADE.goneM + 8;
      v.x = u.prev.x + (u.pos.x - u.prev.x) * alpha;
      v.z = u.prev.z + (u.pos.z - u.prev.z) * alpha;
      const h0 = v.heading;
      v.heading = wrap(turn(v.heading, u.heading, Math.max(0.02, dt * 1.2)));
      v.speed += (u.speedNow - v.speed) * Math.min(1, dt * 2);
      if (!v.visible) continue;
      v.hull.geometry = ppm > FINE_PPM ? v.model.hull : v.model.far;
      const t = w.time + alpha * w.dt + u.id;
      const lean = dt > 0 ? Math.max(-0.06, Math.min(0.06, (wrap(v.heading - h0) / dt) * 0.35)) : 0;
      const size = 40 / v.model.lengthM;
      v.group.position.set(v.x, this.level + Math.sin(t * 0.7) * 0.12 * size, v.z);
      v.group.rotation.set(Math.sin(t * 0.55) * 0.012 * size + lean, -v.heading, Math.sin(t * 0.43 + 1) * 0.008 * size, 'YXZ');
      for (let i = 0; i < v.turrets.length; i++) {
        const m = v.model.mounts[i];
        const rest = m.aft ? Math.PI : 0;
        let want = wrap(u.turret - v.heading);
        // The arc its own superstructure leaves it: 135 degrees either side of where it looks at rest.
        const off = wrap(want - rest);
        want = Math.abs(off) > 2.35 ? rest + Math.sign(off) * 2.35 : want;
        v.yaw[i] = turn(v.yaw[i], want, TRAIN * dt);
        v.turrets[i].rotation.y = -v.yaw[i];
        v.turrets[i].visible = near;
      }
      const way = Math.min(1, v.speed / Math.max(1, u.def.speed));
      v.wake.visible = near && way > 0.04;
      v.wakeMat.opacity = way * 0.85;
      v.ring.visible = this.units.selected.has(u.id) || this.units.hovered === u.id;
      this.trailSmoke(v, dt, near, 0.35 + way * 1.4, u.hp / u.def.maxHp);
    }
    this.sink(dt);
    this.coast(dt, near);
    this.boats(alpha, dt, playerId, fogOn);
  }

  /** Whoever is on the way to a beach is drawn as a landing craft (unitViews.ts leaves it out). */
  private boats(alpha: number, dt: number, playerId: number, fogOn: boolean): void {
    const w = this.world;
    const was = this.afloat;
    const now = new Map<number, { x: number; z: number }>();
    let foot = 0;
    let wheels = 0;
    for (const u of w.aliveUnits) {
      if (u.rail?.stage !== 'craft' || u.hp <= 0 || (fogOn && !w.shown(playerId, u)) || now.size >= CRAFT_MOST) continue;
      const c = (this.craft ??= this.makeCraft());
      const x = u.prev.x + (u.pos.x - u.prev.x) * alpha;
      const z = u.prev.z + (u.pos.z - u.prev.z) * alpha;
      const t = w.time + alpha * w.dt + u.id * 1.7;
      const y = Math.max(this.level + Math.sin(t * 1.6) * 0.18, w.terrain.heightAt(x, z) + 0.1);
      this.m4.compose(this.v3.set(x, y, z), this.q.setFromEuler(this.euler.set(Math.sin(t * 1.3) * 0.05, -u.heading, Math.sin(t * 1.1 + 1) * 0.04 + 0.03, 'YXZ')), ONE);
      if (u.def.kind === 'infantry') c.foot.setMatrixAt(foot++, this.m4); else c.wheels.setMatrixAt(wheels++, this.m4);
      c.band.setMatrixAt(now.size, this.m4);
      c.wake.setMatrixAt(now.size, this.m4.compose(this.v3.set(x - Math.cos(u.heading) * 7, this.level + 0.22, z - Math.sin(u.heading) * 7), this.q.setFromEuler(this.euler.set(0, -u.heading, 0, 'YXZ')), ONE));
      c.band.setColorAt(now.size, this.tint.set(w.factions[u.owner].color));
      now.set(u.id, { x, z });
      if (dt > 0 && Math.random() < dt * 3) this.fx.burst('impact.splash', x + Math.cos(u.heading) * 6, this.level, z + Math.sin(u.heading) * 6, 0.35);
    }
    for (const [id, at] of was) if (!now.has(id) && !(w.units.get(id)?.hp ?? 0)) { this.fx.burst('vehicle.kill', at.x, this.level + 1, at.z, 0.8); this.fx.burst('impact.splash', at.x, this.level, at.z, 1.6); }
    this.afloat = now;
    const c = this.craft;
    if (!c) return;
    for (const [m, n] of [[c.foot, foot], [c.wheels, wheels], [c.band, now.size], [c.wake, now.size]] as const) {
      m.count = n;
      m.visible = n > 0;
      m.instanceMatrix.needsUpdate = n > 0;
    }
    if (c.band.instanceColor) c.band.instanceColor.needsUpdate = now.size > 0;
  }

  private makeCraft(): NonNullable<ShipViews['craft']> {
    const art = landingCraft();
    const make = (g: THREE.BufferGeometry, mat: THREE.Material): THREE.InstancedMesh => {
      const m = new THREE.InstancedMesh(g, mat, CRAFT_MOST);
      m.frustumCulled = false;
      m.castShadow = m.receiveShadow = true;
      this.group.add(m);
      return m;
    };
    const wake = make(new THREE.PlaneGeometry(30, 11).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: this.wakeTex, transparent: true, opacity: 0.8, depthWrite: false, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    wake.castShadow = false;
    wake.renderOrder = 2;
    return { wake, foot: make(art.foot, this.fitMat), wheels: make(art.wheels, this.fitMat), band: make(art.band, new THREE.MeshStandardMaterial({ roughness: 0.7 })) };
  }

  /** Smoke of the funnels, thicker under way; black smoke amidships when she is badly hit. */
  private trailSmoke(v: ShipView, dt: number, near: boolean, rate: number, health: number): void {
    if (!near || dt <= 0) return;
    v.smoke += dt * rate;
    if (v.smoke < 1) return;
    v.smoke = 0;
    const c = Math.cos(v.heading);
    const n = Math.sin(v.heading);
    for (const f of v.model.funnels) this.fx.smoke(v.x + c * f.x, this.level + f.y + 1, v.z + n * f.x);
    if (health < 0.5) this.fx.burst('wreck.smoke', v.x - c * 8, this.level + 6, v.z - n * 8, health < 0.25 ? 1.8 : 1);
  }

  private sink(dt: number): void {
    for (const [id, v] of this.views) {
      const u = this.world.units.get(id);
      if (u && u.hp > 0) continue;
      if (v.sinking < 0) {
        if (!v.visible || v.leaves) { this.drop(v); continue; }
        v.sinking = 0;
        for (const t of v.turrets) t.visible = true;
        v.wake.visible = v.ring.visible = false;
        this.units.selected.delete(id);
        this.fx.burst('vehicle.kill', v.x, this.level + 5, v.z, 2.6);
      }
      v.sinking += dt;
      const k = v.sinking / SINK_S;
      if (k >= 1) { this.drop(v); continue; }
      const e = k * k * (3 - 2 * k);
      v.group.position.set(v.x, this.level - e * (v.model.lengthM * 0.24 + 8), v.z);
      v.group.rotation.set(0.75 * e * (id % 2 ? 1 : -1), -v.heading, 0.32 * e, 'YXZ');
      v.smoke += dt;
      if (v.smoke > 0.5 && k < 0.8) { v.smoke = 0; this.fx.burst(k < 0.5 ? 'wreck.flame' : 'impact.splash', v.x + ((id * 7 + Math.floor(v.sinking * 5)) % 24) - 12, this.level + 3 * (1 - k), v.z, 2 * (1 - k * 0.5)); }
    }
  }

  private drop(v: ShipView): void {
    this.group.remove(v.group);
    v.wake.geometry.dispose();
    v.wakeMat.dispose();
    v.ring.geometry.dispose();
    this.views.delete(v.id);
  }

  /** The battery at every quay: its gun follows the shot it fires, and droops when it is out. At a home port the heavy guns stand along the shore, spiked while a stranger holds the town. */
  private coast(dt: number, near: boolean): void {
    const w = this.world;
    for (const p of w.places) {
      const b = p.battery;
      if (!b) continue;
      let g = this.guns.get(p.id);
      if (!g) {
        const h = harbourOf(w, p.id);
        if (!h) continue;
        const art = coastalGun();
        const group = new THREE.Group();
        const rest = Math.atan2(h.exit.z - h.quay.z, h.exit.x - h.quay.x);
        const base = new THREE.Mesh(art.base, this.fitMat);
        base.rotation.y = -rest;
        const gun = new THREE.Mesh(art.gun, this.fitMat);
        gun.position.y = 1.7;
        for (const m of [base, gun]) { m.castShadow = m.receiveShadow = true; group.add(m); }
        group.position.set(h.quay.x, w.terrain.heightAt(h.quay.x, h.quay.z), h.quay.z);
        this.group.add(group);
        g = { group, gun, yaw: rest, rest, row: b.guns.length > 0 ? this.row(b.guns, rest) : null };
        this.guns.set(p.id, g);
      }
      const works = homeWorks(p, placeOwner(w, p));
      const want = b.hp > 0 || works ? b.dir : g.rest;
      g.yaw = turn(g.yaw, want, TRAIN * dt);
      g.gun.rotation.set(0, -g.yaw, b.hp > 0 ? 0 : -0.16, 'YXZ');
      g.group.visible = near;
      if (g.row) {
        g.row.group.visible = near;
        const gun = g.row.guns;
        const e = this.euler.set(0, -g.yaw, works ? 0.05 : -0.2, 'YXZ');
        for (let i = 0; i < b.guns.length; i++) gun.setMatrixAt(i, this.m4.compose(this.v3.set(b.guns[i].x, b.guns[i].y + 2.1, b.guns[i].z), this.q.setFromEuler(e), ONE));
        gun.instanceMatrix.needsUpdate = true;
      }
      if (b.hp < BATTERY.hp * 0.3 && dt > 0 && near && Math.random() < dt * 0.8) this.fx.burst('wreck.smoke', g.group.position.x, g.group.position.y + 3, g.group.position.z, 1);
    }
  }

  private row(at: readonly V3[], rest: number): HeavyRow {
    const art = homeGun();
    const g = new THREE.Group();
    const q = this.q.setFromEuler(this.euler.set(0, -rest, 0, 'YXZ'));
    const base = new THREE.InstancedMesh(art.base, this.fitMat, at.length);
    const gun = new THREE.InstancedMesh(art.gun, this.fitMat, at.length);
    for (const m of [base, gun]) {
      at.forEach((p, i) => m.setMatrixAt(i, this.m4.compose(this.v3.set(p.x, p.y, p.z), q, ONE)));
      m.computeBoundingSphere();
      m.castShadow = m.receiveShadow = true;
      g.add(m);
    }
    this.group.add(g);
    return { group: g, guns: gun };
  }

  /** The nearest seen ship whose hull lies under the pointer (NDC), within `maxPx` of it. */
  pick(ndc: THREE.Vector2, camera: THREE.Camera, maxPx: number, viewport: { w: number; h: number }, filter: (u: Unit) => boolean): Unit | null {
    let best: Unit | null = null;
    let bd = maxPx * 0.7;
    const at = (v: ShipView, x: number, y: number): [number, number] | null => {
      const p = this.v3.set(v.x + Math.cos(v.heading) * x, this.level + y, v.z + Math.sin(v.heading) * x).project(camera);
      return p.z < -1 || p.z > 1 ? null : [((p.x - ndc.x) * viewport.w) / 2, ((p.y - ndc.y) * viewport.h) / 2];
    };
    for (const v of this.views.values()) {
      const u = this.world.units.get(v.id);
      if (!u || !v.visible || v.sinking >= 0 || !filter(u)) continue;
      const half = specOf(u).lengthM / 2;
      const a = at(v, -half, 4);
      const b = at(v, half, 4);
      if (!a || !b) continue;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const k = Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / (dx * dx + dy * dy || 1)));
      const d = Math.hypot(a[0] + dx * k, a[1] + dy * k);
      if (d < bd) { bd = d; best = u; }
    }
    return best;
  }

  inRect(a: THREE.Vector2, b: THREE.Vector2, camera: THREE.Camera, filter: (u: Unit) => boolean): Unit[] {
    const out: Unit[] = [];
    for (const v of this.views.values()) {
      const u = this.world.units.get(v.id);
      if (!u || v.sinking >= 0 || !filter(u)) continue;
      const p = this.v3.set(v.x, this.level, v.z).project(camera);
      if (p.z < -1 || p.z > 1) continue;
      if (p.x >= Math.min(a.x, b.x) && p.x <= Math.max(a.x, b.x) && p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y, b.y)) out.push(u);
    }
    return out;
  }

  /** Signs over the ships while they are small on the screen, and the hit points of a damaged or chosen one at every zoom. */
  draw(o: ScreenOverlay, ppm: number, scale: number): void {
    const g = o.ctx;
    // Ports: an anchor at the quay in the colour of whoever holds the town.
    if (ppm < PORT_UNTIL_PPM) for (const h of this.world.map.sea?.harbours ?? []) {
      if (!o.project(h.quay.x, this.level + 2, h.quay.z, this.P) || !o.onScreen(this.P)) continue;
      const p = this.world.places.find((q) => q.id === h.place);
      const owner = p ? placeOwner(this.world, p) : -1;
      drawAnchor(g, this.P.x, this.P.y, 17 * scale, owner >= 0 ? this.world.factions[owner].color : '#cfc8b4');
    }
    // Landing craft: a dot in the side's colour while they are too small to be seen.
    if (ppm < PORT_UNTIL_PPM) for (const [id, at] of this.afloat) {
      const u = this.world.units.get(id);
      if (!u || !o.project(at.x, this.level + 1, at.z, this.P) || !o.onScreen(this.P)) continue;
      g.fillStyle = '#1c1a17';
      g.fillRect(this.P.x - 4 * scale, this.P.y - 3 * scale, 8 * scale, 6 * scale);
      g.fillStyle = this.world.factions[u.owner].color;
      g.fillRect(this.P.x - 3 * scale, this.P.y - 2 * scale, 6 * scale, 4 * scale);
    }
    for (const v of this.views.values()) {
      const u = this.world.units.get(v.id);
      if (!u || !v.visible || v.sinking >= 0) continue;
      const hi = this.units.selected.has(u.id) || this.units.hovered === u.id;
      const sign = ppm < SIGN_UNTIL_PPM || hi;
      const hurt = u.hp < u.def.maxHp * 0.98;
      if (!sign && !hurt) continue;
      if (!o.project(v.x, this.level + (ppm < 1 ? 0 : v.model.lengthM * 0.24), v.z, this.P) || !o.onScreen(this.P)) continue;
      const wide = (hi ? 38 : u.def.id === 'battleship' ? 36 : 28) * scale;
      if (sign) drawShipGlyph(g, u.def.id, this.P.x, this.P.y - 4, wide, this.world.factions[u.owner].color, hi ? '#f4ecd9' : '#1c1a17');
      if (hurt || hi) {
        const k = Math.max(0, u.hp / u.def.maxHp);
        g.fillStyle = '#1f231e';
        g.fillRect(this.P.x - wide / 2, this.P.y, wide, 4);
        g.fillStyle = k > 0.6 ? '#7fa05a' : k > 0.3 ? '#c8a040' : '#a63f36';
        g.fillRect(this.P.x - wide / 2 + 0.5, this.P.y + 0.5, (wide - 1) * k, 3);
      }
    }
  }
}
