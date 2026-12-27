import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { addBay } from '../src/sim/fieldworks';
import { FIELDWORKS_TABLE } from '../src/sim/fieldworksTable';
import type { Fort, Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';
import { CUT } from '../src/render/fieldWorksBays';
import { CUT_FLOOR, cutLateral, sweepCut } from '../src/render/trenchCut';
import { sameStamp, STAMP_SIZE, stampUnit } from '../src/render/units/unitStamp';
import type { UnitView } from '../src/render/units/unitView';
import { bayFacingFor, layBay, TRENCH_POSE, trenchIndex, trenchToken, type TrenchIndex } from '../src/render/trenchPose';

/** 5.1 squads drawn along the floor of the bay chain they stand in (render/trenchPose.ts). */
const data = loadGameData();
const T = FIELDWORKS_TABLE;
/** Traverse offset of the bay vertices (m): the zig-zag (fieldworksTable trace.traverseM). */
const AMP = T.trace.traverseM;
const BAYS = 6;

/** A finished zig-zag chain of BAYS bays along +x, enemy toward +z (facing PI/2); no squad halted on it. */
function world(): { w: World; verts: { x: number; z: number }[]; bays: Fort[] } {
  const w = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1 }).world;
  const hq = w.hqPos(0);
  const verts = Array.from({ length: BAYS + 1 }, (_, k) => ({ x: hq.x - 100 + k * T.bayM, z: hq.z - 160 + (k === 0 || k === BAYS ? 0 : k % 2 ? AMP : -AMP) }));
  const bays = verts.slice(1).map((e, k) => addBay(w, 0, verts[k], e, Math.PI / 2));
  for (const f of bays) f.progress = 1;
  // Park every unit far away and moving: no one stands in the chain unless a test puts him there.
  for (const u of w.aliveUnits) u.moving = true;
  w.tick++;
  return { w, verts, bays };
}

/** Halt infantry unit number `nth` at the middle of bay b (offset `back` m to the rear). */
function halt(w: World, nth: number, b: Fort, back = 0): Unit {
  const u = w.aliveUnits.filter((q) => q.def.kind === 'infantry' && !q.mounted && q.ridingTankId == null)[nth];
  u.pos.x = (b.start!.x + b.end!.x) / 2;
  u.pos.z = (b.start!.z + b.end!.z) / 2 - back;
  u.moving = false;
  w.tick++;
  return u;
}

/** Signed lateral (toward the enemy, +z side of the chain) of p from the nearest bay axis, and that bay. */
function lateral(bays: readonly Fort[], x: number, z: number): { lat: number; bay: number } {
  let best = { d: Infinity, lat: 0, bay: -1 };
  bays.forEach((f, i) => {
    const vx = f.end!.x - f.start!.x;
    const vz = f.end!.z - f.start!.z;
    const l = Math.hypot(vx, vz);
    const t = Math.max(0, Math.min(1, ((x - f.start!.x) * vx + (z - f.start!.z) * vz) / (l * l)));
    const dx = x - f.start!.x - vx * t;
    const dz = z - f.start!.z - vz * t;
    const d = Math.hypot(dx, dz);
    // Left normal (-vz, vx) points to +z here: the enemy side.
    if (d < best.d) best = { d, lat: (dx * -vz + dz * vx) / l, bay: i };
  });
  return { lat: best.lat, bay: best.bay };
}

function lay(ix: TrenchIndex, u: Unit, n: number): { out: Float64Array; bay: number } {
  const out = new Float64Array(n * 2);
  return { out, bay: layBay(ix, u.pos.x, u.pos.z, u.id, n, u.vseed, out, 0) };
}

/**
 * The drawn floor band of the same chain, read off sweepCut's own vertices: the distinct lateral
 * offsets of the ring at a bay's middle, rear toe → front toe (profile points 3 and 4 are the floor).
 */
function drawnFloor(verts: readonly { x: number; z: number }[]): { rear: number; front: number } {
  const path: number[] = [];
  for (const v of verts) path.push(v.x, v.z);
  // Bay 0 runs from verts[0] to verts[1]: a ring at its middle (subdivided as fieldWorks.sweepChain).
  const mid = [(verts[0].x + verts[1].x) / 2, (verts[0].z + verts[1].z) / 2];
  const p = [verts[0].x, verts[0].z, mid[0], mid[1], verts[1].x, verts[1].z, ...path.slice(4)];
  const a = sweepCut(p, p.map(() => 1).slice(0, p.length / 2), 1, () => 0, CUT.lateral, 1);
  const vx = verts[1].x - verts[0].x;
  const vz = verts[1].z - verts[0].z;
  const l = Math.hypot(vx, vz);
  const lats = new Set<number>();
  for (let i = 0; i < a.pos.length; i += 3) {
    const t = ((a.pos[i] - verts[0].x) * vx + (a.pos[i + 2] - verts[0].z) * vz) / (l * l);
    if (Math.abs(t - 0.5) > 5e-5) continue; // (float32 places: about 2e-4 m at 3 km from the corner of the map)
    lats.add(Math.round((((a.pos[i] - verts[0].x) * -vz + (a.pos[i + 2] - verts[0].z) * vx) / l) * 1e3) / 1e3);
  }
  const s = [...lats].sort((x, y) => x - y);
  expect(s.length).toBe(11);
  return { rear: s[3], front: s[4] };
}

describe('layBay: on the drawn floor', () => {
  it('puts every man on the floor band sweepCut draws for the same chain, following the zig-zag', () => {
    const { w, verts, bays } = world();
    const floor = drawnFloor(verts);
    // The floor the men are laid on is the one drawn (same profile points, same scale).
    // (sweepCut writes Float32 world positions; drawnFloor rounds them to the millimetre.)
    expect(cutLateral(CUT_FLOOR.centreL, 1, CUT.lateral)).toBeCloseTo((floor.rear + floor.front) / 2, 2);
    const u = halt(w, 0, bays[2], 2);
    const ix = trenchIndex(w)!;
    const { out, bay } = lay(ix, u, 8);
    expect(bay).toBeGreaterThanOrEqual(0);
    const seen = new Set<number>();
    for (let k = 0; k < 8; k++) {
      const m = lateral(bays, out[k * 2], out[k * 2 + 1]);
      seen.add(m.bay);
      expect(m.lat).toBeGreaterThanOrEqual(floor.rear);
      expect(m.lat).toBeLessThanOrEqual(floor.front);
      // The front row stands at the fire step (against the enemy-side parapet), inside the floor band.
      expect(Math.abs(m.lat - cutLateral(CUT_FLOOR.fireStepL, 1, CUT.lateral))).toBeLessThanOrEqual(TRENCH_POSE.jitterLatM + 1e-9);
    }
    // 8 men at ~3 m run past one bay: they follow the chain into the neighbouring bays.
    expect(seen.size).toBeGreaterThanOrEqual(2);
  });

  it('spaces the men about stepM apart along the chain', () => {
    const { w, bays } = world();
    const u = halt(w, 0, bays[2]);
    const { out } = lay(trenchIndex(w)!, u, 8);
    for (let k = 1; k < 8; k++) {
      const d = Math.hypot(out[k * 2] - out[k * 2 - 2], out[k * 2 + 1] - out[k * 2 - 1]);
      expect(d).toBeGreaterThan(TRENCH_POSE.stepM - 2 * TRENCH_POSE.jitterAlongM - 0.25);
      expect(d).toBeLessThan(TRENCH_POSE.stepM + 2 * TRENCH_POSE.jitterAlongM + 1e-6);
    }
  });
});

describe('layBay: sharing the chain', () => {
  it('keeps out of bays other squads stand in, and puts the overflow in a second row on the rear side of the floor', () => {
    const { w, verts, bays } = world();
    const floor = drawnFloor(verts);
    const u = halt(w, 0, bays[2]);
    halt(w, 1, bays[1]);
    halt(w, 2, bays[3]);
    const n = 8;
    const { out } = lay(trenchIndex(w)!, u, n);
    const len = Math.hypot(bays[2].end!.x - bays[2].start!.x, bays[2].end!.z - bays[2].start!.z);
    const cap = Math.floor(len / TRENCH_POSE.stepM) + 1;
    const rear = cutLateral(CUT_FLOOR.rearL, 1, CUT.lateral);
    let second = 0;
    for (let k = 0; k < n; k++) {
      const m = lateral(bays, out[k * 2], out[k * 2 + 1]);
      expect(m.bay).toBe(2);
      // Never on the bank: every man is on the floor band (second row on its rear edge).
      expect(m.lat).toBeGreaterThanOrEqual(floor.rear - TRENCH_POSE.jitterLatM - 1e-9);
      expect(m.lat).toBeLessThanOrEqual(floor.front);
      if (Math.abs(m.lat - rear) <= TRENCH_POSE.jitterLatM + 1e-9) second++;
    }
    expect(second).toBe(n - cap);
  });

  it('shares a free bay between two squads at its middle', () => {
    const { w, bays } = world();
    const a = halt(w, 0, bays[1]);
    const b = halt(w, 1, bays[3]);
    const ix = trenchIndex(w)!;
    const la = lay(ix, a, 8).out;
    const lb = lay(ix, b, 8).out;
    const mid = (bays[2].start!.x + bays[2].end!.x) / 2;
    for (let k = 0; k < 8; k++) {
      expect(la[k * 2]).toBeLessThanOrEqual(mid + 0.1);
      expect(lb[k * 2]).toBeGreaterThanOrEqual(mid - 0.1);
    }
  });

  it('is -1 beside the bay and on a bay that is not finished', () => {
    const { w, bays } = world();
    const u = halt(w, 0, bays[2]);
    u.pos.z += T.inTrenchM + 0.5;
    w.tick++;
    expect(lay(trenchIndex(w)!, u, 8).bay).toBe(-1);
    u.pos.z -= T.inTrenchM + 0.5;
    bays[2].progress = 0.6;
    w.tick++;
    expect(lay(trenchIndex(w)!, u, 8).bay).toBe(-1);
  });
});

describe('facing and token', () => {
  it('faces the bay enemy side; a captured bay faces the other way', () => {
    const { w, bays } = world();
    const u = halt(w, 0, bays[2]);
    const ix = trenchIndex(w)!;
    const i = lay(ix, u, 4).bay;
    expect(bayFacingFor(ix, i, 0)).toBeCloseTo(Math.PI / 2);
    expect(bayFacingFor(ix, i, 1)).toBeCloseTo(Math.PI * 1.5);
  });

  it('changes when a bay is finished or a squad halts in one, holds otherwise', () => {
    const { w, bays } = world();
    bays[4].progress = 0.6;
    w.tick++;
    const t0 = trenchToken(w);
    w.tick++;
    expect(trenchToken(w)).toBe(t0);
    bays[4].progress = 1;
    w.tick++;
    const t1 = trenchToken(w);
    expect(t1).not.toBe(t0);
    halt(w, 0, bays[2]);
    const t2 = trenchToken(w);
    expect(t2).not.toBe(t1);
    w.tick++;
    expect(trenchToken(w)).toBe(t2);
  });
});

describe('unit stamp', () => {
  it('a halted squad is drawn again when the bay under it is finished (its stamp carries the trench token)', () => {
    const { w, bays } = world();
    bays[2].progress = 0.6;
    const u = halt(w, 0, bays[2]);
    const v = { x: u.pos.x, z: u.pos.z, heading: 0, turretYaw: 0, turretRel: 0, visible: true, onScreen: true, spd: 0, still: 5, recoil: 0, y: 0, settled: true, spec: { body: null, turret: null } } as unknown as UnitView;
    const f = { showSoldiers: true, showBlobs: false, soldierShadows: false, base: 0 };
    const a = new Float64Array(STAMP_SIZE);
    const b = new Float64Array(STAMP_SIZE);
    stampUnit(v, u, w, f, 0, false, a);
    w.tick++;
    stampUnit(v, u, w, f, 0, false, b);
    expect(sameStamp(a, b)).toBe(true);
    bays[2].progress = 1;
    w.tick++;
    stampUnit(v, u, w, f, 0, false, b);
    expect(sameStamp(a, b)).toBe(false);
  });
});
