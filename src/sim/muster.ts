import { groupInNeed, mates } from './groups/arrivals';
import { COMMAND6_AB } from './groups/contracts';
import type { MusterRules } from '../data/types';
import { capitalGates, capitalTownRadius, clearOfRoad, openGround, type CapitalGate } from './capitalGates';
import { disperseSlots, type DisperseEnv } from './formation';
import { frontById } from './frontref';
import { offerLift } from './liftRide';
import { armyScale, crowdEfficiency, drawsAmmo, inContact, logisticsRules, placeOwner, rearmRate } from './settlements';
import { issueLauncher } from './rocketTeam';
import { giveRounds, wantsRounds } from './rounds';
import { hostileMask } from './spatial';
import type { Faction, MusterGateState, Place, ProductionOrder, Unit } from './types';
import { refitAtTown } from './upgradestats';
import { dist, headingTo, type V2 } from './vec';
import type { World } from './world';
import { isSupplyTruck } from './formulas';

/**
 * 5.1 owner rule: "all units should come out from the capital".
 *
 * Production side (production.advanceProduction): a completed order, whatever place built it, rolls
 * out at a capital gate (capitalGates.ts): the gate nearest the unit's front that has no live armed
 * enemy within gate_enemy_clear_m and fewer than max_queue_per_gate orders already waiting. One unit
 * per gate per gate_interval_s; the rest wait in f.orders in their order (the queue IS the order list,
 * so it travels with the faction; the gate clocks are f.musterGates, plain numbers).
 *
 * Unit side (behavior.decide → musterDuty): the fresh unit marches to a slot in its gate's muster
 * field (off the road, class formation gap: formation.disperseSlots), draws ammunition there from the
 * capital stock (musterSecond), and is released to its front at logistics.rearm_until, when it does
 * not draw ammunition, when the capital stock is dry, after max_wait_s, or when an operation, a fight
 * or a rout takes it. Muster entries live in a per-world map in roll-out order (deterministic); like the
 * other sim-only scratch (settlements TOPPING), they are not part of the unit record.
 */

interface MusterEntry {
  readonly slot: V2;
  /** Gate index (one draw point per gate field: crowding counts per field). */
  readonly gate: number;
  /** Walking: give up at this time (route length / speed × WALK_SLACK + WALK_PAD_S); at the slot: arrival + max_wait_s. */
  until: number;
  arrived: boolean;
  /** When it came out of the gate, and when it stood at its slot. */
  readonly since: number;
  arrivedAt: number;
}

/** Old exit-crowding test kept at the gate: more than this × army-scale/10 units within GATE_CROWD_M. */
const GATE_CROWD_N = 6;
const GATE_CROWD_M = 10;
/** A gate or slot nav snap reaches this far (m). */
const SNAP_M = 40;
/** A unit re-issues its march to the slot when its destination is farther than this from it (m). */
const RESEND_M = 3;
/** Walk deadline to the slot: straight distance / speed × this … */
const WALK_SLACK = 2.5;
/** … plus this (s). */
const WALK_PAD_S = 45;

const registries = new WeakMap<World, Map<number, MusterEntry>>();

function registry(world: World): Map<number, MusterEntry> {
  let r = registries.get(world);
  if (!r) {
    r = new Map();
    registries.set(world, r);
  }
  return r;
}

/** The muster rules when the rule is on, else null (5.0 roll-out at the place). */
export function musterRules(world: World): MusterRules | null {
  const m = world.data.rules.muster;
  return m && m.all_from_capital ? m : null;
}

/** Units mustering now (probes, tests). */
export function musteringCount(world: World): number {
  return registry(world).size;
}

/** A unit's muster state (probes, tests): arrived at its slot, or null when it is not mustering. */
export function musterArrived(world: World, u: Unit): boolean | null {
  return registry(world).get(u.id)?.arrived ?? null;
}

/** The muster slot of a unit, or null when it is not mustering. */
export function musterSlotOf(world: World, u: Unit): V2 | null {
  return registry(world).get(u.id)?.slot ?? null;
}

function gateState(f: Faction, n: number): MusterGateState {
  const st = f.musterGates ?? { nextAt: [], waitSince: [], noted: [] };
  while (st.nextAt.length < n) {
    st.nextAt.push(-1e9);
    st.waitSince.push(-1);
    st.noted.push(false);
  }
  f.musterGates = st;
  return st;
}

/** Where the unit is going: its front (6.0 battle groups: the group that needs it, arrivals.ts), else the capital's forward vanguard point. */
function towardOf(world: World, f: Faction, frontId: number, unitId: string): V2 {
  const to = COMMAND6_AB.on ? groupInNeed(world, f, unitId, world.cityOf(f.id).exit)?.centre : frontById(f, frontId)?.front;
  return to ?? world.cityOf(f.id).vanguard[1] ?? world.cityOf(f.id).exit;
}

function enemyNear(world: World, f: number, p: V2, r: number): boolean {
  return world.spatial.findOwner(p.x, p.z, r, hostileMask(world, f), (u) => u.hp > 0 && u.primary !== null && !isSupplyTruck(u.def) && world.isHostile(f, u.owner)) !== null;
}

/**
 * Gate index for a unit heading to `toward`: nearest gate first; skip a gate with an enemy near it, and
 * one already holding max_queue_per_gate waiting orders (`queued`, this pass). All enemy-near: nearest.
 */
export function pickGate(world: World, f: number, gates: readonly CapitalGate[], toward: V2, queued: readonly number[], m: MusterRules): number {
  const order = gates.map((g, i) => ({ i, d: dist(g.pos, toward) })).sort((a, b) => a.d - b.d || a.i - b.i);
  let clear = -1;
  for (const { i } of order) {
    if (enemyNear(world, f, gates[i].pos, m.gate_enemy_clear_m)) continue;
    if (clear < 0) clear = i;
    if ((queued[i] ?? 0) < m.max_queue_per_gate) return i;
  }
  return clear >= 0 ? clear : order[0].i;
}

/** A gate point toward `toward` (front commanders, muster.ts rules); the city exit when there are no gates. */
export function gateToward(world: World, f: Faction, toward: V2): V2 {
  const m = musterRules(world);
  if (!m) return world.cityOf(f.id).exit;
  const gates = capitalGates(world, f.id, m);
  if (gates.length === 0) return world.cityOf(f.id).exit;
  return gates[pickGate(world, f.id, gates, toward, [], m)].pos;
}

export interface GateRollOut {
  readonly pos: V2;
  readonly gate: number;
}

/**
 * Roll-out point of a completed order at a capital gate, or null while it waits for its gate (rate
 * limit or a crowded gate; one note when the gate has rolled nothing out for block_note_s).
 */
export function gateRollOut(world: World, f: Faction, o: ProductionOrder, frontId: number, queued: number[], m: MusterRules): GateRollOut | null {
  const gates = capitalGates(world, f.id, m);
  if (gates.length === 0) return { pos: world.cityOf(f.id).exit, gate: -1 };
  const st = gateState(f, gates.length);
  const g = pickGate(world, f.id, gates, towardOf(world, f, frontId, o.unitId), queued, m);
  const gate = gates[g];
  const crowdN = Math.round(GATE_CROWD_N * Math.max(1, armyScale(world) / 10));
  if (world.time < st.nextAt[g] || world.spatial.query(gate.pos.x, gate.pos.z, GATE_CROWD_M).length > crowdN) {
    queued[g] = (queued[g] ?? 0) + 1;
    if (st.waitSince[g] < 0) st.waitSince[g] = world.time;
    if (world.time - st.waitSince[g] >= m.block_note_s) {
      o.blocked = true;
      if (!st.noted[g]) world.note(f.id, 'log.exitBlocked', {}, 'warn');
      st.noted[g] = true;
    }
    return null;
  }
  st.nextAt[g] = world.time + m.gate_interval_s;
  st.waitSince[g] = -1;
  st.noted[g] = false;
  const def = world.data.units.get(o.unitId)!;
  const nav = world.navFor({ def } as Unit);
  const exit = world.cityOf(f.id).exit;
  const at = nav.nearestPassable(gate.pos, SNAP_M);
  // A gate cut off from the town for this class (a foot-only lane for a tank): the old city exit.
  const pos = at && nav.connected(at, exit) ? at : nav.nearestPassable(exit, SNAP_M) ?? exit;
  return { pos, gate: g };
}

/** Enter a fresh unit into its gate's muster field (skipped without logistics, for trucks, or without a gate). */
export function registerMuster(world: World, u: Unit, gateIdx: number): void {
  const m = musterRules(world);
  if (!m || gateIdx < 0 || !world.data.rules.logistics || !drawsAmmo(u)) return;
  const gate = capitalGates(world, u.owner, m)[gateIdx];
  if (!gate) return;
  const slot = musterSlot(world, u, gate, m);
  if (!slot) return;
  const walkS = (dist(u.pos, slot) / Math.max(0.3, u.def.speed)) * WALK_SLACK + WALK_PAD_S;
  registry(world).set(u.id, { slot, gate: gateIdx, until: world.time + walkS, arrived: false, since: world.time, arrivedAt: Infinity });
}

/**
 * A slot in the gate's field for `u`: the field anchor spread from the friendly units standing (or
 * mustering) near it at the class formation gap (disperseSlots, the others pinned), on open ground off
 * the road, outside the built-up area, within field_max_m of the gate, reachable from the gate.
 */
function musterSlot(world: World, u: Unit, gate: CapitalGate, m: MusterRules): V2 | null {
  const nav = world.navFor(u);
  const anchor = nav.nearestPassable(gate.field, SNAP_M);
  if (!anchor || !nav.connected(u.pos, anchor)) return null;
  const hq = world.hqPos(u.owner);
  const townR = capitalTownRadius(world, world.cityOf(u.owner));
  const region = nav.regionAt(anchor);
  const free = (p: V2): boolean => nav.passableXZ(p.x, p.z) && openGround(world, p) && clearOfRoad(world, p, m.field_road_clear_m) && nav.regionAt(p) === region
    && dist(p, hq) > townR && dist(p, gate.pos) <= m.field_max_m;
  const reg = registry(world);
  const others: Unit[] = [];
  const slots: Record<number, V2> = {};
  for (const o of world.spatial.queryOwners(anchor.x, anchor.z, m.field_max_m, 1 << u.owner)) {
    if (o.id === u.id || o.hp <= 0 || o.owner !== u.owner) continue;
    others.push(o);
    slots[o.id] = reg.get(o.id)?.slot ?? (o.dest && o.path.length > 0 ? o.dest : o.pos);
  }
  const mine = { x: anchor.x, z: anchor.z };
  const env: DisperseEnv = { free: (p) => free(p), isPost: (q) => q !== mine, keep: (p) => free(p) };
  // Facing back to the gate: the field's echelons extend outward, away from the town.
  return disperseSlots(env, [...others, u], { ...slots, [u.id]: mine }, headingTo(gate.field, gate.pos))[u.id];
}

/**
 * Behaviour hook (before rearmDuty): a mustering unit marches to its slot and waits there while it
 * draws. Returns true while the unit is mustering.
 */
export function musterDuty(world: World, u: Unit, moveTo: (w: World, u: Unit, d: V2) => void, stop: (u: Unit) => void): boolean {
  const reg = registries.get(world);
  const e = reg?.get(u.id);
  if (!reg || !e) return false;
  if (released(world, u, e)) {
    reg.delete(u.id);
    // 5.1 reinforcement lift: a far front is reached by truck (liftRide.ts).
    offerLift(world, u);
    return false;
  }
  const m = musterRules(world);
  if (m && dist(u.pos, e.slot) > m.arrive_m) {
    if (!u.dest || dist(u.dest, e.slot) > RESEND_M || u.path.length === 0) moveTo(world, u, e.slot);
  } else {
    if (!e.arrived) { e.until = world.time + (m?.max_wait_s ?? 0); e.arrivedAt = world.time; }
    e.arrived = true;
    stop(u);
  }
  u.status = 'status.mustering';
  return true;
}

function released(world: World, u: Unit, e: MusterEntry): boolean {
  if (u.hp <= 0 || !musterRules(world) || world.time >= e.until) return true;
  if (u.routing || u.manual || u.opRole !== 'line' || u.spearhead || inContact(world, u)) return true;
  const full = hasDrawn(world, u);
  // (6.0: with an order of its battle group it leaves when it has its ammunition: the body it goes with is that group)
  if (full && !(COMMAND6_AB.on && u.order6) && waitsForMates(world, u, e)) return false;
  // Rearmed on the way out (the gate lies inside the capital's draw radius): go, once out of the town.
  if (!e.arrived) return full && outOfTown(world, u);
  if (full) return true;
  const cap = capitalPlace(world, u.owner);
  return !cap || cap.stock <= 0.5;
}

const hasDrawn = (world: World, u: Unit): boolean => !drawsAmmo(u) || u.ammo >= logisticsRules(world).rearm_until;

/**
 * 6.0 battle groups: those who muster at one gate for the same group leave together. It waits for the mates who were
 * already out of the gate when it stood at its slot and are still drawing; who comes later goes with the next body.
 * Its own `until` bounds the wait, as before.
 */
function waitsForMates(world: World, u: Unit, e: MusterEntry): boolean {
  const reg = registry(world);
  return mates(world, u, reg.keys()).some((id) => {
    const o = reg.get(id)!;
    const x = world.unitAlive(id);
    return x !== null && o.gate === e.gate && o.since <= e.arrivedAt && world.time < o.until && !hasDrawn(world, x);
  });
}

function outOfTown(world: World, u: Unit): boolean {
  const m = musterRules(world);
  const city = world.cityOf(u.owner);
  return dist(u.pos, city.hq) > capitalTownRadius(world, city) + (m?.release_out_m ?? 0);
}

function capitalPlace(world: World, f: number): Place | null {
  const p = world.places.find((q) => q.capitalOf === f);
  return p && placeOwner(world, p) === f ? p : null;
}

/**
 * Once per second: mustering units within field_max_m of their slot (on the way out or standing at
 * it) draw from their capital's stock at the
 * logistics rate, cut by crowding (the units drawing at the same gate field count), from
 * draw_budget_share of the capital's per-second handover budget (shared by its fields; the neediest
 * first). Dead units leave the registry.
 */
export function musterSecond(world: World): void {
  const reg = registries.get(world);
  const m = musterRules(world);
  if (!reg || reg.size === 0) return;
  const l = world.data.rules.logistics;
  const byOwner = new Map<number, Unit[]>();
  const perField = new Map<number, number>();
  const fieldKey = (u: Unit): number => u.owner * 64 + (reg.get(u.id)?.gate ?? 0);
  for (const [id, e] of reg) {
    const u = world.units.get(id);
    if (!u || u.hp <= 0) {
      reg.delete(id);
      continue;
    }
    // Issued on the way out too (5.1 tempo: slow towed guns walked 150 s+ to the slot before drawing).
    if (!m || !l || !drawsAmmo(u) || dist(u.pos, e.slot) > m.field_max_m) continue;
    issueLauncher(world, u); // 6.0 stage E (rocketTeam.ts)
    if (u.ammo >= 0.999 && !wantsRounds(u, 'town')) continue;
    if (u.ammo < 0.999) perField.set(fieldKey(u), (perField.get(fieldKey(u)) ?? 0) + 1);
    const list = byOwner.get(u.owner);
    if (list) list.push(u);
    else byOwner.set(u.owner, [u]);
  }
  if (!m || !l) return;
  for (const [owner, units] of byOwner) {
    const cap = capitalPlace(world, owner);
    if (!cap || cap.stock <= 0) continue;
    units.sort((a, b) => a.ammo - b.ammo || a.id - b.id);
    let budget = Math.min(cap.stock, l.place_handover_per_second_k * armyScale(world) * m.draw_budget_share);
    for (const u of units) {
      refitAtTown(world, u);
      u.lastSuppliedAt = world.time;
      if (budget <= 1e-9) continue;
      const eff = crowdEfficiency(l, perField.get(fieldKey(u)) ?? 1);
      const give = Math.min((1 - u.ammo) * u.def.supplyDemand, rearmRate(l, u) * eff * u.def.supplyDemand, budget);
      u.ammo = Math.min(1, u.ammo + give / u.def.supplyDemand);
      budget -= give;
      cap.stock -= give;
    }
    // Grenades and rockets out of what is left, when everybody has had his ammunition (rounds.ts).
    for (const u of units) {
      const took = giveRounds(world, u, 'town', Math.min(budget, cap.stock));
      budget -= took;
      cap.stock -= took;
    }
  }
}
