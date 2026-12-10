import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { CommandBus } from '../src/sim/commands';
import { createMatch, step, type Match } from '../src/sim/sim';
import { runToTick } from '../src/sim/fastForward';

/** The absolute fast-forward behind the worker's 'ffTo' and Game.fastForwardTo (QA scripts). */
const cfg = { mapId: 'generated' as const, factions: 4, infoMode: 'open' as const, seed: 7, difficulty: 'normal' as const, playerSlot: 0, spectate: true };

function hash(m: Match): string {
  const f64 = new Float64Array(1);
  const u32 = new Uint32Array(f64.buffer);
  let h = 2166136261 >>> 0;
  const mix = (v: number): void => { f64[0] = v; h = Math.imul(h ^ u32[0], 16777619) >>> 0; h = Math.imul(h ^ u32[1], 16777619) >>> 0; };
  const w = m.world;
  for (const u of w.units.values()) { mix(u.id); mix(u.pos.x); mix(u.pos.z); mix(u.hp); mix(u.morale); mix(u.ammo); }
  for (const f of w.factions) { mix(f.p); mix(f.m); mix(f.resolve); }
  mix(w.rngAi.seed); mix(w.rngCombat.seed); mix(w.rngScatter.seed);
  return h.toString(16);
}

/** A host that ran `ticks` live (loading, title, a script's own steps) before fast-forwarding. */
function ranFor(ticks: number): { m: Match; bus: CommandBus } {
  const m = createMatch(loadGameData(), cfg);
  const bus = new CommandBus();
  for (let i = 0; i < ticks; i++) { bus.flush(m); step(m); }
  return { m, bus };
}

describe('fast-forward to an absolute tick', () => {
  it('two hosts that ran a different number of ticks first end at the same tick in the same state', () => {
    const T = 20 * 30;
    const a = ranFor(37);
    const b = ranFor(213);
    expect(runToTick(a.m, a.bus, T, Infinity)).toBe(T - 37);
    expect(runToTick(b.m, b.bus, T, Infinity)).toBe(T - 213);
    expect(a.m.world.tick).toBe(T);
    expect(b.m.world.tick).toBe(T);
    expect(hash(b.m)).toBe(hash(a.m));
  }, 240000);

  it('is a no-op when the host is already past the target', () => {
    const c = ranFor(50);
    const h = hash(c.m);
    expect(runToTick(c.m, c.bus, 40, Infinity)).toBe(0);
    expect(c.m.world.tick).toBe(50);
    expect(hash(c.m)).toBe(h);
  }, 120000);
});
