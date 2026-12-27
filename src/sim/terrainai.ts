import { fullValue } from './formulas';
import { buildingsNear, extentAlong, isCollapsed, shieldBuilding } from './buildings';
import type { MapFeature } from './mapdef';
import { hostileMask } from './spatial';
import { bridgeCutVersion, roadBridgeCut } from './bridgeLedger';
import { fordWatchPoints } from './riverProfile';
import { Ground } from './terrain';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * Terrain analysis for the AI (user: "AI also knows the terrain"). Everything here reads
 * the same Terrain the sim uses — high ground, cover, rivers, bridges/fords/passes.
 */

export interface Crossing {
  readonly pos: V2;
  readonly kind: 'bridge' | 'ford' | 'pass';
  readonly feature: MapFeature | null;
}

/** All chokepoints on the map (computed once per world). */
const crossingCache = new WeakMap<World, { list: Crossing[]; bridges: number; cut: number }>();
export function crossings(world: World): Crossing[] {
  const hit = crossingCache.get(world);
  // Pontoon bridges add crossings during the match, fallen bridges (5.0) take theirs away until
  // repaired: refresh when the bridge count or the cut state changes.
  const cut = bridgeCutVersion(world);
  if (hit && hit.bridges === world.terrain.bridgesRev && hit.cut === cut) return hit.list;
  const c: Crossing[] = [];
  const feats = world.map.features ?? [];
  const named = (p: V2, kind: MapFeature['kind']): MapFeature | null => feats.find((f) => f.kind === kind && dist(f.pos, p) < 80) ?? null;
  world.terrain.bridges.forEach((b, k) => {
    if (!b.gone && !roadBridgeCut(world, k)) c.push({ pos: { x: b.x, z: b.z }, kind: 'bridge', feature: named(b, 'bridge') });
  });
  // 6.0: a ford is a stretch of river (riverProfile.ts): a crossing to watch every 160 m of it; foot troops only, vehicles need a deck.
  for (const f of fordWatchPoints(world.map)) c.push({ pos: f, kind: 'ford', feature: named(f, 'ford') });
  for (const f of feats) if (f.kind === 'pass') c.push({ pos: f.pos, kind: 'pass', feature: f });
  crossingCache.set(world, { list: c, bridges: world.terrain.bridgesRev, cut });
  return c;
}


/**
 * Along the route from `from` to `to` (following the shared flow field for foot troops),
 * find the first river crossing; returns the crossing and a staging point before it.
 */
export function firstCrossing(world: World, from: V2, to: V2): { crossing: Crossing; staging: V2 } | null {
  const res = world.nav(false, 35).pathByField(from, to);
  if (!res.ok) return null;
  const pts = [from, ...res.points];
  const all = crossings(world).filter((c) => c.kind !== 'pass');
  let travelled = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const n = Math.max(1, Math.ceil(dist(a, b) / 10));
    for (let k = 0; k <= n; k++) {
      const p = { x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n };
      // 6.0: a route wading a fordable stretch crosses at its nearest watch point (they lie up to 80 m apart along it).
      const c = all.find((x) => dist(x.pos, p) < 30)
        ?? (world.terrain.groundAt(p.x, p.z) === Ground.Ford ? all.filter((x) => x.kind === 'ford' && dist(x.pos, p) < 120).sort((x, y) => dist(x.pos, p) - dist(y.pos, p))[0] : undefined);
      if (c) {
        // Staging ~120 m back along the route on our side.
        const back = Math.max(0, travelled + (dist(a, b) * k) / n - 120);
        return { crossing: c, staging: pointAlong(pts, back) };
      }
    }
    travelled += dist(a, b);
  }
  return null;
}

function pointAlong(pts: V2[], d: number): V2 {
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = dist(pts[i - 1], pts[i]);
    if (acc + seg >= d) {
      const t = (d - acc) / (seg || 1);
      return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, z: pts[i - 1].z + (pts[i].z - pts[i - 1].z) * t };
    }
    acc += seg;
  }
  return pts[pts.length - 1];
}

/** Centre of mass of known hostile ground units within r of p (null if none). */
export function threatCentre(world: World, f: number, p: V2, r: number): V2 | null {
  let sx = 0;
  let sz = 0;
  let w = 0;
  for (const u of world.spatial.queryOwners(p.x, p.z, r, hostileMask(world, f))) {
    if (u.hp <= 0 || !world.isHostile(f, u.owner) || !world.knows(f, u)) continue;
    const v = fullValue(u.def);
    sx += u.pos.x * v;
    sz += u.pos.z * v;
    w += v;
  }
  return w > 0 ? { x: sx / w, z: sz / w } : null;
}

const nearScratch: number[] = [];

/** A spot is taken when two other friendly units already stand within 5 m of it. */
function crowdedSpot(world: World, u: Unit, p: V2): boolean {
  let n = 0;
  for (const o of world.spatial.query(p.x, p.z, 5)) if (o.owner === u.owner && o.id !== u.id && o.hp > 0 && ++n >= 2) return true;
  return false;
}

/**
 * Best cover spot for a foot unit within `r` of `around` against fire from `faceFrom`
 * (used by behavior.findCover). Priority: stay if already garrisoned; else the nearest free lee
 * wall of an intact building; else `around` itself if it is in town/forest; else the best grid
 * point (10 m) by distance, with a crest falling toward the enemy worth 6 m and town 3 m.
 */
export function coverSpot(world: World, u: Unit, around: V2, r: number, faceFrom: V2): V2 | null {
  const t = world.terrain;
  if (u.def.kind === 'vehicle') return t.coverAt(around.x, around.z) > 0 ? around : null;
  if (u.cover === 3 && dist(u.pos, around) <= r && shieldBuilding(world, u.pos, faceFrom) >= 0) return u.pos;
  let best: V2 | null = null;
  let bd = Infinity;
  for (const k of buildingsNear(t, around, r, nearScratch)) {
    if (isCollapsed(world, k)) continue;
    const b = t.buildings[k];
    if (Math.abs(b.x - around.x) > r + 12 || Math.abs(b.z - around.z) > r + 12) continue;
    const dx = b.x - faceFrom.x;
    const dz = b.z - faceFrom.z;
    const L = Math.hypot(dx, dz);
    if (L < 1) continue;
    const e = extentAlong(b, dx / L, dz / L) + 1.0;
    const p = { x: b.x + (dx / L) * e, z: b.z + (dz / L) * e };
    const d = dist(p, around);
    if (d > r || d - 12 >= bd || !t.inBounds(p.x, p.z) || t.buildingH(p.x, p.z) > 0) continue;
    if (shieldBuilding(world, p, faceFrom) < 0 || crowdedSpot(world, u, p)) continue;
    bd = d - 12;
    best = p;
  }
  // A garrison spot wins outright; otherwise standing in town/forest is good enough (cheap).
  if (best) return best;
  if (t.coverAt(around.x, around.z) > 0) return around;
  const step = 10;
  const fx = faceFrom.x - around.x;
  const fz = faceFrom.z - around.z;
  const fl = Math.hypot(fx, fz) || 1;
  for (let dx = -r; dx <= r; dx += step) {
    for (let dz = -r; dz <= r; dz += step) {
      if (dx * dx + dz * dz > r * r) continue;
      const p = { x: around.x + dx, z: around.z + dz };
      const d0 = Math.hypot(dx, dz) + dist(p, faceFrom) * 0.05;
      if (d0 - 9 >= bd || !t.inBounds(p.x, p.z) || t.buildingH(p.x, p.z) > 0) continue;
      const cover = t.coverAt(p.x, p.z);
      const crest = t.heightAt(p.x, p.z) - t.heightAt(p.x + (fx / fl) * 25, p.z + (fz / fl) * 25) >= 3;
      if (cover === 0 && !crest) continue;
      const d = d0 - (crest ? 6 : 0) - (cover >= 2 ? 3 : 0);
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
  }
  return best;
}
