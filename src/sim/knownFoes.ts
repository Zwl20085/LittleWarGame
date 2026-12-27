import { planeSees } from './air';
import type { DefenceBoard } from './defenceTable';
import { settlementWatches } from './visionSettlements';
import { unitValue } from './strength';
import { canSpot, observerOf } from './terrainrules';
import type { Faction, Unit } from './types';
import { visionBoundFor } from './vision';
import { mannedObservationM } from './worksTiers';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 WHERE A SIDE KNOWS THE ENEMY'S UNITS TO BE, by events and not by a time. A unit is entered when it is seen. Out of sight it
 * is still where it was last seen (a contact lost behind a wood is not gone), until one of these is a FACT:
 *   - it is seen elsewhere (the entry moves);
 *   - it is dead;
 *   - the place is EMPTY: somebody of ours would see a unit like it if it stood there (the same sight rules as for a unit in
 *     sight: distance, line of sight, concealment in a wood), and it is not seen.
 * Read by the line at contact (sectorContact.ts) and the threats (defence.ts), so that neither needs a clock to cover the gap.
 * Plain data on the board (DefenceBoard.known): saved, loaded and deterministic.
 */
export interface KnownFoe {
  x: number;
  z: number;
  /** Its velocity between the last two looks at which it was seen (m/s): a body out of sight goes on as it was going. */
  vx: number;
  vz: number;
  /** Its worth (strength.unitValue), and whether it was fleeing, when last seen. */
  v: number;
  flees: boolean;
}

const near: Unit[] = [];

/** Would side `f` see a unit like `t` if it stood at `p`? */
export function wouldSee(world: World, f: number, t: Unit, p: V2): boolean {
  if (settlementWatches(world, f, p) || planeSees(world, f, p)) return true;
  const y = world.terrain.heightAt(p.x, p.z);
  const ghost: Unit = { ...t, pos: { x: p.x, z: p.z }, y };
  const works = mannedObservationM(world);
  for (const o of world.objectives) if (o.owner === f && o.type === 'observation' && dist(o.pos, p) <= 180 && world.terrain.los(o.pos.x, world.terrain.heightAt(o.pos.x, o.pos.z) + 6, o.pos.z, p.x, y + 1.2, p.z)) return true;
  near.length = 0;
  for (const u of world.unitsOf(f)) if (u.hp > 0 && dist(u.pos, p) <= visionBoundFor(world, u.def) + works) near.push(u);
  for (const u of near) {
    const o = observerOf(world, u);
    if (dist(u.pos, p) <= o.r && canSpot(world, u, o, ghost)) return true;
  }
  return false;
}

/** The entries brought up to this moment (once per moment, whoever asks first). */
export function knownFoes(world: World, f: Faction, d: DefenceBoard): Readonly<Record<number, KnownFoe>> {
  const k = (d.known ??= {});
  if (d.knownAt === world.time) return k;
  const dt = world.time - (d.knownAt ?? world.time);
  d.knownAt = world.time;
  const last = world.lastSeen[f.id];
  for (const u of world.units.values()) {
    if (u.hp <= 0 || u.primary === null || !world.isHostile(f.id, u.owner)) continue;
    const r = k[u.id];
    const sees = world.knows(f.id, u);
    // (seen and lost again between two looks: the place is the one of the last sight, not of the last look)
    const at = sees ? u.pos : last.get(u.id)?.pos;
    if (sees || (at && (!r || r.x !== at.x || r.z !== at.z))) {
      const go = r && dt > 0 ? { x: (at!.x - r.x) / dt, z: (at!.z - r.z) / dt } : { x: 0, z: 0 };
      k[u.id] = { x: at!.x, z: at!.z, vx: go.x, vz: go.z, v: unitValue(u), flees: u.routing };
    }
    const e = k[u.id];
    if (e && !sees && wouldSee(world, f.id, u, e)) delete k[u.id];
  }
  for (const id of Object.keys(k).map(Number)) {
    const u = world.units.get(id);
    if (!u || u.hp <= 0 || !world.isHostile(f.id, u.owner)) delete k[id];
  }
  return k;
}
