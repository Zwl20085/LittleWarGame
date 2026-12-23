import { dist, type V2 } from './vec';

/**
 * 6.0 places in single file beside a road (supply trucks handing over, convoy.ts): from the road point nearest `p`
 * back along the road toward `toward` (home), `gapM` apart, `sideM` to the right of the way out to the front. Pure.
 * Empty when no road passes within `snapM` of `p`.
 */
export function roadFile(roads: readonly (readonly V2[])[], p: V2, toward: V2, gapM: number, sideM: number, n: number, snapM: number): V2[] {
  let best: { road: readonly V2[]; i: number; t: number; d: number } | null = null;
  for (const road of roads) {
    for (let i = 0; i + 1 < road.length; i++) {
      const a = road[i];
      const b = road[i + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
      const d = Math.hypot(p.x - a.x - dx * t, p.z - a.z - dz * t);
      if (d <= snapM && (!best || d < best.d)) best = { road, i, t, d };
    }
  }
  if (!best) return [];
  const { road } = best;
  const at = (i: number, t: number): V2 => ({ x: road[i].x + (road[i + 1].x - road[i].x) * t, z: road[i].z + (road[i + 1].z - road[i].z) * t });
  const start = at(best.i, best.t);
  // Walk the way that comes nearer `toward` after one gap (the road back from the front).
  const walk = (step: number): V2[] => {
    const out: V2[] = [];
    let i = best!.i;
    let cur = start;
    let left = 0;
    for (let k = 0; k < n; k++) {
      // The next vertex this way, until `left` is used up.
      for (;;) {
        const v = step > 0 ? road[i + 1] : road[i];
        const seg = dist(cur, v);
        if (seg >= left) {
          const s = seg > 1e-6 ? left / seg : 0;
          const q = { x: cur.x + (v.x - cur.x) * s, z: cur.z + (v.z - cur.z) * s };
          // Way out to the front = against the walk; its right-hand side.
          const ux = seg > 1e-6 ? -(v.x - cur.x) / seg : 0;
          const uz = seg > 1e-6 ? -(v.z - cur.z) / seg : 0;
          out.push({ x: q.x - uz * sideM, z: q.z + ux * sideM });
          cur = q;
          break;
        }
        left -= seg;
        cur = v;
        i += step;
        if (i < 0 || i + 1 >= road.length) return out;
      }
      left = gapM;
    }
    return out;
  };
  const fwd = walk(1);
  const back = walk(-1);
  const gain = (list: V2[]): number => (list.length > 1 ? dist(list[0], toward) - dist(list[Math.min(list.length - 1, 3)], toward) : -Infinity);
  return gain(fwd) >= gain(back) ? fwd : back;
}
