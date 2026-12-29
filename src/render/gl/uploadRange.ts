import type * as THREE from 'three';

/** More pending ranges than this on one attribute collapse into their union (one upload). */
export const MAX_RANGES = 64;

/** A new buffer's first upload sends all of it: the ranges marked before it are done with. */
export function sentWhole<T extends THREE.BufferAttribute>(attr: T): T {
  // (three clears the ranges after an update, but not after the first upload of a new buffer, which sends all of it)
  attr.onUpload(() => attr.clearUpdateRanges());
  return attr;
}

/**
 * Mark `count` elements from `start` of an instanced attribute for upload, without asking three
 * for the whole buffer. Ranges pile up until three uploads the attribute (it clears them after
 * the upload; a hidden mesh keeps them), so a change made while the mesh is not drawn is still
 * sent. Past MAX_RANGES the ranges become their union, which still covers every change.
 */
export function markRange(attr: THREE.BufferAttribute, start: number, count: number): void {
  if (count <= 0) return;
  const r = attr.updateRanges;
  if (r.length >= MAX_RANGES) {
    let lo = start;
    let hi = start + count;
    for (const x of r) {
      lo = Math.min(lo, x.start);
      hi = Math.max(hi, x.start + x.count);
    }
    attr.clearUpdateRanges();
    attr.addUpdateRange(lo, hi - lo);
  } else attr.addUpdateRange(start, count);
  attr.needsUpdate = true;
}
