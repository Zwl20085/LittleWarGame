/**
 * Change detection for the ground-control owner field (renderer.paintFront, FrontLines): compares
 * the field with the copy kept from the last look and returns the bounding rect of the changed
 * cells (null when nothing changed; the whole field on the first look or a size change). The
 * snapshot ships a new field version almost every time even when no cell changed owner.
 */

export interface CellRect {
  readonly i0: number;
  readonly j0: number;
  readonly i1: number;
  readonly j1: number;
}

export class FieldDiff {
  /** Looks so far, looks that found no change, and the cells in the returned rects (instrumentation). */
  readonly stats = { looks: 0, empty: 0, dirtyCells: 0 };
  private prev: Int8Array | null = null;
  private nx = 0;
  private nz = 0;
  /** Dirty flags of the last look per `tile` x `tile` cell block (for per-tile repaints and uploads). */
  private flags = new Uint8Array(0);
  private tx = 0;
  private ty = 0;

  constructor(private readonly tile = 16) {}

  /** Forget the last look (the next diff returns the whole field). */
  reset(): void {
    this.prev = null;
  }

  diff(owner: Int8Array, nx: number, nz: number): CellRect | null {
    const r = this.look(owner, nx, nz);
    this.stats.looks++;
    if (!r) this.stats.empty++;
    else this.stats.dirtyCells += (r.i1 - r.i0 + 1) * (r.j1 - r.j0 + 1);
    return r;
  }

  private look(owner: Int8Array, nx: number, nz: number): CellRect | null {
    const n = nx * nz;
    if (!this.prev || this.nx !== nx || this.nz !== nz || this.prev.length !== n) {
      this.prev = Int8Array.from(owner.subarray(0, n));
      this.nx = nx;
      this.nz = nz;
      this.tx = Math.ceil(nx / this.tile);
      this.ty = Math.ceil(nz / this.tile);
      this.flags = new Uint8Array(this.tx * this.ty).fill(1);
      return { i0: 0, j0: 0, i1: nx - 1, j1: nz - 1 };
    }
    this.flags.fill(0);
    const p = this.prev;
    let i0 = nx;
    let j0 = nz;
    let i1 = -1;
    let j1 = -1;
    for (let k = 0; k < n; k++) {
      if (p[k] === owner[k]) continue;
      p[k] = owner[k];
      const i = k % nx;
      const j = (k - i) / nx;
      if (i < i0) i0 = i;
      if (i > i1) i1 = i;
      if (j < j0) j0 = j;
      if (j > j1) j1 = j;
      this.flags[((j / this.tile) | 0) * this.tx + ((i / this.tile) | 0)] = 1;
    }
    return i1 < 0 ? null : { i0, j0, i1, j1 };
  }

  /**
   * The changed area of the last look as tile rectangles (runs of dirty tiles along each tile row,
   * clipped to the field): far fewer cells than the bounding rect when changes are scattered.
   */
  dirtyRects(): CellRect[] {
    const out: CellRect[] = [];
    const t = this.tile;
    for (let ty = 0; ty < this.ty; ty++) {
      for (let tx = 0; tx < this.tx; tx++) {
        if (!this.flags[ty * this.tx + tx]) continue;
        let end = tx;
        while (end + 1 < this.tx && this.flags[ty * this.tx + end + 1]) end++;
        out.push({ i0: tx * t, j0: ty * t, i1: Math.min(this.nx - 1, (end + 1) * t - 1), j1: Math.min(this.nz - 1, (ty + 1) * t - 1) });
        tx = end;
      }
    }
    return out;
  }
}
