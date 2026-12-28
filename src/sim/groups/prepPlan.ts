import { hqFires, fireBoard, placeSeen } from '../fireMission';
import { bookRail, cancelRail, railCan } from '../railGuns';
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
 * THE COVERING FIRE OF AN ATTACK: what every arm lays down before it, and how much of it is needed. One for a side: before the attack the player
 * ordered, else before the main effort of the plan. It answers WHERE (circles on what is known to stand in the way), HOW MUCH (`need`: the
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
 * one (`id`). Its state is `Faction.prep`, written here alone.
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
  /** Where the railway guns are booked. */
  rail?: V2;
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

/** Whom the arms fire for: the attack the player ordered, else the main effort, else the attack a battery supports (a counter-attack, a sally). */
function attackNow(world: World, f: Faction): Attack | null {
  const his = groupsOf(world, f.id).filter((g) => g.task?.byPlayer && attacks(g)).sort((p, q) => q.task!.level - p.task!.level || p.id - q.id)[0];
  if (his) return ofGroup(his);
  const op = f.forcePlan?.op;
  const groups = op?.phase === 'assault' && op.first ? op.first.flat().map((id) => groupById(world, id)).filter(attacks) : [];
  if (op && groups.length > 0) {
    const o = op.option;
    const end = o.axis[o.axis.length - 1];
    const ways = op.through ? [o.ground ?? o.entry, end] : [o.entry, o.ground ?? end];
    return { of: `op:${o.id}:${op.since}:${op.through ? 1 : 0}`, groups, way: ways, stands: !!op.judgedReady || groups.some(upFor) };
  }
  for (const t of fireBoard(f).batteries) { const g = t.supports === undefined ? undefined : groupById(world, t.supports); if (attacks(g)) return ofGroup(g); }
  return null;
}

const segM = (p: V2, a: V2, b: V2): number => {
  const l2 = (b.x - a.x) ** 2 + (b.z - a.z) ** 2;
  const k = l2 < 1 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / l2));
  return Math.sqrt((p.x - a.x - (b.x - a.x) * k) ** 2 + (p.z - a.z - (b.z - a.z) * k) ** 2);
};

/** The circles on what is known to stand in the way, the dearest first. */
function lay(world: World, f: Faction, way: readonly V2[]): FireCircle[] {
  const known = knownFoes(world, f, (f.command.defence ??= createDefenceBoard()));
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
    for (const k of left) if (dist(k, c) <= PREP.circleM || dist(k, at) <= PREP.circleM) left.delete(k);
    out.push({ at, r: PREP.circleM, there: v, need: v * PREP.share });
  }
  return out.sort((a, b) => b.there - a.there || a.at.x - b.at.x || a.at.z - b.at.z);
}

/** Batteries it takes to take what is wanted of `enemy` (worth) while the attack goes in: one mission each. */
export const batteriesFor = (enemy: number, guns: number): number => Math.ceil((enemy * PREP.share) / Math.max(1, guns * FIRE.kinds.preparation.rounds * PREP.roundWorth));

/** Once a second, before the arms are asked (command6.ts). */
export function thinkPrep(world: World, f: Faction): void {
  const a = FIRE_AB.on && FIRE_AB.preparation && hqFires(world, fireBoard(f)) && !supplyBinds(f) ? attackNow(world, f) : null;
  if (f.prep && f.prep.of !== a?.of) { cancelRail(f, f.prep.id); f.prep = undefined; }
  if (!a) return;
  let p = f.prep;
  if (!p) p = f.prep = { id: fireBoard(f).seq++, of: a.of, groups: [], circles: [] };
  else if (p.from !== undefined && !p.begun) {
    const ms = fireBoard(f).missions.filter((m) => m.kind === 'preparation' && m.ref === p!.id);
    if (!ms.some(missionLive) || ms.some((m) => m.fired > 0)) p.begun = true;
  }
  p.groups = a.groups.map((g) => g.id);
  p.circles = lay(world, f, a.way);
  if (p.from === undefined && a.stands) p.from = world.time;
  bookRails(world, f, p);
}

/**
 * THE RAILWAY GUNS stand ready for the dearest circle one of them reaches, and shell it from the opening on while one of ours looks at it. The circles are laid anew every
 * second: the booking stays where it is as long as one of them lies there.
 */
export function bookRails(world: World, f: Faction, p: FirePrep): void {
  if (p.rail && !p.circles.some((c) => dist(c.at, p.rail!) <= c.r)) p.rail = undefined;
  if (!p.rail) p.rail = p.circles.find((c) => (p.from === undefined || placeSeen(world, f.id, c.at)) && railCan(world, f, c.at).some((g) => g.inS < PREP.railS))?.at;
  const open = p.from !== undefined;
  if (!p.rail || (open && !placeSeen(world, f.id, p.rail))) { p.rail = undefined; cancelRail(f, p.id); return; }
  bookRail(world, f, { id: p.id, at: p.rail, spread: PREP.circleM, from: open ? p.from : undefined, until: world.time + PREP.railS });
}

/** The circles that are fired on now, the dearest first. */
export const openCircles = (f: Faction): readonly FireCircle[] => (f.prep?.from !== undefined ? f.prep.circles : []);
