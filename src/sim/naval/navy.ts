import { removeUnit } from '../damage';
import { placeOwner } from '../settlements';
import { hostileMask } from '../spatial';
import type { Unit } from '../types';
import { dist } from '../vec';
import type { World } from '../world';
import { fleetSecond } from './fleetPlan';
import { batteryGuns, shipGuns } from './navalFire';
import { batterySecond, carryTrucks, shipSecond } from './navalExec';
import { sailTick } from './seaNav';
import { merchantGone, tradeSecond } from './seaTrade';
import { BATTERY, isMerchant, isWarship, navyOf } from './ships';

/** The sea's part of a tick (sim.step): motion and orders before the weapons, guns with them, sight with everybody's. */
export const SEA_SIGHT = {
  /** A ship is seen by another ship, by a port of the side and by its troops this far off (m). */
  shipM: 1050, portM: 900, landM: 520,
  /** Lookouts of a ship see over the coast (m above the water). */
  mastM: 30,
} as const;

/** The roster at the start of a match: a battery at every port. */
export function initNavy(world: World): void {
  for (const h of world.map.sea?.harbours ?? []) {
    const p = world.places.find((q) => q.id === h.place);
    if (p) p.battery = { hp: BATTERY.hp, cooldown: 0, hitAt: -1e9, dir: Math.atan2(h.exit.z - h.quay.z, h.exit.x - h.quay.x) };
  }
}

export function seaTick(world: World): void {
  if (!world.map.sea) return;
  const hz = world.tickHz;
  if (world.tick % hz === 0) {
    for (const f of world.factions) if (f.alive) {
      fleetSecond(world, f);
      if ((Math.floor(world.tick / hz) + f.id) % 2 !== 0) tradeSecond(world, f);
    }
    for (const p of world.places) batterySecond(world, p);
  }
  for (const u of world.ships) {
    if (u.hp <= 0) continue;
    if (!world.factions[u.owner].alive) { removeUnit(world, u, 'evacuated', -1); sinkTrucks(world, u, false); continue; }
    if ((world.tick + u.id) % hz === 0) shipSecond(world, u);
    sailTick(world, u);
    carryTrucks(world, u);
  }
}

export function seaGuns(world: World): void {
  if (!world.map.sea || world.ships.length === 0) return;
  for (const u of world.ships) shipGuns(world, u);
  for (const h of world.map.sea.harbours) {
    const p = world.places.find((q) => q.id === h.place);
    const o = p ? placeOwner(world, p) : -1;
    if (p?.battery && o >= 0) batteryGuns(world, p, o);
  }
}

/** Ships that went down this tick: the trucks and the cargo with them (before `world.removeDead`). */
export function seaDead(world: World): void {
  for (const u of world.ships) {
    if (u.hp > 0 || !u.ship) continue;
    if (isMerchant(u)) { merchantGone(world, u); continue; }
    const n = navyOf(world.factions[u.owner]);
    n.tally.lost++;
    n.tally.sunkSp += u.ship.sp;
    sinkTrucks(world, u, true);
  }
}

function sinkTrucks(world: World, u: Unit, sunk: boolean): void {
  for (const id of u.ship?.aboard ?? []) {
    const v = world.unitAlive(id);
    if (!v) continue;
    if (sunk && u.ship) navyOf(world.factions[u.owner]).tally.sunkSp += v.cargo;
    removeUnit(world, v, 'evacuated', -1);
  }
  if (u.ship) u.ship.aboard = [];
}

/** Who sees what at sea and from the sea (sim.updateVisibility, for side `f`, into the same set as all sight). */
export function seaSight(world: World, f: number, vis: Set<number>): void {
  if (world.ships.length === 0) return;
  for (const t of world.ships) {
    if (t.hp <= 0 || !world.isHostile(f, t.owner) || vis.has(t.id)) continue;
    // (gun flashes carry)
    const loud = world.time - t.lastFiredAt < 4 ? 1.25 : 1;
    let seen = false;
    for (const u of world.ships) if (u.owner === f && u.hp > 0 && dist(u.pos, t.pos) <= SEA_SIGHT.shipM * loud * (isWarship(u) ? 1 : 0.7)) { seen = true; break; }
    if (!seen) for (const h of world.map.sea!.harbours) {
      const p = world.places.find((q) => q.id === h.place);
      if (p && placeOwner(world, p) === f && dist(h.quay, t.pos) <= SEA_SIGHT.portM * loud) { seen = true; break; }
    }
    if (!seen) seen = world.spatial.findOwner(t.pos.x, t.pos.z, SEA_SIGHT.landM, 1 << f, (u) => u.hp > 0 && !u.rail) !== null;
    if (seen) vis.add(t.id);
  }
  const foes = hostileMask(world, f);
  for (const u of world.ships) {
    if (u.owner !== f || u.hp <= 0) continue;
    for (const t of world.spatial.queryOwners(u.pos.x, u.pos.z, u.def.vision, foes)) {
      if (t.hp <= 0 || vis.has(t.id) || !world.isHostile(f, t.owner) || dist(u.pos, t.pos) > u.def.vision) continue;
      if (world.terrain.los(u.pos.x, u.y + SEA_SIGHT.mastM, u.pos.z, t.pos.x, t.y + 1.2, t.pos.z)) vis.add(t.id);
    }
  }
}
