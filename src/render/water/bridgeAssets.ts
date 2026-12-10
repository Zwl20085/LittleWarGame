import { MODULE_LEN } from './bridgeLayout';

/**
 * Bridge asset description (public/assets/water/bridges.json, written by
 * assets-src/water/make_bridges.py): the module GLB, the atlas maps and per module its length
 * along the bridge and triangle count. Parsed and checked against the layout's module lengths.
 */
export const WATER_ASSET_DIR = 'assets/water/';
/** 2: damaged and destroyed modules (water stage 2); 3: wrecks, debris by type, repair yard (stage 4). */
export const BRIDGE_ASSET_VERSION = 3;

export interface BridgeModuleInfo {
  readonly len: number;
  readonly tris: number;
}

export interface BridgeAsset {
  readonly version: number;
  readonly glb: string;
  readonly albedo: string;
  readonly normal: string;
  readonly mask: string;
  readonly modules: Readonly<Record<string, BridgeModuleInfo>>;
}

/** Every module the layout can ask for, with the length it assumes (m). */
export const EXPECTED_MODULES: Readonly<Record<string, number>> = {
  'arch.bay': MODULE_LEN.arch.bay,
  'arch.pier': 0,
  'arch.end': MODULE_LEN.arch.end,
  'truss.panel': MODULE_LEN.truss.panel,
  'truss.portal': MODULE_LEN.truss.panel,
  'truss.pier': 0,
  'truss.end': MODULE_LEN.truss.end,
  'timber.bay': MODULE_LEN.timber.bay,
  'timber.bent': 0,
  'timber.end': MODULE_LEN.timber.end,
  'rail.span': MODULE_LEN.rail.span,
  'rail.pier': 0,
  'rail.end': MODULE_LEN.rail.end,
  // Damage states (bridgeLayout.ts withState).
  'arch.bay_d': MODULE_LEN.arch.bay,
  'arch.bay_x': MODULE_LEN.arch.bay,
  'arch.end_d': MODULE_LEN.arch.end,
  'truss.panel_d': MODULE_LEN.truss.panel,
  'timber.bay_d': MODULE_LEN.timber.bay,
  'timber.bay_x': MODULE_LEN.timber.bay,
  'rail.span_d': MODULE_LEN.rail.span,
  'rail.span_x': MODULE_LEN.rail.span,
  'debris.stone': 0,
  'debris.timber': 0,
  'debris.steel': 0,
  'debris.slab': 0,
  'repair.yard': 0,
};

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/** Parse bridges.json; throws with the reason when it does not match what the game draws. */
export function parseBridgeAsset(raw: unknown): BridgeAsset {
  const a = raw as Partial<BridgeAsset> | null;
  if (!a || typeof a !== 'object') throw new Error('bridges.json: not an object');
  if (a.version !== BRIDGE_ASSET_VERSION) throw new Error(`bridges.json: version ${String(a.version)}, expected ${BRIDGE_ASSET_VERSION}`);
  if (!str(a.glb) || !str(a.albedo) || !str(a.normal) || !str(a.mask)) throw new Error('bridges.json: missing file names');
  const mods = a.modules;
  if (!mods || typeof mods !== 'object') throw new Error('bridges.json: no modules');
  for (const [name, len] of Object.entries(EXPECTED_MODULES)) {
    const m = mods[name];
    if (!m || typeof m.len !== 'number' || typeof m.tris !== 'number') throw new Error(`bridges.json: module ${name} missing`);
    if (len > 0 && Math.abs(m.len - len) > 1e-3) throw new Error(`bridges.json: module ${name} is ${m.len} m long, the layout expects ${len} m`);
  }
  return { version: a.version, glb: a.glb, albedo: a.albedo, normal: a.normal, mask: a.mask, modules: mods };
}
