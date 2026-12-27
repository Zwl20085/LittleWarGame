import { addZoneLine } from './zones';
import type { Directive, DirectiveKind, Faction } from './types';
import type { V2 } from './vec';
import type { World } from './world';

/**
 * 2.2 supreme-HQ directive (docs/V22_SPEC.md §1): one universal command per faction. The player
 * issues it through the command bus (`setDirective`); what an HQ chooses by itself is its stance
 * (groups/stance.ts). The force plan of the battle groups answers it (groups/directiveName.ts, forcePlan.ts).
 */
export const DIRECTIVE_KINDS: readonly DirectiveKind[] = ['offensive', 'advance', 'defend', 'fortify', 'contract'];

/** Shortest drawn fortify line (works are laid every ~55 m; fortplans.addZoneLine needs ≥ 60 m). */
export const DIRECTIVE_LINE_MIN_M = 60;

export const initialDirective = (manual: boolean): Directive => ({ kind: 'advance', axis: null, line: null, issuedAt: 0, manual });

/**
 * Set a faction's directive (validated input). A drawn fortify line becomes a permanent fortified
 * zone at once (held by the battle groups).
 */
export function setDirective(world: World, f: Faction, kind: DirectiveKind, axis: V2 | null, line: { a: V2; b: V2 } | null, manual: boolean, forced = false, newLine = true): void {
  f.directive = { kind, axis: axis ? { ...axis } : null, line: line ? { a: { ...line.a }, b: { ...line.b } } : null, issuedAt: world.time, manual, forced: manual && forced };
  if (line && newLine) addZoneLine(world, f, line.a, line.b);
  world.note(f.id, `log.directive.${kind}`, {}, 'info');
  // An insisted (forced) directive is a binding order (compliance.ts).
  // (6.0 battle groups: force moves the plan only where a direction is named for an attack, directiveInput.ts; the text says which it is)
  const attack = kind === 'offensive' || kind === 'advance';
  if (manual && forced) world.note(f.id, (attack && axis) ? 'log.directiveForced' : attack ? 'log.directiveForcedNowhere' : 'log.directiveBinding', {}, 'warn');
}

/** A directive stands at least this long (s): no flip-flopping. */
export const DIRECTIVE_KEEP_S = 60;

/** 3.0.1: seconds a manual directive pauses the player's auto HQ (rules `command.auto_resume_s`). */
export const autoResumeS = (world: World): number => world.data.rules.command.auto_resume_s ?? 600;

/**
 * 3.0.1 auto HQ (斗蛐蛐: the player may just watch): the HQ commands the player's side
 * while `autoCommand` is on and no manual directive is in force. A manual directive pauses it,
 * except `advance` (the hand-back order); it resumes `auto_resume_s` after the last manual order.
 */
export function autoCommandActive(world: World, f: Faction): boolean {
  if (!f.autoCommand || !f.alive) return false;
  return autoResumeAt(world, f) <= world.time;
}

/** Match time at which the auto HQ (re)takes the directive (≤ now: active; the toggle is not read here). */
export function autoResumeAt(world: World, f: Faction): number {
  const d = f.directive;
  if (!d.manual || d.kind === 'advance') return 0;
  return d.issuedAt + autoResumeS(world);
}
