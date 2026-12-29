import { cutOffNow, cutOffRules } from './capitalCutOff';
import { BODY_UNITS } from './commandTable';
import { isSupplyTruck } from './formulas';
import { hostileMask } from './spatial';
import { unitValue } from './strength';
import { isArmedThreat } from './threat';
import type { Faction, Unit } from './types';
import { angleDiff, dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * HOW IS THE CAPITAL? The one place that says so; everybody else reads these facts and asks nothing of the field himself.
 * There are three, because three different things happen, and each has its own consequence:
 *
 *   threatened  `Faction.command.homeThreat.alert`: a body of the enemy will be at the capital before those who should meet it.
 *               Or it is besieged already. A forecast of the force plan (groups/forcePlanInput.ts writes it at its looks). The groups come home, and no
 *               research, expansion or bridge blowing for a push is begun.
 *   besieged    `Faction.besieged`: a superior enemy stands at it now. Nothing rolls out; raids are called home.
 *   cut off     `Faction.cutOff`: no way out is open (capitalCutOff.ts). It lives on what it has: `share` of the refill of
 *               its stock (settlements.stockSecond) and `income_share` of its own output (sim.economySecond).
 *
 * `capitalSecond` works out the last two once a second, before anything reads them. When a side has lost the war its ring of
 * strongpoints stands down: that is about the whole war and not about the capital (capitalDefence.ringSupported).
 */
export function capitalSecond(world: World, connected: (f: number, p: V2) => boolean): void {
  for (const f of world.factions) {
    if (!f.alive) continue;
    const besieged = besiegedNow(world, f);
    if (besieged && !f.besieged) world.note(f.id, 'log.capitalBesieged', {}, 'warn');
    f.besieged = besieged;
    const cut = cutOffNow(world, f.id, f.cutOff === true, connected);
    if (cut && !f.cutOff) world.note(f.id, 'log.capitalCutOff', { pct: Math.round(cutOffRules(world).share * 100), out: Math.round(cutOffRules(world).income_share * 100) }, 'alert');
    if (!cut && f.cutOff) world.note(f.id, 'log.capitalReconnected', {}, 'info');
    f.cutOff = cut;
  }
}

/** What a capital gets of its stock's refill, and of its own output, this second. */
export const capitalRefill = (world: World, f: Faction): number => (f.cutOff ? cutOffRules(world).share : 1);
export const capitalOutput = (world: World, f: Faction): number => (f.cutOff ? cutOffRules(world).income_share : 1);

/** The town of a capital: an enemy this near is in it (m; 0: the siege rule is off). */
const townRadius = (world: World): number => world.data.rules.victory.siege_blocks_production_radius_m ?? 0;

/** What the force plan says of the threat to the capital (groups/forcePlanInput.ts writes it). */
export interface HomeThreat {
  /** An attack is coming. */
  alert: boolean;
  /** Bearing from the capital toward it (rad); of use while `alert`. */
  bearing: number;
  /** The known enemy value on it. */
  enemy: number;
}

export const createHomeThreat = (): HomeThreat => ({ alert: false, bearing: 0, enemy: 0 });

/** A unit that counts in a siege, on either side: living, armed, able to move, not routed; no truck. */
const canFightNow = (u: Unit): boolean => u.hp > 0 && u.primary !== null && !isSupplyTruck(u.def) && !u.fixed && !u.routing;

/** What the fighting units of the sides in `mask` within r of p that `counts` takes are worth (P + M, by their hit points). */
function fightingValue(world: World, p: V2, r: number, mask: number, counts: (u: Unit) => boolean = () => true): number {
  let sum = 0;
  for (const u of world.spatial.queryOwners(p.x, p.z, r, mask)) if (canFightNow(u) && counts(u)) sum += unitValue(u);
  return sum;
}

/**
 * IS THE CAPITAL BESIEGED? Then nothing rolls out of it: a capital that cannot be refilled can be taken.
 * A siege is a SUPERIORITY: hostile fighting units within `siege_blocks_production_outer_radius_m` worth more than the side's own
 * (and its allies') there, and either in the town already (one within `siege_blocks_production_radius_m`) or an army, worth
 * `siege_blocks_production_outer_value`. A squad that has slipped in among the defenders stops nothing: that is when the side
 * wants its finished units most, and they come out of the gates he does not stand at. An enemy in sight is no siege either: on a
 * small map the front itself runs within that radius of both capitals.
 * Level forces do not switch it to and fro: once on, it ends only when the enemy is worth less than
 * `siege_blocks_production_outer_ends_ratio` of the defenders (or of that least value). Roll-outs add to the defenders,
 * so they can only keep a siege from beginning; while it lasts, relief has to come from outside or the enemy has to lose.
 */
function besiegedNow(world: World, f: Faction): boolean {
  const v = world.data.rules.victory;
  const inner = townRadius(world);
  if (inner <= 0) return false;
  const hq = world.hqPos(f.id);
  const foes = hostileMask(world, f.id);
  const armed = (u: Unit): boolean => isArmedThreat(world, f.id, u);
  const r = Math.max(inner, v.siege_blocks_production_outer_radius_m ?? 0);
  const k = f.besieged ? v.siege_blocks_production_outer_ends_ratio ?? 1 : 1;
  const enemy = fightingValue(world, hq, r, foes, armed);
  if (enemy <= 0 || enemy <= fightingValue(world, hq, r, ~foes) * k) return false;
  return enemy >= (v.siege_blocks_production_outer_value ?? 0) * k || world.spatial.findOwner(hq.x, hq.z, inner, foes, armed) !== null;
}

export const ARRIVAL = {
  /** Known units farther from the capital than this are not looked at (m; the home alarm's forecast distance). */
  reachM: 2000,
  /** A unit is on its way to the capital when it moves and its course is within this of the direction to it (rad). */
  courseRad: 0.6,
  /** The way on the ground over the straight line. */
  detour: 1.25,
} as const;

/** An enemy army on its way to a capital, from what is known of it: seconds until a body of it is there, how many units, and their middle. */
export interface HomeArrival { readonly etaS: number; readonly units: number; readonly at: { readonly x: number; readonly z: number } }

/**
 * WHEN IS IT HERE? The known hostile fighting units that have come through to `f`'s own ground (`ours`) and march on its capital; the time is that of the unit
 * that makes them a body (BODY_UNITS), at the pace each has now. Null: none known on its way (or fewer than a body).
 * An estimate at this moment: who stops to fight is not in it until he goes on. Reads only; the HUD asks it of the mirror.
 */
export function homeArrival(world: World, f: number, ours: (p: V2) => boolean): HomeArrival | null {
  const c = world.hqPos(f);
  const townM = townRadius(world);
  const on: { s: number; x: number; z: number }[] = [];
  for (const u of world.aliveUnits) {
    if (u.hp <= 0 || u.fixed || !u.moving || u.routing || u.primary === null || u.speedNow < 0.2 || !world.isHostile(f, u.owner)) continue;
    const d = dist(u.pos, c);
    if (d <= townM || d > ARRIVAL.reachM || !world.knows(f, u) || !ours(u.pos)) continue;
    const off = Math.abs(angleDiff(u.heading, headingTo(u.pos, c)));
    if (off > ARRIVAL.courseRad) continue;
    on.push({ s: ((d - townM) * ARRIVAL.detour) / u.speedNow, x: u.pos.x, z: u.pos.z });
  }
  if (on.length < BODY_UNITS) return null;
  on.sort((a, b) => a.s - b.s);
  return { etaS: on[BODY_UNITS - 1].s, units: on.length, at: { x: on.reduce((n, p) => n + p.x, 0) / on.length, z: on.reduce((n, p) => n + p.z, 0) / on.length } };
}
