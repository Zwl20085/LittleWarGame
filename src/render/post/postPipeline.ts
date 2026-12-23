import * as THREE from 'three';
import { AO, aoStrength, BLOOM, DOF, dofStrength, POST_TIERS, type Grade, type PostTier } from './postSettings';
import type { PostView } from './postView';
import type { FxPass, SceneDepth } from '../fx/translucentPass';
import {
  AO_BLUR_FRAG, AO_FRAG, BLOOM_DOWN_FRAG, BLOOM_PREFILTER_FRAG, BLOOM_UP_FRAG, COMPOSITE_FRAG, DOF_GATHER_FRAG, DOF_PREFILTER_FRAG, QUAD_VERT,
} from './postShaders';
import { renderScaleFromSearch, scaledSize, sharpenFromSearch, RS_DEFAULT_SHARPEN } from '../perceptual/renderScale';
import { Upscaler } from '../perceptual/upscaler';

type Uniforms = Record<string, THREE.IUniform>;

/**
 * Packed HDR colour (11/11/10-bit floats, 4 bytes a pixel) for the multisampled scene target when
 * the GPU can render and multisample it: half the bandwidth of RGBA16F, which at the overview's
 * overdraw cost about 1.3 ms of GPU time at 4x MSAA. Alpha is not needed (nothing reads it).
 */
function packedHdrSupported(renderer: THREE.WebGLRenderer, samples: number): boolean {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  if (!renderer.extensions.has('EXT_color_buffer_float')) return false;
  if (samples <= 0) return true;
  const counts = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.R11F_G11F_B10F, gl.SAMPLES) as Int32Array | null;
  return !!counts && Array.from(counts).some((n) => n >= samples);
}

const halfTarget = (w: number, h: number): THREE.WebGLRenderTarget =>
  new THREE.WebGLRenderTarget(Math.max(1, w), Math.max(1, h), { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });

/**
 * The Phase 1 frame: scene → multisampled half-float target with a depth texture → AO, bloom and
 * depth of field at half resolution and below → one composite (grade, ACES, sRGB, vignette) onto
 * the canvas, which also restores the scene depth → map ink drawn on top, tone-mapped by three.js
 * exactly as before and never blurred or bloomed. Every pass is skipped when its strength is 0.
 */
export class PostPipeline {
  private tier: PostTier = POST_TIERS[0];
  private scene: THREE.WebGLRenderTarget | null = null;
  private aoA: THREE.WebGLRenderTarget | null = null;
  private aoB: THREE.WebGLRenderTarget | null = null;
  private dofPre: THREE.WebGLRenderTarget | null = null;
  private dofBlur: THREE.WebGLRenderTarget | null = null;
  private down: THREE.WebGLRenderTarget[] = [];
  private up: THREE.WebGLRenderTarget[] = [];
  private readonly size = new THREE.Vector2();
  private readonly quad: THREE.Mesh;
  private readonly quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly depthU: Uniforms = {
    tDepth: { value: null }, uNear: { value: 1 }, uFar: { value: 2 }, uOrtho: { value: 0 }, uProj: { value: new THREE.Vector2(1, 1) },
  };
  private readonly cocU: Uniforms = {
    uFocus: { value: 1 }, uDepthOffset: { value: 0 }, uFocusBand: { value: DOF.minFocusBand }, uCocScale: { value: DOF.cocScale }, uMaxCoc: { value: DOF.maxCocPx }, uDofK: { value: 0 },
  };
  private readonly aoMat: THREE.ShaderMaterial;
  private readonly aoBlurMat: THREE.ShaderMaterial;
  private readonly prefilterMat: THREE.ShaderMaterial;
  private readonly downMat: THREE.ShaderMaterial;
  private readonly upMat: THREE.ShaderMaterial;
  private readonly dofPreMat: THREE.ShaderMaterial;
  private readonly dofGatherMat: THREE.ShaderMaterial;
  private readonly compMat: THREE.ShaderMaterial;
  /**
   * Translucent effects (fx/translucentPass.ts): drawn after the scene pass against its depth,
   * composited over the scene before bloom (so fire glows) and tone mapping.
   */
  fxPass: FxPass | null = null;
  private readonly fxU: Uniforms = { tFx: { value: null }, uFxK: { value: 0 } };
  /**
   * Perceptual prototype (perceptual/renderScale.ts): internal render scale of the scene and the
   * scene-resolution passes. 1 (default) = the unchanged path, no extra target or pass.
   */
  renderScale = 1;
  private readonly upscaler = new Upscaler(RS_DEFAULT_SHARPEN);

  constructor() {
    const pass = (frag: string, uniforms: Uniforms): THREE.ShaderMaterial => new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false, toneMapped: false,
    });
    this.aoMat = pass(AO_FRAG, {
      ...this.depthU, uTexel: { value: new THREE.Vector2() }, uRes: { value: new THREE.Vector2() }, uRadius: { value: AO.radiusM },
      uRadiusPxK: { value: 1 }, uMaxPx: { value: AO.maxRadiusPx }, uIntensity: { value: AO.intensity }, uBias: { value: AO.bias },
      uTaps: { value: 12 }, uContact: { value: new THREE.Vector2(AO.contactM, AO.contactIntensity) },
    });
    this.aoBlurMat = pass(AO_BLUR_FRAG, { tSrc: { value: null }, uStep: { value: new THREE.Vector2() }, uDepthK: { value: AO.blurDepthK } });
    this.prefilterMat = pass(BLOOM_PREFILTER_FRAG, { ...this.fxU, tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: BLOOM.threshold }, uKnee: { value: BLOOM.knee } });
    this.downMat = pass(BLOOM_DOWN_FRAG, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } });
    this.upMat = pass(BLOOM_UP_FRAG, { tLow: { value: null }, tHigh: { value: null }, uTexel: { value: new THREE.Vector2() } });
    this.dofPreMat = pass(DOF_PREFILTER_FRAG, { ...this.depthU, ...this.cocU, tSrc: { value: null } });
    this.dofGatherMat = pass(DOF_GATHER_FRAG, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uMaxCoc: this.cocU.uMaxCoc });
    this.compMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT, fragmentShader: COMPOSITE_FRAG, toneMapped: false,
      // Writes the scene depth for the ink pass: the depth test must be on for depth writes.
      depthTest: true, depthWrite: true, depthFunc: THREE.AlwaysDepth,
      uniforms: {
        ...this.depthU, ...this.cocU, ...this.fxU, tScene: { value: null }, tAO: { value: null }, tBloom: { value: null }, tDof: { value: null },
        uAOK: { value: 0 }, uBloomK: { value: 0 }, uExposure: { value: 1 }, uWB: { value: new THREE.Vector3(1, 1, 1) }, uSat: { value: 1 },
        uLift: { value: new THREE.Vector3() }, uGamma: { value: new THREE.Vector3(1, 1, 1) }, uGain: { value: new THREE.Vector3(1, 1, 1) },
        uVignette: { value: 0 }, uAspect: { value: 1 },
      },
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.compMat);
    this.quad.frustumCulled = false;
  }

  /** `?rs=<0.5..1>` and `?rssharp=<0..1>` (perceptual/renderScale.ts); call before `prewarm`. */
  configureFromSearch(search: string): void {
    this.renderScale = renderScaleFromSearch(search);
    this.upscaler.sharpen = sharpenFromSearch(search);
  }

  /** Upscale sharpen strength (0-1) of the render-scale prototype. */
  set sharpen(v: number) {
    this.upscaler.sharpen = v;
  }

  /** Scene depth texture of the current frame (valid after the scene pass; null before the first frame). */
  get sceneDepth(): THREE.DepthTexture | null {
    return this.scene?.depthTexture ?? null;
  }

  /** Shared depth-decoding uniforms (`tDepth`, `uNear`, `uFar`, `uOrtho`, `uProj`), updated every frame. */
  get depthUniforms(): SceneDepth {
    return this.depthU as unknown as SceneDepth;
  }

  private get materials(): THREE.ShaderMaterial[] {
    return [this.aoMat, this.aoBlurMat, this.prefilterMat, this.downMat, this.upMat, this.dofPreMat, this.dofGatherMat, this.compMat];
  }

  /** Compile every pass up front (no link stall the first time a band switches a pass on). */
  prewarm(renderer: THREE.WebGLRenderer): void {
    for (const m of this.materials) {
      this.quad.material = m;
      renderer.compile(this.quad, this.quadCam);
    }
    if (this.renderScale < 1) {
      this.quad.material = this.upscaler.material;
      renderer.compile(this.quad, this.quadCam);
    }
  }

  /** Feature set of the current quality tier (targets are rebuilt when MSAA changes). */
  setTier(tier: PostTier): void {
    if (tier.samples !== this.tier.samples) this.disposeTargets();
    this.tier = tier;
  }

  setGrade(g: Grade): void {
    const u = this.compMat.uniforms;
    u.uExposure.value = g.exposure;
    (u.uWB.value as THREE.Vector3).fromArray(g.whiteBalance);
    u.uSat.value = g.saturation;
    (u.uLift.value as THREE.Vector3).fromArray(g.lift);
    (u.uGamma.value as THREE.Vector3).fromArray(g.gamma);
    (u.uGain.value as THREE.Vector3).fromArray(g.gain);
    u.uVignette.value = g.vignette;
  }

  private ensureTargets(renderer: THREE.WebGLRenderer): void {
    renderer.getDrawingBufferSize(this.size);
    if (this.renderScale < 1) {
      const s = scaledSize(this.size.x, this.size.y, this.renderScale);
      this.size.set(s.w, s.h);
    }
    const w = Math.max(1, this.size.x);
    const h = Math.max(1, this.size.y);
    if (this.scene && this.scene.width === w && this.scene.height === h) return;
    this.disposeTargets();
    const depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
    const packed = packedHdrSupported(renderer, this.tier.samples);
    this.scene = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType, samples: this.tier.samples, depthTexture, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      ...(packed ? { format: THREE.RGBFormat, internalFormat: 'R11F_G11F_B10F' as THREE.PixelFormatGPU } : {}),
    });
    const hw = Math.ceil(w / 2);
    const hh = Math.ceil(h / 2);
    this.aoA = halfTarget(hw, hh);
    this.aoB = halfTarget(hw, hh);
    this.dofPre = halfTarget(hw, hh);
    this.dofBlur = halfTarget(hw, hh);
    this.down = [];
    for (let i = 0; i <= BLOOM.levels; i++) this.down.push(halfTarget(Math.ceil(hw / 2 ** i), Math.ceil(hh / 2 ** i)));
    this.up = this.down.slice(0, -1).map((t) => halfTarget(t.width, t.height));
    this.depthU.tDepth.value = depthTexture;
  }

  private draw(renderer: THREE.WebGLRenderer, mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null): void {
    this.quad.material = mat;
    renderer.setRenderTarget(target);
    renderer.render(this.quad, this.quadCam);
  }

  private setDepthUniforms(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera): void {
    const e = camera.projectionMatrix.elements;
    this.depthU.uNear.value = camera.near;
    this.depthU.uFar.value = camera.far;
    this.depthU.uOrtho.value = camera instanceof THREE.OrthographicCamera ? 1 : 0;
    (this.depthU.uProj.value as THREE.Vector2).set(e[0], e[5]);
  }

  private ambientOcclusion(renderer: THREE.WebGLRenderer, k: number): void {
    const a = this.aoA!;
    const b = this.aoB!;
    const u = this.aoMat.uniforms;
    (u.uTexel.value as THREE.Vector2).set(1 / this.size.x, 1 / this.size.y);
    (u.uRes.value as THREE.Vector2).copy(this.size);
    u.uRadiusPxK.value = 0.5 * this.size.y * (this.depthU.uProj.value as THREE.Vector2).y;
    u.uMaxPx.value = AO.maxRadiusPx * this.renderScale;
    u.uTaps.value = Math.max(1, Math.min(12, this.tier.aoTaps));
    this.draw(renderer, this.aoMat, a);
    const bu = this.aoBlurMat.uniforms;
    bu.tSrc.value = a.texture;
    (bu.uStep.value as THREE.Vector2).set(1 / a.width, 0);
    this.draw(renderer, this.aoBlurMat, b);
    bu.tSrc.value = b.texture;
    (bu.uStep.value as THREE.Vector2).set(0, 1 / b.height);
    this.draw(renderer, this.aoBlurMat, a);
    this.compMat.uniforms.tAO.value = a.texture;
    this.compMat.uniforms.uAOK.value = k * AO.amount;
  }

  private bloom(renderer: THREE.WebGLRenderer): void {
    const src = this.scene!;
    const pu = this.prefilterMat.uniforms;
    pu.tSrc.value = src.texture;
    (pu.uTexel.value as THREE.Vector2).set(1 / src.width, 1 / src.height);
    this.draw(renderer, this.prefilterMat, this.down[0]);
    const du = this.downMat.uniforms;
    for (let i = 1; i < this.down.length; i++) {
      const s = this.down[i - 1];
      du.tSrc.value = s.texture;
      (du.uTexel.value as THREE.Vector2).set(1 / s.width, 1 / s.height);
      this.draw(renderer, this.downMat, this.down[i]);
    }
    const uu = this.upMat.uniforms;
    let low = this.down[this.down.length - 1];
    for (let i = this.up.length - 1; i >= 0; i--) {
      uu.tLow.value = low.texture;
      uu.tHigh.value = this.down[i].texture;
      (uu.uTexel.value as THREE.Vector2).set(1 / low.width, 1 / low.height);
      this.draw(renderer, this.upMat, this.up[i]);
      low = this.up[i];
    }
    this.compMat.uniforms.tBloom.value = low.texture;
    this.compMat.uniforms.uBloomK.value = BLOOM.intensity / this.down.length;
  }

  private depthOfField(renderer: THREE.WebGLRenderer): void {
    this.dofPreMat.uniforms.tSrc.value = this.scene!.texture;
    this.draw(renderer, this.dofPreMat, this.dofPre);
    const gu = this.dofGatherMat.uniforms;
    gu.tSrc.value = this.dofPre!.texture;
    (gu.uTexel.value as THREE.Vector2).set(1 / this.dofPre!.width, 1 / this.dofPre!.height);
    this.draw(renderer, this.dofGatherMat, this.dofBlur);
    this.compMat.uniforms.tDof.value = this.dofBlur!.texture;
  }

  /** Draw one frame: scene through the chain onto the canvas, then the ink scene on top. */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, ink: THREE.Scene, camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, view: PostView): void {
    this.ensureTargets(renderer);
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.scene);
    renderer.render(scene, camera);
    const autoClear = renderer.autoClear;
    // Every pass covers its whole target (and the composite writes depth everywhere): no clears.
    renderer.autoClear = false;
    this.setDepthUniforms(camera);
    const fx = this.fxPass?.render(renderer, camera, this.depthUniforms, this.size.x, this.size.y) ?? null;
    this.fxU.tFx.value = fx;
    this.fxU.uFxK.value = fx ? 1 : 0;
    const t = this.tier;
    const aoK = t.ao && view.ao ? aoStrength(view.ppm) : 0;
    const dofK = t.dof && view.dof ? dofStrength(view.ppm) : 0;
    this.cocU.uDofK.value = dofK;
    this.cocU.uFocusBand.value = view.focusBand;
    // Circles of confusion are in native pixels: internal pixels at a render scale below 1.
    this.cocU.uMaxCoc.value = view.maxCoc * this.renderScale;
    this.cocU.uCocScale.value = DOF.cocScale * this.renderScale;
    this.cocU.uFocus.value = view.focus;
    this.cocU.uDepthOffset.value = view.depthOffset;
    const cu = this.compMat.uniforms;
    cu.uAOK.value = 0;
    cu.uBloomK.value = 0;
    if (aoK > 0) this.ambientOcclusion(renderer, aoK);
    if (t.bloom) this.bloom(renderer);
    if (dofK > 0) this.depthOfField(renderer);
    cu.tScene.value = this.scene!.texture;
    cu.uAspect.value = this.size.x / Math.max(1, this.size.y);
    const scaled = this.renderScale < 1;
    this.draw(renderer, this.compMat, scaled ? this.upscaler.targetFor(this.size.x, this.size.y) : prev);
    if (scaled) this.draw(renderer, this.upscaler.bind(this.scene!.depthTexture), prev);
    ink.fog = scene.fog;
    renderer.render(ink, camera);
    renderer.autoClear = autoClear;
  }

  private disposeTargets(): void {
    for (const t of [this.scene, this.aoA, this.aoB, this.dofPre, this.dofBlur, ...this.down, ...this.up]) t?.dispose();
    this.scene?.depthTexture?.dispose();
    this.scene = this.aoA = this.aoB = this.dofPre = this.dofBlur = null;
    this.down = [];
    this.up = [];
  }

  dispose(): void {
    this.disposeTargets();
    for (const m of this.materials) m.dispose();
    this.upscaler.dispose();
    this.quad.geometry.dispose();
  }
}
