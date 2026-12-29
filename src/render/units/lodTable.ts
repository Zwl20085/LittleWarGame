/**
 * 5.1 unit LOD table: where the detailed models hand over, how large soldiers are drawn at the
 * mid zoom, and where the strategic counters fade in. Every number the owner may want to tune is
 * here (see .probe/5.1/unitlod/TABLE.md for the before / after table and the reasoning).
 *
 * All ppm values are CSS pixels per metre (CameraRig.pixelsPerMetre: viewport height / visible
 * ground height at the target). Unit levels use the per-instance ppm (lod.ts ppmAt), counters and
 * the boost ramp the same scale.
 */

/**
 * The zoom the owner plays at: a front sector 600-900 m wide filling a 2560x1440 screen. The
 * visible ground width at the target is 2 * (160 / zoom) * aspect, so ppm = 2560 / width:
 * 900 m -> 2.84, 750 m -> 3.41, 600 m -> 4.27 (rig zoom 0.63 .. 0.95). In perspective the top of
 * such a screen is about 0.6x and the bottom about 1.4x the centre ppm.
 */
export const MID_ZOOM = { ppm: 3.4, ppmLo: 2.84, ppmHi: 4.27, widthM: [600, 900], viewport: [2560, 1440] } as const;

/**
 * The fallen lie still and there are thousands of them: after a quarter of an hour they were over half of all triangles at the
 * mid zoom. Level 1 close in only, the far figure from the mid zoom out (a body there is under 35 px long).
 */
export const CORPSE_LOD_PPM: readonly number[] = [1000, 8, 4.6];

/**
 * Per-asset instance ppm thresholds (level 0 above [0], level 1 above [1], level 2 below), used
 * in place of the asset's shipped `lodPpm`. Shipped (5.0): soldiers [9, 3], tanks [5-5.5, 1.5-1.8],
 * trucks [5, 1.6], AT gun and howitzer [7, 2.2], MG and mortar [10, 3.5], staff post [14, 4.5].
 * 5.1: level 1 (same silhouette and animation, a third of the triangles) holds the mid screen;
 * crew-served guns, cheap at any level, show level 0 through the mid zoom. Soldiers leave level 1
 * at 2.2 px/m (figures under ~11 px tall): at 1.5 the zoom band between mid and far drew
 * 2.6-3.0 M soldier triangles for no visible gain (paused census, .probe/5.1/unitlod). At the mid
 * zoom level 0 soldiers were indistinguishable from level 1 (still P5) for 2.4x the triangles.
 * Level 3 is the far figure (from 1.9 px/m out: a man under 10 px tall).
 */
export const UNIT_LOD_PPM: Readonly<Record<string, readonly number[]>> = {
  rifleman: [7, 2.2, 1.9],
  medium_tank: [5, 1.2],
  light_tank: [5, 1.2],
  heavy_tank: [4.5, 1.2],
  supply_truck: [5, 1.2],
  troop_truck: [5, 1.2],
  tactical_launcher: [4, 1.2],
  missile_launcher: [4, 1.2],
  missile_launcher_empty: [4, 1.2],
  at_gun: [2.6, 1.2],
  aa_gun: [2.6, 1.2],
  howitzer: [2.6, 1.2],
  salvo_launcher: [2.6, 1.2],
  mg: [2.6, 1.2],
  mortar: [2.6, 1.2],
  staff_post: [4, 1.3],
};

/** The thresholds for asset `id`: the table's when it fits the shipped level count, else the shipped ones. */
export function lodPpmFor(id: string, shipped: readonly number[]): readonly number[] {
  const t = UNIT_LOD_PPM[id];
  return t && t.length === shipped.length ? t : shipped;
}

/** A copy of a loaded asset with its thresholds from the table (the loaded object is not changed). */
export function withLodPpm<T extends { readonly asset: { readonly id: string; readonly lodPpm: readonly number[] } }>(loaded: T): T {
  const lodPpm = lodPpmFor(loaded.asset.id, loaded.asset.lodPpm);
  if (lodPpm === loaded.asset.lodPpm) return loaded;
  return { ...loaded, asset: { ...loaded.asset, lodPpm } };
}

export interface BoostRamp {
  /** Size factor on top of SOLDIER_SCALE at and below `fullBelowPpm` (1 = off). */
  readonly factor: number;
  readonly fullBelowPpm: number;
  /** Back to true (SOLDIER_SCALE) size at and above this ppm. */
  readonly noneAbovePpm: number;
}

/** The boost factors offered to the owner (stills at each; he chose 1.6). */
export const BOOST_CHOICES: readonly number[] = [1, 1.3, 1.6];

/**
 * Tabletop-style size boost of soldier figures (squads, gun crews, riders, the fallen) at the mid
 * zoom, per instance from its own ppm (vatMaterial.ts runs the same formula in the shader). Close
 * in, figures are back to their modelled size. Soldiers are already drawn 2.9x (SOLDIER_SCALE).
 * 6.0: the ramp ends at 14 px/m instead of 9, so men are still about 1.2x at 9 px/m (a village
 * fight filling the screen) and do not shrink to specks the moment the camera comes in.
 */
export const SOLDIER_BOOST: BoostRamp = { factor: 1.6, fullBelowPpm: 4.5, noneAbovePpm: 14 };

/**
 * The smaller boost of tanks, trucks and crew-served guns on the same ramp, so 1.6x men do not
 * look giant beside them (wrecks take the factor of the moment the vehicle died). Gun crews stand
 * out by the gun's factor and Tank Desant riders sit on the boosted deck.
 */
export const HARDWARE_BOOST: BoostRamp = { factor: 1.25, fullBelowPpm: 4.5, noneAbovePpm: 14 };

/**
 * Tank Desant riders' drawn scale at the mid zoom (SOLDIER_SCALE times this): the shader boosts
 * every soldier figure by the soldier factor, but riders kneel on a deck that grew only by the
 * hardware factor; at the soldier factor five men overflowed the deck as a tall cluster (5.1
 * renderfix stills). Riders take the hull's factor: drawn at SOLDIER_SCALE x hw / soldier, so the
 * shader's boost brings them to the hull's size and they sit on it in proportion. 1 close in.
 */
export function riderScale(hwBoost: number, soldierBoost: number): number {
  return soldierBoost > 0 ? hwBoost / soldierBoost : 1;
}

/** A boost factor from the page's query (`?key=1.4`), within 1..2, else `fallback`. */
export function boostFromSearch(search: string, key: string, fallback: number): number {
  const v = Number(new RegExp(`[?&]${key}=([\\d.]+)`).exec(search)?.[1]);
  return v >= 1 && v <= 2 ? v : fallback;
}

/**
 * Where on the boost ramp `ppm` lies: 0 at fullBelowPpm and below, 1 at noneAbovePpm and above
 * (every boost ramp shares these edges). Unit stamps carry it, so a zoom that changes a size redraws.
 */
export function rampPhase(ppm: number, b: BoostRamp = SOLDIER_BOOST): number {
  return Math.min(1, Math.max(0, Math.log(Math.max(1e-6, ppm) / b.fullBelowPpm) / Math.log(b.noneAbovePpm / b.fullBelowPpm)));
}

/**
 * Mid-zoom read of tanks, trucks and guns against dark roads and ground: an ambient lift (share of
 * the albedo added as emission) and a view rim (fresnel-like edge light), full at the mid zoom and
 * gone close in (1 - rampPhase of the centre ppm). Live hardware only, not wrecks.
 */
export const MID_LIFT = { ambient: 0.14, rim: 0.12 } as const;

/** [ambient, rim] lift at centre ppm `ppm`. */
export function midLiftAt(ppm: number, out: { x: number; y: number }): void {
  const k = 1 - rampPhase(ppm);
  out.x = MID_LIFT.ambient * k;
  out.y = MID_LIFT.rim * k;
}

/**
 * 6.0: the same for soldier figures (vatMaterial.ts SOLDIER_LIFT_U), a little stronger since a man
 * is a few pixels of cloth, and `closeShare` of it stays on close in, where the rim shapes the figure.
 */
export const SOLDIER_LIFT = { ambient: 0.16, rim: 0.2, closeShare: 0.4 } as const;

/** [ambient, rim] lift of soldiers at centre ppm `ppm`. */
export function soldierLiftAt(ppm: number, out: { x: number; y: number }): void {
  const k = SOLDIER_LIFT.closeShare + (1 - SOLDIER_LIFT.closeShare) * (1 - rampPhase(ppm));
  out.x = SOLDIER_LIFT.ambient * k;
  out.y = SOLDIER_LIFT.rim * k;
}

/**
 * Soldier shadow casting by centre ppm (moved here from renderer.ts, 5.1), with hysteresis so a
 * zoom resting at the edge does not flicker: on above `onPpm`, off again below `offPpm` (the same
 * ratio for the pre-post-pipeline edges). A shadow map cannot fade cheaply: this stays a switch.
 */
export const SOLDIER_SHADOW = { onPpm: 3, offPpm: 2.7, noPostOnPpm: 3.5, noPostCrowdOnPpm: 4.2 } as const;

/** Soldier shadows next frame given this frame's state. */
export function soldierShadowsNext(was: boolean, ppm: number, post: boolean, crowd: boolean): boolean {
  const on = post ? SOLDIER_SHADOW.onPpm : crowd ? SOLDIER_SHADOW.noPostCrowdOnPpm : SOLDIER_SHADOW.noPostOnPpm;
  return ppm > (was ? on * (SOLDIER_SHADOW.offPpm / SOLDIER_SHADOW.onPpm) : on);
}

/** Smoothstep in log-ppm from the full factor (at fullBelowPpm) to 1 (at noneAbovePpm). CPU reference of the shader. */
export function boostAt(ppm: number, b: BoostRamp = SOLDIER_BOOST, factor = b.factor): number {
  if (factor === 1) return 1;
  const lo = Math.log(b.fullBelowPpm);
  const hi = Math.log(b.noneAbovePpm);
  const t = Math.min(1, Math.max(0, (Math.log(Math.max(1e-6, ppm)) - lo) / (hi - lo)));
  return 1 + (factor - 1) * (1 - t * t * (3 - 2 * t));
}

/**
 * Strategic counters. Below `fullBelowPpm` they are fully drawn (soldiers vanish at 1.35 ppm in a
 * crowd, renderer.ts); they fade out by `noneAbovePpm`, so at the mid zoom the models are not
 * covered. 1.6 -> 2.6 (5.1 Lead): with 1.35 -> 2.2 the band 1.9-2.4 had neither readable counters
 * nor readable figures (still P6). With the mid setting on, small counters (`midSize` of the normal size, `midAlpha`)
 * stay above the units up to `midOnMaxPpm`. Far band (aggregated) below `farPpm`, as in 5.0.
 */
export const COUNTER_FADE = { farPpm: 0.9, fullBelowPpm: 1.6, noneAbovePpm: 2.6, midOnMaxPpm: 6, midAlpha: 0.85, midSize: 0.72 } as const;

export type CounterBand = 'far' | 'medium' | 'close';

/** Which counter band a zoom draws (close: only commanders and the selected / hovered). */
export function counterBand(ppm: number, midOn: boolean): CounterBand {
  if (ppm < COUNTER_FADE.farPpm) return 'far';
  return ppm < (midOn ? COUNTER_FADE.midOnMaxPpm : COUNTER_FADE.noneAbovePpm) ? 'medium' : 'close';
}

/** Opacity of the individual (medium-band) counters at a zoom. */
export function counterAlpha(ppm: number, midOn: boolean): number {
  if (ppm <= COUNTER_FADE.fullBelowPpm) return 1;
  if (midOn) return ppm < COUNTER_FADE.midOnMaxPpm ? COUNTER_FADE.midAlpha : 0;
  if (ppm >= COUNTER_FADE.noneAbovePpm) return 0;
  const t = Math.log(ppm / COUNTER_FADE.fullBelowPpm) / Math.log(COUNTER_FADE.noneAbovePpm / COUNTER_FADE.fullBelowPpm);
  return 1 - t;
}

/** Size factor of the individual counters at a zoom (small above the fade's full edge with the mid setting). */
export function counterSize(ppm: number, midOn: boolean): number {
  return midOn && ppm > COUNTER_FADE.fullBelowPpm ? COUNTER_FADE.midSize : 1;
}
