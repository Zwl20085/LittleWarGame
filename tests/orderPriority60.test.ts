import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { byRank, compareRank, drawnMayTake, hqLevel, mayTake, nextLevel, ORDER_AB, ORDER_COUNT, ORDER_PRIORITY, reflex, reflexOf, tenureHolds } from '../src/sim/orderPriority';
import { OWNER_PRIORITY, onRelease, orderView, packOrder, setOwnClock, transfer, unpackOrder, type UnitIntent } from '../src/sim/unitIntent';

interface U { intent?: UnitIntent; manual: unknown; hp: number; id: number }
const unit = (id: number): U => ({ manual: null, hp: 10, id });
const G = { x: 0, z: 0 };
const B = OWNER_PRIORITY;

beforeEach(() => { Object.assign(ORDER_AB, { on: true, tenure: true, reflex: true }); for (const k of Object.keys(ORDER_COUNT) as (keyof typeof ORDER_COUNT)[]) ORDER_COUNT[k] = 0; setOwnClock(1000); });
afterEach(() => { Object.assign(ORDER_AB, { on: true, tenure: true, reflex: true }); setOwnClock(0); });

describe('command priority (orderPriority.ts): the one comparison', () => {
  it('band first, then level, then the older command', () => {
    expect(compareRank({ band: B.axis, level: 'low' }, { band: B.sector, level: 'urgent' })).toBeGreaterThan(0);
    expect(compareRank({ band: B.axis, level: 'high', at: 50 }, { band: B.axis, level: 'normal', at: 10 })).toBeGreaterThan(0);
    expect(compareRank({ band: B.axis, level: 'normal', at: 10 }, { band: B.axis, level: 'normal', at: 50 })).toBeGreaterThan(0);
    const served = byRank([{ id: 1, l: 'normal' as const, at: 5 }, { id: 2, l: 'urgent' as const, at: 9 }, { id: 3, l: 'normal' as const, at: 1 }], (x) => ({ band: 60, level: x.l, at: x.at }), (x) => x.id);
    expect(served.map((x) => x.id)).toEqual([2, 3, 1]);
  });

  it('a level never lifts a command over a higher band; equal commands do not take from each other', () => {
    expect(mayTake({ band: B.axis, level: 'urgent' }, { band: B.arrow, level: 'low' })).toBe(false);
    expect(mayTake({ band: B.arrow, level: 'urgent' }, { band: B.player, level: 'low' })).toBe(false);
    expect(mayTake({ band: B.arrow, level: 'low' }, { band: B.axis, level: 'urgent' })).toBe(true);
    expect(mayTake({ band: B.arrow, level: 'normal', at: 1 }, { band: B.arrow, level: 'normal', at: 9 })).toBe(false);
    expect(mayTake({ band: B.arrow, level: 'urgent' }, { band: B.arrow, level: 'normal' })).toBe(true);
    ORDER_AB.on = false;
    expect(mayTake({ band: B.arrow, level: 'urgent' }, { band: B.arrow, level: 'normal' })).toBe(false);
  });

  it('the door: an axis of a higher level takes a unit from another axis, the loser is told, and the unit knows from whom', () => {
    const u = unit(1);
    const told: string[] = [];
    onRelease('axis', (_: U, why: string) => { told.push(why); });
    setOwnClock(0);
    expect(transfer(u, { owner: 'axis', missionId: 7, goal: G, stance: 'advance', orderAt: 0 }, 'axis')).toBe(true);
    setOwnClock(100); // (past the tenure)
    expect(transfer(u, { owner: 'axis', missionId: 8, goal: G, stance: 'advance', orderAt: 90 }, 'axis')).toBe(false);
    expect(u.intent!.missionId).toBe(7);
    expect(transfer(u, { owner: 'axis', missionId: 8, goal: G, stance: 'advance', level: 'high', orderAt: 90 }, 'axis')).toBe(true);
    expect(u.intent!.missionId).toBe(8);
    expect(u.intent!.from).toBe('axis#7');
    expect(u.intent!.since).toBe(100);
    expect(told).toEqual(['axis']);
    expect(ORDER_COUNT.levelTakes).toBe(1);
    // its own mission's renewal keeps since when and from whom
    setOwnClock(130);
    transfer(u, { owner: 'axis', missionId: 8, goal: { x: 5, z: 5 }, stance: 'assault', level: 'high', orderAt: 90 }, 'axis');
    expect(u.intent!.since).toBe(100);
    expect(u.intent!.from).toBe('axis#7');
    // a direct order beats all
    u.manual = { type: 'hold' };
    expect(transfer(u, { owner: 'arrow', missionId: 9, goal: G, stance: 'advance', level: 'urgent' }, 'arrow')).toBe(false);
  });

  it('tenure: a higher band takes at once; a same-band command that wins by its level waits, unless it is urgent', () => {
    const mk = (): U => { const u = unit(2); setOwnClock(1000); transfer(u, { owner: 'axis', missionId: 1, goal: G, stance: 'advance' }, 'axis'); setOwnClock(1010); return u; };
    let u = mk();
    expect(transfer(u, { owner: 'axis', missionId: 2, goal: G, stance: 'advance', level: 'high' }, 'axis')).toBe(false);
    expect(ORDER_COUNT.tenureRefused).toBe(1);
    expect(transfer(u, { owner: 'axis', missionId: 2, goal: G, stance: 'advance', level: 'urgent' }, 'axis')).toBe(true);
    u = mk();
    expect(transfer(u, { owner: 'counter', missionId: 3, goal: G, stance: 'assault' }, 'counter')).toBe(true); // a higher band: at once
    u = mk();
    expect(transfer(u, { owner: 'crossing' as never, missionId: 3, goal: G, stance: 'march', level: 'low' }, 'x')).toBe(true); // a higher band of the HQ's too
    u = mk();
    setOwnClock(1000 + ORDER_PRIORITY.tenureS);
    expect(transfer(u, { owner: 'axis', missionId: 2, goal: G, stance: 'advance', level: 'high' }, 'axis')).toBe(true);
    u = mk();
    ORDER_AB.tenure = false;
    expect(transfer(u, { owner: 'axis', missionId: 2, goal: G, stance: 'advance', level: 'high' }, 'axis')).toBe(true);
    expect(tenureHolds('axis', 'high', 0, 10)).toBe(false);
  });

  it("the HQ's own levels: relief and counter-stroke urgent, main effort high, holding attack normal, probe low; the player's stand as set", () => {
    expect(hqLevel({ kind: 'axis', reliefOf: 3 })).toBe('urgent');
    expect(hqLevel({ kind: 'axis', mission: 'counter' })).toBe('urgent');
    expect(hqLevel({ kind: 'axis', mission: 'axis' })).toBe('high');
    expect(hqLevel({ kind: 'axis', holding: 'hold' })).toBe('normal');
    expect(hqLevel({ kind: 'axis', holding: 'probe' })).toBe('low');
    expect(hqLevel({ kind: 'axis', shoulderOf: 4 })).toBe('normal');
    expect(hqLevel({ kind: 'axis', manual: true })).toBe('normal');
    expect(hqLevel({ kind: 'axis', manual: true, level: 'urgent' })).toBe('urgent');
    expect(nextLevel('urgent')).toBe('low');
    ORDER_AB.on = false;
    expect(hqLevel({ kind: 'axis', reliefOf: 3 })).toBe('normal');
  });

  it("the capital's last guard is not stripped by a low or normal drawn command", () => {
    const guard = { opRole: 'garrison', opObjective: 'hq:0', owner: 0 };
    expect(drawnMayTake(guard, undefined)).toBe(false);
    expect(drawnMayTake(guard, 'low')).toBe(false);
    expect(drawnMayTake(guard, 'high')).toBe(true);
    expect(drawnMayTake(guard, 'urgent')).toBe(true);
    expect(drawnMayTake({ opRole: 'garrison', opObjective: 'town', owner: 0 }, 'normal')).toBe(true);
    expect(drawnMayTake({ opRole: 'line', opObjective: null, owner: 0 }, 'low')).toBe(true);
    expect(ORDER_COUNT.lastGuardKept).toBe(2);
  });

  it('the panel view packs into one number', () => {
    const u = unit(5);
    setOwnClock(0);
    transfer(u, { owner: 'sector', missionId: 1, goal: G, stance: 'hold' }, 'sector');
    setOwnClock(200);
    transfer(u, { owner: 'arrow', missionId: 12, goal: G, stance: 'assault', level: 'urgent' }, 'arrow');
    const v = orderView(u);
    expect(v).toEqual({ band: B.arrow, level: 3, mission: 12, since: 200, from: B.sector, own: 1 });
    expect(unpackOrder(packOrder(v), v.mission, v.since)).toEqual(v);
  });
});

describe('command priority: the reflex slot', () => {
  it('a reflex lasts at least its time; a lower one does not take the slot from it; two cannot alternate', () => {
    const u = {};
    expect(reflex(u, 'fallBack', 100)).toBe(true);
    // every half second the two ask in turn, as the fall-back order and the crew's hot spot did
    let hot = 0;
    let back = 0;
    for (let t = 100.5; t < 100 + ORDER_PRIORITY.reflex.fallBack.minS; t += 1) { if (reflex(u, 'hotSpot', t)) hot++; if (t < 103 && reflex(u, 'fallBack', t + 0.5)) back++; }
    expect(hot).toBe(0);
    expect(back).toBeGreaterThan(0);
    expect(reflexOf(u, 104)).toBe('fallBack');
    // over and quiet: the slot is free, the command (or the next reflex) goes on
    const later = 100 + ORDER_PRIORITY.reflex.fallBack.minS + ORDER_PRIORITY.reflexQuietS + 0.1;
    expect(reflexOf(u, later)).toBeNull();
    expect(reflex(u, 'hotSpot', later)).toBe(true);
  });

  it('a higher reflex takes the slot at once; the recall home is not broken by shellfire', () => {
    const u = {};
    expect(reflex(u, 'shellfire', 10)).toBe(true);
    expect(reflex(u, 'recallHome', 10.5)).toBe(true);
    expect(ORDER_COUNT.reflexPreempted).toBe(1);
    for (let t = 11; t < 40; t += 0.5) { expect(reflex(u, 'recallHome', t)).toBe(true); expect(reflex(u, 'shellfire', t)).toBe(false); }
    ORDER_AB.reflex = false;
    expect(reflex(u, 'shellfire', 40)).toBe(true);
  });

  it('cost at 2,500 units: one reflex question, one door renewal and one panel view each', () => {
    const us = Array.from({ length: 2500 }, (_, i) => unit(i));
    for (const u of us) transfer(u, { owner: 'sector', missionId: 1, goal: G, stance: 'hold' }, 'sector');
    // (CPU time of this process, not wall time: the machine is shared)
    const c0 = process.cpuUsage();
    let x = 0;
    for (let k = 0; k < 20; k++) for (const u of us) { if (reflex(u, 'hotSpot', k)) x++; transfer(u, { owner: 'sector', missionId: 1, goal: G, stance: 'hold' }, 'sector'); x += packOrder(orderView(u)); }
    const c = process.cpuUsage(c0);
    const ms = (c.user + c.system) / 1000 / 20;
    process.stdout.write(`ORDER PRIORITY cost: ${ms.toFixed(2)} CPU ms for 2,500 units (reflex + renewal + view)\n`);
    // counted work: the door made no handover, and refused nothing in 50,000 renewals
    expect([ORDER_COUNT.levelTakes, ORDER_COUNT.tenureRefused]).toEqual([0, 0]);
    expect(x).toBeGreaterThan(0);
    expect(ms).toBeLessThan(20);
  });
});
