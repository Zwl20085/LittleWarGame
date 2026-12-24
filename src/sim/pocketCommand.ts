import { cancelAxisTask, extendAxis, openAxisTask, reinforceAxis, standRing } from './drawnAxis';
import { countSector, SECTOR_AB } from './sectorTable';
import { pocketsOf, type Pocket } from './supplyField';
import { taskOver, type Task } from './tasks';
import type { Faction, Unit } from './types';
import { isCommander } from './formulas';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * A CUT-OFF BODY ACTS AS ONE (docs/V6_DESIGN.md 3.5, operations group 3). The supply layer says who is cut off
 * (supplyField.pocketsOf: a pocket is ground of ours with no way home over ground that is not denied; it names the
 * units inside, the thinnest place of the wall `gapAt` and the nearest ground linked to home beyond it
 * `reliefFrom`). This module is the only reader of that for COMMAND:
 *
 *   ring       a sealed pocket (or one that has been leaky for `leakyAfterS`) of at least `minUnits` armed units becomes one party (drawnAxis: owner `counter`, so
 *              it outranks the sectors, reserves and axes its units were of: their missions are told through the one
 *              door). It stands in ALL-ROUND DEFENCE round its centre of mass, every unit facing outward
 *              (drawnAxis.standRing). Units that come into the pocket later join it.
 *   break out  when nobody is coming (`waitS` with no own axis or counter-stroke aimed within `reliefNearM` of it;
 *              `waitMaxS` in any case; `starveS` once the pocket has no stock) and the pocket knows where home is,
 *              the whole party goes, as one assault at speed, through the thinnest place to the linked ground
 *              (drawnAxis.extendAxis via `gapAt` to `reliefFrom`). There it is done and its units are their fronts' again.
 *   relieved   the pocket is gone (the wall was opened from outside, or the body walked out): the party ends.
 *   stuck      a break-out that makes no ground for `stuckS` goes back to the ring and tries again after `waitS`.
 *
 * It decides nothing about supply (isolation, starving, surrender are the supply layer's) and reads no private
 * field of it. The relieving stroke itself is the defender's ladder (defence.ts counter-strokes, counterNeck).
 */
export const POCKET_CMD = {
  everyS: 4,
  minUnits: 3,
  /** A pocket that is not sealed (its ways out lead through fire) is treated as one after this long (s). */
  leakyAfterS: 15,
  /** A sealed one counts after this (s): the supply layer's own hold (SUPPLY_STATE.holdS) — a trace that flickers shut for a second makes no pocket party. */
  sealedAfterS: 10,
  /** The HQ's relief operation (sectorAxis.reliefs) counts as arrived when its party's front is within this of the pocket's way out (m): the pocket breaks out to meet it. */
  reliefJoinM: 220,
  /** The ring: this much frontage a unit, between these radii (m). */
  spacingM: 30,
  minR: 45,
  maxR: 220,
  /** Break out after waitS without relief on its way, after waitMaxS anyway, after starveS with no stock inside. */
  waitS: 60,
  waitMaxS: 200,
  starveS: 25,
  /** Relief on its way: a live own axis / counter-stroke whose objective or head is within this of the pocket's centre or gap (m). */
  reliefNearM: 450,
  /** A break-out without progress this long goes back to the ring. */
  stuckS: 90,
} as const;

const thoughtAt = new WeakMap<Faction, number>();

const fit = (f: Faction, u: Unit | null): u is Unit =>
  !!u && u.owner === f.id && u.hp > 0 && !u.fixed && !u.routing && !u.rail && !u.manual && u.def.id !== 'supply_truck' && !isCommander(u.def) && u.primary !== null &&
  // (the player's arrow is the player's: its units are not taken for the ring)
  u.intent?.owner !== 'arrow';

/** The radius of a ring of `n` units. */
export const ringR = (n: number): number => Math.max(POCKET_CMD.minR, Math.min(POCKET_CMD.maxR, (n * POCKET_CMD.spacingM) / (2 * Math.PI)));

/** Is one of ours coming for the pocket (not the pocket's own party)? */
export function reliefComing(f: Faction, p: Pick<Pocket, 'centre' | 'gapAt'>, self: number): boolean {
  const near = (q: V2 | null | undefined): boolean => !!q && (dist(q, p.centre) <= POCKET_CMD.reliefNearM || (!!p.gapAt && dist(q, p.gapAt) <= POCKET_CMD.reliefNearM));
  return f.command.tasks.list.some((t) => t.kind === 'axis' && t.id !== self && t.pocketId === undefined && !taskOver(t) && (near(t.pos) || near(t.party?.front)));
}

/** Should the ring break out now? (pure: the rule of the header) */
export function breakoutDue(now: number, t: Pick<Task, 'ringSince'>, p: Pick<Pocket, 'reliefFrom' | 'stockSp'>, relief: boolean, joined = false): boolean {
  if (!p.reliefFrom) return false;
  // (the relief operation has reached the wall from outside: the pocket strikes from inside now — both at once)
  if (joined) return true;
  const waited = now - (t.ringSince ?? now);
  if (waited >= POCKET_CMD.waitMaxS) return true;
  if (p.stockSp <= 0 && waited >= POCKET_CMD.starveS && !relief) return true;
  return waited >= POCKET_CMD.waitS && !relief;
}

export function thinkPockets(world: World, f: Faction, given?: readonly Pocket[]): void {
  const now = world.time;
  const board = f.command.tasks;
  const mine = (): Task[] => board.list.filter((t) => t.kind === 'axis' && t.pocketId !== undefined && !taskOver(t));
  // (the supply field is asked once per everyS, not at every call)
  if (now - (thoughtAt.get(f) ?? -1e9) < POCKET_CMD.everyS) return;
  thoughtAt.set(f, now);
  const pockets = given ?? (SECTOR_AB.on && SECTOR_AB.pockets ? pocketsOf(world, f.id) : []);
  if (pockets.length === 0 && mine().length === 0) return;
  const seen = new Set<number>();
  for (const p of pockets) {
    // (sealed, or leaky for leakyAfterS: its ways out all lead through fire and have done for a while)
    if (p.subject !== f.id || now - p.since < (p.sealed ? POCKET_CMD.sealedAfterS : POCKET_CMD.leakyAfterS)) continue;
    const units = p.units.map((id) => world.unitAlive(id)).filter((u): u is Unit => fit(f, u));
    let t = mine().find((x) => x.pocketId === p.id);
    if (!t) {
      if (units.length < POCKET_CMD.minUnits) continue;
      // (an axis needs a line: from the centre toward the way out, or toward home)
      const to = p.gapAt ?? p.reliefFrom ?? world.hqPos(f.id);
      const d = Math.max(1, dist(p.centre, to));
      const head = { x: p.centre.x + ((to.x - p.centre.x) / d) * 90, z: p.centre.z + ((to.z - p.centre.z) / d) * 90 };
      const r = openAxisTask(world, f, { points: [p.centre, head], unitIds: units.map((u) => u.id), manual: false, mission: 'counter' });
      if (!r.ok) { countSector(`pocketRefused:${r.reason}`); continue; }
      t = r.task;
      t.pocketId = p.id;
      t.ringSince = now;
      standRing(world, f, t.id, { centre: p.centre, r: ringR(r.task.assigned) });
      countSector('pocketRing');
      world.note(f.id, 'log.pocketRing', { n: r.task.assigned }, 'warn');
    } else {
      const have = new Set(t.force ?? []);
      const more = units.filter((u) => !have.has(u.id));
      if (more.length > 0) reinforceAxis(world, f, t.id, more.map((u) => u.id));
    }
    seen.add(t.id);
    if (t.ring) {
      // The ring follows its body (the pocket shrinks and shifts).
      t.ring = { centre: { ...p.centre }, r: ringR(t.assigned) };
      const joined = board.list.some((x) => x.reliefOf === p.id && !taskOver(x) && x.state !== 'forming' && !!x.party && !!p.gapAt && dist(x.party.front, p.gapAt) <= POCKET_CMD.reliefJoinM);
      if (breakoutDue(now, t, p, reliefComing(f, p, t.id), joined) && p.reliefFrom) {
        standRing(world, f, t.id, null);
        if (extendAxis(world, f, t.id, p.reliefFrom, { press: true, tempo: 'fast', via: p.gapAt })) {
          t.breakout = true;
          countSector('pocketBreakout');
          world.note(f.id, 'log.pocketBreakout', { n: t.assigned }, 'warn');
        } else {
          standRing(world, f, t.id, { centre: p.centre, r: ringR(t.assigned) });
          t.ringSince = now;
          countSector('pocketBreakoutRefused');
        }
      }
    } else if (t.breakout && (t.state === 'blocked' || now - t.progressAt >= POCKET_CMD.stuckS)) {
      t.breakout = false;
      t.ringSince = now;
      standRing(world, f, t.id, { centre: p.centre, r: ringR(t.assigned) });
      countSector('pocketBreakoutStuck');
    }
  }
  // A party whose pocket is gone: a ring is relieved and ends; a break-out goes on to its objective (it ends there, or when it is stuck).
  for (const t of mine()) {
    if (seen.has(t.id)) continue;
    if (t.ring || t.state === 'blocked' || now - t.progressAt >= POCKET_CMD.stuckS) {
      cancelAxisTask(world, f, t.id);
      countSector(t.ring ? 'pocketRelieved' : 'pocketBreakoutEnded');
    }
  }
}
