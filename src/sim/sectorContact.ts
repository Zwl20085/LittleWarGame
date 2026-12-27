import { isCombatant } from './formulas';
import { createDefenceBoard } from './defenceTable';
import { SECTORS } from './sectorTable';
import type { Sector } from './sectors';
import { knownFoes } from './knownFoes';
import { strengthAt, unitValue } from './strength';
import { bayPoints, trenchPieces } from './trenchSlots';
import type { Faction, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage B, second round: THE LINE AT CONTACT (docs/V6_DESIGN.md section 3.1).
 *
 * A sector is cut on the edge of the holdings (sectorLine.ts); where it is STOOD is that line moved along its normal
 * by `shiftM` (the "stand line", `Sector.stand`):
 *
 *  - forward, when our own troops have gone ahead in the sector's lane: the line follows them, never nearer the
 *    nearest known enemy than `standOffM`, at most `maxFwdM`;
 *  - back to where we stand, when the enemy is at or over the line and nobody of ours is on it any more.
 *
 * Neighbours bend: two adjacent sectors never differ by more than `bendM`, so a line that is pushed back pulls the
 * next sectors back part of the way (no open flank deeper than that). A move is at least `shiftStepM`. No clock holds a
 * line: it goes forward when our troops are a whole step (`fwdStepM`) ahead of it and the enemy is farther still, so
 * having gone back it needs a real advance. Nobody is moved here: who falls back, and when, is the battle groups'
 * (groups/groupExec.ts).
 */

const fighting = (u: Unit): boolean => u.hp > 0 && !u.routing && u.primary !== null && isCombatant(u.def);

export const shifted = (s: Sector, p: V2, m: number = s.shiftM): V2 => ({ x: p.x + Math.cos(s.facing) * m, z: p.z + Math.sin(s.facing) * m });

/** Recompute the stood geometry of `s` from its cut line and shift. */
export function restand(s: Sector): void {
  s.stand = s.pts.map((p) => shifted(s, p));
  s.standMid = shifted(s, s.mid);
}

/** Own finished trench bays within 40 m of the sector's middle moved to `m`. */
export function baysAt(world: World, owner: number, s: Sector, m: number): number {
  const c = shifted(s, s.mid, m);
  const r = s.lengthM / 2 + 20;
  let n = 0;
  for (const w of trenchPieces(world)) {
    if (w.owner !== owner || w.progress < 1 || Math.abs(w.pos.x - c.x) > r || Math.abs(w.pos.z - c.z) > r) continue;
    for (const q of bayPoints(w)) {
      const dx = q.x - c.x;
      const dz = q.z - c.z;
      if (Math.abs(dx * Math.cos(s.facing) + dz * Math.sin(s.facing)) <= 40 && Math.hypot(dx, dz) <= r) n++;
    }
  }
  return n;
}

const tmp: Unit[] = [];

/**
 * Read contact for every sector (own and enemy strength, threat) and move the stand lines. Returns true when a line moved.
 */
export function contact(world: World, f: Faction, list: readonly Sector[]): boolean {
  // (what is out of sight is where it was last seen, until that place is seen empty: a contact lost behind a wood moves no line)
  const known = knownFoes(world, f, (f.command.defence ??= createDefenceBoard()));
  const foes = Object.keys(known).map((id) => ({ pos: known[Number(id)], v: known[Number(id)].v, seen: world.knows(f.id, world.units.get(Number(id))!) }));
  const want: number[] = [];
  for (const s of list) {
    const nx = Math.cos(s.facing);
    const nz = Math.sin(s.facing);
    const half = s.lengthM / 2 + SECTORS.laneSlackM;
    const reach = SECTORS.maxFwdM + SECTORS.maxBackM + half;
    // Our own in the lane: the two most forward that STAND (one scout is not an advance), and the most forward of all.
    let all = -Infinity;
    let f1 = -Infinity;
    let f2 = -Infinity;
    tmp.length = 0;
    for (const u of world.spatial.queryOwners(s.mid.x, s.mid.z, reach, 1 << f.id, tmp)) {
      if (!fighting(u) || u.fixed) continue;
      const dx = u.pos.x - s.mid.x;
      const dz = u.pos.z - s.mid.z;
      if (Math.abs(-dx * nz + dz * nx) > half) continue;
      const p = dx * nx + dz * nz;
      if (p < -SECTORS.maxBackM - 100 || p > SECTORS.maxFwdM + 150) continue;
      all = Math.max(all, p);
      // (the line is where ours STAND: who marches through the lane takes it neither forward with him nor back to where he comes from)
      if (u.moving) continue;
      if (p > f1) { f2 = f1; f1 = p; } else if (p > f2) f2 = p;
    }
    // The nearest known enemy in the lane.
    let near = Infinity;
    for (const e of foes) {
      const dx = e.pos.x - s.mid.x;
      const dz = e.pos.z - s.mid.z;
      if (dx * dx + dz * dz > (reach + SECTORS.standOffM) ** 2) continue;
      if (Math.abs(-dx * nz + dz * nx) > half) continue;
      near = Math.min(near, dx * nx + dz * nz);
    }
    const ahead = shifted(s, s.mid, s.shiftM + SECTORS.oppositeAheadM);
    s.enemy = foes.reduce((n, e) => (!e.seen && dist(e.pos, ahead) <= SECTORS.oppositeM ? n + e.v : n), strengthAt(world, f.id, ahead, SECTORS.oppositeM));
    let own = 0;
    tmp.length = 0;
    for (const u of world.spatial.queryOwners(s.standMid.x, s.standMid.z, SECTORS.oppositeM, 1 << f.id, tmp)) if (fighting(u)) own += unitValue(u);
    s.own = own;
    const inContact = near - s.shiftM <= SECTORS.fallTriggerM;
    s.threat = s.enemy > 0 && inContact && own > 0 && s.enemy > own * SECTORS.outmatchRatio ? 2 : s.enemy > 0 && s.enemy > own * SECTORS.threatRatio ? 1 : 0;

    let m = s.shiftM;
    const fwd = Math.min(f2 - SECTORS.followM, near - SECTORS.standOffM, SECTORS.maxFwdM);
    if (fwd >= m + SECTORS.fwdStepM) m = fwd;
    else if (near - SECTORS.standOffM < m && f1 > -Infinity && f1 === all && f1 < m - SECTORS.backSlackM) {
      // The enemy is at the line and nobody of ours is on it: the line is where our foremost stands. (While he is on the move nothing
      // is decided: a unit in a fight moves and halts by turns, and one that comes up would pull the line back to himself.)
      m = Math.max(-SECTORS.maxBackM, Math.min(m, f1));
    }
    want.push(m);
  }
  // Neighbours bend back (never forward) so that no two adjacent sectors differ by more than bendM.
  const adj = (i: number): boolean => Math.floor(list[i].ord / 1e6) === Math.floor(list[i - 1].ord / 1e6) && dist(list[i - 1].b, list[i].a) <= 200;
  for (let i = 1; i < list.length; i++) if (adj(i)) want[i] = Math.min(want[i], want[i - 1] + SECTORS.bendM);
  for (let i = list.length - 1; i >= 1; i--) if (adj(i)) want[i - 1] = Math.min(want[i - 1], want[i] + SECTORS.bendM);
  let moved = false;
  list.forEach((s, i) => {
    const m = Math.max(-SECTORS.maxBackM, want[i]);
    if (Math.abs(m - s.shiftM) < SECTORS.shiftStepM) return;
    s.shiftM = m;
    restand(s);
    moved = true;
  });
  return moved;
}
