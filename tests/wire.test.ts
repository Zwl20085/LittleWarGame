import { describe, expect, it } from 'vitest';
import type { Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';
import { bare, Decks, slotsOf } from '../src/ui/wire/deck';
import { MOMENTS, Reporter, type MomentKey } from '../src/ui/wire/reporter';
import { TELEGRAMS } from '../src/ui/wire/texts';

const keys = Object.keys(MOMENTS) as MomentKey[];

describe('the telegrams (ui/wire): the texts', () => {
  it('there are well over a thousand in Chinese, no two the same', () => {
    const all = Object.values(TELEGRAMS.zh).flat().map(bare);
    expect(all.length).toBeGreaterThan(1300);
    expect(new Set(all).size).toBe(all.length);
    const en = Object.values(TELEGRAMS.en).flat();
    expect(new Set(en).size).toBe(en.length);
  });

  it('every moment has its pack in both languages, no pack is without a moment, and a line uses only the slots of its moment', () => {
    for (const texts of [TELEGRAMS.zh, TELEGRAMS.en]) {
      expect(Object.keys(texts).sort()).toEqual([...keys].sort());
      for (const k of keys) for (const line of texts[k]) {
        expect(line.trim(), k).toBe(line);
        expect(line.length, k).toBeGreaterThan(1);
        for (const s of slotsOf(line)) expect(`phaFTGSL${MOMENTS[k]}`, `${k}: ${line}`).toContain(s);
        expect(line.replace(/\{\w\}/g, ''), `${k}: ${line}`).not.toMatch(/[{}]/);
      }
      // (what is not always known, e.g. the enemy, may be missing: some line does without it)
      for (const k of keys) expect(texts[k].some((l) => slotsOf(l).every((s) => 'pha'.includes(s) || (/^(loss|kill|mourn)/.test(k) && s !== 'f') || /^(pact|sideOut)/.test(k))), k).toBe(true);
    }
  });
});

describe('the telegrams: the packs', () => {
  it('deals every line once before any comes again, never twice running, over a stored match too', () => {
    const texts = { a: ['1', '2', '3', '4', '5'] };
    const first = new Decks(texts, Math.random);
    const got = [first.deal('a', {}), first.deal('a', {})];
    const next = new Decks(texts, Math.random, JSON.parse(JSON.stringify(first.used)) as Record<string, number[]>);
    for (let i = 0; i < 3; i++) got.push(next.deal('a', {}));
    expect([...got].sort()).toEqual(texts.a);
    expect(next.deal('a', {})).not.toBe(got[4]);
  });

  it('fills the slots and leaves out the lines it cannot fill', () => {
    const d = new Decks({ a: ['{f} at {p}', 'here: {p}'] }, () => 0);
    for (let i = 0; i < 4; i++) expect(d.deal('a', { p: 'X' })).toBe('here: X');
    expect(new Decks({ a: ['{f}'] }, () => 0).deal('a', {})).toBeNull();
    // (one kept for an attack aircraft)
    expect(new Decks({ a: ['B:it dives'] }, () => 0).deal('a', { B: 1 })).toBe('it dives');
    expect(new Decks({ a: ['B:it dives'] }, () => 0).deal('a', {})).toBeNull();
    // (a line kept for a tank)
    const kept = new Decks({ a: ['T:steel', 'any'] }, () => 0);
    expect([kept.deal('a', { F: 1 }), kept.deal('a', { T: 1 })]).toEqual(['any', 'steel']);
  });
});

/** A side of rifles and one enemy tank 200 m away, as much of a world as the reporter reads. */
function board(known: boolean): { w: World; own: Unit[]; foe: Unit; t: { now: number } } {
  const t = { now: 100 };
  const unit = (id: number, owner: number, type: string, x: number): Unit => ({
    id, owner, def: { id: type, role: 'combat', maxHp: 100 }, primary: {}, hp: 100, ammo: 1, pos: { x, z: 0 }, routing: false, moraleState: 'normal', fixed: false, rail: null,
    lastFiredAt: -99, lastDamagedAt: -99, targetId: null, behavior: 'hold', moving: false, status: '', supplyMark: 0,
  } as unknown as Unit);
  const own = [0, 1, 2, 3].map((k) => unit(k + 1, 0, 'infantry', k * 40));
  const foe = unit(9, 1, 'medium_tank', 200);
  const units = new Map([...own, foe].map((u) => [u.id, u]));
  const w = {
    get time() { return t.now; }, get tick() { return t.now * 20; }, tickHz: 20, units, get aliveUnits() { return [...units.values()]; }, ships: [], planes: [], projectiles: [], bombs: [], objectives: [], log: [],
    data: { rules: { simulation: { gravity_mps2: 9.8 } } }, terrain: { heightAt: () => 0 },
    factions: [{ id: 0, alive: true }, { id: 1, alive: true }], hqPos: () => ({ x: 9999, z: 9999 }),
    isHostile: (a: number, b: number) => a !== b, knows: (f: number, u: Unit) => u.owner === f || known,
    spatial: { query: (x: number, z: number, r: number) => [...units.values()].filter((u) => Math.hypot(u.pos.x - x, u.pos.z - z) <= r) },
  } as unknown as World;
  return { w, own, foe, t };
}

describe('the telegrams: the reporter', () => {
  const NAMES_ENEMY = /^(kill|foe|spotted|outnumbered|upperhand|duel|tank(Foot|Gun)$)/;

  const fell = (w: World, u: Unit, by: number): void => { w.log.push({ tick: w.tick, key: 'log.unitLost', params: { unit: u.def.id, weapon: 'rifle', by }, faction: u.owner, severity: 'info' }); };

  it('claims no kill of another side, and a ride by rail is neither a loss nor a new unit', () => {
    const { w, own, foe, t } = board(true);
    const r = new Reporter(w, () => [0], () => 0, () => 0.5);
    own[0].targetId = foe.id;
    own[0].lastFiredAt = 99;
    r.scan();
    (own[3] as { rail: unknown }).rail = {};
    w.units.delete(foe.id);
    fell(w, foe, 2);
    t.now += 1;
    r.scan();
    own[3].rail = null;
    t.now += 1;
    r.scan();
    expect(r.waiting).toBe(0);
    expect(['fresh', 'killTank', 'lossFoot']).not.toContain(r.next()?.key);
  });

  it('thanks for ammunition when it has filled up again, however slowly', () => {
    const { w, own, t } = board(false);
    const r = new Reporter(w, () => [0], () => 0, () => 0.5);
    r.scan();
    own[0].lastFiredAt = 100;
    own[1].ammo = 0; // (new, not filled yet: it has never fired)
    for (let a = 0.29; a < 0.9; a += 0.05) { t.now += 1; own[0].ammo = a; own[1].ammo = a; r.scan(); }
    expect(r.waiting).toBeGreaterThan(0);
    expect(r.next()).toMatchObject({ key: 'resupplied', from: { id: 1 } });
  });

  it('tells of a unit lost and of an enemy killed; a unit that merely left the board is no loss', () => {
    const { w, own, foe, t } = board(true);
    const r = new Reporter(w, () => [0], () => 0, () => 0.5);
    own[0].targetId = foe.id;
    own[0].lastFiredAt = foe.lastDamagedAt = own[1].lastDamagedAt = 99;
    r.scan();
    expect(r.waiting).toBe(0);
    t.now += 1;
    for (const u of [foe, own[1], own[2]]) w.units.delete(u.id); // (own[2] went home: the log has nothing of it)
    fell(w, foe, 0);
    fell(w, own[1], 1);
    r.scan();
    expect(r.waiting).toBe(2);
    // (dice that always take the news; the sender of the one rests before the other is told)
    const first = r.next();
    t.now += 91;
    const second = r.next();
    expect([first?.key, second?.key].sort()).toEqual(['killTank', 'lossFoot']);
    expect([first, second].find((m) => m?.key === 'killTank')).toMatchObject({ enemy: 'medium_tank', foe: 1 });
    expect([first, second].find((m) => m?.key === 'lossFoot')).toMatchObject({ lost: 'infantry', at: { x: 40, z: 0 } });
  });

  it('says nothing of an enemy the side does not know of', () => {
    for (const known of [true, false]) {
      const { w, own, foe, t } = board(known);
      const r = new Reporter(w, () => [0], Math.random, () => 0.5);
      own[0].targetId = foe.id;
      own[0].lastFiredAt = 99;
      foe.lastDamagedAt = 100;
      r.scan();
      const said = own.flatMap((u) => r.doing(u));
      expect(said.some(([k, , more]) => NAMES_ENEMY.test(k) || more?.enemy !== undefined || more?.foe !== undefined)).toBe(known);
      // (and when it is gone, a kill is claimed only of one that was seen)
      w.units.delete(foe.id);
      fell(w, foe, 0);
      t.now += 1;
      r.scan();
      expect(r.waiting).toBe(known ? 1 : 0);
    }
  });

  it('a landing: silence in the hold, the run in, the step ashore, the fight on the beach', () => {
    const { w, own, foe, t } = board(true);
    const r = new Reporter(w, () => [0], () => 0, () => 0.5);
    const ship = { id: 50, owner: 0, def: { id: 'troop_ship', role: 'ship', maxHp: 100 }, primary: null, hp: 100, pos: { x: 0, z: 900 }, status: 'status.shipTroops', lastFiredAt: -99, ship: { aboard: [1], task: { kind: 'lift' } } } as unknown as Unit;
    w.units.set(50, ship);
    const man = own[0] as { rail: unknown };
    (w.ships as Unit[]).push(ship);
    // (the mirror has the stage of a ride and no more: transportsnap.mirrorRide)
    man.rail = { stage: 'aboard', trainId: -1 };
    r.scan();
    expect(r.doing(own[0]).map(([k]) => k)).toEqual(['aboard']);
    // (whoever walks to a station or rides a train is not at sea)
    ship.ship!.aboard.length = 0;
    t.now += 1;
    r.scan();
    expect(r.doing(own[0])).toEqual([]);
    for (let k = 0; k < 4; k++) expect(r.next()?.from.id).not.toBe(1);
    man.rail = { stage: 'craft', trainId: -1 };
    t.now += 1;
    r.scan();
    expect(r.doing(own[0]).map(([k]) => k)).toEqual(['craftRun']);
    man.rail = null;
    own[0].targetId = foe.id;
    own[0].lastFiredAt = t.now += 1;
    r.scan();
    expect(r.waiting).toBe(1);
    expect(r.doing(own[0]).map(([k]) => k)).toContain('beachFight');
    expect(r.next()).toMatchObject({ key: 'landed', from: { id: 1 } });
  });

  it('knows by what it was struck from afar; its own side sees its heavy shells come down', () => {
    for (const owner of [1, 0]) {
      const { w, own, t } = board(false);
      const r = new Reporter(w, () => [0], () => 0, () => 0.5);
      r.scan();
      // (2 s before it comes down 400 m on, at own[0] or in front of it)
      w.projectiles.push({ id: 77, owner, weapon: { id: 'rail_heavy' }, kind: 'shell', pos: { x: -400 - (owner === 0 ? 200 : 0), y: 219.6, z: 0 }, vel: { x: 200, y: -100, z: 0 } } as never);
      t.now += 1;
      r.scan();
      w.projectiles.length = 0;
      expect(r.doing(own[0]).some(([k]) => k === 'heavyHelp')).toBe(false); // (it is still in the air)
      t.now += 2;
      if (owner === 1) own[0].hp = 60;
      r.scan();
      if (owner === 1) expect(r.next()).toMatchObject({ key: 'railHit', from: { id: 1 } });
      expect(r.doing(own[0]).some(([k]) => k === 'heavyHelp')).toBe(owner === 0);
    }
  });

  it('tells of an aircraft that comes down burning, whose it is, and of none far off', () => {
    const { w, own } = board(false);
    const r = new Reporter(w, () => [0], () => 0, () => 0.5);
    const says = (owner: number, x: number): string[] => {
      w.planes.length = 0;
      w.planes.push({ id: 5, owner, kind: 'fighter', state: 'falling', x, z: 0, hp: 0, foe: null } as never);
      return r.doing(own[0]).map(([k]) => k);
    };
    expect(says(1, 200)).toContain('foeDown');
    expect(says(0, 200)).toContain('ownDown');
    expect(says(1, 900)).not.toContain('foeDown');
  });

  it('a pact made and broken, and the end of an enemy, are told once each', () => {
    const { w, t } = board(false);
    const r = new Reporter(w, () => [0], () => 0, () => 0.5);
    let friends = false;
    (w as { isHostile: unknown }).isHostile = (a: number, b: number) => a !== b && !friends;
    r.scan();
    const said: (string | undefined)[] = [];
    for (const change of [() => { friends = true; }, () => { friends = false; }, () => { (w.factions[1] as { alive: boolean }).alive = false; }]) {
      change();
      t.now += 1; r.scan();
      t.now += 1; r.scan();
      expect(r.waiting).toBe(1);
      const m = r.next();
      expect(m?.foe).toBe(1);
      said.push(m?.key);
      t.now += 91; // (the sender rests)
      r.scan();
    }
    expect(said).toEqual(['pactMade', 'pactEnd', 'sideOut']);
  });

  it('mourns those who fell beside it, when it has been quiet for a while', () => {
    const { w, own, t } = board(false);
    const r = new Reporter(w, () => [0], () => 0, () => 0.5);
    own[1].lastDamagedAt = 99;
    r.scan();
    t.now += 1;
    w.units.delete(own[1].id);
    fell(w, own[1], 1);
    r.scan();
    const mourns = (): unknown => r.doing(own[0]).find(([k]) => k === 'mourn')?.[2]?.lost;
    expect(mourns()).toBeUndefined();
    for (let k = 0; k < 6; k++) { t.now += 20; r.scan(); }
    expect(mourns()).toBe('infantry');
  });

  it('hears each entry of the log once, one written in the very tick of its last look too', () => {
    const { w, own, t } = board(false);
    const r = new Reporter(w, () => [0], () => 0, () => 0.5);
    r.scan();
    w.log.push({ tick: w.tick, key: 'log.raidInbound', params: { n: 6, x: 0, z: 0 }, faction: 0, severity: 'warn' });
    t.now += 1;
    r.scan();
    t.now += 1;
    r.scan();
    expect(r.waiting).toBe(1);
    expect(r.next()).toMatchObject({ key: 'raidWarn', foes: 6, from: { id: own[0].id } });
  });
});
