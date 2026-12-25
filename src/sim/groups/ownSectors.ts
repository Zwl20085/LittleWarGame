import type { Area } from './contracts';
import { dist, type V2 } from '../vec';

/**
 * 6.0 EVERY GROUP ON THE LINE OWNS ITS SECTOR (docs/ARCHITECTURE_6.md 3.2). Pure: no World.
 *
 * The line is an ordered run of pieces (the cut's stretches, each with the worth it asks for: its floor, or its hold
 * where it is attacked). The groups that hold it stand on it side by side, in the order in which they stand. Each owns
 * the ground between two boundaries; a group's task is its sector, one task for as long as it holds the line. What the
 * cut of the line does (a stretch more, a stretch less, another number) moves no task: only the boundaries move, and
 * they move
 *   - toward the EQUAL LOAD between neighbours (the load of a sector over its group's worth),
 *   - by WHOLE LANES (`LANE_M`, the width one squad stands on) and never by less,
 *   - and NOT AT ALL beside a group in contact: no ground is given to a group that fights, and none is taken from
 *     under it — except by a group that COMES to the line beside it, which takes over an end of its sector, up to
 *     its middle at most (the help a sector in contact gets is a neighbour more, not a wider or a narrower order).
 * A sector appears when a group comes to the line and goes when it leaves (the two events at which a boundary is
 * new); a quiet run is one group's long sector; an attacked stretch is a mark on the sector it lies in.
 */
export const LANE_M = 30;

export interface LinePiece { id: number; a: V2; b: V2; depthM: number; facing: number; /** The worth this piece asks for. */ load: number; attacked?: boolean }
export interface Holder { id: number; weight: number; /** In contact: its sector does not grow. */ contact?: boolean; /** Where it comes to the line (read only at the look it is new on it). */ at: V2 }
/** Plain data (it travels in the save): the middle of each holder's sector, and the place of each boundary between two neighbours. */
export interface OwnMemory { mids: Record<number, V2>; cuts: Record<string, V2>; /** The width at which a sector was last judged too wide to stand on (judged again when it changed by a lane). */ wide?: Record<number, { len: number; screen: boolean; /** The kind it was last given (kept while it is in contact). */ kind?: 'hold' | 'screen' }> }
export const newOwnMemory = (): OwnMemory => ({ mids: {}, cuts: {} });
export interface OwnSector { group: number; fromM: number; toM: number; area: Area; facing: number; load: number; attacked: boolean; pieces: number[] }

interface Run { at: number[]; total: number }
const runOf = (line: readonly LinePiece[]): Run => { const at = [0]; for (const p of line) at.push(at[at.length - 1] + dist(p.a, p.b)); return { at, total: at[at.length - 1] }; };
const pointAt = (line: readonly LinePiece[], r: Run, x: number): V2 => {
  const c = Math.max(0, Math.min(r.total, x));
  let i = 0;
  while (i < line.length - 1 && r.at[i + 1] < c) i++;
  const len = Math.max(1e-9, r.at[i + 1] - r.at[i]);
  const u = (c - r.at[i]) / len;
  return { x: line[i].a.x + (line[i].b.x - line[i].a.x) * u, z: line[i].a.z + (line[i].b.z - line[i].a.z) * u };
};
/** The place on the line nearest to `p`, in metres along it. */
export const alongLine = (line: readonly LinePiece[], p: V2): number => {
  const r = runOf(line);
  let best = 0;
  let bd = Infinity;
  line.forEach((s, i) => {
    const len = Math.max(1e-9, dist(s.a, s.b));
    const u = Math.max(0, Math.min(1, ((p.x - s.a.x) * (s.b.x - s.a.x) + (p.z - s.a.z) * (s.b.z - s.a.z)) / (len * len)));
    const d = Math.hypot(p.x - (s.a.x + (s.b.x - s.a.x) * u), p.z - (s.a.z + (s.b.z - s.a.z) * u));
    if (d < bd - 1e-6) { bd = d; best = r.at[i] + u * len; }
  });
  return best;
};

/** How far `p` is from the line. */
export const offLine = (line: readonly LinePiece[], p: V2): number => {
  let bd = Infinity;
  for (const s of line) {
    const len = Math.max(1e-9, dist(s.a, s.b));
    const u = Math.max(0, Math.min(1, ((p.x - s.a.x) * (s.b.x - s.a.x) + (p.z - s.a.z) * (s.b.z - s.a.z)) / (len * len)));
    bd = Math.min(bd, Math.hypot(p.x - (s.a.x + (s.b.x - s.a.x) * u), p.z - (s.a.z + (s.b.z - s.a.z) * u)));
  }
  return bd;
};

/**
 * The sectors of `holders` on `line`. `m` is read and written (only the entries of these holders). The pieces must be
 * given in their order along the line, each beginning where the one before ends (the caller turns them). `kept`: the
 * holders that stood on this line at the last look (the others are new on it).
 */
export function dealSectors(line: readonly LinePiece[], holders: readonly Holder[], m: OwnMemory, kept: ReadonlySet<number>): OwnSector[] {
  if (line.length === 0 || holders.length === 0) return [];
  const r = runOf(line);
  const by = new Map(holders.map((h) => [h.id, h]));
  // THE ORDER is the order in which they stand: who stood on the line, at the middle of his sector; who is new, where he comes to it
  const where = new Map<number, number>();
  for (const h of holders) where.set(h.id, alongLine(line, kept.has(h.id) && m.mids[h.id] ? m.mids[h.id] : h.at));
  const order = holders.map((h) => h.id).sort((p, q) => where.get(p)! - where.get(q)! || (kept.has(p) ? 0 : 1) - (kept.has(q) ? 0 : 1) || p - q);
  // (what each had: between the boundaries it shared with the neighbours it has now, as far as those stand)
  const cutOf = (a: number, b: number): number | undefined => { const p = kept.has(a) && kept.has(b) ? m.cuts[`${a}-${b}`] : undefined; return p ? alongLine(line, p) : undefined; };
  // THE EQUAL LOAD: boundary i lies where the load before it is the share of the worth before it
  const loads = line.map((p) => Math.max(0, p.load));
  const all = loads.reduce((x, y) => x + y, 0);
  const dens = line.map((p, i) => (all > 0 ? loads[i] : dist(p.a, p.b)));
  const sum = dens.reduce((x, y) => x + y, 0);
  const atLoad = (q: number): number => {
    let acc = 0;
    for (let i = 0; i < line.length; i++) {
      if (acc + dens[i] >= q - 1e-9) { const u = dens[i] > 0 ? (q - acc) / dens[i] : 0; return r.at[i] + Math.max(0, Math.min(1, u)) * (r.at[i + 1] - r.at[i]); }
      acc += dens[i];
    }
    return r.total;
  };
  const worth = order.map((id) => Math.max(1e-6, by.get(id)!.weight));
  const worthAll = worth.reduce((x, y) => x + y, 0);
  const lanes = (x: number): number => Math.round(x / LANE_M) * LANE_M;
  const want: number[] = [];
  const stands: boolean[] = [];
  let before = 0;
  for (let i = 0; i < order.length - 1; i++) {
    before += worth[i];
    const target = atLoad((sum * before) / worthAll);
    const L = by.get(order[i])!;
    const R = by.get(order[i + 1])!;
    const old = cutOf(L.id, R.id);
    let x: number;
    if (old !== undefined) {
      // (a boundary that stands goes toward the equal load by whole lanes; beside a group in contact it stands)
      stands.push(!!L.contact || !!R.contact);
      x = stands[i] ? old : old + Math.trunc((target - old) / LANE_M) * LANE_M;
    } else {
      // (A NEW BOUNDARY — somebody came to the line or left it: on a lane, and not beyond the middle of a neighbour
      // in contact that stood here before: he keeps the half of his ground he stands on, whoever comes beside him)
      stands.push(false);
      x = lanes(target);
      if (L.contact && kept.has(L.id)) x = Math.min(x, lanes(where.get(L.id)!));
      if (R.contact && kept.has(R.id)) x = Math.max(x, lanes(where.get(R.id)!));
    }
    want.push(x);
  }
  // (in their order, and none past a boundary that stands: a lane is left to whoever lies between)
  const cuts: number[] = [0];
  for (let i = 0; i < want.length; i++) {
    let x = want[i];
    if (!stands[i]) {
      for (let k = i + 1; k < want.length; k++) if (stands[k]) { x = Math.min(x, want[k] - (k - i) * LANE_M); break; }
      for (let k = i - 1; k >= 0; k--) if (stands[k]) { x = Math.max(x, want[k] + (i - k) * LANE_M); break; }
    }
    cuts.push(Math.max(cuts[i], Math.min(r.total, x)));
  }
  cuts.push(r.total);
  // (nobody is left without ground: a sector squeezed to nothing takes one lane from the far side)
  for (let i = order.length - 1; i >= 1; i--) if (cuts[i + 1] - cuts[i] < LANE_M && cuts[i] - cuts[i - 1] > 2 * LANE_M) cuts[i] = Math.max(cuts[i - 1] + LANE_M, cuts[i + 1] - LANE_M);
  for (const id of order) for (const k of Object.keys(m.cuts)) if (k.startsWith(`${id}-`) || k.endsWith(`-${id}`)) delete m.cuts[k];
  for (let i = 0; i < order.length - 1; i++) m.cuts[`${order[i]}-${order[i + 1]}`] = pointAt(line, r, cuts[i + 1]);
  order.forEach((id, i) => { m.mids[id] = pointAt(line, r, (cuts[i] + cuts[i + 1]) / 2); });
  return order.map((id, i) => {
    const from = cuts[i];
    const to = cuts[i + 1];
    const a = pointAt(line, r, from);
    const b = pointAt(line, r, to);
    const len = Math.max(1e-9, dist(a, b));
    let dev = 0;
    let depth = 0;
    let fx = 0;
    let fz = 0;
    let load = 0;
    let attacked = false;
    const pieces: number[] = [];
    line.forEach((p, k) => {
      const lo = Math.max(from, r.at[k]);
      const hi = Math.min(to, r.at[k + 1]);
      if (hi - lo <= 1e-6 && !(to - from <= 1e-6 && from >= r.at[k] && from <= r.at[k + 1])) return;
      pieces.push(p.id);
      depth = Math.max(depth, p.depthM);
      const part = Math.max(0, hi - lo);
      fx += Math.cos(p.facing) * Math.max(1, part);
      fz += Math.sin(p.facing) * Math.max(1, part);
      load += loads[k] * (part / Math.max(1e-9, r.at[k + 1] - r.at[k]));
      if (p.attacked) attacked = true;
      // (how far the line bends away from the sector's chord inside it)
      for (const q of [pointAt(line, r, lo), pointAt(line, r, hi)]) dev = Math.max(dev, Math.abs((q.x - a.x) * (b.z - a.z) - (q.z - a.z) * (b.x - a.x)) / len);
    });
    return { group: id, fromM: from, toM: to, area: { a, b, depthM: depth + (dist(a, b) > 1 ? dev : 0) }, facing: Math.atan2(fz, fx), load, attacked, pieces };
  });
}
