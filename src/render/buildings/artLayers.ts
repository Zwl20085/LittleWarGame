import * as THREE from 'three';
import { InstanceLayer } from '../units/instanceLayer';
import type { LoadedBuildings, LoadedKit } from './assetLoader';
import type { KitDimsSet } from './layout';
import { moduleMaterial, palettes, shellDepthMaterial, shellMaterial, shellUniforms, type Palettes, type ShellKit } from './materials';
import { churchShell, factoryShell, ruinShell, townShell } from './shells';

/**
 * Draw layers of the authored buildings (5.0 Phase 5): one InstanceLayer per module (level 0),
 * and per shell kind a level-1 layer, a level-2 layer and a shadow proxy (the level-1 shell
 * casting for buildings drawn from modules, which cast no shadow themselves). Town shells carry
 * every roof form and kit (house, block, tower, barn) per instance, ruins every kit, so the layer
 * count stays small. InstanceLayer is the units' growable instanced mesh, imported unchanged.
 */

export type ShellKind = 'town' | 'church' | 'factory' | 'ruin';
export const SHELL_KINDS: readonly ShellKind[] = ['town', 'church', 'factory', 'ruin'];

/** Shell instance attributes (shellShader.ts). */
export const SHELL_ATTRS = [
  { name: 'aDim', size: 4 }, { name: 'aRow', size: 4 }, { name: 'aBay', size: 4 }, { name: 'aChim', size: 4 },
  { name: 'aLook', size: 4 }, { name: 'aType', size: 4 },
] as const;
/** Module instance attributes: look (palette indices, state + seed); variant, fade, hit angle, eaves height. */
/**
 * aVar.x of a building module: its variant set (0..2) plus 8 x the wall height (base to eaves) in
 * quarter metres, from which the module shader finds the wall foot (6.0 grounding, materials.ts).
 */
export function moduleVar(set: number, wallH: number): number {
  return set + 8 * Math.max(1, Math.min(400, Math.round(wallH * 4)));
}

export const MODULE_ATTRS = [{ name: 'aLook', size: 4 }, { name: 'aVar', size: 4 }] as const;

export interface ShellLayers {
  readonly l1: InstanceLayer;
  readonly l2: InstanceLayer;
  readonly proxy: InstanceLayer;
}

export interface ArtLayers {
  /** The palettes and hit table the module materials share (props reuse them). */
  readonly pal: Palettes;
  /** Level-0 modules of buildings drawn whole: no dither discard, so early depth test stays on. */
  readonly modules: Map<string, InstanceLayer>;
  /** The same modules for buildings inside a level blend band (dithered; usually a few or none). */
  readonly fading: Map<string, InstanceLayer>;
  readonly shells: Map<ShellKind, ShellLayers>;
  all(): InstanceLayer[];
  dispose(): void;
}

function shellKit(d: KitDimsSet, skirt: number): ShellKit {
  const t = d.town;
  return {
    groundNom: t.plinth + t.storey, blockGroundNom: t.blockPlinth + t.blockGround, factoryNom: d.factory?.height ?? 10.5,
    sideNom: t.plinth + t.storey, stackNom: d.factory?.chimney ?? 27.4, roofDepth: t.roofDepth, roofRise: t.roofRise,
    overhang: 0.45, verge: 0.3, skirt, ruinMax: t.ruinHeight, roofBay: t.bay,
  };
}

function geometryOf(kind: ShellKind, detail: boolean): THREE.BufferGeometry {
  switch (kind) {
    case 'town': return townShell(detail);
    case 'church': return churchShell();
    case 'factory': return factoryShell();
    default: return ruinShell();
  }
}

/** Half width (m) of a window bay module (assets-src/buildings: bays are centred on their window). */
export const BAY_HALF = 1.45;

/**
 * Window bays get `aLick`: 2 + the vertex's x across the bay over the half bay (2 under the
 * window's centre line, 1 and 3 at the bay edges), for the soot licks a fire leaves above each
 * window. Other modules have no such attribute and read the default 0: no window column.
 */
export function addLickColumn(name: string, geo: THREE.BufferGeometry): void {
  if (!name.startsWith('bay_') || geo.getAttribute('aLick')) return;
  const pos = geo.getAttribute('position');
  const lick = new Float32Array(pos.count);
  for (let v = 0; v < pos.count; v++) lick[v] = 2 + pos.getX(v) / BAY_HALF;
  geo.setAttribute('aLick', new THREE.BufferAttribute(lick, 1));
}

export function buildLayers(parent: THREE.Object3D, assets: LoadedBuildings, kits: readonly LoadedKit[], dims: KitDimsSet, skirt: number, hits?: THREE.Texture): ArtLayers {
  const pal = palettes();
  const empty = pal.uHits.value;
  if (hits) pal.uHits.value = hits;
  const modules = new Map<string, InstanceLayer>();
  const fading = new Map<string, InstanceLayer>();
  const owned: THREE.Material[] = [];
  for (const kit of kits) {
    const whole = moduleMaterial(kit.maps, pal, false);
    const dithered = moduleMaterial(kit.maps, pal, true);
    owned.push(whole, dithered);
    for (const [name, geo] of kit.modules) {
      if (modules.has(name)) continue;
      addLickColumn(name, geo);
      modules.set(name, new InstanceLayer(parent, geo, whole, null, MODULE_ATTRS, 32, false));
      // Its own geometry: InstanceLayer keeps the per-instance attributes on the geometry, so two
      // layers sharing one would overwrite each other's (and upload past the smaller buffer).
      fading.set(name, new InstanceLayer(parent, geo.clone(), dithered, null, MODULE_ATTRS, 16, false));
    }
  }
  const shells = new Map<ShellKind, ShellLayers>();
  const u = shellUniforms(assets.cards!, shellKit(dims, skirt), pal);
  const near = shellMaterial(u, false);
  const far = shellMaterial(u, true);
  const depth = shellDepthMaterial(u);
  // Writes nothing: the proxies only exist for the shadow pass (which uses their depth material);
  // three r169's shadow map tests object layers against the main camera, so a shadow-only
  // layer would never cast.
  const proxyMaterial = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  owned.push(near, far, depth, proxyMaterial);
  for (const kind of SHELL_KINDS) {
    if (kind === 'factory' && !dims.factory) continue;
    if (kind === 'church' && !dims.landmark) continue;
    shells.set(kind, {
      l1: new InstanceLayer(parent, geometryOf(kind, true), near, depth, SHELL_ATTRS, 64, true),
      l2: new InstanceLayer(parent, geometryOf(kind, false), far, depth, SHELL_ATTRS, 256, true),
      proxy: new InstanceLayer(parent, geometryOf(kind, true), proxyMaterial, depth, SHELL_ATTRS, 64, true),
    });
  }
  const all = (): InstanceLayer[] => [...modules.values(), ...fading.values(), ...[...shells.values()].flatMap((s) => [s.l1, s.l2, s.proxy])];
  return {
    pal, modules, fading, shells, all,
    dispose(): void {
      for (const l of all()) l.dispose();
      for (const s of shells.values()) for (const l of [s.l1, s.l2, s.proxy]) l.geometry.dispose();
      for (const l of fading.values()) l.geometry.dispose();
      for (const m of owned) m.dispose();
      empty.dispose();
    },
  };
}
