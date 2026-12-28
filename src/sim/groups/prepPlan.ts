import { hqFires, fireBoard, placeSeen } from '../fireMission';
import { bookRail, cancelRail, railCan } from '../railGuns';
import { RAIL_GUN } from '../railGunTable';
import { knownFoes } from '../knownFoes';
import { createDefenceBoard } from '../defenceTable';
import { FIRE, FIRE_AB, missionLive } from '../fireTable';
import { supplyBinds } from '../supplyBudget';
import type { Faction } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { groupById, groupsOf } from './battleGroups';
import type { BattleGroup, GroupTask } from './contracts';
import { corridorOf } from './forcePlan';

/**
 * THE COVERING FIRE OF AN ATTACK: what every arm lays down before it, and how much of it is needed. One for every attack
 * of the side: those the player ordered, the main effort, and what else a battery supports. It answers WHERE (circles on what is known to stand in the way), HOW MUCH (`need`: the
 * worth that is to be taken there) and SINCE WHEN; each arm reads it and answers for itself what it can do there:
 *
 *   the recon aircraft  flies over the circles nobody of ours looks at           airPlan.ts
 *   the howitzers       every battery of the attack on a circle of its own       groupFires.ts
 *   the rocket batteries  their salvo into a circle before any other place       salvoPlan.ts
 *   the attack aircraft   their targets in the circles first                     airPlan.ts
 *   the railway guns      come up while the circles are looked at, and shell the dearest one they reach (`bookRails`, railGuns.ts)
 *
 *   LOOK    from the moment the attack is ordered: the circles are laid and looked at while it walks to its start line
 *   OPEN    when it stands there (`from`): the arms fire, the attack goes as soon as the first round is away (groupFires.preparationOf), and what
 *           still stands before it is fired on for as long as it goes on
 *
 * Nobody waits for an arm that is not there: who is late fires later, or not at all. A new attack, or the ground behind the one it has taken, is a new
 * one (`id`). Its state is `Faction.prep`, written here alone. What the player calls off stays off for that attack (`calledOff`).
 */
export interface FireCircle { readonly at: V2; readonly r: number; /** Worth of what is known to stand in it. */ readonly there: number; /** ... and how much of that is to be taken. */ readonly need: number }
export interface FirePrep {
  readonly id: number;
  /** The attack it is for. */
  readonly of: string;
  /** The groups that attack. */
  groups: number[];
  /** The dearest first. */
  circles: FireCircle[];
  /** Open since (s); undefined: they are being looked at. */
  from?: number;
  /** The first round is away, or no gun could fire one: the attack waits for its guns no more. */
  begun?: boolean;
  /** Where the railway guns are booked; when a place for them is looked for again (s). */
  rail?: V2;
  railAt?: number;
  /** Called off by the player: places, batteries, the railway guns. */
  readonly off: V2[];
  readonly quiet: number[];
  railOff?: boolean;
}

export const PREP = {
  /** What is known is summed in squares of cellM; a circle is laid on the square with the most, what lies in it is counted, and so on, `most` times. */
  cellM: 60,
  circleM: 70,
  most: 6,
  /** A circle with less than this share of the dearest one is not worth it. */
  leastShare: 0.2,
  /** This share of what stands there is to be taken before our own meet it. */
  share: 0.6,
  /** What a howitzer round takes where they stand thick, about (worth). */
  roundWorth: 20,
  /** The railway guns are booked for so long ahead (s), and again every second: time enough to come up. */
  railS: 300,
};

interface Attack { readonly of: string; readonly groups: BattleGroup[]; readonly way: readonly V2[]; readonly stands: boolean }

const ATTACKS: ReadonlySet<GroupTask['kind']> = new Set(['attack', 'exploit', 'breakout']);
const over = (g: BattleGroup): boolean => g.state === 'done' || g.state === 'spent' || g.state === 'cut';
/** It stands at its start line, or has gone in. */
export const upFor = (g: BattleGroup): boolean => g.task?.go === true || g.state === 'ready' || g.state === 'engaged' || g.state === 'blocked';

const attacks = (g: BattleGroup | undefined): g is BattleGroup => !!g?.task && g.kind !== 'artillery' && ATTACKS.has(g.task.kind) && !over(g);
function ofGroup(g: BattleGroup): Attack {
  const t = g.task!;
  const to = { x: (t.area.a.x + t.area.b.x) / 2, z: (t.area.a.z + t.area.b.z) / 2 };
  return { of: `task:${t.id}`, groups: [g], way: t.axis && t.axis.length > 1 ? t.axis : [g.centre, to], stands: upFor(g) };
}

/**
 * The attacks that are covered, in the order in which the arms of the side serve them: those the player ordered, the main effort (each arm of a pincer for itself), then
 * what else a battery supports (a counter-attack, a sally). None shuts out another: a battery fires for the attack it supports first.
 */
function attacksNow(world: World, f: Faction): Attack[] {
  const out: Attack[] = [];
  const has = new Set<number>();
  const add = (a: Attack): void => {
    const same = out.find((x) => x.of === a.of);
    if (same) same.groups.push(...a.groups.filter((g) => !has.has(g.id)));
    else out.push(a);
    for (const g of a.groups) has.add(g.id);
  };
  for (const g of groupsOf(world, f.id).filter((x) => x.task?.byPlayer && attacks(x)).sort((p, q) => q.task!.level - p.task!.level || p.id - q.id)) add(ofGroup(g));
  const op = f.forcePlan?.op;
  if (op?.phase === 'assault' && op.first) {
    const o = op.option;
    op.first.forEach((ids, k) => {
      const groups = ids.map((id) => groupById(world, id)).filter(attacks);
      if (groups.length === 0) return;
      const second = k === 1 && !!o.axis2;
      const axis = second ? o.axis2! : o.axis;
      const entry = second ? o.entry2 ?? axis[0] : o.entry;
      const ground = second ? undefined : o.ground;
      const end = axis[axis.length - 1];
      add({ of: `op:${o.id}:${op.since}:${op.through ? 1 : 0}:${k}`, groups, way: op.through ? [ground ?? entry, end] : [entry, ground ?? end], stands: !!op.judgedReady || groups.some(upFor) });
    });
  }
  for (const t of fireBoard(f).batteries) { const g = t.supports === undefined ? undefined : groupById(world, t.supports); if (attacks(g) && !has.has(g.id)) add(ofGroup(g)); }
  return out;
}

const segM = (p: V2, a: V2, b: V2): number => {
  const l2 = (b.x - a.x) ** 2 + (b.z - a.z) ** 2;
  const k = l2 < 1 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / l2));
  return Math.sqrt((p.x - a.x - (b.x - a.x) * k) ** 2 + (p.z - a.z - (b.z - a.z) * k) ** 2);
};

/** The circles on what is known to stand in the way, the dearest first. */
function lay(world: World, f: Faction, way: readonly V2[], off: readonly V2[]): FireCircle[] {
  const d = (f.command.defence ??= createDefenceBoard());
  // (as the look of this second has read it: `knownAt`)
  const known = d.known && world.time - (d.knownAt ?? -Infinity) < 1 ? d.known : knownFoes(world, f, d);
  const wide = corridorOf(way[0], way[way.length - 1]);
  const foes: { x: number; z: number; v: number }[] = [];
  const cells = new Map<number, number>();
  for (const id in known) {
    const k = known[id];
    if (k.flees || k.v <= 0) continue;
    let m = Infinity;
    for (let i = 1; i < way.length; i++) m = Math.min(m, segM(k, way[i - 1], way[i]));
    if (m > wide) continue;
    foes.push(k);
    const key = Math.floor(k.x / PREP.cellM) * 4096 + Math.floor(k.z / PREP.cellM);
    cells.set(key, (cells.get(key) ?? 0) + k.v);
  }
  const out: FireCircle[] = [];
  const by = [...cells].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const left = new Set(foes);
  for (const [key] of by) {
    if (out.length === PREP.most) break;
    const c = { x: (Math.floor(key / 4096) + 0.5) * PREP.cellM, z: ((key % 4096) + 0.5) * PREP.cellM };
    let v = 0;
    let x = 0;
    let z = 0;
    for (const k of left) if (dist(k, c) <= PREP.circleM) { v += k.v; x += k.x * k.v; z += k.z * k.v; }
    if (v <= 0 || (out.length > 0 && v < out[0].there * PREP.leastShare)) continue;
    const at = { x: x / v, z: z / v };
    if (off.some((o) => dist(o, at) <= PREP.circleM)) { for (const k of left) if (dist(k, c) <= PREP.circleM) left.delete(k); continue; }
    for (const k of left) if (dist(k, c) <= PREP.circleM || dist(k, at) <= PREP.circleM) left.delete(k);
    out.push({ at, r: PREP.circleM, there: v, need: v * PREP.share });
  }
  return out.sort((a, b) => b.there - a.there || a.at.x - b.at.x || a.at.z - b.at.z);
}

/** Batteries it takes to take what is wanted of `enemy` (worth) while the attack goes in: one mission each. */
export const batteriesFor = (enemy: number, guns: number): number => Math.ceil((enemy * PREP.share) / Math.max(1, guns * FIRE.kinds.preparation.rounds * PREP.roundWorth));

/** Once a second, before the arms are asked (command6.ts). */
export function thinkPrep(world: World, f: Faction): void {
  const on = FIRE_AB.on && FIRE_AB.preparation;
  const now = on ? attacksNow(world, f) : [];
  const was = f.prep ?? [];
  for (const p of was) if (!now.some((a) => a.of === p.of)) cancelRail(f, p.id);
  if (now.length === 0) { f.prep = undefined; return; }
  // (while the player fires himself, or shells are short, nothing is laid; what he called off is remembered)
  const may = hqFires(world, fireBoard(f)) && !supplyBinds(f);
  f.prep = now.map((a) => was.find((p) => p.of === a.of) ?? { id: fireBoard(f).seq++, of: a.of, groups: [], circles: [], off: [], quiet: [] });
  let booked = false;
  f.prep.forEach((p, k) => {
    const a = now[k];
    p.groups = a.groups.map((g) => g.id);
    if (!may) { p.circles = []; p.from = undefined; }
    else {
      if (p.from !== undefined && !p.begun) {
        // (one that ended without a round counts too: nobody waits for a second try)
        const ms = fireBoard(f).missions.filter((m) => m.kind === 'preparation' && m.ref === p.id);
        if (ms.length === 0 || ms.some((m) => m.fired > 0 || !missionLive(m))) p.begun = true;
      }
      p.circles = lay(world, f, a.way, p.off);
      if (p.from === undefined && a.stands) p.from = world.time;
    }
    // (one booking for the side: the guns serve the first attack one of them reaches)
    if (booked) { p.rail = undefined; cancelRail(f, p.id); } else booked = bookRails(world, f, p);
  });
}

/**
 * THE RAILWAY GUNS stand ready for the dearest circle one of them reaches, and shell it from the opening on while one of ours looks at it. The circles are laid anew every
 * second: the booking stays where it is as long as one of them lies there. True: they are booked.
 */
export function bookRails(world: World, f: Faction, p: FirePrep): boolean {
  const open = p.from !== undefined;
  const seen = (c: V2): boolean => !open || placeSeen(world, f.id, c);
  if (p.rail && !(p.circles.some((c) => dist(c.at, p.rail!) <= c.r) && seen(p.rail))) p.rail = undefined;
  if (!p.rail && !p.railOff && p.circles.length > 0 && world.time >= (p.railAt ?? 0)) {
    const at = p.circles.filter((c) => seen(c.at));
    p.rail = at.find((c) => railCan(world, f, c.at).some((g) => g.inS < PREP.railS))?.at;
    // (a way to every circle for every gun is much to look for: not again at once where there was none)
    if (!p.rail && at.length > 0) p.railAt = world.time + RAIL_GUN.lookS;
  }
  if (!p.rail) { cancelRail(f, p.id); return false; }
  bookRail(world, f, { id: p.id, at: p.rail, spread: PREP.circleM, from: open ? p.from : undefined, until: world.time + PREP.railS });
  return true;
}

/** THE PLAYER HAS CALLED OFF fire of the covering fire: a mission of a battery, or the booking of the railway guns. For this attack it does not come again: that battery fires no more for it, and nobody on that place. */
export function calledOff(f: Faction, id: number): void {
  const rail = f.prep?.find((p) => p.id === id);
  if (rail) { rail.railOff = true; rail.rail = undefined; return; }
  const m = f.command.fire?.missions.find((x) => x.id === id && x.kind === 'preparation');
  const p = m && f.prep?.find((x) => x.id === m.ref);
  if (!m || !p) return;
  if (m.battery !== undefined) p.quiet.push(m.battery);
  if (m.spots && m.spots.length > 0) p.off.push({ ...m.spots[0] });
  p.circles = p.circles.filter((c) => !p.off.some((o) => dist(o, c.at) <= PREP.circleM));
}

/** All circles of the attacks, those looked at still included: in the order in which they are served. */
export const allCircles = (f: Faction): readonly FireCircle[] => (f.prep ?? []).flatMap((p) => p.circles);
/** The circles that are fired on now, in the same order. */
export const openCircles = (f: Faction): readonly FireCircle[] => (f.prep ?? []).flatMap((p) => (p.from !== undefined ? p.circles : []));
