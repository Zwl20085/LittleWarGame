import { DISPERSE, formationOf } from './formationTable';
import type { Objective, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 crowding round 5 (item 2): garrison posts dealt across the settlement and its edge.
 *
 * Diagnosis (.probe/5.1/crowd/dump_s7_t1209.json, r5/garr.py): faction 3's garrison of a town (r 95 m)
 * stood as 19-21 squads inside one 40 m disc. Every member's post was drawn on one ring of
 * max(25, objective radius x 0.55) = 25-29 m round the centre, at a hashed angle within +-1.1 rad of the
 * threat bearing (an arc of ~55 m for twenty squads), and formation.spreadPoint kept a post as it was
 * when it fell within DISPERSE.postM of a friendly work (the garrison's own sandbags and approach trench).
 *
 * Now each member takes the first free slot, in dealing order, of a fixed layout: rings at shares of the
 * settlement radius (crews: the edge ring first), slots at the class gap (town floor inside the
 * settlement, the full minimum gap on the edge ring), alternating out from the threat bearing; a slot is
 * free when no garrison mate's post lies within `freeShare` of the gap. Chosen once per assignment.
 */
export const GARRISON_POSTS = {
  /** Ring radii as shares of the settlement radius (map town r); the last ring is the edge (+ edgePadM). */
  ringShares: [0.35, 0.65, 1] as readonly number[],
  edgePadM: 10,
  /** Arc half-width round the threat bearing (rad) on the first pass; a second pass uses the full circle. */
  halfArc: 1.6,
  /** A slot is taken when a mate's post is within this share of the slot gap. */
  freeShare: 0.8,
  /** A settlement centre matches a map town within this (m). */
  townMatchM: 25,
} as const;

/** Radius of the settlement round objective `o` (map town r, else the objective radius / 0.55). */
function settlementR(world: World, o: Objective): number {
  for (const t of world.map.towns) if (Math.abs(t.x - o.pos.x) < GARRISON_POSTS.townMatchM && Math.abs(t.z - o.pos.z) < GARRISON_POSTS.townMatchM) return t.r;
  return o.radius / 0.55;
}

/** Posts already held by `u`'s garrison mates at `o`. */
function matePosts(world: World, u: Unit, o: Objective): V2[] {
  const out: V2[] = [];
  for (const m of world.unitsOf(u.owner)) {
    if (m.id !== u.id && m.hp > 0 && m.opRole === 'garrison' && m.opObjective === o.id && m.opTarget) out.push(m.opTarget);
  }
  return out;
}

interface Ring { readonly r: number; readonly gap: number }

/** Rings in dealing order for `u` (crews man the edge first). */
function ringsFor(u: Unit, R: number): Ring[] {
  const row = formationOf(u);
  const town = row.lateralM * DISPERSE.townGapShare;
  const shares = GARRISON_POSTS.ringShares;
  const rings = shares.map((s, i): Ring => (i === shares.length - 1 ? { r: R * s + GARRISON_POSTS.edgePadM, gap: row.minGapM } : { r: Math.max(row.minGapM, R * s), gap: town }));
  return u.def.kind === 'crew' ? [rings[rings.length - 1], ...rings.slice(0, -1)] : rings;
}

/** Slot k (0, +1, -1, +2, ...) of a ring, or null past the arc. */
function ringSlot(c: V2, ring: Ring, bearing: number, k: number, halfArc: number): V2 | null {
  const step = ring.gap / ring.r;
  const n = Math.ceil(k / 2) * (k % 2 === 1 ? 1 : -1);
  const a = n * step;
  if (Math.abs(a) > halfArc) return null;
  return { x: c.x + Math.cos(bearing + a) * ring.r, z: c.z + Math.sin(bearing + a) * ring.r };
}

/** Where a raw slot ends up once the caller snaps and spreads it (identity: the raw layout). */
export type PostFinish = (raw: V2) => V2;

const rawPost: PostFinish = (p) => p;

/**
 * The post for garrison member `u` of objective `o` facing `bearing`: the first slot of the layout that
 * no mate holds, passed through `finish` (the caller's snap to open ground and spread). A slot counts as
 * free only when both the raw slot and its finished spot keep `freeShare` of the gap from every mate's
 * post. 5.1 fix: the free test saw only the raw slot, so a slot the spread had moved off (mates walking
 * in from afar are not in spreadPoint's neighbour scan) stayed "free" and was dealt again, and the same
 * spread put the next squad on the very same spot (seed 7 garrison test: four squads at one point).
 * Falls back to the first edge slot when every slot is taken.
 */
export function garrisonPost(world: World, u: Unit, o: Objective, bearing: number, finish: PostFinish = rawPost): V2 {
  const R = settlementR(world, o);
  const mates = matePosts(world, u, o);
  const rings = ringsFor(u, R);
  for (const halfArc of [GARRISON_POSTS.halfArc, Math.PI]) {
    for (const ring of rings) {
      const lim = ring.gap * GARRISON_POSTS.freeShare;
      const clear = (q: V2): boolean => mates.every((m) => dist(m, q) >= lim);
      for (let k = 0; ; k++) {
        const p = ringSlot(o.pos, ring, bearing, k, halfArc);
        if (!p) break;
        if (!clear(p)) continue;
        const post = finish(p);
        if (post === p || clear(post)) return post;
      }
    }
  }
  const edge = rings[u.def.kind === 'crew' ? 0 : rings.length - 1];
  return finish(ringSlot(o.pos, edge, bearing, 0, Math.PI) ?? o.pos);
}
