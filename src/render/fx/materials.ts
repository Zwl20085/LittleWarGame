import * as THREE from 'three';
import type { FxUniforms } from './fxUniforms';
import { SMOKE_FILL } from './layout';
import { ATLAS } from './proceduralAtlas';
import { FIRE_FRAG, FIRE_VERT, SMOKE_FRAG, SMOKE_VERT } from './shaders/sprite';
import { STREAK_FRAG, STREAK_VERT } from './shaders/streak';

/** Material tuning (named so the look can be adjusted in one place). */
export const FX_LOOK = {
  /** Smallest on-screen size (px) of a sprite / streak width before it fades instead of shrinking. */
  smokeMinPx: 2.5,
  fireMinPx: 1.5,
  streakMinPx: 1.1,
  smokeFill: SMOKE_FILL,
  /** Soft-particle fade distance as a fraction of the sprite size (smoke, fire) and in metres (streaks). */
  smokeSoftK: 0.45,
  /** Longest soft-fade distance (m): big puffs on the ground would otherwise fade out whole. */
  smokeSoftMax: 2.5,
  fireSoftK: 0.3,
  streakSoftM: 0.25,
  /** Motion stretch of sprites (per m/s of screen speed per m of size) and its cap. */
  smokeStretch: 0.073,
  fireStretch: 0.07,
  /** Smoke fingers may stretch to 3.4x while fast; fire tongues to 2.5x. */
  smokeStretchMax: 2.4,
  fireStretchMax: 2.5,
  /**
   * Overview readability of lasting smoke: sprites living longer than `longLife` s grow by up to
   * `farBoost` as the zoom falls from `boostFromPpm` to `boostFullPpm` (no change at mid and close
   * zoom) and keep at least `longMinPx` on screen, opacity kept.
   */
  longLife: 6,
  farBoost: 2.2,
  boostFromPpm: 2.2,
  boostFullPpm: 0.6,
  longMinPx: 6,
  /** Quads are pulled toward the camera by this fraction of their size. */
  smokeTowardCam: 0.35,
  fireTowardCam: 0.25,
  /** How much thick smoke on a pixel dims the fire drawn over it. */
  smokeDimsFire: 0.25,
  /** Orange of the fire light inside a fresh plume (linear, per unit of `heat`). */
  heatColor: new THREE.Color(1.0, 0.42, 0.12),
} as const;

/** Premultiplied blending: rgb = src + dst (1 - a), alpha likewise. `add` lives in the shader. */
function premultiplied(m: THREE.ShaderMaterial): THREE.ShaderMaterial {
  m.transparent = true;
  m.depthWrite = false;
  // Billboards: never culled by winding.
  m.side = THREE.DoubleSide;
  m.blending = THREE.CustomBlending;
  m.blendEquation = THREE.AddEquation;
  m.blendSrc = THREE.OneFactor;
  m.blendDst = THREE.OneMinusSrcAlphaFactor;
  m.blendSrcAlpha = THREE.OneFactor;
  m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  return m;
}

/** Uniforms a material needs for soft particles in its own target resolution. */
export interface TargetUniforms {
  readonly uRes: THREE.IUniform<THREE.Vector2>;
}

const depthUniforms = (u: FxUniforms, t: TargetUniforms): Record<string, THREE.IUniform> => ({
  tDepth: u.tDepth, uNear: u.uNear, uFar: u.uFar, uOrtho: u.uOrtho, uRes: t.uRes,
});

export function smokeMaterial(u: FxUniforms, t: TargetUniforms, soft: boolean, tP: THREE.IUniform<THREE.Texture>, tN: THREE.IUniform<THREE.Texture>): THREE.ShaderMaterial {
  return premultiplied(new THREE.ShaderMaterial({
    vertexShader: SMOKE_VERT,
    fragmentShader: SMOKE_FRAG,
    defines: soft ? { SOFT: '' } : {},
    uniforms: {
      uTime: u.uTime, uWind: u.uWind, uPxK: u.uPxK, uIsOrtho: u.uIsOrtho,
      uFlip: { value: new THREE.Vector3(ATLAS.smoke.grid, ATLAS.smoke.frames, ATLAS.smoke.rows) },
      uMinPx: { value: FX_LOOK.smokeMinPx }, uTowardCam: { value: FX_LOOK.smokeTowardCam }, uFill: { value: FX_LOOK.smokeFill },
      uStretch: { value: FX_LOOK.smokeStretch }, uStretchMax: { value: FX_LOOK.smokeStretchMax },
      uFarBoost: u.uFarBoost, uLongLife: { value: FX_LOOK.longLife }, uLongMinPx: { value: FX_LOOK.longMinPx }, uNearOnly: u.uNearOnly, uFullRes: u.uFullRes,
      tP, tN, uSunV: u.uSunV, uUpV: u.uUpV, uSunCol: u.uSunCol, uSkyCol: u.uSkyCol, uGroundCol: u.uGroundCol,
      uSoftK: { value: FX_LOOK.smokeSoftK }, uSoftMax: { value: FX_LOOK.smokeSoftMax }, uHeatCol: { value: FX_LOOK.heatColor },
      ...depthUniforms(u, t),
    },
  }));
}

export function fireMaterial(u: FxUniforms, t: TargetUniforms, soft: boolean, tFire: THREE.IUniform<THREE.Texture>): THREE.ShaderMaterial {
  return premultiplied(new THREE.ShaderMaterial({
    vertexShader: FIRE_VERT,
    fragmentShader: FIRE_FRAG,
    defines: soft ? { SOFT: '' } : {},
    uniforms: {
      uTime: u.uTime, uWind: u.uWind, uPxK: u.uPxK, uIsOrtho: u.uIsOrtho,
      uFlip: { value: new THREE.Vector3(ATLAS.fire.grid, ATLAS.fire.frames, ATLAS.fire.rows) },
      uMinPx: { value: FX_LOOK.fireMinPx }, uTowardCam: { value: FX_LOOK.fireTowardCam }, uFill: { value: 1 }, uUpV: u.uUpV,
      uStretch: { value: FX_LOOK.fireStretch }, uStretchMax: { value: FX_LOOK.fireStretchMax },
      // Fire is short-lived: never boosted.
      uFarBoost: { value: 1 }, uLongLife: { value: 1e6 }, uLongMinPx: { value: 0 }, uNearOnly: u.uNearOnly,
      tFire, uSoftK: { value: FX_LOOK.fireSoftK }, uSmokeDim: { value: FX_LOOK.smokeDimsFire },
      tSmoke: u.tSmoke, uFullRes: u.uFullRes,
      ...depthUniforms(u, t),
    },
  }));
}

export function streakMaterial(u: FxUniforms, t: TargetUniforms, soft: boolean, sunUp: THREE.IUniform<number>): THREE.ShaderMaterial {
  return premultiplied(new THREE.ShaderMaterial({
    vertexShader: STREAK_VERT,
    fragmentShader: STREAK_FRAG,
    defines: soft ? { SOFT: '' } : {},
    uniforms: {
      uTime: u.uTime, uWind: u.uWind, uPxK: u.uPxK, uIsOrtho: u.uIsOrtho, uMinPx: { value: FX_LOOK.streakMinPx },
      uSunCol: u.uSunCol, uSkyCol: u.uSkyCol, uSunUp: sunUp, uSoftM: { value: FX_LOOK.streakSoftM }, uHeatCol: { value: FX_LOOK.heatColor },
      ...depthUniforms(u, t),
    },
  }));
}
