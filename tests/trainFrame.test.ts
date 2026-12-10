import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { TrainArt, type TrainLike } from '../src/render/trains/trainArt';
import type { LoaderDeps } from '../src/render/units/assetLoader';

/** A consist asset served from memory (boxes for every level), as tests/trainArt.test.ts does. */
function deps(): LoaderDeps {
  const lods = (n: string): string[] => [`${n}0`, `${n}1`, `${n}2`];
  const desc = {
    kind: 'train', id: 'consist', glb: 'consist.glb', albedo: 'consist.webp', normal: 'consist_n.webp', orm: 'consist_orm.webp', lodPpm: [6, 2.2],
    cars: { loco: { length: 11.5, lods: lods('loco') }, tender: { length: 7, lods: lods('tender') }, van: { length: 8.9, lods: lods('van') }, flat: { length: 8.9, lods: lods('flat') } },
    wrecks: { loco: ['locow0', 'locow1'], van: ['vanw0', 'vanw1'], flat: ['flatw0', 'flatw1'] },
    rig: { driverR: 0.75, axleY: 0.75, crankR: 0.3, rodL: 2.35, chimney: [4.25, 4.05] },
  };
  const files: Record<string, unknown> = { 'x/manifest.json': { version: 1, assets: ['consist'] }, 'x/consist.json': desc };
  const geo = (): THREE.BufferGeometry => {
    const g = new THREE.BoxGeometry(1, 1, 1);
    const n = g.getAttribute('position').count;
    for (const a of ['_part', '_ax', '_ay', '_rad', '_tint']) g.setAttribute(a, new THREE.BufferAttribute(new Float32Array(n), 1));
    return g;
  };
  return {
    fetch: async (u) => ({ ok: u in files, status: u in files ? 200 : 404, json: async () => files[u], arrayBuffer: async () => new ArrayBuffer(0) }),
    meshes: async (_u, names) => names.map(() => geo()),
    texture: async () => new THREE.Texture(),
  };
}

const lines = [[{ x: 0, z: 0 }, { x: 2000, z: 0 }]];
const train = (id: number, x: number): TrainLike => ({ id, owner: 0, pos: { x, z: 0 }, prev: { x, z: 0 }, heading: 0, riders: [] });
/** A worker snapshot: new objects every time, same values unless moved. */
const snapshot = (xs: readonly number[]): TrainLike[] => xs.map((x, i) => train(i + 1, x));

describe('trains per snapshot: work only for what changed', () => {
  it('unchanged snapshots refill nothing; a moving train is the only one re-laid', async () => {
    const art = new TrainArt();
    await art.load(undefined, 'x/', deps());
    expect(art.loaded).toBe(true);
    let bedCalls = 0;
    const bed = (): number => {
      bedCalls++;
      return 0;
    };
    const frame = (xs: readonly number[]): void => art.frame(snapshot(xs), 0.5, 1 / 60, lines, bed, () => '#808080', null);
    frame([300, 600, 900]);
    expect(art.stats.refills).toBe(1);
    expect(art.stats.laid).toBe(3);
    const bedFirst = bedCalls;
    for (let n = 0; n < 15; n++) frame([300, 600, 900]);
    expect(art.stats.refills).toBe(1);
    expect(art.stats.laid).toBe(3);
    expect(bedCalls).toBe(bedFirst);
    // One train moves: one refill, one train re-laid (its cars' bed heights read again), the others reused.
    frame([300, 612, 900]);
    expect(art.stats.refills).toBe(2);
    expect(art.stats.laid).toBe(4);
    expect(bedCalls - bedFirst).toBe(2 * 3);
    // Its cars moved, the others stand where they stood.
    expect(art.posesOf(2)?.[0].x).toBeGreaterThan(art.posesOf(1)?.[0].x ?? 0);
  });
});
