import { describe, expect, it } from 'vitest';
import { COVER_ROWS, coverSlots, FIGHTS, fightPosture, FIRE_TURN, firingMask, LAY, MAN_GAP, takePlace, type SquadLay } from '../src/render/units/squadCover';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { applySnapshot, makeSnapshot, newCursor } from '../src/sim/snapshot';
import { COVER_KINDS, type CombatState, type CoverKind } from '../src/sim/squadTable';

/** 5.2 the drawn squad in a fight: places along the cover, postures, fire in turns; and the state in the snapshot. */
describe('men on the cover', () => {
  it('stand no nearer each other than the gap, irregularly, within the width and never in front of the cover', () => {
    const out = new Float64Array(64);
    for (const kind of COVER_KINDS) for (const mid of [true, false]) for (let seed = 1; seed < 40; seed++) {
      const n = 8;
      coverSlots(kind, n, seed, mid, out);
      const gap = mid ? MAN_GAP.mid : MAN_GAP.close;
      const depths = new Set<string>();
      for (let i = 0; i < n; i++) {
        expect(out[i * 2]).toBeLessThanOrEqual(0);
        expect(Math.abs(out[i * 2 + 1])).toBeLessThan((mid ? COVER_ROWS[kind].midM : COVER_ROWS[kind].closeM) * 0.6);
        depths.add(out[i * 2].toFixed(2));
        for (let j = 0; j < i; j++) expect(Math.hypot(out[i * 2] - out[j * 2], out[i * 2 + 1] - out[j * 2 + 1])).toBeGreaterThanOrEqual(gap - 1e-6);
      }
      expect(depths.size).toBeGreaterThan(4);
    }
  });
  it('posture follows the state and the cover, not a dice', () => {
    for (let k = 0; k < 8; k++) {
      expect(fightPosture('pinned', 'wall', k, true)).toBe('prone');
      expect(fightPosture('fire', 'wall', k, true)).toBe('kneel');
      expect(fightPosture('fire', 'none', k, true)).toBe('prone');
      expect(fightPosture('bound', 'none', k, true)).toBe('prone'); // (down once, down until it leaves)
      expect(fightPosture('assault', 'none', k, true)).toBe('kneel');
    }
    expect(FIGHTS.has('march')).toBe(false);
  });
  it('men fire in turns: some, seldom all, and the mask holds for a whole turn', () => {
    expect(firingMask(false, 8, 3, 10)).toBe(0);
    let all = 0;
    for (let i = 0; i < 100; i++) {
      const m = firingMask(true, 8, 3, i * FIRE_TURN.s + 0.01);
      expect(m).not.toBe(0);
      expect(firingMask(true, 8, 3, i * FIRE_TURN.s + 0.5)).toBe(m);
      if (m === 255) all++;
    }
    expect(all).toBeLessThan(10);
  });
});

describe('combat state in the snapshot', () => {
  it('travels to the mirror world', () => {
    const cfg = { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1 } as const;
    const data = loadGameData();
    const a = createMatch(data, cfg);
    const b = createMatch(data, cfg);
    const u = a.world.aliveUnits.find((x) => x.def.kind === 'infantry')!;
    const v = a.world.aliveUnits.find((x) => x.def.kind === 'infantry' && x !== u)!;
    u.combat = 'broken'; u.coverKind = 'house'; u.face = 1.25; u.routing = true;
    applySnapshot(b, makeSnapshot(a, newCursor(), 0), 0);
    const m = b.world.units.get(u.id)!;
    expect([m.combat, m.coverKind, m.face, m.routing]).toEqual(['broken', 'house', 1.25, true]);
    expect(b.world.units.get(v.id)!.combat).toBe('march');
  });
});

describe('a place taken in a fight is kept', () => {
  const lie = (l: SquadLay | null, state: CombatState, x: number, face: number, o: { halted?: boolean; kind?: CoverKind; frontageM?: number; n?: number } = {}): SquadLay | null => takePlace(l, state, o.halted ?? true, x, 0, o.kind ?? 'none', face, o.frontageM ?? 0, o.n ?? 8);
  it('another target, another cover beside it, a casualty or a step do not get the men up; leaving it, a flank or a rout does', () => {
    const l = lie(null, 'fire', 0, 0)!;
    expect(l).toMatchObject({ x: 0, face: 0, n: 8 });
    expect(lie(l, 'fire', 0, LAY.turn - 0.1, { n: 6 })).toBe(l);
    expect(lie(l, 'pinned', LAY.leaveM - 1, 0, { kind: 'wall', halted: false })).toBe(l);
    expect(lie(l, 'fire', LAY.leaveM + 1, 0, { halted: false })).toBeNull();
    expect(lie(l, 'fire', 0, LAY.turn + 0.1)).toMatchObject({ face: LAY.turn + 0.1 });
    expect(lie(l, 'broken', 0, 0, { halted: false })).toBeNull();
    // (it deploys over its frontage: down once more along the whole of it, and stays there when that is taken back)
    const wide = lie(l, 'fire', 0, 0, { frontageM: 60 })!;
    expect(wide.frontageM).toBe(60);
    expect(lie(wide, 'fire', 0, 0)).toBe(wide);
  });
});
