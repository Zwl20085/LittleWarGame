/**
 * Perceptual rendering prototype: internal render scale. `?rs=<0.5..1>` renders the 3D scene and the
 * scene-resolution post passes at that fraction of the canvas size and upsamples the composited
 * picture to native with a Catmull-Rom filter and a contrast-adaptive sharpen (upscaleShader.ts).
 * Without the flag the scale is exactly 1 and the post pipeline takes its unchanged path.
 * `?rssharp=<0..1>` sets the sharpen strength. Pure helpers here, mirrored by the shader, so they
 * are unit-tested without WebGL.
 */

export const RS_MIN = 0.5;
export const RS_MAX = 1;
/** Sharpen strength when `?rssharp` is absent (0 = Catmull-Rom only, 1 = strongest lobe). */
export const RS_DEFAULT_SHARPEN = 0.35;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

function numberParam(search: string, key: string): number | null {
  const raw = new URLSearchParams(search).get(key);
  if (raw === null || raw.trim() === '') return null;
  const v = Number(raw);
  return Number.isFinite(v) ? v : null;
}

/** Internal render scale from the URL: 1 when absent or invalid, else clamped to [RS_MIN, RS_MAX]. */
export function renderScaleFromSearch(search: string): number {
  const v = numberParam(search, 'rs');
  return v === null ? 1 : clamp(v, RS_MIN, RS_MAX);
}

/** Sharpen strength from the URL (`?rssharp`), clamped to [0, 1]. */
export function sharpenFromSearch(search: string): number {
  const v = numberParam(search, 'rssharp');
  return v === null ? RS_DEFAULT_SHARPEN : clamp(v, 0, 1);
}

/** Internal target size for a drawing buffer of `w` x `h` at scale `rs` (identity at 1). */
export function scaledSize(w: number, h: number, rs: number): { readonly w: number; readonly h: number } {
  if (rs >= 1) return { w: Math.max(1, w), h: Math.max(1, h) };
  return { w: Math.max(1, Math.round(w * rs)), h: Math.max(1, Math.round(h * rs)) };
}

/**
 * Catmull-Rom (B = 0, C = 0.5) weights of the four samples around a point at fraction `t` between
 * sample 1 and sample 2. Mirrored by `crWeights` in upscaleShader.ts.
 */
export function catmullRomWeights(t: number): readonly [number, number, number, number] {
  const t2 = t * t;
  const t3 = t2 * t;
  return [
    -0.5 * t3 + t2 - 0.5 * t,
    1.5 * t3 - 2.5 * t2 + 1,
    -1.5 * t3 + 2 * t2 + 0.5 * t,
    0.5 * t3 - 0.5 * t2,
  ];
}

/**
 * Contrast-adaptive sharpen: the (negative) weight of each of the 4 cross neighbours, from the
 * neighbourhood's min and max (display values 0-1). Strong where local contrast leaves headroom,
 * zero where the neighbourhood already touches black or white (no clipped halos). Mirrored by
 * `casLobe` in upscaleShader.ts.
 */
export function casLobe(mn: number, mx: number, sharpen: number): number {
  if (!(sharpen > 0) || !(mx > 0)) return 0;
  const amp = Math.sqrt(clamp(Math.min(mn, 1 - mx) / mx, 0, 1));
  return (-amp * sharpen) / 5;
}
