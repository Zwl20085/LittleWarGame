import { placeFor } from '../behaviorUtil';
import { betterSpot } from '../crewHold';
import { candidates, coverWorth, usable } from '../squadPosition';
import { claimSpot } from '../tacticsCover';
import { fieldOfFire, tankHalt } from '../tacticsThreat';
import { dist, type V2 } from '../vec';
import { proposeGun } from './groupFires';
import { inArea } from './groupExec';
import { isCrew, isGun, isTank, middle, type Ctx, type Proposer } from './unitContext';
import { hostileMask } from '../spatial';

/**
 * Where in its area a unit stands: chosen once for a task, by cover, field of fire and nearness to the area's own line.
 * A unit that has been there and is inside its area is not called back to it: it stands where the fight left it.
 */
export const PLACE = {
  /** Points tried along the stretch and back from it (shares of the depth). */
  along: 5, back: [0, 0.35, 0.7] as readonly number[],
  /** Search round each of these points for cover that is there (m). */
  leashM: 30,
  wCover: 1, wField: 0.8, wBack: 0.4, wRun: 0.25, wOn: 0.5,
  fieldM: 250,
  /** Moving a gun after its salvos: at least this far. */
  apartM: 40,
} as const;

/** The best place in the area; `off`: not within apartM of this point. */
export function choosePlace(c: Ctx, off: V2 | null = null): V2 | null {
  const { world, u, area, facing } = c;
  const fx = Math.cos(facing);
  const fz = Math.sin(facing);
  const long = dist(area.a, area.b);
  const pts: { p: V2; worth: number }[] = [];
  const guns = isGun(u);
  for (let i = 0; i < PLACE.along; i++) for (const b of PLACE.back) {
    const t = PLACE.along > 1 ? i / (PLACE.along - 1) : 0.5;
    // (a place without a stretch: a row across the facing, back from its forward edge)
    const base = long >= 1 ? { x: area.a.x + (area.b.x - area.a.x) * t, z: area.a.z + (area.b.z - area.a.z) * t }
      : { x: area.a.x - fz * (t - 0.5) * area.depthM * 1.2 + fx * area.depthM * 0.4, z: area.a.z + fx * (t - 0.5) * area.depthM * 1.2 + fz * area.depthM * 0.4 };
    const p = { x: base.x - fx * area.depthM * b, z: base.z - fz * area.depthM * b };
    pts.push({ p, worth: isTank(u) ? 0 : coverWorth(world, u, p, c.threat, false) });
    if (!isTank(u) && !guns && (i & 1) === 0) pts.push(...candidates(world, u, { anchor: p, leashM: PLACE.leashM, threat: c.threat, target: null, reachM: Infinity }));
  }
  const foes = isCrew(u) ? world.spatial.queryOwners(u.pos.x, u.pos.z, PLACE.fieldM * 2, hostileMask(world, u.owner)).filter((e) => e.hp > 0 && world.knows(u.owner, e)).slice(0, 8) : [];
  const range = u.primary?.range ?? 100;
  const mid = middle(area);
  let best: V2 | null = null;
  let bs = -Infinity;
  for (const { p, worth } of pts) {
    if (!inArea(p, area) || (off && dist(p, off) < PLACE.apartM) || c.act?.lost.some((q) => dist(p, q) < 10) || !usable(world, u, p)) continue;
    const back = Math.max(0, (mid.x - p.x) * fx + (mid.z - p.z) * fz) / Math.max(1, area.depthM);
    const ahead = { x: p.x + fx * PLACE.fieldM, z: p.z + fz * PLACE.fieldM };
    let on = 0;
    for (const e of foes) if (dist(p, e.pos) <= range * 0.95 && world.terrain.los(p.x, world.terrain.heightAt(p.x, p.z) + 1.3, p.z, e.pos.x, e.y + 1, e.pos.z)) on = 1;
    const v = worth * PLACE.wCover + (guns ? 0 : fieldOfFire(world, p, ahead, Math.min(range, PLACE.fieldM)) * PLACE.wField) + on * PLACE.wOn - back * PLACE.wBack - Math.min(1, dist(p, u.pos) / 200) * PLACE.wRun;
    if (v > bs) { bs = v; best = p; }
  }
  return best && { x: best.x, z: best.z };
}

/** On the march: its own point in the circle where the leg ends. */
function legPoint(c: Ctx): V2 {
  const { u, area } = c;
  const a = ((u.vseed % 360) * Math.PI) / 180;
  const r = area.depthM * (0.15 + (((u.vseed >>> 9) % 100) / 100) * 0.55);
  const m = middle(area);
  return { x: m.x + Math.cos(a) * r, z: m.z + Math.sin(a) * r };
}

/** The place for this task, chosen when the task is new or the last one cannot be reached. */
function postOf(c: Ctx): V2 | null {
  const { act, task, world, u } = c;
  if (!act) return null;
  if (act.post && act.postFor === (task?.revision ?? -1)) return act.post;
  if (act.lost.length > 2) return null; // nowhere in the area it can get to: it stays, the task has to change
  const p = task?.purpose === 'move' ? legPoint(c) : choosePlace(c) ?? legPoint(c);
  act.post = placeFor(world, u, p, 40);
  act.postFor = task?.revision ?? -1;
  if (task?.purpose !== 'move') claimSpot(world, u, act.post);
  return act.post;
}

const GO = ['arrived', 'blocked', 'taskChanged', 'broken'] as const;
const free = (c: Ctx): boolean => !c.u.fixed && c.task !== null && !(c.housed && c.inside) && c.duty() === null;

const place: Proposer = {
  by: 'place.area', kind: 'place',
  propose: (c) => {
    if (!free(c) || c.task!.purpose === 'move' || (c.act?.settled && c.inside)) return null;
    if (isGun(c.u)) {
      const g = proposeGun(c.world, c.u);
      if (g) return g.kind === 'place' ? { to: g.to, status: g.status, worth: g.worth, endsOn: GO } : null;
    }
    const p = postOf(c);
    return p && { to: p, status: c.task!.purpose === 'withdraw' ? 'status.fallingBack' : c.task!.purpose === 'take' ? 'status.advancing' : 'status.positioning', worth: 1, endsOn: GO };
  },
  over: (c) => c.duty() !== null,
};

/** A tank does not drive alone into a town or wood near the enemy: it waits at the edge until foot is with it. */
const halt: Proposer = {
  by: 'place.halt', kind: 'place', live: true,
  propose: (c) => {
    if (!isTank(c.u) || !free(c) || (c.act?.settled && c.inside)) return null;
    const p = postOf(c);
    const h = p && tankHalt(c.world, c.u, p);
    return h && { to: dist(h, c.u.pos) < 5 ? null : h, status: 'status.awaitInfantry', worth: 2, endsOn: ['taskChanged', 'broken'] };
  },
};

/** A gun set up with enemies in its range and none in its sights: a few metres to where it sees them, in its area. */
const spot: Proposer = {
  by: 'place.spot', kind: 'place',
  propose: (c) => {
    if (!isCrew(c.u) || c.target || c.housed || c.passing) return null;
    const p = betterSpot(c.world, c.u);
    return p && inArea(p, c.area) ? { to: p, status: 'status.positioning', worth: 2, endsOn: ['targetSeen', ...GO] } : null;
  },
};

const march: Proposer = {
  by: 'march.leg', kind: 'march',
  propose: (c) => {
    if (!free(c) || c.task!.purpose !== 'move' || (c.act?.settled && c.inside)) return null;
    const p = postOf(c);
    return p && { to: p, status: 'status.advancing', worth: 1, endsOn: GO };
  },
  over: (c) => c.duty() !== null,
};

const idle: Proposer = {
  by: 'idle', kind: 'idle',
  propose: (c) => ({ to: null, status: isCrew(c.u) || isGun(c.u) ? (c.u.setup === 'set' ? 'status.covering' : 'status.settingUp') : 'status.holding', worth: 0, endsOn: ['taskChanged', 'broken', 'jobDone'] }),
  over: (c) => c.task !== null && !c.inside && (c.act?.lost.length ?? 0) <= 2,
};

export const PLACES: readonly Proposer[] = [place, halt, spot, march, idle];
