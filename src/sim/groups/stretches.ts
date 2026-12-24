import { dist, type V2 } from '../vec';

/**
 * 6.0 THE STRETCHES OF THE LINE AS LASTING OBJECTS (docs/ARCHITECTURE_6.md 3.2). The line is cut anew every few
 * seconds (sectors.recut) and the pieces get new numbers; the force plan must not lose its tasks with them. A new
 * cut is MATCHED to the stretches that exist by the ground they share: the piece that shares most with a stretch is
 * that stretch and keeps its id. Split and merge are events the plan is told. Pure.
 */
export interface Cut { a: V2; b: V2; facing: number }
export interface StretchRec { id: number; a: V2; b: V2; facing: number }
export interface StretchBook { seq: number; list: StretchRec[] }
export type StretchEvent = { kind: 'new' | 'gone'; id: number } | { kind: 'split'; from: number; to: number } | { kind: 'merge'; from: number; into: number };
export const newStretchBook = (): StretchBook => ({ seq: 1, list: [] });

/** Two pieces lie on the same ground only when one's middle is this near the other's line (m). Geometry, not a wait. */
const SAME_GROUND_M = 300;

/** Metres of `p` that lie along `q` (0: other ground). */
export function shared(p: Cut, q: Cut): number {
  const len = dist(q.a, q.b);
  const pm = { x: (p.a.x + p.b.x) / 2, z: (p.a.z + p.b.z) / 2 };
  if (len < 1) return dist(pm, q.a) <= SAME_GROUND_M ? 1 : 0;
  const ux = (q.b.x - q.a.x) / len;
  const uz = (q.b.z - q.a.z) / len;
  const t = (v: V2): number => (v.x - q.a.x) * ux + (v.z - q.a.z) * uz;
  if (Math.abs((pm.x - q.a.x) * -uz + (pm.z - q.a.z) * ux) > SAME_GROUND_M) return 0;
  const lo = Math.max(0, Math.min(t(p.a), t(p.b)));
  const hi = Math.min(len, Math.max(t(p.a), t(p.b)));
  // (a piece of no length inside the other shares a token metre)
  return hi > lo ? hi - lo : hi === lo && dist(p.a, p.b) < 1 ? 1 : 0;
}

/** Brings the book up to the new cut. Returns the stretch id of every piece, in the pieces' order, and what happened. */
export function matchStretches(book: StretchBook, cuts: readonly Cut[]): { ids: number[]; events: StretchEvent[] } {
  const events: StretchEvent[] = [];
  const ids: number[] = cuts.map(() => 0);
  const best = cuts.map((c) => {
    let r: StretchRec | null = null;
    let most = 0;
    for (const s of book.list) { const m = shared(c, s); if (m > most + 1e-6) { most = m; r = s; } }
    return { r, most };
  });
  for (const s of book.list) {
    let heir = -1;
    cuts.forEach((_, i) => { if (best[i].r === s && (heir < 0 || best[i].most > best[heir].most + 1e-6)) heir = i; });
    if (heir >= 0) ids[heir] = s.id;
  }
  cuts.forEach((_, i) => {
    if (ids[i] !== 0) return;
    ids[i] = book.seq++;
    events.push(best[i].r ? { kind: 'split', from: best[i].r!.id, to: ids[i] } : { kind: 'new', id: ids[i] });
  });
  for (const s of book.list) {
    if (ids.includes(s.id)) continue;
    let into = -1;
    let most = 0;
    cuts.forEach((c, i) => { const m = shared(s, c); if (m > most + 1e-6) { most = m; into = i; } });
    events.push(into >= 0 ? { kind: 'merge', from: s.id, into: ids[into] } : { kind: 'gone', id: s.id });
  }
  book.list = cuts.map((c, i) => ({ id: ids[i], a: { ...c.a }, b: { ...c.b }, facing: c.facing }));
  return { ids, events };
}
