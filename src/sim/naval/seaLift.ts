import { groupById, regroup } from '../groups/battleGroups';
import type { SeaDuty } from '../groups/contracts';
import { placeContested, placeOwner, stockCap } from '../settlements';
import { dumpAt } from '../supplyDumps';
import type { Unit } from '../types';
import { dist, headingTo, type V2 } from '../vec';
import type { World } from '../world';
import { NAVAL_FIRE } from './navalFire';
import { shelled } from './squads';
import { endTask, placeOf, setTask, toBerth } from './navalExec';
import { beside, arrived, halt, sail, topSpeed } from './seaNav';
import { SEA_SUPPLY, board, dangersFor, shipCapacity } from './seaSupply';
import { forbidden, isSubmarine, knownShips, ownWorth, shipWorth, type ShipTask } from './ships';

/**
 * TROOPS OVER THE SEA (docs/ARCHIPELAGO_DESIGN.md 6): what a troop ship does with the battle group it carries. Whether there is a landing, whose and
 * where, is groups/landing.ts; this file takes the group aboard at the quay, sails, and puts it ashore: in an own port at the quay, on a beach
 * in LANDING CRAFT, one to a squad or a vehicle. A craft is a state of the unit (`Unit.rail`, stage `craft`), not a unit: who is in it is seen and
 * shot at like anybody in the open, and can do nothing about it. It is the only writer of `SeaDuty.stage` from `gather` to `ashore`.
 */
export const SEA_LIFT = {
  /** Members this near the quay go aboard (m), so many in a second; the ship waits for the rest so long after the first (s), and leaves with this share of them at least. */
  boardM: 170, perS: 2, waitS: 60, sailShare: 0.6,
  /** It lies this near its place off the beach (m); so many craft put off in a second. */
  offM: 45, craftPerS: 3,
  /** Speed of a craft (m/s); how far apart they beach, how many in a wave. */
  craftMps: 6, gapM: 24, wave: 13,
  /** The craft beach on ground this far from the water's edge (m), sought so far up and down from the line of the beach. */
  dryM: 3, seekM: 90,
  /** It turns back from hostile warships this near that outweigh what is with it (m), unless it is nearer than `goOnM` to the beach. */
  foeM: 750, goOnM: 260,
  /** Warships of our own this near count as with it (m). */
  mateM: 900,
  /** It keeps the pace of its escort, and goes slow while the nearest of it is farther off than this (m), but still with it; it leaves the quay without it only after so long (s). */
  convoyM: 420, convoyPace: 0.35, escortS: 150,
  /** It lies to this far from its place off the beach (m) until the fleet has opened fire on it, so long at the most (s); she needs some 200 m to stop. */
  lieM: 600, softenS: 45,
  /** The stores that go ashore with a group (share of a supply ship's cargo). */
  stores: 0.5,
} as const;

/** The key of the stores a landing brought ashore (supplyDumps.ts); seaLink.fedBySea asks for them. */
export const landingStore = (group: number): string => `sea:${group}`;

const own = (world: World, f: number, id: string): boolean => { const p = placeOf(world, id); return !!p && placeOwner(world, p) === f; };

/** Hostile warships near troop ship `u` outweigh what is with it. */
function outweighed(world: World, u: Unit): boolean {
  let foes = 0;
  for (const k of knownShips(world, u.owner)) if (k.u.primary && dist(k.pos, u.pos) <= SEA_LIFT.foeM) foes += shipWorth(k.u);
  return foes > ownWorth(world, u.owner, u.pos, SEA_LIFT.mateM);
}

/** The warships that belong to troop ship `u` on her way: how far off the nearest is (Infinity: none is told to), and the pace of the slowest of those that are with it (m/s). */
function convoy(world: World, u: Unit): { near: number; pace: number } {
  const out = { near: Infinity, pace: Infinity };
  for (const o of world.ships) {
    const t = o.ship!.task;
    // (those that have turned on an enemy are still hers: she does not run on without them)
    if (o.owner !== u.owner || o.hp <= 0 || !(o.ship!.ward === u.id || (t.kind === 'escort' && t.ship === u.id))) continue;
    const d = dist(o.pos, u.pos);
    out.near = Math.min(out.near, d);
    if (d < SEA_LIFT.mateM) out.pace = Math.min(out.pace, topSpeed(world, o) * 0.92);
  }
  return out;
}

/** Our guns lie in reach of the beach at `d` and see somebody by it, but have not opened fire yet: the troop ship lets them begin (not for longer than `softenS`, counted from when she got here). */
const softening = (world: World, u: Unit, d: SeaDuty): boolean => world.time - u.ship!.since < SEA_LIFT.softenS
  && world.ships.some((o) => o.owner === u.owner && o.hp > 0 && o.primary !== null && !isSubmarine(o) && o.ammo > NAVAL_FIRE.keepAmmo && dist(o.pos, d.beach) <= o.primary.range * 0.95)
  && !shelled(world, u.owner, d.beach);

/** Back to the port, to try again from there: the ship is told by its task's end, and the group waits for the next chance. */
export function putBack(world: World, d: SeaDuty): void {
  d.stage = 'port'; d.since = world.time; d.ship = -1; d.goal = ''; d.held = false; d.port = false;
}

/** One second of a troop ship under way with a group (navalExec.shipSecond). */
export function liftSecond(world: World, u: Unit, t: Extract<ShipTask, { kind: 'lift' }>): void {
  const s = u.ship!;
  const f = u.owner;
  const g = groupById(world, t.group);
  const d = g?.sea;
  // (called off: whom she has aboard goes back to a port, fleetPlan.troopShips)
  if (!g || !d || d.ship !== u.id || d.stage === 'ashore') { endTask(world, u); return; }
  if (d.stage === 'gather') {
    u.status = 'status.shipEmbark';
    if (!own(world, f, d.from) || !toBerth(world, u, d.from)) { s.since = world.time; return; }
    const port = placeOf(world, d.from)!;
    const cap = shipCapacity(world) * SEA_LIFT.stores;
    const take = Math.min(cap / SEA_SUPPLY.handleS, cap - s.sp, Math.max(0, port.stock - stockCap(world, port) * SEA_SUPPLY.leaveShare));
    s.sp += take;
    port.stock -= take;
    if (s.aboard.length === 0) s.since = world.time;
    let room: number = SEA_LIFT.perS;
    let left = 0;
    for (const id of g.members) {
      const m = world.unitAlive(id);
      if (!m || (m.rail?.stage === 'aboard' && m.rail.trainId === -u.id)) continue;
      if (m.manual) continue; // (the player wants him elsewhere)
      if (room > 0 && m.rail?.stage !== 'aboard' && !m.routing && m.ridingTankId == null && m.riderId == null && dist(m.pos, d.quay) <= SEA_LIFT.boardM) { embark(world, u, m); room--; } else left++;
    }
    if (left === 0 && s.aboard.length === 0) { endTask(world, u); return; } // (nobody to take)
    const share = s.aboard.length / Math.max(1, s.aboard.length + left);
    if (left > 0 && !(share >= SEA_LIFT.sailShare && world.time - s.since > SEA_LIFT.waitS)) return;
    if (!d.byPlayer && outweighed(world, u)) return; // (not out into their guns: she waits at the quay)
    const { near } = convoy(world, u);
    if (near < Infinity && near > SEA_LIFT.mateM && world.time - s.since < SEA_LIFT.escortS) return;
    // (who is left behind is of another group from now on: this one is where the ship is)
    const stay = g.members.map((id) => world.unitAlive(id)).filter((m): m is Unit => !!m && !s.aboard.includes(m.id));
    if (stay.length > 0) regroup(world, world.factions[f], stay, g.kind);
    d.stage = 'sail';
    d.since = s.since = world.time;
    return;
  }
  if (d.stage === 'sail') {
    u.status = 'status.shipTroops';
    const togo = dist(u.pos, d.off);
    const by = convoy(world, u);
    s.pace = by.near === Infinity || togo < SEA_LIFT.goOnM ? 1 : by.near > SEA_LIFT.convoyM && by.near <= SEA_LIFT.mateM ? SEA_LIFT.convoyPace : Math.min(1, by.pace / topSpeed(world, u));
    if (togo > SEA_LIFT.goOnM && !d.byPlayer && outweighed(world, u)) { world.note(f, 'log.landingBack', {}, 'warn'); putBack(world, d); endTask(world, u); return; }
    if (d.port) {
      if (!own(world, f, d.goal)) { delete g.sea; endTask(world, u); return; }
      if (!toBerth(world, u, d.goal) || placeContested(world, placeOf(world, d.goal)!)) return;
      placeOf(world, d.goal)!.stock += s.sp;
      s.sp = 0;
      s.aboard.forEach((id, k) => { const m = world.unitAlive(id); if (m) ashore(world, m, { x: d.quay.x, z: d.quay.z }, inland(d, k)); });
      s.aboard = [];
      d.stage = 'ashore';
      d.since = world.time;
      endTask(world, u);
      return;
    }
    if (togo > SEA_LIFT.lieM) s.since = world.time;
    else if (togo > SEA_LIFT.goOnM && softening(world, u, d)) { halt(u); return; }
    if (togo > SEA_LIFT.offM && !(togo < SEA_LIFT.goOnM && beside(world, u, d.off))) {
      if ((arrived(u) || !s.goal || dist(s.goal, d.off) > 40) && !sail(world, u, d.off, dangersFor(world, f)) && !sail(world, u, d.off, forbidden(world, f)) && togo > SEA_LIFT.goOnM) { delete g.sea; endTask(world, u); }
      return;
    }
    halt(u);
    d.stage = 'assault';
    d.since = world.time;
    world.note(f, 'log.landingGo', { x: Math.round(d.beach.x), z: Math.round(d.beach.z) }, 'info');
    return;
  }
  // assault: the craft put off, three a second
  u.status = 'status.shipLanding';
  for (let n = 0; n < SEA_LIFT.craftPerS && s.aboard.length > 0; n++) {
    const m = world.unitAlive(s.aboard.shift()!);
    if (!m) continue;
    const k = g.members.indexOf(m.id);
    const side = (k % 2 ? 1 : -1) * 9;
    const at = { x: u.pos.x - Math.sin(u.heading) * side, z: u.pos.z + Math.cos(u.heading) * side };
    m.pos.x = m.prev.x = at.x;
    m.pos.z = m.prev.z = at.z;
    m.rail = { stage: 'craft', from: -1, to: -1, dest: spotOn(world, m, d, k), trainId: -u.id, since: world.time };
    m.status = 'status.inCraft';
  }
  if (s.aboard.length > 0) return;
  if (s.sp >= 1) dumpAt(world, f, landingStore(g.id), inland(d, 0), 30).stock += s.sp;
  s.sp = 0;
  setTask(world, u, { kind: 'hold' }, s.player);
}

/** On foot, off everything it was doing. */
function embark(world: World, ship: Unit, m: Unit): void {
  board(world, ship, m);
  m.mounted = false;
  m.targetId = null;
  m.status = 'status.inShip';
}

/** Behind the beach: where the stores are put down, and those who walk off at a quay gather. */
function inland(d: SeaDuty, k: number): V2 {
  const from = d.port ? d.quay : d.beach;
  const a = d.port ? headingTo(d.quay, d.to) : headingTo(d.off, d.beach);
  const side = (k % 2 ? 1 : -1) * 8 * Math.ceil(k / 2);
  const out = 14 + 10 * Math.floor(k / 6);
  return { x: from.x + Math.cos(a) * out - Math.sin(a) * side, z: from.z + Math.sin(a) * out + Math.cos(a) * side };
}

/** Where craft `k` runs ashore: side by side along the beach, on the first dry ground the unit can stand on. */
function spotOn(world: World, m: Unit, d: SeaDuty, k: number): V2 {
  const a = headingTo(d.off, d.beach);
  const i = k % SEA_LIFT.wave;
  const side = (i % 2 ? 1 : -1) * SEA_LIFT.gapM * Math.ceil(i / 2);
  const nav = world.navFor(m);
  for (let out = -SEA_LIFT.seekM; out <= SEA_LIFT.seekM; out += 4) {
    const p = { x: d.beach.x + Math.cos(a) * out - Math.sin(a) * side, z: d.beach.z + Math.sin(a) * out + Math.cos(a) * side };
    if (world.terrain.shoreM(p.x, p.z) >= SEA_LIFT.dryM && nav.passable(p)) return p;
  }
  return { ...d.beach };
}

/** `m` steps ashore near `at`. */
function ashore(world: World, m: Unit, at: V2, to: V2): void {
  const nav = world.navFor(m);
  const p = nav.nearestPassable(to, 60) ?? nav.nearestPassable(at, 90) ?? at;
  m.pos.x = m.prev.x = p.x;
  m.pos.z = m.prev.z = p.z;
  m.y = world.terrain.heightAt(p.x, p.z);
  m.rail = null;
  m.terrainMulAt = -1;
  m.path = [];
  m.dest = null;
  m.thinkAt = 0;
}

/** The craft on their way, every tick (navy.seaTick). Whoever sits in one goes on to the beach, whatever becomes of the group or the ship. */
export function craftTick(world: World): void {
  const level = world.map.sea!.level;
  const step = SEA_LIFT.craftMps * world.dt;
  for (const m of world.aliveUnits) {
    if (m.rail?.stage !== 'craft') continue;
    const to = m.rail.dest;
    const r = dist(m.pos, to);
    if (r <= step) { ashore(world, m, to, to); continue; }
    m.heading = headingTo(m.pos, to);
    m.pos.x += ((to.x - m.pos.x) / r) * step;
    m.pos.z += ((to.z - m.pos.z) / r) * step;
    m.y = Math.max(level + 0.5, world.terrain.heightAt(m.pos.x, m.pos.z));
  }
  for (const f of world.factions) for (const g of f.groups?.list ?? []) {
    if (g.sea?.stage !== 'assault' || g.members.some((id) => world.unitAlive(id)?.rail?.trainId === -g.sea!.ship)) continue;
    g.sea.stage = 'ashore';
    g.sea.since = world.time;
  }
}
