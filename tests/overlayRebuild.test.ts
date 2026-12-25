import { describe, expect, it } from 'vitest';
import { InkBuffer } from '../src/render/overlay/inkBuffer';
import { polyline, sampleSegment } from '../src/render/overlay/inkShapes';
import { RouteInk } from '../src/render/overlay/routeInk';
import { OpArrows } from '../src/render/opArrows';
import { OrderLines } from '../src/render/orderLines';
import * as THREE from 'three';

const flat = (): number => 0;
const ST = { ink: '#806040', rim: '#201810' };

/** A frozen battle: two factions, op routes and standing orders that do not change. */
function world(): unknown {
  const front = (id: number, op: string, route: { x: number; z: number }[], kind: string) => ({
    id, op, opPhase: 'assault', wing: 0, opRoute: route,
    order: { kind, a: { x: 900, z: 900 }, b: null, issuedAt: 12 }, line: null, front: { x: 400, z: 400 },
  });
  return {
    terrain: { def: { towns: [{ x: 500, z: 500, r: 80 }] } },
    hqPos: (id: number) => ({ x: id * 1000, z: 0 }),
    factions: [
      { id: 0, color: '#3D78A8', alive: true, mainFront: 0, zones: [], fronts: [front(0, 'frontal', [{ x: 0, z: 0 }, { x: 600, z: 300 }], 'attack'), front(1, 'siege', [{ x: 100, z: 0 }, { x: 200, z: 100 }, { x: 300, z: 0 }], 'defend')] },
      { id: 1, color: '#BA7D34', alive: true, mainFront: 0, zones: [], fronts: [front(0, 'flank', [{ x: 2000, z: 0 }, { x: 1500, z: 600 }], 'attack')] },
    ],
  };
}

describe('ink rebuilds (no per-frame geometry work)', () => {
  it('InkBuffer reuses its arrays: rebuilding the same strokes allocates nothing new', () => {
    const b = new InkBuffer(flat, 1);
    const mesh = new THREE.Mesh(new THREE.BufferGeometry());
    const pts = sampleSegment({ x: 0, z: 0 }, { x: 500, z: 0 }, 5);
    const draw = (): void => { b.reset(); polyline(b, pts, { half: 2 }, ST); b.commit(mesh); };
    draw();
    const allocs = b.allocations;
    const attr = mesh.geometry.getAttribute('position');
    for (let i = 0; i < 20; i++) draw();
    expect(b.allocations).toBe(allocs);
    expect(mesh.geometry.getAttribute('position')).toBe(attr);
    expect(b.commits).toBe(21);
    expect(mesh.geometry.drawRange.count).toBe((pts.length - 1) * 6);
  });
  it('InkBuffer grows by doubling and keeps what was written', () => {
    const b = new InkBuffer(flat, 1);
    const mesh = new THREE.Mesh(new THREE.BufferGeometry());
    const pts = sampleSegment({ x: 0, z: 0 }, { x: 5000, z: 0 }, 5);
    b.reset();
    polyline(b, pts, { half: 2 }, ST);
    b.commit(mesh);
    expect(b.vertexCount).toBe(pts.length * 2);
    // 2 002 vertices, 6 000 indices: 256->2048 (4 vertex growths) + 384->6144 (5 index growths).
    expect(b.allocations).toBe(9);
    expect(mesh.geometry.getAttribute('position').getX(b.vertexCount - 1)).toBeCloseTo(5000, 3);
  });
  it('OpArrows: 120 frames of an unchanged battle rebuild once', () => {
    const a = new OpArrows(flat);
    for (let i = 0; i < 120; i++) { a.sync(world() as never, 0, true, true); a.update(1.2); }
    expect(a.rebuilds).toBe(1);
  });
  it('OrderLines: 120 frames of unchanged orders rebuild once', () => {
    const o = new OrderLines(flat);
    for (let i = 0; i < 120; i++) o.sync(world() as never, 0, true, true, 1.2);
    expect(o.rebuilds).toBe(1);
  });
  it('OrderLines with the 6.0 battle groups: the fortified zones are drawn, the old fronts\' orders are not', () => {
    const drawn = (zones: unknown[], only: boolean): number => {
      const w = world() as { factions: { zones: unknown[] }[] };
      w.factions[0].zones = zones;
      const o = new OrderLines(flat);
      o.sync(w as never, 0, false, true, 1.2, only);
      return (o.group.children[0] as THREE.Mesh).geometry.drawRange.count;
    };
    const zone = { id: 0, a: { x: 100, z: 100 }, b: { x: 400, z: 100 }, frontId: null, createdAt: 0, cancelled: false };
    expect(drawn([], true)).toBe(0);
    expect(drawn([zone], true)).toBeGreaterThan(0);
    expect(drawn([zone], false)).toBe(drawn([zone], true) + drawn([], false));
  });
  it('RouteInk: the same routes every 0.25 s do not rebuild', () => {
    const r = new RouteInk(flat);
    const routes = [{ pts: [{ x: 0, z: 0 }, { x: 80, z: 40 }], color: '#f4ecd9', dashed: true, alpha: 0.95, anchored: true }];
    for (let i = 0; i < 40; i++) r.set(routes.map((x) => ({ ...x, pts: x.pts.map((p) => ({ ...p })) })), []);
    expect(r.rebuilds).toBe(1);
    r.set([{ ...routes[0], pts: [{ x: 0, z: 0 }, { x: 90, z: 40 }] }], []);
    expect(r.rebuilds).toBe(2);
  });
});
