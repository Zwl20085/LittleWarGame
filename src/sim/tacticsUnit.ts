import { isTank } from './armour';
import { roundCasemate } from './beltTactics';
import { homeFor } from './behaviorUtil';
import { closesIn } from './duelStorm';
import { assaultBound, boundLine } from './frontref';
import { stop } from './movement';
import { useGround, type GroundCtx } from './tacticsCover';
import { fallBack } from './tacticsFallback';
import { disperse, goToGround } from './tacticsFire';
import { applyPosture } from './tacticsMarch';
import { sense, type Sense } from './tacticsSense';
import { avoidTank, faceThreat, movesUp, standoff } from './tacticsThreat';
import { TACTICS_AB } from './tacticsTable';
import type { Front, Unit } from './types';
import { standsFast } from './unitIntent';
import type { V2 } from './vec';
import type { World } from './world';

export { TACTICS_AB } from './tacticsTable';

const CTX: GroundCtx = { sense: null as unknown as Sense, threat: { x: 0, z: 0 }, slot: null, assault: false };

/** Where the fire comes from: the sensed threat centre, else the front's objective. */
const threatFor = (sn: Sense, s: Front): V2 => (sn.enemyValue > 0 ? sn.threat : s.targetPos);

/**
 * 5.1 unit tactics for riflemen and tanks (behavior.thinkAssault, after target selection), in
 * order: fall back when losing badly; tanks: halt at stand-off range, face the threat; foot:
 * disperse out of a beaten zone, go to ground under fire, keep out of a tank's open ground, use
 * the ground. Returns true when tactics controlled the unit this think.
 */
export function tacticalAssault(world: World, u: Unit, s: Front, t: Unit | null): boolean {
  if (!TACTICS_AB.on) return false;
  const sn = sense(world, u);
  applyPosture(u, sn);
  const threat = threatFor(sn, s);
  if (fallBack(world, u, s, sn, threat, homeFor(world, u))) return true;
  if (u.def.kind === 'vehicle') return tankTactics(world, u, s, sn, t);
  if (disperse(world, u, threat)) return true;
  if (goToGround(world, u, sn, threat)) return true;
  // 5.1 press: a storm with everybody in does not wait for the last tanks of the defence (duelStorm.closesIn).
  if (!closesIn(world, world.factions[u.owner], s) && avoidTank(world, u, sn, boundLine(s), assaultBound(s), s.slots[u.id] ?? null)) return true;
  CTX.sense = sn;
  CTX.threat = threat;
  CTX.slot = s.slots[u.id] ?? null;
  CTX.assault = s.posture === 'assault';
  return useGround(world, u, CTX);
}

function tankTactics(world: World, u: Unit, s: Front, sn: Sense, t: Unit | null): boolean {
  if (!isTank(u)) return false;
  if (roundCasemate(world, u)) return true; // 5.2: not into the embrasure of a gun casemate
  if (standoff(u, t)) {
    stop(u);
    faceThreat(u, t, sn);
    u.status = 'status.standoff';
    return true;
  }
  // Stage E: up into range of a tank that shows its side or is hurt; not off a line ordered held, nor by a mission that stands fast.
  if (!boundLine(s) && !standsFast(u, world.time) && movesUp(world, u, t, sn, s.slots[u.id] ?? null)) return true;
  faceThreat(u, t, sn);
  return false;
}
