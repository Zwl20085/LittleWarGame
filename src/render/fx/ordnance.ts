/**
 * What the simulation's effect events mean visually, derived on the render side (the sim is not
 * changed): ordnance class and visual scale from the blast radius and projectile kind, the
 * surface that was hit, the recipe, the scorch it leaves and what it feeds (light, haze, fires).
 * Pure; unit-tested.
 *
 * Sim fields that would make this exact rather than inferred (future FxEvent additions):
 * `weapon` on 'explosion' (calibre without the radius heuristic), `surface` (what the round
 * hit: soil, road, masonry, armour, water), `target` id on penetrating hits (vehicle hits are
 * guessed from a vehicle standing within a few metres), and `penetrated` on 'death'.
 */
import { missileRound } from '../../sim/indirectTable';

export type Surface = 'ground' | 'water' | 'building' | 'vehicle';
export type BlastKind = 'ap' | 'shell' | 'he';

/** Howitzer HE (blast radius 16 m in weapons.csv) is scale 1; below 13 m a 'shell' is a mortar bomb. */
export const ORDNANCE = {
  howitzerFrom: 13,
  howitzer: 1,
  mortar: 0.68,
  /** AP / tank rounds: scale = apBase + apPerM × blast radius (AT gun r3 → 0.33, heavy tank r7 → 0.53). */
  apBase: 0.18,
  apPerM: 0.05,
  /** Generic HE (mines, demolitions): base + per-metre, clamped. */
  heBase: 0.2,
  hePerM: 0.035,
  heMin: 0.25,
  heMax: 0.8,
  /** A bullet into dirt. */
  bullet: 0.1,
} as const;

/** Visual scale of a blast (1 = field-gun HE). */
export function ordnanceScale(radius: number, kind: BlastKind): number {
  const r = Number.isFinite(radius) ? Math.max(0, radius) : 0;
  if (kind === 'shell') return r >= ORDNANCE.howitzerFrom ? ORDNANCE.howitzer : ORDNANCE.mortar;
  if (kind === 'ap') return ORDNANCE.apBase + ORDNANCE.apPerM * r;
  return Math.min(ORDNANCE.heMax, Math.max(ORDNANCE.heMin, ORDNANCE.heBase + ORDNANCE.hePerM * r));
}

/** Drawn size over the ordnance's own for an event whose blast is wider than its `radius` (5.1 artillery splash scale); 1 without `burst`. */
export function burstScale(radius: number, burst?: number): number {
  return burst !== undefined && Number.isFinite(burst) && radius > 0 && burst > radius ? burst / radius : 1;
}

export interface ScarPlan {
  readonly radius: number;
  readonly soot: number;
  readonly earth: number;
}

export interface ImpactPlan {
  readonly recipe: string;
  readonly scale: number;
  /** Recipe origin height: 'ground' places it on the ground under the event. */
  readonly at: 'event' | 'ground';
  readonly scar: ScarPlan | null;
  /** Blast radius for the fire-light pool (0 = no light). */
  readonly light: number;
  /** Camera shake (0 = none). */
  readonly shake: number;
  /** Smoke mass fed to the battlefield haze. */
  readonly haze: number;
  /** Heat added to a settlement nearby (town fires), as blast radius (0 = none). */
  readonly townHeat: number;
  /** Probability of a patch of burning ground, and of a smouldering crater. */
  readonly groundFire: number;
  readonly smoulder: number;
}

/** Scar radius per unit scale and its floor; impacts below `scarMinScale` leave none. */
const SCAR = { perScale: 7, base: 1, minScale: 0.3 } as const;

/** Lifts (m above the ground) that separate ground bursts, roof hits and air bursts. */
const LIFT = { collapse: 2, roof: 2.5, air: 3, sky: 30 } as const;

/** A burst this wide (m, weapons.csv blast_radius_m) is a missile's: the ballistic one has 65, a tactical one 36, a battleship's shell 35. */
export const MISSILE_FROM_M = 36;

/** Route one explosion event. `lift` = event height above the ground under it. */
export function planExplosion(radius: number, kind: BlastKind, surface: Surface, lift: number): ImpactPlan {
  const r = Math.max(1.5, Number.isFinite(radius) ? radius : 0);
  const scale = ordnanceScale(r, kind);
  const shake = r >= 10 ? Math.min(0.8, r / 25) : 0;
  const base = { scale, light: r, shake, haze: 0, townHeat: 0, groundFire: 0, smoulder: 0 };
  if (surface === 'water') {
    return { ...base, recipe: 'impact.water', at: 'ground', scar: null, haze: 0 };
  }
  if (r >= MISSILE_FROM_M) {
    return { ...base, recipe: 'impact.missile', scale: Math.max(0.55, Math.min(1.5, r / 65)), at: 'ground', scar: { radius: r * 0.45, soot: 1, earth: 1 }, shake: 1.6, townHeat: r * 1.5, haze: 6, groundFire: 1, smoulder: 1 };
  }
  if (kind === 'he' && lift > LIFT.collapse && lift < LIFT.sky) {
    // The sim's building-collapse event (kind 'he' at the building's centre; higher up it is an aircraft shot down).
    return {
      ...base, recipe: 'collapse', scale: Math.max(0.6, r / 12), at: 'event', scar: { radius: r * 0.55, soot: 0.5, earth: 0.7 },
      shake: Math.min(0.6, r / 25), townHeat: r * 1.5, haze: 1.5,
    };
  }
  if (surface === 'building' && lift >= LIFT.roof) {
    return { ...base, recipe: 'impact.building', at: 'event', scar: null, townHeat: r, haze: scale * 0.6 };
  }
  if (surface === 'vehicle' && kind === 'ap') {
    return { ...base, recipe: 'impact.armour', scale: 1, at: 'event', scar: null, light: r * 0.6 };
  }
  if (lift >= LIFT.air) {
    return { ...base, recipe: 'impact.air', at: 'event', scar: null, haze: scale * 0.5 };
  }
  const scar = scale >= SCAR.minScale ? { radius: SCAR.base + SCAR.perScale * scale, soot: kind === 'ap' ? 0.6 : 0.85, earth: 0.9 } : null;
  const fire = kind === 'shell' ? (scale >= 0.9 ? 0.06 : 0.03) : kind === 'he' ? 0.2 : 0.02;
  const smoulder = kind === 'shell' ? 0.45 : kind === 'he' ? 0.4 : 0.1;
  return { ...base, recipe: 'impact.ground', at: 'ground', scar, haze: scale, townHeat: r, groundFire: fire, smoulder };
}

export interface MuzzlePlan {
  readonly recipe: string;
  /** Barrel elevation (rad) of the blast's axis. */
  readonly elevation: number;
  /** Dust kicked off the ground below (big guns close to the ground). */
  readonly dust: boolean;
  readonly light: boolean;
  /** Drawn so much larger than its recipe (none: as it is). */
  readonly scale?: number;
}

/** The blast at the muzzle of a railway gun, over a howitzer's. */
const RAIL_BLAST: Readonly<Record<string, number>> = { rail_light: 1.7, rail_heavy: 2.4, rail_super: 4 };

const MG_WEAPONS = new Set(['mg', 'coax_mg', 'pillbox_mg']);

/** Route a muzzle event by weapon id. */
export function planMuzzle(weapon: string, big: boolean): MuzzlePlan {
  if (weapon === 'mortar_shell') return { recipe: 'muzzle.mortar', elevation: 1.1, dust: true, light: true };
  if (weapon === 'howitzer_shell') return { recipe: 'muzzle.howitzer', elevation: 0.45, dust: true, light: true };
  if (RAIL_BLAST[weapon]) return { recipe: 'muzzle.howitzer', elevation: 0.7, dust: true, light: true, scale: RAIL_BLAST[weapon] };
  if (weapon === 'salvo_rocket') return { recipe: 'muzzle.salvo', elevation: 0.5, dust: true, light: true };
  if (missileRound(weapon)) return { recipe: 'muzzle.missile', elevation: Math.PI / 2, dust: true, light: true };
  if (weapon === 'rocket_launcher') return { recipe: 'muzzle.gun', elevation: 0.02, dust: true, light: true }; // (its back-blast)
  if (big) return { recipe: weapon === 'at_cannon' ? 'muzzle.gun' : 'muzzle.tank', elevation: 0.02, dust: true, light: true };
  return { recipe: MG_WEAPONS.has(weapon) || weapon === 'aa_cannon' ? 'muzzle.mg' : 'muzzle.rifle', elevation: 0, dust: false, light: false };
}

export interface TracerLook {
  /** m/s along the line, streak length per m/s (s), width (m), alpha, colour key. */
  readonly speed: number;
  readonly stretch: number;
  readonly width: number;
  readonly alpha: number;
  readonly color: 'mg' | 'rifle';
}

/** A shot that ends so far above the ground was fired at an aircraft (6.1). */
export const SKY_M = 15;

/** Machine guns fire visible tracer bolts; rifles leave a faint, quick line. */
export function tracerLook(weapon: string): TracerLook {
  // (40 mm: a slow, fat, bright ball of light)
  if (weapon === 'aa_flak' || weapon === 'aa_cannon') return { speed: 330, stretch: 0.05, width: 0.42, alpha: 1, color: 'mg' };
  return MG_WEAPONS.has(weapon)
    ? { speed: 520, stretch: 0.05, width: 0.24, alpha: 1, color: 'mg' }
    : { speed: 700, stretch: 0.03, width: 0.07, alpha: 0.35, color: 'rifle' };
}
