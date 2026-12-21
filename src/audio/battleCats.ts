/**
 * Battle sound categories (data): which bank sound each category plays at each zoom band,
 * its cooldown, concurrency cap, level, priority and contribution to battle intensity.
 * BattleListener aggregates every frame's events per category and voices at most one per
 * cooldown, so 1,300 units firing never turn into white noise or overrun the voice budget.
 */
import type { SoundId } from './recipes';
import { PRIO } from './voices';

export const C = {
  Rifle: 0, MgFast: 1, MgSlow: 2, CannonL: 3, CannonM: 4, CannonH: 5, At: 6, Mortar: 7, How: 8,
  ExpMortar: 9, ExpS: 10, ExpM: 11, ExpH: 12, Armour: 13, Rico: 14, BrewUp: 15, Whistle: 16,
  Arrival: 17, Collapse: 18, BldHit: 19, Bridge: 20, Count: 21,
} as const;

export interface CatDef {
  readonly name: string;
  /** Sound per zoom band (null = not voiced at that band; small arms then feed the bed). */
  readonly close: SoundId | null;
  readonly mid: SoundId | null;
  readonly far: SoundId | null;
  /** Cooldown range (s) between voices of this category. */
  readonly cd: readonly [number, number];
  readonly max: number;
  readonly base: number;
  readonly prio: number;
  /** Battle-intensity contribution per event at full level. */
  readonly energy: number;
  /** Small arms: feeds the distant small-arms bed; heavy: feeds the artillery bed. */
  readonly bed: 'small' | 'heavy' | null;
  /**
   * Source power relative to a rifle: louder sources carry farther (heard level is
   * min(1, distance level × power)), so a howitzer still booms on the horizon.
   */
  readonly power: number;
}

const near = PRIO.near;
const own = PRIO.own;

export const CATS: readonly CatDef[] = [
  { name: 'rifle', close: 'rifleCrack', mid: 'rifleVolley', far: null, cd: [0.07, 0.16], max: 5, base: 0.42, prio: near, energy: 0.004, bed: 'small' , power: 1 },
  { name: 'mgFast', close: 'mgFast', mid: 'mgFast', far: null, cd: [0.35, 0.6], max: 3, base: 0.36, prio: near, energy: 0.006, bed: 'small' , power: 1.2 },
  { name: 'mgSlow', close: 'mgSlow', mid: 'mgSlow', far: null, cd: [0.45, 0.8], max: 3, base: 0.4, prio: near, energy: 0.006, bed: 'small' , power: 1.3 },
  { name: 'cannonL', close: 'cannonL', mid: 'cannonL', far: 'cannonL', cd: [0.18, 0.35], max: 3, base: 0.55, prio: near, energy: 0.04, bed: 'heavy' , power: 2 },
  { name: 'cannonM', close: 'cannonM', mid: 'cannonM', far: 'cannonM', cd: [0.2, 0.4], max: 3, base: 0.62, prio: near, energy: 0.05, bed: 'heavy' , power: 2.5 },
  { name: 'cannonH', close: 'cannonH', mid: 'cannonH', far: 'cannonH', cd: [0.25, 0.45], max: 3, base: 0.7, prio: near, energy: 0.06, bed: 'heavy' , power: 3 },
  { name: 'at', close: 'atGun', mid: 'atGun', far: 'atGun', cd: [0.2, 0.4], max: 3, base: 0.6, prio: near, energy: 0.04, bed: 'heavy' , power: 2.5 },
  { name: 'mortar', close: 'mortarTube', mid: 'mortarTube', far: null, cd: [0.25, 0.45], max: 2, base: 0.4, prio: near, energy: 0.02, bed: 'small' , power: 1.5 },
  { name: 'howitzer', close: 'howReport', mid: 'howReport', far: 'howFar', cd: [0.3, 0.6], max: 2, base: 0.75, prio: near, energy: 0.06, bed: 'heavy' , power: 4 },
  { name: 'expMortar', close: 'expMortar', mid: 'expMortar', far: 'expMortar', cd: [0.12, 0.25], max: 3, base: 0.6, prio: near, energy: 0.05, bed: 'heavy' , power: 2.5 },
  { name: 'expSmall', close: 'expSmall', mid: 'expSmall', far: null, cd: [0.12, 0.25], max: 4, base: 0.45, prio: near, energy: 0.04, bed: 'heavy' , power: 1.5 },
  { name: 'expMedium', close: 'expMedium', mid: 'expMedium', far: 'expMedium', cd: [0.2, 0.35], max: 3, base: 0.7, prio: near, energy: 0.09, bed: 'heavy' , power: 3 },
  { name: 'expHeavy', close: 'expHeavy', mid: 'expHeavy', far: 'expHeavy', cd: [0.25, 0.45], max: 3, base: 0.85, prio: near, energy: 0.12, bed: 'heavy' , power: 4 },
  { name: 'armourHit', close: 'armourHit', mid: 'armourHit', far: null, cd: [0.15, 0.35], max: 2, base: 0.42, prio: near, energy: 0.03, bed: null , power: 1.2 },
  { name: 'ricochet', close: 'ricochet', mid: null, far: null, cd: [0.9, 1.8], max: 1, base: 0.14, prio: near, energy: 0, bed: null , power: 0.8 },
  { name: 'brewUp', close: 'brewUp', mid: 'brewUp', far: 'brewUp', cd: [0.25, 0.5], max: 2, base: 0.8, prio: own, energy: 0.15, bed: 'heavy' , power: 3 },
  { name: 'whistle', close: 'mortarWhistle', mid: 'mortarWhistle', far: null, cd: [0.7, 1.3], max: 2, base: 0.3, prio: own, energy: 0, bed: null , power: 1 },
  { name: 'arrival', close: 'shellArrival', mid: 'shellArrival', far: null, cd: [0.6, 1.1], max: 2, base: 0.42, prio: own, energy: 0, bed: null , power: 1.5 },
  { name: 'collapse', close: 'collapse', mid: 'collapse', far: 'collapse', cd: [0.3, 0.6], max: 2, base: 0.7, prio: near, energy: 0.08, bed: 'heavy' , power: 3 },
  { name: 'buildingHit', close: 'buildingHit', mid: 'buildingHit', far: null, cd: [0.2, 0.4], max: 2, base: 0.55, prio: near, energy: 0.06, bed: 'heavy' , power: 2 },
  { name: 'bridge', close: 'bridgeBlow', mid: 'bridgeBlow', far: 'bridgeBlow', cd: [1, 1.5], max: 1, base: 0.95, prio: own, energy: 0.2, bed: 'heavy' , power: 5 },
];

/** Category of a firing weapon (weapon ids from docs/data/weapons.csv). */
export function weaponCategory(weapon: string, big: boolean): number {
  switch (weapon) {
    case 'mg': return C.MgSlow;
    case 'pillbox_mg':
    case 'coax_mg': return C.MgFast;
    case 'light_cannon': return C.CannonL;
    case 'medium_cannon': return C.CannonM;
    case 'heavy_cannon': return C.CannonH;
    case 'at_cannon': return C.At;
    case 'mortar_shell': return C.Mortar;
    case 'howitzer_shell': return C.How;
    default:
      if (weapon.includes('rifle') || weapon.includes('pistol')) return C.Rifle;
      if (weapon.endsWith('_mg')) return C.MgFast;
      if (weapon.includes('cannon')) return C.CannonM;
      return big ? C.CannonM : C.Rifle;
  }
}

/** Category of a shell burst by blast radius (mortar 12 m, howitzer 18 m in the data). */
export function shellCategory(radius: number): number {
  return radius >= 15 ? C.ExpH : radius >= 10 ? C.ExpMortar : radius >= 6 ? C.ExpM : C.ExpS;
}

/** Category of an 'he' event (destruction): buildings and works collapse, mines and kits burst. */
export function heCategory(radius: number): number {
  return radius >= 6 ? C.Collapse : radius >= 4 ? C.ExpM : C.ExpS;
}
