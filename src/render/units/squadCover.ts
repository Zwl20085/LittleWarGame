import { buildingsNear } from '../../sim/buildings';
import type { CombatState, CoverKind } from '../../sim/squadTable';
import type { Terrain } from '../../sim/terrain';
import { vhash } from '../formations';
import type { PoseInput } from './animClips';

/**
 * 5.2 a squad in a fight (render only): the men lie along what covers them (Unit.coverKind, set by the sim),
 * irregularly, each with the posture its squad's combat state asks for, and they fire in turns.
 * Offsets are local to the cover: +x forward (toward the enemy), +z right; the front man is at x = 0.
 */
export interface CoverRow {
  /** Width of the line close in and at the mid zoom (m). */
  readonly closeM: number;
  readonly midM: number;
  /** How far men may lie behind the front man (m). */
  readonly depthM: number;
}
export const COVER_ROWS: Readonly<Record<CoverKind, CoverRow>> = {
  none: { closeM: 34, midM: 15, depthM: 5 },
  wood: { closeM: 32, midM: 15, depthM: 6 },
  crest: { closeM: 34, midM: 16, depthM: 1.6 },
  pit: { closeM: 20, midM: 14, depthM: 3 },
  wall: { closeM: 22, midM: 15, depthM: 1 },
  house: { closeM: 22, midM: 15, depthM: 1 },
  work: { closeM: 26, midM: 16, depthM: 0.6 },
  trench: { closeM: 26, midM: 16, depthM: 0.6 },
};
/** Least distance between two men close in and at the mid zoom (m; the ranks of squadTight.TIGHT.line stood 2.4 m apart). */
export const MAN_GAP = { close: 3.6, mid: 2.5 } as const;

/** States drawn from the cover object; the others keep the marching and resting layouts. */
export const FIGHTS: ReadonlySet<CombatState> = new Set<CombatState>(['fire', 'bound', 'assault', 'pinned']);

/**
 * Places of n men behind cover of `kind` into out[2k], out[2k+1] (forward, right). Along the cover at uneven steps, at
 * uneven depth; a man too near another moves back. `mid`: the mid-zoom layout. Pure, no allocation.
 */
export function coverSlots(kind: CoverKind, n: number, seed: number, mid: boolean, out: Float64Array): void {
  const row = COVER_ROWS[kind];
  const width = mid ? row.midM : row.closeM;
  const gap = mid ? MAN_GAP.mid : MAN_GAP.close;
  const step = n > 1 ? Math.min(width / (n - 1), gap * 2.2) : 0;
  for (let k = 0; k < n; k++) {
    const side = (k - (n - 1) / 2) * step + (vhash(seed, k, 61) - 0.5) * step * 0.7;
    let x = -vhash(seed, k, 62) * row.depthM;
    // At most one step back per man before him: each step puts him clear behind that man for good.
    for (let pass = 0; pass < k; pass++) {
      let moved = false;
      for (let j = 0; j < k; j++) {
        const dz = side - out[j * 2 + 1];
        if (Math.abs(dz) >= gap || Math.hypot(x - out[j * 2], dz) >= gap - 1e-9) continue;
        x = out[j * 2] - Math.sqrt(gap * gap - dz * dz);
        moved = true;
      }
      if (!moved) break;
    }
    out[k * 2] = x;
    out[k * 2 + 1] = side;
  }
}

/**
 * THE PLACE A SQUAD HAS TAKEN: where it lies, along what, and which way. It is taken when the squad halts in a fight and kept until it
 * leaves, so that the men get down once and stay down. (The line was laid anew with every change of target, of cover object and of
 * combat state: men in the open got up, ran a few metres and lay down again five times a minute.)
 */
export interface SquadLay { readonly x: number; readonly z: number; readonly kind: CoverKind; /** The way the line faces; each man turns to his enemy where he lies. */ readonly face: number; readonly frontageM: number; readonly n: number }
export const LAY = {
  /** The squad has left its place this far from it (m): nobody gets up for less. */
  leaveM: 6,
  /** Laid anew when the enemy is off the line's front by more than this (rad). */
  turn: Math.PI / 3,
} as const;
/** On the run: no place is kept in these states. */
const LEAVES: ReadonlySet<CombatState> = new Set<CombatState>(['withdraw', 'broken']);

/** The place a squad at (x, z) keeps or takes; null: none. `halted`: it stands; `face`: toward its enemy. */
export function takePlace(lay: SquadLay | null, state: CombatState, halted: boolean, x: number, z: number, kind: CoverKind, face: number, frontageM: number, n: number): SquadLay | null {
  // (a squad that deploys over its frontage lies down once more, along the whole of it)
  if (lay && !LEAVES.has(state) && (lay.frontageM > 0 || frontageM === 0) && Math.hypot(x - lay.x, z - lay.z) <= LAY.leaveM) {
    const off = Math.abs(Math.atan2(Math.sin(face - lay.face), Math.cos(face - lay.face)));
    if (off <= LAY.turn || !halted) return lay;
  }
  return halted && FIGHTS.has(state) ? { x, z, kind, face, frontageM, n } : null;
}

/** What a man who stands still does: posture from the squad's state and cover. k 0 leads, k 1 has the light machine gun. */
export function fightPosture(state: CombatState, kind: CoverKind, k: number, gunner: boolean): PoseInput['posture'] {
  if (state === 'pinned') return 'prone';
  if (state === 'assault') return 'kneel'; // throwing
  const high = kind === 'wall' || kind === 'house' || kind === 'work' || kind === 'trench';
  if (high) return 'kneel';
  if (k === 1 && gunner) return 'prone';
  return k === 0 && kind !== 'none' ? 'kneel' : 'prone';
}

/** Men of a firing squad shoot in turns this long (s), this share of them at a time. */
export const FIRE_TURN = { s: 0.8, share: 0.55 } as const;

/** Bit k: man k shoots now (0: nobody). `at`: the war's clock. Changes once per FIRE_TURN.s. */
export function firingMask(firing: boolean, n: number, seed: number, at: number): number {
  if (!firing) return 0;
  const turn = Math.floor(at / FIRE_TURN.s);
  let m = 0;
  for (let k = 0; k < Math.min(n, 30); k++) if (vhash(seed + turn * 131, k, 63) < FIRE_TURN.share) m |= 1 << k;
  // Somebody always shoots.
  return m !== 0 || n === 0 ? m : 1 << (turn % Math.min(n, 30));
}

const NEAR: number[] = [];
/** Direction (rad) the wall over (x, z) is faced from: into the house, square to its nearest side; `face` when there is none. */
export function wallFacing(t: Terrain, x: number, z: number, face: number): number {
  let best = face;
  let bd = 14;
  for (const i of buildingsNear(t, { x, z }, 14, NEAR)) {
    const b = t.buildings[i];
    const c = Math.cos(-b.rot);
    const s = Math.sin(-b.rot);
    const dx = x - b.x;
    const dz = z - b.z;
    // Local axes of the footprint (buildings.extentAlong): u along the width, v along the depth.
    const u = dx * c + dz * s;
    const v = -dx * s + dz * c;
    const ou = Math.abs(u) - b.w / 2;
    const ov = Math.abs(v) - b.d / 2;
    const d = Math.hypot(Math.max(0, ou), Math.max(0, ov));
    if (d >= bd) continue;
    bd = d;
    best = ou > ov ? Math.atan2(-s * Math.sign(u), -c * Math.sign(u)) : Math.atan2(-c * Math.sign(v), s * Math.sign(v));
  }
  return best;
}
