import * as THREE from 'three';
import type { FxUniforms } from './fxUniforms';
import { UPSAMPLE_FRAG, UPSAMPLE_VERT } from './shaders/upsample';

/** The post pipeline's scene-depth uniforms (postPipeline.ts `depthUniforms`). */
export interface SceneDepth {
  readonly tDepth: THREE.IUniform<THREE.Texture | null>;
  readonly uNear: THREE.IUniform<number>;
  readonly uFar: THREE.IUniform<number>;
  readonly uOrtho: THREE.IUniform<number>;
}

/**
 * Hook of the post pipeline (postPipeline.ts): called after the scene pass, with its depth
 * resolved. Returns a premultiplied linear-HDR texture to composite over the scene (bloom sees
 * it too), or null when there is nothing to draw.
 */
export interface FxPass {
  render(renderer: THREE.WebGLRenderer, camera: THREE.Camera, depth: SceneDepth, width: number, height: number): THREE.Texture | null;
}

/** Relative depth difference at which a half-res smoke texel stops counting for a full-res pixel. */
const UPSAMPLE_DEPTH_REL = 0.03;

/**
 * Translucent effects, drawn after the scene: smoke, dust and trails into a half-resolution
 * buffer (fill rate: big soft sprites over a front line), soft against the scene depth; then
 * the depth-aware upsample into a full-resolution effects target, then fire, sparks and streaks
 * at full resolution on top (crisp), also soft against the scene. No hardware depth buffer: the
 * shaders test against the scene depth themselves.
 */
export class TranslucentPass implements FxPass {
  readonly halfScene = new THREE.Scene();
  readonly fullScene = new THREE.Scene();
  private half: THREE.WebGLRenderTarget | null = null;
  private full: THREE.WebGLRenderTarget | null = null;
  private readonly quad: THREE.Mesh;
  private readonly quadScene = new THREE.Scene();
  private readonly quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly upMat: THREE.ShaderMaterial;
  private readonly clearColor = new THREE.Color();
  /** Half-res target size (smoke materials' uRes) and full-res size (fire / streak uRes). */
  readonly halfRes = { value: new THREE.Vector2(1, 1) };
  readonly fullRes = { value: new THREE.Vector2(1, 1) };
  /** Set by the owner each frame: is anything translucent alive? */
  active = false;

  constructor(private readonly u: FxUniforms) {
    this.upMat = new THREE.ShaderMaterial({
      vertexShader: UPSAMPLE_VERT,
      fragmentShader: UPSAMPLE_FRAG,
      uniforms: {
        tSmoke: { value: null }, tDepth: u.tDepth, uNear: u.uNear, uFar: u.uFar, uOrtho: u.uOrtho,
        uHalfRes: this.halfRes, uDepthRel: { value: UPSAMPLE_DEPTH_REL },
      },
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
      toneMapped: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.upMat);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
    for (const s of [this.halfScene, this.fullScene]) {
      s.matrixAutoUpdate = false;
      s.matrixWorldAutoUpdate = true;
    }
  }

  private ensure(w: number, h: number): void {
    if (this.full && this.full.width === w && this.full.height === h) return;
    this.half?.dispose();
    this.full?.dispose();
    const opts = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter } as const;
    const hw = Math.max(1, Math.ceil(w / 2));
    const hh = Math.max(1, Math.ceil(h / 2));
    this.half = new THREE.WebGLRenderTarget(hw, hh, opts);
    this.full = new THREE.WebGLRenderTarget(w, h, opts);
    this.halfRes.value.set(hw, hh);
    this.fullRes.value.set(w, h);
    this.u.uFullRes.value.set(w, h);
    this.upMat.uniforms.tSmoke.value = this.half.texture;
    this.u.tSmoke.value = this.half.texture;
  }

  render(renderer: THREE.WebGLRenderer, camera: THREE.Camera, depth: SceneDepth, width: number, height: number): THREE.Texture | null {
    if (!this.active) return null;
    this.ensure(width, height);
    const u = this.u;
    u.tDepth.value = depth.tDepth.value;
    u.uNear.value = depth.uNear.value;
    u.uFar.value = depth.uFar.value;
    u.uOrtho.value = depth.uOrtho.value;
    renderer.getClearColor(this.clearColor);
    const alpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(this.half);
    renderer.clear(true, false, false);
    renderer.render(this.halfScene, camera);
    renderer.setRenderTarget(this.full);
    // The upsample writes every pixel (no clear needed).
    renderer.render(this.quadScene, this.quadCam);
    renderer.render(this.fullScene, camera);
    renderer.setClearColor(this.clearColor, alpha);
    return this.full!.texture;
  }

  dispose(): void {
    this.half?.dispose();
    this.full?.dispose();
    this.upMat.dispose();
    this.quad.geometry.dispose();
  }
}
