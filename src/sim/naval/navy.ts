import { removeUnit } from '../damage';
import { placeOwner } from '../settlements';
import { hostileMask } from '../spatial';
import type { HarbourDef } from './coast';
import type { Unit, V3 } from '../types';
import { dist } from '../vec';
import type { World } from '../world';
import { fleetSecond } from './fleetPlan';
import { batteryGuns, shipGuns } from './navalFire';
import { craftTick } from './seaLift';
import { batterySecond, carryTrucks, launch, shipSecond } from './navalExec';
import { shipAirSecond } from './shipAir';
import { sailTick } from './seaNav';
import { merchantGone, tradeSecond } from './seaTrade';
import { BATTERY, DIVE, HOME_PORT, dived, gunReach, homeWorks, isMerchant, isWarship, navyOf } from './ships';

/** The sea's part of a tick (sim.step): motion and orders before the weapons, guns with them, sight with everybody's. */
export const SEA_SIGHT = {
  /** A ship is seen by another ship, by a port of the side and by its troops this far off (m). */
  shipM: 1050, portM: 900, landM: 520,
  /** Lookouts of a ship see over the coast (m above the water). */
  mastM: 30,
} as const;

/** Where the heavy guns of a home port stand: along the shore on both sides of the quay, a little inland, clear of houses. */
function homeGuns(world: World, h: HarbourDef): V3[] {
  const a = Math.atan2(h.exit.z - h.quay.z, h.exit.x - h.quay.x);
  const out: V3[] = [];
  const t = world.terrain;
  for (let k = 0; out.length < HOME_PORT.guns && k * HOME_PORT.stepM < HOME_PORT.alongM * 2; k++) {
    const side = (k % 2 ? 1 : -1) * (Math.floor(k / 2) + 1.6) * HOME_PORT.stepM;
    for (let fwd = -90; fwd <= 90; fwd += 6) {
      const x = h.quay.x + Math.cos(a) * fwd - Math.sin(a) * side;
      const z = h.quay.z + Math.sin(a) * fwd + Math.cos(a) * side;
      const m = t.shoreM(x, z);
      if (x < 12 || z < 12 || x > t.def.width - 12 || z > t.def.depth - 12 || m < HOME_PORT.inlandM[0] || m > HOME_PORT.inlandM[1]) continue;
      if ([0, 1, 2, 3].some((q) => t.buildingH(x + Math.cos(q * 1.57) * 8, z + Math.sin(q * 1.57) * 8) > 0) || out.some((o) => dist(o, { x, z }) < HOME_PORT.stepM * 0.8)) continue;
      out.push({ x, y: t.heightAt(x, z), z });
      break;
    }
  }
  return out;
}

/** The roster at the start of a match: a battery at every port, the heavy guns and the first ships at every side's home port. */
export function initNavy(world: World): void {
  const all = world.map.sea?.harbours ?? [];
  const ownerOf = (h: HarbourDef): number => world.objectives.find((o) => o.id === h.place)?.owner ?? -1;
  const homes = world.factions.map((f): HarbourDef | null => {
    const own = all.filter((h) => ownerOf(h) === f.id).sort((a, b) => dist(world.hqPos(f.id), a.quay) - dist(world.hqPos(f.id), b.quay));
    return own.length > 0 ? own[0] : null;
  });
  for (const h of world.map.sea?.harbours ?? []) {
    const p = world.places.find((q) => q.id === h.place);
    const home = homes.indexOf(h);
    if (p) p.battery = { hp: BATTERY.hp, cooldown: 0, hitAt: -1e9, dir: Math.atan2(h.exit.z - h.quay.z, h.exit.x - h.quay.x), home, guns: home >= 0 ? homeGuns(world, h) : [], next: 0 };
  }
  firstShips(world);
}

/** The fleet a side has when the war begins: a battleship, and one destroyer to so much of the size of the armies (at the size of the game: 3). */
const FIRST_PER_SCALE = 12;
/** ... and who holds no home port has none; in a war too small for destroyers there is no battleship either. */
function firstShips(world: World): void {
  const n = Math.floor((world.data.rules.proposed_defaults.army_scale ?? 1) / FIRST_PER_SCALE);
  for (const p of world.places) if (p.battery && p.battery.home >= 0) for (let k = 0; k < (n > 0 ? n + 1 : 0); k++) launch(world, world.factions[p.battery.home], k === 0 ? 'battleship' : 'destroyer', p.id, true);
}

export function seaTick(world: World): void {
  if (!world.map.sea) return;
  const hz = world.tickHz;
  if (world.tick % hz === 0) {
    for (const f of world.factions) if (f.alive) {
      fleetSecond(world, f);
      shipAirSecond(world, f);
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
  craftTick(world);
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

/** The home port of side `f` hears every submarine in the waters its guns cover. */
const listens = (world: World, f: number, t: Unit): boolean => world.map.sea!.harbours.some((h) => { const p = world.places.find((q) => q.id === h.place); return !!p && placeOwner(world, p) === f && homeWorks(p, f) && dist(h.quay, t.pos) <= gunReach(world, p, f); });

/** Who sees what at sea and from the sea (sim.updateVisibility, for side `f`, into the same set as all sight). */
export function seaSight(world: World, f: number, vis: Set<number>): void {
  if (world.ships.length === 0) return;
  for (const t of world.ships) {
    if (t.hp <= 0 || !world.isHostile(f, t.owner) || vis.has(t.id)) continue;
    // (gun flashes carry)
    const loud = world.time - t.lastFiredAt < 4 ? 1.25 : 1;
    if (dived(world, t)) {
      // (her periscope; the listening gear of the destroyers; the tracks of her torpedoes give her away for a while)
      const far = world.time - t.lastFiredAt < DIVE.loudS ? DIVE.loudM : 0;
      if (world.ships.some((u) => u.owner === f && u.hp > 0 && dist(u.pos, t.pos) <= Math.max(far, u.def.arm === 'destroyer' ? DIVE.hunterM : DIVE.seenM)) || listens(world, f, t)) vis.add(t.id);
      continue;
    }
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
