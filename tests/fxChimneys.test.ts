import { describe, expect, it } from 'vitest';
import {
  CHIMNEY_SMOKE, ChimneySmoke, chimneySmokes, chimneysOff, type ChimneySource, type ChimneyView, type WispSink,
} from '../src/render/fx/chimneySmoke';
import {
  CHIMNEY_LOOKS, CHIMNEY_LOOKS_V2, CHIMNEY_ZOOM, HOUSE_WISP, layerZoom, plumeAt, POT_KIND, PUFF_CORE, smokeShare, STACK_WISP,
} from '../src/render/fx/chimneyLooks';
import { STACK_RADIUS } from '../src/render/buildings/chimneys';
import { GpuPool, quadTemplate } from '../src/render/fx/gpuPool';
import { REC, REC_FLOATS } from '../src/render/fx/layout';
import { PAL } from '../src/render/fx/recipes/palette';
import { fadeAt, positionAt, sizeAt } from '../src/render/fx/motion';

/** A fake BuildingArt: fixed pots, a version the test bumps, and a count of reads. */
class FakeSource implements ChimneySource {
  chimneyVersion = 1;
  reads = 0;
  constructor(public pots: number[][]) {}
  chimneyTops(out: Float32Array): number {
    this.reads++;
    let n = 0;
    for (const p of this.pots) {
      if ((n + 1) * 4 > out.length) break;
      out.set(p, n * 4);
      n++;
    }
    return n;
  }
}

class Sink implements WispSink {
  readonly recs: Float32Array[] = [];
  clears = 0;
  spawn(rec: Float32Array): boolean {
    expect(rec.length).toBe(REC_FLOATS);
    this.recs.push(rec.slice());
    return true;
  }
  clear(): void {
    this.clears++;
  }
}

const grid = (n: number): number[][] => Array.from({ length: n }, (_, i) => [(i % 40) * 13.7 + 3.1, 20 + (i % 3), Math.floor(i / 40) * 17.3 + 5.9, 1]);
const view = (over: Partial<ChimneyView> = {}): ChimneyView => ({ now: 100, dt: 0, ppm: 6, tier: 0, smoke: 1, ...over });

describe('chimney smoke bookkeeping', () => {
  it('does nothing without buildings (null source, ?buildings=old)', () => {
    const sink = new Sink();
    const c = new ChimneySmoke(sink);
    c.update(null, view({ dt: 0.016 }));
    expect(c.count).toBe(0);
    expect(c.shown).toBe(false);
    expect(sink.recs.length).toBe(0);
  });

  it('smokes a stable subset of about half the chimneys, whatever the list order', () => {
    const pots = grid(300);
    const smoking = pots.filter((p) => chimneySmokes(p[0], p[2])).length;
    // Summer default: a third to a half.
    expect(smoking / pots.length).toBeGreaterThan(0.3);
    expect(smoking / pots.length).toBeLessThan(0.52);
    // Stable per chimney: the same answer every call, and tiny float noise in the position does not flip it.
    for (const p of pots) expect(chimneySmokes(p[0] + 0.01, p[2] - 0.01)).toBe(chimneySmokes(p[0], p[2]));
    const a = new ChimneySmoke(new Sink());
    const b = new ChimneySmoke(new Sink());
    a.update(new FakeSource(pots), view());
    b.update(new FakeSource([...pots].reverse()), view());
    expect(a.count).toBe(smoking);
    expect(b.count).toBe(smoking);
  });

  it('re-reads the chimney list only when chimneyVersion changes', () => {
    const src = new FakeSource(grid(50));
    const c = new ChimneySmoke(new Sink());
    for (let i = 0; i < 5; i++) c.update(src, view({ now: 100 + i * 0.016, dt: 0.016 }));
    expect(src.reads).toBe(1);
    src.chimneyVersion++;
    c.update(src, view({ now: 101, dt: 0.016 }));
    c.update(src, view({ now: 101.016, dt: 0.016 }));
    expect(src.reads).toBe(2);
  });

  it('caps the pots it reads', () => {
    const src = new FakeSource(grid(2000));
    const c = new ChimneySmoke(new Sink());
    c.update(src, view());
    expect(c.pots).toBe(CHIMNEY_SMOKE.maxPots);
    expect(c.count).toBeLessThanOrEqual(CHIMNEY_SMOKE.maxPots);
  });

  it('is off on the low tier and with smoke off, and never reads the list then', () => {
    for (const v of [view({ tier: 2 }), view({ smoke: 0 })]) {
      const src = new FakeSource(grid(50));
      const sink = new Sink();
      const c = new ChimneySmoke(sink);
      c.update(src, { ...v, dt: 0.5 });
      expect(c.shown).toBe(false);
      expect(sink.recs.length).toBe(0);
      expect(src.reads).toBe(0);
    }
  });

  it('is off at the overview zoom and on at mid and close zoom', () => {
    const src = new FakeSource(grid(50));
    const sink = new Sink();
    const c = new ChimneySmoke(sink);
    c.update(src, view({ ppm: CHIMNEY_ZOOM.ppmOff * 0.9 }));
    expect(c.shown).toBe(false);
    expect(sink.recs.length).toBe(0);
    c.update(src, view({ ppm: CHIMNEY_ZOOM.ppmOn }));
    expect(c.shown).toBe(true);
    expect(sink.recs.length).toBeGreaterThan(0);
  });

  it('pre-warms new chimneys into a full plume, then emits on a steady per-chimney schedule', () => {
    const src = new FakeSource(grid(60));
    const sink = new Sink();
    const c = new ChimneySmoke(sink);
    c.update(src, view({ now: 50 }));
    const warm = sink.recs.length;
    // Every smoking chimney shows a plume at once (even while paused: dt 0).
    expect(warm).toBeGreaterThanOrEqual(c.count * 3);
    for (const r of sink.recs) {
      expect(r[REC.t0]).toBeLessThanOrEqual(50);
      expect(r[REC.t0] + r[REC.life]).toBeGreaterThan(50);
    }
    // Paused: nothing more.
    c.update(src, view({ now: 50 }));
    expect(sink.recs.length).toBe(warm);
    // Ten seconds of frames: roughly ten seconds' worth of wisps.
    for (let t = 50.016; t <= 60; t += 0.016) c.update(src, view({ now: t, dt: 0.016 }));
    const ran = sink.recs.length - warm;
    const [pLo, pHi] = HOUSE_WISP.period;
    expect(ran).toBeGreaterThan((c.count * 10) / (pHi * 1.3));
    expect(ran).toBeLessThan((c.count * 10) / (pLo * 0.6) + c.count);
    // Fresh wisps start at the pot and rise.
    const last = sink.recs[sink.recs.length - 1];
    expect(last[REC.vy]).toBeGreaterThan(0);
    expect(last[REC.grav]).toBeLessThan(0);
  });

  it('pre-warms only the chimneys that are new when the list changes', () => {
    const pots = grid(80);
    const src = new FakeSource(pots.slice(0, 40));
    const sink = new Sink();
    const c = new ChimneySmoke(sink);
    c.update(src, view({ now: 10 }));
    const first = sink.recs.length;
    const before = c.count;
    // Paused frames past the re-read throttle, then the list grows.
    for (let i = 0; i < CHIMNEY_SMOKE.rereadEvery; i++) c.update(src, view({ now: 10 }));
    expect(sink.recs.length).toBe(first);
    src.pots = pots;
    src.chimneyVersion++;
    c.update(src, view({ now: 10 }));
    const added = sink.recs.length - first;
    const perChimney = first / Math.max(1, before);
    expect(c.count).toBeGreaterThan(before);
    expect(added).toBeGreaterThan(0);
    expect(added).toBeLessThan(perChimney * (c.count - before) * 1.6);
  });

  it('clears its wisps when it goes off and pre-warms again when it comes back', () => {
    const src = new FakeSource(grid(40));
    const sink = new Sink();
    const c = new ChimneySmoke(sink);
    c.update(src, view());
    const warm = sink.recs.length;
    c.update(src, view({ tier: 2 }));
    expect(sink.clears).toBe(1);
    c.update(src, view({ tier: 2 }));
    expect(sink.clears).toBe(1);
    c.update(src, view());
    expect(sink.recs.length).toBe(warm * 2);
  });

  it('is thinner on the medium tier and with a light smoke setting', () => {
    const count = (v: ChimneyView): number => {
      const sink = new Sink();
      const c = new ChimneySmoke(sink);
      for (let t = 0; t <= 20; t += 0.05) c.update(new FakeSource(grid(60)), { ...v, now: t, dt: 0.05 });
      return sink.recs.length;
    };
    expect(count(view({ tier: 1 }))).toBeLessThan(count(view({ tier: 0 })));
    const alpha = (smoke: number): number => {
      const sink = new Sink();
      new ChimneySmoke(sink).update(new FakeSource(grid(20)), view({ smoke }));
      return sink.recs.reduce((a, r) => a + r[REC.alpha], 0) / sink.recs.length;
    };
    expect(alpha(0.5)).toBeLessThan(alpha(1));
  });

  it('re-reads at most once every rereadEvery frames while the version keeps changing', () => {
    const src = new FakeSource(grid(50));
    const c = new ChimneySmoke(new Sink());
    const every = CHIMNEY_SMOKE.rereadEvery;
    let t = 0;
    const frame = (): void => c.update(src, view({ now: (t += 0.016), dt: 0.016 }));
    frame();
    for (let i = 0; i < every * 10; i++) {
      src.chimneyVersion++;
      frame();
    }
    // The first read, then one per `every` frames.
    expect(src.reads).toBeLessThanOrEqual(1 + 10);
    expect(src.reads).toBeGreaterThanOrEqual(10);
    // When the changes stop, the last one is still picked up within `every` frames.
    const reads = src.reads;
    src.pots = grid(60);
    src.chimneyVersion++;
    for (let i = 0; i < every; i++) frame();
    expect(src.reads).toBe(reads + 1);
    expect(c.pots).toBe(60);
    // A different source is read at once.
    const other = new FakeSource(grid(10));
    c.update(other, view({ now: (t += 0.016), dt: 0.016 }));
    expect(other.reads).toBe(1);
  });

  it('fades a new chimney plume in while the war runs, identical to the paused pre-warm once faded in', () => {
    const wind = { x: 2.1, y: 0.15, z: 0.8 };
    const paused = new Sink();
    const running = new Sink();
    new ChimneySmoke(paused, wind).update(new FakeSource(grid(30)), view({ now: 50, dt: 0 }));
    new ChimneySmoke(running, wind).update(new FakeSource(grid(30)), view({ now: 50, dt: 0.016 }));
    expect(running.recs.length).toBe(paused.recs.length);
    expect(running.recs.length).toBeGreaterThan(20);
    const p = { x: 0, y: 0, z: 0 };
    let aged = 0;
    for (let i = 0; i < paused.recs.length; i++) {
      const b = paused.recs[i];
      const r = running.recs[i];
      const a0 = 50 - b[REC.t0];
      // Running: born now and faded in over the appear time; paused: backdated, shown at once.
      expect(r[REC.t0]).toBe(50);
      expect(r[REC.fadeIn]).toBeCloseTo(CHIMNEY_SMOKE.appearFade, 5);
      expect(fadeAt(0, r[REC.life], r[REC.fadeIn], r[REC.fadeOut])).toBe(0);
      if (a0 < HOUSE_WISP.fadeIn) continue;
      aged++;
      // The same particle continued: position, size, colour and opacity after the fade-in.
      const m = { drag: b[REC.drag], grav: b[REC.grav], wind: b[REC.wind] };
      const v0 = { x: b[REC.vx], y: b[REC.vy], z: b[REC.vz] };
      for (const t of [0, 2, 4]) {
        if (a0 + t >= b[REC.life]) continue;
        positionAt({ x: b[REC.px], y: b[REC.py], z: b[REC.pz] }, v0, m, wind, a0 + t, p);
        const q = positionAt({ x: r[REC.px], y: r[REC.py], z: r[REC.pz] }, { x: r[REC.vx], y: r[REC.vy], z: r[REC.vz] }, m, wind, t, { x: 0, y: 0, z: 0 });
        expect(q.x).toBeCloseTo(p.x, 3);
        expect(q.y).toBeCloseTo(p.y, 3);
        expect(q.z).toBeCloseTo(p.z, 3);
        expect(sizeAt(r[REC.size0], r[REC.size1], r[REC.grow], t / r[REC.life])).toBeCloseTo(sizeAt(b[REC.size0], b[REC.size1], b[REC.grow], (a0 + t) / b[REC.life]), 3);
        if (t >= CHIMNEY_SMOKE.appearFade) {
          expect(r[REC.alpha] * fadeAt(t, r[REC.life], r[REC.fadeIn], r[REC.fadeOut])).toBeCloseTo(b[REC.alpha] * fadeAt(a0 + t, b[REC.life], b[REC.fadeIn], b[REC.fadeOut]), 4);
        }
      }
    }
    expect(aged).toBeGreaterThan(10);
  });

  it('asks for only the wisp slots its chimneys need', () => {
    const c = new ChimneySmoke(new Sink());
    c.update(new FakeSource(grid(60)), view());
    const perChimney = HOUSE_WISP.life[1] / HOUSE_WISP.period[0];
    expect(c.needSlots).toBeGreaterThanOrEqual(c.count * perChimney);
    expect(c.needSlots).toBeLessThan(c.count * (perChimney + 3) + 64);
    c.update(null, view());
    expect(c.needSlots).toBe(0);
  });

  it('reserves the slots it needs before it spawns (pre-warm after a toggle is not squeezed)', () => {
    const log: string[] = [];
    let reserved = 0;
    const sink: WispSink = {
      spawn: () => { log.push('spawn'); return true; },
      clear: () => log.push('clear'),
      reserve: (n: number) => { log.push('reserve'); reserved = n; },
    };
    const c = new ChimneySmoke(sink);
    const src = new FakeSource(grid(60));
    c.update(src, view());
    expect(log.indexOf('reserve')).toBeLessThan(log.indexOf('spawn'));
    expect(reserved).toBe(c.needSlots);
    c.update(src, view({ tier: 2 }));
    log.length = 0;
    c.update(src, view());
    expect(log[0]).toBe('reserve');
    expect(reserved).toBe(c.needSlots);
    expect(reserved).toBeGreaterThanOrEqual(log.filter((e) => e === 'spawn').length);
    // Medium: fewer wisps per chimney, so fewer slots.
    c.update(src, view({ tier: 1 }));
    expect(reserved).toBeLessThan(c.count * (HOUSE_WISP.life[1] / HOUSE_WISP.period[0]));
  });

  it('a layer pool draws only up to its live high-water mark', () => {
    const pool = new GpuPool([{ name: 'w', cap: 100, policy: 'overwrite' }], quadTemplate());
    const rec = new Float32Array(REC_FLOATS);
    rec[REC.life] = 1;
    for (let i = 0; i < 60; i++) pool.spawn('w', rec, 0);
    pool.flush(0.5);
    expect(pool.geometry.instanceCount).toBe(60);
    pool.ring.setLimit(0.1);
    rec[REC.t0] = 2;
    rec[REC.life] = 100;
    for (let i = 0; i < 5; i++) pool.spawn('w', rec, 2);
    pool.flush(2);
    expect(pool.geometry.instanceCount).toBeLessThanOrEqual(10);
    expect(pool.geometry.instanceCount).toBeGreaterThanOrEqual(5);
    // A new spawn above the mark raises it again.
    pool.ring.setLimit(1);
    for (let i = 0; i < 30; i++) pool.spawn('w', rec, 2);
    pool.flush(2);
    expect(pool.geometry.instanceCount).toBeGreaterThan(10);
  });

  it('factory stacks always smoke, with a darker, larger, longer plume than house pots', () => {
    const stacks = grid(20).map((p) => [p[0], p[1] + 20, p[2], POT_KIND.stack]);
    const sink = new Sink();
    const c = new ChimneySmoke(sink);
    c.update(new FakeSource(stacks), view());
    expect(c.count).toBe(20);
    const house = new Sink();
    new ChimneySmoke(house).update(new FakeSource(grid(40)), view());
    const mean = (s: Sink, k: number): number => s.recs.reduce((a, r) => a + r[k], 0) / s.recs.length;
    expect(mean(sink, REC.size1)).toBeGreaterThan(mean(house, REC.size1) * 3);
    expect(mean(sink, REC.life)).toBeGreaterThan(mean(house, REC.life) * 1.5);
    expect(mean(sink, REC.r0)).toBeLessThan(mean(house, REC.r0) * 0.7);
    expect(mean(sink, REC.wind)).toBeGreaterThan(mean(house, REC.wind));
    // Slots per stack follow the stack's own schedule.
    expect(c.needSlots).toBeGreaterThanOrEqual(20 * (STACK_WISP.life[1] / STACK_WISP.period[0]));
  });

  it('house wisps lean downwind as emitted, gone within about 10 m of path, and age from warm grey to pale', () => {

    const wind = { x: 2.1, y: 0.15, z: 0.8 };
    const sink = new Sink();
    new ChimneySmoke(sink, wind).update(new FakeSource(grid(40)), view());
    const p = { x: 0, y: 0, z: 0 };
    let lean = 0;
    let rise = 0;
    for (const r of sink.recs) {
      const m = { drag: r[REC.drag], grav: r[REC.grav], wind: r[REC.wind] };
      positionAt({ x: 0, y: 0, z: 0 }, { x: r[REC.vx], y: r[REC.vy], z: r[REC.vz] }, m, wind, r[REC.life] * 0.85, p);
      lean += Math.hypot(p.x, p.z);
      rise += p.y;
      // Paler (and less red-shifted) at the end of life.
      expect(r[REC.r1] + r[REC.g1] + r[REC.b1]).toBeGreaterThan(r[REC.r0] + r[REC.g0] + r[REC.b0]);
      expect(r[REC.r0] / r[REC.b0]).toBeGreaterThan(r[REC.r1] / r[REC.b1]);
    }
    lean /= sink.recs.length;
    rise /= sink.recs.length;
    expect(lean).toBeGreaterThan(rise * 0.5);
    expect(Math.hypot(lean, rise)).toBeLessThan(11);
    expect(rise).toBeGreaterThan(2);

  });

  it('scales the layer with the zoom: gone at the overview, grown at mid zoom, as authored close up', () => {
    const z = { size: 0, alpha: 0 };
    expect(layerZoom(CHIMNEY_ZOOM.ppmOff, z).alpha).toBe(0);
    expect(layerZoom(0.7, z).alpha).toBe(0);
    expect(layerZoom(1.1, z).alpha).toBe(0);
    layerZoom(8, z);
    expect(z.size).toBe(1);
    expect(z.alpha).toBe(1);
    layerZoom(2, z);
    expect(z.size).toBeGreaterThan(1.3);
    expect(z.alpha).toBeGreaterThan(0.9);
    expect(layerZoom(0.01, z).size).toBeLessThanOrEqual(CHIMNEY_ZOOM.maxSize);
    // A house plume at 2 px/m: rise plus half the grown end size, at least 12 px tall.
    const rise = 6;
    const px = (rise + (HOUSE_WISP.size1[0] * layerZoom(2, z).size) / 2) * 2;
    expect(px).toBeGreaterThanOrEqual(12);
    // Emission is off at the overview zoom.
    const sink = new Sink();
    const c = new ChimneySmoke(sink);
    c.update(new FakeSource(grid(20)), view({ ppm: 1.1 }));
    expect(sink.recs.length).toBe(0);
  });

  it('the pool holds the 384-pot worst case plus stacks without recycling early', () => {
    const per = (w: typeof HOUSE_WISP): number => Math.ceil(w.life[1] / w.period[0]) + 1;
    const worst = Math.ceil(CHIMNEY_SMOKE.maxPots * smokeShare('winter')) * per(HOUSE_WISP) + 24 * per(STACK_WISP);
    expect(CHIMNEY_SMOKE.poolCap).toBeGreaterThanOrEqual(worst);
  });

  it('picks a stable third to a half of the houses in summer, more in winter, a superset of summer', () => {
    const pots = grid(400);
    const share = (s: 'summer' | 'winter' | 'autumn'): number => pots.filter((p) => chimneySmokes(p[0], p[2], smokeShare(s))).length / pots.length;
    expect(share('summer')).toBeGreaterThanOrEqual(0.3);
    expect(share('summer')).toBeLessThanOrEqual(0.5);
    expect(share('winter')).toBeGreaterThan(share('summer') + 0.1);
    expect(share('autumn')).toBeGreaterThanOrEqual(share('summer'));
    // Every house smoking in summer still smokes in winter (one fire, lit longer).
    for (const p of pots) if (chimneySmokes(p[0], p[2], smokeShare('summer'))) expect(chimneySmokes(p[0], p[2], smokeShare('winter'))).toBe(true);
    // The emitter follows its season.
    const count = (s: 'summer' | 'winter'): number => {
      const c = new ChimneySmoke(new Sink(), undefined, s);
      c.update(new FakeSource(pots.slice(0, 200)), view());
      return c.count;
    };
    expect(count('winter')).toBeGreaterThan(count('summer'));
  });

  it('a house plume leans downwind and is gone within about 6-10 m; a stack column is taller and shears further', () => {
    const wind = { x: 2.1, y: 0.15, z: 0.8 };
    const house = plumeAt(HOUSE_WISP, wind, HOUSE_WISP.life[1], { rise: 0, lean: 0, along: 0 });
    const length = Math.hypot(house.rise, house.lean);
    expect(length).toBeGreaterThanOrEqual(6);
    expect(length).toBeLessThanOrEqual(11);
    // Leans with the wind: the drift points along the wind's ground direction (cosine).
    expect(house.along).toBeGreaterThan(0.95);
    expect(house.lean).toBeGreaterThan(house.rise * 0.5);
    const stack = plumeAt(STACK_WISP, wind, STACK_WISP.life[1], { rise: 0, lean: 0, along: 0 });
    expect(stack.rise).toBeGreaterThan(house.rise * 2);
    expect(stack.lean).toBeGreaterThan(house.lean * 2);
  });

  it('puffs overlap into a soft column (no separate balls) and roofs read through a house plume', () => {
    for (const look of [HOUSE_WISP, STACK_WISP]) {
      // Distance a puff travels before the next one leaves the pot, against the visible puff there
      // (the atlas puff fills about PUFF_CORE of its quad's width).
      const gap = look.speed[1] * look.period[1];
      expect(gap).toBeLessThan(look.size0[0] * PUFF_CORE * 0.5);
      // Young puffs play the open, soft middle of the flipbook, never its small dense first frames.
      expect(look.frames[0]).toBeGreaterThanOrEqual(0.3);
      expect(look.frames[1]).toBeLessThan(1);
    }
    // Overlapping puffs near the pot: the summed opacity of a house column's core stays see-through.
    const overlap = (HOUSE_WISP.size0[1] * PUFF_CORE) / (HOUSE_WISP.speed[0] * HOUSE_WISP.period[0]);
    // Continuous from the pot (round 4): faded in within the first metre, and the core of the column
    // there (an upper bound: dense puff cores, full overlap) stays see-through.
    expect(HOUSE_WISP.fadeIn).toBeLessThanOrEqual(1 / HOUSE_WISP.speed[0]);
    const base = 1 - (1 - HOUSE_WISP.alpha[1] * CHIMNEY_SMOKE.density[1]) ** Math.min(overlap, 8);
    // Upper bound (dense cores, full overlap); the rendered streak is fainter (round-4 stills).
    expect(base).toBeLessThan(0.8);
    expect(base).toBeGreaterThan(0.12);
    // The stack column is denser and darker than the house wisp.
    expect(STACK_WISP.alpha[0]).toBeGreaterThan(HOUSE_WISP.alpha[1]);
    const lum = (c: readonly number[]): number => c[0] + c[1] + c[2];
    expect(lum(STACK_WISP.color0[0])).toBeLessThan(lum(HOUSE_WISP.color0[0]) * 0.6);
  });

  it('plays each wisp through the flipbook range of its look over its life, continued after a pre-warm fade-in', () => {
    const wind = { x: 2.1, y: 0.15, z: 0.8 };
    const paused = new Sink();
    const running = new Sink();
    new ChimneySmoke(paused, wind).update(new FakeSource(grid(30)), view({ now: 50, dt: 0 }));
    new ChimneySmoke(running, wind).update(new FakeSource(grid(30)), view({ now: 50, dt: 0.016 }));
    const n = 32;
    for (let i = 0; i < paused.recs.length; i++) {
      const b = paused.recs[i];
      const r = running.recs[i];
      // Frame at age a: a * fps + phase * n (fps = aux); the range runs from frames[0] to frames[1].
      const start = (b[REC.frame] % 1) * n;
      expect(start / n).toBeCloseTo(HOUSE_WISP.frames[0], 1);
      expect((start + b[REC.aux] * b[REC.life]) / n).toBeCloseTo(HOUSE_WISP.frames[1], 2);
      // The pre-aged wisp shows the frame the backdated one shows at the same moment.
      const a0 = 50 - b[REC.t0];
      expect((r[REC.frame] % 1) * n).toBeCloseTo(start + a0 * b[REC.aux], 2);
      expect(r[REC.aux]).toBeCloseTo(b[REC.aux], 5);
    }
  });

  it('switches between the current and the stage-4 round-2 looks at runtime (same-session A/B)', () => {
    const sink = new Sink();
    const c = new ChimneySmoke(sink);
    c.update(new FakeSource(grid(30)), view());
    const now = c.needSlots;
    const meanSize1 = (from: number): number => sink.recs.slice(from).reduce((a, r) => a + r[REC.size1], 0) / (sink.recs.length - from);
    const cur = meanSize1(0);
    c.looks = CHIMNEY_LOOKS_V2;
    c.update(new FakeSource(grid(30)), view({ tier: 2 }));
    const mark = sink.recs.length;
    c.update(new FakeSource(grid(30)), view());
    expect(meanSize1(mark)).toBeGreaterThan(cur * 2);
    expect(c.needSlots).not.toBe(now);
    expect(CHIMNEY_LOOKS.house).toBe(HOUSE_WISP);
  });

  it('house smoke is a neutral grey no brighter than plaster; the stack is dark at the stack and pales downwind', () => {
    const lum = (c: readonly number[]): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    for (const c of HOUSE_WISP.color0) {
      expect(lum(c)).toBeLessThan(lum(PAL.plaster) * 0.8);
      // Neutral: no channel more than 15 % off the mean.
      const m = (c[0] + c[1] + c[2]) / 3;
      for (const v of c) expect(Math.abs(v - m) / m).toBeLessThan(0.15);
    }
    expect(lum(HOUSE_WISP.color1)).toBeLessThanOrEqual(lum(PAL.plaster));
    for (const c of STACK_WISP.color0) expect(lum(STACK_WISP.color1)).toBeGreaterThan(lum(c) * 3);
    // Neutral grey downwind (no beige or tan).
    const e = STACK_WISP.color1;
    const m = (e[0] + e[1] + e[2]) / 3;
    for (const v of e) expect(Math.abs(v - m) / m).toBeLessThan(0.05);
  });

  it('the stack trail is a ribbon: far-end width within 3x the stack lip per 20 m of path', () => {
    const wind = { x: 2.1, y: 0.15, z: 0.8 };
    const end = plumeAt(STACK_WISP, wind, STACK_WISP.life[1], { rise: 0, lean: 0, along: 0 });
    const path = Math.hypot(end.rise, end.lean);
    const width = STACK_WISP.size1[1] * PUFF_CORE;
    expect(width).toBeLessThanOrEqual(3 * 2 * STACK_RADIUS * (path / 20));
    // Shears downwind more than it rises.
    expect(end.lean).toBeGreaterThan(end.rise * 1.5);
  });

  it('pre-warms the whole life of a plume: the oldest stack and house wisps are near the end of their lives', () => {
    const sink = new Sink();
    const pots = [...grid(10), ...grid(5).map((p) => [p[0] + 500, p[1] + 20, p[2], POT_KIND.stack])];
    new ChimneySmoke(sink).update(new FakeSource(pots), view({ now: 100 }));
    const oldest = (big: boolean): number => Math.max(...sink.recs.filter((r) => (r[REC.size1] > 10) === big).map((r) => (100 - r[REC.t0]) / r[REC.life]));
    expect(oldest(true)).toBeGreaterThan(0.9);
    expect(oldest(false)).toBeGreaterThan(0.9);
  });

  it('the stack plume stays denser than a house wisp for 25 m of its path, then fades out by its end', () => {
    const wind = { x: 2.1, y: 0.15, z: 0.8 };
    const life = STACK_WISP.life[0];
    // Age at which the plume's middle has travelled 25 m.
    let age = 0;
    const o = { rise: 0, lean: 0, along: 0 };
    while (age < life && Math.hypot(plumeAt(STACK_WISP, wind, age, o).rise, o.lean) < 25) age += 0.1;
    expect(age).toBeLessThan(life);
    const fade = (w: typeof STACK_WISP, a: number, l: number): number => fadeAt(a, l, w.fadeIn, w.fadeOut);
    const stack25 = STACK_WISP.alpha[0] * fade(STACK_WISP, age, life);
    const housePeak = Math.max(...[0.5, 1, 2, 3, 4].map((a) => HOUSE_WISP.alpha[1] * fade(HOUSE_WISP, a, HOUSE_WISP.life[1])));
    expect(stack25).toBeGreaterThan(housePeak);
    // Dense at the lip.
    expect(STACK_WISP.alpha[0]).toBeGreaterThanOrEqual(0.4);
    // Gone by the end of the life (about 45 m of path).
    expect(fade(STACK_WISP, life * 0.999, life)).toBeLessThan(0.15);
    const endPath = Math.hypot(plumeAt(STACK_WISP, wind, life, o).rise, o.lean);
    expect(endPath).toBeGreaterThan(38);
    // Slow growth early: a tenth into its life the puff has grown less than a tenth of the way.
    expect(sizeAt(0, 1, STACK_WISP.grow, 0.1)).toBeLessThan(0.1);
  });
  it('suppressed house pots (a burning town) do not smoke; stacks still do; invalidate re-reads at once', () => {
    const pots = [...grid(40), [900, 30, 900, POT_KIND.stack]];
    const src = new FakeSource(pots);
    const c = new ChimneySmoke(new Sink());
    c.update(src, view());
    const all = c.count;
    c.suppress = () => true;
    c.invalidate();
    c.update(src, view());
    expect(src.reads).toBe(2);
    expect(c.count).toBe(1);
    c.suppress = null;
    c.invalidate();
    c.update(src, view());
    expect(c.count).toBe(all);
  });

  it('reads ?chimneys=off', () => {
    expect(chimneysOff('?quick&chimneys=off')).toBe(true);
    expect(chimneysOff('?quick')).toBe(false);
    expect(chimneysOff('')).toBe(false);
  });
});
