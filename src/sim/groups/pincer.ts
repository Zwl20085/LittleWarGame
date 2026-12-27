import { dist, type V2 } from '../vec';
import type { Area } from './contracts';

/**
 * 6.0 THE PINCER: a part of his line is cut out and destroyed (docs/ARCHITECTURE_6.md 3.2). Pure: places and worths in, shapes out.
 *
 *   the body    who is known to stand before a run of our stretches, from one battle group on to two, one attack's depth from his first men on: a
 *               battle group's worth at least, or a body of men in a place of his. Not whoever stands behind it in depth.
 *   the arms    one on each side, each from the stretch of ours beside the body, in past its flank and round to the junction.
 *   the junction one attack's depth behind his last man of the body, no farther: a ring no wider than he stands.
 *   in time     who is held (one of ours can fire at him) has to break off first; who is not, and could be past the junction before the
 *               slower arm is there, is not counted. What is left must still be the body. So a ring too long to walk is not offered,
 *               and needs no limit in metres.
 *
 * The arms and the men who hold him in front are the whole force: the arms are the ring when they have met.
 */
export interface PincerRules {
  /** A body: a battle group's worth, or so many men in a place of his. */
  groupWorth: number;
  bodyUnits: number;
  /** The depth of the ground an attack takes: how deep the body is, how far beside and behind it the arms go (m). */
  depthM: number;
  /** Two stretches join when their ends are this near (m). */
  besideM: number;
  /** The pace of an arm (m/s), and how much longer a way over the ground is than the straight one. */
  mps: number;
  wayShare: number;
}
export interface PincerStretch { id: number; area: Area; facing: number; /** An arm may set out from it. */ usable: boolean }
export interface PincerFoe { at: V2; worth: number; mps: number; /** The stretch of ours he stands before, and how far before it (m). */ stretch: number; aheadM: number }
export interface PincerShape {
  /** The first stretch the body stands before (its number names the operation), and all of them: they hold him in front. */
  stretch: number;
  pins: number[];
  tails: [V2, V2];
  breaks: [V2, V2];
  junction: V2;
  middle: V2;
  /** Worth of the body that cannot be out before the arms meet. */
  object: number;
  /** The longer arm's way (m, straight), and its time (s). */
  wayM: number;
  shutS: number;
}

const mid = (a: Area): V2 => ({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 });
const joins = (p: Area, q: Area, m: number): boolean => Math.min(dist(p.a, q.a), dist(p.a, q.b), dist(p.b, q.a), dist(p.b, q.b)) <= m;
export function nearestOn(p: V2, a: V2, b: V2): V2 {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / Math.max(1e-9, dx * dx + dz * dz)));
  return { x: a.x + dx * t, z: a.z + dz * t };
}
/** The ring as it is closed: entry, break-in, junction, break-in, entry. */
export const ringOf = (s: Pick<PincerShape, 'tails' | 'breaks' | 'junction'>): V2[] => [s.tails[0], s.breaks[0], s.junction, s.breaks[1], s.tails[1]];

/**
 * `stretches` in the order they lie along the line. From each stretch the run grows by the next that joins it until two battle groups stand
 * before it; of its shapes the one with the most in it for its way is offered.
 */
export function pincerShapes(stretches: readonly PincerStretch[], foes: readonly PincerFoe[], held: (f: PincerFoe) => boolean, places: readonly { pos: V2; r: number }[], rules: PincerRules, onMap: (p: V2) => V2 = (p) => p): PincerShape[] {
  const out: PincerShape[] = [];
  const before = new Map<number, PincerFoe[]>();
  for (const f of foes) if (f.aheadM > 0) { const l = before.get(f.stretch); if (l) l.push(f); else before.set(f.stretch, [f]); }
  const joined = (i: number, j: number): boolean => !!stretches[i] && !!stretches[j] && joins(stretches[i].area, stretches[j].area, rules.besideM);
  for (let i = 1; i < stretches.length - 1; i++) {
    if (!before.has(stretches[i].id) || !joined(i - 1, i) || !stretches[i - 1].usable) continue;
    let best: PincerShape | null = null;
    const known: PincerFoe[] = [];
    for (let j = i; joined(j, j + 1); j++) {
      known.push(...(before.get(stretches[j].id) ?? []));
      const r = shapeOf(stretches.slice(i, j + 1), [stretches[i - 1], stretches[j + 1]], known, held, places, rules, onMap);
      if (r.shape && stretches[j + 1].usable && (!best || r.shape.object / r.shape.wayM > best.object / best.wayM)) best = r.shape;
      if (r.worth >= 2 * rules.groupWorth) break;
    }
    if (best) out.push(best);
  }
  return out;
}

function shapeOf(run: readonly PincerStretch[], beside: readonly [PincerStretch, PincerStretch], known: readonly PincerFoe[], held: (f: PincerFoe) => boolean, places: readonly { pos: V2; r: number }[], rules: PincerRules, onMap: (p: V2) => V2): { worth: number; shape: PincerShape | null } {
  if (known.length < rules.bodyUnits) return { worth: 0, shape: null };
  // (his first men are where a body's worth of them stands, not where a scout does)
  const front = known.map((f) => f.aheadM).sort((p, q) => p - q)[rules.bodyUnits - 1];
  const body = known.filter((f) => f.aheadM <= front + rules.depthM);
  const inPlace = (b: readonly PincerFoe[]): boolean => places.some((p) => b.filter((f) => dist(f.at, p.pos) <= p.r).length >= rules.bodyUnits);
  const isBody = (b: readonly PincerFoe[], v: number): boolean => v >= rules.groupWorth || inPlace(b);
  const worth = body.reduce((n, f) => n + f.worth, 0);
  if (!isBody(body, worth)) return { worth, shape: null };
  // his front: across it, and the way behind him
  const c = run.reduce((n, x) => ({ x: n.x + mid(x.area).x / run.length, z: n.z + mid(x.area).z / run.length }), { x: 0, z: 0 });
  const f = Math.atan2(run.reduce((n, x) => n + Math.sin(x.facing), 0), run.reduce((n, x) => n + Math.cos(x.facing), 0));
  const [ux, uz] = [Math.cos(f), Math.sin(f)];
  const deep = (p: V2): number => (p.x - c.x) * ux + (p.z - c.z) * uz;
  const wide = (p: V2): number => (p.z - c.z) * ux - (p.x - c.x) * uz;
  const at = (d: number, w: number): V2 => onMap({ x: c.x + ux * d - uz * w, z: c.z + uz * d + ux * w });
  const ws = body.map((x) => wide(x.at));
  const ds = body.map((x) => deep(x.at));
  const [w0, w1, d0, d1] = [Math.min(...ws), Math.max(...ws), Math.min(...ds), Math.max(...ds)];
  const breaks: [V2, V2] = [at((d0 + d1) / 2, w0 - rules.depthM), at((d0 + d1) / 2, w1 + rules.depthM)];
  const junction = at(d1 + rules.depthM, (w0 + w1) / 2);
  // an entry on each side, from the stretch beside the body
  const [lo, hi] = wide(mid(beside[0].area)) <= wide(mid(beside[1].area)) ? beside : [beside[1], beside[0]];
  const t0 = nearestOn(breaks[0], lo.area.a, lo.area.b);
  const t1 = nearestOn(breaks[1], hi.area.a, hi.area.b);
  const wayM = Math.max(dist(t0, breaks[0]) + dist(breaks[0], junction), dist(t1, breaks[1]) + dist(breaks[1], junction));
  const shutS = (wayM * rules.wayShare) / Math.max(0.1, rules.mps);
  const caught = body.filter((x) => (dist(x.at, junction) * rules.wayShare) / Math.max(0.1, x.mps) > shutS || held(x));
  const object = caught.reduce((n, x) => n + x.worth, 0);
  if (!isBody(caught, object)) return { worth, shape: null };
  return { worth, shape: { stretch: run[0].id, pins: run.map((x) => x.id), tails: [t0, t1], breaks, junction, middle: at((d0 + d1) / 2, (w0 + w1) / 2), object, wayM, shutS } };
}
