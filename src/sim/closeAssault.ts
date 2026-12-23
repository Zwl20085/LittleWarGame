import { workOf } from './beltTactics';
import { coverAgainst, addSuppression, applyDamage } from './damage';
import { firepowerScale } from './formulas';
import { moveTo, stop } from './movement';
import { protectionAgainst } from './protection';
import { insideBlastMul } from './shelter';
import { ASSAULT, LADDER_AB } from './squadTable';
import { garrisonBlastMul } from './structures';
import type { Unit } from './types';
import { dist } from './vec';
import type { World } from './world';

/**
 * 5.2 close assault: the assault element goes in on a squad or crew that is held down and finishes it with grenades,
 * which largely ignore trench, house and field cover. A work built into a trench line has ONE resolver, beltWorks.closeCombat
 * (hostile foot within its radius wears it down once a second): here the squad only gets there and stays. A steady defender shoots the assault down (chargeMul).
 */
interface Charge { readonly hit: number; readonly damage: number }
const NONE: Charge = { hit: 1, damage: 1 };
const DOWN: Charge = { hit: ASSAULT.chargeHit, damage: ASSAULT.chargeDamage };

/** Aimed fire of a steady squad or crew at foot troops running at it. */
export const chargeMul = (u: Unit, t: Unit, d: number): Charge =>
  LADDER_AB.on && d <= ASSAULT.chargeM && t.moving && (t.combat === 'assault' || t.combat === 'bound') && u.def.kind !== 'vehicle' && u.moraleState === 'normal' ? DOWN : NONE;

/** Share of a grenade that reaches a defender whose cover lets `kept` of blast through. */
export const grenadeShare = (kept: number): number => 1 - (1 - kept) * (1 - ASSAULT.through);

interface Run { target: number; since: number; nextThrow: number; coolUntil: number }
const runs = new WeakMap<Unit, Run>();

/** May `u` start (or go on with) a close assault on `t`? A defender back on his feet stops it unless they are already at it. */
export function canAssault(world: World, u: Unit, t: Unit): boolean {
  if (!LADDER_AB.on || t.def.kind === 'vehicle' || u.def.kind !== 'infantry' || u.moraleState === 'pinned' || u.routing) return false;
  const r = runs.get(u);
  if (r && world.time < r.coolUntil) return false;
  const d = dist(u.pos, t.pos);
  if (d > ASSAULT.startM) return false;
  return t.moraleState !== 'normal' || t.routing || (r?.target === t.id && d <= ASSAULT.throwM * 1.5);
}

/** One volley of grenades from `u` on `t` (resolved with the tick's other hits: no order dependence). */
function volley(world: World, u: Unit, t: Unit): void {
  const fp = firepowerScale(u.def, u.hp, u.def.maxHp);
  const from = { x: u.pos.x, z: u.pos.z };
  const owner = u.owner;
  const src = u.def.id;
  world.emit({ t: 'explosion', pos: { x: t.pos.x, y: t.y + 0.5, z: t.pos.z }, radius: 2, kind: 'he' });
  u.ammo = Math.max(0, u.ammo - ASSAULT.ammo);
  u.lastFiredAt = world.time;
  world.deferred.push(() => {
    if (t.hp <= 0) return;
    const raw = ASSAULT.damage * fp;
    const kept = garrisonBlastMul(t) ?? insideBlastMul(world, t, raw) ?? protectionAgainst(world, t, from, coverAgainst(world, t, from)).blast;
    addSuppression(world, t, ASSAULT.suppression * fp);
    t.morale = Math.max(0, t.morale - ASSAULT.morale * fp);
    applyDamage(world, t, raw * grenadeShare(kept) * (t.fixed ? ASSAULT.fixedMul : 1), owner, 'grenade', src);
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
  if (dist(u.pos, t.pos) > ASSAULT.throwM) {
    moveTo(world, u, t.pos);
    return 'run';
  }
  stop(u);
  if (!work && world.time >= r.nextThrow) {
    r.nextThrow = world.time + ASSAULT.throwS;
    volley(world, u, t);
  }
  return 'throw';
}
