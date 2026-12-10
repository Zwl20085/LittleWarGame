import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { addSunThenFill } from '../src/render/perceptual/lightOrder';

/** three r169 WebGLLights: lights.sort( shadowCastingAndTexturingLightsFirst ) on the scene-order list. */
const threeOrder = (lights: THREE.Light[]) => [...lights].sort((a, b) => (b.castShadow ? 2 : 0) - (a.castShadow ? 2 : 0) + ((b as THREE.SpotLight).map ? 1 : 0) - ((a as THREE.SpotLight).map ? 1 : 0));

describe('directional light order seen by shaders (sun must be directionalLights[0])', () => {
  for (const cast of [true, false]) {
    it(`sun first with sun.castShadow = ${cast}`, () => {
      const scene = new THREE.Scene();
      scene.add(new THREE.HemisphereLight());
      const sun = new THREE.DirectionalLight(); sun.castShadow = cast; sun.name = 'sun';
      const fill = new THREE.DirectionalLight(); fill.name = 'fill';
      addSunThenFill(scene, sun, fill);
      const dirs: THREE.Light[] = [];
      scene.traverseVisible((o) => { if ((o as THREE.DirectionalLight).isDirectionalLight) dirs.push(o as THREE.Light); });
      expect(threeOrder(dirs).map((l) => l.name)).toEqual(['sun', 'fill']);
    });
  }
});
