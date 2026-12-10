import type * as THREE from 'three';
import type { FxEvent } from '../../sim/types';
import { SOLDIER_SCALE } from '../unitModels';
import { UnitArt } from './unitArt';

/**
 * Units lab corpse scene (stage 12, `&focus=corpses`): two packed crowds on open ground, as in a
 * fought-over town square, fall at fixed times: crowd A (4 squads of 8 in close ranks, all facing
 * one way) by rifle fire at CROWD_A_T, crowd B (3 squads) to a shell at CROWD_B_T. Everything is
 * scripted (places, seeds, times), so `?corpsevar=off` (the old falls: parallel rows, slot spots,
 * two alternating poses, no per-area cap) and the default show the same deaths.
 */

type At = { x: number; z: number };
type Ground = (x: number, z: number) => number;
type Emit = (e: FxEvent) => void;

const ID0 = 9_400_000;
const SQUAD = 8;
/** Crowd origins relative to the lab spot (m), squads per crowd, fall times (s). */
const CROWD_A = { dx: -42, dz: 62, squads: 4 } as const;
const CROWD_B = { dx: -8, dz: 62, squads: 3 } as const;
export const CROWD_A_T = 4;
export const CROWD_B_T = 8;
/** Close ranks: 1.1 m apart in a rank, 1.4 m between ranks, squads side by side. */
const GAP = 1.1;
const RANK = 1.4;

export class LabCorpses {
  private readonly fallen = new Set<number>();
  private shell = false;

  constructor(private readonly ground: Ground, private readonly spot: At, private readonly color: THREE.Color, private readonly emit: Emit) {}

  reset(): void {
    this.fallen.clear();
    this.shell = false;
  }

  /** Camera target: between the two crowds. */
  centre(): At {
    return { x: this.spot.x + (CROWD_A.dx + CROWD_B.dx) / 2 + 3, z: this.spot.z + CROWD_A.dz + 2 };
  }

  /** Member k of squad s of a crowd at origin (ox, oz): two ranks of four per squad. */
  private place(ox: number, oz: number, s: number, k: number): At {
    return { x: ox + (k >> 2) * RANK, z: oz + s * 4 * GAP + (k & 3) * GAP };
  }

  draw(a: UnitArt, t: number): void {
    const sol = a.soldierFor('infantry');
    if (!sol) return;
    this.crowd(a, sol, t, 0, CROWD_A, CROWD_A_T, false);
    this.crowd(a, sol, t, 1, CROWD_B, CROWD_B_T, true);
  }

  private crowd(a: UnitArt, sol: NonNullable<ReturnType<UnitArt['soldierFor']>>, t: number, c: number, cfg: { dx: number; dz: number; squads: number }, at: number, blast: boolean): void {
    const ox = this.spot.x + cfg.dx;
    const oz = this.spot.z + cfg.dz;
    if (blast && !this.shell && t >= at - 0.1) {
      this.shell = true;
      // The burst lands just in front of the middle squad's first rank.
      const bx = ox + 2.5;
      const bz = oz + (cfg.squads * 4 * GAP) / 2;
      this.emit({ t: 'explosion', pos: { x: bx, y: this.ground(bx, bz), z: bz }, radius: 9, kind: 'shell' });
    }
    for (let s = 0; s < cfg.squads; s++) {
      const id = ID0 + c * 10 + s;
      const centre = this.place(ox, oz, s, 1);
      a.squadLod(sol, id, SQUAD, centre.x, this.ground(centre.x, centre.z), centre.z);
      for (let k = 0; k < SQUAD; k++) {
        const key = id * 16 + k;
        if (this.fallen.has(key)) continue;
        const p = this.place(ox, oz, s, k);
        const y = this.ground(p.x, p.z);
        const variant = UnitArt.variant(sol, k, true);
        if (t >= at) {
          this.fallen.add(key);
          this.emit({ t: 'death', pos: { x: p.x, y, z: p.z }, vehicle: false, unitType: 'infantry' });
          a.killSoldier(sol, id, k, p.x, y, p.z, 0, SOLDIER_SCALE, this.color, variant, id * 13 + k * 7);
          continue;
        }
        a.drawSoldier(sol, id, SQUAD, k, p.x, y, p.z, 1, 0, 'stand', 0, false, variant, this.color, SOLDIER_SCALE, id);
      }
    }
  }
}
