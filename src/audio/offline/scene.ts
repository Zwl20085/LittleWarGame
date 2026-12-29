/**
 * Scripted 30 s battle scene for the offline renders (battle-close / -mid / -far): a stand-in
 * for the mirror World that carries only what the sound layer reads (fx, units, projectiles,
 * works, trains, terrain queries). A column arrives, a firefight builds, mortars and
 * artillery land, tanks roll, and it dies down. Deterministic for a seed.
 */
import type { CameraRig } from '../../render/camera';
import type { FxEvent } from '../../sim/types';
import type { World } from '../../sim/world';
import { rng } from '../dsp';

const G = 9.81;

interface SUnit {
  id: number;
  owner: number;
  hp: number;
  def: { id: string; arm: string; kind: 'infantry' | 'crew' | 'vehicle'; speed: number };
  pos: { x: number; z: number };
  moving: boolean;
  speedNow: number;
  rail: null;
  /** Scripted path: from → to between t0 and t1. */
  path: { x0: number; z0: number; x1: number; z1: number; t0: number; t1: number };
}

interface SShell {
  id: number;
  kind: 'shell';
  weapon: { id: string };
  pos: { x: number; y: number; z: number };
  vel: { x: number; y: number; z: number };
  done: boolean;
  radius: number;
}

interface SFort {
  id: number;
  pos: { x: number; z: number };
  progress: number;
}

/** Camera framing per render. */
export interface Framing {
  readonly name: string;
  readonly x: number;
  readonly z: number;
  readonly halfH: number;
}

export const FRAMINGS: readonly Framing[] = [
  { name: 'battle-close', x: -32, z: 6, halfH: 14 },
  { name: 'battle-mid', x: 5, z: 0, halfH: 90 },
  { name: 'battle-far', x: 0, z: 0, halfH: 900 },
];

export const SCENE_SECONDS = 30;

/** Fake rig (only what the listener reads). +x is screen right. */
export function rigFor(f: Framing): CameraRig {
  return { target: { x: f.x, y: 0, z: f.z }, yaw: Math.PI / 2, halfHeight: f.halfH, aspect: 16 / 9, zoom: 160 / f.halfH } as unknown as CameraRig;
}

export class BattleScene {
  readonly fx: FxEvent[] = [];
  readonly aliveUnits: SUnit[] = [];
  readonly projectiles: SShell[] = [];
  readonly forts: SFort[] = [];
  readonly transport = { trains: [] as never[] };
  readonly planes: never[] = [];
  readonly ships: never[] = [];
  readonly bombs: never[] = [];
  readonly log: never[] = [];
  readonly factions = [{ id: 0, alive: true }, { id: 1, alive: true }];
  readonly result = null;
  readonly data = { rules: { simulation: { gravity_mps2: G } } };
  readonly terrain = {
    heightAt: (): number => 0,
    // Road along z ≈ 10, river south of z = -90, a town east (x 55..95, z -35..5).
    groundAt: (x: number, z: number): number => (z < -90 ? 5 : x > 55 && x < 95 && z > -35 && z < 5 ? 3 : Math.abs(z - 10) < 4 ? 1 : x < -60 && z > 30 ? 2 : 0),
    buildingH: (x: number, z: number): number => (x > 55 && x < 95 && z > -35 && z < 5 ? 8 : 0),
    inBounds: (): boolean => true,
  };
  time = 0;
  private readonly r: () => number;
  private nextId = 1;
  private readonly timers = new Map<string, number>();

  constructor(seed = 11) {
    this.r = rng(seed);
    this.spawn();
  }

  get world(): World {
    return this as unknown as World;
  }

  private unit(id: string, kind: SUnit['def']['kind'], owner: number, speed: number, path: SUnit['path']): SUnit {
    const u: SUnit = { id: this.nextId++, owner, hp: 100, def: { id, arm: id.endsWith('_tank') ? 'tank' : id, kind, speed }, pos: { x: path.x0, z: path.z0 }, moving: false, speedNow: 0, rail: null, path };
    this.aliveUnits.push(u);
    return u;
  }

  private spawn(): void {
    for (let i = 0; i < 24; i++) {
      const z = 10 + ((i % 4) - 1.5) * 1.6;
      const x0 = -150 - Math.floor(i / 4) * 3;
      this.unit('infantry', 'infantry', 0, 1.4, { x0, z0: z, x1: -40 - (i % 6) * 2, z1: 2 + (i % 8) * 2, t0: 0, t1: 7 });
    }
    this.unit('supply_truck', 'vehicle', 0, 9, { x0: -170, z0: 10, x1: -70, z1: 12, t0: 0, t1: 9 });
    this.unit('supply_truck', 'vehicle', 0, 9, { x0: -185, z0: 10, x1: -80, z1: 12, t0: 0.5, t1: 10 });
    this.unit('medium_tank', 'vehicle', 0, 6, { x0: -120, z0: 16, x1: -60, z1: 16, t0: 0, t1: 8 });
    this.unit('medium_tank', 'vehicle', 0, 6, { x0: -130, z0: 4, x1: -62, z1: 4, t0: 0, t1: 8 });
    this.unit('heavy_tank', 'vehicle', 0, 4, { x0: -90, z0: 10, x1: -90, z1: 10, t0: 99, t1: 100 });
    // Enemy: a tank in the town and the anti-tank gun beside it.
    this.unit('medium_tank', 'vehicle', 1, 6, { x0: 70, z0: 10, x1: 70, z1: 10, t0: 99, t1: 100 });
    this.unit('at_gun', 'crew', 1, 1, { x0: 58, z0: -8, x1: 58, z1: -8, t0: 99, t1: 100 });
  }

  /** Advance the script to time `t` (s); fills `fx` with this frame's events. */
  step(t: number, dt: number): void {
    this.time = t;
    this.fx.length = 0;
    this.moveUnits(t);
    this.tankAdvance(t);
    this.smallArms(t, dt);
    this.support(t, dt);
    this.flyShells(dt);
    this.armour(t);
    this.works(t, dt);
  }

  private moveUnits(t: number): void {
    for (const u of this.aliveUnits) {
      const p = u.path;
      const k = (t - p.t0) / (p.t1 - p.t0);
      const was = { x: u.pos.x, z: u.pos.z };
      const c = Math.max(0, Math.min(1, k));
      u.pos.x = p.x0 + (p.x1 - p.x0) * c;
      u.pos.z = p.z0 + (p.z1 - p.z0) * c;
      u.moving = k > 0 && k < 1;
      u.speedNow = u.moving ? Math.hypot(u.pos.x - was.x, u.pos.z - was.z) / 0.0167 : 0;
    }
  }

  /** 16–26 s: the friendly tanks roll forward from their halt line, then stop. */
  private tankAdvance(t: number): void {
    const tanks = this.aliveUnits.filter((u) => u.owner === 0 && u.def.kind === 'vehicle' && u.def.id !== 'supply_truck');
    if (t >= 15.5 && !this.timers.has('advance')) {
      this.timers.set('advance', t);
      tanks.forEach((u, i) => { u.path = { x0: u.pos.x, z0: u.pos.z, x1: 0 + i * 6, z1: u.pos.z, t0: 16 + i * 0.6, t1: 25.5 }; });
    }
  }

  /** Rate of rifle fire per side (shots/s) over the scene. */
  private fireRate(t: number): number {
    if (t < 6) return t > 3.5 ? 0.6 : 0;
    if (t < 14) return 1 + (t - 6) * 3;
    if (t < 23) return 25;
    if (t < 27) return 25 - (t - 23) * 5.5;
    return 1.2 - (t - 27) * 0.35;
  }

  private emitMuzzle(x: number, z: number, weapon: string, big: boolean): void {
    this.fx.push({ t: 'muzzle', pos: { x, y: 1, z }, dir: 0, big, weapon });
  }

  private smallArms(t: number, dt: number): void {
    const rate = Math.max(0, this.fireRate(t));
    for (const side of [0, 1]) {
      let n = rate * dt;
      while (n > 0) {
        if (this.r() < n) {
          const x = side ? 60 + this.r() * 30 : -48 + this.r() * 16;
          const z = -20 + this.r() * 40;
          this.emitMuzzle(x, z, this.r() < 0.1 ? 'recon_rifle' : 'rifle', false);
          if (this.r() < 0.015) this.fx.push({ t: 'ricochet', pos: { x: side ? -40 : 60, y: 1, z: -10 + this.r() * 20 } });
        }
        n -= 1;
      }
    }
    // Machine guns: bursts every few seconds once the fight is on.
    this.burst(t, 'mgE', 9, 23, 3.2, 1.1, 66, -4, 'mg');
    this.burst(t, 'mgF', 11, 24, 4.1, 0.9, -42, 14, 'mg');
    this.burst(t, 'coax', 17, 24, 2.7, 0.7, -10, 10, 'coax_mg');
  }

  private burst(t: number, key: string, from: number, to: number, every: number, len: number, x: number, z: number, weapon: string): void {
    if (t < from || t > to) return;
    const start = this.timers.get(key) ?? from;
    if (t >= start + every) this.timers.set(key, t);
    const s = this.timers.get(key) ?? from;
    const into = t - s;
    if (into >= 0 && into < len && this.r() < 0.5) this.emitMuzzle(x, z, weapon, false);
  }

  /** Mortars from the friendly rear, howitzers from far behind; shells land on the enemy. */
  private support(t: number, dt: number): void {
    for (const at of [10, 12.5, 15, 18, 21]) if (t >= at && t - dt < at) this.fire(-90, 25, 62 + this.r() * 20, -10 + this.r() * 20, 'mortar_shell', 7, 12);
    for (const at of [5, 8.5, 11, 14.5]) if (t >= at && t - dt < at) this.fire(-600, 40, 70 + this.r() * 18, -25 + this.r() * 25, 'howitzer_shell', 10, 18);
    // Enemy counter-battery mortar on the friendly line.
    for (const at of [16.5, 20]) if (t >= at && t - dt < at) this.fire(140, -30, -45 + this.r() * 10, 0 + this.r() * 15, 'mortar_shell', 7, 12);
  }

  private fire(x: number, z: number, tx: number, tz: number, weapon: string, flight: number, radius: number): void {
    this.emitMuzzle(x, z, weapon, true);
    this.projectiles.push({
      id: this.nextId++, kind: 'shell', weapon: { id: weapon }, radius, done: false,
      pos: { x, y: 1, z }, vel: { x: (tx - x) / flight, y: (G * flight) / 2, z: (tz - z) / flight },
    });
  }

  private flyShells(dt: number): void {
    for (const p of this.projectiles) {
      if (p.done) continue;
      p.pos.x += p.vel.x * dt;
      p.pos.y += p.vel.y * dt;
      p.pos.z += p.vel.z * dt;
      p.vel.y -= G * dt;
      if (p.pos.y <= 0) {
        p.done = true;
        this.fx.push({ t: 'explosion', pos: { x: p.pos.x, y: 0, z: p.pos.z }, radius: p.radius, kind: 'shell' });
      }
    }
  }

  /** Tank and anti-tank fire, a hit on armour, an enemy tank brewing up, a house collapsing. */
  private armour(t: number): void {
    const once = (key: string, at: number, f: () => void): void => {
      if (t >= at && !this.timers.has(key)) {
        this.timers.set(key, at);
        f();
      }
    };
    const tanks = this.aliveUnits.filter((u) => u.owner === 0 && (u.def.id === 'medium_tank' || u.def.id === 'heavy_tank'));
    [16.8, 19.2, 21.6, 23.9].forEach((at, i) => once(`gunM${i}`, at, () => {
      const u = tanks[i % 2];
      this.emitMuzzle(u.pos.x, u.pos.z, 'medium_cannon', true);
      this.fx.push({ t: 'explosion', pos: { x: 66 + this.r() * 10, y: 0, z: -6 + this.r() * 14 }, radius: 6, kind: 'ap' });
    }));
    [18.1, 22.4].forEach((at, i) => once(`gunH${i}`, at, () => {
      this.emitMuzzle(tanks[2].pos.x, tanks[2].pos.z, 'heavy_cannon', true);
      this.fx.push({ t: 'explosion', pos: { x: 70, y: 1, z: 10 }, radius: 7, kind: 'ap' });
    }));
    [17.4, 20.8].forEach((at, i) => once(`at${i}`, at, () => {
      this.emitMuzzle(58, -8, 'at_cannon', true);
      const u = tanks[i];
      this.fx.push({ t: 'explosion', pos: { x: u.pos.x + 1, y: 1, z: u.pos.z }, radius: 3, kind: 'ap' });
    }));
    once('brew', 22.6, () => {
      this.fx.push({ t: 'death', pos: { x: 70, y: 0, z: 10 }, vehicle: true, unitType: 'medium_tank' });
      const enemy = this.aliveUnits.find((u) => u.owner === 1 && u.def.id === 'medium_tank');
      if (enemy) enemy.hp = 0;
    });
    once('house', 19.6, () => this.fx.push({ t: 'explosion', pos: { x: 78, y: 4, z: -18 }, radius: 10, kind: 'he' }));
  }

  /** From 25 s the infantry dig in: two works whose progress climbs. */
  private works(t: number, dt: number): void {
    if (t < 25) return;
    if (!this.forts.length) this.forts.push({ id: 9001, pos: { x: -38, z: 4 }, progress: 0 }, { id: 9002, pos: { x: -30, z: 14 }, progress: 0.2 });
    for (const f of this.forts) f.progress = Math.min(0.99, f.progress + dt * 0.02);
  }
}
