import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Building } from '../src/sim/terrain';
import { kitDims, planBuilding, type BuildingPlan, type KitDimsSet } from '../src/render/buildings/layout';
import { DORMER_MAX_SEGMENTS, MANSARD_DORMER_SIDE, roofSegments } from '../src/render/buildings/layoutRoofs';
import type { Archetype, DamageState, RoofType } from '../src/render/buildings/look';
import { FACTORY_DIMS, LANDMARK_DIMS, TOWN_DIMS } from './fixtures/buildingDims';

const DIMS: KitDimsSet = kitDims(TOWN_DIMS, FACTORY_DIMS, LANDMARK_DIMS);

/** Module translations in the building frame, with each instance's variant set. */
function local(p: BuildingPlan, name: string): { pos: THREE.Vector3; set: number }[] {
  const inv = new THREE.Matrix4().compose(p.base, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.yaw), new THREE.Vector3(1, 1, 1)).invert();
  const run = p.modules.get(name);
  if (!run) return [];
  return run.sets.map((set, i) => {
    const pos = new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().fromArray(run.matrices, i * 16).premultiply(inv));
    return { pos, set };
  });
}

/** Bits the L0 modules show: bit 2i for the +z slope of roof segment i, 2i + 1 for the -z slope. */
function moduleBits(p: BuildingPlan, b: Building): Set<number> {
  const seg = roofSegments(b.w, b.d, p.roof, DIMS.town.bay);
  const iOf = (x: number): number => Math.floor((x + seg.span / 2) / (seg.span / seg.n));
  const bits = new Set<number>();
  for (const d of local(p, 'dormer')) bits.add(2 * iOf(d.pos.x) + (d.pos.z > 0 ? 0 : 1));
  for (const m of local(p, 'mansard_seg')) if (m.set === 0) bits.add(2 * iOf(m.pos.x) + (MANSARD_DORMER_SIDE > 0 ? 0 : 1));
  return bits;
}

function maskBits(p: BuildingPlan): Set<number> {
  const m = p.shell.type[2];
  const bits = new Set<number>();
  for (let k = 0; k < 24; k++) if (Math.floor(m / 2 ** k) % 2 === 1) bits.add(k);
  return bits;
}

describe('roof dormers: the shell mask (L1) and the modules (L0) agree', () => {
  const cases: [Archetype, RoofType][] = [['block', 'gable'], ['block', 'hip'], ['block', 'mansard'], ['house', 'mansard'], ['house', 'gable'], ['house', 'hip']];
  it('for a spread of seeds, roof types, sizes and states 0/1', () => {
    let withDormers = 0;
    for (const [archetype, roof] of cases) {
      for (let s = 0; s < 60; s++) {
        for (const state of [0, 1] as DamageState[]) {
          const b: Building = { x: 100 + s * 37.1, z: 200 + s * 11.3, w: 8 + (s % 7) * 2.3, d: 8.5 + (s % 3), h: archetype === 'block' ? 14 : 7.5, rot: s * 0.3, kind: archetype };
          const p = planBuilding({ b, ground: 10, archetype, state, seed: 1000 + s * 7919, roof }, DIMS, true);
          const mod = moduleBits(p, b);
          const mask = maskBits(p);
          expect([...mask].sort((x, y) => x - y)).toEqual([...mod].sort((x, y) => x - y));
          if (mask.size) withDormers++;
        }
      }
    }
    expect(withDormers).toBeGreaterThan(100);
  });

  it('flat roofs keep the parapet height in that slot; houses on pitched roofs carry no dormers', () => {
    const b: Building = { x: 10, z: 10, w: 12, d: 10, h: 14, rot: 0, kind: 'block' };
    const flat = planBuilding({ b, ground: 0, archetype: 'block', state: 0, seed: 5, roof: 'flat' }, DIMS, true);
    expect(flat.shell.type[2]).toBe(DIMS.town.parapet);
    const house = planBuilding({ b: { ...b, kind: 'house', h: 7 }, ground: 0, archetype: 'house', state: 0, seed: 5, roof: 'gable' }, DIMS, true);
    expect(house.shell.type[2]).toBe(0);
    expect(local(house, 'dormer').length).toBe(0);
  });

  it(`a roof longer than ${DORMER_MAX_SEGMENTS} segments: no dormers past the cap in either level (24 exact float bits)`, () => {
    const b: Building = { x: 50, z: 50, w: 60, d: 10, h: 14, rot: 0, kind: 'block' };
    const p = planBuilding({ b, ground: 0, archetype: 'block', state: 0, seed: 77, roof: 'gable' }, DIMS, true);
    const seg = roofSegments(b.w, b.d, 'gable', DIMS.town.bay);
    expect(seg.n).toBeGreaterThan(DORMER_MAX_SEGMENTS);
    const mod = moduleBits(p, b);
    const mask = maskBits(p);
    expect([...mask].sort((x, y) => x - y)).toEqual([...mod].sort((x, y) => x - y));
    for (const k of mod) expect(k).toBeLessThan(2 * DORMER_MAX_SEGMENTS);
    expect(p.shell.type[2]).toBeLessThan(2 ** 24);
    expect(Number.isInteger(p.shell.type[2])).toBe(true);
  });
});
