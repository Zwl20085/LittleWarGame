import { FORMATION } from './formationTable';
import { FIELDWORKS_TABLE } from './fieldworksTable';
import { bayPoints, trenchPieces } from './trenchSlots';
import type { Faction, Front } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 one squad per trench bay across ALL fronts of a side (.probe/5.1/crowd). When a capital is threatened
 * every front is recalled, and each one gave its foot the same finished bays near the HQ
 * (homeSlots.manCapitalTrenches): seed 11 at 1980 s, 77 squads of six fronts had their slots on six bay
 * points (6-15 on each), 101 units within 40 m. Two reasons: no front looked at the bays the others held,
 * and a bay was listed once for every trench piece near it, so even one front put up to three squads on it.
 * formation.disperseSlots keeps manning posts where they are, so nothing spread them afterwards.
 * Now a front takes only bays clear of those the other fronts hold, and of each other, by the infantry
 * formation gap; squads without a bay keep their own ring / line slot, which the dispersal does spread.
 */
export const POST_SHARE = {
  /** Two manned bays of one side are at least this far apart (m): the open-ground gap of the formation table. */
  gapM: FORMATION.infantry.minGapM,
} as const;

/** A/B switches (scripts only): bays round a threatened capital (homeSlots.ts), bays along a front's line (trenchManning.ts). */
export const POST_SHARE_AB = { home: true, line: true };

/**
 * `posts` without repeats and at least `gapM` from the `held` ones and from each other. Posts in `mine`
 * (the front's own squads have them already) are taken first, so a manned bay is not given up for a
 * neighbouring empty one; otherwise the given order decides. Pure.
 */
export function clearPosts(posts: readonly V2[], held: readonly V2[], mine: readonly V2[], gapM: number, sameM: number): V2[] {
  const isMine = (p: V2): boolean => mine.some((m) => dist(m, p) <= sameM);
  const kept: V2[] = [];
  for (const p of [...posts.filter(isMine), ...posts.filter((q) => !isMine(q))]) {
    if (held.every((h) => dist(h, p) >= gapM) && kept.every((k) => dist(k, p) >= gapM)) kept.push(p);
  }
  return kept;
}

/** The slots a front's living units hold now, within `gapM` of one of `posts`. */
function slotsAt(world: World, s: Front, posts: readonly V2[], gapM: number): V2[] {
  const out: V2[] = [];
  for (const key of Object.keys(s.slots)) {
    const u = world.units.get(Number(key));
    if (!u || u.hp <= 0 || u.frontId !== s.id || u.def.kind !== 'infantry') continue;
    const p = s.slots[u.id];
    if (posts.some((q) => dist(p, q) <= gapM)) out.push(p);
  }
  return out;
}

/** The slots among `slots` that lie on a trench bay (an ordinary line slot beside a trench holds no bay). */
function onBays(world: World, slots: readonly V2[]): V2[] {
  if (slots.length === 0) return [];
  const r = FIELDWORKS_TABLE.inTrenchM;
  const bays = trenchPieces(world).flatMap((w) => bayPoints(w));
  return slots.filter((p) => bays.some((b) => Math.abs(b.x - p.x) <= r && Math.abs(b.z - p.z) <= r && dist(b, p) <= r));
}

/** The bay posts front `s` of `f` may man: clear of the bays the side's other fronts hold and of each other. */
export function sharedPosts(world: World, f: Faction, s: Front, posts: readonly V2[]): V2[] {
  if (posts.length === 0) return [];
  const { gapM } = POST_SHARE;
  const others = f.fronts.filter((o) => o !== s).flatMap((o) => slotsAt(world, o, posts, gapM));
  const mine = slotsAt(world, s, posts, FIELDWORKS_TABLE.inTrenchM);
  return clearPosts(posts, onBays(world, others), mine, gapM, FIELDWORKS_TABLE.inTrenchM);
}
