/**
 * Region labels after a local change of passability (5.0: a bridge falling or repaired, a pontoon,
 * an engineer road). Regions are the 4-connected components of passable cells (nav.ts
 * buildRegions). Instead of labelling the whole grid again, only what the change can affect is
 * touched:
 * - removed cells: their region may split only between the cells next to them; a breadth-first
 *   search from those cells, one tag each, through the region's cells joins the tags it finds
 *   connected and stops as soon as all are joined (no split). If it runs out instead, it has
 *   visited every piece, and every piece but the largest gets a new label;
 * - added cells: each group of them joins the regions next to it (or becomes a new region); when
 *   it joins several, the smaller ones are relabelled to the largest.
 * Labels may differ in number from a fresh labelling but the partition and the sizes are the
 * same, which is all the labels are used for (equality and region size). A search that would visit
 * more than `budget` cells gives up (returns false): the caller then labels the whole grid again.
 */

export interface RegionState {
  readonly lab: Int32Array;
  readonly size: number[];
  readonly cost: Float32Array;
  readonly nx: number;
  readonly nz: number;
}

/** Scratch buffers per grid size (a stamp marks the cells of the current search). */
interface Scratch { mark: Int32Array; owner: Int32Array; queue: Int32Array; stamp: number }
const scratchBySize = new Map<number, Scratch>();

function scratch(n: number): Scratch {
  let s = scratchBySize.get(n);
  if (!s) {
    s = { mark: new Int32Array(n), owner: new Int32Array(n), queue: new Int32Array(n), stamp: 0 };
    scratchBySize.set(n, s);
  }
  if (++s.stamp === 0x7fffffff) {
    s.mark.fill(0);
    s.stamp = 1;
  }
  return s;
}

function neighbour(k: number, d: number, nx: number, nz: number): number {
  const i = k % nx;
  if (d === 0) return i > 0 ? k - 1 : -1;
  if (d === 1) return i < nx - 1 ? k + 1 : -1;
  if (d === 2) return k >= nx ? k - nx : -1;
  return k + nx < nx * nz ? k + nx : -1;
}

/** Relabel the cells of label `from` reachable from `start` to `to`; false past the budget. */
function relabel(r: RegionState, start: number, from: number, to: number, budget: number): boolean {
  const s = scratch(r.lab.length);
  const q = s.queue;
  let head = 0;
  let tail = 0;
  q[tail++] = start;
  r.lab[start] = to;
  while (head < tail) {
    if (tail > budget) return false;
    const cur = q[head++];
    for (let d = 0; d < 4; d++) {
      const k = neighbour(cur, d, r.nx, r.nz);
      if (k < 0 || r.lab[k] !== from) continue;
      r.lab[k] = to;
      q[tail++] = k;
    }
  }
  r.size[to] += tail;
  r.size[from] -= tail;
  return true;
}

/** Removed cells already have label 0 and a lowered size. Split their regions where needed. */
function splitAfterRemoval(r: RegionState, removed: readonly number[], oldLabel: readonly number[], budget: number): boolean {
  const byLabel = new Map<number, number[]>();
  removed.forEach((k, n) => {
    const L = oldLabel[n];
    if (L <= 0) return;
    for (let d = 0; d < 4; d++) {
      const nb = neighbour(k, d, r.nx, r.nz);
      if (nb < 0 || r.lab[nb] !== L) continue;
      let seeds = byLabel.get(L);
      if (!seeds) byLabel.set(L, (seeds = []));
      if (!seeds.includes(nb)) seeds.push(nb);
    }
  });
  for (const [L, seeds] of byLabel) {
    if (seeds.length < 2) continue;
    const s = scratch(r.lab.length);
    const { mark, owner, queue } = s;
    const parent = seeds.map((_, i) => i);
    const find = (a: number): number => {
      while (parent[a] !== a) a = parent[a] = parent[parent[a]];
      return a;
    };
    let roots = seeds.length;
    let head = 0;
    let tail = 0;
    seeds.forEach((k, i) => {
      if (mark[k] === s.stamp) {
        const a = find(owner[k]);
        const b = find(i);
        if (a !== b) { parent[b] = a; roots--; }
        return;
      }
      mark[k] = s.stamp;
      owner[k] = i;
      queue[tail++] = k;
    });
    while (head < tail && roots > 1) {
      if (tail > budget) return false;
      const cur = queue[head++];
      for (let d = 0; d < 4; d++) {
        const k = neighbour(cur, d, r.nx, r.nz);
        if (k < 0 || r.lab[k] !== L) continue;
        if (mark[k] === s.stamp) {
          const a = find(owner[k]);
          const b = find(owner[cur]);
          if (a !== b) { parent[b] = a; roots--; }
          continue;
        }
        mark[k] = s.stamp;
        owner[k] = owner[cur];
        queue[tail++] = k;
      }
    }
    if (roots <= 1) continue;
    // The search ran out: it visited every cell of L, grouped by piece. The largest keeps L.
    const count = new Map<number, number>();
    for (let n = 0; n < tail; n++) {
      const root = find(owner[queue[n]]);
      count.set(root, (count.get(root) ?? 0) + 1);
    }
    let keep = -1;
    for (const [root, c] of count) if (keep < 0 || c > count.get(keep)! || (c === count.get(keep)! && root < keep)) keep = root;
    const newLabel = new Map<number, number>();
    for (const root of [...count.keys()].sort((a, b) => a - b)) {
      if (root === keep) continue;
      newLabel.set(root, r.size.length);
      r.size.push(0);
    }
    for (let n = 0; n < tail; n++) {
      const k = queue[n];
      const nl = newLabel.get(find(owner[k]));
      if (nl === undefined) continue;
      r.lab[k] = nl;
      r.size[nl]++;
      r.size[L]--;
    }
  }
  return true;
}

/** Added cells (label 0, now passable) join the regions next to them. */
function joinAdded(r: RegionState, added: readonly number[], budget: number): boolean {
  const isAdded = new Set(added);
  const done = new Set<number>();
  for (const a0 of added) {
    if (done.has(a0)) continue;
    // The group of added cells 4-connected to a0, and the labels next to it.
    const group = [a0];
    done.add(a0);
    const labels: number[] = [];
    const firstCell = new Map<number, number>();
    for (let h = 0; h < group.length; h++) {
      const cur = group[h];
      for (let d = 0; d < 4; d++) {
        const k = neighbour(cur, d, r.nx, r.nz);
        if (k < 0) continue;
        if (isAdded.has(k)) {
          if (!done.has(k)) { done.add(k); group.push(k); }
          continue;
        }
        const L = r.lab[k];
        if (L > 0 && !firstCell.has(L)) { firstCell.set(L, k); labels.push(L); }
      }
    }
    let target: number;
    if (labels.length === 0) {
      target = r.size.length;
      r.size.push(0);
    } else {
      target = labels[0];
      for (const L of labels) if (r.size[L] > r.size[target] || (r.size[L] === r.size[target] && L < target)) target = L;
      for (const L of labels) {
        if (L === target) continue;
        if (r.size[L] > budget || !relabel(r, firstCell.get(L)!, L, target, budget)) return false;
      }
    }
    for (const k of group) r.lab[k] = target;
    r.size[target] += group.length;
  }
  return true;
}

/**
 * Update `r` for cells whose passability changed: `removed` were passable (their old labels in
 * `r.lab`), `added` were blocked. `r.cost` already holds the new costs. False: past the budget,
 * the labels are unusable and the caller must label the grid again.
 */
export function updateRegions(r: RegionState, removed: readonly number[], added: readonly number[], budget: number): boolean {
  const oldLabel = removed.map((k) => r.lab[k]);
  removed.forEach((k, n) => {
    if (oldLabel[n] > 0) r.size[oldLabel[n]]--;
    r.lab[k] = 0;
  });
  for (const k of added) r.lab[k] = 0;
  if (!splitAfterRemoval(r, removed, oldLabel, budget)) return false;
  return joinAdded(r, added, budget);
}

// --- islands -------------------------------------------------------------------------------

/** What closing islands needs of a nav grid. */
export interface IslandGrid {
  readonly cost: Float32Array;
  readonly walk: Uint8Array;
  readonly built: Uint8Array;
  readonly nx: number;
  readonly nz: number;
}

/**
 * pruneIslands for the cells of [i0,i1]×[j0,j1] only (their costs were just recomputed): each
 * passable component reached from there is searched up to maxCells + 1 cells, and one that
 * ends sooner is closed unless pruneIslands would keep it (a built-up cell, or one next to a
 * walkable cell blocked by buildings).
 */
export function pruneIslandsIn(g: IslandGrid, box: { i0: number; i1: number; j0: number; j1: number }, maxCells: number): void {
  const { nx, nz, cost } = g;
  const { i0, i1, j0, j1 } = box;
  // Cells known to lie in a component larger than an island (BIG) or already decided (DONE):
  // marked with this call's stamp in the shared scratch arrays.
  const sc = scratch(cost.length);
  const stamp = sc.stamp;
  const { mark, owner } = sc;
  const BIG = 1;
  const DONE = 2;
  const big = (k: number): boolean => mark[k] === stamp && owner[k] === BIG;
  const set = (k: number, v: number): void => { mark[k] = stamp; owner[k] = v; };
  const comp: number[] = [];
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const s = j * nx + i;
      if (cost[s] <= 0 || mark[s] === stamp) continue;
      comp.length = 0;
      comp.push(s);
      let isBig = false;
      for (let h = 0; h < comp.length && !isBig; h++) {
        const cur = comp[h];
        const ci = cur % nx;
        const cj = (cur / nx) | 0;
        for (let dj = -1; dj <= 1 && !isBig; dj++) {
          const nj = cj + dj;
          if (nj < 0 || nj >= nz) continue;
          for (let di = -1; di <= 1; di++) {
            const ni = ci + di;
            if ((di === 0 && dj === 0) || ni < 0 || ni >= nx) continue;
            const k = nj * nx + ni;
            if (cost[k] <= 0 || comp.includes(k)) continue;
            if (di !== 0 && dj !== 0 && (cost[cj * nx + ni] <= 0 || cost[nj * nx + ci] <= 0)) continue;
            if (big(k) || comp.length >= maxCells) {
              isBig = true;
              break;
            }
            comp.push(k);
          }
        }
      }
      if (isBig) {
        for (const k of comp) set(k, BIG);
        continue;
      }
      for (const k of comp) set(k, DONE);
      if (keepIsland(g, comp)) continue;
      for (const k of comp) {
        cost[k] = 0;
        g.walk[k] = 0;
      }
    }
  }
}

/** pruneIslands' rule for keeping an island open. */
function keepIsland(g: IslandGrid, cells: readonly number[]): boolean {
  const nx = g.nx;
  for (const k of cells) {
    if (g.built[k]) return true;
    const ci = k % nx;
    const cj = (k / nx) | 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const i = ci + di;
      const j = cj + dj;
      if (i < 0 || j < 0 || i >= nx || j >= g.nz) continue;
      const n = j * nx + i;
      if (g.cost[n] <= 0 && g.walk[n] === 1) return true;
    }
  }
  return false;
}

// --- whole-grid labelling ----------------------------------------------------------------------

/**
 * 4-connected regions of passable cells (cost > 0), labelled 1.. in raster order of each region's
 * first cell, with the size per label: the labelling nav.ts has always used (a flood fill until
 * 5.0). Two passes over horizontal runs of passable cells: runs that overlap a run of the row
 * above are joined (union-find, the root is always the run met first), then every run's cells
 * are filled with its root's label. A run is one entry where the flood fill visited each cell.
 */
export function labelRegions(cost: Float32Array, nx: number, nz: number): { lab: Int32Array; size: number[] } {
  const n = nx * nz;
  // Runs: start cell, end cell (exclusive), parent run.
  let cap = 4096;
  let rs = new Int32Array(cap);
  let re = new Int32Array(cap);
  let parent = new Int32Array(cap);
  let runs = 0;
  const find = (a: number): number => {
    while (parent[a] !== a) a = parent[a] = parent[parent[a]];
    return a;
  };
  let prevFirst = 0;
  let prevEnd = 0;
  for (let j = 0; j < nz; j++) {
    const row = j * nx;
    const first = runs;
    let p = prevFirst; // runs of the row above, in order
    for (let i = 0; i < nx; ) {
      if (!(cost[row + i] > 0)) { i++; continue; }
      const s0 = i;
      while (i < nx && cost[row + i] > 0) i++;
      if (runs === cap) {
        cap *= 2;
        const g = (a: Int32Array): Int32Array => { const b2 = new Int32Array(cap); b2.set(a); return b2; };
        rs = g(rs); re = g(re); parent = g(parent);
      }
      const r = runs++;
      rs[r] = row + s0;
      re[r] = row + i;
      parent[r] = r;
      // Join every run above whose columns overlap [s0, i).
      while (p < prevEnd && re[p] - (row - nx) <= s0) p++;
      for (let q = p; q < prevEnd && rs[q] - (row - nx) < i; q++) {
        const a = find(q);
        const b = find(r);
        if (a !== b) {
          if (a < b) parent[b] = a;
          else parent[a] = b;
        }
      }
    }
    prevFirst = first;
    prevEnd = runs;
  }
  const lab = new Int32Array(n);
  const size: number[] = [0];
  const labelOf = new Int32Array(runs);
  for (let r = 0; r < runs; r++) {
    const root = find(r);
    let l = labelOf[root];
    if (root === r) {
      l = labelOf[r] = size.length;
      size.push(0);
    }
    lab.fill(l, rs[r], re[r]);
    size[l] += re[r] - rs[r];
  }
  return { lab, size };
}
