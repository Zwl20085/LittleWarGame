import { trySpend } from './economy';
import { freeM, freeP } from './purse';
import { worksRefill } from './supplyState';
import type { Unit } from './types';
import { hostileMask } from './spatial';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { isSupplyTruck } from './formulas';

/** Query scratch arrays (the engineer check nests inside the truck loop, so they differ). */
const SC_TRUCKS: Unit[] = [];
const SC_ENGINEERS: Unit[] = [];
const SC_FOES: Unit[] = [];

/**
 * Capped proportional allocation (BALANCE_SPEC §6.2): distribute L by need×priority,
 * saturated units drop out and the remainder is re-distributed. Never exceeds need or L.
 */
export function allocateSupply(needs: readonly number[], priorities: readonly number[], L: number): number[] {
  const alloc = needs.map(() => 0);
  let remaining = L;
  let active = needs.map((n, i) => (n > 0 ? i : -1)).filter((i) => i >= 0);
  for (let iter = 0; iter < 50 && remaining > 1e-9 && active.length > 0; iter++) {
    const wsum = active.reduce((s, i) => s + needs[i] * priorities[i], 0);
    if (wsum <= 0) break;
    const next: number[] = [];
    let used = 0;
    for (const i of active) {
      const share = (remaining * needs[i] * priorities[i]) / wsum;
      const room = needs[i] - alloc[i];
      const give = Math.min(share, room);
      alloc[i] += give;
      used += give;
      if (needs[i] - alloc[i] > 1e-9) next.push(i);
    }
    remaining -= used;
    if (next.length === active.length && used < 1e-12) break;
    active = next;
  }
  return alloc;
}

export interface SupplyNode {
  readonly pos: V2;
  readonly radius: number;
  readonly parent: V2 | null;
  readonly cut: boolean;
}

// (6.0 stage D: `rebuildSupply`, the 2.x relay network and the second writer of `Unit.supplied`, had no caller and is deleted: docs/SUPPLY_DESIGN.md section 4. The one writer is convoy.convoySecond.)

/** Ammo regeneration and paid recovery (§6.3–6.4); called once per second. */
export function supplyTick(world: World, u: Unit, seconds: number): void {
  const s = world.data.rules.supply;
  if (u.fixed) {
    if (worksRefill(world, u, seconds)) return; // 6.0 stage D: works draw from a stock by the state of their ground (supplyState.ts)
    u.ammo = Math.min(1, u.ammo + s.ammo_regeneration_per_second * seconds);
    return;
  }
  if (u.railGun) return; // (shells and mending come by rail: railGuns.serve)
  // 2.2: ammunition comes only from settlement stocks (settlements.drawSecond) and convoys.
  if (u.hp >= u.def.maxHp || u.moving || world.time - u.lastDamagedAt < 5) return;
  const hq = world.hqPos(u.owner);
  // 6.0: a battle group mends its hurt in the rear of its own ground while they are supplied (groups/proposeSurvive.ts)
  let canRecover = dist(u.pos, hq) <= s.city_recovery_radius_m || (u.act6?.p.by === 'survive.retire' && u.act6.p.to === null && u.supplyRatio >= 0.5);
  if (!canRecover && u.supplied) {
    for (const o of world.spatial.query(u.pos.x, u.pos.z, s.truck_recovery_radius_m, SC_TRUCKS)) {
      if (o.owner === u.owner && isSupplyTruck(o.def) && o.hp > 0 && o.supplied) {
        canRecover = world.spatial.query(u.pos.x, u.pos.z, 15, SC_ENGINEERS).some((e) => e.owner === u.owner && e.def.arm === 'engineer' && e.hp > 0);
        if (canRecover) break;
      }
    }
  }
  if (!canRecover) return;
  for (const o of world.spatial.queryOwners(u.pos.x, u.pos.z, 100, hostileMask(world, u.owner), SC_FOES)) if (o.hp > 0 && world.isHostile(u.owner, o.owner) && world.knows(u.owner, o)) return;
  const veh = u.def.kind === 'vehicle';
  const rate = veh ? s.vehicle_hp_recovery_ratio_per_second : s.infantry_hp_recovery_ratio_per_second;
  let h = Math.min(rate * seconds, (u.def.maxHp - u.hp) / u.def.maxHp);
  const fac = world.factions[u.owner];
  const costP = veh ? 0 : u.def.costP * 0.8;
  const costM = veh ? u.def.costM * 0.5 : u.def.costM * 0.25;
  // Buy only what the stock affords beside what is saved for a unit (purse.ts).
  if (costP > 0) h = Math.min(h, freeP(fac) / costP);
  if (costM > 0) h = Math.min(h, freeM(fac) / costM);
  if (h <= 0 || !trySpend(fac, costP * h, costM * h).ok) return;
  u.hp = Math.min(u.def.maxHp, u.hp + h * u.def.maxHp);
}
