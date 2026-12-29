/**
 * Battle sound categories (data): which bank sound each category plays at each zoom band,
 * its spacing, concurrency cap, level, priority and contribution to battle intensity.
 * BattleListener queues every shot per category and starts the best ones (in view first) no
 * closer together than the spacing, so 1,300 units firing never overrun the voice budget.
 */
import type { SoundId } from './sounds';
import { PRIO } from './voices';

export const C = {
  Rifle: 0, MgFast: 1, MgSlow: 2, CannonL: 3, CannonM: 4, CannonH: 5, At: 6, Mortar: 7, How: 8,
  ExpMortar: 9, ExpS: 10, ExpM: 11, ExpH: 12, Armour: 13, Rico: 14, BrewUp: 15, Whistle: 16,
  Arrival: 17, Collapse: 18, BldHit: 19, Bridge: 20, BulletHit: 21, Salvo: 22, Rail: 23, Count: 24,
} as const;

export interface CatDef {
  readonly name: string;
  /** Sound per zoom band (null = not voiced at that band). */
  readonly close: SoundId | null;
  readonly mid: SoundId | null;
  readonly far: SoundId | null;
  /** Shortest gap range (s) between voices of this category. */
  readonly cd: readonly [number, number];
  /** Concurrent voices; past `body` seconds a voice is only tail and may be replaced. */
  readonly max: number;
  readonly body: number;
  readonly base: number;
  /** Priority in view; the same shot outside the view plays at PRIO.distant. */
  readonly prio: number;
  /** Battle-intensity contribution per event at full level. */
  readonly energy: number;
  /** Fighting outside the view feeds the distant beds: small arms or artillery. */
  readonly bed: 'small' | 'heavy' | null;
  /**
   * Source power relative to a rifle: louder sources carry farther beyond the view edge
   * (shots.ts), so a howitzer still booms on the horizon.
   */
  readonly power: number;
  /** Playback rate of the takes (below 1: the recorded plate was smaller than a tank's). */
  readonly pitch?: number;
}

const near = PRIO.near;
const own = PRIO.own;

export const CATS: readonly CatDef[] = [
  { name: 'rifle', close: 'rifleCrack', mid: 'rifleCrack', far: 'rifleCrack', cd: [0.04, 0.09], max: 10, base: 0.62, prio: near, energy: 0.004, bed: 'small', power: 1, body: 0.4 },
  { name: 'mgFast', close: 'mgFast', mid: 'mgFast', far: 'mgFast', cd: [0.12, 0.25], max: 5, base: 0.54, prio: near, energy: 0.006, bed: 'small', power: 1.2, body: 0.8 },
  { name: 'mgSlow', close: 'mgSlow', mid: 'mgSlow', far: 'mgSlow', cd: [0.15, 0.3], max: 5, base: 0.66, prio: near, energy: 0.006, bed: 'small', power: 1.3, body: 1.2 },
  { name: 'cannonL', close: 'cannonL', mid: 'cannonL', far: 'cannonL', cd: [0.1, 0.2], max: 4, base: 0.85, prio: own, energy: 0.04, bed: 'heavy', power: 2, body: 1 },
  { name: 'cannonM', close: 'cannonM', mid: 'cannonM', far: 'cannonM', cd: [0.1, 0.2], max: 4, base: 0.95, prio: own, energy: 0.05, bed: 'heavy', power: 2.5, body: 1.2 },
  { name: 'cannonH', close: 'cannonH', mid: 'cannonH', far: 'cannonH', cd: [0.12, 0.25], max: 3, base: 1.05, prio: own, energy: 0.06, bed: 'heavy', power: 3, body: 1.4 },
  { name: 'at', close: 'atGun', mid: 'atGun', far: 'atGun', cd: [0.1, 0.2], max: 4, base: 0.95, prio: own, energy: 0.04, bed: 'heavy', power: 2.5, body: 1.2 },
  { name: 'mortar', close: 'mortarTube', mid: 'mortarTube', far: 'mortarTube', cd: [0.12, 0.25], max: 4, base: 0.8, prio: own, energy: 0.02, bed: 'small', power: 2, body: 0.5 },
  { name: 'howitzer', close: 'howReport', mid: 'howReport', far: 'howFar', cd: [0.15, 0.3], max: 4, base: 1.15, prio: own, energy: 0.06, bed: 'heavy', power: 4, body: 1 },
  { name: 'expMortar', close: 'expMortar', mid: 'expMortar', far: 'expMortar', cd: [0.08, 0.16], max: 5, base: 1, prio: own, energy: 0.05, bed: 'heavy', power: 2.5, body: 0.6 },
  { name: 'expSmall', close: 'expSmall', mid: 'expSmall', far: 'expSmall', cd: [0.1, 0.2], max: 4, base: 0.6, prio: near, energy: 0.04, bed: 'heavy', power: 1.5, body: 0.8 },
  { name: 'expMedium', close: 'expMedium', mid: 'expMedium', far: 'expMedium', cd: [0.12, 0.25], max: 4, base: 1, prio: own, energy: 0.09, bed: 'heavy', power: 3, body: 1.4 },
  { name: 'expHeavy', close: 'expHeavy', mid: 'expHeavy', far: 'expHeavy', cd: [0.12, 0.25], max: 4, base: 1.25, prio: own, energy: 0.12, bed: 'heavy', power: 4, body: 1.8 },
  { name: 'armourHit', close: 'armourHit', mid: 'armourHit', far: null, cd: [0.1, 0.25], max: 3, base: 0.5, prio: own, energy: 0.03, bed: null, power: 1.2, body: 0.4, pitch: 0.75 },
  { name: 'ricochet', close: 'ricochet', mid: 'ricochet', far: null, cd: [0.4, 0.9], max: 2, base: 0.3, prio: near, energy: 0, bed: null, power: 0.8, body: 0.8 },
  { name: 'brewUp', close: 'brewUp', mid: 'brewUp', far: 'brewUp', cd: [0.25, 0.5], max: 2, base: 1, prio: own, energy: 0.15, bed: 'heavy', power: 3, body: 2 },
  { name: 'whistle', close: 'mortarWhistle', mid: 'mortarWhistle', far: null, cd: [0.7, 1.3], max: 2, base: 0.3, prio: own, energy: 0, bed: null, power: 1, body: 1.5 },
  { name: 'arrival', close: 'shellArrival', mid: 'shellArrival', far: null, cd: [0.6, 1.1], max: 2, base: 0.42, prio: own, energy: 0, bed: null, power: 1.5, body: 1.5 },
  { name: 'collapse', close: 'collapse', mid: 'collapse', far: 'collapse', cd: [0.3, 0.6], max: 2, base: 0.75, prio: near, energy: 0.08, bed: 'heavy', power: 3, body: 4 },
  { name: 'buildingHit', close: 'buildingHit', mid: 'buildingHit', far: 'buildingHit', cd: [0.2, 0.4], max: 3, base: 0.9, prio: own, energy: 0.06, bed: 'heavy', power: 2.5, body: 1.5 },
  { name: 'bridge', close: 'bridgeBlow', mid: 'bridgeBlow', far: 'bridgeBlow', cd: [1, 1.5], max: 1, base: 1.1, prio: own, energy: 0.2, bed: 'heavy', power: 5, body: 3 },
  { name: 'bulletHit', close: 'bulletHit', mid: 'bulletHit', far: null, cd: [0.15, 0.4], max: 3, base: 0.26, prio: near, energy: 0, bed: null, power: 0.7, body: 0.4 },
  // (a volley is a chain of overlapping howls, not a voice for every rocket)
  { name: 'salvo', close: 'salvoLaunch', mid: 'salvoLaunch', far: 'salvoLaunch', cd: [0.38, 0.62], max: 5, base: 1, prio: own, energy: 0.05, bed: 'heavy', power: 4, body: 1.5 },
  // A railway gun: the howitzer's report, far lower and heard over half the map.
  { name: 'railGun', close: 'howReport', mid: 'howReport', far: 'howFar', cd: [0.3, 0.6], max: 3, base: 1.4, prio: own, energy: 0.14, bed: 'heavy', power: 8, body: 1.6, pitch: 0.62 },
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
    case 'aa_cannon': return C.CannonL;
    case 'rocket_launcher': return C.Mortar; // a tube's thump, not a gun's crack
    case 'mortar_shell': return C.Mortar;
    case 'howitzer_shell':
    case 'battleship_gun':
    case 'coastal_gun': case 'home_gun': return C.How;
    case 'destroyer_gun': return C.CannonH;
    case 'rail_light': case 'rail_heavy': case 'rail_super': return C.Rail;
    case 'missile': case 'tactical_missile':
    case 'salvo_rocket': return C.Salvo;
    default:
      if (weapon.includes('rifle') || weapon.includes('pistol')) return C.Rifle;
      if (weapon.endsWith('_mg')) return C.MgFast;
      if (weapon.includes('cannon')) return C.CannonM;
      return big ? C.CannonM : C.Rifle;
  }
}

/** Category of a shell burst by blast radius (mortar 12 m, howitzer 18 m in the data). */
export function shellCategory(radius: number): number {
  if (radius >= 36) return C.Bridge; // (a missile: the longest and heaviest blast there is)
  return radius >= 15 ? C.ExpH : radius >= 10 ? C.ExpMortar : radius >= 6 ? C.ExpM : C.ExpS;
}

/** Category of an 'he' event (destruction): buildings and works collapse, mines and kits burst. */
export function heCategory(radius: number, weapon?: string): number {
  if (weapon === 'plane_hit') return C.ExpM;
  if (weapon === 'plane_crash') return C.BrewUp;
  return radius >= 6 ? C.Collapse : radius >= 4 ? C.ExpM : C.ExpS;
}
