import { digLineOf } from './fortplans';
import { FIELDWORKS_TABLE } from './fieldworksTable';
import { STRUCT, structureSlots } from './structures';
import { POST_SHARE_AB, sharedPosts } from './trenchPosts';
import { bayPoints, trenchPieces, trenchSlotsForLine } from './trenchSlots';
import type { Faction, Front, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 squads stand in their front's trench (fronts.ts planFront, one call; replaces its manWorks
 * call). A front holding a line — an ordered line, or the dig line of a front holding by posture / mode (any order kind)
 * (fortplans.digLineOf) — gives its foot squads the trench slots along it: at most one per
 * squad, spaced at the infantry interval (trenchSlots.trenchSlotsForLine), nearest squad per slot,
 * line riflemen first (FIELDWORKS_TABLE.bayFirst; engineers and the commander never: bayNever).
 * Buildings on an ordered line are still manned first (as frontSpear.manWorks did).
 * The slots lie on the trench axis, so the dispersal keeps them as manning posts (formation.ts).
 */
export function manFrontLine(world: World, f: Faction, s: Front, liners: Unit[], slots: Record<number, V2>, ordered: boolean): void {
  const line = ordered ? s.line : digLineOf(world, s);
  if (!line) return;
  const T = FIELDWORKS_TABLE;
  // A squad standing in a trench bay (fortId set by movement.ts updateGarrison) is still a candidate: it
  // keeps its bay (nearest pair). 5.1: excluding it reverted its slot, it walked off, lost the fort
  // and got the bay back next pass (a 10 s cycle of squads walking out of their trench and back).
  const footAll = liners.filter((u) => u.def.kind === 'infantry' && (u.fortId === null || world.fortById(u.fortId)?.kind === 'trench'));
  const foot = footAll.filter((u) => !T.bayNever.includes(u.def.id));
  const used = new Set<number>();
  if (ordered) {
    const bld = structureSlots(world, f.id, line.a, line.b, STRUCT.zoneSlotM).filter((p) => p.kind !== 'trench' && !p.taken);
    assignNearest(bld.map((p) => p.pos), footAll, used, slots);
  }
  // Every spaced post on the line (not just the middle n): squads man the stretch where they stand (canMan).
  const bays = foot.some((u) => !used.has(u.id)) ? trenchSlotsForLine(world, f.id, line.a, line.b, Number.MAX_SAFE_INTEGER, undefined, true).map((p) => p.pos) : [];
  // 5.1: not the bays another front of the side holds (two fronts on one line shared every bay).
  const posts = POST_SHARE_AB.line ? sharedPosts(world, f, s, bays) : bays;
  const first = foot.filter((u) => T.bayFirst.includes(u.def.id));
  const ok = (u: Unit, p: V2): boolean => canMan(s, u, p);
  const taken = assignNearest(posts, first, used, slots, ok);
  assignNearest(posts.filter((_, i) => !taken.has(i)), foot, used, slots, ok);
}

/**
 * 5.1 (seed 7: most squads with a bay post were 60 m to over 200 m from it, still coming up): a bay
 * post goes only to a squad that can use it now — standing within `postReachM` of it, already in a
 * work, or holding that post since the last think and within `keepReachM` (it is on its way in). A
 * squad further off keeps its normal line slot until it comes up.
 */
export const TRENCH_MANNING = { postReachM: 60, keepReachM: 120 } as const;

function canMan(s: Front, u: Unit, post: V2): boolean {
  if (u.fortId !== null) return true;
  const d = dist(u.pos, post);
  if (d <= TRENCH_MANNING.postReachM) return true;
  const prev = s.slots[u.id];
  return !!prev && dist(prev, post) <= FIELDWORKS_TABLE.inTrenchM && d <= TRENCH_MANNING.keepReachM;
}

/**
 * Posts to squads by global nearest pairs (shortest post–slot distance first; ties: post order,
 * then lower unit id): a squad standing on a post keeps it every think. Post-by-post nearest let a
 * squad walking along the line to its bay be taken for a nearer post on the way, so the slots
 * churned and the squads walked up and down the trench (r4 staged held front). Returns the indices
 * of the posts filled; `slots` gets them, `used` the squads. `ok`: may this squad take this post.
 */
function assignNearest(posts: readonly V2[], free: readonly Unit[], used: Set<number>, slots: Record<number, V2>, ok: (u: Unit, p: V2) => boolean = () => true): Set<number> {
  const pairs: { i: number; u: Unit; d: number }[] = [];
  // 5.1 crowding round: measured from the squad's own line slot (held stable by frontslots.stableAlong),
  // or from where it stands when it is already in a work. From where it stood, a bay finishing anywhere
  // on the line re-paired squads walking up from behind: line slots jumped 150-260 m (a squad already at
  // its slot walked off again) and the defend line never settled.
  const from = (u: Unit): V2 => (u.fortId !== null ? u.pos : slots[u.id] ?? u.pos);
  for (let i = 0; i < posts.length; i++) for (const u of free) if (!used.has(u.id) && ok(u, posts[i])) pairs.push({ i, u, d: dist(from(u), posts[i]) });
  pairs.sort((p, q) => p.d - q.d || p.i - q.i || p.u.id - q.u.id);
  const taken = new Set<number>();
  for (const { i, u } of pairs) {
    if (taken.has(i) || used.has(u.id)) continue;
    taken.add(i);
    used.add(u.id);
    slots[u.id] = { ...posts[i] };
  }
  return taken;
}

/**
 * 5.1 (seed 7 bay chain: of 611 squad-samples with a slot on a finished bay only 110 stood in it — the
 * holding squad took a cover spot near its slot, behavior.slotCover): the centre of a finished trench
 * bay of `owner` that `slot` lies on (within FIELDWORKS_TABLE.inTrenchM), or null. A squad with such a
 * slot goes to the bay itself and stays: the bay is its cover.
 */
export function finishedBayAt(world: World, owner: number, slot: V2): V2 | null {
  const r = FIELDWORKS_TABLE.inTrenchM;
  for (const f of trenchPieces(world)) {
    if (f.owner !== owner || f.progress < 1) continue;
    const reach = dist(f.start!, f.end!) / 2 + r;
    if (Math.abs((f.start!.x + f.end!.x) / 2 - slot.x) > reach || Math.abs((f.start!.z + f.end!.z) / 2 - slot.z) > reach) continue;
    for (const p of bayPoints(f)) if (dist(p, slot) <= r) return p;
  }
  return null;
}
