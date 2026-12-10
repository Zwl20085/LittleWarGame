import { describe, expect, it } from 'vitest';
import type { Building, Terrain } from '../src/sim/terrain';
import { DamageLedger } from '../src/render/buildings/damage';

const B: Building[] = [
  { x: 100, z: 100, w: 10, d: 8, h: 7, rot: 0, kind: 'house' },
  { x: 160, z: 100, w: 10, d: 8, h: 7, rot: 0, kind: 'house' },
];
const terrain = (): Terrain => ({ buildings: B, width: 512, depth: 512 } as unknown as Terrain);

describe('a fought-over building steps toward its damaged look (render only)', () => {
  it('turns damaged after enough small-arms fire, with no blast at all', () => {
    const l = new DamageLedger(terrain());
    let shots = 0;
    while (l.stateOf(0) === 0 && shots < 400) {
      l.shot({ x: 100 + (shots % 7) * 0.3, y: 1.5, z: 160 }, { x: 100 + (shots % 7) * 0.3, y: 1.2, z: 40 + (shots % 11) * 0.1 });
      shots++;
    }
    expect(l.stateOf(0)).toBe(1);
    expect(shots).toBeGreaterThan(15);
    expect(shots).toBeLessThan(200);
    expect(l.stateOf(1)).toBe(0);
    expect(l.drain()).toContain(0);
  });

  it('counts small blasts against a wall toward it too', () => {
    const l = new DamageLedger(terrain());
    for (let i = 0; i < 6; i++) l.note({ x: 94, z: 98 + i, radius: 1.5, kind: 'ap', y: 1 });
    expect(l.stateOf(0)).toBe(1);
  });
});

describe('deaths beside a wall mark it', () => {
  it('marks the wall next to a fallen soldier and burns it next to a dead vehicle', () => {
    const l = new DamageLedger(terrain());
    l.death({ x: 106.2, y: 0.5, z: 100 }, false);
    expect(l.hits.count(0)).toBe(1);
    l.death({ x: 130, y: 0.5, z: 100 }, false);
    expect(l.hits.count(0) + l.hits.count(1)).toBe(1);
    l.death({ x: 153, y: 0.5, z: 100 }, true);
    const d = l.hits.data;
    expect(l.hits.count(1)).toBe(1);
    expect(d[(8 + 1) * 4 + 3]).toBeGreaterThan(0);
  });
});

describe('debris on the ground beside hit walls', () => {
  it('reports a ground mark at the wall for a new blast mark, not for merged ones', () => {
    const l = new DamageLedger(terrain());
    const ground: number[][] = [];
    l.onGround = (x, z, r) => ground.push([x, z, r]);
    l.note({ x: 107, z: 100, radius: 4, kind: 'shell', y: 1 });
    expect(ground.length).toBe(1);
    expect(ground[0][0]).toBeCloseTo(105, 1);
    l.note({ x: 107.2, z: 100, radius: 4, kind: 'shell', y: 1 });
    expect(ground.length).toBe(1);
  });
});

describe('chimney tops for the smoke (level-0 and level-1 buildings)', () => {
  it('lists the pots of a building from its shell, in world space', async () => {
    const THREE = await import('three');
    const { kitDims, planBuilding, SHELL_KIT } = await import('../src/render/buildings/layout');
    const { buildingSeed } = await import('../src/render/buildings/look');
    const { shellChimneys } = await import('../src/render/buildings/chimneys');
    const { FACTORY_DIMS, LANDMARK_DIMS, TOWN_DIMS } = await import('./fixtures/buildingDims');
    const dims = kitDims(TOWN_DIMS, FACTORY_DIMS, LANDMARK_DIMS);
    const b: Building = { x: 812.4, z: 433.1, w: 9.6, d: 9.2, h: 7.5, rot: 0.37, kind: 'house' };
    const plan = planBuilding({ b, ground: 12, archetype: 'house', state: 0, seed: buildingSeed(b.x, b.z), roof: 'gable' }, dims, false);
    const m = new THREE.Matrix4().compose(plan.base, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), plan.yaw), new THREE.Vector3(1, 1, 1));
    const out = new Float32Array(16);
    const n = shellChimneys(m.elements, plan.shell.dim, plan.shell.chim, plan.shell.type[0], out, 0);
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) {
      expect(Math.hypot(out[i * 4] - b.x, out[i * 4 + 2] - b.z)).toBeLessThan(Math.hypot(b.w, b.d) / 2 + 0.5);
      expect(out[i * 4 + 1]).toBeGreaterThan(12 + b.h);
      expect(out[i * 4 + 3]).toBe(1);
    }
    expect(shellChimneys(m.elements, plan.shell.dim, plan.shell.chim, SHELL_KIT.ruinTown, out, 0)).toBe(0);
    expect(shellChimneys(m.elements, plan.shell.dim, plan.shell.chim, plan.shell.type[0], new Float32Array(4), 0)).toBeLessThanOrEqual(1);
  });

  it('marks factory stacks as kind 2 at their lip, house pots as kind 1', async () => {
    const THREE = await import('three');
    const { kitDims, planBuilding } = await import('../src/render/buildings/layout');
    const { buildingSeed } = await import('../src/render/buildings/look');
    const { shellChimneys, POT_HOUSE, POT_STACK } = await import('../src/render/buildings/chimneys');
    const { FACTORY_DIMS, LANDMARK_DIMS, TOWN_DIMS } = await import('./fixtures/buildingDims');
    const dims = kitDims(TOWN_DIMS, FACTORY_DIMS, LANDMARK_DIMS);
    const pots = (b: Building, archetype: 'factory' | 'house'): Float32Array => {
      const plan = planBuilding({ b, ground: 12, archetype, state: 0, seed: buildingSeed(b.x, b.z), roof: archetype === 'house' ? 'gable' : undefined }, dims, false);
      const m = new THREE.Matrix4().compose(plan.base, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), plan.yaw), new THREE.Vector3(1, 1, 1));
      const out = new Float32Array(16);
      const n = shellChimneys(m.elements, plan.shell.dim, plan.shell.chim, plan.shell.type[0], out, 0);
      return out.subarray(0, n * 4);
    };
    const fac = pots({ x: 400, z: 400, w: 19.2, d: 15, h: 11, rot: 0.2, kind: 'factory' }, 'factory');
    expect(fac.length).toBeGreaterThanOrEqual(4);
    expect(fac[3]).toBe(POT_STACK);
    // The lip of the stack stands well above the factory's own roof.
    expect(fac[1]).toBeGreaterThan(12 + 11 * 1.5);
    const house = pots({ x: 812.4, z: 433.1, w: 9.6, d: 9.2, h: 7.5, rot: 0.37, kind: 'house' }, 'house');
    expect(house.length).toBeGreaterThan(0);
    for (let i = 3; i < house.length; i += 4) expect(house[i]).toBe(POT_HOUSE);
  });

  it('changes its version only when the set of buildings listed changes', async () => {
    const { ChimneySet } = await import('../src/render/buildings/chimneys');
    const c = new ChimneySet();
    expect(c.update([3, 1, 2])).toBe(true);
    expect(c.update([1, 2, 3])).toBe(false);
    expect(c.update([2, 3, 1])).toBe(false);
    expect(c.update([1, 2])).toBe(true);
    expect(c.update([1, 2, 9])).toBe(true);
    expect(c.version).toBe(3);
  });
});

describe('fire fights next to a building mark it', () => {
  it('marks the wall a shooter fights from behind (return fire hits it)', () => {
    const l = new DamageLedger(terrain());
    for (let i = 0; i < 30; i++) l.cover({ x: 109 + (i % 3) * 0.7, y: 0.5, z: 97 + (i % 7) }, { x: 200, y: 0.5, z: 90 + i });
    expect(l.hits.count(0)).toBeGreaterThan(0);
    const d = l.hits.data;
    for (let j = 0; j < l.hits.count(0); j++) expect(d[(1 + j) * 4]).toBeCloseTo(105, 0);
    // Shooters out in the open mark nothing.
    l.cover({ x: 300, y: 0.5, z: 300 }, { x: 400, y: 0.5, z: 300 });
    expect(l.hits.count(1)).toBe(0);
  });

  it('wears a building fought around for a few minutes into its damaged look', () => {
    const l = new DamageLedger(terrain());
    let n = 0;
    while (l.stateOf(0) === 0 && n < 2000) {
      l.cover({ x: 107 + (n % 5) * 0.5, y: 0.5, z: 96 + (n % 9) }, { x: 220, y: 0.5, z: 80 + (n % 40) });
      n++;
    }
    expect(l.stateOf(0)).toBe(1);
    expect(n).toBeLessThan(400);
  });
});

describe('each tracer is a squad volley', () => {
  it('spreads a volley round its target and marks the wall facing the shooters', () => {
    const l = new DamageLedger(terrain());
    l.volley({ x: 140, y: 1.5, z: 100 }, { x: 107, y: 1.2, z: 100 }, 'rifle');
    expect(l.hits.count(0)).toBeGreaterThan(0);
    const d = l.hits.data;
    for (let j = 0; j < l.hits.count(0); j++) expect(d[(1 + j) * 4]).toBeCloseTo(105, 0);
    expect(l.hits.count(1)).toBe(0);
  });

  it('fires more rounds for machine guns than for rifles', async () => {
    const { roundsPerVolley } = await import('../src/render/buildings/damage');
    expect(roundsPerVolley('mg')).toBeGreaterThan(roundsPerVolley('rifle'));
    expect(roundsPerVolley('rifle')).toBeGreaterThan(roundsPerVolley('engineer_rifle') - 0.5);
    expect(roundsPerVolley('unknown_gun')).toBeGreaterThan(0);
  });

  it('steps a house to damaged after about a minute at the busiest rate, not after a few volleys', () => {
    const l = new DamageLedger(terrain());
    const fire = (n: number): void => {
      for (let i = 0; i < n; i++) l.volley({ x: 150 + (i % 7), y: 1.5, z: 90 + (i % 13) }, { x: 106 + (i % 3) * 0.5, y: 1.0, z: 97 + (i % 7) }, 'rifle');
    };
    fire(6);
    expect(l.stateOf(0)).toBe(0);
    fire(29);
    expect(l.stateOf(0)).toBe(1);
  });

  it('leaves houses away from the fight clean', () => {
    const l = new DamageLedger(terrain());
    for (let i = 0; i < 200; i++) l.volley({ x: 300, y: 1, z: 300 + i }, { x: 330, y: 1, z: 320 + (i % 9) }, 'mg');
    expect(l.hits.count(0) + l.hits.count(1)).toBe(0);
  });
});

describe('chimney list refresh', () => {
  it('is not rebuilt for a fade step, only when a building enters or leaves levels 0-1 or changes state', async () => {
    const { movesChimneyList } = await import('../src/render/buildings/chimneys');
    expect(movesChimneyList(0, 0, false)).toBe(false);
    expect(movesChimneyList(1, 0, false)).toBe(false);
    expect(movesChimneyList(1, 2, false)).toBe(true);
    expect(movesChimneyList(-1, 1, false)).toBe(true);
    expect(movesChimneyList(2, -1, false)).toBe(false);
    expect(movesChimneyList(0, 0, true)).toBe(true);
  });
});

describe('throttled side work after collapses', () => {
  it('runs at most N queued jobs a frame, in order', async () => {
    const { Throttle } = await import('../src/render/buildings/throttle');
    const done: number[] = [];
    const t = new Throttle<number>(3, (v) => done.push(v));
    for (let i = 0; i < 7; i++) t.push(i);
    t.run();
    expect(done).toEqual([0, 1, 2]);
    expect(t.pending).toBe(4);
    t.run(); t.run();
    expect(done).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(t.pending).toBe(0);
  });
});
