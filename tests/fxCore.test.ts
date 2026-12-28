import { describe, expect, it } from 'vitest';
import { frameAt, frameUv } from '../src/render/fx/atlas';
import { expandRecipe, stageCount, type SpawnCtx, type SpawnSink } from '../src/render/fx/expand';
import { NEVER, REC, REC_FLOATS } from '../src/render/fx/layout';
import { fadeAt, landingTime, positionAt, sizeAt, velocityAt, type Vec3 } from '../src/render/fx/motion';
import type { Recipe, StageSpec } from '../src/render/fx/recipeTypes';
import { RingPool } from '../src/render/fx/ringPool';
import { eventSeed, makeRng } from '../src/render/fx/rng';

const V = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
const flat = (): number => 0;

describe('analytic motion', () => {
  it('matches a numerical integration of drag toward the wind plus gravity', () => {
    const p0 = V(1, 2, 3);
    const v0 = V(8, 15, -4);
    const m = { drag: 1.3, grav: 9.81, wind: 0.7 };
    const W = V(2, 0.1, 1);
    // Semi-implicit Euler with a tiny step.
    const p = { ...p0 };
    const v = { ...v0 };
    const dt = 1e-4;
    for (let t = 0; t < 1.5 - 1e-9; t += dt) {
      v.x += (-m.drag * (v.x - m.wind * W.x)) * dt;
      v.y += (-m.drag * (v.y - m.wind * W.y) - m.grav) * dt;
      v.z += (-m.drag * (v.z - m.wind * W.z)) * dt;
      p.x += v.x * dt; p.y += v.y * dt; p.z += v.z * dt;
    }
    const a = positionAt(p0, v0, m, W, 1.5, V(0, 0, 0));
    expect(a.x).toBeCloseTo(p.x, 2);
    expect(a.y).toBeCloseTo(p.y, 2);
    expect(a.z).toBeCloseTo(p.z, 2);
    const va = velocityAt(v0, m, W, 1.5, V(0, 0, 0));
    expect(va.y).toBeCloseTo(v.y, 2);
  });

  it('is plain ballistics without drag', () => {
    const out = positionAt(V(0, 0, 0), V(3, 10, 0), { drag: 0, grav: 10, wind: 1 }, V(5, 0, 5), 2, V(0, 0, 0));
    expect(out).toEqual({ x: 6, y: 0, z: 0 });
  });

  it('rises at the buoyant terminal speed with negative gravity', () => {
    const v = velocityAt(V(0, 0, 0), { drag: 2, grav: -3, wind: 0 }, V(0, 0, 0), 20, V(0, 0, 0));
    expect(v.y).toBeCloseTo(1.5, 5);
  });

  it('finds the landing time on flat ground', () => {
    // No drag: y = 10 t - 5 t² → lands at t = 2.
    const t = landingTime(V(0, 0, 0), V(0, 10, 0), { drag: 0, grav: 10, wind: 0 }, V(0, 0, 0), flat);
    expect(t).toBeCloseTo(2, 3);
  });

  it('refines the landing against the ground under the landing point', () => {
    // Ground rises by 1 m per 10 m in x; a lob that would land at x = 20 on flat ground lands earlier.
    const slope = (x: number): number => x / 10;
    const t = landingTime(V(0, 0, 0), V(10, 10, 0), { drag: 0, grav: 10, wind: 0 }, V(0, 0, 0), slope);
    const p = positionAt(V(0, 0, 0), V(10, 10, 0), { drag: 0, grav: 10, wind: 0 }, V(0, 0, 0), t, V(0, 0, 0));
    expect(Math.abs(p.y - slope(p.x))).toBeLessThan(0.05);
    expect(t).toBeLessThan(2);
  });

  it('reports no landing for buoyant smoke', () => {
    expect(landingTime(V(0, 1, 0), V(0, 1, 0), { drag: 1, grav: -2, wind: 0 }, V(0, 0, 0), flat)).toBe(Infinity);
  });

  it('size and fade curves hit their end points', () => {
    expect(sizeAt(1, 5, 2, 0)).toBe(1);
    expect(sizeAt(1, 5, 2, 1)).toBe(5);
    expect(sizeAt(1, 5, 3, 0.5)).toBeGreaterThan(sizeAt(1, 5, 1, 0.5));
    expect(fadeAt(-0.1, 1, 0, 1)).toBe(0);
    expect(fadeAt(0.05, 1, 0.1, 1)).toBeCloseTo(0.5 * 0.95, 6);
    expect(fadeAt(1, 1, 0, 1)).toBe(0);
  });
});

describe('ring pool', () => {
  it('reuses dead slots and keeps bands apart', () => {
    const pool = new RingPool([{ name: 'short', cap: 4, policy: 'overwrite' }, { name: 'long', cap: 2, policy: 'drop' }]);
    expect(pool.capacity).toBe(6);
    const s = [0, 1, 2, 3].map(() => pool.alloc(0, 0, 1));
    expect(s).toEqual([0, 1, 2, 3]);
    expect(pool.alloc(1, 0, 60)).toBe(4);
    expect(pool.alloc(1, 0, 60)).toBe(5);
    // Long band full of live smoke: a third long particle is refused, never steals a short slot.
    expect(pool.alloc(1, 0, 60)).toBe(-1);
    // Short band full: recycles the slot closest to death.
    pool.alloc(0, 0.5, 0.6);
    expect(pool.stats().short.recycled).toBe(1);
    // After the short ones die, slots are free again without recycling.
    expect(pool.alloc(0, 2, 3)).toBeGreaterThanOrEqual(0);
    expect(pool.stats().short.recycled).toBe(1);
  });

  it('reports written slot ranges once per band', () => {
    const pool = new RingPool([{ name: 'a', cap: 10, policy: 'overwrite' }, { name: 'b', cap: 10, policy: 'overwrite' }]);
    pool.alloc(0, 0, 1);
    pool.alloc(0, 0, 1);
    pool.alloc(1, 0, 1);
    const r = pool.takeDirty().map((x) => ({ ...x }));
    expect(r).toEqual([{ start: 0, end: 2 }, { start: 10, end: 11 }]);
    expect(pool.takeDirty()).toEqual([]);
  });

  it('honours lower-tier limits', () => {
    const pool = new RingPool([{ name: 'a', cap: 100, policy: 'drop' }]);
    pool.setLimit(0.25);
    let n = 0;
    for (let i = 0; i < 100; i++) if (pool.alloc(0, 0, 10) >= 0) n++;
    expect(n).toBe(25);
    expect(pool.liveCount(5)).toBe(25);
  });
});

describe('flipbook', () => {
  const spec = { grid: 8, frames: 16 };
  it('plays a variant once over the life, fast at first (frame = square root of the age)', () => {
    const f = frameAt(spec, 16, 0, 2, 0, 0, { f0: 0, f1: 0, blend: 0 });
    expect([f.f0, f.f1, f.blend]).toEqual([16, 17, 0]);
    const g = frameAt(spec, 16, 2, 2, 0, 0, { f0: 0, f1: 0, blend: 0 });
    expect([g.f0, g.f1]).toEqual([31, 31]);
    const h = frameAt(spec, 16, 0.5, 2, 0, 0, { f0: 0, f1: 0, blend: 0 });
    expect(h.f0).toBe(23);
    expect(h.blend).toBeCloseTo(0.5, 6);
  });

  it('loops at a frame rate from a phase', () => {
    const f = frameAt(spec, 32, 1.05, 10, 10, 0.5, { f0: 0, f1: 0, blend: 0 });
    // 10.5 + 8 = 18.5 → frame 2 of the variant, blend 0.5.
    expect([f.f0, f.f1]).toEqual([34, 35]);
    expect(f.blend).toBeCloseTo(0.5, 6);
    const w = frameAt(spec, 32, 1.5, 10, 10, 0, { f0: 0, f1: 0, blend: 0 });
    expect([w.f0, w.f1]).toEqual([47, 32]);
  });

  it('maps frames to UVs with row 0 at the top', () => {
    expect(frameUv(8, 0)).toEqual({ u: 0, v: 0.875, size: 0.125, high: 0.125 });
    expect(frameUv(8, 9)).toEqual({ u: 0.125, v: 0.75, size: 0.125, high: 0.125 });
    expect(frameUv(16, 17, 8)).toEqual({ u: 0.0625, v: 0.75, size: 0.0625, high: 0.125 });
  });
});

describe('seeding', () => {
  it('is stable for the same event and differs between events', () => {
    const a = eventSeed(100, 0, 10.02, 5, 20, 3);
    expect(eventSeed(100, 0, 10.02, 5, 20, 3)).toBe(a);
    expect(eventSeed(100, 1, 10.02, 5, 20, 3)).not.toBe(a);
    expect(eventSeed(101, 0, 10.02, 5, 20, 3)).not.toBe(a);
    const r1 = makeRng(a);
    const r2 = makeRng(a);
    for (let i = 0; i < 5; i++) expect(r1.next()).toBe(r2.next());
  });
});

class Collect implements SpawnSink {
  readonly recs: { pool: string; band: string; rec: Float32Array }[] = [];
  spawn(pool: string, band: string, rec: Float32Array): boolean {
    this.recs.push({ pool, band, rec: rec.slice() });
    return true;
  }
}

const ctx = (over: Partial<SpawnCtx> = {}): SpawnCtx => ({
  x: 100, y: 5, z: 200, scale: 1, fx: 1, fy: 0, fz: 0, now: 10, ground: () => 5, wind: V(2, 0, 1),
  detail: 1, ppm: 4, smoke: 1, tier: 0, budget: 1, ...over,
});

const stage = (over: Partial<StageSpec> = {}): StageSpec => ({
  name: 's', pool: 'smoke', count: [10, 10], speed: [1, 2], life: [1, 2], size0: [1, 1], size1: [2, 2],
  color0: [[1, 1, 1]], alpha: [1, 1], ...over,
});

describe('recipe expansion', () => {
  const recipe: Recipe = {
    id: 'test',
    stages: [
      stage({ name: 'puff' }),
      stage({ name: 'late', delay: [0.5, 0.5], count: [3, 3] }),
      stage({ name: 'linger', count: [2, 2], life: [30, 40] }),
      stage({ name: 'clod', pool: 'debris', count: [5, 5], grav: 20, speed: [5, 5], cone: [0, 30], land: true, onLand: stage({ name: 'dust', count: [1, 1] }) }),
    ],
  };

  it('is deterministic for a seed', () => {
    const a = new Collect();
    const b = new Collect();
    expandRecipe(recipe, ctx(), makeRng(42), a);
    expandRecipe(recipe, ctx(), makeRng(42), b);
    expect(a.recs.length).toBe(b.recs.length);
    a.recs.forEach((r, i) => expect(Array.from(r.rec)).toEqual(Array.from(b.recs[i].rec)));
    const c = new Collect();
    expandRecipe(recipe, ctx(), makeRng(43), c);
    expect(Array.from(c.recs[0].rec)).not.toEqual(Array.from(a.recs[0].rec));
  });

  it('writes delays, bands, landings and landing children', () => {
    const out = new Collect();
    expandRecipe(recipe, ctx(), makeRng(1), out);
    expect(out.recs.length).toBe(10 + 3 + 2 + 5 + 5);
    const late = out.recs.slice(10, 13);
    for (const r of late) expect(r.rec[REC.t0]).toBeCloseTo(10.5, 5);
    expect(out.recs[13].band).toBe('long');
    expect(out.recs[0].band).toBe('short');
    const clods = out.recs.filter((r) => r.pool === 'debris');
    for (const c of clods) {
      expect(c.rec[REC.land]).toBeLessThan(NEVER);
      // Thrown up at 5 m/s under 20 m/s²: down again after 0.5 s at most.
      expect(c.rec[REC.land]).toBeLessThanOrEqual(0.51);
    }
    // Each landing child starts when its parent lands.
    const dust = out.recs.filter((r) => r.pool === 'smoke' && r.rec[REC.t0] > 10 && r.rec[REC.t0] < 10.5);
    expect(dust.length).toBe(5);
    expect(out.recs[0].rec.length).toBe(REC_FLOATS);
  });

  it('scales counts, sizes and positions with the ordnance scale', () => {
    const big = new Collect();
    const small = new Collect();
    const r: Recipe = { id: 'r', stages: [stage({ count: [40, 40], radius: [2, 2], shape: 'ring' })] };
    expandRecipe(r, ctx({ scale: 2 }), makeRng(5), big);
    expandRecipe(r, ctx({ scale: 0.5 }), makeRng(5), small);
    expect(big.recs.length).toBeGreaterThan(small.recs.length);
    const rad = (c: Collect): number => Math.hypot(c.recs[0].rec[REC.px] - 100, c.recs[0].rec[REC.pz] - 200);
    expect(rad(big)).toBeCloseTo(4, 4);
    expect(rad(small)).toBeCloseTo(1, 4);
    expect(big.recs[0].rec[REC.size1]).toBeCloseTo(4, 5);
  });

  it('drops stages by tier, smoke setting, scale range and on-screen size', () => {
    const r: Recipe = {
      id: 'r',
      stages: [
        stage({ name: 'hi', maxTier: 0 }),
        stage({ name: 'smoke', smoky: true }),
        stage({ name: 'big', scaleRange: [0.8, 9] }),
        stage({ name: 'spark', pool: 'streak', minPx: 3, size0: [0.1, 0.1], size1: [0.1, 0.1] }),
      ],
    };
    const n = (c: Partial<SpawnCtx>): number => {
      const k = new Collect();
      expandRecipe(r, ctx(c), makeRng(9), k);
      return k.recs.length;
    };
    expect(n({})).toBe(30); // spark: 0.1 m × 4 ppm < 3 px
    expect(n({ ppm: 40 })).toBe(40);
    expect(n({ tier: 1 })).toBe(20);
    expect(n({ smoke: 0 })).toBe(20);
    expect(n({ scale: 0.5 })).toBeLessThan(30);
  });

  it('strings a finger out of chained links: one direction, falling speeds, tip colour to root colour', () => {
    const r: Recipe = {
      id: 'r',
      stages: [stage({ count: [3, 3], speed: [40, 40], size0: [2, 2], size1: [4, 4], color0: [[0, 0, 0]],
        chain: { links: 5, rootSpeed: 0.25, tipSize: 0.5, tipColor: [[1, 1, 1]], linkDelay: 0.01 } })],
    };
    const out = new Collect();
    expandRecipe(r, ctx(), makeRng(4), out);
    expect(out.recs.length).toBe(15);
    const finger = out.recs.slice(0, 5).map((x) => x.rec);
    const sp = finger.map((f) => Math.hypot(f[REC.vx], f[REC.vy], f[REC.vz]));
    expect(sp[0]).toBeCloseTo(40, 4);
    expect(sp[4]).toBeCloseTo(10, 4);
    for (let k = 1; k < 5; k++) {
      expect(sp[k]).toBeLessThan(sp[k - 1]);
      // Same direction for every link.
      expect(finger[k][REC.vx] / sp[k]).toBeCloseTo(finger[0][REC.vx] / sp[0], 5);
      expect(finger[k][REC.t0]).toBeCloseTo(finger[0][REC.t0] + 0.01 * k, 5);
    }
    expect(finger[0][REC.size0]).toBeCloseTo(1, 5);
    expect(finger[4][REC.size0]).toBeCloseTo(2, 5);
    expect(finger[0][REC.r0]).toBeCloseTo(1, 5);
    expect(finger[4][REC.r0]).toBeCloseTo(0, 5);
  });

  it('thins counts at the overview only as far as farCount allows', () => {
    const s = stage({ count: [100, 100], farCount: 0.25, scale: { count: 0 } });
    expect(stageCount(s, ctx({ detail: 0 }), makeRng(3))).toBe(25);
    expect(stageCount(s, ctx({ detail: 1 }), makeRng(3))).toBe(100);
    expect(stageCount(s, ctx({ detail: 0.5 }), makeRng(3))).toBeCloseTo(62.5, -1);
  });
});
