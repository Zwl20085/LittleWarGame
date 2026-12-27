import { homeGrowM } from '../src/sim/capitalSize';
import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { DOCTRINE_IDS } from '../src/sim/doctrines';
import { investAppetite } from '../src/sim/econai';
import { directivePrefer } from '../src/sim/groups/directiveInput';
import { NEUTRAL, planStyle, thinkDirective as think } from '../src/sim/groups/doctrineInput';
import type { OpOption } from '../src/sim/groups/forcePlan';
import { forceInput } from '../src/sim/groups/forcePlanInput';
import { SIEGE_RING, siegeRing } from '../src/sim/groups/siegeRing';
import { cutCrossing, restoreCrossing } from '../src/sim/bridgeCut';
import { ledger } from '../src/sim/bridgeLedger';
import { exitPosts } from '../src/sim/exitBlock';
import { AXES } from '../src/sim/sectorAxis';
import { createMatch } from '../src/sim/sim';
import type { DoctrineId, Faction } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';
import { lookAround } from './fixtures/known';

/** 6.0: the HQ's own directive and the four doctrines as inputs of the force plan (groups/doctrineInput.ts), the ring of a siege (groups/siegeRing.ts). */
const data = loadGameData();
const make = (factions = 2): World => {
  const w = createMatch(data, { mapId: 'generated', factions, infoMode: 'open', seed: 21, difficulty: 'normal', playerSlot: 0, spectate: false }).world;
  w.spatial.rebuild(w.aliveUnits);
  return w;
};
const thinkDirective = (w: World, f: Faction): void => { lookAround(w, f); think(w, f); };
const own = (f: Faction): { doctrine: DoctrineId } => f as { doctrine: DoctrineId };
const at = (w: World, s: number): void => { w.tick = Math.round(s * w.tickHz); };
const army = (w: World, owner: number, n: number, p: V2 = w.hqPos(owner)): void => { for (let i = 0; i < n; i++) w.spawnUnit(owner, 'medium_tank', { x: p.x + (i % 6) * 8, z: p.z + Math.floor(i / 6) * 8 }); w.spatial.rebuild(w.aliveUnits); };

describe('the doctrine in the plan', () => {
  it('blitz asks the least superiority, attrition the most, their mean is the plan\'s own; blitz and maneuver keep less in reserve', () => {
    const w = make();
    const f = w.factions[1];
    const s = Object.fromEntries(DOCTRINE_IDS.map((id) => { own(f).doctrine = id; return [id, planStyle(w, f)]; }));
    expect(s.blitz.ratio).toBeLessThan(s.builder.ratio);
    expect(s.builder.ratio).toBeLessThan(s.maneuver.ratio);
    expect(s.maneuver.ratio).toBeLessThan(s.attrition.ratio);
    expect(DOCTRINE_IDS.reduce((n, id) => n + s[id].ratio, 0) / 4).toBeCloseTo(1);
    expect([s.builder.reserve, s.attrition.reserve]).toEqual([1, 1]);
    for (const id of ['blitz', 'maneuver']) expect(s[id].reserve).toBeLessThan(0.75);
  });

  it('the player\'s plan has no doctrine unless his HQ commands by itself', () => {
    const w = make();
    const f = w.factions[0];
    own(f).doctrine = 'blitz';
    f.autoCommand = false;
    expect(planStyle(w, f)).toEqual(NEUTRAL);
    f.autoCommand = true;
    expect(planStyle(w, f).ratio).toBeLessThan(1);
  });
});

describe('the stance of the HQ\'s doctrine', () => {
  it('clearly outmatched it defends: the plan begins nothing and nothing is invested', () => {
    const w = make(3); // (of two sides the weaker one contracts: warFocus.duelTrailer)
    const f = w.factions[1];
    own(f).doctrine = 'blitz';
    at(w, 300);
    thinkDirective(w, f);
    expect(f.stance?.kind).toBe('advance');
    expect(forceInput(w, f).noAttack).toBe(false);
    army(w, 0, 120);
    at(w, 310);
    thinkDirective(w, f);
    expect(f.stance?.kind).toBe('defend');
    expect(forceInput(w, f).noAttack).toBe(true);
    expect(investAppetite(w, f).appetite).toBe(0);
  });

  it('superior and after its time a blitz goes for the capital, a maneuver for the enemy body that stands alone', () => {
    for (const [id, want] of [['blitz', (w: World) => w.hqPos(0)], ['maneuver', (w: World) => w.objectives.find((o) => o.owner === 0 && dist(o.pos, w.hqPos(0)) > 1100)!.pos]] as const) {
      const w = make();
      const f = w.factions[1];
      own(f).doctrine = id;
      for (const u of w.aliveUnits) if (u.owner === 0 && !u.fixed) u.hp = 0;
      w.removeDead();
      if (id === 'maneuver') w.objectives.find((o) => o.owner < 0 && dist(o.pos, w.hqPos(0)) > 1100 && dist(o.pos, w.hqPos(1)) > 1100)!.owner = 0;
      const goal = want(w);
      army(w, 0, 12, goal);
      army(w, 1, 120);
      f.popPresent = 1e4;
      at(w, 610);
      thinkDirective(w, f);
      expect(f.stance).toMatchObject({ kind: 'offensive', manual: false });
      expect(dist(f.stance!.axis!, goal)).toBeLessThan(id === 'blitz' ? 1 : 460);
    }
  });

  it('the place it names is the operation the plan begins first; its other directives name none', () => {
    const o = (id: number, x: number): OpOption => ({ id, kind: 'single', entry: { x: 0, z: 0 }, axis: [{ x: 0, z: 0 }, { x, z: 500 }], enemy: 1, armour: false, river: false, worth: 0 });
    const d = (kind: 'offensive' | 'defend', manual = false) => ({ kind, axis: { x: 900, z: 500 }, line: null, issuedAt: 0, manual });
    expect(directivePrefer(d('offensive'), [o(1, 0), o(2, 900)], [])).toEqual({ option: 2 });
    expect(directivePrefer(d('defend'), [o(1, 0)], [])).toBeUndefined();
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
