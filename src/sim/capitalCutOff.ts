import { homeGrowM } from './capitalSize';
import { ENCIRCLE } from './commandTable';
import { Ground } from './terrain';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 tempo (Lead decision, item 5b): encirclement shortens wars. Before, a capital's stock refilled
 * from the faction's logistics whatever happened round it (settlements.stockSecond: `p.capitalOf >= 0 ||`
 * bypassed the connectivity test), so encirclement bit only through the defender's income.
 *
 * Now (rules.json logistics.capital_cut_off, on/off) a capital is cut off while either
 * - every road and rail link out of it is DENIED before it crosses the ring round the capital: no way from the capital to the
 *   crossing that enemy bodies do not stand on or command (the supply trace, supplyField.linkedAt, handed in as `connected`;
 *   whose ground it is does not matter). The ring is `radius_m`, and at most RING_SHARE of the way to the nearest hostile
 *   capital: on a small map a wider one lies beyond the front, and the front line itself was read as an encirclement; or
 * - every settlement in the encirclement band (commandTable.ts: ENCIRCLE.minFromCapitalM..reachM) is held
 *   by a hostile faction;
 * and its refill (logistics share and depot buildings) is multiplied by `share`. It ends with an event, not when the
 * measure changes: a way out is open AND somebody of the side stands on it (an enemy who shifts by a few metres lifts nothing).
 */
export interface CutOffRules {
  readonly on: boolean;
  /** Share of the normal refill a cut-off capital still gets. */
  readonly share: number;
  /** Ring round the capital on which its road / rail exits are tested (m). */
  readonly radius_m: number;
}

const DEFAULTS: CutOffRules = { on: false, share: 0.4, radius_m: 600 };
/** Sample step along the exit ring (m): finer than a road band (16 m), so no road is stepped over. */
const RING_STEP_M = 4;
/** The ring's share of the way to the nearest hostile capital, at most. */
const RING_SHARE = 1 / 3;
/** Within this of a crossing a unit stands on the way out (m). */
const ON_EXIT_M = 60;

/** The table row, or the defaults (off) when absent. */
export function cutOffRules(world: World): CutOffRules {
  return { ...DEFAULTS, ...(world.data.rules.logistics?.capital_cut_off ?? {}) };
}

const exitCache = new WeakMap<World, Map<string, readonly V2[]>>();

/** Points where `a`-`b` crosses the circle (c, R). */
function segmentCircle(a: V2, b: V2, c: V2, R: number): V2[] {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const fx = a.x - c.x;
  const fz = a.z - c.z;
  const A = dx * dx + dz * dz;
  if (A < 1e-9) return [];
  const B = 2 * (fx * dx + fz * dz);
  const C = fx * fx + fz * fz - R * R;
  const disc = B * B - 4 * A * C;
  if (disc < 0) return [];
  const s = Math.sqrt(disc);
  return [(-B - s) / (2 * A), (-B + s) / (2 * A)].filter((t) => t >= 0 && t <= 1).map((t) => ({ x: a.x + dx * t, z: a.z + dz * t }));
}

/** Road crossings (one point per run of road samples) and rail crossings of the ring (c, R); cached. */
export function ringExits(world: World, c: V2, R: number): readonly V2[] {
  const key = `${c.x.toFixed(0)},${c.z.toFixed(0)},${R}`;
  const cache = exitCache.get(world) ?? exitCache.set(world, new Map()).get(world)!;
  const hit = cache.get(key);
  if (hit) return hit;
  const t = world.terrain;
  const n = Math.max(8, Math.ceil((2 * Math.PI * R) / RING_STEP_M));
  const at = (i: number): V2 => ({ x: c.x + Math.cos((i / n) * 2 * Math.PI) * R, z: c.z + Math.sin((i / n) * 2 * Math.PI) * R });
  const road = (i: number): boolean => { const p = at(i); return p.x > 0 && p.z > 0 && p.x < t.width && p.z < t.depth && t.groundAt(p.x, p.z) === Ground.Road; };
  const out: V2[] = [];
  // Start the scan on a non-road sample so a run never wraps round the start.
  let s0 = 0;
  while (s0 < n && road(s0)) s0++;
  let run: number[] = [];
  for (let k = 1; k <= n; k++) {
    const i = (s0 + k) % n;
    if (road(i)) run.push(i);
    else if (run.length > 0) {
      out.push(at(run[Math.floor(run.length / 2)]));
      run = [];
    }
  }
  for (const line of t.def.rails ?? []) {
    for (let i = 1; i < line.pts.length; i++) out.push(...segmentCircle(line.pts[i - 1], line.pts[i], c, R));
  }
  cache.set(key, out);
  return out;
}

/** Every settlement in the encirclement band round faction `f`'s capital is hostile-held (none there: false). */
function bandTaken(world: World, f: number, cap: V2): boolean {
  let n = 0;
  for (const o of world.objectives) {
    if (!o.kind || o.kind === 'point') continue;
    const d = dist(o.pos, cap);
    if (d < ENCIRCLE.minFromCapitalM || d > ENCIRCLE.reachM) continue;
    if (o.owner < 0 || o.owner === f || !world.isHostile(f, o.owner)) return false;
    n++;
  }
  return n > 0;
}

/** The crossings of the ways out of `f`'s capital. */
export function waysOut(world: World, f: number, rules: CutOffRules = cutOffRules(world)): readonly V2[] {
  const cap = world.hqPos(f);
  let R = rules.radius_m + homeGrowM(world, f);
  for (const e of world.factions) if (e.alive && world.isHostile(f, e.id)) R = Math.min(R, dist(cap, world.hqPos(e.id)) * RING_SHARE);
  return ringExits(world, cap, Math.round(R));
}

/** Faction `f`'s capital is cut off (see the module note); `connected` = the sim's inSupply test. */
export function capitalCutOff(world: World, f: number, connected: (f: number, p: V2) => boolean, rules: CutOffRules = cutOffRules(world)): boolean {
  const cap = world.hqPos(f);
  const exits = waysOut(world, f, rules);
  if (exits.length > 0 && exits.every((p) => !connected(f, p))) return true;
  return bandTaken(world, f, cap);
}

const cutState = new WeakMap<World, Set<number>>();

/**
 * Refill multiplier for faction `f`'s capital this second (1 when the rule is off or the capital is
 * connected); notes the owner when its capital becomes cut off or is reconnected.
 */
export function capitalRefillShare(world: World, f: number, connected: (f: number, p: V2) => boolean): number {
  const rules = cutOffRules(world);
  if (!rules.on) return 1;
  const set = cutState.get(world) ?? cutState.set(world, new Set()).get(world)!;
  let cut = capitalCutOff(world, f, connected, rules);
  if (!cut && set.has(f)) {
    const exits = waysOut(world, f, rules);
    cut = exits.length > 0 && !exits.some((p) => connected(f, p) && world.spatial.findOwner(p.x, p.z, ON_EXIT_M, 1 << f, (u) => u.hp > 0 && !u.routing) !== null);
  }
  if (cut !== set.has(f)) {
    if (cut) set.add(f);
    else set.delete(f);
    if (cut) world.note(f, 'log.capitalCutOff', { pct: Math.round(rules.share * 100) }, 'alert');
    else world.note(f, 'log.capitalReconnected', {}, 'info');
  }
  return cut ? rules.share : 1;
}
