import * as THREE from 'three';
import { strokePxScale } from './strokeMath';
import { INK_FRAG, INK_VERT, MAX_TOWNS } from './inkShaders';
import type { CounterMask } from './counterMask';
import type { InkBuffer } from './inkBuffer';

/**
 * 5.0 map ink: screen-space strokes draped on the terrain. Every vertex is a world anchor on the
 * ground plus an offset in screen pixels, so widths, arrowheads, ticks and dash patterns keep
 * their on-screen size at every zoom and across the perspective view. Edges are anti-aliased
 * analytically in the fragment shader (no MSAA needed) and each stroke carries a soft rim of
 * its own outline colour so light ink reads on snow and dark ink on grass.
 *
 * A stroke is a run of cross-sections. Each section: world anchor, world direction (the stroke
 * direction there), `along` (px, shifts the section along that direction: arrowheads, ticks),
 * `shift` (px, shifts the centre to the world-left of the direction: parallel rails, one-sided
 * contact lines) and a core half-width (px). Widths are authored at 1440p and the overview zoom.
 */

export { DASH, InkBuffer, type DashKind, type StrokeStyle } from './inkBuffer';

export interface InkUniforms {
  readonly uRes: { value: THREE.Vector2 };
  readonly uPx: { value: number };
  readonly uRimPx: { value: number };
  readonly uAlpha: { value: number };
  readonly uBias: { value: number };
  readonly uTowns: { value: THREE.Vector3[] };
  readonly uTownN: { value: number };
  readonly uTownFloor: { value: number };
  readonly uMask: { value: THREE.Texture | null };
  readonly uMaskK: { value: number };
  /** Washes only: opacity factor (the operation bands step back as the camera comes down). */
  readonly uWashK: { value: number };
}

/** Rim width (px at 1440p) on each side of a core. */
export const RIM_PX = 1.6;

export function inkUniforms(alpha: number, bias: number): InkUniforms {
  return {
    uRes: { value: new THREE.Vector2(1920, 1080) }, uPx: { value: 1 }, uRimPx: { value: RIM_PX }, uAlpha: { value: alpha }, uBias: { value: bias },
    uTowns: { value: Array.from({ length: MAX_TOWNS }, () => new THREE.Vector3()) }, uTownN: { value: 0 }, uTownFloor: { value: 0.35 }, uMask: { value: null }, uMaskK: { value: 0 }, uWashK: { value: 1 },
  };
}

/** Fade strokes over these town circles (x, z, radius; the largest MAX_TOWNS kept). */
export function setInkTowns(u: InkUniforms, towns: readonly { x: number; z: number; r: number }[]): void {
  const keep = [...towns].sort((a, b) => b.r - a.r).slice(0, MAX_TOWNS);
  keep.forEach((t, i) => u.uTowns.value[i].set(t.x, t.z, t.r));
  u.uTownN.value = keep.length;
}

/** What the owner sets per frame: the zoom (px per metre at the target), rim strength, width factor. */
export interface InkView {
  ppm: number;
  rimK: number;
  widthK?: number;
  /** Unit-counter screen mask (null = none) and how far the ink fades under it (0..1). */
  mask?: CounterMask | null;
  maskK?: number;
}

const viewport = new THREE.Vector4();

/**
 * A mesh drawing ink strokes. Viewport size, pixel scale and rim width are set when it is drawn,
 * from the viewport then current and `view`, so widths follow resizes and render scales.
 */
export function inkMesh(u: InkUniforms, view: InkView, renderOrder: number): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    uniforms: u as unknown as Record<string, THREE.IUniform>, vertexShader: INK_VERT, fragmentShader: INK_FRAG,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
  });
  const m = new THREE.Mesh(new THREE.BufferGeometry(), mat);
  m.frustumCulled = false;
  m.renderOrder = renderOrder;
  m.onBeforeRender = (r) => {
    r.getCurrentViewport(viewport);
    const h = Math.max(1, viewport.w);
    u.uRes.value.set(Math.max(1, viewport.z), h);
    const k = strokePxScale(h, view.ppm) * (view.widthK ?? 1);
    u.uPx.value = k;
    u.uRimPx.value = RIM_PX * k * view.rimK;
    u.uMask.value = view.mask?.texture ?? null;
    u.uMaskK.value = view.mask ? view.maskK ?? 0.65 : 0;
  };
  return m;
}

/** Upload a rebuilt buffer and make `m` draw it (the buffer's geometry is reused across rebuilds). */
export function swapGeometry(m: THREE.Mesh, b: InkBuffer): void {
  b.commit(m);
}

const parse = new THREE.Color();

/** Any CSS colour three.js understands, as sRGB `#rrggbb` (for the ink palette). */
export function hex6(css: string): string {
  return `#${parse.set(css).getHexString()}`;
}
