import type { ArmorFacing } from './formulas';
import type { Projectile, Unit } from './types';
import type { V2 } from './vec';
import type { WeaponDef } from '../data/types';

/**
 * 6.0: where the war recorder of the labs listens (scripts/lab/record/recorder.ts). `World.tap` is null in the game, so
 * a call site costs one check. A tap only looks: it draws no dice and writes nothing the sim reads.
 */
export interface WarTap {
  /** A round left the barrel (combat.fire; `t`: the target, or the place of a fire mission); for a projectile it is the last of world.projectiles. */
  shot(u: Unit, w: WeaponDef, t: { readonly pos: V2 }): void;
  /** The next direct hit is this unit's (a hitscan burst, resolved after the weapons pass). */
  source(u: Unit): void;
  /** What follows is the burst of this projectile, until `null`. */
  impact(p: Projectile | null): void;
  /** A direct hit was worked out: `raw` before plate and cover, `dmg` after; `plate` null: no armour. */
  direct(t: Unit, from: V2, by: number, src: string, weaponId: string, raw: number, dmg: number, plate: ArmorFacing | null, penetrated: boolean): void;
  /** Hit points were taken (damage.applyDamage, before the death is dealt with); `dmg` - `lost` is overkill. */
  damage(u: Unit, dmg: number, lost: number, by: number, weaponId: string, src: string): void;
  /** A unit left the field with no shot fired (damage.removeUnit). */
  removed(u: Unit, cause: string, by: number): void;
}
