import { TERRAIN_COMBAT as TC } from './config';
import { hostileMask } from './spatial';
import { Ground } from './terrain';
import type { Objective, Unit } from './types';
import type { V2 } from './vec';
import { visionRules } from './visionRules';
import type { World } from './world';

/**
 * 5.1 settlements see (owner: "add vision for the town and the capital, so that no units can gather
 * secretly near the capital"). Every held village / town / city watches a standing radius
 * (rules vision.settlement) and every living faction's capital a large one
 * (capitalVisionRadius: the table's capital_m, which the 3.0 perimeter ring may extend; this replaces the fog-only capital ring pass). Inside it
 * nothing hides except a unit in dense forest interior that has not fired recently; no line of
 * sight is needed (lookouts, towers, the population). The owner is read live from the objective,
 * so a captured settlement watches for its captor from the next visibility pass. Applies in open
 * and fog mode alike: it feeds world.visibleTo, which the AI, the artillery "observed" test and the
 * player's fog all read.
 */

const SC: Unit[] = [];

/**
 * Capital watch radius (m): the vision table's capital_m decides; the 3.0 perimeter's observation
 * ring (capital_defence.observation, when enabled) may only extend it to its radius_m. One
 * mechanism: capitalDefence.observationRadius reports this same number (fog mode) for the minimap.
 */
export function capitalVisionRadius(world: World): number {
  const obs = world.data.rules.capital_defence?.observation;
  return Math.max(visionRules(world.data.rules).settlement.capital_m, obs && obs.enabled ? obs.radius_m : 0);
}

/** Standing vision radius (m) of a held settlement objective (0 for points and unheld ones). */
export function settlementVisionRadius(world: World, o: Objective): number {
  if (o.owner < 0) return 0;
  const s = visionRules(world.data.rules).settlement;
  switch (o.kind) {
    case 'village': return s.village_m;
    case 'town': return s.town_m;
    case 'city': return s.city_m;
    default: return 0;
  }
}

/** `t` sits in dense forest interior and has held fire: hidden even from a settlement's watch. */
export function inForestInterior(world: World, t: Unit): boolean {
  if (world.time - t.lastFiredAt <= TC.revealAfterFiringS) return false;
  const g = world.terrain;
  const x = t.pos.x;
  const z = t.pos.z;
  if (g.groundAt(x, z) !== Ground.Forest) return false;
  const p = visionRules(world.data.rules).settlement.forest_interior_probe_m;
  return g.groundAt(x + p, z) === Ground.Forest && g.groundAt(x - p, z) === Ground.Forest
    && g.groundAt(x, z + p) === Ground.Forest && g.groundAt(x, z - p) === Ground.Forest;
}

function watch(world: World, f: number, foes: number, x: number, z: number, r: number, vis: Set<number>): void {
  const r2 = r * r;
  for (const t of world.spatial.queryOwners(x, z, r, foes, SC)) {
    if (t.hp <= 0 || vis.has(t.id) || !world.isHostile(f, t.owner)) continue;
    const dx = t.pos.x - x;
    const dz = t.pos.z - z;
    if (dx * dx + dz * dz <= r2 && !inForestInterior(world, t)) vis.add(t.id);
  }
}

/** sim.updateVisibility: the capital and every held settlement of `f` add what they watch to `vis`. */
export function observeSettlements(world: World, f: number, vis: Set<number>): void {
  const foes = hostileMask(world, f);
  const R = capitalVisionRadius(world);
  if (R > 0) {
    const hq = world.hqPos(f);
    watch(world, f, foes, hq.x, hq.z, R, vis);
  }
  for (const o of world.objectives) {
    if (o.owner !== f) continue;
    const r = settlementVisionRadius(world, o);
    if (r > 0) watch(world, f, foes, o.pos.x, o.pos.z, r, vis);
  }
}

/** Is the ground at `p` inside a watch radius of `f` (capital or held settlement)? fogview.pointSeen. */
export function settlementWatches(world: World, f: number, p: V2): boolean {
  const R = capitalVisionRadius(world);
  if (R > 0) {
    const hq = world.hqPos(f);
    if ((hq.x - p.x) ** 2 + (hq.z - p.z) ** 2 <= R * R) return true;
  }
  for (const o of world.objectives) {
    if (o.owner !== f) continue;
    const r = settlementVisionRadius(world, o);
    if (r > 0 && (o.pos.x - p.x) ** 2 + (o.pos.z - p.z) ** 2 <= r * r) return true;
  }
  return false;
}
