import { FIELDWORKS_TABLE } from './fieldworksTable';
import { Ground, type Terrain } from './terrain';
import { CELL, type LineProbe } from './trenchLine';
import type { V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 world probe for trench tracing (trenchLine.ts): a raster of road and rail corridors (map
 * roads and railways, with `roadClearM` / `railClearM` either side), built once per terrain, plus
 * per-point reads of the ground (painted roads, water, woods, towns), building footprints (with
 * `buildingClearM`; includes farmsteads and hamlets whatever adds them), slope, map bounds and
 * standing buildings / bridges of the works list.
 */

const corridors = new WeakMap<Terrain, { mask: Uint8Array; nx: number; nz: number }>();

function paintPolyline(mask: Uint8Array, nx: number, nz: number, pts: readonly V2[], clear: number): void {
  const c = FIELDWORKS_TABLE.trace.cellM;
  for (let s = 0; s < pts.length - 1; s++) {
    const a = pts[s];
    const b = pts[s + 1];
    const x0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - clear) / c));
    const x1 = Math.min(nx - 1, Math.ceil((Math.max(a.x, b.x) + clear) / c));
    const z0 = Math.max(0, Math.floor((Math.min(a.z, b.z) - clear) / c));
    const z1 = Math.min(nz - 1, Math.ceil((Math.max(a.z, b.z) + clear) / c));
    for (let iz = z0; iz <= z1; iz++) {
      for (let ix = x0; ix <= x1; ix++) {
        if (segDist(ix * c, iz * c, a, b) <= clear + c * 0.5) mask[iz * nx + ix] = 1;
      }
    }
  }
}

function segDist(x: number, z: number, a: V2, b: V2): number {
  const vx = b.x - a.x;
  const vz = b.z - a.z;
  const l2 = vx * vx + vz * vz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * vx + (z - a.z) * vz) / l2)) : 0;
  return Math.hypot(x - (a.x + vx * t), z - (a.z + vz * t));
}

function corridorMask(t: Terrain): { mask: Uint8Array; nx: number; nz: number } {
  let m = corridors.get(t);
  if (m) return m;
  const c = FIELDWORKS_TABLE.trace.cellM;
  const nx = Math.ceil(t.def.width / c) + 1;
  const nz = Math.ceil(t.def.depth / c) + 1;
  const mask = new Uint8Array(nx * nz);
  for (const r of t.def.roads) paintPolyline(mask, nx, nz, r, FIELDWORKS_TABLE.trace.roadClearM);
  for (const r of t.def.rails ?? []) paintPolyline(mask, nx, nz, r.pts, FIELDWORKS_TABLE.trace.railClearM);
  m = { mask, nx, nz };
  corridors.set(t, m);
  return m;
}

/**
 * Ground class at a point: painted roads are hard; water, woods and town ground (its street grid
 * is not painted as road in the sim) anchor a flank — lines run along a town's edge, not through it.
 */
function groundClass(t: Terrain, x: number, z: number): number {
  const g = t.groundAt(x, z);
  if (g === Ground.Road) return CELL.hard;
  if (g === Ground.Water || g === Ground.Ford || g === Ground.Forest || g === Ground.Town) return CELL.anchor;
  return CELL.free;
}

function nearBuilding(t: Terrain, x: number, z: number): boolean {
  const r = FIELDWORKS_TABLE.trace.buildingClearM;
  for (const [dx, dz] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]]) if (t.buildingH(x + dx, z + dz) > 0) return true;
  return false;
}

/** Standing defensive buildings and bridges keep trenches off their ground. */
function nearWork(world: World, x: number, z: number): boolean {
  for (const f of world.forts) {
    if (f.hp <= 0 || f.kind === 'trench' || f.kind === 'sandbag' || f.kind === 'minefield') continue;
    if (f.start && f.end ? segDist(x, z, f.start, f.end) < 8 : Math.hypot(f.pos.x - x, f.pos.z - z) < 8) return true;
  }
  return false;
}

/** The trench-tracing probe of a world. */
export function worldLineProbe(world: World): LineProbe {
  const t = world.terrain;
  const m = corridorMask(t);
  const c = FIELDWORKS_TABLE.trace.cellM;
  return {
    height: (x, z) => t.heightAt(x, z),
    cell: (x, z) => {
      if (!t.inBounds(x, z)) return CELL.hard;
      const ix = Math.round(x / c);
      const iz = Math.round(z / c);
      if (m.mask[Math.min(m.nz - 1, Math.max(0, iz)) * m.nx + Math.min(m.nx - 1, Math.max(0, ix))]) return CELL.hard;
      const g = groundClass(t, x, z);
      if (g !== CELL.free) return g;
      if (nearBuilding(t, x, z)) return CELL.anchor;
      if (t.slopeAt(x, z) > FIELDWORKS_TABLE.trace.maxSlopeDeg) return CELL.hard;
      return nearWork(world, x, z) ? CELL.hard : CELL.free;
    },
  };
}
