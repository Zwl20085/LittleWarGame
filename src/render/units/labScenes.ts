import * as THREE from 'three';
import type { FxEvent } from '../../sim/types';
import { GUN_SCALE, SOLDIER_SCALE, VEHICLE_SCALE } from '../unitModels';
import { crewPosture, crewVariant, gunElevation } from './kits';
import { restOn } from './labSite';
import type { UnitArt } from './unitArt';

/**
 * Stage-4 scenes for the units lab (5.0 Phase 4): a tank platoon advancing in a wedge, halting
 * and firing; a gun line pushed into position, set up (trails open, crews to their posts) and
 * firing in turn; a motorised column of trucks on a bend. Each scene is a pure function of the
 * lab time, so clips can be seeked and replayed.
 */

export type SceneName = 'platoon' | 'gunline' | 'convoy';
export const SCENES: readonly SceneName[] = ['platoon', 'gunline', 'convoy'];

type Ground = (x: number, z: number) => number;
type Emit = (e: FxEvent) => void;
interface At { readonly x: number; readonly z: number }

const ID0 = 9_300_000;
/** Scene origins relative to the lab spot (clear of the loop, the squads and the line-up). */
const ORIGIN: Readonly<Record<SceneName, At>> = { platoon: { x: -70, z: 120 }, gunline: { x: 120, z: -60 }, convoy: { x: 140, z: 90 } };
/** Sim muzzle points [forward, up] (sim/combat muzzlePos); the effects shift them to the barrel tip. */
const MUZZLE = { vehicle: [3, 2.4], crew: [0.5, 1.3] } as const;

const PLATOON = { speed: 4.5, halt: 16, wedge: [[0, 0], [-14, -12], [-14, 12]] as const, shots: [18, 19.4, 20.6, 25, 26.2, 27.5] };
const GUNS = { types: ['at_gun', 'at_gun', 'howitzer', 'howitzer'], gap: 16, push: 1.2, halt: 6, setS: 4, first: 12, period: 3.4 };
const CREW_POSTS: readonly [number, number][] = [[-1.4, 1.2], [-1.6, -1.1], [-2.6, 0.4], [-0.6, -1.8]];
const CONVOY = { types: ['supply_truck', 'troop_truck', 'troop_truck', 'supply_truck'], speed: 7, gap: 15, radius: 70 };

const smooth = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

export class LabScenes {
  private readonly fired = new Set<string>();
  private readonly recoil = new Map<number, number>();

  constructor(private readonly ground: Ground, private readonly spot: At, private readonly color: THREE.Color, private readonly emit: Emit) {}

  reset(): void {
    this.fired.clear();
    this.recoil.clear();
  }

  /** Camera target of a scene at lab time t. */
  centre(s: SceneName, t: number): At {
    const o = this.origin(s);
    if (s === 'platoon') return { x: o.x + this.platoonX(t) - 6, z: o.z };
    if (s === 'gunline') return { x: o.x + this.gunAdvance(t) - 2, z: o.z + GUNS.gap * 1.5 };
    return this.convoyAt(t, 1);
  }

  draw(a: UnitArt, t: number, dt: number): void {
    for (const [id, r] of this.recoil) this.recoil.set(id, Math.max(0, r - dt * 2.2));
    this.platoon(a, t, dt);
    this.gunline(a, t, dt);
    this.convoy(a, t, dt);
  }

  private origin(s: SceneName): At {
    return { x: this.spot.x + ORIGIN[s].x, z: this.spot.z + ORIGIN[s].z };
  }

  private once(key: string, at: number, t: number, act: () => void): void {
    if (t >= at && t < at + 0.5 && !this.fired.has(key)) {
      this.fired.add(key);
      act();
    }
  }

  private platoonX(t: number): number {
    const v = PLATOON.speed;
    return t < PLATOON.halt - 2 ? v * t : v * (PLATOON.halt - 2) + v * Math.min(2, t - PLATOON.halt + 2) * (1 - Math.min(2, t - PLATOON.halt + 2) / 4);
  }

  private platoon(a: UnitArt, t: number, dt: number): void {
    const art = a.tankFor('medium_tank');
    if (!art) return;
    const o = this.origin('platoon');
    PLATOON.wedge.forEach(([dx, dz], k) => {
      const id = ID0 + k;
      const x = o.x + this.platoonX(t - k * 0.4) + dx;
      const z = o.z + dz;
      const [y, p, r] = restOn(this.ground, x, z, 0, 2.9 * VEHICLE_SCALE, 1.3 * VEHICLE_SCALE);
      const traverse = smooth((t - PLATOON.halt) / 2) * (0.35 - k * 0.2);
      PLATOON.shots.forEach((at, i) => {
        if (i % 3 !== k) return;
        this.once(`p${i}`, at, t, () => {
          this.recoil.set(id, 1);
          const d = traverse;
          this.emit({ t: 'muzzle', pos: { x: x + Math.cos(-d) * MUZZLE.vehicle[0], y: y + MUZZLE.vehicle[1], z: z + Math.sin(-d) * MUZZLE.vehicle[0] }, dir: -d, big: true, weapon: 'medium_cannon' });
        });
      });
      a.drawTank(art, id, x, y, z, 0, p, r, VEHICLE_SCALE, traverse, this.recoil.get(id) ?? 0, this.color, dt);
    });
  }

  private gunAdvance(t: number): number {
    return Math.min(t, GUNS.halt) * GUNS.push;
  }

  private gunline(a: UnitArt, t: number, dt: number): void {
    const o = this.origin('gunline');
    const crew = a.soldierFor('infantry');
    const setup = smooth((t - GUNS.halt - 0.5) / GUNS.setS);
    GUNS.types.forEach((type, k) => {
      const art = a.tankFor(type);
      if (!art) return;
      const id = ID0 + 100 + k;
      const x = o.x + this.gunAdvance(t);
      const z = o.z + k * GUNS.gap;
      const [y, p, r] = restOn(this.ground, x, z, 0, 2 * GUN_SCALE, 1 * GUN_SCALE);
      for (let n = 0; t >= GUNS.first && n < 8; n++) {
        const at = GUNS.first + k * 0.8 + n * GUNS.period;
        this.once(`g${k}-${n}`, at, t, () => {
          this.recoil.set(id, 1);
          this.emit({ t: 'muzzle', pos: { x: x + MUZZLE.crew[0], y: y + MUZZLE.crew[1], z }, dir: 0, big: type === 'howitzer', weapon: type === 'howitzer' ? 'howitzer_shell' : 'at_cannon' });
        });
      }
      const rec = this.recoil.get(id) ?? 0;
      a.drawTank(art, id, x, y, z, 0, p, r, GUN_SCALE, 0, rec, this.color, dt, gunElevation(type, setup), setup);
      if (crew) this.crew(a, crew, id, x, z, t, setup, rec);
    });
  }

  private crew(a: UnitArt, sol: NonNullable<ReturnType<UnitArt['soldierFor']>>, id: number, x: number, z: number, t: number, setup: number, recoil: number): void {
    const moving = t < GUNS.halt;
    a.squadLod(sol, id, CREW_POSTS.length, x, this.ground(x, z), z);
    CREW_POSTS.forEach(([f, l], k) => {
      // On the move the crew push from beside the shield; set up, they take their posts.
      const post = setup > 0.3 || !moving ? 1 : 0;
      const fx = moving ? -0.4 - (k % 2) * 0.5 : f * post;
      const lz = moving ? (k < 2 ? 1.5 : -1.5) : l * post;
      const sx = x + fx * GUN_SCALE;
      const sz = z - lz * GUN_SCALE;
      const posture = crewPosture(k, setup, moving, recoil);
      a.drawSoldier(sol, id, CREW_POSTS.length, k, sx, this.ground(sx, sz), sz, 1, 0, posture, moving ? GUNS.push : 0, false, crewVariant(sol.variants, k), this.color, SOLDIER_SCALE, id);
    });
  }

  /** Truck k of the column at lab time t: on a circle of CONVOY.radius about the scene origin. */
  private convoyAt(t: number, k: number): At & { h: number } {
    const o = this.origin('convoy');
    const ang = (CONVOY.speed * t - k * CONVOY.gap) / CONVOY.radius;
    return { x: o.x + Math.cos(ang) * CONVOY.radius, z: o.z + Math.sin(ang) * CONVOY.radius, h: ang + Math.PI / 2 };
  }

  private convoy(a: UnitArt, t: number, dt: number): void {
    CONVOY.types.forEach((type, k) => {
      const art = a.tankFor(type);
      if (!art) return;
      const c = this.convoyAt(t, k);
      const [y, p, r] = restOn(this.ground, c.x, c.z, c.h, 2.9 * VEHICLE_SCALE, 1.1 * VEHICLE_SCALE);
      a.drawTank(art, ID0 + 200 + k, c.x, y, c.z, c.h, p, r, VEHICLE_SCALE, 0, 0, this.color, dt);
    });
  }
}
