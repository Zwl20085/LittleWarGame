import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/sim/mapgen';
import { Terrain } from '../src/sim/terrain';
import type { Fort } from '../src/sim/types';
import { FieldWorks } from '../src/render/fieldWorks';

const terrain = new Terrain(generateMap({ seed: 7, factions: 4, size: 'medium' }));

/** A worker snapshot: new records every time; trench 1 is being dug (progress `p`), wall 21 built. */
function snapshot(p: number, wallP = 1): Fort[] {
  const out: Fort[] = [];
  for (let i = 0; i < 20; i++) {
    const x = 500 + (i % 5) * 120;
    const z = 600 + Math.floor(i / 5) * 120;
    out.push({ id: i + 1, kind: 'trench', pos: { x, z }, start: { x: x - 40, z }, end: { x: x + 40, z }, facing: Math.PI / 2, progress: i === 0 ? p : 1, hp: 500, maxHp: 500, owner: i % 4 } as unknown as Fort);
  }
  for (let i = 0; i < 5; i++) {
    const x = 500 + i * 60;
    out.push({ id: 21 + i, kind: 'sandbag', pos: { x, z: 1200 }, start: { x: x - 7, z: 1200 }, end: { x: x + 7, z: 1200 }, facing: 0, progress: i === 0 ? wallP : 1, hp: 300, maxHp: 300, owner: 1 } as unknown as Fort);
  }
  return out;
}

describe('field works per snapshot: work only for what changed', () => {
  it('unchanged snapshots rebuild nothing; a growing trench is the only work laid again', () => {
    const fw = new FieldWorks(terrain, () => '#808080');
    fw.sync(snapshot(0.3), 0);
    expect(fw.stats.rebuilds).toBe(1);
    expect(fw.stats.laid).toBe(25);
    expect(fw.stats.earthFlushes).toBe(1);
    for (let n = 0; n < 15; n++) fw.sync(snapshot(0.3), n * 0.07);
    expect(fw.stats.rebuilds).toBe(1);
    expect(fw.stats.laid).toBe(25);
    // The trench is dug a step further: one rebuild, one work laid, its earth swept again.
    fw.sync(snapshot(0.6), 1.2);
    expect(fw.stats.rebuilds).toBe(2);
    expect(fw.stats.laid).toBe(26);
    expect(fw.stats.earthFlushes).toBe(2);
    // A sandbag wall grows: one work laid, and the merged trench earth is not rebuilt.
    fw.sync(snapshot(0.6, 0.5), 1.3);
    expect(fw.stats.laid).toBe(27);
    expect(fw.stats.earthFlushes).toBe(2);
  });

  it('instance uploads: a rebuild with nothing changed uploads 0 bytes; one changed work uploads only its instances', () => {
    const fw = new FieldWorks(terrain, (o) => ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#00ffff'][o]);
    fw.sync(snapshot(0.3), 0);
    const first = fw.takeUploadBytes();
    expect(first).toBeGreaterThan(0);
    // A forced rebuild (the snapshot signature changed for nothing the works draw): every work replayed, nothing uploaded.
    (fw as unknown as { sig: number }).sig = NaN;
    fw.sync(snapshot(0.3), 0.1);
    expect(fw.stats.rebuilds).toBe(2);
    expect(fw.takeUploadBytes()).toBe(0);
    // The last wall changes hands: only its instances (19 floats each) upload.
    const s = snapshot(0.3);
    (s[24] as unknown as { owner: number }).owner = 4;
    fw.sync(s, 0.2);
    const one = fw.takeUploadBytes();
    expect(one).toBeGreaterThan(0);
    expect(one % 76).toBe(0);
    expect(one).toBeLessThan(first / 10);
  });

  it('instance uploads: a trench being dug moves to the end once, then each step uploads only its own instances', () => {
    const fw = new FieldWorks(terrain, () => '#808080');
    fw.sync(snapshot(0.1), 0);
    const first = fw.takeUploadBytes();
    // First step: trench 1 leaves the front of the order (a one-time shift of the works after it).
    fw.sync(snapshot(0.3), 1);
    fw.takeUploadBytes();
    const steps: number[] = [];
    for (const p of [0.5, 0.7, 0.9]) {
      fw.sync(snapshot(p), 2 + p);
      steps.push(fw.takeUploadBytes());
    }
    for (const b of steps) {
      expect(b).toBeGreaterThan(0);
      expect(b).toBeLessThan(first / 8);
    }
  });
});
