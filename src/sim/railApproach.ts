import type { RiverDef } from './mapdef';
import { arcLengths, distToPolyline, elastic, pointAt, pointsAt, ray, segCross, unit } from './railGeom';
import { projectOnRiver, widthAtS } from './riverProfile';
import { dist, type V2 } from './vec';

/** 6.0 the river's channel width at the place of its centre line nearest `p` (riverProfile.ts: rivers vary along their length). */
const widthNear = (river: RiverDef, p: V2): number => (river.profile ? widthAtS(river, projectOnRiver(river, p).s) : river.width);
/** Distance from `p` to the river's water (<= 0 inside the channel). */
const toWater = (river: RiverDef, p: V2): number => {
  if (!river.profile) return distToPolyline(p, river.points) - river.width / 2;
  const h = projectOnRiver(river, p);
  return h.d - widthAtS(river, h.s) / 2;
};

/**
 * 5.0 straight approaches to rail bridges (user approved), the post-pass of railgen.generateRails:
 * chords across rivers, crossings moved along the river when no chord fits, re-routed lines faired
 * into the chords. Pure geometry: no RNG, no state.
 */

/**
 * Straight approach to rail bridges (5.0, user approved): within `windowM` of each deck end a line
 * turns at most `maxTurnDeg` per `stepM` (radius >= 30 m). A crossing whose routed approach turns
 * more gets a straight chord across the river (perpendicular to it, else turned up to 30 deg; from
 * a station within reach, through the crossing), reaching `windowM + marginM` beyond the estimated
 * deck end (deck = water + `padM`, as bridgeSites RAIL_SITE.padM), and the line is re-routed to the
 * chord's ends. Chord samples every `sampleM` must keep off steep grade, other settlements, the
 * border margin and road bridge approaches (road within `roadNearM` of a road bridge, closer than
 * `roadGapM` and within `parallelDeg` of the chord's heading). Lines whose approaches already meet
 * the limit are left as routed. A line ending at a station on a river bank (its last
 * windowM + marginM reach into the river's width without crossing it) gets the same straight end.
 * When no chord through the crossing can be laid, the crossing moves along the river, `moveStepM`
 * at a time up to `moveM` either way (nearest first). The re-routed line is faired into each chord
 * end: the `fairSpansM` (first that meets the limit) of line next to it become the smoothest curve that
 * leaves the chord tangentially and meets the rest of the line in position and heading (sampled
 * every `stepM`), so the junction keeps the same turn limit where the routed line allows (otherwise
 * the span that turns least, logged with its turn).
 */
export const RAIL_APPROACH = {
  windowM: 60, maxTurnDeg: 6, stepM: 3, padM: 5, marginM: 24, sampleM: 4, roadGapM: 12, roadNearM: 80, parallelDeg: 30,
  moveM: 150, moveStepM: 8, fairSpansM: [120, 180, 240, 320, 400],
} as const;

/** Why a crossing that needed a straight approach kept its routed one, or how it got it. */
export interface RailApproachNote {
  readonly line: number;
  readonly x: number;
  readonly z: number;
  readonly turnDeg: number;
  readonly result: 'straight' | 'station' | 'moved' | 'bank' | 'blocked' | 'unroutable' | 'extraCrossing';
  /** 'blocked': why the chord through the crossing could not be laid; 'moved': how far (m); junctions not faired. */
  readonly detail: string;
}

/** A chord a line follows straight across a river (p before the water, q after it, along the line). */
interface Chord {
  readonly p: V2;
  readonly q: V2;
  readonly s0: number;
  readonly s1: number;
  readonly hit: RiverHit;
  readonly station: boolean;
  /** Sine of the chord's angle to the river. */
  readonly sin: number;
  /** A station on the bank: the chord ends the line without crossing the river. */
  readonly bank: boolean;
}

/** A line crossing a river centre line at c (arc s along the line, river segment j, river normal n oriented along the line). */
interface RiverHit { readonly s: number; readonly c: V2; readonly river: RiverDef; readonly j: number; readonly n: V2; readonly sinA: number }

/** A chord's border check is waived this close to a line's own station (as the border rule's test). */
export const BORDER_STATION_M = 150;

/** Crossings flatter than this (sine of the angle to the river) count their deck as at most this oblique. */
const MIN_SIN = 0.35;

/**
 * Largest turn (deg) per RAIL_APPROACH.stepM of line centred between s0 and s1: the angle between
 * the chords p(s - step) -> p(s) and p(s) -> p(s + step), every half metre. Measured on positions,
 * not on segment headings, so it does not depend on how densely the line has vertices.
 */
function maxTurnDeg(pts: readonly V2[], arc: readonly number[], s0: number, s1: number): number {
  const h = RAIL_APPROACH.stepM;
  const L = arc[arc.length - 1];
  const at = (s: number): V2 => {
    let lo = 0, hi = pts.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (arc[mid] <= s) lo = mid; else hi = mid - 1;
    }
    const t = Math.max(0, Math.min(1, (s - arc[lo]) / (arc[lo + 1] - arc[lo] || 1)));
    return { x: pts[lo].x + (pts[lo + 1].x - pts[lo].x) * t, z: pts[lo].z + (pts[lo + 1].z - pts[lo].z) * t };
  };
  let worst = 0;
  for (let s = Math.max(h, s0); s <= Math.min(L - h, s1); s += TURN_SLIDE_M) {
    const a = at(s - h), b = at(s), c = at(s + h);
    let d = Math.abs(Math.atan2(c.z - b.z, c.x - b.x) - Math.atan2(b.z - a.z, b.x - a.x));
    if (d > Math.PI) d = 2 * Math.PI - d;
    worst = Math.max(worst, (d * 180) / Math.PI);
  }
  return worst;
}

/** maxTurnDeg's sampling step (m). */
const TURN_SLIDE_M = 0.5;

/** Where a polyline crosses river centre lines, in order along it. */
function riverHits(pts: readonly V2[], rivers: readonly RiverDef[]): RiverHit[] {
  const arc = arcLengths(pts);
  const out: RiverHit[] = [];
  for (const river of rivers) {
    const rp = river.points;
    for (let k = 0; k < pts.length - 1; k++) {
      for (let j = 0; j < rp.length - 1; j++) {
        const c = segCross(pts[k], pts[k + 1], rp[j], rp[j + 1]);
        if (!c) continue;
        const lx = pts[k + 1].x - pts[k].x, lz = pts[k + 1].z - pts[k].z;
        const tl = Math.hypot(rp[j + 1].x - rp[j].x, rp[j + 1].z - rp[j].z) || 1;
        const tx = (rp[j + 1].x - rp[j].x) / tl, tz = (rp[j + 1].z - rp[j].z) / tl;
        const ll = Math.hypot(lx, lz) || 1;
        const side = -tz * lx + tx * lz >= 0 ? 1 : -1;
        out.push({ s: arc[k] + dist(pts[k], c), c, river, j, n: { x: -tz * side, z: tx * side }, sinA: Math.abs(tx * lz - tz * lx) / ll });
      }
    }
  }
  return out.sort((x, y) => x.s - y.s);
}

/**
 * The chord for a crossing: through the crossing point, the river normal turned by `rotDeg`,
 * reaching RAIL_APPROACH.windowM + marginM beyond the estimated deck end on each side. A station
 * within that reach plus `snapM` becomes the chord's end on its side (the chord then runs from the
 * station through the crossing, whatever `rotDeg`).
 */
function chordFor(h: RiverHit, pa: V2, pb: V2, total: number, rotDeg: number, snapM: number): Chord {
  const r = (rotDeg * Math.PI) / 180;
  const n = { x: h.n.x * Math.cos(r) - h.n.z * Math.sin(r), z: h.n.x * Math.sin(r) + h.n.z * Math.cos(r) };
  const deckHalf = widthNear(h.river, h.c) / 2 + RAIL_APPROACH.padM;
  const tail = RAIL_APPROACH.windowM + RAIL_APPROACH.marginM;
  const nearA = dist(pa, h.c) < deckHalf / Math.cos(r) + tail + snapM;
  const nearB = dist(pb, h.c) < deckHalf / Math.cos(r) + tail + snapM;
  const da = nearA ? unit(pa, h.c) : nearB ? unit(h.c, pb) : n;
  const db = nearB ? unit(h.c, pb) : da;
  // An oblique chord has a longer deck: reach past its estimated end.
  const sin = Math.min(Math.abs(da.x * h.n.x + da.z * h.n.z), Math.abs(db.x * h.n.x + db.z * h.n.z));
  const reach = deckHalf / Math.max(sin, MIN_SIN) + tail;
  const p = nearA ? pa : { x: h.c.x - da.x * reach, z: h.c.z - da.z * reach };
  const q = nearB ? pb : { x: h.c.x + db.x * reach, z: h.c.z + db.z * reach };
  return { p, q, s0: nearA ? 0 : h.s - reach, s1: nearB ? total : h.s + reach, hit: h, station: nearA || nearB, sin, bank: false };
}

/**
 * A line end at a station on a river bank (it reaches into the river's width without crossing): when its
 * last stretch turns more than the limit, a chord along that stretch's mean heading ending at the
 * station. Null when the station is off the water or the stretch already meets the limit.
 */
function bankChord(routed: readonly V2[], arc: readonly number[], rivers: readonly RiverDef[], atEnd: boolean): { ch: Chord; turn: number } | null {
  const e = atEnd ? routed[routed.length - 1] : routed[0];
  const total = arc[arc.length - 1];
  const near = RAIL_APPROACH.windowM + RAIL_APPROACH.marginM;
  const river = rivers.find((r) => {
    for (let s = 0; s <= Math.min(near, total); s += RAIL_APPROACH.sampleM / 2) {
      if (toWater(r, pointAt(routed, arc, atEnd ? total - s : s)) < 0) return true;
    }
    return false;
  });
  if (!river) return null;
  const reach = Math.min(total / 2, widthNear(river, e) + 2 * RAIL_APPROACH.padM + RAIL_APPROACH.windowM + RAIL_APPROACH.marginM);
  const turn = atEnd ? maxTurnDeg(routed, arc, total - reach, total) : maxTurnDeg(routed, arc, 0, reach);
  if (turn <= RAIL_APPROACH.maxTurnDeg) return null;
  let k = atEnd ? routed.length - 1 : 0;
  while (atEnd ? k > 0 && arc[k] > total - reach : k < routed.length - 1 && arc[k] < reach) k += atEnd ? -1 : 1;
  const d = atEnd ? unit(routed[k], e) : unit(e, routed[k]);
  const far = atEnd ? { x: e.x - d.x * reach, z: e.z - d.z * reach } : { x: e.x + d.x * reach, z: e.z + d.z * reach };
  const hit: RiverHit = { s: atEnd ? total : 0, c: e, river, j: 0, n: d, sinA: 1 };
  const ch: Chord = atEnd
    ? { p: far, q: e, s0: total - reach, s1: total, hit, station: true, sin: 1, bank: true }
    : { p: e, q: far, s0: 0, s1: reach, hit, station: true, sin: 1, bank: true };
  return { ch, turn };
}

/** Why a chord cannot be laid (a blocked sample, a bend at the crossing, too oblique, rivers crossed other than once, water met more than once), or null. */
function chordBlocked(ch: Chord, ctx: ApproachCtx): string | null {
  const key = `${ctx.throughTown ? 't' : ''}${ch.p.x},${ch.p.z},${ch.q.x},${ch.q.z},${ch.hit.c.x},${ch.hit.c.z}`;
  const known = ctx.verdicts?.get(key);
  if (known !== undefined) return known;
  const why = chordFault(ch, ctx);
  ctx.verdicts?.set(key, why);
  return why;
}

/**
 * Metres a chord keeps from the middle of a road bridge (the half widths of both decks, and bank between them). The router's rule holds for the
 * crossing it chose; turned about that point, a chord 45 m from a road bridge came within 20 m of its middle and ran through its deck
 * (seed 2, four capitals, large).
 */
const CHORD_ROAD_M = 25;
/** And from its deck, whose ends lie farther than that from its middle over a wide river: metres from its middle line, which goes on `bankM` past the water. */
const CHORD_DECK = { m: 10, bankM: 10 } as const;

function chordFault(ch: Chord, ctx: ApproachCtx): string | null {
  const { rivers, blocked } = ctx;
  if (ctx.roadCrossings.some((c) => distToPolyline(c, [ch.p, ch.q]) < CHORD_ROAD_M)) return 'runs into a road bridge';
  if (ctx.roadDecks.some((c) => distToPolyline(c, [ch.p, ch.q]) < CHORD_DECK.m)) return 'runs over the end of a road bridge';
  const n = Math.max(1, Math.ceil(dist(ch.p, ch.q) / RAIL_APPROACH.sampleM));
  const heading = Math.atan2(ch.q.z - ch.p.z, ch.q.x - ch.p.x);
  for (let k = 0; k <= n; k++) {
    const p = { x: ch.p.x + ((ch.q.x - ch.p.x) * k) / n, z: ch.p.z + ((ch.q.z - ch.p.z) * k) / n };
    const why = blocked(p, heading);
    if (why && !(ctx.throughTown && why === 'settlement')) return `${why} at (${p.x.toFixed(0)}, ${p.z.toFixed(0)})`;
  }
  if (Math.abs(dist(ch.p, ch.hit.c) + dist(ch.hit.c, ch.q) - dist(ch.p, ch.q)) > 0.5) return 'station bend';
  if (ch.sin < MIN_SIN) return `crosses at ${((Math.asin(ch.sin) * 180) / Math.PI).toFixed(0)} deg to the river`;
  const crossings = riverHits([ch.p, ch.q], rivers).length;
  if (crossings !== (ch.bank ? 0 : 1)) return `crosses rivers ${crossings} times`;
  // One stretch over water however wide the water is taken (cell rounding, banks): no second deck
  // where it skims a bank.
  const wet = Math.max(...wetMax([ch.p, ch.q], ctx).slice(0, CHORD_PADS));
  return wet <= 1 ? null : `skims the water ${wet - 1} more times`;
}

/** Why a chord sample at p, heading along the chord (rad), cannot be laid, or null. */
export type Blocked = (p: V2, heading: number) => string | null;

export interface RoadSample { readonly p: V2; readonly h: number }

/** Road points within RAIL_APPROACH.roadNearM of a road bridge (a road crossing a river), every 4 m, with their heading. */
export function roadApproachSamples(roads: readonly (readonly V2[])[], crossings: readonly V2[]): RoadSample[] {
  const out: RoadSample[] = [];
  for (const r of roads) {
    for (let i = 0; i < r.length - 1; i++) {
      const L = dist(r[i], r[i + 1]);
      const h = Math.atan2(r[i + 1].z - r[i].z, r[i + 1].x - r[i].x);
      for (let t = 0; t <= L; t += RAIL_APPROACH.sampleM) {
        const p = { x: r[i].x + ((r[i + 1].x - r[i].x) * t) / (L || 1), z: r[i].z + ((r[i + 1].z - r[i].z) * t) / (L || 1) };
        if (crossings.some((c) => dist(c, p) < RAIL_APPROACH.roadNearM)) out.push({ p, h });
      }
    }
  }
  return out;
}

/** Those of them on the decks of the road bridges (CHORD_DECK). */
export const roadDeckSamples = (road: readonly RoadSample[], rivers: readonly RiverDef[]): V2[] =>
  road.filter((q) => rivers.some((r) => toWater(r, q.p) < CHORD_DECK.bankM)).map((q) => q.p);

/** A point heading `h` runs alongside a road approach: closer than roadGapM and within parallelDeg of its heading. */
export function alongside(road: readonly RoadSample[], p: V2, h: number): boolean {
  for (const q of road) {
    if (dist(q.p, p) >= RAIL_APPROACH.roadGapM) continue;
    let d = Math.abs(h - q.h) % Math.PI;
    d = Math.min(d, Math.PI - d);
    if ((d * 180) / Math.PI < RAIL_APPROACH.parallelDeg) return true;
  }
  return false;
}

/** How far (m) past each chord end its junction with the re-routed line is checked and logged (the test's 30 m plus slack). */
const JUNCTION_CHECK_M = 40;

/** A station this much (m) beyond a chord's reach anchors the chord (see findChord). */
const STATION_SNAP_M = 160;

/** Chord directions tried in turn, as rotations of the river normal (deg): perpendicular first. */
const CHORD_TURNS_DEG = [0, 10, -10, 20, -20, 30, -30] as const;

/** What straightApproach needs from generateRails for one line. */
export interface ApproachCtx {
  readonly rivers: readonly RiverDef[];
  readonly route: (a: V2, b: V2) => V2[] | null;
  /** A chord sample: ground plus running alongside a road bridge approach. */
  readonly blocked: Blocked;
  /** Ground only (map, grade, settlement, border): a faired junction point (settlements allowed there). */
  readonly ground: (p: V2) => string | null;
  readonly line: number;
  readonly log: ((n: RailApproachNote) => void) | null;
  /** Distance to the nearest river centre line (mapgen's grid), a cheap filter for wetRuns. */
  readonly nearRiver: (p: V2) => number;
  /** The road bridges (roads crossing rivers): a moved crossing keeps its centre roadClearM from them. */
  readonly roadCrossings: readonly V2[];
  /** Points along the decks of the road bridges (roadDeckSamples). */
  readonly roadDecks: readonly V2[];
  /** As the router's road-bridge rule (railgen RAIL_ROAD_BRIDGE.radiusM). */
  readonly roadClearM: number;
  /** A chord may go through a settlement that is not its line's own. */
  readonly throughTown?: boolean;
  /** How far (m) a crossing may move along its river; default RAIL_APPROACH.moveM. */
  readonly moveM?: number;
  /** What chordBlocked found, by chord: the tries of one line ask for the same ones. */
  readonly verdicts?: Map<string, string | null>;
}

/**
 * Terrain lays channel water on its cells within a river's half width of the centre line (terrain.ts
 * carveRivers); a cell centre is up to this much (m) from a point in the cell.
 */
const WET_PAD_M = 3;

/** wetRuns samples a line this often (m) and counts runs this long (m), as bridgeSites RAIL_SITE.stepM / minRunM. */
const WET_STEP_M = 2;

const WET_MIN_RUN_M = 6;

/** Distance (m) from p to the nearest river's water (its half width either side of the centre line); Infinity where it is surely more than `pad`. */
function waterM(p: V2, ctx: ApproachCtx, pad: number): number {
  // 6.0: mapgen's nearRiver is the distance to the water's edge when the rivers have a width profile, to the centre line before.
  const maxHalf = ctx.rivers.reduce((m, r) => Math.max(m, r.profile ? 0 : r.width / 2), 0) + pad;
  return ctx.nearRiver(p) < maxHalf + NEAR_RIVER_SLACK_M ? ctx.rivers.reduce((m, r) => Math.min(m, toWater(r, p)), Infinity) : Infinity;
}

/** mapgen's nearRiver is read off a coarse grid: allow this much (m) before the exact test. */
const NEAR_RIVER_SLACK_M = 24;

/** Water margins (m past the half width) at which a chord must meet the water once, and a re-routed line no more often than before. */
const WET_PADS_M = [0, WET_PAD_M, 10, 14] as const;

/** A chord meets the water once at the first so many of them; the last is for whole lines, which the drawn track may leave by a few metres. */
const CHORD_PADS = 3;

const wetMore = (a: readonly number[], b: readonly number[]): boolean => a.some((x, i) => x > b[i]);

/** A re-laid line may lie over so much more water than the routed one (share, and m on top): else it follows the river instead of crossing it. */
const WET_MORE = { k: 1.4, m: 25 } as const;

/**
 * How many separate stretches (at least WET_MIN_RUN_M long) of a polyline lie over river water, for each of WET_PADS_M:
 * a proxy for how many rail decks the sim will find on it (bridgeSites needs the terrain).
 */
const wetMax = (pts: readonly V2[], ctx: ApproachCtx): number[] => wetOf(pts, ctx).runs;

/** What wetMax counts, and the metres of the line over water (WET_PAD_M counted in, as terrain lays it). */
interface Wet { readonly runs: number[]; readonly m: number }
function wetOf(pts: readonly V2[], ctx: ApproachCtx): Wet {
  const arc = arcLengths(pts);
  const far = Math.max(...WET_PADS_M);
  const water: number[] = [];
  for (let s = 0; s <= arc[arc.length - 1]; s += WET_STEP_M) water.push(waterM(pointAt(pts, arc, s), ctx, far));
  const runs = WET_PADS_M.map((pad) => {
    let runs = 0;
    let len = 0;
    const close = (): void => { if (len >= WET_MIN_RUN_M) runs++; len = 0; };
    for (const d of water) if (d < pad) len += WET_STEP_M; else close();
    close();
    return runs;
  });
  return { runs, m: water.filter((d) => d < WET_PAD_M).length * WET_STEP_M };
}

/**
 * The crossing moved `off` m along its river (positive downstream in point order): the point there
 * and the river's normal, oriented like the original crossing's. Null past either river end.
 */
function movedHit(h: RiverHit, off: number): RiverHit | null {
  const rp = h.river.points;
  let j = h.j;
  let c = h.c;
  let left = Math.abs(off);
  const fwd = off > 0;
  for (;;) {
    const end = fwd ? rp[j + 1] : rp[j];
    const d = dist(c, end);
    if (d >= left) {
      const t = d > 0 ? left / d : 0;
      c = { x: c.x + (end.x - c.x) * t, z: c.z + (end.z - c.z) * t };
      break;
    }
    left -= d;
    c = end;
    j += fwd ? 1 : -1;
    if (j < 0 || j >= rp.length - 1) return null;
  }
  const t = unit(rp[j], rp[j + 1]);
  const side = -t.z * h.n.x + t.x * h.n.z >= 0 ? 1 : -1;
  return { s: h.s, c, river: h.river, j, n: { x: -t.z * side, z: t.x * side }, sinA: 1 };
}

/** River offsets (m) tried for a crossing: 0 first, then nearest first, downstream before upstream. */
function crossingOffsets(moveM: number): number[] {
  const out = [0];
  for (let d = RAIL_APPROACH.moveStepM; d <= moveM; d += RAIL_APPROACH.moveStepM) out.push(d, -d);
  return out;
}

/** The first chord that can be laid for crossing h (moved along the river if need be; `pass`: so many that can be laid are passed over), with its offset, or why none can. */
function findChord(h: RiverHit, pa: V2, pb: V2, total: number, prev: Chord | undefined, ctx: ApproachCtx, pass = 0): { ch: Chord; off: number } | string {
  let why = '';
  let left = pass;
  for (const off of crossingOffsets(ctx.moveM ?? RAIL_APPROACH.moveM)) {
    const hm = off === 0 ? h : movedHit(h, off);
    if (!hm || (off !== 0 && ctx.roadCrossings.some((c) => dist(c, hm.c) < ctx.roadClearM))) continue;
    // A station a little beyond the chord's reach would leave too short a piece to fair into: run
    // the chord from the station if that can be laid, else lay the chord on its own.
    for (const snap of [STATION_SNAP_M, 0]) {
      if (snap === 0 && !chordFor(hm, pa, pb, total, 0, STATION_SNAP_M).station) break;
      for (const rot of CHORD_TURNS_DEG) {
        const c0 = chordFor(hm, pa, pb, total, rot, snap);
        // A moved crossing's place along the line is known only roughly: widen its span by the move.
        const ch = off === 0 ? c0 : { ...c0, s0: c0.station && c0.p === pa ? 0 : c0.s0 - Math.abs(off), s1: c0.station && c0.q === pb ? total : c0.s1 + Math.abs(off) };
        const w = prev && ch.s0 < prev.s1 ? 'overlaps the previous chord' : chordBlocked(ch, ctx);
        if (!w && left-- <= 0) return { ch, off };
        if (off === 0) why ||= w ?? '';
        if (ch.station) break;
      }
    }
  }
  return why;
}

/** Half length (m) over which the routed piece's heading is averaged where a faired stretch joins it. */
const FAIR_HEADING_M = 12;

/**
 * Fair a re-routed piece into the chords it leaves (startDir) and joins (endDir): for the first of
 * RAIL_APPROACH.fairSpansM that works, the piece's first / last `span` m are resampled every stepM
 * and replaced by the smoothest curve held straight along the chord at the chord end and to the
 * piece's own position and mean heading `span` m in (a piece too short for that is faired whole).
 * A span is laid only if no faired point is on blocked ground and it crosses no more rivers than the
 * piece; the first whose turns from the chord
 * through the faired stretch stay within maxTurnDeg per stepM is taken, else the one that turns
 * least. The rest of the piece keeps its vertices. Null when every span is blocked.
 */
function fairPiece(piece: readonly V2[], startDir: V2 | null, endDir: V2 | null, ctx: ApproachCtx): { pts: V2[]; turn: number } | null {
  if (!startDir && !endDir) return { pts: [...piece], turn: 0 };
  let best: { pts: V2[]; turn: number } | null = null;
  const pieceHits = riverHits(piece, ctx.rivers).length;
  const pieceWet = wetMax(piece, ctx);
  const arc = arcLengths(piece);
  const L = arc[arc.length - 1];
  const h0 = RAIL_APPROACH.stepM;
  for (const span of RAIL_APPROACH.fairSpansM) {
    const reach = span + FAIR_HEADING_M + 2 * h0;
    const short = (startDir ? reach : 0) + (endDir ? reach : 0) >= L;
    // The stretch faired from each chord end (all of a short piece).
    const a = startDir ? (short ? L : span) : 0;
    const b = endDir ? (short ? L : span) : 0;
    let out: V2[] | null;
    if (short) {
      const n = Math.max(2, Math.round(L / h0));
      const h = L / n;
      const pts = pointsAt(piece, arc, Array.from({ length: n + 1 }, (_, k) => k * h));
      // A station end (no chord) takes the heading of the circle through both ends tangent to the
      // chord (the chord heading mirrored in the line between the ends), so the turn is spread evenly.
      const u = unit(pts[0], pts[n]);
      const mirror = (d: V2): V2 => { const k = 2 * (u.x * d.x + u.z * d.z); return { x: k * u.x - d.x, z: k * u.z - d.z }; };
      const tStart = startDir ?? (endDir ? mirror(endDir) : u);
      const fwd = endDir ?? (startDir ? mirror(startDir) : u);
      const back = { x: -tStart.x, z: -tStart.z };
      out = elastic(pts, pts.map((_, i) => i > 0 && i < n), ray(pts[0], back, h), ray(pts[n], fwd, h));
    } else {
      out = [...piece];
      if (startDir) out = fairEnd(out, startDir, span, false);
      if (out && endDir) out = fairEnd(out, endDir, span, true);
    }
    // (the water is counted last, it costs most: not for a curve that turns no less than one found)
    let turn = out ? fairTurn(out, startDir, endDir, a, b, ctx) : Infinity;
    if (out && turn < (best?.turn ?? Infinity) && (riverHits(out, ctx.rivers).length > pieceHits || wetMore(wetMax(out, ctx), pieceWet))) turn = Infinity;
    if (out && turn <= RAIL_APPROACH.maxTurnDeg) return { pts: out, turn };
    if (out && turn < (best?.turn ?? Infinity)) best = { pts: out, turn };
  }
  return best;
}

/** Fair one end of a polyline (atEnd: its last `span` m) into a chord heading `dir` along the line. */
function fairEnd(pts: readonly V2[], dir: V2, span: number, atEnd: boolean): V2[] | null {
  const seq = atEnd ? [...pts].reverse() : [...pts];
  const d = atEnd ? { x: -dir.x, z: -dir.z } : dir;
  const arc = arcLengths(seq);
  const h = RAIL_APPROACH.stepM;
  const n = Math.ceil(span / h);
  const run = pointsAt(seq, arc, Array.from({ length: n + 1 }, (_, k) => k * h));
  // The far clamp: the piece's point one step past the run and its mean heading over FAIR_HEADING_M
  // either side (the routed piece turns in steps of several degrees; one step must not set it).
  const s1 = (n + 1) * h;
  const [b0, b1] = pointsAt(seq, arc, [s1 - FAIR_HEADING_M, s1 + FAIR_HEADING_M]);
  const t = unit(b0, b1);
  const anchor = pointAt(seq, arc, s1);
  const faired = elastic([...run, anchor], [...run.map((_, i) => i > 0), false], ray(run[0], { x: -d.x, z: -d.z }, h), ray(anchor, t, h));
  if (!faired) return null;
  const rest = seq.filter((_, k) => arc[k] > s1 + FAIR_HEADING_M);
  const out = [...faired, ...rest];
  return atEnd ? out.reverse() : out;
}

/** The largest turn (deg per stepM) from the chords through the faired stretches; Infinity if a faired point is on blocked ground. */
function fairTurn(out: readonly V2[], startDir: V2 | null, endDir: V2 | null, a: number, b: number, ctx: ApproachCtx): number {
  const h = RAIL_APPROACH.stepM;
  const first = out[0];
  const last = out[out.length - 1];
  const withChords = [
    ...(startDir ? [{ x: first.x - startDir.x * 2 * h, z: first.z - startDir.z * 2 * h }, { x: first.x - startDir.x * h, z: first.z - startDir.z * h }] : []),
    ...out,
    ...(endDir ? [{ x: last.x + endDir.x * h, z: last.z + endDir.z * h }, { x: last.x + endDir.x * 2 * h, z: last.z + endDir.z * 2 * h }] : []),
  ];
  const arc = arcLengths(withChords);
  const L = arc[arc.length - 1];
  const pre = startDir ? 2 * h : 0;
  const oa = arcLengths(out);
  const OL = oa[oa.length - 1];
  // The router itself may pass through other settlements (at a cost), so a faired stretch may too.
  const open = out.every((p, k) => {
    if ((!startDir || oa[k] > a + 2 * h) && (!endDir || oa[k] < OL - b - 2 * h)) return true;
    const why = ctx.ground(p);
    return why === null || why === 'settlement';
  });
  if (!open) return Infinity;
  // From the chord through the faired stretch; past it the piece keeps its routed shape.
  return Math.max(startDir ? maxTurnDeg(withChords, arc, 0, pre + a) : 0, endDir ? maxTurnDeg(withChords, arc, L - 2 * h - b, L) : 0);
}

/**
 * Straight approaches (RAIL_APPROACH): every crossing of the routed line whose approach turns more
 * than the limit gets a chord (moved along the river if none can be laid where it is), and the line
 * is re-routed between the chords and faired into them. A crossing with no chord keeps its routed
 * approach; the whole line keeps its route if a re-routed piece cannot be found or faired, or the
 * new line would cross rivers more often. Each case is logged.
 */
export function straightApproach(routed: V2[], ctx: ApproachCtx): V2[] {
  // 6.0: a chord is chosen for its own ground, and the line may still turn hard where it joins it, or cross once more and keep its
  // routed bends. Then the next chords are tried, and the line that turns least as laid is kept.
  let best: { pts: V2[]; turn: number; notes: RailApproachNote[] } | null = null;
  const pieces = new Map<string, V2[] | null>(); // (the tries share most pieces)
  const verdicts = new Map<string, string | null>();
  const route = (a: V2, b: V2): V2[] | null => {
    const key = `${a.x},${a.z},${b.x},${b.z}`;
    if (!pieces.has(key)) pieces.set(key, ctx.route(a, b));
    return pieces.get(key)!;
  };
  // (The places named here lie on the maps before 6.1's mountains; the squeeze itself does not depend on them. Squeezed between a town and the map border no chord lies clear of both, and the line bent 35 deg on its deck: seed 5, four capitals, large. The
  // router goes through a town there, at a cost, so where no line is straight without it the chord may too, if the line is straight then. Last, the crossings may move farther:
  // where a river runs 150 m from the map border, no chord nearer by left the line room to turn, and it bent 36 deg on its deck.)
  const old = measure(routed, ctx);
  for (const { throughTown, moveM, pass } of chordTries(old.hits.flatMap((x, i) => (x.turn > RAIL_APPROACH.maxTurnDeg ? [i] : [])))) {
    const notes: RailApproachNote[] = [];
    const pts = layChords(routed, old, { ...ctx, route, verdicts, throughTown, moveM, log: (n) => { notes.push(n); } }, pass);
    const turn = laidTurn(pts, pts === routed, ctx.rivers);
    if (!best || (turn < best.turn && (!throughTown || turn <= RAIL_APPROACH.maxTurnDeg))) best = { pts, turn, notes };
    if (best.turn <= RAIL_APPROACH.maxTurnDeg) break;
  }
  if (ctx.log) best!.notes.forEach(ctx.log);
  return best!.pts;
}

/** Chords passed over for each crossing, try by try (straightApproach). */
const CHORD_PASSES = [0, 1, 3, 6, 11, 18] as const;

/** How far (m) a crossing may move, and the chords passed over, when it is moved on its own (straightApproach's last tries). */
const CHORD_FAR = { moveM: 330, passes: [6, 12, 15, 18, 22, 27, 33, 38, 45, 52, 60, 70] } as const;

interface ChordTry { readonly throughTown: boolean; readonly moveM: number; readonly pass: (crossing: number) => number }

/** What straightApproach tries in turn while no line laid is straight: off the towns, through them, then one crossing after another (of those that turn too hard: `sharp`) moved far. */
function chordTries(sharp: readonly number[]): ChordTry[] {
  const out: ChordTry[] = [];
  for (const throughTown of [false, true]) for (const n of CHORD_PASSES) out.push({ throughTown, moveM: RAIL_APPROACH.moveM, pass: () => n });
  for (const n of CHORD_FAR.passes) for (const i of sharp) out.push({ throughTown: true, moveM: CHORD_FAR.moveM, pass: (c) => (c === i ? n : 0) });
  return out;
}

/** The hardest turn (deg per stepM) at the crossings of a line: over the deck and windowM, on a re-laid line to JUNCTION_CHECK_M past the chord too. */
function laidTurn(pts: readonly V2[], asRouted: boolean, rivers: readonly RiverDef[]): number {
  const arc = arcLengths(pts);
  const more = asRouted ? 0 : RAIL_APPROACH.marginM + JUNCTION_CHECK_M;
  return riverHits(pts, rivers).reduce((m, h) => {
    const half = (widthNear(h.river, h.c) / 2 + RAIL_APPROACH.padM) / Math.max(h.sinA, MIN_SIN) + RAIL_APPROACH.windowM + more;
    return Math.max(m, maxTurnDeg(pts, arc, h.s - half, h.s + half));
  }, 0);
}

/** The routed line as every try measures itself against it: its crossings with the hardest turn at each, and its water. */
interface Routed { readonly hits: readonly { readonly h: RiverHit; readonly turn: number }[]; readonly wet: Wet }
function measure(routed: readonly V2[], ctx: ApproachCtx): Routed {
  const arc = arcLengths(routed);
  const hits = riverHits(routed, ctx.rivers).map((h) => {
    const half = (widthNear(h.river, h.c) / 2 + RAIL_APPROACH.padM) / Math.max(h.sinA, MIN_SIN) + RAIL_APPROACH.windowM;
    return { h, turn: maxTurnDeg(routed, arc, h.s - half, h.s + half) };
  });
  return { hits, wet: wetOf(routed, ctx) };
}

function layChords(routed: V2[], old: Routed, ctx: ApproachCtx, pass: (crossing: number) => number): V2[] {
  const { rivers } = ctx;
  const arc = arcLengths(routed);
  const total = arc[arc.length - 1];
  const pa = routed[0];
  const pb = routed[routed.length - 1];
  const chords: Chord[] = [];
  const turns: number[] = [];
  const moved: number[] = [];
  const note = (h: RiverHit, turnDeg: number, result: RailApproachNote['result'], detail = ''): void => {
    ctx.log?.({ line: ctx.line, x: h.c.x, z: h.c.z, turnDeg, result, detail });
  };
  for (const [i, { h, turn }] of old.hits.entries()) {
    if (turn <= RAIL_APPROACH.maxTurnDeg) continue;
    const found = findChord(h, pa, pb, total, chords[chords.length - 1], ctx, pass(i));
    if (typeof found === 'string') { note(h, turn, 'blocked', found); continue; }
    chords.push(found.ch);
    turns.push(turn);
    moved.push(found.off);
  }
  for (const atEnd of [false, true]) {
    const b = bankChord(routed, arc, rivers, atEnd);
    if (!b) continue;
    const next = atEnd ? chords[chords.length - 1] : chords[0];
    if (next && (atEnd ? next.q === pb : next.p === pa)) continue; // its crossing chord already ends at this station
    const why = next && (atEnd ? b.ch.s0 < next.s1 : b.ch.s1 > next.s0) ? 'overlaps a crossing chord' : chordBlocked(b.ch, ctx);
    if (why) { note(b.ch.hit, b.turn, 'blocked', `bank: ${why}`); continue; }
    if (atEnd) { chords.push(b.ch); turns.push(b.turn); moved.push(0); } else { chords.unshift(b.ch); turns.unshift(b.turn); moved.unshift(0); }
  }
  if (chords.length === 0) return routed;
  const fail = (result: RailApproachNote['result'], detail = ''): V2[] => {
    chords.forEach((c, i) => note(c.hit, turns[i], result, detail));
    return routed;
  };
  const out: V2[] = [];
  let unfaired = false;
  let from = pa;
  let fromDir: V2 | null = null;
  // Index in `out` of each chord's p and q.
  const pAt: number[] = [];
  const qAt: number[] = [];
  for (let i = 0; i <= chords.length; i++) {
    const ch = i < chords.length ? chords[i] : null;
    const to = ch ? ch.p : pb;
    if (i > 0) qAt.push(out.length); // the previous chord's q starts this piece
    if (from !== to) {
      const piece = ctx.route(from, to);
      if (!piece) return fail('unroutable');
      const faired = fairPiece(piece, fromDir, ch ? unit(ch.p, ch.q) : null, ctx);
      // 6.0: no fairing fits (every span of it meets blocked ground): the piece joins the chords as routed. The chords
      // still carry the line straight over each deck and windowM + marginM beyond it; the bend is at the junction, where
      // the routed line had its own. (Before, such a line lost every chord: its decks were crossed as routed.)
      if (!faired) unfaired = true;
      out.push(...(faired ? faired.pts : piece));
    } else {
      out.push(to);
    }
    if (ch) { pAt.push(out.length - 1); from = ch.q; fromDir = unit(ch.p, ch.q); }
  }
  if (riverHits(out, rivers).length > old.hits.length) return fail('extraCrossing');
  const wet = wetOf(out, ctx);
  if (wetMore(wet.runs, old.wet.runs) || wet.m > WET_MORE.k * old.wet.m + WET_MORE.m) return fail('extraCrossing');
  // Each chord's junctions as laid: the turn from JUNCTION_CHECK_M before p to JUNCTION_CHECK_M past q.
  const oa = arcLengths(out);
  chords.forEach((c, i) => {
    const turn = maxTurnDeg(out, oa, oa[pAt[i]] - JUNCTION_CHECK_M, oa[qAt[i]] + JUNCTION_CHECK_M);
    const sharp = turn > RAIL_APPROACH.maxTurnDeg ? `junction ${turn.toFixed(1)} deg` : '';
    note(c.hit, turns[i], c.bank ? 'bank' : moved[i] !== 0 ? 'moved' : c.station ? 'station' : 'straight', [moved[i] !== 0 ? `${moved[i]} m` : '', sharp, unfaired && sharp ? 'a junction not faired' : ''].filter(Boolean).join(', '));
  });
  return out;
}
