import { describe, expect, it } from 'vitest';
import { AO, aoStrength, bandRamp, cocPx, DOF, dofStrength, maxCocFor, postFromSearch, POST_TIERS, sharpBand } from '../src/render/post/postSettings';
import { LIGHT_PRESETS, presetFromSearch } from '../src/render/lightPresets';
import { daylightAt, newDaylight } from '../src/render/timeOfDay';
import { LIGHT } from '../src/render/atmosphere';
import { pickLights, type FireSource } from '../src/render/fireLights';

/** 5.0 Phase 1 frame pipeline and light: the pure maths the shaders and the light pool use. */

describe('post switch and tiers', () => {
  it('is on unless ?post=off', () => {
    expect(postFromSearch('')).toBe(true);
    expect(postFromSearch('?quick&post=on')).toBe(true);
    expect(postFromSearch('?quick&post=off')).toBe(false);
  });

  it('keeps the low tier to tone mapping and grade, AO on high and (6.0, fewer taps) medium, 4096 shadows on high', () => {
    expect(POST_TIERS[0].shadowMap).toBe(4096);
    expect(POST_TIERS[0].ao && POST_TIERS[0].bloom && POST_TIERS[0].dof).toBe(true);
    expect(POST_TIERS[1].ao).toBe(true);
    expect(POST_TIERS[1].aoTaps).toBeLessThan(POST_TIERS[0].aoTaps);
    const low = POST_TIERS[2];
    expect(low.ao || low.bloom || low.dof || low.fireLights > 0).toBe(false);
    for (const t of POST_TIERS) expect(t.fireLights).toBeLessThanOrEqual(8);
  });
});

describe('zoom-band strengths', () => {
  it('ramps 0 → 1 smoothly and rejects non-finite input', () => {
    expect(bandRamp(1, 2, 4)).toBe(0);
    expect(bandRamp(3, 2, 4)).toBeCloseTo(0.5, 10);
    expect(bandRamp(9, 2, 4)).toBe(1);
    expect(bandRamp(Number.NaN, 2, 4)).toBe(0);
  });

  it('turns depth of field off at the overview and full on in the close band', () => {
    expect(dofStrength(0.29)).toBe(0); // golden shot 01
    expect(dofStrength(0.7)).toBe(0); // overview band
    expect(dofStrength(DOF.ppmOff)).toBe(0);
    expect(dofStrength(1.97)).toBeGreaterThan(0); // mid band: a trace
    expect(dofStrength(1.97)).toBeLessThan(0.15);
    expect(dofStrength(DOF.ppmFull)).toBe(1);
    expect(dofStrength(11.25)).toBe(1); // close-up shots
    let prev = 0;
    for (let ppm = 0; ppm <= 12; ppm += 0.05) {
      const s = dofStrength(ppm);
      expect(s).toBeGreaterThanOrEqual(prev);
      prev = s;
    }
  });

  it('turns ambient occlusion off at the overview, on through mid and close', () => {
    expect(aoStrength(0.7)).toBe(0);
    expect(aoStrength(AO.ppmOff)).toBe(0);
    expect(aoStrength(1.97)).toBe(1);
    expect(aoStrength(4.92)).toBe(1);
  });
});

describe('circle of confusion', () => {
  it('is zero at the focus distance and inside the sharp band', () => {
    expect(cocPx(200, 200, 1)).toBe(0);
    expect(cocPx(200 * (1 + DOF.minFocusBand * 0.9), 200, 1)).toBe(0);
    expect(cocPx(260, 200, 1, 0.25)).toBe(0);
  });

  it('grows with relative depth on both sides, scales with strength and is capped', () => {
    const near = cocPx(160, 200, 1);
    const far = cocPx(250, 200, 1);
    expect(near).toBeGreaterThan(0);
    expect(far).toBeGreaterThan(0);
    expect(cocPx(170, 200, 1)).toBeLessThan(near);
    expect(cocPx(250, 200, 0.5)).toBeCloseTo(far / 2, 10);
    expect(cocPx(20, 200, 1)).toBe(DOF.maxCocPx);
  });

  it('depends on relative, not absolute, depth (same look at every close zoom)', () => {
    expect(cocPx(250, 200, 1)).toBeCloseTo(cocPx(125, 100, 1), 10);
  });

  it('fits the sharp band to the depths at the edges of the sharp screen rows', () => {
    // Ground at 230 m (top row) and 180 m (bottom row) around a 200 m focus.
    const band = sharpBand(200, 230, 180);
    expect(band).toBeCloseTo(Math.max(1 - 200 / 230, 200 / 180 - 1), 10);
    expect(cocPx(230, 200, 1, band)).toBe(0);
    expect(cocPx(180, 200, 1, band)).toBe(0);
    expect(cocPx(300, 200, 1, band)).toBeGreaterThan(0);
    expect(sharpBand(200, Number.NaN, -5)).toBe(DOF.minFocusBand);
    expect(sharpBand(200, 201, 199)).toBe(DOF.minFocusBand);
  });

  it('caps the blur a third lower from zoom 3, unchanged up to zoom 2', () => {
    expect(maxCocFor(1)).toBe(DOF.maxCocPx);
    expect(maxCocFor(2)).toBe(DOF.maxCocPx);
    expect(maxCocFor(3)).toBeCloseTo(DOF.maxCocPxClose, 10);
    expect(maxCocFor(6)).toBeCloseTo(DOF.maxCocPxClose, 10);
    expect(DOF.maxCocPxClose / DOF.maxCocPx).toBeCloseTo(2 / 3, 1);
    expect(maxCocFor(2.5)).toBeLessThan(DOF.maxCocPx);
    expect(maxCocFor(2.5)).toBeGreaterThan(DOF.maxCocPxClose);
    expect(cocPx(20, 200, 1, DOF.minFocusBand, maxCocFor(4))).toBeCloseTo(DOF.maxCocPxClose, 10);
  });

  it('returns 0 for degenerate input', () => {
    expect(cocPx(0, 200, 1)).toBe(0);
    expect(cocPx(100, 0, 1)).toBe(0);
    expect(cocPx(100, 200, 0)).toBe(0);
    expect(cocPx(Number.NaN, 200, 1)).toBe(0);
  });
});

describe('light presets', () => {
  it('classic reproduces the 2.x constants at the fixed late-afternoon phase', () => {
    const d = daylightAt(0.78, newDaylight(), LIGHT_PRESETS.classic.stops);
    expect(d.sunDir.distanceTo(LIGHT.sunDir)).toBeLessThan(0.01);
    expect(d.sunIntensity).toBeCloseTo(LIGHT.sunIntensity, 10);
    expect(`#${d.sunColor.getHexString()}`).toBe(LIGHT.sunColor);
  });

  it('defaults to classic stops when no preset is given', () => {
    const a = daylightAt(0.3);
    const b = daylightAt(0.3, newDaylight(), LIGHT_PRESETS.classic.stops);
    expect(a.sunDir.equals(b.sunDir)).toBe(true);
    expect(a.sunIntensity).toBe(b.sunIntensity);
  });

  it('interpolates linearly between stops and hits each stop exactly', () => {
    const stops = LIGHT_PRESETS.lowSun.stops;
    for (const s of stops) {
      const d = daylightAt(s.at, newDaylight(), stops);
      expect(Math.asin(d.sunDir.y) * 180 / Math.PI).toBeCloseTo(s.el, 6);
      expect(d.sunIntensity).toBeCloseTo(s.sunI, 10);
    }
    const a = stops[1];
    const b = stops[2];
    const mid = daylightAt((a.at + b.at) / 2, newDaylight(), stops);
    expect(mid.sunIntensity).toBeCloseTo((a.sunI + b.sunI) / 2, 10);
    expect(mid.hemiIntensity).toBeCloseTo((a.hemiI + b.hemiI) / 2, 10);
  });

  it('keeps the low sun low all day (long shadows): 17-30 degrees', () => {
    for (let p = 0; p <= 1.0001; p += 0.01) {
      const d = daylightAt(p, newDaylight(), LIGHT_PRESETS.lowSun.stops);
      const el = Math.asin(d.sunDir.y) * 180 / Math.PI;
      expect(el).toBeGreaterThanOrEqual(17 - 1e-6);
      expect(el).toBeLessThanOrEqual(30 + 1e-6);
    }
  });

  it('picks the preset from the URL and the post switch', () => {
    expect(presetFromSearch('', true)).toBe('lowSun');
    expect(presetFromSearch('', false)).toBe('classic');
    expect(presetFromSearch('?light=classic', true)).toBe('classic');
    expect(presetFromSearch('?light=lowSun', false)).toBe('lowSun');
    expect(presetFromSearch('?light=bogus', false)).toBe('classic');
  });
});

describe('fire light allocation', () => {
  const src = (x: number, z: number, power: number): FireSource => ({ x, y: 0, z, power });
  const out = new Int32Array(8);

  it('picks the strongest sources within the radius, strongest first', () => {
    const s = [src(0, 0, 100), src(5, 0, 500), src(1000, 0, 9999), src(0, 5, 300), src(2, 2, 0)];
    const n = pickLights(s, s.length, 2, 0, 0, 100, out);
    expect(n).toBe(2);
    expect([out[0], out[1]]).toEqual([1, 3]);
  });

  it('never exceeds the pool size and skips dead or out-of-range sources', () => {
    const s = Array.from({ length: 40 }, (_, i) => src(i, 0, 10 + i));
    const n = pickLights(s, s.length, 4, 0, 0, 30, out);
    expect(n).toBe(4);
    for (let i = 0; i < n; i++) expect(s[out[i]].x).toBeLessThan(30);
    expect(pickLights(s, s.length, 0, 0, 0, 30, out)).toBe(0);
    expect(pickLights([src(0, 0, 0), src(1, 1, -5)], 2, 4, 0, 0, 30, out)).toBe(0);
    expect(pickLights(s, s.length, 4, 0, 0, 0, out)).toBe(0);
  });

  it('weights sources down toward the edge of the radius', () => {
    const s = [src(90, 0, 200), src(10, 0, 150)];
    expect(pickLights(s, 2, 1, 0, 0, 100, out)).toBe(1);
    expect(out[0]).toBe(1);
  });

  it('keeps the lower index on ties (stable, no light swapping between equal sources)', () => {
    const s = [src(3, 0, 100), src(0, 3, 100), src(-3, 0, 100)];
    expect(pickLights(s, 3, 2, 0, 0, 50, out)).toBe(2);
    expect([out[0], out[1]]).toEqual([0, 1]);
  });
});
