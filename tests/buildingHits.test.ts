import { describe, expect, it } from 'vitest';
import type { Building, Terrain } from '../src/sim/terrain';
import { HIT_SLOTS, HIT_TEXELS, HitSlots, NO_HIT_ANGLE, footprintGap } from '../src/render/buildings/hitSlots';
import { DamageLedger } from '../src/render/buildings/damage';

const slot = (h: HitSlots, k: number, j: number): number[] => [...h.data.subarray((k * HIT_TEXELS + 1 + j) * 4, (k * HIT_TEXELS + 2 + j) * 4)];
const header = (h: HitSlots, k: number): number[] => [...h.data.subarray(k * HIT_TEXELS * 4, k * HIT_TEXELS * 4 + 4)];

describe('building hit slots', () => {
  it('starts empty with no hit side', () => {
    const h = new HitSlots(3);
    expect(header(h, 1)).toEqual([0, NO_HIT_ANGLE, 0, 0]);
    expect(h.dirty).toBe(false);
  });

  it('records blasts with world position and an effect radius, and the side they came from', () => {
    const h = new HitSlots(2);
    h.add(1, { x: 10, y: 3, z: 20 }, 4, 'blast', { x: 10, z: 15 });
    expect(header(h, 1)[0]).toBe(1);
    expect(header(h, 1)[1]).toBeCloseTo(Math.atan2(0, 5), 6);
    const s = slot(h, 1, 0);
    expect(s.slice(0, 3)).toEqual([10, 3, 20]);
    expect(s[3]).toBeGreaterThan(0);
    expect(h.dirty).toBe(true);
  });

  it('marks small-arms chips with a negative radius and leaves the hit side alone', () => {
    const h = new HitSlots(1);
    h.add(0, { x: 1, y: 2, z: 3 }, 0.4, 'chip', { x: 0, z: 0 });
    expect(slot(h, 0, 0)[3]).toBeLessThan(0);
    expect(header(h, 0)[1]).toBe(NO_HIT_ANGLE);
  });

  it('merges a hit close to an earlier one of the same kind into a larger mark', () => {
    const h = new HitSlots(1);
    h.add(0, { x: 0, y: 2, z: 0 }, 3, 'blast', { x: 0, z: 0 });
    const r0 = slot(h, 0, 0)[3];
    h.add(0, { x: 0.5, y: 2, z: 0 }, 3, 'blast', { x: 0, z: 0 });
    expect(header(h, 0)[0]).toBe(1);
    expect(slot(h, 0, 0)[3]).toBeGreaterThan(r0);
    expect(slot(h, 0, 0)[0]).toBeCloseTo(0.25, 6);
  });

  it('keeps a fixed number of slots: the oldest gives way once full', () => {
    const h = new HitSlots(1);
    for (let i = 0; i < HIT_SLOTS + 2; i++) h.add(0, { x: i * 20, y: 1, z: 0 }, 3, 'blast', { x: 0, z: 0 });
    expect(header(h, 0)[0]).toBe(HIT_SLOTS);
    const xs = Array.from({ length: HIT_SLOTS }, (_, j) => slot(h, 0, j)[0]).sort((a, b) => a - b);
    expect(xs[0]).toBe(40);
    expect(xs[HIT_SLOTS - 1]).toBe((HIT_SLOTS + 1) * 20);
  });

  it('caps mark sizes so one howitzer shell does not soot a whole block', () => {
    const h = new HitSlots(1);
    h.add(0, { x: 0, y: 0, z: 0 }, 16, 'blast', { x: 0, z: 0 });
    for (let i = 0; i < 10; i++) h.add(0, { x: 0.1, y: 0, z: 0 }, 16, 'blast', { x: 0, z: 0 });
    expect(slot(h, 0, 0)[3]).toBeLessThanOrEqual(8);
  });

  it('measures the gap from a point to a turned footprint', () => {
    const b: Building = { x: 0, z: 0, w: 10, d: 6, h: 7, rot: 0, kind: 'house' };
    expect(footprintGap(b, 0, 0)).toBe(0);
    expect(footprintGap(b, 8, 0)).toBeCloseTo(3, 6);
    expect(footprintGap({ ...b, rot: Math.PI / 2 }, 0, 8)).toBeCloseTo(3, 6);
  });
});

describe('every blast near a building leaves a mark', () => {
  const B: Building[] = [
    { x: 100, z: 100, w: 10, d: 8, h: 7, rot: 0, kind: 'house' },
    { x: 114, z: 100, w: 10, d: 8, h: 7, rot: 0, kind: 'house' },
    { x: 300, z: 300, w: 10, d: 8, h: 7, rot: 0, kind: 'house' },
  ];
  const t = { buildings: B, width: 512, depth: 512 } as unknown as Terrain;

  it('marks each building within reach of one blast, small ones included', () => {
    const l = new DamageLedger(t);
    l.note({ x: 107, z: 100, radius: 4, kind: 'shell', y: 1 });
    expect(l.hits.count(0)).toBe(1);
    expect(l.hits.count(1)).toBe(1);
    expect(l.hits.count(2)).toBe(0);
    // A small blast against one wall still counts; alone it does not step the building.
    l.note({ x: 94, z: 100, radius: 1.5, kind: 'ap', y: 1 });
    expect(l.hits.count(0)).toBe(2);
    const fresh = new DamageLedger(t);
    fresh.note({ x: 94, z: 100, radius: 1.5, kind: 'ap', y: 1 });
    expect(fresh.hits.count(0)).toBe(1);
    expect(fresh.stateOf(0)).toBe(0);
  });

  it('chips plaster where small-arms fire ends at a wall', () => {
    const l = new DamageLedger(t);
    l.chip(105.2, 1.4, 101);
    expect(l.hits.count(0)).toBe(1);
    l.chip(200, 1, 200);
    expect(l.hits.count(0) + l.hits.count(1) + l.hits.count(2)).toBe(1);
  });
});

describe('forced ruins (perf debug flag)', () => {
  it('reads ?bruins=<share> and ignores bad values', async () => {
    const { forcedRuinShare } = await import('../src/render/buildings/manifest');
    expect(forcedRuinShare('?quick&bruins=0.3')).toBeCloseTo(0.3, 6);
    expect(forcedRuinShare('?quick')).toBe(0);
    expect(forcedRuinShare('?bruins=abc')).toBe(0);
    expect(forcedRuinShare('?bruins=4')).toBe(1);
  });

  it('picks about that share of buildings, the same ones every time', async () => {
    const { ruinPicked } = await import('../src/render/buildings/look');
    let n = 0;
    for (let s = 0; s < 4000; s++) if (ruinPicked(s * 2654435761 >>> 0, 0.3)) n++;
    expect(n / 4000).toBeGreaterThan(0.26);
    expect(n / 4000).toBeLessThan(0.34);
    expect(ruinPicked(12345, 0.3)).toBe(ruinPicked(12345, 0.3));
  });
});

describe('roofs by district (town-mid read)', () => {
  it('gives each district a dominant roof family, with variety inside it', async () => {
    const { lookOf, buildingSeed, ROOF_COLORS } = await import('../src/render/buildings/look');
    const family = (i: number): string => (i === 3 || i === 4 ? 'slate' : i === 6 ? 'copper' : i === 1 || i === 5 ? 'brown' : 'red');
    // Samples inside one 140 m district: 20 x 10 houses 4 m apart from its corner.
    const share = (px: number, pz: number): Map<string, number> => {
      const cx = Math.floor(px / 140) * 140 + 20; const cz = Math.floor(pz / 140) * 140 + 20;
      const m = new Map<string, number>();
      for (let i = 0; i < 200; i++) {
        const x = cx + (i % 20) * 4; const z = cz + Math.floor(i / 20) * 4;
        const f = family(lookOf(buildingSeed(x, z), 'house', { x, z }).roof);
        m.set(f, (m.get(f) ?? 0) + 1);
      }
      return m;
    };
    const tops = [];
    for (const [cx, cz] of [[1000, 1000], [3000, 1400], [500, 2600], [2200, 3300], [4100, 700], [1600, 4200]]) {
      const m = share(cx, cz);
      const top = [...m.entries()].sort((a, b) => b[1] - a[1])[0];
      expect(top[1] / 200).toBeGreaterThan(0.5);
      expect(m.size).toBeGreaterThan(1);
      tops.push(top[0]);
    }
    expect(new Set(tops).size).toBeGreaterThan(1);
    expect(ROOF_COLORS.length).toBe(7);
  });
});

describe('incremental instances on a camera move', () => {
  it('touches only buildings whose level, fade step or state changed', async () => {
    const { ShownInstances } = await import('../src/render/buildings/shown');
    const kept: number[] = []; const released: number[] = [];
    const layer = { keep: (i: number) => { kept.push(i); return { index: i, state: 'pending' }; }, release: (s: { index: number }) => released.push(s.index) };
    const sh = new ShownInstances(3);
    const a = ShownInstances.signature(0, 16, 0);
    expect(sh.unchanged(0, a)).toBe(false);
    sh.replace(0, a);
    sh.keep(0, layer as never, 10, 3);
    expect(kept).toEqual([10, 11, 12]);
    expect(sh.unchanged(0, a)).toBe(true);
    expect(sh.levelOf(0)).toBe(0);
    expect(sh.levelOf(1)).toBe(-1);
    // A fade step or level change replaces the building's instances.
    const b = ShownInstances.signature(0, 15, 0);
    expect(sh.unchanged(0, b)).toBe(false);
    sh.replace(0, b);
    expect(released).toEqual([10, 11, 12]);
    expect(ShownInstances.signature(1, 16, 0)).not.toBe(ShownInstances.signature(0, 16, 1));
    sh.replace(0, ShownInstances.signature(-1, 0, 0));
    expect(sh.held).toBe(0);
  });
});

describe('small-arms fire round a building', () => {
  const B: Building[] = [{ x: 100, z: 100, w: 10, d: 8, h: 7, rot: 0, kind: 'house' }];
  const t = { buildings: B, width: 512, depth: 512 } as unknown as Terrain;

  it('chips the wall facing the shooter when rounds end next to the building', () => {
    const l = new DamageLedger(t);
    // Rounds fired from the east at men 2 m off the east wall: marks land on that wall.
    for (let i = 0; i < 40; i++) l.chip(107, 1.2, 98 + (i % 5), { x: 160, z: 100 });
    expect(l.hits.count(0)).toBeGreaterThan(0);
    const d = l.hits.data;
    for (let j = 0; j < l.hits.count(0); j++) {
      expect(d[(1 + j) * 4]).toBeCloseTo(105, 1);
      expect(d[(1 + j) * 4 + 3]).toBeLessThan(0);
    }
  });

  it('never lets chips push the blast marks out', async () => {
    const { HIT_SLOTS } = await import('../src/render/buildings/hitSlots');
    const l = new DamageLedger(t);
    for (let i = 0; i < 3; i++) l.note({ x: 96 + i * 4, z: 95, radius: 3, kind: 'shell', y: 1 });
    for (let i = 0; i < 200; i++) l.chip(95 - 1.5, 1 + (i % 3), 96 + (i % 8), { x: 40, z: 100 + i });
    const d = l.hits.data;
    let blasts = 0;
    for (let j = 0; j < l.hits.count(0); j++) if (d[(1 + j) * 4 + 3] > 0) blasts++;
    expect(blasts).toBe(3);
    expect(l.hits.count(0)).toBeLessThanOrEqual(HIT_SLOTS);
  });
});

describe('rounds crossing a building', () => {
  const B: Building[] = [{ x: 100, z: 100, w: 10, d: 8, h: 7, rot: 0, kind: 'house' }];
  const t = { buildings: B, width: 512, depth: 512 } as unknown as Terrain;

  it('chips the wall where a round flying through the footprint meets it', () => {
    const l = new DamageLedger(t);
    let n = 0;
    for (let i = 0; i < 20; i++) {
      l.shot({ x: 160, y: 1.5, z: 98 + i * 0.2 }, { x: 40, y: 1.2, z: 98 + i * 0.2 });
      n = l.hits.count(0);
    }
    expect(n).toBeGreaterThan(0);
    const d = l.hits.data;
    // The round came from the east: the marks are on the east wall (x = 105).
    for (let j = 0; j < n; j++) expect(d[(1 + j) * 4]).toBeCloseTo(105, 0);
  });

  it('ignores rounds that pass clear of it or fly over the roof', () => {
    const l = new DamageLedger(t);
    l.shot({ x: 160, y: 1.5, z: 130 }, { x: 40, y: 1.2, z: 130 });
    l.shot({ x: 160, y: 30, z: 100 }, { x: 40, y: 30, z: 100 });
    expect(l.hits.count(0)).toBe(0);
  });
});

describe('levels for the candidates of a move only', () => {
  it('matches chooseLevels on the listed buildings and leaves the rest untouched', async () => {
    const { chooseLevels, chooseLevelsFor } = await import('../src/render/buildings/levels');
    const n = 50;
    const ppm = Float32Array.from({ length: n }, (_, i) => (i * 37) % 13);
    const visible = Uint8Array.from({ length: n }, (_, i) => (i % 3 ? 1 : 0));
    const prev = new Int8Array(n).fill(-1);
    const a = new Int8Array(n).fill(-1);
    const b = new Int8Array(n).fill(7);
    const cand = Array.from({ length: n }, (_, i) => i).filter((i) => i % 2 === 0);
    const vis2 = Uint8Array.from(visible, (v, i) => (i % 2 === 0 ? v : 0));
    const n0a = chooseLevels(ppm, vis2, prev, a, new Int32Array(n), [6, 2.2], 4);
    const n0b = chooseLevelsFor(cand, ppm, visible, prev, b, [6, 2.2], 4);
    expect(n0b).toBe(n0a);
    for (const i of cand) expect(b[i]).toBe(a[i]);
    expect(b[1]).toBe(7);
  });
});

describe('hit table uploads only what changed', () => {
  it('lists the buildings a frame touched, once each, and clears the list', () => {
    const h = new HitSlots(600);
    expect(h.takeDirty()).toEqual([]);
    h.add(5, { x: 0, y: 0, z: 0 }, 3, 'blast', { x: 1, z: 1 });
    h.add(5, { x: 0.2, y: 0, z: 0 }, 3, 'blast', { x: 1, z: 1 });
    h.add(300, { x: 0, y: 0, z: 0 }, 3, 'blast', { x: 1, z: 1 });
    expect(h.takeDirty().sort((a, b) => a - b)).toEqual([5, 300]);
    expect(h.takeDirty()).toEqual([]);
  });

  it('turns touched buildings into row runs: 8 texels a building, adjacent ones merged', async () => {
    const { hitRuns } = await import('../src/render/buildings/hitSlots');
    expect(hitRuns([3])).toEqual([{ x: 24, y: 0, w: 8 }]);
    expect(hitRuns([3, 4, 5])).toEqual([{ x: 24, y: 0, w: 24 }]);
    // 256 buildings a row: building 256 starts row 1.
    expect(hitRuns([255, 256])).toEqual([{ x: 2040, y: 0, w: 8 }, { x: 0, y: 1, w: 8 }]);
    const runs = hitRuns([1, 9, 700, 701]);
    const bytes = runs.reduce((s, r) => s + r.w * 16, 0);
    expect(bytes).toBeLessThanOrEqual(4 * 8 * 16);
    expect(new Set(runs.map((r) => r.y)).size).toBeLessThanOrEqual(2);
  });
});

describe('burning buildings (fx town fires)', () => {
  it('stores the burn level in the header and uploads only that building', () => {
    const h = new HitSlots(300);
    h.takeDirty();
    h.setBurn(7, 2);
    expect(h.data[7 * HIT_TEXELS * 4 + 2]).toBe(2);
    expect(h.takeDirty()).toEqual([7]);
    h.setBurn(7, 2);
    expect(h.takeDirty()).toEqual([]);
    h.setBurn(7, 0);
    expect(h.data[7 * HIT_TEXELS * 4 + 2]).toBe(0);
    h.setBurn(7, 5);
    expect(h.data[7 * HIT_TEXELS * 4 + 2]).toBe(2);
    h.setBurn(7, 0.25);
    expect(h.data[7 * HIT_TEXELS * 4 + 2]).toBeCloseTo(0.25, 6);
  });

  it('keeps the burn level when a collapse clears the marks', () => {
    const h = new HitSlots(10);
    h.setBurn(3, 2);
    h.clear(3);
    expect(h.data[3 * HIT_TEXELS * 4 + 2]).toBe(2);
  });
});

describe('burn levels cross-fade over about 2 s', () => {
  it('moves the stored level toward the target by half a level a second', async () => {
    const { BurnFades } = await import('../src/render/buildings/burnFades');
    const h = new HitSlots(10);
    const f = new BurnFades(h);
    f.set(4, 2);
    f.step(1);
    expect(h.data[4 * HIT_TEXELS * 4 + 2]).toBeCloseTo(0.5, 6);
    f.step(3);
    expect(h.data[4 * HIT_TEXELS * 4 + 2]).toBe(2);
    expect(f.active).toBe(0);
    f.set(4, 1);
    f.step(1);
    expect(h.data[4 * HIT_TEXELS * 4 + 2]).toBeCloseTo(1.5, 6);
    f.step(5);
    expect(h.data[4 * HIT_TEXELS * 4 + 2]).toBe(1);
  });
});

describe('fire clock can be pinned for frozen frames', () => {
  it('runs on real time until pinned, then holds the pinned time and steps no fades', async () => {
    const { FireClock } = await import('../src/render/buildings/burnFades');
    let now = 1000;
    const c = new FireClock(() => now);
    expect(c.tick()).toEqual({ t: 1, dt: 0 });
    now = 1050;
    const r1 = c.tick();
    expect(r1.t).toBeCloseTo(1.05, 6);
    expect(r1.dt).toBeCloseTo(0.05, 6);
    now = 1550;
    expect(c.tick().dt).toBe(0.1);
    c.pin(42);
    now = 9000;
    expect(c.tick()).toEqual({ t: 42, dt: 0 });
    c.pin(null);
    now = 9100;
    const r = c.tick();
    expect(r.t).toBeCloseTo(9.1, 6);
    expect(r.dt).toBe(0);
  });
});
