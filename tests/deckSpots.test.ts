import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { deckSpots, hullTop, KNEEL, RIDERS } from '../src/render/units/deckSpots';

/**
 * Units stage 12: Tank Desant riders kneel on each carrying tank's own rear deck. Read from the
 * shipped GLBs (level 0 hull): every spot is behind the turret's rear edge, on the hull (inside its
 * outline), on the highest hull point under his footprint (within 5 cm above the deck), and the
 * spots are at least 0.4 m apart.
 */

function attr(glb: Buffer, name: string): Float32Array | Uint32Array {
  const len = glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, 20 + len).toString('utf8')) as {
    meshes: { name: string; primitives: { attributes: Record<string, number> }[] }[];
    accessors: { bufferView: number; byteOffset?: number; count: number; type: string }[];
    bufferViews: { byteOffset?: number; byteLength: number }[];
  };
  const bin = 20 + len + 8;
  const mesh = json.meshes.find((m) => m.name === 'lod0')!;
  const prim = mesh.primitives[0] as { attributes: Record<string, number>; indices?: number };
  const a = json.accessors[name === 'INDEX' ? prim.indices! : prim.attributes[name]] as { bufferView: number; byteOffset?: number; count: number; type: string; componentType: number };
  const bv = json.bufferViews[a.bufferView];
  const size = a.type === 'VEC3' ? 3 : 1;
  const o = bin + (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
  if (name === 'INDEX') {
    const bytes = a.componentType === 5125 ? 4 : 2;
    const out = new Uint32Array(a.count);
    for (let i = 0; i < a.count; i++) out[i] = bytes === 4 ? glb.readUInt32LE(o + i * 4) : glb.readUInt16LE(o + i * 2);
    return out;
  }
  return new Float32Array(glb.buffer.slice(glb.byteOffset + o, glb.byteOffset + o + a.count * size * 4));
}

describe('Tank Desant deck spots from the hull mesh (units stage 12)', () => {
  for (const type of ['light_tank', 'medium_tank', 'heavy_tank']) {
    it(`${type}: ${RIDERS} spots behind the turret, on the deck, within 5 cm of the hull top`, () => {
      const glb = readFileSync(`public/assets/units/${type}.glb`);
      const pos = attr(glb, 'POSITION');
      const part = attr(glb, '_PART');
      const upg = attr(glb, '_UPG');
      const index = attr(glb, 'INDEX');
      const spots = deckSpots(pos, index, part, upg)!;
      expect(spots).not.toBeNull();
      let turretRear = Infinity; let hullRear = Infinity; let halfW = 0;
      for (let v = 0; v < part.length; v++) {
        if (part[v] === 1) turretRear = Math.min(turretRear, pos[v * 3]);
        if (part[v] === 0 && upg[v] < 0.5) { hullRear = Math.min(hullRear, pos[v * 3]); halfW = Math.max(halfW, Math.abs(pos[v * 3 + 2])); }
      }
      for (let k = 0; k < RIDERS; k++) {
        const [x, y, z] = [spots[k * 3], spots[k * 3 + 1], spots[k * 3 + 2]];
        expect(x, `${type} spot ${k} behind the turret`).toBeLessThan(turretRear);
        expect(x, `${type} spot ${k} on the hull`).toBeGreaterThan(hullRear);
        expect(Math.abs(z)).toBeLessThan(halfW);
        // Above the deck within 5 cm: on the highest hull point under his footprint, none above him.
        const top = hullTop(pos, index, part, upg, x, z);
        expect(Number.isFinite(top), `${type} spot ${k} has hull under it`).toBe(true);
        let under = -Infinity;
        for (const [ex, ez] of KNEEL) under = Math.max(under, hullTop(pos, index, part, upg, x + ex, z + ez));
        expect(y - under, `${type} spot ${k} above the deck`).toBeGreaterThanOrEqual(-1e-6);
        expect(y - under, `${type} spot ${k} within 5 cm`).toBeLessThan(0.05);
        // Room for each man: no two spots closer than 0.4 m (the light tank's deck is short).
        for (let j = 0; j < k; j++) expect(Math.hypot(x - spots[j * 3], z - spots[j * 3 + 2])).toBeGreaterThan(0.4);
      }
    });
  }
});
