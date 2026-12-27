import { placeFor } from '../behaviorUtil';
import { betterSpot } from '../crewHold';
import { candidates, coverWorth, usable } from '../squadPosition';
import { yields } from '../routTactics';
import { claimSpot, inOpen } from '../tacticsCover';
import { armoured, hasAntiTank } from '../tacticsSense';
import type { Unit } from '../types';
import { groupOf } from './battleGroups';
import { fieldOfFire, tankHalt } from '../tacticsThreat';
import { angleDiff, dist, type V2 } from '../vec';
import { proposeGun } from './groupFires';
import { inArea } from './groupExec';
import { isCrew, isGun, isTank, middle, type Ctx, type Proposer } from './unitContext';
import { FRONTAGE } from '../sectorTable';
import { refreshTrenchSlot } from '../trenchSlots';
import { hostileMask } from '../spatial';

/**
 * Where in its area a unit stands: chosen once for a task, by cover, field of fire and nearness to the area's own line.
 * A unit that has been there and is inside its area is not called back to it: it stands where the fight left it.
 */
export const PLACE = {
  /** Points tried along the stretch and back from it (shares of the depth). */
  along: 5, back: [0, 0.35, 0.7] as readonly number[],
  /** And before it. */
  ahead: [-0.35, -0.7] as readonly number[],
  /** Search round each of these points for cover that is there (m). */
  leashM: 30,
  wCover: 1, wField: 0.8, wBack: 0.4, wRun: 0.25, wOn: 0.5,
  fieldM: 250,
  /** An enemy (or the objective) in weapon range and sight: for a unit that is there to fire, that goes before cover. */
  wFire: 2,
  /** The trench, pit or house it is in, against one it would have to walk to. */
  wKeep: 0.6,
  /** Nearest enemies looked at; a place reaches an enemy this share of the range away. */
  foes: 8, rangeK: 0.95,
  /** A place this near is the one it has. */
  nearM: 6,
  /** Moving a gun after its salvos: at least this far. */
  apartM: 40,
  /** A place is kept under a new order while the way to face has turned less than this (rad). */
  keepTurn: Math.PI / 4,
} as const;

/** Is it there to fire at what it sees from its area (guns have their own rules: groupFires.ts)? */
const isFireTask = (c: Ctx): boolean => !isGun(c.u) && (c.task?.purpose === 'fireSupport' || c.task?.purpose === 'denyFoot' || c.task?.purpose === 'denyArmour');

const SC: Unit[] = [];
/** The known enemies it can hurt that lie within its range of some point of its area, nearest to the area's middle first. */
export function foesInReachOf(c: Ctx): Unit[] {
  const { world, u, area } = c;
  const range = (u.primary?.range ?? 0) * PLACE.rangeK;
  if (range <= 0) return [];
  const mid = middle(area);
  const reach = { ...area, depthM: area.depthM + range };
  return world.spatial.queryOwners(mid.x, mid.z, dist(area.a, area.b) / 2 + reach.depthM, hostileMask(world, u.owner), SC)
    .filter((e) => e.hp > 0 && !yields(e) && e.rail?.stage !== 'aboard' && inArea(e.pos, reach) && (!armoured(e) || hasAntiTank(u)) && world.knows(u.owner, e))
    .sort((a, b) => dist(a.pos, mid) - dist(b.pos, mid) || a.id - b.id).slice(0, PLACE.foes);
}

/** No enemy known: what the base of fire is to fire at is its group's objective. */
function aimOf(c: Ctx): V2 | null {
  const t = c.task?.role === 'base' ? groupOf(c.world, c.u)?.task : null;
  return t ? middle(t.area) : null;
}

const EYE_M = 1.3;
/** 1: it reaches and sees one of them from p; else the less, the farther the nearest is out of reach (0 at a whole range). */
function reachFrom(c: Ctx, p: V2, foes: readonly Unit[], aim: V2 | null): number {
  const t = c.world.terrain;
  const range = (c.u.primary?.range ?? 0) * PLACE.rangeK;
  const y = t.heightAt(p.x, p.z) + EYE_M;
  let near = Infinity;
  for (const e of foes) {
    const d = dist(p, e.pos);
    if (d <= range && t.los(p.x, y, p.z, e.pos.x, e.y + 1, e.pos.z)) return 1;
    near = Math.min(near, d);
  }
  if (aim) {
    near = dist(p, aim);
    if (near <= range && t.los(p.x, y, p.z, aim.x, t.heightAt(aim.x, aim.z) + 1, aim.z)) return 1;
  }
  return near === Infinity || range <= 0 ? 0 : 0.5 * Math.max(0, 1 - Math.max(0, near - range) / range);
}

/**
 * It is there to fire, stands still with nobody in its sights, and an enemy lies in reach of its area that did not when it
 * last looked for a place (another one, or he has moved): time to look again. Every other think costs one short query.
 */
export function outOfReach(c: Ctx): boolean {
  if (!isFireTask(c) || !c.act?.settled || !c.inside || c.target || c.hit || c.housed || c.crossing) return false;
  if (c.task!.role !== 'base' && !inOpen(c.world, c.u)) return false; // (who holds a line waits in its trench for him to come)
  const foe = foesInReachOf(c)[0];
  if (!foe) return false;
  const seen = c.act.lookedAt;
  return !seen || dist(seen, foe.pos) > PLACE.leashM;
}

/** The best place in the area; `off`: not within apartM of this point. */
export function choosePlace(c: Ctx, off: V2 | null = null): V2 | null {
  const { world, u, area, facing } = c;
  const fx = Math.cos(facing);
  const fz = Math.sin(facing);
  const long = dist(area.a, area.b);
  const guns = isGun(u);
  const foes = guns ? [] : foesInReachOf(c);
  const pts: { p: V2; worth: number }[] = [];
  const wide = c.task?.frontageM;
  const slack = wide && long >= 1 ? Math.max(0, 1 - Math.min(wide, FRONTAGE.frontageM) / long) : 1;
  // (who attacks by fire may stand before the line of its area, where the enemy is in reach only from there)
  const back = c.task?.role === 'base' && foes.length > 0 ? [...PLACE.back, ...PLACE.ahead] : PLACE.back;
  for (let i = 0; i < PLACE.along; i++) for (const b of back) {
    // (a squad that deploys covers its lane only from the middle of it: the farther it may stand from there, the narrower it is)
    const t = 0.5 + (i / (PLACE.along - 1) - 0.5) * slack;
    // (a place without a stretch: a row across the facing, back from its forward edge)
    const base = long >= 1 ? { x: area.a.x + (area.b.x - area.a.x) * t, z: area.a.z + (area.b.z - area.a.z) * t }
      : { x: area.a.x - fz * (t - 0.5) * area.depthM * 1.2 + fx * area.depthM * 0.4, z: area.a.z + fx * (t - 0.5) * area.depthM * 1.2 + fz * area.depthM * 0.4 };
    const p = { x: base.x - fx * area.depthM * b, z: base.z - fz * area.depthM * b };
    pts.push({ p, worth: isTank(u) ? 0 : coverWorth(world, u, p, c.threat, false) });
    if (!isTank(u) && !guns && (i & 1) === 0) pts.push(...candidates(world, u, { anchor: p, leashM: PLACE.leashM, threat: c.threat, target: null, reachM: Infinity }));
  }
  const aim = guns || foes.length > 0 ? null : aimOf(c);
  const range = u.primary?.range ?? 100;
  const fires = isFireTask(c);
  refreshTrenchSlot(world, u); // (its cadence is half a second: a squad that has just stopped, or been placed, would not know its own trench)
  // The work it stands in (a bay it holds is no candidate: it counts as taken, by the unit itself).
  if (!isTank(u) && c.inside && !off && !inOpen(world, u)) pts.push({ p: { x: u.pos.x, z: u.pos.z }, worth: coverWorth(world, u, u.pos, c.threat, true) + PLACE.wKeep });
  const mid = middle(area);
  let best: V2 | null = null;
  let bs = -Infinity;
  for (const { p, worth } of pts) {
    if (!inArea(p, area) || (off && dist(p, off) < PLACE.apartM) || c.act?.lost.some((q) => dist(p, q) < 10) || (dist(p, u.pos) > 0 && !usable(world, u, p))) continue;
    const off0 = ((mid.x - p.x) * fx + (mid.z - p.z) * fz) / Math.max(1, area.depthM);
    const aside = back.length > PLACE.back.length ? Math.abs(off0) : Math.max(0, off0);
    const ahead = { x: p.x + fx * PLACE.fieldM, z: p.z + fz * PLACE.fieldM };
    const on = reachFrom(c, p, foes, aim);
    const v = worth * PLACE.wCover + (guns ? 0 : fieldOfFire(world, p, ahead, Math.min(range, PLACE.fieldM)) * PLACE.wField) + on * (fires ? PLACE.wFire : PLACE.wOn) - aside * PLACE.wBack - Math.min(1, dist(p, u.pos) / 200) * PLACE.wRun;
    if (v > bs) { bs = v; best = p; }
  }
  return best && { x: best.x, z: best.z };
}

/** On the march: its own point in the circle where the leg ends; crews and guns in its rear half (a gun is never the first to meet the enemy). */
function legPoint(c: Ctx): V2 {
  const { u, area } = c;
  // (already there: it does not change places inside the circle)
  if (dist(u.pos, middle(area)) <= area.depthM * 0.7) return { x: u.pos.x, z: u.pos.z };
  const turn = ((u.vseed % 360) * Math.PI) / 180;
  const a = u.def.kind === 'crew' ? c.facing + Math.PI / 2 + turn / 2 : turn;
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
  act.chosen = task ? { purpose: task.purpose, facing: task.facing } : undefined;
  if (task?.purpose !== 'move') claimSpot(world, u, act.post);
  return act.post;
}

const STANDS: ReadonlySet<string> = new Set(['hold', 'standBy', 'denyFoot', 'denyArmour']);
/**
 * A NEW ORDER IS NOT A NEW PLACE. The line's sectors slide and are cut anew all the time, and every slide is a new order to each of its squads; each
 * of them chose a place anew and walked there, up and down the line in front of the enemy. The place it has (or is on its way to) stays its own
 * while the order is of the same sort, faces the same way, and its own stretch still covers the place.
 */
export function keepsPlace(c: Ctx): boolean {
  const { act, task, area, u } = c;
  if (!act?.chosen || !task || !STANDS.has(task.purpose) || act.chosen.purpose !== task.purpose || Math.abs(angleDiff(act.chosen.facing, task.facing)) > PLACE.keepTurn) return false;
  const p = act.settled ? u.pos : act.post;
  if (!p || !inArea(p, area)) return false;
  // (its own stretch, not its neighbour's: an area reaches its depth to every side)
  const l = dist(area.a, area.b);
  const m = middle(area);
  return l < 1 || Math.abs((p.x - m.x) * (area.b.x - area.a.x) + (p.z - m.z) * (area.b.z - area.a.z)) <= (l * l) / 2;
}

const GO = ['arrived', 'blocked', 'taskChanged', 'broken'] as const;
const free = (c: Ctx): boolean => !c.u.fixed && c.task !== null && !(c.housed && c.inside);

const place: Proposer = {
  by: 'place.area', kind: 'place',
  propose: (c) => {
    if (!free(c) || c.task!.purpose === 'move' || (c.inside && (c.act?.settled || c.u.def.id === 'engineer'))) return null; // (an engineer between two jobs has no place to go back to)
    if (isGun(c.u)) {
      const g = proposeGun(c.world, c.u);
      if (g && g.kind !== 'march') return g.kind === 'place' ? { to: g.to, status: g.status, worth: g.worth, endsOn: GO } : null;
    }
    const p = postOf(c);
    return p && { to: p, status: c.task!.purpose === 'withdraw' ? 'status.fallingBack' : c.task!.purpose === 'take' ? 'status.advancing' : 'status.positioning', worth: 1, endsOn: GO };
  },
};

/** A tank does not drive alone into a town or wood near the enemy: it waits at the edge until foot is with it. (Raiders have none that could come: who waits deep behind his line is shot there.) */
const halt: Proposer = {
  by: 'place.halt', kind: 'place', live: true,
  propose: (c) => {
    if (!isTank(c.u) || groupOf(c.world, c.u)?.kind === 'raiders' || !free(c) || (c.act?.settled && c.inside)) return null;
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

/** Nobody in reach from where it stands to fire: a place in its area that reaches and sees one, if there is one. */
const reach: Proposer = {
  by: 'place.reach', kind: 'place',
  propose: (c) => {
    if (!free(c) || !outOfReach(c)) return null;
    const foes = foesInReachOf(c);
    c.act!.lookedAt = { x: foes[0].pos.x, z: foes[0].pos.z };
    const p = choosePlace(c);
    if (!p || dist(p, c.u.pos) < PLACE.nearM || reachFrom(c, p, foes, null) < 1 || reachFrom(c, c.u.pos, foes, null) >= 1) return null;
    claimSpot(c.world, c.u, p);
    c.act!.post = p;
    return { to: p, status: 'status.positioning', worth: 1.5, endsOn: ['targetSeen', ...GO] };
  },
};

const march: Proposer = {
  by: 'march.leg', kind: 'march',
  propose: (c) => {
    if (!free(c) || c.task!.purpose !== 'move' || (c.act?.settled && c.inside)) return null;
    const p = postOf(c);
    return p && { to: p, status: 'status.advancing', worth: 1, endsOn: GO };
  },
};

const idle: Proposer = {
  by: 'idle', kind: 'idle',
  propose: (c) => ({ to: null, status: isCrew(c.u) || isGun(c.u) ? (c.u.setup === 'set' ? 'status.covering' : 'status.settingUp') : 'status.holding', worth: 0, endsOn: ['taskChanged', 'broken', 'jobDone', 'outOfReach'] }),
  over: (c) => c.task !== null && !c.inside && (c.act?.lost.length ?? 0) <= 2,
};

export const PLACES: readonly Proposer[] = [place, halt, spot, reach, march, idle];
