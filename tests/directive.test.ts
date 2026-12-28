import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch, step } from '../src/sim/sim';
import { CommandBus, type Command, type CommandOutcome } from '../src/sim/commands';

/** 2.2 universal directive (docs/V22_SPEC.md §1): one command, the force plan answers it. */
type M = ReturnType<typeof createMatch>;

function setup(seconds: number): M {
  const match = createMatch(loadGameData(), { mapId: 'generated', factions: 4, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: false });
  run(match, seconds);
  return match;
}

function run(match: M, seconds: number): void {
  for (let i = 0; i < seconds * match.world.tickHz; i++) {
    step(match);
    match.world.fx.length = 0;
  }
}

function issue(match: M, cmd: Command): CommandOutcome {
  const bus = new CommandBus();
  let out: CommandOutcome = { ok: true };
  bus.onResult = (_e, o) => { out = o; };
  bus.issue(match, 0, cmd);
  bus.flush(match);
  return out;
}


describe('directive (2.2 supreme-HQ command)', () => {
  it('validates setDirective and reports every failure', () => {
    const match = setup(5);
    const { world } = match;
    const f = world.factions[0];
    const before = f.directive;
    expect(issue(match, { type: 'setDirective', kind: 'retreat' as never })).toEqual({ ok: false, reason: 'BAD_VALUE' });
    expect(issue(match, { type: 'setDirective', kind: 'offensive', axis: { x: NaN, z: 0 } })).toEqual({ ok: false, reason: 'BAD_VALUE' });
    expect(issue(match, { type: 'setDirective', kind: 'offensive', axis: { x: -50_000, z: 10 } })).toEqual({ ok: false, reason: 'OUT_OF_BOUNDS' });
    expect(f.directive).toBe(before);
    expect(issue(match, { type: 'setDirective', kind: 'defend' })).toEqual({ ok: true });
    expect(f.directive).toMatchObject({ kind: 'defend', axis: null, manual: true });
  });

});
