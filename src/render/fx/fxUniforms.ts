import * as THREE from 'three';

/**
 * Uniforms shared by every effect material (one object per value, so updating it once a frame
 * reaches every shader): the effect clock, wind, the light in view space, pixel scale and the
 * scene depth used for soft particles.
 */
export interface FxUniforms {
  readonly uTime: THREE.IUniform<number>;
  readonly uWind: THREE.IUniform<THREE.Vector3>;
  /** Direction toward the sun and world up, in view space. */
  readonly uSunV: THREE.IUniform<THREE.Vector3>;
  readonly uUpV: THREE.IUniform<THREE.Vector3>;
  /** Sun radiance, sky and ground fill (linear, intensity folded in). */
  readonly uSunCol: THREE.IUniform<THREE.Color>;
  readonly uSkyCol: THREE.IUniform<THREE.Color>;
  readonly uGroundCol: THREE.IUniform<THREE.Color>;
  readonly uPxK: THREE.IUniform<number>;
  readonly uIsOrtho: THREE.IUniform<number>;
  readonly tDepth: THREE.IUniform<THREE.Texture | null>;
  readonly uNear: THREE.IUniform<number>;
  readonly uFar: THREE.IUniform<number>;
  readonly uOrtho: THREE.IUniform<number>;
  /** Drawing-buffer size of the target being drawn (full or half resolution). */
  readonly uRes: THREE.IUniform<THREE.Vector2>;
  /** Half-resolution smoke buffer (fire is dimmed where smoke is thick in front of it). */
  readonly tSmoke: THREE.IUniform<THREE.Texture | null>;
  readonly uFullRes: THREE.IUniform<THREE.Vector2>;
  /** Size gain of lasting smoke at the current zoom (1 at mid and close zoom). */
  readonly uFarBoost: THREE.IUniform<number>;
  /** 1: near-only smoke (negative growth exponent) skips the far boost; 0: everything is boosted (A/B). */
  readonly uNearOnly: THREE.IUniform<number>;
}

export function newFxUniforms(): FxUniforms {
  return {
    uTime: { value: 0 },
    uWind: { value: new THREE.Vector3() },
    uSunV: { value: new THREE.Vector3(0, 1, 0) },
    uUpV: { value: new THREE.Vector3(0, 1, 0) },
    uSunCol: { value: new THREE.Color(1, 1, 1) },
    uSkyCol: { value: new THREE.Color(0.5, 0.5, 0.5) },
    uGroundCol: { value: new THREE.Color(0.2, 0.18, 0.15) },
    uPxK: { value: 500 },
    uIsOrtho: { value: 0 },
    tDepth: { value: null },
    uNear: { value: 1 },
    uFar: { value: 2 },
    uOrtho: { value: 0 },
    uRes: { value: new THREE.Vector2(1, 1) },
    tSmoke: { value: null },
    uFullRes: { value: new THREE.Vector2(1, 1) },
    uFarBoost: { value: 1 },
    uNearOnly: { value: 1 },
  };
}
