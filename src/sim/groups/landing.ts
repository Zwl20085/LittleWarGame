import { autoCommandActive } from '../directive';
import { approach, laneFoes } from '../naval/seaLink';
import { seaWay, nearestWater } from '../naval/seaNav';
import { putBack } from '../naval/seaLift';
import { byLand, portsOf } from '../naval/seaSupply';
import { setTask as setShipTask } from '../naval/navalExec';
import { forbidden, gunReach, harbourOf, homeWorks, isTroopShip, navyOf, shipWorth, shipsOf } from '../naval/ships';
import { placeContested, placeOwner } from '../settlements';
import { hostileMask } from '../spatial';
import { isMissile } from '../indirectTable';
import { unitValue } from '../strength';
import { enemyWorthNear } from '../theatreq';
import type { Faction, Place, Unit } from '../types';
import { dist, headingTo, type V2 } from '../vec';
import type { World } from '../world';
import { groupsOf } from './battleGroups';
import { endSentBack } from './unitContext';
import type { BattleGroup, SeaDuty } from './contracts';

/**
 * LANDINGS (docs/ARCHIPELAGO_DESIGN.md 6): whether a side lands from the sea, which battle group goes, where it goes ashore and what for. It opens
 * and ends `BattleGroup.sea`; the ship's part is naval/seaLift.ts, and the force plan gives the group the task that goes with each stage and counts it
 * nowhere else (forcePlan.ts). A landing goes for a place by the sea that the army is not at: a PORT for choice, which the sea feeds once it is taken
 * (seaLink.ts), else a town, where it lives on the stores it brought. More groups follow it there, and they go on to the places round it. When it is joined to the rest by land the group is an ordinary one again.
 */
export const LANDING = {
  /** Beaches: one every so many metres of coast; ships lie no farther off than this (m). */
  everyM: 80, offM: 175,
  /** From the beach to the place that is the goal (m). */
  nearM: 220, farM: 1000,
  /** With troops of its own this near the place the side needs no landing for it (m). */
  hereM: 220,
  /** Who counts as defending the goal, and the beach (m). Those no farther than `soonM` count for the share `soonShare`; the side's own troops there tie down `tieShare` of their worth: a landing in the back of who fights them is the best there is. */
  goalM: 450, beachM: 260, soonM: 1000, soonShare: 0.1, tieShare: 0.6,
  /** It gives a goal up when what it has to beat there is worth this many times those who go, before it has sailed and after: troops come and go, and time lost at the quay is lost. */
  dropK: 1.6, turnK: 2,
  /** A group goes when it is worth this many times what is known there, and what stood there when a landing failed (times `lessonShare`: some of it has gone). */
  odds: 1.1, lessonShare: 0.7,
  /** It is called up, and sails, from this share of its strength on (a weak one stood at the quay for minutes until it had filled up), when it lies this near the quay (m); the army has so many groups of foot besides; it comes from no farther than `comeM`. */
  strength: 0.6, readyM: 250, armyGroups: 5, comeM: 2600,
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
  /** A hostile missile launcher seen at a goal makes it worth so much more (a port: 0.8). */
  prizeV: 0.6,
  /** So many goals are looked at for a beach and a way by sea. */
  tries: 4,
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
/** What the hostile missile launchers known within `r` of `at` are worth: a prize, and no defence. */
function launchersAt(world: World, f: number, at: V2, r: number): number {
  let n = 0;
  for (const u of world.spatial.queryOwners(at.x, at.z, r, hostileMask(world, f))) if (u.hp > 0 && isMissile(u) && world.knows(f, u)) n += unitValue(u);
  return n;
}
/** What is known within `r` of `at` that would fight a landing. */
const defence = (world: World, f: number, at: V2, r: number): number => enemyWorthNear(world, f, at, r) - launchersAt(world, f, at, r);
/** What a landing for `at` has to beat: who stands there, and some of those who can soon be there, less what the side's own army keeps busy. */
function foeAt(world: World, f: number, at: V2): number {
  let own = 0;
  for (const u of world.spatial.queryOwners(at.x, at.z, LANDING.soonM, 1 << f)) if (u.hp > 0 && u.primary && !u.rail) own += unitValue(u);
  const there = defence(world, f, at, LANDING.goalM);
  const soon = defence(world, f, at, LANDING.soonM);
  return Math.max(there * 0.4, there + (soon - there) * LANDING.soonShare - own * LANDING.tieShare);
}
const foot = (world: World, f: number): BattleGroup[] => groupsOf(world, f).filter((g) => g.kind === 'infantry');

/** Has side `f` an army that can spare a group for the sea (the fleet builds no troop ship before)? */
export const hasTroops = (world: World, f: number): boolean => foot(world, f).length > LANDING.armyGroups;

/** The landings of side `f`, for the fleet: each group with its `sea` (stage, beach, off, goal, to; at stage `port` there is no ship, beach or goal yet). */
export const landingsOf = (world: World, f: number): BattleGroup[] => groupsOf(world, f).filter((g) => g.sea !== undefined);

/** Once a look, after the register: landings go on, end, begin. */
export function thinkLandings(world: World, f: Faction): void {
  if (!world.map.sea) return;
  const own = !f.isPlayer || (autoCommandActive(world, f) && navyOf(f).auto);
  for (const u of shipsOf(world, f.id)) if (isTroopShip(u) && u.ship!.aboard.length > 0 && !u.ship!.player && u.ship!.task.kind === 'hold' && portsOf(world, f.id).length === 0) bringHome(world, f, u);
  for (const g of groupsOf(world, f.id)) if (g.sea) goOn(world, f, g, g.sea, own);
  if (!own || f.besieged || f.command.homeThreat.alert || (Math.floor(world.time) + f.id) % LANDING.everyS !== 0) return;
  callUp(world, f);
  putToSea(world, f);
}

/** What a group is worth when it has filled up. */
const fullWorth = (world: World, g: BattleGroup): number => worthOf(world, g) / Math.max(LANDING.strength, Math.min(1, g.strength));
/** What could go from `quay`: those who wait at the quays, and for each troop ship beyond them the next group that would be called. */
function atSea(world: World, f: Faction, quay: V2): number {
  const wait = landingsOf(world, f.id).filter((g) => g.sea!.stage === 'port');
  const more = Math.max(1, shipsOf(world, f.id).filter((u) => isIdle(u)).length) - wait.length;
  return [...wait, ...(more > 0 ? whoGoes(world, f, quay).slice(0, more) : [])].reduce((n, g) => n + fullWorth(world, g), 0);
}

/** Is there a landing from the port `from` for who is worth `worth`: a goal with no more than `k` times that against it, a beach, a way by sea? */
function landable(world: World, f: Faction, from: Place, worth: number, k: number): boolean {
  let tried = 0;
  for (const { p, port, foe } of goalsOf(world, f)) {
    if (foe > worth * k) continue;
    if (++tried > LANDING.tries) return false;
    if (draft(world, f.id, from, p, port)) return true;
  }
  return false;
}

/** For every troop ship a group that waits by the quay (`port`), as long as there is something it could land for: called to it when the ship is laid down, it fills up there and goes when it can win. */
function callUp(world: World, f: Faction): void {
  const ships = shipsOf(world, f.id).filter(isTroopShip).length + navyOf(f).orders.filter((o) => o.unitId === 'troop_ship').length;
  if (ships === 0 || !hasTroops(world, f.id) || landingsOf(world, f.id).filter((g) => g.sea!.stage !== 'assault' && g.sea!.stage !== 'ashore').length >= ships) return;
  const from = boardingPort(world, f.id, world.hqPos(f.id));
  const quay = from && harbourOf(world, from.id)!.quay;
  const g = quay && whoGoes(world, f, quay)[0];
  if (!from || !g || !landable(world, f, from, atSea(world, f, quay), 1 / LANDING.odds)) return;
  g.sea = { stage: 'port', since: world.time, ship: -1, from: from.id, quay: { ...quay }, beach: { ...quay }, off: { ...quay }, port: false, goal: '', to: { ...quay }, held: false, byPlayer: false };
}

/** The best goal that those who are ready can win, as many of them as it takes, each with a ship of its own. */
function putToSea(world: World, f: Faction): void {
  const ready = landingsOf(world, f.id).filter((g) => g.sea!.stage === 'port' && g.strength >= LANDING.strength && g.state !== 'engaged' && dist(g.centre, g.sea!.quay) <= LANDING.readyM);
  if (ready.length === 0) return;
  const worth = new Map(ready.map((g) => [g.id, worthOf(world, g)]));
  ready.sort((a, b) => worth.get(b.id)! - worth.get(a.id)! || a.id - b.id);
  const idle = shipsOf(world, f.id).filter((u) => isIdle(u)).length;
  if (idle === 0) return;
  const all = ready.slice(0, idle).reduce((n, g) => n + worth.get(g.id)!, 0);
  let tried = 0;
  for (const { p, port, foe } of goalsOf(world, f)) {
    if (foe * LANDING.odds > all) continue;
    if (++tried > LANDING.tries) return;
    let sent = 0;
    for (const g of ready.slice(0, idle)) {
      const from = placeOf(world, g.sea!.from);
      const d = from && draft(world, f.id, from, p, port);
      const ship = d && freeShip(world, f.id, d.quay);
      if (!d || !ship) break;
      open(world, f, ship, g, d, false);
      sent += worth.get(g.id)!;
      if (sent >= foe * LANDING.odds) break;
    }
    if (sent > 0) return;
  }
}

const isIdle = (u: Unit): boolean => isTroopShip(u) && !u.ship!.player && (u.ship!.task.kind === 'port' || u.ship!.task.kind === 'hold') && u.ship!.aboard.length === 0 && u.hp >= u.def.maxHp * LANDING.fit;

/** A troop ship that lies idle, the nearest to `p`. */
function freeShip(world: World, f: number, p: V2 | null): Unit | null {
  let best: Unit | null = null;
  for (const u of shipsOf(world, f)) {
    if (isIdle(u) && (!best || (p && dist(u.pos, p) < dist(best.pos, p)))) best = u;
  }
  return best;
}

function end(world: World, g: BattleGroup): void {
  delete g.sea;
  g.stateAt = world.time;
}

/** What has happened to a landing: its end, or the next place it goes for. (The ship writes the stage: seaLift.ts.) */
function goOn(world: World, f: Faction, g: BattleGroup, d: SeaDuty, own: boolean): void {
  const boarded = d.stage === 'gather' && (world.unitAlive(d.ship)?.ship?.aboard.length ?? 0) > 0;
  if (d.stage === 'port' || d.stage === 'gather') {
    // (not begun yet: the player wants the group elsewhere, or the capital is in danger, or there is nothing to board, or nowhere)
    const port = placeOf(world, d.from);
    const home = port !== undefined && placeOwner(world, port) === f.id;
    if (g.task?.byPlayer || !home || (!d.byPlayer && (!own || f.besieged || (f.command.homeThreat.alert && !boarded))) || (d.stage === 'port' && !shipsOf(world, f.id).some(isTroopShip) && !navyOf(f).orders.some((o) => o.unitId === 'troop_ship'))) { end(world, g); return; }
    if (d.stage === 'port') {
      // (nothing is left that could be won with who else can come: back to the army. Not from aboard: a ship that turned back has them until they are ashore)
      if ((Math.floor(world.time) + f.id) % LANDING.everyS === 0 && !shipsOf(world, f.id).some((u) => isTroopShip(u) && u.ship!.aboard.some((id) => g.members.includes(id)))) {
        const all = atSea(world, f, d.quay);
        if (!landable(world, f, port, all, 1 / LANDING.odds) && !landable(world, f, port, all, LANDING.dropK)) end(world, g);
      }
      return;
    }
    // (shot to pieces at the quay: it fills up again first)
    if (g.state === 'spent' && !d.byPlayer) { putBack(world, d); return; }
  }
  const goal = placeOf(world, d.goal);
  if (!goal) { end(world, g); return; }
  const o = placeOwner(world, goal);
  const mine = o === f.id;
  const barred = !mine && o >= 0 && !world.isHostile(f.id, o); // (a pact was made with whoever holds it)
  if (d.stage === 'gather' || d.stage === 'sail') {
    const t = world.unitAlive(d.ship)?.ship?.task;
    if (t?.kind !== 'lift' || t.group !== g.id) { end(world, g); return; }
    // The place is taken, or no longer ours to put in at, or more has come to stand there than all who go for it can beat: another one, or back to the port.
    const all = landingsOf(world, f.id).reduce((n, o) => n + (o.sea!.goal === d.goal ? worthOf(world, o) : 0), 0);
    const strong = barred || !mine && !d.byPlayer && foeAt(world, f.id, d.to) > all * (d.stage === 'gather' ? LANDING.dropK : LANDING.turnK);
    if (!strong && (d.held ? mine : !mine || d.stage === 'sail')) return;
    if (d.byPlayer) { end(world, g); return; }
    if (turnTo(world, f, g, d)) return;
    if (d.stage === 'sail') world.note(f.id, 'log.landingOff', {}, 'warn');
    putBack(world, d);
    return;
  }
  if (d.stage === 'assault') return;
  // ashore
  if (g.task?.byPlayer) { end(world, g); return; }
  if (g.state === 'spent') {
    const n = navyOf(f);
    if (!d.held) n.missed[d.goal] = Math.max(n.missed[d.goal] ?? 0, defence(world, f.id, d.to, LANDING.goalM));
    end(world, g);
    return;
  }
  if (mine && !d.held) { d.held = true; delete navyOf(f).missed[d.goal]; world.note(f.id, 'log.landingTaken', { x: Math.round(d.to.x), z: Math.round(d.to.z) }, 'info'); }
  else if (!mine && d.held) d.held = false;
  if (barred) { if (!own || !goOnTo(world, f, g, d)) end(world, g); return; }
  if (!d.held) return;
  if (byLand(world, f.id, d.to) && byLand(world, f.id, g.centre)) { end(world, g); return; }
  // (two of them at one place: the stronger goes on to the next)
  const mates = landingsOf(world, f.id).filter((o) => o.sea!.stage === 'ashore' && o.sea!.held && o.sea!.goal === d.goal);
  if (own && mates.length > 1 && g.state !== 'engaged' && !mates.some((q) => q !== g && worthOf(world, q) > worthOf(world, g))) goOnTo(world, f, g, d);
}

/** On from where it stands to the next place it can take (false: there is none). */
function goOnTo(world: World, f: Faction, g: BattleGroup, d: SeaDuty): boolean {
  const next = nextPlace(world, f, g, d);
  if (!next) return false;
  d.beach = { ...g.centre };
  d.goal = next.id;
  d.to = { ...next.pos };
  d.held = false;
  d.since = world.time;
  return true;
}

/** No port is left to a side whose ship has troops aboard: they go ashore on a beach by a place of its own. */
function bringHome(world: World, f: Faction, ship: Unit): void {
  const g = groupsOf(world, f.id).find((q) => q.members.includes(ship.ship!.aboard[0]));
  if (!g || g.sea) return;
  const near = world.places.filter((p) => p.objIdx >= 0 && placeOwner(world, p) === f.id).sort((a, b) => dist(a.pos, ship.pos) - dist(b.pos, ship.pos));
  for (const p of near.slice(0, LANDING.tries)) {
    const b = beachFor(world, f.id, p.pos);
    if (!b || !seaWay(world, ship.pos, b.off, forbidden(world, f.id))) continue;
    g.sea = { stage: 'sail', since: world.time, ship: ship.id, from: '', quay: { ...b.at }, beach: { ...b.at }, off: { ...b.off }, port: false, goal: p.id, to: { ...p.pos }, held: true, byPlayer: false };
    setShipTask(world, ship, { kind: 'lift', group: g.id });
    return;
  }
}

/** The place near what a landing holds that it can take next (null: none). */
function nextPlace(world: World, f: Faction, g: BattleGroup, d: SeaDuty): Place | null {
  const w = worthOf(world, g);
  const nav = world.nav(true, 25);
  const region = nav.regionFrom(g.centre);
  let best: Place | null = null;
  let bd: number = LANDING.onM;
  for (const p of world.places) {
    const o = placeOwner(world, p);
    const r = dist(p.pos, d.to);
    if (p.objIdx < 0 || o === f.id || (o >= 0 && !world.isHostile(f.id, o)) || r >= bd || nav.regionFrom(p.pos) !== region) continue;
    if (defence(world, f.id, p.pos, LANDING.goalM) * LANDING.odds > w || landingsOf(world, f.id).some((q) => q.sea!.goal === p.id)) continue;
    bd = r;
    best = p;
  }
  return best;
}

type Draft = Pick<SeaDuty, 'from' | 'quay' | 'beach' | 'off' | 'port' | 'goal' | 'to' | 'held'>;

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
    const s = r + defence(world, f, b.at, LANDING.beachM) * 1.5;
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

interface Goal { readonly p: Place; readonly port: boolean; readonly foe: number; readonly v: number }
/**
 * What the side can land for, the best first: places the army is not at nor near, that lie by a beach; a port before a town (the sea feeds it), one the
 * enemy holds before one nobody does, few defenders before many. And what a landing already holds and has no way to by land: more follow it there.
 */
function goalsOf(world: World, f: Faction): Goal[] {
  const hq = world.hqPos(f.id);
  const his = world.factions.filter((e) => e.alive && world.isHostile(f.id, e.id)).map((e) => world.hqPos(e.id));
  const at = landingsOf(world, f.id);
  const n = navyOf(f);
  const beaches = beachesOf(world);
  const out: Goal[] = [];
  for (const p of world.places) {
    if (p.objIdx < 0) continue;
    const o = placeOwner(world, p);
    const harbour = harbourOf(world, p.id) !== null;
    const there = at.filter((g) => g.sea!.goal === p.id);
    if (o === f.id) {
      if (there.length > 0 && there.length < LANDING.through && there.some((g) => g.sea!.held) && !placeContested(world, p) && !byLand(world, f.id, p.pos)) out.push({ p, port: harbour, foe: 0, v: harbour ? 3 : 1 });
      continue;
    }
    // (who fights ashore for a place gets help; else one landing at a time goes for it)
    const help = there.length > 0 && there.length < LANDING.through && there.every((g) => g.sea!.stage === 'ashore');
    if ((o >= 0 && !world.isHostile(f.id, o)) || homeWorks(p, o) || (there.length > 0 && !help)) continue;
    const mineM = dist(p.pos, hq);
    const hisM = Math.min(...his.map((q) => dist(p.pos, q)));
    if (mineM < LANDING.homeM || mineM < hisM * LANDING.sideK || !beaches.some((b) => dist(b.at, p.pos) <= LANDING.farM)) continue;
    // (the army is there already)
    if (!help && world.spatial.findOwner(p.pos.x, p.pos.z, LANDING.hereM, 1 << f.id, (u) => u.hp > 0 && u.primary !== null) !== null) continue;
    const foe = Math.max(foeAt(world, f.id, p.pos), (n.missed[p.id] ?? 0) * LANDING.lessonShare);
    out.push({ p, port: false, foe, v: (help ? 1 : 0) + (o >= 0 ? 1 : 0.6) + (harbour ? 0.8 : 0) + (launchersAt(world, f.id, p.pos, LANDING.goalM) > 0 ? LANDING.prizeV : 0) - hisM / 6000 - foe / 1500 });
  }
  return out.sort((a, b) => b.v - a.v);
}

/** Another goal for a group on its way whose own is taken or held in strength (false: none it could win). */
function turnTo(world: World, f: Faction, g: BattleGroup, d: SeaDuty): boolean {
  const from = placeOf(world, d.from);
  const w = worthOf(world, g);
  let tried = 0;
  if (from) for (const { p, port, foe } of goalsOf(world, f)) {
    if (p.id === d.goal || foe * LANDING.odds > w) continue;
    if (++tried > LANDING.tries) break;
    const x = draft(world, f.id, from, p, port);
    if (!x) continue;
    d.beach = x.beach; d.off = x.off; d.port = x.port; d.goal = x.goal; d.to = x.to; d.held = x.held;
    return true;
  }
  return false;
}

/** The landing from port `from` for `goal` (null: no beach, or the sea is not open). */
function draft(world: World, f: number, from: Place, goal: Place, port: boolean): Draft | null {
  const h = port ? harbourOf(world, goal.id)! : null;
  const b = h ? { at: h.quay, off: h.berth } : beachFor(world, f, goal.pos);
  if (!b || !wayOpen(world, f, from.id, b.off)) return null;
  return { from: from.id, quay: { ...harbourOf(world, from.id)!.quay }, beach: { ...b.at }, off: { ...b.off }, port, goal: goal.id, to: { ...goal.pos }, held: placeOwner(world, goal) === f };
}

/** The groups that may be called to the quay, the first first: near it, in no fight and not in the main effort; who is at rest or in reserve before one that holds a quiet place. */
function whoGoes(world: World, f: Faction, quay: V2): BattleGroup[] {
  const given = f.forcePlan?.given ?? {};
  const out: { g: BattleGroup; s: number }[] = [];
  for (const g of foot(world, f.id)) {
    const row = given[g.id] ?? '';
    if (g.sea || g.task?.byPlayer || g.strength < LANDING.strength || g.state === 'engaged' || g.state === 'cut') continue;
    const spare = row === 'reserve' || row.startsWith('refit:') || row.startsWith('goal:') || row.startsWith('take:');
    if (!spare && !(row.startsWith('hold:') && row !== 'hold:-1' && (g.task?.level ?? 0) < 2)) continue;
    const s = dist(g.centre, quay) + (spare ? 0 : 900);
    if (s < LANDING.comeM) out.push({ g, s });
  }
  return out.sort((a, b) => a.s - b.s || a.g.id - b.g.id).map((x) => x.g);
}

/** It begins. (To a place a landing holds already it goes to hold.) */
function open(world: World, f: Faction, ship: Unit, g: BattleGroup, d: Draft, byPlayer: boolean): void {
  g.sea = { ...d, stage: 'gather', since: world.time, ship: ship.id, byPlayer };
  setShipTask(world, ship, { kind: 'lift', group: g.id });
  world.note(f.id, d.held ? 'log.landingMore' : 'log.landingPlan', { x: Math.round(d.to.x), z: Math.round(d.to.z) }, 'info');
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
  const nav = world.nav(true, 25);
  if (beach) for (const p of world.places) { const o = placeOwner(world, p); if (p.objIdx >= 0 && o !== f.id && nav.regionFrom(p.pos) === nav.regionFrom(beach.at) && (o < 0 || world.isHostile(f.id, o)) && (!goal || dist(p.pos, beach.at) < dist(goal.pos, beach.at))) goal = p; }
  if (!beach || !goal) return 'NO_BEACH';
  const loaded = by && by.ship!.aboard.length > 0 ? by : null;
  const from = boardingPort(world, f.id, at) ?? portsOf(world, f.id)[0] ?? null;
  if (!from && !loaded) return 'NO_PORT';
  const h = from ? harbourOf(world, from.id)! : null;
  const quay = h?.quay ?? beach.at;
  const g = loaded ? groupsOf(world, f.id).find((q) => q.members.includes(loaded.ship!.aboard[0])) ?? null : chosen(world, f, quay, unitIds);
  if (!g) return 'NO_FORCE';
  const ship = by ?? freeShip(world, f.id, quay);
  if (!ship || (!loaded && ship.ship!.task.kind === 'lift')) return 'NO_SHIP';
  if (!seaWay(world, loaded ? loaded.pos : h!.berth, beach.off, never)) return 'NO_WAY';
  // (his newest order: what he had told them before is over)
  for (const id of g.members) { const u = world.unitAlive(id); if (u) { u.manual = null; u.queue = []; endSentBack(u); } }
  g.task = null;
  open(world, f, ship, g, { from: from?.id ?? '', quay: { ...quay }, beach: { ...beach.at }, off: { ...beach.off }, port: false, goal: goal.id, to: { ...goal.pos }, held: false }, true);
  if (loaded) g.sea!.stage = 'sail';
  return null;
}

/** The group the player means: that of his chosen units, or the free group of foot nearest the quay. */
function chosen(world: World, f: Faction, quay: V2, unitIds: readonly number[]): BattleGroup | null {
  const free = groupsOf(world, f.id).filter((g) => (!g.sea || g.sea.stage === 'port') && (g.kind === 'infantry' || g.kind === 'armour'));
  if (unitIds.length > 0) return free.find((g) => g.members.some((id) => unitIds.includes(id))) ?? null;
  const waits = free.find((g) => g.sea);
  if (waits) return waits;
  let best: BattleGroup | null = null;
  for (const g of free) if (g.kind === 'infantry' && !g.task?.byPlayer && g.state !== 'engaged' && g.state !== 'cut' && g.state !== 'spent' && (!best || dist(g.centre, quay) < dist(best.centre, quay))) best = g;
  return best;
}

/** The player calls it off: who has not landed yet comes back. */
export function cancelLanding(world: World, f: Faction, groupId: number): boolean {
  const g = groupsOf(world, f.id).find((q) => q.id === groupId);
  if (!g?.sea || g.sea.stage === 'port' || g.sea.stage === 'assault') return false;
  end(world, g);
  return true;
}
