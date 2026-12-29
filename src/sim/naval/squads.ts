import type { Faction, Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import type { Danger } from './seaNav';
import { nearestWater, sameSea, seaMiles } from './seaNav';
import { friendWithin } from '../shellFire';
import { batteryAgainst, isSubmarine, navyOf, ownWorth, shipWorth, type Squad } from './ships';
import { spotterOf } from './shipAir';
import { fairGame } from '../pactRules';
import { shoreMarks, type Mark } from './shore';
import { placeOwner } from '../settlements';

/**
 * SQUADRONS (docs/NAVAL_DESIGN.md 2.6): the battleships of a side with destroyers round them, sailing and fighting as one. `ships[0]` leads: the
 * fleet command (fleetPlan.ts) gives her the task, the others have the task `form`. Destroyers left over sail alone: with the trade, and as raiders.
 */
export const SQUAD = {
  /** Battleships and destroyers in one squadron at most, and squadrons without a battleship from so many destroyers on. */
  big: 2, small: 4, carriers: 1, least: 2,
  /** Ships together worth this much go in under the guns of a battery and silence it. */
  bold: 1.7,
  /** This share of the destroyers sails alone (rounded up). */
  alone: 0.25,
  /** Ships astern of one another (m); the screen: distance from the lead ship and bearings from her bow (rad). */
  sternM: 205, screenM: 235, screen: [0.75, -0.75, 1.9, -1.9] as readonly number[],
  /** The lead ship waits for a ship of her line that is farther off than this (m), at this pace, at half of it beyond 1.6 times that; one farther than `lostK` times it follows by herself. */
  lagM: 380, lagPace: 0.5, lostK: 4,
  /** Off the coast she shells, a squadron goes to and fro this far each way (m), at this pace. */
  beatM: 260, beatPace: 0.5,
  /** What stands this near a beach or the goal of a landing of ours (m) is worth so much more to shell. */
  beachM: 450, beachMul: 4,
} as const;

/** Forms the squadrons anew after what has happened: who is gone, sunk, sent home (`fit`: not) or under the player's orders leaves; who is free joins. */
export function formSquads(world: World, f: Faction, ships: readonly Unit[], fit: (u: Unit) => boolean): void {
  const n = navyOf(f);
  const free = new Set<number>();
  for (const u of ships) if (!u.ship!.player && fit(u)) free.add(u.id);
  const typeOf = (id: number): string => world.unitAlive(id)?.def.arm ?? '';
  const big = (id: number): boolean => typeOf(id) === 'battleship';
  for (const q of n.squads) q.ships = q.ships.filter((id) => free.delete(id));
  // (a carrier does not lead: without a battleship before her she goes home)
  n.squads = n.squads.filter((q) => q.ships.some(big) || (q.ships.length >= SQUAD.least && typeOf(q.ships[0]) === 'destroyer' && !q.ships.some((id) => typeOf(id) === 'carrier')));
  const inSquad = new Set<number>();
  for (const q of n.squads) for (const id of q.ships) inSquad.add(id);
  for (const u of ships) if (!u.ship!.player && fit(u) && !inSquad.has(u.id)) free.add(u.id);
  const put = (id: number, room: (q: Squad) => boolean): boolean => {
    const u = world.unitAlive(id)!;
    let best: Squad | null = null;
    let bs = Infinity;
    for (const q of n.squads) {
      const l = world.unitAlive(q.ships[0]);
      if (!l || !room(q)) continue;
      const s = dist(l.pos, u.pos) + 1500 * q.ships.length;
      if (s < bs) { bs = s; best = q; }
    }
    if (!best) return false;
    // (battleships before destroyers: the first of them leads)
    if (big(id)) best.ships.splice(best.ships.filter(big).length, 0, id); else best.ships.push(id);
    free.delete(id);
    return true;
  };
  for (const id of [...free]) if (big(id) && !put(id, (q) => q.ships.filter(big).length < SQUAD.big)) { n.squads.push({ id: n.seq++, ships: [id] }); free.delete(id); }
  for (const id of [...free]) if (typeOf(id) === 'carrier') put(id, (q) => q.ships.some(big) && q.ships.filter((k) => typeOf(k) === 'carrier').length < SQUAD.carriers);
  // Destroyers: some for the trade and to raid, the others round the big ships; without any of those, a flotilla of their own.
  // (those that escort a ship stay with her, and are of those that sail alone)
  const escorts = (id: number): boolean => world.unitAlive(id)!.ship!.task.kind === 'escort';
  const loose = [...free].filter((id) => typeOf(id) === 'destroyer' && !escorts(id));
  let over = loose.length - Math.max(0, Math.ceil(ships.filter((u) => u.def.arm === 'destroyer').length * SQUAD.alone) - [...free].filter((id) => typeOf(id) === 'destroyer' && escorts(id)).length);
  for (const id of loose) {
    if (over <= 0) break;
    if (put(id, (q) => q.ships.filter((k) => typeOf(k) === 'destroyer').length < SQUAD.small)) over--;
  }
  if (n.squads.length === 0 && over >= SQUAD.least) n.squads.push({ id: n.seq++, ships: loose.slice(0, Math.min(over, SQUAD.small)) });
}

export const squadOf = (f: Faction, id: number): Squad | null => navyOf(f).squads.find((q) => q.ships.includes(id)) ?? null;

/** The weight of a ship and those that sail with her. */
export function squadWorth(world: World, f: Faction, u: Unit): number {
  const q = squadOf(f, u.id);
  return q ? q.ships.reduce((a, id) => { const o = world.unitAlive(id); return a + (o ? shipWorth(o) : 0); }, 0) : ownWorth(world, f.id, u.pos, 700);
}

/** Batteries of hostile ports and what the side sees on land (shore.ts), as marks. */
export function landMarks(world: World, f: number, batteryWorth: number): Mark[] {
  const out: Mark[] = [];
  for (const h of world.map.sea?.harbours ?? []) {
    const p = world.places.find((q) => q.id === h.place)!;
    if (fairGame(world, f, placeOwner(world, p)) && batteryAgainst(world, f, p, placeOwner(world, p))) out.push({ at: h.quay, worth: batteryWorth, fixed: true, seen: true, truck: false });
  }
  out.push(...shoreMarks(world, f));
  return out;
}

/** A station this far off by sea counts for half, one twice as far for a fifth (m). */
const STATION_FAR_M = 1500;
export interface Station { readonly from: V2; readonly at: V2; readonly worth: number }

/** Where ship `u` (with her squadron) lies best to shell the coast: the water from which the most lies in reach, fighting troops of our own near it above all; null: nothing worth it. */
export function bestStation(world: World, u: Unit, marks: readonly Mark[], hot: readonly Danger[], o: { least: number; beaches: readonly V2[]; frontMul: number; frontM: number; far: number; barred: (a: V2, b: V2) => boolean; taken: readonly V2[] }): Station | null {
  const w = u.primary!;
  const flies = spotterOf(world, u) !== null;
  const clear = marks.filter((k) => (k.seen || flies) && !friendWithin(world, u.owner, k.at, w.blastRadius + 40, true));
  const worth = clear.map((k) => k.worth * (o.beaches.some((b) => dist(b, k.at) < SQUAD.beachM) ? SQUAD.beachMul : 1) * (world.spatial.findOwner(k.at.x, k.at.z, o.frontM, 1 << u.owner, (q) => q.hp > 0 && q.primary !== null) !== null ? o.frontMul : 1));
  const call = clear.map((k, i) => worth[i] / (1 + (seaMiles(world, k.at, u.pos) / STATION_FAR_M) ** 2));
  const order = clear.map((_, i) => i).filter((i) => clear[i].fixed || dist(clear[i].at, u.pos) < o.far).sort((a, b) => call[b] - call[a]);
  let best: Station | null = null;
  let bs = 0;
  let tried = 0;
  const done: V2[] = [];
  for (const i of order) {
    if (tried >= 5) break;
    const at = clear[i].at;
    if (done.some((q) => dist(q, at) < 350)) continue;
    done.push(at);
    tried++;
    // (well inside the reach of the guns where the water is deep enough: then more of the land behind lies in reach too)
    const near = (share: number): V2 | null => nearestWater(world, at, w.range * share, 40, (q) => dist(q, at) > w.range * 0.4 && sameSea(world, u.pos, q) && !hot.some((d) => dist(d.pos, q) < d.r) && !(u.ship!.noShot && dist(u.ship!.noShot, q) < 300));
    const from = near(0.92);
    if (!from || o.barred(u.pos, from) || o.taken.some((t) => dist(t, from) < 500)) continue;
    let sum = 0;
    for (let k = 0; k < clear.length; k++) if (dist(clear[k].at, from) <= w.range * 0.95) sum += worth[k];
    // (the way there is time without a shot: a far place must be worth it)
    const v = sum / (1 + (seaMiles(world, from, u.pos) / STATION_FAR_M) ** 2);
    if (v >= o.least && v > bs) { bs = v; best = { from, at, worth: sum }; }
  }
  return best;
}

/** What is left to shell from `from`. */
export const reachable = (world: World, u: Unit, from: V2, marks: readonly Mark[]): Mark[] => marks.filter((k) => (k.seen || spotterOf(world, u) !== null) && dist(k.at, from) <= u.primary!.range * 0.95);

/** The line of a hostile port or of the coast a ship goes to and fro on: the ends of her beat round `from`, abeam of `at`. */
export function beat(world: World, from: V2, at: V2, hot: readonly Danger[]): [V2, V2] {
  const d = Math.max(1, dist(from, at));
  const nx = -(at.z - from.z) / d;
  const nz = (at.x - from.x) / d;
  const end = (s: number): V2 => nearestWater(world, { x: from.x + nx * s, z: from.z + nz * s }, 170, 40, (q) => dist(q, from) < SQUAD.beatM * 1.3 && sameSea(world, from, q) && !hot.some((h) => dist(h.pos, q) < h.r)) ?? from;
  return [end(SQUAD.beatM), end(-SQUAD.beatM)];
}

/**
 * THE SEA FOR THOSE WHO WOULD LAND (the landing asks): is the way free of known hostile ships that outweigh ours near it?
 */
export function seaHeld(world: World, f: number, path: readonly V2[], r = 900): boolean {
  const near = (p: V2): boolean => path.some((q) => dist(p, q) < r);
  let foe = 0;
  let own = 0;
  for (const u of world.ships) {
    if (u.hp <= 0 || !u.primary) continue;
    if (u.owner === f) { if (near(u.pos)) own += shipWorth(u); continue; }
    if (!world.isHostile(f, u.owner)) continue;
    const at = world.knows(f, u) ? u.pos : world.lastSeen[f]?.get(u.id)?.pos;
    if (at && near(at)) foe += shipWorth(u);
  }
  return own >= foe;
}

/** ... and has the fleet done what it can for the landing at `at`: a warship lies in reach of it, and nothing it sees near the beach is left to shell, or it is firing now? */
export function shelled(world: World, f: number, at: V2, r = 260): boolean {
  const lies = world.ships.filter((u) => u.owner === f && u.hp > 0 && u.primary && !isSubmarine(u) && dist(u.pos, at) <= u.primary.range * 0.95);
  if (lies.length === 0) return false;
  return lies.some((u) => world.time - u.lastFiredAt < u.primary!.interval * 2) || !shoreMarks(world, f).some((k) => k.seen && dist(k.at, at) < r);
}

