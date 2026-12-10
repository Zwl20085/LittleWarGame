import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { clipSeconds, clipTable, CLIP_INDEX } from '../src/render/units/animClips';
import type { SoldierArt } from '../src/render/units/soldierArt';
import { halfRateFor } from '../src/render/units/squadView';
import { HALF_LOD, UnitArt, type HalfMode } from '../src/render/units/unitArt';
import { clipsJson } from './fixtures/unitAssets';

const clips = clipTable(clipsJson())!;

/** The SoldierArt surface of the half-rate path, counting what is written. */
function fakeSoldiers(): SoldierArt & { pushed: number; rewritten: number[]; kept: number; released: number; level: number } {
  const f = {
    pushed: 0, rewritten: [] as number[], kept: 0, released: 0, level: HALF_LOD,
    clips, fps: 20, stopSeconds: clipSeconds(clips[CLIP_INDEX.stop], 20), variants: {},
    lodAt: () => f.level,
    filled: () => 0,
    proxyFilled: () => 0,
    pushPlaced: () => { f.pushed++; },
    rewritePlaceAt: (_l: unknown, i: number) => { f.rewritten.push(i); }, rewriteClocksAt: () => undefined,
    keepGroup: (lod: number, start: number, _p: number, n: number) => {
      f.kept += n;
      return { layer: { lod }, main: Array.from({ length: n }, (_, k) => ({ index: start + k })), proxyLayer: null, proxy: [] };
    },
    releaseGroup: (g: { main: unknown[] }) => { f.released += g.main.length; },
  };
  return f as unknown as SoldierArt & { pushed: number; rewritten: number[]; kept: number; released: number; level: number };
}

const color = new THREE.Color(1, 0, 0);

/** One frame of a 3-man walking squad on the half-rate path (as squadView.drawHalfRate). */
function frame(a: UnitArt, s: SoldierArt, ids: number[], key = 0, n = 3): HalfMode[] {
  a.begin(1 / 60, new THREE.Frustum());
  const modes: HalfMode[] = [];
  for (const id of ids) {
    a.squadLod(s, id, n, id * 10, 0, 0);
    const mode = a.halfStep(s, id, n, key);
    modes.push(mode);
    if (mode === 'rewrite') for (let k = 0; k < n; k++) a.rewriteMember(s, id, n, k, k, 0, 0, 1, 0, 'stand', 1.4, 1, color, 2.9, 5);
    else if (mode === 'draw') {
      const start = a.groupStart(s, id, n, id * 10, 0, 0);
      for (let k = 0; k < n; k++) a.drawGroupMember(s, id, n, k, k, 0, 0, 1, 0, 'stand', 1.4, 1, color, 2.9, 5);
      a.keepHalf(s, id, n, key, start);
    }
  }
  a.end(1 / 60, new THREE.Frustum());
  return modes;
}

describe('half-rate distant squads (stage 9)', () => {
  it('is used only with the switch on, the war running, at level HALF_LOD or coarser, not selected', () => {
    expect(halfRateFor(true, 1 / 60, HALF_LOD, false)).toBe(true);
    expect(halfRateFor(true, 1 / 60, HALF_LOD + 1, false)).toBe(true);
    expect(halfRateFor(false, 1 / 60, HALF_LOD, false)).toBe(false);
    expect(halfRateFor(true, 0, HALF_LOD, false)).toBe(false);
    expect(halfRateFor(true, 1 / 60, HALF_LOD - 1, false)).toBe(false);
    expect(halfRateFor(true, 1 / 60, HALF_LOD, true)).toBe(false);
    expect(new UnitArt(new THREE.Group(), '?quick&unithalf=off').halfRate).toBe(false);
    expect(new UnitArt(new THREE.Group(), '?quick').halfRate).toBe(true);
  });

  it('staggers squads by id: after the first draw each alternates rewrite / skip, odd and even ids in opposite frames', () => {
    const a = new UnitArt(new THREE.Group(), '');
    const s = fakeSoldiers();
    expect(frame(a, s, [7, 8])).toEqual(['draw', 'draw']);
    const seen: HalfMode[][] = [];
    for (let i = 0; i < 6; i++) seen.push(frame(a, s, [7, 8]));
    for (const [m7, m8] of seen) {
      expect(m7).not.toBe('draw');
      expect(m8).not.toBe('draw');
      expect(m7).not.toBe(m8);
    }
    expect(seen.map((m) => m[0])).toEqual(['rewrite', 'skip', 'rewrite', 'skip', 'rewrite', 'skip'].map((_, i) => (seen[0][0] === 'rewrite') === (i % 2 === 0) ? 'rewrite' : 'skip'));
    // Each squad's work is half the frames: 3 rewrites of 3 men over 6 frames.
    expect(s.rewritten.length).toBe(2 * 3 * 3);
    expect(s.released).toBe(0);
  });

  it('a skipped frame packs nothing: no push, no rewrite, the kept slots stay', () => {
    const a = new UnitArt(new THREE.Group(), '');
    const s = fakeSoldiers();
    frame(a, s, [7]);
    let skipped = 0;
    for (let i = 0; i < 4; i++) {
      const pushed = s.pushed;
      const rewritten = s.rewritten.length;
      const [m] = frame(a, s, [7]);
      if (m === 'skip') {
        skipped++;
        expect(s.pushed).toBe(pushed);
        expect(s.rewritten.length).toBe(rewritten);
      }
    }
    expect(skipped).toBe(2);
    expect(s.released).toBe(0);
  });

  it('updates the same frame on a level change, a casualty, firing starting, a squad seen again; frees when not drawn', () => {
    const a = new UnitArt(new THREE.Group(), '');
    const s = fakeSoldiers();
    frame(a, s, [7]);
    frame(a, s, [7]);
    // Level change (coarser): drawn fresh at the new level, old slots freed.
    s.level = HALF_LOD + 1;
    a.setView(new THREE.PerspectiveCamera().translateX(500), 2, 400);
    expect(frame(a, s, [7])).toEqual(['draw']);
    expect(s.released).toBe(3);
    // Casualty.
    expect(frame(a, s, [7], 0, 2)).toEqual(['draw']);
    expect(s.released).toBe(6);
    // Firing starts (key).
    expect(frame(a, s, [7], 1, 2)).toEqual(['draw']);
    expect(s.released).toBe(8);
    // Not drawn for a frame (culled): freed at that frame's end; seen again: drawn fresh.
    a.begin(1 / 60, new THREE.Frustum());
    a.end(1 / 60, new THREE.Frustum());
    expect(s.released).toBe(10);
    expect(frame(a, s, [7], 1, 2)).toEqual(['draw']);
  });

  it('a half-rate squad that stops or is drawn the full way (selected, near) leaves the half path at once', () => {
    const a = new UnitArt(new THREE.Group(), '');
    const s = fakeSoldiers();
    frame(a, s, [7]);
    // Stopped: the settled-group reuse never takes a half group, the caller redraws.
    a.begin(1 / 60, new THREE.Frustum());
    a.squadLod(s, 7, 3, 70, 0, 0);
    expect(a.reuseGroup(s, 7, 3, 0)).toBe(false);
    expect(s.released).toBe(3);
    a.end(1 / 60, new THREE.Frustum());
    // Drawn soldier by soldier (full rate): the kept half group is freed.
    frame(a, s, [7]);
    a.begin(1 / 60, new THREE.Frustum());
    a.drawSoldier(s, 7, 3, 0, 0, 0, 0, 1, 0, 'stand', 1.4, false, 1, color, 2.9, 5);
    expect(s.released).toBe(6);
    a.end(1 / 60, new THREE.Frustum());
  });
});
