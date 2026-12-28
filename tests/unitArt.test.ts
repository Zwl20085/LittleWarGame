import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LOD_HYSTERESIS, newLodView, pickLod, ppmAt, setLodView } from '../src/render/units/lod';
import { assetsByUnit, ManifestError, MANIFEST_VERSION, parseAsset, parseIndex, unitArtEnabled } from '../src/render/units/manifest';
import { loadGameData } from '../src/data';
import { soldierJson, tankJson } from './fixtures/unitAssets';

describe('unit asset manifest', () => {
  it('parses the index and rejects other versions', () => {
    expect(parseIndex({ version: MANIFEST_VERSION, assets: ['medium_tank'] }).assets).toEqual(['medium_tank']);
    expect(() => parseIndex({ version: MANIFEST_VERSION + 1, assets: ['x'] })).toThrow(ManifestError);
    expect(() => parseIndex({ version: MANIFEST_VERSION, assets: [] })).toThrow(ManifestError);
    expect(() => parseIndex(null)).toThrow(ManifestError);
  });

  it('rejects asset ids that are not plain names (they become URLs)', () => {
    expect(() => parseIndex({ version: MANIFEST_VERSION, assets: [''] })).toThrow(ManifestError);
    for (const bad of ['../secret', 'a/b', 'https://x.y/a', 'a.json', ' x', 'a\\b']) {
      expect(() => parseIndex({ version: MANIFEST_VERSION, assets: [bad] }), bad).toThrow(/plain asset name/);
    }
    expect(parseIndex({ version: MANIFEST_VERSION, assets: ['medium_tank', 'rifle-man_2'] }).assets).toHaveLength(2);
  });

  it('parses a tank and a soldier asset', () => {
    const t = parseAsset(tankJson);
    expect(t.kind).toBe('tank');
    if (t.kind === 'tank') expect(t.normal).toBe('medium_tank_n.webp');
    const s = parseAsset(soldierJson);
    expect(s.kind).toBe('soldier');
    if (s.kind === 'soldier') {
      expect(s.clips.walk.stride).toBe(1.4);
      expect(s.bounds.max).toEqual([3, 2.5, 2]);
    }
  });

  it('requires integers for counts, rates and byte offsets', () => {
    const lod = (k: string, v: number) => ({ ...soldierJson, lods: [{ ...soldierJson.lods[0], [k]: v }, soldierJson.lods[1]] });
    expect(() => parseAsset(lod('vertices', 600.5))).toThrow(/vertices: expected an integer/);
    expect(() => parseAsset(lod('posOffset', 1.5))).toThrow(/posOffset: expected an integer/);
    expect(() => parseAsset(lod('nrmOffset', 7.25))).toThrow(/nrmOffset: expected an integer/);
    expect(() => parseAsset({ ...soldierJson, fps: 20.5 })).toThrow(/fps: expected an integer/);
    expect(() => parseAsset({ ...soldierJson, frames: 110.5 })).toThrow(/frames: expected an integer/);
  });

  it('names the bad field', () => {
    expect(() => parseAsset({ ...tankJson, lodPpm: [1, 2] })).toThrow(/lodPpm: must descend/);
    expect(() => parseAsset({ ...tankJson, lodPpm: [1] })).toThrow(/lodPpm: expected 2/);
    expect(() => parseAsset({ ...tankJson, rig: { ...tankJson.rig, trackDir: 0 } })).toThrow(/trackDir/);
    expect(() => parseAsset({ ...tankJson, glb: '../secret.glb' })).toThrow(/plain relative/);
    expect(() => parseAsset({ ...tankJson, glb: 'https://x.y/a.glb' })).toThrow(/plain relative/);
    expect(() => parseAsset({ ...soldierJson, frames: 50 })).toThrow(/outside the 50-row VAT/);
    expect(() => parseAsset({ ...soldierJson, bounds: { min: [0, 0, 0], max: [0, 1, 1] } })).toThrow(/bounds/);
    expect(() => parseAsset({ ...tankJson, kind: 'boat' })).toThrow(/unknown kind/);
  });

  it('maps unit types to the first asset claiming them; unclaimed types fall back', () => {
    const t = parseAsset(tankJson);
    const s = parseAsset(soldierJson);
    const m = assetsByUnit([t, s, { ...t, id: 'other' }]);
    expect(m.get('medium_tank')).toBe(t);
    expect(m.get('motor_inf')).toBe(s);
    expect(m.get('heavy_tank')).toBeUndefined();
    expect(assetsByUnit([]).size).toBe(0);
  });

  it('every unit type that takes the field has a shipped model (6.1: the anti-aircraft gun was drawn as a crew without a gun)', () => {
    const read = (f: string): unknown => JSON.parse(readFileSync(`public/assets/units/${f}.json`, 'utf8'));
    const m = assetsByUnit(parseIndex(read('manifest')).assets.map((id) => parseAsset(read(id))));
    for (const d of loadGameData().units.values()) if (d.id !== 'train' && d.role !== 'ship' && d.role !== 'rail') expect(m.has(d.id), d.id).toBe(true); // (trains: assets/trains; ships: render/ships/shipModels.ts; railway guns: render/railGunModels.ts)
  });

  it('honours ?units=old', () => {
    expect(unitArtEnabled('?quick&units=old')).toBe(false);
    expect(unitArtEnabled('?quick')).toBe(true);
    expect(unitArtEnabled('?units=new')).toBe(true);
  });
});

describe('unit level of detail', () => {
  it('scales ppm with distance under perspective, constant under ortho', () => {
    const v = setLodView(newLodView(), 0, 100, 0, 4, 100, true);
    expect(ppmAt(v, 0, 0, 0)).toBeCloseTo(4);
    expect(ppmAt(v, 0, -100, 0)).toBeCloseTo(2);
    const o = setLodView(newLodView(), 0, 100, 0, 4, 100, false);
    expect(ppmAt(o, 0, -900, 0)).toBe(4);
  });

  it('picks levels by descending thresholds', () => {
    const th = [4, 1.5];
    expect(pickLod(10, th)).toBe(0);
    expect(pickLod(2, th)).toBe(1);
    expect(pickLod(0.5, th)).toBe(2);
  });

  it('holds a level inside the hysteresis band', () => {
    const th = [4, 1.5];
    expect(pickLod(4 * (1 - LOD_HYSTERESIS / 2), th, 0)).toBe(0);
    expect(pickLod(4 * (1 - LOD_HYSTERESIS * 2), th, 0)).toBe(1);
    expect(pickLod(4 * (1 + LOD_HYSTERESIS / 2), th, 1)).toBe(1);
    expect(pickLod(4 * (1 + LOD_HYSTERESIS * 2), th, 1)).toBe(0);
    expect(pickLod(50, th, 2)).toBe(0);
  });
});

describe('tank motion', () => {
  it('runs both tracks together straight, oppositely when pivoting, and ignores re-sightings', async () => {
    const { newTankMotion, stepTankMotion } = await import('../src/render/units/tankArt');
    const m = newTankMotion();
    stepTankMotion(m, 0, 0, 0, 0, 2, 0.05);
    for (let i = 1; i <= 20; i++) stepTankMotion(m, i * 0.2, 0, 0, 0, 2, 0.05);
    expect(m.trackL).toBeCloseTo(2, 5);
    expect(m.trackR).toBeCloseTo(2, 5);
    const l = m.trackL;
    stepTankMotion(m, 4, 0, 0.1, 0, 2, 0.05);
    expect(m.trackL - l).toBeGreaterThan(0);
    expect(m.trackR - l).toBeLessThan(0);
    const before = m.trackL;
    stepTankMotion(m, 400, 0, 0.1, 0, 2, 0.05);
    expect(m.trackL).toBe(before);
  });

  it('pitches the nose up when accelerating and kicks on a shot', async () => {
    const { newTankMotion, stepTankMotion } = await import('../src/render/units/tankArt');
    const m = newTankMotion();
    stepTankMotion(m, 0, 0, 0, 0, 1, 0.05);
    let x = 0;
    for (let i = 0; i < 4; i++) { x += 0.05 * 3 * (i + 1); stepTankMotion(m, x, 0, 0, 0, 1, 0.05); }
    expect(m.pitch).toBeGreaterThan(0);
    const still = newTankMotion();
    stepTankMotion(still, 0, 0, 0, 0, 1, 0.05);
    stepTankMotion(still, 0, 0, 0, 1, 1, 0.05);
    expect(still.pitchV).toBeGreaterThan(0);
  });
});

describe('motorised column trucks (stage 4)', () => {
  it('gives each truck of a column its own motion id, never a unit id', async () => {
    const { UnitArt } = await import('../src/render/units/unitArt');
    const ids = new Set<number>();
    for (const id of [0, 1, 2, 7, 123456]) {
      for (const slot of [0, 1]) {
        const c = UnitArt.convoyId(id, slot);
        expect(c).toBeLessThan(0);
        ids.add(c);
      }
    }
    expect(ids.size).toBe(10);
  });

  it('maps the roster json files to their unit types', () => {
    const light = parseAsset({ ...tankJson, id: 'light_tank', units: ['light_tank'] });
    const truck = parseAsset({ ...tankJson, id: 'troop_truck', units: ['troop_truck'] });
    const by = assetsByUnit([light, truck]);
    expect(by.get('light_tank')).toBe(light);
    expect(by.get('troop_truck')).toBe(truck);
  });
});

describe('wreck burn variety (stage 4)', () => {
  it('is deterministic, in range, and differs between wrecks and types', async () => {
    const { idHash, wreckBurn } = await import('../src/render/units/tankArt');
    expect(wreckBurn(0.2, 10, 20)).toEqual(wreckBurn(0.2, 10, 20));
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const [rust, ang] = wreckBurn(0.3, i * 37.1, i * 11.7);
      expect(rust).toBeGreaterThanOrEqual(0.3);
      expect(rust).toBeLessThanOrEqual(1);
      expect(ang).toBeGreaterThanOrEqual(0);
      expect(ang).toBeLessThan(Math.PI * 2);
      seen.add(`${rust.toFixed(2)}:${ang.toFixed(2)}`);
    }
    expect(seen.size).toBeGreaterThan(40);
    const ids = ['light_tank', 'medium_tank', 'heavy_tank', 'supply_truck', 'troop_truck'].map(idHash);
    for (const h of ids) expect(h).toBeGreaterThanOrEqual(0);
    expect(new Set(ids.map((h) => h.toFixed(3))).size).toBe(5);
  });
});

describe('motorised column layout (split from unitViews)', () => {
  it('getting on: the trucks come up first, then the men climb in one after another; getting off: all down, the trucks back away', async () => {
    const { menOut, rideBackM, stepRide, RIDE_VIEW_S } = await import('../src/render/units/convoy');
    const v = { ride: 0 } as Parameters<typeof stepRide>[0];
    const seen: [number, number][] = [];
    for (let t = 0; t < RIDE_VIEW_S; t += 0.25) { seen.push([Math.round(rideBackM(v.ride)), menOut(v.ride, 8)]); stepRide(v, true, 0.25); }
    expect(seen[0][0]).toBeGreaterThan(20);
    expect(seen[0][1]).toBe(8);
    expect(seen.find(([back]) => back === 0)![1]).toBeGreaterThanOrEqual(7);
    expect(new Set(seen.map(([, n]) => n)).size).toBeGreaterThan(5);
    expect(v.ride).toBe(1);
    expect(menOut(v.ride, 8)).toBe(0);
    stepRide(v, false, 0.25);
    expect(rideBackM(v.ride)).toBeLessThan(1);
    stepRide(v, false, RIDE_VIEW_S);
    expect(v.ride).toBe(0);
  });
  it('forms the trailing truck one gap behind the lead and keeps it there through a turn', async () => {
    const { CONVOY_GAP, CONVOY_LEAD, restOnGround, stepConvoy } = await import('../src/render/units/convoy');
    const v = { x: 0, z: 0, heading: 0, mounted: false, convoy: null } as unknown as Parameters<typeof stepConvoy>[0];
    const lead = new Float32Array(2);
    stepConvoy(v, lead);
    expect(lead[0]).toBeCloseTo(CONVOY_LEAD);
    expect(v.convoy![0]).toBeCloseTo(CONVOY_LEAD - CONVOY_GAP);
    for (let i = 0; i < 40; i++) {
      v.heading += 0.03;
      v.x += Math.cos(v.heading) * 1.5;
      v.z += Math.sin(v.heading) * 1.5;
      stepConvoy(v, lead);
      expect(Math.hypot(lead[0] - v.convoy![0], lead[1] - v.convoy![1])).toBeLessThanOrEqual(CONVOY_GAP + 1e-3);
    }
    const r = restOnGround((x) => x * 0.1, 0, 0, 0, 2, 1, new Float32Array(3));
    expect(r[1]).toBeCloseTo(Math.atan(0.1));
    expect(r[2]).toBeCloseTo(0);
  });
});

describe('gun rig fields (stage 4)', () => {
  it('reads an optional trail hinge and recoil travel, defaulting for tanks', () => {
    const t = parseAsset(tankJson);
    if (t.kind !== 'tank') throw new Error('kind');
    expect(t.rig.trail).toBeNull();
    expect(t.rig.recoil).toBeCloseTo(0.45);
    const g = parseAsset({ ...tankJson, id: 'at_gun', rig: { ...tankJson.rig, trail: [-0.25, 0.2, 0.42], recoil: 0.4 } });
    if (g.kind !== 'tank') throw new Error('kind');
    expect(g.rig.trail).toEqual([-0.25, 0.2, 0.42]);
    expect(g.rig.recoil).toBeCloseTo(0.4);
  });

  it('rejects a malformed trail or a negative recoil', () => {
    expect(() => parseAsset({ ...tankJson, rig: { ...tankJson.rig, trail: [0, 1] } })).toThrow(/trail/);
    expect(() => parseAsset({ ...tankJson, rig: { ...tankJson.rig, trail: [0, 0.2, 2] } })).toThrow(/trail/);
    expect(() => parseAsset({ ...tankJson, rig: { ...tankJson.rig, recoil: -1 } })).toThrow(/recoil/);
  });
});

describe('stage 5 rig fields', () => {
  it('reads the upgrade flag and a muzzle override, defaulting to none', () => {
    const t = parseAsset(tankJson);
    if (t.kind !== 'tank') throw new Error('kind');
    expect(t.rig.upgrades).toBe(false);
    expect(t.rig.muzzle).toBeNull();
    const h = parseAsset({ ...tankJson, id: 'howitzer', rig: { ...tankJson.rig, upgrades: true, muzzle: [-0.15, 1.45, 0.75, 2.72] } });
    if (h.kind !== 'tank') throw new Error('kind');
    expect(h.rig.upgrades).toBe(true);
    expect(h.rig.muzzle).toEqual([-0.15, 1.45, 0.75, 2.72]);
    expect(() => parseAsset({ ...tankJson, rig: { ...tankJson.rig, muzzle: [0, 1, 2] } })).toThrow(/muzzle/);
    expect(() => parseAsset({ ...tankJson, rig: { ...tankJson.rig, upgrades: 'yes' } })).toThrow(/upgrades/);
  });
});

describe('camera change for parked vehicles (stage 5)', () => {
  it('ignores the rig easing creep and wakes on a real move or zoom', async () => {
    const { viewChanged, newLodView, setLodView } = await import('../src/render/units/lod');
    const a = setLodView(newLodView(), 0, 300, 0, 2, 400, true);
    expect(viewChanged(a, setLodView(newLodView(), 0.05, 300, 0.05, 2.0001, 400, true), 0.002)).toBe(false);
    expect(viewChanged(a, setLodView(newLodView(), 5, 300, 0, 2, 400, true), 0.002)).toBe(true);
    expect(viewChanged(a, setLodView(newLodView(), 0, 300, 0, 2.1, 400, true), 0.002)).toBe(true);
    expect(viewChanged(a, setLodView(newLodView(), 0, 300, 0, 2, 400, false), 0.002)).toBe(true);
  });
});
