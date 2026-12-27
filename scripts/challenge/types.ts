// Challenge lab: shared types. A strategy is a scripted supreme HQ that plays one faction purely
// through the public command API (CommandBus.issue), like the UI would.
import type { ExperienceLog } from './experience';
import type { Command } from '../../src/sim/commands';
import type { Match } from '../../src/sim/sim';
import type { Faction } from '../../src/sim/types';
import type { World } from '../../src/sim/world';

export interface ChallengeParams {
  /** Seconds after which `rush` launches its capital attack. */
  readonly rushAt: number;
  /** Strategy variant (`--variant`), e.g. armour_raid `15-direct`; '' = the strategy's default. */
  readonly variant: string;
}

/** What a strategy may use: the world (read-only by convention), its faction, and `issue`. */
export interface StrategyCtx {
  readonly match: Match;
  readonly world: World;
  readonly me: number;
  readonly params: ChallengeParams;
  /** Queue a command for the challenger (applied at the next tick's flush). */
  issue(cmd: Command): void;
  /** Record that the strategy launched its capital attack on `target` (first call wins). */
  markAttack(target: number): void;
  /** Free-form per-match state for the strategy. */
  readonly state: Record<string, unknown>;
}

export interface Strategy {
  readonly id: string;
  readonly summary: string;
  /** 3.0: no scripted player, all four factions are the normal AI (pacing / one-sidedness baseline). */
  readonly aiOnly?: boolean;
  /** Called once before the first tick. */
  setup(ctx: StrategyCtx): void;
  /** Called once per game second. */
  tick(ctx: StrategyCtx): void;
}

export const faction = (ctx: StrategyCtx): Faction => ctx.world.factions[ctx.me];

/** Per-AI-faction defence metrics. */
export interface AiDefence {
  readonly id: number;
  /** Configuration of the tactical template. */
  readonly template: number;
  readonly capitalDistM: number;
  firstAlarmS: number;
  firstAlarmAfterAttackS: number;
  /** Finished works within 300 m of its capital: peak count and by kind at the peak. */
  worksPeak: number;
  worksKinds: Record<string, number>;
  /** First time its force plan attacked the challenger's capital, -1 = never. */
  counterAttackS: number;
  /** First time after the challenger's capital attack was launched that its force plan attacked the challenger's capital. */
  counterAfterAttackS: number;
  /** When the challenger first stood at its capital (hqProgress > 0, or ≥ 300 value within 600 m), -1 = never. */
  arrivalS: number;
  /** At arrival: capitalDefence() as the challenger sees it, own value ≤ 1 500 m, challenger value ≤ 600 m. */
  defenceAtArrival: number;
  homeValueAtArrival: number;
  attackerAtArrival: number;
  alarmActiveAtArrival: boolean;
  /** Eligible AI infantry inside the HQ capture radius at arrival. */
  holdersAtArrival: number;
  /** Capital lost: when, and to whom (-1 = held). */
  lostS: number;
  lostTo: number;
  unitsLost: number;
  /** Share of its alive seconds with homeThreat.active, and alarm onsets. */
  alarmShare: number;
  alarmOnsets: number;
  /** Round 7 `homeThreat.alert` (an attack actually coming): share of time, first time after the attack (-1 = never / field absent). */
  alertShare: number;
  firstAlertAfterAttackS: number;
  /** Peak challenger value within 600 m of its capital after the attack (and when), max / seconds of challenger capture progress. */
  peakAttacker: number;
  peakAttackerS: number;
  maxProgress: number;
  progressS: number;
  /** Challenger army ÷ this AI's army when the challenger's latest capture episode began (-1 = never). ≥ HOME.hopelessArmyRatio = an outmatched (hopeless) defence. */
  ratioAtProgress: number;
  /** Every 30 s while alive. */
  trace: TracePoint[];
}

export interface TracePoint {
  t: number;
  on: boolean;
  /** homeThreat.enemy (known enemy value on it). */
  forecast: number;
  /** capitalDefence as the challenger sees it; challenger value within 600 / 1 500 m; own value within 1 500 m; own army; challenger army. */
  defence: number;
  att600: number;
  att1500: number;
  home1500: number;
  army: number;
  myArmy: number;
  progress: number;
  /** Eligible infantry of the AI / of the challenger inside the HQ capture radius (rules.victory.command_radius_m). */
  holders: number;
  raiders: number;
}

export interface CapitalEvent {
  readonly capital: number;
  readonly by: number;
  readonly t: number;
}

export interface ChallengeReport {
  readonly strategy: string;
  readonly infoMode?: 'open' | 'fog';
  readonly mapSize?: 'medium' | 'large';
  readonly variant?: string;
  /** 3.0 player-experience time series (experience.ts evaluates it). */
  readonly experience?: ExperienceLog;
  /** Round-7 AI fixes switched off for this match (R7_OFF), '' = all on. */
  readonly r7off?: string;
  readonly seed: number;
  readonly challenger: number;
  readonly minutes: number;
  readonly wallS: number;
  /** When the strategy launched its capital attack (-1 = it never did), and on whom. */
  readonly attackS: number;
  readonly attackTarget: number;
  /** The AI faction whose capital is nearest the challenger's. */
  readonly nearestAi: number;
  /** Capitals the challenger took / its own capital fall (-1 = held). */
  readonly captures: CapitalEvent[];
  readonly ownLostS: number;
  readonly ownLostTo: number;
  readonly allFalls: CapitalEvent[];
  readonly ai: AiDefence[];
  readonly challengerUnitsLost: number;
  readonly challengerUnitsBuilt: number;
  /** Settlements held per faction every 5 min (index = faction). */
  readonly held: { t: number; byFaction: number[] }[];
  readonly result: { winners: number[]; reason: string; t: number } | null;
  readonly commandsIssued: number;
  readonly commandsFailed: Record<string, number>;
  /** rules.victory.command_capture_seconds / command_radius_m. */
  readonly captureSeconds: number;
  readonly captureRadiusM: number;
}
