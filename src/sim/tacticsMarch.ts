import { contactDistance } from './frontai';
import { MARCH } from './formationTable';
import { setMovePosture, type MovePosture } from './march';
import { TACTICS_AB } from './tacticsTable';
import type { World } from './world';
import type { Sense } from './tacticsSense';
import type { Unit } from './types';

/**
 * 5.1 item 6, march vs deployed: TACTICS decides, MOVEMENT executes (src/sim/march.ts,
 * .probe/5.1/movement/INTERFACE.md). In contact, or with a known armed enemy within the sense
 * radius, the unit is deployed (direct, cross-country routes); otherwise the posture is left to
 * MOVEMENT's automatic rule (march on roads unless a known hostile is within its contact radius).
 */
export function desiredPosture(sn: Sense): MovePosture | undefined {
  return sn.contact || sn.nearest !== null ? 'deployed' : undefined;
}

/** Set the unit's move posture from the sensed contact (only when it changes). */
export function applyPosture(u: Unit, sn: Sense): void {
  const p = desiredPosture(sn);
  if (u.movePosture !== p) setMovePosture(u, p);
}

/**
 * Administrative moves (rally, retreat to the recovery zone, regroup): march on roads when the
 * faction's enemy-distance grid puts enemy ground beyond MOVEMENT's contact radius; otherwise automatic.
 */
export function marchIfSafe(world: World, u: Unit): void {
  if (!TACTICS_AB.on) return;
  const safe = !!world.frontInfo[u.owner] && contactDistance(world, u.owner, u.pos) > MARCH.contactRadiusM;
  const p: MovePosture | undefined = safe ? 'march' : undefined;
  if (u.movePosture !== p) setMovePosture(u, p);
}
