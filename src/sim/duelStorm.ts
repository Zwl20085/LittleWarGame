import { inWave } from './frontAssembly';
import { frontById } from './frontref';
import { hostileMask } from './spatial';
import type { Faction, Front, Unit } from './types';
import { marchClock } from './moveScale';
import { dist } from './vec';
import { massesOn, massFormed, PRESS, PRESS_AB, pressTarget } from './press';
import type { World } from './world';
import { isSupplyTruck } from './formulas';

/**
 * 5.1 duel storm (.probe/5.1/duel): the duel trailer holds a crowd of 40-55 k value 150-900 m round its
 * capital, so the ordinary siege (ring at 350 m, assembly line at 470 m, frontAssembly.ts) asks the leader's
 * squads to form up INSIDE the defence: they walk into it one at a time (seed 7, 1680-3000 s: storm mass at
 * the capital 70-200 of a defence of 7-21 k; no wave ever formed on 3 of 4 fronts) and trade evenly at best.
 *
 * Now the leader's fronts on the trailer's capital gather outside its perimeter (`perimeterOf` + `standoffM`,
 * the range of rifles, MGs and tank guns) and all go in at the same moment, once the body of ALL those fronts
 * has formed (`grandReady`), instead of front by front. The siege's form / dig phases are skipped (they stand
 * on the inner ring). A worn-out wave falls back to the assembly line and the next one forms there.
 */
export const DUEL_STORM = {
  /** Perimeter: the radius round the capital that holds this share of the known defenders (by value) within scanM. */
  perimeterShare: 0.7,
  scanM: 1200,
  /** Assembly line this far outside the perimeter (m), within minR..maxR of the capital. */
  standoffM: 320,
  minR: 470,
  maxR: 1200,
  /** The perimeter is re-read this often (s) and moves only by at least this much (m). */
  refreshS: 30,
  moveM: 100,
  /** Width of the assembly arc (m), all fronts together; a unit up to this far behind the line is present (m). */
  widthM: 1500,
  presentDepthM: 350,
  /** All go when this share of the fronts' line value is present and it reaches defenceRatio x the known defenders, or after maxWaitS. */
  presentShare: 0.5,
  defenceRatio: 0.8,
  maxWaitS: 240,
  /** The fronts plan at different ticks: a release stands this long (s). */
  releaseWindowS: 8,
  /** A wave below this share of its strength at release is spent. */
  spentShare: 0.4,
  /** Later arrivals follow the wave only in a body of at least this many units. */
  joinMinN: 15,
} as const;

/** A/B switch (scripts and tests): off = the leader's siege forms on the ordinary rings, front by front. */
export const DUEL_STORM_AB = { on: true };

/**
 * A/B switch (scripts and tests): a storm wave ends on losses. on2_s7: a wave worth 12.6 k was called spent when
 * the whole side had lost 1.7 k (its squads had left 'advance' / 'line' for a while, so the assembly gate no
 * longer counted them), and all four waves were dissolved at STORM.maxS with 0.6 k lost. On: a member counts
 * while it lives, belongs to the front and is not retreating or recovering, and the siege has no time limit.
 */
export const DUEL_WAVE_AB = { on: true };

/** Does wave member `u` of front `s` still stand (no unit: dead)? */
export const waveStands = (s: Front, u: Unit | null | undefined): boolean =>
  !!u && u.hp > 0 && u.frontId === s.id && u.behavior !== 'retreat' && u.behavior !== 'recover' && u.behavior !== 'evacuate';

/** Front `s` keeps its storm wave on DUEL_WAVE_AB's terms. */
export const lossWave = (world: World, f: Faction, s: Front): boolean => DUEL_WAVE_AB.on && duelStormFront(world, f, s);

/** Front `s` of `f` storms the capital of the side `f` presses (press.ts) under these rules. */
export const duelStormFront = (world: World, f: Faction, s: Front): boolean =>
  DUEL_STORM_AB.on && s.targetCity !== null && s.targetCity === f.command.finishTarget && !s.order.manual && pressTarget(world, f) === s.targetCity;

interface StormState { city: number; readAt: number; perimeter: number; defence: number; since: number; releasedAt: number; overAt: number; over: boolean; edge: number; stalled: boolean }
const states = new WeakMap<Faction, StormState>();

const valueOf = (u: Unit): number => (u.def.costP + u.def.costM) * (u.hp / u.def.maxHp);

/** Known mobile defenders within scanM of the capital: the radius holding perimeterShare of their value, and that value. */
export function perimeterOf(world: World, f: Faction, city: number): { r: number; value: number } {
  const hq = world.hqPos(city);
  const ds: { d: number; v: number }[] = [];
  let value = 0;
  for (const u of world.spatial.queryOwners(hq.x, hq.z, DUEL_STORM.scanM, hostileMask(world, f.id))) {
    if (u.hp <= 0 || u.fixed || u.owner !== city || u.primary === null || isSupplyTruck(u.def) || !world.knows(f.id, u)) continue;
    ds.push({ d: dist(u.pos, hq), v: valueOf(u) });
    value += valueOf(u);
  }
  ds.sort((a, b) => a.d - b.d);
  let sum = 0;
  for (const x of ds) {
    sum += x.v;
    if (sum >= value * DUEL_STORM.perimeterShare) return { r: x.d, value };
  }
  return { r: 0, value };
}

function stateOf(world: World, f: Faction, city: number): StormState {
  let st = states.get(f);
  if (!st || st.city !== city) {
    st = { city, readAt: -Infinity, perimeter: 0, defence: 0, since: world.time, releasedAt: -Infinity, overAt: -Infinity, over: false, edge: 0, stalled: false };
    states.set(f, st);
  }
  if (world.time - st.readAt >= DUEL_STORM.refreshS) {
    const p = perimeterOf(world, f, city);
    if (Math.abs(p.r - st.perimeter) >= DUEL_STORM.moveM || st.readAt === -Infinity) st.perimeter = p.r;
    st.defence = p.value;
    st.readAt = world.time;
  }
  return st;
}

/** `u` belongs to a released storm wave kept on DUEL_WAVE_AB's terms: no detachment is drawn from it (wave_s7: the sweep took 26 squads out of 4 waves). */
export function inStormWave(world: World, f: Faction, u: Unit): boolean {
  const s = frontById(f, u.frontId);
  return !!s && lossWave(world, f, s) && inWave(s, u);
}

/** `u` storms a capital in a wave of a pressing side: it takes no side job (truck escort, hunting, screening; behavior.ts). */
export const stormBound = (world: World, u: Unit): boolean =>
  PRESS_AB.commit && u.opRole === 'line' && inStormWave(world, world.factions[u.owner], u);

/** Mobile armed value of `owner` within PRESS.commitR of `city`'s capital (as far as `f` knows it). */
function valueRound(world: World, f: Faction, owner: number, city: number): number {
  const hq = world.hqPos(city);
  let v = 0;
  for (const u of world.spatial.queryOwners(hq.x, hq.z, PRESS.commitR, 1 << owner)) {
    if (u.hp > 0 && !u.fixed && u.primary !== null && !isSupplyTruck(u.def) && (owner === f.id || world.knows(f.id, u))) v += valueOf(u);
  }
  return v;
}

/** Does the pressing side go all-in on `city`'s capital (PRESS.commitRatio, held down to commitKeep; re-read every commitEveryS)? */
export function overruns(world: World, f: Faction, city: number): boolean {
  if (!PRESS_AB.commit || !massesOn(world, f, city)) return false;
  const st = stateOf(world, f, city);
  if (world.time - st.overAt >= PRESS.commitEveryS) {
    st.overAt = world.time;
    st.edge = valueRound(world, f, f.id, city) / Math.max(1, valueRound(world, f, city, city));
    st.over = st.edge >= (st.over ? PRESS.commitKeep : PRESS.commitRatio);
  }
  return st.over;
}

/** The gathering has stalled although `f` far outnumbers the pressed side (PRESS.stalledS): its other fronts gather too. */
export function gatherStalled(world: World, f: Faction, city: number): boolean {
  if (!PRESS_AB.stalled || !massesOn(world, f, city)) return false;
  const st = stateOf(world, f, city);
  const ratio = f.popPresent / Math.max(1, world.factions[city].popPresent);
  st.stalled = st.stalled ? ratio >= PRESS.stalledKeep : ratio >= PRESS.stalledRatio && marchClock(world, world.time - st.since) >= PRESS.stalledS;
  return st.stalled;
}

/** Do the encircling fronts storm too (PRESS.everybodyRatio)? */
export const everybodyIn = (world: World, f: Faction, city: number): boolean => overruns(world, f, city) && stateOf(world, f, city).edge >= PRESS.everybodyRatio;

/** Does storming front `s` close on the capital (PRESS.closeGapM)? */
export const closesIn = (world: World, f: Faction, s: Front): boolean =>
  PRESS_AB.close && duelStormFront(world, f, s) && everybodyIn(world, f, s.targetCity!);

/** Radius round `city`'s capital holding perimeterShare of its known defenders (m; re-read every refreshS). */
export const duelPerimeter = (world: World, f: Faction, city: number): number => stateOf(world, f, city).perimeter;

/** Assembly radius round the trailer's capital: outside its perimeter. */
export function duelAssemblyRadius(world: World, f: Faction, city: number): number {
  return Math.max(DUEL_STORM.minR, Math.min(DUEL_STORM.maxR, stateOf(world, f, city).perimeter + DUEL_STORM.standoffM));
}

/** Release rule: share of the line value present, against the known defence, `waited` s after gathering began. */
export function grandFormed(present: number, total: number, defence: number, waited: number): boolean {
  if (total <= 0 || present < total * DUEL_STORM.presentShare) return false;
  return present >= defence * DUEL_STORM.defenceRatio || waited >= DUEL_STORM.maxWaitS;
}

/**
 * May the storming fronts' waves go now (asked by each front's assembly plan while it has no wave)? The
 * body is that of every storming front together; `liner` is frontAssembly's line-unit test.
 */
export function grandReady(world: World, f: Faction, city: number, liner: (u: Unit) => boolean): boolean {
  const st = stateOf(world, f, city);
  if (world.time - st.releasedAt <= DUEL_STORM.releaseWindowS) return true;
  const reach = duelAssemblyRadius(world, f, city) + DUEL_STORM.presentDepthM;
  const ids = new Set(f.fronts.filter((s) => duelStormFront(world, f, s)).map((s) => s.id));
  const hq = world.hqPos(city);
  let present = 0;
  let total = 0;
  for (const u of world.unitsOf(f.id)) {
    if (!ids.has(u.frontId) || !liner(u)) continue;
    const v = valueOf(u);
    total += v;
    if (dist(u.pos, hq) <= reach) present += v;
  }
  const formed = massesOn(world, f, city) ? massFormed : grandFormed;
  if (!formed(present, total, st.defence, marchClock(world, world.time - st.since))) return false;
  st.releasedAt = world.time;
  st.since = world.time;
  return true;
}

/** A wave was spent: the gathering clock starts again. */
export function regather(world: World, f: Faction, city: number): void {
  stateOf(world, f, city).since = world.time;
}
