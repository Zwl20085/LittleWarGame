/**
 * Pure maths of the 5.0 map ink strokes (render/overlay/inkStroke.ts mirrors these in GLSL):
 * stroke width in screen pixels against viewport and zoom, end tapers and dash coverage.
 * Widths are authored in pixels at the 1440p reference height and the overview zoom.
 */

/** Viewport height (px) the stroke widths are authored for. */
export const REF_VIEWPORT_H = 1440;
/** Pixels per metre at which a stroke has exactly its authored width (the overview zoom). */
export const REF_PPM = 0.6;
/** Width gain per doubling of the zoom (gentle: lines grow a little as the camera comes down). */
const ZOOM_GAIN = 0.15;
const ZOOM_K_MIN = 0.85;
const ZOOM_K_MAX = 1.5;
const VIEWPORT_K_MIN = 0.75;
const VIEWPORT_K_MAX = 2;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Width factor from zoom alone (1 at REF_PPM), bounded both ways. */
export function zoomWidthK(ppm: number): number {
  const p = Number.isFinite(ppm) && ppm > 0 ? ppm : REF_PPM;
  return clamp(1 + ZOOM_GAIN * Math.log2(p / REF_PPM), ZOOM_K_MIN, ZOOM_K_MAX);
}

/** Factor from authored pixels to drawn pixels for a viewport `viewportH` px high at `ppm`. */
export function strokePxScale(viewportH: number, ppm: number): number {
  const h = Number.isFinite(viewportH) && viewportH > 0 ? viewportH : REF_VIEWPORT_H;
  return clamp(h / REF_VIEWPORT_H, VIEWPORT_K_MIN, VIEWPORT_K_MAX) * zoomWidthK(ppm);
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Half-width factor at `distPx` from a stroke end: `minK` at the end, 1 after `taperPx`. */
export function taperFactor(distPx: number, taperPx: number, minK: number): number {
  if (!(taperPx > 0)) return 1;
  return minK + (1 - minK) * smoothstep(0, taperPx, distPx);
}

/**
 * Dash coverage (0..1) at `uPx` pixels along a stroke: on for the first `duty` share of each
 * `periodPx`, off after, with a 1 px anti-aliased ramp at both ends of a dash. Period 0 = solid.
 */
export function dashCoverage(uPx: number, periodPx: number, duty: number): number {
  if (!(periodPx > 0)) return 1;
  const p = ((uPx % periodPx) + periodPx) % periodPx;
  return clamp(Math.min(p + 0.5, duty * periodPx - p + 0.5), 0, 1);
}

/** GLSL twins of the functions above (kept next to them so the two cannot drift apart unseen). */
export const GLSL_STROKE_MATH = /* glsl */ `
float inkTaper(float distPx, float taperPx, float minK) {
  if (taperPx <= 0.0) return 1.0;
  return minK + (1.0 - minK) * smoothstep(0.0, taperPx, distPx);
}
float inkDash(float uPx, float periodPx, float duty) {
  if (periodPx <= 0.0) return 1.0;
  float p = mod(uPx, periodPx);
  return clamp(min(p + 0.5, duty * periodPx - p + 0.5), 0.0, 1.0);
}`;
