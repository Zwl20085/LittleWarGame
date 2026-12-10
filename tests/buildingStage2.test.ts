import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Building, Terrain } from '../src/sim/terrain';
import { kitDims, planBuilding, type BuildingPlan, type KitDimsSet } from '../src/render/buildings/layout';
import { buildingSeed, roofTypeOf, type Archetype, type DamageState, type RoofType } from '../src/render/buildings/look';
import { buildingTier } from '../src/render/buildings/tiers';
import { blendOf, chooseLevels } from '../src/render/buildings/levels';
import { DamageLedger, ruinScorch } from '../src/render/buildings/damage';
import { FACTORY_DIMS, LANDMARK_DIMS, TOWN_DIMS } from './fixtures/buildingDims';

const DIMS: KitDimsSet = kitDims(TOWN_DIMS, FACTORY_DIMS, LANDMARK_DIMS);

const HOUSE: Building = { x: 812.4, z: 433.1, w: 9.6, d: 9.2, h: 7.5, rot: 0.37, kind: 'house' };
const BLOCK: Building = { x: 300, z: 300, w: 9.6, d: 9.2, h: 14.2, rot: -0.2, kind: 'block' };
const TOWER: Building = { x: 410, z: 220, w: 15.2, d: 15.3, h: 29.4, rot: -0.8, kind: 'tower' };
const CHURCH: Building = { x: 600, z: 610, w: 26, d: 13, h: 14, rot: -0.4, kind: 'church' };
const CHAPEL: Building = { x: 640, z: 910, w: 13, d: 7, h: 7.5, rot: 1.2, kind: 'church' };
const BARN: Building = { x: 120, z: 900, w: 14.6, d: 9.4, h: 7.4, rot: 0.9, kind: 'barn' };

function plan(b: Building, archetype: Archetype, state: DamageState = 0, roof?: RoofType): BuildingPlan {
  return planBuilding({ b, ground: 12, archetype, state, seed: buildingSeed(b.x, b.z), roof }, DIMS, true);
}

/** Module translations and scales in the building frame. */
function local(p: BuildingPlan, name: string): { pos: THREE.Vector3; scale: THREE.Vector3 }[] {
  const inv = new THREE.Matrix4().compose(p.base, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.yaw), new THREE.Vector3(1, 1, 1)).invert();
  const run = p.modules.get(name);
  if (!run) return [];
  return run.sets.map((_, i) => {
    const m = new THREE.Matrix4().fromArray(run.matrices, i * 16).premultiply(inv);
    const pos = new THREE.Vector3(); const q = new THREE.Quaternion(); const scale = new THREE.Vector3();
    m.decompose(pos, q, scale);
    return { pos, scale };
  });
}

const names = (p: BuildingPlan): string[] => [...p.modules.keys()];

describe('roof variety', () => {
  it('is deterministic and covers the kinds each archetype can have', () => {
    const seen = new Map<string, Set<RoofType>>();
    for (const a of ['house', 'block', 'tower', 'barn'] as const) {
      const s = new Set<RoofType>();
      for (let i = 0; i < 400; i++) {
        const b: Building = { ...HOUSE, x: 50 + i * 7.3, z: 90 + (i % 13) * 11.1, h: a === 'block' ? 14 : a === 'tower' ? 30 : 7.5 };
        const seed = buildingSeed(b.x, b.z);
        const r = roofTypeOf(seed, a, b);
        expect(roofTypeOf(seed, a, b)).toBe(r);
        s.add(r);
      }
      seen.set(a, s);
    }
    expect([...seen.get('house')!].sort()).toEqual(['gable', 'hip', 'mansard']);
    expect([...seen.get('block')!].sort()).toEqual(['flat', 'gable', 'hip', 'mansard']);
    expect(seen.get('tower')!.has('flat')).toBe(true);
    expect(seen.get('barn')!.has('flat')).toBe(false);
  });

  it('about 28 % of blocks keep a flat roof with a parapet, as in 4.x', () => {
    let flat = 0;
    const n = 2000;
    for (let i = 0; i < n; i++) if (roofTypeOf(buildingSeed(i * 3.1, i * 1.7), 'block', BLOCK) === 'flat') flat++;
    expect(flat / n).toBeGreaterThan(0.24);
    expect(flat / n).toBeLessThan(0.32);
  });

  it('low houses never get a mansard', () => {
    for (let i = 0; i < 500; i++) expect(roofTypeOf(buildingSeed(i, i * 2), 'house', { ...HOUSE, h: 5.2 })).not.toBe('mansard');
  });

  it('each roof type draws its own modules', () => {
    const hip = names(plan(HOUSE, 'house', 0, 'hip'));
    expect(hip).toContain('hip_end');
    expect(hip).not.toContain('roof_end');
    expect(names(plan(HOUSE, 'house', 0, 'mansard'))).toContain('mansard_seg');
    const flat = names(plan(BLOCK, 'block', 0, 'flat'));
    expect(flat).toEqual(expect.arrayContaining(['flat_roof', 'blk_parapet']));
    expect(flat).not.toContain('roof_seg');
    expect(names(plan(HOUSE, 'house', 0, 'gable'))).toContain('roof_end');
  });

  it('hip ends meet over a deep narrow house (pyramid) without crossing', () => {
    const narrow: Building = { ...HOUSE, w: 6.5, d: 8.5 };
    const ends = local(plan(narrow, 'house', 0, 'hip'), 'hip_end');
    expect(ends).toHaveLength(2);
    expect(names(plan(narrow, 'house', 0, 'hip'))).not.toContain('roof_seg');
    for (const e of ends) expect(Math.abs(e.pos.x)).toBeCloseTo(narrow.w / 2, 6);
  });
});

describe('landmarks on the new art', () => {
  const inside = (p: BuildingPlan, b: Building, pad = 0.6): void => {
    for (const n of names(p)) {
      if (n.startsWith('rubble')) continue;
      for (const m of local(p, n)) {
        expect(Math.abs(m.pos.x), n).toBeLessThanOrEqual(b.w / 2 + pad);
        expect(Math.abs(m.pos.z), n).toBeLessThanOrEqual(b.d / 2 + pad);
      }
    }
  };

  it('a church has a nave of bays, a west tower with belfry and spire, inside its footprint', () => {
    for (const c of [CHURCH, CHAPEL]) {
      const p = plan(c, 'church');
      expect(names(p)).toEqual(expect.arrayContaining(['church_bay', 'tower_base', 'tower_belfry', 'tower_spire', 'roof_seg']));
      inside(p, c);
      const spire = local(p, 'tower_spire')[0];
      expect(spire.pos.x).toBeLessThan(0);
    }
  });

  it('a tower is a tall block with windows on every face', () => {
    const p = plan(TOWER, 'tower');
    const uppers = local(p, 'blk_upper');
    const faces = new Set(uppers.map((m) => (Math.abs(Math.abs(m.pos.x) - TOWER.w / 2) < 1e-6 ? `x${Math.sign(m.pos.x)}` : `z${Math.sign(m.pos.z)}`)));
    expect(faces.size).toBe(4);
    expect(new Set(uppers.map((m) => m.pos.y.toFixed(2))).size).toBeGreaterThanOrEqual(6);
    inside(p, TOWER);
  });

  it('a barn is boarded bays with a big door, inside its footprint', () => {
    const p = plan(BARN, 'barn');
    expect(names(p)).toEqual(expect.arrayContaining(['barn_bay', 'barn_door']));
    inside(p, BARN);
  });

  it('every landmark has ruins and a damaged state', () => {
    for (const [b, a] of [[CHURCH, 'church'], [TOWER, 'tower'], [BARN, 'barn']] as const) {
      expect(names(plan(b, a, 2)).some((n) => n.startsWith('ruin_'))).toBe(true);
      expect(names(plan(b, a, 1)).some((n) => n.endsWith('_d') || n === 'roof_seg_d')).toBe(true);
    }
  });
});

describe('ruins look collapsed, not generated', () => {
  const walls = ['ruin_full', 'ruin_mid', 'ruin_low', 'ruin_corner'];

  it('mixes surviving sections and low stubs without a periodic pattern', () => {
    for (const [b, a] of [[HOUSE, 'house'], [BLOCK, 'block'], [{ ...BLOCK, x: 777, z: 123, w: 9.6, d: 11 }, 'block']] as const) {
      const p = plan(b, a, 2);
      const kinds = new Set(names(p).filter((n) => walls.includes(n)));
      expect(kinds.size, a).toBeGreaterThanOrEqual(2);
      const tops = walls.flatMap((n) => local(p, n).map((m) => m.scale.y * (n === 'ruin_low' ? 0.25 : n === 'ruin_mid' ? 0.55 : 1)));
      expect(new Set(tops.map((t) => t.toFixed(2))).size).toBeGreaterThan(tops.length / 2);
    }
  });

  it('keeps a tall corner, a floor remnant and rubble spilling past the footprint', () => {
    const p = plan(BLOCK, 'block', 2);
    expect(names(p)).toEqual(expect.arrayContaining(['ruin_corner', 'ruin_floor', 'rubble', 'rubble_spill']));
    const spill = local(p, 'rubble_spill');
    expect(spill.some((m) => Math.abs(m.pos.x) > BLOCK.w / 2 || Math.abs(m.pos.z) > BLOCK.d / 2)).toBe(true);
  });

  it('is deterministic', () => {
    expect([...plan(HOUSE, 'house', 2).modules.entries()]).toEqual([...plan({ ...HOUSE }, 'house', 2).modules.entries()]);
  });

  // Nominal module heights (ruin_modules.py): corner 7 m, full 6 m; rubble 3 m on a 10 m field.
  const standing = (p: BuildingPlan): number => Math.max(
    ...local(p, 'ruin_corner').map((m) => m.scale.y * 7), ...local(p, 'ruin_full').map((m) => m.scale.y * 6),
    ...local(p, 'tower_base').map((m) => m.scale.y * LANDMARK_DIMS.towerBase), 0);

  it('keeps standing mass in proportion to tall buildings (a core 2-4 storeys or more)', () => {
    for (const [b, a] of [[TOWER, 'tower'], [BLOCK, 'block'], [{ ...BLOCK, h: 18 }, 'block']] as const) {
      const p = plan(b, a, 2);
      expect(standing(p), `${a} ${b.h}`).toBeGreaterThanOrEqual(Math.min(16, b.h * 0.45));
    }
    expect(standing(plan(HOUSE, 'house', 2))).toBeLessThanOrEqual(HOUSE.h + 0.5);
  });

  it('piles rubble in proportion to the volume that fell', () => {
    const rub = (p: BuildingPlan): { pos: THREE.Vector3; scale: THREE.Vector3 } => local(p, 'rubble')[0];
    const tower = rub(plan(TOWER, 'tower', 2));
    const house = rub(plan(HOUSE, 'house', 2));
    expect(tower.scale.y * 3).toBeGreaterThan(house.scale.y * 3 + 1);
    expect(tower.scale.y * 3).toBeGreaterThanOrEqual(4);
    // The rubble field is authored for a 10 m footprint (its debris apron reaches 1.5 m past the
    // walls at that size): scaled to the footprint, never stretched past it.
    expect(house.scale.x * 10).toBeGreaterThan(HOUSE.w * 0.95);
    expect(house.scale.x * 10).toBeLessThan(HOUSE.w * 1.1);
    expect(house.scale.z * 10).toBeLessThan(HOUSE.d * 1.1);
  });

  it('leaves a church its tower stump and nave walls', () => {
    const p = plan(CHURCH, 'church', 2);
    expect(standing(p)).toBeGreaterThanOrEqual(CHURCH.h * 0.6);
    const nave = ['ruin_full', 'ruin_mid'].flatMap((n) => local(p, n));
    expect(nave.length).toBeGreaterThanOrEqual(4);
  });
});

describe('quality tiers', () => {
  it('lower tiers draw fewer modules and switch to shells sooner; low draws none', () => {
    const [hi, med, lo] = [buildingTier(0), buildingTier(1), buildingTier(2)];
    expect(hi.cap).toBeGreaterThan(med.cap);
    expect(lo.cap).toBe(0);
    expect(med.ppm[0]).toBeGreaterThan(hi.ppm[0]);
    expect(lo.ppm[1]).toBeGreaterThanOrEqual(med.ppm[1]);
  });

  it('the level choice honours the tier', () => {
    const out = new Int8Array(3);
    const n0 = chooseLevels(new Float32Array([40, 10, 3]), new Uint8Array([1, 1, 1]), new Int8Array([-1, -1, -1]), out, new Int32Array(3), buildingTier(2).ppm, buildingTier(2).cap);
    expect(n0).toBe(0);
    expect(out[0]).toBeGreaterThan(0);
  });
});

describe('level blending', () => {
  it('keeps the dither discard out of the material of buildings drawn whole', async () => {
    const { moduleMaterial, palettes } = await import('../src/render/buildings/materials');
    const t = new THREE.Texture();
    const maps = { albedo: t, normal: t, mask: t };
    const whole = moduleMaterial(maps, palettes(), false);
    const dithered = moduleMaterial(maps, palettes(), true);
    expect(whole.defines?.B_NO_DITHER).toBe(1);
    expect(dithered.defines?.B_NO_DITHER).toBeUndefined();
    expect(whole.customProgramCacheKey()).not.toBe(dithered.customProgramCacheKey());
  });

  it('cross-fades inside a band round each threshold and nowhere else', () => {
    expect(blendOf(12, 6)).toBe(1);
    expect(blendOf(3, 6)).toBe(0);
    expect(blendOf(6, 6)).toBeCloseTo(0.5, 6);
    const lo = blendOf(6 * 0.93, 6);
    const hi = blendOf(6 * 1.07, 6);
    expect(lo).toBeGreaterThan(0);
    expect(hi).toBeLessThan(1);
    expect(hi).toBeGreaterThan(lo);
  });
});

describe('damage remembers the hit side', () => {
  it('records the direction of the last blast on a building', () => {
    const B: Building[] = [{ x: 100, z: 100, w: 9, d: 8, h: 7, rot: 0, kind: 'house' }];
    const t = { buildings: B } as unknown as Terrain;
    const lookup = (_t: Terrain, x: number, z: number, pad: number): number => (Math.abs(x - 100) <= 4.5 + pad && Math.abs(z - 100) <= 4 + pad ? 0 : -1);
    const l = new DamageLedger(t, lookup);
    expect(Number.isNaN(l.hitAngle(0))).toBe(true);
    l.note({ x: 106, z: 100, radius: 8, kind: 'shell' });
    expect(l.hitAngle(0)).toBeCloseTo(Math.atan2(6, 0), 6);
    // A collapse blast sits on the centre: the side stays the last known one.
    l.note({ x: 100, z: 100, radius: Math.min(16, 6 + 4.5), kind: 'he' });
    expect(l.stateOf(0)).toBe(2);
    expect(l.hitAngle(0)).toBeCloseTo(Math.atan2(6, 0), 6);
  });
});

describe('a collapse scars the ground round the ruin', () => {
  it('burns a patch past the footprint, centred on the building', () => {
    const b: Building = { x: 300, z: 120, w: 12, d: 8, h: 9, rot: 0.3, kind: 'block' };
    const m = ruinScorch(b, 77);
    expect(m.x).toBe(300);
    expect(m.z).toBe(120);
    expect(m.radius).toBeGreaterThan(Math.hypot(b.w, b.d) / 2);
    expect(m.radius).toBeLessThan(Math.hypot(b.w, b.d));
    expect(m.soot).toBeGreaterThan(0);
    expect(m.churn).toBeGreaterThan(0);
    expect(ruinScorch(b, 77)).toEqual(m);
  });
});
