import { autoCommandActive } from '../directive';
import { approach, laneFoes } from '../naval/seaLink';
import { seaWay, nearestWater } from '../naval/seaNav';
import { byLand, portsOf } from '../naval/seaSupply';
import { setTask as setShipTask } from '../naval/navalExec';
import { forbidden, gunReach, harbourOf, homeWorks, isTroopShip, navyOf, shipWorth, shipsOf } from '../naval/ships';
import { placeContested, placeOwner } from '../settlements';
import { unitValue } from '../strength';
import { enemyNear } from '../theatreq';
import type { Faction, Place, Unit } from '../types';
import { dist, headingTo, type V2 } from '../vec';
import type { World } from '../world';
import { groupsOf } from './battleGroups';
import type { BattleGroup, SeaDuty } from './contracts';

/**
 * LANDINGS (docs/ARCHIPELAGO_DESIGN.md 6): whether a side lands from the sea, which battle group goes, where it goes ashore and what for. It opens
 * and ends `BattleGroup.sea`; the ship's part is naval/seaLift.ts, and the force plan gives the group the task that goes with each stage and counts it
 * nowhere else (forcePlan.ts). A landing goes for a PORT the army cannot get at by land: once it is taken the sea feeds it (seaLink.ts), more groups can
 * follow through it, and they go on from there to the places round it. When it is joined to the rest by land the group is an ordinary one again.
 */
export const LANDING = {
  /** Beaches: one every so many metres of coast; ships lie no farther off than this (m). */
  everyM: 80, offM: 175,
  /** From the beach to the port that is the goal (m). */
  nearM: 220, farM: 1000,
  /** Who counts as defending the goal, and the beach (m). */
  goalM: 550, beachM: 260,
  /** A group goes when it is worth this many times what is known there, and what stood there when a landing failed (times `lessonShare`: some of it has gone). */
  odds: 1.5, lessonShare: 0.7,
  /** It is at this share of its strength; the army has so many groups of foot besides; it stands no farther than this from the quay (m). */
  strength: 0.7, armyGroups: 4, comeM: 2600,
  /** No goal nearer to the own capital than this (m), nor much nearer to it than to the enemy's: the army walks there. */
  homeM: 1300, sideK: 0.7,
  /** Hostile warships known on the way are borne up to this share of the side's own. */
  seaShare: 0.6,
  /** Groups that go in through one captured port at the most; how far from it they go on (m). */
  through: 3, onM: 1300,
  /** The player's click is this near a beach at the most (m). */
  clickM: 320,
  /** A troop ship is fit from this share of its strength on. */
  fit: 0.7,
  /** Looks (seconds) between two searches for a landing while a ship lies idle. */
  everyS: 5,
} as const;

export interface Beach { readonly at: V2; readonly off: V2 }
const kept = new WeakMap<object, readonly Beach[]>();

/** The beaches of the map: dry ground men and vehicles can walk off, with water for a ship close by. Found once for a map. */
export function beachesOf(world: World): readonly Beach[] {
  const sea = world.map.sea;
  if (!sea) return [];
  const had = kept.get(sea);
  if (had) return had;
  const t = world.terrain;
  const nav = world.nav(true, 25);
  const out: Beach[] = [];
  for (let z = 24; z < t.depth; z += 16) for (let x = 24; x < t.width; x += 16) {
    const m = t.shoreM(x, z);
    if (m < 4 || m > 18) continue;
    const at = { x, z };
    if (!nav.passable(at) || out.some((b) => Math.abs(b.at.x - x) < LANDING.everyM && Math.abs(b.at.z - z) < LANDING.everyM && dist(b.at, at) < LANDING.everyM)) continue;
    const off = nearestWater(world, at, LANDING.offM, 24);
    if (!off) continue;
    // (nothing but water between them, and firm ground behind)
    const a = headingTo(off, at);
    const L = dist(off, at);
    let clear = true;
    for (let s = 0; s < L - 24 && clear; s += 8) clear = t.isSea(off.x + Math.cos(a) * s, off.z + Math.sin(a) * s);
    if (clear && nav.passable({ x: x + Math.cos(a) * 60, z: z + Math.sin(a) * 60 })) out.push({ at, off });
  }
  kept.set(sea, out);
  return out;
}

const placeOf = (world: World, id: string): Place | undefined => world.places.find((p) => p.id === id);
const worthOf = (world: World, g: BattleGroup): number => { let n = 0; for (const id of g.members) { const u = world.unitAlive(id); if (u) n += unitValue(u); } return n; };
const foot = (world: World, f: number): BattleGroup[] => groupsOf(world, f).filter((g) => g.kind === 'infantry');

/** Has side `f` an army that can spare a group for the sea (the fleet builds no troop ship before)? */
export const hasTroops = (world: World, f: number): boolean => foot(world, f).length > LANDING.armyGroups;

/** The landings of side `f`, for the fleet: each group with its `sea` (stage, beach, off, goal, to). */
export const landingsOf = (world: World, f: number): BattleGroup[] => groupsOf(world, f).filter((g) => g.sea !== undefined);

/** Once a look, after the register: landings go on, end, begin. */
export function thinkLandings(world: World, f: Faction): void {
  if (!world.map.sea) return;
  for (const g of groupsOf(world, f.id)) if (g.sea) goOn(world, f, g, g.sea);
  if (f.besieged || f.command.homeThreat.alert || (f.isPlayer && !autoCommandActive(world, f)) || (Math.floor(world.time) + f.id) % LANDING.everyS !== 0) return;
  const ship = freeShip(world, f.id, null);
  if (!ship) return;
  const plan = nextLanding(world, f);
  if (plan) open(world, f, ship, plan.g, plan.d, false);
}

/** A troop ship that lies idle, the nearest to `p`. */
function freeShip(world: World, f: number, p: V2 | null): Unit | null {
  let best: Unit | null = null;
  for (const u of shipsOf(world, f)) {
    if (!isTroopShip(u) || u.ship!.player || (u.ship!.task.kind !== 'port' && u.ship!.task.kind !== 'hold') || u.ship!.aboard.length > 0 || u.hp < u.def.maxHp * LANDING.fit) continue;
    if (!best || (p && dist(u.pos, p) < dist(best.pos, p))) best = u;
  }
  return best;
}

function end(world: World, g: BattleGroup): void {
  delete g.sea;
  g.stateAt = world.time;
}

/** What has happened to a landing: its end, or the next place it goes for. (The ship writes the stage: seaLift.ts.) */
function goOn(world: World, f: Faction, g: BattleGroup, d: SeaDuty): void {
  const goal = placeOf(world, d.goal);
  const ship = world.unitAlive(d.ship);
  if (!goal) { end(world, g); return; }
  const mine = placeOwner(world, goal) === f.id;
  if (d.stage === 'gather' || d.stage === 'sail') {
    const t = ship?.ship?.task;
    const lost = !ship || t?.kind !== 'lift' || t.group !== g.id;
    // (not begun yet: the player wants the group elsewhere, the capital is in danger, the place is taken, or no longer ours to go to)
    const off = d.stage === 'gather' && (!!g.task?.byPlayer || (f.besieged && !d.byPlayer) || mine !== d.port || g.strength < LANDING.strength / 2
      // (more has come to stand there than the group is worth: it does not put to sea)
      || (!d.port && !d.byPlayer && enemyNear(world, f.id, d.to, LANDING.goalM) > worthOf(world, g)));
    if (lost || off) end(world, g);
    return;
  }
  if (d.stage === 'assault') return;
  // ashore
  if (g.task?.byPlayer) { end(world, g); return; }
  if (g.state === 'spent') {
    const n = navyOf(f);
    if (!d.held) n.missed[d.goal] = Math.max(n.missed[d.goal] ?? 0, enemyNear(world, f.id, d.to, LANDING.goalM));
    end(world, g);
    return;
  }
  if (mine && !d.held) { d.held = true; delete navyOf(f).missed[d.goal]; world.note(f.id, 'log.landingTaken', { x: Math.round(d.to.x), z: Math.round(d.to.z) }, 'info'); }
  else if (!mine && d.held) d.held = false;
  if (!d.held) return;
  if (byLand(world, f.id, d.to) && byLand(world, f.id, g.centre)) { end(world, g); return; }
  // (two of them at one place: the stronger goes on to the next)
  const mates = landingsOf(world, f.id).filter((o) => o.sea!.stage === 'ashore' && o.sea!.held && o.sea!.goal === d.goal);
  if (mates.length < 2 || g.state === 'engaged' || mates.some((o) => o !== g && worthOf(world, o) > worthOf(world, g))) return;
  const next = nextPlace(world, f, g, d);
  if (!next) return;
  d.beach = { ...g.centre };
  d.goal = next.id;
  d.to = { ...next.pos };
  d.held = false;
  d.since = world.time;
}

/** The place near what a landing holds that it can take next (null: none). */
function nextPlace(world: World, f: Faction, g: BattleGroup, d: SeaDuty): Place | null {
  const w = worthOf(world, g);
  let best: Place | null = null;
  let bd: number = LANDING.onM;
  for (const p of world.places) {
    const o = placeOwner(world, p);
    const r = dist(p.pos, d.to);
    if (p.objIdx < 0 || o === f.id || (o >= 0 && !world.isHostile(f.id, o)) || r >= bd) continue;
    if (enemyNear(world, f.id, p.pos, LANDING.goalM) * LANDING.odds > w || landingsOf(world, f.id).some((q) => q.sea!.goal === p.id)) continue;
    bd = r;
    best = p;
  }
  return best;
}

type Draft = Pick<SeaDuty, 'from' | 'quay' | 'beach' | 'off' | 'port' | 'goal' | 'to'>;

/** Where its groups board: an open port that is joined to the capital by land, the nearest to `to`. */
function boardingPort(world: World, f: number, to: V2): Place | null {
  let best: Place | null = null;
  for (const p of portsOf(world, f)) if (byLand(world, f, p.pos) && approach(world, f, f, p.id) < 2 && (!best || dist(p.pos, to) < dist(best.pos, to))) best = p;
  return best;
}

/** The beach for a landing near `to`: not under a battery or a home port, the enemy known there and the walk from it the least. */
function beachFor(world: World, f: number, to: V2): Beach | null {
  const never = forbidden(world, f);
  const guns: { p: V2; r: number }[] = [];
  for (const h of world.map.sea!.harbours) { const p = placeOf(world, h.place)!; const o = placeOwner(world, p); if (o >= 0 && world.isHostile(f, o) && !homeWorks(p, o)) guns.push({ p: h.quay, r: gunReach(world, p, o) + 30 }); }
  const nav = world.nav(true, 25);
  const region = nav.regionFrom(to);
  let best: Beach | null = null;
  let bs = Infinity;
  for (const b of beachesOf(world)) {
    const r = dist(b.at, to);
    if (r < LANDING.nearM || r > LANDING.farM || never.some((q) => dist(q.pos, b.off) < q.r) || guns.some((q) => dist(q.p, b.off) < q.r)) continue;
    const s = r + enemyNear(world, f, b.at, LANDING.beachM) * 4;
    if (s < bs && nav.regionFrom(b.at) === region) { bs = s; best = b; }
  }
  return best;
}

/** Is the way by sea open: is there one, and are the hostile warships known on it few against the side's own? */
function wayOpen(world: World, f: number, from: string, off: V2): boolean {
  const path = seaWay(world, harbourOf(world, from)!.berth, off, forbidden(world, f));
  if (!path) return false;
  const foes = laneFoes(world, f, path).reduce((n, u) => n + shipWorth(u), 0);
  return foes <= LANDING.seaShare * shipsOf(world, f).reduce((n, u) => n + (u.primary ? shipWorth(u) : 0), 0);
}

/** The best landing the side can make now, and who makes it. */
function nextLanding(world: World, f: Faction): { g: BattleGroup; d: Draft } | null {
  if (!hasTroops(world, f.id)) return null;
  const hq = world.hqPos(f.id);
  const his = world.factions.filter((e) => e.alive && world.isHostile(f.id, e.id)).map((e) => world.hqPos(e.id));
  const at = landingsOf(world, f.id);
  const n = navyOf(f);
  const goals: { p: Place; port: boolean; foe: number; v: number }[] = [];
  for (const h of world.map.sea!.harbours) {
    const p = placeOf(world, h.place)!;
    const o = placeOwner(world, p);
    const mates = at.filter((g) => g.sea!.goal === p.id || (g.sea!.stage === 'ashore' && dist(g.sea!.to, p.pos) <= LANDING.onM)).length;
    if (o === f.id) {
      // (a port a landing has taken: more go in through it)
      if (mates > 0 && mates < LANDING.through && at.some((g) => g.sea!.goal === p.id && g.sea!.held) && !placeContested(world, p) && !byLand(world, f.id, p.pos)) goals.push({ p, port: true, foe: 0, v: 2 });
      continue;
    }
    if ((o >= 0 && !world.isHostile(f.id, o)) || homeWorks(p, o) || mates > 0) continue;
    const mineM = dist(p.pos, hq);
    const hisM = Math.min(...his.map((q) => dist(p.pos, q)));
    if (mineM < LANDING.homeM || mineM < hisM * LANDING.sideK) continue;
    // (the army is there already)
    if (world.spatial.findOwner(p.pos.x, p.pos.z, LANDING.goalM, 1 << f.id, (u) => u.hp > 0 && u.primary !== null) !== null) continue;
    const foe = Math.max(enemyNear(world, f.id, p.pos, LANDING.goalM), (n.missed[p.id] ?? 0) * LANDING.lessonShare);
    goals.push({ p, port: false, foe, v: (o >= 0 ? 1 : 0.6) - hisM / 6000 - foe / 1500 });
  }
  goals.sort((a, b) => b.v - a.v);
  for (const { p, port, foe } of goals.slice(0, 3)) {
    const from = boardingPort(world, f.id, p.pos);
    const g = from && whoGoes(world, f, harbourOf(world, from.id)!.quay, foe);
    if (!from || !g) continue;
    const d = draft(world, f.id, from, p, port);
    if (d) return { g, d };
  }
  return null;
}

/** The landing from port `from` for `goal` (null: no beach, or the sea is not open). */
function draft(world: World, f: number, from: Place, goal: Place, port: boolean): Draft | null {
  const quay = harbourOf(world, from.id)!.quay;
  const h = port ? harbourOf(world, goal.id)! : null;
  const b = h ? { at: h.quay, off: h.berth } : beachFor(world, f, goal.pos);
  if (!b || !wayOpen(world, f, from.id, b.off)) return null;
  return { from: from.id, quay: { ...quay }, beach: { ...b.at }, off: { ...b.off }, port, goal: goal.id, to: { ...goal.pos } };
}

/** The group for it: fit, not in a fight nor in the main effort, near the quay; the reserve before one that holds. */
function whoGoes(world: World, f: Faction, quay: V2, foe: number): BattleGroup | null {
  const given = f.forcePlan?.given ?? {};
  let best: BattleGroup | null = null;
  let bs: number = LANDING.comeM;
  for (const g of foot(world, f.id)) {
    const row = given[g.id] ?? '';
    if (g.sea || g.task?.byPlayer || g.strength < LANDING.strength || g.state === 'engaged' || g.state === 'spent' || g.state === 'cut' || (f.forcePlan?.refit ?? {})[g.id]) continue;
    const spare = row === 'reserve' || row.startsWith('goal:') || row.startsWith('take:');
    if (!spare && !(row.startsWith('hold:') && row !== 'hold:-1' && (g.task?.level ?? 0) < 2)) continue;
    const s = dist(g.centre, quay) + (spare ? 0 : 900);
    if (s < bs && worthOf(world, g) >= foe * LANDING.odds) { bs = s; best = g; }
  }
  return best;
}

function open(world: World, f: Faction, ship: Unit, g: BattleGroup, d: Draft, byPlayer: boolean): void {
  g.sea = { ...d, stage: 'gather', since: world.time, ship: ship.id, held: d.port, byPlayer };
  setShipTask(world, ship, { kind: 'lift', group: g.id });
  world.note(f.id, d.port ? 'log.landingMore' : 'log.landingPlan', { x: Math.round(d.to.x), z: Math.round(d.to.z) }, 'info');
}

export type LandingRefusal = 'NO_SHIP' | 'NO_PORT' | 'NO_FORCE' | 'NO_BEACH' | 'NO_WAY';
/**
 * THE PLAYER LANDS a group (the one `unitIds` names, else the nearest that is free; if his ship `by` has troops aboard, those) on the coast at `at`. It
 * goes for the place nearest the beach that is not his.
 */
export function orderLanding(world: World, f: Faction, at: V2, unitIds: readonly number[], by: Unit | null): LandingRefusal | null {
  const never = forbidden(world, f.id);
  let beach: Beach | null = null;
  for (const b of beachesOf(world)) if (dist(b.at, at) <= LANDING.clickM && !never.some((q) => dist(q.pos, b.off) < q.r) && (!beach || dist(b.at, at) < dist(beach.at, at))) beach = b;
  let goal: Place | null = null;
  if (beach) for (const p of world.places) { const o = placeOwner(world, p); if (p.objIdx >= 0 && o !== f.id && (o < 0 || world.isHostile(f.id, o)) && (!goal || dist(p.pos, beach.at) < dist(goal.pos, beach.at))) goal = p; }
  if (!beach || !goal) return 'NO_BEACH';
  const from = boardingPort(world, f.id, at) ?? portsOf(world, f.id)[0] ?? null;
  if (!from) return 'NO_PORT';
  const quay = harbourOf(world, from.id)!.quay;
  const loaded = by && by.ship!.aboard.length > 0 ? by : null;
  const g = loaded ? groupsOf(world, f.id).find((q) => q.members.includes(loaded.ship!.aboard[0])) ?? null : chosen(world, f, quay, unitIds);
  if (!g) return 'NO_FORCE';
  const ship = by ?? freeShip(world, f.id, quay);
  if (!ship || (!loaded && ship.ship!.task.kind === 'lift')) return 'NO_SHIP';
  if (!seaWay(world, loaded ? loaded.pos : harbourOf(world, from.id)!.berth, beach.off, never)) return 'NO_WAY';
  g.task = null;
  open(world, f, ship, g, { from: from.id, quay: { ...quay }, beach: { ...beach.at }, off: { ...beach.off }, port: false, goal: goal.id, to: { ...goal.pos } }, true);
  if (loaded) g.sea!.stage = 'sail';
  return null;
}

/** The group the player means: that of his chosen units, or the free group of foot nearest the quay. */
function chosen(world: World, f: Faction, quay: V2, unitIds: readonly number[]): BattleGroup | null {
  const free = groupsOf(world, f.id).filter((g) => !g.sea && (g.kind === 'infantry' || g.kind === 'armour'));
  if (unitIds.length > 0) return free.find((g) => g.members.some((id) => unitIds.includes(id))) ?? null;
  let best: BattleGroup | null = null;
  for (const g of free) if (g.kind === 'infantry' && !g.task?.byPlayer && g.state !== 'engaged' && g.state !== 'cut' && g.state !== 'spent' && (!best || dist(g.centre, quay) < dist(best.centre, quay))) best = g;
  return best;
}

/** The player calls it off: who has not landed yet comes back. */
export function cancelLanding(world: World, f: Faction, groupId: number): boolean {
  const g = groupsOf(world, f.id).find((q) => q.id === groupId);
  if (!g?.sea || g.sea.stage === 'assault') return false;
  end(world, g);
  return true;
}
