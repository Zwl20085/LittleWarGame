import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { addBay } from '../src/sim/fieldworks';
import { FIELDWORKS_TABLE } from '../src/sim/fieldworksTable';
import { worldLineProbe } from '../src/sim/trenchProbe';
import { CELL } from '../src/sim/trenchLine';
import { refreshTrenchSlot, slotOf } from '../src/sim/trenchSlots';
import { thinkUnit } from '../src/sim/behavior';
import { formationOf } from '../src/sim/formationTable';
import { noteBurst } from '../src/sim/tacticsFire';
import { TACTICS } from '../src/sim/tacticsTable';
import type { Fort, Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';
import { tick, type Field } from './fixtures/firefight';

/** 5.1 squads man their group's trench (trenchManning.ts). */
const data = loadGameData();
const T = FIELDWORKS_TABLE;

function setup(): { w: World; a: V2; b: V2; bays: Fort[]; liners: Unit[] } {
  const w = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1 }).world;
  const hq = w.hqPos(0);
  const probe = worldLineProbe(w);
  // A 210 m stretch of open ground ~700 m out, running along x.
  let a: V2 | null = null;
  for (let r = 600; r < 1400 && !a; r += 50) {
    // (from the last bearing back: whether a squad takes the half-dug bay or the cover beside it hangs on the ground: at 6 of 9 such stretches of the
    // map before the four rings and at one of two on this one it is the bay, and this is the scene of a squad that can)
    for (let k = 23; k >= 0 && !a; k--) {
      const c = { x: hq.x + Math.cos(k * 0.26) * r, z: hq.z + Math.sin(k * 0.26) * r };
      let ok = true;
      for (let d = 0; d <= 210 && ok; d += 5) for (const dz of [-6, 0, 6]) if (probe.cell(c.x + d, c.z + dz) !== CELL.free) ok = false;
      if (ok) a = c;
    }
  }
  if (!a) throw new Error('no open ground');
  const b = { x: a.x + 14 * T.bayM, z: a.z };
  const bays: Fort[] = [];
  for (let i = 0; i < 14; i++) {
    const f = addBay(w, 0, { x: a.x + i * T.bayM, z: a.z }, { x: a.x + (i + 1) * T.bayM, z: a.z }, Math.PI / 2);
    f.progress = 1;
    bays.push(f);
  }
  const liners: Unit[] = [];
  for (let k = 0; k < 6; k++) liners.push(w.spawnUnit(0, 'infantry', { x: a.x + 20 + k * 30, z: a.z - 40 }));
  w.spatial.rebuild([...w.units.values()]);
  return { w, a, b, bays, liners };
}


describe('a holding squad with a finished-bay slot goes into the bay (behavior.ts)', () => {
  /** One squad of a holding group 30 m behind its place on bay 6, a finished field cover within its leash of that slot. */
  function holdingSquad(progress: number): { w: World; u: Unit; slot: V2; cover: V2; bays: Fort[] } {
    const { w, bays, liners } = setup();
    for (const f of bays) f.progress = progress;
    const slot = { x: (bays[6].start!.x + bays[6].end!.x) / 2, z: bays[6].start!.z };
    const u = liners[0];
    // Close to the slot, on the home side.
    const cover = { x: slot.x, z: slot.z - (formationOf(u).minGapM / 2) * 0.8 };
    w.forts.push({ id: w.newId(), owner: 0, kind: 'field_cover', pos: cover, facing: Math.PI / 2, hp: 100, maxHp: 100, progress: 1, occupant: null } as Fort);
    for (const o of liners.slice(1)) o.hp = 0;
    u.pos.x = slot.x; u.pos.z = slot.z - 30;
    u.behavior = 'advance';
    u.order6 = { groupId: 1, role: 'line', purpose: 'hold', area: { a: { ...slot }, b: { ...slot }, depthM: 40 }, facing: Math.PI / 2, revision: 1 };
    w.spatial.rebuild(w.aliveUnits);
    return { w, u, slot, cover, bays };
  }

  it('the squad walks to the bay, not to the cover beside it, and once there it is in the trench', () => {
    const { w, u, slot, cover } = holdingSquad(1);
    thinkUnit(w, u);
    expect(u.dest).not.toBeNull();
    expect(Math.hypot(u.dest!.x - slot.x, u.dest!.z - slot.z)).toBeLessThanOrEqual(T.inTrenchM);
    expect(Math.hypot(u.dest!.x - cover.x, u.dest!.z - cover.z)).toBeGreaterThan(1);
    // Arrived and stopped: the trench shelters it, and the next think keeps it there.
    u.pos.x = slot.x; u.pos.z = slot.z;
    u.dest = null; u.path = []; u.moving = false;
    refreshTrenchSlot(w, u);
    expect(slotOf(w, u)).not.toBeNull();
    thinkUnit(w, u);
    const d2 = u.dest as V2 | null;
    expect(d2 === null || Math.hypot(d2.x - slot.x, d2.z - slot.z) <= T.inTrenchM).toBe(true);
  }, 60_000);

  /** In its bay, stopped, with an enemy rifle squad in front and shot at / shelled. */
  function inBayUnderFire(): { w: World; u: Unit; slot: V2 } {
    const r = holdingSquad(1);
    const { w, u, slot } = r;
    u.pos.x = slot.x; u.pos.z = slot.z;
    u.dest = null; u.path = []; u.moving = false;
    const foe = w.terrain.freeNear({ x: slot.x, z: slot.z + 170 }, 30);
    w.spawnUnit(1, 'infantry', foe);
    w.spatial.rebuild(w.aliveUnits);
    refreshTrenchSlot(w, u);
    u.lastSuppressedAt = w.time;
    u.lastDamagedAt = w.time;
    return { w, u, slot };
  }
  const stays = (u: Unit, slot: V2): boolean => {
    const d = u.dest as V2 | null;
    return Math.hypot(u.pos.x - slot.x, u.pos.z - slot.z) <= T.inTrenchM && (d === null || Math.hypot(d.x - slot.x, d.z - slot.z) <= T.inTrenchM);
  };

  it('shot at in its bay, the squad stays in it (no going to ground or taking cover elsewhere)', () => {
    const { w, u, slot } = inBayUnderFire();
    for (let k = 0; k < 3; k++) {
      thinkUnit(w, u);
      expect(stays(u, slot)).toBe(true);
    }
  }, 60_000);

  it('shelled in its bay (a beaten zone), the squad stays in it', () => {
    const { w, u, slot } = inBayUnderFire();
    for (let k = 0; k < 6; k++) noteBurst(w, { x: slot.x + 6 * (k % 3) - 6, z: slot.z - 4 });
    thinkUnit(w, u);
    expect(stays(u, slot)).toBe(true);
  }, 60_000);

  it('pinned down 15 m short of its bay, the squad keeps going into it instead of going to ground in the open', () => {
    const { w, u, slot } = inBayUnderFire();
    u.pos.z = slot.z - 15;
    w.spatial.rebuild(w.aliveUnits);
    refreshTrenchSlot(w, u);
    u.suppression = TACTICS.groundSuppression + 10;
    thinkUnit(w, u);
    expect(u.dest).not.toBeNull();
    expect(Math.hypot(u.dest!.x - slot.x, u.dest!.z - slot.z)).toBeLessThanOrEqual(T.inTrenchM);
  }, 60_000);

  it('a routed squad leaves its bay', () => {
    const { w, u, slot } = inBayUnderFire();
    u.routing = true;
    thinkUnit(w, u);
    expect(u.status).toBe('status.routing');
    expect(u.dest).not.toBeNull();
    expect(Math.hypot(u.dest!.x - slot.x, u.dest!.z - slot.z)).toBeGreaterThan(20);
  }, 60_000);

  it('with the bay still being dug the squad goes to it, finishes it and stands in it (not at the cover beside it)', () => {
    const { w, u, slot, bays } = holdingSquad(0.5);
    for (let k = 0; k < 30 * 30; k++) tick({ world: w } as Field);
    expect(bays[6].progress).toBeGreaterThanOrEqual(1);
    expect(Math.hypot(u.pos.x - slot.x, u.pos.z - slot.z)).toBeLessThanOrEqual(T.inTrenchM);
    refreshTrenchSlot(w, u);
    expect(slotOf(w, u)).not.toBeNull();
  }, 60_000);
});
