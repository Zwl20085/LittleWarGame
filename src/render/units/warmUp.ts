import * as THREE from 'three';
import type { InstanceLayer } from './instanceLayer';

/**
 * Unit warm-up (5.0 Phase 4 stage 8). Without it every unit material compiled its program and
 * uploaded its textures the first time it met the camera, mid-battle (live profile at mid: about
 * 1.8 ms a frame of `onFirstUse` / `getProgramInfoLog`, 0.7 ms of `texSubImage2D`). Drawing every
 * layer once right after the assets attach fixed that but stalled two frames for 2 s and 4 s
 * (synchronous links of every program, and the fire-light flip relinked the whole scene).
 *
 * So, once the art has attached:
 *  1. probe  one degenerate mesh records the render target the scene is drawn into (the post
 *            pipeline's; a program's key depends on it: colour space, tone mapping);
 *  2. compile `compileAsync`, a few stand-ins per frame, of a stand-in for every layer's colour material, and of its depth
 *            material set up the way the shadow pass sets it (side, map, ...), into that target,
 *            once with the fire-light pool as it is and once flipped (lit materials have one
 *            variant per pool state, fireLights.ts); with KHR_parallel_shader_compile the links run
 *            off the main thread while the game goes on;
 *  3. draw   when every program is ready, one ordinary frame draws the stand-ins (zero scale:
 *            nothing visible) with a forced shadow update, which uploads the textures;
 *  4. done   the stand-ins are removed.
 */
export interface WarmHost {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.Camera;
  /** The fire-light pool (its visibility switches lit materials between two program variants). */
  readonly firePool: THREE.Object3D | null;
}

type Phase = 'probe' | 'compile' | 'wait' | 'draw' | 'clear' | 'done';

/** Stand-ins compiled per frame (each a colour or a depth program). */
const COMPILE_PER_FRAME = 6;

/** What the shadow pass's getDepthMaterial copies from the colour material (three r169). */
function asShadowDepth(depth: THREE.Material, color: THREE.Material, vsm: boolean): void {
  const d = depth as THREE.Material & Record<string, unknown>;
  const c = color as THREE.Material & Record<string, unknown>;
  const front = c.side === THREE.FrontSide ? THREE.BackSide : c.side === THREE.BackSide ? THREE.FrontSide : THREE.DoubleSide;
  d.visible = c.visible;
  d.wireframe = c.wireframe ?? false;
  d.side = c.shadowSide !== null && c.shadowSide !== undefined ? c.shadowSide as THREE.Side : vsm ? c.side : front;
  d.alphaMap = c.alphaMap ?? null;
  d.alphaTest = c.alphaTest;
  d.map = c.map ?? null;
  d.clipShadows = c.clipShadows;
  d.clippingPlanes = c.clippingPlanes;
  d.clipIntersection = c.clipIntersection;
  d.displacementMap = c.displacementMap ?? null;
  d.displacementScale = c.displacementScale ?? 1;
  d.displacementBias = c.displacementBias ?? 0;
}

export class UnitWarmUp {
  /** Stand-ins drawn in phase 3 (colour material, casting through the depth material). */
  private readonly stand = new THREE.Group();
  /** Stand-ins compiled only: the depth materials as colour materials of a mesh. */
  private readonly depthStand = new THREE.Group();
  private readonly probe: THREE.Mesh;
  private target: THREE.WebGLRenderTarget | null | undefined = undefined;
  private phase: Phase = 'probe';
  private readonly queue: { meshes: THREE.Object3D[]; flip: boolean }[] = [];
  private readonly jobs: Promise<unknown>[] = [];

  constructor(private readonly parent: THREE.Object3D, layers: readonly InstanceLayer[]) {
    this.stand.name = 'unitWarmUp';
    for (const l of layers) {
      const m = l.warmMesh();
      this.stand.add(m);
      if (m.customDepthMaterial) {
        const d = new THREE.InstancedMesh(l.geometry, m.customDepthMaterial, 1);
        d.frustumCulled = false;
        d.userData.colorMaterial = m.material;
        this.depthStand.add(d);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, -1e4, 0, 0, -1e4, 0, 0, -1e4, 0], 3));
    // The cheapest possible program (its own link is the only one done synchronously here).
    this.probe = new THREE.Mesh(g, new THREE.ShaderMaterial({
      vertexShader: 'void main() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }',
      fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
      colorWrite: false, depthWrite: false, depthTest: false,
    }));
    this.probe.frustumCulled = false;
    this.probe.onBeforeRender = (renderer) => {
      if (this.target === undefined) this.target = renderer.getRenderTarget();
    };
  }

  get done(): boolean {
    return this.phase === 'done';
  }

  /** Stand-ins (colour and depth) for the tests. */
  get standIns(): { draw: number; depth: number } {
    return { draw: this.stand.children.length, depth: this.depthStand.children.length };
  }

  /**
   * Once per frame before the scene is drawn. Returns, on the frame the stand-ins are drawn, the
   * after-render callback (the caller forces a shadow-map update for that frame); null otherwise.
   */
  step(host: WarmHost): (() => void) | null {
    switch (this.phase) {
      case 'probe':
        if (this.probe.parent === null) this.parent.add(this.probe);
        if (this.target !== undefined) {
          this.parent.remove(this.probe);
          this.compile(host);
        }
        return null;
      case 'compile':
        this.compileBatch(host);
        return null;
      case 'wait':
        return null;
      case 'draw':
        this.parent.add(this.stand);
        this.phase = 'clear';
        return () => undefined;
      case 'clear':
        this.parent.remove(this.stand);
        for (const m of this.stand.children) (m as THREE.InstancedMesh).dispose();
        for (const m of this.depthStand.children) (m as THREE.InstancedMesh).dispose();
        this.probe.geometry.dispose();
        (this.probe.material as THREE.Material).dispose();
        this.phase = 'done';
        return null;
      default:
        return null;
    }
  }

  private compile(host: WarmHost): void {
    const { renderer } = host;
    const vsm = renderer.shadowMap.type === THREE.VSMShadowMap;
    for (const d of this.depthStand.children) {
      const m = d as THREE.InstancedMesh;
      asShadowDepth(m.material as THREE.Material, m.userData.colorMaterial as THREE.Material, vsm);
    }
    // Every stand-in, colour and depth, with the pool as it is and flipped: a few per frame, so
    // building the programs' sources (synchronous even with parallel compilation) is spread out.
    const all = [...this.stand.children, ...this.depthStand.children];
    for (const flip of host.firePool ? [false, true] : [false]) {
      for (let i = 0; i < all.length; i += COMPILE_PER_FRAME) this.queue.push({ meshes: all.slice(i, i + COMPILE_PER_FRAME), flip });
    }
    this.phase = 'compile';
  }

  /** One queued batch: compileAsync into the recorded target (pool flipped if asked). */
  private compileBatch(host: WarmHost): void {
    const job = this.queue.shift();
    if (!job) {
      this.phase = 'wait';
      // Ready (or failed: the draw frame then compiles what is left, as before the warm-up).
      void Promise.all(this.jobs).catch(() => undefined).then(() => { this.phase = 'draw'; });
      return;
    }
    const { renderer, scene, camera, firePool } = host;
    // A detached group: compile() takes the materials from it and the lights from the scene.
    const g = new THREE.Group();
    const homes = job.meshes.map((m) => m.parent);
    g.add(...job.meshes);
    const prev = renderer.getRenderTarget();
    if (job.flip && firePool) firePool.visible = !firePool.visible;
    try {
      renderer.setRenderTarget(this.target ?? null);
      this.jobs.push(renderer.compileAsync(g, camera, scene));
    } finally {
      if (job.flip && firePool) firePool.visible = !firePool.visible;
      renderer.setRenderTarget(prev);
      job.meshes.forEach((m, i) => homes[i]?.add(m));
    }
  }
}
