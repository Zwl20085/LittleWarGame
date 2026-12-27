import { isBuiltIn } from './beltTable';
import { isTank } from './armour';
import { moveTo } from './movement';
import { hostileMask } from './spatial';
import { CASEMATE, LADDER_AB } from './squadTable';
import { standPoint } from './standPoint';
import { garrisonBlind, garrisonOf, weaponOf } from './structures';
import type { Fort, Unit } from './types';
import { DEG, dist, type V2 } from './vec';
import type { World } from './world';

/** 5.2 tactics against works built into a trench line (beltWorks.ts): tanks go for a casemate's blind arc instead of duelling it. */

/** The built-in work whose crew `t` is, or null. */
export function workOf(world: World, t: Unit): Fort | null {
  if (!t.fixed || t.fortId === null) return null;
  const f = world.fortById(t.fortId);
  return f && f.hp > 0 && isBuiltIn(f) ? f : null;
}

/** `t` is the crew of a built-in gun that can hurt armour. */
const gunWork = (world: World, t: Unit): boolean => workOf(world, t) !== null && (weaponOf(t)?.penetration ?? 0) >= CASEMATE.penetration;

/** Target score of tank `u` for `t`: a casemate from its blind arc rather than into its embrasure. */
export function casemateBias(world: World, u: Unit, t: Unit): number {
  if (!LADDER_AB.on || !t.fixed || u.def.kind !== 'vehicle' || !gunWork(world, t)) return 0;
  return garrisonBlind(t, u.pos) ? CASEMATE.blindBonus : -CASEMATE.frontPenalty;
}

const SC: Unit[] = [];
/** Nearest known casemate that has `u` in its arc and range. */
function inArcOf(world: World, u: Unit): Unit | null {
  let best: Unit | null = null;
  let bd = Infinity;
  for (const t of world.spatial.queryOwners(u.pos.x, u.pos.z, CASEMATE.lookM, hostileMask(world, u.owner), SC)) {
    if (!t.fixed || t.hp <= 0 || !gunWork(world, t) || !world.knows(u.owner, t) || garrisonBlind(t, u.pos)) continue;
    const d = dist(t.pos, u.pos);
    if (d <= weaponOf(t)!.range * CASEMATE.rangeK && d < bd) { bd = d; best = t; }
  }
  return best;
}

/** Nearer of the two points beside the casemate just inside its blind arc, or null (none reachable, or too far round). */
export function blindSpot(world: World, u: Unit, t: Unit): V2 | null {
  const g = garrisonOf(t);
  if (!g) return null;
  const off = Math.PI - (g.def.blind_rear_deg * DEG) / 2 + CASEMATE.insideDeg * DEG;
  const r = Math.max(CASEMATE.minM, (u.primary?.range ?? 200) * CASEMATE.standK);
  let best: V2 | null = null;
  let bd: number = CASEMATE.detourM;
  for (const side of [1, -1]) {
    const a = g.fort.facing + side * off;
    const s = standPoint(world, u, { x: g.fort.pos.x + Math.cos(a) * r, z: g.fort.pos.z + Math.sin(a) * r }, { withinM: 30 });
    const d = dist(s.point, u.pos);
    if (s.verdict === 'unreachable' || !garrisonBlind(t, s.point) || d >= bd) continue;
    bd = d;
    best = s.point;
  }
  return best;
}

interface Turn { dest: V2; until: number }
const turns = new WeakMap<Unit, Turn>();
const tried = new WeakMap<Unit, number>();

/** Tank hook (tacticsUnit): in a casemate's arc it drives round to the blind side. True while it does. */
export function roundCasemate(world: World, u: Unit): boolean {
  if (!LADDER_AB.on || !isTank(u)) return false;
  const go = turns.get(u);
  if (go && world.time < go.until && dist(u.pos, go.dest) > 8) {
    moveTo(world, u, go.dest);
    u.status = 'status.maneuver';
    return true;
  }
  turns.delete(u);
  if (world.time - (tried.get(u) ?? -1e9) < CASEMATE.retryS) return false;
  const t = inArcOf(world, u);
  if (!t) return false;
  tried.set(u, world.time);
  const dest = blindSpot(world, u, t);
  if (!dest) return false;
  turns.set(u, { dest, until: world.time + CASEMATE.driveS });
  moveTo(world, u, dest);
  u.status = 'status.maneuver';
  return true;
}
