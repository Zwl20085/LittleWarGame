import type { Bridge } from './terrain';
import { isFord, type Deck } from './fordDecks';
import { COLUMN } from './formationTable';
import type { V2 } from './vec';

/** 5.1 / 5.2 the geometry of one crossing (a bridge's or a ford's deck, fordDecks.ts): shared by deckLane.ts and deckTraffic.ts. */
export const DECK_LANE = {
  /** Farthest a foot unit's centre may be from the deck's axis over the river (m): its lane + 0.4; vehicles: DECK_TRAFFIC. */
  footM: COLUMN.footLaneM + 0.4,
  vehicleM: 1.5,
  /** A bridge's length covers this much bank at each end (m; terrain.ts: river width + 14), a pontoon's less. */
  bankM: 7,
  pontoonBankM: 3,
  /** The causeway's walkable cells end within this of the axis over the river (m): farther out is not this crossing. */
  causewayM: 12,
  /** A route leg this near the axis at the river's middle crosses this deck (m). */
  reachM: 16,
  /** The two route points stand this far outside the water (m): a unit turns off up to 5 m before a waypoint, and across the other lane if that is still on the deck. */
  mouthM: 12,
  /** In front of the deck's ends, up to the mouth, this far from the axis is the way of those who cross (m). */
  wayM: 6,
  /** The second point on the near bank, this far outside the water (m). */
  edgeM: 1,
  /** Longest sideways correction of one sub-step (m): about a sub-step's walk at the 3.0 movement scale. */
  pushM: 0.45,
  /** A step along water keeps going when its smaller part is at least this share of the larger. */
  slideShare: 0.15,
} as const;

/** A deck with what kind of bridge it is (a ford has none). */
export type AnyDeck = Deck & Pick<Partial<Bridge>, 'kind'>;

/** Half the length over the river. */
export const spanOf = (b: AnyDeck): number => Math.max(2, b.length / 2 - (b.kind === 'pontoon' ? DECK_LANE.pontoonBankM : DECK_LANE.bankM));
export const alongOf = (b: AnyDeck, x: number, z: number): number => (x - b.x) * Math.cos(b.angle) + (z - b.z) * Math.sin(b.angle);
export const acrossOf = (b: AnyDeck, x: number, z: number): number => -(x - b.x) * Math.sin(b.angle) + (z - b.z) * Math.cos(b.angle);
export const deckPoint = (b: AnyDeck, along: number, across: number): V2 => ({
  x: b.x + Math.cos(b.angle) * along - Math.sin(b.angle) * across,
  z: b.z + Math.sin(b.angle) * along + Math.cos(b.angle) * across,
});

/** On the causeway of `b`, over the river. */
export const overRiver = (b: AnyDeck, x: number, z: number): boolean =>
  Math.abs(alongOf(b, x, z)) <= spanOf(b) && Math.abs(acrossOf(b, x, z)) <= DECK_LANE.causewayM;

/** On the deck of `b` or in front of its ends, where all who cross walk: whoever stands there is in their way. */
export const onWay = (b: AnyDeck, x: number, z: number): boolean => {
  const along = Math.abs(alongOf(b, x, z));
  return Math.abs(acrossOf(b, x, z)) <= (along <= spanOf(b) ? DECK_LANE.causewayM : DECK_LANE.wayM) && along <= spanOf(b) + DECK_LANE.mouthM;
};

/** A route's crossing of a deck: points from..to-1 lie between the banks; `dir` +1 / -1 along the axis. */
export interface Crossing { readonly from: number; readonly to: number; readonly dir: number; readonly enter: boolean }

/**
 * Where the route start, pts... crosses deck `b`: the leg over the river's middle within `reachM` of the axis, widened to
 * the banks (`e` along the axis from the middle) whatever angle the legs beside it have; or, for a unit already on the
 * deck, the way it leaves. Null = none, or it comes back to the bank it set out from.
 */
export function crossingOf(b: AnyDeck, start: V2, pts: readonly V2[], e: number, reachM: number = DECK_LANE.reachM): Crossing | null {
  const along = (i: number): number => (i < 0 ? alongOf(b, start.x, start.z) : alongOf(b, pts[i].x, pts[i].z));
  const across = (i: number): number => (i < 0 ? acrossOf(b, start.x, start.z) : acrossOf(b, pts[i].x, pts[i].z));
  const standing = overRiver(b, start.x, start.z);
  let mid = -1;
  let dir = 0;
  for (let i = 0; i < pts.length && mid < 0; i++) {
    const a0 = along(i - 1);
    const a1 = along(i);
    if ((a0 < 0) === (a1 < 0)) continue;
    if (Math.abs(across(i - 1) + ((across(i) - across(i - 1)) * a0) / (a0 - a1)) > reachM) continue;
    mid = i;
    dir = a1 > a0 ? 1 : -1;
  }
  if (mid < 0) {
    // Past the middle already: it leaves by the bank its route goes to.
    if (!standing) return null;
    mid = pts.findIndex((_, i) => Math.abs(along(i)) >= e);
    if (mid < 0) return null;
    dir = Math.sign(along(mid));
  }
  let from = mid;
  while (from > 0 && along(from - 1) * dir > -e) from--;
  let to = mid;
  while (to < pts.length && along(to) * dir < e) to++;
  const last = pts.length - 1;
  if (to > last && (along(last) * dir < -spanOf(b) || Math.abs(across(last)) > reachM)) {
    // No point as far as the mouth, and its goal is not on the deck: it is over once off the water, or beside the deck on its way
    // to a goal past the middle (a bank that bends in).
    const past = along(last) * dir >= 0;
    to = mid;
    while (to <= last && along(to) * dir <= spanOf(b) && !(past && Math.abs(across(to)) > reachM)) to++;
    // Else it turned back: a way round a bend of the near bank, no crossing. From the deck it leaves by the bank it came from.
    if (to > last) {
      if (!standing) return null;
      to = mid;
      while (to <= last && along(to) * dir >= -spanOf(b) && Math.abs(across(to)) <= reachM) to++;
      return { from: 0, to, dir: -dir, enter: false };
    }
  }
  return { from, to, dir, enter: !(from === 0 && standing) };
}

export { isFord };
