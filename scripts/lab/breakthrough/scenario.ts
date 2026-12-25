import type { GameData } from '../../../src/data/types';
import { BASE_KEYS, baseOf, type BaseScenario } from '../core/family';
import { known, numberOf, obj, type Obj } from '../core/parse';

/**
 * The breakthrough drill (docs/LABS.md "The breakthrough drill"): ONE local attack on about 1.4 km of front, forces of
 * the class mix of a war at minutes 6 to 10, up a LADDER of rungs that add one layer each. The rung at which the
 * breakthrough dies names the layer at fault. West (side 0) attacks east; East (side 1) defends.
 *
 * Both sides stand in battle groups; the tasks are given by hand as the force plan would give them (run.ts giveGroupTasks).
 *
 * Rungs:
 *   1  the fight alone: the attacker formed 300 m off, the defender a standing line, no trenches, no defender artillery,
 *      no reserve
 *   2  + trenches under the defender's line      3  + the defender's mortar and howitzers
 *   4  + the defender's line is free to move, with a local reserve
 *   5  the force plan leads both sides: five infantry groups and one of armour to defend 3 km, the attacker the same
 *      (x ratio), nothing given by hand (`led`)
 * Every layer can also be set by itself in a scenario (the keys below), for the experiment that proves a cause.
 */
export interface Layers {
  /** Finished trench bays under the defender's line, as a drawn `trench1` line lays them. */
  readonly trenches: boolean;
  /** The defender's mortar and howitzers are on the field. */
  readonly defArty: boolean;
  /** The defender's units follow their groups (off: they stand under hold-here orders). */
  readonly defLive: boolean;
  readonly defReserve: boolean;
  /** The attacker starts where a war has it: most along the line, the rest at its places (off: formed 300 m from the defender's line). */
  readonly gather: boolean;
  /** The wide map with both sides' neighbours on both flanks, at 1:1. */
  readonly neighbours: boolean;
  /** THE FORCE PLAN LEADS BOTH SIDES on the wide map: no task is given by hand. West chooses its place itself, East is told to defend (a player's directive) and keeps the reserve its plan keeps. */
  readonly led: boolean;
}
export const RUNGS: Readonly<Record<number, Layers>> = {
  1: { trenches: false, defArty: false, defLive: false, defReserve: false, gather: false, neighbours: false, led: false },
  2: { trenches: true, defArty: false, defLive: false, defReserve: false, gather: false, neighbours: false, led: false },
  3: { trenches: true, defArty: true, defLive: false, defReserve: false, gather: false, neighbours: false, led: false },
  4: { trenches: true, defArty: true, defLive: true, defReserve: true, gather: false, neighbours: false, led: false },
  5: { trenches: true, defArty: true, defLive: true, defReserve: true, gather: true, neighbours: false, led: true },
};

export interface Scenario extends BaseScenario, Layers {
  readonly rung: number;
  /** Attacker : defender (1, 2 or 3: 30, 60 or 90 attacking units against 30). */
  readonly ratio: number;
  readonly durationS: number;
  /** Ammunition is NOT put back every second (what the units carry is all they have). */
  readonly realSupply: boolean;
  /** The attacker's guns (mortar, howitzers) are on the field. */
  readonly atkArty: boolean;
  /** Crew weapons by the battle group's establishment (per 9 squads: 2 MG, 2 mortars, 2 AT guns, 1 engineer) on both sides: FORCE_EST. */
  readonly establishment: boolean;
  /** 6.0 groups: the defender's reserve strikes a break-in by the force plan's own rule (run.ts, defenderAnswers); off: it only stands behind the line. */
  readonly counter: boolean;
}

/** The class mix of the two 30-minute wars at minutes 6 to 10 (.probe/6.0/war/after-30min/csv/tSize.csv), cut to 30 fighting units a side. */
export const FORCE = {
  /** The defender: its line, its guns (rung 3 on), its local reserve (rung 4 on). */
  defLine: { infantry: 14, mg: 3, at_gun: 2, engineer: 2 },
  defArty: { mortar: 1, howitzer: 2 },
  defReserve: { infantry: 4, light_tank: 1, medium_tank: 1 },
  /** The attacker per 1:1 (x ratio): 27 that go in, 3 guns. */
  atk: { infantry: 19, engineer: 2, mg: 1, at_gun: 1, light_tank: 3, medium_tank: 1 },
  atkArty: { mortar: 1, howitzer: 2 },
  /** A neighbour (each side, each flank; `neighbours`). */
  flank: { infantry: 18, mg: 2, at_gun: 2, engineer: 2, mortar: 1, howitzer: 1, light_tank: 2 },
} as const;

/** The same forces with crew weapons by establishment (battleGroups.ts: per 9 squads 2 MG, 2 mortars, 2 AT guns, 1 engineer). Tanks and guns as in FORCE. */
export const FORCE_EST = {
  defLine: { infantry: 14, mg: 3, mortar: 3, at_gun: 3, engineer: 2 },
  atk: { infantry: 19, engineer: 2, mg: 4, mortar: 4, at_gun: 4, light_tank: 3, medium_tank: 1 },
  flank: { infantry: 18, mg: 4, mortar: 4, at_gun: 4, engineer: 2, howitzer: 1, light_tank: 2 },
} as const;

/** Rung 5 (`led`): one side of the wide map at 1:1, five infantry groups by establishment, one group of armour, one of guns. */
export const FORCE_LED = {
  foot: { infantry: 45, mg: 10, mortar: 10, at_gun: 10, engineer: 5 },
  tanks: { light_tank: 4, medium_tank: 2 },
  guns: { howitzer: 4 },
  /** Infantry groups that begin on the line; the others begin at the places behind it. */
  onLine: 4, groups: 5,
} as const;

/** Broke through: the ground held (third foremost infantry squad) is this far past the defender's line at the end (the deep objective of the drill). */
export const BROKE_M = 650;

const KEYS = new Set([...BASE_KEYS, 'establishment', 'counter', 'rung', 'ratio', 'durationS', 'realSupply', 'atkArty', 'trenches', 'defArty', 'defLive', 'defReserve', 'gather', 'neighbours', 'led']);

export function parseScenario(raw: unknown, _data: GameData, group = 'file'): Scenario {
  const o: Obj = obj(raw, 'scenario');
  const base = baseOf({ budgetS: 30, ...o }, 'breakthrough', group);
  known(o, KEYS, base.id);
  const rung = numberOf(o, 'rung', 1, 1, 5, base.id);
  const r = RUNGS[rung];
  if (!r) throw new Error(`${base.id}.rung: 1 to 5`);
  const flag = (k: keyof Layers): boolean => (o[k] === undefined ? (r[k] as boolean) : o[k] === true);
  return {
    ...base, rung, ratio: numberOf(o, 'ratio', 1, 1, 3, base.id), durationS: numberOf(o, 'durationS', 300, 30, 900, base.id), realSupply: o.realSupply === true, atkArty: o.atkArty !== false, establishment: o.establishment === true, counter: process.env.LAB_BT_COUNTER ? process.env.LAB_BT_COUNTER === '1' : o.counter === true,
    trenches: flag('trenches'), defArty: flag('defArty'), defLive: flag('defLive'), defReserve: flag('defReserve'), gather: flag('gather'), neighbours: flag('neighbours'), led: flag('led'),
  };
}
