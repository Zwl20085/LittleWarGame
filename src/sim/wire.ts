import { ENGINEER_AB, WIRE } from './engineerTable';
import { refund, trySpend } from './economy';
import { moveTo, stop } from './movement';
import { transportRules, moveClassOf } from './transport';
import type { Faction, Fort, Unit } from './types';
import { workMul } from './upgradestats';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage C wire belts as a work of their own (docs/V6_DESIGN.md 4.5; before, wire came only with a level-4
 * trench: beltWorks.ts). A belt is laid in sections (`WIRE.sectionM`), each a `Fort` of kind `wire` from `start` to
 * `end`, `WIRE.depthM` deep, built by engineers like any work.
 *  - Hostile foot in a finished section is slowed a lot, more while suppressed or pinned: it is held under fire.
 *    Wire is no cover: it is not in the protection table (protection.ts), a squad in it stands in the open.
 *  - A hostile tracked vehicle crushes the section it drives through: the section is gone, a gap of its length.
 *  - Hostile engineers at a section cut it; HE wears it down like any work (damage.ts damageFort).
 * Numbers: engineerTable.ts WIRE. Deterministic: no random numbers.
 */

export const isWire = (f: Fort): boolean => f.kind === 'wire';

/** Price of a section of `lengthM`. */
export function wireCost(world: World, lengthM: number): { p: number; m: number } {
  const k = (world.data.rules.proposed_defaults.army_scale ?? 1) * Math.max(0.25, lengthM / WIRE.sectionM);
  return { p: WIRE.costP * k, m: WIRE.costM * k };
}

/** Cut a-b into sections of about `WIRE.sectionM` (equal parts). Pure. */
export function wireSections(a: V2, b: V2): [V2, V2][] {
  const len = dist(a, b);
  const n = Math.max(1, Math.round(len / WIRE.sectionM));
  const out: [V2, V2][] = [];
  for (let k = 0; k < n; k++) {
    out.push([
      { x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n },
      { x: a.x + ((b.x - a.x) * (k + 1)) / n, z: a.z + ((b.z - a.z) * (k + 1)) / n },
    ]);
  }
  return out;
}

/** A standing wire section whose middle is within half a section of `mid`. */
export function wireAt(world: World, mid: V2): Fort | null {
  for (const f of world.forts) if (f.kind === 'wire' && f.hp > 0 && dist(f.pos, mid) < WIRE.sectionM * 0.5) return f;
  return null;
}

/** Start one section a-b facing `facing` (toward the enemy): paid unless `prepaid`. Null: switched off, taken, or not affordable. */
export function startWire(world: World, f: Faction, a: V2, b: V2, facing: number, prepaid = false): Fort | null {
  if (!ENGINEER_AB.wire) return null;
  const pos = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
  if (!world.terrain.inBounds(pos.x, pos.z) || wireAt(world, pos)) return null;
  const len = dist(a, b);
  const c = wireCost(world, len);
  if (!prepaid && (f.p < c.p || f.m < c.m || !trySpend(f, c.p, c.m).ok)) return null;
  const hp = WIRE.hp * Math.max(0.25, len / WIRE.sectionM);
  const fort: Fort = { id: world.newId(), owner: f.id, kind: 'wire', pos, facing, start: { ...a }, end: { ...b }, length: len, hp, maxHp: hp, progress: 0, occupant: null };
  world.forts.push(fort);
  return fort;
}

/** Withdraw a section nobody began: its price comes back. */
export function withdrawWire(world: World, f: Faction, fort: Fort): void {
  if (fort.kind !== 'wire' || fort.progress > 0 || fort.hp <= 0) return;
  const c = wireCost(world, fort.length ?? WIRE.sectionM);
  refund(f, c.p, c.m, world.data.rules);
  fort.hp = 0;
}

function segDist(p: V2, a: V2, b: V2): number {
  const vx = b.x - a.x;
  const vz = b.z - a.z;
  const l2 = vx * vx + vz * vz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.z - a.z) * vz) / l2)) : 0;
  return Math.hypot(p.x - (a.x + vx * t), p.z - (a.z + vz * t));
}

/** Is p in the section's strip (within `pad` of it)? */
export function inWire(f: Fort, p: V2, pad = 0): boolean {
  return segDist(p, f.start ?? f.pos, f.end ?? f.pos) <= WIRE.depthM / 2 + pad;
}

/** Engineer step on a wire section (structures.structureDuty). True while busy. */
export function wireStep(world: World, u: Unit, fort: Fort): boolean {
  if (u.def.id !== 'engineer' || fort.kind !== 'wire' || fort.hp <= 0 || fort.progress >= 1) return false;
  if (segDist(u.pos, fort.start ?? fort.pos, fort.end ?? fort.pos) > WIRE.depthM) {
    if (u.pathFailed && u.dest && dist(u.dest, fort.pos) < 20) return false;
    moveTo(world, u, fort.pos);
  } else {
    stop(u);
    if (u.moraleState === 'normal') fort.progress = Math.min(1, fort.progress + (0.4 * workMul(u)) / (WIRE.workSeconds * Math.max(0.25, (fort.length ?? WIRE.sectionM) / WIRE.sectionM)));
  }
  u.status = 'status.layingWire';
  return true;
}

/** Units in wire: until when, and how much slower. */
const wired = new WeakMap<Unit, { readonly until: number; readonly mul: number }>();
const SC: Unit[] = [];
/** Worlds with at least one wire section seen (the speed hook's early out). */
const anyWire = new WeakSet<World>();

/** Speed multiplier of a wire belt on `u` (minefields.mineSpeedMul; 1 outside). */
export function wireBeltSpeedMul(world: World, u: Unit): number {
  if (!anyWire.has(world)) return 1;
  const s = wired.get(u);
  if (!s || world.time > s.until) return 1;
  // Held under fire: a suppressed or pinned squad in wire all but stops (the morale slowdown comes on top).
  return u.def.kind !== 'vehicle' && u.moraleState !== 'normal' ? Math.min(s.mul, WIRE.footUnderFireMul) : s.mul;
}

/** Is `u` in a wire belt now (tests, the breach planner)? */
export const inWireNow = (world: World, u: Unit): boolean => { const s = wired.get(u); return !!s && world.time <= s.until; };

/** Once per second (sim.ts): what is in each finished section is slowed; tanks crush it; hostile engineers cut it. */
export function wireSecond(world: World): void {
  if (!ENGINEER_AB.wire) return;
  const tr = transportRules(world.data.rules);
  for (const f of world.forts) {
    if (f.kind !== 'wire' || f.hp <= 0 || f.progress < 1 || !f.start || !f.end) continue;
    anyWire.add(world);
    const r = (f.length ?? WIRE.sectionM) / 2 + WIRE.depthM / 2 + WIRE.clearPadM;
    let cut = 0;
    let crushed: Unit | null = null;
    for (const u of world.spatial.query(f.pos.x, f.pos.z, r, SC)) {
      if (u.hp <= 0 || u.fixed || !world.isHostile(f.owner, u.owner)) continue;
      if (u.def.id === 'engineer' && !u.mounted && inWire(f, u.pos, WIRE.clearPadM)) cut += WIRE.clearHpPerS * (u.moraleState === 'pinned' ? 0 : u.moraleState === 'suppressed' ? 0.5 : 1);
      if (!inWire(f, u.pos)) continue;
      const cls = moveClassOf(tr, u.def);
      if (cls === 'tracked') {
        if (WIRE.tankCrushes) crushed ??= u;
        wired.set(u, { until: world.time + WIRE.holdS, mul: WIRE.tankMul });
      } else wired.set(u, { until: world.time + WIRE.holdS, mul: cls === 'wheeled' ? WIRE.wheelMul : WIRE.footMul });
    }
    if (crushed) {
      f.hp = 0;
      world.note(f.owner, 'log.wireCrushed', { x: Math.round(f.pos.x), z: Math.round(f.pos.z) }, 'info');
    } else if (cut > 0) {
      f.hp = Math.max(0, f.hp - cut);
      if (f.hp <= 0) world.note(f.owner, 'log.wireCut', { x: Math.round(f.pos.x), z: Math.round(f.pos.z) }, 'info');
    }
  }
}
