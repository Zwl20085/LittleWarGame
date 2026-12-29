import { describe, expect, it } from 'vitest';
import { generateMap, type MapSize } from '../src/sim/mapgen';
import { Terrain } from '../src/sim/terrain';
import type { TransportState } from '../src/sim/transportstate';
import { RailField } from '../src/render/railField';
import { cumulative, type LineCrossing, type P2 } from '../src/render/trains/crossings';
import { SNAP_M } from '../src/render/trains/consist';
import { LINE_SHAPE } from '../src/render/trains/lineShape';
import { TRAIN_SCALE } from '../src/render/trains/trainArt';
import { BED_HALF_TOP } from '../src/render/trains/trackGeometry';

/**
 * 5.0: the DRAWN rail line (railField: smoothLine + straightenSpans over the sim's line) at every
 * rail deck of the 18 survey maps, generated from the current router (straight approaches, sim's
 * railApproach.ts), so the test follows the router as it changes. Turn measure as the sim's
 * (tests/railApproach.test.ts): the angle between consecutive 3 m chords, every 0.5 m.
 */
const MAPS: [number, number, MapSize][] = [
  ...Array.from({ length: 12 }, (_, k): [number, number, MapSize] => [k + 1, 4, 'medium']),
  [1, 2, 'medium'], [4, 2, 'medium'], [7, 2, 'medium'], [2, 4, 'large'], [5, 4, 'large'], [9, 4, 'large'],
];
const WINDOW_M = 60;
/** Deck + chord + margin + 30 m past the junction (sim's JUNCTION_WINDOW_M). */
const JUNCTION_WINDOW_M = 60 + 24 + 30;
const LIMIT_DEG = 6;

/**
 * Decks the router could not straighten: none since 6.0. (5.x listed two on 6/4/medium, where the river ran 71 m from
 * the west map edge and every chord left the map; the sim line bent 30 deg ON the deck. 6.0 prepares the river where a
 * line crosses it, mapgen RIVER.railCrossM, and a line whose junction cannot be faired keeps its chords. On 5/4/large before 6.1 a
 * town stood 60 m from the north map edge beside a river's mouth: the chord there went through the town's edge, railApproach.straightApproach.)
 */
const KNOWN_BENT: string[] = [];

/** Rail span girders (assets-src/water/bridge_modules.py): inner face of the top flange, authored for a 4.4 m bed. */
const GIRDER_INNER_M = 2.21 * (2 * BED_HALF_TOP) / 4.4;
/** Widest car half width below the girder top (loco, consist.glb), and the longest car. */
const CAR_HALF_M = 1.35 * TRAIN_SCALE;
const CAR_LEN_M = 11.5 * TRAIN_SCALE;
const MIN_CLEAR_M = 0.3;

function pointAt(pts: readonly P2[], arc: readonly number[], s: number): P2 {
  let k = 0;
  while (k < pts.length - 2 && arc[k + 1] < s) k++;
  const L = arc[k + 1] - arc[k] || 1;
  const t = Math.max(0, Math.min(1, (s - arc[k]) / L));
  return { x: pts[k].x + (pts[k + 1].x - pts[k].x) * t, z: pts[k].z + (pts[k + 1].z - pts[k].z) * t };
}

function maxTurn(pts: readonly P2[], s0: number, s1: number): number {
  const arc = cumulative(pts);
  const L = arc[arc.length - 1];
  let worst = 0;
  for (let s = Math.max(3, s0); s <= Math.min(L - 3, s1); s += 0.5) {
    const a = pointAt(pts, arc, s - 3), b = pointAt(pts, arc, s), c = pointAt(pts, arc, s + 3);
    let d = Math.abs(Math.atan2(c.z - b.z, c.x - b.x) - Math.atan2(b.z - a.z, b.x - a.x));
    if (d > Math.PI) d = 2 * Math.PI - d;
    worst = Math.max(worst, (d * 180) / Math.PI);
  }
  return worst;
}

function distTo(pts: readonly P2[], p: P2): number {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], dx = pts[i + 1].x - a.x, dz = pts[i + 1].z - a.z;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(a.x + dx * t - p.x, a.z + dz * t - p.z));
  }
  return best;
}

/** Arc length on `pts` closest to p (1 m steps). */
function nearestS(pts: readonly P2[], arc: readonly number[], p: P2): number {
  let best = 0, bd = Infinity;
  for (let s = 0; s <= arc[arc.length - 1]; s += 1) {
    const q = pointAt(pts, arc, s);
    const d = Math.hypot(q.x - p.x, q.z - p.z);
    if (d < bd) { bd = d; best = s; }
  }
  return best;
}

/** Largest offset of a car body centreline (laid as a chord of the drawn line) from the deck axis, within the deck. */
function bodyOffAxis(pts: readonly P2[], arc: readonly number[], c: LineCrossing): number {
  const ax = c.x1 - c.x0, az = c.z1 - c.z0, al = Math.hypot(ax, az) || 1, ux = ax / al, uz = az / al;
  let worst = 0;
  for (let sc = c.s0 - CAR_LEN_M; sc <= c.s1 + CAR_LEN_M; sc += 0.5) {
    const r = pointAt(pts, arc, sc - CAR_LEN_M / 2), f = pointAt(pts, arc, sc + CAR_LEN_M / 2);
    for (let q = 0; q <= 8; q++) {
      const x = r.x + ((f.x - r.x) * q) / 8, z = r.z + ((f.z - r.z) * q) / 8;
      const along = (x - c.x0) * ux + (z - c.z0) * uz;
      if (along >= 0 && along <= al) worst = Math.max(worst, Math.abs(-(x - c.x0) * uz + (z - c.z0) * ux));
    }
  }
  return worst;
}

interface Survey { decks: number; turn: string[]; bent: string[]; sharper: string[]; shift: string[]; clear: string[]; minClear: number }

function survey(): Survey {
  const out: Survey = { decks: 0, turn: [], bent: [], sharper: [], shift: [], clear: [], minClear: Infinity };
  for (const [seed, factions, size] of MAPS) {
    const map = generateMap({ seed, factions, size });
    const lines = (map.rails ?? []).map((r, id) => ({ id, a: -1, b: -1, pts: r.pts, cum: [], len: 0, cut: false, owner: -1, heldBy: -1, built: false }));
    const st = { roads: null, stations: [], lines, trains: [], riders: [], jobs: [], builtRoads: [], sidings: [], nextId: 0, version: 1 } as unknown as TransportState;
    const rf = new RailField(new Terrain(map), () => st, () => '#888888', true, false);
    rf.update(0, 0);
    const drawn = (rf as unknown as { linePts: P2[][] }).linePts;
    for (const c of rf.railCrossings()) {
      out.decks++;
      const pts = drawn[c.line];
      const arc = cumulative(pts);
      const sim = lines[c.line].pts;
      const simArc = cumulative(sim);
      const tag = `${seed}/${factions}/${size} line ${c.line} at (${((c.x0 + c.x1) / 2).toFixed(0)}, ${((c.z0 + c.z1) / 2).toFixed(0)})`;
      const known = KNOWN_BENT.includes(tag);
      const near = maxTurn(pts, c.s0 - WINDOW_M, c.s1 + WINDOW_M);
      if (near > LIMIT_DEG && !known) out.turn.push(`${tag}: ${near.toFixed(1)} deg`);
      const on = maxTurn(pts, c.s0 + 3, c.s1 - 3);
      if (on > 0.5) out.bent.push(tag);
      // The drawn line is never sharper than the sim's over the junction window.
      const sm = nearestS(sim, simArc, pointAt(pts, arc, (c.s0 + c.s1) / 2));
      const half = (c.s1 - c.s0) / 2;
      const dT = maxTurn(pts, c.s0 - JUNCTION_WINDOW_M, c.s1 + JUNCTION_WINDOW_M);
      // (The two windows do not end at the same place of a corner: the drawn line may lie maxShiftM along. The sim's reaches that much farther.)
      const simHalf = half + JUNCTION_WINDOW_M + LINE_SHAPE.maxShiftM;
      const sT = maxTurn(sim, sm - simHalf, sm + simHalf);
      // (The listed decks: the drawn deck bends 31.0 / 31.6 deg where the sim's bends 30.2 / 30.3.)
      if (dT > Math.max(LIMIT_DEG, sT + 0.5) && !known) out.sharper.push(`${tag}: drawn ${dT.toFixed(1)} vs sim ${sT.toFixed(1)} deg`);
      let shift = 0;
      for (let s = Math.max(0, c.s0 - WINDOW_M); s <= Math.min(arc[arc.length - 1], c.s1 + WINDOW_M); s += 2) shift = Math.max(shift, distTo(sim, pointAt(pts, arc, s)));
      if (shift > LINE_SHAPE.maxShiftM + 0.01) out.shift.push(`${tag}: ${shift.toFixed(2)} m`);
      const margin = GIRDER_INNER_M - CAR_HALF_M - bodyOffAxis(pts, arc, c);
      if (!known) out.minClear = Math.min(out.minClear, margin);
      if (margin < MIN_CLEAR_M) out.clear.push(`${tag}: ${margin.toFixed(2)} m`);
    }
  }
  return out;
}

describe('drawn rail line at every deck of the 18 survey maps, from the current router', () => {
  const s = survey();
  it('finds the decks', () => {
    process.stdout.write(`track approaches: ${s.decks} decks, least girder clearance ${s.minClear.toFixed(2)} m (listed decks aside)\n`);
    expect(s.decks).toBeGreaterThan(35);
  });
  it('within 60 m of every deck end the drawn line turns at most 6 deg per 3 m (listed decks aside)', () => {
    expect(s.turn).toEqual([]);
  });
  it('every deck is drawn straight but the listed ones', () => {
    expect(s.bent).toEqual(KNOWN_BENT);
  });
  it('the drawn line is never sharper than the sim line over deck + junction window', () => {
    expect(s.sharper).toEqual([]);
  });
  it('near every deck the drawn line stays within the smoothing cap of the sim line, and cars still snap to it', () => {
    expect(s.shift).toEqual([]);
    expect(SNAP_M).toBeGreaterThan(LINE_SHAPE.maxShiftM);
  });
  it('car bodies clear the span girders on every deck but the listed (bent) ones', () => {
    expect(s.clear.map((c) => c.replace(/: .*/, ''))).toEqual(KNOWN_BENT);
  });
}, 600000);
