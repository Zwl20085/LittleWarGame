import { describe, expect, it } from 'vitest';
import { SlotRegion, type Slot } from '../src/render/units/slotRegion';

/** A fake layer: one id per instance; transient instances are re-appended every frame. */
class FakeLayer {
  readonly data: number[] = [];
  n = 0;
  readonly region = new SlotRegion();
  /** Every destination settle() wrote in the last end(). */
  writes: number[] = [];
  begin(): void { this.n = this.region.persistent; }
  add(id: number): number { this.data[this.n] = id; return this.n++; }
  end(): { count: number; dirtyFrom: number } {
    this.writes = [];
    const r = this.region.settle(this.n, (d, s) => { this.data[d] = this.data[s]; this.writes.push(d); }, this.n);
    this.n = r.count;
    return r;
  }
  /** settle() must report every drawn slot it rewrote: none below dirtyFrom (the upload starts there at the latest). */
  expectDirtyCovers(r: { count: number; dirtyFrom: number }): void {
    let low = Infinity;
    for (const d of this.writes) if (d < r.count && d < low) low = d;
    expect(low).toBeGreaterThanOrEqual(r.dirtyFrom);
  }
  drawn(): number[] { return this.data.slice(0, this.n); }
}

/** The stage-6 SlotRegion (linear-scan release, quadratic promote fix-up) as the layout reference. */
class Stage6Region {
  persistent = 0;
  private readonly owners: Slot[] = [];
  private readonly promote: Slot[] = [];
  private readonly free: Slot[] = [];
  keep(i: number): Slot { const s: Slot = { index: i, state: 'pending' }; this.promote.push(s); return s; }
  release(s: Slot): void {
    if (s.state === 'pending') {
      const k = this.promote.indexOf(s);
      if (k >= 0) this.promote.splice(k, 1);
      s.state = 'free'; s.index = -1;
    } else if (s.state === 'kept') { if (!this.free.includes(s)) this.free.push(s); }
  }
  settle(n: number, copy: (d: number, s: number) => void, scratch: number): { count: number; dirtyFrom: number } {
    let dirty = Infinity;
    for (const s of this.promote) {
      const t = s.index; const p = this.persistent;
      if (t !== p) {
        copy(scratch, p); copy(p, t); copy(t, scratch);
        for (const o of this.promote) if (o.state === 'pending' && o.index === p) o.index = t;
      }
      s.index = p; s.state = 'kept'; this.owners[p] = s; this.persistent = p + 1; dirty = Math.min(dirty, p);
    }
    this.promote.length = 0;
    for (const s of this.free) {
      if (s.state !== 'kept') continue;
      const h = s.index; const last = this.persistent - 1;
      if (h !== last) { copy(h, last); const moved = this.owners[last]; this.owners[h] = moved; moved.index = h; dirty = Math.min(dirty, h); }
      this.owners.length = last; this.persistent = last; s.state = 'free'; s.index = -1;
      if (n - 1 !== last) { copy(last, n - 1); dirty = Math.min(dirty, last); }
      n--;
    }
    this.free.length = 0;
    return { count: n, dirtyFrom: dirty };
  }
}

/** Deterministic random numbers (mulberry32). */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('persistent instance slots (stage 6)', () => {
  it('keeps an instance across frames without re-appending it', () => {
    const L = new FakeLayer();
    L.begin();
    L.add(1); const i = L.add(2); L.add(3);
    const s = L.region.keep(i);
    L.end();
    expect(L.region.persistent).toBe(1);
    expect(L.data[s.index]).toBe(2);
    expect(L.drawn().sort()).toEqual([1, 2, 3]);
    L.begin();
    L.add(4);
    const r = L.end();
    expect(L.drawn()).toEqual([2, 4]);
    expect(r.dirtyFrom).toBe(Infinity); // nothing persistent rewritten: upload only [1, 2)
  });

  it('frees a slot by moving the last one into the hole (dense, no growth)', () => {
    const L = new FakeLayer();
    L.begin();
    const h = [10, 11, 12, 13].map((id) => L.region.keep(L.add(id)));
    L.end();
    L.begin();
    L.add(99);
    L.region.release(h[1]);
    const r = L.end();
    expect(L.region.persistent).toBe(3);
    expect(L.drawn().slice(0, 3).sort()).toEqual([10, 12, 13]);
    expect(L.drawn()).toContain(99);
    expect(L.n).toBe(4);
    expect(h[3].index).toBe(1);
    expect(L.data[h[3].index]).toBe(13);
    expect(h[1].state).toBe('free');
    expect(r.dirtyFrom).toBe(1);
    L.expectDirtyCovers(r);
  });

  it('freeing the last kept slot while transients exist reports the refilled slot as dirty', () => {
    const L = new FakeLayer();
    L.begin();
    const h = [10, 11, 12].map((id) => L.region.keep(L.add(id)));
    L.end();
    L.begin();
    L.add(98); L.add(99);
    L.region.release(h[2]);
    const r = L.end();
    expect(L.drawn().sort()).toEqual([10, 11, 98, 99]);
    // Slot 2 held 12 and now holds 99: it must be uploaded (no one-frame ghost of 12).
    expect(L.data[2]).toBe(99);
    expect(r.dirtyFrom).toBeLessThanOrEqual(2);
    L.expectDirtyCovers(r);
  });

  it('cancels a keep released in the same frame, and clears', () => {
    const L = new FakeLayer();
    L.begin();
    const s = L.region.keep(L.add(5));
    L.region.release(s);
    L.end();
    expect(L.region.persistent).toBe(0);
    expect(s.state).toBe('free');
    L.begin();
    const t = L.region.keep(L.add(6));
    L.end();
    L.region.clear();
    expect(t.state).toBe('free');
    expect(L.region.persistent).toBe(0);
  });

  it('a big frame (3,000 keeps, interleaved cancels and frees) settles dense and correct', () => {
    const L = new FakeLayer();
    L.begin();
    const first = Array.from({ length: 2000 }, (_, k) => L.region.keep(L.add(k)));
    L.end();
    L.begin();
    const ids: number[] = [];
    const second: Slot[] = [];
    for (let k = 0; k < 3000; k++) { const id = 10000 + k; ids.push(id); second.push(L.region.keep(L.add(id))); }
    for (let k = 0; k < 3000; k += 3) L.region.release(second[k]);
    for (let k = 0; k < 2000; k += 2) { L.region.release(first[k]); L.region.release(first[k]); }
    const r = L.end();
    L.expectDirtyCovers(r);
    expect(L.region.persistent).toBe(1000 + 2000);
    for (const s of [...first.filter((_, k) => k % 2 === 1), ...second.filter((_, k) => k % 3 !== 0)]) {
      expect(s.state).toBe('kept');
      expect(s.index).toBeLessThan(L.region.persistent);
    }
    for (let k = 1; k < 2000; k += 2) expect(L.data[first[k].index]).toBe(k);
    for (let k = 1; k < 3000; k++) if (k % 3 !== 0) expect(L.data[second[k].index]).toBe(ids[k]);
    // Cancelled keeps of this frame are still drawn this frame, as transients.
    expect(L.n).toBe(3000 + 1000);
  });

  it('O(1) release: thousands of releases (and cancels, and double releases) in one frame give the stage-6 layout', () => {
    const r = rng(3);
    const regions = [new SlotRegion(), new Stage6Region()];
    const data = [[] as number[], [] as number[]];
    const handles: Slot[][] = [[], []];
    const counts = [0, 0];
    const frame = (j: number, adds: number[], keepIdx: number[], rel: number[]): void => {
      const R = regions[j];
      let n = R.persistent;
      const base = n;
      for (const id of adds) data[j][n++] = id;
      const kept = keepIdx.map((i) => R.keep(base + i));
      handles[j].push(...kept);
      for (const h of rel) R.release(handles[j][h]);
      const res = R.settle(n, (d, s) => { data[j][d] = data[j][s]; }, n);
      counts[j] = res.count;
    };
    for (let f = 0; f < 6; f++) {
      const adds = Array.from({ length: 3000 }, (_, k) => f * 10000 + k);
      const keepIdx = adds.map((_, k) => k).filter(() => r() < 0.6);
      const total = handles[0].length + keepIdx.length;
      const rel = Array.from({ length: 2500 }, () => Math.floor(r() * total));
      for (let j = 0; j < 2; j++) frame(j, adds, keepIdx, rel);
      expect(counts[0]).toBe(counts[1]);
      expect(regions[0].persistent).toBe(regions[1].persistent);
      expect(data[0].slice(0, counts[0])).toEqual(data[1].slice(0, counts[1]));
      expect(handles[0].map((h) => h.index)).toEqual(handles[1].map((h) => h.index));
      expect(handles[0].map((h) => h.state)).toEqual(handles[1].map((h) => h.state));
    }
  });

  it('10,000 random add / keep / wake / free steps: live == drawn, every slot points at its data', () => {
    const L = new FakeLayer();
    const r = rng(7);
    const kept = new Map<number, Slot>();
    let next = 1;
    for (let step = 0; step < 10000; step++) {
      L.begin();
      const awake: number[] = [];
      const t = Math.floor(r() * 6);
      for (let k = 0; k < t; k++) awake.push(L.add(next++));
      // Freeze some of this frame's instances, wake (free) some of the frozen ones.
      let frozeNow = 0;
      for (const i of awake) if (r() < 0.3) { const id = L.data[i]; kept.set(id, L.region.keep(i)); frozeNow++; }
      for (const [id, s] of kept) if (r() < 0.05) { if (s.state === 'pending') frozeNow--; L.region.release(s); kept.delete(id); }
      const res = L.end();
      L.expectDirtyCovers(res);
      expect(L.region.persistent).toBe(kept.size);
      // Drawn = the frozen (persistent) ones + this frame's awake ones that were not frozen now.
      expect(L.n).toBe(kept.size + awake.length - frozeNow);
      for (const [id, s] of kept) {
        expect(s.state).toBe('kept');
        expect(s.index).toBeLessThan(L.region.persistent);
        expect(L.data[s.index]).toBe(id);
      }
      const drawn = new Set(L.drawn());
      expect(drawn.size).toBe(L.n);
    }
  });
});
