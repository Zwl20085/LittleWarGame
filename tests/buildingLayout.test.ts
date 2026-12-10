import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Building } from '../src/sim/terrain';
import { BASE_DROP, kitDims, planBuilding, wallHeight, type BuildingPlan, type PlanInput } from '../src/render/buildings/layout';
import { FACTORY_DIMS, LANDMARK_DIMS, TOWN_DIMS } from './fixtures/buildingDims';
import { buildingSeed, lookOf, shutterState, sideWindow, WALL_COLORS, type Archetype, type DamageState } from '../src/render/buildings/look';

const DIMS = kitDims(TOWN_DIMS, FACTORY_DIMS, LANDMARK_DIMS);
const T = DIMS.town;

const HOUSE: Building = { x: 812.4, z: 433.1, w: 8.6, d: 9.2, h: 6.5, rot: 0.37, kind: 'house' };
const BLOCK: Building = { x: 300, z: 300, w: 9.6, d: 9.2, h: 14.2, rot: -0.2, kind: 'block' };
const FACTORY: Building = { x: 500, z: 610, w: 19.2, d: 15.4, h: 10.9, rot: 1.1, kind: 'factory' };

function plan(b: Building, archetype: Archetype, state: DamageState = 0, modules = true): BuildingPlan {
  const inp: PlanInput = { b, ground: 12, archetype, state, seed: buildingSeed(b.x, b.z) };
  return planBuilding({ ...inp, roof: archetype === 'factory' ? undefined : 'gable' }, DIMS, modules);
}

/** Module translations in the building frame (inverse of the plan's base and yaw). */
function local(p: BuildingPlan, name: string): { pos: THREE.Vector3; scale: THREE.Vector3 }[] {
  const inv = new THREE.Matrix4().compose(p.base, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.yaw), new THREE.Vector3(1, 1, 1)).invert();
  const run = p.modules.get(name);
  if (!run) return [];
  const out = [];
  for (let i = 0; i < run.sets.length; i++) {
    const m = new THREE.Matrix4().fromArray(run.matrices, i * 16).premultiply(inv);
    const pos = new THREE.Vector3(); const q = new THREE.Quaternion(); const scale = new THREE.Vector3();
    m.decompose(pos, q, scale);
    out.push({ pos, scale });
  }
  return out;
}

describe('building variants', () => {
  it('the same building always gets the same plan', () => {
    const a = plan(HOUSE, 'house');
    const b = plan({ ...HOUSE }, 'house');
    expect(b.look).toEqual(a.look);
    expect(b.shell).toEqual(a.shell);
    expect([...b.modules.entries()]).toEqual([...a.modules.entries()]);
  });

  it('a town of buildings gets varied colours and shutters', () => {
    const walls = new Set<number>();
    const states = new Set<number>();
    for (let i = 0; i < 300; i++) {
      const seed = buildingSeed(100 + i * 13.7, 50 + (i % 17) * 21.3);
      const look = lookOf(seed, 'house');
      walls.add(look.wall);
      for (let bay = 0; bay < 3; bay++) states.add(shutterState(seed, look, 0, 1, bay));
    }
    expect(walls.size).toBe(WALL_COLORS.length);
    expect([...states].sort()).toEqual([0, 1, 2]);
  });

  it('side windows follow the rule the far shell shader repeats', () => {
    for (const seed of [0, 1, 7, 123456789]) {
      for (let row = 1; row < 4; row++) for (let bay = 0; bay < 4; bay++) {
        expect(sideWindow(seed, row, bay)).toBe((bay * 7 + row * 3 + (seed % 5)) % 5 < 2);
      }
    }
  });
});

describe('building layout fits the sim footprint', () => {
  it('front bays span the width and sit on the facade; the eaves stay at the 4.x height', () => {
    const p = plan(HOUSE, 'house');
    const front = [...local(p, 'bay_ground'), ...local(p, 'bay_door'), ...local(p, 'bay_ground_d')].filter((m) => Math.abs(m.pos.z - HOUSE.d / 2) < 1e-6);
    const width = front.reduce((s, m) => s + m.scale.x * T.bay, 0);
    expect(width).toBeCloseTo(HOUSE.w, 6);
    for (const m of front) expect(Math.abs(m.pos.x)).toBeLessThan(HOUSE.w / 2);
    const roof = local(p, 'roof_seg');
    expect(roof.length).toBeGreaterThan(0);
    for (const r of roof) expect(r.pos.y).toBeCloseTo(wallHeight(HOUSE), 6);
    // World eaves: base (ground - BASE_DROP) + wall height = the 4.x wall top (ground - 0.5 + h).
    expect(p.base.y + wallHeight(HOUSE)).toBeCloseTo(12 - 0.5 + HOUSE.h, 6);
    expect(p.base.y).toBeCloseTo(12 - BASE_DROP, 6);
  });

  it('every wall module stands on the footprint outline', () => {
    for (const [b, a] of [[HOUSE, 'house'], [BLOCK, 'block'], [FACTORY, 'factory']] as const) {
      const p = plan(b, a);
      for (const name of p.modules.keys()) {
        if (!/bay|side|blk_(ground|door|upper)|fac_(bay|door)/.test(name)) continue;
        for (const m of local(p, name)) {
          const onX = Math.abs(Math.abs(m.pos.x) - b.w / 2) < 1e-6;
          const onZ = Math.abs(Math.abs(m.pos.z) - b.d / 2) < 1e-6;
          expect(onX || onZ, `${name} at ${m.pos.x.toFixed(2)}, ${m.pos.z.toFixed(2)}`).toBe(true);
        }
      }
    }
  });

  it('the shell and the modules agree on the front door', () => {
    const p = plan(HOUSE, 'house');
    const door = local(p, 'bay_door').find((m) => Math.abs(m.pos.z - HOUSE.d / 2) < 1e-6)!;
    const bw = HOUSE.w / p.shell.bay[0];
    expect(Math.floor((door.pos.x + HOUSE.w / 2) / bw)).toBe(p.shell.row[3]);
  });

  it('the factory chimney stays where the 4.x smoke rises', () => {
    const p = plan(FACTORY, 'factory');
    const c = local(p, 'fac_chimney')[0];
    expect(c.pos.x).toBeCloseTo(FACTORY.w * 0.38, 6);
    expect(c.pos.z).toBeCloseTo(FACTORY.d * 0.3, 6);
  });

  it('the shell-only plan has no modules but the same shell', () => {
    const a = plan(BLOCK, 'block', 0, true);
    const b = plan(BLOCK, 'block', 0, false);
    expect(b.modules.size).toBe(0);
    expect(b.shell).toEqual(a.shell);
  });
});

describe('damage states', () => {
  const names = (p: BuildingPlan): string[] => [...p.modules.keys()];

  it('intact uses no damaged or ruin modules', () => {
    for (const [b, a] of [[HOUSE, 'house'], [BLOCK, 'block'], [FACTORY, 'factory']] as const) {
      expect(names(plan(b, a, 0)).filter((n) => n.endsWith('_d') || n.startsWith('ruin') || n === 'fac_ruin')).toEqual([]);
    }
  });

  it('damaged swaps some bays and roof parts for broken ones', () => {
    for (const [b, a] of [[HOUSE, 'house'], [BLOCK, 'block'], [FACTORY, 'factory']] as const) {
      const n = names(plan(b, a, 1));
      expect(n.some((x) => x.endsWith('_d')), a).toBe(true);
      expect(n.some((x) => x.startsWith('ruin'))).toBe(false);
    }
  });

  it('ruined leaves wall stubs and rubble (and the factory chimney)', () => {
    const h = names(plan(HOUSE, 'house', 2));
    expect(h).toEqual(expect.arrayContaining(['ruin_corner', 'rubble']));
    expect(h.filter((x) => x.startsWith('bay') || x.startsWith('roof'))).toEqual([]);
    const f = names(plan(FACTORY, 'factory', 2));
    expect(f).toEqual(expect.arrayContaining(['fac_ruin', 'rubble', 'fac_chimney']));
    expect(f).not.toContain('fac_saw');
  });
});
