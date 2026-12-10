import { describe, expect, it } from 'vitest';
import { arrowhead, cumulative, polyline, sampleSegment, tangentAt, tick } from '../src/render/overlay/inkShapes';
import { hex6, InkBuffer } from '../src/render/overlay/inkStroke';
import * as THREE from 'three';

function built(b: InkBuffer): THREE.BufferGeometry {
  const m = new THREE.Mesh(new THREE.BufferGeometry());
  b.commit(m);
  return m.geometry;
}

const flat = (): number => 10;
const ST = { ink: '#806040', rim: '#201810' };

describe('ink shapes', () => {
  it('samples a segment evenly with both ends', () => {
    const pts = sampleSegment({ x: 0, z: 0 }, { x: 100, z: 0 }, 8);
    expect(pts[0]).toEqual({ x: 0, z: 0 });
    expect(pts[pts.length - 1]).toEqual({ x: 100, z: 0 });
    const cum = cumulative(pts);
    expect(cum[cum.length - 1]).toBeCloseTo(100, 9);
    expect(pts.length).toBe(14);
  });
  it('tangents are unit length, and safe on repeated points', () => {
    const pts = [{ x: 0, z: 0 }, { x: 3, z: 4 }, { x: 6, z: 8 }];
    expect(Math.hypot(tangentAt(pts, 1).x, tangentAt(pts, 1).z)).toBeCloseTo(1, 9);
    expect(tangentAt([{ x: 1, z: 1 }, { x: 1, z: 1 }], 0)).toEqual({ x: 1, z: 0 });
  });
  it('a polyline makes two vertices per point and two triangles per span, on the ground + lift', () => {
    const b = new InkBuffer(flat, 3);
    polyline(b, sampleSegment({ x: 0, z: 0 }, { x: 50, z: 0 }, 10), { half: 2 }, ST);
    const g = built(b);
    expect(b.vertexCount).toBe(12);
    expect(g.drawRange.count).toBe(5 * 6);
    expect(g.attributes.position.getY(0)).toBe(13);
    // u runs 0..50 from the start and 50..0 to the end
    const u = g.attributes.aU;
    expect(u.getX(0)).toBe(0);
    expect(u.getY(0)).toBe(50);
    expect(u.getX(10)).toBeCloseTo(50, 6);
    expect(u.getY(10)).toBeCloseTo(0, 6);
    // both sides of every section
    expect(g.attributes.aSeg.getZ(0)).toBe(1);
    expect(g.attributes.aSeg.getZ(1)).toBe(-1);
  });
  it('marks carry their pixel profile and are never tapered or dashed', () => {
    const b = new InkBuffer(flat, 0);
    arrowhead(b, { x: 5, z: 5 }, { x: 0, z: 1 }, 12, 5, { ...ST, dash: 'dash', taperPx: 30 });
    tick(b, { x: 0, z: 0 }, { x: 1, z: 0 }, 2, 8, 1, ST);
    const g = built(b);
    expect(b.vertexCount).toBe(2 * 4 + 2 * 2);
    expect(g.attributes.aSeg.getX(0)).toBe(-12);
    expect(g.attributes.aSeg.getX(6)).toBe(0);
    for (let i = 0; i < b.vertexCount; i++) {
      expect(g.attributes.aStyle.getX(i)).toBe(0);
      expect(g.attributes.aStyle.getY(i)).toBe(0);
    }
  });
  it('a wash keeps its minimum px-per-metre flag on every vertex', () => {
    const b = new InkBuffer(flat, 0);
    polyline(b, [{ x: 0, z: 0 }, { x: 0, z: 30 }], { half: 21 }, { ...ST, washMinPxPerM: 0.22 });
    const g = built(b);
    for (let i = 0; i < b.vertexCount; i++) expect(g.attributes.aStyle.getW(i)).toBeCloseTo(0.22, 6);
  });
  it('hex6 normalises CSS colours to #rrggbb', () => {
    expect(hex6('#3D78A8')).toBe('#3d78a8');
    expect(hex6('red')).toBe('#ff0000');
  });
});
