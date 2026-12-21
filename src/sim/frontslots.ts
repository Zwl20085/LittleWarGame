import { FRONTLINE } from './config';
import { hostileMask } from './spatial';
import { defensivePosition, unitDepthRank } from './terrainai';
import { EAGER } from './strategyai';
import type { Front, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * Battle-line geometry for the front commander (fronts.planFront): ordered lines on the ground,
 * the active stretch of a front segment, slot ordering and the massed block. Pure helpers.
 */

const lerpV = (a: V2, b: V2, t: number): V2 => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });

/** An ordered line sampled every `cell` metres (same shape as a front segment). */
export function lineCells(line: { a: V2; b: V2 }, cell: number): V2[] {
  const n = Math.max(1, Math.round(dist(line.a, line.b) / cell));
  const out: V2[] = [];
  for (let k = 0; k <= n; k++) out.push(lerpV(line.a, line.b, k / n));
  return out;
}

/** Ordered lines on the ground (2.0 front commander tactics). */
export const LINE_ORDER = {
  /** Each sample of a defend / fortify / fall-back line moves to the best defensive spot (high ground, cover, a river ahead) within this radius… */
  snapM: 40,
  /** …sampled every this many metres (one terrain search per sample, cached per line). */
  sampleM: 32,
  /** Slots stand this far behind the snapped line (the 1.x hold line stood 35 m back from the contact line). */
  leanM: 8,
} as const;

const snapped = new WeakMap<Front, { key: string; cells: V2[] }>();

/**
 * Defend / fortify / fall back: the ordered line snapped to terrain — every `sampleM` the best
 * defensive position (terrainai.defensivePosition: crest, cover, river ahead, own bank) within
 * `snapM`, then resampled at the front-cell spacing. Computed once per line (cached).
 */
export function terrainLine(world: World, s: Front, line: { a: V2; b: V2 }, facing: number): V2[] {
  const key = `${Math.round(line.a.x)},${Math.round(line.a.z)},${Math.round(line.b.x)},${Math.round(line.b.z)}`;
  const c = snapped.get(s);
  if (c && c.key === key) return c.cells;
  const n = Math.max(1, Math.round(dist(line.a, line.b) / LINE_ORDER.sampleM));
  const knots: V2[] = [];
  for (let k = 0; k <= n; k++) {
    const p = lerpV(line.a, line.b, k / n);
    const threat = { x: p.x + Math.cos(facing) * 150, z: p.z + Math.sin(facing) * 150 };
    knots.push(defensivePosition(world, p, threat, LINE_ORDER.snapM).pos);
  }
  const cells: V2[] = [];
  for (let k = 0; k < knots.length - 1; k++) {
    const part = lineCells({ a: knots[k], b: knots[k + 1] }, FRONTLINE.cell);
    cells.push(...(k === 0 ? part : part.slice(1)));
  }
  const out = cells.length > 0 ? cells : knots;
  snapped.set(s, { key, cells: out });
  return out;
}

/** The ordered attack line moved so its centre is `centre` (it advances with the front point). */
export function lineThrough(line: { a: V2; b: V2 }, centre: V2): V2[] {
  const dx = centre.x - (line.a.x + line.b.x) / 2;
  const dz = centre.z - (line.a.z + line.b.z) / 2;
  return lineCells({ a: { x: line.a.x + dx, z: line.a.z + dz }, b: { x: line.b.x + dx, z: line.b.z + dz } }, FRONTLINE.cell);
}

/**
 * Round 2: the part of a front segment that faces known enemies (sampled ~16 points, one spatial
 * query each). Lab: 72 % of line units stood > 300 m from any enemy, spread along quiet front.
 */
export function activeSegment(world: World, f: number, seg: V2[]): V2[] {
  if (seg.length < 8) return seg;
  const step = Math.max(1, Math.floor(seg.length / 16));
  const mask = hostileMask(world, f);
  const hot: boolean[] = [];
  let any = false;
  for (let k = 0; k < seg.length; k += step) {
    let h = false;
    for (const u of world.spatial.queryOwners(seg[k].x, seg[k].z, EAGER.activeRadius, mask)) {
      if (u.hp > 0 && world.knows(f, u)) { h = true; break; }
    }
    hot.push(h);
    any ||= h;
  }
  return any ? seg.filter((_, i) => hot[Math.floor(i / step)]) : seg;
}

/** Units sorted by the nearest (sampled) cell index of an angle-ordered segment (monotone slot matching). */
export function orderAlong(units: Unit[], seg: V2[]): Unit[] {
  const step = Math.max(1, Math.ceil(seg.length / 64));
  const key = new Map<number, number>();
  for (const u of units) {
    let bi = 0;
    let bd = Infinity;
    for (let k = 0; k < seg.length; k += step) {
      const d = (seg[k].x - u.pos.x) ** 2 + (seg[k].z - u.pos.z) ** 2;
      if (d < bd) { bd = d; bi = k; }
    }
    key.set(u.id, bi);
  }
  return [...units].sort((a, b) => (key.get(a.id) ?? 0) - (key.get(b.id) ?? 0) || a.id - b.id);
}

interface HeldOrder { readonly ids: readonly number[]; readonly a: V2; readonly b: V2 }
const heldOrders = new WeakMap<Front, Map<number, HeldOrder>>();
/** A segment whose ends moved more than this (m) is a new line: the order is laid out afresh. */
const ORDER_RESET_M = 60;

/**
 * 5.1 crowding round: orderAlong, held per front. Re-sorting every think by position swapped the slots
 * of squads still walking up from far behind (300-400 m apart, every 2 s: the line never settled), and
 * with two or more rows a sort by position along the segment interleaves the rows, so even a sort by
 * the units' own slots churned. Now the units of each depth rank keep the previous think's order; a newcomer is inserted
 * by its position along the segment; a new segment (ends moved > ORDER_RESET_M) is laid out afresh.
 */
export function stableAlong(s: Front, rank: number, units: Unit[], seg: V2[]): Unit[] {
  const a = seg[0];
  const b = seg[seg.length - 1];
  let held = heldOrders.get(s);
  if (!held) heldOrders.set(s, (held = new Map()));
  const prev = held.get(rank);
  let out: Unit[];
  if (!prev || dist(prev.a, a) > ORDER_RESET_M || dist(prev.b, b) > ORDER_RESET_M) out = orderAlong(units, seg);
  else {
    const byId = new Map(units.map((u) => [u.id, u]));
    out = [];
    for (const id of prev.ids) { const u = byId.get(id); if (u) { out.push(u); byId.delete(id); } }
    if (byId.size > 0) {
      const idx = (p: V2): number => nearestIndex(seg, p);
      for (const u of orderAlong([...byId.values()], seg)) {
        const k = nearestIndex(seg, u.pos);
        const at = out.findIndex((o) => idx(s.slots[o.id] ?? o.pos) > k);
        out.splice(at < 0 ? out.length : at, 0, u);
      }
    }
  }
  held.set(rank, { ids: out.map((u) => u.id), a: { ...a }, b: { ...b } });
  return out;
}

/** Index of the segment cell nearest p (sampled as orderAlong). */
function nearestIndex(seg: readonly V2[], p: V2): number {
  const step = Math.max(1, Math.ceil(seg.length / 64));
  let bi = 0;
  let bd = Infinity;
  for (let k = 0; k < seg.length; k += step) {
    const d = (seg[k].x - p.x) ** 2 + (seg[k].z - p.z) ** 2;
    if (d < bd) { bd = d; bi = k; }
  }
  return bi;
}

/** Stable mass membership by id hash (no per-think re-sorting, so slots don't churn). */
export function inMass(u: Unit, share: number): boolean {
  return ((Math.imul(u.id, 2654435761) >>> 0) % 1000) < share * 1000;
}

/** Compact block on `centre` facing `facing`, spaced so the crowding shell penalty doesn't trigger. */
export function massSlot(centre: V2, facing: number, i: number, n: number, rank: number, spacing: number): V2 {
  const perRow = Math.max(4, Math.min(n > 20 ? 32 : 16, Math.ceil(Math.sqrt(n * (n > 20 ? 6 : 4)))));
  const row = Math.floor(i / perRow);
  const cols = Math.min(perRow, n - row * perRow);
  const col = (i % perRow) - (cols - 1) / 2 + (row % 2 === 1 ? 0.5 : 0);
  const back = (row + Math.max(0, rank)) * (spacing + 5);
  const fx = Math.cos(facing);
  const fz = Math.sin(facing);
  return { x: centre.x - fx * back - fz * col * spacing, z: centre.z - fz * back + fx * col * spacing };
}

/** Shape of a front's own slot line (fortplans.digLineOf). */
export interface SlotLineSpec {
  /** Slots within this of the median depth (along the facing) form the front row. */
  readonly rowM: number;
  /** Fewer front-row squads than this: no line. */
  readonly minSquads: number;
  /** Length bounds of the line (m). */
  readonly minLenM: number;
  readonly maxLenM: number;
  /** Only squads standing within this of their slot count (arrived); undefined = every slot. */
  readonly arriveM?: number;
  /** With arriveM: no line until at least this share of the rank-0 squads has arrived (the rest still coming up). */
  readonly arriveShare?: number;
}

/**
 * 5.1 (coordinator: a holding front digs where its squads stand): the front's rank-0 rifle squads'
 * slots (s.slots, laid along the held segment by stableAlong), as a line across `s.facing` through
 * the front row: the slots within `rowM` of the median depth, spanning their extent along the line,
 * clamped to [minLenM, maxLenM] about its middle. Per front (fronts sharing one s.front differ by
 * their own squads). Null with fewer than `minSquads` front-row squads. Pure, deterministic (ids order).
 */
export function slotLine(world: World, s: Front, spec: SlotLineSpec): { a: V2; b: V2 } | null {
  const ux = -Math.sin(s.facing);
  const uz = Math.cos(s.facing);
  const fx = Math.cos(s.facing);
  const fz = Math.sin(s.facing);
  const pts: { along: number; depth: number }[] = [];
  let all = 0;
  for (const key of Object.keys(s.slots)) {
    const u = world.units.get(Number(key));
    if (!u || u.hp <= 0 || u.def.id !== 'infantry' || unitDepthRank(u) !== 0) continue;
    const p = s.slots[u.id];
    all++;
    if (spec.arriveM !== undefined && dist(u.pos, p) > spec.arriveM) continue;
    pts.push({ along: p.x * ux + p.z * uz, depth: p.x * fx + p.z * fz });
  }
  if (pts.length < spec.minSquads || pts.length < all * (spec.arriveShare ?? 0)) return null;
  const depths = pts.map((q) => q.depth).sort((x, y) => x - y);
  const d0 = depths[Math.floor(depths.length / 2)];
  const row = pts.filter((q) => Math.abs(q.depth - d0) <= spec.rowM);
  if (row.length < spec.minSquads) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (const q of row) { lo = Math.min(lo, q.along); hi = Math.max(hi, q.along); }
  const mid = (lo + hi) / 2;
  const half = Math.min(spec.maxLenM, Math.max(spec.minLenM, hi - lo)) / 2;
  const depth = row.reduce((acc, q) => acc + q.depth, 0) / row.length;
  const at = (t: number): V2 => ({ x: ux * t + fx * depth, z: uz * t + fz * depth });
  return { a: at(mid - half), b: at(mid + half) };
}

/**
 * 5.1 line life (seed 7, linemove52: 65 of 79 moves of a holding front's dig line were "slots only" —
 * s.front stood, but the active stretch of the segment, squads arriving and dying slid the slot row
 * along the front). A holding front keeps its slot line while its anchor s.front stands and the new
 * row's centre lies on the held line: within `offM` of its axis and within the middle `alongShare` of
 * its length (1 = anywhere along it: neighbouring fronts' anchors shift the segment's ends) (at least `offM` either way), and it is not more than 2 x `stillM` longer. Once the anchor moves, the line stands only while its
 * centre and length stay within `stillM` (FIELDWORKS_TABLE.digIn, the old rule).
 * Coordinator (dig where the squads stand): the row is traced only through squads that have arrived,
 * within `arriveM` of their slots; while fewer than `arriveShare` of them have, there is no new line (the squads are still
 * coming up), and a held line stands while its anchor does and enough slots still lie on it.
 */
export const SLOT_LINE_HOLD = { offM: 40, alongShare: 1, arriveM: 25, arriveShare: 0.5 } as const;

interface HeldSlotLine { readonly a: V2; readonly b: V2; readonly front: V2 }
const heldSlotLines = new WeakMap<Front, HeldSlotLine>();
const midOf = (a: V2, b: V2): V2 => ({ x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 });

/** Does `next`'s centre lie on the held line (SLOT_LINE_HOLD)? */
function onHeldLine(held: { a: V2; b: V2 }, next: { a: V2; b: V2 }): boolean {
  const len = Math.max(1e-6, dist(held.a, held.b));
  const ux = (held.b.x - held.a.x) / len;
  const uz = (held.b.z - held.a.z) / len;
  const c = midOf(held.a, held.b);
  const n = midOf(next.a, next.b);
  const along = (n.x - c.x) * ux + (n.z - c.z) * uz;
  const off = -(n.x - c.x) * uz + (n.z - c.z) * ux;
  return Math.abs(off) <= SLOT_LINE_HOLD.offM && Math.abs(along) <= Math.max(SLOT_LINE_HOLD.offM, (len / 2) * SLOT_LINE_HOLD.alongShare);
}

/** Rank-0 rifle slots of `s` within offM of the line a-b (arrived or not). */
function slotsOnLine(world: World, s: Front, line: { a: V2; b: V2 }): number {
  let n = 0;
  for (const key of Object.keys(s.slots)) {
    const u = world.units.get(Number(key));
    if (!u || u.hp <= 0 || u.def.id !== 'infantry' || unitDepthRank(u) !== 0) continue;
    if (segDist(s.slots[u.id], line.a, line.b) <= SLOT_LINE_HOLD.offM) n++;
  }
  return n;
}

function segDist(p: V2, a: V2, b: V2): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const l2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2));
  return Math.hypot(p.x - (a.x + dx * t), p.z - (a.z + dz * t));
}

/** slotLine, held per front (SLOT_LINE_HOLD); `stillM` is the old centre / length rule. Null with no slot line. */
export function heldSlotLine(world: World, s: Front, spec: SlotLineSpec, stillM: number): { a: V2; b: V2 } | null {
  const next = slotLine(world, s, { ...spec, arriveM: SLOT_LINE_HOLD.arriveM, arriveShare: SLOT_LINE_HOLD.arriveShare });
  const held = heldSlotLines.get(s);
  if (!next) {
    if (held && dist(held.front, s.front) <= 1 && slotsOnLine(world, s, held) >= spec.minSquads) return held;
    heldSlotLines.delete(s);
    return null;
  }
  // (A row that grew by more than 2 x stillM — reinforcements came up — is traced afresh.)
  if (held && dist(held.front, s.front) <= 1 && onHeldLine(held, next) && dist(next.a, next.b) <= dist(held.a, held.b) + 2 * stillM) return held;
  if (held && dist(midOf(next.a, next.b), midOf(held.a, held.b)) <= stillM && Math.abs(dist(next.a, next.b) - dist(held.a, held.b)) <= 2 * stillM) {
    heldSlotLines.set(s, { a: held.a, b: held.b, front: { ...s.front } });
    return heldSlotLines.get(s)!;
  }
  heldSlotLines.set(s, { a: next.a, b: next.b, front: { ...s.front } });
  return heldSlotLines.get(s)!;
}
