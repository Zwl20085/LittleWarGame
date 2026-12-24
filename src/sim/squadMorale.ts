import { COMBAT } from './config';
import { applyDamage, removeUnit } from './damage';
import { captorOf, ROUT_AB } from './routTactics';
import { hostileMask } from './spatial';
import { BREAK, BREAK_AB, SUPPRESSED, SUSTAIN } from './squadTable';
import type { Unit } from './types';
import { clamp, lerp } from './vec';
import type { World } from './world';

/**
 * 5.2 breaking and silence. A squad breaks (Unit.routing) at about half its strength, sooner under flanking fire
 * (protection.FLANK.morale), and runs to a rally point behind the line (tacticsFallback.routPoint); steady enemy foot that
 * gets to it destroys it. Suppressed and pinned squads hardly shoot back.
 */
const breaks = (u: Unit): boolean => BREAK_AB.on && u.def.kind !== 'vehicle' && !u.fixed;

/** Morale below which a squad of strength share `hp` breaks. */
export function breakAt(hp: number): number {
  const rows = BREAK_AB.sooner ? BREAK.atSooner : BREAK.at;
  for (let i = 1; i < rows.length; i++) {
    const [h1, m1] = rows[i - 1];
    const [h2, m2] = rows[i];
    if (hp >= h2) return lerp(m2, m1, clamp((hp - h2) / (h1 - h2), 0, 1));
  }
  return rows[rows.length - 1][1];
}

/** Morale at which a broken squad of strength share `hp` is steady again (`exit`: rules.morale.routing_exit). */
export const steadyAt = (hp: number, exit: number): number => Math.min(BREAK.steadyMax, Math.max(exit, breakAt(hp) + BREAK.exitAbove));

export interface BreakLimits { readonly enter: number; readonly exit: number }
/** Morale limits of rout for `u` (enter: below; exit: from). */
export function breakLimits(world: World, u: Unit): BreakLimits {
  const m = world.data.rules.morale;
  if (!breaks(u)) return { enter: m.routing_enter, exit: m.routing_exit };
  const hp = u.hp / u.def.maxHp;
  const hot = world.time - Math.max(u.lastDamagedAt, u.lastSuppressedAt) < BREAK.underFireS;
  return { enter: hot ? breakAt(hp) : m.routing_enter, exit: steadyAt(hp, m.routing_exit) };
}

/** Running men are not pinned: the suppression of a broken squad (morale.updateMorale, before the state machine). */
export const brokenSuppression = (u: Unit): number => (breaks(u) && u.routing ? Math.min(u.suppression, BREAK.suppressionTo) : u.suppression);

/** Morale lost per whole strength lost, and per point of suppression. */
export const moraleHpLoss = (u: Unit): number => (breaks(u) ? BREAK.hpLoss : COMBAT.moraleHpLossFactor);
export const moraleSuppressionLoss = (u: Unit): number => (breaks(u) ? BREAK.suppressionLoss : COMBAT.moraleSuppressionFactor);

/** Once a second: a broken squad reached by steady hostile foot surrenders (6.0, routTactics.captorOf); before, it was cut down. */
export function caughtBroken(world: World, u: Unit): void {
  if (!breaks(u) || !u.routing || u.hp <= 0) return;
  if (ROUT_AB.on && ROUT_AB.surrender) {
    const captor = captorOf(world, u);
    if (!captor) return;
    removeUnit(world, u, 'surrendered', captor.owner);
    const at = { x: Math.round(u.pos.x), z: Math.round(u.pos.z) };
    world.note(u.owner, 'log.squadSurrendered', at, 'warn');
    world.note(captor.owner, 'log.squadCaptured', at, 'info');
    return;
  }
  const by = world.spatial.findOwner(u.pos.x, u.pos.z, BREAK.caughtM, hostileMask(world, u.owner),
    (o) => o.hp > 0 && o.def.kind === 'infantry' && !o.routing && o.moraleState === 'normal' && o.primary !== null);
  if (!by) return;
  const tempo = world.data.rules.proposed_defaults.tempo_damage_multiplier ?? 1;
  applyDamage(world, u, (u.def.maxHp * BREAK.caughtPerS) / tempo, by.owner, by.primary!.id, by.def.id);
}

export interface Output { readonly hit: number; readonly interval: number }
/** What suppression leaves of the fire of a suppressed or pinned foot unit (null: not held down, a vehicle, or the 5.1 rule). */
export const heldDown = (u: Unit): Output | null =>
  BREAK_AB.on && u.def.kind !== 'vehicle' && u.moraleState !== 'normal' ? SUPPRESSED[u.moraleState] : null;

/** Interval multiplier of an MG that only has to keep its target down. */
export const sustainMul = (u: Unit, t: Unit): number =>
  BREAK_AB.on && SUSTAIN.units.includes(u.def.id) && t.moraleState === 'pinned' && t.suppression >= SUSTAIN.from ? SUSTAIN.interval : 1;
