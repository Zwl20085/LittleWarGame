import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { assignJob, jobOf, jobRank } from '../src/sim/structures';
import { assignBuilders, isLabourSite, planStructures } from '../src/sim/fortplans';
import { addBay, isBay, startTracedLine } from '../src/sim/fieldworks';
import { addSuppression } from '../src/sim/damage';
import { issueFrontOrder } from '../src/sim/fronts';
import { refreshTrenchSlot } from '../src/sim/trenchSlots';
import type { V2 } from '../src/sim/vec';
import { FIELDWORKS_TABLE } from '../src/sim/fieldworksTable';
import { CELL } from '../src/sim/trenchLine';
import { worldLineProbe } from '../src/sim/trenchProbe';
import { HOME } from '../src/sim/homeguard';
import type { Fort } from '../src/sim/types';
import { dist } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 fieldworks: engineer job priority, traced capital line, labour detachments. */
const data = loadGameData();

/**
 * 5.1 (coordinator: a holding front digs on its slot line): give front `s` `n` rifle squads whose
 * slots stand in a row across `facing` through `c`, `gap` m apart (the line digLineOf traces).
 */
function slotRow(w: World, frontIdx: number, c: V2, facing: number, n = 8, gap = 30): void {
  const s = w.factions[0].fronts[frontIdx];
  const ux = -Math.sin(facing);
  const uz = Math.cos(facing);
  const slots: Record<number, V2> = {};
  for (let i = 0; i < n; i++) {
    const t = (i - (n - 1) / 2) * gap;
    const p = { x: c.x + ux * t, z: c.z + uz * t };
    const u = w.spawnUnit(0, 'infantry', p, s.id);
    slots[u.id] = p;
  }
  s.slots = slots;
}

function smallWorld(seed = 7): World {
  return createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed, difficulty: 'normal', playerSlot: 0, armyScale: 1 }).world;
}

describe('engineer job priority', () => {
  it('a higher-priority job takes an engineer off rear work, never the other way', () => {
    const w = smallWorld();
    const hq = w.hqPos(0);
    const eng = w.spawnUnit(0, 'engineer', { x: hq.x + 30, z: hq.z }, 0);
    const rear = addBay(w, 0, { x: hq.x + 300, z: hq.z }, { x: hq.x + 312.5, z: hq.z }, 0);
    const front = addBay(w, 0, { x: hq.x + 400, z: hq.z }, { x: hq.x + 412.5, z: hq.z }, 0);
    assignJob(w, eng, rear);
    expect(jobRank(w, eng)).toBe(FIELDWORKS_TABLE.engineerRank.rear);
    // Rear work does not take it from rear work (same rank) ...
    assignBuilders(w, [addBay(w, 0, { x: hq.x + 350, z: hq.z }, { x: hq.x + 362.5, z: hq.z }, 0)], () => [eng], 'rear');
    expect(jobOf(w, eng)).toBe(rear.id);
    // ... front works do.
    assignBuilders(w, [front], () => [eng], 'front');
    expect(jobOf(w, eng)).toBe(front.id);
    expect(jobRank(w, eng)).toBe(FIELDWORKS_TABLE.engineerRank.front);
    // An upgrade does not take it back from the front.
    assignBuilders(w, [rear], () => [eng], 'upgrade');
    expect(jobOf(w, eng)).toBe(front.id);
    const ranks = Object.values(FIELDWORKS_TABLE.engineerRank);
    expect(new Set(ranks).size).toBe(ranks.length);
  });
});

describe('traced capital line', () => {
  function runPlans(w: World, seconds: number): void {
    const f = w.factions[0];
    f.p = 1e5;
    f.m = 1e5;
    for (let t = 0; t < seconds; t += 5) {
      w.tick += 5 * w.tickHz;
      planStructures(w, f);
    }
  }

  for (const seed of [7, 11, 23]) {
    it(`is a chain of short bays clear of roads, rail, water and houses (seed ${seed})`, () => {
      const w = smallWorld(seed);
      runPlans(w, 240);
      const hq = w.hqPos(0);
      const bays = w.forts.filter((x) => x.owner === 0 && x.kind === 'trench' && dist(x.pos, hq) < HOME.worksRadiusM);
      expect(bays.length).toBeGreaterThan(3);
      const probe = worldLineProbe(w);
      for (const b of bays) {
        expect(isBay(b)).toBe(true);
        for (let k = 0; k <= 10; k++) {
          const x = b.start!.x + ((b.end!.x - b.start!.x) * k) / 10;
          const z = b.start!.z + ((b.end!.z - b.start!.z) * k) / 10;
          // Ignore the pillboxes the plan put down meanwhile (the probe treats them as hard).
          const c = probe.cell(x, z);
          if (c !== CELL.free) expect(w.forts.some((p) => p.kind === 'pillbox' && dist(p.pos, { x, z }) < 9)).toBe(true);
        }
      }
      // Connected: most bays share an end with another bay.
      const joined = (b: Fort): boolean => bays.some((o) => o !== b && (dist(o.start!, b.end!) < 0.01 || dist(o.end!, b.start!) < 0.01));
      expect(bays.filter(joined).length / bays.length).toBeGreaterThan(0.7);
    }, 60_000);
  }

  it('the quiet capital is built by labour, without engineers or riflemen', () => {
    const w = smallWorld();
    const f = w.factions[0];
    for (const u of w.units.values()) if (u.owner === 1) u.hp = 0;
    runPlans(w, 120);
    const hq = w.hqPos(0);
    const bays = w.forts.filter((x) => x.owner === 0 && x.kind === 'trench' && dist(x.pos, hq) < HOME.worksRadiusM);
    expect(bays.some((b) => b.progress > 0)).toBe(true);
    for (const u of w.units.values()) {
      if (u.owner !== 0) continue;
      const j = jobOf(w, u);
      if (j !== null) expect(bays.some((b) => b.id === j)).toBe(false);
    }
    const open = bays.filter((b) => b.progress < 1);
    expect(open.length === 0 || open.some((b) => isLabourSite(w, b))).toBe(true);
    expect(f.alive).toBe(true);
  });
});

describe('traced lines for the old trench callers', () => {
  it('startTracedLine lays paid bays square to the facing and refuses a second line on top', () => {
    const w = smallWorld();
    const f = w.factions[0];
    f.p = 1000;
    const hq = w.hqPos(0);
    const probe = worldLineProbe(w);
    let c: V2 | null = null;
    for (let a = 0; a < 6.28 && !c; a += 0.1) {
      const p = { x: hq.x + Math.cos(a) * 600, z: hq.z + Math.sin(a) * 600 };
      if ([-30, -15, 0, 15, 30].every((d) => probe.cell(p.x + d, p.z) === CELL.free && probe.cell(p.x, p.z + d) === CELL.free)) c = p;
    }
    expect(c).not.toBeNull();
    const before = f.p;
    const n0 = w.forts.length;
    const first = startTracedLine(w, f, c!, 0);
    expect(first).not.toBeNull();
    const bays = w.forts.slice(n0);
    expect(bays.length).toBeGreaterThanOrEqual(2);
    expect(bays.every(isBay)).toBe(true);
    expect(f.p).toBeLessThan(before);
    // Facing 0 (east): the line runs north-south.
    for (const b of bays) expect(Math.abs(b.end!.z - b.start!.z)).toBeGreaterThan(Math.abs(b.end!.x - b.start!.x));
    w.tick += 60 * w.tickHz;
    expect(startTracedLine(w, f, { x: c!.x + 5, z: c!.z }, 0)).toBeNull();
  });
});

describe('fronts dig in', () => {
  it('a front holding a defend line long enough gets a traced fire trench along it, dug by its own people', () => {
    const w = smallWorld();
    const f = w.factions[0];
    f.p = 1e5;
    f.m = 1e5;
    const s = f.fronts[0];
    const hq = w.hqPos(0);
    const toC = Math.atan2(w.terrain.depth / 2 - hq.z, w.terrain.width / 2 - hq.x);
    const c = { x: hq.x + Math.cos(toC) * 900, z: hq.z + Math.sin(toC) * 900 };
    const al = toC + Math.PI / 2;
    const a = { x: c.x - Math.cos(al) * 150, z: c.z - Math.sin(al) * 150 };
    const b = { x: c.x + Math.cos(al) * 150, z: c.z + Math.sin(al) * 150 };
    issueFrontOrder(w, f, s, { kind: 'defend', a, b, issuedAt: w.time, manual: true } as typeof s.order);
    s.line = { a, b };
    const near = (): Fort[] => w.forts.filter((x) => x.owner === 0 && x.kind === 'trench' && dist(x.pos, c) < 200);
    const think = (secs: number): void => {
      for (let t = 0; t < secs; t += 5) {
        w.tick += 5 * w.tickHz;
        s.line = { a, b };
        planStructures(w, f);
      }
    };
    think(FIELDWORKS_TABLE.digIn.afterS - 20);
    expect(near().length).toBe(0);
    think(120);
    const bays = near();
    expect(bays.length).toBeGreaterThan(0);
    expect(bays.every(isBay)).toBe(true);
    // Facing the front's enemy side.
    for (const x of bays) expect(Math.cos(x.facing - s.facing)).toBeGreaterThan(0.5);
    for (const u of w.units.values()) {
      const j = jobOf(w, u);
      if (j !== null && bays.some((x) => x.id === j)) {
        expect(u.frontId).toBe(s.id);
        if (u.def.id === 'engineer') expect(jobRank(w, u)).toBe(FIELDWORKS_TABLE.engineerRank.front);
      }
    }
  }, 60_000);
});

describe('fronts dig in (AI auto orders)', () => {
  it('a holding auto front digs across its facing through its battle line; an advancing one does not', () => {
    const w = smallWorld();
    const f = w.factions[0];
    f.p = 1e5;
    f.m = 1e5;
    const s = f.fronts[0];
    const hq = w.hqPos(0);
    const toC = Math.atan2(w.terrain.depth / 2 - hq.z, w.terrain.width / 2 - hq.x);
    const c = { x: hq.x + Math.cos(toC) * 900, z: hq.z + Math.sin(toC) * 900 };
    const think = (secs: number, posture: typeof s.posture): void => {
      for (let t = 0; t < secs; t += 5) {
        w.tick += 5 * w.tickHz;
        s.order = { ...s.order, kind: 'auto' } as typeof s.order;
        s.posture = posture;
        s.front = { ...c };
        s.facing = toC;
        planStructures(w, f);
      }
    };
    slotRow(w, 0, c, toC);
    const near = (): number => w.forts.filter((x) => x.owner === 0 && x.kind === 'trench' && dist(x.pos, c) < 220).length;
    think(FIELDWORKS_TABLE.digIn.afterS + 60, 'assault');
    expect(near()).toBe(0);
    think(FIELDWORKS_TABLE.digIn.afterS + 60, 'hold');
    expect(near()).toBeGreaterThan(0);
  }, 60_000);
});

describe('fronts dig in by state, whatever the order (coordinator 5.1: AI fronts hold on attack orders)', () => {
  it('an attack-ordered front holding still digs; the same front pushing does not', () => {
    const w = smallWorld();
    const f = w.factions[0];
    f.p = 1e5;
    f.m = 1e5;
    const s = f.fronts[0];
    const hq = w.hqPos(0);
    const toC = Math.atan2(w.terrain.depth / 2 - hq.z, w.terrain.width / 2 - hq.x);
    const c = { x: hq.x + Math.cos(toC) * 900, z: hq.z + Math.sin(toC) * 900 };
    const think = (secs: number, posture: typeof s.posture, mode: typeof s.mode): void => {
      for (let t = 0; t < secs; t += 5) {
        w.tick += 5 * w.tickHz;
        s.order = { kind: 'attack', a: { x: c.x + Math.cos(toC) * 400, z: c.z + Math.sin(toC) * 400 }, b: null, issuedAt: 0, manual: true };
        s.posture = posture;
        s.mode = mode;
        s.front = { ...c };
        s.facing = toC;
        planStructures(w, f);
      }
    };
    slotRow(w, 0, c, toC);
    const near = (): number => w.forts.filter((x) => x.owner === 0 && x.kind === 'trench' && dist(x.pos, c) < 220).length;
    think(FIELDWORKS_TABLE.digIn.afterS + 60, 'assault', 'push');
    expect(near()).toBe(0);
    think(FIELDWORKS_TABLE.digIn.afterS + 60, 'hold', 'push');
    expect(near()).toBe(0);
    think(FIELDWORKS_TABLE.digIn.afterS + 60, 'hold', 'hold');
    expect(near()).toBeGreaterThan(0);
  }, 60_000);

  it('a holding front whose line keeps moving traces no line until it has stood afterS', () => {
    const w = smallWorld();
    const f = w.factions[0];
    f.p = 1e5;
    f.m = 1e5;
    const s = f.fronts[0];
    const hq = w.hqPos(0);
    const toC = Math.atan2(w.terrain.depth / 2 - hq.z, w.terrain.width / 2 - hq.x);
    let k = 0;
    for (let t = 0; t < FIELDWORKS_TABLE.digIn.afterS * 3; t += 5) {
      w.tick += 5 * w.tickHz;
      // Creeps forward 50 m every 20 s: never still for afterS.
      const r = 700 + 50 * Math.floor(k++ / 4);
      s.order = { kind: 'attack', a: { x: hq.x + Math.cos(toC) * 2000, z: hq.z + Math.sin(toC) * 2000 }, b: null, issuedAt: 0, manual: true };
      s.posture = 'hold';
      s.mode = 'hold';
      s.front = { x: hq.x + Math.cos(toC) * r, z: hq.z + Math.sin(toC) * r };
      s.facing = toC;
      for (const u of Object.keys(s.slots)) w.units.get(Number(u))!.hp = 0;
      slotRow(w, 0, s.front, toC); // 5.1: the squads' slot row creeps with the front
      planStructures(w, f);
    }
    expect(w.forts.filter((x) => x.owner === 0 && x.kind === 'trench' && dist(x.pos, hq) > 600).length).toBe(0);
  }, 60_000);
});

describe('trench suppression', () => {
  it('a squad in a slot takes the tier share of suppression, one beside it all of it', () => {
    const w = smallWorld();
    const hq = w.hqPos(0);
    const a = { x: hq.x - 100, z: hq.z - 120 };
    addBay(w, 0, a, { x: a.x + 15, z: a.z }, Math.PI / 2).progress = 1;
    const [u, v] = [...w.unitsOf(0)].filter((x) => x.def.kind === 'infantry');
    for (const [x, p] of [[u, { x: a.x + 7, z: a.z }], [v, { x: a.x + 7, z: a.z - 9 }]] as const) {
      x.pos.x = p.x; x.pos.z = p.z; x.moving = false; x.fortId = null; x.suppression = 0;
      refreshTrenchSlot(w, x);
    }
    addSuppression(w, u, 20);
    addSuppression(w, v, 20);
    expect(u.suppression).toBeCloseTo(20 * FIELDWORKS_TABLE.protection.fire.suppression);
    expect(v.suppression).toBeCloseTo(20);
  });
});
