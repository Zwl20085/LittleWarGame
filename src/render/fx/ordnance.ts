/**
 * What the simulation's effect events mean visually: which look of the templates an event gets and how large (by its weapon's
 * row in arsenal.ts; an event that names no weapon, such as a mine or a bridge, by its blast radius), what surface was hit, the
 * scorch it leaves and what it feeds (light, haze, fires). Pure; unit-tested.
 */
import { ARSENAL } from './arsenal';
import { blastRecipe, type BlastId } from './recipes/blast';
import { muzzleRecipe } from './recipes/guns';

export type Surface = 'ground' | 'water' | 'building' | 'vehicle';
export type BlastKind = 'ap' | 'shell' | 'he';

/** Without a weapon: a 'shell' is a howitzer's (scale 1), below 13 m a mortar bomb. */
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
  /** So many smaller bursts all over the circle, which go off with it. */
  readonly around: number;
}

/** Scar radius per unit scale and its floor; impacts below `scarMinScale` leave none. */
const SCAR = { perScale: 7, base: 1, minScale: 0.3 } as const;

/** Lifts (m above the ground) that separate ground bursts, roof hits and air bursts. */
const LIFT = { collapse: 2, roof: 2.5, air: 3, sky: 30 } as const;

/** A burst this wide (m, weapons.csv blast_radius_m) that names no weapon is a missile's. */
const MISSILE_FROM_M = 36;
/** From this scale on a burst swallows the house it falls on: it is drawn as on open ground. */
const OVER_HOUSES = 1.4;

/** The look and scale of a burst that names no weapon. */
function byRadius(r: number, kind: BlastKind): { look: BlastId; scale: number } {
  if (r >= MISSILE_FROM_M) return { look: 'missile', scale: Math.min(3.6, r / 27) };
  return { look: kind === 'ap' ? 'shot' : kind === 'he' ? 'charge' : r >= ORDNANCE.howitzerFrom ? 'shell' : 'mortar', scale: ordnanceScale(r, kind) };
}

/** Route one explosion event. `lift` = event height above the ground under it. */
export function planExplosion(radius: number, kind: BlastKind, surface: Surface, lift: number, weapon = ''): ImpactPlan {
  const r = Math.max(1.5, Number.isFinite(radius) ? radius : 0);
  const arm = ARSENAL[weapon]?.burst;
  const { look, scale } = arm ?? byRadius(r, kind);
  const shake = r >= MISSILE_FROM_M ? 1.6 : r >= 10 ? Math.min(0.8, r / 25) : 0;
  const base = { scale, light: r, shake, haze: 0, townHeat: 0, groundFire: 0, smoulder: 0, around: 0 };
  if (arm?.aloft) return { ...base, recipe: blastRecipe(look), at: 'event', scar: null, haze: scale * 0.5 };
  if (surface === 'water') return { ...base, recipe: blastRecipe(arm?.water ?? 'splash'), at: 'ground', scar: null };
  if (!arm && kind === 'he' && lift > LIFT.collapse && lift < LIFT.sky) {
    // The sim's building-collapse event (kind 'he' at the building's centre; higher up it is a missile that was met).
    return {
      ...base, recipe: 'collapse', scale: Math.max(0.6, r / 12), at: 'event', scar: { radius: r * 0.55, soot: 0.5, earth: 0.7 },
      shake: Math.min(0.6, r / 25), townHeat: r * 1.5, haze: 1.5,
    };
  }
  if (scale < OVER_HOUSES) {
    if (surface === 'building' && lift >= LIFT.roof) return { ...base, recipe: blastRecipe('building'), at: 'event', scar: null, townHeat: r, haze: scale * 0.6 };
    if (surface === 'vehicle' && kind === 'ap') return { ...base, recipe: blastRecipe('armour'), scale: 1, at: 'event', scar: null, light: r * 0.6 };
    if (lift >= LIFT.air) return { ...base, recipe: blastRecipe('air'), at: 'event', scar: null, haze: scale * 0.5 };
  }
  const wide = r >= MISSILE_FROM_M;
  const scar = scale >= SCAR.minScale ? { radius: Math.max(SCAR.base + SCAR.perScale * scale, wide ? r * 0.45 : 0), soot: wide ? 1 : kind === 'ap' ? 0.6 : 0.85, earth: wide ? 1 : 0.9 } : null;
  const fire = arm?.burns ?? (kind === 'shell' ? (scale >= 0.9 ? 0.06 : 0.03) : kind === 'he' ? 0.2 : 0.02);
  const smoulder = arm?.smoulders ?? (wide ? 1 : kind === 'shell' ? 0.45 : kind === 'he' ? 0.4 : 0.1);
  return { ...base, recipe: blastRecipe(look), at: 'ground', scar, haze: wide ? 6 : scale, townHeat: wide ? r * 1.5 : r, groundFire: fire, smoulder, around: arm?.around ?? 0 };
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

const MG_WEAPONS = new Set(['mg', 'coax_mg', 'pillbox_mg']);

/** Route a muzzle event by weapon id. */
export function planMuzzle(weapon: string, big: boolean): MuzzlePlan {
  const m = ARSENAL[weapon]?.muzzle ?? { look: big ? 'tank' : 'rifle' } as const;
  const heavy = m.look !== 'rifle' && m.look !== 'mg';
  return { recipe: muzzleRecipe(m.look), elevation: heavy ? m.up ?? 0.02 : 0, dust: heavy, light: heavy, ...(m.scale ? { scale: m.scale } : {}) };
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
