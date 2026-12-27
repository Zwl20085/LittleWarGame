import { isSupplyTruck } from '../formulas';
import { armyScale, placeContested, placeOwner, stockCap } from '../settlements';
import { linkedAt, readCell, supplyField } from '../supplyField';
import type { Faction, Place, Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { approach, laneFoes } from './seaLink';
import { seaWay, type Danger } from './seaNav';
import { gunReach, harbourOf, homeWorks, isSupplyShip, knownShips, navyOf, shipsOf, type Lane } from './ships';

/**
 * SUPPLY BY SEA (docs/NAVAL_DESIGN.md 2.4). A ship takes stock and loaded trucks in a port that is joined to the capital by land and lands both
 * in a port that needs them. What it lands goes into the ordinary stock of the place; the trucks are ordinary trucks. This file says which
 * lanes there are and what a ship takes and gives; who sails where is navalExec.ts.
 */
export const SEA_SUPPLY = {
  /** Cargo of a ship (SP for each 1 of army scale), and the seconds it takes to load or land it. */
  cargoK: 12, handleS: 30,
  /** Trucks a ship carries; a piece of ground cut off by land is sent trucks until it has one for this many units, `trucksMin` at least. */
  trucks: 4, unitsPerTruck: 10, trucksMin: 4, pair: 2, nearM: 450,
  /** A ship leaves this share of its source's room there, and sails with this share of a full load at least. */
  leaveShare: 0.3, sailShare: 0.3,
  /** A port joined by land is worth a lane when its stock is under `lowShare` and it lies this far from the capital (m). */
  lowShare: 0.6, farM: 800,
  /** Trucks called to the quay come from this near (m); the ship waits this long for them at the most (s). */
  callM: 2000, waitS: 150, boardM: 45,
} as const;

export const shipCapacity = (world: World): number => SEA_SUPPLY.cargoK * armyScale(world);

/** Ports side `f` holds undisputed. */
export function portsOf(world: World, f: number): Place[] {
  const out: Place[] = [];
  for (const h of world.map.sea?.harbours ?? []) {
    const p = world.places.find((q) => q.id === h.place);
    if (p && placeOwner(world, p) === f && !placeContested(world, p)) out.push(p);
  }
  return out;
}

export const byLand = (world: World, f: number, p: V2): boolean => linkedAt(world, f, p);

/** Waters side `f`'s ships go round: under hostile batteries, near warships it knows of. */
export function dangersFor(world: World, f: number, ships = true): Danger[] {
  const out: Danger[] = [];
  for (const h of world.map.sea?.harbours ?? []) {
    const p = world.places.find((q) => q.id === h.place);
    const o = p ? placeOwner(world, p) : -1;
    const r = p && o >= 0 && world.isHostile(f, o) ? gunReach(world, p, o) : 0;
    if (r > 0) out.push({ pos: h.quay, r: r + 40 });
  }
  if (ships) for (const k of knownShips(world, f)) if (k.u.primary) out.push({ pos: k.pos, r: k.u.primary.range + 60 });
  return out;
}

/** Waters no ship of side `f` goes into by itself: under the heavy guns of a hostile home port. */
export function forbidden(world: World, f: number): Danger[] {
  const out: Danger[] = [];
  for (const h of world.map.sea?.harbours ?? []) {
    const p = world.places.find((q) => q.id === h.place);
    const o = p ? placeOwner(world, p) : -1;
    if (p && world.isHostile(f, o) && homeWorks(p, o)) out.push({ pos: h.quay, r: gunReach(world, p, o) + 40 });
  }
  return out;
}

/** Units of side `f` (armed) and its trucks on the piece of ground at `p`. */
export function onGround(world: World, f: number, p: V2): { armed: number; trucks: number } {
  const fd = supplyField(world, f);
  const out = { armed: 0, trucks: 0 };
  if (!fd) return out;
  const k = readCell(fd, p);
  if (k < 0) return out;
  for (const u of world.unitsOf(f)) {
    if (u.hp <= 0 || u.rail?.stage === 'aboard') continue;
    const truck = isSupplyTruck(u.def);
    if (!truck && u.primary === null) continue;
    const c = readCell(fd, u.pos);
    if (c >= 0 && fd.comp[c] === fd.comp[k]) out[truck ? 'trucks' : 'armed']++;
  }
  return out;
}

/** The lanes of side `f` in the order of their need, and the state of each (the only writer of `Navy.lanes`). */
export function planLanes(world: World, f: Faction): void {
  const n = navyOf(f);
  const ports = portsOf(world, f.id);
  const joined = ports.filter((p) => byLand(world, f.id, p.pos));
  const hq = world.hqPos(f.id);
  const share = (p: Place): number => p.stock / Math.max(1, stockCap(world, p));
  const ships = shipsOf(world, f.id).filter(isSupplyShip).length;
  const open = joined.filter((p) => approach(world, f.id, f.id, p.id) < 2);
  const lanes: { lane: Lane; need: number }[] = [];
  for (const p of ports) {
    const wish = n.laneWish[p.id];
    if (wish === 'off') continue;
    const cut = !joined.includes(p);
    let need = 0;
    if (cut) need = 5 + onGround(world, f.id, p.pos).armed / 10 + (1 - share(p));
    else if (share(p) < SEA_SUPPLY.lowShare && dist(p.pos, hq) > SEA_SUPPLY.farM) need = SEA_SUPPLY.lowShare - share(p);
    // (a ship on its way there keeps the lane open until it is home: the stock it lands ends the need)
    if (need <= 0 && world.ships.some((u) => u.owner === f.id && u.hp > 0 && u.ship && ((u.ship.task.kind === 'haul' && u.ship.task.dest === p.id) || (u.ship.task.kind === 'load' && u.ship.task.dest === p.id)))) need = 0.01;
    if (wish === 'on') need = Math.max(need, 1);
    if (need <= 0) continue;
    // The source: the port with most to give that is nearest, not the port itself.
    let src: Place | null = null;
    let bs = -Infinity;
    for (const q of open) {
      if (q === p || (!cut && dist(q.pos, hq) >= dist(p.pos, hq))) continue;
      // (a port that has no stock to spare can still send its trucks to ground cut off)
      if (share(q) <= SEA_SUPPLY.leaveShare && !(cut && idleTrucks(world, f.id, q).length > 0)) continue;
      const s = share(q) * 1000 - dist(q.pos, p.pos) * 0.25;
      if (s > bs) { bs = s; src = q; }
    }
    if (!src) continue;
    const was = n.lanes.find((l) => l.dest === p.id && l.source === src!.id);
    const path = was?.path.length ? was.path : seaWay(world, harbourOf(world, src.id)!.berth, harbourOf(world, p.id)!.berth, dangersFor(world, f.id, false)) ?? [];
    if (path.length === 0) continue;
    const at = approach(world, f.id, f.id, p.id);
    const link = ships === 0 ? 2 : at === 2 ? 2 : at === 1 || laneFoes(world, f.id, path).length > 0 ? 1 : 0;
    lanes.push({ lane: { dest: p.id, source: src.id, link, path }, need });
  }
  lanes.sort((a, b) => b.need - a.need);
  n.lanes = lanes.map((l) => l.lane);
}

/** Trucks a ship should bring to `dest`: as many as the ground cut off there needs; to a port joined by land a pair, when none work near it. */
export function trucksFor(world: World, f: number, dest: Place): number {
  if (byLand(world, f, dest.pos)) {
    const there = world.unitsOf(f).reduce((n, u) => n + (u.hp > 0 && isSupplyTruck(u.def) && dist(u.pos, dest.pos) < SEA_SUPPLY.nearM ? 1 : 0), 0);
    return Math.max(0, SEA_SUPPLY.pair - there);
  }
  const g = onGround(world, f, dest.pos);
  return Math.min(SEA_SUPPLY.trucks, Math.max(0, Math.max(SEA_SUPPLY.trucksMin, Math.ceil(g.armed / SEA_SUPPLY.unitsPerTruck)) - g.trucks));
}

/** The ship that has called truck `u` to the quay, and where it boards (convoy.thinkConvoyTruck asks first of all). */
export function calledAboard(world: World, u: Unit): { ship: Unit; at: V2 } | null {
  for (const s of world.ships) {
    if (s.hp <= 0 || s.owner !== u.owner || !s.ship || s.ship.called.length === 0 || !s.ship.called.includes(u.id)) continue;
    const h = s.ship.task.kind === 'load' ? harbourOf(world, s.ship.task.place) : null;
    return h ? { ship: s, at: h.quay } : null;
  }
  return null;
}

/** Trucks of side `f` that stand idle near port `place`. */
function idleTrucks(world: World, f: number, place: Place): Unit[] {
  return world.unitsOf(f).filter((u) => u.hp > 0 && isSupplyTruck(u.def) && !u.manual && !u.routing && !u.rail && u.truckState !== 'out' && u.truckState !== 'unload' &&
    dist(u.pos, place.pos) <= SEA_SUPPLY.callM && byLand(world, f, u.pos));
}

/** The ship calls loaded trucks that stand idle near its quay. */
export function callTrucks(world: World, ship: Unit, place: Place, want: number): void {
  const s = ship.ship!;
  const taken = new Set(world.ships.flatMap((o) => (o.ship ? [...o.ship.called, ...o.ship.aboard] : [])));
  const near = idleTrucks(world, ship.owner, place).filter((u) => !taken.has(u.id)).map((u) => ({ u, d: dist(u.pos, place.pos) - u.cargo * 4 }));
  near.sort((a, b) => a.d - b.d || a.u.id - b.u.id);
  s.called = near.slice(0, want).map((n) => n.u.id);
}

/** Truck `u` drives onto the ship: it is carried, and takes no part in anything on land until it is landed. */
export function board(world: World, ship: Unit, u: Unit): void {
  const s = ship.ship!;
  s.called = s.called.filter((id) => id !== u.id);
  s.aboard.push(u.id);
  u.rail = { stage: 'aboard', from: -1, to: -1, dest: { ...u.pos }, trainId: -ship.id, since: world.time };
  u.path = [];
  u.dest = null;
  u.moving = false;
}

/** The trucks aboard drive off at the quay of `place`. */
export function landTrucks(world: World, ship: Unit, place: string): number {
  const s = ship.ship!;
  const h = harbourOf(world, place)!;
  const town = world.places.find((p) => p.id === place)!;
  const a = Math.atan2(town.pos.z - h.quay.z, town.pos.x - h.quay.x);
  let n = 0;
  s.aboard.forEach((id, k) => {
    const u = world.unitAlive(id);
    if (!u) return;
    const at = { x: h.quay.x + Math.cos(a) * (12 + 12 * k) - Math.sin(a) * (k % 2 ? 6 : -6), z: h.quay.z + Math.sin(a) * (12 + 12 * k) + Math.cos(a) * (k % 2 ? 6 : -6) };
    const p = world.navFor(u).nearestPassable(at, 80) ?? h.quay;
    u.pos.x = p.x; u.pos.z = p.z;
    u.prev.x = p.x; u.prev.z = p.z;
    u.rail = null;
    u.truckState = 'load';
    u.truckDest = null;
    u.dest = null;
    u.path = [];
    u.thinkAt = 0;
    n++;
  });
  s.aboard = [];
  return n;
}
