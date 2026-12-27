import type { GameData } from '../../src/data/types';
import { createMatch, step } from '../../src/sim/sim';
import { FiresMeter } from '../lab/core/fires';
import { WORKS, type WarRecord } from '../lab/record/record';
import { WarRecorder } from '../lab/record/recorder';
import type { Preset } from './presets';
import { WarProbe, type WarResult } from './probe';

/** Class -> enemy units it destroyed, own units lost (shot, surrendered, evacuated). The crews of works are a class of their own on both sides of the count. */
export function killsOf(r: WarRecord): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {};
  const add = (id: string, i: 0 | 1, n: number): void => { if (n > 0) (out[id] ??= [0, 0])[i] += n; };
  for (const [key, v] of Object.entries(r.hits)) {
    const [, side, by, , of, victim] = key.split('|');
    if (side !== of && victim !== WORKS) add(by, 0, v[4]);
    add(victim, 1, v[4]);
  }
  for (const [key, v] of Object.entries(r.removed)) add(key.split('|')[2], 1, v[0]);
  return out;
}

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
  const kept = rec?.result(seed);
  return { ...out, ...(meter ? { fires: meter.result() } : {}), ...(kept ? { record: kept, kills: killsOf(kept) } : {}) };
}
