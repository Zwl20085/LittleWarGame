import type { GameData } from '../../src/data/types';
import { commandWait } from '../../src/sim/groups/command6';
import { createMatch, step } from '../../src/sim/sim';
import { setStaff } from '../../src/sim/staff';
import type { MatchConfig } from '../../src/sim/types';
import { FiresMeter } from '../lab/core/fires';
import { WORKS, type WarRecord } from '../lab/record/record';
import { WarRecorder } from '../lab/record/recorder';
import type { Preset } from './presets';
import { WarProbe, type WarResult } from './probe';
import type { StaffThread } from './staffThread';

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

/** One whole war without a screen: the match the 5.1 gates ran (all AI, open information), at a preset's size. `staff`: starts a thread for the staff (none: judged here). */
export async function runWar(data: GameData, preset: Preset, seed: number, clock: () => number, progress: (s: number) => void = () => undefined, fires = false, record: { readonly binS?: number } | null = null, staff: ((c: MatchConfig) => StaffThread) | null = null): Promise<WarResult> {
  const t0 = clock();
  const config: MatchConfig = {
    mapId: 'generated', mapSize: preset.mapSize, factions: preset.factions, infoMode: 'open', seed, difficulty: 'normal', playerSlot: 0, spectate: true, ...(preset.armyScale === null ? {} : { armyScale: preset.armyScale }), ...(preset.templates ? { templates: preset.templates } : {}),
  };
  const thread = staff?.(config);
  const match = createMatch(data, config);
  const w = match.world;
  if (thread) setStaff(w, thread.desk(w));
  const probe = new WarProbe(w);
  const meter = fires ? new FiresMeter(w) : null;
  const rec = record ? new WarRecorder(w, preset.untilS, record.binS) : null;
  let last = -1;
  while (w.time < preset.untilS && !w.result) {
    const wait = commandWait(w);
    if (wait) await wait;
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
  thread?.close();
  const out = probe.result(seed, (clock() - t0) / 1000);
  const kept = rec?.result(seed);
  return { ...out, ...(meter ? { fires: meter.result() } : {}), ...(kept ? { record: kept, kills: killsOf(kept) } : {}) };
}
