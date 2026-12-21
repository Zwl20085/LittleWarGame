import { countrysideStats } from '../sim/countryside';
import { Ground, type Terrain } from '../sim/terrain';
import type { V2 } from '../sim/vec';

/**
 * 5.1 orchards behind countryside farmsteads (sim countryside.ts): a small block of fruit trees in
 * rows on the side of the yard away from the road, so a farm reads as house + barn + yard +
 * orchard rather than a house on bare crops. Points only; townProps.ts plants them as town trees
 * (the authored vegetation draws them as fruit trees). Deterministic from the map.
 */

export interface OrchardTree {
  readonly x: number;
  readonly z: number;
  /** Crown radius (m). */
  readonly r: number;
}

const SPACING = 7;
/** Share of farm sites with an orchard. */
const SHARE = 0.7;

function hash(x: number, z: number, k: number): number {
  const s = Math.sin(x * 12.9898 + z * 78.233 + k * 37.719) * 43758.5453;
  return s - Math.floor(s);
}

/** Unit vector from the nearest road point to p (or +x when no road is near). */
function awayFromRoad(t: Terrain, p: V2): V2 {
  let best = Infinity;
  let bx = p.x - 1;
  let bz = p.z;
  for (const road of t.def.roads) for (let s = 0; s < road.length - 1; s++) {
    const a = road[s];
    const b = road[s + 1];
    if (Math.min(a.x, b.x) - 250 > p.x || Math.max(a.x, b.x) + 250 < p.x || Math.min(a.z, b.z) - 250 > p.z || Math.max(a.z, b.z) + 250 < p.z) continue;
    const vx = b.x - a.x;
    const vz = b.z - a.z;
    const l2 = vx * vx + vz * vz || 1;
    const u = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.z - a.z) * vz) / l2));
    const d = Math.hypot(p.x - a.x - vx * u, p.z - a.z - vz * u);
    if (d < best) {
      best = d;
      bx = a.x + vx * u;
      bz = a.z + vz * u;
    }
  }
  const L = Math.hypot(p.x - bx, p.z - bz) || 1;
  return { x: (p.x - bx) / L, z: (p.z - bz) / L };
}

function free(t: Terrain, x: number, z: number): boolean {
  if (!t.inBounds(x, z)) return false;
  const g = t.groundAt(x, z);
  if (g !== Ground.Open && g !== Ground.Mud) return false;
  for (const [dx, dz] of [[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3]]) if (t.buildingH(x + dx, z + dz) > 0) return false;
  return true;
}

/** Orchard trees for every countryside farm site of terrain `t`. */
export function orchardTrees(t: Terrain): OrchardTree[] {
  const out: OrchardTree[] = [];
  for (const s of countrysideStats(t)?.sites ?? []) {
    if (s.buildings.length < 2 || (s.kind !== 'farm' && s.kind !== 'hamlet' && s.kind !== 'street' && s.kind !== 'ribbon')) continue;
    if (hash(s.x, s.z, 1) > SHARE) continue;
    const a = awayFromRoad(t, s);
    const cols = 3 + Math.floor(hash(s.x, s.z, 2) * 3);
    const rows = 2 + Math.floor(hash(s.x, s.z, 3) * 2);
    const back = s.yardR + 5;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const across = (c - (cols - 1) / 2) * SPACING + (hash(s.x + c, s.z + r, 4) - 0.5) * 1.5;
      const along = back + r * SPACING;
      const x = s.x + a.x * along - a.z * across;
      const z = s.z + a.z * along + a.x * across;
      if (free(t, x, z)) out.push({ x, z, r: 1.6 + hash(x, z, 5) * 0.8 });
    }
  }
  return out;
}
