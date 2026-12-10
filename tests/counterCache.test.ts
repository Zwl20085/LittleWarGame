import { describe, expect, it } from 'vitest';
import { CounterCache, memberCentroid, SNAPSHOT_DEFER } from '../src/render/counterCache';
import { UnitCounters } from '../src/render/unitCounters';

describe('counter cache cadence', () => {
  it('recomputes on the first frame, on a key change at once, and SNAPSHOT_DEFER frames after a new tick', () => {
    const c = new CounterCache();
    expect(c.shouldRecompute('k', 1)).toBe(true);
    expect(c.shouldRecompute('k', 1)).toBe(false);
    expect(c.shouldRecompute('k2', 1)).toBe(true); // camera / selection / size changed
    // snapshot arrives (tick 2): not on its own frame nor the next, on the second after it
    expect(c.shouldRecompute('k2', 2)).toBe(false);
    for (let i = 1; i < SNAPSHOT_DEFER; i++) expect(c.shouldRecompute('k2', 2)).toBe(false);
    expect(c.shouldRecompute('k2', 2)).toBe(true);
    expect(c.shouldRecompute('k2', 2)).toBe(false);
    expect(c.stats.recomputes).toBe(3);
  });
  it('a key change during the deferral recomputes at once and settles the pending snapshot', () => {
    const c = new CounterCache();
    c.shouldRecompute('a', 1);
    c.shouldRecompute('a', 2);
    expect(c.shouldRecompute('b', 2)).toBe(true);
    expect(c.shouldRecompute('b', 2)).toBe(false);
    expect(c.shouldRecompute('b', 2)).toBe(false);
  });
  it('member centroid averages the interpolated positions at counter height', () => {
    const out = { x: 0, y: 0, z: 0 };
    expect(memberCentroid([{ x: 0, y: 1, z: 0, spec: { top: 2 } }, { x: 10, y: 3, z: 4, spec: { top: 2 } }], out)).toBe(true);
    expect(out).toEqual({ x: 5, y: 4, z: 2 });
    expect(memberCentroid([], out)).toBe(false);
  });
});

/** A small far-band scene: counters recorded instead of drawn (no canvas in node). */
function scene() {
  const views = new Map<number, { x: number; y: number; z: number; visible: boolean; onScreen: boolean; spec: { top: number } }>();
  const units = Array.from({ length: 40 }, (_, i) => {
    const u = { id: i + 1, hp: 80, owner: i % 3, def: { id: i % 7 === 0 ? 'cmd' : 'infantry', maxHp: 100 }, fixed: false, routing: false };
    views.set(u.id, { x: (i % 8) * 23, y: 0, z: Math.floor(i / 8) * 19, visible: true, onScreen: true, spec: { top: 0 } });
    return u;
  });
  const world = { aliveUnits: units, data: { rules: { command: { commander_unit: 'cmd' } } }, factions: [0, 1, 2].map((k) => ({ color: `#00000${k}`, roman: 'I' })), terrain: { width: 1000, depth: 1000 }, tick: 1, lastSeen: [] };
  const v = { selected: new Set<number>(), hovered: null, markerScale: 1, views };
  const uc = new UnitCounters(world as never, v as never, true);
  const log: string[] = [];
  const rec = (name: string) => (...a: unknown[]) => { log.push(`${name} ${a.slice(1).map((x) => (typeof x === 'number' ? x.toFixed(3) : String(x))).join(' ')}`); };
  const any = uc as unknown as Record<string, unknown>;
  for (const n of ['icon', 'iconWithBadge', 'badge', 'bar', 'flushBars', 'pennantSprite', 'pennant', 'counter']) any[n] = rec(n);
  let cam = 0;
  const overlay = { ctx: {}, w: 800, h: 600, dpr: 1, onScreen: () => true, project: (x: number, _y: number, z: number, P: { x: number; y: number }) => { P.x = x + cam; P.y = z; return true; } };
  let ppm = 0.5;
  const frame = (): string[] => { log.length = 0; uc.draw(overlay as never, ppm, 0, false); return [...log]; };
  return { uc, world, views, frame, moveCamera: (d: number) => { cam += d; }, setPpm: (p: number) => { ppm = p; } };
}

describe('far-band counters with the cache', () => {
  it('cached frames draw exactly what the recompute drew while nothing moves', () => {
    const s = scene();
    const first = s.frame();
    expect(first.length).toBeGreaterThan(5);
    for (let i = 0; i < 4; i++) expect(s.frame()).toEqual(first);
    expect(s.uc.cacheStats.recomputes).toBe(1);
  });
  it('a snapshot recomputes on the second frame after it, a camera move at once', () => {
    const s = scene();
    s.frame();
    s.world.tick = 2;
    s.frame();
    s.frame();
    expect(s.uc.cacheStats.recomputes).toBe(1);
    s.frame();
    expect(s.uc.cacheStats.recomputes).toBe(2);
    s.moveCamera(5);
    s.frame();
    expect(s.uc.cacheStats.recomputes).toBe(3);
  });
  it('recompute frames equal a fresh UnitCounters on the same state (identical counter sets)', () => {
    const a = scene();
    a.frame();
    for (const v of a.views.values()) v.x += 3; // units moved
    a.world.tick = 2;
    a.frame();
    a.frame();
    const recomputed = a.frame(); // SNAPSHOT_DEFER frames later: recompute
    const b = scene();
    for (const v of b.views.values()) v.x += 3;
    expect(recomputed).toEqual(b.frame());
  });
  it('between recomputes a cell follows its members (centroid re-taken)', () => {
    const s = scene();
    const first = s.frame();
    for (const v of s.views.values()) v.x += 4; // interpolation moves everyone 4 m
    const next = s.frame();
    expect(next).not.toEqual(first);
    expect(s.uc.cacheStats.recomputes).toBe(1);
  });
});

describe('medium-band counters with the cache', () => {
  it('cached frames repeat the recompute exactly; a recompute equals a fresh instance; counters follow their units', () => {
    const a = scene();
    a.setPpm(1.2);
    const first = a.frame();
    expect(first.some((l) => l.startsWith('counter'))).toBe(true);
    expect(a.frame()).toEqual(first);
    for (const v of a.views.values()) v.x += 3;
    expect(a.frame()).not.toEqual(first); // cached: positions re-taken
    a.world.tick = 2;
    a.frame();
    a.frame();
    const recomputed = a.frame();
    const b = scene();
    b.setPpm(1.2);
    for (const v of b.views.values()) v.x += 3;
    expect(recomputed).toEqual(b.frame());
  });
});
