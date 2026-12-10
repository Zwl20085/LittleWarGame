import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { clipSeconds, clipTable, CLIP_INDEX } from '../src/render/units/animClips';
import type { SoldierArt } from '../src/render/units/soldierArt';
import { MEMBER_STRIDE, UnitArt } from '../src/render/units/unitArt';
import { clipsJson } from './fixtures/unitAssets';

const clips = clipTable(clipsJson())!;

/** Records every placed soldier (place, clocks) the art is asked to write. */
function recorder(): SoldierArt & { out: number[][] } {
  const f = {
    out: [] as number[][], clips, fps: 20, stopSeconds: clipSeconds(clips[CLIP_INDEX.stop], 20), variants: {},
    lodAt: () => 2, filled: () => 0, proxyFilled: () => 0,
    pushPlaced: (lod: number, p: Float64Array, scale: number, tr: { t0: Float64Array; rate: Float64Array; cur: Uint8Array }, k: number, variant: number) => {
      f.out.push([lod, ...p, scale, tr.t0[k], tr.rate[k], tr.cur[k], variant]);
    },
  };
  return f as unknown as SoldierArt & { out: number[][] };
}

describe('member buffers (stage 10: no boxed doubles per soldier)', () => {
  it('drawSoldierAt / drawGroupMemberAt write exactly what drawSoldier / drawGroupMember write', () => {
    const a = new UnitArt(new THREE.Group(), '');
    const b = new UnitArt(new THREE.Group(), '');
    const ra = recorder();
    const rb = recorder();
    const buf = new Float64Array(4 * MEMBER_STRIDE);
    const color = new THREE.Color(0.2, 0.4, 0.6);
    for (let frame = 0; frame < 50; frame++) {
      for (const u of [a, b]) u.begin(1 / 60, new THREE.Frustum());
      for (let k = 0; k < 4; k++) {
        const x = 3 + k + frame * 0.07; const z = -2 + k * 0.5; const fc = Math.cos(k + frame * 0.01); const fs = Math.sin(k + frame * 0.01);
        const speed = frame % 20 < 10 ? 1.3 + k * 0.1 : 0; const posture = frame % 7 < 3 ? 'stand' : 'kneel';
        const d = k * MEMBER_STRIDE;
        buf[d] = x; buf[d + 1] = 0.5; buf[d + 2] = z; buf[d + 3] = fc; buf[d + 4] = fs; buf[d + 6] = speed;
        if (frame % 2 === 0) {
          a.drawSoldier(ra, 9, 4, k, x, 0.5, z, fc, fs, posture, speed, frame % 5 === 0, 3, color, 2.9, 17);
          b.drawSoldierAt(rb, 9, 4, k, buf, d, posture, frame % 5 === 0, 3, color, 2.9, 17);
        } else {
          a.drawGroupMember(ra, 9, 4, k, x, 0.5, z, fc, fs, posture, speed, 3, color, 2.9, 17, frame % 5 === 0);
          b.drawGroupMemberAt(rb, 9, 4, k, buf, d, posture, 3, color, 2.9, 17, frame % 5 === 0);
        }
      }
      for (const u of [a, b]) u.end(1 / 60, new THREE.Frustum());
    }
    expect(rb.out.length).toBe(200);
    expect(rb.out).toEqual(ra.out);
  });
});
