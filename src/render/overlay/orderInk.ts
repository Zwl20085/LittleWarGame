import type { V2 } from '../../sim/vec';
import type { Zone } from '../../sim/types';
import type { OrderShape } from '../orderLines';
import { arrowhead, mark, polyline, sampleSegment, tick } from './inkShapes';
import type { InkBuffer, StrokeStyle } from './inkStroke';
import { edgeHex, inkHex, mixHex, rimHex } from './inkPalette';

/**
 * Supreme-HQ standing orders as staff-map ink (geometry only; render/orderLines.ts owns the
 * meshes, labels and rebuild logic). One stroke per order line: the core in the order's colour
 * (attack, defend, fortify, fall back), its rim in the faction's colour, so the old doubled
 * faction band + ink outline + body reads as one line. Colours are muted; the mark shape carries the
 * order kind first. Marks on the enemy side say the order:
 * defend = ticks, fortify = crenels, attack = arrowheads pushing across, fall back = dashed line
 * with a dashed arrow back to it. Fortified zones keep their two rails (the doubling is the sign
 * of permanent works) with concrete blocks on the enemy side; cancelled zones are a faint dashed
 * ghost. All sizes are screen pixels at 1440p (render/overlay/inkStroke.ts).
 */

/** Core half-width (px) of an order line (scaled by `k`: main front, spectator). */
const LINE_HALF = 1.25;
/** Core half-width (px) of a defend / fortify / fall-back line: the siege line's weight family. */
const LINE_ORDER_HALF = 1.5;
/** Inner highlight half-width (px) and the enemy-side ticks (spacing m, length px) — as the siege ring. */
const HIGHLIGHT_HALF = 0.45;
/** Half-length (px) of the bar across each end of a line order. */
const CAP_PX = 6;
const TICK_M = 11;
const TICK_PX = 8;
/** Attack arrow body half-width (px) at the head end: main effort and the other fronts. */
const ARROW_HALF_MAIN = 2.6;
const ARROW_HALF = 2.1;
/** Rim strength of order strokes (the faction colour shows as an edge). */
const ORDER_RIM_K = 1.35;
const SAMPLE_M = 8;
const DARK_RIM = '#1c1f1b';

interface OrderInk {
  readonly line: StrokeStyle;
  readonly mark: StrokeStyle;
  /** Thin inner highlight in the order's colour (line orders only). */
  readonly highlight?: StrokeStyle;
}

/** Order colours are muted harder than faction inks: the marks say the order first, colour second. */
const ORDER_SAT_K = 0.55;
const ORDER_SAT_MAX = 0.42;

/** Share of the faction hue in a line order's ink (faction-tinted ivory, brass, steel). */
const FACTION_TINT = 0.22;

function inks(orderHex: string, factionHex: string, dashed: boolean, arrow: boolean): OrderInk {
  if (arrow) {
    // Arrows: the order colour with the faction as its rim (which side attacks / falls back).
    const ink = inkHex(orderHex, ORDER_SAT_K, ORDER_SAT_MAX);
    const line: StrokeStyle = { ink, rim: edgeHex(factionHex), rimK: ORDER_RIM_K, alpha: 0.95, dash: dashed ? 'dash' : 'solid', taperPx: 6 };
    return { line, mark: { ink, rim: DARK_RIM, rimK: 0.9, alpha: 0.95 } };
  }
  // Lines (defend, fortify, fall back): the siege ring's language opened flat — faction ink core with
  // a dark rim and marks on the enemy side; the order's own colour is a thin inner highlight.
  const ink = inkHex(factionHex);
  const rim = rimHex(factionHex);
  const line: StrokeStyle = { ink, rim, rimK: 1.3, alpha: 0.95, dash: dashed ? 'dash' : 'solid', taperPx: 6 };
  const highlight: StrokeStyle = { ink: inkHex(mixHex(orderHex, factionHex, FACTION_TINT), ORDER_SAT_K, 0.5), rim, rimK: 0, alpha: 0.85, dash: dashed ? 'dash' : 'solid', taperPx: 6 };
  return { line, mark: { ink, rim, rimK: 1.3, alpha: 0.95 }, highlight };
}

/** Draw one order shape. `k` scales widths (spectator / main effort); `main` = the main effort. */
export function drawOrder(b: InkBuffer, sh: OrderShape, orderHex: string, factionHex: string, k: number, main = false): void {
  const st = inks(orderHex, factionHex, sh.kind === 'fallBack', true);
  const half = LINE_HALF * k;
  if (sh.arrow) {
    // The attack arrow is the strongest mark after the counters: a drawn arrow widening to its head.
    const w = sh.kind === 'attack' ? (main ? ARROW_HALF_MAIN : ARROW_HALF) * k : half * 0.8;
    orderArrow(b, sh.arrow.from, sh.arrow.to, w, main || sh.kind !== 'attack' ? st : { ...st, line: { ...st.line, alpha: 0.78 } });
  }
  const ln = sh.line;
  if (!ln && sh.kind === 'attack' && !sh.arrow) {
    // Already on the objective: four arrowheads closing in on it.
    for (let q = 0; q < 4; q++) {
      const ang = (q * Math.PI) / 2 + Math.PI / 4;
      const inward = { x: -Math.cos(ang), z: -Math.sin(ang) };
      mark(b, sh.anchor, inward, [[-20 * k, 4.5 * k], [-17 * k, 5.6 * k], [-12 * k, 3 * k], [-7 * k, 0.35]], st.mark);
    }
  }
  if (!ln) return;
  const len = Math.hypot(ln.b.x - ln.a.x, ln.b.z - ln.a.z) || 1;
  const t = { x: (ln.b.x - ln.a.x) / len, z: (ln.b.z - ln.a.z) / len };
  const lst = sh.kind === 'attack' ? st : inks(orderHex, factionHex, sh.kind === 'fallBack', false);
  const lineHalf = sh.kind === 'attack' ? half : LINE_ORDER_HALF * k;
  const pts = sampleSegment(ln.a, ln.b, SAMPLE_M);
  polyline(b, pts, { half: lineHalf }, lst.line);
  // Line orders end in a short bar across the line, so a short line reads as deliberate.
  if (sh.kind !== 'attack') for (const p of [ln.a, ln.b]) tick(b, p, sh.enemy, -CAP_PX * k, CAP_PX * k, 1.05 * k, lst.mark);
  if (lst.highlight) polyline(b, pts, { half: HIGHLIGHT_HALF * k }, lst.highlight);
  orderMarks(b, sh, ln.a, t, len, lineHalf, k, lst);
}

/** The marks along a line that say which order it is, all on the enemy side. */
function orderMarks(b: InkBuffer, sh: OrderShape, a: V2, t: V2, len: number, half: number, k: number, st: OrderInk): void {
  const en = sh.enemy;
  const along = (s: number): V2 => ({ x: a.x + t.x * s, z: a.z + t.z * s });
  const every = (spacing: number, fn: (p: V2) => void): void => {
    const n = Math.max(1, Math.floor(len / spacing));
    for (let i = 0; i < n; i++) fn(along(((i + 0.5) / n) * len));
  };
  // Ticks at the siege ring's spacing and length; fortify = wider blocks (crenels).
  if (sh.kind === 'defend') every(TICK_M, (p) => tick(b, p, en, half * 0.5, half + TICK_PX * k, 1.05 * k, st.mark));
  else if (sh.kind === 'fortify') every(TICK_M * 2, (p) => tick(b, p, en, half * 0.5, half + TICK_PX * 0.8 * k, 2.6 * k, st.mark));
  else if (sh.kind === 'attack') {
    const n = Math.max(1, Math.min(5, Math.round(len / 140)));
    for (let i = 0; i < n; i++) {
      const p = along(((i + 0.5) / n) * len);
      mark(b, p, en, [[-3 * k, 4.6 * k], [-1 * k, 5.8 * k], [4 * k, 3 * k], [10 * k, 0.35]], st.mark);
    }
  }
}

/** Arrow from `from` to `to` (attack toward a point, fall back to the new line), head at `to`. */
function orderArrow(b: InkBuffer, from: V2, to: V2, half: number, st: OrderInk): void {
  const len = Math.hypot(to.x - from.x, to.z - from.z);
  if (len < 1) return;
  const dir = { x: (to.x - from.x) / len, z: (to.z - from.z) / len };
  const headLen = 6 * half + 6;
  const pts = sampleSegment(from, to, SAMPLE_M);
  // A drawn arrow: the body widens from 45 % at the tail to full width at the head.
  const halfs = pts.map((_, i) => half * (0.45 + 0.55 * Math.min(1, (i / Math.max(1, pts.length - 1)) * 1.25)));
  polyline(b, pts, { half: halfs }, { ...st.line, taperPx: 12, headPx: headLen });
  arrowhead(b, to, dir, headLen, 2.6 * half + 2, { ...st.line, dash: 'solid' });
}

const ZONE_INK = (zoneHex: string): StrokeStyle => ({ ink: inkHex(zoneHex), rim: rimHex(zoneHex), rimK: 0.9, alpha: 0.95 });

/**
 * A fortified zone as a permanent stencil: two thin rails either side of the line (outside an
 * order line drawn on it) and small concrete blocks on the enemy side; cancelled = dashed ghost.
 */
export function drawZone(b: InkBuffer, z: Zone, home: V2, k: number, zoneHex: string, fadedHex: string): void {
  const len = Math.hypot(z.b.x - z.a.x, z.b.z - z.a.z);
  if (len < 1) return;
  const t = { x: (z.b.x - z.a.x) / len, z: (z.b.z - z.a.z) / len };
  // Shift is to the world-left of a→b: n = (-tz, tx). Blocks go on the enemy side (away from home).
  const n = { x: -t.z, z: t.x };
  const mid = { x: (z.a.x + z.b.x) / 2, z: (z.a.z + z.b.z) / 2 };
  const side = n.x * (mid.x - home.x) + n.z * (mid.z - home.z) >= 0 ? 1 : -1;
  const pts = sampleSegment(z.a, z.b, SAMPLE_M);
  const rail = (LINE_HALF + 4.5) * k;
  if (z.cancelled) {
    const ghost: StrokeStyle = { ink: inkHex(fadedHex), rim: rimHex(fadedHex), rimK: 0.4, alpha: 0.7, dash: 'dash' };
    for (const o of [rail, -rail]) polyline(b, pts, { half: 0.6 * k, shift: o }, ghost);
    return;
  }
  const st = ZONE_INK(zoneHex);
  for (const o of [rail, -rail]) polyline(b, pts, { half: 0.8 * k, shift: o }, st);
  const en = { x: n.x * side, z: n.z * side };
  const nb = Math.max(2, Math.floor(len / (30 * k)));
  for (let i = 0; i <= nb; i++) {
    const p = { x: z.a.x + t.x * (i / nb) * len, z: z.a.z + t.z * (i / nb) * len };
    tick(b, p, en, rail + 2 * k, rail + 5.5 * k, 1.7 * k, st);
  }
  for (const p of [z.a, z.b]) tick(b, p, n, -rail - 2 * k, rail + 2 * k, 0.8 * k, st);
}
