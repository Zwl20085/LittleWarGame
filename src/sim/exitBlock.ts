import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 exit blocks (user: "block them can help end the game"). The pressed side's detachments leave its
 * perimeter by the few ways its ground offers and take land behind the besiegers. `exitPosts` follows the
 * routes from every settlement outside to its capital (the shared capital flow field, so bridges, roads and
 * gaps come by themselves) and marks where they cross a circle outside the perimeter; the busiest crossings
 * get a blocking group (`foot` squads + `tanks` tanks) that holds a line across the way, facing the capital,
 * and stacks barricades there (command.fortifyPost). A post our own line already covers needs none; a group
 * facing `overmatch` x its strength goes back to the line and the post stays empty for `retryS`.
 */
export const BLOCK = {
  /** Exits are read again this often (s). */
  maxPosts: 6,
  /** Crossings closer than this are one exit (m). */
  mergeM: 260,
} as const;



const placeWeight = (kind: string | undefined): number => (kind === 'city' ? 5 : kind === 'town' ? 3 : kind === 'point' ? 0.5 : 1);

/** Where the way `pts` (outside -> capital) last crosses the circle of radius r round hq, or null. */
export function crossing(pts: readonly V2[], hq: V2, r: number): V2 | null {
  for (let i = pts.length - 1; i > 0; i--) {
    const a = pts[i - 1];
    const b = pts[i];
    const da = dist(a, hq);
    const db = dist(b, hq);
    if (da < r || db > r) continue;
    const k = da - db > 1e-6 ? (da - r) / (da - db) : 0;
    return { x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k };
  }
  return null;
}

/** The busiest exits of `enemy`'s capital at radius r: crossings of the ways to every settlement outside, merged. `seen` is shown every way. */
export function exitPosts(world: World, enemy: number, r: number, seen?: (way: readonly V2[]) => void): { pos: V2; weight: number }[] {
  const hq = world.hqPos(enemy);
  const nav = world.nav(false, 35);
  const out: { pos: V2; weight: number }[] = [];
  for (const o of world.objectives) {
    if (dist(o.pos, hq) <= r) continue;
    const way = nav.pathByField(o.pos, hq);
    if (!way.ok) continue;
    const pts = [o.pos, ...way.points];
    seen?.(pts);
    const p = crossing(pts, hq, r);
    if (!p) continue;
    const w = placeWeight(o.kind);
    const near = out.find((x) => dist(x.pos, p) < BLOCK.mergeM);
    if (near) near.weight += w;
    else out.push({ pos: p, weight: w });
  }
  return out.sort((a, b) => b.weight - a.weight || a.pos.x - b.pos.x || a.pos.z - b.pos.z).slice(0, BLOCK.maxPosts);
}

