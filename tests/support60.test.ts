import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { hqParty, PARTY_FORM, partyBlock, partyLine, partyPush } from '../src/sim/frontslots';
import { bold, BOLD, boldnessOf, HQ_OPS } from '../src/sim/hqOps';
import { boldness, thinkAxes } from '../src/sim/sectorAxis';
import { SECTOR_AB, SECTOR_COUNT, SECTORS } from '../src/sim/sectorTable';
import { sectorsOf, thinkSectors, type Sector } from '../src/sim/sectors';
import { atCandidates, atPost, atQuota, keeps, SUPPORT, supportClass, tankGround } from '../src/sim/supportPosts';
import type { Match } from '../src/sim/sim';
import type { Faction, Front, Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0 stage E 4.3 (supportPosts.ts): the separate quotas of a sector's support, the AT gun's place, the tenure of a
 * support post; and the party's block, line and push rule (frontslots.ts).
 */
const data = loadGameData();
const W = 3200;
const D = 1600;
const places: LabPlace[] = [
  { id: 'west', pos: { x: 900, z: 800 }, kind: 'town', owner: 0 },
  { id: 'mid', pos: { x: 1600, z: 800 }, kind: 'town', owner: 0 },
  { id: 'east', pos: { x: 2600, z: 800 }, kind: 'town', owner: 1 },
];
const def = labMap({ id: 'lab_support', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [[{ x: 40, z: 800 }, { x: W - 40, z: 800 }]], rivers: [] });

function field(): { match: Match; world: World; f: Faction } {
  const match = emptyMatch(data, def, places, 1, 300, 1);
  return { match, world: match.world, f: match.world.factions[0] };
}
function blob(world: World, owner: number, c: V2, n: number, id = 'infantry'): Unit[] {
  const front = world.factions[owner].fronts[0].id;
  const out: Unit[] = [];
  for (let i = 0; i < n; i++) {
    const u = world.spawnUnit(owner, id, { x: c.x + ((i % 5) - 2) * 14, z: c.z + (Math.floor(i / 5) - 2) * 14 }, front);
    u.behavior = 'advance';
    out.push(u);
  }
  world.spatial.rebuild(world.aliveUnits);
  return out;
}
const look = (world: World, f: Faction): readonly Sector[] => {
  if (f.command.sectors) f.command.sectors.cutAt = 0;
  thinkSectors(world, f);
  return sectorsOf(f);
};
const again = (world: World, f: Faction, s: number = SECTORS.contactEveryS + 1): readonly Sector[] => {
  world.tick += s * world.tickHz;
  thinkSectors(world, f);
  return sectorsOf(f);
};
const see = (world: World, us: readonly Unit[]): void => { for (const u of us) world.visibleTo[0]?.add(u.id); };

afterEach(() => {
  SUPPORT.on = true; SUPPORT.tenureS = 90; SECTOR_AB.ops = true; SECTOR_AB.pincer = true; BOLD.on = true; PARTY_FORM.block = true; PARTY_FORM.pushRule = true;
  for (const k of Object.keys(SECTOR_COUNT)) delete SECTOR_COUNT[k];
});

describe('placement by sectors (supportPosts.ts)', () => {
  it('tank ground: open fields count, and the quota is one AT gun, two with known armour opposite', () => {
    const { world, f } = field();
    const place = { standMid: { x: 1700, z: 800 }, facing: 0 };
    const g = tankGround(world, place.standMid, 0);
    expect(g.passable).toBe(1);
    expect(g.share).toBeGreaterThan(0.2); // (seen from 1.2 m: the folds of the ground hide the far samples)
    expect(atQuota(world, f, place)).toBe(SUPPORT.at);
    // Armour behind the sector does not count; armour in front, once known, does.
    const behind = blob(world, 1, { x: 1400, z: 800 }, 1, 'medium_tank');
    see(world, behind);
    expect(atQuota(world, f, place)).toBe(SUPPORT.at);
    const tanks = blob(world, 1, { x: 2100, z: 800 }, 2, 'medium_tank');
    see(world, tanks);
    expect(atQuota(world, f, place)).toBe(SUPPORT.atArmour);
  });

  it('the AT gun\'s place: a candidate of the sector, the second gun at least 60 m from the first, and a set gun moves only for a clearly better place', () => {
    const { world } = field();
    const place = { standMid: { x: 1700, z: 600 }, facing: 0 };
    const list = atCandidates(world, place);
    expect(list.length).toBeGreaterThan(5);
    expect(list[0].score).toBeGreaterThanOrEqual(list[list.length - 1].score);
    const a = atPost(world, place, 0, undefined)!;
    const b = atPost(world, place, 1, undefined)!;
    expect(dist(a, list[0].at)).toBe(0);
    expect(dist(a, b)).toBeGreaterThanOrEqual(60);
    // behind the stand line, within the candidates' box
    expect(place.standMid.x - a.x).toBeGreaterThanOrEqual(15 - 1e-6);
    expect(Math.abs(a.z - place.standMid.z)).toBeLessThanOrEqual(80 + 1e-6);
    // a gun set on a place within `betterBy` of the best stays; on a place worse by more it is given the best
    const near = list.filter((c) => c.score > list[0].score - SUPPORT.betterBy);
    expect(atPost(world, place, 0, near[near.length - 1].at)).toBe(near[near.length - 1].at);
    const far = list.find((c) => c.score <= list[0].score - SUPPORT.betterBy);
    if (far) expect(atPost(world, place, 0, far.at)).toBe(list[0].at);
  });

  it('separate quotas: a sector takes its machine guns and its AT gun; off, they share the two places of the line', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 30);
    const mgs = blob(world, 0, { x: 1500, z: 760 }, 3, 'mg');
    const guns = blob(world, 0, { x: 1500, z: 840 }, 3, 'at_gun');
    look(world, f);
    again(world, f);
    const b = f.command.sectors!;
    const per = new Map<number, { mg: number; at: number }>();
    for (const u of [...mgs, ...guns]) {
      const sid = b.support?.[u.id];
      if (sid === undefined) continue;
      expect(u.intent?.owner).toBe('sector');
      const c = per.get(sid) ?? per.set(sid, { mg: 0, at: 0 }).get(sid)!;
      c[supportClass(u) === 'at' ? 'at' : 'mg']++;
    }
    expect(per.size).toBeGreaterThan(0);
    for (const c of per.values()) { expect(c.mg).toBeLessThanOrEqual(SUPPORT.mg); expect(c.at).toBeLessThanOrEqual(SUPPORT.atArmour); }
    // every weapon has a place: with three sectors or more none of the six is left over
    expect([...mgs, ...guns].filter((u) => b.support?.[u.id] !== undefined).length).toBe(Math.min(6, [...per.values()].reduce((n, c) => n + c.mg + c.at, 0)));
    expect([...per.values()].some((c) => c.at > 0)).toBe(true);
    // an AT gun's post is one of its sector's candidates
    for (const u of guns) {
      const sid = b.support?.[u.id];
      if (sid === undefined) continue;
      const s = sectorsOf(f).find((x) => x.id === sid)!;
      const post = b.supPosts![u.id];
      expect(atCandidates(world, s).some((c) => dist(c.at, post) < 13)).toBe(true);
    }
  });

  it('tenure: a seated weapon keeps its sector and post while its front\'s planner pushes for a think, and its seat when a neighbour leaves', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 30);
    const mgs = blob(world, 0, { x: 1500, z: 760 }, 4, 'mg');
    look(world, f);
    again(world, f);
    const b = f.command.sectors!;
    const seated = mgs.filter((u) => b.support?.[u.id] !== undefined);
    expect(seated.length).toBeGreaterThanOrEqual(2);
    const before = new Map(seated.map((u) => [u.id, { sector: b.support![u.id], post: { ...b.supPosts![u.id] }, seat: b.supSeats![u.id].i }]));
    // the front reads `push` for a think: the weapons stay
    const fr = f.fronts[0] as Front;
    const mode = fr.mode;
    fr.mode = 'push';
    again(world, f);
    for (const u of seated) {
      expect(b.support![u.id]).toBe(before.get(u.id)!.sector);
      expect(dist(b.supPosts![u.id], before.get(u.id)!.post)).toBe(0);
      expect(u.intent?.owner).toBe('sector');
    }
    expect(SECTOR_COUNT['supportLeft:frontPushes'] ?? 0).toBe(0);
    fr.mode = mode;
    // one leaves (killed): the others keep seat and post
    const gone = seated[0];
    gone.hp = 0;
    world.spatial.rebuild(world.aliveUnits);
    again(world, f);
    for (const u of seated.slice(1)) {
      expect(b.supSeats![u.id].i).toBe(before.get(u.id)!.seat);
      expect(dist(b.supPosts![u.id], before.get(u.id)!.post)).toBe(0);
    }
    expect(SECTOR_COUNT.supportShifted ?? 0).toBe(0);
    // the pure rule: within the tenure, or within quietS of its last shot; not when the line moved far
    const u = seated[1];
    const mid = { x: 0, z: 0 };
    expect(keeps(world, u, world.time - 10, mid, mid)).toBe(true);
    expect(keeps(world, u, world.time - SUPPORT.tenureS - 1, mid, mid)).toBe(world.time - u.lastFiredAt < SUPPORT.quietS);
    expect(keeps(world, u, world.time - 10, mid, { x: SUPPORT.moveM + 1, z: 0 })).toBe(false);
    // without tenure the front's push sends them off, as before
    SUPPORT.on = false;
    fr.mode = 'push';
    again(world, f);
    expect(seated.slice(1).every((x) => b.support?.[x.id] === undefined)).toBe(true);
  });
});

describe('the party attacks as one block (frontslots.ts)', () => {
  it('the block: a place each, kept when squads leave or join; across the line of attack', () => {
    const { world, f } = field();
    const us = blob(world, 0, { x: 1500, z: 800 }, 20);
    const s = { ...f.fronts[0] } as Front;
    const front = { x: 1700, z: 800 };
    const a = partyBlock(s, us, front, 0);
    const keys = new Set(us.map((u) => `${Math.round(a[u.id].x)},${Math.round(a[u.id].z)}`));
    expect(keys.size).toBe(20);
    // nobody ahead of the front point; the block is no wider than its columns
    for (const u of us) { expect(a[u.id].x).toBeLessThanOrEqual(front.x + 1e-6); expect(Math.abs(a[u.id].z - 800)).toBeLessThanOrEqual((PARTY_FORM.cols / 2) * PARTY_FORM.colM); }
    // the front moves 100 m: every squad's place moves 100 m with it (no re-deal)
    const b = partyBlock(s, us, { x: 1800, z: 800 }, 0);
    for (const u of us) { expect(b[u.id].x - a[u.id].x).toBeCloseTo(100, 6); expect(b[u.id].z).toBeCloseTo(a[u.id].z, 6); }
    // five leave: the others keep their places; one comes back: it has its old place
    const c = partyBlock(s, us.slice(5), front, 0);
    for (const u of us.slice(5)) expect(dist(c[u.id], a[u.id])).toBeCloseTo(0, 6);
    const d = partyBlock(s, us.slice(4), front, 0);
    expect(dist(d[us[4].id], a[us[4].id])).toBeCloseTo(0, 6);
  });

  it('the line of attack: fixed from the body to the point; the front point is put on it', () => {
    const { f } = field();
    const s = { ...f.fronts[0] } as Front;
    const l = partyLine(s, { x: 1000, z: 800 }, { x: 2000, z: 800 });
    expect(l.facing).toBeCloseTo(0, 6);
    expect(l.on({ x: 1500, z: 950 })).toEqual({ x: 1500, z: 800 });
    // the body moves: the line does not; a new point: a new line
    expect(partyLine(s, { x: 1400, z: 600 }, { x: 2000, z: 800 }).facing).toBeCloseTo(0, 6);
    expect(partyLine(s, { x: 1400, z: 600 }, { x: 1400, z: 1200 }).facing).toBeCloseTo(Math.PI / 2, 6);
  });

  it('the push rule: in at local superiority or with fire superiority, then in while the ratio holds; the player\'s arrow keeps the front\'s rule', () => {
    const { f } = field();
    const s = { ...f.fronts[0], posture: 'assault' } as Front;
    expect(partyPush(s, 2, 0, true)).toBeNull(); // not a party of the HQ
    hqParty(s, true);
    expect(partyPush(s, 1.0, 0, true)).toBe(false);
    expect(partyPush(s, PARTY_FORM.goRatio, 0, true)).toBe(true);
    expect(partyPush(s, 1.0, 0, true)).toBe(true); // in: it goes on
    expect(partyPush(s, PARTY_FORM.stayRatio - 0.05, 0, true)).toBe(false);
    expect(partyPush(s, 1.0, 0, true)).toBe(false); // out: it waits for superiority again...
    expect(partyPush(s, 1.0, PARTY_FORM.fireShare, true)).toBe(true); // ...or for fire superiority
    expect(partyPush(s, 2, 1, false)).toBe(false); // a party told to hold
    PARTY_FORM.pushRule = false;
    expect(partyPush(s, 2, 0, true)).toBeNull();
  });
});

describe('boldness scales with superiority (hqOps.BOLD)', () => {
  it('the figure: 0 up to parity, 1 from 3 : 1, linear between; every reader has its old value at 0', () => {
    expect([1, BOLD.parity, 2.1, 3, 5].map(boldnessOf).map((x) => Math.round(x * 100) / 100)).toEqual([0, 0, 0.5, 1, 1]);
    expect(bold('mainMaxUnits', 0)).toBe(HQ_OPS.mainMaxUnits);
    expect(bold('mainShare', 0)).toBe(HQ_OPS.mainShare);
    expect(bold('mainMaxUnits', 1)).toBe(120);
    expect(bold('goRatio', 0)).toBe(PARTY_FORM.goRatio);
    expect(bold('goRatio', 0.5)).toBeCloseTo((PARTY_FORM.goRatio + 0.9) / 2, 6);
    expect(bold('formMaxS', 1)).toBe(45);
    BOLD.on = false;
    expect(boldnessOf(5)).toBe(0);
  });

  it('at 3 : 1 the main effort is most of the force, not 36 units; off or at parity it is 36 at most', () => {
    const run = (own: number, on: boolean): { n: number; bold: number } => {
      BOLD.on = on;
      const { world, f } = field();
      SECTOR_AB.pincer = false;
      f.popPresent = own;
      world.factions[1].popPresent = 100;
      for (const z of [640, 720, 800, 880, 960]) blob(world, 0, { x: 1550, z }, 20);
      look(world, f);
      see(world, blob(world, 1, { x: 2250, z: 800 }, 4));
      again(world, f);
      f.command.sectors!.axisNextAt = 0;
      thinkAxes(world, f);
      const mains = f.command.tasks.list.filter((t) => t.kind === 'axis' && !t.holding && t.state !== 'failed' && t.state !== 'done');
      expect(mains.length).toBeGreaterThan(0);
      return { n: Math.max(...mains.map((t) => t.assigned)), bold: boldness(world, f) };
    };
    const big = run(300, true);
    expect(big.bold).toBe(1);
    expect(big.n).toBeGreaterThan(HQ_OPS.mainMaxUnits);
    expect(run(100, true).n).toBeLessThanOrEqual(HQ_OPS.mainMaxUnits);
    expect(run(300, false).n).toBeLessThanOrEqual(HQ_OPS.mainMaxUnits);
  });
});
