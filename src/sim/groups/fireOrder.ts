import { canEngage } from '../combat';
import { weaponOf } from '../structures';
import { isDown } from '../fireGroups';
import { yields } from '../routTactics';
import { hostileMask } from '../spatial';
import { VETO, targetBias } from '../tacticsTarget';
import type { Unit } from '../types';
import { dist } from '../vec';
import type { World } from '../world';
import { EXEC_HOOKS, namedBy } from './groupExec';

/**
 * 6.0 FIRE ORDERS (docs/ARCHITECTURE_6.md): a lane of an assault names ONE enemy to be held down until he is pinned; then
 * its next squad goes. Who names: the lane, in the group's executor (groupExec.ts), which asks `nameEnemy` and keeps the
 * answer. Who obeys: the squads of the lane and the machine guns and mortars of the group (`orderedTarget`, read by
 * unitContext.look), and the fire groups (fireGroups.ts: squads with one named enemy are one group, and he is its target).
 *
 * A name stays until the enemy is dead, broken, out of sight or passed: that he is pinned does not end it, he has to
 * stay pinned while the squad runs.
 */

/** A lane as its executor sees it: its living squads, the foremost first; `dir`: the way it goes. */
export interface Lane { readonly members: readonly number[]; readonly dir: number }

/** Are enemies named at all? (Off: nobody asks for names, and all choose as before.) */
export const naming = (): boolean => EXEC_HOOKS.nameEnemy !== null;

const SC: Unit[] = [];
/** Can `u` shoot at `t` from here (set up, and halted, if need be)? */
function clearShot(world: World, u: Unit, t: Unit): boolean {
  const w = weaponOf(u);
  if (!w || dist(u.pos, t.pos) > w.range) return false;
  const b = canEngage(world, u, w, t);
  return b === null || b === 'NOT_SET' || b === 'MOVING';
}
/** Somebody to be held down: he shoots, is known, and has not given up. */
const worthy = (world: World, owner: number, t: Unit | null): t is Unit => t !== null && t.hp > 0 && t.primary !== null && !t.routing && !yields(t) && t.def.kind !== 'vehicle' && world.isHostile(owner, t.owner) && world.knows(owner, t);

/** The enemy lane `lane` of `owner` is to hold down; `now`: the one it has named. Undefined: nobody in sight and range. */
export function nameEnemy(world: World, owner: number, lane: Lane, now: number | undefined): number | undefined {
  const squads = lane.members.map((id) => world.unitAlive(id)).filter((u): u is Unit => u !== null && !u.routing);
  if (squads.length === 0) return undefined;
  const cx = Math.cos(lane.dir);
  const cz = Math.sin(lane.dir);
  // (passed: even the hindmost squad of the lane is beyond him)
  const passed = (t: Unit): boolean => squads.every((u) => (t.pos.x - u.pos.x) * cx + (t.pos.z - u.pos.z) * cz < 0);
  const cur = now === undefined ? null : world.unitAlive(now);
  if (worthy(world, owner, cur) && !passed(cur) && squads.some((u) => clearShot(world, u, cur))) return cur.id;
  const seen = new Map<number, { t: Unit; n: number; d: number }>();
  for (const u of squads) {
    const w = weaponOf(u);
    if (!w) continue;
    for (const t of world.spatial.queryOwners(u.pos.x, u.pos.z, w.range, hostileMask(world, owner), SC)) {
      if (!worthy(world, owner, t) || passed(t) || !clearShot(world, u, t)) continue;
      const s = seen.get(t.id);
      const d = dist(u.pos, t.pos);
      if (s) { s.n++; s.d = Math.min(s.d, d); }
      else seen.set(t.id, { t, n: 1, d });
    }
  }
  // One that a neighbour lane holds down already, for two or three rifle squads alone pin nobody; else the one most squads can fire at; of these the nearest.
  const gid = squads[0].order6?.groupId;
  if (gid !== undefined) for (const id of namedBy(world, owner, gid)) { const s = seen.get(id); if (s) s.n += lane.members.length; }
  let best: { t: Unit; n: number; d: number } | null = null;
  for (const s of seen.values()) if (!best || s.n > best.n || (s.n === best.n && (s.d < best.d || (s.d === best.d && s.t.id < best.t.id)))) best = s;
  return best?.t.id;
}

/**
 * The named enemy `u` is to fire at: its lane's own; a weapon of the group has them all, and takes first one that is not
 * held down yet, then the nearest. Null: none it can fire at from here, it chooses for itself.
 */
export function orderedTarget(world: World, u: Unit, own: number | null, all: readonly number[]): Unit | null {
  const w = weaponOf(u);
  if (!w || u.routing || u.mounted || u.ammo + 1e-9 < w.ammoCost) return null;
  let best: Unit | null = null;
  for (const id of own !== null ? [own] : all) {
    const t = world.unitAlive(id);
    if (!worthy(world, u.owner, t) || dist(u.pos, t.pos) < w.minRange || !clearShot(world, u, t) || targetBias(world, u, w, t) === VETO) continue;
    if (!best || Number(isDown(t)) < Number(isDown(best)) || (isDown(t) === isDown(best) && dist(u.pos, t.pos) < dist(u.pos, best.pos))) best = t;
  }
  return best;
}
