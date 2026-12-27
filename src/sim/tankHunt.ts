import type { WeaponDef } from '../data/types';
import { chanceFrom, hitOn, penAtRange } from './armourFacing';
import { goalLost } from './behaviorUtil';
import { centerHeight, flightClear, isIndirect, muzzleHeight } from './combat';
import { COMBAT } from './config';
import { ROCKET, rocketTarget } from './rocketTeam';
import { rocketReady } from './rounds';
import { hostileMask } from './spatial';
import { armoured } from './tacticsSense';
import { TOW } from './tow';
import { TACTICS } from './tacticsTable';
import { Ground } from './terrain';
import type { Unit } from './types';
import { angleDiff, dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 tank hunting. A tank without foot troops enough beside it is the prey of the squads with a rocket launcher: they
 * go to it. Before, a squad out of rocket range of a tank only kept out of its way (survive.tank), whatever it carried, and
 * one within ROCKET.stayM lay still for it: a tank that halted in the middle of a town stood there unharmed for as long
 * as it liked (owner's war of 26 December: one tank, three minutes, about seven loaded launchers within 300 m of it).
 *
 * The nearest `squads` loaded squads go, each to a place in a town or wood from which it has a line to the tank and a good
 * chance on the plate the tank shows there; at that place rocketTeam.rocketFire does the rest. A tank with foot troops by
 * it, or with no such place near it, is left to the guns.
 */
export const HUNT = {
  /** At most this many squads after one tank: two volleys of ROCKET.perTank. */
  squads: 4,
  /** Rings round the tank, as shares of the launcher's range, and bearings, looked at for a place to fire from. */
  rings: [0.4, 0.6, 0.8], bearings: 16,
  /** The same for a towed gun: far out, for it is slow and the tank sees it as well as it sees the tank. */
  gunRings: [0.65, 0.8, 0.92],
  /** ... with own foot within this of the place (m), no farther from the tank than the gun by more than `footBackM`: a gun does not go before the foot. */
  footM: 120, footBackM: 15,
  /** ... and a place before the tank's front is worth this share of one beside it. */
  gunFrontK: 0.6,
  /** A gun looks for another place when a tank that halted out of its sight has moved this far since the last look (m), and after this many places it stays where it is. */
  gunMovedM: 40, gunPlaces: 3,
  /** A squad that is after the tank already stays with it while no more than this many others are nearer. */
  keepSquads: 6,
  /** The tank has moved this far since the place was chosen: another place (m; about the length of a house front). */
  movedM: 15,
  /** Another place than one that gave no shot is at least this far from it (m). */
  apartM: 8,
} as const;
export const HUNT_AB = { on: true };

const SC: Unit[] = [];
/** Town, wood, or a street between the houses (map ground: road). */
function closeGround(world: World, p: V2): boolean {
  const g = world.terrain.groundAt(p.x, p.z);
  if (g === Ground.Town || g === Ground.Forest) return true;
  if (g !== Ground.Road) return false;
  for (let i = 0; i < 4; i++) if (world.terrain.groundAt(p.x + STREET[i][0], p.z + STREET[i][1]) === Ground.Town) return true;
  return false;
}
/** Across a street and its verge (m). */
const STREET = [[20, 0], [0, 20], [-20, 0], [0, -20]] as const;
const able = (o: Unit): boolean => o.hp > 0 && rocketReady(o) && !o.routing && !o.mounted && o.moraleState !== 'pinned' && o.rail?.stage !== 'aboard' && o.ridingTankId == null;

const steadyFoot = (o: Unit): boolean => o.hp > 0 && !o.routing && !o.mounted && o.def.kind !== 'vehicle' && o.primary !== null && !isIndirect(o.primary);
/**
 * Foot troops or machine guns of its own beside the tank, more than `u` has of its own round it: then the launcher does not get near enough. (One squad
 * beside it used to be enough to keep every launcher of a whole group away.)
 */
function escorted(world: World, u: Unit, t: Unit): boolean {
  const near = (p: V2, f: number, seen: boolean): number => world.spatial.queryOwners(p.x, p.z, TACTICS.tankEscortM, 1 << f, SC).filter((o) => steadyFoot(o) && (!seen || world.knows(u.owner, o))).length;
  const his = near(t.pos, t.owner, true);
  return his > 0 && near(u.pos, u.owner, false) <= his;
}

/** Is `u` one of the squads that go after `tank` (a tank whose gun reaches it: Sense.tank)? */
export function hunts(world: World, u: Unit, tank: Unit | null): tank is Unit {
  if (!HUNT_AB.on || !tank || !able(u) || !armoured(tank) || escorted(world, u, tank)) return false;
  const d = dist(u.pos, tank.pos);
  const h = hunting.get(u);
  const most = h?.id === tank.id && h.at ? HUNT.keepSquads : HUNT.squads;
  let nearer = 0;
  for (const o of world.spatial.queryOwners(tank.pos.x, tank.pos.z, d, 1 << u.owner, SC)) {
    if (o === u || !able(o)) continue;
    const e = dist(o.pos, tank.pos);
    if ((e < d || (e === d && o.id < u.id)) && ++nearer >= most) return false;
  }
  return true;
}

/** `tried`: where it has been, or could not get to, and had no shot. */
interface Hunt { id: number; tankAt: V2; hull: number; at: V2 | null; tried: V2[] }
const hunting = new WeakMap<Unit, Hunt>();

/** The place that brings its rockets to bear soonest and best: chance x damage of a round over the time to walk there and reload. */
function firePlace(world: World, u: Unit, t: Unit, tried: readonly V2[], gun: WeaponDef | null = null): V2 | null {
  const w = gun ?? world.data.weapons.get('rocket_launcher');
  if (!w) return null;
  const nav = world.navFor(u);
  const eye = muzzleHeight(u);
  let best: V2 | null = null;
  let bs = 0;
  let free = false;
  // (a gun: where nobody but the tank can fire at it, if there is such a place)
  const others = !gun ? [] : world.spatial.queryOwners(t.pos.x, t.pos.z, w.range + TOW.unlimberMaxM, hostileMask(world, u.owner), []).filter((e) => e !== t && e.hp > 0 && !e.routing && e.primary !== null && !isIndirect(e.primary) && world.knows(u.owner, e));
  const towed = !!gun && u.def.kind === 'crew';
  const foot = !towed ? [] : world.spatial.queryOwners(t.pos.x, t.pos.z, w.range + HUNT.footM, 1 << u.owner, []).filter((o) => o.hp > 0 && !o.routing && !o.mounted && o.primary !== null && (o.def.kind === 'infantry' || o.def.id === 'mg'));
  for (const k of towed ? HUNT.gunRings : HUNT.rings) for (let i = 0; i < HUNT.bearings; i++) {
    const a = (i * 2 * Math.PI) / HUNT.bearings;
    const r = w.range * k;
    const p = { x: t.pos.x + Math.cos(a) * r, z: t.pos.z + Math.sin(a) * r };
    if (!world.terrain.inBounds(p.x, p.z) || (!gun && !closeGround(world, p)) || world.terrain.buildingH(p.x, p.z) > 0 || !nav.passable(p) || tried.some((q) => dist(q, p) < HUNT.apartM)) continue;
    const plate = hitOn(t.def, t.heading, headingTo(t.pos, p), penAtRange(w, r));
    if (plate.chance < (r <= ROCKET.closeM ? ROCKET.closeChance : ROCKET.goodChance)) continue;
    if (towed && !foot.some((o) => dist(o.pos, p) <= HUNT.footM && dist(o.pos, t.pos) <= r + HUNT.footBackM)) continue;
    const s = ((towed && plate.arc === 'front' ? HUNT.gunFrontK : 1) * plate.chance * plate.damageMul * (1 - COMBAT.rangeFalloff * k * k)) / (dist(u.pos, p) / u.def.speed + w.interval);
    if (((free || !gun) && s <= bs) || !world.terrain.los(p.x, world.terrain.heightAt(p.x, p.z) + eye, p.z, t.pos.x, t.y + centerHeight(t), t.pos.z) || !flightClear(world, u, t, p)) continue;
    const open = others.some((e) => dist(e.pos, p) <= e.primary!.range && world.terrain.los(e.pos.x, e.y + 1.5, e.pos.z, p.x, world.terrain.heightAt(p.x, p.z) + eye, p.z));
    if (open ? free || s <= bs : free && s <= bs) continue;
    free = !open;
    bs = s;
    best = p;
  }
  return best;
}

/** Where `u` goes to get at `tank` (hunts holds): `'here'`: it can fire from where it stands; null: no such place. */
export const huntStep = (world: World, u: Unit, tank: Unit): V2 | 'here' | null => (rocketTarget(world, u) ? 'here' : placeOn(world, u, tank, null));

/** The same for an anti-tank gun or a tank: on any ground, by the reach of its own gun. `'here'` only with a chance on the plate shown (as tankDeal.bearsOn: else it lay before a front it cannot pierce, named and of no use). */
export function gunStep(world: World, u: Unit, tank: Unit): V2 | 'here' | null {
  const w = u.primary;
  if (!w) return null;
  const here = dist(u.pos, tank.pos) <= w.range && chanceFrom(w, u.pos, tank) >= ROCKET.closeChance && world.terrain.los(u.pos.x, u.y + muzzleHeight(u), u.pos.z, tank.pos.x, tank.y + centerHeight(tank), tank.pos.z) && flightClear(world, u, tank);
  const h = hunting.get(u);
  if (here) {
    // (it stops here, and stays: below)
    if (!h || h.id !== tank.id || !h.at || dist(h.at, u.pos) > HUNT.apartM) hunting.set(u, { id: tank.id, tankAt: { ...tank.pos }, hull: tank.heading, at: { ...u.pos }, tried: [] });
    return 'here';
  }
  // THE PLACE IT CHOSE IS KEPT while the tank is in reach of it, whether he drives, turns or halts: the gun goes there and is set up when he comes
  // into sight. Another is looked for when it stands there and he has halted out of its sight, or has left the reach. (A new place every
  // 15 m he drove, or none, and the truck went to and fro between the tank and its post at every think.)
  if (h && keepsGunPlace(world, u, tank)) {
    if (dist(h.at!, u.pos) >= HUNT.apartM) return h.at;
    if (tank.moving || h.tried.length >= 2 * HUNT.gunPlaces) return 'here';
  }
  return placeOn(world, u, tank, w);
}

/** Has this gun a place to fire at `tank` from, with him still in reach of it? */
export function keepsGunPlace(world: World, u: Unit, tank: Unit): boolean {
  const h = hunting.get(u);
  return h?.id === tank.id && h.at !== null && dist(h.at, tank.pos) <= (u.primary?.range ?? 0) && !goalLost(u, h.at, 1) && world.knows(u.owner, tank);
}

function placeOn(world: World, u: Unit, tank: Unit, gun: WeaponDef | null): V2 | null {
  let h = hunting.get(u);
  if (!h || h.id !== tank.id || dist(h.tankAt, tank.pos) > (gun ? HUNT.gunMovedM : HUNT.movedM) || (!gun && Math.abs(angleDiff(h.hull, tank.heading)) > Math.PI / 4)) {
    hunting.set(u, (h = { id: tank.id, tankAt: { ...tank.pos }, hull: tank.heading, at: firePlace(world, u, tank, [], gun), tried: [] }));
  } else if (h.at && ((!u.moving && dist(h.at, u.pos) < HUNT.apartM) || goalLost(u, h.at, 1))) {
    h.tried.push(h.at, { ...u.pos });
    h.at = firePlace(world, u, tank, h.tried, gun);
  }
  return h.at;
}
