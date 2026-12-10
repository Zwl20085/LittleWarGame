import { describe, expect, it } from 'vitest';
import {
  advanceClip, AnimTracks, CLIP_INDEX, CLIP_NAMES, chooseClip, clipElapsed, clipRate, clipSeconds, clipTable, nextClip, updateTrack, type PoseInput,
} from '../src/render/units/animClips';
import { clipsJson } from './fixtures/unitAssets';

const clips = clipTable(clipsJson())!;
const fps = 20;
const src = { clips, fps, stopSeconds: clipSeconds(clips[CLIP_INDEX.stop], fps) };

/** The stage-6 per-soldier clip step (UnitArt.drawIn before the fast path): the reference. */
function reference(tr: AnimTracks, k: number, now: number, p: PoseInput, idle: number, restRate: number, scale: number, offset: number): void {
  const cur = tr.cur[k];
  const name = nextClip(cur === 255 ? null : CLIP_NAMES[cur], chooseClip(p), cur === 255 ? 0 : clipElapsed(tr, k, now), src.stopSeconds);
  const clip = name === 'idle' ? idle : CLIP_INDEX[name];
  const def = clips[clip];
  const rate = def.stride > 0 ? clipRate(def, fps, p.speed, scale) : restRate;
  updateTrack(tr, k, clip, clips, fps, now, rate, offset);
}

function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const POSTURES: PoseInput['posture'][] = ['stand', 'kneel', 'prone', 'serve', 'load', 'lean', 'point', 'slung'];

describe('per-soldier clip step with the unchanged-input fast path (stage 7)', () => {
  it('gives exactly the reference clocks over 20,000 random frames (holds, stops, walks, runs, postures, firing)', () => {
    const r = rng(11);
    const n = 6;
    const a = new AnimTracks(n);
    const b = new AnimTracks(n);
    const pose: { speed: number; posture: PoseInput['posture']; firing: boolean }[] = Array.from({ length: n }, () => ({ speed: 0, posture: 'stand', firing: false }));
    let now = 100;
    for (let step = 0; step < 20000; step++) {
      now += 1 / 60 + (r() < 0.02 ? r() * 2 : 0);
      for (let k = 0; k < n; k++) {
        const q = pose[k];
        // Inputs mostly hold; sometimes change band, posture or firing; speeds drift.
        if (r() < 0.03) q.posture = POSTURES[Math.floor(r() * POSTURES.length)];
        if (r() < 0.03) q.firing = !q.firing;
        if (r() < 0.04) q.speed = [0, 0.2, 1.2, 2.5, 4.5][Math.floor(r() * 5)];
        else if (q.speed > 0.3) q.speed *= 0.98 + r() * 0.04;
        const idle = CLIP_INDEX[(['idle', 'idleSlung', 'idleScan'] as const)[k % 3]];
        const rest = 0.85 + (k % 4) * 0.1;
        const offset = (k * 0.381966) % 1;
        reference(a, k, now, q, idle, rest, 2.9, offset);
        advanceClip(src, b, k, now, q, idle, rest, 2.9, offset);
        expect(b.cur[k]).toBe(a.cur[k]);
        expect(b.prev[k]).toBe(a.prev[k]);
        expect(b.t0[k]).toBe(a.t0[k]);
        expect(b.rate[k]).toBe(a.rate[k]);
        expect(b.prevT0[k]).toBe(a.prevT0[k]);
        expect(b.prevRate[k]).toBe(a.prevRate[k]);
        expect(b.tSwitch[k]).toBe(a.tSwitch[k]);
      }
    }
  });
});
