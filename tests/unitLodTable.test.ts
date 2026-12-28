import { describe, expect, it } from 'vitest';
import { pickLod } from '../src/render/units/lod';
import {
  boostAt, BOOST_CHOICES, boostFromSearch, HARDWARE_BOOST, rampPhase, soldierShadowsNext, SOLDIER_SHADOW, counterAlpha, counterBand, COUNTER_FADE, lodPpmFor, MID_ZOOM, SOLDIER_BOOST, UNIT_LOD_PPM, withLodPpm,
} from '../src/render/units/lodTable';

describe('mid zoom definition', () => {
  it('a 600-900 m sector across 2560x1440 gives the stated ppm range', () => {
    // Visible ground width at the target = 2 * (160 / zoom) * aspect; ppm = H * zoom / 320.
    const ppmFor = (widthM: number): number => 2560 / widthM;
    expect(ppmFor(900)).toBeCloseTo(MID_ZOOM.ppmLo, 1);
    expect(ppmFor(600)).toBeCloseTo(MID_ZOOM.ppmHi, 1);
    expect(MID_ZOOM.ppm).toBeGreaterThan(MID_ZOOM.ppmLo);
    expect(MID_ZOOM.ppm).toBeLessThan(MID_ZOOM.ppmHi);
  });
});

describe('level thresholds', () => {
  it('every override descends and has one fewer entry than the shipped levels (soldiers 4, hardware 3)', () => {
    for (const [id, t] of Object.entries(UNIT_LOD_PPM)) {
      expect(t.length, id).toBe(id === 'rifleman' ? 3 : 2);
      for (let i = 1; i < t.length; i++) expect(t[i - 1], id).toBeGreaterThan(t[i]);
      expect(t[t.length - 1], id).toBeGreaterThan(0);
    }
  });

  it('at the mid zoom range every kind draws level 1 or finer, never the coarsest', () => {
    // The mid screen spans about 0.6x .. 1.4x the centre ppm in perspective; soldiers' far rows
    // (under ~11 px tall) may take level 2.
    for (const [id, t] of Object.entries(UNIT_LOD_PPM)) {
      for (const ppm of [MID_ZOOM.ppmLo * 0.8, MID_ZOOM.ppm, MID_ZOOM.ppmHi * 1.4]) expect(pickLod(ppm, t), `${id} @ ${ppm}`).toBeLessThan(2);
    }
  });

  it('crew-served guns show their finest level at the mid zoom centre', () => {
    for (const id of ['mg', 'mortar', 'at_gun', 'howitzer']) expect(pickLod(MID_ZOOM.ppm, UNIT_LOD_PPM[id]), id).toBe(0);
  });

  it('falls back to the shipped thresholds for an unknown asset or a malformed override', () => {
    expect(lodPpmFor('nope', [9, 3])).toEqual([9, 3]);
    expect(lodPpmFor('rifleman', [9, 3])).toEqual([9, 3]);
    expect(lodPpmFor('rifleman', [9, 3, 1.5])).toEqual(UNIT_LOD_PPM.rifleman);
  });

  it('withLodPpm returns a copy and leaves the loaded asset alone', () => {
    const asset = { id: 'mg', lodPpm: [10, 3.5] as readonly number[], units: ['mg'] };
    const loaded = { asset, extra: 1 };
    const out = withLodPpm(loaded);
    expect(out).not.toBe(loaded);
    expect(out.asset.lodPpm).toEqual(UNIT_LOD_PPM.mg);
    expect(asset.lodPpm).toEqual([10, 3.5]);
    expect(out.extra).toBe(1);
  });
});

describe('soldier size boost', () => {
  const b = { factor: 1.6, fullBelowPpm: 4.5, noneAbovePpm: 9 };
  it('is the full factor at mid zoom and 1 close in', () => {
    expect(boostAt(MID_ZOOM.ppm, b)).toBeCloseTo(1.6, 6);
    expect(boostAt(b.fullBelowPpm, b)).toBeCloseTo(1.6, 6);
    expect(boostAt(b.noneAbovePpm, b)).toBeCloseTo(1, 6);
    expect(boostAt(30, b)).toBe(1);
  });
  it('falls monotonically through the ramp', () => {
    let last = Infinity;
    for (let p = 4; p <= 10; p += 0.25) {
      const v = boostAt(p, b);
      expect(v).toBeLessThanOrEqual(last + 1e-12);
      last = v;
    }
  });
  it('factor 1 is a no-op everywhere', () => {
    for (const p of [0.5, 3, 6, 20]) expect(boostAt(p, { ...b, factor: 1 })).toBe(1);
  });
  it('the default is the owner\'s choice, 1.6, one of the offered ones', () => {
    expect(SOLDIER_BOOST.factor).toBe(1.6);
    expect(BOOST_CHOICES).toContain(SOLDIER_BOOST.factor);
  });
  it('hardware takes a smaller boost on the same ramp, so men do not dwarf their tanks and guns', () => {
    expect(HARDWARE_BOOST.factor).toBeGreaterThan(1);
    expect(HARDWARE_BOOST.factor).toBeLessThan(SOLDIER_BOOST.factor);
    expect(HARDWARE_BOOST.fullBelowPpm).toBe(SOLDIER_BOOST.fullBelowPpm);
    expect(HARDWARE_BOOST.noneAbovePpm).toBe(SOLDIER_BOOST.noneAbovePpm);
    expect(boostAt(MID_ZOOM.ppm, HARDWARE_BOOST)).toBeCloseTo(HARDWARE_BOOST.factor, 9);
    expect(boostAt(MID_ZOOM.ppm, HARDWARE_BOOST, 1)).toBe(1);
  });
  it('a query factor is taken within 1..2 only', () => {
    expect(boostFromSearch('?quick&unitboost=1.3', 'unitboost', 1.6)).toBe(1.3);
    expect(boostFromSearch('?hwboost=1', 'hwboost', 1.25)).toBe(1);
    expect(boostFromSearch('?unitboost=7', 'unitboost', 1.6)).toBe(1.6);
    expect(boostFromSearch('?unitboost=abc', 'unitboost', 1.6)).toBe(1.6);
    expect(boostFromSearch('', 'unitboost', 1.6)).toBe(1.6);
  });
});

describe('counters fade in further out', () => {
  it('are fully on below the far fade edge and off above the near one', () => {
    expect(counterAlpha(COUNTER_FADE.fullBelowPpm * 0.9, false)).toBe(1);
    expect(counterAlpha(COUNTER_FADE.noneAbovePpm * 1.1, false)).toBe(0);
    const mid = counterAlpha(Math.sqrt(COUNTER_FADE.fullBelowPpm * COUNTER_FADE.noneAbovePpm), false);
    expect(mid).toBeGreaterThan(0.3);
    expect(mid).toBeLessThan(0.7);
  });
  it('do not cover the models at the mid zoom by default', () => {
    // Counters fade by the centre ppm (one value per frame).
    expect(counterAlpha(MID_ZOOM.ppmLo, false)).toBe(0);
    expect(counterBand(MID_ZOOM.ppm, false)).toBe('close');
  });
  it('with the mid setting on they stay through the mid zoom', () => {
    expect(counterBand(MID_ZOOM.ppm, true)).toBe('medium');
    expect(counterAlpha(MID_ZOOM.ppm, true)).toBeGreaterThan(0);
    expect(counterBand(COUNTER_FADE.midOnMaxPpm * 1.1, true)).toBe('close');
  });
  it('the far band aggregates as before', () => {
    expect(counterBand(0.5, false)).toBe('far');
    expect(counterBand(0.5, true)).toBe('far');
  });
});

describe('shader boost uniforms', () => {
  it('SoldierArt.setBoost feeds uniforms whose shader formula equals boostAt at the instance ppm', async () => {
    const { SoldierArt } = await import('../src/render/units/soldierArt');
    const { newVatClock } = await import('../src/render/units/vatMaterial');
    const { newLodView, setLodView, ppmAt } = await import('../src/render/units/lod');
    const fake = { clock: newVatClock(3, 0.5) };
    const view = setLodView(newLodView(), 100, 400, 50, MID_ZOOM.ppm, 600, true);
    SoldierArt.prototype.setBoost.call(fake as never, view, 1.6);
    const b = fake.clock.uBoost.value;
    const e = fake.clock.uLodEye.value;
    // The GLSL unitBoost(), line for line.
    const shader = (x: number, y: number, z: number): number => {
      if (b.y === 0) return 1;
      const ppm = e.w > 0.5 ? b.x / Math.max(1e-3, Math.hypot(e.x - x, e.y - y, e.z - z)) : b.x;
      const t = Math.min(1, Math.max(0, (Math.log(Math.max(ppm, 1e-6)) - b.z) / (b.w - b.z)));
      return 1 + b.y * (1 - t * t * (3 - 2 * t));
    };
    const ramp = { ...SOLDIER_BOOST, factor: 1.6 };
    for (const d of [50, 150, 300, 600, 1200]) {
      expect(shader(100 + d, 0, 50), `d ${d}`).toBeCloseTo(boostAt(ppmAt(view, 100 + d, 0, 50), ramp), 9);
    }
    SoldierArt.prototype.setBoost.call(fake as never, view, 1);
    expect(fake.clock.uBoost.value.y).toBe(0);
  });
});

describe('ramp phase, soldier shadow switch (5.1 Lead decisions)', () => {
  it('the ramp phase only moves inside the ramp (kept units stay skipped outside it)', () => {
    expect(rampPhase(1)).toBe(0);
    expect(rampPhase(SOLDIER_BOOST.fullBelowPpm)).toBe(0);
    expect(rampPhase(SOLDIER_BOOST.noneAbovePpm)).toBeCloseTo(1, 12);
    expect(rampPhase(30)).toBe(1);
    expect(rampPhase(6)).toBeGreaterThan(0);
    expect(rampPhase(6)).toBeLessThan(1);
  });
  it('soldier shadows switch on above onPpm and off only below offPpm', () => {
    expect(soldierShadowsNext(false, SOLDIER_SHADOW.onPpm - 0.01, true, false)).toBe(false);
    expect(soldierShadowsNext(false, SOLDIER_SHADOW.onPpm + 0.01, true, false)).toBe(true);
    expect(soldierShadowsNext(true, (SOLDIER_SHADOW.onPpm + SOLDIER_SHADOW.offPpm) / 2, true, false)).toBe(true);
    expect(soldierShadowsNext(true, SOLDIER_SHADOW.offPpm - 0.01, true, false)).toBe(false);
    // Without the post pipeline the 5.0 edges hold (3.5, 4.2 in a crowd).
    expect(soldierShadowsNext(false, 3.6, false, false)).toBe(true);
    expect(soldierShadowsNext(false, 3.6, false, true)).toBe(false);
  });
});

describe('riderScale (5.1 renderfix: Tank Desant riders sit on the boosted hull)', () => {
  it('brings riders to the hull factor at the mid zoom and is 1 close in', async () => {
    const { riderScale, boostAt, SOLDIER_BOOST, HARDWARE_BOOST, MID_ZOOM } = await import('../src/render/units/lodTable');
    const ppm = MID_ZOOM.ppm;
    const shown = riderScale(boostAt(ppm, HARDWARE_BOOST), boostAt(ppm, SOLDIER_BOOST)) * boostAt(ppm, SOLDIER_BOOST);
    expect(shown).toBeCloseTo(HARDWARE_BOOST.factor, 6);
    expect(riderScale(boostAt(20, HARDWARE_BOOST), boostAt(20, SOLDIER_BOOST))).toBe(1);
  });
});
