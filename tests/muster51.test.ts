import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import type { GameData } from '../src/data/types';
import { capitalGates, capitalTownRadius, clearOfRoad, openGround } from '../src/sim/capitalGates';
import { formationOf } from '../src/sim/formationTable';
import { musterRules, musterSecond, musterSlotOf, musterDuty, pickGate } from '../src/sim/muster';
import { advanceProduction, pickPlace, placeSlots } from '../src/sim/production';
import { logisticsRules, placeOwner } from '../src/sim/settlements';
import { createMatch } from '../src/sim/sim';
import { Ground } from '../src/sim/terrain';
import type { Faction, Place, ProductionOrder, Unit } from '../src/sim/types';
import { dist } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 owner rule "all units should come out from the capital" (src/sim/muster.ts, capitalGates.ts). */

const data = loadGameData();
const dataOff: GameData = { ...data, rules: { ...data.rules, muster: { ...data.rules.muster!, all_from_capital: false } } };

function makeWorld(d: GameData = data, seed = 21): World {
  const m = createMatch(d, { mapId: 'generated', factions: 2, infoMode: 'open', seed, difficulty: 'normal', playerSlot: 0, spectate: false });
  m.world.spatial.rebuild(m.world.aliveUnits);
  return m.world;
}

const ownTown = (w: World, f: number): Place => w.places.find((p) => p.kind === 'town' && placeOwner(w, p) === f) ?? w.places.find((p) => p.kind !== 'capital' && placeOwner(w, p) === f)!;

/** A completed order at `place` for the faction's first front (pushed directly: no slot / money rules). */
function completedOrder(w: World, f: Faction, place: Place, unitId = 'infantry'): ProductionOrder {
  const def = w.data.units.get(unitId)!;
  const o: ProductionOrder = {
    id: w.newId(), unitId, facility: def.facility, slot: 0, manual: true, frontId: f.fronts[0].id,
    remaining: 0, total: def.buildSeconds, costP: def.costP, costM: def.costM, blocked: false, spawn: { ...place.pos }, placeId: place.id,
  };
  f.orders.push(o);
  return o;
}

function freshUnits(w: World, known: Set<number>): Unit[] {
  return [...w.units.values()].filter((u) => !known.has(u.id));
}

/** Leave only the completed orders in `keep` (other auto orders out of the way). */
function onlyOrders(f: Faction, keep: readonly ProductionOrder[]): void {
  f.orders = f.orders.filter((o) => keep.includes(o));
}

describe('5.1 muster: capital gates', () => {
  it('2–6 gates per capital, deterministic, on the edge of the built-up area, fields off the road outside it', () => {
    const w = makeWorld();
    const m = musterRules(w)!;
    for (const f of w.factions) {
      const gates = capitalGates(w, f.id, m);
      expect(gates.length).toBeGreaterThanOrEqual(m.gates_min);
      expect(gates.length).toBeLessThanOrEqual(m.gates_max);
      const again = capitalGates(makeWorld(), f.id, m);
      expect(again.map((g) => [g.pos.x, g.pos.z])).toEqual(gates.map((g) => [g.pos.x, g.pos.z]));
      const hq = w.hqPos(f.id);
      const R = capitalTownRadius(w, w.cityOf(f.id));
      for (const g of gates) {
        expect(dist(g.pos, hq)).toBeLessThan(R + 5);
        expect(dist(g.pos, hq)).toBeGreaterThan(R * 0.6);
        expect(dist(g.field, hq)).toBeGreaterThan(R);
        expect(openGround(w, g.field)).toBe(true);
      }
    }
  });
});

describe('5.1 muster: roll-out at a capital gate', () => {
  it('a town-built order rolls out at the capital gate nearest its front, with no ammunition, and musters', () => {
    const w = makeWorld();
    const f = w.factions[0];
    const town = ownTown(w, 0);
    const o = completedOrder(w, f, town);
    onlyOrders(f, [o]);
    expect(o.placeId).toBe(town.id);
    const m = musterRules(w)!;
    const gates = capitalGates(w, 0, m);
    const want = pickGate(w, 0, gates, f.fronts[0].front, [], m);
    const near = [...gates].map((g, i) => ({ i, d: dist(g.pos, f.fronts[0].front) })).sort((a, b) => a.d - b.d)[0].i;
    expect(want).toBe(near);
    const known = new Set(w.units.keys());
    advanceProduction(w, f, 1);
    const fresh = freshUnits(w, known);
    expect(fresh.length).toBe(1);
    expect(dist(fresh[0].pos, gates[want].pos)).toBeLessThan(45);
    expect(dist(fresh[0].pos, town.pos)).toBeGreaterThan(200);
    expect(fresh[0].ammo).toBe(0);
    expect(musterSlotOf(w, fresh[0])).not.toBeNull();
  });

  it('one unit per gate per gate_interval_s; the rest wait in their order (deterministic)', () => {
    const w = makeWorld();
    const f = w.factions[0];
    const cap = w.places.find((p) => p.capitalOf === 0)!;
    const a = completedOrder(w, f, cap);
    const b = completedOrder(w, f, cap);
    const c = completedOrder(w, f, cap);
    onlyOrders(f, [a, b, c]);
    const m = musterRules(w)!;
    const known = new Set(w.units.keys());
    advanceProduction(w, f, 1);
    expect(f.orders.map((o) => o.id)).toEqual([b.id, c.id]);
    expect(freshUnits(w, known).length).toBe(1);
    w.tick += Math.round((m.gate_interval_s / 2) / w.dt);
    advanceProduction(w, f, 1);
    expect(f.orders.map((o) => o.id)).toEqual([b.id, c.id]);
    w.tick += Math.round(m.gate_interval_s / w.dt);
    w.spatial.rebuild(w.aliveUnits);
    advanceProduction(w, f, 1);
    expect(f.orders.map((o) => o.id)).toEqual([c.id]);
    expect(f.musterGates!.waitSince.some((t) => t >= 0)).toBe(true);
  });

  it('a gate with an armed enemy near it is skipped for the next nearest one', () => {
    const w = makeWorld();
    const f = w.factions[0];
    const m = musterRules(w)!;
    const gates = capitalGates(w, 0, m);
    const toward = f.fronts[0].front;
    const first = pickGate(w, 0, gates, toward, [], m);
    const foe = w.spawnUnit(1, 'infantry', gates[first].pos, w.factions[1].fronts[0].id);
    w.spatial.rebuild(w.aliveUnits);
    const next = pickGate(w, 0, gates, toward, [], m);
    expect(next).not.toBe(first);
    expect(dist(gates[next].pos, foe.pos)).toBeGreaterThan(m.gate_enemy_clear_m);
  });

  it('a full gate queue spills to the next nearest gate', () => {
    const w = makeWorld();
    const m = musterRules(w)!;
    const gates = capitalGates(w, 0, m);
    const toward = w.factions[0].fronts[0].front;
    const first = pickGate(w, 0, gates, toward, [], m);
    const queued: number[] = [];
    queued[first] = m.max_queue_per_gate;
    expect(pickGate(w, 0, gates, toward, queued, m)).not.toBe(first);
  });

  it('besieged capital: no roll-out, also for a town-built order (siege_blocks_production rule intact)', () => {
    const w = makeWorld();
    const f = w.factions[0];
    const o = completedOrder(w, f, ownTown(w, 0));
    onlyOrders(f, [o]);
    const hq = w.hqPos(0);
    w.spawnUnit(1, 'infantry', { x: hq.x + 60, z: hq.z }, w.factions[1].fronts[0].id);
    w.spatial.rebuild(w.aliveUnits);
    const known = new Set(w.units.keys());
    advanceProduction(w, f, 1);
    expect(freshUnits(w, known).length).toBe(0);
    expect(o.blocked).toBe(true);
  });

  it('muster slots: at least the class gap apart, off road, outside the town; units draw there and are released', () => {
    const w = makeWorld();
    const f = w.factions[0];
    const cap = w.places.find((p) => p.capitalOf === 0)!;
    cap.stock = 1e4;
    const m = musterRules(w)!;
    const hq = w.hqPos(0);
    const R = capitalTownRadius(w, w.cityOf(0));
    const out: Unit[] = [];
    for (let k = 0; k < 6; k++) {
      const o = completedOrder(w, f, cap);
      onlyOrders(f, [o]);
      const known = new Set(w.units.keys());
      advanceProduction(w, f, 1);
      out.push(...freshUnits(w, known));
      w.tick += Math.round((m.gate_interval_s + 1) / w.dt);
      w.spatial.rebuild(w.aliveUnits);
    }
    expect(out.length).toBe(6);
    const slots = out.map((u) => musterSlotOf(w, u)!);
    const gap = formationOf(out[0]).minGapM;
    for (let i = 0; i < slots.length; i++) {
      expect(w.terrain.groundAt(slots[i].x, slots[i].z)).not.toBe(Ground.Road);
      expect(openGround(w, slots[i])).toBe(true);
      expect(clearOfRoad(w, slots[i], m.field_road_clear_m)).toBe(true);
      expect(dist(slots[i], hq)).toBeGreaterThan(R);
      for (let j = 0; j < i; j++) expect(dist(slots[i], slots[j])).toBeGreaterThanOrEqual(gap - 1e-6);
    }
    // At the slot: draws from the capital stock, released at rearm_until.
    const u = out[0];
    u.pos = { ...slots[0] };
    const noop = (): void => undefined;
    expect(musterDuty(w, u, noop, noop)).toBe(true);
    const s0 = cap.stock;
    for (let t = 0; t < m.max_wait_s && u.ammo < logisticsRules(w).rearm_until; t++) musterSecond(w);
    expect(u.ammo).toBeGreaterThanOrEqual(logisticsRules(w).rearm_until);
    expect(cap.stock).toBeLessThan(s0);
    expect(musterDuty(w, u, noop, noop)).toBe(false);
    expect(musterSlotOf(w, u)).toBeNull();
  });

  it('a unit rearmed on the way out leaves once outside the town, without walking to its slot; not inside the town', () => {
    const w = makeWorld();
    const f = w.factions[0];
    const cap = w.places.find((p) => p.capitalOf === 0)!;
    const m = musterRules(w)!;
    completedOrder(w, f, cap);
    onlyOrders(f, f.orders.slice(-1));
    const known = new Set(w.units.keys());
    advanceProduction(w, f, 1);
    const u = freshUnits(w, known)[0];
    const slot = musterSlotOf(w, u)!;
    const hq = w.hqPos(0);
    const R = capitalTownRadius(w, w.cityOf(0));
    const noop = (): void => undefined;
    u.ammo = 1;
    expect(musterDuty(w, u, noop, noop)).toBe(true); // still in the gate, inside the town
    const d = dist(slot, hq);
    expect(d).toBeGreaterThan(R + m.release_out_m + m.arrive_m);
    const k = (R + m.release_out_m + 2) / d;
    u.pos = { x: hq.x + (slot.x - hq.x) * k, z: hq.z + (slot.z - hq.z) * k };
    expect(musterDuty(w, u, noop, noop)).toBe(false);
    expect(musterSlotOf(w, u)).toBeNull();
  });

  it('pickPlace: the capital first, then the town nearest it; a forward town only when the rear is full (flag off: nearest the front)', () => {
    const w = makeWorld();
    const f = w.factions[0];
    const front = f.fronts[0].id;
    const cap = w.places.find((p) => p.capitalOf === 0)!;
    expect(pickPlace(w, f, 'barracks', front)?.place.id).toBe(cap.id);
    // Capital barracks full: the own barracks town nearest the capital.
    const fill = (p: typeof cap): void => {
      for (let k = 0; k < placeSlots(w, p, 'barracks'); k++) { const o = completedOrder(w, f, p); o.remaining = 99; (o as { slot: number }).slot = k; }
    };
    fill(cap);
    const hq = w.hqPos(0);
    const towns = w.places.filter((p) => p.capitalOf < 0 && placeOwner(w, p) === 0 && placeSlots(w, p, 'barracks') > 0).sort((a, b) => dist(a.pos, hq) - dist(b.pos, hq));
    expect(towns.length).toBeGreaterThan(0);
    expect(pickPlace(w, f, 'barracks', front)?.place.id).toBe(towns[0].id);
    const off = makeWorld(dataOff);
    const fo = off.factions[0];
    const want = off.places.filter((p) => placeOwner(off, p) === 0 && placeSlots(off, p, 'barracks') > 0).sort((a, b) => dist(a.pos, fo.fronts[0].front) + (a.stock < 5 ? 250 : 0) - dist(b.pos, fo.fronts[0].front) - (b.stock < 5 ? 250 : 0));
    expect(pickPlace(off, fo, 'barracks', fo.fronts[0].id)?.place.id).toBe(want[0].id);
  });

  it('flag off: the 5.0 roll-out at the order\'s own place', () => {
    const w = makeWorld(dataOff);
    expect(musterRules(w)).toBeNull();
    const f = w.factions[0];
    const town = ownTown(w, 0);
    const o = completedOrder(w, f, town);
    onlyOrders(f, [o]);
    const known = new Set(w.units.keys());
    advanceProduction(w, f, 1);
    const fresh = freshUnits(w, known);
    expect(fresh.length).toBe(1);
    expect(dist(fresh[0].pos, town.pos)).toBeLessThan(60);
    expect(musterSlotOf(w, fresh[0])).toBeNull();
  });
});
