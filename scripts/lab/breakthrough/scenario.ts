import type { GameData } from '../../../src/data/types';
import { BASE_KEYS, baseOf, type BaseScenario } from '../core/family';
import { choice, known, numberOf, obj, type Obj } from '../core/parse';

/**
 * The breakthrough drill (docs/LABS.md "The breakthrough drill"): ONE local attack on about 1.4 km of front, forces of
 * the class mix of a war at minutes 6 to 10, up a LADDER of rungs that add one layer each. The rung at which the
 * breakthrough dies names the layer at fault. West (side 0) attacks east; East (side 1) defends.
 *
 * Rungs:
 *   1  the fight alone: the attacker formed 300 m off, one drawn arrow (the player's), the defender a standing line
 *      (hold-here orders), no trenches, no defender artillery, no reserve
 *   2  + trenches under the defender's line      3  + the defender's mortar and howitzers
 *   4  + the defender's HQ commands its line, with a local reserve and its counter-attack (the defender's ladder)
 *   5  the attacker is commanded by its HQ instead of the arrow (same formed block)
 *   6  the attacker's HQ also gathers the force from where a war has it (the line's sectors and its places)
 *   7  the same with live neighbours on both flanks (the wide map, 3000 m of line)
 * Every layer can also be set by itself in a scenario (the keys below), for the experiment that proves a cause.
 */
/** `groups`: the 6.0 command structure (COMMAND6_AB.on for the run): both sides in battle groups, tasks given by hand as the force plan would (run.ts giveGroupTasks). */
export const ATTACKERS = ['arrow', 'single', 'hq', 'groups'] as const;
export interface Layers {
  /** Finished trench bays under the defender's line, as a drawn `trench1` line lays them. */
  readonly trenches: boolean;
  /** The defender's mortar and howitzers are on the field. */
  readonly defArty: boolean;
  /** The defender's HQ commands (off: its units stand under hold-here orders); with its reserve units and the defender's ladder. */
  readonly defLive: boolean;
  readonly defReserve: boolean;
  /** arrow: the player's drawn arrow with every attacking unit named. single: the HQ's own call (sectorAxis.openSingle) at 5 s. hq: nothing is ordered. */
  readonly attacker: (typeof ATTACKERS)[number];
  /** The attacker starts where a war has it: most along the line, the rest at its places (off: formed 300 m from the defender's line). */
  readonly gather: boolean;
  /** The wide map with both sides' neighbours on both flanks, at 1:1. */
  readonly neighbours: boolean;
}
export const RUNGS: Readonly<Record<number, Layers>> = {
  1: { trenches: false, defArty: false, defLive: false, defReserve: false, attacker: 'arrow', gather: false, neighbours: false },
  2: { trenches: true, defArty: false, defLive: false, defReserve: false, attacker: 'arrow', gather: false, neighbours: false },
  3: { trenches: true, defArty: true, defLive: false, defReserve: false, attacker: 'arrow', gather: false, neighbours: false },
  4: { trenches: true, defArty: true, defLive: true, defReserve: true, attacker: 'arrow', gather: false, neighbours: false },
  5: { trenches: true, defArty: true, defLive: true, defReserve: true, attacker: 'hq', gather: false, neighbours: false },
  6: { trenches: true, defArty: true, defLive: true, defReserve: true, attacker: 'hq', gather: true, neighbours: false },
  7: { trenches: true, defArty: true, defLive: true, defReserve: true, attacker: 'hq', gather: true, neighbours: true },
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
  /** A neighbour (each side, each flank; rung 7). */
  flank: { infantry: 18, mg: 2, at_gun: 2, engineer: 2, mortar: 1, howitzer: 1, light_tank: 2 },
} as const;

/** The same forces with crew weapons by establishment (battleGroups.ts: per 9 squads 2 MG, 2 mortars, 2 AT guns, 1 engineer). Tanks and guns as in FORCE. */
export const FORCE_EST = {
  defLine: { infantry: 14, mg: 3, mortar: 3, at_gun: 3, engineer: 2 },
  atk: { infantry: 19, engineer: 2, mg: 4, mortar: 4, at_gun: 4, light_tank: 3, medium_tank: 1 },
  flank: { infantry: 18, mg: 4, mortar: 4, at_gun: 4, engineer: 2, howitzer: 1, light_tank: 2 },
} as const;

/** Broke through: the ground held (third foremost infantry squad) is this far past the defender's line at the end (the deep objective of the drill). */
export const BROKE_M = 650;

const KEYS = new Set([...BASE_KEYS, 'establishment', 'rung', 'ratio', 'durationS', 'realSupply', 'atkArty', 'trenches', 'defArty', 'defLive', 'defReserve', 'attacker', 'gather', 'neighbours']);

export function parseScenario(raw: unknown, _data: GameData, group = 'file'): Scenario {
  const o: Obj = obj(raw, 'scenario');
  const base = baseOf({ budgetS: 30, ...o }, 'breakthrough', group);
  known(o, KEYS, base.id);
  const rung = numberOf(o, 'rung', 1, 1, 7, base.id);
  const r = RUNGS[rung];
  if (!r) throw new Error(`${base.id}.rung: 1 to 7`);
  const flag = (k: keyof Layers): boolean => (o[k] === undefined ? (r[k] as boolean) : o[k] === true);
  return {
    ...base, rung, ratio: numberOf(o, 'ratio', 1, 1, 3, base.id), durationS: numberOf(o, 'durationS', 300, 30, 900, base.id), realSupply: o.realSupply === true, atkArty: o.atkArty !== false, establishment: o.establishment === true,
    trenches: flag('trenches'), defArty: flag('defArty'), defLive: flag('defLive'), defReserve: flag('defReserve'), gather: flag('gather'), neighbours: flag('neighbours'),
    attacker: choice(o, 'attacker', r.attacker, ATTACKERS, base.id),
  };
}
