import { isCommander } from './formulas';
import { DEFENCE, DEFENCE_AB } from './defenceTable';
import { countSector, SECTORS, sectorHeld } from './sectorTable';
import type { Sector } from './sectors';
import { hostileMask } from './spatial';
import { strengthAt, unitValue } from './strength';
import { bayPoints, trenchPieces } from './trenchSlots';
import type { Faction, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage B, second round: THE LINE AT CONTACT and the FALL-BACK LINE (docs/V6_DESIGN.md section 3.1).
 *
 * A sector is cut on the edge of the holdings (sectorLine.ts); where it is STOOD is that line moved along its normal
 * by `shiftM` (the "stand line", `Sector.stand`):
 *
 *  - forward, when our own free troops (not sector squads) have gone ahead in the sector's lane: the line follows
 *    them, never nearer the nearest known enemy than `standOffM`, at most `maxFwdM`;
 *  - back to where we stand, when the enemy is at or over the line and nobody of ours is on it any more;
 *  - back by one fall-back step (`fallBackStepsM`, the one with own trench bays if any), when the sector is
 *    OUTMATCHED: the known enemy opposite is more than `outmatchRatio` x what stands round it, and is in contact
 *    (`fallTriggerM`). The squads keep their sector and go to the posts of the new line in order (sectors.ts
 *    placePosts); the sector does not go forward again for `fallHoldS`.
 *
 * Neighbours bend: two adjacent sectors never differ by more than `bendM`, so a step back pulls the next sectors
 * back part of the way (no open flank deeper than that). Hysteresis: a move is at least `shiftStepM`.
 * A sector on a player-drawn or ordered defence line is not moved (the player's line is the line).
 */

const fighting = (u: Unit): boolean => u.hp > 0 && !u.routing && u.primary !== null && u.def.id !== 'supply_truck' && !isCommander(u.def);

export const shifted = (s: Sector, p: V2, m: number = s.shiftM): V2 => ({ x: p.x + Math.cos(s.facing) * m, z: p.z + Math.sin(s.facing) * m });

/** Recompute the stood geometry of `s` from its cut line and shift. */
export function restand(s: Sector): void {
  // A shoulder's end toward the pocket is bent back (`refuse` > 0: its b end, < 0: its a end): the refused flank.
  const n = s.pts.length - 1;
  const r = s.refuse ?? 0;
  s.stand = s.pts.map((p, i) => {
    const k = n > 0 ? i / n : 0.5;
    const extra = r > 0 ? r * Math.max(0, (k - 0.5) * 2) : r < 0 ? -r * Math.max(0, (0.5 - k) * 2) : 0;
    return shifted(s, p, s.shiftM - extra);
  });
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
 * Read contact for every sector (own and enemy strength, threat) and move the stand lines. `dealt`: the side's squads
 * are dealt by the budget (else the sectors only report, and nothing falls back). Returns true when a line moved.
 */
export function contact(world: World, f: Faction, list: readonly Sector[], dealt: boolean): boolean {
  const now = world.time;
  const hostile = hostileMask(world, f.id);
  const want: number[] = [];
  for (const s of list) {
    const nx = Math.cos(s.facing);
    const nz = Math.sin(s.facing);
    const half = s.lengthM / 2 + SECTORS.laneSlackM;
    const reach = SECTORS.maxFwdM + SECTORS.maxBackM + half;
    // Our own: the second most forward free unit in the lane (one scout is not an advance), the most forward of all.
    let f1 = -Infinity;
    let f2 = -Infinity;
    let all = -Infinity;
    tmp.length = 0;
    for (const u of world.spatial.queryOwners(s.mid.x, s.mid.z, reach, 1 << f.id, tmp)) {
      if (!fighting(u) || u.fixed) continue;
      const dx = u.pos.x - s.mid.x;
      const dz = u.pos.z - s.mid.z;
      if (Math.abs(-dx * nz + dz * nx) > half) continue;
      const p = dx * nx + dz * nz;
      if (p < -SECTORS.maxBackM - 100 || p > SECTORS.maxFwdM + 150) continue;
      if (sectorHeld.has(u)) { all = Math.max(all, p + SECTORS.leanM); continue; }
      all = Math.max(all, p);
      if (p > f1) { f2 = f1; f1 = p; } else if (p > f2) f2 = p;
    }
    // The nearest known enemy in the lane.
    let near = Infinity;
    tmp.length = 0;
    for (const e of world.spatial.queryOwners(s.mid.x, s.mid.z, reach + SECTORS.standOffM, hostile, tmp)) {
      if (e.hp <= 0 || e.primary === null || !world.knows(f.id, e)) continue;
      const dx = e.pos.x - s.mid.x;
      const dz = e.pos.z - s.mid.z;
      if (Math.abs(-dx * nz + dz * nx) > half) continue;
      near = Math.min(near, dx * nx + dz * nz);
    }
    const ahead = shifted(s, s.mid, s.shiftM + SECTORS.oppositeAheadM);
    s.enemy = strengthAt(world, f.id, ahead, SECTORS.oppositeM);
    let own = 0;
    tmp.length = 0;
    for (const u of world.spatial.queryOwners(s.standMid.x, s.standMid.z, SECTORS.oppositeM, 1 << f.id, tmp)) if (fighting(u)) own += unitValue(u);
    s.own = own;
    const inContact = near - s.shiftM <= SECTORS.fallTriggerM;
    // A shoulder of a penetration holds (defence.ts): it gives way only to much more.
    const shoulder = DEFENCE_AB.on && s.shoulder > 0;
    const outmatch = shoulder ? DEFENCE.shoulderOutmatchRatio : SECTORS.outmatchRatio;
    s.threat = s.enemy > 0 && inContact && own > 0 && s.enemy > own * outmatch ? 2 : s.enemy > 0 && s.enemy > own * SECTORS.threatRatio ? 1 : 0;

    let m = s.shiftM;
    if (s.lineId !== null) m = 0;
    else if (dealt && s.threat === 2 && SECTORS.outmatchRatio > 0 && now >= s.fellAt + SECTORS.fallEveryS && m - SECTORS.fallBackStepsM[0] >= -SECTORS.maxBackM) {
      // Fall back in order: the step with own trench bays, else the middle one.
      let step: number = SECTORS.fallBackStepsM[Math.floor(SECTORS.fallBackStepsM.length / 2)];
      let most = 0;
      for (const d of SECTORS.fallBackStepsM) {
        const n = m - d >= -SECTORS.maxBackM ? baysAt(world, f.id, s, m - d) : 0;
        if (n > most) { most = n; step = d; }
      }
      m = Math.max(-SECTORS.maxBackM, m - step);
      s.fellAt = now;
      s.holdUntil = now + SECTORS.fallHoldS;
      countSector('fellBack');
    } else {
      const fwd = Math.min(f2 - SECTORS.followM, near - SECTORS.standOffM, SECTORS.maxFwdM);
      if (fwd >= m + SECTORS.fwdStepM && now >= s.holdUntil) { m = fwd; s.holdUntil = now + SECTORS.fwdEveryS; }
      else if (now >= s.holdUntil && near - SECTORS.standOffM < m && all > -Infinity && all < m - SECTORS.backSlackM) {
        // The enemy is at the line and nobody of ours is on it: the line is where we stand.
        m = Math.max(-SECTORS.maxBackM, Math.min(m, all));
      }
    }
    want.push(m);
  }
  // Neighbours bend back (never forward) so that no two adjacent sectors differ by more than bendM.
  const adj = (i: number): boolean => Math.floor(list[i].ord / 1e6) === Math.floor(list[i - 1].ord / 1e6) && dist(list[i - 1].b, list[i].a) <= 200;
  for (let i = 1; i < list.length; i++) if (adj(i) && list[i].lineId === null) want[i] = Math.min(want[i], want[i - 1] + SECTORS.bendM);
  for (let i = list.length - 1; i >= 1; i--) if (adj(i) && list[i - 1].lineId === null) want[i - 1] = Math.min(want[i - 1], want[i] + SECTORS.bendM);
  // … but a shoulder does not follow the centre back beyond its floor: the penetration is a pocket, not a collapse.
  list.forEach((s, i) => { if (DEFENCE_AB.on && s.shoulder > 0 && s.threat < 2) want[i] = Math.max(want[i], Math.min(s.shiftM, s.shoulderFloor)); });
  let moved = false;
  list.forEach((s, i) => {
    const m = Math.max(-SECTORS.maxBackM, want[i]);
    if (Math.abs(m - s.shiftM) < SECTORS.shiftStepM && !(m === 0 && s.shiftM !== 0 && s.lineId !== null)) return;
    if (m < s.shiftM) s.holdUntil = Math.max(s.holdUntil, now + SECTORS.fallHoldS);
    s.shiftM = m;
    restand(s);
    moved = true;
  });
  return moved;
}
