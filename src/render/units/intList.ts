/**
 * A growable list of integers over an Int32Array (units stage 12). A JS array emptied with
 * `length = 0` gives its backing store back, so refilling it every frame re-allocates and copies
 * as it grows (the contact blobs' changed-slot list made ~70 KB of garbage a frame); this keeps
 * its storage.
 */
export class IntList {
  a: Int32Array;
  n = 0;

  constructor(cap = 64) {
    this.a = new Int32Array(cap);
  }

  push(v: number): void {
    if (this.n === this.a.length) {
      const b = new Int32Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = v;
  }

  clear(): void {
    this.n = 0;
  }

  /** Ascending order in place (already ascending: no work). */
  sortAscending(): void {
    const a = this.a;
    for (let k = 1; k < this.n; k++) {
      if (a[k] < a[k - 1]) {
        a.subarray(0, this.n).sort();
        return;
      }
    }
  }
}
