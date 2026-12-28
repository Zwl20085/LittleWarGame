import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { AirHeight, CLEAR_M } from '../src/render/airHeight';
import { CameraRig } from '../src/render/camera';
import { FxRouter } from '../src/render/fx/fxRouter';
import { REC } from '../src/render/fx/layout';
import { planExplosion } from '../src/render/fx/ordnance';
import { AIR, PLANE_KINDS } from '../src/sim/airTable';

const GROUND = 20;
const land = (h: (x: number, z: number) => number = () => GROUND, sea = -Infinity, features: unknown[] = []): AirHeight =>
  new AirHeight({ heightAt: h, surfaceAt: (x: number, z: number) => Math.max(sea, h(x, z)), def: { features } } as never);
/** The camera at `zoom` over (1000, 1000), and where on the screen (-1..1, up) an aircraft right above that place is drawn. */
function over(zoom: number, elevation: number, altM: number, high: AirHeight | null): THREE.Vector3 {
  const rig = new CameraRig({ w: 3000, d: 3000 });
  rig.resize(1600, 900);
  rig.setHeightRange(0, 150);
  rig.lookAt(1000, 1000);
  rig.setZoom(zoom);
  rig.setElevation(elevation);
  for (let i = 0; i < 200; i++) rig.update(0.1, () => GROUND);
  high?.setView(rig.halfHeight, rig.elevationDeg, 1000, 1000);
  const y = GROUND + altM;
  return new THREE.Vector3(1000, high ? high.drawn(1000, y, 1000) : y, 1000).project(rig.camera);
}

describe('how high aircraft are drawn', () => {
  it('keeps every aircraft over the place looked at inside the picture, from the overview to the closest a battle is watched from', () => {
    expect(over(3, 45, AIR.rows.bomber.altM, null).y).toBeGreaterThan(1); // (its true height: above the upper edge)
    for (const kind of PLANE_KINDS) for (const zoom of [0.2, 0.5, 1, 1.5, 2, 3, 4, 6]) for (const el of [35, 45, 70]) {
      const p = over(zoom, el, AIR.rows[kind].altM, land());
      expect(p.y, `${kind} at zoom ${zoom}, pitch ${el}`).toBeLessThan(0.9);
      expect(Math.abs(p.z)).toBeLessThan(1);
    }
  });

  it('leaves the true height from afar and near the ground, and the higher one the higher one', () => {
    const h = land();
    h.setView(320, 45, 0, 0);
    for (const kind of PLANE_KINDS) expect(h.drawn(0, GROUND + AIR.rows[kind].altM, 0)).toBe(GROUND + AIR.rows[kind].altM);
    h.setView(40, 45, 0, 0);
    expect(h.drawn(0, GROUND + 2, 0)).toBe(GROUND + 2);
    let last = 0;
    for (let y = GROUND; y < 400; y += 5) { const d = h.drawn(0, y, 0); expect(d).toBeGreaterThanOrEqual(last); expect(d).toBeLessThanOrEqual(y); last = d; }
  });

  it('stays clear of a hill higher than the ground looked at, of the sea and of a wonder', () => {
    const hill = land((x) => (x > 500 ? 200 : GROUND));
    hill.setView(40, 45, 0, 0);
    expect(hill.drawn(600, 325, 0)).toBeGreaterThanOrEqual(200 + CLEAR_M);
    expect(hill.drawn(600, 202, 0)).toBe(202); // (what stands on it is drawn where it is)
    const sea = land(() => -16, 0);
    sea.setView(25, 45, 0, 0);
    expect(sea.drawn(0, 109, 0)).toBeGreaterThanOrEqual(CLEAR_M);
    const temple = land(undefined, undefined, [{ kind: 'wonder', pos: { x: 0, z: 0 }, radius: 150, wonder: { look: 'temple' } }]);
    temple.setView(40, 45, 0, 0);
    expect(temple.drawn(0, 170, 0)).toBeGreaterThan(GROUND + 112);
    expect(temple.drawn(900, 170, 0)).toBeLessThan(GROUND + 60);
  });
});

describe('what meets an aircraft is drawn where the aircraft is', () => {
  it('tracers end at it, the shells burst round it, and it blows up there; on the ground nothing moves', () => {
    const r = new FxRouter(() => GROUND, false);
    const h = land();
    h.setView(40, 45, 0, 0);
    r.skyY = (x, y, z) => h.drawn(x, y, z);
    const spawned: { recipe: string; y: number }[] = [];
    const ends: number[] = [];
    r.sys.emit = ((recipe: string) => { spawned.push({ recipe, y: r.sys.ctx.y }); return 1; }) as never;
    r.sys.spawn = ((_: string, __: string, rec: Float32Array) => { ends.push(rec[REC.py] + rec[REC.vy] * rec[REC.life]); return true; }) as never;
    const y = GROUND + 125;
    const drawn = h.drawn(0, y, 0);
    expect(drawn).toBeLessThan(GROUND + 60);
    r.handle({ t: 'tracer', from: { x: 30, y: GROUND + 2, z: 0 }, to: { x: 0, y, z: 0 }, hit: false, weapon: 'aa_flak' } as never, 1, 0);
    r.handle({ t: 'flak', pos: { x: 0, y, z: 0 } } as never, 1, 1);
    r.handle({ t: 'explosion', pos: { x: 0, y, z: 0 }, radius: 7, kind: 'he' } as never, 1, 2);
    expect(ends[0]).toBeCloseTo(drawn, 3);
    expect(spawned.find((s) => s.recipe === 'impact.flak')!.y).toBeCloseTo(drawn, 3);
    expect(spawned.find((s) => s.recipe === 'impact.air')!.y).toBeCloseTo(drawn, 3);
    r.handle({ t: 'tracer', from: { x: 30, y: GROUND + 2, z: 0 }, to: { x: 0, y: GROUND + 1, z: 0 }, hit: true, weapon: 'mg' } as never, 1, 3);
    expect(ends[1]).toBeCloseTo(GROUND + 1, 3);
  });

  it('an aircraft shot down is a burst in the air, not a house that falls', () => {
    const p = planExplosion(7, 'he', 'ground', 100);
    expect(p.recipe).toBe('impact.air');
    expect(p.scar).toBeNull();
    expect(planExplosion(7, 'he', 'ground', 9).recipe).toBe('collapse');
  });
});
