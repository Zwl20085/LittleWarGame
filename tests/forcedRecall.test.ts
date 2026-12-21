import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch, step } from '../src/sim/sim';
import { CommandBus, type Command } from '../src/sim/commands';
import { thinkHighCommand } from '../src/sim/command';
import { HOME, isRecalled } from '../src/sim/homeguard';
import { headingTo } from '../src/sim/vec';

/**
 * 5.1 (Lead decision): a FORCED player directive is binding on fronts under a home-defence recall:
 * the recall ends (homeguard.releaseRecall) and they answer the directive; while it stands they are
 * not recalled again. A non-forced directive leaves the recall as before (the front keeps resp.home).
 */
type M = ReturnType<typeof createMatch>;

function setup(): M {
  const match = createMatch(loadGameData(), { mapId: 'generated', factions: 4, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: false });
  for (let i = 0; i < 90 * match.world.tickHz; i++) { step(match); match.world.fx.length = 0; }
  return match;
}

function issue(match: M, cmd: Command): void {
  const bus = new CommandBus();
  bus.issue(match, 0, cmd);
  bus.flush(match);
}

/** Put front 0 under an active home-defence recall, the way homeguard.recall does. */
function recallFront0(match: M): number {
  const f = match.world.factions[0];
  const ht = f.command.homeThreat;
  const id = f.fronts[0].id;
  ht.active = true;
  ht.since = match.world.time;
  ht.recall = [id];
  ht.recallAt = { [id]: match.world.time };
  return id;
}

describe('forced directive vs home-defence recall (5.1)', () => {
  it('forced contract: the recall ends, every front falls back or defends, none attacks, none is recalled again', () => {
    const match = setup();
    const { world } = match;
    const f = world.factions[0];
    const id = recallFront0(match);
    issue(match, { type: 'setDirective', kind: 'contract', force: true });
    expect(f.command.homeThreat.recall).not.toContain(id);
    for (const s of f.fronts) {
      expect(['fallBack', 'defend']).toContain(s.order.kind);
      expect(s.order.manual).toBe(true);
      expect(['resp.contract', 'resp.contractHold']).toContain(s.response);
    }
    // A raid at the capital keeps the alarm on; the forced directive still keeps every front off the recall.
    const hq = world.hqPos(0);
    const toward = headingTo(hq, world.cityOf(0).exit);
    const at = world.terrain.freeNear({ x: hq.x + Math.cos(toward) * 300, z: hq.z + Math.sin(toward) * 300 }, 60);
    for (let i = 0; i < 24; i++) world.spawnUnit(1, i % 4 < 3 ? 'infantry' : 'medium_tank', { x: at.x + (i % 4) * 6, z: at.z + Math.floor(i / 4) * 6 }, 0);
    for (let k = 0; k < 3; k++) {
      f.command.nextAt = 0;
      world.tick += Math.round((HOME.calmS / 6) * world.tickHz);
      thinkHighCommand(world, f);
      expect(f.command.homeThreat.active).toBe(true);
      expect(f.command.homeThreat.recall).toEqual([]);
      for (const s of f.fronts) expect(s.order.kind).not.toBe('attack');
    }
  }, 60_000);

  it('non-forced contract: the recalled front stays recalled and keeps resp.home', () => {
    const match = setup();
    const f = match.world.factions[0];
    const id = recallFront0(match);
    issue(match, { type: 'setDirective', kind: 'contract', force: false });
    const s = f.fronts.find((x) => x.id === id)!;
    expect(isRecalled(f, s)).toBe(true);
    expect(s.response).toBe('resp.home');
  }, 60_000);
});
