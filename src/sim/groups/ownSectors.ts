import type { Area } from './contracts';
import { dist, type V2 } from '../vec';

/**
 * 6.0 EVERY GROUP ON THE LINE OWNS ITS SECTOR (docs/ARCHITECTURE_6.md 3.2). Pure: no World.
 *
 * The line is an ordered run of pieces (the cut's stretches, each with the worth it asks for: its floor, or its hold
 * where it is attacked). The groups that hold it stand on it side by side. Each owns the ground between two ends; a
 * group's task is its sector, one task for as long as it holds the line.
 *
 * WHERE A HOLDER STANDS IS A FACT, not a share that is dealt again: his two ends are kept as places on the ground and
 * found again on the line as it is cut now. They move only
 *   - when the line itself moves under them (the ends go with it),
 *   - when the ground beside him is left (a neighbour went, the line grew): the two who lie beside the gap close it, so
 *     that both carry a like load on their worth; a group in contact takes none of it while the other is not,
 *   - when a group COMES to the line: it takes over an end of the nearest sector that carries more load on its worth than
 *     its row does on the whole (a group in contact keeps the half it stands on).
 * An uneven load moves nobody: its answer is one fresh group at the weak place. (Before, every boundary went toward the
 * equal load of the whole chain at every look; each stretch that was attacked or quiet again shifted everybody.)
 * A quiet run is one group's long sector; an attacked stretch is a mark on the sector it lies in.
 */
export const LANE_M = 30;

export interface LinePiece { id: number; a: V2; b: V2; depthM: number; facing: number; /** The worth this piece asks for. */ load: number; attacked?: boolean }
export interface Holder { id: number; weight: number; /** In contact: its sector does not grow. */ contact?: boolean; /** Where it comes to the line (read only at the look it is new on it). */ at: V2; /** New on the line: the pieces it comes to help (none given: all). */ pieces?: ReadonlySet<number> }
/** Plain data (it travels in the save): the middle of each holder's sector, and its two ends. */
export interface OwnMemory { mids: Record<number, V2>; ends: Record<number, { a: V2; b: V2 }>; /** The width at which a sector was last judged too wide to stand on (judged again when it changed by a lane). */ wide?: Record<number, { len: number; screen: boolean; /** The kind it was last given (kept while it is in contact). */ kind?: 'hold' | 'screen' }> }
export const newOwnMemory = (): OwnMemory => ({ mids: {}, ends: {} });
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
  // the load along the line (nothing asked for anywhere: its length)
  const loads = line.map((p) => Math.max(0, p.load));
  const dens = loads.some((x) => x > 0) ? loads : line.map((p) => dist(p.a, p.b));
  const loadTo = (x: number): number => { let n = 0; for (let i = 0; i < line.length; i++) n += dens[i] * Math.max(0, Math.min(1, (x - r.at[i]) / Math.max(1e-9, r.at[i + 1] - r.at[i]))); return n; };
  const atLoad = (q: number): number => {
    let acc = 0;
    for (let i = 0; i < line.length; i++) {
      if (acc + dens[i] >= q - 1e-9) { const u = dens[i] > 0 ? (q - acc) / dens[i] : 0; return r.at[i] + Math.max(0, Math.min(1, u)) * (r.at[i + 1] - r.at[i]); }
      acc += dens[i];
    }
    return r.total;
  };
  const worth = (id: number): number => Math.max(1e-6, by.get(id)!.weight);
  const contact = (id: number): boolean => !!by.get(id)!.contact;
  /** The place between `from` and `to` where two groups carry a like load on their worth. */
  const evenAt = (from: number, to: number, p: number, q: number): number => { const a = loadTo(from); return Math.max(from, Math.min(to, atLoad(a + ((loadTo(to) - a) * worth(p)) / (worth(p) + worth(q))))); };
  const lanes = (x: number): number => Math.round(x / LANE_M) * LANE_M;
  // WHO STOOD ON THE LINE: his ends on it as it is now. (Whose ground is gone comes to it anew, beside where he was)
  const on: { id: number; from: number; to: number }[] = [];
  const fresh: number[] = [];
  for (const h of holders) {
    const e = kept.has(h.id) ? m.ends[h.id] : undefined;
    const p = e ? alongLine(line, e.a) : 0;
    const q = e ? alongLine(line, e.b) : 0;
    if (e && Math.abs(q - p) >= LANE_M) on.push({ id: h.id, from: Math.min(p, q), to: Math.max(p, q) });
    else fresh.push(h.id);
  }
  on.sort((p, q) => p.from + p.to - q.from - q.to || p.id - q.id);
  if (on.length === 0) {
    // (nobody stood here: the first deal, in the order in which they come to it, at the equal load, on lanes)
    const where = new Map(holders.map((h) => [h.id, alongLine(line, h.at)]));
    fresh.sort((p, q) => where.get(p)! - where.get(q)! || p - q);
    const all = fresh.reduce((n, id) => n + worth(id), 0);
    let before = 0;
    let from = 0;
    fresh.forEach((id, i) => {
      before += worth(id);
      const to = i === fresh.length - 1 ? r.total : Math.max(from, Math.min(r.total, lanes(atLoad((loadTo(r.total) * before) / all))));
      on.push({ id, from, to });
      from = to;
    });
  } else {
    // (the ground beside somebody was left, or two ends lie over one another: closed between the two)
    on[0].from = 0;
    on[on.length - 1].to = r.total;
    for (let i = 0; i < on.length - 1; i++) {
      const L = on[i];
      const R = on[i + 1];
      const gap = R.from - L.to;
      let x = (L.to + R.from) / 2;
      if (gap >= LANE_M) {
        if (contact(L.id) !== contact(R.id)) x = contact(L.id) ? L.to : R.from;
        else {
          // (each closes from his own end: what he has stays his)
          x = L.to + Math.round((Math.max(L.to, Math.min(R.from, evenAt(L.from, R.to, L.id, R.id))) - L.to) / LANE_M) * LANE_M;
          x = Math.min(R.from, x);
        }
      }
      x = Math.max(L.from, Math.min(r.total, x));
      L.to = x;
      R.from = x;
      if (R.to < x) R.to = x;
    }
    // (WHO COMES: one after the other, the strongest first, each to the nearest sector that carries more than its row does on the
    // whole. Sent to the weakest of all, a group that had just taken a place walked a kilometre and more past sectors that needed it)
    fresh.sort((p, q) => worth(q) - worth(p) || p - q);
    for (const id of fresh) {
      const h = by.get(id)!;
      const at = alongLine(line, h.at);
      const touches = (s: { from: number; to: number }): boolean => !h.pieces || line.some((p, k) => h.pieces!.has(p.id) && Math.min(s.to, r.at[k + 1]) - Math.max(s.from, r.at[k]) > 1e-6);
      const off = (s: { from: number; to: number }): number => Math.max(0, s.from - at, at - s.to);
      const need = (s: { id: number; from: number; to: number }): number => (loadTo(s.to) - loadTo(s.from)) / worth(s.id);
      const wide = on.filter((s) => s.to - s.from >= 2 * LANE_M);
      const among = wide.some(touches) ? wide.filter(touches) : wide.length > 0 ? wide : on;
      const mean = among.reduce((n, s) => n + loadTo(s.to) - loadTo(s.from), 0) / among.reduce((n, s) => n + worth(s.id), 0);
      const host = among.filter((s) => need(s) >= mean - 1e-9).sort((p, q) => off(p) - off(q) || need(q) - need(p) || p.id - q.id)[0];
      const middle = (host.from + host.to) / 2;
      const after = at >= middle; // (he comes to the end of it that is nearer to him)
      let x = lanes(after ? evenAt(host.from, host.to, host.id, id) : evenAt(host.from, host.to, id, host.id));
      if (contact(host.id)) x = after ? Math.max(x, lanes(middle)) : Math.min(x, lanes(middle));
      x = host.to - host.from >= 2 * LANE_M ? Math.max(host.from + LANE_M, Math.min(host.to - LANE_M, x)) : middle;
      const k = on.indexOf(host);
      if (after) { on.splice(k + 1, 0, { id, from: x, to: host.to }); host.to = x; } else { on.splice(k, 0, { id, from: host.from, to: x }); host.from = x; }
    }
  }
  const order = on.map((s) => s.id);
  const cuts = [...on.map((s) => s.from), r.total];
  on.forEach((s) => { m.ends[s.id] = { a: pointAt(line, r, s.from), b: pointAt(line, r, s.to) }; m.mids[s.id] = pointAt(line, r, (s.from + s.to) / 2); });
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
