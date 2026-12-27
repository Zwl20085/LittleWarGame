import type { PoseInput } from './animClips';

/**
 * Who wears which kit, and what a crew-served gun's crew is doing (5.0 Phase 4 stage 4). The
 * soldier asset carries every kit on one mesh with a variant bit per vertex; these pick the bits
 * for a squad member or a gun-crew number. An older asset without a role kit falls back to the
 * rifleman.
 */

export type SquadRole = 'rifle' | 'engineer' | 'recon';
type Variants = Readonly<Record<string, number>>;

/** The man who carries the squad's rocket launcher (6.0 stage E, Unit.launcher). */
export const LAUNCHER_MAN = 2;

/** Squad member k: 0 the leader, 1 the light-MG gunner (if the squad has one), the rest by role; `launcher`: the squad has a rocket launcher. */
export function kitVariant(v: Variants, k: number, role: SquadRole, hasGunner: boolean, launcher = false): number {
  const rifle = v.rifle ?? 1;
  if (k === 0) return v.leader ?? rifle;
  if (k === 1 && hasGunner) return v.gunner ?? rifle;
  if (launcher && k === LAUNCHER_MAN) return v.launcher ?? v[role] ?? rifle;
  return v[role] ?? rifle;
}

/** Gun-crew number k: number 2 (k = 1) carries the rounds, the rest serve the gun. */
export function crewVariant(v: Variants, k: number): number {
  const crew = v.crew ?? v.rifle ?? 1;
  return k === 1 ? v.loader ?? crew : crew;
}

/** Sim setup state of a crew gun. */
export type SetupState = 'packed' | 'setting' | 'set' | 'packing';

/** How far a gun is set up (trails open, crew at their posts): 0 packed .. 1 set. */
export function setupAmount(state: SetupState, timer: number, setupS: number, packS: number): number {
  switch (state) {
    case 'packed': return 0;
    case 'set': return 1;
    case 'setting': return setupS > 0 ? Math.min(1, Math.max(0, 1 - timer / setupS)) : 1;
    case 'packing': return packS > 0 ? Math.min(1, Math.max(0, timer / packS)) : 0;
  }
}

/** Elevation (rad) the packed barrel drops by, per gun: a howitzer travels with its tube level. */
const PACKED_DROP: Readonly<Record<string, number>> = { howitzer: 0.7, salvo_launcher: 0.45 };
/** Elevation above the modelled one at rest (a little up reads as "laid"). */
const LAID = 0.03;

/** Gun elevation above the modelled one for a setup amount. */
export function gunElevation(type: string, setup: number): number {
  return LAID - (PACKED_DROP[type] ?? 0) * (1 - setup);
}

/** The cradle of the missile truck follows `goal` (0 lying .. 1 upright): up with the setting up, down again slowly after the launch. */
export const raiseTo = (now: number, goal: number, dt: number): number => (goal > now ? Math.min(goal, now + dt * 0.3) : Math.max(goal, now - dt * 0.12));
/** Its elevation (rad): it starts and stops softly. */
export const missileElev = (raise: number): number => (Math.PI / 2) * raise * raise * (3 - 2 * raise);

/**
 * Upgrade parts shown on an authored tank (bits of the asset's per-vertex `_upg`, see
 * assets-src/units/vehiclekit.py UPG): armour 1-3 adds the front skirts, the rear skirts, the
 * turret plates; gun 1-3 adds one barrel sleeve per level and the muzzle brake at the last.
 */
export function upgradeMask(armour: number, gun: number): number {
  let m = 0;
  if (armour >= 1) m |= 1;
  if (armour >= 2) m |= 2;
  if (armour >= 3) m |= 4;
  if (gun >= 1) m |= 8;
  if (gun >= 2) m |= 16;
  if (gun >= 3) m |= 32;
  if (gun >= 1) m |= gun === 1 ? 64 : gun === 2 ? 128 : 256;
  return m;
}

/** The crew go to their posts once the gun is this far set up. */
const AT_POSTS = 0.6;
/** After a shot the loader works while the gun's recoil is above this. */
const LOADING = 0.05;

/**
 * What crew number k does: on the move they walk (the layout gives them speed); at a set-up gun
 * the crew serve it and the loader fetches the next round after every shot; at a packed gun
 * they stand by.
 */
export function crewPosture(k: number, setup: number, moving: boolean, recoil: number): PoseInput['posture'] {
  if (moving || setup < AT_POSTS) return 'stand';
  if (k === 1 && recoil > LOADING) return 'load';
  return 'serve';
}
