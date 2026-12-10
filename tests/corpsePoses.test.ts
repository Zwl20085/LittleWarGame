import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { deathClipFor } from '../src/render/units/corpseVariety';

/**
 * Units stage 12: every pose a body can end in lies on the ground. The shipped rifleman VAT is read
 * as baked; for each death clip's last frame the spine (pelvis centre to head centre, vertices picked
 * by their height in the idle pose) is within 20 degrees of the ground plane and the head is low.
 * Every seed's pick (deathClipFor) is one of these clips, so every pose x seed is covered.
 */

interface Clip { start: number; frames: number; loop: boolean }
const json = JSON.parse(readFileSync('public/assets/units/rifleman.json', 'utf8')) as {
  frames: number; bounds: { min: number[]; max: number[] }; clips: Record<string, Clip>; lods: { vertices: number; posOffset: number }[];
};
const bin = readFileSync('public/assets/units/rifleman_vat.bin');
const lod = json.lods[0];
const N = lod.vertices;

function frame(f: number): Float64Array {
  const out = new Float64Array(N * 3);
  const { min, max } = json.bounds;
  for (let v = 0; v < N; v++) for (let c = 0; c < 3; c++) {
    const q = bin.readUInt16LE(lod.posOffset + ((f * N + v) * 3 + c) * 2);
    out[v * 3 + c] = min[c] + (q / 65535) * (max[c] - min[c]);
  }
  return out;
}

const rest = frame(json.clips.idle.start);
const pick = (lo: number, hi: number, narrow: boolean): number[] => {
  const out: number[] = [];
  for (let v = 0; v < N; v++) { const y = rest[v * 3 + 1]; if (y > lo && y < hi && (!narrow || Math.abs(rest[v * 3]) < 0.2)) out.push(v); }
  return out;
};
const HEAD = pick(1.6, 9, false);
const PELVIS = pick(0.85, 1.0, true);
const centre = (p: Float64Array, vs: number[]): number[] => {
  const s = [0, 0, 0];
  for (const v of vs) for (let c = 0; c < 3; c++) s[c] += p[v * 3 + c];
  return s.map((x) => x / vs.length);
};

describe('corpse poses lie down (units stage 12)', () => {
  const deaths = ['deathA', 'deathB', 'deathBlast'];

  it('each death clip ends with the spine within 20 degrees of the ground and the head under 0.5 m', () => {
    expect(HEAD.length).toBeGreaterThan(20);
    expect(PELVIS.length).toBeGreaterThan(20);
    for (const name of deaths) {
      const c = json.clips[name];
      expect(c.loop).toBe(false);
      const p = frame(c.start + c.frames - 1);
      const h = centre(p, HEAD);
      const b = centre(p, PELVIS);
      const angle = (Math.atan2(Math.abs(h[1] - b[1]), Math.hypot(h[0] - b[0], h[2] - b[2])) * 180) / Math.PI;
      expect(angle, `${name} spine ${angle.toFixed(1)} deg`).toBeLessThan(20);
      expect(h[1], `${name} head height`).toBeLessThan(0.5);
    }
  });

  it('no vertex of any death end frame (every LOD, kit and rifle included) stands above 0.55 m', () => {
    const { min, max } = json.bounds;
    for (const [li, l] of json.lods.entries()) for (const name of deaths) {
      const c = json.clips[name];
      const f = c.start + c.frames - 1;
      let top = -Infinity;
      for (let v = 0; v < l.vertices; v++) {
        const q = bin.readUInt16LE(l.posOffset + ((f * l.vertices + v) * 3 + 1) * 2);
        top = Math.max(top, min[1] + (q / 65535) * (max[1] - min[1]));
      }
      expect(top, `lod ${li} ${name} top ${top.toFixed(2)} m`).toBeLessThan(0.55);
    }
  });

  it('every seed picks one of those clips (blast or not)', () => {
    for (let seed = 0; seed < 2000; seed++) for (const blast of [false, true]) expect(deaths).toContain(deathClipFor(seed, blast));
  });
});
