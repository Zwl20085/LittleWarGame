import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DECK_DROP, partMatrix } from '../src/render/water/bridgeArt';
import { EXPECTED_MODULES, parseBridgeAsset } from '../src/render/water/bridgeAssets';
import { planBridge } from '../src/render/water/bridgeLayout';

const at = (m: THREE.Matrix4, x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z).applyMatrix4(m);

describe('bridge module placement', () => {
  const plan = planBridge({ x: 100, z: 200, angle: Math.PI / 2, length: 36, deckY: 10 }, 'arch');

  it('runs module x along the bridge heading, deck on the road the units drive on', () => {
    const bay = plan.parts.find((p) => p.module === 'arch.bay')!;
    const m = partMatrix(plan, bay);
    const o = at(m, 0, 0, 0);
    expect(o.x).toBeCloseTo(100, 6);
    expect(o.z).toBeCloseTo(200 + bay.x, 6);
    expect(o.y).toBeCloseTo(10 - DECK_DROP.arch, 6);
    // +x of the module points along (cos a, sin a) = +z here, stretched by sx.
    const e = at(m, 1, 0, 0).sub(o);
    expect(e.z).toBeCloseTo(bay.sx, 6);
    expect(Math.abs(e.x)).toBeLessThan(1e-9);
  });

  it('turns the far abutment round so its land side faces outward', () => {
    const ends = plan.parts.filter((p) => p.module === 'arch.end');
    const near = at(partMatrix(plan, ends[0]), -1, 0, 0);
    const far = at(partMatrix(plan, ends[1]), -1, 0, 0);
    expect(near.z).toBeLessThan(200 + ends[0].x);
    expect(far.z).toBeGreaterThan(200 + ends[1].x);
  });
});

describe('bridge asset description', () => {
  const good = { version: 3, glb: 'bridges.glb', albedo: 'a.webp', normal: 'n.webp', mask: 'm.webp', modules: Object.fromEntries(Object.entries(EXPECTED_MODULES).map(([k, len]) => [k, { len, tris: 100 }])) };

  it('accepts a description that matches the layout', () => {
    expect(parseBridgeAsset(good).modules['arch.bay'].len).toBe(12);
  });

  it('rejects a missing module or a module length the layout does not expect', () => {
    const { ['truss.panel']: _gone, ...rest } = good.modules;
    expect(() => parseBridgeAsset({ ...good, modules: rest })).toThrow(/truss.panel/);
    expect(() => parseBridgeAsset({ ...good, modules: { ...good.modules, 'arch.bay': { len: 10, tris: 1 } } })).toThrow(/expects 12/);
    expect(() => parseBridgeAsset({ ...good, version: 1 })).toThrow(/version/);
  });
});

describe('shipped bridge assets', () => {
  it('public/assets/water/bridges.json matches the layout', () => {
    const raw: unknown = JSON.parse(readFileSync(new URL('../public/assets/water/bridges.json', import.meta.url), 'utf8'));
    const a = parseBridgeAsset(raw);
    for (const m of Object.values(a.modules)) expect(m.tris).toBeGreaterThan(0);
  });
});

describe('bridge placement scratch matrices', () => {
  it('gives the same matrix whatever output matrix is passed in', () => {
    const plan = planBridge({ x: 100, z: 200, angle: 0.7, length: 36, deckY: 10 }, 'truss');
    const p = plan.parts[2];
    const a = partMatrix(plan, p);
    const b = partMatrix(plan, p, new THREE.Matrix4().makeScale(3, 3, 3));
    expect(b.equals(a)).toBe(true);
  });
});

describe('fallen spans', () => {
  it('drops and tilts a destroyed truss below the deck', async () => {
    const { BRIDGE_STATE } = await import('../src/render/water/bridgeLayout');
    const plan = planBridge({ x: 0, z: 0, angle: 0, length: 40, deckY: 10 }, 'truss', BRIDGE_STATE.destroyed);
    const fallen = plan.parts.find((p) => (p.drop ?? 0) > 0 && (p.pitch ?? 0) !== 0)!;
    const m = partMatrix(plan, fallen);
    const c = new THREE.Vector3(0, 0, 0).applyMatrix4(m);
    expect(c.y).toBeLessThan(10 - DECK_DROP.truss - 3);
    const a = new THREE.Vector3(-3, 0, 0).applyMatrix4(m);
    const b = new THREE.Vector3(3, 0, 0).applyMatrix4(m);
    expect(Math.abs(a.y - b.y)).toBeGreaterThan(0.3);
  });

  it('puts the authored rail wreck in the gap in place, lowered clear of a timber span over it', async () => {
    const { BRIDGE_STATE } = await import('../src/render/water/bridgeLayout');
    const c = { x: 0, z: 0, angle: 0, length: 40, deckY: 10 };
    const intact = planBridge(c, 'rail');
    const spans = intact.parts.filter((p) => p.module === 'rail.span');
    const mid = spans[Math.floor(spans.length / 2)];
    const wreck = (repair: number, crossable = false) => planBridge(c, 'rail', BRIDGE_STATE.destroyed, crossable, false, repair).parts.filter((p) => p.module === 'rail.span_x');
    expect(wreck(0)).toEqual([{ ...mid, module: 'rail.span_x' }]);
    expect(wreck(0.5)[0].drop).toBeGreaterThan(1.5);
    expect(wreck(0, true)[0].drop).toBeGreaterThan(1.5);
  });

  it('leaves debris by bridge type and the engineers yard only while a repair is under way', async () => {
    const { BRIDGE_STATE } = await import('../src/render/water/bridgeLayout');
    const c = { x: 0, z: 0, angle: 0, length: 40, deckY: 10 };
    const debris = (t: 'arch' | 'truss' | 'timber' | 'rail') => [...new Set(planBridge(c, t, BRIDGE_STATE.destroyed).parts.map((p) => p.module).filter((m) => m.startsWith('debris.')))];
    expect(debris('arch')).toEqual(['debris.stone']);
    expect(debris('truss')).toEqual(['debris.slab']);
    expect(debris('timber')).toEqual(['debris.timber']);
    expect(debris('rail')).toEqual(['debris.steel']);
    const yard = (repair: number, crossable = false) => planBridge(c, 'arch', BRIDGE_STATE.destroyed, crossable, false, repair).parts.filter((p) => p.module === 'repair.yard');
    expect(yard(0)).toHaveLength(0);
    expect(yard(0.5, true)).toHaveLength(0);
    const y = yard(0.5);
    expect(y).toHaveLength(1);
    // Behind the near (-x) abutment, where the repair starts.
    expect(y[0].x).toBeLessThan(-c.length / 2);
  });
});

describe('rail bridge width', () => {
  it('stretches the rail modules across to the track bed they carry', async () => {
    const { RAIL_BED_WIDTH } = await import('../src/render/water/bridgeLayout');
    const plan = planBridge({ x: 0, z: 0, angle: 0, length: 40, deckY: 10, bedWidth: RAIL_BED_WIDTH * 1.75 }, 'rail');
    expect(plan.widthScale).toBeCloseTo(1.75, 9);
    const m = partMatrix(plan, plan.parts[0]);
    const a = new THREE.Vector3(0, 0, 1).applyMatrix4(m).sub(new THREE.Vector3(0, 0, 0).applyMatrix4(m));
    expect(a.length()).toBeCloseTo(1.75, 6);
    expect(planBridge({ x: 0, z: 0, angle: 0, length: 40, deckY: 10, bedWidth: 9 }, 'arch').widthScale).toBe(1);
  });
});

describe('debris foam', () => {
  it('puts foam along the far half of a collapsed rail span, not while it is lowered under a repair', async () => {
    const { BRIDGE_STATE } = await import('../src/render/water/bridgeLayout');
    const { BridgeArt } = await import('../src/render/water/bridgeArt');
    const c = { x: 100, z: 50, angle: 0, length: 40, deckY: 10 };
    const plan = planBridge(c, 'rail');
    const art = (repair: number) => new BridgeArt([plan], [{ state: 2, light: false, repair, crossable: false }], { onError: () => {} }, {} as never);
    const wreck = planBridge(c, 'rail', BRIDGE_STATE.destroyed).parts.find((p) => p.module === 'rail.span_x')!;
    const spots = art(0).debris();
    const along = spots.filter((s) => s.r === 4).map((s) => s.x - c.x);
    expect(along).toHaveLength(2);
    for (const x of along) expect(x).toBeGreaterThan(wreck.x);
    expect(art(0.5).debris().filter((s) => s.r === 4)).toHaveLength(0);
  });

  it('keeps the 8 debris spots nearest the camera', async () => {
    const { nearestSpots } = await import('../src/render/water/waterSurface');
    const spots = Array.from({ length: 12 }, (_, i) => ({ x: i * 100, z: 0, r: 5 }));
    expect(nearestSpots(spots, 1100, 0, 8).map((s) => s.x)).toEqual([1100, 1000, 900, 800, 700, 600, 500, 400]);
    expect(nearestSpots(spots.slice(0, 3), 0, 0, 8)).toHaveLength(3);
    // First use imports the water sheet (three.js, the ground's snow tints): slow on a loaded machine.
  }, 30000);
});
