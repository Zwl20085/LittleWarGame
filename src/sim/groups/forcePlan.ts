import { dist, type V2 } from '../vec';
import type { Area, BattleGroup, GroupTask, GroupTaskKind, Level } from './contracts';

/**
 * 6.0 THE FORCE PLAN OF THE HQ (docs/ARCHITECTURE_6.md 3.2, 5). ONE computation per side: every battle group gets its
 * task from one table. Nothing here takes single units, nothing ranks holding, reserve and attack against each other
 * by a number, and nothing waits for a time to pass.
 *
 *   in    the groups (battleGroups.ts), the STRETCHES of the line with what each needs and what the enemy can bring
 *         to it, the OPTIONS for an operation (an entry, a way, an objective; for an envelopment two of them and the
 *         ring), the side's superiority, and what the last plan decided (PlanMemory)
 *   out   group -> GroupTask, complete: every group of the side has exactly one task
 *
 * HOW IT DECIDES
 *  1. A group under a task of the player keeps it. It is not force the plan can use.
 *  2. A spent group refits where it is, a cut one breaks out: both by the group's own state, which is an event.
 *  3. THE OPERATION. One under way goes on until a reason in ITSELF ends it: its objective reached, every group of
 *     an arm blocked, spent or cut, or its option no longer offered. A threat elsewhere does not end it (drill: 5.5
 *     of 6.5 axis tasks were recalled by the home alarm and the defence ladder while forming). Else the best option
 *     the force can carry is begun: the main effort is `ratio` x what the defender can bring to the entry in time
 *     (drill: 2 : 1 breaks a commanded defender with a reserve, 1 : 1 does not, not even under the player's arrow),
 *     a second echelon of `echelonShare` of that behind it, and the quiet stretches are thinned to `thinShare`.
 *     A second arm (envelopment) only when BOTH arms have their local superiority, and only from `envelopBold`.
 *  4. THE NEEDS, in the order in which force is found for them: the threatened stretches, the main effort, the other
 *     stretches, the second echelon, the reserve (a share of the whole, by calculation). What is left over goes to
 *     the second echelon, else to the reserve.
 *  5. THE GROUPS. A group keeps its task while the need is there and not over-filled by a whole group. The others
 *     go to the needs by cost: the way there, and a price for leaving a fight or an operation under way. That price
 *     is why the table is steady; there is no tenure and no cool-down. A threatened stretch and a main effort that
 *     are short take first from the reserve, then from the second echelon, then from the quiet stretches; never
 *     from a first echelon.
 *  6. With fewer groups than stretches the neighbours widen: an uncovered stretch is added to the area of the
 *     nearest covered one, as a screen. No stretch is left without an owner.
 *     An option whose first echelon was blocked is not begun again while the defender can bring as much to it.
 *  7. WHEN AN ASSAULT GOES. Without guns behind it `go` is undefined and the group starts as soon as it stands ready
 *     (drill: 75 s from order to start for a force already formed). With guns it waits for the preparation to have
 *     fallen, `startAt` at the latest. The second echelon goes when a group of the first is through.
 *
 * An ENVELOPMENT is the same table: two main efforts; when a group of each arm is `done` the operation is sealed,
 * the ring is held by `block` tasks and a `reduce` attack goes into the pocket, while the adapter offers the option.
 *
 * Pure: no World, no Front. The adapter (forcePlanInput.ts) builds the input from sectors, threats and objectives.
 */
export const FORCE = {
  /** The main effort against what the defender can bring to its entry in time; not begun below `minRatio`. */
  ratio: 2.0,
  minRatio: 1.6,
  /** The second echelon, of the first. */
  echelonShare: 0.5,
  /** A quiet stretch keeps this share of its need while an operation runs. */
  thinShare: 0.6,
  /** A threatened stretch (level 2 or more) needs this much more. */
  threatMul: 1.5,
  /** The reserve: this share of the plannable force (none below 4 groups). */
  reserveShare: 0.12,
  /** An envelopment only from this superiority (hqOps.BOLD scale 0 … 1). */
  envelopBold: 0.6,
  /** An option that failed is begun again only when the defender can bring at most this share of what he could then. */
  againShare: 0.75,
  /** The price of taking a group out of a fight, and out of an operation under way (m of way). */
  engagedCostM: 800,
  opCostM: 1200,
  /** A need is short / over-filled only beyond this share of a mean group. */
  slack: 0.5,
  /** An area is the same area while its ends moved less than this (m): the task's revision does not count up. */
  sameAreaM: 60,
  /** Armour on a hold costs this much more, on an attack this much less (m of way). */
  armourHoldM: 600,
  armourAttackM: 400,
  /** Replacements (BattleGroup.refill): the first echelon, what follows it or faces a threat, a guard. The others 1. */
  refillMain: 3,
  refillHot: 2,
  refillGuard: 0.5,
  /** An assault with guns behind it waits for the preparation at most this long after it was begun (contracts: `startAt`, so that guns without shells do not hold it for ever). */
  prepMaxS: 90,
};

/** A stretch of the line: what it needs to be held, and what the enemy can bring against it in time (worth, strength.unitValue). */
export interface Stretch { id: number; area: Area; facing: number; need: number; enemy: number; threat: Level }

/** An operation worth starting. `envelop`: two entries and the ring to hold once it is sealed. */
export interface OpOption {
  id: number;
  kind: 'single' | 'envelop';
  /** Entry stretch, the way from the start line to the objective, what the defender can bring to the entry. */
  stretch: number;
  axis: V2[];
  enemy: number;
  stretch2?: number;
  axis2?: V2[];
  enemy2?: number;
  ring?: Area[];
  /** The higher the better. */
  worth: number;
}

export interface PlanMemory {
  seq: number;
  /** Task key -> its number, revision, area and what it was: a task that stays the same keeps its number. */
  tasks: Record<string, { id: number; revision: number; a: V2; b: V2; sig: string }>;
  /** Group -> the key of the task it was given. */
  given: Record<number, string>;
  /** Assaults that have gone. */
  went: Record<string, boolean>;
  op: { option: OpOption; phase: 'assault' | 'sealed'; since: number } | null;
  /** An option whose first echelon could not: what the defender could bring to it then. Not begun again against as much. */
  failed: Record<number, number>;
  /** The stretch the reserve stands behind. */
  resStretch: number | null;
}
export const newPlanMemory = (): PlanMemory => ({ seq: 1, tasks: {}, given: {}, went: {}, op: null, failed: {}, resStretch: null });

export interface PlanInput {
  owner: number;
  now: number;
  groups: readonly BattleGroup[];
  stretches: readonly Stretch[];
  options: readonly OpOption[];
  /** Superiority, 0 … 1 (hqOps.BOLD). */
  bold: number;
  /** A group's worth (strength.unitValue of its members). */
  worth: (g: BattleGroup) => number;
  /** Where guns stand to fire for a task (groupFires.firingArea with the group's range). Without it: where they are. */
  firingArea?: (supported: GroupTask, guns: BattleGroup) => Area;
  /** The preparation fired for a group's assault (groupFires.preparationOf). */
  preparation?: (groupId: number) => string;
}

export interface ForcePlan {
  tasks: Map<number, GroupTask>;
  /** The operation: the ratio at the entry of each arm, the groups of each first echelon and of the second. */
  main: { option: OpOption; phase: 'assault' | 'sealed'; ratio: number[]; first: number[][]; second: number[] } | null;
  reserve: number[];
  /** Group -> its share of the replacements (BattleGroup.refill): the main effort first, then what faces a threat. */
  refill: Map<number, number>;
  /** Why no operation: 'none offered', 'no force', or ''. */
  idle: string;
}

interface Need {
  key: string;
  kind: GroupTaskKind;
  area: Area;
  facing: number;
  axis?: V2[];
  want: number;
  /** An assault goes when this much stands ready. */
  least?: number;
  level: Level;
  opId?: number;
  echelon?: number;
  go?: boolean;
  startAt?: number;
  supports?: number;
  got: number;
  groups: BattleGroup[];
  /** Takes whatever is left over. */
  open?: boolean;
  /** What others may take from it, and in which order (1 first). */
  donor?: number;
}

const mid = (a: Area): V2 => ({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 });
const ids = (n: Need): number[] => n.groups.map((g) => g.id).sort((a, b) => a - b);
const out = (g: BattleGroup): boolean => g.state === 'spent' || g.state === 'cut';

/** The complete table. `m` is read and written: it is the plan's memory between two computations. */
export function planForce(inp: PlanInput, m: PlanMemory): ForcePlan {
  const tasks = new Map<number, GroupTask>();
  const groups = [...inp.groups].filter((g) => g.owner === inp.owner && g.members.length > 0).sort((p, q) => p.id - q.id);
  const worth = new Map(groups.map((g) => [g.id, Math.max(1, inp.worth(g))]));
  const w = (g: BattleGroup): number => worth.get(g.id)!;
  const keyed: [BattleGroup, string, Need][] = [];

  // (a group that took over others: their tasks are free)
  for (const g of groups) for (const id of g.merged ?? []) delete m.given[id];

  // 1. the player's tasks stand; guards stay with their place
  const free: BattleGroup[] = [];
  for (const g of groups) {
    if (g.task?.byPlayer) { tasks.set(g.id, g.task); continue; }
    if (g.kind === 'guard') { keyed.push([g, `garrison:${g.id}`, { key: '', kind: 'garrison', area: { a: { ...g.centre }, b: { ...g.centre }, depthM: 150 }, facing: g.task?.facing ?? 0, want: 0, level: 1, got: 0, groups: [] }]); continue; }
    free.push(g);
  }
  const fighting = free.filter((g) => g.kind !== 'artillery');
  const fit = fighting.filter((g) => !out(g));
  const total = fit.reduce((n, g) => n + w(g), 0);
  const meanGroup = fit.length > 0 ? total / fit.length : 1;
  const slack = meanGroup * FORCE.slack;
  const stretches = [...inp.stretches].sort((p, q) => p.id - q.id);
  const byStretch = new Map(stretches.map((s) => [s.id, s]));
  const entriesOf = (o: OpOption): number[] => (o.kind === 'envelop' && o.stretch2 !== undefined ? [o.stretch, o.stretch2] : [o.stretch]);
  const enemyOf = (o: OpOption, k: number): number => Math.max(1, k === 0 ? o.enemy : o.enemy2 ?? o.enemy);

  const allEnemy = (o: OpOption): number => entriesOf(o).reduce((n, _, k) => n + enemyOf(o, k), 0);

  // 3. the operation under way: only a reason in itself ends it
  let idle = '';
  if (m.op) {
    const cur = m.op;
    const offered = inp.options.find((o) => o.id === cur.option.id);
    const arms = entriesOf(cur.option).map((_, k) => groups.filter((g) => m.given[g.id] === `attack:${cur.option.id}:${k}`));
    const dead = arms.some((a) => a.length === 0 || a.every((g) => g.state === 'blocked' || out(g)));
    const done = arms.every((a) => a.some((g) => g.state === 'done'));
    if (cur.phase === 'assault' && dead) { m.failed[cur.option.id] = allEnemy(offered ?? cur.option); m.op = null; }
    else if (!offered || !entriesOf(offered).every((id) => byStretch.has(id))) m.op = null;
    else if (cur.phase === 'sealed') cur.option = offered;
    else if (done) { if (offered.kind === 'envelop' && offered.ring?.length) { cur.phase = 'sealed'; cur.since = inp.now; cur.option = offered; } else m.op = null; }
    else cur.option = offered;
  }
  const holdNeed = (s: Stretch, thin: boolean): number => s.need * (s.threat >= 2 ? FORCE.threatMul : thin ? FORCE.thinShare : 1);
  const reserveWant = fit.length >= 4 ? total * FORCE.reserveShare : 0;
  if (!m.op) {
    // what the force can carry: everything but the thinned line and the reserve
    const can = (o: OpOption): number => total - reserveWant - stretches.reduce((n, s) => n + (entriesOf(o).includes(s.id) ? 0 : holdNeed(s, true)), 0);
    const least = (o: OpOption): number => entriesOf(o).reduce((n, _, k) => n + enemyOf(o, k) * FORCE.minRatio, 0);
    const sound = (o: OpOption): boolean => byStretch.has(o.stretch) && o.axis.length >= 2 && (o.kind === 'single' || (inp.bold >= FORCE.envelopBold && o.stretch2 !== undefined && o.stretch2 !== o.stretch && byStretch.has(o.stretch2) && (o.axis2?.length ?? 0) >= 2));
    // (where the first echelon could not, not again against as much: an event, not a time)
    const fresh = (o: OpOption): boolean => m.failed[o.id] === undefined || allEnemy(o) <= m.failed[o.id] * FORCE.againShare;
    const ok = inp.options.filter((o) => sound(o) && fresh(o) && can(o) >= least(o));
    // (the envelopment before the single effort when both arms can be carried; then by worth; then by number)
    ok.sort((p, q) => (q.kind === 'envelop' ? 1 : 0) - (p.kind === 'envelop' ? 1 : 0) || q.worth - p.worth || p.id - q.id);
    if (ok.length > 0) m.op = { option: ok[0], phase: 'assault', since: inp.now };
    else idle = inp.options.length === 0 ? 'none offered' : 'no force';
  }
  const op = m.op;

  // 4. the needs, in the order in which force is found for them
  const needs: Need[] = [];
  const hold = (s: Stretch): Need => {
    const hot = s.threat >= 2;
    return { key: `hold:${s.id}`, kind: 'hold', area: s.area, facing: s.facing, want: holdNeed(s, !!op), level: hot ? 2 : 1, got: 0, groups: [], ...(hot ? {} : { donor: 3 }) };
  };
  const entries = op ? entriesOf(op.option) : [];
  for (const s of stretches) if (s.threat >= 2 && !entries.includes(s.id)) needs.push(hold(s));
  const firstNeeds: Need[] = [];
  let second: Need | null = null;
  if (op && op.phase === 'assault') {
    const o = op.option;
    [o.axis, ...(o.kind === 'envelop' ? [o.axis2!] : [])].forEach((axis, k) => {
      const s = byStretch.get(entries[k])!;
      // (the entry stretch itself is held by the effort that goes through it)
      firstNeeds.push({ key: `attack:${o.id}:${k}`, kind: 'attack', area: s.area, facing: s.facing, axis, want: enemyOf(o, k) * FORCE.ratio, least: enemyOf(o, k) * FORCE.minRatio, level: 2, opId: o.id, echelon: 0, got: 0, groups: [] });
    });
    needs.push(...firstNeeds);
  } else if (op) {
    const o = op.option;
    const inside = o.axis[o.axis.length - 1];
    (o.ring ?? []).forEach((a, k) => needs.push({ key: `block:${o.id}:${k}`, kind: 'block', area: a, facing: Math.atan2(inside.z - mid(a).z, inside.x - mid(a).x), want: meanGroup, level: 2, opId: o.id, got: 0, groups: [] }));
  }
  for (const s of stretches) if (s.threat < 2 && !entries.includes(s.id)) needs.push(hold(s));
  if (op && op.phase === 'assault') {
    const o = op.option;
    const s = byStretch.get(o.stretch)!;
    const through = groups.some((g) => (m.given[g.id] ?? '').startsWith(`attack:${o.id}:`) && g.state === 'done');
    second = { key: `exploit:${o.id}`, kind: 'exploit', area: { a: { ...o.axis[0] }, b: { ...o.axis[0] }, depthM: 250 }, facing: s.facing, axis: o.axis, want: enemyOf(o, 0) * FORCE.ratio * FORCE.echelonShare, least: through ? 0 : Infinity, level: 1, opId: o.id, echelon: 1, got: 0, groups: [], open: true, donor: 2 };
    needs.push(second);
  } else if (op) {
    const o = op.option;
    const inside = o.axis[o.axis.length - 1];
    needs.push({ key: `reduce:${o.id}`, kind: 'attack', area: { a: { ...inside }, b: { ...inside }, depthM: 300 }, facing: Math.atan2(inside.z - o.axis[0].z, inside.x - o.axis[0].x), axis: [o.axis[0], inside], want: enemyOf(o, 0) * FORCE.ratio, least: 0, level: 2, opId: o.id, echelon: 0, got: 0, groups: [] });
  }
  // (the reserve stands behind the most threatened stretch, and stays behind it while no other is more threatened)
  const worst = Math.max(0, ...stretches.map((s) => s.threat));
  const kept = m.resStretch !== null ? byStretch.get(m.resStretch) : undefined;
  const hot = kept && kept.threat === worst ? kept : stretches.length > 0 ? [...stretches].sort((p, q) => q.threat - p.threat || q.enemy - p.enemy || p.id - q.id)[0] : null;
  m.resStretch = hot?.id ?? null;
  const resAt: V2 = hot ? { x: mid(hot.area).x - Math.cos(hot.facing) * 500, z: mid(hot.area).z - Math.sin(hot.facing) * 500 } : fit[0]?.centre ?? { x: 0, z: 0 };
  const reserve: Need = { key: 'reserve', kind: 'reserve', area: { a: { ...resAt }, b: { ...resAt }, depthM: 300 }, facing: hot?.facing ?? 0, want: reserveWant, level: 0, got: 0, groups: [], open: !second, donor: 1 };
  needs.push(reserve);
  const byKey = new Map(needs.map((n) => [n.key, n]));

  // 5. the groups: who keeps its task, then the others by cost
  const left: BattleGroup[] = [];
  const give = (n: Need, g: BattleGroup): void => { n.groups.push(g); n.got += w(g); };
  const takeFrom = (n: Need, g: BattleGroup): void => { n.groups.splice(n.groups.indexOf(g), 1); n.got -= w(g); };
  const isOp = (n: Need): boolean => n.kind === 'attack' || n.kind === 'exploit';
  for (const g of fit) {
    const key = m.given[g.id];
    // (the arms of a sealed envelopment hold the ring where they arrived)
    const n = !key ? undefined : byKey.get(key) ?? (op?.phase === 'sealed' && key.startsWith(`attack:${op.option.id}:`) ? needs.find((x) => x.kind === 'block' && x.groups.length === 0) : undefined);
    if (n && !(g.state === 'blocked' && isOp(n)) && (n.open || n.groups.length === 0 || n.got < n.want + slack)) give(n, g);
    else left.push(g);
  }
  // (a need over-filled by a whole group gives its farthest group back)
  for (const n of needs) {
    while (!n.open && n.groups.length > 1) {
      const far = [...n.groups].sort((p, q) => dist(q.centre, mid(n.area)) - dist(p.centre, mid(n.area)) || q.id - p.id)[0];
      if (n.got - w(far) < n.want) break;
      takeFrom(n, far);
      left.push(far);
    }
  }
  left.sort((p, q) => p.id - q.id);
  const cost = (g: BattleGroup, n: Need): number => {
    const was = m.given[g.id] ?? '';
    if (g.state === 'blocked' && was === n.key && isOp(n)) return Infinity; // (it could not: not the same again)
    let c = dist(g.centre, n.axis && isOp(n) ? n.axis[0] : mid(n.area));
    if (g.state === 'engaged') c += FORCE.engagedCostM;
    if (op && g.state !== 'blocked' && (was.startsWith(`attack:${op.option.id}`) || was.startsWith(`exploit:${op.option.id}`))) c += FORCE.opCostM;
    if (g.kind === 'armour') c += n.kind === 'hold' || n.kind === 'block' ? FORCE.armourHoldM : isOp(n) ? -FORCE.armourAttackM : 0;
    return c;
  };
  const cheapest = (from: readonly BattleGroup[], n: Need): BattleGroup | null => {
    let best: BattleGroup | null = null;
    let bc = Infinity;
    for (const g of from) { const c = cost(g, n); if (c < bc - 1e-6) { best = g; bc = c; } }
    return best;
  };
  // (a threatened stretch is short by any amount; the others only beyond the slack, or their groups would come and go with the estimate)
  const short = (n: Need): boolean => (n.groups.length === 0 ? n.want > 0 : n.got < n.want - (n.kind === 'hold' && n.level >= 2 ? 0 : slack));
  for (const n of needs) {
    while (short(n)) {
      let g = cheapest(left, n);
      if (g) left.splice(left.indexOf(g), 1);
      else if (n.level >= 2) {
        // a threat and a main effort take from the reserve, then the second echelon, then a quiet stretch that can spare a group
        for (const rank of [1, 2, 3]) {
          const from = needs.filter((d) => d !== n && d.donor === rank).flatMap((d) => d.groups.filter((x) => rank < 3 || (d.groups.length > 1 && d.got - w(x) >= d.want * FORCE.thinShare)));
          g = cheapest(from, n);
          if (g) { takeFrom(needs.find((d) => d.groups.includes(g!))!, g); break; }
        }
      }
      if (!g) break;
      give(n, g);
    }
  }
  // (what is left over: the second echelon of the operation, else the reserve)
  const rest = needs.find((n) => n.open) ?? reserve;
  for (const g of left.splice(0)) give(rest, g);

  // an operation whose arms cannot all be given their least is not begun: the next best option, or none
  if (op && op.phase === 'assault' && op.since === inp.now && firstNeeds.some((n) => n.got < n.least!)) {
    m.op = null;
    const again = planForce({ ...inp, options: inp.options.filter((o) => o.id !== op.option.id) }, m);
    return again.main ? again : { ...again, idle: 'no force' };
  }

  // 7. when an assault goes. Without guns behind it `go` is left undefined: it starts as soon as it stands ready.
  // With guns it waits for the preparation to have fallen, `startAt` at the latest. The second echelon waits for the first to be through.
  const guns = free.filter((g) => g.kind === 'artillery');
  for (const n of needs) {
    if (n.kind === 'exploit') {
      if (n.least === 0) m.went[n.key] = true;
      n.go = !!m.went[n.key];
    } else if (n === firstNeeds[0] && guns.length > 0 && n.groups.length > 0 && op) {
      const prep = inp.preparation?.(ids(n)[0]) ?? 'none';
      // (not in the computation that first gives the guns their task: nothing can have been fired yet)
      const told = guns.some((g) => m.given[g.id] === `support:${g.id}:${n.key}`);
      // ('none' while the lead group is not ready: the guns have not looked yet; 'none' once it stands ready: they fire nothing for it)
      const lead = n.groups.find((g) => g.id === ids(n)[0])!;
      if (prep === 'over' || prep === 'done' || (prep === 'none' && told && lead.state !== 'gathering' && lead.state !== 'moving')) m.went[n.key] = true;
      n.go = !!m.went[n.key];
      n.startAt = op.since + FORCE.prepMaxS;
    }
  }

  // 6. no stretch without an owner: an uncovered one widens the nearest covered one, as a screen
  const holds = needs.filter((n) => n.kind === 'hold');
  const widened = new Map<Need, Area>();
  for (const n of holds) {
    if (n.groups.length > 0) continue;
    const near = [...holds, ...firstNeeds].filter((x) => x.groups.length > 0).sort((p, q) => dist(mid(p.area), mid(n.area)) - dist(mid(q.area), mid(n.area)) || p.key.localeCompare(q.key))[0];
    if (!near || near.kind !== 'hold') continue; // (next to the entry: the effort's own stretch covers it)
    const cur = widened.get(near) ?? near.area;
    const pts = [cur.a, cur.b, n.area.a, n.area.b];
    let a = pts[0];
    let b = pts[1];
    for (const p of pts) for (const q of pts) if (dist(p, q) > dist(a, b) + 1e-6) { a = p; b = q; }
    widened.set(near, { a: { ...a }, b: { ...b }, depthM: Math.max(cur.depthM, n.area.depthM) });
  }

  // the table
  for (const n of needs) {
    if (n.groups.length === 0) continue;
    const wide = widened.get(n);
    const t = taskOf(m, n.key, wide ? { ...n, kind: 'screen', area: wide } : n);
    for (const g of n.groups) { tasks.set(g.id, t); m.given[g.id] = n.key; }
  }
  for (const g of fighting) {
    if (tasks.has(g.id)) continue;
    // (by its own state: a spent group refits where it stands, a cut one breaks out toward the nearest stretch of ours)
    const home = stretches.length > 0 ? [...stretches].sort((p, q) => dist(mid(p.area), g.centre) - dist(mid(q.area), g.centre) || p.id - q.id)[0] : null;
    const cut = g.state === 'cut';
    const area: Area = cut && home ? home.area : { a: { ...g.centre }, b: { ...g.centre }, depthM: 200 };
    keyed.push([g, cut ? `breakout:${g.id}` : `refit:${g.id}`, { key: '', kind: cut ? 'breakout' : 'reserve', area, facing: home?.facing ?? 0, want: 0, level: cut ? 3 : 0, got: 0, groups: [] }]);
  }
  // the guns support the main effort, else the most threatened stretch; their area is where they stand to fire (groupFires.firingArea)
  for (const g of guns) {
    const what = firstNeeds.find((n) => n.groups.length > 0) ?? needs.find((n) => n.kind === 'hold' && n.level >= 2 && n.groups.length > 0) ?? holds.find((n) => n.groups.length > 0);
    const supported = what ? tasks.get(what.groups[0].id) : undefined;
    const area = supported && inp.firingArea ? inp.firingArea(supported, g) : { a: { ...g.centre }, b: { ...g.centre }, depthM: 200 };
    keyed.push([g, what ? `support:${g.id}:${what.key}` : `support:${g.id}`, { key: '', kind: 'support', area, facing: what?.facing ?? 0, want: 0, level: what?.level ?? 0, opId: what?.opId, supports: what ? ids(what)[0] : undefined, got: 0, groups: [] }]);
  }
  for (const [g, key, n] of keyed) { tasks.set(g.id, taskOf(m, key, n)); m.given[g.id] = key; }
  for (const id of Object.keys(m.given).map(Number)) if (!tasks.has(id) || groups.find((g) => g.id === id)?.task?.byPlayer) delete m.given[id];
  const main = op ? { option: op.option, phase: op.phase, ratio: firstNeeds.map((n, k) => n.got / enemyOf(op.option, k)), first: firstNeeds.map((n) => ids(n)), second: second ? ids(second) : [] } : null;
  const refill = new Map<number, number>();
  for (const [id, t] of tasks) refill.set(id, t.byPlayer ? 1 : t.kind === 'attack' ? FORCE.refillMain : t.kind === 'exploit' || ((t.kind === 'hold' || t.kind === 'block') && t.level >= 2) ? FORCE.refillHot : t.kind === 'garrison' ? FORCE.refillGuard : 1);
  return { tasks, main, reserve: ids(reserve), refill, idle: main ? '' : idle };
}

/** The task of a need: the same number while it is the same task; its revision counts up when its area, kind or `go` changed. */
function taskOf(m: PlanMemory, key: string, n: Need): GroupTask {
  const old = m.tasks[key];
  const moved = !old || dist(old.a, n.area.a) > FORCE.sameAreaM || dist(old.b, n.area.b) > FORCE.sameAreaM;
  const sig = `${n.kind}:${n.go === undefined ? '' : n.go ? 1 : 0}:${n.supports ?? ''}`;
  const rec = !old ? { id: m.seq++, revision: 1, a: { ...n.area.a }, b: { ...n.area.b }, sig } : moved || old.sig !== sig ? { id: old.id, revision: old.revision + 1, a: moved ? { ...n.area.a } : old.a, b: moved ? { ...n.area.b } : old.b, sig } : old;
  m.tasks[key] = rec;
  // (an area that only trembled is given as it was: those below compare revisions, not coordinates)
  return { id: rec.id, kind: n.kind, area: { a: rec.a, b: rec.b, depthM: n.area.depthM }, facing: n.facing, ...(n.axis ? { axis: n.axis } : {}), ...(n.opId !== undefined ? { opId: n.opId } : {}), ...(n.echelon !== undefined ? { echelon: n.echelon } : {}), ...(n.go !== undefined ? { go: n.go } : {}), ...(n.startAt !== undefined ? { startAt: n.startAt } : {}), ...(n.supports !== undefined ? { supports: n.supports } : {}), level: n.level, byPlayer: false, revision: rec.revision };
}

/** Writes the table into the groups; a player's task is never written over. Returns how many tasks changed. */
export function applyPlan(groups: readonly BattleGroup[], plan: ForcePlan): number {
  let changed = 0;
  for (const g of groups) {
    const t = plan.tasks.get(g.id);
    if (!t || g.task?.byPlayer) continue;
    if (!g.task || g.task.id !== t.id || g.task.revision !== t.revision) changed++;
    g.task = t;
    g.refill = plan.refill.get(g.id) ?? 1;
  }
  return changed;
}
