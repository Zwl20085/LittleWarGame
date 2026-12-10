import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FortArt, rigFortGeometry } from '../src/render/fortArt/fortArt';
import { basePart, fortMaterials, fortSnowCover, THIN, thinGrowth } from '../src/render/fortArt/fortMaterial';
import { SNOW } from '../src/render/ground/groundSnow';
import { fortArtEnabled, fortMeshNames, parseFortAsset, parseFortIndex } from '../src/render/fortArt/manifest';
import { ART_STEPS, artStep, CLIP_NONE, clipHeight, damageOf, fortState, STAGE } from '../src/render/fortArt/stages';
import type { LoaderDeps } from '../src/render/units/assetLoader';

const PB = { slab: 0.12, wall: 2.25, top: 3.45 };

function desc(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'structures', id: 'forts', glb: 'forts.glb', albedo: 'forts.webp', normal: 'forts_n.webp', orm: 'forts_orm.webp', lodPpm: [5, 1.8],
    kinds: { pillbox: { lods: ['pillbox0', 'pillbox1', 'pillbox2'], ruin: ['pillbox_ruin0', 'pillbox_ruin1'], ...PB } },
    ...over,
  };
}

describe('structure manifest', () => {
  it('parses kinds and lists their meshes', () => {
    const a = parseFortAsset(desc());
    expect(a.kinds.pillbox.wall).toBe(2.25);
    expect(fortMeshNames(a)).toEqual(['pillbox0', 'pillbox1', 'pillbox2', 'pillbox_ruin0', 'pillbox_ruin1']);
  });
  it('rejects bad heights, level counts, names and files', () => {
    expect(() => parseFortAsset(desc({ kinds: { pillbox: { lods: ['a', 'b', 'c'], ruin: ['r'], slab: 2, wall: 1, top: 3 } } }))).toThrow(/slab < wall/);
    expect(() => parseFortAsset(desc({ kinds: { pillbox: { lods: ['a', 'b'], ruin: ['r'], ...PB } } }))).toThrow(/lods/);
    expect(() => parseFortAsset(desc({ kinds: { 'Pill Box': { lods: ['a', 'b', 'c'], ruin: ['r'], ...PB } } }))).toThrow(/kind name/);
    expect(() => parseFortAsset(desc({ glb: 'C:\\x.glb' }))).toThrow(/plain relative/);
    expect(() => parseFortAsset(desc({ kinds: {} }))).toThrow(/empty/);
    expect(parseFortIndex({ version: 1, assets: ['forts', 'econ'] })).toEqual(['forts', 'econ']);
    expect(() => parseFortIndex({ version: 3, assets: ['forts'] })).toThrow(/version/);
  });
  it('reads an optional authored footprint', () => {
    const k = { lods: ['m0', 'm1', 'm2'], ruin: ['r'], ...PB };
    expect(parseFortAsset(desc({ kinds: { minefield: { ...k, footprint: [18, 48] } } })).kinds.minefield.footprint).toEqual([18, 48]);
    expect(parseFortAsset(desc()).kinds.pillbox.footprint).toBeNull();
    expect(() => parseFortAsset(desc({ kinds: { minefield: { ...k, footprint: [0, 48] } } }))).toThrow(/footprint/);
  });
  it('?forts=old keeps the 4.x structures', () => {
    expect(fortArtEnabled('?forts=old')).toBe(false);
    expect(fortArtEnabled('')).toBe(true);
  });
});

describe('construction clipping', () => {
  it('footing rises from below ground to the slab, walls to the wall top, then the roof', () => {
    expect(clipHeight(0, PB)).toBeLessThan(0);
    expect(clipHeight(STAGE.walls, PB)).toBeCloseTo(PB.slab, 9);
    expect(clipHeight(STAGE.roof, PB)).toBeCloseTo(PB.wall, 9);
    expect(clipHeight(0.999, PB)).toBeGreaterThan(PB.wall);
    expect(clipHeight(0.999, PB)).toBeLessThanOrEqual(PB.top);
    expect(clipHeight(1, PB)).toBe(CLIP_NONE);
  });
  it('never goes down as progress rises', () => {
    let last = -Infinity;
    for (let i = 0; i <= 1000; i++) {
      const c = clipHeight(i / 1000, PB);
      expect(c).toBeGreaterThanOrEqual(last);
      last = c;
    }
  });
  it('quantises progress to the art steps', () => {
    expect(artStep(0)).toBe(0);
    expect(artStep(1)).toBe(ART_STEPS);
    expect(artStep(0.5)).toBe(ART_STEPS / 2);
    expect(artStep(2)).toBe(ART_STEPS);
    expect(artStep(-1)).toBe(0);
  });
});

describe('state mapping', () => {
  it('maps a record to site, complete or ruin with its damage step', () => {
    expect(fortState({ progress: 0.5, hp: 100, maxHp: 100 }, false, PB)).toEqual({ mode: 'site', clip: clipHeight(0.5, PB), damage: 0 });
    expect(fortState({ progress: 1, hp: 50, maxHp: 100 }, false, PB)).toEqual({ mode: 'complete', clip: CLIP_NONE, damage: 1 });
    expect(fortState({ progress: 1, hp: 10, maxHp: 100 }, false, PB).damage).toBe(2);
    expect(fortState({ progress: 1, hp: 0, maxHp: 100 }, true, PB)).toEqual({ mode: 'ruin', clip: CLIP_NONE, damage: 2 });
    expect(damageOf(5, 0)).toBe(0);
  });
});

function geo(): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(1, 1, 1);
  const n = g.getAttribute('position').count;
  for (const a of ['_part', '_ax', '_ay', '_rad', '_tint']) g.setAttribute(a, new THREE.BufferAttribute(new Float32Array(n), 1));
  return g;
}

function deps(failTexture: string | null, manifest: unknown = { version: 1, assets: ['forts'] }): LoaderDeps {
  const files: Record<string, unknown> = { 'x/manifest.json': manifest, 'x/forts.json': desc() };
  return {
    fetch: async (u) => ({ ok: u in files, status: u in files ? 200 : 404, json: async () => files[u], arrayBuffer: async () => new ArrayBuffer(0) }),
    meshes: async (_u, names) => names.map(() => geo()),
    texture: async (u) => {
      if (failTexture && u.endsWith(failTexture)) throw new Error(`${u}: 404`);
      return new THREE.Texture();
    },
  };
}

describe('fallback', () => {
  it('a loaded asset claims its kinds', async () => {
    const a = new FortArt();
    await a.load(deps(null), 'x/');
    expect(a.loaded).toBe(true);
    expect(a.errors).toEqual([]);
    expect(a.has('pillbox')).toBe(true);
    expect(a.has('bunker')).toBe(false);
  });
  it('a failed map leaves the kind on the 4.x drawing', async () => {
    const a = new FortArt();
    await a.load(deps('forts_n.webp'), 'x/');
    expect(a.loaded).toBe(true);
    expect(a.has('pillbox')).toBe(false);
    expect(a.errors[0]).toMatch(/forts_n/);
  });
  it('a missing or malformed manifest loads nothing', async () => {
    const a = new FortArt();
    await a.load(deps(null, { version: 9, assets: ['forts'] }), 'x/');
    expect(a.has('pillbox')).toBe(false);
    expect(a.errors[0]).toMatch(/version/);
  });
});

describe('structure geometry attributes', () => {
  it('needs only _part and _tint (no axle data); drops the axle attributes if present', () => {
    const g = new THREE.BoxGeometry(1, 1, 1);
    const n = g.getAttribute('position').count;
    const part = new Float32Array(n).fill(1);
    g.setAttribute('_part', new THREE.BufferAttribute(part, 1));
    g.setAttribute('_tint', new THREE.BufferAttribute(new Float32Array(n), 1));
    const r = rigFortGeometry(g);
    expect(r.getAttribute('aPart').getX(3)).toBe(1);
    expect(r.getAttribute('aTint')).toBeTruthy();
    expect(r.getAttribute('_part')).toBeUndefined();
    const old = rigFortGeometry(geo());
    expect(old.getAttribute('_ax')).toBeUndefined();
    expect(old.getAttribute('aPart')).toBeTruthy();
    expect(() => rigFortGeometry(new THREE.BoxGeometry(1, 1, 1))).toThrow(/_part/);
  });
});

describe('thin parts held to a minimum screen width (minefield fence, flags, signs)', () => {
  it('parts 5 / 6 draw as structure / dressing; they grow only below THIN.fullPpm', () => {
    expect(basePart(5)).toBe(0);
    expect(basePart(6)).toBe(1);
    expect(basePart(1)).toBe(1);
    expect(thinGrowth(THIN.fadePpm + 2)).toBe(0);
    expect(thinGrowth(THIN.fadePpm)).toBe(0);
    // Far: about THIN.minPx pixels across (each side grows by half of it, less the authored half width).
    expect(thinGrowth(1) * 2 + 2 * THIN.authoredHalfM).toBeCloseTo(THIN.minPx / 1, 6);
    expect(thinGrowth(2)).toBeLessThan(thinGrowth(1));
  });
});

describe('winter on the structures', () => {
  it('takes the open ground cover from the page season (the vegetation query), none in summer', () => {
    expect(fortSnowCover('?season=winter')).toBe(SNOW.open);
    expect(fortSnowCover('')).toBe(0);
    expect(fortSnowCover('?season=autumn')).toBe(0);
  });
});

describe('one shader program per state, shared by every structure asset', () => {
  const maps = { albedo: new THREE.Texture(), normal: new THREE.Texture(), orm: new THREE.Texture() };
  const ids = ['forts', 'econ', 'strong', 'works', 'zones', 'zone3', 'posts'];
  const patched = (m: THREE.Material, base: { vertexShader: string; fragmentShader: string }): string => {
    const shader = { ...base, uniforms: {} } as unknown as THREE.WebGLProgramParametersWithUniforms;
    m.onBeforeCompile(shader, undefined as unknown as THREE.WebGLRenderer);
    return shader.vertexShader + '\n//--\n' + shader.fragmentShader;
  };
  it('7 assets x 2 states give exactly 2 colour and 2 depth program keys', () => {
    const color = new Set<string>();
    const depth = new Set<string>();
    for (const id of ids) for (const site of [false, true]) {
      const m = fortMaterials(id, maps, site);
      color.add(m.color.customProgramCacheKey());
      depth.add(m.depth.customProgramCacheKey());
    }
    expect(color.size).toBe(2);
    expect(depth.size).toBe(2);
  });
  it('the patched shader text is the same for two different assets (nothing per asset baked in)', () => {
    for (const site of [false, true]) {
      const a = fortMaterials('forts', maps, site);
      const b = fortMaterials('zone3', maps, site);
      expect(patched(a.color, THREE.ShaderLib.standard)).toBe(patched(b.color, THREE.ShaderLib.standard));
      expect(patched(a.depth, THREE.ShaderLib.depth)).toBe(patched(b.depth, THREE.ShaderLib.depth));
    }
  });
});
