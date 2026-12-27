import { lying } from './rocketTeam';
import { workOf } from './beltTactics';
import { sightLine } from './buildings';
import { coverAgainst, addSuppression, applyDamage } from './damage';
import { firepowerScale } from './formulas';
import { moveTo, stop } from './movement';
import { protectionAgainst } from './protection';
import { nadesLeft, ROUNDS_AB, spendRound } from './rounds';
import { housedIn, insideBlastMul } from './shelter';
import { hostileMask } from './spatial';
import { mindOf } from './squadMind';
import { ASSAULT, LADDER_AB } from './squadTable';
import { garrisonBlastMul, garrisonCover } from './structures';
import type { Unit } from './types';
import { dist } from './vec';
import type { World } from './world';

/**
 * 5.2 close assault: the assault element goes in on a squad or crew that is held down and finishes it with grenades,
 * which largely ignore trench, house and field cover. A work built into a trench line has ONE resolver, beltWorks.closeCombat
 * (hostile foot within its radius wears it down once a second): here the squad only gets there and stays. A steady defender shoots the assault down (chargeMul).
 * 6.0 stage E (docs/STAGE_E_SPEC.md section 2): a squad carries few grenades (rounds.ts), throws them from farther, and a
 * squad in position throws back (closeDefence). This is the only module that throws at foot troops; upgradekit.ts throws at vehicles.
 */
interface Charge { readonly hit: number; readonly damage: number }
const NONE: Charge = { hit: 1, damage: 1 };
const DOWN: Charge = { hit: ASSAULT.chargeHit, damage: ASSAULT.chargeDamage };
const BARE: Charge = { hit: 1, damage: ASSAULT.closeRifles };

/** Distances and interval of the rules in force (ROUNDS_AB.on off: 5.2). */
const rule = (): { readonly startM: number; readonly throwM: number; readonly throwS: number } => (ROUNDS_AB.on ? ASSAULT : ASSAULT.old);

/** Aimed fire of a steady squad or crew at foot troops running at it; and of an assault party without grenades that is on its man. */
export const chargeMul = (u: Unit, t: Unit, d: number): Charge => {
  if (!LADDER_AB.on) return NONE;
  if (d <= ASSAULT.chargeM && t.moving && (t.combat === 'assault' || t.combat === 'bound') && u.def.kind !== 'vehicle' && u.moraleState === 'normal') return DOWN;
  return ROUNDS_AB.on && d <= ASSAULT.closeM + 2 && t.def.kind !== 'vehicle' && nadesLeft(u) === 0 && runs.get(u)?.target === t.id ? BARE : NONE;
};

/** Share of a grenade that reaches a defender whose cover lets `kept` of blast through. */
export const grenadeShare = (kept: number, through: number = ASSAULT.through): number => 1 - (1 - kept) * (1 - through);

/** Share of full effect of a throw over `d` m. */
export const throwScale = (d: number): number =>
  !ROUNDS_AB.on || d <= ASSAULT.fullM ? 1 : 1 - (1 - ASSAULT.farShare) * Math.min(1, (d - ASSAULT.fullM) / (ASSAULT.throwM - ASSAULT.fullM));

/** In a pillbox or bunker (not a work of a trench line, which beltWorks resolves). */
const inWork = (world: World, t: Unit): boolean => garrisonCover(t) !== null && workOf(world, t) === null;

/** What the target is in, as a share of its protection that a grenade ignores. */
function throughOf(world: World, t: Unit): number {
  if (!ROUNDS_AB.on) return ASSAULT.through;
  return inWork(world, t) ? ASSAULT.throughWork : housedIn(world, t) >= 0 ? ASSAULT.throughHouse : ASSAULT.through;
}

/** The nearest `u` must get to `t` before it stops and does its work there. */
function stopM(world: World, u: Unit, t: Unit): number {
  if (!ROUNDS_AB.on) return ASSAULT.old.throwM;
  if (nadesLeft(u) === 0 || workOf(world, t)) return ASSAULT.closeM;
  return inWork(world, t) ? ASSAULT.fullM : ASSAULT.throwM;
}

interface Run { target: number; since: number; nextThrow: number; coolUntil: number }
const runs = new WeakMap<Unit, Run>();
const SC: Unit[] = [];

/** Own foot beside the target: the throw is held. */
function friendAt(world: World, u: Unit, t: Unit): boolean {
  return world.spatial.findOwner(t.pos.x, t.pos.z, ASSAULT.safeM, 1 << u.owner, (o) => o !== u && o.hp > 0 && o.def.kind !== 'vehicle' && o.rail?.stage !== 'aboard') !== null;
}

/** May `u` throw at `t` from where it is: near enough, a way for the grenade (beyond fullM), no own men beside it? */
function canThrow(world: World, u: Unit, t: Unit): boolean {
  const d = dist(u.pos, t.pos);
  if (d > stopM(world, u, t)) return false;
  if (!ROUNDS_AB.on) return true;
  return (d <= ASSAULT.fullM || sightLine(world, u, 1.6, t, 0.9)) && !friendAt(world, u, t);
}

/** May `u` start (or go on with) a close assault on `t`? A defender back on his feet stops it unless they are already at it. */
export function canAssault(world: World, u: Unit, t: Unit): boolean {
  if (!LADDER_AB.on || t.def.kind === 'vehicle' || u.def.kind !== 'infantry' || u.moraleState === 'pinned' || u.routing) return false;
  const r = runs.get(u);
  if (r && world.time < r.coolUntil) return false;
  const d = dist(u.pos, t.pos);
  if (d > rule().startM) return false;
  return t.moraleState !== 'normal' || t.routing || (r?.target === t.id && d <= Math.min(rule().startM, rule().throwM * 1.5));
}

/** One volley of grenades from `u` on `t` (resolved with the tick's other hits: no order dependence). */
function volley(world: World, u: Unit, t: Unit, share = 1): void {
  const fp = firepowerScale(u.def, u.hp, u.def.maxHp) * throwScale(dist(u.pos, t.pos)) * share;
  const from = { x: u.pos.x, z: u.pos.z };
  const owner = u.owner;
  const src = u.def.id;
  if (ROUNDS_AB.on) spendRound(u, 'grenades');
  else u.ammo = Math.max(0, u.ammo - ASSAULT.ammo);
  u.lastFiredAt = world.time;
  world.deferred.push(() => {
    if (t.hp <= 0) return;
    // (the burst is shown where and when it is resolved)
    world.emit({ t: 'explosion', pos: { x: t.pos.x, y: t.y + 0.5, z: t.pos.z }, radius: 2, kind: 'he' });
    const raw = ASSAULT.damage * fp;
    const through = throughOf(world, t);
    const kept = garrisonBlastMul(t) ?? insideBlastMul(world, t, raw, u.owner) ?? protectionAgainst(world, t, from, coverAgainst(world, t, from)).blast;
    addSuppression(world, t, ASSAULT.suppression * fp);
    t.morale = Math.max(0, t.morale - ASSAULT.morale * fp);
    world.tap?.source(u);
    applyDamage(world, t, raw * grenadeShare(kept, through) * (t.fixed ? ASSAULT.fixedMul : 1), owner, 'grenade', src);
  });
}

export type AssaultStep = 'run' | 'throw' | 'off';

/** One think of the assault of `u` on `t` (canAssault holds). `off`: beaten off, the caller takes it back. */
export function stepAssault(world: World, u: Unit, t: Unit): AssaultStep {
  let r = runs.get(u);
  if (!r || r.target !== t.id) runs.set(u, (r = { target: t.id, since: world.time, nextThrow: -1e9, coolUntil: -1e9 }));
  const work = workOf(world, t);
  if (world.time - r.since > (work ? ASSAULT.workMaxS : ASSAULT.maxS)) {
    runs.set(u, { target: -1, since: world.time, nextThrow: -1e9, coolUntil: world.time + ASSAULT.coolS });
    return 'off';
  }
  const d = dist(u.pos, t.pos);
  const armed = !ROUNDS_AB.on || nadesLeft(u) > 0;
  // Near enough, but no way for a grenade over that distance (a wall, a crest): on, to where it needs none.
  if (d > stopM(world, u, t) || (ROUNDS_AB.on && armed && !work && d > ASSAULT.fullM && !sightLine(world, u, 1.6, t, 0.9))) {
    moveTo(world, u, t.pos);
    return 'run';
  }
  stop(u);
  if (!work && armed && world.time >= r.nextThrow && canThrow(world, u, t)) {
    r.nextThrow = world.time + rule().throwS;
    volley(world, u, t);
  }
  return 'throw';
}

/** Next look of a squad in position for somebody to throw at. */
const nextDefence = new WeakMap<Unit, number>();
/** A squad counts as in contact this long after the ladder last saw one (s), and looks this often (s). */
const DEFENCE = { contactS: 3, lookS: 1 } as const;

/**
 * Stage E close defence (combat.updateWeapons, after a unit's weapons): a squad that stands and fights throws at foot
 * troops coming at it. Not an assault: it does not move, and the last ASSAULT.defenceKeep throws wait for the very near.
 */
export function closeDefence(world: World, u: Unit): void {
  if (u.nades <= 0 || u.moving || u.def.kind !== 'infantry' || !ROUNDS_AB.closeDefence || nadesLeft(u) <= 0 || !LADDER_AB.on) return;
  if (world.time < (nextDefence.get(u) ?? -1e9)) return;
  nextDefence.set(u, world.time + DEFENCE.lookS);
  // (combat 'fire', 'cover' or none: squadState; its own assault is stepAssault's)
  if (u.moraleState === 'pinned' || u.routing || u.combat === 'assault' || u.combat === 'withdraw' || world.time - mindOf(u).lastContact > DEFENCE.contactS) return;
  // (in ambush for a tank it throws only at those who are upon it)
  const still = lying(world, u);
  let best: Unit | null = null;
  let bd: number = ASSAULT.throwM;
  for (const t of world.spatial.queryOwners(u.pos.x, u.pos.z, ASSAULT.throwM, hostileMask(world, u.owner), SC)) {
    if (t.hp <= 0 || t.def.kind === 'vehicle' || t.fixed || t.mounted || t.routing || t.rail?.stage === 'aboard' || t.ridingTankId != null || !world.knows(u.owner, t)) continue;
    const d = dist(u.pos, t.pos);
    if (d >= bd || (d > ASSAULT.defenceNearM && still) || (d > ASSAULT.defenceNearM && t.combat !== 'assault' && t.combat !== 'bound') || (d > ASSAULT.fullM && u.nades <= ASSAULT.defenceKeep)) continue;
    if (!canThrow(world, u, t)) continue;
    bd = d;
    best = t;
  }
  if (!best) return;
  nextDefence.set(u, world.time + ASSAULT.defenceS);
  volley(world, u, best, ASSAULT.defenceShare);
}

