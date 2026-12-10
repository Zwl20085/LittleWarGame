import type * as THREE from 'three';

/**
 * Adds the sun before the fill. three r169 orders lights for the shaders with shadow-casting ones first,
 * otherwise in scene order (WebGLLights, shadowCastingAndTexturingLightsFirst), and some shaders take
 * the sun as directionalLights[0] and the fill as [1]: src/render/water/waterShader.ts (sun = [0],
 * fill = [1]) and src/render/ground/groundSnowShader.ts (winter snow, directionalLights[0].direction).
 * With shadows off (fixed Low, or a lab) the fill was added first and those shaders lit by the fill.
 */
export function addSunThenFill(scene: THREE.Object3D, sun: THREE.DirectionalLight, fill: THREE.DirectionalLight): void {
  scene.add(sun, sun.target);
  scene.add(fill);
}
