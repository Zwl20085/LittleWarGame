import { unitValue } from './strength';
import { heldEncircling } from './encircle';
import { ringLayout, sharedTargetShare } from './ringSlots';
import { hostileMask } from './spatial';
import { EAGER, stormOn } from './strategyai';
import { closesIn } from './duelStorm';
import { PRESS, pressTarget } from './press';
import { duelLead, duelLeader, FOCUS_AB } from './warFocus';
import type { Faction, Fort, Front, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { isSupplyTruck } from './formulas';

/**
 * Round 4 (lead: "wars must end again"): the decisive offensive against a fortified, garrisoned
 * capital becomes a siege-and-storm run by the existing siege op (doctrine.ts):
 *   form  — the groups mass on the siege ring outside the defenders' direct-fire range and every
 *           gun of the besieging groups deploys within range of the capital's works and garrison;
 *   storm — once the mass at the capital is ≥ `massRatio` × the forecast defence (or the forecast
 *           has dropped under the guns), the ring storms;
 *   dig   — a stalled storm falls back to the ring, digs trenches and lets the guns work, then
 *           storms again once the garrison has been worn down.
 * The forecast is the attacker's mirror of homeguard's: known enemy value around the capital
 * (fixed strongpoints included) plus the finished works there.
 */
export const STORM = {
  /** Defence forecast: known hostile value within this radius of the capital… */
  defenceR: 320,
  /** …plus this much value per finished trench / sandbag line within `defenceR`. */
  trenchValue: 160,
  sandbagValue: 80,
  /** 2.0: finished pillbox / bunker value (the building; its garrison counts as units). */
  pillboxValue: 300,
  bunkerValue: 550,
  /** Our value within `massR` of the capital that counts as the storm mass. */
  massR: 500,
  /** Storm at mass ≥ massRatio × forecast; after `formMaxS` storm anyway at ≥ minRatio, else dig. */
  massRatio: 1.6,
  minRatio: 1.1,
  formMinS: 40,
  formMaxS: 150,
  /** A storm stalls when, after `stallS`, the forecast is still ≥ stallKeep × its value at the start and the mass < 1.5 × it. */
  stallS: 75,
  stallKeep: 0.8,
  /** Dig phase: storm again once the forecast has fallen to wornShare × its value when digging began (or mass ≥ massRatio ×), between digMinS and digMaxS. */
  wornShare: 0.7,
  digMinS: 60,
  digMaxS: 200,
  /** Whole capital siege gives up (timeout) after this long. */
  maxS: 1200,
  /** A group within this distance of an enemy capital it targets lays siege to it (instead of marching frontal). */
  engageM: 1800,
  /** Siege only when the forecast is at least this share of the group (an empty capital is simply taken). */
  minDefenceShare: 0.2,
  /** Storm: the whole line's slots close on the capital (innermost ring of this radius, ±stormArc toward our side; 5.1 crowding: 25 -> 20 m, inside victory.command_radius_m 38 m; rings outward from it). */
  stormRingM: 20,
  stormArc: 1.4,
  /**
   * 5.1 tempo (Lead decision, item 5c): our units holding encirclement settlements round the capital
   * (encircle.ts heldEncircling: flank / far side, 300-1800 m out), within encircleHoldR of one and
   * outside massR, count at this share toward the storm mass: the ring that cuts the capital off is part
   * of the siege. The cap of ENCIRCLE.maxAssaultFronts assaulting fronts is unchanged.
   */
  encircleMassShare: 0.5,
  encircleHoldR: 200,
} as const;

const value = (u: Unit): number => unitValue(u); // 6.0: the one strength estimate (strength.ts)

/** Is this group's target an enemy capital it should besiege (round 4 on)? */
export const capitalSiege = (s: Front): boolean => stormOn() && STORM_AB.siege && s.targetCity !== null;

/**
 * Round 5 finisher (user: the only victory is occupying every enemy capital). A side whose
 * population is ≥ `popRatio` × its strongest remaining enemy's, with stock ≥ `stockShare` of the
 * caps (or pop-capped), finishes: home defence keeps only its guards, every group besieges the
 * finish target's capital, garrisons are stripped, and with an army ≥ `forceArmyRatio` × the
 * defender's the storm is forced and never falls back to digging.
 */
export const FINISH = {
  popRatio: 1.3,
  /** Stays on until the ratio falls below this (hysteresis). */
  offRatio: 1.15,
  stockShare: 0.5,
  fullness: 0.95,
  forceArmyRatio: 1.5,
  garrisonShare: 0.05,
  /** Occupation detachments kept while finishing (was 3–10). */
  occupyDetachments: 2,
  releaseCalmS: 15,
  /**
   * 3.0 (WP-T, 4-FFA pace): finishing a broken side does not need us to dwarf the strongest enemy.
   * The finish target holds below `brokenHeldShare` of the living factions' mean settlements, we
   * field `brokenArmyRatio` × its known army, are at least `brokenStrongestRatio` × the strongest
   * enemy's population and `brokenFullness` full. Soak: three sides each 2–5 × a beaten maneuver
   * AI never closed on its capital in 30 min because nobody dwarfed the other two.
   */
  brokenHeldShare: 0.65,
  brokenArmyRatio: 1.5,
  brokenStrongestRatio: 0.8,
  brokenFullness: 0.7,
} as const;

/** Lab switch for the 3.0 broken-target finisher (FINISH_BROKEN=0 in soak A/B runs). */
export const FINISH_AB = { broken: true };

/** Settlements held by `id` ÷ the mean of the living factions (1 = average). */
function heldShare(world: World, id: number): number {
  let mine = 0;
  let all = 0;
  for (const o of world.objectives) {
    if (o.owner < 0 || o.kind === 'point' || !world.factions[o.owner]?.alive) continue;
    all++;
    if (o.owner === id) mine++;
  }
  const alive = world.factions.filter((f) => f.alive).length;
  return all > 0 ? (mine * alive) / all : 1;
}

/** Update `command.finisher` and `command.finishArmyRatio` (every HQ think, from assessMood's numbers). */
export function assessFinisher(world: World, f: Faction, army: number, known: Map<number, number>): void {
  const hc = f.command;
  if (!stormOn()) {
    hc.finisher = false;
    hc.finishArmyRatio = 0;
    return;
  }
  let strongest = 0;
  for (const e of world.factions) if (e.alive && e.id !== f.id && world.isHostile(f.id, e.id)) strongest = Math.max(strongest, e.popPresent);
  const econ = world.data.rules.economy;
  const rich = f.p + f.m >= (econ.cap_p + econ.cap_m) * FINISH.stockShare || hc.fullness >= FINISH.fullness;
  const ratio = f.popPresent / Math.max(1, strongest);
  hc.finishArmyRatio = hc.finishTarget >= 0 ? army / Math.max(1, known.get(hc.finishTarget) ?? 0) : 0;
  const fin = hc.finishTarget;
  const brokenFin = FINISH_AB.broken && fin >= 0 && !!world.factions[fin]?.alive && heldShare(world, fin) < FINISH.brokenHeldShare
    && hc.finishArmyRatio >= brokenArmyRatio() && ratio >= FINISH.brokenStrongestRatio && hc.fullness >= FINISH.brokenFullness
    && !finishedByOther(world, f, fin);
  const isDuel = duel(world, f);
  // 5.1 war focus (warFocus.ts): in a duel only the leader finishes (both finishing met midway for 12 min).
  if (FOCUS_AB.duelLeader && ENDGAME_AB.duel && isDuel) {
    hc.finisher = strongest > 0 && fin >= 0 && duelLead(world, f, ratio);
    return;
  }
  const duelFin = ENDGAME_AB.duel && fin >= 0 && isDuel && (hc.finisher ? ratio >= ENDGAME.duelOffRatio : ratio >= ENDGAME.duelPopRatio);
  hc.finisher = strongest > 0 && (brokenFin || duelFin || (hc.finisher ? ratio >= FINISH.offRatio : ratio >= FINISH.popRatio && rich));
}

/**
 * 5.1 endgame (lead: wars must end; .probe/5.1/endgame): finishing commits sooner.
 * - Duel (one hostile faction left): seed 7 ran f0 vs f3 for 12 min at pop ratio 0.9-1.1 with neither a
 *   finisher (popRatio 1.3), both keeping a front recalled at home and sieges cycling form/dig 600+ m out.
 *   In a duel a side at ≥ duelPopRatio × the enemy's population finishes (off below duelOffRatio) and
 *   forces the storm at ≥ duelForceRatio × its known army.
 * - Broken target (FINISH.broken*): seed 3 f3 fought broken f2 (held share 0.55) at army ratio 1.2-1.5 for
 *   15 min, under FINISH.brokenArmyRatio 1.5: the broken finisher starts at brokenArmyRatio here and forces
 *   the storm at brokenForceRatio.
 */
export const ENDGAME = {
  duelPopRatio: 0.9,
  duelOffRatio: 0.75,
  duelForceRatio: 0.9,
  brokenArmyRatio: 1.2,
  brokenForceRatio: 1.2,
  /** Finish-target choice (command.chooseFinishTarget): a capital another side is finishing scores this x worse (ENDGAME_AB.pileOn). */
  pileOnScoreMul: 3,
} as const;

/**
 * A/B switches (scripts only): duel finisher, broken finisher at ENDGAME's ratios (off = FINISH's), and
 * `brokenExclusive`: no broken finisher on a target another faction is already finishing, unless ours has
 * held that finish target ≥ EAGER.finishKeepS (seed 7 regression: two sides piled onto one broken capital).
 * `pileOn` (off: only tried together with the behind-line assembly in the on2 runs, not on its own):
 * the finish-target choice avoids capitals another side is finishing (ENDGAME.pileOnScoreMul).
 */
export const ENDGAME_AB = { duel: true, broken: true, brokenExclusive: true, pileOn: false };

/** Another living side is a finisher on `target`, which is not `f`'s current finish target (ENDGAME_AB.pileOn). */
export function pileOn(world: World, f: Faction, target: number): boolean {
  if (!ENDGAME_AB.pileOn || f.command.finishTarget === target) return false;
  return world.factions.some((g) => g.alive && g.id !== f.id && g.command.finisher && g.command.finishTarget === target);
}

/** Another living faction is a finisher on `target` and `f` has not held it as its finish target for finishKeepS. */
export function finishedByOther(world: World, f: Faction, target: number): boolean {
  if (!ENDGAME_AB.brokenExclusive || world.time - f.command.finishSince >= EAGER.finishKeepS) return false;
  return world.factions.some((g) => g.alive && g.id !== f.id && g.command.finisher && g.command.finishTarget === target);
}

/**
 * 5.1 endgame (seed 7 duel: 40 %+ of each army on raid / rear guard / hunt / screen / garrison / occupation
 * or > 1.2 km away): in a duel, as when finishing, no raids or rear guards, garrisons at FINISH's share,
 * at most `occupyDetachments` occupations and hunts / screens within `huntShare` of the army; the rest
 * return to the line fronts.
 */
export const ENDGAME_ROLES = { huntShare: 0.04, occupyDetachments: 2 } as const;

/** A/B switch (scripts only): duel side-role cut (off = only a finisher cuts them, as before). */
export const ENDGAME_ROLES_AB = { on: true };

/** Does `f` cut its side roles (finisher, or 5.1 endgame: a duel)? */
export function sideRolesCut(world: World, f: Faction): boolean {
  return f.command.finisher || (ENDGAME_ROLES_AB.on && duel(world, f));
}

/** Exactly one living faction is hostile to `f`. */
export function duel(world: World, f: Faction): boolean {
  let n = 0;
  for (const e of world.factions) if (e.alive && e.id !== f.id && world.isHostile(f.id, e.id)) n++;
  return n === 1;
}

/** Army ratio at which a broken target makes a finisher (ENDGAME_AB.broken: ENDGAME's, else FINISH's). */
const brokenArmyRatio = (): number => (ENDGAME_AB.broken ? ENDGAME.brokenArmyRatio : FINISH.brokenArmyRatio);

/** This group is the finisher's storm on its finish target, with the army to force it (`world`: the 5.1 endgame ratios). */
export function forcedStorm(f: Faction, s: Front, world?: World): boolean {
  if (!f.command.finisher || s.targetCity === null || s.targetCity !== f.command.finishTarget) return false;
  const r = f.command.finishArmyRatio;
  if (r >= FINISH.forceArmyRatio) return true;
  if (!world) return false;
  // 5.1 war focus: the duel leader's storm is always forced (the trailer holds its capital ring; warFocus.ts).
  if (ENDGAME_AB.duel && duelLeader(world, f)) return true;
  // 5.1: so is a dominant side's storm of the enemy it presses, with 3+ sides alive (press.ts).
  if (!duel(world, f) && pressTarget(world, f) === s.targetCity) return true;
  if (ENDGAME_AB.duel && duel(world, f) && r >= ENDGAME.duelForceRatio) return true;
  return ENDGAME_AB.broken && r >= ENDGAME.brokenForceRatio && heldShare(world, s.targetCity) < FINISH.brokenHeldShare;
}

/** Lab switch for the capital siege alone (the rest of round 4 stays on). */
export const STORM_AB = { siege: true };

/** Forecast defence of capital `city` as seen by faction `f` (known units + finished works). */
export function capitalDefence(world: World, f: number, city: number): number {
  const hq = world.hqPos(city);
  let v = 0;
  for (const u of world.spatial.queryOwners(hq.x, hq.z, STORM.defenceR, hostileMask(world, f))) {
    if (u.hp > 0 && u.owner === city && world.knows(f, u)) v += value(u);
  }
  for (const w of world.forts) {
    if (w.owner !== city || w.hp <= 0 || w.progress < 1 || dist(w.pos, hq) > STORM.defenceR) continue;
    if (w.kind === 'trench') v += STORM.trenchValue;
    else if (w.kind === 'sandbag') v += STORM.sandbagValue;
    // 2.1: a building counts only as far as it is manned (empty concrete deterred the finisher).
    else if (w.kind === 'pillbox') v += STORM.pillboxValue * mannedShare(world, w);
    else if (w.kind === 'bunker') v += STORM.bunkerValue * mannedShare(world, w);
  }
  return v;
}

/** Share of a building's slots held by living occupants (0 … 1). */
function mannedShare(world: World, w: Fort): number {
  const ids = w.occupants ?? (w.occupant !== null ? [w.occupant] : []);
  let n = 0;
  for (const id of ids) if (world.unitAlive(id)) n++;
  return Math.min(1, n / Math.max(1, w.capacity ?? 1));
}

/**
 * Our value within `massR` of the capital (every group converging on it counts); with `city` (the
 * capital's faction) also the encircling holders at STORM.encircleMassShare.
 */
export function stormMass(world: World, f: number, at: V2, city = -1): number {
  let v = 0;
  for (const u of world.spatial.query(at.x, at.z, STORM.massR)) {
    if (u.owner === f && u.hp > 0 && !u.fixed && !isSupplyTruck(u.def)) v += value(u);
  }
  return city >= 0 ? v + encircleMass(world, f, at, city) : v;
}

/** Value of our units holding the encirclement settlements round capital `city` (outside massR), at the share. */
export function encircleMass(world: World, f: number, at: V2, city: number): number {
  const held = heldEncircling(world, f, city);
  if (held.length === 0 || STORM.encircleMassShare <= 0) return 0;
  const r2 = STORM.encircleHoldR * STORM.encircleHoldR;
  const m2 = STORM.massR * STORM.massR;
  let v = 0;
  for (const u of world.unitsOf(f)) {
    if (u.hp <= 0 || u.fixed || isSupplyTruck(u.def)) continue;
    if ((u.pos.x - at.x) ** 2 + (u.pos.z - at.z) ** 2 <= m2) continue;
    if (held.some((o) => (u.pos.x - o.pos.x) ** 2 + (u.pos.z - o.pos.z) ** 2 <= r2)) v += value(u);
  }
  return v * STORM.encircleMassShare;
}

/**
 * Storm slots: arcs round the capital itself, facing our side (the line closes on the HQ instead of
 * creeping with the front). 5.1 crowding round 4: concentric rings from STORM.stormRingM out at the
 * town interval (open-ground interval beyond the city's edge), each front sharing the capital on its
 * own sub-arc (was one 25 m ring of <= 48 points for every front: 400 units on a 70 m arc).
 */
export function stormRing(world: World, f: number, s: Front, n: number): V2[] {
  if (!STORM_RING_AB.rings) return legacyStormRing(world, f, s, n);
  const home = Math.atan2(world.hqPos(f).z - s.targetPos.z, world.hqPos(f).x - s.targetPos.x);
  const town = world.map.towns.find((t) => dist(t, s.targetPos) < t.r);
  // 5.1 press: with everybody in, the rings close on the capital all round it (duelStorm.closesIn).
  const closing = closesIn(world, world.factions[f], s);
  return ringLayout({ centre: s.targetPos, bearing: home, halfArc: closing ? PRESS.closeHalfArc : STORM.stormArc, gapM: closing ? PRESS.closeGapM : undefined, r0: STORM.stormRingM, n, share: sharedTargetShare(world.factions[f], s), townR: town?.r ?? 0, coreR: world.data.rules.victory.command_radius_m });
}

/** A/B switch for headless comparisons (scripts only): rings off = the pre-round-4 storm layout. */
export const STORM_RING_AB = { rings: true };

/** Pre-round-4 storm layout (A/B only): <= 48 points on one 25 m arc, further rows 28 m out. */
function legacyStormRing(world: World, f: number, s: Front, n: number): V2[] {
  const ringN = Math.max(5, Math.min(48, Math.ceil(n / 2)));
  const home = Math.atan2(world.hqPos(f).z - s.targetPos.z, world.hqPos(f).x - s.targetPos.x);
  const out: V2[] = [];
  for (let i = 0; i < n; i++) {
    const t = ringN === 1 ? 0 : (i % ringN) / (ringN - 1) - 0.5;
    const a = home + t * 2 * STORM.stormArc;
    const r = 25 + Math.floor(i / ringN) * 28;
    out.push({ x: s.targetPos.x + Math.cos(a) * r, z: s.targetPos.z + Math.sin(a) * r });
  }
  return out;
}

/** Should a group start a capital siege now (doctrine.chooseOperation)? */
export function wantsCapitalSiege(world: World, f: Faction, s: Front, units: Unit[], groupValue: number): boolean {
  if (!capitalSiege(s) || s.targetCity === null) return false;
  // Round 5: the finisher besieges its finish target whatever the numbers.
  if (f.command.finisher && s.targetCity === f.command.finishTarget) return true;
  // A side that dwarfs the defender (≥ EAGER.dwarfPop × its population) rolls over it frontally with
  // spearheads (soak: sieges by a 3–4× richer side waited in form / dig while frontal pushes ended wars).
  const them = world.factions[s.targetCity];
  if (them && f.popPresent >= EAGER.dwarfPop * Math.max(1, them.popPresent)) return false;
  let near = 0;
  for (const u of units) if (dist(u.pos, s.targetPos) < STORM.engageM) near++;
  if (near < units.length * 0.4) return false;
  return capitalDefence(world, f.id, s.targetCity) >= groupValue * STORM.minDefenceShare;
}

/** Point a gun (range `range`) should deploy at to bombard capital `target`: on our side, at `share` × range from the defenders' mass. */
export function bombardPoint(world: World, f: number, target: V2, home: V2, range: number, share: number): V2 {
  let sx = 0;
  let sz = 0;
  let w = 0;
  for (const u of world.spatial.queryOwners(target.x, target.z, STORM.defenceR, hostileMask(world, f))) {
    if (u.hp <= 0 || !world.knows(f, u)) continue;
    const v = u.def.costP + u.def.costM;
    sx += u.pos.x * v;
    sz += u.pos.z * v;
    w += v;
  }
  const c = w > 0 ? { x: sx / w, z: sz / w } : target;
  const d = Math.max(1, dist(c, home));
  const r = Math.min(range * share, d);
  return { x: c.x + ((home.x - c.x) / d) * r, z: c.z + ((home.z - c.z) / d) * r };
}
