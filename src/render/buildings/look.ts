/**
 * Per-building variety (5.0 Phase 5): wall render, roof and paint colours, shutter states and
 * which bays a damaged building shows broken. Everything derives from a seed hashed from the
 * building's position, so the same building always looks the same (in every session, at every
 * level of detail, before and after reloads). Pure functions.
 */

export type Archetype = 'house' | 'block' | 'factory' | 'tower' | 'church' | 'barn';

/** Roof form: pitched with gables, hipped, mansard (steep lower slope, shallow upper), flat with a parapet. */
export type RoofType = 'gable' | 'hip' | 'mansard' | 'flat';
export const ROOF_TYPES: readonly RoofType[] = ['gable', 'hip', 'mansard', 'flat'];

/** 0 intact, 1 damaged (shell holes, blown windows, broken roof), 2 ruined. */
export type DamageState = 0 | 1 | 2;

/** Wall render colours (sRGB): limewash cream, ochre, grey, rose, sand, green-grey, white, rust. */
export const WALL_COLORS = ['#d8cbb0', '#cfae7a', '#bdb8ac', '#d2a88f', '#c9b691', '#aeb39f', '#e0dccf', '#b98a62'] as const;
/** Roof colours (sRGB): clay reds and browns (0-2), slates (3-4), weathered grey-brown (5), patinated copper (6). */
export const ROOF_COLORS = ['#9a5038', '#7d4a34', '#a8623e', '#545a5f', '#3f4245', '#6a5c50', '#6f9481'] as const;
const COPPER = 6;
/** Shutter / door paint (sRGB): greens, grey-blue, brown, ox red, cream. */
export const PAINT_COLORS = ['#3f5a42', '#55697a', '#5c3f2a', '#6e3229', '#b9ae92', '#2c3d30'] as const;

/** Neutral tones the bakes use for tintable surfaces (linear; assets-src/buildings/facadepaint.py). */
export const BAKE_RENDER = [0.5, 0.47, 0.42] as const;
export const BAKE_TILE = [0.36, 0.33, 0.31] as const;
export const BAKE_PAINT = [0.42, 0.42, 0.4] as const;

const SLATES = [3, 4] as const;
const CLAYS = [0, 1, 2, 5] as const;

/** Integer hash of a building position (same footprint centre → same seed). */
export function buildingSeed(x: number, z: number): number {
  let h = Math.imul(Math.round(x * 8) | 0, 0x27d4eb2d) ^ Math.imul(Math.round(z * 8) | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Deterministic value in [0, 1) for stream `k` of a seed. */
export function rand(seed: number, k: number): number {
  let h = (seed ^ Math.imul(k + 1, 0x9e3779b9)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function pick<T>(list: readonly T[], r: number): T {
  return list[Math.min(list.length - 1, Math.floor(r * list.length))];
}

export interface BuildingLook {
  /** Index into WALL_COLORS. */
  readonly wall: number;
  /** Index into ROOF_COLORS. */
  readonly roof: number;
  /** Index into PAINT_COLORS. */
  readonly paint: number;
  /** Share of windows with closed shutters (0..1): some houses are shut up. */
  readonly closed: number;
}

/** Roof families a district leans to: clay reds, browns, slates. */
const FAMILIES: readonly (readonly number[])[] = [[0, 2], [1, 5], [3, 4]];
/** Side of the square districts (m) and the share of roofs that follow their district. */
const DISTRICT = 140;
const DISTRICT_SHARE = 0.68;

/** Roof family index of the district holding (x, z). */
export function districtFamily(x: number, z: number): number {
  const d = buildingSeed(Math.floor(x / DISTRICT) * 1000 + 7, Math.floor(z / DISTRICT) * 1000 + 3);
  const r = rand(d, 1);
  return r < 0.45 ? 0 : r < 0.75 ? 1 : 2;
}

/**
 * Palette of a building. With its position (`at`), most roofs follow the district's family, so a
 * town reads in patches of red, brown and slate from above instead of an even speckle.
 */
export function lookOf(seed: number, archetype: Archetype, at?: { readonly x: number; readonly z: number }): BuildingLook {
  const slateShare = archetype === 'block' || archetype === 'church' ? 0.6 : archetype === 'factory' ? 1 : archetype === 'barn' ? 0.1 : 0.28;
  let roof: number = rand(seed, 2) < slateShare ? pick(SLATES, rand(seed, 3)) : pick(CLAYS, rand(seed, 3));
  if (at && archetype !== 'factory' && rand(seed, 7) < DISTRICT_SHARE) roof = pick(FAMILIES[districtFamily(at.x, at.z)], rand(seed, 8));
  if ((archetype === 'tower' || archetype === 'church') && rand(seed, 6) < 0.5) roof = COPPER;
  const shut = rand(seed, 5);
  return {
    wall: Math.floor(rand(seed, 1) * WALL_COLORS.length),
    roof,
    paint: Math.floor(rand(seed, 4) * PAINT_COLORS.length),
    closed: shut < 0.12 ? 0.9 : 0.15 + shut * 0.25,
  };
}

/**
 * Roof form of a building (deterministic from its seed). Blocks keep the 4.x share of flat roofs
 * with parapets (28 %); houses get gables, hips and, when tall enough, mansards; towers carry a
 * flat terrace, a mansard storey with dormers or a hipped crown; barns gables or half-hips; churches and factories one form.
 */
export function roofTypeOf(seed: number, archetype: Archetype, b: { readonly h: number }): RoofType {
  const r = rand(seed, 40);
  switch (archetype) {
    case 'block': return r < 0.28 ? 'flat' : r < 0.53 ? 'mansard' : r < 0.68 ? 'hip' : 'gable';
    case 'house':
      if (b.h >= 7 && r < 0.12) return 'mansard';
      return r < 0.42 ? 'hip' : 'gable';
    case 'tower': return r < 0.35 ? 'flat' : r < 0.8 ? 'mansard' : 'hip';
    case 'barn': return r < 0.35 ? 'hip' : 'gable';
    default: return 'gable';
  }
}

/** A house shows a cross gable (a wall gable rising from the front eaves) on a gabled or hipped roof. */
export function crossGable(seed: number): boolean {
  return rand(seed, 41) < 0.3;
}

/**
 * Instance variant code of a shuttered window: 0 open (set A), 1 closed (set B), 2 none (both
 * sets hidden; shutters gone).
 */
export function shutterState(seed: number, look: BuildingLook, face: number, row: number, bay: number): 0 | 1 | 2 {
  const r = rand(seed, 100 + face * 997 + row * 61 + bay * 7);
  if (r < look.closed) return 1;
  return r > 0.88 ? 2 : 0;
}

/** Balconette (set A) on an apartment window, or none (2): a few per facade, by row. */
export function balconyState(seed: number, face: number, row: number, bay: number): 0 | 2 {
  return rand(seed, 300 + face * 131 + row * 17 + bay) < (row === 1 ? 0.7 : 0.25) ? 0 : 2;
}

/** A damaged building shows this bay broken (shell hole, blown window): about 40 % of bays. */
export function brokenBay(seed: number, face: number, row: number, bay: number): boolean {
  return rand(seed, 500 + face * 211 + row * 31 + bay * 5) < 0.4;
}

/**
 * Side-wall bay with a window (else blank), shared with the far shell's shader (same rule, see
 * materials.ts SIDE_WINDOW_GLSL): ((bay * 7 + row * 3 + k) mod 5) < 2 with k = seed mod 5.
 */
export function sideWindow(seed: number, row: number, bay: number): boolean {
  return (bay * 7 + row * 3 + (seed % 5)) % 5 < 2;
}

/** sRGB hex → linear multiplier against a neutral bake tone. */
export function tintOf(hex: string, base: readonly [number, number, number] | readonly number[]): [number, number, number] {
  const v = parseInt(hex.slice(1), 16);
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return [lin((v >> 16) & 255) / base[0], lin((v >> 8) & 255) / base[1], lin(v & 255) / base[2]];
}

/** Whether a building is among the `share` forced to ruins by the debug flag (manifest.ts). */
export function ruinPicked(seed: number, share: number): boolean {
  return rand(seed, 77) < share;
}
