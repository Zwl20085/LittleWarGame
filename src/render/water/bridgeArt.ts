import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BUILDING_BROWSER_DEPS, type BuildingLoaderDeps } from '../buildings/assetLoader';
import { parseBridgeAsset, WATER_ASSET_DIR } from './bridgeAssets';
import { MODULE_LEN, planBridge, type BridgePart, type BridgePlan, type BridgeType } from './bridgeLayout';
import { INTACT_LOOK, sameLook, type BridgeLook } from './bridgeStates';

/** Foam spots along a collapsed rail span, as fractions of its length past its middle. */
const WRECK_FOAM = [0.15, 0.42] as const;

/**
 * The authored bridges (5.0 water): per bridge one mesh merged from its modules (one draw call
 * per pass, culled with the bridge, rebuilt alone when its damage changes),
 * placed from the bridge plans (bridgeLayout.ts). Loads in the background; until it has loaded,
 * or if it fails, the 4.x bridges stay (waterArt.ts).
 *
 * The sim's road bridge deck (`Bridge.deckY`) is 0.4 m above the road height the units stand on;
 * the module deck (y = 0) is put on the road. The rail deck carries railField's ballast bed: its
 * girders' top (module y = -0.05) meets the bed's underside at the crossing's bed height.
 */
export const DECK_DROP: Readonly<Record<BridgeType, number>> = { arch: 0.37, truss: 0.37, timber: 0.37, rail: 0.05 };

const _m = new THREE.Matrix4();
const _w = new THREE.Matrix4();
const _f = new THREE.Matrix4();
const _s = new THREE.Matrix4();

/** World matrix of one module of a bridge (module frame: x along the bridge, deck top at y = 0). */
export function partMatrix(plan: BridgePlan, part: BridgePart, out = new THREE.Matrix4()): THREE.Matrix4 {
  out.makeRotationY(-plan.angle);
  out.setPosition(plan.x, plan.deckY - DECK_DROP[plan.type], plan.z);
  _m.makeTranslation(part.x, 0, 0);
  out.multiply(_m);
  if (part.flip) out.multiply(_f.makeRotationY(Math.PI));
  // Destroyed bridges: fallen spans drop and tilt (pitch about the across axis, roll along).
  if (part.drop || part.pitch || part.roll) {
    _m.makeTranslation(0, -(part.drop ?? 0), 0);
    out.multiply(_m);
    out.multiply(_f.makeRotationZ(part.pitch ?? 0));
    out.multiply(_f.makeRotationX(part.roll ?? 0));
  }
  out.multiply(_s.makeScale(part.sx, 1, plan.widthScale ?? 1));
  return out;
}

/** GLB node name of a module (three.js strips '.' from node names): arch.bay -> arch_bay. */
export function meshName(module: string): string {
  return module.replace(/\./g, '_');
}

export interface BridgeLoaderHooks {
  onError?: (what: string, err: unknown) => void;
}

/** World positions (x, z) and radius of the debris of destroyed bridges (the water's foam). */
export interface DebrisSpot {
  readonly x: number;
  readonly z: number;
  readonly r: number;
}

const INTACT = INTACT_LOOK;

function drawnPlan(p: BridgePlan, l: BridgeLook): BridgePlan {
  return planBridge(p, p.type, l.state, l.crossable, l.light, l.repair);
}

export class BridgeArt {
  readonly group = new THREE.Group();
  loaded = false;
  failed = false;
  private material: THREE.MeshStandardMaterial | null = null;
  private geos = new Map<string, THREE.BufferGeometry>();
  /** Instanced meshes per plan index (rebuilt per bridge when its look changes). */
  private readonly meshes = new Map<number, THREE.Mesh[]>();
  private looks: BridgeLook[];
  /** The plans with their damage applied (what is drawn). */
  private drawn: BridgePlan[];
  /** Called when the debris in the water changes (destroyed bridges). */
  onDebris: ((spots: DebrisSpot[]) => void) | null = null;

  /** `plans`: the intact bridges; `looks`: their damage (index = plan index; default intact). */
  private readonly plans: BridgePlan[];

  constructor(plans: readonly BridgePlan[], looks: readonly BridgeLook[] = [], hooks: BridgeLoaderHooks = {}, deps: BuildingLoaderDeps = BUILDING_BROWSER_DEPS, base = WATER_ASSET_DIR) {
    this.group.name = 'bridges';
    this.plans = plans.slice();
    this.looks = plans.map((_, k) => looks[k] ?? INTACT);
    this.drawn = plans.map((p, k) => drawnPlan(p, this.looks[k]));
    if (plans.length === 0) return;
    void this.load(deps, base).catch((err: unknown) => {
      this.failed = true;
      (hooks.onError ?? ((w, e) => console.warn(`[water] ${w} not loaded; drawing the 4.x bridges`, e)))('bridges', err);
    });
  }

  /** Current damage looks, by plan index. */
  get allLooks(): readonly BridgeLook[] {
    return this.looks;
  }

  /** Every bridge drawn (intact plans), including those added during the match. */
  get allPlans(): readonly BridgePlan[] {
    return this.plans;
  }

  /** Replace plan k (same bridge, better data: rail plans from railField's crossings). */
  replacePlan(k: number, plan: BridgePlan): void {
    this.plans[k] = plan;
    this.drawn[k] = drawnPlan(plan, this.looks[k]);
    if (this.loaded) this.rebuild([k]);
  }

  /** Bridges that appear during the match (rail extensions, engineer road trestles); drawn intact. */
  addPlans(plans: readonly BridgePlan[], looks: readonly BridgeLook[] = []): void {
    if (plans.length === 0) return;
    const added: number[] = [];
    plans.forEach((p, j) => {
      const look = looks[j] ?? INTACT;
      added.push(this.plans.length);
      this.plans.push(p);
      this.looks.push(look);
      this.drawn.push(drawnPlan(p, look));
    });
    if (this.loaded) this.rebuild(added);
  }

  /** Debris of the destroyed bridges, in world space. */
  debris(): DebrisSpot[] {
    const out: DebrisSpot[] = [];
    for (const p of this.drawn) {
      const ca = Math.cos(p.angle);
      const sa = Math.sin(p.angle);
      for (const q of p.parts) {
        if (q.module.startsWith('debris.')) out.push({ x: p.x + ca * q.x, z: p.z + sa * q.x, r: 5 });
        // Where the collapsed rail span goes into the river: foam along its far half.
        if (q.module === 'rail.span_x' && !q.drop) {
          for (const f of WRECK_FOAM) {
            const x = q.x + (q.flip ? -1 : 1) * f * MODULE_LEN.rail.span * q.sx;
            out.push({ x: p.x + ca * x, z: p.z + sa * x, r: 4 });
          }
        }
      }
    }
    return out;
  }

  /** New damage looks (index = plan index): the instances are rebuilt when any changed. Returns the changed plan indices. */
  setLooks(looks: readonly BridgeLook[]): number[] {
    const changed: number[] = [];
    this.plans.forEach((p, k) => {
      const l = looks[k] ?? INTACT;
      if (sameLook(l, this.looks[k])) return;
      this.looks[k] = l;
      this.drawn[k] = drawnPlan(p, l);
      changed.push(k);
    });
    if (changed.length && this.loaded) this.rebuild(changed);
    if (changed.length) this.onDebris?.(this.debris());
    return changed;
  }

  private async load(d: BuildingLoaderDeps, base: string): Promise<void> {
    const r = await d.fetch(`${base}bridges.json`);
    if (!r.ok) throw new Error(`bridges.json: HTTP ${r.status}`);
    const asset = parseBridgeAsset(await r.json());
    const names = Object.keys(asset.modules);
    const [geos, albedo, normal, mask] = await Promise.all([
      d.meshes(base + asset.glb, names.map(meshName)), d.texture(base + asset.albedo, true), d.texture(base + asset.normal, false), d.texture(base + asset.mask, false),
    ]);
    this.material = new THREE.MeshStandardMaterial({
      map: albedo, normalMap: normal, roughnessMap: mask, roughness: 1, metalness: 0,
      // Blender bakes OpenGL tangent normals against Blender UVs; glTF flips V.
      normalScale: new THREE.Vector2(1, -1),
    });
    names.forEach((n, i) => {
      geos[i].deleteAttribute('_var');
      this.geos.set(n, geos[i]);
    });
    this.rebuild();
    this.loaded = true;
    this.onDebris?.(this.debris());
  }

  /**
   * Rebuild the merged meshes of the given bridges (all by default) from their drawn (damaged)
   * plans.
   */
  private rebuild(only?: readonly number[]): void {
    const which = only ?? this.drawn.map((_, k) => k);
    for (const k of which) {
      for (const m of this.meshes.get(k) ?? []) {
        this.group.remove(m);
        m.geometry.dispose();
      }
      this.meshes.set(k, this.buildOne(this.drawn[k]));
    }
  }

  /** One merged mesh per bridge (one draw call per pass, like the 4.x bridges). */
  private buildOne(plan: BridgePlan): THREE.Mesh[] {
    if (!this.material) return [];
    const parts: THREE.BufferGeometry[] = [];
    for (const part of plan.parts) {
      const g = this.geos.get(part.module);
      if (!g) continue;
      parts.push(g.clone().applyMatrix4(partMatrix(plan, part, _w)));
    }
    if (parts.length === 0) return [];
    const merged = mergeGeometries(parts, false);
    for (const g of parts) g.dispose();
    if (!merged) return [];
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(merged, this.material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = `bridge:${plan.type}`;
    mesh.matrixAutoUpdate = false;
    this.group.add(mesh);
    return [mesh];
  }

  dispose(): void {
    for (const g of this.geos.values()) g.dispose();
    this.material?.dispose();
  }
}
