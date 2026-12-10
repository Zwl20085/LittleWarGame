import { describe, expect, it } from 'vitest';
import { ScarLog, type LogLimits } from '../src/render/ground/scarLog';
import { MARK_FLOATS, MARK_SHAPE, MarkKind, markBounds, packCrater, packScorch, packSegment, SEED_MASK, segmentHalfWidth } from '../src/render/ground/scarMarks';
import { enteringTiles, fineLayout, inWindow, slotOf, slotRect, tileKey, tileOfPoint, tilesInBounds, windowOrigin, windowTiles, wrap } from '../src/render/ground/scarPages';
import { TrackRecorder, TRACK_STEPS, type TrackSource } from '../src/render/ground/trackRecorder';

/** 5.0 ground rewrite: scar mark packing, page addressing, the mark log and trail seeding (no WebGL). */

describe('mark packing', () => {
  it('packs a crater into eight floats with a 24-bit seed and clamped looks', () => {
    const m = packCrater({ x: 1200.5, z: 33.25, radius: 4.2, soot: 1.4, earth: -0.2, seed: 0xdeadbeef }, new Float32Array(MARK_FLOATS));
    expect(Array.from(m)).toEqual([MarkKind.Crater, 1200.5, 33.25, Math.fround(4.2), 0, 1, 0, 0xdeadbeef & SEED_MASK]);
    // The seed survives float32 exactly.
    expect(Math.fround(m[7])).toBe(0xbeef + 0xad0000);
  });

  it('packs segments and scorch at an offset without touching neighbours', () => {
    const buf = new Float32Array(MARK_FLOATS * 3).fill(-7);
    packSegment(MarkKind.RutTracked, { x0: 1, z0: 2, x1: 4, z1: 6 }, 2.6, 0.8, 99, buf, MARK_FLOATS);
    expect(buf[0]).toBe(-7);
    expect(Array.from(buf.subarray(8, 16))).toEqual([MarkKind.RutTracked, 1, 2, 4, 6, Math.fround(2.6), Math.fround(0.8), 99]);
    expect(buf[16]).toBe(-7);
    packScorch(10, 20, 5, 0.9, 0.3, 5, buf, 16);
    expect(buf[16]).toBe(MarkKind.Scorch);
  });

  it('bounds a crater by its ejecta reach and a rut by its gauge, treads, berm and overlap', () => {
    const c = packCrater({ x: 100, z: 50, radius: 3, soot: 1, earth: 1, seed: 1 }, new Float32Array(8));
    const r = 3 * MARK_SHAPE.craterReach;
    expect(markBounds(c)).toEqual([100 - r, 50 - r, 100 + r, 50 + r]);
    const s = packSegment(MarkKind.RutTracked, { x0: 0, z0: 0, x1: 10, z1: 0 }, 2.6, 1, 1, new Float32Array(8));
    const hw = segmentHalfWidth(MarkKind.RutTracked, Math.fround(2.6));
    expect(hw).toBeCloseTo(1.3 + MARK_SHAPE.trackWidth / 2 + MARK_SHAPE.rutMargin, 5);
    const b = markBounds(s);
    expect(b[0]).toBeCloseTo(-hw - MARK_SHAPE.rutOverlap, 5);
    expect(b[3]).toBeCloseTo(hw + MARK_SHAPE.rutOverlap, 5);
    expect(segmentHalfWidth(MarkKind.Trample, 4)).toBe(2);
  });
});

describe('toroidal page addressing', () => {
  const L = fineLayout(3640, 3640, 256, 4);

  it('wraps negative and positive indices', () => {
    expect(wrap(-1, 4)).toBe(3);
    expect(wrap(9, 4)).toBe(1);
    expect(wrap(0, 4)).toBe(0);
  });

  it('gives each tile of any window a distinct slot, and keeps a tile in its slot when the window moves', () => {
    expect(L.tilesX).toBe(15);
    for (const o of [{ tx: 0, tz: 0 }, { tx: 5, tz: 7 }, { tx: 11, tz: 11 }]) {
      const slots = new Set(windowTiles(o, 4).map((t) => slotOf(t, 4)));
      expect(slots.size).toBe(16);
    }
    expect(slotOf({ tx: 6, tz: 9 }, 4)).toBe(1 * 4 + 2);
    expect(slotRect(6, 4, 1024)).toEqual([2048, 1024, 1024, 1024]);
  });

  it('centres the window on the camera and clamps it to the map', () => {
    expect(windowOrigin(1820, 1820, L)).toEqual({ tx: 5, tz: 5 });
    expect(windowOrigin(10, 3600, L)).toEqual({ tx: 0, tz: 11 });
    const small = fineLayout(600, 400, 256, 4);
    expect(windowOrigin(300, 200, small)).toEqual({ tx: 0, tz: 0 });
    // The camera's own tile is always inside the window.
    for (let x = 0; x < 3640; x += 97) {
      const o = windowOrigin(x, 1000, L);
      expect(inWindow(tileOfPoint(x, 1000, 256), o, 4)).toBe(true);
    }
  });

  it('redraws only the tiles that enter when the window steps', () => {
    expect(enteringTiles(null, { tx: 2, tz: 2 }, 4)).toHaveLength(16);
    expect(enteringTiles({ tx: 2, tz: 2 }, { tx: 2, tz: 2 }, 4)).toHaveLength(0);
    const step = enteringTiles({ tx: 2, tz: 2 }, { tx: 3, tz: 2 }, 4);
    expect(step.map((t) => t.tx)).toEqual([6, 6, 6, 6]);
    expect(enteringTiles({ tx: 2, tz: 2 }, { tx: 3, tz: 3 }, 4)).toHaveLength(7);
  });

  it('lists the tiles a mark touches, clipped to the map', () => {
    expect(tilesInBounds([250, 250, 260, 260], 256, 15, 15)).toEqual([{ tx: 0, tz: 0 }, { tx: 1, tz: 0 }, { tx: 0, tz: 1 }, { tx: 1, tz: 1 }]);
    expect(tilesInBounds([-20, -20, 10, 10], 256, 15, 15)).toEqual([{ tx: 0, tz: 0 }]);
    expect(tileKey({ tx: 3, tz: 2 })).not.toBe(tileKey({ tx: 2, tz: 3 }));
  });
});

describe('mark log', () => {
  const limits: LogLimits = { tile: 256, tilesX: 15, tilesZ: 15, maxMarks: 100, lineCell: 4, linesPerCell: 3, lineShare: 0.5 };
  const crater = (x: number, z: number, seed = 1): Float32Array => packCrater({ x, z, radius: 3, soot: 1, earth: 1, seed }, new Float32Array(8));
  const rut = (x: number, z: number): Float32Array => packSegment(MarkKind.RutTracked, { x0: x, z0: z, x1: x + 0.5, z1: z }, 2.6, 1, 1, new Float32Array(8));

  it('indexes a mark under every tile it touches and reads it back', () => {
    const log = new ScarLog(limits);
    expect(log.add(crater(255, 100, 42))).toBe('logged');
    expect(Array.from(log.tileMarks(tileKey({ tx: 0, tz: 0 })))).toEqual([0]);
    expect(Array.from(log.tileMarks(tileKey({ tx: 1, tz: 0 })))).toEqual([0]);
    expect(log.tileMarks(tileKey({ tx: 2, tz: 0 }))).toHaveLength(0);
    const out = new Float32Array(16);
    log.read(0, out, 8);
    expect(out[8 + 7]).toBe(42);
  });

  it('thins ruts per cell but never craters, and stops at the hard cap', () => {
    const log = new ScarLog(limits);
    const res = [0, 1, 2, 3, 4].map(() => log.add(rut(10, 10)));
    expect(res).toEqual(['logged', 'logged', 'logged', 'saturated', 'saturated']);
    expect(log.add(rut(30, 10))).toBe('logged');
    for (let i = 0; i < 10; i++) log.add(crater(10, 10, i));
    expect(log.size).toBe(14);
    // Line share: at most 50 of 100 marks are lines.
    let lines = 0;
    for (let i = 0; i < 200; i++) if (log.add(rut(100 + i * 5, 500)) === 'logged') lines++;
    expect(lines).toBe(50 - 4);
    for (let i = 0; i < 200; i++) log.add(crater(i, i));
    expect(log.size).toBe(100);
    expect(log.add(crater(1, 1))).toBe('full');
  });

  it('grows its storage beyond the initial block and clears', () => {
    const big = new ScarLog({ ...limits, maxMarks: 10000 });
    for (let i = 0; i < 6000; i++) big.add(crater((i % 100) * 30, Math.floor(i / 100) * 30, i));
    expect(big.size).toBe(6000);
    const out = new Float32Array(8);
    big.read(5999, out);
    expect(out[7]).toBe(5999);
    big.clear();
    expect(big.size).toBe(0);
  });
});

describe('track recorder', () => {
  const tank = (id: number, x: number, z: number): TrackSource => ({ id, x, z, mark: MarkKind.RutTracked, width: 3.6 });

  it('emits a segment each step, chained end to start, with seeds from id and count', () => {
    const r = new TrackRecorder();
    const step = TRACK_STEPS[MarkKind.RutTracked].step;
    expect(r.update([tank(7, 0, 0)])).toHaveLength(0);
    expect(r.update([tank(7, step * 0.5, 0)])).toHaveLength(0);
    const a = r.update([tank(7, step * 1.2, 0)]);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ x0: 0, z0: 0, x1: step * 1.2, z1: 0, kind: MarkKind.RutTracked, width: 3.6 });
    const b = r.update([tank(7, step * 2.5, 0)]);
    expect(b[0].x0).toBe(step * 1.2);
    expect(b[0].seed).not.toBe(a[0].seed);
    // Same history, same seeds (replays).
    const r2 = new TrackRecorder();
    r2.update([tank(7, 0, 0)]);
    r2.update([tank(7, step * 1.2, 0)]);
    expect(r2.update([tank(7, step * 2.5, 0)])[0].seed).toBe(b[0].seed);
  });

  it('carries a trail across ground where the unit leaves no mark, without a segment over the gap', () => {
    const r = new TrackRecorder();
    const sq = (x: number, mark: MarkKind | null): TrackSource => ({ id: 9, x, z: 0, mark, width: 3 });
    r.update([sq(0, MarkKind.Trample)]);
    expect(r.update([sq(20, null)])).toHaveLength(0);
    expect(r.tracked).toBe(1);
    const back = r.update([sq(29, MarkKind.Trample)]);
    expect(back).toHaveLength(1);
    expect(back[0].x0).toBe(20);
  });

  it('takes longer steps where the source asks (roads)', () => {
    const r = new TrackRecorder();
    const step = TRACK_STEPS[MarkKind.RutTracked].step;
    const onRoad = (x: number): TrackSource => ({ id: 3, x, z: 0, mark: MarkKind.RutTracked, width: 3.6, stepScale: 2.5 });
    r.update([onRoad(0)]);
    expect(r.update([onRoad(step * 2)])).toHaveLength(0);
    expect(r.update([onRoad(step * 2.6)])).toHaveLength(1);
  });

  it('restarts on a jump, skips units without marks and forgets units that vanished', () => {
    const r = new TrackRecorder();
    r.update([tank(1, 0, 0), { id: 2, x: 0, z: 0, mark: null, width: 0 }]);
    expect(r.tracked).toBe(1);
    expect(r.update([tank(1, 500, 0)])).toHaveLength(0);
    expect(r.update([tank(1, 504, 0)])).toHaveLength(1);
    r.update([]);
    expect(r.tracked).toBe(0);
  });
});

describe('rut gauge', () => {
  it('matches the drawn tank models (1.75x scale, tread centres inset 0.54 m) and trucks', async () => {
    const { rutGauge } = await import('../src/render/ground/groundTrails');
    expect(rutGauge('medium_tank', true)).toBeCloseTo((2.6 - 0.54) * 1.75, 5);
    expect(rutGauge('heavy_tank', true)).toBeGreaterThan(rutGauge('light_tank', true));
    expect(rutGauge('unknown_vehicle', true)).toBe(3.6);
    expect(rutGauge('truck', false)).toBe(2.9);
  });
});
