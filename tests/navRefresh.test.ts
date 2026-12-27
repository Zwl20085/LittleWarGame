import { beforeAll, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch, type Match } from '../src/sim/sim';
import { NavGrid } from '../src/sim/nav';
import { EdgeTable, FlowField } from '../src/sim/flowfield';
import { bridgeSites } from '../src/sim/bridgeSites';
import { noteBridgeHit } from '../src/sim/bridgeDamage';
import { onBridgeRepaired } from '../src/sim/bridgeCut';
import { PONTOON } from '../src/sim/engineering';
import { Ground } from '../src/sim/terrain';
import { paintRoad } from '../src/sim/transportjobs';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';
import { labelRegions, updateRegions } from '../src/sim/navRegions';

/** The water between two points on dry ground: its two banks and its middle (null: no water, or wider than a pontoon goes). */
function waterSpan(world: World, from: V2, to: V2): { a: V2; b: V2; mid: V2 } | null {
  const at = (k: number): V2 => ({ x: from.x + (to.x - from.x) * k, z: from.z + (to.z - from.z) * k });
  const n = Math.ceil(Math.hypot(to.x - from.x, to.z - from.z) / 4);
  let a: V2 | null = null;
  for (let k = 1; k <= n; k++) {
    const wet = world.terrain.groundAt(at(k / n).x, at(k / n).z) === Ground.Water;
    if (wet && !a) a = at((k - 1) / n);
    if (wet || !a) continue;
    const b = at(k / n);
    return Math.hypot(b.x - a.x, b.z - a.z) > PONTOON.maxSpan ? null : { a, b, mid: { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 } };
  }
  return null;
}

/**
 * Local nav refresh (5.0 bridges): after a runtime terrain change every grid must equal a grid
 * built from scratch on the new terrain (costs, walkability, building flags, region partition),
 * and the flow fields it kept must give the same paths as fresh ones.
 */
const cfg = (seed: number) => ({ mapId: 'generated' as const, factions: 4, infoMode: 'open' as const, seed, difficulty: 'normal' as const, playerSlot: 0, spectate: true });

interface GridInternals { walk: Uint8Array; built: Uint8Array; fields: Map<number, unknown>; edges: EdgeTable | null }
const inner = (g: NavGrid): GridInternals => g as unknown as GridInternals;

const diffAt = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
  if (a.length !== b.length) return -2;
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return k;
  return -1;
};

/** Same partition of cells into regions (labels may be renamed) and the same region sizes. */
function samePartition(a: NavGrid, b: NavGrid): string {
  const ab = new Map<number, number>();
  const ba = new Map<number, number>();
  for (let j = 0; j < a.nz; j++) {
    for (let i = 0; i < a.nx; i++) {
      const p = { x: i * a.cell, z: j * a.cell };
      const la = a.regionAt(p);
      const lb = b.regionAt(p);
      if ((la === 0) !== (lb === 0)) return `blocked mismatch at ${i},${j}`;
      if (la === 0) continue;
      if ((ab.get(la) ?? lb) !== lb || (ba.get(lb) ?? la) !== la) return `region mismatch at ${i},${j}`;
      ab.set(la, lb);
      ba.set(lb, la);
    }
  }
  for (const [la, lb] of ab) if (a.regionCells(la) !== b.regionCells(lb)) return `size mismatch ${la}/${lb}`;
  return 'same';
}

/** The grids the match's units use (foot, wheeled, tracked), with flow fields toward several goals. */
function warmGrids(w: World, goals: V2[], starts: V2[]): NavGrid[] {
  const kinds = ['infantry', 'supply_truck', 'medium_tank'];
  const grids = [...new Set(kinds.map((id) => w.navFor(w.spawnUnit(0, id, w.hqPos(0)))))];
  for (const g of grids) for (const goal of goals) for (const s of starts) g.pathByField(s, goal);
  return grids;
}

function expectFresh(w: World, grids: NavGrid[], goals: V2[], starts: V2[]): void {
  for (const g of grids) {
    const f = new NavGrid(w.terrain, g.cls);
    expect(diffAt(g.cost, f.cost)).toBe(-1);
    expect(diffAt(inner(g).walk, inner(f).walk)).toBe(-1);
    expect(diffAt(inner(g).built, inner(f).built)).toBe(-1);
    expect(samePartition(g, f)).toBe('same');
    expectFloodLabels(g);
    // The patched edge table equals one built from the new costs.
    const e = inner(g).edges;
    if (e) {
      const fresh = new EdgeTable(g.cost, g.nx, g.nz, g.cell);
      expect(diffAt(e.w, fresh.w)).toBe(-1);
      expect(e.ring).toBeGreaterThan(fresh.w.reduce((a, b) => Math.max(a, b), 0));
    }
    for (const goal of goals) for (const s of starts) expect(g.pathByField(s, goal)).toEqual(f.pathByField(s, goal));
    // Kept (and rewound) fields hold exactly the values of fresh ones once settled to the same starts.
    for (const goal of goals) {
      const kept = g.flowField(goal);
      const fresh = f.flowField(goal);
      expect(!!kept).toBe(!!fresh);
      if (!kept || !fresh) continue;
      for (const s of starts) {
        const k = Math.round(s.z / g.cell) * g.nx + Math.round(s.x / g.cell);
        kept.settle(k);
        fresh.settle(k);
      }
      let bad = -1;
      for (let k = 0; k < kept.n; k++) if (kept.value(k) !== fresh.value(k)) { bad = k; break; }
      expect(bad).toBe(-1);
    }
  }
}

const fieldCount = (grids: NavGrid[]): number => grids.reduce((n, g) => n + inner(g).fields.size, 0);

/** The flood fill buildRegions used before 5.0 (8-way, no diagonal squeeze), as the reference. */
function floodLabels(cost: Float32Array, nx: number, nz: number): { lab: Int32Array; size: number[] } {
  const n = nx * nz;
  const lab = new Int32Array(n);
  const queue = new Int32Array(n);
  const size = [0];
  let next = 0;
  for (let s = 0; s < n; s++) {
    if (lab[s] !== 0 || cost[s] <= 0) continue;
    const id = ++next;
    lab[s] = id;
    let head = 0;
    let tail = 0;
    queue[tail++] = s;
    while (head < tail) {
      const cur = queue[head++];
      const ci = cur % nx;
      const cj = (cur / nx) | 0;
      for (let dj = -1; dj <= 1; dj++) {
        const nj = cj + dj;
        if (nj < 0 || nj >= nz) continue;
        for (let di = -1; di <= 1; di++) {
          const ni = ci + di;
          if ((di === 0 && dj === 0) || ni < 0 || ni >= nx) continue;
          const k = nj * nx + ni;
          if (lab[k] !== 0 || cost[k] <= 0) continue;
          if (di !== 0 && dj !== 0 && (cost[cj * nx + ni] <= 0 || cost[nj * nx + ci] <= 0)) continue;
          lab[k] = id;
          queue[tail++] = k;
        }
      }
    }
    size.push(tail);
  }
  return { lab, size };
}

/** The union-find labelling gives exactly the flood fill's labels and sizes. */
function expectFloodLabels(g: NavGrid): void {
  (g as unknown as { regions: Int32Array | null }).regions = null;
  const ref = floodLabels(g.cost, g.nx, g.nz);
  let bad = -1;
  for (let j = 0; j < g.nz && bad < 0; j++) for (let i = 0; i < g.nx; i++) {
    const k = j * g.nx + i;
    if (g.regionAt({ x: i * g.cell, z: j * g.cell }) !== ref.lab[k]) { bad = k; break; }
  }
  expect(bad).toBe(-1);
  for (let l = 1; l < ref.size.length; l++) expect(g.regionCells(l)).toBe(ref.size[l]);
}

for (const seed of [7, 3]) {
  describe(`local nav refresh equals a fresh grid (seed ${seed})`, () => {
    let m: Match;
    let goals: V2[];
    let starts: V2[];
    let grids: NavGrid[];
    beforeAll(() => {
      m = createMatch(loadGameData(), cfg(seed));
      const w = m.world;
      const s = bridgeSites(w.terrain)[0];
      const c = Math.cos(s.angle), sn = Math.sin(s.angle);
      // Fields across bridge 0 (they reach it) and short fields at the capital farthest from it
      // (they never do), each used from its own starts.
      const far = [0, 1, 2, 3].map((f) => w.hqPos(f)).sort((p, q) => Math.hypot(q.x - s.x, q.z - s.z) - Math.hypot(p.x - s.x, p.z - s.z))[0];
      const nearGoals = [{ x: s.x + c * 300, z: s.z + sn * 300 }, { x: s.x - c * 300, z: s.z - sn * 300 }];
      const nearStarts = [{ x: s.x - c * 200, z: s.z - sn * 200 }, { x: s.x + c * 200, z: s.z + sn * 200 }];
      const farGoals = [far, { x: far.x + 130, z: far.z }];
      const farStarts = [{ x: far.x + 60, z: far.z + 150 }, { x: far.x - 100, z: far.z - 60 }];
      grids = warmGrids(w, nearGoals, nearStarts);
      for (const g of grids) g.regionAt(w.hqPos(0)); // labels exist, so events update them in place
      for (const g of grids) for (const goal of farGoals) for (const st of farStarts) g.pathByField(st, goal);
      goals = [...nearGoals, ...farGoals];
      starts = [...nearStarts, ...farStarts];
    }, 120000);

    it('bridge destroyed: equal to fresh; fields the change reached are rewound, the others untouched', () => {
      const w = m.world;
      const before = fieldCount(grids);
      const s = bridgeSites(w.terrain)[0];
      noteBridgeHit(w, { x: s.x, z: s.z }, s.maxHp);
      expect(fieldCount(grids)).toBe(before);
      const marks = grids.flatMap((g) => [...inner(g).fields.values()].map((f) => (f as { rewindTo: number }).rewindTo));
      expect(marks.some((d) => d !== 0x7fffffff)).toBe(true);
      expect(marks.some((d) => d === 0x7fffffff)).toBe(true);
      expectFresh(w, grids, goals, starts);
    }, 120000);

    it('bridge repaired: equal to fresh', () => {
      onBridgeRepaired(m.world, 0);
      expectFresh(m.world, grids, goals, starts);
    }, 120000);

    it('pontoon completed: equal to fresh', () => {
      const w = m.world;
      let done = false;
      for (const r of w.map.rivers) {
        for (let k = 2; k < r.points.length - 2 && !done; k += 3) {
          const p = r.points[k];
          const q = r.points[k + 1];
          const L = Math.hypot(q.x - p.x, q.z - p.z) || 1;
          const n = { x: -(q.z - p.z) / L, z: (q.x - p.x) / L };
          const span = waterSpan(w, { x: p.x - n.x * 40, z: p.z - n.z * 40 }, { x: p.x + n.x * 40, z: p.z + n.z * 40 });
          if (!span || bridgeSites(w.terrain).some((b) => Math.hypot(b.x - span.mid.x, b.z - span.mid.z) < 150)) continue;
          w.terrain.addBridge(span.a, span.b, 9);
          w.onTerrainChanged?.(span.a, span.b);
          done = true;
        }
      }
      expect(done).toBe(true);
      expectFresh(w, grids, goals, starts);
    }, 120000);

    it('engineer road painted: equal to fresh', () => {
      const w = m.world;
      const h = w.hqPos(3);
      const a = { x: h.x + 120, z: h.z + 40 };
      const b = { x: h.x + 260, z: h.z + 160 };
      paintRoad(w, a, b, 4);
      w.onTerrainChanged?.(a, b);
      expectFresh(w, grids, goals, starts);
    }, 120000);
  });
}

/** 4-connected labels by flood fill (reference for the incremental update). */
function flood4(cost: Float32Array, nx: number, nz: number): { lab: Int32Array; size: number[] } {
  const lab = new Int32Array(nx * nz);
  const size = [0];
  for (let s0 = 0; s0 < lab.length; s0++) {
    if (lab[s0] || cost[s0] <= 0) continue;
    const id = size.length;
    const q = [s0];
    lab[s0] = id;
    for (let h = 0; h < q.length; h++) {
      const k = q[h];
      const i = k % nx;
      for (const nb of [i > 0 ? k - 1 : -1, i < nx - 1 ? k + 1 : -1, k - nx, k + nx]) {
        if (nb < 0 || nb >= lab.length || lab[nb] || cost[nb] <= 0) continue;
        lab[nb] = id;
        q.push(nb);
      }
    }
    size.push(q.length);
  }
  return { lab, size };
}

describe('incremental region labels (navRegions)', () => {
  it('match a fresh labelling after random local changes (partition and sizes), or give up past the budget', () => {
    let seed = 12345;
    const rnd = (): number => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
    const nx = 48;
    const nz = 40;
    let checked = 0;
    let gaveUp = 0;
    let splits = 0;
    for (let trial = 0; trial < 300; trial++) {
      const cost = new Float32Array(nx * nz);
      // Walls and rivers so that cuts really split regions now and then.
      for (let k = 0; k < cost.length; k++) cost[k] = rnd() < 0.3 ? 0 : 1;
      const river = Math.floor(rnd() * nx);
      for (let j = 0; j < nz; j++) cost[j * nx + river] = rnd() < 0.85 ? 0 : 1;
      const { lab, size } = flood4(cost, nx, nz);
      const regionsBefore = size.length - 1;
      // The run-based labelling gives exactly the flood fill's labels and sizes.
      const runs = labelRegions(cost, nx, nz);
      expect(diffAt(runs.lab, lab)).toBe(-1);
      expect(runs.size).toEqual(size);
      const i0 = Math.floor(rnd() * (nx - 6)), j0 = Math.floor(rnd() * (nz - 6));
      const removed: number[] = [];
      const added: number[] = [];
      for (let j = j0; j < j0 + 6; j++) for (let i = i0; i < i0 + 6; i++) {
        if (rnd() < 0.5) continue;
        const k = j * nx + i;
        if (cost[k] > 0) { cost[k] = 0; removed.push(k); } else { cost[k] = 1; added.push(k); }
      }
      const r = { lab, size, cost, nx, nz };
      const budget = trial % 10 === 0 ? 30 : nx * nz;
      if (!updateRegions(r, removed, added, budget)) { gaveUp++; continue; }
      const ref = flood4(cost, nx, nz);
      const ab = new Map<number, number>();
      const ba = new Map<number, number>();
      let bad = '';
      for (let k = 0; k < cost.length && !bad; k++) {
        const a = lab[k];
        const b = ref.lab[k];
        if ((a === 0) !== (b === 0)) bad = `blocked ${k}`;
        else if (a && ((ab.get(a) ?? b) !== b || (ba.get(b) ?? a) !== a)) bad = `region ${k}`;
        else if (a) { ab.set(a, b); ba.set(b, a); }
      }
      for (const [a, b] of ab) if (!bad && size[a] !== ref.size[b]) bad = `size ${a}`;
      expect(bad).toBe('');
      if (ref.size.length - 1 > regionsBefore) splits++;
      checked++;
    }
    expect(checked).toBeGreaterThan(200);
    expect(gaveUp).toBeGreaterThan(0);
    expect(splits).toBeGreaterThan(10); // the changes split regions in many trials
  });
});

describe('FlowField.rewind on random grids', () => {
  it('a rewound field equals a new one, whichever side the rewind scans', () => {
    let seed = 777;
    const rnd = (): number => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
    const nx = 60;
    const nz = 50;
    const n = nx * nz;
    let keptSide = 0;
    let resetSide = 0;
    for (let trial = 0; trial < 60; trial++) {
      const cost = new Float32Array(n);
      for (let k = 0; k < n; k++) cost[k] = rnd() < 0.2 ? 0 : 1 + Math.floor(rnd() * 3);
      const goal = Math.floor(rnd() * n);
      cost[goal] = 1;
      const edges = new EdgeTable(cost, nx, nz, 8);
      const field = new FlowField(edges, n, goal);
      field.settle(Math.floor(rnd() * n));
      // Change a small box, patch the edges, rewind to the smallest settled distance next to it.
      const i0 = 1 + Math.floor(rnd() * (nx - 8)), j0 = 1 + Math.floor(rnd() * (nz - 8));
      for (let j = j0; j < j0 + 4; j++) for (let i = i0; i < i0 + 4; i++) cost[j * nx + i] = rnd() < 0.5 ? 0 : 1 + Math.floor(rnd() * 3);
      expect(edges.update(cost, i0, i0 + 3, j0, j0 + 3)).toBe(true);
      let d0 = 0x7fffffff;
      for (let j = j0 - 1; j <= j0 + 4; j++) for (let i = i0 - 1; i <= i0 + 4; i++) d0 = Math.min(d0, field.value(j * nx + i));
      if (d0 === 0x7fffffff) continue;
      let kept = 0;
      let reset = 0;
      for (let k = 0; k < n; k++) { const v = field.at(k); if (v === 0x7fffffff) continue; if (v < d0) kept++; else reset++; }
      if (kept < reset) keptSide++; else resetSide++;
      field.rewindTo = d0;
      field.rewind();
      const fresh = new FlowField(new EdgeTable(cost, nx, nz, 8), n, goal);
      // Settled to the same start: every cell the new field has settled reads the same in the
      // rewound one (which may have more settled: everything below d0 already was).
      const probe = Math.floor(rnd() * n);
      field.settle(probe);
      fresh.settle(probe);
      let bad = -1;
      for (let k = 0; k < n && bad < 0; k++) if (fresh.value(k) !== 0x7fffffff && field.value(k) !== fresh.value(k)) bad = k;
      expect(bad).toBe(-1);
      // And searched to the end, the two are identical.
      for (let k = 0; k < n; k++) { field.settle(k); fresh.settle(k); }
      for (let k = 0; k < n && bad < 0; k++) if (field.value(k) !== fresh.value(k)) bad = k;
      expect(bad).toBe(-1);
    }
    expect(keptSide).toBeGreaterThan(3);
    expect(resetSide).toBeGreaterThan(3);
  });
});
