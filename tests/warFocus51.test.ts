import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { chooseDirective } from '../src/sim/directive';
import { runOperation } from '../src/sim/doctrine';
import { DUEL_STORM_AB } from '../src/sim/duelStorm';
import { frontUnits } from '../src/sim/fronts';
import { createMatch } from '../src/sim/sim';
import { assessFinisher, ENDGAME, forcedStorm } from '../src/sim/storm';
import type { Faction } from '../src/sim/types';
import { dist } from '../src/sim/vec';
import { duelHomePoint, duelLead, duelLeader, duelTrailer, finishScoreMul, FOCUS, FOCUS_AB, pairYields } from '../src/sim/warFocus';
import type { World } from '../src/sim/world';

/** 5.1 war focus (src/sim/warFocus.ts): one duel leader, the trailer holds home; mutual pairs resolve. */

const data = loadGameData();

function makeWorld(factions: number): World {
  const m = createMatch(data, { mapId: 'generated', factions, infoMode: 'open', seed: 21, difficulty: 'normal', playerSlot: 0, spectate: true });
  m.world.spatial.rebuild(m.world.aliveUnits);
  return m.world;
}

/** Both sides of a 2-faction world aim at each other; populations as given. */
function duelWorld(popA: number, popB: number): { w: World; a: Faction; b: Faction } {
  const w = makeWorld(2);
  const [a, b] = w.factions;
  a.command.finishTarget = 1;
  b.command.finishTarget = 0;
  a.popPresent = popA;
  b.popPresent = popB;
  return { w, a, b };
}

const think = (w: World, f: Faction): void => assessFinisher(w, f, 1000, new Map([[f.id === 0 ? 1 : 0, 1000]]));

describe('5.1 war focus: duel leader', () => {
  afterEach(() => {
    FOCUS_AB.duelLeader = true;
    FOCUS_AB.duelHome = true;
  });

  it('only the larger side finishes; the smaller one (>= ENDGAME.duelPopRatio, a finisher before) does not', () => {
    const { w, a, b } = duelWorld(1050, 1000);
    think(w, a);
    think(w, b);
    expect(a.command.finisher).toBe(true);
    expect(b.command.finisher).toBe(false);
    expect(b.popPresent / a.popPresent).toBeGreaterThanOrEqual(ENDGAME.duelPopRatio);
    // A/B off: the 5.1 endgame rule, both finish (the symmetric duel).
    FOCUS_AB.duelLeader = false;
    think(w, b);
    expect(b.command.finisher).toBe(true);
  });

  it('two finishers carried into the duel: the smaller drops, the larger keeps the lead', () => {
    const { w, a, b } = duelWorld(950, 1000);
    a.command.finisher = true;
    b.command.finisher = true;
    think(w, a);
    think(w, b);
    expect(a.command.finisher).toBe(false);
    expect(b.command.finisher).toBe(true);
  });

  it('equal numbers: one side leads, the other does not (deterministic; 6.0: the dice of the match pick it, not the think order)', () => {
    const { w, a, b } = duelWorld(1000, 1000);
    for (const f of [b, a, b, a]) think(w, f);
    expect(a.command.finisher).not.toBe(b.command.finisher);
    // The leader keeps it at equal numbers.
    const lead = a.command.finisher ? a : b;
    for (const f of [a, b, a, b]) think(w, f);
    expect(lead.command.finisher).toBe(true);
    expect((lead === a ? b : a).command.finisher).toBe(false);
  });

  it('hysteresis: the trailer takes the lead only at duelSwitchRatio; the leader keeps it until then', () => {
    const { w, a, b } = duelWorld(1001, 1000);
    think(w, a);
    b.popPresent = 1100;
    think(w, b);
    think(w, a);
    expect(a.command.finisher).toBe(true);
    expect(b.command.finisher).toBe(false);
    b.popPresent = Math.ceil(a.popPresent * FOCUS.duelSwitchRatio);
    think(w, b);
    think(w, a);
    expect(b.command.finisher).toBe(true);
    expect(a.command.finisher).toBe(false);
    expect(duelLead(w, a, a.popPresent / b.popPresent)).toBe(false);
  });
});

describe('6.0: an exactly equal duel is decided by the match seed, not by who thinks first', () => {
  it('the same side leads whichever HQ thinks first', () => {
    const leaders = [true, false].map((aFirst) => {
      const { w, a, b } = duelWorld(1000, 1000);
      for (const f of aFirst ? [a, b, a, b] : [b, a, b, a]) think(w, f);
      expect(a.command.finisher).not.toBe(b.command.finisher);
      return a.command.finisher ? 0 : 1;
    });
    expect(leaders[0]).toBe(leaders[1]);
  });
});

describe('5.1 war focus: a lead must be won in the duel; the leader storms', () => {
  afterEach(() => {
    FOCUS_AB.duelLeader = true;
    FOCUS_AB.forcedGather = false;
    DUEL_STORM_AB.on = true;
  });

  it('a finisher carried into the duel at < 1 x the enemy does not keep "leading"; the larger side takes the lead', () => {
    const { w, a, b } = duelWorld(930, 1000);
    a.command.finisher = true;
    think(w, a);
    expect(a.command.finisher).toBe(false);
    think(w, b);
    expect(b.command.finisher).toBe(true);
    expect(duelLeader(w, b)).toBe(true);
    expect(duelLeader(w, a)).toBe(false);
  });

  it("the leader's capital siege is forced whatever the army ratio (army ratio well under ENDGAME.duelForceRatio)", () => {
    const { w, a, b } = duelWorld(1000, 1200);
    think(w, b);
    const s = b.fronts[0];
    s.targetCity = 0;
    b.command.finishArmyRatio = ENDGAME.duelForceRatio / 2;
    expect(forcedStorm(b, s, w)).toBe(true);
    FOCUS_AB.duelLeader = false;
    expect(forcedStorm(b, s, w)).toBe(false);
    expect(a.command.finisher).toBe(false);
  });

  it('forcedGather: a forced capital siege whose body is far goes to assault (gathering) at once; off, it stays in form', () => {
    DUEL_STORM_AB.on = false; // the duel storm (duelStorm.ts) gathers in the assault phase by itself
    const run = (gather: boolean): string => {
      FOCUS_AB.forcedGather = gather;
      const { w, b } = duelWorld(1000, 1200);
      think(w, b);
      const s = b.fronts[0];
      s.targetCity = 0;
      s.targetPos = { ...w.hqPos(0) };
      s.targetObjective = null;
      s.op = 'siege';
      s.opLocked = true;
      const units = frontUnits(w, 1, s.id);
      runOperation(w, b, s, units);
      runOperation(w, b, s, units);
      return s.opPhase;
    };
    expect(run(true)).toBe('assault');
    expect(run(false)).not.toBe('assault');
  });
});

describe('5.1 war focus: the duel trailer holds home', () => {
  afterEach(() => {
    FOCUS_AB.duelHome = true;
  });

  it('the trailer contracts; its fronts hold a ring homeHoldM round its own capital', () => {
    const { w, a, b } = duelWorld(1200, 1000);
    think(w, a);
    think(w, b);
    expect(duelTrailer(w, b)).toBe(true);
    expect(duelTrailer(w, a)).toBe(false);
    chooseDirective(w, b);
    expect(b.directive.kind).toBe('contract');
    chooseDirective(w, a);
    expect(a.directive.kind).toBe('offensive');
    const s = b.fronts[0];
    s.front = { x: w.hqPos(1).x + 1500, z: w.hqPos(1).z };
    const p = duelHomePoint(w, b, s)!;
    expect(Math.abs(dist(p, w.hqPos(1)) - FOCUS.homeHoldM)).toBeLessThan(130);
    expect(duelHomePoint(w, a, a.fronts[0])).toBeNull();
    FOCUS_AB.duelHome = false;
    expect(duelTrailer(w, b)).toBe(false);
    expect(duelHomePoint(w, b, s)).toBeNull();
  });
});

describe('5.1 war focus: mutual pairs with 3+ sides', () => {
  afterEach(() => {
    FOCUS_AB.pairYield = false;
  });

  it('the weaker side of a mutual pair scores the stronger one pairYieldScoreMul worse; the stronger one does not', () => {
    FOCUS_AB.pairYield = true; // off by default (seed 11 regression not attributed)
    const w = makeWorld(4);
    const [f0, f1] = w.factions;
    for (const g of w.factions) g.popPresent = 1000;
    f0.command.finishTarget = 1;
    f1.command.finishTarget = 0;
    f1.popPresent = 1200;
    expect(pairYields(w, f0, f1)).toBe(true);
    expect(finishScoreMul(w, f0, f1)).toBe(FOCUS.pairYieldScoreMul);
    expect(pairYields(w, f1, f0)).toBe(false);
    // Not mutual: no yield.
    expect(pairYields(w, f0, w.factions[2])).toBe(false);
    FOCUS_AB.pairYield = false;
    expect(finishScoreMul(w, f0, f1)).toBe(1);
  });

  it('hysteresis: a side already on the stronger one keeps it below pairSwitchRatio; exact ties: the higher id yields', () => {
    FOCUS_AB.pairYield = true;
    const w = makeWorld(4);
    const [f0, f1] = w.factions;
    f0.command.finishTarget = 1;
    f1.command.finishTarget = 0;
    f0.popPresent = 1000;
    f1.popPresent = 1050;
    expect(pairYields(w, f0, f1)).toBe(false);
    f1.popPresent = 1000 * FOCUS.pairSwitchRatio + 1;
    expect(pairYields(w, f0, f1)).toBe(true);
    // Not yet on it (another target): a stronger mutual candidate is avoided at once.
    f0.command.finishTarget = 2;
    f1.popPresent = 1050;
    expect(pairYields(w, f0, f1)).toBe(true);
    f1.popPresent = 1000;
    expect(pairYields(w, f0, f1)).toBe(false);
    f1.command.finishTarget = -1;
    w.factions[2].command.finishTarget = 0;
    w.factions[2].popPresent = 1000;
    f0.command.finishTarget = 3;
    expect(pairYields(w, f0, w.factions[2])).toBe(false);
  });

  it('no pair rule in a duel (the duel rule applies)', () => {
    const { w, a, b } = duelWorld(1000, 1500);
    expect(pairYields(w, a, b)).toBe(false);
  });
});
