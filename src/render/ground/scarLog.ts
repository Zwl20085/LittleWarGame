import { isSegmentKind, MARK_FLOATS, markBounds } from './scarMarks';
import { tileKey, tilesInBounds } from './scarPages';

/** Limits of the mark log. */
export interface LogLimits {
  /** Fine tile side (m): marks are indexed by the tiles they touch. */
  readonly tile: number;
  readonly tilesX: number;
  readonly tilesZ: number;
  /** Most marks kept (craters always fit until this is reached; lines stop earlier). */
  readonly maxMarks: number;
  /** Side (m) of the cells line marks are counted in, and how many fit in one cell. */
  readonly lineCell: number;
  readonly linesPerCell: number;
  /** Fraction of `maxMarks` that line marks (ruts, trampling) may use. */
  readonly lineShare: number;
}

/** Why a mark was or was not logged. */
export type LogResult = 'logged' | 'saturated' | 'full';

/** Growable typed int list. */
class IntList {
  data = new Int32Array(16);
  length = 0;
  push(v: number): void {
    if (this.length === this.data.length) {
      const d = new Int32Array(this.data.length * 2);
      d.set(this.data);
      this.data = d;
    }
    this.data[this.length++] = v;
  }
}

/**
 * Every scar mark that may have to be drawn again (a fine tile entering the camera window is
 * rebuilt from the marks that touch it). Fixed upper bound on memory (`maxMarks` x 32 B plus the
 * tile index). Line marks (ruts, trampling) are thinned where they pile up: once a cell holds
 * `linesPerCell` of them the ground there is worn through and further lines add nothing visible,
 * so they are only drawn into the coarse map (the caller still stamps it).
 */
export class ScarLog {
  private marks: Float32Array;
  private count = 0;
  private lines = 0;
  private readonly byTile = new Map<number, IntList>();
  private readonly lineCells = new Map<number, number>();

  constructor(readonly limits: LogLimits) {
    this.marks = new Float32Array(Math.min(limits.maxMarks, 4096) * MARK_FLOATS);
  }

  get size(): number {
    return this.count;
  }

  /** Copy mark `i` into `out` at `o`. */
  read(i: number, out: Float32Array, o = 0): void {
    out.set(this.marks.subarray(i * MARK_FLOATS, (i + 1) * MARK_FLOATS), o);
  }

  /** Indices of the marks touching tile `key` (live view; do not keep across `add`). */
  tileMarks(key: number): Int32Array {
    const l = this.byTile.get(key);
    return l ? l.data.subarray(0, l.length) : new Int32Array(0);
  }

  /** Log the mark at `o` in `m`. */
  add(m: Float32Array, o = 0): LogResult {
    const L = this.limits;
    if (this.count >= L.maxMarks) return 'full';
    const line = isSegmentKind(m[o]);
    if (line) {
      if (this.lines >= L.maxMarks * L.lineShare) return 'full';
      const mx = (m[o + 1] + m[o + 3]) / 2;
      const mz = (m[o + 2] + m[o + 4]) / 2;
      const cell = Math.floor(mz / L.lineCell) * 65536 + Math.floor(mx / L.lineCell);
      const c = this.lineCells.get(cell) ?? 0;
      if (c >= L.linesPerCell) return 'saturated';
      this.lineCells.set(cell, c + 1);
      this.lines++;
    }
    this.ensure(this.count + 1);
    this.marks.set(m.subarray(o, o + MARK_FLOATS), this.count * MARK_FLOATS);
    const idx = this.count++;
    for (const t of tilesInBounds(markBounds(m, o), L.tile, L.tilesX, L.tilesZ)) {
      const k = tileKey(t);
      let list = this.byTile.get(k);
      if (!list) {
        list = new IntList();
        this.byTile.set(k, list);
      }
      list.push(idx);
    }
    return 'logged';
  }

  clear(): void {
    this.count = 0;
    this.lines = 0;
    this.byTile.clear();
    this.lineCells.clear();
  }

  private ensure(n: number): void {
    if (n * MARK_FLOATS <= this.marks.length) return;
    const cap = Math.min(this.limits.maxMarks, Math.max(n, (this.marks.length / MARK_FLOATS) * 2));
    const d = new Float32Array(cap * MARK_FLOATS);
    d.set(this.marks);
    this.marks = d;
  }
}
