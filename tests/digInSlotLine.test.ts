import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { digLineOf, planStructures } from '../src/sim/fortplans';
import { digSlotReachM, isDigInBay } from '../src/sim/fieldworks';
import { FIELDWORKS_TABLE } from '../src/sim/fieldworksTable';
import { SLOT_LINE_HOLD } from '../src/sim/frontslots';
import type { Front } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 (coordinator decision): a holding front without an ordered line digs on its own slot line. */
const data = loadGameData();
const world = (): World => createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1 }).world;

function segD(p: V2, a: V2, b: V2): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(p.x - (a.x + dx * t), p.z - (a.z + dz * t));
}

/** `n` rifle squads of front `s` with slots in a row across `facing` through `c`. */
function row(w: World, s: Front, c: V2, facing: number, n: number, gap = 30): V2[] {
  const out: V2[] = [];
  s.slots = {};
  for (let i = 0; i < n; i++) {
    const t = (i - (n - 1) / 2) * gap;
    const p = { x: c.x - Math.sin(facing) * t, z: c.z + Math.cos(facing) * t };
    s.slots[w.spawnUnit(0, 'infantry', p, s.id).id] = p;
    out.push(p);
  }
  return out;
}

function holdOnAttack(s: Front, c: V2, facing: number): void {
  s.order = { kind: 'attack', a: { x: c.x + Math.cos(facing) * 400, z: c.z + Math.sin(facing) * 400 }, b: null, issuedAt: 0, manual: false };
  s.posture = 'hold';
  s.mode = 'hold';
  s.front = { ...c };
  s.facing = facing;
}

describe('dig line = the front\'s own slot line', () => {
  it('runs through the front row of its squads, spans them (capped at autoLenM), and every slot is within dig reach', () => {
    const w = world();
    const s = w.factions[0].fronts[0];
    const hq = w.hqPos(0);
    const facing = Math.atan2(w.terrain.depth / 2 - hq.z, w.terrain.width / 2 - hq.x);
    const c = { x: hq.x + Math.cos(facing) * 900, z: hq.z + Math.sin(facing) * 900 };
    holdOnAttack(s, c, facing);
    // The front point is 400 m off the squads: the line follows the squads, not s.front.
    const slotC = { x: c.x - Math.cos(facing) * 400, z: c.z - Math.sin(facing) * 400 };
    const slots = row(w, s, slotC, facing, 6);
    const line = digLineOf(w, s)!;
    expect(line).not.toBeNull();
    expect(dist(line.a, line.b)).toBeCloseTo(150, 0);
    for (const p of slots) expect(segD(p, line.a, line.b)).toBeLessThan(digSlotReachM());
    // A row longer than autoLenM is capped about its middle.
    row(w, s, slotC, facing, 20);
    const long = digLineOf(w, s)!;
    expect(dist(long.a, long.b)).toBeCloseTo(FIELDWORKS_TABLE.digIn.autoLenM, 0);
    // Too few squads: no line; not holding: no line.
    row(w, s, slotC, facing, 1);
    expect(digLineOf(w, s)).toBeNull();
    row(w, s, slotC, facing, 6);
    s.mode = 'push';
    expect(digLineOf(w, s)).toBeNull();
  });

  it('two fronts sharing one s.front dig their own lines, each where its squads stand', () => {
    const w = world();
    const f = w.factions[0];
    f.p = 1e5;
    f.m = 1e5;
    while (f.fronts.length < 2) f.fronts = [...f.fronts, { ...f.fronts[0], id: f.frontSeq++, slots: {} }];
    const [s0, s1] = f.fronts;
    const hq = w.hqPos(0);
    const facing = Math.atan2(w.terrain.depth / 2 - hq.z, w.terrain.width / 2 - hq.x);
    const c = { x: hq.x + Math.cos(facing) * 900, z: hq.z + Math.sin(facing) * 900 };
    const along = (m: number): V2 => ({ x: c.x - Math.sin(facing) * m, z: c.z + Math.cos(facing) * m });
    holdOnAttack(s0, c, facing);
    holdOnAttack(s1, c, facing);
    row(w, s0, along(-250), facing, 5);
    row(w, s1, along(250), facing, 5);
    const l0 = digLineOf(w, s0)!;
    const l1 = digLineOf(w, s1)!;
    expect(dist({ x: (l0.a.x + l0.b.x) / 2, z: (l0.a.z + l0.b.z) / 2 }, along(-250))).toBeLessThan(5);
    expect(dist({ x: (l1.a.x + l1.b.x) / 2, z: (l1.a.z + l1.b.z) / 2 }, along(250))).toBeLessThan(5);
    // Planned: each front's bays lie on its own line.
    for (let t = 0; t < FIELDWORKS_TABLE.digIn.afterS + 60; t += 5) {
      w.tick += 5 * w.tickHz;
      planStructures(w, f);
    }
    const bays = w.forts.filter((x) => x.kind === 'trench' && isDigInBay(w, x));
    expect(bays.some((x) => segD(x.pos, l0.a, l0.b) < 20)).toBe(true);
    expect(bays.some((x) => segD(x.pos, l1.a, l1.b) < 20)).toBe(true);
  }, 60_000);
});

describe('a dropped dig plan', () => {
  it('withdraws its unbegun, unmanned bays with a refund; begun bays stay', () => {
    const w = world();
    const f = w.factions[0];
    f.p = 1e5;
    f.m = 1e5;
    const s = f.fronts[0];
    const hq = w.hqPos(0);
    const facing = Math.atan2(w.terrain.depth / 2 - hq.z, w.terrain.width / 2 - hq.x);
    const c = { x: hq.x + Math.cos(facing) * 900, z: hq.z + Math.sin(facing) * 900 };
    holdOnAttack(s, c, facing);
    row(w, s, c, facing, 8);
    // No diggers anywhere near: the bays are started (paid) but nobody begins them.
    for (const u of w.units.values()) if (u.owner === 0 && u.def.id === 'engineer') u.hp = 0;
    // (and the squads are off on a spearhead: not free hands, so nobody takes a bay)
    for (const id of Object.keys(s.slots)) w.units.get(Number(id))!.spearhead = 'x';
    for (let t = 0; t < FIELDWORKS_TABLE.digIn.afterS + 30; t += 5) {
      w.tick += 5 * w.tickHz;
      holdOnAttack(s, c, facing);
      planStructures(w, f);
    }
    const bays = w.forts.filter((x) => x.kind === 'trench' && x.hp > 0 && isDigInBay(w, x));
    expect(bays.length).toBeGreaterThan(1);
    const begun = bays[0];
    begun.progress = 0.2;
    f.p = 100; // under the stock cap, so the refund shows
    const p0 = f.p;
    // The front pushes on: the plan is dropped.
    s.mode = 'push';
    w.tick += 5 * w.tickHz;
    planStructures(w, f);
    expect(begun.hp).toBeGreaterThan(0);
    for (const x of bays.slice(1)) expect(x.hp).toBe(0);
    expect(f.p).toBeGreaterThan(p0);
  }, 60_000);
});

describe('a holding front keeps its dig line while its anchor stands (frontslots.heldSlotLine)', () => {
  it('a row sliding along the held line keeps it; a row off it, or any slide once s.front moved, re-traces', () => {
    const w = world();
    const s = w.factions[0].fronts[0];
    const hq = w.hqPos(0);
    const facing = Math.atan2(w.terrain.depth / 2 - hq.z, w.terrain.width / 2 - hq.x);
    const c = { x: hq.x + Math.cos(facing) * 900, z: hq.z + Math.sin(facing) * 900 };
    const along = (p: V2, m: number): V2 => ({ x: p.x - Math.sin(facing) * m, z: p.z + Math.cos(facing) * m });
    const back = (p: V2, m: number): V2 => ({ x: p.x - Math.cos(facing) * m, z: p.z - Math.sin(facing) * m });
    holdOnAttack(s, c, facing);
    row(w, s, c, facing, 8);
    const held = digLineOf(w, s)!;
    const len = dist(held.a, held.b);
    // Slid 70 m along (past digIn.stillM, inside the middle half of the 210 m line): the same line.
    const slide = Math.min(70, (len / 2) * SLOT_LINE_HOLD.alongShare - 5);
    expect(slide).toBeGreaterThan(FIELDWORKS_TABLE.digIn.stillM);
    row(w, s, along(c, slide), facing, 6);
    expect(digLineOf(w, s)).toEqual(held);
    // Pulled back past offM: a new line.
    row(w, s, back(c, SLOT_LINE_HOLD.offM + 20), facing, 8);
    const moved = digLineOf(w, s)!;
    expect(moved).not.toEqual(held);
    // The anchor moved: a slide past stillM re-traces (the old centre rule).
    row(w, s, c, facing, 8);
    const l2 = digLineOf(w, s)!;
    s.front = along(c, 200);
    row(w, s, along(c, slide), facing, 8);
    expect(digLineOf(w, s)).not.toEqual(l2);
  });
});
