import { DECK_LANE, DECK_LANE_AB } from '../../sim/deckLane';
import { Ground, type Terrain } from '../../sim/terrain';
import { bridgeType, ROAD_HALF, roadLengthAt } from '../water/bridgeLayout';

/**
 * 5.1 the men of a squad stay on the drawn bridge. The sim keeps a squad's centre on the deck (deckLane.ts), but its
 * men are drawn up to ~4 m to either side of it: with two foot lanes the outer files walked on the water beside a
 * truss or timber bridge. A man's place over the river is brought inside the parapets of the bridge type drawn there;
 * one over open water beside a bank is brought back toward his squad. Pure apart from the per-terrain cache.
 */
interface Deck { readonly x: number; readonly z: number; readonly c: number; readonly s: number; readonly span: number; readonly half: number }

export const DECK_MEN = {
  /** Clear of the parapet / kerb (m): half a drawn man. */
  bodyM: 0.4,
  /** A man this far from the axis over the river is still brought onto the deck; farther out he belongs to the bank (m). */
  reachM: 9,
  /** The bridge stands this far onto the bank past the water at each end, as far as its limit holds (m). */
  endM: 3,
  /** A squad farther than this (+ half the bridge) from a deck has nobody on it (m). */
  squadM: 25,
  /** Shares of the way from a squad's centre tried for a man whose place is on open water. */
  pullIn: [0.6, 0.3, 0],
} as const;

const cache = new WeakMap<Terrain, { readonly n: number; readonly decks: readonly Deck[] }>();

/** The road bridges as drawn (pontoons have their own width); rebuilt when a bridge is added. */
function decksOf(t: Terrain): readonly Deck[] {
  const hit = cache.get(t);
  if (hit && hit.n === t.bridges.length) return hit.decks;
  const decks = t.bridges.filter((b) => b.kind !== 'pontoon').map((b) => ({
    x: b.x, z: b.z, c: Math.cos(b.angle), s: Math.sin(b.angle), span: b.length / 2 - DECK_LANE.bankM,
    half: ROAD_HALF[bridgeType(b.length, roadLengthAt(t.def.roads, b.x, b.z))] - DECK_MEN.bodyM,
  }));
  cache.set(t, { n: t.bridges.length, decks });
  return decks;
}

/** The nearest deck a man of a squad at (x, z) can be on (two bridges may stand 35 m apart), or null. */
function nearestDeck(decks: readonly Deck[], x: number, z: number): Deck | null {
  let best: Deck | null = null;
  let bd = Infinity;
  for (const d of decks) {
    const dd = (d.x - x) ** 2 + (d.z - z) ** 2;
    if (dd < bd && dd < (d.span + DECK_MEN.squadM) ** 2) { best = d; bd = dd; }
  }
  return best;
}

/** Bring the first `n` places (x, z pairs) of a squad at (x, z) onto the deck or the bank. Mutates `places` (per-frame scratch). */
export function keepMenOnDeck(t: Terrain, x: number, z: number, places: Float32Array, n: number): void {
  if (!DECK_LANE_AB.on) return;
  const deck = nearestDeck(decksOf(t), x, z);
  if (!deck) return;
  for (let k = 0; k < n; k++) {
    const dx = places[k * 2] - deck.x;
    const dz = places[k * 2 + 1] - deck.z;
    const along = dx * deck.c + dz * deck.s;
    const across = -dx * deck.s + dz * deck.c;
    if (Math.abs(along) <= deck.span + DECK_MEN.endM && Math.abs(across) <= DECK_MEN.reachM) {
      const by = Math.max(-deck.half, Math.min(deck.half, across)) - across;
      places[k * 2] -= deck.s * by;
      places[k * 2 + 1] += deck.c * by;
    } else if (t.groundAt(places[k * 2], places[k * 2 + 1]) === Ground.Water) {
      const mx = places[k * 2] - x;
      const mz = places[k * 2 + 1] - z;
      const share = DECK_MEN.pullIn.find((q) => t.groundAt(x + mx * q, z + mz * q) !== Ground.Water) ?? 0;
      places[k * 2] = x + mx * share;
      places[k * 2 + 1] = z + mz * share;
    }
  }
}
