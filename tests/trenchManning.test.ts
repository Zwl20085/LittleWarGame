import { ROUT } from '../src/sim/routTactics';
import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { addBay } from '../src/sim/fieldworks';
import { FIELDWORKS_TABLE } from '../src/sim/fieldworksTable';
import { disperseFront, manFrontLine } from '../src/sim/frontSpear';
import { worldLineProbe } from '../src/sim/trenchProbe';
import { CELL } from '../src/sim/trenchLine';
import { finishedBayAt, TRENCH_MANNING } from '../src/sim/trenchManning';
import { digLineOf } from '../src/sim/fortplans';
import { refreshTrenchSlot, slotOf } from '../src/sim/trenchSlots';
import { thinkUnit } from '../src/sim/behavior';
import { FORT } from '../src/sim/config';
import { slotLeash } from '../src/sim/tacticsCover';
import { noteBurst } from '../src/sim/tacticsFire';
import { TACTICS } from '../src/sim/tacticsTable';
import type { Fort, Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 squads man their front's trench (trenchManning.ts via fronts.ts planFront). */
const data = loadGameData();
const T = FIELDWORKS_TABLE;

function setup(): { w: World; a: V2; b: V2; bays: Fort[]; liners: Unit[] } {
  const w = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1 }).world;
  const hq = w.hqPos(0);
  const probe = worldLineProbe(w);
  // A 210 m stretch of open ground ~700 m out, running along x.
  let a: V2 | null = null;
  for (let r = 600; r < 1400 && !a; r += 50) {
    for (let k = 0; k < 24 && !a; k++) {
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
  const s = w.factions[0].fronts[0];
  const liners: Unit[] = [];
  for (let k = 0; k < 6; k++) liners.push(w.spawnUnit(0, 'infantry', { x: a.x + 20 + k * 30, z: a.z - 40 }, s.id));
  w.spatial.rebuild([...w.units.values()]);
  return { w, a, b, bays, liners };
}

const onBay = (bays: Fort[], p: V2): boolean => bays.some((f) => Math.abs(p.z - f.start!.z) < 0.01 && p.x >= f.start!.x - 0.01 && p.x <= f.end!.x + 0.01);

describe('squads man the front trench', () => {
  it('N liners of a defend front with a finished trench get bay slots at the infantry interval, kept by the dispersal', () => {
    const { w, a, b, bays, liners } = setup();
    const f = w.factions[0];
    const s = f.fronts[0];
    s.order = { kind: 'defend', a, b, issuedAt: w.time, manual: true } as typeof s.order;
    s.line = { a, b };
    s.facing = Math.PI / 2;
    const slots: Record<number, V2> = {};
    for (const u of liners) slots[u.id] = { x: u.pos.x, z: u.pos.z - 20 };
    manFrontLine(w, f, s, liners, slots, true);
    const inBays = liners.filter((u) => onBay(bays, slots[u.id]));
    expect(inBays.length).toBe(liners.length);
    const xs = inBays.map((u) => slots[u.id].x).sort((p, q) => p - q);
    for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(T.slotSpacingM - T.bayM * 0.25);
    const kept = disperseFront(w, f, liners, slots, s.facing);
    for (const u of liners) expect(onBay(bays, kept[u.id])).toBe(true);
  }, 60_000);

  it('a holding auto front mans the trench along its dig line; an attacking one keeps its own slots', () => {
    const { w, a, bays, liners } = setup();
    const f = w.factions[0];
    const s = f.fronts[0];
    s.order = { ...s.order, kind: 'auto' } as typeof s.order;
    s.front = { x: a.x + 7 * T.bayM, z: a.z };
    s.facing = Math.PI / 2;
    // 5.1 (coordinator): a holding front's dig line is its own row of ARRIVED squads (last think's s.slots), here along the trench.
    for (const u of liners) u.pos.z = a.z - 15;
    w.spatial.rebuild(w.aliveUnits);
    s.slots = Object.fromEntries(liners.map((u) => [u.id, { x: u.pos.x, z: a.z }]));
    const fresh = (): Record<number, V2> => Object.fromEntries(liners.map((u) => [u.id, { x: u.pos.x, z: u.pos.z - 20 }]));
    s.posture = 'assault';
    const s1 = fresh();
    manFrontLine(w, f, s, liners, s1, false);
    expect(liners.some((u) => onBay(bays, s1[u.id]))).toBe(false);
    s.posture = 'hold';
    const s2 = fresh();
    manFrontLine(w, f, s, liners, s2, false);
    expect(liners.filter((u) => onBay(bays, s2[u.id])).length).toBe(liners.length);
  }, 60_000);

  it('an attack-ordered front in hold posture mans the trench along its battle line; pushing, it does not', () => {
    const { w, a, bays, liners } = setup();
    const f = w.factions[0];
    const s = f.fronts[0];
    s.order = { kind: 'attack', a: { x: a.x + 7 * T.bayM, z: a.z + 600 }, b: null, issuedAt: 0, manual: true };
    s.front = { x: a.x + 7 * T.bayM, z: a.z };
    s.facing = Math.PI / 2;
    // 5.1 (coordinator): a holding front's dig line is its own row of ARRIVED squads (last think's s.slots), here along the trench.
    for (const u of liners) u.pos.z = a.z - 15;
    w.spatial.rebuild(w.aliveUnits);
    s.slots = Object.fromEntries(liners.map((u) => [u.id, { x: u.pos.x, z: a.z }]));
    const fresh = (): Record<number, V2> => Object.fromEntries(liners.map((u) => [u.id, { x: u.pos.x, z: u.pos.z - 20 }]));
    s.posture = 'hold';
    s.mode = 'push';
    const s1 = fresh();
    manFrontLine(w, f, s, liners, s1, false);
    expect(liners.some((u) => onBay(bays, s1[u.id]))).toBe(false);
    s.mode = 'hold';
    const s2 = fresh();
    manFrontLine(w, f, s, liners, s2, false);
    expect(liners.filter((u) => onBay(bays, s2[u.id])).length).toBe(liners.length);
  }, 60_000);

  it('riflemen get the bays before engineers and the commander, even when those stand nearer (staged held front, r4)', () => {
    const { w, a, b, bays, liners } = setup();
    const f = w.factions[0];
    const s = f.fronts[0];
    s.order = { kind: 'defend', a, b, issuedAt: w.time, manual: true } as typeof s.order;
    s.line = { a, b };
    s.facing = Math.PI / 2;
    // Engineers digging on the line itself; the riflemen 40 m behind it (setup).
    const eng: Unit[] = [];
    for (let k = 0; k < 6; k++) eng.push(w.spawnUnit(0, 'engineer', { x: a.x + 20 + k * 30, z: a.z + 1 }, s.id));
    w.spatial.rebuild([...w.units.values()]);
    const all = [...eng, ...liners];
    const slots: Record<number, V2> = Object.fromEntries(all.map((u) => [u.id, { x: u.pos.x, z: u.pos.z - 20 }]));
    manFrontLine(w, f, s, all, slots, true);
    expect(liners.filter((u) => onBay(bays, slots[u.id])).length).toBe(liners.length);
    expect(eng.some((u) => onBay(bays, slots[u.id]))).toBe(false);
  }, 60_000);
});

describe('a squad in its bay keeps it', () => {
  it('a squad occupying a bay (fortId set) keeps that bay slot on the next pass (5.1: it lost it and walked off on a 10 s cycle)', () => {
    const { w, a, b, bays, liners } = setup();
    const f = w.factions[0];
    const s = f.fronts[0];
    s.order = { kind: 'defend', a, b, issuedAt: w.time, manual: true } as typeof s.order;
    s.line = { a, b };
    s.facing = Math.PI / 2;
    const base = (): Record<number, V2> => Object.fromEntries(liners.map((u) => [u.id, { x: u.pos.x, z: u.pos.z - 20 }]));
    const first = base();
    manFrontLine(w, f, s, liners, first, true);
    // Every squad walks into its bay and occupies the work there (movement.ts updateGarrison).
    for (const u of liners) {
      const p = first[u.id];
      u.pos.x = p.x; u.pos.z = p.z;
      const bay = bays.find((x) => Math.hypot(x.pos.x - p.x, x.pos.z - p.z) <= 5 && x.occupant === null);
      if (bay) { bay.occupant = u.id; u.fortId = bay.id; }
    }
    expect(liners.filter((u) => u.fortId !== null).length).toBeGreaterThan(0);
    const again = base();
    manFrontLine(w, f, s, liners, again, true);
    for (const u of liners) expect(Math.hypot(again[u.id].x - first[u.id].x, again[u.id].z - first[u.id].z)).toBeLessThan(0.5);
  });
});

describe('a holding squad with a finished-bay slot goes into the bay (behavior.ts)', () => {
  /** A holding front, one squad 30 m behind its slot on bay 6, a finished field cover within its leash of that slot. */
  function holdingSquad(progress: number): { w: World; u: Unit; slot: V2; cover: V2 } {
    const { w, a, bays, liners } = setup();
    const s = w.factions[0].fronts[0];
    s.order = { kind: 'attack', a: { x: a.x + 7 * T.bayM, z: a.z + 600 }, b: null, issuedAt: 0, manual: false };
    s.posture = 'hold';
    s.mode = 'hold';
    s.facing = Math.PI / 2;
    s.front = { x: a.x + 7 * T.bayM, z: a.z };
    s.targetPos = { x: a.x + 7 * T.bayM, z: a.z + 600 };
    for (const f of bays) f.progress = progress;
    const slot = { x: (bays[6].start!.x + bays[6].end!.x) / 2, z: a.z };
    const u = liners[0];
    // Within the squad's cover leash of the slot, on the home side (behavior.slotCover would take it).
    const cover = { x: slot.x, z: slot.z - slotLeash(u) * 0.8 };
    w.forts.push({ id: w.newId(), owner: 0, kind: 'field_cover', pos: cover, facing: Math.PI / 2, hp: FORT.field_cover.hp, maxHp: FORT.field_cover.hp, progress: 1, occupant: null } as Fort);
    for (const o of liners.slice(1)) o.hp = 0;
    u.pos.x = slot.x; u.pos.z = slot.z - 30;
    u.behavior = 'advance';
    s.slots = { [u.id]: { ...slot } };
    w.spatial.rebuild(w.aliveUnits);
    return { w, u, slot, cover };
  }

  it('finishedBayAt finds the finished own bay under a slot, not an unfinished or foreign one', () => {
    const { w, slot } = holdingSquad(1);
    expect(finishedBayAt(w, 0, slot)).not.toBeNull();
    expect(finishedBayAt(w, 1, slot)).toBeNull();
    expect(finishedBayAt(w, 0, { x: slot.x, z: slot.z - 20 })).toBeNull();
  }, 60_000);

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
    w.spawnUnit(1, 'infantry', foe, w.factions[1].fronts[0].id);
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

  it('a routed squad lies low in its bay under fire, then leaves it', () => {
    const { w, u, slot } = inBayUnderFire();
    u.routing = true;
    thinkUnit(w, u);
    expect(u.status).toBe('status.routing');
    expect(u.moving).toBe(false); // (routTactics.ts: no run over the open under fire)
    w.tick += (ROUT.lieS + 1) * w.tickHz;
    thinkUnit(w, u);
    expect(u.status).toBe('status.routing');
    expect(u.dest).not.toBeNull();
    expect(Math.hypot(u.dest!.x - slot.x, u.dest!.z - slot.z)).toBeGreaterThan(20);
  }, 60_000);

  it('with the bay still being dug the squad takes the cover spot near its slot as before', () => {
    const { w, u, cover } = holdingSquad(0.5);
    thinkUnit(w, u);
    expect(u.dest).not.toBeNull();
    expect(Math.hypot(u.dest!.x - cover.x, u.dest!.z - cover.z)).toBeLessThan(1);
  }, 60_000);
});

describe('bays go to squads that can use them (coordinator A)', () => {
  it('a squad far behind the trench keeps its line slot; the ones within postReachM get bays', () => {
    const { w, a, b, bays, liners } = setup();
    const f = w.factions[0];
    const s = f.fronts[0];
    s.order = { kind: 'defend', a, b, issuedAt: w.time, manual: true } as typeof s.order;
    s.line = { a, b };
    s.facing = Math.PI / 2;
    const far = liners[5];
    far.pos.z = a.z - (TRENCH_MANNING.keepReachM + 80);
    w.spatial.rebuild(w.aliveUnits);
    const slots: Record<number, V2> = Object.fromEntries(liners.map((u) => [u.id, { x: u.pos.x, z: a.z - 20 }]));
    manFrontLine(w, f, s, liners, slots, true);
    expect(onBay(bays, slots[far.id])).toBe(false);
    expect(liners.slice(0, 5).every((u) => onBay(bays, slots[u.id]))).toBe(true);
    // Come up within reach: it gets one.
    far.pos.z = a.z - 40;
    w.spatial.rebuild(w.aliveUnits);
    const again: Record<number, V2> = Object.fromEntries(liners.map((u) => [u.id, { x: u.pos.x, z: a.z - 20 }]));
    manFrontLine(w, f, s, liners, again, true);
    expect(onBay(bays, again[far.id])).toBe(true);
  }, 60_000);

  it('a holding front digs no line through slots whose squads are still coming up', () => {
    const { w, a, liners } = setup();
    const s = w.factions[0].fronts[0];
    s.order = { kind: 'attack', a: { x: a.x + 7 * T.bayM, z: a.z + 600 }, b: null, issuedAt: 0, manual: false };
    s.posture = 'hold';
    s.mode = 'hold';
    s.facing = Math.PI / 2;
    s.front = { x: a.x + 7 * T.bayM, z: a.z + 30 };
    s.slots = Object.fromEntries(liners.map((u) => [u.id, { x: u.pos.x, z: a.z + 160 }]));
    expect(digLineOf(w, s)).toBeNull();
    // Two of six up: most are still coming, no line yet.
    for (const u of liners.slice(0, 2)) u.pos.z = a.z + 150;
    w.spatial.rebuild(w.aliveUnits);
    expect(digLineOf(w, s)).toBeNull();
    for (const u of liners) u.pos.z = a.z + 150;
    w.spatial.rebuild(w.aliveUnits);
    const line = digLineOf(w, s);
    expect(line).not.toBeNull();
    // Squads called away for a while: the held line stands while its anchor does and the slots are on it.
    for (const u of liners) u.pos.z = a.z - 200;
    expect(digLineOf(w, s)).toEqual(line);
  }, 60_000);
});
