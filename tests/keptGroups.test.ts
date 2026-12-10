import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { UnitArt } from '../src/render/units/unitArt';
import type { SoldierArt } from '../src/render/units/soldierArt';

/** The SoldierArt surface the group freeze uses, counting kept and released slots. */
function fakeSoldiers(): SoldierArt & { kept: number; released: number; level: number } {
  const f = {
    kept: 0, released: 0, level: 0,
    lodAt: () => f.level,
    filled: () => 0,
    proxyFilled: () => 0,
    keepGroup: (lod: number, _s: number, _p: number, n: number) => { f.kept += n; return { lod, n }; },
    releaseGroup: (g: { n: number }) => { f.released += g.n; },
  };
  return f as unknown as SoldierArt & { kept: number; released: number; level: number };
}

/** One frame of a 4-man group: reuse it if its key still holds, else (re)draw and freeze it. */
function frame(a: UnitArt, s: SoldierArt, key: number, draw = true, n = 4): boolean {
  a.begin(1 / 60, new THREE.Frustum());
  let reused = false;
  if (draw) {
    a.squadLod(s, 7, 4, 0, 0, 0);
    reused = a.reuseGroup(s, 7, n, key);
    if (!reused) {
      const start = a.groupStart(s, 7, 4, 0, 0, 0);
      a.freezeGroup(s, 7, n, key, start);
    }
  }
  a.end(1 / 60, new THREE.Frustum());
  return reused;
}

describe('kept soldier groups (stage 6)', () => {
  it('keeps a group once its key held for two draws, wakes it the same frame its key changes, frees it when not drawn', () => {
    const a = new UnitArt(new THREE.Group());
    const s = fakeSoldiers();
    // First sight: drawn, not kept yet (stage 7: a key must hold from one draw to the next).
    expect(frame(a, s, 1)).toBe(false);
    expect(s.kept).toBe(0);
    // Same key again: drawn and kept.
    expect(frame(a, s, 1)).toBe(false);
    expect(s.kept).toBe(4);
    expect(frame(a, s, 1)).toBe(true);
    expect(frame(a, s, 1)).toBe(true);
    // A soldier moves (the squad key changes): woken and redrawn this frame, old slots freed.
    expect(frame(a, s, 2)).toBe(false);
    expect(s.released).toBe(4);
    expect(s.kept).toBe(4);
    expect(frame(a, s, 2)).toBe(false);
    expect(s.kept).toBe(8);
    // A casualty (n changes): woken the same frame.
    expect(frame(a, s, 2, true, 3)).toBe(false);
    expect(s.released).toBe(8);
    expect(frame(a, s, 2, true, 3)).toBe(false);
    expect(s.kept).toBe(11);
    // Leaves the view (not drawn): its slots are freed at that frame's end.
    frame(a, s, 2, false);
    expect(s.released).toBe(11);
    expect(frame(a, s, 2, true, 3)).toBe(false);
  });

  it('never keeps a group whose key changes every frame (no keep / release churn)', () => {
    const a = new UnitArt(new THREE.Group());
    const s = fakeSoldiers();
    for (let i = 0; i < 20; i++) expect(frame(a, s, 100 + i)).toBe(false);
    expect(s.kept).toBe(0);
    expect(s.released).toBe(0);
  });

  it('wakes on a level-of-detail change and frees on death (forget)', () => {
    const a = new UnitArt(new THREE.Group());
    const s = fakeSoldiers();
    frame(a, s, 5);
    frame(a, s, 5);
    expect(frame(a, s, 5)).toBe(true);
    s.level = 1;
    a.setView(new THREE.PerspectiveCamera().translateX(500), 2, 400);
    expect(frame(a, s, 5)).toBe(false);
    expect(s.released).toBe(4);
    // Kept again at the new level once it repeats there.
    expect(frame(a, s, 5)).toBe(false);
    expect(s.kept).toBe(8);
    a.forget(7);
    expect(s.released).toBe(8);
  });
});

describe('kept groups and the per-frame shadow switch (stage 6)', () => {
  it('stay kept when the renderer re-sends the same soldier-shadow state every frame, wake on a change', () => {
    const a = new UnitArt(new THREE.Group());
    const s = fakeSoldiers();
    frame(a, s, 3);
    frame(a, s, 3);
    for (let i = 0; i < 5; i++) {
      a.setSoldierShadows(true);
      expect(frame(a, s, 3)).toBe(true);
    }
    expect(s.released).toBe(0);
    a.setSoldierShadows(false);
    expect(s.released).toBe(4);
    expect(frame(a, s, 3)).toBe(false);
    a.setSoldierShadows(false);
    expect(frame(a, s, 3)).toBe(true);
    expect(s.released).toBe(4);
  });
});
