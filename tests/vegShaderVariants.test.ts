import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { billboardDepthMaterial, billboardMaterial, cellLevels } from '../src/render/vegetation/billboards';
import { newCrownShared, newCrownSpecies } from '../src/render/vegetation/crownAtlas';
import { newVegUniforms, vegDepthMaterial, vegMaterial, vegSolidDepthMaterial } from '../src/render/vegetation/vegMaterial';

// Every vegetation program variant the game builds (season x level x low/high x part path x crowned x
// depth): each varying the injected source uses must be declared on a live (uncommented) line of both
// stages. Two winter breaks on 2026-12-08/09 hid seat declarations behind a #define / a // comment.

const strip = (src: string): string => src.split(/\r?\n/).map((l) => l.replace(/\/\/.*$/, '')).join('\n');
const declared = (src: string): Set<string> => new Set([...strip(src).matchAll(/\bvarying\s+\w+\s+(\w+)\s*;/g)].map((m) => m[1]));
/** Names declared as varyings anywhere (live or not) in either stage: the ones this check owns. */
const ours = (v: string, f: string): Set<string> => new Set([...`${v}\n${f}`.matchAll(/\bvarying\s+\w+\s+(\w+)\s*;/g)].map((m) => m[1]));
const used = (src: string, name: string): boolean => new RegExp(`\\b${name}\\b`).test(strip(src).replace(new RegExp(`\\bvarying\\s+\\w+\\s+${name}\\s*;`, 'g'), ''));

function compile(m: THREE.Material, depth: boolean): { v: string; f: string } {
  const lib = depth ? THREE.ShaderLib.depth : THREE.ShaderLib.standard;
  const sh = { uniforms: {} as Record<string, unknown>, vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader };
  m.onBeforeCompile(sh as never, undefined as never);
  return { v: sh.vertexShader, f: sh.fragmentShader };
}

describe('vegetation shader variants declare every varying they use', () => {
  const tex = new THREE.Texture();
  const maps = { albedo: tex, normal: tex } as never;
  for (const season of [0, 1, 2, 3]) {
    const u = newVegUniforms(season);
    const variants: [string, THREE.Material, boolean][] = [];
    for (const level of [0, 1]) {
      for (const low of [false, true]) {
        variants.push([`mesh l${level} ${low ? 'low' : 'high'}`, vegMaterial(maps, u, { level, thresholds: [11, 2.6] }, low), false]);
        variants.push([`fern l${level} ${low ? 'low' : 'high'}`, vegMaterial(maps, u, { level, thresholds: [6.5], keepWinter: true }, low), false]);
      }
    }
    for (const species of [0, 2, 5]) variants.push([`crowned l1 sp${species}`, vegMaterial(maps, u, { level: 1, thresholds: [11, 2.6] }, true, { shared: newCrownShared(), species: newCrownSpecies(species) }), false]);
    variants.push(['shrub l1 gain', vegMaterial(maps, u, { level: 1, thresholds: [5, 2] }, true, undefined, 1.25), false]);
    variants.push(['depth', vegDepthMaterial(maps, u), true], ['solid depth', vegSolidDepthMaterial(u), true]);
    // Overview impostors (billboards.ts), colour and shadow depth.
    const atlas = { albedo: tex, normal: tex, rows: 16, frames: [], dispose: () => undefined } as never;
    const levels = cellLevels(4, 4, 32);
    variants.push(['billboard', billboardMaterial(atlas, u, levels), false], ['billboard depth', billboardDepthMaterial(atlas, u, levels), true]);
    for (const [name, m, depth] of variants) {
      it(`season ${season}: ${name}`, () => {
        const { v, f } = compile(m, depth);
        const dv = declared(v), df = declared(f);
        const missing: string[] = [];
        for (const n of ours(v, f)) {
          if (used(f, n) && !df.has(n)) missing.push(`frag uses ${n} undeclared`);
          if (used(f, n) && !dv.has(n)) missing.push(`frag uses ${n}, vertex does not declare it`);
          if (used(v, n) && !dv.has(n)) missing.push(`vert uses ${n} undeclared`);
        }
        expect(missing).toEqual([]);
      });
    }
  }
});
