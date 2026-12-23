import { Ground } from './terrain';
import { shieldBuilding } from './buildings';
import { inTrench } from './protection';
import { housedIn } from './shelter';
import { LADDER_AB, POSITION, STATE, type CombatState, type CoverKind } from './squadTable';
import { isStructure } from './structures';
import { footFacing } from './protection';
import type { Unit } from './types';
import type { V2 } from './vec';
import type { World } from './world';

/** 5.2 combat state of a squad or crew: what it does in the fight and what it lies behind (Unit.combat, coverKind, face; in the snapshot). */

/** The state machine: `want` replaces `cur` (held for `held` s) when cur has had its time or `want` is urgent. */
export function nextState(cur: CombatState, held: number, want: CombatState): CombatState {
  if (want === cur) return cur;
  return STATE.urgent.includes(want) || held >= STATE.minS[cur] ? want : cur;
}

const BACK: ReadonlySet<string> = new Set(['status.fallingBack', 'status.fallingBackBound', 'status.withdraw', 'status.dispersing', 'status.displacing', 'status.retreat']);

/** State asked for: rout and pinning first, then what the ladder decided, then what the unit does. */
export function wantedState(world: World, u: Unit, decided: CombatState | null): CombatState {
  if (u.routing) return 'broken';
  if (u.moraleState === 'pinned') return 'pinned';
  if (decided) return decided;
  const last = Math.max(u.lastSuppressedAt, u.lastDamagedAt, u.lastFiredAt);
  if (world.time - last > STATE.contactS) return 'march';
  if (!u.moving) return 'fire';
  return BACK.has(u.status) || u.behavior === 'retreat' ? 'withdraw' : 'advance';
}

/** A crest: the ground falls away toward `face` close in front of p. */
export function onCrest(world: World, p: V2, face: number): boolean {
  const t = world.terrain;
  return t.heightAt(p.x, p.z) - t.heightAt(p.x + Math.cos(face) * POSITION.crestM, p.z + Math.sin(face) * POSITION.crestM) >= POSITION.crestDropM;
}

/** What `u` lies behind, facing `face`. */
export function coverObject(world: World, u: Unit, face: number): CoverKind {
  if (inTrench(world, u)) return 'trench';
  const f = u.fortId === null ? undefined : world.fortById(u.fortId);
  if (f && isStructure(f.kind)) return 'house';
  if (housedIn(world, u) >= 0) return 'house';
  if (u.worksFacing !== null) return 'work';
  if (f) return 'pit';
  if (u.cover === 3 && shieldBuilding(world, u.pos, { x: u.pos.x + Math.cos(face) * 60, z: u.pos.z + Math.sin(face) * 60 }) >= 0) return 'wall';
  if (world.terrain.groundAt(u.pos.x, u.pos.z) === Ground.Forest) return 'wood';
  return onCrest(world, u.pos, face) ? 'crest' : 'none';
}

const coverAt = new WeakMap<Unit, { t: number; x: number; z: number }>();

/** End of the unit executor: settle state, cover object and facing of a foot unit. */
export function updateState(world: World, u: Unit, decided: CombatState | null): void {
  if (!LADDER_AB.on || u.def.kind === 'vehicle' || u.hp <= 0) return;
  const cur = u.combat ?? 'march';
  const next = nextState(cur, world.time - (u.combatAt ?? -1e9), wantedState(world, u, decided));
  if (next !== cur || u.combat === undefined) {
    u.combat = next;
    u.combatAt = world.time;
  }
  if (next === 'march' || u.moving) {
    u.coverKind = 'none';
    u.face = u.heading;
    coverAt.delete(u);
    return;
  }
  const c = coverAt.get(u);
  if (c && c.x === u.pos.x && c.z === u.pos.z && world.time - c.t < STATE.coverEveryS) return;
  u.face = footFacing(world, u);
  u.coverKind = coverObject(world, u, u.face);
  coverAt.set(u, { t: world.time, x: u.pos.x, z: u.pos.z });
}
