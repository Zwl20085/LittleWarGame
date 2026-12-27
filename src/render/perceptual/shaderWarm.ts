import * as THREE from 'three';

/**
 * Shader pre-warm (perceptual rendering): link every program the battle needs before the first live
 * frame, so no program links during play (each live link cost a 30-320 ms frame in the hold logs).
 * `?warm=off` disables it for A/B runs. It never draws to the canvas: materials are compiled with
 * renderer.compileAsync against an off-screen target (the scene pass renders into a target, which sets
 * the program key's colour space / tone mapping), and shadow-depth variants are linked by one shadow
 * pass of the warm set into a 1x1 target; the real shadow map is re-rendered on the next frame.
 */

/** `?warm=off` turns the pre-warm off; anything else leaves it on. */
export function warmFromSearch(search: string): boolean {
  return new URLSearchParams(search).get('warm') !== 'off';
}

interface Node {
  readonly isMesh?: boolean;
  readonly isPoints?: boolean;
  readonly isLine?: boolean;
  readonly isSprite?: boolean;
  readonly material?: unknown;
  readonly children?: readonly Node[];
}

/**
 * Every material under the roots, visible or not (hidden level-of-detail and art objects included),
 * each once. Mirrors what WebGLRenderer.compile gathers, so callers can count what a warm pass covers.
 */
export function collectMaterials(roots: readonly (Node | null | undefined)[]): Set<unknown> {
  const out = new Set<unknown>();
  const walk = (o: Node): void => {
    const m = o.material;
    if (m) for (const x of Array.isArray(m) ? m : [m]) out.add(x);
    for (const c of o.children ?? []) walk(c);
  };
  for (const r of roots) if (r) walk(r);
  return out;
}

/** Outcome of a warm pass, for the stats overlay and the timing scripts. */
export interface WarmReport {
  readonly programsBefore: number;
  readonly programsAfter: number;
  readonly materials: number;
  readonly ms: number;
  /** Main-thread time of the synchronous draw-everything part (the rest of `ms` is async compile waiting). */
  readonly drawMs: number;
}

/**
 * One-shot warm pass. `run` compiles the given scenes (the main scene into an off-screen target, the
 * ink scene as drawn onto the canvas) and returns once the driver reports the programs ready.
 */
/** Frames between readiness checks (the loader list is only built on those frames). */
export const WARM_CHECK_EVERY = 30;
/** Run anyway this long after the first check, so an art set that never loads cannot block the warm. */
export const WARM_TIMEOUT_MS = 20000;

export class ShaderWarm {
  private done = false;
  private checks = 0;
  private firstCheck = Number.NaN;
  report: WarmReport | null = null;

  /** Nothing left to do: warm off, or the warm pass has completed, not just started (start gate). */
  get complete(): boolean {
    return !this.enabled || this.report !== null;
  }

  /**
   * Call every frame; true on the frame the warm should run: checked every WARM_CHECK_EVERY-th call,
   * when every loader has settled or WARM_TIMEOUT_MS after the first check.
   */
  due(now: number, loaders: () => readonly (Loader | null | undefined)[]): boolean {
    if (this.finished) return false;
    if (this.checks++ % WARM_CHECK_EVERY !== 0) return false;
    if (Number.isNaN(this.firstCheck)) this.firstCheck = now;
    return allLoaded(loaders()) || now - this.firstCheck >= WARM_TIMEOUT_MS;
  }

  constructor(readonly enabled: boolean) {}

  get finished(): boolean {
    return this.done || !this.enabled;
  }

  /**
   * `shadowScene`: rendered once into the 1x1 target with a forced shadow update, which links the
   * shadow-depth programs of its casters (compileAsync does not); the shadow map is flagged for
   * re-render afterwards so the next real frame draws a correct one.
   * `lightStates`: objects (the fire-light pool) hidden at the overview and shown close up; their
   * light count is part of every lit program's key, so the target scenes are compiled a second time
   * with them shown.
   */
  async run(renderer: THREE.WebGLRenderer, camera: THREE.Camera, targetScenes: readonly THREE.Object3D[], canvasScenes: readonly THREE.Object3D[], shadowScene: THREE.Scene | null = null, lightStates: readonly THREE.Object3D[] = []): Promise<WarmReport | null> {
    if (!this.enabled || this.done) return null;
    this.done = true;
    const t0 = performance.now();
    const before = renderer.info.programs?.length ?? 0;
    const prev = renderer.getRenderTarget();
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    let drawMs = 0;
    const reps = warmObjects();
    const host = shadowScene ?? targetScenes[0] ?? null;
    try {
      // Compile (parallel links where KHR_parallel_shader_compile exists) every state the draw pass will
      // meet: both fire-pool states, the registered representatives, and every registered variant state,
      // so the draw pass below finds every program linked and only adds the per-layout D3D compiles.
      const compileState = (): Promise<unknown>[] => {
        const out: Promise<unknown>[] = [];
        const once = () => {
          renderer.setRenderTarget(target);
          out.push(...targetScenes.map((s) => renderer.compileAsync(s, camera)));
          if (host && reps.length) out.push(...withRepresentatives(host, reps, () => [renderer.compileAsync(host, camera)]));
          renderer.setRenderTarget(null);
          out.push(...canvasScenes.map((s) => renderer.compileAsync(s, camera)));
        };
        once();
        if (lightStates.length) withShown(lightStates, once);
        renderer.setRenderTarget(prev);
        return out;
      };
      const pending = compileState();
      runWarmVariants(() => { pending.push(...compileState()); });
      await Promise.all(pending);
      const tDraw = performance.now();
      if (shadowScene) {
        renderer.setRenderTarget(target);
        // Draw every object once (main and shadow pass) in both light states: compiles the D3D shader
        // per vertex layout and target layout that ANGLE defers to the first draw (withAllDrawable).
        const drawAll = () => withRepresentatives(shadowScene, reps, () => withAllDrawable(shadowScene, () => renderer.render(shadowScene, camera)));
        // Translucent fx layers render into their own targets: drawn too, same target format here.
        const drawFx = () => {
          for (const sc of targetScenes) if (sc !== shadowScene) withAllDrawable(sc, () => renderer.render(sc, camera));
          // Canvas layers (the ink) draw to the canvas: overwritten by the next frame, under the start overlay.
          renderer.setRenderTarget(null);
          for (const sc of canvasScenes) withAllDrawable(sc, () => renderer.render(sc, camera));
          renderer.setRenderTarget(target);
        };
        const drawBoth = () => {
          renderer.shadowMap.needsUpdate = true;
          drawAll();
          drawFx();
          if (lightStates.length) {
            renderer.shadowMap.needsUpdate = true;
            withShown(lightStates, () => { drawAll(); drawFx(); });
          }
        };
        drawBoth();
        // State-switched variants (owners' and the renderer's own, e.g. shadows off for the lowest
        // quality tier), each drawn through the same path in both light states.
        runWarmVariants(drawBoth);
        renderer.shadowMap.needsUpdate = true;
      }
      drawMs = performance.now() - tDraw;
    } finally {
      renderer.setRenderTarget(prev);
      target.dispose();
    }
    const report: WarmReport = {
      programsBefore: before,
      programsAfter: renderer.info.programs?.length ?? 0,
      materials: collectMaterials([...targetScenes, ...canvasScenes] as never).size,
      ms: performance.now() - t0,
      drawMs,
    };
    this.report = report;
    return report;
  }
}

/** Asset loaders the warm pass waits for: absent, loaded or failed (any truthy `failed`) count as settled. */
export interface Loader {
  readonly loaded?: boolean;
  readonly failed?: unknown;
}

/** True once every loader has settled (the warm set is complete). */
export function allLoaded(loaders: readonly (Loader | null | undefined)[]): boolean {
  return loaders.every((l) => !l || l.loaded === true || !!l.failed);
}

/**
 * Representatives of art that only exists once the view needs it (level-of-detail meshes, per-kind
 * variants): each owner registers a factory returning one hidden object per program family (same
 * material and the same object flags: Mesh vs InstancedMesh, castShadow), built only when the warm
 * runs. The warm adds them to the scene for its own compile and 1x1 shadow pass, then removes them.
 */
export type WarmFactory = () => readonly THREE.Object3D[];
const registry = new Map<string, WarmFactory>();

/** Register (or replace) the representatives of one owner's on-demand art. */
export function registerWarm(name: string, make: WarmFactory): void {
  registry.set(name, make);
}

/** The renderer goes, and every owner with it: a factory left here would keep the whole match in memory. */
export function clearWarm(): void {
  registry.clear();
  variantPasses.clear();
}

export function warmRegistryNames(): string[] {
  return [...registry.keys()];
}

/** Build every registered representative; a factory that throws is skipped (its owner's art is not ready). */
export function warmObjects(): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  for (const make of registry.values()) {
    try {
      out.push(...make());
    } catch {
      // Not ready (asset still loading): the program links on first use, as without the warm.
    }
  }
  return out;
}

/**
 * Run `fn` with the representatives attached to `scene`, shown and never frustum-culled (their own
 * castShadow decides whether the 1x1 shadow pass links a depth variant), then detach them and restore.
 * Synchronous: no real frame ever sees them.
 */
function withRepresentatives<T>(scene: THREE.Object3D, reps: readonly THREE.Object3D[], fn: () => T): T {
  if (reps.length === 0) return fn();
  const group = new THREE.Group();
  const saved: [THREE.Object3D, boolean, boolean][] = [];
  for (const r of reps) {
    r.traverse((o) => { saved.push([o, o.visible, o.frustumCulled]); o.visible = true; o.frustumCulled = false; });
    group.add(r);
  }
  scene.add(group);
  try {
    return fn();
  } finally {
    scene.remove(group);
    for (const r of reps) group.remove(r);
    for (const [o, v, f] of saved) { o.visible = v; o.frustumCulled = f; }
  }
}

/** Run `fn` with the objects visible, then restore each one's visibility (also when fn throws). */
export function withShown<T>(objs: readonly THREE.Object3D[], fn: () => T): T {
  const was = objs.map((o) => o.visible);
  for (const o of objs) o.visible = true;
  try {
    return fn();
  } finally {
    objs.forEach((o, i) => { o.visible = was[i]; });
  }
}

/**
 * Run `fn` with every shadow caster of `scene` drawable: hidden casters (LOD levels, pooled meshes) and
 * their hidden ancestors shown, casters never frustum-culled; all flags restored afterwards. Used for the
 * warm's 1x1 shadow pass, so depth variants of casters hidden at warm time link there, not in play.
 */
export function withCastersShown<T>(scene: THREE.Object3D, fn: () => T): T {
  const hidden = new Set<THREE.Object3D>();
  const casters: THREE.Object3D[] = [];
  scene.traverse((o) => {
    if (!(o as THREE.Mesh).isMesh || !o.castShadow) return;
    casters.push(o);
    for (let p: THREE.Object3D | null = o; p && p !== scene; p = p.parent) if (!p.visible) hidden.add(p);
  });
  const culled = casters.map((o) => o.frustumCulled);
  for (const o of casters) o.frustumCulled = false;
  try {
    return withShown([...hidden], fn);
  } finally {
    casters.forEach((o, i) => { o.frustumCulled = culled[i]; });
  }
}

/**
 * Run `fn` with EVERY renderable of `scene` drawable: hidden ones and their hidden ancestors shown,
 * frustum culling off, empty instanced meshes given one instance; lights keep their visibility (their
 * count is part of every lit program key; the fire pool's second state is warmed separately). All
 * flags restored afterwards, also on throw.
 * Why: on ANGLE/D3D11 a linked program still compiles a D3D shader for each vertex input layout and
 * each render-target layout at the first DRAW that uses it (pan hitch, 5.0): compileAsync and a
 * culled render never draw, so the warm draws every object once into its 1x1 target.
 */
export function withAllDrawable<T>(scene: THREE.Object3D, fn: () => T): T {
  const hidden = new Set<THREE.Object3D>();
  const drawables: THREE.Object3D[] = [];
  const emptied: THREE.InstancedMesh[] = [];
  scene.traverse((o) => {
    const r = o as THREE.Mesh & { isPoints?: boolean; isLine?: boolean; isSprite?: boolean };
    if (!(r.isMesh || r.isPoints || r.isLine || r.isSprite)) return;
    drawables.push(o);
    const im = o as THREE.InstancedMesh;
    if (im.isInstancedMesh && im.count === 0) emptied.push(im);
    for (let p: THREE.Object3D | null = o; p && p !== scene; p = p.parent) if (!p.visible && !(p as THREE.Light).isLight) hidden.add(p);
  });
  const culled = drawables.map((o) => o.frustumCulled);
  for (const o of drawables) o.frustumCulled = false;
  for (const im of emptied) im.count = 1;
  try {
    return withShown([...hidden], fn);
  } finally {
    drawables.forEach((o, i) => { o.frustumCulled = culled[i]; });
    for (const im of emptied) im.count = 0;
  }
}

export type WarmVariantPass = (draw: () => void) => void;
const variantPasses = new Map<string, { pass: WarmVariantPass; cross: boolean }>();

/**
 * `cross`: a renderer-wide state (shadows off) that every other variant can meet: inside its state the
 * pass's `draw` also runs every non-cross pass, so their crossings (e.g. winter snow tiers without
 * shadows) are covered too.
 */
export function registerWarmVariants(name: string, pass: WarmVariantPass, opts: { cross?: boolean } = {}): void {
  variantPasses.set(name, { pass, cross: opts.cross === true });
}

/**
 * Run the registered variant passes (a cross pass also runs the plain passes inside its state). Returns
 * how many completed; a throwing pass is skipped (owner not ready: those link on first use).
 */
export function runWarmVariants(draw: () => void): number {
  let done = 0;
  const all = [...variantPasses.values()];
  const plain = all.filter((v) => !v.cross);
  const runPlain = (d: () => void): void => {
    for (const v of plain) {
      try {
        v.pass(d);
      } catch {
        // Owner not ready.
      }
    }
  };
  for (const v of all) {
    try {
      v.pass(v.cross ? () => { draw(); runPlain(draw); } : draw);
      done++;
    } catch {
      // Owner not ready.
    }
  }
  return done;
}

