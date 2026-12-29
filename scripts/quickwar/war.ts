import { Core } from '../../src/core/core';
import type { GameData } from '../../src/data/types';
import type { StaffAnswer } from '../../src/sim/staff';
import type { MatchConfig } from '../../src/sim/types';
import { answerStaff, openWar, takeAsks, warAsked } from '../../src/sim/war';
import { makeMap } from '../../src/sim/world';
import { FiresMeter } from '../lab/core/fires';
import { WORKS, type WarRecord } from '../lab/record/record';
import type { Preset } from './presets';
import type { WarResult } from './probe';
import type { Asks, Opening, StaffThread } from './staffThread';
import { WATCH, watchResult, watchSecond, watchWar } from './watched';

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

/** A war and its watchers (watched.ts) in one of the two cores. */
interface Host {
  second(): number;
  asks(): Asks | null;
  answer(a: unknown): void;
  result(): WarResult;
}
/** What is counted in a war. `fires` is told in TypeScript only: it hangs itself into functions of the world. */
export interface Watch { readonly untilS: number; readonly seed: number; readonly fires: boolean; readonly record: { readonly binS?: number } | null }

function hostHere({ data, config, map }: Opening, apart: boolean, o: Watch): Host {
  const war = openWar(data, config, apart, map);
  const x = watchWar(war, o.untilS, !!o.record, o.record?.binS ?? 0);
  const meter = o.fires ? new FiresMeter(war.match.world) : null;
  if (meter) x.each = () => meter.tick();
  return {
    second: () => watchSecond(x, o.untilS),
    asks: () => (warAsked(war) ? takeAsks(war) : null),
    answer: (a) => answerStaff(war, a as StaffAnswer),
    result: () => ({ ...watchResult(x, o.seed), ...(meter ? { fires: meter.result() } : {}) }),
  };
}

async function hostRust({ core, data, config, map }: Opening, apart: boolean, o: Watch): Promise<Host> {
  const c = await Core.load(core!);
  c.call('openWar', data, config, apart, map);
  c.call('watch', o.untilS, !!o.record, o.record?.binS ?? 0);
  return {
    second: () => c.call<number>('watchSecond', o.untilS),
    asks: () => (c.call<boolean>('asked') ? c.raw('asks') : null),
    answer: (a) => c.call('answer', a),
    result: () => c.call<WarResult>('watchResult', o.seed),
  };
}

/** One whole war without a screen: the match the 5.1 gates ran (all AI, open information), at a preset's size. `core`: the Rust core (null: TypeScript); `staff`: starts a thread for the staff (null: judged here). */
export async function runWar(data: GameData, preset: Preset, seed: number, clock: () => number, { core = null, fires = false, record = null, staff = null }: { readonly core?: WebAssembly.Module | null; readonly fires?: boolean; readonly record?: Watch['record']; readonly staff?: ((o: Opening) => StaffThread) | null } = {}): Promise<WarResult> {
  const t0 = clock();
  const config: MatchConfig = {
    mapId: 'generated', mapSize: preset.mapSize, factions: preset.factions, infoMode: 'open', seed, difficulty: 'normal', playerSlot: 0, spectate: true, ...(preset.armyScale === null ? {} : { armyScale: preset.armyScale }), ...(preset.templates ? { templates: preset.templates } : {}),
  };
  const open: Opening = { core, data, config, map: makeMap(config) };
  const thread = staff?.(open) ?? null; // (it has its own copy of the map from here on: the match builds on its map)
  const watch: Watch = { untilS: preset.untilS, seed, fires, record };
  try {
    const war = core ? await hostRust(open, !!thread, watch) : hostHere(open, !!thread, watch);
    const pass = (): void => { const asks = thread && war.asks(); if (asks) thread!.send(asks); };
    for (let did: number = WATCH.more; did !== WATCH.over;) {
      did = war.second();
      pass();
      if (did === WATCH.waits) await thread!.next(war.answer);
    }
    const out = war.result();
    return { ...out, wallS: (clock() - t0) / 1000, ...(out.record ? { kills: killsOf(out.record) } : {}) };
  } finally {
    thread?.close();
  }
}
