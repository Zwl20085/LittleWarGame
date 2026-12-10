import type * as THREE from 'three';
import type { CellRect } from './fieldDiff';
import { texSubUpload } from '../gl/subUpload';

/**
 * Sub-rectangle upload of the territory overlay (renderer.paintFront): only the cells whose owner
 * changed go to the GPU, instead of re-uploading the whole canvas texture on every snapshot.
 *
 * The overlay is a CanvasTexture with flipY and premultiplyAlpha on. Raw pixel uploads must match
 * what the canvas path stores, so packRect() writes the rectangle's rows bottom-up (flipY) and
 * premultiplied by alpha, and uploadRect() uploads them with FLIP_Y / PREMULTIPLY off through
 * gl/subUpload.ts (three's
 * copyTextureToTexture would force the texture's own flags onto raw data together with
 * skip-rows, which WebGL does not define for that case). The canvas keeps being painted, so any
 * later full upload (needsUpdate, context restore) gives the same pixels.
 */

/** Bytes of a packed rectangle. */
export function rectBytes(r: CellRect): number {
  return (r.i1 - r.i0 + 1) * (r.j1 - r.j0 + 1) * 4;
}

/**
 * Pack rectangle `r` of an RGBA image (`src`, `nx` wide, `nz` rows, row 0 at the top, straight
 * alpha) into `out` as texture rows (bottom row first) with premultiplied alpha. Returns the bytes.
 */
export function packRect(src: Uint8ClampedArray | Uint8Array, nx: number, r: CellRect, out: Uint8Array): number {
  const w = r.i1 - r.i0 + 1;
  let o = 0;
  for (let j = r.j1; j >= r.j0; j--) {
    let p = (j * nx + r.i0) * 4;
    for (let i = 0; i < w; i++, p += 4, o += 4) {
      const a = src[p + 3];
      out[o] = Math.round((src[p] * a) / 255);
      out[o + 1] = Math.round((src[p + 1] * a) / 255);
      out[o + 2] = Math.round((src[p + 2] * a) / 255);
      out[o + 3] = a;
    }
  }
  return w * (r.j1 - r.j0 + 1) * 4;
}

/**
 * Upload rectangle `r` (cells = texels) of the `nz`-row image into `tex`. Returns the bytes sent,
 * or -1 when the texture is not on the GPU yet or out of date (first frame, context restore): the
 * caller then sets needsUpdate for a full upload. Uses the shared raw helper (gl/subUpload.ts).
 */
export function uploadRect(renderer: THREE.WebGLRenderer, tex: THREE.Texture, src: Uint8ClampedArray | Uint8Array, nx: number, nz: number, r: CellRect, scratch: { buf: Uint8Array }): number {
  const bytes = rectBytes(r);
  if (scratch.buf.length < bytes) scratch.buf = new Uint8Array(Math.max(bytes, scratch.buf.length * 2));
  packRect(src, nx, r, scratch.buf);
  const gl = renderer.getContext() as WebGL2RenderingContext;
  // Texture row of canvas row j is nz - 1 - j (flipY): the rectangle starts at row nz - 1 - j1.
  const ok = texSubUpload(renderer, tex, r.i0, nz - 1 - r.j1, r.i1 - r.i0 + 1, r.j1 - r.j0 + 1, scratch.buf.subarray(0, bytes), gl.RGBA, gl.UNSIGNED_BYTE);
  return ok ? bytes : -1;
}

/**
 * Territory wash pixels (straight alpha) of the cells in `r`: faction colour at alpha 40, contested
 * ground amber at 48, anything else transparent. Same values as the 4.x full repaint.
 */
export function paintFieldCells(d: Uint8ClampedArray, owner: Int8Array, nx: number, r: CellRect, cols: readonly { r: number; g: number; b: number }[], contested: number): void {
  for (let j = r.j0; j <= r.j1; j++) {
    for (let i = r.i0; i <= r.i1; i++) {
      const k = j * nx + i;
      const o = owner[k];
      const p = k * 4;
      const c = o >= 0 ? cols[o] : undefined;
      if (o === contested) { d[p] = 235; d[p + 1] = 195; d[p + 2] = 95; d[p + 3] = 48; }
      else if (c) { d[p] = c.r * 255; d[p + 1] = c.g * 255; d[p + 2] = c.b * 255; d[p + 3] = 40; }
      else { d[p] = 0; d[p + 1] = 0; d[p + 2] = 0; d[p + 3] = 0; }
    }
  }
}
