import type { UnitDef } from '../data/types';
import { Ground } from './terrain';
import type { Unit } from './types';
import type { V2 } from './vec';
import { visionRules, type VisionHeightRules, type VisionRules } from './visionRules';
import type { World } from './world';

/**
 * 5.1 high ground and sight (owner: "add a mechanism of the high ground, altitude"). An observer's
 * vision is its base vision (units.csv vision_m) times a factor from how far its ground stands above
 * the ground it looks over: the mean height of two sample rings (0.5 and 1.0 x its base vision, 8
 * bearings). A hilltop sees up to max_mul farther, a unit in a hollow or under a ridge down to
 * min_mul. Line of sight still applies (terrainrules.canSpot), so a crest sees the plain and not the
 * reverse slope. Artillery crews (rules vision.artillery) also observe with optics from a height:
 * their optics base, scaled by a stronger factor over a wider ring, so a gun on a hill sees and
 * spots for its batteries far out (visionArtillery.ts).
 *
 * Cost: the factor is cached per unit and recomputed only after the unit moved
 * height.recompute_move_m or changed type; the cache entry is allocated once per unit and then
 * overwritten in place (documented per-unit scratch), so the 0.5 s visibility pass allocates nothing.
 * Deterministic: pure reads of the terrain grid.
 */

let cosTab = new Float64Array(0);
let sinTab = new Float64Array(0);

function bearingTables(n: number): void {
  if (cosTab.length === n) return;
  cosTab = new Float64Array(n);
  sinTab = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    cosTab[k] = Math.cos((k * 2 * Math.PI) / n);
    sinTab[k] = Math.sin((k * 2 * Math.PI) / n);
  }
}

function advantage(world: World, h: VisionHeightRules, x: number, z: number, lookM: number): number {
  const t = world.terrain;
  bearingTables(h.bearings);
  let s = 0;
  let n = 0;
  for (const f of h.ring_fracs) {
    const r = f * lookM;
    for (let k = 0; k < h.bearings; k++) {
      s += t.heightAt(x + cosTab[k] * r, z + sinTab[k] * r);
      n++;
    }
  }
  return t.heightAt(x, z) - s / n;
}

/** Metres the ground at (x,z) stands above the mean ground of the rings it looks over (<0: a hollow). */
export function heightAdvantageAt(world: World, x: number, z: number, lookM?: number): number {
  const h = visionRules(world.data.rules).height;
  return advantage(world, h, x, z, lookM ?? h.default_look_m);
}

/** Vision multiplier for a height advantage (dead band, gains, floor and cap from rules). */
export function heightMulFor(h: VisionHeightRules, adv: number): number {
  if (adv > h.dead_band_m) return Math.min(h.max_mul, 1 + (h.gain_up_per_10m * (adv - h.dead_band_m)) / 10);
  if (adv < -h.dead_band_m) return Math.max(h.min_mul, 1 - (h.gain_down_per_10m * (-adv - h.dead_band_m)) / 10);
  return 1;
}

/** Vision multiplier an ordinary observer standing at (x,z) gets from the ground. */
export function heightVisionMul(world: World, x: number, z: number, lookM?: number): number {
  const h = visionRules(world.data.rules).height;
  return heightMulFor(h, advantage(world, h, x, z, lookM ?? h.default_look_m));
}

/** Optics factor for advantage `adv` from the graded curve (0 below its first point or below min_advantage_m). */
export function opticsFactor(v: VisionRules, adv: number): number {
  const c = v.artillery.optics_curve;
  if (adv < v.artillery.min_advantage_m || adv < c[0][0]) return 0;
  for (let i = 1; i < c.length; i++) {
    if (adv <= c[i][0]) return c[i - 1][1] + ((c[i][1] - c[i - 1][1]) * (adv - c[i - 1][0])) / (c[i][0] - c[i - 1][0]);
  }
  return c[c.length - 1][1];
}

/** Optics radius (m) of an artillery crew with advantage `adv` over its optics ring (0 = no optics here). */
export function artilleryOpticsR(v: VisionRules, id: string, adv: number): number {
  return (v.artillery.optics_m[id] ?? 0) * opticsFactor(v, adv);
}

/** Per-unit cached sight factors (overwritten in place; read before the unit moves again). */
export interface UnitSight {
  x: number;
  z: number;
  def: UnitDef | null;
  /** Advantage over the base-vision rings and the factor it gives. */
  adv: number;
  mul: number;
  /** Advantage over the optics ring (artillery only, else 0) and the optics radius (0 = none). */
  artAdv: number;
  opticsR: number;
}

const sights = new WeakMap<Unit, UnitSight>();

function refresh(world: World, u: Unit, s: UnitSight): void {
  const v = visionRules(world.data.rules);
  s.x = u.pos.x;
  s.z = u.pos.z;
  s.def = u.def;
  s.adv = advantage(world, v.height, u.pos.x, u.pos.z, u.def.vision);
  s.mul = heightMulFor(v.height, s.adv);
  const optics = v.artillery.optics_m[u.def.id] ?? 0;
  const isArt = optics > 0 && v.artillery.units.includes(u.def.id);
  s.artAdv = isArt ? advantage(world, v.height, u.pos.x, u.pos.z, optics) : 0;
  s.opticsR = isArt ? artilleryOpticsR(v, u.def.id, s.artAdv) : 0;
}

/** The unit's sight factors, recomputed only after it moved recompute_move_m or changed type. */
export function unitSight(world: World, u: Unit): UnitSight {
  let s = sights.get(u);
  if (!s) {
    s = { x: 0, z: 0, def: null, adv: 0, mul: 1, artAdv: 0, opticsR: 0 };
    sights.set(u, s);
    refresh(world, u, s);
    return s;
  }
  const m = visionRules(world.data.rules).height.recompute_move_m;
  const dx = u.pos.x - s.x;
  const dz = u.pos.z - s.z;
  if (s.def !== u.def || dx * dx + dz * dz > m * m) refresh(world, u, s);
  return s;
}

/** Ground-level vision radius (m) of a unit: base x height factor, or its optics from a height (no perch / works). */
export function groundVisionR(world: World, u: Unit): number {
  const s = unitSight(world, u);
  return Math.max(u.def.vision * s.mul, s.opticsR);
}

/** Upper bound of any observer radius a unit of this type can reach before perches / works (cheap pre-filter). */
export function visionBoundFor(world: World, def: UnitDef): number {
  const v = visionRules(world.data.rules);
  const optics = v.artillery.optics_m[def.id] ?? 0;
  let k = 0;
  for (const p of v.artillery.optics_curve) k = Math.max(k, p[1]);
  return Math.max(def.vision * v.height.max_mul, optics * k);
}

export interface ObservationSpot { x: number; z: number; advantage: number; mul: number }

/**
 * Best observation spot within `radius` of `near`: coarse grid search (step max(16 m, radius / 10)),
 * water excluded, highest advantage over the `lookM` rings; ties by distance to `near`, then x, z.
 */
export function bestObservationSpot(world: World, near: V2, radius: number, lookM?: number, out?: ObservationSpot): ObservationSpot {
  const h = visionRules(world.data.rules).height;
  const look = lookM ?? h.default_look_m;
  const t = world.terrain;
  const step = Math.max(16, radius / 10);
  const res = out ?? { x: 0, z: 0, advantage: 0, mul: 1 };
  res.x = near.x;
  res.z = near.z;
  let best = -Infinity;
  let bestD = Infinity;
  const n = Math.floor(radius / step);
  for (let i = -n; i <= n; i++) {
    for (let j = -n; j <= n; j++) {
      const x = near.x + i * step;
      const z = near.z + j * step;
      const d2 = (i * i + j * j) * step * step;
      if (d2 > radius * radius || !t.inBounds(x, z) || t.groundAt(x, z) === Ground.Water) continue;
      const a = advantage(world, h, x, z, look);
      if (a > best + 1e-9 || (Math.abs(a - best) <= 1e-9 && d2 < bestD)) {
        best = a;
        bestD = d2;
        res.x = x;
        res.z = z;
      }
    }
  }
  res.advantage = best === -Infinity ? 0 : best;
  res.mul = heightMulFor(h, res.advantage);
  return res;
}
