import { safeRear } from './frontai';
import { gateToward } from './muster';
import type { Faction, Front } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * Front commanders (COMMAND_V2 §4): post, appointment, upkeep after a loss. Moved out of fronts.ts
 * (5.1 file-size rule, behaviour unchanged); fronts.ts re-exports everything here.
 */

export const lerpV = (a: V2, b: V2, t: number): V2 => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });

// ---------------------------------------------------------------- front commanders

/** Front commander placement (COMMAND_V2 §4). */
export const COMMANDER = {
  /** No own place near the line: the commander follows the front this far behind its line … */
  behindM: 260,
  /** … on ground at least this far from enemy-held cells (frontai.safeRear). */
  safeM: 200,
} as const;

/**
 * Commander post: the nearest own, uncontested settlement (town / city preferred) within
 * `commander_post_radius_m` of the front's line (a contested place is a capture-ring fight the
 * commander keeps out of). A front that advanced beyond our towns is followed: the post is
 * `COMMANDER.behindM` behind its line on safe own ground; a front at home posts at the capital exit.
 */
export function commanderPost(world: World, f: Faction, s: Front): V2 {
  const r = world.data.rules.command.commander_post_radius_m;
  const anchor = s.line ? { x: (s.line.a.x + s.line.b.x) / 2, z: (s.line.a.z + s.line.b.z) / 2 } : s.front;
  let best: V2 | null = null;
  let bd = Infinity;
  for (const o of world.objectives) {
    if (o.owner !== f.id || o.kind === 'point' || o.contested) continue;
    const d = dist(o.pos, anchor) * (o.kind === 'village' ? 1.3 : 1);
    if (d < bd && d < r) { bd = d; best = o.pos; }
  }
  if (best) return best;
  const home = world.hqPos(f.id);
  const d = dist(anchor, home);
  if (d < COMMANDER.behindM * 2) return world.cityOf(f.id).exit;
  return safeRear(world, f.id, lerpV(anchor, home, COMMANDER.behindM / d), home, COMMANDER.safeM);
}

/**
 * Spawn a front commander at the capital exit (free of charge at the start, P-paid later); 5.1 muster
 * rule: at the capital gate toward the front (muster.gateToward; the exit when the rule is off).
 */
export function appointCommander(world: World, f: Faction, s: Front): void {
  const id = world.data.rules.command.commander_unit;
  if (!world.data.units.has(id)) return;
  const exit = gateToward(world, f, s.front);
  const spread = ((s.id * 2654435761) % 1000) / 1000 - 0.5;
  const nav = world.nav(false, 35);
  const p = nav.nearestPassable({ x: exit.x + spread * 30, z: exit.z + spread * 20 }, 40) ?? exit;
  const u = world.spawnUnit(f.id, id, p, s.id);
  u.behavior = 'advance';
  u.opRole = 'line';
  s.commanderId = u.id;
  s.commanderLostAt = -1;
}

/**
 * Every front think: note a lost commander (the front holds for `commander_lost_hold_seconds`),
 * and appoint a replacement after `commander_respawn_seconds` if the faction can pay for one.
 */
export function upkeepCommander(world: World, f: Faction, s: Front): void {
  const rules = world.data.rules.command;
  const alive = world.unitAlive(s.commanderId);
  if (alive) return;
  if (s.commanderId !== null) {
    s.commanderId = null;
    s.commanderLostAt = world.time;
    world.note(f.id, 'log.commanderLost', { point: s.name }, 'alert');
  }
  if (s.commanderLostAt >= 0 && world.time - s.commanderLostAt < rules.commander_respawn_seconds) return;
  const def = world.data.units.get(rules.commander_unit);
  if (!def || f.p < def.costP) return;
  f.p -= def.costP;
  appointCommander(world, f, s);
  world.note(f.id, 'log.commanderAppointed', { point: s.name }, 'info');
}

/** A front without its commander fights on, but holds its ground until the replacement arrives. */
export const leaderless = (world: World, s: Front): boolean =>
  s.commanderId === null && s.commanderLostAt >= 0 && world.time - s.commanderLostAt < world.data.rules.command.commander_lost_hold_seconds;
