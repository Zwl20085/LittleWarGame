import { homeFor } from './behaviorUtil';
import { moveTo } from './movement';
import { fallBack } from './tacticsFallback';
import { applyPosture } from './tacticsMarch';
import { sense } from './tacticsSense';
import { TACTICS_AB } from './tacticsTable';
import { FIRE_HALT, HALT_FIRE_AB } from './fireHalt';
import { finishedBayAt } from './trenchManning';
import type { Front, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 (coordinator B): a squad in a finished trench bay under fire stays in it — the trench IS the
 * cover. Its use-of-ground reactions (disperse out of a beaten zone, go to ground, take cover, bound)
 * do not move it out; only falling back when losing badly (tacticsFallback), a tank closing to
 * `tankOverrunM` (the normal tank reaction, tacticsThreat.avoidTank) and, earlier in the behaviour,
 * rout, an ordered fall back / withdrawal or a recall home still do.
 */
export const BAY_HOLD = { tankOverrunM: 30 } as const;

/** The finished own bay a holding foot squad's slot lies on, or null (behavior.thinkAssault). */
export function bayToHold(world: World, u: Unit, s: Front): V2 | null {
  if (u.def.kind === 'vehicle') return null;
  const holding = s.mode === 'hold' || s.posture === 'hold' || s.posture === 'fortify';
  const slot = s.slots[u.id];
  return holding && slot ? finishedBayAt(world, u.owner, slot) : null;
}

/**
 * Keep `u` in (or send it to) `bay`. False = the bay does not hold it this think (a tank at point
 * blank: the regular tactics decide). True = it controlled the unit (in the bay, or falling back).
 */
export function holdBay(world: World, u: Unit, s: Front, bay: V2, engaged: boolean): boolean {
  if (TACTICS_AB.on) {
    const sn = sense(world, u);
    applyPosture(u, sn);
    if (fallBack(world, u, s, sn, sn.enemyValue > 0 ? sn.threat : s.targetPos, homeFor(world, u))) return true;
    if (sn.tank && sn.tankD <= BAY_HOLD.tankOverrunM) return false;
  }
  moveTo(world, u, bay);
  // Close to its bay a squad in a fight runs for it first; from farther off it halts to fire on the way (fireHalt.ts).
  const run = HALT_FIRE_AB.on && engaged && u.path.length > 0 && dist(u.pos, bay) <= FIRE_HALT.coverRunM;
  u.status = run ? 'status.toCover' : engaged ? 'status.engaging' : 'status.holding';
  return true;
}
