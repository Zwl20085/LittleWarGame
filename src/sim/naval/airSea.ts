import { AIR } from '../airTable';
import { spares } from '../pactRules';
import { unitValue } from '../strength';
import type { Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { blastAtSea } from './navalFire';
import { dived, hullDist } from './ships';

/**
 * AIRCRAFT AND SHIPS. air.ts and airPlan.ts read the land through the spatial hash, in which no ship stands; this is their
 * other half: what they see, strike and are shot at by at sea.
 */
export const AIR_SEA = {
  /** A bomb goes through the deck: it does so many times the harm of its blast on land, whatever the plate at the side. */
  bombMul: 2.6,
  /** What a sortie takes of a hull, about, as a share of two hits. */
  hits: 0.6,
  /** A ship under steam moves on while the bombs are looked after: its aim is followed in this circle (m). */
  aimReachM: 90,
  /** Anti-aircraft fire of a ship: range over the water (m), damage a second. It is fed from the ship's own stores, not the shells of its guns. */
  aa: { supply_ship: { rangeM: 180, dps: 2.5 }, troop_ship: { rangeM: 240, dps: 5 }, merchant_ship: { rangeM: 180, dps: 1.5 }, destroyer: { rangeM: 340, dps: 12 }, battleship: { rangeM: 360, dps: 20 }, carrier: { rangeM: 360, dps: 18 }, submarine: { rangeM: 0, dps: 0 } } as Readonly<Record<string, { rangeM: number; dps: number }>>,
} as const;

/** The enemy hull of those `f` sees that lies nearest to `at`, in the circle the aim is followed in. */
export function seenHull(world: World, f: number, at: V2): Unit | null {
  let best: Unit | null = null;
  let bd = AIR_SEA.aimReachM as number;
  for (const u of world.ships) {
    if (u.hp <= 0 || !world.isHostile(f, u.owner) || spares(world, f, u.owner) || !world.visibleTo[f].has(u.id) || dived(world, u)) continue;
    const d = hullDist(u, at);
    if (d < bd) { bd = d; best = u; }
  }
  return best;
}

/** Is a ship of ours, or of a side this one leaves alone, too near to the aim? */
export const ownHullNear = (world: World, f: number, at: V2): boolean =>
  world.ships.some((u) => u.hp > 0 && (!world.isHostile(f, u.owner) || spares(world, f, u.owner)) && hullDist(u, at) < AIR.safeM);

/** What a sortie takes of ship `u`, in its worth: the ship, and what it has on board. */
export function takesHull(world: World, u: Unit): number {
  const dmg = AIR.bombs * AIR.bombPower * AIR_SEA.bombMul * AIR_SEA.hits;
  const aboard = (u.ship?.aboard ?? []).reduce((a, id) => a + (world.unitAlive(id) ? unitValue(world.unitAlive(id)!) : 0), 0);
  return (unitValue(u) + aboard) * Math.min(1, dmg / u.hp);
}

/** A bomb that comes down on the water, or on a port's battery. */
export function bombAtSea(world: World, at: { x: number; y: number; z: number }, radius: number, owner: number): void {
  if (world.map.sea) blastAtSea(world, at, radius, AIR.bombPower * AIR_SEA.bombMul, Infinity, owner, 'air_bomb', 'plane', null);
}

/** The ships that fire at an aircraft of `owner` over (x, z), with what each does to it in a second. */
export function shipsUnder(world: World, owner: number, at: V2, visit: (u: Unit, dps: number) => void): void {
  for (const u of world.ships) {
    const row = AIR_SEA.aa[u.def.arm];
    const d = dist(u.pos, at);
    if (u.hp > 0 && world.isHostile(owner, u.owner) && d <= row.rangeM) visit(u, row.dps * (1 - 0.5 * (d / row.rangeM)));
  }
}

/** Known enemy ships whose anti-aircraft fire covers `at`, in guns of the land army (airPlan counts those). */
export function seaAaOver(world: World, f: number, at: V2): number {
  let n = 0;
  for (const u of world.ships) {
    const row = AIR_SEA.aa[u.def.arm];
    if (u.hp > 0 && world.isHostile(f, u.owner) && world.knows(f, u) && dist(u.pos, at) <= row.rangeM) n += row.dps / AIR.aa.aa_gun!.dps;
  }
  return n;
}
