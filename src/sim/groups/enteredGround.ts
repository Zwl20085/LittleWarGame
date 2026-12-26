import type { V2 } from '../vec';
import type { Area } from './contracts';
import type { Arrival } from './stretchRace';
import type { StretchEvent } from './stretches';

/**
 * 6.0: GROUND OF OURS HE HAS ENTERED (docs/ARCHITECTURE_6.md). Each stretch he came in at is an entry of its own, kept by the GROUND as it lay then
 * and not by him: it opens when a body crosses the line there and is over by two events only, the ground is ours again or the plan has drawn the line
 * back behind it. He may walk on, halt or go out of sight: the ground is still to be had back. (One break-in for the whole side, named after the
 * weakest body inside, went from stretch to stretch with every step he took, and each time it was judged anew and those on their way were called back.)
 */
export interface Entered {
  area: Area;
  facing: number;
  at: number;
  /** Who goes to take it back. */
  by?: number[];
  /** A blow that was stopped: what went in (worth). Not again without clearly more. */
  failed?: number;
}

/** What is known of an entry at this look. */
export interface EnteredSight {
  stretch: number;
  /** Where to go: the middle of those who stand on it, else of the ground. */
  pos: V2;
  /** Who stands on it (worth), and who can come to it, each at his time (s). */
  stand: number;
  comes: readonly Arrival[];
  /** Who stands BEFORE the stretch within reach of it (worth): against them it is still held from the front. */
  front?: number;
  /** WHO STANDS ON THE WAY there from `from` (worth): met first, as on the way of any attack. Absent: nobody. */
  way?: (from: V2) => number;
}

/**
 * Does `p` lie on the ground: from `frontM` before the stretch to `backM` behind it. THE GROUNDS LEAVE NO GAP behind the line: he may be past the end by as
 * much as he is behind it (the wedge behind a bend), or by `sideM` (half the widest joint). A joint is where attackers aim, and there a body stood on
 * nobody's ground: the first entry opened 37 s late, with ten men inside. Behind a joint he counts for both neighbours.
 */
export function onGround(p: V2, g: Pick<Entered, 'area' | 'facing'>, backM: number, frontM = 0, sideM = 0): boolean {
  const { a, b } = g.area;
  const [dx, dz] = [b.x - a.x, b.z - a.z];
  const len = Math.hypot(dx, dz);
  if (len < 1) return Math.hypot(p.x - a.x, p.z - a.z) <= backM;
  const along = ((p.x - a.x) * dx + (p.z - a.z) * dz) / len;
  const ahead = (p.x - a.x - (dx * along) / len) * Math.cos(g.facing) + (p.z - a.z - (dz * along) / len) * Math.sin(g.facing);
  return ahead <= frontM && ahead >= -backM && Math.max(0, -along, along - len) <= Math.max(sideM, -ahead);
}

/**
 * Which grounds are entered by `men`, `least` of them or more. A BODY IS COUNTED ON THE GROUND, not by the stretch each man is nearest to: at a joint two
 * and two are four. The ground with the most of them opens first, and who stands on it opens no other.
 */
export function bodiesOn<G extends Pick<Entered, 'area' | 'facing'>>(men: readonly V2[], grounds: readonly G[], least: number, on: (p: V2, g: G) => boolean): G[] {
  const out: G[] = [];
  for (let left = men; left.length >= least; ) {
    let best: G | null = null;
    let most = least - 1;
    for (const g of grounds) { const n = left.filter((p) => on(p, g)).length; if (n > most) [best, most] = [g, n]; }
    if (!best) break;
    const g = best;
    out.push(g);
    left = left.filter((p) => !on(p, g));
  }
  return out;
}

/**
 * IS THE STRETCH BEHIND OUR OWN FORWARD TROOPS? One of them stands before it, and none of the enemies known gets to it, to either end or its middle, but past
 * one of ours, within `sideM` of his straight way. Who stands behind it already is past them.
 */
export function shielded(g: Pick<Entered, 'area' | 'facing'>, ours: readonly V2[], foes: readonly V2[], sideM: number): boolean {
  const { a, b } = g.area;
  const c = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
  const ahead = (p: V2): number => (p.x - c.x) * Math.cos(g.facing) + (p.z - c.z) * Math.sin(g.facing);
  const past = (from: V2, to: V2, q: V2): boolean => {
    const [dx, dz] = [to.x - from.x, to.z - from.z];
    const t = ((q.x - from.x) * dx + (q.z - from.z) * dz) / Math.max(1, dx * dx + dz * dz);
    return t > 0 && t < 1 && Math.hypot(q.x - from.x - t * dx, q.z - from.z - t * dz) <= sideM;
  };
  const fore = ours.filter((q) => ahead(q) > sideM);
  return fore.length > 0 && foes.every((p) => ahead(p) > 0 && [a, c, b].every((to) => fore.some((q) => past(p, to, q))));
}

/** Two stretches became one: so did the ground (the two ends that lie farthest apart). */
function joined(p: Entered, q: Entered): Entered {
  const ends = [p.area.a, p.area.b, q.area.a, q.area.b];
  let [a, b, d] = [p.area.a, p.area.b, -1];
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) { const e = Math.hypot(ends[i].x - ends[j].x, ends[i].z - ends[j].z); if (e > d) [a, b, d] = [ends[i], ends[j], e]; }
  const by = [...new Set([...(p.by ?? []), ...(q.by ?? [])])];
  const failed = Math.max(p.failed ?? 0, q.failed ?? 0);
  return { area: { a: { ...a }, b: { ...b }, depthM: Math.max(p.area.depthM, q.area.depthM) }, facing: q.facing, at: Math.min(p.at, q.at), ...(by.length > 0 ? { by } : {}), ...(failed > 0 ? { failed } : {}) };
}

/** The entries after this look's events: merged stretches, new ones he came in at, and those that are ours again. */
export function keepEntered(was: Readonly<Record<number, Entered>>, events: readonly StretchEvent[], opens: readonly { stretch: number; area: Area; facing: number }[], ours: (e: Entered) => boolean, now: number): Record<number, Entered> {
  const out: Record<number, Entered> = { ...was };
  for (const e of events) if (e.kind === 'merge' && out[e.from]) { out[e.into] = out[e.into] ? joined(out[e.from], out[e.into]) : out[e.from]; delete out[e.from]; }
  for (const o of opens) out[o.stretch] ??= { area: { a: { ...o.area.a }, b: { ...o.area.b }, depthM: o.area.depthM }, facing: o.facing, at: now };
  for (const k of Object.keys(out).map(Number)) if (ours(out[k])) delete out[k];
  return out;
}

/**
 * WHO TAKES IT BACK: the soonest there, as many as pay for TWO ACTS. First he is thrown out: who stands on it when the first of us are there, those who
 * have come by then included, times `ratio`. Then WE hold it, our own old line, and who still marches to it must outweigh us as an attack does: whenever
 * one of them comes, ours who are there by then must be worth his kind so far over `attackRatio`. The first act is for those nearest; those who follow are
 * in time for the second. `holders`, ours who hold at the stretch and beside it, count for us in both. He is weakest just after he came in. (With the last
 * of ours deciding when the first act begins, his next were always there before it: half of the blows that could be paid were not struck.)
 * Ground nobody stands on costs a group walking in, and no price. null: nobody can; `miss` then says where the attempt that came nearest to it fails.
 */
export interface Miss { /** Seconds from now. */ t: number; /** His at that moment: who stands there by then, or (`later`) who still comes in by then; and ours who are there by then. */ his: number; ours: number; later: boolean; near: number }
export function strikeBy(his: { stand: number; comes: readonly Arrival[] }, ours: readonly { id: number; t: number; worth: number }[], ratio: number, attackRatio: number, holders: readonly { id: number; worth: number }[] = [], miss?: Miss): number[] | null {
  const short = (t: number, his: number, have: number, need: number, later: boolean): void => { if (miss && have / need > miss.near) Object.assign(miss, { t, his, ours: have, later, near: have / need }); };
  const we = [...ours].sort((p, q) => p.t - q.t || p.id - q.id);
  if (his.stand <= 0) return we.length > 0 ? [we[0].id] : null;
  const comes = [...his.comes].sort((p, q) => p.t - q.t);
  const hold = new Map(holders.map((g) => [g.id, g.worth]));
  let sum = [...hold.values()].reduce((n, v) => n + v, 0);
  let there = his.stand;
  let k = 0;
  for (let i = 0; i < we.length; i++) {
    sum += we[i].worth - (hold.get(we[i].id) ?? 0); // (a holder who goes is one man still)
    for (; k < comes.length && comes[k].t <= we[i].t; k++) there += comes[k].worth;
    if (sum < there * ratio - 1e-9) { short(we[i].t, there, sum, there * ratio, false); continue; }
    let [have, later, last, ok] = [sum, 0, i, true];
    for (let c = k; c < comes.length && ok; c++) {
      later += comes[c].worth;
      while (have < later / attackRatio - 1e-9 && last + 1 < we.length && we[last + 1].t <= comes[c].t) { last++; have += we[last].worth - (hold.get(we[last].id) ?? 0); }
      ok = have >= later / attackRatio - 1e-9;
      if (!ok) short(comes[c].t, later, have, later / attackRatio, true);
    }
    if (ok) return we.slice(0, last + 1).map((g) => g.id);
  }
  return null;
}
