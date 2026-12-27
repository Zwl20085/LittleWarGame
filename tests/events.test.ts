import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch, step } from '../src/sim/sim';
import { areaKey, battleRecords, finalizeBattleLog } from '../src/sim/events';

const RUN_S = 240;

function run(seconds: number): ReturnType<typeof createMatch> {
  const match = createMatch(loadGameData(), {
    mapId: 'generated', factions: 4, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: true,
  });
  for (let i = 0; i < seconds * match.world.tickHz; i++) {
    step(match);
    match.world.fx.length = 0;
  }
  return match;
}

describe('battle-event log', () => {
  it('records fights and captures consistently, and is reproducible', () => {
    // (240 s: with the small army of the tests the opening takes the free places first. The sides come together step by step, and the first
    // fight begins between 80 and 175 s: seeds 5, 7 and 11)
    const a = run(RUN_S);
    const w = a.world;
    const log = w.battle;
    expect(log.engagements.length + log.openEng.size).toBeGreaterThan(0);
    expect(log.samples.length).toBeGreaterThan(10);
    // Every recorded capture's new owner matches the latest capture of that place.
    const last = new Map<string, number>();
    for (const c of log.captures) last.set(c.obj, c.to);
    for (const [obj, to] of last) {
      const o = w.objectives.find((x) => x.id === obj)!;
      expect(o.owner).toBe(to);
    }
    // Settlement areas map to their objective id.
    const o = w.objectives[0];
    expect(areaKey(w, o.pos)).toBe(o.id);
    finalizeBattleLog(w);
    expect(log.openEng.size).toBe(0);
    const b = run(RUN_S);
    finalizeBattleLog(b.world);
    expect(JSON.stringify(battleRecords(b.world.battle))).toBe(JSON.stringify(battleRecords(log)));
  }, 300000);
});
