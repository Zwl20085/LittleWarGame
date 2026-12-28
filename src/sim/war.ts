import type { GameData } from '../data/types';
import { CommandBus, type Command, type CommandEnvelope, type CommandOutcome } from './commands';
import { runToTick } from './fastForward';
import { railForecast } from './railGuns';
import { barrageForecast, type BarrageForecast } from './fireMission';
import type { FireShape } from './fireTable';
import { askNobody } from './groups/ask';
import { commandWaits } from './groups/command6';
import { salvoForecast } from './groups/salvoPlan';
import type { SalvoArm } from './indirectTable';
import { createMatch, openMatch, step, type Match } from './sim';
import { makeSnapshot, newCursor, type Snapshot, type SnapshotCursor } from './snapshot';
import { deskHere, dropAsks, openCopy, setStaff, type StaffAnswer, type StaffAsk, type StaffCopy, type StaffDesk } from './staff';
import type { MapDef } from './mapdef';
import type { MatchConfig } from './types';

/**
 * THE WAR AS A WHOLE, for whoever runs it from outside (sim.worker.ts): these functions, with plain data in and out, are all that crosses the
 * border of the core. core/compiler makes the Rust core of them and of what they reach.
 */
export interface War {
  readonly match: Match;
  readonly bus: CommandBus;
  readonly cursor: SnapshotCursor;
  readonly observer: number;
  /** What has become of the commands since it was last asked. */
  results: CommandResult[];
  /** For the staff's thread: what it has not been given yet, and who waits for an answer. */
  asks: StaffAsk[];
  readonly waiting: Map<number, Waiting>;
  /** The staff on this thread, once its own has failed. */
  here: StaffDesk | null;
}
interface CommandResult { readonly env: CommandEnvelope; readonly out: CommandOutcome }
interface Waiting { readonly ask: StaffAsk; readonly done: (a: StaffAnswer) => void }

/** `map`: as makeMap gives it. `apart`: the staff is another thread (staff.worker.ts), which gets `takeAsks` and gives `answerStaff`. */
export function openWar(data: GameData, config: MatchConfig, apart: boolean, map: MapDef): War {
  const match = createMatch(data, config, map);
  const war: War = { match, bus: new CommandBus(), cursor: newCursor(), observer: config.playerSlot, results: [], asks: [], waiting: new Map(), here: null };
  war.bus.onResult = (env, out) => { war.results.push({ env, out }); };
  if (apart) setStaff(match.world, {
    ownGround: true,
    send: (ask, done) => {
      if (war.here) { war.here.send(ask, done); return; }
      // (copied as it is at the look: it is fetched after the tick, in which aircraft go on flying and houses are hit)
      const now = structuredClone(ask);
      war.asks.push(now);
      war.waiting.set(ask.side, { ask: now, done });
    },
  });
  return war;
}

/** Plays the opening second; false: it waits for the staff, and is to be called again. */
export function warOpened(war: War): boolean {
  openMatch(war.match);
  return war.match.world.tick >= war.match.world.tickHz || !!war.match.world.result;
}

export function warCommand(war: War, actor: number, cmd: Command): void { war.bus.issue(war.match, actor, cmd); }
/** The game is paused: what was ordered is done at this tick. */
export function warFlush(war: War): void { war.bus.flush(war.match); }

/** Does the next tick wait for the staff? */
export function warWaits(war: War): boolean { return commandWaits(war.match.world); }
export function warTick(war: War): number { return war.match.world.tick; }
export function warOver(war: War): boolean { return !!war.match.world.result; }
/** One tick, with the commands that have come. */
export function warStep(war: War): void { war.bus.flush(war.match); step(war.match); }
/** An error has stopped a tick that began at `at` (-1: a call between two ticks): it is left behind, and not run a second time. */
export function warSkip(war: War, at: number): void {
  const w = war.match.world;
  w.deferred.length = 0;
  askNobody();
  dropAsks(w, (side) => war.waiting.has(side));
  if (w.tick === at) w.tick++;
}
export function warRunTo(war: War, tick: number, budgetMs: number): number { return runToTick(war.match, war.bus, tick, budgetMs); }

export function warSnapshot(war: War, whole: boolean): Snapshot {
  const fx = war.match.world.fx;
  if (fx.length > 350) fx.splice(0, fx.length - 350);
  return makeSnapshot(war.match, war.cursor, war.observer, whole);
}
export function takeResults(war: War): CommandResult[] { const r = war.results; war.results = []; return r; }
export function warForecast(war: War, actor: number, shape: FireShape, arm: SalvoArm | 'rail' | null): BarrageForecast {
  const w = war.match.world;
  if (arm === 'rail') return railForecast(w, w.factions[actor], shape);
  return arm ? salvoForecast(w, w.factions[actor], shape, arm) : barrageForecast(w, w.factions[actor], shape);
}

export function warAsked(war: War): boolean { return war.asks.length > 0; }
export function takeAsks(war: War): StaffAsk[] { const a = war.asks; war.asks = []; return a; }
export function answerStaff(war: War, a: StaffAnswer): void {
  const w = war.waiting.get(a.side);
  war.waiting.delete(a.side);
  w?.done(a);
}
/** The staff's thread has failed: judged here from now on (the copy starts anew: what it is asked is the same, but what it keeps by age is not). */
export function staffHere(war: War): void {
  const here = (war.here ??= deskHere(war.match.world));
  const left = [...war.waiting.values()];
  war.waiting.clear();
  war.asks = [];
  for (const { ask, done } of left) here.send(ask, done);
}

/** The staff's side. */
export function openStaff(data: GameData, config: MatchConfig, map: MapDef): StaffCopy { return openCopy(data, config, map); }
export function judge(copy: StaffCopy, ask: StaffAsk): StaffAnswer { return copy.judge(ask); }
