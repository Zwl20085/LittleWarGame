import { beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { chargeMul, grenadeShare } from '../src/sim/closeAssault';
import { coverAgainst } from '../src/sim/damage';
import { activeShare, mayGo } from '../src/sim/fireGroups';
import { directDamageMul, flankAt, flankRow, LETHALITY, levelOf, postureMul, PROTECTION, protectionAgainst, worthOf } from '../src/sim/protection';
import { breakAt, breakLimits, heldDown, steadyAt, sustainMul } from '../src/sim/squadMorale';
import { bestPosition, takePosition, type Search } from '../src/sim/squadPosition';
import { nextState, wantedState } from '../src/sim/squadState';
import { ASSAULT, BREAK, BREAK_AB, ENFILADE, FLANK, GROUP, LADDER_AB, POSITION, PROTECT_AB, ROLES, STATE, SUPPRESSED } from '../src/sim/squadTable';
import { spotTaken } from '../src/sim/tacticsCover';
import { refreshTrenchSlot } from '../src/sim/trenchSlots';
import type { Unit } from '../src/sim/types';
import { DEG, dist } from '../src/sim/vec';
import { at, clear, openField, setFront, squad, work } from './fixtures/firefight';

/** 5.2 infantry combat: the rules one by one (squadTable.ts and the modules that read it). */
const f = openField(loadGameData());
const w = f.world;

beforeEach(() => {
  clear(f);
  LADDER_AB.on = PROTECT_AB.on = BREAK_AB.on = true;
  for (const o of [0, 1]) setFront(f, o, { posture: 'hold', mode: 'hold', targetPos: at(f, 0), slots: {} });
});
const put = (id: string, x: number, z = 0, owner = 0): Unit => {
  const u = squad(f, owner, id, at(f, x, z));
  w.spatial.rebuild(w.aliveUnits);
  return u;
};

describe('combat state', () => {
  it('keeps a state for its time, leaves it at once for an urgent one', () => {
    expect(nextState('fire', STATE.minS.fire - 0.1, 'bound')).toBe('fire');
    expect(nextState('fire', STATE.minS.fire, 'bound')).toBe('bound');
    for (const s of ['pinned', 'broken', 'assault', 'withdraw'] as const) expect(nextState('fire', 0, s)).toBe(s);
  });
  it('rout and pinning come before what the ladder decided; without a fight it marches', () => {
    const u = put('infantry', 0);
    expect(wantedState(w, u, null)).toBe('march');
    u.lastFiredAt = w.time;
    expect(wantedState(w, u, null)).toBe('fire');
    u.moving = true;
    expect(wantedState(w, u, null)).toBe('advance');
    expect(wantedState(w, u, 'bound')).toBe('bound');
    u.moraleState = 'pinned';
    expect(wantedState(w, u, 'bound')).toBe('pinned');
    u.routing = true;
    expect(wantedState(w, u, 'bound')).toBe('broken');
  });
});

describe('one protection table', () => {
  const rifle = (l: keyof typeof PROTECTION): number => PROTECTION[l].hit * PROTECTION[l].small;
  it('orders the levels, and houses and trenches differ', () => {
    expect(rifle('open')).toBe(1);
    expect(rifle('light')).toBeLessThan(rifle('open'));
    expect(rifle('field')).toBeLessThan(rifle('light'));
    expect(rifle('house')).toBeLessThan(rifle('field'));
    expect(PROTECTION.house).not.toEqual(PROTECTION.work);
    expect(worthOf('trench')).toBeGreaterThan(worthOf('light'));
  });
  it('small arms keep the 5.1 lethality in the open; guns do not get it', () => {
    expect(directDamageMul('rifle', 8, PROTECTION.open)).toBe(LETHALITY.rifle);
    expect(directDamageMul('mg', 8, PROTECTION.open)).toBe(LETHALITY.mg);
    expect(directDamageMul('medium_cannon', 100, PROTECTION.open)).toBe(1);
  });
  it('a trench protects from its front and loses most of that in enfilade', () => {
    work(f, 0, 'trench', at(f, 0), 0);
    const u = put('infantry', 0);
    refreshTrenchSlot(w, u);
    const front = at(f, 80);
    const side = at(f, 0, 80);
    expect(levelOf(w, u, coverAgainst(w, u, front))).toBe('trench');
    const a = protectionAgainst(w, u, front, coverAgainst(w, u, front));
    const b = protectionAgainst(w, u, side, coverAgainst(w, u, side));
    expect(b.hit).toBeCloseTo(1 - (1 - a.hit) * ENFILADE.share, 6);
    expect(b.small).toBeGreaterThan(a.small * 1.5);
  });
  it('lying, pinned and running men are harder to hit than standing ones', () => {
    const u = put('infantry', 0);
    expect(postureMul(w, u)).toBe(1);
    u.groundUntil = w.time + 5;
    const lying = postureMul(w, u);
    u.moraleState = 'pinned';
    expect(postureMul(w, u)).toBeLessThan(lying);
    u.moving = true;
    u.routing = true;
    expect(postureMul(w, u)).toBeLessThan(1);
  });
});

describe('direction', () => {
  it('fire from the side is worth more, from behind most', () => {
    expect(flankAt(20 * DEG)).toBe(FLANK[0]);
    expect(flankAt(-90 * DEG)).toBe(FLANK[1]);
    expect(flankAt(350 * DEG)).toBe(FLANK[0]);
    expect(flankAt(180 * DEG)).toBe(FLANK[2]);
  });
  it('is measured from the way the squad faces its target; a moving squad has no flank', () => {
    const u = put('infantry', 0);
    const foe = put('infantry', 80, 0, 1);
    u.targetId = foe.id;
    expect(flankRow(w, u, at(f, 60, 10))).toBe(FLANK[0]);
    expect(flankRow(w, u, at(f, 0, 60))).toBe(FLANK[1]);
    expect(flankRow(w, u, at(f, -60))).toBe(FLANK[2]);
    u.moving = true;
    expect(flankRow(w, u, at(f, -60))).toBe(FLANK[0]);
  });
});

describe('suppression and breaking', () => {
  it('silences by state, foot troops only, off with the switch', () => {
    const u = put('infantry', 0);
    expect(heldDown(u)).toBeNull();
    u.moraleState = 'pinned';
    expect(heldDown(u)).toEqual(SUPPRESSED.pinned);
    // Output of a pinned squad: far below the x0.65 / x1.5 of 5.1.
    expect(SUPPRESSED.pinned.hit / SUPPRESSED.pinned.interval).toBeLessThan(0.65 / 1.5 / 2);
    BREAK_AB.on = false;
    expect(heldDown(u)).toBeNull();
  });
  it('an MG saves its belts on a target that is down', () => {
    const mg = put('mg', 0);
    const t = put('infantry', 80, 0, 1);
    t.moraleState = 'pinned';
    t.suppression = 100;
    expect(sustainMul(mg, t)).toBeGreaterThan(1);
    expect(sustainMul(put('infantry', 0, 20), t)).toBe(1);
  });
  it('the weaker the squad the sooner it breaks; it needs more than that to stand again', () => {
    expect(breakAt(1)).toBe(20);
    expect(breakAt(0.5)).toBe(60);
    expect(breakAt(0.625)).toBeCloseTo(49, 6);
    expect(breakAt(0)).toBe(80);
    for (const hp of [1, 0.6, 0.3, 0.05]) {
      expect(steadyAt(hp, 50)).toBeGreaterThan(breakAt(hp));
      expect(steadyAt(hp, 50)).toBeLessThanOrEqual(BREAK.steadyMax);
    }
  });
  it('a mauled squad out of fire does not run', () => {
    const u = put('infantry', 0);
    u.hp = u.def.maxHp * 0.4;
    u.lastDamagedAt = w.time;
    expect(breakLimits(w, u).enter).toBeGreaterThan(60);
    u.lastDamagedAt = w.time - 60;
    u.lastSuppressedAt = w.time - 60;
    expect(breakLimits(w, u).enter).toBe(w.data.rules.morale.routing_enter);
  });
});

describe('the assault moves only while the target is held down', () => {
  it('never against a target that is up, whatever the odds', () => {
    expect(mayGo(false, false, 0, 80, 1e6)).toBe(false);
    expect(mayGo(true, false, 0, 80, 1e6)).toBe(false);
  });
  it('goes when most of the fire near the target is silenced, holds again only when it is back (hysteresis)', () => {
    const total = 100;
    expect(mayGo(false, true, total * (GROUP.goActive + 0.1), total, 300)).toBe(false);
    expect(mayGo(true, true, total * (GROUP.goActive + 0.1), total, 300)).toBe(true);
    expect(mayGo(true, true, total * (GROUP.stayActive + 0.1), total, 300)).toBe(false);
    expect(mayGo(false, true, 40, total, 30)).toBe(false); // outweighed by what still fires
    expect(mayGo(false, true, 0, 0, 1)).toBe(true);
  });
  it('a held-down enemy counts less, a running one nothing', () => {
    const u = put('infantry', 0);
    expect(activeShare(u)).toBe(1);
    u.moraleState = 'suppressed';
    const s = activeShare(u);
    u.moraleState = 'pinned';
    expect(activeShare(u)).toBeLessThan(s);
    u.routing = true;
    expect(activeShare(u)).toBe(0);
  });
});

describe('positions', () => {
  const search = (u: Unit, t: Unit): Search => ({ anchor: u.pos, leashM: 35, threat: t.pos, target: t, reachM: 60 });
  it('takes a pit in reach that sees the enemy, stays within the leash, and stays put when it is good', () => {
    const u = put('infantry', 0);
    const t = put('infantry', 70, 0, 1);
    const pit = at(f, -5, 20);
    work(f, 0, 'field_cover', pit, 0);
    expect(bestPosition(w, u, search(u, t))).toEqual(pit);
    const far = at(f, -5, 20 + ROLES.line.leashM * 3);
    w.forts.length = 0;
    work(f, 0, 'field_cover', far, 0);
    const p = bestPosition(w, u, search(u, t));
    if (p) expect(dist(p, u.pos)).toBeLessThanOrEqual(35);
  });
  it('two squads do not choose the same place', () => {
    const a = put('infantry', 0);
    const b = put('infantry', 0, 50);
    const t = put('infantry', 70, 0, 1);
    const pit = at(f, -2, 15);
    work(f, 0, 'field_cover', pit, 0);
    expect(takePosition(w, a, search(a, t))).toEqual(pit);
    expect(spotTaken(w, b, pit)).toBe(true);
    const q = takePosition(w, b, search(b, t));
    if (q) expect(dist(q, pit)).toBeGreaterThan(10);
  });
  it('searches are rationed: a few per tick, and each squad only every few seconds', () => {
    const t = put('infantry', 70, 0, 1);
    const us = Array.from({ length: POSITION.perTick + 2 }, (_, i) => put('infantry', 0, i * 24 - 60));
    us.forEach((_, i) => work(f, 0, 'field_cover', at(f, -8, i * 24 - 60), 0));
    const got = us.map((u) => takePosition(w, u, search(u, t)));
    expect(got.filter((p) => p !== null).length).toBeLessThanOrEqual(POSITION.perTick);
    expect(got[got.length - 1]).toBeNull();
  });
});

describe('close assault', () => {
  it('grenades keep little of the protection of a trench', () => {
    expect(grenadeShare(1)).toBe(1);
    expect(grenadeShare(0.5)).toBeCloseTo(1 - 0.5 * (1 - ASSAULT.through), 6);
    expect(grenadeShare(0.5)).toBeGreaterThan(0.85);
  });
  it('a steady defender shoots better at an assault coming in; a suppressed one does not', () => {
    const d = put('infantry', 0);
    const a = put('infantry', 20, 0, 1);
    a.moving = true;
    a.combat = 'assault';
    expect(chargeMul(d, a, 20).hit).toBeGreaterThan(1);
    expect(chargeMul(d, a, ASSAULT.chargeM + 1).hit).toBe(1);
    d.moraleState = 'suppressed';
    expect(chargeMul(d, a, 20).hit).toBe(1);
  });
});
