import { pointSeen } from '../fogview';
import type { KnownFoe } from '../knownFoes';
import { capitalRoute, capitalRoutes, NET_FLOODS } from '../supplyNet';
import type { Faction } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { passesAll, placesOn, type CampaignGoal, type GoalOffer, type Leg } from './campaignGoal';
import type { BattleGroup, GroupTaskKind } from './contracts';
import { corridorOf, FORCE } from './forcePlan';
import { HOLDING } from './contracts';

/**
 * 6.0 WHAT THE GOAL OF THE WAR IS MADE FROM (campaignGoal.ts judges, this file reads the world). The way to a place is the road there from our
 * capital, over the bare map (supplyNet: the net the supply uses); of it the part before our line counts. What is his is known: places are
 * owned in the open, his men count only as far as this side knows them.
 */
export interface GoalSight {
  /** His places we fight for: a place's number + 1, where. */
  places: readonly { id: number; pos: V2; owner: number; walk: boolean }[];
  /** Capitals we may go for: the option's number. */
  capitals: readonly { id: number; enemy: number; pos: V2; common: boolean }[];
  known: Readonly<Record<number, KnownFoe>>;
  /** Not counted: men of a side a pact spares. */
  spared: (unit: number) => boolean;
  /** How far a point lies from our line (m). */
  lineM: (p: V2) => number;
}

const pathTo = (world: World, f: number, to: V2): V2[] => {
  const r = capitalRoute(world, f, null, to);
  return r.ok ? [...r.path] : [{ ...world.hqPos(f) }, { ...to }];
};

/** The legs from our line to `goal`, each with who is known on it. Everybody is counted once, on the first leg he is met on. */
export function legsTo(world: World, f: Faction, s: GoalSight, goal: { id: number; pos: V2 }, g: CampaignGoal | null): Leg[] {
  const path = pathTo(world, f.id, goal.pos);
  // (what lies behind the point where the way leaves our line is ours)
  let i0 = 0;
  let bd = Infinity;
  path.forEach((p, i) => { const d = s.lineM(p); if (d <= bd) { bd = d; i0 = i; } });
  const way = path.slice(bd < Infinity ? i0 : 0);
  const on = placesOn(way, s.places, goal, FORCE.attackDepthM);
  const near = (p: V2): number => { let bi = 0; way.forEach((q, i) => { if (dist(q, p) < dist(way[bi], p)) bi = i; }); return bi; };
  const men = Object.entries(s.known).filter(([k]) => !s.spared(Number(k))).map(([, e]) => e);
  const met = new Set<KnownFoe>();
  const out: Leg[] = [];
  let a = 0;
  let from = way[0] ?? goal.pos;
  for (const o of on) {
    const b = Math.max(a, o.id === goal.id ? way.length - 1 : near(o.pos));
    const wide = corridorOf(from, o.pos);
    let enemy = 0;
    // (the frame round this stretch of the way: who is outside it is on none of its points)
    let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let i = a; i <= b; i++) { const q = way[i]; x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); z0 = Math.min(z0, q.z); z1 = Math.max(z1, q.z); }
    for (const e of men) {
      if (met.has(e)) continue;
      const inFrame = e.x - x1 <= wide && x0 - e.x <= wide && e.z - z1 <= wide && z0 - e.z <= wide;
      let is = dist(e, o.pos) <= FORCE.attackDepthM;
      for (let i = a; inFrame && i <= b && !is; i++) is = dist(way[i], e) <= wide;
      if (is) { met.add(e); enemy += e.v; }
    }
    const sight = g?.sight?.[o.id];
    out.push({ id: o.id, from: { ...from }, to: { ...o.pos }, enemy, seen: world.config.infoMode === 'open' || !!sight && sight.every((q) => q.seen), ...(g?.lostAt?.includes(o.id) ? { lost: true } : {}), ...(s.places.find((x) => x.id === o.id)?.walk ? { walk: true } : {}) });
    from = o.pos;
    a = b;
  }
  return out;
}

/** What this side could make the goal of the war: his capitals, and the places that cut others of his off from his capital. */
export function goalOffers(world: World, f: Faction, s: GoalSight): GoalOffer[] {
  const out: GoalOffer[] = [];
  for (const c of s.capitals) {
    const his = s.places.filter((p) => p.owner === c.enemy);
    const of = { enemy: c.enemy, has: his.length, ...(c.common ? { common: true } : {}) };
    out.push({ ...of, kind: 'capital', id: c.id, place: { ...c.pos }, legs: legsTo(world, f, s, c, null), cuts: { places: his.length, force: 0 } });
    // (every way of his from his capital to each place; the net answers a few new ones a tick, and keeps them: until all are there, no cut is offered)
    const refused = NET_FLOODS.deferred;
    const ways = his.map((p) => capitalRoutes(world, c.enemy, null, p.pos).map((r) => r.path));
    if (NET_FLOODS.deferred !== refused) continue;
    const force = his.map((p) => Object.entries(s.known).reduce((n, [k, e]) => n + (world.units.get(Number(k))?.owner === c.enemy && dist(e, p.pos) <= FORCE.attackDepthM ? e.v : 0), 0));
    for (const x of his) {
      const cut = his.map((_, i) => i).filter((i) => his[i] !== x && passesAll(ways[i], x.pos, FORCE.attackDepthM));
      if (cut.length > 0) out.push({ ...of, kind: 'cut', id: x.id, place: { ...x.pos }, legs: legsTo(world, f, s, x, null), cuts: { places: cut.length, force: cut.reduce((n, i) => n + force[i], 0) } });
    }
  }
  return out;
}

/** The goal as it stands at this look: its legs anew (a place taken is a leg gone), or done, or gone. */
export function goalNow(world: World, f: Faction, s: GoalSight, g: CampaignGoal): 'stands' | 'done' | 'gone' {
  const capital = s.capitals.find((c) => c.enemy === g.enemy);
  if (g.kind === 'capital' ? !capital : false) return world.factions[g.enemy]?.alive ? 'gone' : 'done';
  if (g.kind === 'cut') {
    const o = world.objectives[g.id - 1];
    if (!o || o.owner === f.id) return 'done';
    if (!s.places.some((p) => p.id === g.id)) return 'gone';
  }
  g.legs = legsTo(world, f, s, { id: g.id, pos: g.place }, g);
  return 'stands';
}

/** Every so many metres of a leg one point is looked at: closer than any unit sees, so nobody stands between two of them unseen by both. */
const SIGHT_STEP_M = 150;
/** Is the ground from `a` to `b` in sight now, step by step? */
export function seenAll(world: World, owner: number, a: V2, b: V2): boolean {
  if (world.config.infoMode === 'open') return true;
  const n = Math.max(1, Math.ceil(dist(a, b) / SIGHT_STEP_M));
  return Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / n, z: a.z + ((b.z - a.z) * i) / n })).every((p) => pointSeen(world, owner, p));
}
/** Kinds of task whose group can send a unit away (groupExec: it stands where it is, or answers for ground). */
const SENDS = (k: GroupTaskKind | undefined): boolean => !!k && (HOLDING.has(k) || k === 'reserve');

/**
 * ONE LOOK AT A TIME. A leg whose ground nobody has seen is not empty: one unit of the force that is to walk it is sent to look (the same
 * detachment by which an escort looks for a raider: raidInput.escortLooks, groupExec `prizes`). The look begins with the unseen leg and ends when the ground
 * is seen, the unit is lost (then somebody unknown holds it), or the goal is another.
 */
export function stepLook(world: World, f: Faction, g: CampaignGoal, groups: readonly BattleGroup[]): void {
  if (world.config.infoMode === 'open') return;
  const sight = (g.sight ??= {});
  for (const l of g.legs) {
    const pts = (sight[l.id] ??= Array.from({ length: Math.max(1, Math.ceil(dist(l.from, l.to) / SIGHT_STEP_M)) }, (_, i, a = Math.max(1, Math.ceil(dist(l.from, l.to) / SIGHT_STEP_M))) => ({ p: { x: l.from.x + ((l.to.x - l.from.x) * (i + 1)) / a, z: l.from.z + ((l.to.z - l.from.z) * (i + 1)) / a } })));
    for (const q of pts) if (!q.seen && pointSeen(world, f.id, q.p)) q.seen = true;
    l.seen = pts.every((q) => q.seen);
    if (l.seen && l.lost) { delete l.lost; g.lostAt = g.lostAt!.filter((id) => id !== l.id); }
  }
  const was = g.look;
  const alive = was?.unit !== undefined && (world.units.get(was.unit)?.hp ?? 0) > 0;
  // (asked before anything else: the group would have another one on its way at the same look)
  if (was?.unit !== undefined && !alive) {
    (g.lostAt ??= []).push(was.leg);
    const l = g.legs.find((x) => x.id === was.leg);
    if (l) l.lost = true;
  }
  const outNow = (x: BattleGroup | undefined): number | undefined => { const k = Object.entries(x?.exec?.detach ?? {}).find(([, d]) => was && dist(d.pos, was.pos) < 1); return k && Number(k[0]); };
  const unit = was ? outNow(groups.find((x) => x.id === was.group)) : undefined;
  // (nobody looks through the front: the ground behind a leg that is known to be held is looked at when that leg is ours)
  const i = g.legs.findIndex((l) => !l.seen && !l.lost);
  const leg = i >= 0 && g.legs.slice(0, i).every((l) => l.enemy <= 0 && !l.lost) ? g.legs[i] : undefined;
  if (!leg) { delete g.look; return; }
  const pos = sight[leg.id].find((q) => !q.seen)!.p;
  // (the group whose unit is out goes on with it, from point to point; else the group nearest to it that can send somebody)
  const can = (x: BattleGroup): boolean => (x.kind === 'infantry' || x.kind === 'armour') && x.members.length > 1 && !x.task?.byPlayer && x.state !== 'spent' && x.state !== 'cut' && SENDS(x.task?.kind);
  const by = (alive ? groups.find((x) => x.id === was!.group && can(x)) : undefined) ?? groups.filter(can).sort((p, q) => dist(p.centre, pos) - dist(q.centre, pos) || p.id - q.id)[0];
  if (!by) { delete g.look; return; }
  const u = by.id === was?.group && (alive || was?.unit === undefined) ? unit ?? (alive ? was!.unit : undefined) : undefined;
  g.look = { leg: leg.id, group: by.id, area: by.task!.area, pos: { ...pos }, ...(u !== undefined ? { unit: u } : {}) };
}
