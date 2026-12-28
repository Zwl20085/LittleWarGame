import { homeGrowM } from '../src/sim/capitalSize';
import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { investAppetite } from '../src/sim/econai';
import { forceInput } from '../src/sim/groups/forcePlanInput';
import { SIEGE_RING, siegeRing } from '../src/sim/groups/siegeRing';
import { thinkStance } from '../src/sim/groups/stance';
import { cutCrossing, restoreCrossing } from '../src/sim/bridgeCut';
import { ledger } from '../src/sim/bridgeLedger';
import { exitPosts } from '../src/sim/exitBlock';
import { AXES } from '../src/sim/sectorAxis';
import { createMatch } from '../src/sim/sim';
import type { Faction } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';
import { lookAround } from './fixtures/known';

/** 6.0: the stance of a side's HQ (groups/stance.ts), the ring of a siege (groups/siegeRing.ts). */
const data = loadGameData();
const make = (factions = 2): World => {
  const w = createMatch(data, { mapId: 'generated', factions, infoMode: 'open', seed: 21, difficulty: 'normal', playerSlot: 0, spectate: false }).world;
  w.spatial.rebuild(w.aliveUnits);
  return w;
};
const think = (w: World, f: Faction): void => { lookAround(w, f); thinkStance(w, f); };
const at = (w: World, s: number): void => { w.tick = Math.round(s * w.tickHz); };
const army = (w: World, owner: number, n: number, p: V2 = w.hqPos(owner)): void => { for (let i = 0; i < n; i++) w.spawnUnit(owner, 'medium_tank', { x: p.x + (i % 6) * 8, z: p.z + Math.floor(i / 6) * 8 }); w.spatial.rebuild(w.aliveUnits); };

describe('the stance of the HQ', () => {
  it('clearly outmatched it defends, or digs in, as its template says: the plan begins nothing; who defends invests nothing either', () => {
    for (const [n, kind] of [[2, 'defend'], [3, 'fortify']] as const) {
      const w = make(3); // (of two sides the weaker one contracts: warFocus.duelTrailer)
      const f = w.factions[1];
      Object.assign(f, { template: { ...data.rules.templates.base, ...data.rules.templates.sets[n - 1], set: n } });
      at(w, 300);
      think(w, f);
      expect(f.stance?.kind).toBe('advance');
      expect(forceInput(w, f).noAttack).toBe(false);
      army(w, 0, 120);
      at(w, 310);
      think(w, f);
      expect(f.stance?.kind).toBe(kind);
      expect(forceInput(w, f).noAttack).toBe(true);
      expect(investAppetite(w, f).appetite === 0).toBe(kind === 'defend');
    }
  });

  it('from the ratio its template names on its whole line goes forward, and no longer when that is gone', () => {
    const w = make(3);
    const f = w.factions[1];
    Object.assign(f, { template: { ...data.rules.templates.base, set: 1 } });
    at(w, 300);
    think(w, f);
    expect(forceInput(w, f).style?.press).toBe(false);
    army(w, 1, 60);
    at(w, 310);
    think(w, f);
    expect([f.stance?.kind, forceInput(w, f).style?.press]).toEqual(['advance', true]);
    army(w, 0, 60);
    at(w, 320);
    think(w, f);
    expect(forceInput(w, f).style?.press).toBe(false);
  });

  it('gives ground only where the template says so, and names no target however superior it is', () => {
    for (const [n, kind] of [[1, 'contract'], [2, 'defend']] as const) {
      const w = make(3);
      const f = w.factions[1];
      Object.assign(f, { template: { ...data.rules.templates.base, ...data.rules.templates.sets[n - 1], set: n } });
      for (const u of w.aliveUnits) if (u.owner === 1 && !u.fixed) u.hp = 0;
      w.removeDead();
      army(w, 1, 2);
      army(w, 0, 120);
      at(w, 310);
      think(w, f);
      expect(f.stance?.kind).toBe(kind);
    }
    const w = make();
    const f = w.factions[1];
    army(w, 1, 120);
    at(w, 900);
    think(w, f);
    expect(f.stance).toMatchObject({ kind: 'advance', axis: null });
  });
});

describe('the ring of a siege', () => {
  /** The ring lies outside the suburbs (capitalSize.ts). */
  const ringM = (w: World, e: number): number => AXES.capitalClearM + homeGrowM(w, e);

  it('stands on ways out of that capital, off our own way in, and is the same look after look', () => {
    const w = make();
    const c = w.hqPos(1);
    const from = Math.atan2(w.hqPos(0).z - c.z, w.hqPos(0).x - c.x);
    const ring = siegeRing(w, 1, from, 150);
    expect(ring.length).toBe(SIEGE_RING.posts);
    const turn = (p: V2): number => { const a = Math.atan2(p.z - c.z, p.x - c.x) - from; return Math.abs(Math.atan2(Math.sin(a), Math.cos(a))); };
    for (const r of ring) { expect(dist(r.a, c)).toBeLessThan(ringM(w, 1) + 5); expect(turn(r.a)).toBeGreaterThan(SIEGE_RING.ownWayRad); }
    const outs = exitPosts(w, 1, ringM(w, 1)).filter((p) => turn(p.pos) > SIEGE_RING.ownWayRad);
    expect(outs.length).toBeGreaterThan(0);
    expect(ring[0].a).toEqual(outs[0].pos);
    expect(siegeRing(w, 1, from, 150)).toEqual(ring);
  });

  it('is what the ground offers after every cut and repair of a bridge, wherever it lies', () => {
    const w = make();
    const l = ledger(w);
    expect(l.sites.length).toBeGreaterThan(2);
    const offered = (e: number): V2[] => exitPosts(w, e, ringM(w, e)).map((p) => p.pos);
    const read = (e: number): V2[] => {
      // (from two opposite sides: together they show every way out)
      return [0, Math.PI].flatMap((from) => siegeRing(w, e, from, 150).map((r) => r.a));
    };
    const fresh = (e: number): V2[] => {
      const c = w.hqPos(e);
      return [0, Math.PI].flatMap((from) => offered(e).filter((p) => { const a = Math.atan2(p.z - c.z, p.x - c.x) - from; return Math.abs(Math.atan2(Math.sin(a), Math.cos(a))) > SIEGE_RING.ownWayRad; }).slice(0, SIEGE_RING.posts));
    };
    for (const i of [0, 1, 0, 2, 1, 2]) {
      if (l.cut[i]) restoreCrossing(w, i); else cutCrossing(w, i);
      for (const e of [0, 1]) for (const p of fresh(e)) expect(read(e)).toContainEqual(p);
    }
  });
});
