import { goalLost } from '../behaviorUtil';
import { repairDuty } from '../bridgeRepair';
import { engineerDuty, worksAt } from '../engineerJobs';
import { bayWorkSeconds, digMoraleMul, digSlotReachM } from '../fieldworks';
import { SECTORS } from '../sectorTable';
import { housedIn, occupyHouse } from '../shelter';
import { teamOffsets } from '../squadFrontage';
import { atDoor, claimBuilding, enemyNear, jobSent, jobStep, renewJob } from '../structures';
import { beginTeamBays, ownBay } from '../teamBays';
import { transportDuty } from '../transportjobs';
import { nearestTrenchSlot, trenchProtection } from '../trenchSlots';
import type { Fort, Unit } from '../types';
import { workMul } from '../upgradestats';
import { dist, type V2 } from '../vec';
import { asked } from './ask';
import type { UnitPurpose } from './contracts';
import { inArea } from './groupExec';
import { PLACE } from './proposePlace';
import type { Ctx, Proposer, Want } from './unitContext';

/**
 * 6.0 WORKS UNDER THE COMMAND STRUCTURE: building, manning, digging in (docs/ARCHITECTURE_6.md). Each does its job step by
 * step, so it is asked at every think (`live`), and it ends when there is nothing left to do.
 *
 * WHO is the group's decision, read from the UnitTask:
 *   an engineer that builds takes jobs in its area, one standing by takes any (engineerJobs.worksAt);
 *   a unit that holds or denies ground mans a pillbox or bunker in its area;
 *   a squad with purpose `hold` that has reached its place takes a house beside it, or digs in.
 * A squad that stands by, supports or takes ground does none of this. A finished trench bay is a place like others: proposePlace.ts.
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
    if (u.def.id !== 'engineer') return null;
    const a = asked(u, () => transportDuty(world, u) || repairDuty(world, u) || engineerDuty(world, u));
    return a && { to: a.to, status: a.status, worth: 3, endsOn: ['broken'] };
  },
};

/** The building step of the job engineerJobs.dispatch (or a works planner) gave it. */
const site: Proposer = {
  by: 'work.site', kind: 'work', live: true,
  propose: ({ world, u }) => {
    // (riding its trucks it is on its way to the job: silent then, it lost its goal, got off and began again)
    if (u.fixed) return null;
    const a = asked(u, () => jobStep(world, u, (fort) => worksAt(u, fort.pos, jobSent(u))));
    if (!a) return null;
    renewJob(world, u);
    return { to: a.to, status: a.status, worth: 1, endsOn: ['broken'], targetId: null };
  },
};

const MANS: ReadonlySet<UnitPurpose> = new Set(['hold', 'denyFoot', 'denyArmour']);
const holds = (c: Ctx): boolean => c.task?.purpose === 'hold' && c.u.def.kind === 'infantry' && c.u.def.id !== 'engineer' && !c.u.fixed && !c.u.mounted && !c.housed;

/** Into a finished pillbox, bunker or strongpoint of its area (it enters by itself at the door: structures.updateStructureGarrison). */
const man: Proposer = {
  by: 'work.man', kind: 'work', live: true,
  propose: (c) => {
    const { world, u, act } = c;
    if (!c.task || !MANS.has(c.task.purpose) || u.def.kind === 'vehicle' || u.def.id === 'engineer' || u.fixed || u.fortId !== null) return null;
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
    if (!holds(c) || !c.act?.settled || !c.inside || trenchProtection(u)) return null;
    const p = occupyHouse(world, u, c.facing, PLACE.leashM, (q) => inArea(q, c.area) && !goalLost(u, q, 1));
    return p && { to: housedIn(world, u) >= 0 ? null : step(u, p), status: housedIn(world, u) >= 0 ? 'status.garrisoned' : 'status.enteringStructure', worth: 1.5, endsOn: ['broken', 'taskChanged'] };
  },
};

/** The unfinished own bays within reach of `p` along the squad's line. */
function openBays(c: Ctx, p: V2): Fort[] {
  const r = digSlotReachM() + (c.u.frontageM ?? 0) / 2;
  return c.world.forts.filter((w) => w.kind === 'trench' && w.owner === c.u.owner && w.hp > 0 && w.progress < 1 && !w.upgrade && dist(w.pos, p) <= r);
}

/** It digs a bay (one for each fire team when it is deployed) where it stands, then steps into it. One go at a place: Act6.dugAt. */
const dig: Proposer = {
  by: 'work.dig', kind: 'work', live: true,
  propose: (c) => {
    const { world, u, act } = c;
    if (!holds(c) || !act?.settled || !c.inside || u.moraleState === 'pinned' || housedIn(world, u) >= 0) return null;
    const here = act.dugAt && dist(act.dugAt, u.pos) <= digSlotReachM() ? act.dugAt : null;
    if (!here) {
      if (trenchProtection(u) || enemyNear(world, u.owner, u.pos, SECTORS.digEnemyM)) return null;
      act.dugAt = { x: u.pos.x, z: u.pos.z };
      if (openBays(c, u.pos).length === 0 && !nearestTrenchSlot(world, u.pos.x, u.pos.z, u.owner, digSlotReachM())) {
        beginTeamBays(world, world.factions[u.owner], act.dugAt, c.facing, u.frontageM ? teamOffsets(u.frontageM) : [0]);
      }
    }
    const at = act.dugAt!;
    const open = openBays(c, at);
    if (open.length > 0) {
      if (enemyNear(world, u.owner, u.pos, SECTORS.digEnemyM)) return null;
      // (its teams share the work: the squad stays where it is)
      for (const w of open) w.progress = Math.min(1, w.progress + (THINK_S * workMul(u) * digMoraleMul(u)) / open.length / bayWorkSeconds(w));
      return { to: null, status: 'status.digging', worth: 1, endsOn: ['broken', 'taskChanged'], targetId: null };
    }
    if (trenchProtection(u) || ownBay(world, u.owner, u.pos, 1)) return null; // it stands in one
    const slot = nearestTrenchSlot(world, at.x, at.z, u.owner, digSlotReachM());
    return slot && inArea(slot.pos, c.area) && !goalLost(u, slot.pos, 1) && dist(slot.pos, u.pos) > 0.5
      ? { to: step(u, slot.pos), status: 'status.positioning', worth: 1, endsOn: ['broken', 'taskChanged'] } : null;
  },
};
/** Seconds of work in one think of a unit (as structures.buildStep and fieldworks.digBay count it). */
const THINK_S = 0.4;

/**
 * In this order, and the first that has something to do is the only one asked: each does its work in the asking (a bay
 * begun, a step built), so one that would lose must not be asked at all. unitAction.ts sees them as proposers of their own.
 */
const ORDER: readonly Proposer[] = [engineer, man, house, site, dig];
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
