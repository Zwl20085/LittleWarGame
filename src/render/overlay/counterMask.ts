import * as THREE from 'three';

/**
 * Screen mask of the unit counters (2D overlay) so map ink can fade where it runs under them. The
 * owner of the counters hands over last frame's counter rectangles (CSS px, top-left origin); they
 * are rasterised into a coarse R8 texture (one texel per CELL_PX css px, one texel of padding)
 * that the ink shader samples by screen position (render/overlay/inkShaders.ts).
 */

/** CSS pixels per mask texel (12: ~26 KB at 1440p, a soft enough step for a fade). */
export const CELL_PX = 12;
/** Mask rebuilds while the camera stands still: every 3rd frame. */
export const STILL_EVERY = 3;

/**
 * Rasterise boxes (x, y, w, h quadruples, CSS px, y down) into a `gw` x `gh` grid (row 0 at the
 * bottom, as gl_FragCoord), each box grown by `pad` cells. Returns the cells written (pure; `out`
 * is cleared first).
 */
export function rasterBoxes(boxes: Float32Array, count: number, cssW: number, cssH: number, gw: number, gh: number, out: Uint8Array, pad = 1): number {
  out.fill(0, 0, gw * gh);
  if (!(cssW > 0 && cssH > 0)) return 0;
  let n = 0;
  for (let k = 0; k < count; k++) {
    const x = boxes[k * 4];
    const y = boxes[k * 4 + 1];
    const w = boxes[k * 4 + 2];
    const h = boxes[k * 4 + 3];
    const i0 = Math.max(0, Math.floor((x / cssW) * gw) - pad);
    const i1 = Math.min(gw - 1, Math.floor(((x + w) / cssW) * gw) + pad);
    const j0 = Math.max(0, Math.floor((1 - (y + h) / cssH) * gh) - pad);
    const j1 = Math.min(gh - 1, Math.floor((1 - y / cssH) * gh) + pad);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        if (!out[j * gw + i]) n++;
        out[j * gw + i] = 255;
      }
    }
  }
  return n;
}

export class CounterMask {
  texture: THREE.DataTexture;
  private data: Uint8Array;
  private next = new Uint8Array(1);
  /** GPU uploads so far (only when the counter cells changed). */
  uploads = 0;
  private gw = 1;
  private gh = 1;

  constructor() {
    this.data = new Uint8Array(1);
    this.texture = this.make();
  }

  private make(): THREE.DataTexture {
    const t = new THREE.DataTexture(this.data, this.gw, this.gh, THREE.RedFormat, THREE.UnsignedByteType);
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return t;
  }

  /** Last frame's counter boxes (x, y, w, h CSS px) on a `cssW` x `cssH` overlay. */
  update(boxes: Float32Array, count: number, cssW: number, cssH: number, view?: ArrayLike<number>): void {
    // A still camera: rebuild every STILL_EVERY frames (the counters crawl, a fade 2 frames late is
    // invisible). A moving camera: every frame, or the screen-space mask would trail the counters.
    if (this.sameView(view) && ++this.stillFrames % STILL_EVERY !== 0) return;
    const gw = Math.max(1, Math.ceil(cssW / CELL_PX));
    const gh = Math.max(1, Math.ceil(cssH / CELL_PX));
    if (gw !== this.gw || gh !== this.gh) {
      this.gw = gw;
      this.gh = gh;
      this.data = new Uint8Array(gw * gh);
      this.next = new Uint8Array(gw * gh);
      this.texture.dispose();
      this.texture = this.make();
    }
    // Upload only when the covered cells changed (a still camera over still counters: nothing).
    rasterBoxes(boxes, count, cssW, cssH, gw, gh, this.next);
    const n = gw * gh;
    let same = true;
    for (let k = 0; k < n && same; k++) same = this.next[k] === this.data[k];
    if (same) return;
    this.data.set(this.next.subarray(0, n));
    this.texture.needsUpdate = true;
    this.uploads++;
  }

  private readonly lastView = new Float64Array(16);
  private stillFrames = 0;

  /** True when `view` (the camera's 16 matrix elements) equals the last one; remembers it. */
  private sameView(view?: ArrayLike<number>): boolean {
    if (!view) return false;
    let same = true;
    for (let i = 0; i < 16; i++) {
      if (this.lastView[i] !== view[i]) same = false;
      this.lastView[i] = view[i];
    }
    if (!same) this.stillFrames = 0;
    return same;
  }

  dispose(): void {
    this.texture.dispose();
  }
}

/** Rects drawn in one frame (x, y, w, h, CSS px), collected by the 2D overlay that draws them. */
export class ScreenBoxes {
  private readonly data: number[] = [];

  reset(): void {
    this.data.length = 0;
  }

  push(x: number, y: number, w: number, h: number): void {
    this.data.push(x, y, w, h);
  }

  /** Copy into `out` (at most out.length / 4 boxes); returns the boxes copied. */
  copyTo(out: Float32Array): number {
    const n = Math.min(this.data.length, out.length - (out.length % 4));
    for (let i = 0; i < n; i++) out[i] = this.data[i];
    return n / 4;
  }
}
