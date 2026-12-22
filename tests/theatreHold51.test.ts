import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { MOVE_SCALE_AB } from '../src/data/moveScale';
import { aiOrder } from '../src/sim/frontLineHold';
import { frontUnits, issueFrontOrder } from '../src/sim/fronts';
import { createMatch } from '../src/sim/sim';
import { thinkTheatre } from '../src/sim/theatre';
import { fallBackArrived, hostileBetween, LINE_HOLD, LINE_HOLD_AB, lineRiflemen, reachableLine } from '../src/sim/theatreHold';
import type { Front } from '../src/sim/types';
import { dist } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 defence lines that get manned (theatreHold.ts; theatre.ts holdStance / defendPoint). */

function makeWorld(): World {
  const m = createMatch(loadGameData(), { mapId: 'generated', factions: 2, infoMode: 'open', seed: 21, difficulty: 'normal', playerSlot: 0, spectate: true });
  m.world.spatial.rebuild(m.world.aliveUnits);
  return m.world;
}

/** Put every line rifleman of front `s` `d` m from its slot (slots at the units, then moved away). */
function slotsAt(w: World, s: Front, d: number): number {
  const rif = lineRiflemen(frontUnits(w, 0, s.id));
  s.slots = {};
  for (const u of rif) s.slots[u.id] = { x: u.pos.x + d, z: u.pos.z };
  return rif.length;
}

describe('5.1 fall-back holds until its riflemen are on the line, then defends it', () => {
  afterEach(() => { LINE_HOLD_AB.fallBackArrive = true; MOVE_SCALE_AB.on = true; });

  it('fallBackArrived: share of line riflemen within arriveM of their slots', () => {
    const w = makeWorld();
    const s = w.factions[0].fronts[0];
    const units = frontUnits(w, 0, s.id);
    expect(slotsAt(w, s, LINE_HOLD.arriveM * 3)).toBeGreaterThan(0);
    expect(fallBackArrived(s, units)).toBe(false);
    slotsAt(w, s, LINE_HOLD.arriveM / 2);
    expect(fallBackArrived(s, units)).toBe(true);
  });

  it('a calm fall-back is not released to attack while the riflemen march; once there it becomes a defend of the same line', () => {
    const waitS = 70; // > stanceMinS + calmS, < arriveMaxS of march at scale 1
    const run = (on: boolean, arrived: boolean): string => {
      LINE_HOLD_AB.fallBackArrive = on;
      const w = makeWorld();
      const f = w.factions[0];
      const s = f.fronts[0];
      const back = { ...f.fronts[0].front };
      issueFrontOrder(w, f, s, aiOrder({ kind: 'fallBack', a: back, b: null, issuedAt: w.time, manual: false }));
      expect(s.order.kind).toBe('fallBack');
      thinkTheatre(w, f); // stance clock starts; calm (no enemy near)
      w.tick += Math.round(waitS * w.tickHz);
      slotsAt(w, s, arrived ? 0 : LINE_HOLD.arriveM * 4);
      thinkTheatre(w, f);
      if (s.order.kind === 'fallBack') slotsAt(w, s, arrived ? 0 : LINE_HOLD.arriveM * 4);
      return s.order.kind;
    };
    // At the shipped scale the march limit may already be over by then (arriveMaxS is march time): the line is defended.
    const over = waitS * (loadGameData().moveScale ?? 1) >= LINE_HOLD.arriveMaxS;
    expect(run(true, false)).toBe(over ? 'defend' : 'fallBack');
    expect(run(true, true)).toBe('defend');
    MOVE_SCALE_AB.on = false;
    expect(run(true, false)).toBe('fallBack');
    expect(run(true, true)).toBe('defend');
    expect(run(false, false)).not.toBe('fallBack');
  });
});

describe('5.1 defend lines only where the front can reach them', () => {
  it('reachableLine: within reachM of the riflemen and no hostile front between', () => {
    const w = makeWorld();
    const s = w.factions[0].fronts[0];
    const units = frontUnits(w, 0, s.id);
    const rif = lineRiflemen(units);
    const c = { x: rif.reduce((a, u) => a + u.pos.x, 0) / rif.length, z: rif.reduce((a, u) => a + u.pos.z, 0) / rif.length };
    const near = { x: c.x + LINE_HOLD.reachM * 0.75, z: c.z };
    const far = { x: c.x + LINE_HOLD.reachM * 1.5, z: c.z };
    expect(reachableLine(w, 0, s, units, near)).toBe(true);
    expect(reachableLine(w, 0, s, units, far)).toBe(false);
    // An enemy front across the way blocks it; the same squads at the line itself (its own ground) do not.
    const mid = { x: c.x + LINE_HOLD.reachM * 0.35, z: c.z };
    for (let i = 0; i < LINE_HOLD.blockUnits; i++) w.spawnUnit(1, 'infantry', { x: mid.x, z: mid.z + i * 8 }, w.factions[1].fronts[0].id);
    w.spatial.rebuild(w.aliveUnits);
    expect(hostileBetween(w, 0, c, near)).toBe(true);
    expect(reachableLine(w, 0, s, units, near)).toBe(false);
    expect(hostileBetween(w, 0, near, { x: near.x - 5, z: near.z })).toBe(false);
    expect(dist(c, near)).toBeLessThan(LINE_HOLD.reachM);
  });
});
