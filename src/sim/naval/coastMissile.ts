import { landingsOf } from '../groups/landing';
import { missileRound } from '../indirectTable';
import { spares } from '../pactRules';
import type { Projectile, Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { dived, isMerchant, isSupplyShip, isTroopShip, isWarship, harbourOf, specOf } from './ships';
import { portsOf } from './seaSupply';

/**
 * THE TACTICAL MISSILE AGAINST SHIPS (docs/SALVO_DESIGN.md 9): the same truck and the same round as over land. Which ships it may be spent on, how
 * the round finds a hull that moves, and what the ships do against it. Who fires, how many and from where: groups/salvoPlan.ts.
 */
export const COAST_MISSILE = {
  /** The way of the round is put right on its way down, by so much (m/s2); it is laid ahead of a ship by this flight time (s). */
  steerMps2: 7, flightS: 24,
  /** Ships fire at a missile that comes down within reachM of them as it passes this height over the water (m); each once in againS (s). */
  heightM: 420, reachM: 500, againS: 8,
  /** A warship is worth a missile when it has fired within this long (s) or lies this near to a port of ours (m): one that only passes is let pass. */
  firedS: 90, portM: 900,
  /** A ship is still counted as seen so long after it was lost from sight (s): one that shells from the edge of what we see comes and goes with every salvo. */
  seenS: 20,
} as const;

/** What one hit takes of a hull (damage.applyDamage): it goes through the deck, whatever the plate. A destroyer takes three, a battleship about fifteen; a sound troop ship is not sunk by one. */
export const hitOf = (world: World): number => world.data.weapons.get('tactical_missile')!.damage * (world.data.rules.proposed_defaults.tempo_damage_multiplier ?? 1);

/** Does `f` see ship `u`, or did it a moment ago? */
export function sighted(world: World, f: number, u: Unit): boolean {
  if (dived(world, u)) return false;
  const at = world.visibleTo[f].has(u.id) ? world.tick : world.lastSeen[f]?.get(u.id)?.tick;
  return at !== undefined && (world.tick - at) / world.tickHz <= COAST_MISSILE.seenS;
}

/** Ships `f` sees and a missile may be spent on by its staff: warships that fight us, and troop ships with men aboard. */
export function menaces(world: World, f: number): Unit[] {
  let quays: V2[] | null = null;
  const nearPort = (p: V2): boolean => (quays ??= portsOf(world, f).map((x) => harbourOf(world, x.id)!.quay)).some((q) => dist(q, p) <= COAST_MISSILE.portM);
  return world.ships.filter((u) => u.hp > 0 && world.isHostile(f, u.owner) && !spares(world, f, u.owner) && sighted(world, f, u) && !isMerchant(u) && !isSupplyShip(u)
    // (who is putting men ashore is the business of the troops there)
    && ((isTroopShip(u) && u.ship!.aboard.length > 0 && !landingsOf(world, u.owner).some((g) => g.sea!.ship === u.id && g.sea!.stage === 'assault')) || (isWarship(u) && (world.time - u.lastFiredAt < COAST_MISSILE.firedS || nearPort(u.pos)))));
}

/** How many missiles of one volley the ships round `t` stop, about, those `f` sees. */
export function stops(world: World, f: number, t: Unit): number {
  let n = 0;
  for (const u of world.ships) if (u.hp > 0 && !world.isHostile(u.owner, t.owner) && (u === t || world.visibleTo[f].has(u.id)) && !dived(world, u) && dist(u.pos, t.pos) <= COAST_MISSILE.reachM) n += specOf(u).intercept;
  return n;
}

/** Where a round fired now is to be laid. */
export function aheadOf(t: Unit): V2 {
  const m = t.speedNow * COAST_MISSILE.flightS;
  return { x: t.pos.x + Math.cos(t.heading) * m, z: t.pos.z + Math.sin(t.heading) * m };
}

/** Is it a missile laid on a ship? */
export const seaRound = (p: Projectile): boolean => p.targetId !== null && missileRound(p.weapon?.id);

/** One tick of a missile on its way down to a ship: it is led to where the ship will be. */
export function steer(world: World, p: Projectile): void {
  const t = p.vel.y < 0 ? world.unitAlive(p.targetId) : null;
  if (!t || dived(world, t)) return;
  const g = world.data.rules.simulation.gravity_mps2;
  const h = Math.max(0, p.pos.y - world.map.sea!.level);
  const s = Math.max(0.5, (p.vel.y + Math.sqrt(p.vel.y * p.vel.y + 2 * g * h)) / g);
  const dx = (t.pos.x + Math.cos(t.heading) * t.speedNow * s - p.pos.x) / s - p.vel.x;
  const dz = (t.pos.z + Math.sin(t.heading) * t.speedNow * s - p.pos.z) / s - p.vel.z;
  const k = Math.min(1, (COAST_MISSILE.steerMps2 * world.dt) / Math.max(1e-6, Math.hypot(dx, dz)));
  p.vel.x += dx * k;
  p.vel.z += dz * k;
}

/** The anti-aircraft guns of the ships under a missile, as it comes into their fire: has one of them hit it? */
export function shotDown(world: World, p: Projectile): boolean {
  const top = world.map.sea!.level + COAST_MISSILE.heightM;
  if (p.vel.y >= 0 || p.prev.y < top || p.pos.y >= top) return false;
  for (const u of world.ships) {
    if (u.hp <= 0 || !world.isHostile(p.owner, u.owner) || dived(world, u) || specOf(u).intercept <= 0 || world.time < u.ship!.flakAt || dist(u.pos, p.pos) > COAST_MISSILE.reachM) continue;
    u.ship!.flakAt = world.time + COAST_MISSILE.againS;
    if (world.rngScatter.range(0, 1) < specOf(u).intercept) return true;
  }
  return false;
}
