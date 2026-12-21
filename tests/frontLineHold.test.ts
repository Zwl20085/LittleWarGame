import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { issueFrontOrder } from '../src/sim/fronts';
import { aiOrder, frontHoldingSticky, HOLD_ANCHOR, HOLD_GRACE, HOLD_LINE, holdAnchorLocked, holdLineBreached, holdLineIntruders } from '../src/sim/frontLineHold';
import type { FrontOrder } from '../src/sim/types';
import { headingTo, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 hold-line stability: a hold line is not re-planned too soon or by too little. */
const data = loadGameData();

function setup(): { w: World; centre: V2; toward: number } {
  const m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true });
  const w = m.world;
  const hq = w.hqPos(0);
  const mid = { x: w.terrain.width / 2, z: w.terrain.depth / 2 };
  const toward = headingTo(hq, mid);
  return { w, centre: { x: hq.x + Math.cos(toward) * 350, z: hq.z + Math.sin(toward) * 350 }, toward };
}

const at = (p: V2, h: number, d: number): V2 => ({ x: p.x + Math.cos(h) * d, z: p.z + Math.sin(h) * d });
/** An order as the AI planners give it (theatre / frontresponse mark theirs with aiOrder). */
const hold = (w: World, kind: FrontOrder['kind'], a: V2): FrontOrder => aiOrder({ kind, a: { ...a }, b: null, issuedAt: w.time, manual: false });
/** A player's (or zone garrison's) order: never held back. */
const player = (w: World, kind: FrontOrder['kind'], a: V2): FrontOrder => ({ kind, a: { ...a }, b: null, issuedAt: w.time, manual: true });
const advance = (w: World, s: number): void => { w.tick += Math.round(s * w.tickHz); };

describe('5.1 hold-line stability (frontLineHold)', () => {
  it('a hold line stands for minLifeS against a re-plan elsewhere, then may move', () => {
    const { w, centre, toward } = setup();
    const f = w.factions[0];
    const s = f.fronts[0];
    issueFrontOrder(w, f, s, hold(w, 'defend', centre));
    expect(s.order.a).toEqual(centre);
    const far = at(centre, toward, 200);
    advance(w, 30);
    issueFrontOrder(w, f, s, hold(w, 'defend', far));
    expect(s.order.a).toEqual(centre);
    advance(w, HOLD_LINE.minLifeS);
    issueFrontOrder(w, f, s, hold(w, 'defend', far));
    expect(s.order.a).toEqual(far);
  });

  it('a shift under minShiftM is never applied; a defend -> fortify upgrade of the line passes', () => {
    const { w, centre, toward } = setup();
    const f = w.factions[0];
    const s = f.fronts[0];
    issueFrontOrder(w, f, s, hold(w, 'defend', centre));
    advance(w, HOLD_LINE.minLifeS + 60);
    issueFrontOrder(w, f, s, hold(w, 'defend', at(centre, toward, HOLD_LINE.minShiftM - 20)));
    expect(s.order.a).toEqual(centre);
    issueFrontOrder(w, f, s, hold(w, 'fortify', centre));
    expect(s.order.kind).toBe('fortify');
    // Other kinds are posture decisions and always pass.
    issueFrontOrder(w, f, s, hold(w, 'attack', at(centre, toward, 30)));
    expect(s.order.kind).toBe('attack');
  });

  it("a player's order is never held back by the lock", () => {
    const { w, centre, toward } = setup();
    const f = w.factions[0];
    const s = f.fronts[0];
    issueFrontOrder(w, f, s, hold(w, 'defend', centre));
    advance(w, 10);
    const near = at(centre, toward, 30);
    issueFrontOrder(w, f, s, player(w, 'defend', near));
    expect(s.order.a).toEqual(near);
    const far = at(centre, toward, 200);
    issueFrontOrder(w, f, s, player(w, 'fortify', far));
    expect(s.order.a).toEqual(far);
  });

  it('a breach behind the line (breachMinUnits known enemies, seen for releaseHoldS) releases it early', () => {
    const { w, centre, toward } = setup();
    const f = w.factions[0];
    const s = f.fronts[0];
    issueFrontOrder(w, f, s, hold(w, 'defend', centre));
    expect(holdLineBreached(w, f, s.line!)).toBe(false);
    // One enemy squad 100 m behind the line (home side): a patrol, not a breach.
    const behind = at(centre, toward + Math.PI, 100);
    const back = at(centre, toward + Math.PI, 200);
    w.spawnUnit(1, 'infantry', behind, w.factions[1].fronts[0].id);
    w.spatial.rebuild(w.aliveUnits);
    expect(holdLineBreached(w, f, s.line!)).toBe(true);
    expect(holdLineIntruders(w, f, s.line!)).toBe(1);
    advance(w, 10);
    issueFrontOrder(w, f, s, hold(w, 'defend', back));
    advance(w, HOLD_ANCHOR.releaseHoldS);
    issueFrontOrder(w, f, s, hold(w, 'defend', back));
    expect(s.order.a).toEqual(centre);
    // A second one: the breach must still be there releaseHoldS later.
    w.spawnUnit(1, 'infantry', at(behind, toward + Math.PI / 2, 30), w.factions[1].fronts[0].id);
    w.spatial.rebuild(w.aliveUnits);
    expect(holdLineIntruders(w, f, s.line!)).toBe(2);
    issueFrontOrder(w, f, s, hold(w, 'defend', back));
    expect(s.order.a).toEqual(centre);
    advance(w, HOLD_ANCHOR.releaseHoldS);
    issueFrontOrder(w, f, s, hold(w, 'defend', back));
    expect(s.order.a).toEqual(back);
  });
});

describe('5.1 anchor hysteresis for holding fronts on AI orders (frontLineHold.holdAnchorLocked)', () => {
  it('keeps the anchor of a holding AI-ordered front for minLifeS; a far move (held releaseHoldS), a player order or not holding pass', () => {
    const { w, centre, toward } = setup();
    const f = w.factions[0];
    const s = f.fronts[0];
    s.order = hold(w, 'attack', at(centre, toward, 600));
    s.front = { ...centre };
    s.facing = toward;
    const drift = at(centre, toward, 120);
    const far = at(centre, toward, HOLD_ANCHOR.farM + 10);
    expect(holdAnchorLocked(w, f, s, drift, true)).toBe(true);
    // A different place for one think only: the anchor stays.
    expect(holdAnchorLocked(w, f, s, far, true)).toBe(true);
    advance(w, 4);
    expect(holdAnchorLocked(w, f, s, drift, true)).toBe(true);
    // Far on every think for releaseHoldS: released.
    expect(holdAnchorLocked(w, f, s, far, true)).toBe(true);
    advance(w, HOLD_ANCHOR.releaseHoldS / 2);
    expect(holdAnchorLocked(w, f, s, far, true)).toBe(true);
    advance(w, HOLD_ANCHOR.releaseHoldS / 2);
    expect(holdAnchorLocked(w, f, s, far, true)).toBe(false);
    expect(holdAnchorLocked(w, f, s, drift, true)).toBe(true);
    advance(w, HOLD_ANCHOR.minLifeS);
    expect(holdAnchorLocked(w, f, s, drift, true)).toBe(false);
    // The anchor moved: its life starts again.
    s.front = { ...drift };
    expect(holdAnchorLocked(w, f, s, at(drift, toward, 100), true)).toBe(true);
    // Not holding, or a player's order: never held.
    expect(holdAnchorLocked(w, f, s, at(drift, toward, 100), false)).toBe(false);
    s.order = player(w, 'attack', at(centre, toward, 600));
    expect(holdAnchorLocked(w, f, s, at(drift, toward, 100), true)).toBe(false);
  });

  it('breachMinUnits known enemies behind the anchor line for releaseHoldS release it; one does not', () => {
    const { w, centre, toward } = setup();
    const f = w.factions[0];
    const s = f.fronts[0];
    s.order = hold(w, 'attack', at(centre, toward, 600));
    s.front = { ...centre };
    s.facing = toward;
    const next = at(centre, toward, 100);
    expect(holdAnchorLocked(w, f, s, next, true)).toBe(true);
    const behind = w.terrain.freeNear(at(centre, toward + Math.PI, 120), 40);
    w.spawnUnit(1, 'infantry', behind, w.factions[1].fronts[0].id);
    w.spatial.rebuild(w.aliveUnits);
    expect(holdAnchorLocked(w, f, s, next, true)).toBe(true);
    advance(w, HOLD_ANCHOR.releaseHoldS + 5);
    expect(holdAnchorLocked(w, f, s, next, true)).toBe(true);
    w.spawnUnit(1, 'infantry', w.terrain.freeNear(at(behind, toward + Math.PI / 2, 30), 40), w.factions[1].fronts[0].id);
    w.spatial.rebuild(w.aliveUnits);
    expect(holdAnchorLocked(w, f, s, next, true)).toBe(true);
    advance(w, HOLD_ANCHOR.releaseHoldS);
    expect(holdAnchorLocked(w, f, s, next, true)).toBe(false);
  });
});

describe('5.1 holding grace (frontLineHold.frontHoldingSticky)', () => {
  it('a posture flip out of hold keeps the front holding for graceS where it stood; a push, a withdrawal or a move ends it at once', () => {
    const { w, centre, toward } = setup();
    const s = w.factions[0].fronts[0];
    s.front = { ...centre };
    s.posture = 'hold';
    s.mode = 'advance';
    expect(frontHoldingSticky(w, s)).toBe(true);
    s.posture = 'cautious';
    advance(w, HOLD_GRACE.graceS - 5);
    expect(frontHoldingSticky(w, s)).toBe(true);
    advance(w, 10);
    expect(frontHoldingSticky(w, s)).toBe(false);
    // Back to hold, then a push: no grace.
    s.posture = 'hold';
    expect(frontHoldingSticky(w, s)).toBe(true);
    s.posture = 'assault';
    s.mode = 'push';
    expect(frontHoldingSticky(w, s)).toBe(false);
    s.mode = 'advance';
    expect(frontHoldingSticky(w, s)).toBe(false);
    // A flip with the front point moving off: no grace.
    s.posture = 'hold';
    expect(frontHoldingSticky(w, s)).toBe(true);
    s.posture = 'cautious';
    s.front = at(centre, toward, HOLD_GRACE.driftM + 20);
    expect(frontHoldingSticky(w, s)).toBe(false);
    // A withdrawal: none.
    s.front = { ...centre };
    s.posture = 'hold';
    expect(frontHoldingSticky(w, s)).toBe(true);
    s.posture = 'withdraw';
    expect(frontHoldingSticky(w, s)).toBe(false);
  });
});
