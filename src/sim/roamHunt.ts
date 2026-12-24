import { claim, takeable } from './unitIntent';
import { onScreen } from './sectorTable';
import { selectTarget } from './combat';
import { duelPerimeter } from './duelStorm';
import { isCommander } from './formulas';
import { inWave } from './frontAssembly';
import { boundOrder, frontById } from './frontref';
import { motorSpeed, moveTo, stop } from './movement';
import { pressTarget, weakNeighbour } from './press';
import { groupUnits, interceptPoint, likelyGoal, roamers, unitValue, type RoamBody } from './roam';
import { groupSlot } from './tacticsGroup';
import type { Faction, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { marchClock, moveScale } from './moveScale';

/**
 * 5.1 hunt of roaming forces (user: "learn how to eliminate the army that is roaming around"). When a duel
 * starts 30-45 % of the trailer's army is outside 1.5 km of its capital (off_s7 1680 s: 22 of 49 k value;
 * off_s11 2400 s: 15 of 39 k) and walks home for ~400 s in separate bodies; later its occupation parties
 * leave again and re-take land. ENDGAME_ROLES.huntShare (4 % of the army) met none of it.
 *
 * Every `thinkS` the stronger side (press.pressTarget; else a side that outnumbers a neighbour, small parties
 * only) reads the enemy's roaming bodies (roam.ts) and sends to each a group worth `ratio` x its value, or
 * nobody: tanks and squads with the shortest way first, foot by lift truck, to the point where they meet it on
 * its way to its probable goal. The share of the army hunting follows what is roaming, up to `maxShare`.
 * Hunters wait for each other before they close in. Members of a released storm wave are never taken.
 */
export const HUNT = {
  thinkS: 5,
  /** Hunters' value per value hunted. */
  ratio: 1.5,
  /** At most this share of the army's value hunts: pressing / against a weaker neighbour with 3+ sides alive. */
  maxShare: 0.35,
  neighbourShare: 0.1,
  /** A body worth more than this share of our army is a front, not a roaming force: pressing / neighbour. */
  bodyShare: 0.15,
  neighbourBodyShare: 0.05,
  /** Enemy ground that does not count as roaming: its perimeter + this (m), within these bounds. */
  homeMarginM: 350,
  homeMinM: 900,
  homeMaxM: 1400,
  /** Our line troops within this of a body, worth `ratio` x it, already deal with it (m). */
  metM: 300,
  /** Hunters come from within this time of the body (s); a vehicle's time counts this x. */
  maxEtaS: 260,
  vehicleBias: 0.6,
  /** Closer than this to the body, a hunter goes in only with closeRatio x its value of friends within the same distance (m). */
  closeM: 380,
  closeRatio: 1.1,
  /** The meeting point moves only by at least this much (m). */
  aimMoveM: 120,
  /** A trip at least this long is ridden (m, liftRide.ts). */
  rideMinTripM: 600,
} as const;

/** A/B switches (scripts and tests): the hunt; also by a side that is not pressing, against a weaker neighbour. */
export const HUNT_AB = { on: true, neighbour: true };

interface Body extends RoamBody { readonly seen: ReadonlyMap<number, V2>; readonly t: number }
interface Book { bodies: Body[]; seq: number }

const books = new WeakMap<Faction, Book>();
const hunts = new WeakMap<Unit, number>();

/** Bodies `f` is watching (probes, tests). */
export const roamBodies = (f: Faction): readonly RoamBody[] => books.get(f)?.bodies ?? [];

/** `u` hunts a roaming body (infiltration.ts does not count it as its own hunter). */
export const roamHunter = (u: Unit): boolean => u.opRole === 'hunt' && hunts.has(u);

function release(u: Unit): void {
  hunts.delete(u);
  if (u.opRole !== 'hunt') return;
  u.opRole = 'line';
  u.opTarget = null;
  u.opObjective = null;
}

interface Aim { readonly enemy: number; readonly share: number; readonly bodyShare: number }

function huntAim(world: World, f: Faction): Aim | null {
  if (!HUNT_AB.on) return null;
  const p = pressTarget(world, f);
  if (p >= 0) return { enemy: p, share: HUNT.maxShare, bodyShare: HUNT.bodyShare };
  const n = HUNT_AB.neighbour ? weakNeighbour(world, f) : -1;
  return n >= 0 ? { enemy: n, share: HUNT.neighbourShare, bodyShare: HUNT.neighbourBodyShare } : null;
}

/** Inside this radius of `enemy`'s capital its troops are at home, not roaming. */
export function homeRadius(world: World, f: Faction, enemy: number): number {
  return Math.max(HUNT.homeMinM, Math.min(HUNT.homeMaxM, duelPerimeter(world, f, enemy) + HUNT.homeMarginM));
}

const centre = (ps: readonly V2[]): V2 => ({ x: ps.reduce((a, p) => a + p.x, 0) / ps.length, z: ps.reduce((a, p) => a + p.z, 0) / ps.length });

/** Course of group `g` since the earlier body `prev` saw it (smoothed over two looks). */
function courseOf(world: World, prev: Body | null, g: readonly Unit[]): V2 {
  if (!prev || world.time <= prev.t) return { x: 0, z: 0 };
  const both = g.filter((u) => prev.seen.has(u.id));
  const was = centre(both.map((u) => prev.seen.get(u.id)!));
  const now = centre(both.map((u) => u.pos));
  const dt = world.time - prev.t;
  return { x: (prev.vel.x + (now.x - was.x) / dt) / 2, z: (prev.vel.z + (now.z - was.z) / dt) / 2 };
}

/** This think's body for group `g`: keeps the id of the earlier body it shares most members with. */
function trackBody(world: World, b: Book, g: readonly Unit[], used: Set<number>): Body {
  let prev: Body | null = null;
  let most = 0;
  for (const x of b.bodies) {
    const n = used.has(x.id) ? 0 : g.filter((u) => x.seen.has(u.id)).length;
    if (n > most) { most = n; prev = x; }
  }
  const pos = centre(g.map((u) => u.pos));
  const id = prev ? prev.id : b.seq++;
  used.add(id);
  return {
    id, ids: g.map((u) => u.id), pos, value: g.reduce((a, u) => a + unitValue(u), 0), vel: courseOf(world, prev, g),
    aim: prev ? prev.aim : pos, seen: new Map(g.map((u) => [u.id, { ...u.pos }])), t: world.time,
  };
}

/** May the hunt take `u`: a healthy line rifle squad, AT-capable or not, or vehicle; not fighting, not in a storm wave, not under a player order. */
function free(world: World, f: Faction, u: Unit): boolean {
  if (u.hp <= u.def.maxHp * 0.5 || u.fixed || u.opRole !== 'line' || !takeable(u, 'detach') || onScreen(u) || u.behavior !== 'advance' || u.manual || u.spearhead || u.routing || u.rearming || u.rail) return false; // 6.0: not a sector's screen
  if ((u.def.id !== 'infantry' && u.def.kind !== 'vehicle') || u.def.id === 'supply_truck' || isCommander(u.def) || !u.primary) return false;
  if (world.time - u.lastFiredAt <= 10) return false;
  const s = frontById(f, u.frontId);
  return !!s && !boundOrder(s) && !inWave(s, u);
}

const speedTo = (world: World, u: Unit, d: number): number => (u.def.kind === 'infantry' && d >= HUNT.rideMinTripM ? Math.max(u.def.speed, motorSpeed(world)) : u.def.speed);

/** March-time seconds (moveScale.ts) `u` needs to reach `b`. */
function hunterEta(world: World, u: Unit, b: RoamBody): number {
  const d = dist(u.pos, b.pos);
  return marchClock(world, d / Math.max(0.5, speedTo(world, u, d))) * (u.def.kind === 'vehicle' ? HUNT.vehicleBias : 1);
}

/** Already met by our line troops? */
function met(world: World, f: Faction, b: RoamBody): boolean {
  let v = 0;
  for (const u of world.spatial.queryOwners(b.pos.x, b.pos.z, HUNT.metM, 1 << f.id)) if (u.hp > 0 && u.primary && !roamHunter(u)) v += unitValue(u);
  return v >= b.value * HUNT.ratio;
}

/** Send hunters to `b` until they are worth ratio x it: the whole group or nobody. Returns the value sent. */
function reinforce(world: World, b: Body, have: readonly Unit[], pool: Unit[], budget: number): number {
  const need = b.value * HUNT.ratio - have.reduce((a, u) => a + unitValue(u), 0);
  if (need <= 0 || need > budget) return 0;
  const cands = pool.map((u) => ({ u, eta: hunterEta(world, u, b) })).filter((c) => c.eta <= HUNT.maxEtaS).sort((x, y) => x.eta - y.eta || x.u.id - y.u.id);
  const pick: Unit[] = [];
  let v = 0;
  for (const { u } of cands) {
    if (v >= need) break;
    pick.push(u);
    v += unitValue(u);
  }
  if (v < need) return 0;
  for (const u of pick) {
    if (!claim(u, 'detach')) continue;
    u.opRole = 'hunt';
    u.opObjective = null;
    u.opTarget = { ...b.aim };
    hunts.set(u, b.id);
    pool.splice(pool.indexOf(u), 1);
  }
  return v;
}

/** Meeting point of the hunters `us` with `b`, kept while it moves less than aimMoveM. */
function withAim(world: World, enemy: number, b: Body, us: readonly Unit[]): Body {
  if (us.length === 0) return b;
  const slowest = Math.min(...us.map((u) => speedTo(world, u, dist(u.pos, b.pos))));
  const p = interceptPoint(centre(us.map((u) => u.pos)), slowest, b.pos, b.vel, likelyGoal(world, enemy, b.pos, b.vel), moveScale(world));
  const aim = dist(p, b.aim) >= HUNT.aimMoveM ? world.nav(false, 35).nearestPassable(p, 120) ?? p : b.aim;
  for (const u of us) u.opTarget = { ...aim };
  return { ...b, aim };
}

/** Hunters per body; those whose body is gone, or that rout, retreat or were taken over, go back to the line. */
function huntersByBody(b: Book, mine: readonly Unit[]): Map<number, Unit[]> {
  const groups = new Map<number, Unit[]>(b.bodies.map((x) => [x.id, []]));
  for (const u of mine) {
    if (!hunts.has(u)) continue;
    const g = groups.get(hunts.get(u)!);
    if (!g || u.opRole !== 'hunt' || u.behavior !== 'advance' || u.routing || u.manual) release(u);
    else g.push(u);
  }
  return groups;
}

/** Every thinkS (sim.step, each faction on its own tick): watch the roaming bodies and send the hunters. */
export function thinkRoamHunt(world: World, f: Faction): void {
  if ((world.tick + f.id * world.tickHz) % (HUNT.thinkS * world.tickHz) !== 0) return;
  const mine = world.unitsOf(f.id).filter((u) => u.hp > 0);
  const b = books.get(f) ?? { bodies: [], seq: 1 };
  books.set(f, b);
  const aim = huntAim(world, f);
  if (!aim) {
    for (const u of mine) if (hunts.has(u)) release(u);
    b.bodies = [];
    return;
  }
  const army = mine.reduce((a, u) => a + (u.primary && !u.fixed ? unitValue(u) : 0), 0);
  const used = new Set<number>();
  b.bodies = groupUnits(roamers(world, f.id, aim.enemy, homeRadius(world, f, aim.enemy)))
    .map((g) => trackBody(world, b, g, used)).filter((x) => x.value <= army * aim.bodyShare);
  const groups = huntersByBody(b, mine);
  const pool = mine.filter((u) => free(world, f, u));
  let budget = army * aim.share - [...groups.values()].flat().reduce((a, u) => a + unitValue(u), 0);
  for (const x of [...b.bodies].sort((p, q) => q.value - p.value || p.id - q.id)) {
    if (!met(world, f, x)) budget -= reinforce(world, x, groups.get(x.id)!, pool, budget);
  }
  b.bodies = b.bodies.map((x) => withAim(world, aim.enemy, x, mine.filter((u) => hunts.get(u) === x.id)));
}

function nearestOf(world: World, u: Unit, b: RoamBody): Unit | null {
  let best: Unit | null = null;
  let bd = Infinity;
  for (const id of b.ids) {
    const m = world.unitAlive(id);
    if (!m || !world.knows(u.owner, m)) continue;
    const d = dist(m.pos, u.pos);
    if (d < bd) { bd = d; best = m; }
  }
  return best;
}

/** Are enough of us here to go in at `b`? */
function strongHere(world: World, u: Unit, b: RoamBody): boolean {
  let v = 0;
  for (const o of world.spatial.queryOwners(u.pos.x, u.pos.z, HUNT.closeM, 1 << u.owner)) if (o.hp > 0 && o.primary && !o.routing) v += unitValue(o);
  return v >= b.value * HUNT.closeRatio;
}

/** Unit duty of a hunter (behavior.decide): to the meeting point, wait for the others near the body, close in and fight. */
export function roamHuntDuty(world: World, u: Unit): boolean {
  if (!roamHunter(u)) return false;
  const b = books.get(world.factions[u.owner])?.bodies.find((x) => x.id === hunts.get(u));
  const m = b ? nearestOf(world, u, b) : null;
  if (!b || !m) {
    release(u);
    return false;
  }
  u.status = 'status.hunting';
  selectTarget(world, u, m.pos);
  const t = world.unitAlive(u.targetId);
  if (t && dist(u.pos, t.pos) < (u.primary?.range ?? 0) * 0.85) stop(u);
  else if (dist(u.pos, m.pos) > HUNT.closeM) moveTo(world, u, groupSlot(world, u, `roam:${b.id}`, b.aim, (o) => hunts.get(o) === b.id));
  else if (strongHere(world, u, b)) moveTo(world, u, m.pos);
  else stop(u);
  return true;
}

/** Hunter `u` has a trip worth a lift truck (liftRide.offerMoveLift). */
export const huntRide = (u: Unit): boolean => roamHunter(u) && u.opTarget !== null && dist(u.pos, u.opTarget) >= HUNT.rideMinTripM;
