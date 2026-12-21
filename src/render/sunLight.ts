import * as THREE from 'three';
import { LIGHT } from './atmosphere';
import { PHASE1_LIGHT, POST_TIERS } from './post/postSettings';

/**
 * 5.1 start-screen golden hour: the day phase the menu diorama holds (`DayCycle.hold`). Late in
 * the day the presets' sun is low (about 19-24 degrees) and warm, so shadows run long across the
 * fields; the match itself never uses it.
 */
export const GOLDEN_HOUR_PHASE = 0.97;

/** Shadow camera half-extent and depth range at start (shadowFit.ts refits it every frame). */
const SHADOW_BOX = { half: 260, near: 10, far: 1500 } as const;

/**
 * The shadow-casting sun (moved from renderer.ts). `post`: the Phase 1 frame pipeline is on (its
 * tier-0 shadow map size and PCF radius); otherwise the 4.x 2048 map.
 */
export function createSun(post: boolean): THREE.DirectionalLight {
  const sun = new THREE.DirectionalLight(LIGHT.sunColor, LIGHT.sunIntensity);
  sun.castShadow = true;
  const shadowSize = post ? POST_TIERS[0].shadowMap : 2048;
  sun.shadow.mapSize.set(shadowSize, shadowSize);
  if (post) sun.shadow.radius = PHASE1_LIGHT.pcfRadius;
  // Bias follows the shadow texel size every frame (see GameRenderer.frame): a fixed 0.6 m normal bias
  // detached every shadow from its caster at close zoom (texels ~5 cm), so units floated.
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = 0.6;
  const sc = sun.shadow.camera;
  sc.left = -SHADOW_BOX.half;
  sc.right = SHADOW_BOX.half;
  sc.top = SHADOW_BOX.half;
  sc.bottom = -SHADOW_BOX.half;
  sc.near = SHADOW_BOX.near;
  sc.far = SHADOW_BOX.far;
  return sun;
}
