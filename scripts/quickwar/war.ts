import type { GameData } from '../../src/data/types';
import { createMatch, step } from '../../src/sim/sim';
import type { Preset } from './presets';
import { WarProbe, type WarResult } from './probe';

/** One whole war without a screen: the match the 5.1 gates ran (4 sides, all AI, open information), at a preset's size. */
export function runWar(data: GameData, preset: Preset, seed: number, clock: () => number, progress: (s: number) => void = () => undefined): WarResult {
  const t0 = clock();
  const match = createMatch(data, {
    mapId: 'generated', mapSize: preset.mapSize, factions: 4, infoMode: 'open', seed, difficulty: 'normal', playerSlot: 0, spectate: true, ...(preset.armyScale === null ? {} : { armyScale: preset.armyScale }),
  });
  const w = match.world;
  const probe = new WarProbe(w);
  let last = -1;
  while (w.time < preset.untilS && !w.result) {
    const now = w.time;
    step(match);
    w.fx.length = 0;
    probe.tick(now);
    const s = Math.floor(w.time);
    if (s === last) continue;
    last = s;
    probe.second(s);
    progress(s);
  }
  return probe.result(seed, (clock() - t0) / 1000);
}
