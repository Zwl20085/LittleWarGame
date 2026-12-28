import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { bridgesBlockMovement, ledger } from '../src/sim/bridgeLedger';
import { cutCrossing, restoreCrossing } from '../src/sim/bridgeCut';
import { noteBuildingHit, razedOf } from '../src/sim/buildings';
import { groupsHash } from '../src/sim/groups/battleGroups';
import { judgeForce } from '../src/sim/groups/forcePlanInput';
import { trenchMask } from '../src/sim/navWorks';
import { liftDeck, layDeck } from '../src/sim/pontoonDeck';
import { createMatch, step, type Match } from '../src/sim/sim';
import { openCopy, setStaff, type StaffAnswer, type StaffAsk, type StaffDesk } from '../src/sim/staff';
import type { MatchConfig } from '../src/sim/types';
import { answerStaff, judge, openStaff, openWar, staffHere, takeAsks, warOpened, warStep, warWaits } from '../src/sim/war';
import { makeMap } from '../src/sim/world';

/** 6.1 THE STAFF (staff.ts): the force plans are judged on a copy of the war, on its thread or beside it, and the war is the same. */
const data = loadGameData();
const config = (infoMode: 'open' | 'fog', factions: 2 | 3 | 4, seed: number): MatchConfig => ({ mapId: 'generated', mapSize: 'medium', factions, infoMode, seed, difficulty: 'normal', playerSlot: 0, spectate: true });

/** As in the game: a copy with a ground of its own, which gets nothing but what can be posted. `later`: the answers wait until they are let in. */
function apart(c: MatchConfig, look?: (ask: StaffAsk, a: StaffAnswer) => void): StaffDesk & { copy: ReturnType<typeof openCopy> } {
  const copy = openCopy(data, c);
  return { copy, ownGround: true, send: (ask, done) => { const a = structuredClone(copy.judge(structuredClone(ask))); look?.(ask, a); done(a); } };
}

function hash(m: Match): string {
  let h = 2166136261 >>> 0;
  const b = new Uint32Array(new Float64Array(1).buffer);
  const v = new Float64Array(b.buffer);
  const mix = (x: number): void => { v[0] = x; h = Math.imul(h ^ b[0], 16777619) >>> 0; h = Math.imul(h ^ b[1], 16777619) >>> 0; };
  for (const u of m.world.units.values()) { mix(u.id); mix(u.pos.x); mix(u.pos.z); mix(u.hp); mix(u.ammo); }
  groupsHash(m.world, mix);
  return h.toString(16);
}

/** Bridges fall and are mended, a pontoon is laid and taken away, and houses come down, while the war goes on. */
function works(m: Match, second: number): void {
  const w = m.world;
  if (second === 8 || second === 20) for (let k = second; k < second + 12; k++) { const b = w.terrain.buildings[k]; noteBuildingHit(w, { x: b.x, y: 1, z: b.z }, 1e6); }
  const roads = ledger(w).sites.filter((s) => s.kind === 'road');
  if (roads.length === 0 || !bridgesBlockMovement(w)) return;
  const s = roads[0];
  const at = (along: number, beside: number): { x: number; z: number } => ({ x: s.x + Math.cos(s.angle) * along - Math.sin(s.angle) * beside, z: s.z + Math.sin(s.angle) * along + Math.cos(s.angle) * beside });
  if (second === 12) { cutCrossing(w, s.id); layDeck(w, 9999, at(-s.length / 2, 60), at(s.length / 2, 60), 8); }
  if (second === 25) { restoreCrossing(w, s.id); if (roads[1]) cutCrossing(w, roads[1].id); }
  if (second === 38) liftDeck(w, 9999);
}

describe('the staff', () => {
  it.each([['open', 4, 7], ['fog', 3, 3]] as const)('the war is the same on one thread and beside it, over a ground that changes (%s, %i sides)', (info, sides, seed) => {
    const c = config(info, sides, seed);
    const here = createMatch(data, c);
    const there = createMatch(data, c);
    const desk = apart(c);
    setStaff(there.world, desk);
    for (let s = 0; s < 50; s++) {
      for (const m of [here, there]) { works(m, s); for (let i = 0; i < 20; i++) step(m); }
      if (s % 10 === 9) expect(hash(there), `after ${s + 1} s`).toBe(hash(here));
    }
    // (the ground of the copy is that of the war, cell by cell)
    const [t, g] = [there.world.terrain, desk.copy.world.terrain];
    expect(ledger(there.world).sites.some((x) => x.kind === 'road')).toBe(true);
    expect(razedOf(t).size).toBeGreaterThan(12);
    expect([...razedOf(g)]).toEqual([...razedOf(t)]);
    for (const k of ['ground', 'heights', 'waterSurface', 'bldH'] as const) expect(Buffer.compare(Buffer.from(g[k].buffer), Buffer.from(t[k].buffer)), k).toBe(0);
    expect(g.bridges).toEqual(t.bridges);
    // (and so are the ways over it: trenches cost vehicles theirs)
    expect(trenchMask(t).some((x) => x > 0)).toBe(true);
    expect(Buffer.compare(Buffer.from(trenchMask(g)), Buffer.from(trenchMask(t)))).toBe(0);
    for (const wheeled of [true, false]) {
      const [a, b] = [there.world, desk.copy.world].map((w) => w.nav(true, 25, wheeled));
      expect(Buffer.compare(Buffer.from(b.cost.buffer), Buffer.from(a.cost.buffer)), `wheeled: ${wheeled}`).toBe(0);
    }
  });

  it.each([['open', 4, 11], ['fog', 2, 5]] as const)('what is judged on the copy is what would be judged on the war itself: the ask carries all that is read (%s, %i sides)', (info, sides, seed) => {
    const c = config(info, sides, seed);
    const m = createMatch(data, c);
    const w = m.world;
    let looks = 0;
    let ops = 0;
    setStaff(w, apart(c, (ask, a) => {
      const f = w.factions[ask.side];
      const was = f.forcePlan;
      const notes = w.log.length;
      const prep = new Map(ask.prep);
      const mine = (f.forcePlan = structuredClone(ask.m));
      const j = judgeForce(w, f, mine, (id) => prep.get(id) ?? 'none');
      f.forcePlan = was;
      w.log.length = notes;
      expect(a.m, `side ${ask.side} at ${w.time.toFixed(1)} s`).toEqual(structuredClone(j.m));
      expect(a.plan).toEqual(structuredClone(j.plan));
      expect(a.answer).toEqual(structuredClone(j.answer));
      looks++;
      if (j.plan.main) ops++;
    }));
    // (with four sides: until one of them has an operation under way, which is judged as well)
    let s = 0;
    for (; s < 90 || (sides === 4 && ops === 0 && s < 300); s++) for (let i = 0; i < 20; i++) step(m);
    expect(looks).toBe(s * sides);
    if (sides === 4) expect(ops).toBeGreaterThan(0);
  });

  it('an answer that comes late is waited for at the order, and the war is the same; a thread that fails is done without', () => {
    const c = config('open', 2, 5);
    const here = createMatch(data, c);
    for (let i = 0; i < 200; i++) step(here);
    // (a staff that answers only when it is waited for, and is given up at the ask `failsAt`: what sim.worker.ts does)
    const run = (failsAt: number): { m: Match; waited: number } => {
      const war = openWar(data, c, true, makeMap(c));
      const copy = openStaff(data, c, makeMap(c));
      const asked: StaffAsk[] = [];
      const w = war.match.world;
      let n = 0;
      let waited = 0;
      expect(warOpened(war)).toBe(false);
      expect(w.tick).toBe(9); // (the first order: it is not stepped over)
      while (w.tick < 200) {
        asked.push(...structuredClone(takeAsks(war)));
        if (!warWaits(war)) { warStep(war); continue; }
        waited++;
        for (const ask of asked.splice(0)) {
          if (++n < failsAt) answerStaff(war, structuredClone(judge(copy, ask)));
          else if (n === failsAt) staffHere(war);
        }
      }
      return { m: war.match, waited };
    };
    const late = run(Infinity);
    expect(late.waited).toBeGreaterThan(0);
    expect(hash(late.m)).toBe(hash(here));
    const failed = run(10);
    expect(failed.waited).toBeLessThan(late.waited); // (from then on it is judged at once)
    expect(failed.m.world.factions.every((f) => (f.groups?.list ?? []).some((g) => g.task))).toBe(true);
  }, 60_000);

  it('is asked about the war as it was at the look, however late the question is fetched', () => {
    const c = config('open', 2, 5);
    const war = openWar(data, c, true, makeMap(c));
    warOpened(war);
    const w = war.match.world;
    const [ask] = war.asks;
    for (const k of ['planes', 'econ', 'hostile', 'dumps'] as const) expect(ask[k], k).not.toBe((w as unknown as Record<string, unknown>)[k]);
    expect(ask.own.groups).not.toBe(w.factions[ask.side].groups);
    expect(ask.factions[ask.side].trucksUnderFire).not.toBe(w.factions[ask.side].trucksUnderFire);
  });
});
