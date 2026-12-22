import { knownDefence } from './econwar';
import { DUEL_STORM, duelAssemblyRadius, duelStormFront, grandReady, lossWave, regather, waveStands, overruns } from './duelStorm';
import { frontAnchor } from './frontai';
import { boundLine } from './frontref';
import { defendingHome } from './homeOrders';
import { heldPoints } from './reachSlots';
import { ringLayout, sharedTargetShare } from './ringSlots';
import { capitalDefence } from './storm';
import type { Faction, Front, Unit } from './types';
import { DEG, dist, headingTo, type V2 } from './vec';
import type { World } from './world';
import { marchClock } from './moveScale';

/**
 * 5.1 endgame (lead: "make a front fight as a formed body"; .probe/5.1/endgame): an attack on a capital or
 * a defended town arrived piecemeal. Seed 3 at 1200 s: front point 100-200 m from the enemy HQ while the
 * median unit was 700-1900 m out, 0-6 units within 500 m, storm mass / defence 0.0-0.14; of 25 tracked
 * units that started within 800 m 22 died. Here a front ordered onto such a target holds its arriving
 * line units at an assembly line out of enemy fire, spread at the formation interval, until a body has
 * formed, then releases them together as a *wave*. Units arriving later wait at the assembly line and join
 * the next wave there, never walking in alone. The assembly line is rings just behind the siege ring
 * (`capitalM`; town: radius + `townStandoffM`). A wave then goes to its operation's slots (storm rings,
 * push line) together; in a siege's form / dig phases the siege ring itself holds the body and the storm
 * waits for it (stormBodyReady).
 * Tried and off by default (ASSEMBLY_AB.behindLine / siegeRing; .probe/5.1/endgame on2 runs): an assembly
 * line `behindLineM` behind our own front line (an enemy field army usually stands between: every
 * capital-bound front sat 1.2-2.2 km out), also during form / dig. Fronts then gathered 1-2 km out for
 * minutes and eliminations fell from 5 to 3 of 9 on seeds 7 / 3 / 11.
 *
 * A wave is released when, of the line units not yet in a wave, those present at the assembly line hold
 * `presentShare` of their strength, or `defenceRatio` x the known defence with at least `minShare`
 * present, or after `maxWaitS` with `minShare` present (`hardWaitS`: any `minWaveN` present). The siege
 * storm (doctrine.stepCapitalSiege) calls `stormBodyReady` before it storms and `startWave` when it does.
 * State is sim-only (WeakMap per front, not in snapshots); everything is deterministic (unit order).
 */
export const ASSEMBLY = {
  /** Capital: assembly line radius from the HQ (m) = siege ring (120 + DOCTRINE.siegeStandoffM 230) + 120 behind it, beyond rifle / MG / cannon range of the defenders at the HQ. */
  capitalM: 470,
  /** Town / city: the place's radius + this (m). */
  townStandoffM: 300,
  /** Half-width of the assembly arc (rad), facing our side; shared between the fronts on one target (ringSlots). */
  halfArc: 55 * DEG,
  /** A unit is present when within the assembly radius + this of the target (nearer counts too). */
  presentDepthM: 160,
  presentShare: 0.6,
  defenceRatio: 1.6,
  minShare: 0.3,
  maxWaitS: 240,
  hardWaitS: 480,
  /** A wave has at least this many units. */
  minWaveN: 4,
  /** Late arrivals at the assembly line join the wave at most this often (s). */
  joinEveryS: 60,
  /** A wave worn below this share of its strength at release is spent: the front gathers again. */
  spentShare: 0.25,
  /** A town is gathered for only when its known defence (value within townDefenceR) reaches this. */
  townMinDefence: 400,
  townDefenceR: 260,
  /** Released wave: the push anchor is held within this of the wave's median distance to the target (m). */
  anchorLeadM: 150,
  /** Assembly behind our own front line: this far back from its cell nearest the target (beyond rifle / MG / tank gun range), searched within lineSearchM. */
  behindLineM: 260,
  lineSearchM: 4000,
  /** Assembly arc width at most this (m) far from the target; the assembly point moves only when the new one is this far off (m). */
  maxWidthM: 900,
  moveM: 60,
} as const;

/** A/B switches (scripts and tests): assembly gate for capitals / towns, the storm body gate, the body anchor. */
export const ASSEMBLY_AB = { on: true, towns: true, stormGate: true, bodyAnchor: true, behindLine: false, siegeRing: false };

interface AsmState { key: string; since: number; wave: Set<number>; waveValue: number; lastJoin: number; r: number; bearing: number }

const states = new WeakMap<Front, AsmState>();
/** Liners waiting at the assembly line this think (behavior.approachPoint reads it). */
const waitingIds = new WeakMap<Front, Set<number>>();
/** The assembly point each waiting unit was last dealt (kept between plans, reachSlots.heldPoints). */
const dealtPoints = new WeakMap<Front, Map<number, V2>>();

const valueOf = (u: Unit): number => (u.def.costP + u.def.costM) * (u.hp / u.def.maxHp);
const keyOf = (s: Front): string => `${s.targetCity ?? ''}:${Math.round(s.targetPos.x)},${Math.round(s.targetPos.z)}`;

/** Radius of the assembly line round the front's target, or null when this front does not gather. */
export function assemblyRadius(world: World, f: Faction, s: Front): number | null {
  if (!ASSEMBLY_AB.on || defendingHome(s) || boundLine(s) || s.order.manual) return null;
  if (s.order.kind !== 'attack' && s.order.kind !== 'auto') return null;
  if (s.posture === 'withdraw' || s.posture === 'hold' || s.posture === 'fortify') return null;
  if (s.targetCity !== null) {
    if (!world.factions[s.targetCity]?.alive) return null;
    const siege = s.op === 'siege' && (s.opPhase === 'assault' || ASSEMBLY_AB.siegeRing);
    if (s.op !== 'frontal' && !siege) return null;
    // 5.1 duel storm: the duel leader gathers outside the trailer's perimeter (duelStorm.ts).
    return duelStormFront(world, f, s) ? duelAssemblyRadius(world, f, s.targetCity) : ASSEMBLY.capitalM;
  }
  if (!ASSEMBLY_AB.towns || s.op !== 'frontal' || !s.targetObjective) return null;
  const o = world.objectives.find((x) => x.id === s.targetObjective);
  if (!o || (o.kind !== 'town' && o.kind !== 'city') || o.owner < 0 || o.owner === f.id || !world.isHostile(f.id, o.owner)) return null;
  if (knownDefence(world, f.id, o.pos, ASSEMBLY.townDefenceR) < ASSEMBLY.townMinDefence) return null;
  return o.radius + ASSEMBLY.townStandoffM;
}

function stateOf(world: World, s: Front): AsmState {
  const key = keyOf(s);
  let st = states.get(s);
  if (!st || st.key !== key) {
    st = { key, since: world.time, wave: new Set(), waveValue: 0, lastJoin: world.time, r: -1, bearing: 0 };
    states.set(s, st);
  }
  return st;
}

/** Known defence of the front's target (capital forecast, else hostile value round the place). */
function defenceOf(world: World, f: Faction, s: Front): number {
  return s.targetCity !== null ? capitalDefence(world, f.id, s.targetCity) : knownDefence(world, f.id, s.targetPos, ASSEMBLY.townDefenceR);
}

export interface BodyCount { readonly present: Unit[]; readonly presentValue: number; readonly total: number }

/** The units among `us` present at (or inside) the assembly line of radius r, with their value and the value of all. */
export function bodyCount(s: Front, us: readonly Unit[], r: number, depth: number = ASSEMBLY.presentDepthM): BodyCount {
  const reach = r + depth;
  const present: Unit[] = [];
  let presentValue = 0;
  let total = 0;
  for (const u of us) {
    const v = valueOf(u);
    total += v;
    if (dist(u.pos, s.targetPos) <= reach) {
      present.push(u);
      presentValue += v;
    }
  }
  return { present, presentValue, total };
}

/** Has a body formed (the release rule above), `waited` s after gathering began? */
export function bodyFormed(b: BodyCount, defence: number, waited: number): boolean {
  if (b.present.length < ASSEMBLY.minWaveN || b.total <= 0) return false;
  const share = b.presentValue / b.total;
  if (share >= ASSEMBLY.presentShare) return true;
  if (share >= ASSEMBLY.minShare && (b.presentValue >= ASSEMBLY.defenceRatio * defence || waited >= ASSEMBLY.maxWaitS)) return true;
  return waited >= ASSEMBLY.hardWaitS;
}

/** Plan for one front think: the assembly point and the line units that wait there (empty wave = the whole front gathers). */
export interface AssemblyPlan {
  readonly point: V2;
  readonly facing: number;
  readonly radius: number;
  /** Bearing of the assembly point from the target (rad). */
  readonly bearing: number;
  /** No wave released: the front holds at the assembly line. */
  readonly gathering: boolean;
  readonly waiting: ReadonlySet<number>;
  readonly wave: ReadonlySet<number>;
}

/**
 * Gate one front (fronts.planFront, every front think): prune the wave, release a new wave or let late
 * arrivals join, and return who waits. `liners` are the front's line units (planFront's filter).
 */
export function assemblyPlan(world: World, f: Faction, s: Front, liners: readonly Unit[]): AssemblyPlan | null {
  const r = assemblyRadius(world, f, s);
  if (r === null) {
    states.delete(s);
    waitingIds.delete(s);
    return null;
  }
  const st = stateOf(world, s);
  placeAssembly(world, f, s, st, r);
  const ids = new Set(liners.map((u) => u.id));
  // 5.1: a pressing side's wave loses only members that fell or retreat (duelStorm.DUEL_WAVE_AB).
  const byLoss = lossWave(world, f, s);
  for (const id of [...st.wave]) if (byLoss ? !waveStands(s, world.unitAlive(id)) : !ids.has(id)) st.wave.delete(id);
  const standing = byLoss ? [...st.wave].map((id) => world.unitAlive(id)!) : liners.filter((u) => st.wave.has(u.id));
  const grand = duelStormFront(world, f, s);
  // 5.1 press: all-in at a local superiority: everybody at the line goes and no wave is spent (duelStorm.overruns).
  const over = grand && overruns(world, f, s.targetCity!);
  if (!over && st.wave.size > 0 && standing.reduce((a, u) => a + valueOf(u), 0) < st.waveValue * (grand ? DUEL_STORM.spentShare : ASSEMBLY.spentShare)) {
    st.wave.clear();
    st.since = world.time;
    if (grand) regather(world, f, s.targetCity!);
  }
  const rest = liners.filter((u) => !st.wave.has(u.id));
  const b = bodyCount(s, rest, st.r, grand ? DUEL_STORM.presentDepthM : ASSEMBLY.presentDepthM);
  const now = world.time;
  // 5.1 duel storm: every storming front goes at the same moment (duelStorm.grandReady).
  const formed = (): boolean => (over ? b.present.length > 0 : grand ? b.present.length >= ASSEMBLY.minWaveN && grandReady(world, f, s.targetCity!, assemblyLiner) : bodyFormed(b, defenceOf(world, f, s), marchClock(world, now - st.since)));
  // A siege storm normally starts with its wave (startWave); otherwise the body rule releases it.
  if (st.wave.size === 0 && formed()) addWave(st, b.present, now, true);
  else if (st.wave.size > 0 && marchClock(world, now - st.lastJoin) >= ASSEMBLY.joinEveryS && b.present.length >= (over ? 1 : grand ? DUEL_STORM.joinMinN : ASSEMBLY.minWaveN)) addWave(st, b.present, now, false);
  const waiting = new Set(liners.filter((u) => !st.wave.has(u.id)).map((u) => u.id));
  waitingIds.set(s, waiting);
  const raw = { x: s.targetPos.x + Math.cos(st.bearing) * st.r, z: s.targetPos.z + Math.sin(st.bearing) * st.r };
  const point = world.nav(false, 35).nearestPassable(raw, 120) ?? raw;
  return { point, facing: headingTo(point, s.targetPos), radius: st.r, bearing: st.bearing, gathering: st.wave.size === 0, waiting, wave: st.wave };
}

/**
 * Assembly radius and bearing from the target: `base` on the side of our HQ, or `behindLineM` behind our
 * front-line cell nearest the target when that is farther out. Kept unless it moved `moveM` (no re-pathing churn).
 */
function placeAssembly(world: World, f: Faction, s: Front, st: AsmState, base: number): void {
  const home = world.hqPos(f.id);
  let r = base;
  let bearing = headingTo(s.targetPos, home);
  const cell = ASSEMBLY_AB.behindLine ? frontAnchor(world, f.id, s.targetPos, ASSEMBLY.lineSearchM) : null;
  if (cell) {
    const back = headingTo(cell, home);
    const p = { x: cell.x + Math.cos(back) * ASSEMBLY.behindLineM, z: cell.z + Math.sin(back) * ASSEMBLY.behindLineM };
    const d = dist(p, s.targetPos);
    if (d > base) {
      r = d;
      bearing = headingTo(s.targetPos, p);
    }
  }
  const old = { x: Math.cos(st.bearing) * st.r, z: Math.sin(st.bearing) * st.r };
  const now = { x: Math.cos(bearing) * r, z: Math.sin(bearing) * r };
  if (st.r < 0 || dist(old, now) > ASSEMBLY.moveM) {
    st.r = r;
    st.bearing = bearing;
  }
}

function addWave(st: AsmState, us: readonly Unit[], now: number, first: boolean): void {
  for (const u of us) st.wave.add(u.id);
  const v = us.reduce((a, u) => a + valueOf(u), 0);
  st.waveValue = first ? v : st.waveValue + v;
  st.lastJoin = now;
}

/** Siege storm (doctrine.stepCapitalSiege): is the body there to storm with? `since`: when the siege phase began. */
export function stormBodyReady(world: World, f: Faction, s: Front, units: readonly Unit[], since: number): boolean {
  if (!ASSEMBLY_AB.on || !ASSEMBLY_AB.stormGate || s.order.manual) return true;
  // The body is the wave on its way to the ring (all the front's line units before the first wave).
  const wave = states.get(s)?.wave;
  const liners = units.filter(assemblyLiner);
  const body = wave && wave.size > 0 ? liners.filter((u) => wave.has(u.id)) : liners;
  const b = bodyCount(s, body, ASSEMBLY.capitalM);
  return bodyFormed(b, s.targetCity !== null ? capitalDefence(world, f.id, s.targetCity) : 0, marchClock(world, world.time - since));
}

/** Siege storm called: the units present at the ring join the wave (those of the wave still on the way stay in it). */
export function startWave(world: World, s: Front, units: readonly Unit[]): void {
  if (!ASSEMBLY_AB.on) return;
  const st = stateOf(world, s);
  addWave(st, bodyCount(s, units.filter(assemblyLiner), ASSEMBLY.capitalM).present, world.time, st.wave.size === 0);
}

/** Operation over: the wave is dissolved (the next operation gathers afresh). */
export function endWave(s: Front): void {
  states.delete(s);
  waitingIds.delete(s);
}

/** Does `u` wait at its front's assembly line this think (it marches straight to its slot there)? */
export const waitsAtAssembly = (s: Front, u: Unit): boolean => waitingIds.get(s)?.has(u.id) ?? false;

/** Is `u` in front `s`'s released wave? */
export const inWave = (s: Front, u: Unit): boolean => states.get(s)?.wave.has(u.id) ?? false;

const NOT_LINE = new Set(['howitzer', 'mortar', 'supply_truck', 'recon', 'commander']);
/** A line unit as fronts.planFront counts one. */
export const assemblyLiner = (u: Unit): boolean => u.hp > 0 && !u.fixed && u.behavior === 'advance' && !u.manual && !u.spearhead && u.opRole === 'line' && !NOT_LINE.has(u.def.id);

/** Assembly slots for the waiting units: rings outward from the assembly radius on the front's sub-arc, nearest unit per slot. */
export function assemblySlots(world: World, f: Faction, s: Front, plan: AssemblyPlan, waiting: readonly Unit[], slots: Record<number, V2>): void {
  if (waiting.length === 0) return;
  const width = duelStormFront(world, f, s) ? DUEL_STORM.widthM : ASSEMBLY.maxWidthM;
  const halfArc = Math.min(ASSEMBLY.halfArc, width / 2 / Math.max(1, plan.radius));
  const pts = ringLayout({ centre: s.targetPos, bearing: plan.bearing, halfArc, r0: plan.radius, n: waiting.length, share: sharedTargetShare(f, s), townR: 0 });
  const kept = heldPoints(waiting, pts, dealtPoints.get(s) ?? new Map()); // 5.1: no re-deal every plan (reachSlots.ts)
  const dealt = new Map([...kept].map(([id, i]) => [id, pts[i]] as const));
  for (const u of waiting) if (dealt.has(u.id)) slots[u.id] = world.navFor(u).nearestPassable(dealt.get(u.id)!, 40) ?? dealt.get(u.id)!;
  dealtPoints.set(s, dealt);
  const held = new Set(kept.values());
  const free = waiting.filter((u) => !kept.has(u.id));
  for (const p of pts.filter((_, i) => !held.has(i))) {
    if (free.length === 0) break;
    let k = 0;
    let bd = Infinity;
    for (let i = 0; i < free.length; i++) {
      const d = dist(free[i].pos, p);
      if (d < bd) { bd = d; k = i; }
    }
    const u = free[k];
    free.splice(k, 1);
    dealt.set(u.id, p);
    slots[u.id] = world.navFor(u).nearestPassable(p, 40) ?? p;
  }
}

/**
 * Released wave: the push anchor follows the wave, not the territory. The control map's front cell
 * nearest the target can lie 1 km ahead of the body (a captured village, a spearhead's ground); then
 * the anchor is pulled back to `anchorLeadM` ahead of the wave's median distance to the target.
 */
export function bodyAnchor(s: Front, waveUnits: readonly Unit[], anchor: V2): V2 {
  if (!ASSEMBLY_AB.bodyAnchor || waveUnits.length === 0) return anchor;
  const ds = waveUnits.map((u) => dist(u.pos, s.targetPos)).sort((a, b) => a - b);
  const med = ds[Math.floor(ds.length / 2)];
  const lead = Math.max(0, med - ASSEMBLY.anchorLeadM);
  const da = dist(anchor, s.targetPos);
  if (da >= lead) return anchor;
  let cx = 0;
  let cz = 0;
  for (const u of waveUnits) { cx += u.pos.x; cz += u.pos.z; }
  const c = { x: cx / waveUnits.length, z: cz / waveUnits.length };
  const h = headingTo(s.targetPos, c);
  return { x: s.targetPos.x + Math.cos(h) * lead, z: s.targetPos.z + Math.sin(h) * lead };
}

/** Read-only view of a front's assembly state (labs and tests): radius, wave size and value, gathering since. */
export function assemblyView(s: Front): { r: number; wave: number; waveValue: number; since: number } | null {
  const st = states.get(s);
  return st ? { r: Math.round(st.r), wave: st.wave.size, waveValue: Math.round(st.waveValue), since: st.since } : null;
}
