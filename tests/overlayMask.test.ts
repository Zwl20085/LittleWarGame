import { describe, expect, it } from 'vitest';
import { CounterMask, rasterBoxes, ScreenBoxes } from '../src/render/overlay/counterMask';
import { UnitCounters } from '../src/render/unitCounters';
import { RouteInk } from '../src/render/overlay/routeInk';

describe('counter mask raster', () => {
  it('marks the cells under a box (plus padding), with row 0 at the bottom of the screen', () => {
    const out = new Uint8Array(10 * 10);
    // A box in the top-left corner of a 100x100 overlay, 10 px cells.
    const n = rasterBoxes(new Float32Array([0, 0, 15, 15]), 1, 100, 100, 10, 10, out, 0);
    expect(n).toBe(4);
    expect(out[9 * 10 + 0]).toBe(255); // top row, left
    expect(out[8 * 10 + 1]).toBe(255);
    expect(out[0]).toBe(0); // bottom-left untouched
  });
  it('pads and clamps at the edges, and clears what was there', () => {
    const out = new Uint8Array(100).fill(7);
    const n = rasterBoxes(new Float32Array([95, 95, 10, 10]), 1, 100, 100, 10, 10, out, 1);
    expect(out[0 * 10 + 9]).toBe(255);
    expect(out[1 * 10 + 8]).toBe(255);
    expect(out[5 * 10 + 5]).toBe(0);
    expect(n).toBe(4);
  });
  it('no overlay size: nothing marked', () => {
    const out = new Uint8Array(4);
    expect(rasterBoxes(new Float32Array([0, 0, 1, 1]), 1, 0, 0, 2, 2, out)).toBe(0);
  });
});

describe('route ink', () => {
  it('builds an anchored route (line + head + tail dot) and a ring in one mesh', () => {
    const r = new RouteInk(() => 0);
    r.set([{ pts: [{ x: 0, z: 0 }, { x: 60, z: 0 }, { x: 60, z: 60 }], color: '#f4ecd9', dashed: true, alpha: 0.9, anchored: true }], [{ at: { x: 0, z: 0 }, radius: 120, color: '#e0c070', alpha: 0.4 }]);
    const g = r.mesh.geometry;
    expect(g.drawRange.count).toBeGreaterThan(60);
    expect(g.drawRange.count % 6).toBe(0);
    r.dispose();
  });
});

describe('screen boxes (counter rects for the mask)', () => {
  it('counts pushes, copies them out, caps at the output size and resets', () => {
    const b = new ScreenBoxes();
    b.push(1, 2, 3, 4);
    b.push(5, 6, 7, 8);
    const out = new Float32Array(8);
    expect(b.copyTo(out)).toBe(2);
    expect([...out]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const small = new Float32Array(4);
    expect(b.copyTo(small)).toBe(1);
    expect([...small]).toEqual([1, 2, 3, 4]);
    b.reset();
    expect(b.copyTo(out)).toBe(0);
  });
  it('UnitCounters.screenBoxes is reset by every draw (an empty frame reports none)', () => {
    const world = { data: { rules: { command: { commander_unit: 'cmd' } } }, aliveUnits: [], factions: [], lastSeen: [], visibleTo: [], units: new Map(), terrain: { width: 1000, depth: 1000 }, tick: 0 };
    const views = { selected: new Set(), hovered: null, markerScale: 1, views: new Map() };
    const uc = new UnitCounters(world as never, views as never, true);
    const internal = uc as unknown as { drawn: ScreenBoxes };
    internal.drawn.push(1, 1, 10, 10);
    const out = new Float32Array(16);
    expect(uc.screenBoxes(out)).toBe(1);
    const ctx = {} as CanvasRenderingContext2D;
    uc.draw({ ctx, w: 800, h: 600, dpr: 1, project: () => false, onScreen: () => false } as never, 0.5, 0, false);
    expect(uc.screenBoxes(out)).toBe(0);
  });
});

describe('counter mask uploads', () => {
  it('uploads only when the covered cells change', () => {
    const m = new CounterMask();
    const boxes = new Float32Array([100, 100, 30, 20]);
    m.update(boxes, 1, 800, 600);
    const first = m.uploads;
    for (let i = 0; i < 5; i++) m.update(boxes, 1, 800, 600);
    expect(m.uploads).toBe(first);
    m.update(new Float32Array([300, 100, 30, 20]), 1, 800, 600);
    expect(m.uploads).toBe(first + 1);
  });
});

describe('counter mask cadence', () => {
  it('still camera: rebuilds every 3rd frame; moving camera: every frame', () => {
    const m = new CounterMask();
    const view = new Float64Array(16).fill(1);
    let x = 100;
    const frame = (v: ArrayLike<number>): void => { x += 40; m.update(new Float32Array([x, 100, 30, 20]), 1, 2000, 600, v); };
    frame(view); // first: view differs from the zero start -> rebuild
    const a = m.uploads;
    for (let i = 0; i < 6; i++) frame(view);
    expect(m.uploads - a).toBe(2);
    const b = m.uploads;
    for (let i = 0; i < 4; i++) frame(Float64Array.from(view, (e, k) => (k === 12 ? e + i + 1 : e)));
    expect(m.uploads - b).toBe(4);
  });
});
