import * as THREE from 'three';
import { GUN_SCALE, SOLDIER_SCALE, VEHICLE_SCALE } from '../unitModels';
import { crewPosture, crewVariant, gunElevation } from './kits';
import { staffPlace, staffPosture, staffVariant } from './staffView';
import { restOn } from './labSite';
import type { UnitArt } from './unitArt';

/**
 * Roster line-up for the units lab (`&focus=lineup`, 5.0 Phase 4 stage 4): every authored
 * vehicle parked in a row, and its wreck in a second row behind, in one faction's colour
 * (`&faction=k`). `&pick=<unit type>` centres the camera on one of them for a hero still.
 */

/** Unit types in the line-up, left to right (the art falls back silently for missing assets). */
export const LINEUP: readonly string[] = ['light_tank', 'medium_tank', 'heavy_tank', 'supply_truck', 'troop_truck', 'mg', 'at_gun', 'mortar', 'howitzer', 'salvo_launcher', 'tactical_launcher', 'missile_launcher', 'missile_launcher_empty'];
const GUNS = new Set(['mg', 'at_gun', 'mortar', 'howitzer', 'salvo_launcher']);
/** Crew posts behind a gun (gun model units: forward, left), as the 4.x crew slots. */
const CREW_POSTS: readonly [number, number][] = [[-1.4, 1.2], [-1.6, -1.1], [-2.6, 0.4], [-0.6, -1.8]];
const SPACING = 15;
/** The howitzer crew stand wider apart, as in the game (gunView CREW_SPREAD). */
const HOWITZER_SPREAD = 1.45;
/** Kit rank: one soldier per kit, KIT_GAP apart, KIT_ROW in front of the vehicles, facing the camera side. */
const KITS = ['rifle', 'gunner', 'leader', 'engineer', 'recon', 'crew', 'loader'];
const KIT_GAP = 4.5;
const KIT_ROW = 16;
/** Staff group: in front of the kit rank, turned to show the map table. */
const STAFF = { x: 45, z: -34, yaw: -2.2 } as const;
const KIT_FACE = -Math.PI / 2 - 0.35;
const WRECK_ROW = 20;
const HEADING = -0.55;
const ID0 = 9_200_000;

type Ground = (x: number, z: number) => number;

export class Lineup {
  private wrecked = new Set<string>();

  /** `upg`: upgrade mask shown on the tanks (`&upg=`, kits.ts upgradeMask). */
  constructor(private readonly ground: Ground, private readonly origin: { x: number; z: number }, private readonly color: THREE.Color, private readonly upg = 0) {}

  /** Where unit type `pick` (or the middle of the row) stands. */
  centre(pick: string | null): { x: number; z: number } {
    if (pick === 'staff') return { x: this.origin.x + STAFF.x, z: this.origin.z + STAFF.z };
    if (pick === 'kits') return { x: this.origin.x + ((KITS.length - 1) * KIT_GAP) / 2, z: this.origin.z - KIT_ROW };
    const i = pick ? LINEUP.indexOf(pick) : -1;
    if (i < 0) return { x: this.origin.x + ((LINEUP.length - 1) * SPACING) / 2, z: this.origin.z + WRECK_ROW / 2 };
    return { x: this.origin.x + i * SPACING, z: this.origin.z };
  }

  /** Wrecks are left by one drawn frame of the live vehicle, so restart lets them be laid again. */
  reset(): void {
    this.wrecked.clear();
  }

  draw(a: UnitArt, dt: number): void {
    this.kits(a);
    this.staff(a, dt);
    LINEUP.forEach((type, i) => {
      const art = a.tankFor(type);
      if (!art) return;
      const x = this.origin.x + i * SPACING;
      const gun = GUNS.has(type);
      this.park(a, art, ID0 + i, x, this.origin.z, gun ? 0 : 0.35 * Math.sin(i), dt, gun ? 1 : type.endsWith('_tank') ? this.upg : 0, type);
      if (gun) this.crew(a, ID0 + i, x, this.origin.z, type === 'howitzer' || type === 'salvo_launcher' ? HOWITZER_SPREAD : 1);
      if (this.wrecked.has(type)) return;
      const wz = this.origin.z + WRECK_ROW;
      const [y, p, r] = this.park(a, art, ID0 + 100 + i, x, wz, 0, dt, 0, type);
      a.wreckTank(ID0 + 100 + i, x, y - (gun ? 0 : 0.2), wz, HEADING, p, r, gun ? GUN_SCALE : VEHICLE_SCALE);
      a.forget(ID0 + 100 + i);
      this.wrecked.add(type);
    });
  }

  private park(a: UnitArt, art: NonNullable<ReturnType<UnitArt['tankFor']>>, id: number, x: number, z: number, turret: number, dt: number, setup: number, type: string): [number, number, number] {
    const gun = GUNS.has(type);
    const scale = gun ? GUN_SCALE : VEHICLE_SCALE;
    const [y, p, r] = restOn(this.ground, x, z, HEADING, 2.9 * scale, 1.3 * scale);
    a.drawTank(art, id, x, y, z, HEADING, p, r, scale, turret, 0, this.color, dt, gun ? gunElevation(type, setup) : undefined, setup);
    return [y, p, r];
  }

  /** One soldier per kit in a rank in front of the vehicles (`&pick=kits`). */
  private kits(a: UnitArt): void {
    const sol = a.soldierFor('infantry');
    if (!sol) return;
    const names = KITS.filter((k) => sol.variants[k] !== undefined);
    const id = ID0 + 900;
    a.squadLod(sol, id, names.length, this.origin.x, this.ground(this.origin.x, this.origin.z), this.origin.z - KIT_ROW);
    names.forEach((k, i) => {
      const x = this.origin.x + i * KIT_GAP;
      const z = this.origin.z - KIT_ROW;
      a.drawSoldier(sol, id, names.length, i, x, this.ground(x, z), z, Math.cos(KIT_FACE), Math.sin(KIT_FACE), 'stand', 0, false, sol.variants[k], this.color, SOLDIER_SCALE, 7);
    });
  }

  /** The commander's staff group round its command post (`&pick=staff`). */
  private staff(a: UnitArt, dt: number): void {
    const post = a.tankFor('commander');
    const sol = a.soldierFor('commander');
    if (!post || !sol) return;
    const x = this.origin.x + STAFF.x;
    const z = this.origin.z + STAFF.z;
    const id = ID0 + 950;
    a.drawTank(post, id, x, this.ground(x, z), z, STAFF.yaw, 0, 0, SOLDIER_SCALE, 0, 0, this.color, dt);
    a.squadLod(sol, id, 4, x, this.ground(x, z), z);
    const p = new Float64Array(3);
    for (let k = 0; k < 4; k++) {
      staffPlace(x, z, STAFF.yaw, k, p);
      a.drawSoldier(sol, id, 4, k, p[0], this.ground(p[0], p[1]), p[1], Math.cos(p[2]), Math.sin(p[2]), staffPosture(k), 0, false, staffVariant(sol.variants, k), this.color, SOLDIER_SCALE, 11);
    }
  }

  /** The gun's crew at their posts, serving it. */
  private crew(a: UnitArt, id: number, x: number, z: number, spread: number): void {
    const sol = a.soldierFor('infantry');
    if (!sol) return;
    a.squadLod(sol, id, CREW_POSTS.length, x, this.ground(x, z), z);
    const c = Math.cos(HEADING);
    const s = Math.sin(HEADING);
    CREW_POSTS.forEach(([f, l], k) => {
      const sx = x + (c * f + s * l) * GUN_SCALE * spread;
      const sz = z + (s * f - c * l) * GUN_SCALE * spread;
      a.drawSoldier(sol, id, CREW_POSTS.length, k, sx, this.ground(sx, sz), sz, c, s, crewPosture(k, 1, false, k === 1 ? 1 : 0), 0, false, crewVariant(sol.variants, k), this.color, SOLDIER_SCALE, id);
    });
  }
}
