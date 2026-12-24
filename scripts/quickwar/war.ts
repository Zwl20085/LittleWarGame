import type { GameData } from '../../src/data/types';
import { createMatch, step } from '../../src/sim/sim';
import { FiresMeter } from '../lab/core/fires';
import { WarRecorder } from '../lab/record/recorder';
import type { Preset } from './presets';
import { WarProbe, type WarResult } from './probe';

/** One whole war without a screen: the match the 5.1 gates ran (4 sides, all AI, open information), at a preset's size. */
export function runWar(data: GameData, preset: Preset, seed: number, clock: () => number, progress: (s: number) => void = () => undefined, fires = false, record: { readonly binS?: number } | null = null): WarResult {
  const t0 = clock();
  const match = createMatch(data, {
    mapId: 'generated', mapSize: preset.mapSize, factions: 4, infoMode: 'open', seed, difficulty: 'normal', playerSlot: 0, spectate: true, ...(preset.armyScale === null ? {} : { armyScale: preset.armyScale }),
  });
  const w = match.world;
  const probe = new WarProbe(w);
  const meter = fires ? new FiresMeter(w) : null;
  const rec = record ? new WarRecorder(w, preset.untilS, record.binS) : null;
  let last = -1;
  while (w.time < preset.untilS && !w.result) {
    const now = w.time;
    step(match);
    w.fx.length = 0;
    probe.tick(now);
    meter?.tick();
    rec?.tick();
    const s = Math.floor(w.time);
    if (s === last) continue;
    last = s;
    probe.second(s);
    progress(s);
  }
  const out = probe.result(seed, (clock() - t0) / 1000);
  return { ...out, ...(meter ? { fires: meter.result() } : {}), ...(rec ? { record: rec.result(seed) } : {}) };
}
