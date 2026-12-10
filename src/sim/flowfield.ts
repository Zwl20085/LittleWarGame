/**
 * Lazily-expanded Dijkstra (Dial's bucket queue) cost-to-goal field on the nav grid.
 *
 * Performance notes (results are bit-identical to a full eager build):
 * - Edge weights are integers (decimetres × terrain cost), precomputed once per nav grid in
 *   `EdgeTable`, so the inner loop is a table lookup instead of bounds/corner checks + rounding.
 * - The search is resumable: it only expands buckets until the requested start cell is settled.
 *   Dial's invariant guarantees every cell with distance < `frontier` is final; all other cells
 *   read as unreachable, which is safe for steepest descent because a descent from `start` only
 *   ever moves to cells strictly cheaper than `dist[start]` (< frontier). Later requests from
 *   farther away simply resume the same search.
 * - Two storage forms (WP-M2). A field being expanded is hot: one dense Int32 per cell, the
 *   loop below unchanged. A field that only serves lookups is cold: just the 32-cell chunks of the
 *   linear cell index the search touched (10-30 % of a large map). nav.ts keeps a few fields hot and
 *   cools the least recently used one when another has to expand again. Untouched cells read
 *   FIELD_INF in both forms, exactly as before, so every value, and every path, is unchanged.
 */

/** Cells forgotten by a rewind (shared scratch, grown to the largest grid). */
let rewindScratch = new Int32Array(0);

/** Distance value of an unreached / not-yet-settled cell. */
export const FIELD_INF = 0x7fffffff;

/** Neighbour order of the eight edge slots per cell. */
const DIRS: readonly (readonly [number, number])[] = [
  [-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1],
];

/** Integer edge weights for all 8 neighbours of every cell (0 = no edge). Static per grid. */
export class EdgeTable {
  /** Int16 halves the table's cache footprint; weights are < 700 (asserted in the constructor). */
  readonly w: Int16Array;
  readonly off: Int32Array;
  /** Bucket ring size: strictly larger than any edge weight. */
  readonly ring: number;

  constructor(cost: Float32Array, private readonly nx: number, private readonly nz: number, cell: number) {
    const n = nx * nz;
    this.w = new Int16Array(n * 8);
    this.off = Int32Array.from(DIRS, ([di, dj]) => dj * nx + di);
    this.straight = cell * 10 * 0.5;
    this.diag = this.straight * 1.4142;
    this.ring = Math.ceil(1.4142 * cell * 10 * 6) + 3;
    const maxW = this.fill(cost, 0, nx - 1, 0, nz - 1);
    // The bucket ring must exceed the largest edge, or entries would wrap into the current bucket.
    if (maxW >= this.ring) this.ring = maxW + 1;
  }

  private readonly straight: number;
  private readonly diag: number;

  /** (Re)compute the edges of every cell in [i0,i1]×[j0,j1]; returns the largest weight written. */
  private fill(cost: Float32Array, i0: number, i1: number, j0: number, j1: number): number {
    const nx = this.nx;
    const nz = this.nz;
    let maxW = 0;
    for (let cj = j0; cj <= j1; cj++) {
      for (let ci = i0; ci <= i1; ci++) {
        const cur = cj * nx + ci;
        const cc = cost[cur];
        for (let d = 0; d < 8; d++) {
          const [di, dj] = DIRS[d];
          const ni = ci + di;
          const nj = cj + dj;
          let wt = 0;
          if (ni >= 0 && nj >= 0 && ni < nx && nj < nz) {
            const c = cost[nj * nx + ni];
            const isDiag = di !== 0 && dj !== 0;
            if (c > 0 && !(isDiag && (cost[cj * nx + ni] <= 0 || cost[nj * nx + ci] <= 0))) {
              wt = Math.round((isDiag ? this.diag : this.straight) * (c + cc));
              if (wt > 0x7fff) throw new Error(`nav edge weight ${wt} exceeds Int16 range`);
            }
          }
          this.w[cur * 8 + d] = wt;
          if (wt > maxW) maxW = wt;
        }
      }
    }
    return maxW;
  }

  /**
   * After the costs of cells in [i0,i1]×[j0,j1] changed: recompute the edges those costs enter
   * (the cells themselves and their 8 neighbours, whose edges read them as target or corner).
   * The table is then identical to a fresh build. False when a new edge does not fit the bucket
   * ring: the caller must build a new table (and drop every field built on this one).
   */
  update(cost: Float32Array, i0: number, i1: number, j0: number, j1: number): boolean {
    const maxW = this.fill(cost, Math.max(0, i0 - 1), Math.min(this.nx - 1, i1 + 1), Math.max(0, j0 - 1), Math.min(this.nz - 1, j1 + 1));
    return maxW < this.ring;
  }
}

/** Cells per storage chunk of the compact form (a power of two; a strip of one row of the linear cell index). */
const CHUNK_SHIFT = 5;
const CHUNK = 1 << CHUNK_SHIFT;
const CHUNK_MASK = CHUNK - 1;
/** Chunk table entry of an untouched chunk. */
const NO_CHUNK = 0xffff;
const EMPTY = new Int32Array(0);

/**
 * Supplies dense working buffers (nav.ts FieldPool): `heat(f)` must call `f.warm(buffer)`, cooling
 * another field to free one if it has to.
 */
export interface FieldHost {
  heat(f: FlowField): void;
}

export class FlowField {
  /** Dense form (one Int32 per cell) while the field is hot (being expanded), else null. */
  dense: Int32Array | null;
  /** Compact form while cold: per chunk its ordinal in `slab`, or NO_CHUNK when untouched. */
  readonly chunkOf: Uint16Array;
  private slab: Int32Array = EMPTY;
  used = 0;
  /** Every bucket below this distance has been fully processed (those cells are final). */
  private frontier = 0;
  private pending = 1;
  /** Bucket ring of Dial's algorithm; slots are created on first use. */
  private buckets: (number[] | undefined)[] | null;

  /**
   * Starts hot. `dense` (length n) and `chunkOf` are recycled buffers of other fields (optional);
   * `host` hands out dense buffers when a cold field has to expand again.
   */
  constructor(private readonly edges: EdgeTable, readonly n: number, private readonly goal: number, opts: { dense?: Int32Array; chunkOf?: Uint16Array; host?: FieldHost } = {}) {
    const chunks = (n + CHUNK_MASK) >> CHUNK_SHIFT;
    if (chunks >= NO_CHUNK) throw new Error(`flow field: ${n} cells exceed the chunk table`);
    this.chunkOf = opts.chunkOf && opts.chunkOf.length === chunks ? opts.chunkOf : new Uint16Array(chunks);
    this.host = opts.host ?? null;
    this.dense = opts.dense && opts.dense.length === n ? opts.dense : new Int32Array(n);
    this.dense.fill(FIELD_INF);
    this.dense[goal] = 0;
    this.buckets = new Array<number[] | undefined>(edges.ring);
    this.buckets[0] = [goal];
  }

  private readonly host: FieldHost | null;

  /**
   * 5.0: distances from this value up are stale (the nav grid changed edges this search had
   * reached; NavGrid.refreshArea). `rewind()` must run before the field is read again.
   */
  rewindTo = FIELD_INF;

  /**
   * 5.0 route-recompute cap: a terrain change reached this field and it has not yet been searched
   * to the end again. Unit route requests on it are queued and served a bounded amount of search
   * per tick (routeQueue.ts) instead of all at once.
   */
  stale = false;
  /** How far the search had got when it went stale (the largest frontier over successive marks). */
  private staleUntil = 0;

  /** A terrain change reached this search (nav.ts refreshArea): stale until searched this far again. */
  markStale(): void {
    this.stale = true;
    if (this.frontier > this.staleUntil) this.staleUntil = this.frontier;
  }

  /**
   * Clear `stale` once the search, rewound, has got back as far as it had been searched when it
   * went stale (or has reached everything): from then on the field is an ordinary lazily searched
   * field again and requests beyond its frontier are searched on the spot, as always.
   */
  refreshStale(): void {
    if (!this.stale || this.rewindTo !== FIELD_INF) return;
    if (this.pending === 0 || this.frontier >= this.staleUntil) {
      this.stale = false;
      this.staleUntil = 0;
    }
  }

  /**
   * Forget every distance >= `rewindTo` and resume the search from the cells below it. Those
   * cells are final in the new graph too (no changed edge is reachable below `rewindTo`) and their
   * edges are unchanged, so relaxing them again with the new edge table rebuilds the exact state
   * a new field has once it has processed every bucket below `rewindTo`: the same final cells,
   * the same tentative distances and frontier (bucket order within a distance differs, which no
   * value or path depends on, as every bucket is processed whole).
   */
  rewind(): void {
    const d0 = this.rewindTo;
    this.rewindTo = FIELD_INF;
    if (d0 === FIELD_INF) return;
    if (!this.dense) {
      if (this.host) this.host.heat(this);
      else this.warm(new Int32Array(this.n));
    }
    const dist = this.dense!;
    const n = this.n;
    const B = this.edges.ring;
    const buckets = new Array<number[] | undefined>(B);
    let pending = 0;
    if (d0 <= 0) {
      dist.fill(FIELD_INF);
      dist[this.goal] = 0;
      buckets[0] = [this.goal];
      pending = 1;
    } else {
      // Forget the cells at or beyond d0, then give each forgotten cell the best distance its kept
      // (final) neighbours offer over the new edges: exactly what relaxing every kept cell does.
      // The pass runs over whichever of the two sets is smaller.
      if (rewindScratch.length < 2 * n) rewindScratch = new Int32Array(2 * n);
      const list = rewindScratch;
      let reset = 0;
      let kept = 0;
      for (let k = 0; k < n; k++) {
        const dk = dist[k];
        if (dk === FIELD_INF) continue;
        if (dk < d0) list[n + kept++] = k;
        else {
          dist[k] = FIELD_INF;
          list[reset++] = k;
        }
      }
      const W = this.edges.w;
      const OFF = this.edges.off;
      const push = (c: number, v: number): void => {
        dist[c] = v;
        const slot = v % B;
        const q = buckets[slot];
        if (q === undefined) buckets[slot] = [c];
        else q.push(c);
        pending++;
      };
      if (kept < reset) {
        for (let r = 0; r < kept; r++) {
          const k = list[n + r];
          const dk = dist[k];
          for (let e = 0; e < 8; e++) {
            const wt = W[k * 8 + e];
            if (wt === 0) continue;
            const nb = k + OFF[e];
            if (dk + wt < dist[nb]) push(nb, dk + wt);
          }
        }
      } else {
        for (let r = 0; r < reset; r++) {
          const c = list[r];
          let best = FIELD_INF;
          for (let e = 0; e < 8; e++) {
            // The neighbour in direction e, and its edge back toward c (the opposite direction).
            const k = c + OFF[e];
            if (k < 0 || k >= n) continue;
            const dk = dist[k];
            if (dk >= d0) continue;
            const wt = W[k * 8 + 7 - e];
            if (wt !== 0 && dk + wt < best) best = dk + wt;
          }
          if (best !== FIELD_INF) push(c, best);
        }
      }
    }
    this.buckets = pending > 0 ? buckets : null;
    this.pending = pending;
    this.frontier = pending > 0 ? Math.max(0, d0) : FIELD_INF;
  }

  /** Bytes held by this field's typed arrays. */
  get bytes(): number {
    return this.chunkOf.byteLength + (this.dense ? this.dense.byteLength : this.slab.byteLength);
  }

  /** Cells of the 32-cell chunks the search has touched (diagnostics; scans a hot field). */
  get touchedCells(): number {
    if (!this.dense) return this.slab.length;
    let t = 0;
    for (let c = 0; c < this.chunkOf.length; c++) if (this.chunkTouched(this.dense, c)) t += CHUNK;
    return t;
  }

  /** Raw distance of cell k (tentative or final; FIELD_INF when untouched). */
  at(k: number): number {
    const d = this.dense;
    if (d !== null) return d[k];
    const o = this.chunkOf[k >> CHUNK_SHIFT];
    return o === NO_CHUNK ? FIELD_INF : this.slab[(o << CHUNK_SHIFT) | (k & CHUNK_MASK)];
  }

  /** Final cost-to-goal of cell k, or FIELD_INF when unreachable or not yet settled. */
  value(k: number): number {
    const v = this.at(k);
    return v < this.frontier ? v : FIELD_INF;
  }

  private chunkTouched(d: Int32Array, c: number): boolean {
    const end = Math.min(this.n, (c + 1) << CHUNK_SHIFT);
    for (let k = c << CHUNK_SHIFT; k < end; k++) if (d[k] !== FIELD_INF) return true;
    return false;
  }

  /** Make the dense form current in `buffer` (length n) from the compact form. */
  warm(buffer: Int32Array): void {
    if (this.dense) return;
    buffer.fill(FIELD_INF);
    const slab = this.slab;
    for (let c = 0; c < this.chunkOf.length; c++) {
      const o = this.chunkOf[c];
      if (o === NO_CHUNK) continue;
      const at = c << CHUNK_SHIFT;
      const len = Math.min(CHUNK, this.n - at);
      buffer.set(slab.subarray(o << CHUNK_SHIFT, (o << CHUNK_SHIFT) + len), at);
    }
    this.dense = buffer;
    this.slab = EMPTY;
  }

  /** Store the touched chunks compactly and give back the dense buffer. */
  cool(): Int32Array {
    const d = this.dense!;
    const chunkOf = this.chunkOf;
    let used = 0;
    for (let c = 0; c < chunkOf.length; c++) {
      if (this.chunkTouched(d, c)) chunkOf[c] = used++;
      else chunkOf[c] = NO_CHUNK;
    }
    const slab = new Int32Array(used << CHUNK_SHIFT);
    for (let c = 0; c < chunkOf.length; c++) {
      const o = chunkOf[c];
      if (o === NO_CHUNK) continue;
      const at = c << CHUNK_SHIFT;
      const end = Math.min(this.n, at + CHUNK);
      const dst = o << CHUNK_SHIFT;
      slab.set(d.subarray(at, end), dst);
      if (end - at < CHUNK) slab.fill(FIELD_INF, dst + (end - at), dst + CHUNK);
    }
    this.slab = slab;
    this.dense = null;
    return d;
  }

  /** Expand the search until cell `k` is final (or the whole reachable area is). Returns cells popped. */
  settle(k: number): number {
    return this.settleUpTo(k, Infinity);
  }

  /** Cell `k` is final (its value can be read). */
  isFinal(k: number): boolean {
    return this.at(k) < this.frontier || this.pending === 0;
  }

  /** The search has reached every cell it can (nothing left to expand). */
  get complete(): boolean {
    return this.pending === 0;
  }

  /**
   * `settle`, but stops at the end of the first distance bucket after `maxPops` cells were popped
   * (5.0 route-recompute cap: the search resumes there later, exactly as if it had not stopped).
   * Returns cells popped.
   */
  settleUpTo(k: number, maxPops: number): number {
    if (this.at(k) < this.frontier || this.pending === 0) return 0;
    if (!this.dense) {
      if (this.host) this.host.heat(this);
      else this.warm(new Int32Array(this.n));
    }
    const dist = this.dense!;
    const buckets = this.buckets!;
    const B = buckets.length;
    const W = this.edges.w;
    const OFF = this.edges.off;
    let d = this.frontier;
    let pending = this.pending;
    let popped = 0;
    while (pending > 0 && d <= dist[k] && popped < maxPops) {
      const bucket = buckets[d % B];
      while (bucket !== undefined && bucket.length > 0) {
        const cur = bucket.pop()!;
        pending--;
        if (dist[cur] !== d) continue;
        popped++;
        const base = cur * 8;
        for (let e = 0; e < 8; e++) {
          const wt = W[base + e];
          if (wt === 0) continue;
          const nb = cur + OFF[e];
          const nd = d + wt;
          if (nd < dist[nb]) {
            dist[nb] = nd;
            const slot = nd % B;
            const q = buckets[slot];
            if (q === undefined) buckets[slot] = [nb];
            else q.push(nb);
            pending++;
          }
        }
      }
      d++;
    }
    this.frontier = pending === 0 ? FIELD_INF : d;
    this.pending = pending;
    if (pending === 0) this.buckets = null;
    return popped;
  }
}

