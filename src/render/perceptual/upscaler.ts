import * as THREE from 'three';
import { QUAD_VERT } from '../post/postShaders';
import { UPSCALE_FRAG } from './upscaleShader';

/**
 * Render-scale prototype (renderScale.ts): owns the internal-resolution display target the post
 * composite writes into when the render scale is below 1, and the upscale material that brings
 * it to the canvas (upscaleShader.ts). Unused, and never allocated, at scale 1.
 */
export class Upscaler {
  private target: THREE.WebGLRenderTarget | null = null;
  readonly material: THREE.ShaderMaterial;

  constructor(sharpen: number) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: UPSCALE_FRAG,
      toneMapped: false,
      // Writes the scene depth for the ink pass (as the composite does at scale 1).
      depthTest: true,
      depthWrite: true,
      depthFunc: THREE.AlwaysDepth,
      uniforms: {
        tSrc: { value: null }, tDepth: { value: null }, uSrcSize: { value: new THREE.Vector2(1, 1) }, uSharpen: { value: sharpen },
      },
    });
  }

  /** Display-referred (8-bit, already tone-mapped and encoded) target at the internal size. */
  targetFor(w: number, h: number): THREE.WebGLRenderTarget {
    if (this.target && this.target.width === w && this.target.height === h) return this.target;
    this.target?.dispose();
    this.target = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.UnsignedByteType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
    });
    return this.target;
  }

  /** Point the material at this frame's source picture and scene depth. */
  bind(depth: THREE.Texture | null): THREE.ShaderMaterial {
    const t = this.target;
    const u = this.material.uniforms;
    u.tSrc.value = t?.texture ?? null;
    u.tDepth.value = depth;
    (u.uSrcSize.value as THREE.Vector2).set(t?.width ?? 1, t?.height ?? 1);
    return this.material;
  }

  set sharpen(v: number) {
    this.material.uniforms.uSharpen.value = v;
  }

  dispose(): void {
    this.target?.dispose();
    this.target = null;
    this.material.dispose();
  }
}
