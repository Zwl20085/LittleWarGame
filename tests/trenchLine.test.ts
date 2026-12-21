import { describe, expect, it } from 'vitest';
import { CELL, traceTrenchLine, type LineProbe } from '../src/sim/trenchLine';
import { FIELDWORKS_TABLE } from '../src/sim/fieldworksTable';
import type { V2 } from '../src/sim/vec';

/** 5.1 trench line tracing (trenchLine.ts): pure, deterministic, avoids roads / rail / water / houses. */

const flat = (): number => 0;
const free = (): number => CELL.free;

function probe(cell: (x: number, z: number) => number = free, height: (x: number, z: number) => number = flat): LineProbe {
  return { cell, height };
}

const pieces = (runs: readonly (readonly V2[])[]): [V2, V2][] => runs.flatMap((r) => r.slice(1).map((p, i) => [r[i], p] as [V2, V2]));

/** Points along every bay (both ends and every metre between). */
function along(runs: readonly (readonly V2[])[]): V2[] {
  const out: V2[] = [];
  for (const [a, b] of pieces(runs)) {
    const n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z));
    for (let k = 0; k <= n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n });
  }
  return out;
}

const A = { x: 0, z: 0 };
const B = { x: 200, z: 0 };
/** Facing +z: the enemy is north. */
const NORTH = Math.PI / 2;

describe('traceTrenchLine', () => {
  it('is deterministic', () => {
    const hill = (x: number, z: number): number => Math.sin(x / 23) * 3 + z * 0.05;
    const p = probe((x) => (x > 90 && x < 96 ? CELL.hard : CELL.free), hill);
    const r1 = traceTrenchLine(p, A, B, NORTH);
    const r2 = traceTrenchLine(p, A, B, NORTH);
    expect(r1.length).toBeGreaterThan(0);
    expect(JSON.stringify(r1)).toBe(JSON.stringify(r2));
  });

  it('is one continuous run of bays about bayM long with traverses on open ground', () => {
    const runs = traceTrenchLine(probe(), A, B, NORTH);
    expect(runs.length).toBe(1);
    const ps = pieces(runs);
    for (const [a, b] of ps) {
      const l = Math.hypot(b.x - a.x, b.z - a.z);
      expect(l).toBeGreaterThan(FIELDWORKS_TABLE.bayM * 0.7);
      expect(l).toBeLessThan(FIELDWORKS_TABLE.bayM * 1.4);
    }
    // Traverses: interior vertices alternate either side of the trace.
    const r = runs[0];
    const offs = r.slice(1, -1).map((p) => Math.sign(p.z));
    for (let i = 1; i < offs.length; i++) expect(offs[i]).toBe(-offs[i - 1]);
    // Runs from end to end of the ordered line.
    expect(r[0].x).toBeLessThan(5);
    expect(r[r.length - 1].x).toBeGreaterThan(195);
  });

  it('breaks at a road and at rail and never crosses them', () => {
    // Road band 98..104 across the line, rail band 150..152 (both already include their clearance).
    const cell = (x: number): number => ((x > 98 && x < 104) || (x > 150 && x < 152) ? CELL.hard : CELL.free);
    const runs = traceTrenchLine(probe(cell), A, B, NORTH);
    expect(runs.length).toBe(3);
    for (const p of along(runs)) expect(cell(p.x)).toBe(CELL.free);
  });

  it('keeps out of water and building footprints, and ties a flank into a wood', () => {
    const wood = (x: number): boolean => x > 236;
    const pond = (x: number, z: number): boolean => Math.hypot(x - 60, z) < 9;
    const cell = (x: number, z: number): number => (wood(x) || pond(x, z) ? CELL.anchor : CELL.free);
    const runs = traceTrenchLine(probe(cell), A, B, NORTH);
    for (const p of along(runs)) expect(cell(p.x, p.z)).toBe(CELL.free);
    const last = runs[runs.length - 1];
    // The east end runs on past the ordered end to the wood's edge (anchored flank).
    expect(last[last.length - 1].x).toBeGreaterThan(225);
    expect(last[last.length - 1].x).toBeLessThan(237);
  });

  it('does not extend a flank that finds no anchor', () => {
    const runs = traceTrenchLine(probe(), A, B, NORTH);
    const r = runs[runs.length - 1];
    expect(r[r.length - 1].x).toBeLessThan(B.x + 1);
  });

  it('sites the trench where the ground ahead does not hide the approach', () => {
    // The ground rises 6 m to a flat top from z=-6 to z=+6: from the ordered line (z=0) the rise
    // ahead hides the approach; a few metres forward, on the top, it does not.
    const h = (_x: number, z: number): number => Math.max(0, Math.min(6, (z + 6) * 0.5));
    const runs = traceTrenchLine(probe(free, h), A, B, NORTH);
    const mean = along(runs).reduce((s, p) => s + p.z, 0) / along(runs).length;
    expect(mean).toBeGreaterThanOrEqual(3);
  });

  it('drops a run too short to hold', () => {
    const cell = (x: number): number => (x > 10 && x < 190 ? CELL.hard : CELL.free);
    expect(traceTrenchLine(probe(cell), A, B, NORTH).length).toBe(0);
  });
});
