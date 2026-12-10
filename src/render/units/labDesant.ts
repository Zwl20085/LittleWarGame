import type * as THREE from 'three';
import type { Unit } from '../../sim/types';
import { SOL_STRIDE } from '../soldierMotion';
import { modelSpec, VEHICLE_SCALE } from '../unitModels';
import type { UnitViews } from '../unitViews';
import { drawDesant } from './desantView';
import { restOn } from './labSite';
import type { UnitArt } from './unitArt';
import type { UnitView } from './unitView';

/**
 * Units lab Tank Desant scene (stage 12, `&focus=desant`): two medium tanks parked side by side on
 * the lab ground (art hulls both), a motor rifle squad on each rear deck: the WEST one (lower world
 * x, screen left at the default DESANT_HEADING) through the 4.x path (the kneeling model, no
 * soldier art), the EAST one as new-art soldiers on the hull's tilted frame. Both through
 * units/desantView.ts, the one the game uses; only the west host has no soldier art. At other headings the
 * screen sides can swap (heading 30-60 shows the east tank on the left).
 */

/** Default camera heading (degrees) for `&focus=desant`: the west (4.x) tank on the screen's left. */
export const DESANT_HEADING = 210;

type At = { x: number; z: number };
type Ground = (x: number, z: number) => number;

const ID0 = 9_500_000;
const ORIGIN = { dx: 40, dz: -60 } as const;
const GAP = 22;
const HEADING = -0.5;
const TANK_FOOT = [2.9 * VEHICLE_SCALE, 1.3 * VEHICLE_SCALE] as const;

interface Rider {
  readonly view: UnitView;
  readonly unit: Unit;
  readonly tank: UnitView;
}

export class LabDesant {
  private riders: Rider[] | null = null;

  constructor(private readonly ground: Ground, private readonly spot: At, private readonly color: THREE.Color) {}

  centre(): At {
    return { x: this.spot.x + ORIGIN.dx + GAP / 2, z: this.spot.z + ORIGIN.dz };
  }

  /** The two tanks and their riders (views made once; the riders' host decides old or new art). */
  draw(a: UnitArt, units: UnitViews, dt: number): void {
    const tank = a.tankFor('medium_tank');
    if (!tank) return;
    this.riders ??= [0, 1].map((i) => this.make(i));
    // West: a host whose art has tanks but no soldiers (the 4.x riders, on the art hull's deck); east: the game's host.
    const noSoldiers = Object.create(a, { soldierFor: { value: () => undefined } }) as UnitArt;
    const old = Object.create(units, { art: { value: noSoldiers } }) as UnitViews;
    for (const [i, r] of this.riders.entries()) {
      const t = r.tank;
      a.drawTank(tank, ID0 + i, t.x, t.y, t.z, t.heading, t.pitch, t.roll, VEHICLE_SCALE, 0, 0, this.color, dt);
      drawDesant(i === 0 ? old : units, r.view, r.unit, t, true);
    }
  }

  private make(i: number): Rider {
    const x = this.spot.x + ORIGIN.dx + i * GAP;
    const z = this.spot.z + ORIGIN.dz;
    const [y, pitch, roll] = restOn(this.ground, x, z, HEADING, TANK_FOOT[0], TANK_FOOT[1]);
    // The fields desantView reads off the carrier: pose, type (its deck and hull extents), model spec.
    const tank = { id: ID0 + i, unitType: 'medium_tank', spec: modelSpec('medium_tank', false), x, y, z, heading: HEADING, pitch, roll } as unknown as UnitView;
    const def = { id: 'motor_inf', kind: 'infantry', memberCount: 8, maxHp: 80 };
    const unit = { id: ID0 + 10 + i, def, hp: 80, vseed: 31 + i, ridingTankId: ID0 + i } as unknown as Unit;
    const view = {
      id: unit.id, unitType: 'motor_inf', spec: modelSpec('motor_inf', false), color: this.color, members: 8,
      x, y, z, heading: HEADING, sol: new Float32Array(8 * SOL_STRIDE), trail: null, drawn: false, settled: false, cacheN: -1,
    } as unknown as UnitView;
    return { view, unit, tank };
  }

  reset(): void {
    this.riders = null;
  }
}
