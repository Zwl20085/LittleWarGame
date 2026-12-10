import type { Game } from '../../game';
import { Ground } from '../../sim/terrain';

/**
 * Where the units lab stages its scene (5.0 Phase 4): open, flat ground far from the armies,
 * towns and water, and a squad area with no hedgerow in it, so kneeling, prone and falling
 * soldiers are never hidden by bushes. Hedges come from the ground plan's hedge points (read-only).
 */

export interface LabSite {
  readonly x: number;
  readonly z: number;
  /** Squad A's start, relative to the site. */
  readonly squad: { readonly x: number; readonly z: number };
}

/**
 * Hedge positions (x, z pairs): the ground plan's hedge points on open / mud ground, the same ones
 * the 5.0 vegetation draws (terrainView.ts setHedges). The placeholder hedge meshes are built
 * lazily and may not exist, so they are not read any more.
 */
function bushes(game: Game): Float32Array {
  const cover = game.renderer.terrainView.cover;
  const t = game.match.world.terrain;
  const out: number[] = [];
  for (const p of cover?.hedgePoints ?? []) {
    const g = t.groundAt(p.x, p.z);
    if (g === Ground.Open || g === Ground.Mud) out.push(p.x, p.z);
  }
  return new Float32Array(out);
}

/** Bushes inside the box [x0, x1] x [z0, z1]. */
function bushesIn(b: Float32Array, x0: number, x1: number, z0: number, z1: number): number {
  let n = 0;
  for (let i = 0; i < b.length; i += 2) if (b[i] >= x0 && b[i] <= x1 && b[i + 1] >= z0 && b[i + 1] <= z1) n++;
  return n;
}

function roughness(game: Game, x: number, z: number): number {
  const t = game.match.world.terrain;
  let rough = 0;
  for (let dz = -70; dz <= 70; dz += 35) {
    for (let dx = -70; dx <= 70; dx += 35) {
      rough += t.slopeAt(x + dx, z + dz) * 0.3 + t.coverAt(x + dx, z + dz) * 3 + (t.buildingH(x + dx, z + dz) > 0 ? 50 : 0);
      const i = Math.min(t.nx - 1, Math.max(0, Math.round((x + dx) / t.cell)));
      const j = Math.min(t.nz - 1, Math.max(0, Math.round((z + dz) / t.cell)));
      if (!Number.isNaN(t.waterSurface[j * t.nx + i])) rough += 50;
    }
  }
  return rough;
}

/**
 * The site: far from units and objectives, flat, few bushes around the tank loop; the squad's
 * box (its whole 35 m advance plus the formation) must hold no bush at all.
 */
export function findLabSite(game: Game, squadBox: { readonly w: number; readonly d: number }): LabSite {
  const w = game.match.world;
  const t = w.terrain;
  const b = bushes(game);
  const units = [...w.units.values()];
  let best: LabSite = { x: t.width / 2, z: t.depth / 2, squad: { x: -70, z: 46 } };
  let bestScore = -Infinity;
  for (let z = t.depth * 0.1; z <= t.depth * 0.9; z += 40) {
    for (let x = t.width * 0.1; x <= t.width * 0.9; x += 40) {
      let near = 600;
      for (const u of units) near = Math.min(near, Math.hypot(u.pos.x - x, u.pos.z - z));
      for (const o of w.objectives) near = Math.min(near, Math.max(0, Math.hypot(o.pos.x - x, o.pos.z - z) - o.radius));
      const score = near - roughness(game, x, z) * 4 - bushesIn(b, x - 45, x + 45, z - 45, z + 45) * 8;
      if (score <= bestScore) continue;
      const squad = clearSquad(b, x, z, squadBox);
      if (!squad) continue;
      bestScore = score;
      best = { x, z, squad };
    }
  }
  return best;
}

/** A squad start 50-120 m from the site centre whose box holds no bush (null: none found). */
function clearSquad(b: Float32Array, x: number, z: number, box: { readonly w: number; readonly d: number }): { x: number; z: number } | null {
  for (let r = 60; r <= 120; r += 15) {
    for (let k = 0; k < 12; k++) {
      const a = Math.PI * 0.75 + (k * Math.PI) / 6;
      const sx = Math.round(Math.cos(a) * r);
      const sz = Math.round(Math.sin(a) * r);
      const margin = 8;
      if (bushesIn(b, x + sx - margin - 10, x + sx + box.w + margin, z + sz - margin - box.d / 2, z + sz + box.d / 2 + margin) === 0) return { x: sx, z: sz };
    }
  }
  return null;
}

/** Pitch and roll of a hull of half-extents (a, b) resting on the ground: [y, pitch, roll]. */
export function restOn(ground: (x: number, z: number) => number, x: number, z: number, h: number, a: number, b: number): [number, number, number] {
  const ch = Math.cos(h);
  const sh = Math.sin(h);
  const hA = ground(x + ch * a, z + sh * a);
  const hB = ground(x - ch * a, z - sh * a);
  const hR = ground(x - sh * b, z + ch * b);
  const hL = ground(x + sh * b, z - ch * b);
  return [Math.max(ground(x, z), (hA + hB + hR + hL) / 4), Math.atan2(hA - hB, 2 * a), Math.atan2(hR - hL, 2 * b)];
}
