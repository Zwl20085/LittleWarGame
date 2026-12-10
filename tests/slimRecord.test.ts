import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { AnimTracks, clipTable, switchTo, CLIP_INDEX } from '../src/render/units/animClips';
import type { LoadedSoldier } from '../src/render/units/assetLoader';
import { InstanceLayer } from '../src/render/units/instanceLayer';
import { SoldierArt, writeSoldierMatrix } from '../src/render/units/soldierArt';
import { placeMatrix, SOLDIER_ATTRS, vatMaterials, newVatClock } from '../src/render/units/vatMaterial';
import { clipsJson } from './fixtures/unitAssets';

function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('slim soldier record: matrix composed in the vertex shader (stage 11 S1)', () => {
  it("the shader's compose (CPU reference) gives the stage-10 instance matrix", () => {
    const r = rng(5);
    const a = new Float32Array(16);
    const b = new Float32Array(16);
    let worst = 0;
    for (let i = 0; i < 2000; i++) {
      const x = (r() - 0.5) * 4000; const y = r() * 120; const z = (r() - 0.5) * 4000;
      const ang = (r() - 0.5) * 2 * Math.PI;
      const scale = 2.9; const height = 0.96 + 0.08 * r(); const build = 0.94 + 0.12 * r();
      writeSoldierMatrix(a, 0, x, y, z, Math.cos(ang), Math.sin(ang), scale, height, build);
      placeMatrix(x, y, z, ang, scale * build, scale * height, b);
      for (let e = 0; e < 16; e++) worst = Math.max(worst, Math.abs(a[e] - b[e]));
    }
    // float32 positions of a few km: the difference is rounding only.
    expect(worst).toBeLessThan(1e-3);
  });

  it('the VAT shaders take the instance transform from the slim record (colour, depth and proxy depth)', () => {
    const src = { pos: new THREE.DataTexture(), nrm: new THREE.DataTexture(), min: [0, 0, 0] as const, max: [1, 1, 1] as const, fps: 20 };
    const m = vatMaterials('t', src, new THREE.Texture(), new THREE.Texture(), newVatClock(3, 0.5), 0.02);
    for (const [mat, lib] of [[m.color, THREE.ShaderLib.standard], [m.depth, THREE.ShaderLib.depth]] as const) {
      const sh = { vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader, uniforms: {} } as unknown as THREE.WebGLProgramParametersWithUniforms;
      mat.onBeforeCompile(sh, undefined as never);
      expect(sh.vertexShader).toContain('attribute vec4 iPlace;');
      expect(sh.vertexShader).toContain('unitMat');
      // Every chunk that used the instance matrix is expanded with the composed one instead.
      expect(sh.vertexShader).not.toContain('#include <project_vertex>');
      expect(sh.vertexShader).not.toMatch(/\binstanceMatrix\b/);
    }
    expect(SOLDIER_ATTRS[0]).toEqual({ name: 'iPlace', size: 4 });
  });
});

describe('per-attribute in-place rewrites and matrix-less layers (stage 11 S1)', () => {
  const ranges = (a: THREE.BufferAttribute) => (a.updateRanges as { start: number; count: number }[]).map((r) => [r.start, r.count]);
  it('uploads only the rewritten attribute, and never the instance matrix of a matrix-less layer', () => {
    const g = new THREE.BoxGeometry();
    const layer = new InstanceLayer(new THREE.Group(), g, new THREE.MeshBasicMaterial(), null, [{ name: 'iP', size: 4 }, { name: 'iC', size: 2 }], 8, true, { matrix: false });
    layer.begin();
    for (let i = 0; i < 10; i++) layer.keep(layer.add());
    layer.end();
    expect(layer.mesh.instanceMatrix.updateRanges.length).toBe(0);
    for (const n of ['iP', 'iC']) (g.getAttribute(n) as THREE.BufferAttribute).clearUpdateRanges();
    const vC = (g.getAttribute('iC') as THREE.BufferAttribute).version;
    layer.begin();
    layer.rewriteAttr(3, 0);
    layer.rewriteAttr(7, 0);
    layer.end();
    expect(ranges(g.getAttribute('iP') as THREE.BufferAttribute)).toEqual([[3 * 4, 5 * 4]]);
    expect((g.getAttribute('iC') as THREE.BufferAttribute).version).toBe(vC);
    expect(layer.mesh.instanceMatrix.updateRanges.length).toBe(0);
  });
});

/** A SoldierArt over dummy assets (geometry, textures), with the real clip table. */
function soldierArt(): SoldierArt {
  const clips = clipsJson();
  const geo = (): THREE.BufferGeometry => { const b = new THREE.BufferGeometry(); b.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)); return b; };
  const lv = () => ({ geometry: geo(), pos: new THREE.DataTexture(), nrm: new THREE.DataTexture() });
  const loaded = {
    asset: { kind: 'soldier', id: 'rifleman', units: ['infantry'], glb: '', vat: '', atlas: '', dirt: '', bounds: { min: [0, 0, 0], max: [1, 2, 1] }, fps: 20, frames: 100, lods: [], lodPpm: [6, 2], clips, variants: { rifle: 1, leader: 2, gunner: 4 } },
    lods: [lv(), lv(), lv()], atlas: new THREE.Texture(), dirt: new THREE.Texture(),
  } as unknown as LoadedSoldier;
  return new SoldierArt(new THREE.Group(), loaded);
}

describe('soldier art slim writes (stage 11 S1)', () => {
  it('a full write stores place, clocks, tint and shape; a place rewrite changes iPlace only and matches a full write', () => {
    const art = soldierArt();
    const clips = clipTable(clipsJson())!;
    const tr = new AnimTracks(2);
    switchTo(tr, 0, CLIP_INDEX.walk, clips, 20, 5, 1.2, 0.3);
    const traits = { idle: 0, rate: 1, yaw: 0, shade: 0.9, dirt: 0.4, height: 1.02, build: 0.97 };
    const color = new THREE.Color(0.3, 0.5, 0.2);
    art.begin(5, 0);
    const p = new Float64Array([10, 2, -4, 0.6, 0.8]);
    art.pushPlaced(2, p, 2.9, tr, 0, 1, color, traits);
    const layer = art.layers[2];
    const [place, a, b, c, tint, v] = layer.arrays;
    expect([...place.slice(0, 4)]).toEqual([10, 2, -4, Math.fround(Math.atan2(0.8, 0.6))]);
    expect([...v.slice(0, 4)].map((x) => +x.toFixed(5))).toEqual([0.9, 0.4, +(2.9 * 0.97).toFixed(5), +(2.9 * 1.02).toFixed(5)]);
    expect(tint[0]).toBeCloseTo(0.3);
    const before = [a.slice(0, 4), b.slice(0, 4), c.slice(0, 4), tint.slice(0, 3), v.slice(0, 4)].map((x) => [...x]);
    // Move him: only the place changes.
    const q = new Float64Array([11, 2.1, -4.5, 0, 1]);
    art.rewritePlaceAt(layer, 0, q);
    expect([...place.slice(0, 4)]).toEqual([11, Math.fround(2.1), -4.5, Math.fround(Math.PI / 2)]);
    expect([a.slice(0, 4), b.slice(0, 4), c.slice(0, 4), tint.slice(0, 3), v.slice(0, 4)].map((x) => [...x])).toEqual(before);
    // Same as a full write at the new place.
    art.pushPlaced(2, q, 2.9, tr, 0, 1, color, traits);
    expect([...place.slice(4, 8)]).toEqual([...place.slice(0, 4)]);
    art.end(5, new THREE.Frustum(), { x: 0, y: 0, z: 0, k: 1, dist: 1, perspective: true } as never);
  });
});

describe('live squads: place-only rewrites give the same instances as a full re-append (stage 11 S1)', () => {
  /** Every drawn instance of the art's live layers, as sorted rows of all its attributes. */
  function rows(art: SoldierArt): string[] {
    const out: string[] = [];
    for (const l of art.layers) {
      for (let i = 0; i < l.count; i++) out.push(l.arrays.map((a, j) => { const sz = [4, 4, 4, 4, 3, 4][j]; return [...a.slice(i * sz, (i + 1) * sz)].map((x) => x.toFixed(4)).join(','); }).join('|'));
    }
    return out.sort();
  }

  it('over 300 frames of marching, stopping, firing, a casualty and a level change', async () => {
    const { UnitArt } = await import('../src/render/units/unitArt');
    const sa = soldierArt();
    const sb = soldierArt();
    const live = new UnitArt(new THREE.Group(), '');
    const full = new UnitArt(new THREE.Group(), '?unitslim=off');
    const r = rng(9);
    const color = new THREE.Color(0.4, 0.3, 0.2);
    let n = 6;
    let level = 2;
    (sa as unknown as { lodAt: () => number }).lodAt = () => level;
    (sb as unknown as { lodAt: () => number }).lodAt = () => level;
    const buf = new Float64Array(8 * 7);
    for (let frame = 0; frame < 300; frame++) {
      if (frame === 120) n = 5;
      if (frame === 200) { level = 1; for (const u of [live, full]) u.setView(new THREE.PerspectiveCamera().translateX(frame), 2, 400); }
      const firing = frame % 50 > 30;
      for (let k = 0; k < n; k++) {
        const d = k * 7;
        buf[d] = 100 + frame * 0.04 + k; buf[d + 1] = 3 + r() * 0.01; buf[d + 2] = k * 1.5; buf[d + 3] = Math.cos(k + frame * 0.02); buf[d + 4] = Math.sin(k + frame * 0.02);
        buf[d + 5] = 0; buf[d + 6] = frame % 90 < 70 ? 1.4 : 0.5;
      }
      for (const [u, art] of [[live, sa], [full, sb]] as const) {
        u.begin(1 / 60, new THREE.Frustum());
        art.begin(u.time, u.base);
        u.squadLod(art, 7, n, 100, 3, 0);
        if (u.liveGroups) {
          const mode = u.halfStep(art, 7, n, 0, false);
          if (mode === 'rewrite') for (let k = 0; k < n; k++) u.rewriteMemberAt(art, 7, n, k, buf, k * 7, 'stand', 1, color, 2.9, 5, firing);
          else {
            const start = u.groupStart(art, 7, n, 100, 3, 0);
            for (let k = 0; k < n; k++) u.drawGroupMemberAt(art, 7, n, k, buf, k * 7, 'stand', 1, color, 2.9, 5, firing);
            u.keepHalf(art, 7, n, 0, start);
          }
        } else for (let k = 0; k < n; k++) u.drawSoldierAt(art, 7, n, k, buf, k * 7, 'stand', firing, 1, color, 2.9, 5);
        u.end(1 / 60, new THREE.Frustum());
        art.end(u.time, new THREE.Frustum(), u.lod);
      }
      expect(rows(sa)).toEqual(rows(sb));
    }
  });
});
