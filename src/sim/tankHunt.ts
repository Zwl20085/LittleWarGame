import { hitOn, penAtRange } from './armourFacing';
import { goalLost } from './behaviorUtil';
import { centerHeight, flightClear, muzzleHeight } from './combat';
import { COMBAT } from './config';
import { ROCKET, rocketTarget } from './rocketTeam';
import { rocketReady } from './rounds';
import { armoured } from './tacticsSense';
import { TACTICS } from './tacticsTable';
import { Ground } from './terrain';
import type { Unit } from './types';
import { angleDiff, dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 tank hunting. A tank without foot troops in a town or wood is the prey of the squads with a rocket launcher: they
 * go to it. Before, a squad out of rocket range of a tank only kept out of its way (survive.tank), whatever it carried, and
 * one within ROCKET.stayM lay still for it: a tank that halted in the middle of a town stood there unharmed for as long
 * as it liked (owner's war of 26 December: one tank, three minutes, about seven loaded launchers within 300 m of it).
 *
 * The nearest `squads` loaded squads go, each to a place in close ground from which it has a line to the tank and a good
 * chance on the plate the tank shows there; at that place rocketTeam.rocketFire does the rest. A tank with foot troops by
 * it, or in the open, is left to the guns.
 */
export const HUNT = {
  /** At most this many squads after one tank: two volleys of ROCKET.perTank. */
  squads: 4,
  /** Rings round the tank, as shares of the launcher's range, and bearings, looked at for a place to fire from. */
  rings: [0.4, 0.6, 0.8], bearings: 16,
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

/** Foot troops or machine guns of its own beside the tank. */
const escorted = (world: World, t: Unit): boolean =>
  world.spatial.findOwner(t.pos.x, t.pos.z, TACTICS.tankEscortM, 1 << t.owner, (o) => o.hp > 0 && !o.routing && o.def.kind !== 'vehicle' && o.primary !== null) !== null;

/** Is `u` one of the squads that go after `tank` (a tank whose gun reaches it: Sense.tank)? */
export function hunts(world: World, u: Unit, tank: Unit | null): tank is Unit {
  if (!HUNT_AB.on || !tank || !able(u) || !armoured(tank) || !closeGround(world, tank.pos) || escorted(world, tank)) return false;
  const d = dist(u.pos, tank.pos);
  let nearer = 0;
  for (const o of world.spatial.queryOwners(tank.pos.x, tank.pos.z, d, 1 << u.owner, SC)) {
    if (o === u || !able(o)) continue;
    const e = dist(o.pos, tank.pos);
    if ((e < d || (e === d && o.id < u.id)) && ++nearer >= HUNT.squads) return false;
  }
  return true;
}

/** `tried`: where it has been, or could not get to, and had no shot. */
interface Hunt { id: number; tankAt: V2; hull: number; at: V2 | null; tried: V2[] }
const hunting = new WeakMap<Unit, Hunt>();

/** The place that brings its rockets to bear soonest and best: chance x damage of a round over the time to walk there and reload. */
function firePlace(world: World, u: Unit, t: Unit, tried: readonly V2[]): V2 | null {
  const w = world.data.weapons.get('rocket_launcher');
  if (!w) return null;
  const nav = world.navFor(u);
  const eye = muzzleHeight(u);
  let best: V2 | null = null;
  let bs = 0;
  for (const k of HUNT.rings) for (let i = 0; i < HUNT.bearings; i++) {
    const a = (i * 2 * Math.PI) / HUNT.bearings;
    const r = w.range * k;
    const p = { x: t.pos.x + Math.cos(a) * r, z: t.pos.z + Math.sin(a) * r };
    if (!world.terrain.inBounds(p.x, p.z) || !closeGround(world, p) || world.terrain.buildingH(p.x, p.z) > 0 || !nav.passable(p) || tried.some((q) => dist(q, p) < HUNT.apartM)) continue;
    const plate = hitOn(t.def, t.heading, headingTo(t.pos, p), penAtRange(w, r));
    if (plate.chance < (r <= ROCKET.closeM ? ROCKET.closeChance : ROCKET.goodChance)) continue;
    const s = (plate.chance * plate.damageMul * (1 - COMBAT.rangeFalloff * k * k)) / (dist(u.pos, p) / u.def.speed + w.interval);
    if (s <= bs || !world.terrain.los(p.x, world.terrain.heightAt(p.x, p.z) + eye, p.z, t.pos.x, t.y + centerHeight(t), t.pos.z) || !flightClear(world, u, t, p)) continue;
    bs = s;
    best = p;
  }
  return best;
}

/** Where `u` goes to get at `tank` (hunts holds): `'here'`: it can fire from where it stands; null: no such place. */
export function huntStep(world: World, u: Unit, tank: Unit): V2 | 'here' | null {
  if (rocketTarget(world, u)) return 'here';
  let h = hunting.get(u);
  if (!h || h.id !== tank.id || dist(h.tankAt, tank.pos) > HUNT.movedM || Math.abs(angleDiff(h.hull, tank.heading)) > Math.PI / 4) {
    hunting.set(u, (h = { id: tank.id, tankAt: { ...tank.pos }, hull: tank.heading, at: firePlace(world, u, tank, []), tried: [] }));
  } else if (h.at && ((!u.moving && dist(h.at, u.pos) < HUNT.apartM) || goalLost(u, h.at, 1))) {
    h.tried.push(h.at, { ...u.pos });
    h.at = firePlace(world, u, tank, h.tried);
  }
  return h.at;
}
