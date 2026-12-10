import { describe, expect, it } from 'vitest';
import { BASE_ID, encodeDist, encodeFieldInfo, encodePair } from '../src/render/ground/planLayout';
import type { PlanBytes } from '../src/render/ground/cover/coverPlace';
import { buildSnowField, groundPackedAt, groundSeason, groundSnowAt, isWinter, snowBase, type SnowField, type SnowGrid } from '../src/render/ground/groundSnow';

/** 5.0 ground, winter: the CPU snow-cover accessor (props sit in what the shader draws). No WebGL. */

const OPEN = 0;
const ROAD = 1;
const FOREST = 2;
const TOWN = 3;
const WATER = 5;

/** A flat 64 x 64 grid (4 m cells): open meadow, a forest block, a town block, a pond. */
function grid(over: (i: number, j: number) => number = () => OPEN): SnowGrid {
  const nx = 64;
  const nz = 64;
  const ground = new Uint8Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) ground[j * nx + i] = over(i, j);
  return { nx, nz, cell: 4, ground, waterSurface: new Float32Array(nx * nz).fill(NaN), maxHeight: 40 };
}

const flat = (g: SnowGrid, f: (i: number, j: number) => number = () => 10): Float32Array => {
  const h = new Float32Array(g.nx * g.nz);
  for (let j = 0; j < g.nz; j++) for (let i = 0; i < g.nx; i++) h[j * g.nx + i] = f(i, j);
  return h;
};

/** Road along x = 128 m (column 32): distance to it per node. */
const roadAlongX = (g: SnowGrid): Float32Array => {
  const d = new Float32Array(g.nx * g.nz);
  for (let j = 0; j < g.nz; j++) for (let i = 0; i < g.nx; i++) d[j * g.nx + i] = Math.abs(i * g.cell - 128);
  return d;
};

const noRoad = (g: SnowGrid): Float32Array => new Float32Array(g.nx * g.nz).fill(60);
const noFarm = (g: SnowGrid): Float32Array => new Float32Array(g.nx * g.nz);

function field(g: SnowGrid, opts: { season?: 'summer' | 'winter'; heights?: Float32Array; roadD?: Float32Array; farm?: Float32Array; plan?: PlanBytes } = {}): SnowField {
  return buildSnowField({
    season: opts.season ?? 'winter', grid: g, heights: opts.heights ?? flat(g), roadD: opts.roadD ?? noRoad(g),
    farm: opts.farm ?? noFarm(g), shoreLevel: null, plan: opts.plan ?? null,
  });
}

/** Sample the accessor on a regular lattice over the grid's interior. */
function samples(f: SnowField, step = 3.3): number[] {
  const out: number[] = [];
  for (let z = 2; z < 250; z += step) for (let x = 2; x < 250; x += step) out.push(groundSnowAt(f, x, z));
  return out;
}

describe('season query', () => {
  it('reads ?season= the way the vegetation does (summer default)', () => {
    expect(groundSeason('')).toBe('summer');
    expect(groundSeason('?season=winter')).toBe('winter');
    expect(groundSeason('?quick&season=autumn')).toBe('autumn');
    expect(groundSeason('?season=bogus')).toBe('summer');
    expect(isWinter('winter')).toBe(true);
    expect(isWinter('summer')).toBe(false);
    expect(isWinter('autumn')).toBe(false);
  });
});

describe('groundSnowAt', () => {
  const mixed = grid((i, j) => (i >= 40 && j >= 40 ? FOREST : i < 12 && j < 12 ? TOWN : OPEN));

  it('is 0 everywhere in summer (and in autumn and spring)', () => {
    for (const season of ['summer', 'autumn', 'spring'] as const) {
      const f = buildSnowField({ season, grid: mixed, heights: flat(mixed), roadD: roadAlongX(mixed), farm: noFarm(mixed), shoreLevel: null, plan: null });
      expect(samples(f).every((v) => v === 0)).toBe(true);
      expect(snowBase(mixed, flat(mixed), null).length).toBe(mixed.nx * mixed.nz);
    }
  });

  it('stays in 0..1 everywhere, outside the map too, on a rough map', () => {
    const rough = flat(mixed, (i, j) => 10 + 9 * Math.sin(i * 0.7) * Math.cos(j * 0.45) + (i % 5) * 1.3);
    const f = field(mixed, { heights: rough, roadD: roadAlongX(mixed) });
    const v = [...samples(f), groundSnowAt(f, -50, -50), groundSnowAt(f, 1e5, 3), groundSnowAt(f, NaN, 4)];
    for (const s of v) {
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(1);
      expect(Number.isFinite(s)).toBe(true);
    }
    // Winter is actually snowy on open, flat meadow.
    expect(groundSnowAt(field(mixed), 120, 120)).toBeGreaterThan(0.8);
  });

  it('is lower under forest than on open meadow', () => {
    const f = field(mixed);
    const forest = groundSnowAt(f, 210, 210);
    const meadow = groundSnowAt(f, 120, 120);
    expect(forest).toBeLessThan(meadow - 0.25);
    expect(forest).toBeGreaterThan(0.2);
  });

  it('is lower in a town (trampled) than on meadow, and nil on open water', () => {
    const g = grid((i, j) => (i < 12 && j < 12 ? TOWN : i > 50 && j < 10 ? WATER : OPEN));
    const f = field(g);
    expect(groundSnowAt(f, 20, 20)).toBeLessThan(groundSnowAt(f, 120, 120) - 0.2);
    expect(groundSnowAt(f, 220, 16)).toBe(0);
  });

  it('is lower on a road than beside it, with a ploughed-up berm at the verge', () => {
    const g = grid((i) => (i === 32 ? ROAD : OPEN));
    const f = field(g, { roadD: roadAlongX(g) });
    const on = groundSnowAt(f, 128, 100);
    const verge = groundSnowAt(f, 133.5, 100);
    const beside = groundSnowAt(f, 160, 100);
    expect(on).toBeLessThan(beside - 0.2);
    expect(verge).toBeGreaterThanOrEqual(beside);
  });

  it('is scoured on steep slopes and drifts deeper in hollows than on ridges', () => {
    const g = grid();
    // A valley along z with 25-degree walls, flat floor and crest.
    const valley = flat(g, (i) => Math.min(30, Math.max(0, Math.abs(i - 32) * 4 - 16) * Math.tan((25 * Math.PI) / 180)));
    const f = field(g, { heights: valley });
    const floorS = groundSnowAt(f, 128, 128);
    const wall = groundSnowAt(f, 128 + 28, 128);
    expect(wall).toBeLessThan(floorS - 0.15);
    // A lone mound: its crest holds less snow than flat open ground.
    const mound = flat(g, (i, j) => 6 * Math.exp(-((i - 32) ** 2 + (j - 32) ** 2) / 18));
    const m = field(g, { heights: mound });
    expect(groundSnowAt(m, 128, 128)).toBeLessThan(groundSnowAt(m, 128, 200));
  });

  it('keeps field parcels apart: stubble and plough thinner than green crop, drifts along hedges', () => {
    const g = grid();
    const farm = new Float32Array(g.nx * g.nz).fill(1);
    const w = 180;
    const data = new Uint8Array(w * w * 4);
    for (let j = 0; j < w; j++) {
      for (let i = 0; i < w; i++) {
        const o = (j * w + i) * 4;
        data[o] = encodePair(BASE_ID, BASE_ID);
        // Colour 1 (young green, grass layer) left of x = 126 m, colour 2 (ploughed) right of it.
        data[o + 1] = encodeFieldInfo(i < 90 ? 1 : 2, false, 7);
        // A hedge along x = 126 m.
        data[o + 2] = encodeDist(Math.abs(i * 1.4 + 0.7 - 126) - 0.7);
        data[o + 3] = 255;
      }
    }
    const plan: PlanBytes = { data, w, h: w, texel: 1.4 };
    const f = field(g, { farm, plan });
    const green = groundSnowAt(f, 60, 100);
    const plough = groundSnowAt(f, 200, 100);
    expect(plough).toBeLessThan(green - 0.1);
    // The drift a couple of metres off the hedge is deeper than mid-field; under the bushes it is thin.
    expect(groundSnowAt(f, 129, 100)).toBeGreaterThan(plough);
    expect(groundSnowAt(f, 126, 100)).toBeLessThan(groundSnowAt(f, 129, 100));
  });

  it('is deterministic and does not touch its inputs', () => {
    const rough = flat(mixed, (i, j) => 10 + 5 * Math.sin(i * 0.3 + j * 0.2));
    const road = roadAlongX(mixed);
    const copy = { h: rough.slice(), r: road.slice(), g: Array.from(mixed.ground) };
    const a = samples(field(mixed, { heights: rough, roadD: road }));
    const b = samples(field(mixed, { heights: rough, roadD: road }));
    expect(b).toEqual(a);
    expect(rough).toEqual(copy.h);
    expect(road).toEqual(copy.r);
    expect(Array.from(mixed.ground)).toEqual(copy.g);
  });

  it('sits a bank above the water and keeps the strand at the waterline bare', () => {
    const g = grid((i) => (i < 8 ? WATER : OPEN));
    const ws = new Float32Array(g.nx * g.nz).fill(NaN);
    const shore = new Float32Array(g.nx * g.nz).fill(NaN);
    for (let j = 0; j < g.nz; j++) {
      for (let i = 0; i < 8; i++) ws[j * g.nx + i] = 5;
      for (let i = 8; i < 12; i++) shore[j * g.nx + i] = 5;
    }
    // Ground rises from the water (5 m) to 7 m over 16 m.
    const h = flat(g, (i) => (i < 8 ? 3 : Math.min(7, 5.05 + (i - 8) * 0.5)));
    const f = buildSnowField({ season: 'winter', grid: { ...g, waterSurface: ws }, heights: h, roadD: noRoad(g), farm: noFarm(g), shoreLevel: shore, plan: null });
    expect(groundSnowAt(f, 32, 100)).toBeLessThan(0.2);
    expect(groundSnowAt(f, 60, 100)).toBeGreaterThan(0.7);
  });
});

describe('winter ground shader', () => {
  /** The ground program text as three.js would compile it (meshphysical, through onBeforeCompile). */
  async function programText(winter: boolean, variant: 'lite' | 'full' = 'full'): Promise<{ vs: string; fs: string; key: string }> {
    const THREE = await import('three');
    const { groundMaterial, makePlanUniforms } = await import('../src/render/ground/groundMaterial');
    const { makeGroundTextureUniforms } = await import('../src/render/ground/groundTextures');
    const tex = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    const scar = new Proxy({}, { get: () => ({ value: null }), ownKeys: () => [], getOwnPropertyDescriptor: () => undefined });
    const { material, setSnowVariant } = groundMaterial({
      overlay: tex, width: 100, depth: 100, road: null, overlayRes: new THREE.Vector2(1, 1), textures: makeGroundTextureUniforms(),
      scar: scar as never, plan: makePlanUniforms(), winter,
    });
    setSnowVariant(variant);
    const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader };
    material.onBeforeCompile(shader as never, null as never);
    return { vs: shader.vertexShader, fs: shader.fragmentShader, key: material.customProgramCacheKey() };
  }

  it('leaves the summer program free of any winter code and gives winter its own program', async () => {
    const summer = await programText(false);
    const winter = await programText(true);
    expect(summer.fs).not.toContain('uSnowMap');
    expect(summer.fs).not.toContain('SNOW_ALB');
    expect(winter.fs).toContain('uSnowMap');
    expect(winter.vs).toBe(summer.vs);
    expect(winter.key).not.toBe(summer.key);
    // Summer uses the unhooked ground body (the pre-winter text); winter is summer with the two
    // inserts and the hooked body (early cover, near path gated), nothing else changed.
    const { SNOW_FRAG, SNOW_FRAG_PARS, snowHooks } = await import('../src/render/ground/groundSnowShader');
    const { GROUND_FRAG_MAIN, groundFragMain } = await import('../src/render/ground/groundShader');
    expect(groundFragMain()).toBe(GROUND_FRAG_MAIN);
    expect(summer.fs).toContain(GROUND_FRAG_MAIN);
    expect(winter.fs).not.toContain(GROUND_FRAG_MAIN);
    const back = winter.fs.replace(`\n${SNOW_FRAG_PARS}`, '').replace(`\n${SNOW_FRAG}`, '').replace(groundFragMain(snowHooks('full')), GROUND_FRAG_MAIN);
    expect(back).toBe(summer.fs);
    // Imports three.js and builds two materials: room for a loaded machine in the full run.
  }, 30000);
});

describe('snow map (what the shader samples)', () => {
  it('is groundSnowAt at every texel centre, so shader and accessor agree by construction', async () => {
    const { snowMapData, SNOW_MAP_TEXEL } = await import('../src/render/ground/groundSnowMap');
    const g = grid((i, j) => (i >= 40 && j >= 40 ? FOREST : i === 32 ? ROAD : OPEN));
    const f = field(g, { roadD: roadAlongX(g) });
    const m = snowMapData(f, 256, 256);
    expect(m.texel).toBe(SNOW_MAP_TEXEL);
    expect(m.w).toBe(Math.ceil(256 / SNOW_MAP_TEXEL));
    expect(m.data.length).toBe(m.w * m.h * 4);
    for (const [i, j] of [[3, 5], [51, 40], [80, 90], [m.w - 1, m.h - 1]]) {
      expect(m.data[(j * m.w + i) * 4]).toBe(Math.round(groundSnowAt(f, (i + 0.5) * m.texel, (j + 0.5) * m.texel) * 255));
    }
    // Summer bakes nothing but zeros (and the page never bakes it in summer).
    const s = snowMapData(buildSnowField({ season: 'summer', grid: g, heights: flat(g), roadD: noRoad(g), farm: noFarm(g), shoreLevel: null, plan: null }), 64, 64);
    expect(s.data.every((v, k) => k % 4 > 1 || v === 0)).toBe(true);
  }, 30000);
});

describe('snow noise texture', () => {
  it('tiles seamlessly, spans the byte range and is deterministic', async () => {
    const { snowNoiseData } = await import('../src/render/ground/groundSnowMap');
    const n = 64;
    const a = snowNoiseData(n, 8);
    expect(snowNoiseData(n, 8)).toEqual(a);
    let lo = 255, hi = 0, seam = 0;
    for (let y = 0; y < n; y++) {
      for (let c = 0; c < 2; c++) {
        // Across the wrap (x = n-1 -> 0) the step is no bigger than a typical in-tile step.
        seam = Math.max(seam, Math.abs(a[(y * n) * 2 + c] - a[(y * n + n - 1) * 2 + c]));
      }
      for (let x = 0; x < n; x++) { lo = Math.min(lo, a[(y * n + x) * 2]); hi = Math.max(hi, a[(y * n + x) * 2]); }
    }
    expect(seam).toBeLessThan(40);
    expect(hi - lo).toBeGreaterThan(150);
  }, 30000);
});

describe('towns and buildings (round 2: trampled streets, snowed yards, packed ground)', () => {
  // A town grid centred at (128, 128): 40 m cells, streets on the cell lines (u, v = k * 40 - half).
  const town = { x: 128, z: 128, ang: 0, half: 60, cell: 40, reach: 90 };
  const g = grid((i, j) => (Math.hypot(i * 4 - 128, j * 4 - 128) < 100 ? TOWN : OPEN));
  // One 8 x 8 m building at (190, 190) (2 m occupancy cells, 128 x 128 cells = 256 m).
  const bnx = 128;
  const data = new Uint8Array(bnx * bnx);
  for (let j = 91; j < 99; j++) for (let i = 91; i < 99; i++) data[j * bnx + i] = 6;
  const make = (season: 'summer' | 'winter' = 'winter'): SnowField => buildSnowField({
    season, grid: g, heights: flat(g), roadD: noRoad(g), farm: noFarm(g), shoreLevel: null, plan: null,
    towns: [town], buildings: { data, nx: bnx, nz: bnx, cell: 2 },
  });

  it('keeps less snow on the town streets than in the yards behind the houses', () => {
    const f = make();
    // A street centre line: u + off = k * cell, off = half + cell / 2 = 80 -> u = -40 (x = 88).
    const street = groundSnowAt(f, 88, 150);
    const yard = groundSnowAt(f, 108, 108);
    expect(street).toBeLessThan(yard - 0.2);
    expect(street).toBeGreaterThan(0);
  });

  it('reports packed / trampled ground on streets and around buildings, none on open meadow or in summer', () => {
    const f = make();
    expect(groundPackedAt(f, 88, 150)).toBeGreaterThan(0.8);
    expect(groundPackedAt(f, 108, 108)).toBeLessThan(0.2);
    // Beside the building (3 m off its wall) the ground is trampled; 20 m away it is not.
    expect(groundPackedAt(f, 179, 190)).toBeGreaterThan(0.4);
    expect(groundSnowAt(f, 179, 190)).toBeLessThan(groundSnowAt(f, 230, 230));
    const open = field(grid());
    expect(groundPackedAt(open, 120, 120)).toBe(0);
    expect(groundPackedAt(make('summer'), 88, 150)).toBe(0);
  });

  it('packs the road carriageway too', () => {
    const r = grid((i) => (i === 32 ? ROAD : OPEN));
    const f = field(r, { roadD: roadAlongX(r) });
    expect(groundPackedAt(f, 128, 100)).toBeGreaterThan(0.8);
    expect(groundPackedAt(f, 150, 100)).toBe(0);
  });

  it('bakes cover (R) and packed share (G) into the snow map', async () => {
    const { snowMapData } = await import('../src/render/ground/groundSnowMap');
    const f = make();
    const m = snowMapData(f, 256, 256);
    expect(m.data.length).toBe(m.w * m.h * 4);
    const i = Math.floor(88 / m.texel), j = Math.floor(150 / m.texel);
    const cx = (i + 0.5) * m.texel, cz = (j + 0.5) * m.texel;
    expect(m.data[(j * m.w + i) * 4]).toBe(Math.round(groundSnowAt(f, cx, cz) * 255));
    expect(m.data[(j * m.w + i) * 4 + 1]).toBe(Math.round(groundPackedAt(f, cx, cz) * 255));
  }, 30000);
});

describe('snow map tone channel (round 3: baked wind form)', () => {
  it('bakes a deterministic wind-drift tone (B) that varies across the map, and A = 255', async () => {
    const { snowMapData, snowTone } = await import('../src/render/ground/groundSnowMap');
    const f = field(grid());
    const m = snowMapData(f, 256, 256);
    let lo = 255, hi = 0;
    for (let k = 0; k < m.w * m.h; k++) {
      lo = Math.min(lo, m.data[k * 4 + 2]);
      hi = Math.max(hi, m.data[k * 4 + 2]);
      expect(m.data[k * 4 + 3]).toBe(255);
    }
    expect(hi - lo).toBeGreaterThan(60);
    expect(m.data[(10 * m.w + 20) * 4 + 2]).toBe(Math.round(snowTone(20.5 * m.texel, 10.5 * m.texel) * 255));
    expect(snowTone(123.4, 567.8)).toBe(snowTone(123.4, 567.8));
    // Stretched along the wind: neighbours 8 m apart along it differ less than 8 m across it (on average).
    let along = 0, across = 0;
    for (let k = 0; k < 400; k++) {
      const x = (k % 20) * 37, z = Math.floor(k / 20) * 41;
      along += Math.abs(snowTone(x, z) - snowTone(x + 8 * 0.864, z + 8 * 0.503));
      across += Math.abs(snowTone(x, z) - snowTone(x - 8 * 0.503, z + 8 * 0.864));
    }
    expect(along).toBeLessThan(across);
  }, 30000);
});

describe('winter program variants (round 3: the winter ground replaces the near path)', () => {
  it('compiles the textured near path out of the lite program and gates it in the full one', async () => {
    const { snowHooks } = await import('../src/render/ground/groundSnowShader');
    const { groundFragMain } = await import('../src/render/ground/groundShader');
    const lite = groundFragMain(snowHooks('lite'));
    const full = groundFragMain(snowHooks('full'));
    expect(lite).toContain('else if (false) {');
    expect(full).toContain('else if (sAmt < 0.985) {');
    // Both fall back to the far path's untextured colour (no sampleLayer call in that branch).
    const hiddenBranch = lite.slice(lite.lastIndexOf('else {'));
    expect(hiddenBranch).toContain('vec3 col = vcol;');
    expect(hiddenBranch).not.toContain('sampleLayer(');
  });
});

describe('town halo (round 4: soft outer falloff)', () => {
  it('fades trampling out over ~16 m around buildings and the town edge over ~25 m, never a hard step', async () => {
    const { nearBuilding, townAt } = await import('../src/render/ground/groundSnowTown');
    const bnx = 128;
    const data = new Uint8Array(bnx * bnx);
    for (let j = 60; j < 68; j++) for (let i = 60; i < 68; i++) data[j * bnx + i] = 6;
    const b = { data, nx: bnx, nz: bnx, cell: 2 };
    // Building spans x 120..136 m: 2 m off, 8 m off, 14 m off, 30 m off.
    const n = [118, 112, 106, 90].map((x) => nearBuilding(b, x, 128));
    expect(n[0]).toBe(1);
    expect(n[1]).toBeGreaterThan(0.3);
    expect(n[1]).toBeLessThan(1);
    expect(n[2]).toBeGreaterThan(0);
    expect(n[2]).toBeLessThan(n[1]);
    expect(n[3]).toBe(0);
    // Street share outside the reach fades over ~25 m (half-way at ~10 m out), not 10 m.
    const t = { x: 0, z: 0, ang: 0, half: 60, cell: 40, reach: 100 };
    const onStreet = (dist: number): number => townAt([t], 0, 100 + dist).street;
    expect(onStreet(-5)).toBeGreaterThan(0.9);
    expect(onStreet(10)).toBeGreaterThan(0.15);
    expect(onStreet(10)).toBeLessThan(0.85);
    expect(onStreet(30)).toBe(0);
  });
});

describe('far program (round 5: overview)', () => {
  it('picks far / lite / full by zoom with hysteresis at both thresholds', async () => {
    const { nextSnowVariant } = await import('../src/render/ground/groundSnowShader');
    expect(nextSnowVariant('lite', 1.13, 2, 10)).toBe('far');
    expect(nextSnowVariant('far', 3.15, 2, 10)).toBe('lite');
    expect(nextSnowVariant('lite', 18, 2, 10)).toBe('full');
    // Inside a hysteresis band the current program stays.
    expect(nextSnowVariant('far', 2.1, 2, 10)).toBe('far');
    expect(nextSnowVariant('lite', 1.9, 2, 10)).toBe('lite');
    expect(nextSnowVariant('lite', 10.3, 2, 10)).toBe('lite');
    expect(nextSnowVariant('full', 9.7, 2, 10)).toBe('full');
  });

  it('forces the far path everywhere, compiles the near path out and reads only the snow map', async () => {
    const { snowHooks, snowFrag } = await import('../src/render/ground/groundSnowShader');
    const { groundFragMain } = await import('../src/render/ground/groundShader');
    const h = snowHooks('far');
    expect(h.early).toContain('farG = true;');
    const main = groundFragMain(h);
    expect(main).toContain('else if (false) {');
    const frag = snowFrag('far');
    expect(frag).toContain('snowMapAt(');
    expect(frag).not.toContain('snowN(');
    expect(frag).not.toContain('directionalLights');
    expect(snowFrag('lite')).toContain('snowN(');
  });
});
