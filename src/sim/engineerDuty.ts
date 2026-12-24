import type { EngineerJobKind } from './engineerTable';
import type { Unit } from './types';
import { endWorks, holdWorks, onWorksRelease } from './unitIntent';

/**
 * 6.0 stage C: the errands an engineer holds outside the works planners' job list (structures.ts jobs): laying
 * charges on a bridge (demolition.ts), floating an ordered pontoon (pontoon.ts), breaching for an attack
 * (breach.ts). One registry, no imports of sim logic, so the planners' "is this engineer free" tests
 * (fortplans.freeHand, bridgeRepair.assignWorkers, transportjobs) can read it: one owner per unit (AI_DESIGN axiom 1).
 */
export interface EngineerDuty {
  readonly kind: Extract<EngineerJobKind, 'demolition' | 'pontoon' | 'breach'>;
  /** Bridge site id, pontoon fort id, or obstacle fort id. */
  readonly target: number;
  /** Sim time after which the duty lapses unless renewed (its planner renews it every second). */
  readonly until: number;
}

const duties = new WeakMap<Unit, EngineerDuty>();

/** How long a duty holds without renewal (s). */
export const DUTY_HOLD_S = 4;

export function setDuty(u: Unit, kind: EngineerDuty['kind'], target: number, now: number): void {
  duties.set(u, { kind, target, until: now + DUTY_HOLD_S });
  // One owner per unit (unitIntent.ts): an engineer on a crossing errand is nobody's to take but a counter-stroke's, the home guard's or the player's.
  holdWorks(u, 'crossing', now + DUTY_HOLD_S);
}

export function clearDuty(u: Unit): void {
  duties.delete(u);
  endWorks(u, 'crossing');
}
// A higher owner took the engineer: its errand is over at once (its planner names another at its next look).
onWorksRelease((u: Unit) => { duties.delete(u); });

/** The unit's live duty (null: none, or lapsed). */
export function dutyOf(u: Unit, now: number): EngineerDuty | null {
  const d = duties.get(u);
  return d && now <= d.until ? d : null;
}

export const onEngineerDuty = (u: Unit, now: number): boolean => dutyOf(u, now) !== null;
