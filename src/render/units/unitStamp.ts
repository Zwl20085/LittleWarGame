import type { Unit } from '../../sim/types';
import type { World } from '../../sim/world';
import { COMBAT_STATES, COVER_KINDS } from '../../sim/squadTable';
import { FIRE_TURN } from './squadCover';
import type { UnitView } from './unitView';
import { trenchToken } from '../trenchPose';

/**
 * Units stage 12: the per-unit change stamp. Everything a unit's drawing reads (drawSquad,
 * drawHardware, the contact blobs) goes into a fixed list of numbers; a unit whose stamp equals
 * the one it was last drawn with, and whose art is all in kept slots, is skipped whole that frame
 * (its kept soldiers, vehicles and blobs stay as they are; the clips keep running in the shader).
 * `?stamps=off` turns it off for the A/B.
 *
 * Unit fields: STAMP_UNIT_KEYS are stamped; CONSTANT_UNIT_KEYS never change for a unit. A test
 * records every Unit field drawSquad / drawHardware read and fails on any field in neither list.
 */

/** Unit fields that are stamped (directly or through a derived value). */
export const STAMP_UNIT_KEYS = [
  'pos', 'prev', 'heading', 'turret', 'hp', 'moving', 'speedNow', 'targetId', 'moraleState', 'lastFiredAt',
  'behavior', 'buildTargetId', 'setup', 'setupTimer', 'upg', 'mounted', 'ridingTankId', 'rail',
  'combat', 'coverKind', 'face', 'launcher', 'frontageM', 'frontDir',
] as const;
/** Unit fields that never change for a given unit (identity, type, look seed), or read only once when its view is created (y). */
export const CONSTANT_UNIT_KEYS = ['id', 'def', 'owner', 'vseed', 'fixed', 'y'] as const;

/** A squad that fired within this long (s) is drawn shooting (squadView FIRING_S). */
const FIRING_S = 2.5;
/** squadView: halted after HALT_AFTER, a fresh trail after TRAIL_RESTART (s). */
const HALT_AFTER = 0.4;
const TRAIL_RESTART = 1.5;

const MORALE: Readonly<Record<string, number>> = { normal: 0, suppressed: 1, pinned: 2 };
const SETUP: Readonly<Record<string, number>> = { packed: 0, setting: 1, set: 2, packing: 3 };

/** Frame-level inputs shared by every unit (camera, flags, clock base). */
export interface StampFrame {
  readonly showSoldiers: boolean;
  readonly showBlobs: boolean;
  readonly soldierShadows: boolean;
  readonly base: number;
}

/** Numbers per stamp (see stampUnit). */
export const STAMP_SIZE = 39;

/**
 * Write unit u's stamp into `out`. `level` is the unit's level of detail this frame (squad or
 * vehicle), so a camera move that keeps every level skips and one that crosses a boundary does not.
 */
export function stampUnit(v: UnitView, u: Unit, w: World, f: StampFrame, level: number, selected: boolean, out: Float64Array): void {
  const t = u.targetId !== null ? w.unitAlive(u.targetId) : null;
  out[0] = v.x; out[1] = v.z; out[2] = v.heading; out[3] = v.turretYaw; out[4] = v.turretRel;
  out[5] = v.visible ? 1 : 0; out[6] = v.onScreen ? 1 : 0; out[7] = u.hp; out[8] = u.moving ? 1 : 0;
  out[9] = u.speedNow; out[10] = v.spd;
  out[11] = v.still < HALT_AFTER ? 1 : 0; out[12] = v.still > TRAIL_RESTART ? 1 : 0;
  out[13] = u.targetId ?? -1; out[14] = t ? t.pos.x : 0; out[15] = t ? t.pos.z : 0;
  out[16] = MORALE[u.moraleState] ?? 9; out[17] = u.lastFiredAt > w.time - FIRING_S ? 1 + Math.floor(w.time / FIRE_TURN.s) : 0; // whose turn it is to shoot
  out[18] = (u.behavior === 'hold' ? 1 : 0) + (u.launcher ? 2 : 0); out[19] = u.buildTargetId ?? -1;
  out[20] = SETUP[u.setup] ?? 9; out[21] = u.setupTimer; out[22] = u.upg;
  out[23] = u.mounted ? 1 : 0; out[24] = u.ridingTankId ?? -1; out[25] = u.rail?.stage === 'aboard' || u.rail?.stage === 'craft' ? 1 : 0;
  out[26] = (f.showSoldiers ? 1 : 0) + (f.showBlobs ? 2 : 0) + (f.soldierShadows ? 4 : 0);
  out[27] = level; out[28] = f.base; out[29] = v.recoil; out[30] = selected ? 1 : 0;
  out[31] = v.y;
  // A squad still walking its men into their slots changes every frame (squadView sets settled).
  out[32] = v.settled ? 1 : 0;
  // 5.1: a halted squad is laid out in the bay under it (trenchView.ts): redrawn when a bay is
  // finished or lost, or a squad comes into or leaves a bay (one token per tick, trenchPose.ts).
  out[33] = !u.moving && v.spec.body === null && v.spec.turret === null ? trenchToken(w) : 0;
  // 5.2: combat state, cover object and facing (squadCover.ts).
  out[34] = u.combat ? COMBAT_STATES.indexOf(u.combat) : -1; out[35] = u.coverKind ? COVER_KINDS.indexOf(u.coverKind) : -1; out[36] = u.face ?? 0;
  // 6.0: deployed in fire teams along a line (squadFrontage.ts): its width, and the way it faces.
  out[37] = u.frontageM ?? 0; out[38] = u.frontageM ? u.frontDir ?? 0 : 0;
}

/** Same stamp (exact: any change, however small, redraws). */
export function sameStamp(a: Float64Array, b: Float64Array): boolean {
  for (let i = 0; i < STAMP_SIZE; i++) if (a[i] !== b[i]) return false;
  return true;
}
