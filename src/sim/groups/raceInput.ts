import { fullValue, isCommander } from '../formulas';
import type { KnownFoe } from '../knownFoes';
import type { Unit } from '../types';
import type { V2 } from '../vec';
import type { World } from '../world';
import { kindOf } from './battleGroups';
import type { Area, BattleGroup } from './contracts';
import { raceAlarm, raceGap, raceHeir, runsFor, type Arrival, type Race, type RaceBody, type RaceSight } from './stretchRace';

/** What forceInput has reckoned already: the races are read with the plan's own measures, not with a second set. */
export interface RaceLook {
  readonly ids: readonly number[];
  readonly areas: readonly Area[];
  readonly known: Readonly<Record<number, KnownFoe>>;
  readonly groups: readonly BattleGroup[];
  /** Group -> the row it was dealt at the last look. */
  readonly given: Readonly<Record<number, string>>;
  readonly worth: (g: BattleGroup) => number;
  readonly arrive: (g: BattleGroup, to: V2) => number;
  /** Seconds until somebody who goes on so (the cosine and sine of his heading; `off`: m to that stretch now) is within `wide` of that stretch; null: never. */
  readonly meets: (p: V2, cos: number, sin: number, i: number, off: number, wide: number, mps: number) => number | null;
  /** m from a place to that stretch. */
  readonly off: (p: V2, i: number) => number;
  readonly pace: (u: Unit) => number;
  readonly wayShare: number;
  readonly units: number;
}
/** Rows that are no defence of the ground they stand on: they leave it, or are what the answer is made of. */
const NOT_HOLDING = /^(attack|exploit|reduce|block|raid|escort|reserve|counter|relief|meet|refit|breakout)\b/;

/** Lies that place on the ground of the task, between its two ends? (Beside an end it is the neighbour's ground.) */
function onGround(p: V2, a: Area, depthM: number): boolean {
  const dx = a.b.x - a.a.x, dz = a.b.z - a.a.z;
  const len = Math.hypot(dx, dz);
  if (len < 1) return false;
  const t = ((p.x - a.a.x) * dx + (p.z - a.a.z) * dz) / len;
  return t >= 0 && t <= len && Math.abs((p.x - a.a.x) * dz - (p.z - a.a.z) * dx) / len <= depthM;
}

/** Who defends stretch `i` without the reserve: 0 s who stands on its ground, else when he is there. */
export function holdersOf(x: Pick<RaceLook, 'ids' | 'areas' | 'groups' | 'given' | 'worth' | 'arrive' | 'off'>, i: number): Arrival[] {
  const out: Arrival[] = [];
  const c = { x: (x.areas[i].a.x + x.areas[i].b.x) / 2, z: (x.areas[i].a.z + x.areas[i].b.z) / 2 };
  for (const g of x.groups) {
    if ((g.kind !== 'infantry' && g.kind !== 'armour') || g.state === 'spent' || g.state === 'cut') continue;
    const row = x.given[g.id] ?? '';
    if (NOT_HOLDING.test(row)) continue;
    if (x.off(g.centre, i) <= x.areas[i].depthM) out.push({ t: 0, worth: x.worth(g) });
    // (one hold row can stand for a run of quiet stretches: who is on his way to that ground comes to each of them)
    else if ((row === `hold:${x.ids[i]}` || (row.startsWith('hold:') && !!g.task && onGround(c, g.task.area, x.areas[i].depthM))) && g.state !== 'engaged') out.push({ t: x.arrive(g, c), worth: x.worth(g) });
  }
  return out;
}

/**
 * THE RACES THAT STAND at this look (stretchRace.ts), and the memory of whom each stands for. A unit is a runner of the
 * stretch it was entered for until it is seen to go elsewhere: one that halts or is out of sight can go on at any moment.
 * (No guns: a howitzer reaches everything and takes nothing.)
 * A RACE IS ABOUT HIS MEN, NOT ABOUT THE NUMBER OF A STRETCH: when none of them runs for it any more and most of them run for another (they
 * turned, or the line was cut anew and that piece is gone), it is the same race there, and who was sent goes with it (`follows`: old -> new).
 */
export function stretchRaces(world: World, side: number, was: Readonly<Record<number, RaceBody>>, x: RaceLook): { races: Race[]; body: Record<number, RaceBody>; follows: Record<number, number> } {
  const ran = new Map<number, number>();
  for (const [s, b] of Object.entries(was)) for (const id of Object.keys(b)) ran.set(Number(id), Number(s));
  const at = new Map(x.ids.map((id, i) => [id, i]));
  const now: RaceSight[][] = x.ids.map(() => []);
  const paceBy = new Map<Unit['def'], number>(); // (one reckoning per unit type)
  for (const u of world.units.values()) {
    if (u.hp <= 0 || u.primary === null || isCommander(u.def) || !world.isHostile(side, u.owner) || kindOf(u) === 'artillery' || u.fixed) continue; // (a commander is no fighting strength: strength.unitValue)
    const before = at.get(ran.get(u.id) ?? NaN);
    const worth = fullValue(u.def);
    const wide = u.primary.range;
    let mps = paceBy.get(u.def);
    if (mps === undefined) paceBy.set(u.def, mps = x.pace(u));
    const v = mps;
    /** From where he is or was last seen, straight there. */
    const later = (p: V2, i: number): number => (Math.max(0, x.off(p, i) - wide) * x.wayShare) / v;
    if (world.knows(side, u)) {
      const pos = { x: u.pos.x, z: u.pos.z };
      const cos = u.moving ? Math.cos(u.heading) : 0;
      const sin = u.moving ? Math.sin(u.heading) : 0;
      const to = runsFor(x.ids.map((_, i) => { const off = x.off(pos, i); return off <= wide ? 0 : u.moving ? x.meets(pos, cos, sin, i, off, wide, v) : null; }));
      if (to) now[to.at].push({ id: u.id, pos, t: to.t, worth });
      else if (before !== undefined && !u.moving) now[before].push({ id: u.id, pos, t: later(pos, before), worth });
      // (else: seen to go elsewhere, or standing far off: no runner)
    } else if (before !== undefined && x.known[u.id]) {
      const pos = { x: x.known[u.id].x, z: x.known[u.id].z };
      now[before].push({ id: u.id, pos, t: later(pos, before), worth });
    }
  }
  const follows: Record<number, number> = {};
  const past: Record<number, RaceBody> = {};
  for (const s of Object.keys(was).map(Number)) {
    const to = raceHeir(was[s], x.ids.map((id, i) => ({ stretch: id, men: now[i].map((u) => u.id) })), s);
    if (to !== s) follows[s] = to;
    past[to] = { ...past[to], ...was[s] };
  }
  const races: Race[] = [];
  const body: Record<number, RaceBody> = {};
  x.ids.forEach((id, i) => {
    if (now[i].length === 0) return;
    const comes = now[i].map((u) => ({ t: u.t!, worth: u.worth }));
    const stands = raceAlarm(past[id] ?? {}, now[i], now[i].length >= x.units && raceGap(comes, holdersOf(x, i), x.units) > 0);
    if (Object.keys(stands).length === 0) return;
    body[id] = stands;
    races.push({ stretch: id, comes, worth: Object.values(stands).reduce((n, r) => n + r.worth, 0) });
  });
  return { races, body, follows };
}
