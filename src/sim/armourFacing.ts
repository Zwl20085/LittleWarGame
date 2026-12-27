import type { UnitDef, WeaponDef } from '../data/types';
import { COMBAT } from './config';
import { armorFacing, armorValue, penetrationProbability, type ArmorFacing } from './formulas';
import { contactDistance } from './frontai';
import { ROUNDS_AB } from './rounds';
import { hostileMask } from './spatial';
import { TACTICS } from './tacticsTable';
import type { Unit } from './types';
import { angleDiff, clamp, DEG, dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage E, vehicle facing as a rule of play (V6_DESIGN 4.2). The plates stay where they were
 * (`units.csv` armor_front / armor_side / armor_rear, hull turn rate hull_turn_degps); this table holds
 * what is new: the arcs, the loss of penetration over range, the damage by plate, how fast a halted hull
 * pivots, and the numbers of the three automatic rules (hull toward the worst known anti-armour weapon,
 * side shots preferred, waiting for a side shot).
 *
 * The names `ARMOUR` / `ARMOUR_AB` belong to armour.ts (2.2 tank groups), so this table is ARMOUR_FACING.
 * With `ARMOUR_FACING_AB.on = false` every function here gives the 5.x result.
 */
export const ARMOUR_FACING = {
  /** Half angles off the hull's nose / tail: inside frontArcDeg the front plate is hit, inside rearArcDeg of the tail the rear plate, else the side. */
  frontArcDeg: 45,
  rearArcDeg: 45,
  /**
   * A direct-fire AP round keeps 1 - this of its penetration at its weapon's longest range (linear in between), by weapon; not listed: none.
   * The towed gun loses most: at 120 m it still gets through a heavy tank's front now and then, from about 150 m hardly ever (lab `*-heavy-front-*`).
   * Tank guns lose little: none but the heavy's gets through that front anyway, and more loss only spoils their flank shots.
   */
  penRangeLoss: { at_cannon: 0.25, light_cannon: 0.1, medium_cannon: 0.05, heavy_cannon: 0.1, rocket_launcher: 0.2 } as Record<string, number>,
  /**
   * Damage of a round that defeated the plate, by plate (ammunition behind the side, engine and fuel at the back). The chance
   * itself is formulas.penetrationProbability. 1.5 / 1.75: with 1 / 1.25 the range loss left a medium platoon's flank attack
   * on a heavy tank weaker than before stage E (lab `drill-flank`, `drill-rear`).
   */
  damageMul: { front: 1, side: 1.5, rear: 1.75 } as Record<ArmourArc, number>,
  /** A halted hull pivots at hull_turn_degps (units.csv: light 55, medium 42, heavy 30) x this; a class not listed: x 1. The heaviest takes longest to bring its front round. */
  pivotMul: { heavy_tank: 0.6 } as Readonly<Record<string, number>>,
  // ---- hull toward the danger (faceDanger) ----
  /** Known enemy anti-armour weapons within this are weighed (as TACTICS.senseR), when their range x reachK covers the vehicle. */
  dangerR: 270,
  reachK: 1.1,
  /** At most this many of them (the worst by danger on the side plate). */
  dangerMax: 6,
  /** The front stays with the weapon it is turned to until another is this many times as dangerous (or it is gone, out of reach or forgotten). */
  switchK: 1.5,
  /** Turning part of the way toward a second weapon must cut the expected damage per second by this share. */
  faceGain: 0.1,
  /** ... with both weapons at least this far inside the edge of the front arc. */
  arcMarginDeg: 5,
  /** The threats to a halted hull are weighed this often (s); the heading is held between. */
  weighS: 1,
  /** Turns smaller than this are not made. */
  faceMinDeg: 6,
  // ---- moving up for the shot (tacticsThreat.movesUp) ----
  /** A tank with nothing in range and a known enemy tank whose gun reaches it moves up to upK x its own range ... */
  upK: 0.9,
  /** ... when that tank shows it a side or rear, or is under upHurt of its strength, and is no farther beyond its range than upM. */
  upHurt: 0.5,
  upM: 60,
  /** It goes no farther than this from its slot (attacking or holding). */
  upLeashM: 90,
  // ---- side shots preferred (sideShotBias) ----
  /** Target score: TACTICS.flankBonus for a side or rear plate, less proofK x what the chance on the plate shown lacks to proofBelow (a plate that shrugs the round off). */
  proofK: 0.2,
  proofBelow: 0.5,
  // ---- waiting for a side shot (waitsForSide; ARMOUR_FACING_AB.waitSide) ----
  /** A halted anti-armour unit nobody shoots at holds fire on a vehicle while its chance on the plate shown is below waitPen ... */
  waitPen: 0.3,
  /** ... the vehicle is beyond waitNearK x the weapon's range, and the wait has lasted less than waitMaxS. */
  waitNearK: 0.5,
  waitMaxS: 25,
} as const;

/**
 * Switches (lab: `--ab ARMOUR_FACING_AB=off`): `on` the hit rule (arcs of this table, range loss, damage by
 * plate, pivot rate); `face` the hull-toward-danger reflex; `sidePref` the target term; `moveUp` closing in on a tank that shows its side or is hurt; `cue` deflected rounds
 * show a ricochet instead of a burst; `waitSide` anti-armour units wait for a side shot (lab: `wait-*` in scenarios/facing.json).
 */
export const ARMOUR_FACING_AB = { on: true, face: true, sidePref: true, moveUp: true, cue: true, waitSide: true };

export type ArmourArc = ArmorFacing;

/** A unit with real plates: small arms cannot hurt it (the rule of combat.canEngage). */
export const plated = (def: UnitDef): boolean => def.kind === 'vehicle' && def.armorSide > COMBAT.smallArmsArmorCutoff;

/** Which plate a shot arriving from bearing `fromBearing` (target to shooter) meets on a hull heading `hull`. */
export function arcHit(hull: number, fromBearing: number): ArmourArc {
  if (!ARMOUR_FACING_AB.on) return armorFacing(hull, fromBearing);
  const d = Math.abs(angleDiff(hull, fromBearing));
  if (d <= ARMOUR_FACING.frontArcDeg * DEG) return 'front';
  if (d >= Math.PI - ARMOUR_FACING.rearArcDeg * DEG) return 'rear';
  return 'side';
}

/** Penetration of weapon `w` at `range` m: direct-fire rounds lose up to penRangeLoss[weapon] at the weapon's longest range. */
export function penAtRange(w: Pick<WeaponDef, 'id' | 'penetration' | 'range' | 'fireMode'>, range: number): number {
  if (!ARMOUR_FACING_AB.on || w.fireMode !== 'direct_projectile' || w.range <= 0) return w.penetration;
  return w.penetration * (1 - (ARMOUR_FACING.penRangeLoss[w.id] ?? 0) * clamp(range / w.range, 0, 1));
}

export const plateDamageMul = (arc: ArmourArc): number => (ARMOUR_FACING_AB.on ? ARMOUR_FACING.damageMul[arc] : 1);

/** The whole rule for one hit: plate met, chance to defeat it, damage factor. `penetration` is what arrives (after range). */
export function hitOn(def: UnitDef, hull: number, fromBearing: number, penetration: number): { arc: ArmourArc; chance: number; damageMul: number } {
  const arc = arcHit(hull, fromBearing);
  // Small arms never hurt a plated vehicle, whichever plate (a light tank's rear is thinner than the cut-off).
  const chance = ARMOUR_FACING_AB.on && plated(def) && penetration <= COMBAT.smallArmsPenCutoff ? 0 : penetrationProbability(penetration, armorValue(def, arc));
  return { arc, chance, damageMul: plateDamageMul(arc) };
}

/** Chance that `w` fired from `from` defeats the plate `t` shows it now. */
export function chanceFrom(w: WeaponDef, from: V2, t: Unit, hull = t.heading): number {
  return hitOn(t.def, hull, headingTo(t.pos, from), penAtRange(w, dist(from, t.pos))).chance;
}

/** Pivot rate of a halted hull (rad / s). */
export function pivotRate(def: UnitDef): number {
  const k = ARMOUR_FACING_AB.on ? ARMOUR_FACING.pivotMul[def.id] ?? 1 : 1;
  return def.hullTurnDegps * DEG * k;
}

/** Does this weapon count as anti-armour? */
const antiArmour = (w: WeaponDef | null): w is WeaponDef => !!w && w.fireMode !== 'ballistic' && w.penetration >= TACTICS.atPenetration;

export interface Danger { readonly pos: V2; readonly w: WeaponDef; readonly d: number; readonly id?: number }

/** Expected damage per second on `def` at `at` with hull heading `hull` from the weapons in `ds`. */
export function expectedHarm(def: UnitDef, at: V2, hull: number, ds: readonly Danger[]): number {
  let sum = 0;
  for (const g of ds) {
    const h = hitOn(def, hull, headingTo(at, g.pos), penAtRange(g.w, g.d));
    sum += h.chance * h.damageMul * (g.w.damage / Math.max(0.1, g.w.interval)) * g.w.accuracy;
  }
  return sum;
}

/** How dangerous one weapon is to `def`: what it does a second to the side plate. */
const menace = (def: UnitDef, g: Danger): number =>
  penetrationProbability(penAtRange(g.w, g.d), def.armorSide) * (g.w.damage / Math.max(0.1, g.w.interval)) * g.w.accuracy;

/**
 * The ONE weapon the hull keeps its front to: the most dangerous, unless the one faced now (`keep`, else the worst inside the
 * front arc) is within switchK of it. A hull has one front: attackers from two directions cannot both be faced, and
 * more of the same on the flank do not turn it away from the one it fights.
 */
export function pickThreat(def: UnitDef, at: V2, hull: number, ds: readonly Danger[], keep = -1): Danger {
  let worst = ds[0];
  let ahead: Danger | null = null;
  let kept: Danger | null = null;
  for (const g of ds) {
    if (menace(def, g) > menace(def, worst)) worst = g;
    if (g.id !== undefined && g.id === keep) kept = g;
    if (arcHit(hull, headingTo(at, g.pos)) === 'front' && (!ahead || menace(def, g) > menace(def, ahead))) ahead = g;
  }
  const now = kept ?? ahead;
  return now && menace(def, worst) <= menace(def, now) * ARMOUR_FACING.switchK ? now : worst;
}

/**
 * The hull heading against the threats `ds` when `faced` is kept on the front plate: straight at it, or turned part of the
 * way toward another that fits into the front arc with it (two guns 80 degrees apart are both faced from between).
 * Null: the present heading does as well (within faceGain) and has `faced` well inside the arc.
 */
export function bestHull(def: UnitDef, at: V2, hull: number, ds: readonly Danger[], faced: Danger | null = ds.length > 0 ? pickThreat(def, at, hull, ds) : null): number | null {
  if (!faced) return null;
  const to = headingTo(at, faced.pos);
  let best = to;
  let bh = expectedHarm(def, at, to, ds);
  for (const g of ds) {
    const off = angleDiff(to, headingTo(at, g.pos));
    if (g === faced || Math.abs(off) / 2 > (ARMOUR_FACING.frontArcDeg - ARMOUR_FACING.arcMarginDeg) * DEG) continue;
    const v = expectedHarm(def, at, to + off / 2, ds);
    if (v < bh * (1 - ARMOUR_FACING.faceGain)) { bh = v; best = to + off / 2; }
  }
  const inside = Math.abs(angleDiff(hull, to)) <= (ARMOUR_FACING.frontArcDeg - ARMOUR_FACING.arcMarginDeg) * DEG;
  if (inside && best !== to && expectedHarm(def, at, hull, ds) <= bh / (1 - ARMOUR_FACING.faceGain)) return null;
  return Math.abs(angleDiff(hull, best)) < ARMOUR_FACING.faceMinDeg * DEG ? null : best;
}

/** The weapon a hull is kept to, when that was last weighed, and the heading asked for then (null: it stood right). */
const facing = new WeakMap<Unit, { id: number; at: number; h: number | null }>();
const SC: Unit[] = [];
const DS: Danger[] = [];

/** Squads seen with a launcher: a bit for each side that saw it. */
const launchers = new WeakMap<Unit, number>();
/** Has side `f` seen that `e` carries a launcher (it sees the squad now, or saw it before)? */
export function launcherSeen(world: World, f: number, e: Unit): boolean {
  if (!e.launcher || !ROUNDS_AB.on || !ROUNDS_AB.rockets) return false;
  const m = launchers.get(e) ?? 0;
  if (m & (1 << f)) return true;
  if (!world.visibleTo[f].has(e.id)) return false;
  launchers.set(e, m | (1 << f));
  return true;
}

/** The known enemy anti-armour weapons that reach `u` (the worst ARMOUR_FACING.dangerMax by what they do to its side plate). */
export function dangersTo(world: World, u: Unit): Danger[] {
  DS.length = 0;
  for (const e of world.spatial.queryOwners(u.pos.x, u.pos.z, ARMOUR_FACING.dangerR, hostileMask(world, u.owner), SC)) {
    // (a squad seen with a launcher is an anti-armour weapon as far as that reaches; whether it has a rocket left, or is told to hold it, nobody over here knows)
    const w = antiArmour(e.primary) ? e.primary : launcherSeen(world, u.owner, e) ? world.data.weapons.get('rocket_launcher') : undefined;
    if (e.hp <= 0 || e.routing || !w || e.ridingTankId != null || e.rail?.stage === 'aboard' || !world.knows(u.owner, e)) continue;
    const d = dist(u.pos, e.pos);
    if (d > w.range * ARMOUR_FACING.reachK) continue;
    DS.push({ pos: e.pos, w, d, id: e.id });
  }
  if (DS.length > ARMOUR_FACING.dangerMax) {
    DS.sort((a, b) => menace(u.def, b) - menace(u.def, a));
    DS.length = ARMOUR_FACING.dangerMax;
  }
  return DS;
}

/**
 * Reflex of a halted plated vehicle, whatever its order or mission (behavior.thinkUnit, beside squadState.updateState,
 * which does the same for foot): the front to the most dangerous known anti-armour weapon, and kept there (pickThreat). Only sets `faceHeading`
 * (movement.faceStopped turns the hull at its pivot rate; any new route clears it), so it never moves a unit or delays
 * an order. False: nothing known, and tacticsThreat.faceThreat's heading (toward the target) stands.
 */
export function faceDanger(world: World, u: Unit): boolean {
  // The player said which way: his word is the last one.
  const said = u.manual?.type === 'hold' ? u.manual.facing : undefined;
  if (said !== undefined && u.def.kind === 'vehicle' && !u.moving && u.hp > 0) {
    u.faceHeading = Math.abs(angleDiff(u.heading, said)) < 0.01 ? undefined : said;
    return true;
  }
  if (!ARMOUR_FACING_AB.on || !ARMOUR_FACING_AB.face || u.routing || u.hp <= 0 || !plated(u.def)) return false;
  const m = facing.get(u);
  if (u.moving) {
    if (m) m.at = -Infinity;
    return false;
  }
  if (m && world.time - m.at < ARMOUR_FACING.weighS) {
    u.faceHeading = m.h ?? undefined;
    return true;
  }
  // Far behind the line (as tacticsSense.sense): nothing to weigh.
  if (world.frontInfo[u.owner] && contactDistance(world, u.owner, u.pos) > ARMOUR_FACING.dangerR + TACTICS.senseGridSlackM) return false;
  const ds = dangersTo(world, u);
  if (ds.length === 0) return false;
  const faced = pickThreat(u.def, u.pos, u.heading, ds, m?.id);
  // (It has the last word: tacticsThreat.faceThreat may have asked for the way to the gun's target a moment ago.)
  const h = bestHull(u.def, u.pos, u.heading, ds, faced);
  u.faceHeading = h ?? undefined;
  facing.set(u, { id: faced.id ?? -1, at: world.time, h });
  return true;
}

/**
 * Target-score term of an anti-armour weapon on a plated vehicle: TACTICS.flankBonus when it shows its side or rear,
 * and a small deduction for a plate the round will hardly defeat (a heavy tank's front at range).
 */
export function sideShotBias(u: Unit, w: WeaponDef, t: Unit): number {
  const h = hitOn(t.def, t.heading, headingTo(t.pos, u.pos), penAtRange(w, dist(u.pos, t.pos)));
  return (h.arc === 'front' ? 0 : TACTICS.flankBonus) - ARMOUR_FACING.proofK * Math.max(0, ARMOUR_FACING.proofBelow - h.chance);
}
export const sidePrefOn = (): boolean => ARMOUR_FACING_AB.on && ARMOUR_FACING_AB.sidePref;

const waitSince = new WeakMap<Unit, { id: number; at: number }>();

/**
 * "Wait for a side shot" (on since the rocket step: 3 AT guns and 2 rifle squads in a trench took 249 money of heavy tanks instead of 158, 72 seeds): a halted anti-armour unit that nobody is shooting at holds its fire on
 * a plated vehicle that shows it a plate it will hardly defeat, while that vehicle is still far, for at most
 * waitMaxS a target. `underFire`: shot at in the last seconds. Crews only: a tank that waits stands still, and rockets have their own rule (rocketTeam.ts).
 */
export function waitsForSide(world: World, u: Unit, t: Unit, underFire: boolean): boolean {
  if (!ARMOUR_FACING_AB.on || !ARMOUR_FACING_AB.waitSide || u.def.kind !== 'crew' || underFire || u.moving || !antiArmour(u.primary) || !plated(t.def)) return false;
  const w = u.primary;
  if (dist(u.pos, t.pos) <= w.range * ARMOUR_FACING.waitNearK || chanceFrom(w, u.pos, t) >= ARMOUR_FACING.waitPen) {
    waitSince.delete(u);
    return false;
  }
  let st = waitSince.get(u);
  if (!st || st.id !== t.id) waitSince.set(u, (st = { id: t.id, at: world.time }));
  return world.time - st.at < ARMOUR_FACING.waitMaxS;
}
