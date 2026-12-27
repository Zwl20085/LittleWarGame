import type { WeaponDef } from '../data/types';
import { coveredPenalty, SOFT_TARGET_AB } from './infantryFire';
import { casemateBias } from './beltTactics';
import { groupBias } from './fireGroups';
import { hostileMask } from './spatial';
import { armoured, flankShot } from './tacticsSense';
import { sidePrefOn, sideShotBias } from './armourFacing';
import { maskedLong, maskedPenalty } from './lineOfFire';
import { TACTICS } from './tacticsTable';
import type { Unit } from './types';
import type { World } from './world';

/**
 * 5.1 item 4, target choice and fire discipline: a bias added to combat.selectTarget's score.
 * - over-kill: a new target that the fire already on it kills within overkillTtkS is penalised
 *   (committed fire tallied per target over double-buffered windows, fed by the unit executor);
 * - anti-tank weapons prefer flank / rear shots on armour;
 * - HE weapons prefer crew-served weapons that just revealed themselves by firing;
 * - indirect fire never aims within mortarSafeM / howitzerSafeM of a friendly unit (VETO).
 */
export const VETO = -1e9;

interface Ledger { cur: Map<number, number>; prev: Map<number, number>; windowAt: number }
const ledgers = new WeakMap<World, Ledger>();
/** Window index in which each unit last committed (one commitment per unit per window). */
const committed = new WeakMap<Unit, number>();

function ledger(world: World): Ledger {
  let l = ledgers.get(world);
  if (!l) ledgers.set(world, (l = { cur: new Map(), prev: new Map(), windowAt: world.time }));
  if (world.time - l.windowAt >= TACTICS.ledgerWindowS) {
    const old = l.prev;
    l.prev = l.cur;
    old.clear();
    l.cur = old;
    l.windowAt = world.time;
  }
  return l;
}

/** Expected damage per second of `u`'s weapon on `t` (rough: accuracy, armour cut). */
export function expectedDps(w: WeaponDef, t: Unit): number {
  let dps = (w.damage / Math.max(0.1, w.interval)) * (w.fireMode === 'ballistic' ? 0.4 : w.accuracy);
  if (armoured(t) && w.penetration < t.def.armorSide) dps *= 0.1;
  return dps;
}

/** The global damage tempo (damage.ts applies it): the tally left it out and took 1.8 times too long a kill for granted. */
const tempoOf = (world: World): number => (SOFT_TARGET_AB.on ? world.data.rules.proposed_defaults.tempo_damage_multiplier ?? 1 : 1);

/** Unit executor: record the fire `u` commits to its current target in this window. */
export function commitFire(world: World, u: Unit): void {
  const l = ledger(world);
  const t = u.targetId !== null ? world.unitAlive(u.targetId) : null;
  if (!t || !u.primary || committed.get(u) === l.windowAt) return;
  committed.set(u, l.windowAt);
  l.cur.set(t.id, (l.cur.get(t.id) ?? 0) + expectedDps(u.primary, t) * tempoOf(world));
}

/** Fire committed to `t` in the last complete window. */
export function committedOn(world: World, t: Unit): number {
  return ledger(world).prev.get(t.id) ?? 0;
}

function friendNear(world: World, u: Unit, t: Unit, r: number): boolean {
  const mask = ((1 << world.factions.length) - 1) & ~hostileMask(world, u.owner);
  return world.spatial.findOwner(t.pos.x, t.pos.z, r, mask, (o) => o.hp > 0 && o.rail?.stage !== 'aboard') !== null;
}

/** Do our own stand too near `t` for a shell of `w`? 5.1: the distance kept grows by what the splash scale adds to the burst (data/artySplash.ts). */
export function shellTooNear(world: World, u: Unit, w: WeaponDef, t: Unit): boolean {
  const wider = w.blastRadius * (1 - 1 / (world.data.artySplash ?? 1));
  return friendNear(world, u, t, (w.id === 'mortar_shell' ? TACTICS.mortarSafeM : TACTICS.howitzerSafeM) + wider);
}

/** Score bias for `u` (weapon `w`) engaging `t` (combat.selectTarget hook); VETO = never. */
export function targetBias(world: World, u: Unit, w: WeaponDef, t: Unit): number {
  let b = 0;
  if (w.fireMode === 'ballistic') {
    if (shellTooNear(world, u, w, t)) return VETO;
  } else if (w.penetration >= TACTICS.atPenetration && armoured(t)) {
    // Stage E (armourFacing.ts): the flank bonus by the arcs of the hit rule, less a little for a plate the round will hardly defeat.
    if (sidePrefOn()) b += sideShotBias(u, w, t);
    else if (flankShot(u.pos, t)) b += TACTICS.flankBonus;
  }
  if (w.blastRadius > 0 && t.def.kind === 'crew' && t.setup === 'set' && world.time - t.lastFiredAt < TACTICS.revealedS) b += TACTICS.revealedBonus;
  if (w.fireMode === 'direct_projectile' && u.manual?.type !== 'focus' && maskedLong(world, u, t)) return VETO; // stage E: given up behind a friendly hull
  b -= coveredPenalty(w.id, t) + maskedPenalty(world, u, t);
  b += casemateBias(world, u, t);
  b += groupBias(world, u, w, t); // 5.2 fire groups: concentrate, and support a blocked group
  if (t.id !== u.targetId && committedOn(world, t) >= t.hp / TACTICS.overkillTtkS) b -= TACTICS.overkillPenalty;
  return b;
}
