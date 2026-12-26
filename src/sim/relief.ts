import type { MapDef } from './mapdef';

/** Projection of (x, z) on the segment a-b, 0..1. */
function along(x: number, z: number, a: { x: number; z: number }, b: { x: number; z: number }): number {
  const vx = b.x - a.x;
  const vz = b.z - a.z;
  return Math.max(0, Math.min(1, ((x - a.x) * vx + (z - a.z) * vz) / (vx * vx + vz * vz || 1)));
}

/** Height at (x, z) of a map drawn with hills and ridges, on ground of height `h` there (terrain.ts; maps.ts asks it where a ring road can run). */
export function reliefAt(d: Pick<MapDef, 'hills' | 'ridges'>, x: number, z: number, h: number): number {
  for (const hill of d.hills) {
    const r2 = ((x - hill.x) ** 2 + (z - hill.z) ** 2) / (hill.r * hill.r);
    let hh = hill.h * Math.exp(-r2 * 2.2);
    if (hill.plateau !== undefined) hh = Math.min(hh, hill.plateau + (hh - hill.plateau) * 0.08);
    h += hh;
  }
  for (const rd of d.ridges) {
    const t = along(x, z, rd.a, rd.b);
    const px = rd.a.x + (rd.b.x - rd.a.x) * t;
    const pz = rd.a.z + (rd.b.z - rd.a.z) * t;
    const dd = Math.hypot(x - px, z - pz);
    const endFade = Math.min(1, Math.min(t, 1 - t) * 6 + 0.25);
    h += rd.h * Math.exp(-((dd / rd.width) ** 2) * 1.6) * endFade;
  }
  return h;
}
