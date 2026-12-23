/**
 * 5.0 Phase 1 frame pipeline: the switch, the per-tier feature set and every tuning value of the
 * post chain in one place, plus the pure maths the shaders mirror (unit-tested without WebGL).
 * `?post=off` turns the whole of Phase 1 off at load (post chain, light presets, 4096 shadows,
 * fire lights): the Phase 1a look, for same-sitting A/B runs.
 */

/** `?post=off` disables Phase 1 (frame pipeline and light); anything else leaves it on. */
export function postFromSearch(search: string): boolean {
  return new URLSearchParams(search).get('post') !== 'off';
}

/** What the post chain does on one quality tier. */
export interface PostTier {
  /** Sun shadow map size with Phase 1 on (0 = shadows off). */
  readonly shadowMap: number;
  /** MSAA samples of the HDR scene target (the canvas's own antialiasing is lost otherwise). */
  readonly samples: number;
  readonly ao: boolean;
  /** AO taps per half-resolution pixel (at most 12; every third is a contact tap, postShaders.ts AO_FRAG). */
  readonly aoTaps: number;
  readonly bloom: boolean;
  readonly dof: boolean;
  /** Dynamic fire / explosion point lights (fixed count: changing it recompiles every lit material). */
  readonly fireLights: number;
}

/** High, medium, low. Low keeps tone mapping and the grade only. */
export const POST_TIERS: readonly PostTier[] = [
  { shadowMap: 4096, samples: 4, ao: true, aoTaps: 12, bloom: true, dof: true, fireLights: 4 },
  // 6.0: medium (the tier the owner plays on) has AO too, with fewer taps.
  { shadowMap: 2048, samples: 4, ao: true, aoTaps: 9, bloom: true, dof: true, fireLights: 0 },
  { shadowMap: 0, samples: 4, ao: false, aoTaps: 0, bloom: false, dof: false, fireLights: 0 },
];

/** Shadows and light with Phase 1 on. */
export const PHASE1_LIGHT = {
  /** Every soldier casts a shadow from the close band up (4.x: 3.5, or 4.2 with over 1,200 units). */
  soldierShadowPpm: 3,
  /** PCF filter radius (shadow texels) with `PCFShadowMap`: crisper than 4.x's `PCFSoftShadowMap`. */
  pcfRadius: 1,
} as const;

/** Ambient occlusion: depth-only (normals rebuilt from depth), half resolution, close and mid bands. */
export const AO = {
  /** Off below this ppm, full from `ppmFull` (the overview never pays for it). */
  ppmOff: 0.9,
  ppmFull: 1.6,
  /** World radius of the occlusion search (m): contact shadow under units, walls and trees. */
  radiusM: 2.2,
  /** Cap of the search radius on screen (full-resolution pixels). */
  maxRadiusPx: 48,
  /** 6.0 contact term: radius (m) and strength of the small-radius taps (feet, wheels, wall foot). */
  contactM: 0.6,
  contactIntensity: 1.5,
  /** Darkening strength and the depth bias (fraction of view depth) against self-occlusion. */
  intensity: 1.15,
  bias: 0.0015,
  /** How much of the AO term is applied at full strength (keeps contact shading soft). */
  amount: 0.7,
  /** Depth-aware blur: relative depth difference at which a neighbour stops counting. */
  blurDepthK: 0.02,
} as const;

/** Bloom: HDR threshold so only emissive effects glow, mip chain at half resolution and below. */
export const BLOOM = {
  /** Linear HDR luminance above which pixels feed the bloom (sunlit ground stays under ~0.9). */
  threshold: 1.15,
  /** Soft knee width around the threshold. */
  knee: 0.45,
  /** Strength of the bloom added back before tone mapping. */
  intensity: 0.32,
  /** Downsample levels below half resolution (1/4 … 1/32). */
  levels: 4,
} as const;

/** Depth of field: thin-lens style circle of confusion around the camera rig's target distance. */
export const DOF = {
  /** Off below this ppm (overview and most of mid), full from `ppmFull` (close band). */
  ppmOff: 1.4,
  ppmFull: 4.5,
  /**
   * Fraction of the screen height around the target kept fully sharp at every zoom: the sharp
   * depth band is refitted each frame to the ground depths at these screen rows (sharpBand).
   */
  sharpScreenFraction: 0.58,
  /** Smallest sharp band (relative depth), e.g. when the rows miss the ground. */
  minFocusBand: 0.05,
  /** CoC (full-resolution pixels) per unit of relative depth beyond the band, at full strength. */
  cocScale: 30,
  /** Largest CoC (full-resolution pixels) up to `closeZoomFrom`, and from `closeZoomFull` up. */
  maxCocPx: 8,
  maxCocPxClose: 5.3,
  closeZoomFrom: 2,
  closeZoomFull: 3,
} as const;

/** Colour grade and finishing (display-referred, after tone mapping). */
export interface Grade {
  /** Exposure before tone mapping (the renderer's `toneMappingExposure`, 1.05 in 4.x). */
  readonly exposure: number;
  /** Linear white balance multiplier before tone mapping. */
  readonly whiteBalance: readonly [number, number, number];
  /** Saturation of mid tones (1 = unchanged); bright emitters keep theirs. */
  readonly saturation: number;
  /** Lift / gamma / gain per channel (sRGB-encoded space; 0 / 1 / 1 is neutral). */
  readonly lift: readonly [number, number, number];
  readonly gamma: readonly [number, number, number];
  readonly gain: readonly [number, number, number];
  /** Vignette darkening at the corners (0 = off). */
  readonly vignette: number;
}

/** Neutral grade: post on with this and every effect off reproduces the post-off image. */
export const NEUTRAL_GRADE: Grade = {
  exposure: 1.05, whiteBalance: [1, 1, 1], saturation: 1, lift: [0, 0, 0], gamma: [1, 1, 1], gain: [1, 1, 1], vignette: 0,
};

const clamp01 = (v: number): number => (v <= 0 ? 0 : v >= 1 ? 1 : v);
const smooth01 = (v: number): number => {
  const t = clamp01(v);
  return t * t * (3 - 2 * t);
};

/** Ramp 0 → 1 between two ppm values (smoothstep); 0 for non-finite input. */
export function bandRamp(ppm: number, off: number, full: number): number {
  if (!Number.isFinite(ppm)) return 0;
  return smooth01((ppm - off) / (full - off));
}

/** Depth-of-field strength (0-1) at a zoom in pixels per metre: none at the overview. */
export function dofStrength(ppm: number): number {
  return bandRamp(ppm, DOF.ppmOff, DOF.ppmFull);
}

/** Ambient-occlusion strength (0-1) at a zoom in pixels per metre: none at the overview. */
export function aoStrength(ppm: number): number {
  return bandRamp(ppm, AO.ppmOff, AO.ppmFull);
}

/**
 * Circle of confusion (full-resolution pixels) of a point `depth` metres along the view axis
 * when the lens focuses at `focus` metres; mirrored by `cocAt` in the shaders. Zero inside the
 * sharp band, growing with the relative depth difference, capped at `DOF.maxCocPx`.
 */
export function cocPx(depth: number, focus: number, strength: number, band: number = DOF.minFocusBand, maxCoc: number = DOF.maxCocPx): number {
  if (!(depth > 0) || !(focus > 0) || !(strength > 0)) return 0;
  const rel = Math.abs(1 - focus / depth);
  return Math.min(maxCoc, Math.max(0, rel - band) * DOF.cocScale * strength);
}

/**
 * Sharp depth band (relative depth) that keeps everything between two view depths in focus:
 * the larger of |1 - focus / depth| at the two, never under `DOF.minFocusBand`. The renderer
 * passes the ground depths at the top and bottom of the sharp screen fraction.
 */
export function sharpBand(focus: number, depthA: number, depthB: number): number {
  let band: number = DOF.minFocusBand;
  for (const d of [depthA, depthB]) if (d > 0 && focus > 0 && Number.isFinite(d)) band = Math.max(band, Math.abs(1 - focus / d));
  return band;
}

/** Largest circle of confusion (full-resolution px) at a camera zoom: a third less from zoom 3. */
export function maxCocFor(zoom: number): number {
  const k = Number.isFinite(zoom) ? smooth01((zoom - DOF.closeZoomFrom) / (DOF.closeZoomFull - DOF.closeZoomFrom)) : 0;
  return DOF.maxCocPx + (DOF.maxCocPxClose - DOF.maxCocPx) * k;
}
