import { COMMAND6_AB } from './groups/contracts';
import { isCombatant } from './formulas';
import { addZoneLine } from './fronts';
import { doctrineChoice, doctrineDirective } from './doctrineai';
import { doctrinesOn, profileById } from './doctrines';
import type { Directive, DirectiveKind, Faction } from './types';
import { duelTrailer } from './warFocus';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 2.2 supreme-HQ directive (docs/V22_SPEC.md §1): one universal command per faction. The player
 * issues it through the command bus (`setDirective`); the AI supreme HQ chooses it here from its
 * strategic state and applies it through the same function, so both sides are symmetric. The front
 * commanders answer it in frontresponse.ts.
 */
export const DIRECTIVE_KINDS: readonly DirectiveKind[] = ['offensive', 'advance', 'defend', 'fortify', 'contract'];

/** Shortest drawn fortify line (works are laid every ~55 m; fronts.addZone needs ≥ 60 m). */
export const DIRECTIVE_LINE_MIN_M = 60;

export const initialDirective = (manual: boolean): Directive => ({ kind: 'advance', axis: null, line: null, issuedAt: 0, manual });

/**
 * Set a faction's directive (validated input). A drawn fortify line becomes a permanent fortified
 * zone at once (held by the front nearest it). The caller applies the fronts' responses.
 */
export function setDirective(world: World, f: Faction, kind: DirectiveKind, axis: V2 | null, line: { a: V2; b: V2 } | null, manual: boolean, forced = false): void {
  f.directive = { kind, axis: axis ? { ...axis } : null, line: line ? { a: { ...line.a }, b: { ...line.b } } : null, issuedAt: world.time, manual, forced: manual && forced };
  if (line) addZoneLine(world, f, line.a, line.b);
  world.note(f.id, `log.directive.${kind}`, {}, 'info');
  // 3.0: an insisted (forced) directive is obeyed at once by every front (compliance.ts).
  // (6.0 battle groups: force moves the plan only where a direction is named for an attack, directiveInput.ts; the text says which it is)
  const attack = kind === 'offensive' || kind === 'advance';
  if (manual && forced) world.note(f.id, !COMMAND6_AB.on || (attack && axis) ? 'log.directiveForced' : attack ? 'log.directiveForcedNowhere' : 'log.directiveBinding', {}, 'warn');
}

/** AI directive choice (lab-tunable). */
export const AI_DIRECTIVE = {
  /** A directive stands at least this long (no flip-flopping), except for the finisher. */
  keepS: 60,
  /** Defend when our army is below defendBelow × the strongest known hostile army; back to advance above defendExit. */
  defendBelow: 0.35,
  defendExit: 0.55,
} as const;

/** Our army value ÷ the strongest known hostile army (∞ when none is known). */
function armyRatio(world: World, f: Faction): number {
  let mine = 0;
  const theirs = new Map<number, number>();
  for (const u of world.aliveUnits) {
    if (u.hp <= 0 || u.fixed || !isCombatant(u.def)) continue;
    const v = u.def.costP + u.def.costM;
    if (u.owner === f.id) mine += v;
    else if (world.isHostile(f.id, u.owner) && world.knows(f.id, u)) theirs.set(u.owner, (theirs.get(u.owner) ?? 0) + v);
  }
  const top = Math.max(0, ...theirs.values());
  return top > 0 ? mine / top : Infinity;
}

/**
 * The AI supreme HQ's directive (every HQ think): the finisher's capital offensive (Round 7: every
 * front masses on the finish capital), a general defence when clearly outmatched, else the 2.1
 * free advance. Applied through `setDirective`, like the player's.
 */
export function chooseDirective(world: World, f: Faction): boolean {
  if (!f.alive || (f.isPlayer && !autoCommandActive(world, f))) return false;
  const cur = f.directive;
  const next = directiveChoice(world, f, cur);
  if (next === 'same') {
    // 3.0.1: the auto HQ adopts a matching manual directive (it is the staff's order from now on).
    if (cur.manual) f.directive = { ...cur, manual: false, forced: false };
    return false;
  }
  if (!next) return false;
  setDirective(world, f, next.kind, next.axis, null, false);
  return true;
}

/** The choice alone, from `cur`: another kind or point, 'same', or null (another one, but `cur` has not stood long enough). */
export function directiveChoice(world: World, f: Faction, cur: Directive): { kind: DirectiveKind; axis: V2 | null } | 'same' | null {
  const fin = f.command.finishTarget;
  let kind: DirectiveKind = 'advance';
  let axis: V2 | null = null;
  if (f.command.finisher && fin >= 0 && world.factions[fin]?.alive) {
    kind = 'offensive';
    axis = world.hqPos(fin);
  } else if (duelTrailer(world, f)) {
    // 5.1 war focus: the duel trailer contracts onto its capital (warFocus.ts); the leader's siege forms there.
    kind = 'contract';
  } else {
    // 3.0: the doctrine decides (doctrineai.ts); without one, the 2.2 rule.
    const d = f.isPlayer ? playerDoctrineDirective(world, f, cur.kind) : doctrineDirective(world, f, cur.kind);
    if (d) {
      kind = d.kind;
      axis = d.axis;
    } else {
      const r = armyRatio(world, f);
      if (r < AI_DIRECTIVE.defendBelow || (cur.kind === 'defend' && r < AI_DIRECTIVE.defendExit)) kind = 'defend';
    }
  }
  const same = cur.kind === kind && ((cur.axis === null && axis === null) || (!!cur.axis && !!axis && dist(cur.axis, axis) < 1));
  if (same) return 'same';
  const finisherSwitch = kind === 'offensive' || cur.kind === 'offensive' || (kind === 'contract' && duelTrailer(world, f));
  if (!finisherSwitch && world.time - cur.issuedAt < AI_DIRECTIVE.keepS && cur.issuedAt > 0) return null;
  return { kind, axis };
}

/** 3.0.1: seconds a manual directive pauses the player's auto HQ (rules `command.auto_resume_s`). */
export const autoResumeS = (world: World): number => world.data.rules.command.auto_resume_s ?? 600;

/**
 * 3.0.1 auto HQ (斗蛐蛐: the player may just watch): the doctrine AI chooses the player's directive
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

/** The player's doctrine (Quick Battle draw / custom pick) asked as an AI's would be; null when doctrines are off. */
function playerDoctrineDirective(world: World, f: Faction, cur: DirectiveKind): { kind: DirectiveKind; axis: V2 | null } | null {
  if (!doctrinesOn(world)) return null;
  const p = profileById(world, f.doctrine);
  return p ? doctrineChoice(world, f, p, cur) : null;
}
