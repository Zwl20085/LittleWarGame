import * as THREE from 'three';

/**
 * Winter twig texture (5.0 vegetation, stage 6): a tileable tangle of fine branching twigs painted
 * at load (no file shipped). Bare broadleaf crowns and hedges draw their leaf-mass hulls with it in
 * winter (vegMaterial.ts): alpha is twig cover, so the mip chain turns the tangle into an even
 * grey-brown haze at mid zoom instead of aliasing.
 */

export const TWIG = { size: 256, seed: 0x5eed, roots: 22 } as const;

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
    s ^= s >>> 13;
    return (s >>> 0) / 4294967296;
  };
}

/** RGBA pixels (row-major, `size` square, wraps at the edges). */
export function paintTwigs(size: number = TWIG.size, seed: number = TWIG.seed): Uint8Array {
  const px = new Uint8Array(size * size * 4);
  const r = rng(seed);
  const dot = (x: number, y: number, w: number, shade: number): void => {
    const rad = Math.max(0.5, w);
    for (let dy = -Math.ceil(rad); dy <= Math.ceil(rad); dy++) {
      for (let dx = -Math.ceil(rad); dx <= Math.ceil(rad); dx++) {
        const d = Math.hypot(dx, dy);
        if (d > rad + 0.5) continue;
        const a = Math.min(1, rad + 0.5 - d);
        const ix = (((Math.round(x) + dx) % size) + size) % size;
        const iy = (((Math.round(y) + dy) % size) + size) % size;
        const i = (iy * size + ix) * 4;
        const v = Math.round(255 * a);
        if (v <= px[i + 3]) continue;
        px[i] = Math.round(116 * shade);
        px[i + 1] = Math.round(104 * shade);
        px[i + 2] = Math.round(98 * shade);
        px[i + 3] = v;
      }
    }
  };
  const twig = (x: number, y: number, ang: number, len: number, w: number, depth: number, shade: number): void => {
    let cx = x, cy = y, a = ang;
    const steps = Math.max(2, Math.round(len / 0.7));
    for (let s = 0; s < steps; s++) {
      a += (r() - 0.5) * 0.35;
      cx += Math.cos(a) * (len / steps);
      cy += Math.sin(a) * (len / steps);
      dot(cx, cy, w * (1 - 0.5 * s / steps), shade);
      if (depth > 0 && r() < 0.032) twig(cx, cy, a + (r() < 0.5 ? -1 : 1) * (0.45 + r() * 0.5), len * (0.45 + r() * 0.25), w * 0.7, depth - 1, shade * (0.92 + r() * 0.16));
    }
  };
  for (let k = 0; k < TWIG.roots; k++) twig(r() * size, r() * size, r() * Math.PI * 2, size * (0.25 + r() * 0.25), 0.8 + r() * 0.45, 3, 0.8 + r() * 0.4);
  return px;
}

/** Share of pixels with any twig (tests). */
export function twigCover(px: Uint8Array): number {
  let n = 0;
  for (let i = 3; i < px.length; i += 4) if (px[i] > 127) n++;
  return n / (px.length / 4);
}

let shared: THREE.DataTexture | null = null;

/** The shared, mipmapped twig texture (made on first use). */
export function twigTexture(): THREE.DataTexture {
  if (shared) return shared;
  const t = new THREE.DataTexture(paintTwigs(), TWIG.size, TWIG.size, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.needsUpdate = true;
  shared = t;
  return t;
}
