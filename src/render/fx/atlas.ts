/**
 * Flipbook atlas indexing, mirrored by `FLIPBOOK_GLSL`: a grid of frames, row 0 at the
 * top of the image (three.js flips images so v = 1 is the top), read left to right. A variant is
 * a run of consecutive frames. Frames are blended linearly between neighbours.
 */

export interface FrameSample {
  /** Absolute frame indices in the atlas and the blend weight of f1. */
  f0: number;
  f1: number;
  blend: number;
}

export interface FlipbookSpec {
  /** Frames across the atlas. */
  readonly grid: number;
  /** Frames per variant. */
  readonly frames: number;
}

/**
 * Frame pair at `age` of a particle with lifetime `life`. `fps` > 0 loops at that rate starting
 * at `phase` (0..1 of the variant); `fps` = 0 plays the variant once over the lifetime,
 * as fast as the square root of the age: the flipbooks were drawn with most of their frames in the first moments (assets-src/fx/bake).
 */
export function frameAt(spec: FlipbookSpec, variantStart: number, age: number, life: number, fps: number, phase: number, out: FrameSample): FrameSample {
  const n = Math.max(1, spec.frames);
  let f: number;
  if (fps > 0) {
    f = Math.max(0, age) * fps + phase * n;
    const base = Math.floor(f);
    out.f0 = variantStart + (base % n);
    out.f1 = variantStart + ((base + 1) % n);
    out.blend = f - base;
    return out;
  }
  f = Math.sqrt(Math.min(1, Math.max(0, life > 0 ? age / life : 1))) * (n - 1);
  const base = Math.min(n - 1, Math.floor(f));
  out.f0 = variantStart + base;
  out.f1 = variantStart + Math.min(n - 1, base + 1);
  out.blend = f - base;
  return out;
}

/** UV of the bottom-left corner of frame `index` and the frame's size in UV. */
export function frameUv(grid: number, index: number, rows = grid): { u: number; v: number; size: number; high: number } {
  const size = 1 / grid;
  const col = index % grid;
  const row = Math.floor(index / grid);
  return { u: col * size, v: 1 - (row + 1) / rows, size, high: 1 / rows };
}
