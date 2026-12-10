import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { loadTrainAsset } from '../src/render/trains/assetLoader';
import { consistFor, TRAIN_SCALE } from '../src/render/trains/trainArt';
import type { LoaderDeps } from '../src/render/units/assetLoader';
import { layCars, newPoses, findTrack } from '../src/render/trains/consist';
import { addDistance, crankPin, crossheadX, DISTANCE_WRAP, PART, poseVertex, wheelAngle } from '../src/render/trains/kinematics';
import { parseTrainAsset, parseTrainIndex, trainArtEnabled, trainMeshNames, type TrainRig } from '../src/render/trains/manifest';

const RIG: TrainRig = { driverR: 0.75, axleY: 0.75, crankR: 0.3, rodL: 2.35, chimney: [4.25, 4.05] };

function desc(over: Record<string, unknown> = {}): Record<string, unknown> {
  const lods = (n: string): string[] => [`${n}0`, `${n}1`, `${n}2`];
  return {
    kind: 'train', id: 'consist', glb: 'consist.glb', albedo: 'consist.webp', normal: 'consist_n.webp', orm: 'consist_orm.webp', lodPpm: [6, 2.2],
    cars: { loco: { length: 11.5, lods: lods('loco') }, tender: { length: 7, lods: lods('tender') }, van: { length: 8.9, lods: lods('van') }, flat: { length: 8.9, lods: lods('flat') } },
    wrecks: { loco: ['locow0', 'locow1'], van: ['vanw0', 'vanw1'], flat: ['flatw0', 'flatw1'] },
    rig: { driverR: 0.75, axleY: 0.75, crankR: 0.3, rodL: 2.35, chimney: [4.25, 4.05] },
    ...over,
  };
}

describe('train manifest', () => {
  it('parses a well-formed consist and lists every mesh once', () => {
    const a = parseTrainAsset(desc());
    expect(a.cars.loco.length).toBe(11.5);
    expect(a.rig.rodL).toBe(2.35);
    const n = trainMeshNames(a);
    expect(n).toHaveLength(12 + 6);
    expect(new Set(n).size).toBe(n.length);
  });
  it('rejects a level count that does not match the thresholds', () => {
    expect(() => parseTrainAsset(desc({ lodPpm: [6] }))).toThrow(/lods/);
  });
  it('rejects unsafe file names, a missing car and an impossible rig', () => {
    expect(() => parseTrainAsset(desc({ glb: '../x.glb' }))).toThrow(/plain relative/);
    expect(() => parseTrainAsset(desc({ albedo: 'https://x/y.webp' }))).toThrow(/plain relative/);
    const d = desc();
    delete (d.cars as Record<string, unknown>).flat;
    expect(() => parseTrainAsset(d)).toThrow(/cars.flat/);
    expect(() => parseTrainAsset(desc({ rig: { ...RIG, crankR: 0.9 } }))).toThrow(/crankR/);
    expect(() => parseTrainAsset(desc({ rig: { ...RIG, rodL: 0.5 } }))).toThrow(/rodL/);
    expect(() => parseTrainAsset(desc({ lodPpm: [2, 6] }))).toThrow(/descend/);
  });
  it('checks the index version and ids', () => {
    expect(parseTrainIndex({ version: 1, assets: ['consist'] })).toEqual(['consist']);
    expect(() => parseTrainIndex({ version: 2, assets: ['consist'] })).toThrow(/version/);
    expect(() => parseTrainIndex({ version: 1, assets: ['../a'] })).toThrow(/plain asset/);
  });
  it('?trains=old keeps the 4.x train', () => {
    expect(trainArtEnabled('?trains=old')).toBe(false);
    expect(trainArtEnabled('?quick')).toBe(true);
  });
});

describe('running gear kinematics', () => {
  const A: [number, number, number] = [0, 0.75, Math.PI / 2];
  it('a wheel turns once per circumference, top moving forward', () => {
    const r = 0.75;
    const ax: [number, number, number] = [1.7, 0.75, r];
    const [x, y] = poseVertex(PART.wheel, 1.7, 0.75 + r, ax, 2 * Math.PI * r, RIG);
    expect(x).toBeCloseTo(1.7, 6);
    expect(y).toBeCloseTo(0.75 + r, 6);
    const [qx] = poseVertex(PART.wheel, 1.7, 0.75 + r, ax, 0.1, RIG);
    expect(qx).toBeGreaterThan(1.7);
    expect(wheelAngle(1, 0.5)).toBeCloseTo(-2, 9);
  });
  it('the coupling rod stays on the crank pins of every driver', () => {
    for (const d of [0, 0.3, 1.1, 2.9, 4.4]) {
      const a = wheelAngle(d, RIG.driverR);
      for (const dx of [-1.7, 0, 1.7]) {
        // A rod point resting on the pin of the driver at dx.
        const [p0x, p0y] = crankPin(dx, 0.75, RIG.crankR, A[2], 0);
        const [x, y] = poseVertex(PART.rod, p0x, p0y, A, d, RIG);
        const [wx, wy] = crankPin(dx, 0.75, RIG.crankR, A[2], a);
        expect(x).toBeCloseTo(wx, 6);
        expect(y).toBeCloseTo(wy, 6);
        // The pin also turns with its wheel.
        const [kx, ky] = poseVertex(PART.wheel, p0x, p0y, [dx, 0.75, RIG.driverR], d, RIG);
        expect(kx).toBeCloseTo(wx, 6);
        expect(ky).toBeCloseTo(wy, 6);
      }
    }
  });
  it('the main rod stays rigid between the pin and a crosshead on its slide', () => {
    const [p0x, p0y] = crankPin(0, 0.75, RIG.crankR, 0, 0);
    const c0 = crossheadX(p0x, p0y, 0.75, RIG.rodL);
    const mid: [number, number] = [(p0x + c0) / 2, (p0y + 0.75) / 2];
    const B: [number, number, number] = [0, 0.75, 0];
    for (const d of [0.2, 0.9, 1.7, 3.3]) {
      const a = wheelAngle(d, RIG.driverR);
      const [p1x, p1y] = crankPin(0, 0.75, RIG.crankR, 0, a);
      const c1 = crossheadX(p1x, p1y, 0.75, RIG.rodL);
      const pin = poseVertex(PART.mainRod, p0x, p0y, B, d, RIG);
      const head = poseVertex(PART.mainRod, c0, 0.75, B, d, RIG);
      expect(pin[0]).toBeCloseTo(p1x, 6);
      expect(pin[1]).toBeCloseTo(p1y, 6);
      expect(head[0]).toBeCloseTo(c1, 6);
      expect(head[1]).toBeCloseTo(0.75, 6);
      const m = poseVertex(PART.mainRod, mid[0], mid[1], B, d, RIG);
      expect(Math.hypot(m[0] - pin[0], m[1] - pin[1])).toBeCloseTo(RIG.rodL / 2, 6);
      // Crosshead and piston slide with the rod's head.
      const x = poseVertex(PART.crosshead, c0 + 0.3, 0.8, B, d, RIG);
      expect(x[0]).toBeCloseTo(c1 + 0.3, 6);
      expect(x[1]).toBeCloseTo(0.8, 6);
    }
  });
  it('the crosshead stroke is twice the crank radius', () => {
    let lo = Infinity;
    let hi = -Infinity;
    for (let k = 0; k < 360; k++) {
      const [px, py] = crankPin(0, 0.75, RIG.crankR, 0, (k / 360) * Math.PI * 2);
      const c = crossheadX(px, py, 0.75, RIG.rodL);
      lo = Math.min(lo, c);
      hi = Math.max(hi, c);
    }
    expect(hi - lo).toBeCloseTo(2 * RIG.crankR, 2);
  });
  it('body and cargo do not move; distance wraps', () => {
    expect(poseVertex(PART.body, 1, 2, A, 5, RIG)).toEqual([1, 2]);
    expect(poseVertex(PART.cargo, 1, 2, A, 5, RIG)).toEqual([1, 2]);
    expect(addDistance(DISTANCE_WRAP - 1, 3)).toBe(2);
  });
});

describe('cars along the track', () => {
  // An L-shaped line: east 100 m, then north 100 m.
  const line = [{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 100, z: 100 }];
  it('strings cars behind a head running up the line, round the bend', () => {
    const out = newPoses(3);
    // Head 5 m past the corner, running north (+z), heading pi/2.
    const hit = layCars([line], 100, 5, Math.PI / 2, [11.5, 7, 9], null, out);
    expect(hit?.line).toBe(0);
    expect(out[0].fx).toBeCloseTo(100, 6);
    expect(out[0].fz).toBeCloseTo(5, 6);
    // The engine's rear buffer is 6.5 m back along the line: round the corner on the east leg.
    expect(out[0].bx).toBeCloseTo(93.5, 6);
    expect(out[0].bz).toBeCloseTo(0, 6);
    // Following cars on the straight east leg, facing east.
    expect(out[1].heading).toBeCloseTo(0, 6);
    expect(out[2].fx).toBeCloseTo(100 - 6.5 - 7, 6);
  });
  it('a head running down the line has its cars toward the higher end', () => {
    const out = newPoses(1);
    layCars([line], 50, 0, Math.PI, [10], null, out);
    expect(out[0].bx).toBeCloseTo(60, 6);
    expect(out[0].heading).toBeCloseTo(Math.PI, 6);
  });
  it('off the track, cars run straight back along the heading', () => {
    const out = newPoses(2);
    const hit = layCars([line], 50, 50, 0, [10, 10], null, out);
    expect(hit).toBeNull();
    expect(out[1].bx).toBeCloseTo(30, 6);
    expect(out[1].bz).toBeCloseTo(50, 6);
  });
  it('at a terminus the consist slides forward to stand on the rails', () => {
    const out = newPoses(2);
    // Head 4 m from the start of the line, running up it: 16 m of cars would overrun by 12 m.
    layCars([line], 4, 0, 0, [10, 6], null, out);
    expect(out[1].bx).toBeCloseTo(0, 6);
    expect(out[0].fx).toBeCloseTo(16, 6);
  });
  it('at a junction the cars follow the line that meets this one', () => {
    // Line B runs from (0,0) west then north: the train on line A near its start continues onto B.
    const a = [{ x: 0, z: 0 }, { x: 100, z: 0 }];
    const b = [{ x: -50, z: 50 }, { x: -50, z: 0 }, { x: 0.5, z: 0 }];
    const out = newPoses(3);
    layCars([a, b], 10, 0, 0, [20, 30, 20], null, out);
    // 20 m back from x 10 is x -10 on line B; 50 m back x -40; 70 m back is round B's corner, 10 m up it.
    expect(out[0].bx).toBeCloseTo(-10, 0);
    expect(out[1].bx).toBeCloseTo(-40, 0);
    expect(out[2].bx).toBeCloseTo(-50, 1);
    expect(out[2].bz).toBeCloseTo(10, 0);
  });
  it('a remembered hit is reused when still on it', () => {
    const h = findTrack([line], 100, 50, null);
    expect(h?.seg).toBe(1);
    const h2 = findTrack([line], 100, 51, h);
    expect(h2?.seg).toBe(1);
  });
});

describe('train asset fallback', () => {
  const geo = (): THREE.BufferGeometry => {
    const g = new THREE.BoxGeometry(1, 1, 1);
    const n = g.getAttribute('position').count;
    for (const a of ['_part', '_ax', '_ay', '_rad', '_tint']) g.setAttribute(a, new THREE.BufferAttribute(new Float32Array(n), 1));
    return g;
  };
  const deps = (failTexture: boolean): LoaderDeps => {
    const files: Record<string, unknown> = { 'x/manifest.json': { version: 1, assets: ['consist'] }, 'x/consist.json': desc() };
    return {
      fetch: async (u) => ({ ok: u in files, status: u in files ? 200 : 404, json: async () => files[u], arrayBuffer: async () => new ArrayBuffer(0) }),
      meshes: async (_u, names) => names.map(() => geo()),
      texture: async (u) => {
        if (failTexture && u.endsWith('_orm.webp')) throw new Error(`${u}: 404`);
        return new THREE.Texture();
      },
    };
  };
  it('loads every car and wreck level', async () => {
    const t = await loadTrainAsset('x/', deps(false));
    expect(t.cars.loco).toHaveLength(3);
    expect(t.wrecks.van).toHaveLength(2);
    expect(t.cars.loco[0].getAttribute('aPart')).toBeTruthy();
  });
  it('a missing map rejects the whole consist (the 4.x train stays)', async () => {
    await expect(loadTrainAsset('x/', deps(true))).rejects.toThrow(/orm/);
  });
});

describe('consist by load', () => {
  it('three cars: the flat wagon with its load while troops ride, else the van', () => {
    expect(consistFor(true)).toEqual(['loco', 'tender', 'flat']);
    expect(consistFor(false)).toEqual(['loco', 'tender', 'van']);
    // At 1.75x: (11.5 + 7.0 + 8.9) x 1.75 = 47.95 m, the worst-case terminus slide.
    expect((11.5 + 7 + 8.9) * TRAIN_SCALE).toBeCloseTo(47.95, 2);
  });
});
