import { goalLost } from '../behaviorUtil';
import { onErrand } from '../engineerDuty';
import { engineerDuty } from '../engineerJobs';
import { housedIn, occupyHouse } from '../shelter';
import { atDoor, claimBuilding } from '../structures';
import type { Unit } from '../types';
import { dist, type V2 } from '../vec';
import { asked } from './ask';
import type { UnitPurpose } from './contracts';
import { inArea } from './groupExec';
import { PLACE } from './proposePlace';
import type { Ctx, Proposer, Want } from './unitContext';

/**
 * 6.0 WORK UNDER THE COMMAND STRUCTURE: the engineers' errands, manning pillboxes and houses (docs/ARCHITECTURE_6.md). Each does its job step by
 * step, so it is asked at every think (`live`), and it ends when there is nothing left to do.
 *
 * WHO is the group's decision, read from the UnitTask:
 *   an engineer has the job it was dealt (engineerJobs.ts) and keeps it over its group's orders;
 *   a unit that holds or denies ground mans a pillbox or bunker in its area;
 *   a squad with purpose `hold` that has reached its place takes a house beside it.
 * A squad that stands by, supports or takes ground does none of this.
 * Events only: a new place, a new task, a work finished or full. There is no clock here.
 */

/**
 * A step of a few metres from where the unit has just arrived: movement.moveTo takes a goal that close to the last one for
 * the same goal and stays, so the old goal is let go first (one think with `to` null).
 */
const step = (u: Unit, p: V2): V2 | null => (u.dest && !u.moving && dist(u.dest, p) > 1 && dist(u.pos, p) < 10 ? null : p);

/** Crossings and roads: errands of the HQ, they may lead out of the area. */
const engineer: Proposer = {
  by: 'work.engineer', kind: 'work', live: true,
  propose: ({ world, u }) => {
    if (!onErrand(u)) return null;
    const a = asked(u, () => engineerDuty(world, u));
    return a && { to: a.to, status: a.status, worth: 3, endsOn: ['broken'] };
  },
};

const MANS: ReadonlySet<UnitPurpose> = new Set(['hold', 'denyFoot', 'denyArmour']);
const holds = (c: Ctx): boolean => c.task?.purpose === 'hold' && c.u.def.kind === 'infantry' && c.u.def.arm !== 'engineer' && !c.u.fixed && !c.u.mounted && !c.housed;

/** Into a finished pillbox, bunker or strongpoint of its area (it enters by itself at the door: structures.updateStructureGarrison). */
const man: Proposer = {
  by: 'work.man', kind: 'work', live: true,
  propose: (c) => {
    const { world, u, act } = c;
    if (!c.task || !MANS.has(c.task.purpose) || u.def.kind === 'vehicle' || u.def.arm === 'engineer' || u.fixed || u.fortId !== null) return null;
    // (riding, it goes on to the building it claimed on foot; claimBuilding gives no new one to a squad on its trucks)
    const lost = (p: V2): boolean => act?.lost.some((q) => dist(p, q) < 1) ?? false;
    const fort = claimBuilding(world, u, (x) => inArea(x.pos, c.area) && !lost(x.pos));
    if (!fort) return null;
    if (goalLost(u, fort.pos, 1)) {
      act?.lost.push({ x: fort.pos.x, z: fort.pos.z });
      return null;
    }
    return { to: atDoor(world, u, fort) ? null : step(u, fort.pos), status: 'status.enteringStructure', worth: 2, endsOn: ['broken', 'taskChanged'] };
  },
};

/** A house beside the place it has reached: at the windows toward the enemy. */
const house: Proposer = {
  by: 'work.house', kind: 'work', live: true,
  propose: (c) => {
    const { world, u } = c;
    if (!holds(c) || !c.act?.settled || !c.inside) return null;
    const p = occupyHouse(world, u, c.facing, PLACE.leashM, (q) => inArea(q, c.area) && !goalLost(u, q, 1));
    return p && { to: housedIn(world, u) >= 0 ? null : step(u, p), status: housedIn(world, u) >= 0 ? 'status.garrisoned' : 'status.enteringStructure', worth: 1.5, endsOn: ['broken', 'taskChanged'] };
  },
};

/**
 * In this order, and the first that has something to do is the only one asked: each does its work in the asking (a claim
 * laid, a step built), so one that would lose must not be asked at all. unitAction.ts sees them as proposers of their own.
 */
const ORDER: readonly Proposer[] = [engineer, man, house];
const answers = new WeakMap<Ctx, { by: string; want: Want | null }>();
function firstOf(c: Ctx): { by: string; want: Want | null } {
  let a = answers.get(c);
  if (!a) {
    a = { by: '', want: null };
    for (const p of ORDER) {
      const want = p.propose(c);
      if (want) { a = { by: p.by, want }; break; }
    }
    answers.set(c, a);
  }
  return a;
}
export const WORK: readonly Proposer[] = ORDER.map((p) => ({ ...p, propose: (c) => { const a = firstOf(c); return a.by === p.by ? a.want : null; } }));
