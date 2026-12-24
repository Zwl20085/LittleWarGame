import { dist, type V2 } from '../vec';
import type { Area, BattleGroup, GroupKind, GroupTask, GroupTaskKind, Level } from './contracts';
import { shared, type StretchBook, type StretchEvent } from './stretches';

/**
 * 6.0 THE FORCE PLAN OF THE HQ (docs/ARCHITECTURE_6.md 3.2, 5). ONE computation per side: every battle group gets its
 * task from one table. Nothing here takes single units, nothing ranks holding, reserve and attack against each other
 * by a number, and nothing waits for a time to pass.
 *
 *   in    the groups (battleGroups.ts), the STRETCHES of the line (lasting objects, stretches.ts) each with a FLOOR
 *         and a HOLD, the OPTIONS for an operation (places: an entry, a way, an objective; for an envelopment two
 *         and the ring), the side's superiority, and what the last plan decided (PlanMemory, on the faction)
 *   out   group -> GroupTask, complete; the RISK taken per stretch; why each group has its task
 *
 * NEED IS A RISK BUDGET, NOT A WISH. Per stretch: `floor`, a screen that sees and delays, and `hold`, what stops what
 * the enemy can really bring there before the reserve arrives. Force is found in this order:
 *     1 the floors   2 the main effort, if its ratio can be made with what is left   3 `hold` on the threatened
 *     stretches   4 the reserve   5 the second echelon   6 `hold` on the quiet stretches   7 what is left over
 * So a side at parity can always attack somewhere by taking risk elsewhere; the risk (hold not covered) is written
 * down per stretch and in the reason of the groups that stand there.
 *
 * THE RULES
 *  - A group under a task of the player keeps it and is not force of the plan. A spent group refits where it is, a
 *    cut one breaks out: by the group's own state.
 *  - THE OPERATION goes on until a reason in ITSELF ends it: objective reached, every group of an arm blocked,
 *    spent or cut, or its option no longer offered. A threat elsewhere does not end it (drill: 5.5 of 6.5 axis tasks
 *    were recalled by the home alarm and the defence ladder while forming). Its entry and objective are PLACES; the
 *    stretch at the entry is looked up each time, so a new cut of the line does not touch it.
 *  - The main effort is `ratio` x what the defender can bring to the entry in time, not begun below `minRatio`
 *    (drill: 2 : 1 breaks a commanded defender with a reserve, 1 : 1 does not, not even under the player's arrow);
 *    over a river more (`riverMul`). Against known armour no infantry group without anti-tank weapons goes first.
 *    A second arm only when BOTH arms have their superiority, and only from `envelopBold`.
 *  - An option whose first echelon could not is begun again only when the defender can bring clearly less.
 *  - A group keeps its task while the need is there and not over-filled by a whole group. The others go by cost: the
 *    way, and a price for leaving a fight or an operation under way. A main effort and a threatened stretch that
 *    are short take from the reserve, then the second echelon, then quiet stretches down to their floor; never from
 *    a first echelon.
 *  - A stretch nobody stands on is added to the area of the nearest held one, as a screen.
 *  - The quiet stretches beside the entry that are held in full make HOLDING ATTACKS (`pin`): they pin.
 *  - PLACES NOBODY HOLDS are taken by one group each, many at once, with what is left after the line's threats.
 *  - A SIEGE is a single effort whose option has a ring: `block` tasks round the objective while the storm goes in
 *    in echelons. On a BREAK-IN the reserve attacks into it when it outweighs it; else it relieves a cut group.
 *  - `go` is a flag of the task, not a new task: the revision does not count up. Without guns it is undefined (a
 *    ready group starts at once: drill, 75 s from order to start for a force already formed); with guns behind it
 *    it is false until the preparation is over, or the guns fire nothing for it. The second echelon goes when a
 *    group of the first is through; its way leads through the first's objective.
 *
 * An ENVELOPMENT is the same table: two main efforts; when a group of each arm is `done` it is sealed, the ring is
 * held by `block` tasks and a `reduce` attack goes into the pocket, while the adapter offers the option.
 *
 * Pure: no World, no Front. The adapter is forcePlanInput.ts.
 */
export const FORCE = {
  /** The main effort against what the defender can bring to its entry in time; not begun below `minRatio`. */
  ratio: 2.0,
  minRatio: 1.6,
  /** Over a river the first echelon is this much stronger. */
  riverMul: 1.25,
  /** The second echelon, of the first. */
  echelonShare: 0.5,
  /** The reserve: this share of the plannable force (none below 4 groups). */
  reserveShare: 0.15,
  /** An envelopment only from this superiority (hqOps.BOLD scale 0 … 1). */
  envelopBold: 0.6,
  /** An option that failed is begun again only when the defender can bring at most this share of what he could then. */
  againShare: 0.75,
  /** The price of taking a group out of a fight, and out of an operation under way (m of way). */
  engagedCostM: 800,
  opCostM: 1200,
  /** A need is short / over-filled only beyond this share of a mean group (groups are whole). */
  slack: 0.5,
  /** An area is the same area while its ends moved less than this (m): the task's revision does not count up. */
  sameAreaM: 60,
  sameShare: 0.6,
  /** Armour on a hold costs this much more, on an attack this much less (m of way). */
  armourHoldM: 600,
  armourAttackM: 400,
  /** The reserve counter-attacks a break-in it outweighs by this. */
  counterRatio: 1.2,
  /** An operation ends when the defender can bring more than this x what an arm is worth. */
  loseRatio: 1.0,
  /** The one judgement: the enemy an effort pins at its entry counts this much against the hold it leaves uncovered, and attacking at all is worth this share of a mean group (a side where everybody holds loses). */
  pinValue: 1.0,
  initiative: 1.0,
  /** A hold task's fallback ground lies this far behind its stretch (m): the second line, which joins up. */
  fallbackM: 400,
  /** A holding attack goes this far before its stretch (m). */
  pinM: 300,
  /** Two stretches are neighbours when their ends are this near (m). */
  besideM: 200,
  /** Replacements (BattleGroup.refill): the first echelon, what follows it or faces a threat, a guard. The others 1. */
  refillMain: 3,
  refillHot: 2,
  refillGuard: 0.5,
};

/** A stretch of the line. `floor` and `hold` are worth (strength.unitValue), as is `enemy`: what he can bring to it in time. */
export interface Stretch { id: number; area: Area; facing: number; floor: number; hold: number; enemy: number; threat: Level; /** ATTACKED: fire is exchanged there and the enemy is the stronger (default: threat >= 2). Only this raises the stretch above its floor before an operation. */ attacked?: boolean; /** THREATENED: a body is on its way. It moves the reserve closer and nothing else. */ threatened?: boolean; /** Beside a break-in: it is held in full and gives nothing away. */ shoulder?: boolean }

/** An operation worth starting. Places, never stretch ids. `envelop`: two entries, the ring, the pocket. */
export interface OpOption {
  id: number;
  kind: 'single' | 'envelop';
  /** Where it goes in, the way from the start line to the objective, what the defender can bring to the entry. */
  entry: V2;
  axis: V2[];
  enemy: number;
  /** Known armour at the entry; the way crosses a river. */
  armour?: boolean;
  river?: boolean;
  entry2?: V2;
  axis2?: V2[];
  enemy2?: number;
  ring?: Area[];
  pocket?: V2;
  /** The higher the better. */
  worth: number;
}

/** Plain data: it is on the faction and travels in the save. */
export interface PlanMemory {
  seq: number;
  /** Task key -> its number, revision, area and kind: a task that stays the same keeps its number. */
  tasks: Record<string, { id: number; revision: number; a: V2; b: V2; sig: string }>;
  /** Group -> the key of the task it was given. */
  given: Record<number, string>;
  /** Assaults that have gone. */
  went: Record<string, boolean>;
  /** THE COMMITMENT: the option as it was begun (its geometry never changes), and from the first plan that carried it the first echelon's ground and groups. */
  op: { option: OpOption; phase: 'assault' | 'sealed'; since: number; areas?: Area[]; facings?: number[]; first?: number[][]; /** Decision (b) was taken; the groups whose blocked / spent report was judged (c). */ judgedReady?: boolean; /** What the first echelon was worth when it was committed. */ force?: number; /** The entry is taken: the effort goes on to the objective. */ through?: boolean; readyN?: number; reported?: number[] } | null;
  /** The looks at which the enemy stood inside our line (newest last, 16 kept), and how many there were / how often the reserve struck. */
  counterLog?: { at: number; enemy: number; reserve: number; struck: boolean; why: string }[];
  counterLooks?: number;
  counterStruck?: number;
  /** How the last operations ended, newest last: 'reached' | 'sealed' | 'blocked' | 'reinforced' | 'objective gone' | 'directive' | 'pocket empty'. */
  ended?: { id: number; kind: string; reason: string; at: number; age: number }[];
  /** Places a group has taken and reported: its group is free even while the place's flag is not yet ours. */
  taken?: Record<string, boolean>;
  /** An option whose first echelon could not: what the defender could bring to it then. */
  failed: Record<number, number>;
  /** What the first echelon was worth where it could not: the lesson is the price (not again with as little). */
  failedForce?: Record<number, number>;
  /** The stretch the reserve stands behind. */
  resStretch: number | null;
  /** The adapter's (forcePlanInput.ts): the stretches, the enemy seen per stretch, what each group was last told. */
  book?: StretchBook;
  enemyAt?: Record<number, { s: number; v: number; armour: boolean }>;
  told?: Record<number, string>;
  regIds?: Record<number, number>;
  /** What the city, production and investment code reads of the plan (forcePlanInput.ts writes it). */
  out?: { finishTarget: number | null; mood: 'attack' | 'hold' | 'defend'; aggression: number; need: number; homeAlert: boolean; homeEnemy: number };
  /** How many groups of each kind the plan wants (production reads it: groupProduction.ts). */
  wish?: Partial<Record<GroupKind, number>>;
}
export const newPlanMemory = (): PlanMemory => ({ seq: 1, tasks: {}, given: {}, went: {}, op: null, failed: {}, resStretch: null });

export interface PlanInput {
  owner: number;
  now: number;
  groups: readonly BattleGroup[];
  stretches: readonly Stretch[];
  /** What happened to the stretches since the last plan (stretches.matchStretches). */
  events?: readonly StretchEvent[];
  options: readonly OpOption[];
  /** Places nobody holds, nearest first: one group each. */
  takes?: readonly { id: number; pos: V2 }[];
  /** A break-in to strike (pos, the enemy inside), or a cut group to relieve. */
  counter?: { pos: V2; enemy: number; relief?: boolean } | null;
  /** Options whose objective is no longer the enemy's (decision point d). An option that is merely not offered ends nothing. */
  gone?: readonly number[];
  /** The directive forbids attacks (defend, fortify, contract): no operation is begun, one under way ends. */
  noAttack?: boolean;
  /** The direction the player named with his directive (directiveInput.ts): the operation to begin first, or the stretches to hold best. */
  prefer?: import('./directiveInput').PlanPrefer;
  /** Superiority, 0 … 1 (hqOps.BOLD). */
  bold: number;
  /** A group's worth (strength.unitValue of its members). */
  worth: (g: BattleGroup) => number;
  /** Where guns stand to fire for a task (groupFires.firingArea with the group's range). Without it: where they are. */
  firingArea?: (supported: GroupTask, guns: BattleGroup) => Area;
  /** The preparation fired for a group's assault (groupFires.preparationOf): 'none' | 'firing' | 'over'. */
  preparation?: (groupId: number) => string;
}

export interface ForcePlan {
  tasks: Map<number, GroupTask>;
  /** The operation: the ratio at the entry of each arm, the groups of each first echelon and of the second. */
  main: { option: OpOption; phase: 'assault' | 'sealed'; ratio: number[]; first: number[][]; second: number[]; entries: number[] } | null;
  reserve: number[];
  /** Stretch -> the worth of its `hold` that is not covered: the risk the plan takes there. */
  risk: Map<number, number>;
  /** Group -> why it has its task (i18n key, with the risk share where one is taken: 'plan.hold.risk:0.4'). */
  why: Map<number, string>;
  /** Group -> its share of the replacements (BattleGroup.refill). */
  refill: Map<number, number>;
  /** The options not begun at this look, each with its reason (decision a). */
  refused: string[];
  /** Why no operation: 'none offered', 'no force', or ''. */
  idle: string;
}

interface Need {
  key: string;
  kind: GroupTaskKind;
  area: Area;
  facing: number;
  axis?: V2[];
  /** In full, and the least it is given before anything else (a stretch's hold and floor). */
  want: number;
  floor: number;
  /** An assault is not begun with less. */
  least?: number;
  level: Level;
  opId?: number;
  echelon?: number;
  go?: boolean;
  supports?: number;
  fallback?: Area;
  /** The first echelon of an operation under way: its groups are fixed. */
  fixed?: boolean;
  got: number;
  groups: BattleGroup[];
  /** Takes whatever is left over. */
  open?: boolean;
  /** What others may take from it, and in which order (1 first). */
  donor?: number;
  stretch?: number;
  hot?: boolean;
  armour?: boolean;
  why: string;
}

const mid = (a: Area): V2 => ({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 });
const ids = (n: Need): number[] => n.groups.map((g) => g.id).sort((a, b) => a - b);
const out = (g: BattleGroup): boolean => g.state === 'spent' || g.state === 'cut';
const toSeg = (p: V2, a: Area): number => {
  const len = dist(a.a, a.b);
  if (len < 1) return dist(p, a.a);
  const t = Math.max(0, Math.min(1, ((p.x - a.a.x) * (a.b.x - a.a.x) + (p.z - a.a.z) * (a.b.z - a.a.z)) / (len * len)));
  return dist(p, { x: a.a.x + (a.b.x - a.a.x) * t, z: a.a.z + (a.b.z - a.a.z) * t });
};
const need = (o: Partial<Need> & Pick<Need, 'key' | 'kind' | 'area' | 'facing' | 'why'>): Need => ({ want: 0, floor: 0, level: 1, got: 0, groups: [], ...o });

/** The complete table. `m` is read and written: it is the plan's memory between two computations. */
export function planForce(inp: PlanInput, m: PlanMemory): ForcePlan {
  const tasks = new Map<number, GroupTask>();
  const why = new Map<number, string>();
  const groups = [...inp.groups].filter((g) => g.owner === inp.owner && g.members.length > 0).sort((p, q) => p.id - q.id);
  const worth = new Map(groups.map((g) => [g.id, Math.max(1, inp.worth(g))]));
  const w = (g: BattleGroup): number => worth.get(g.id)!;
  const keyed: [BattleGroup, string, Need][] = [];

  // what happened to the stretches: a merged one hands its groups to the one that took its ground
  for (const e of inp.events ?? []) {
    if (e.kind !== 'merge') continue;
    for (const id of Object.keys(m.given).map(Number)) if (m.given[id] === `hold:${e.from}`) m.given[id] = `hold:${e.into}`;
    if (m.resStretch === e.from) m.resStretch = e.into;
  }
  // (a group that took over others: their tasks are free)
  for (const g of groups) for (const id of g.merged ?? []) delete m.given[id];

  // the player's tasks stand; guards stay with their place
  const free: BattleGroup[] = [];
  for (const g of groups) {
    if (g.task?.byPlayer) { tasks.set(g.id, g.task); why.set(g.id, 'plan.player'); continue; }
    if (g.kind === 'guard') { keyed.push([g, `garrison:${g.id}`, need({ key: '', kind: 'garrison', area: { a: { ...g.centre }, b: { ...g.centre }, depthM: 150 }, facing: g.task?.facing ?? 0, why: 'plan.garrison' })]); continue; }
    free.push(g);
  }
  const guns = free.filter((g) => g.kind === 'artillery');
  const fighting = free.filter((g) => g.kind !== 'artillery');
  const fit = fighting.filter((g) => !out(g));
  const total = fit.reduce((n, g) => n + w(g), 0);
  const meanGroup = fit.length > 0 ? total / fit.length : 1;
  const slack = meanGroup * FORCE.slack;
  const stretches = [...inp.stretches].sort((p, q) => p.id - q.id);
  const byStretch = new Map(stretches.map((s) => [s.id, s]));
  /** The stretch a place lies at. */
  const at = (p: V2 | undefined): Stretch | null => {
    if (!p) return null;
    let best: Stretch | null = null;
    let bd = Infinity;
    for (const s of stretches) { if (s.id < 0) continue; const d = toSeg(p, s.area); if (d < bd - 1e-6) { bd = d; best = s; } }
    return best;
  };
  const entriesOf = (o: OpOption): (Stretch | null)[] => (o.kind === 'envelop' ? [at(o.entry), at(o.entry2)] : [at(o.entry)]);
  const enemyOf = (o: OpOption, k: number): number => Math.max(1, k === 0 ? o.enemy : o.enemy2 ?? o.enemy);
  const allEnemy = (o: OpOption): number => entriesOf(o).reduce((n, _, k) => n + enemyOf(o, k), 0);
  const sound = (o: OpOption): boolean => {
    const e = entriesOf(o);
    // (a side with no line yet, the first minutes: a single effort goes from where its way starts)
    return (e.every((s) => !!s) || (o.kind === 'single' && !stretches.some((s) => s.id >= 0))) && o.axis.length >= 2 && (o.kind === 'single' || (e[0] !== e[1] && (o.axis2?.length ?? 0) >= 2));
  };

  // the operation under way: only a reason in itself ends it
  let idle = '';
  const refused: string[] = [];
  const end = (reason: string): void => {
    const cur = m.op!;
    (m.ended ??= []).push({ id: cur.option.id, kind: cur.option.kind, reason, at: inp.now, age: inp.now - cur.since });
    if (m.ended.length > 12) m.ended.shift();
    if (reason === 'blocked' || reason === 'reinforced') { m.failed[cur.option.id] = allEnemy(cur.option); (m.failedForce ??= {})[cur.option.id] = Math.max(cur.force ?? 0, m.failedForce[cur.option.id] ?? 0); }
    else { delete m.failed[cur.option.id]; delete m.failedForce?.[cur.option.id]; }
    for (const k of Object.keys(m.went)) if (k.startsWith(`exploit:${cur.option.id}`) || k.startsWith(`attack:${cur.option.id}:`)) delete m.went[k];
    m.op = null;
  };
  // AN OPERATION IS JUDGED AT FOUR MOMENTS ONLY, and between them no estimate is looked at:
  //   (a) when it is chosen (below)                    (b) when its first echelon stands ready: go, or give up
  //   (c) when a group of it reports blocked or spent  (d) when the objective has fallen, or is no longer the enemy's
  // `reinforced` is an answer at (b) and (c). An option that drops off the list ends nothing.
  if (m.op) {
    const cur = m.op;
    const offered = inp.options.find((o) => o.id === cur.option.id);
    const now = (): void => { if (offered) cur.option = { ...cur.option, enemy: offered.enemy, enemy2: offered.enemy2 }; }; // (the estimate is read at a decision)
    const armKey = (k: number): string => `attack:${cur.option.id}:${k}${cur.through ? ':on' : ''}`;
    const arms = (cur.option.kind === 'envelop' ? [0, 1] : [0]).map((k) => groups.filter((g) => m.given[g.id] === armKey(k)));
    const worthOf = (a: BattleGroup[]): number => a.reduce((n, g) => n + (out(g) || g.state === 'blocked' ? 0 : w(g)), 0);
    const outweighed = (): boolean => arms.some((a, k) => worthOf(a) < enemyOf(cur.option, k) * FORCE.loseRatio);
    if (cur.phase === 'sealed') {
      if (offered) cur.option = { ...cur.option, ring: offered.ring ?? cur.option.ring };
      if (inp.gone?.includes(cur.option.id)) end('pocket empty');
    } else if (inp.noAttack) end('directive');
    // (d) the objective is no longer the enemy's: reached when the effort was through its entry, else it went without us
    else if (inp.gone?.includes(cur.option.id)) end(cur.through || arms.some((a) => a.some((g) => g.state === 'done')) ? 'reached' : 'objective gone');
    else if (!cur.through && arms.every((a) => a.some((g) => g.state === 'done'))) {
      if (cur.option.kind === 'envelop' && cur.option.ring?.length) { (m.ended ??= []).push({ id: cur.option.id, kind: 'envelop', reason: 'sealed', at: inp.now, age: inp.now - cur.since }); cur.phase = 'sealed'; cur.since = inp.now; } else {
        // THE ENTRY IS TAKEN: a step of the operation, not its end. The first echelon gets the objective itself as its
        // ground (a new task: it goes on up its axis), the second passes through; only the objective fallen ends it.
        const was = arms.map((a, k) => ({ a, k }));
        cur.through = true;
        cur.areas = (cur.option.kind === 'envelop' ? [cur.option.axis, cur.option.axis2!] : [cur.option.axis]).map((ax) => ({ a: { ...ax[ax.length - 1] }, b: { ...ax[ax.length - 1] }, depthM: 250 }));
        for (const { a, k } of was) { for (const g of a) m.given[g.id] = armKey(k); m.went[armKey(k)] = true; }
        for (const g of groups) if (m.given[g.id] === `exploit:${cur.option.id}`) m.given[g.id] = `exploit:${cur.option.id}:on`;
      }
    }
    else if (cur.first) {
      const all = arms.flat();
      // (c) a group reports blocked or spent: with nobody left it is blocked; else the rest is weighed once
      const news = all.filter((g) => (g.state === 'blocked' || out(g)) && !(cur.reported ?? []).includes(g.id));
      if (arms.some((a) => a.length === 0 || a.every((g) => g.state === 'blocked' || out(g)))) end('blocked');
      else if (news.length > 0) { cur.reported = [...(cur.reported ?? []), ...news.map((g) => g.id)]; now(); if (outweighed()) end('reinforced'); }
      // (b) the first echelon stands ready: go, or give up
      else if (!cur.judgedReady) {
        // (b) a group of the first echelon stands ready: give up, GO with those that stand when they alone carry
        // the least against what he has there now, or wait for the others (the trace names them by their state)
        const rdy = (g: BattleGroup): boolean => g.state === 'ready' || g.state === 'engaged' || g.state === 'done';
        const nReady = all.filter(rdy).length;
        if (nReady > (cur.readyN ?? 0)) {
          cur.readyN = nReady;
          now();
          if (outweighed()) end('reinforced');
          else if (arms.every((a, k) => a.every(rdy) || a.filter(rdy).reduce((n, g) => n + w(g), 0) >= enemyOf(cur.option, k) * FORCE.minRatio * (cur.option.river ? FORCE.riverMul : 1))) cur.judgedReady = true;
        }
      }
    }
  }
  const mul = (o: OpOption): number => (o.river ? FORCE.riverMul : 1);
  // WHERE THE FIRST ECHELON COULD NOT: not again with as little. What it was worth then, and a clear step more, is the
  // least for the next try, for as long as the enemy there is not clearly less than he was (an event, not a time).
  const taught = (o: OpOption): number => (m.failed[o.id] !== undefined && allEnemy(o) > m.failed[o.id] * FORCE.againShare ? (m.failedForce?.[o.id] ?? Infinity) / FORCE.againShare : 0);
  if (!m.op && inp.noAttack) idle = 'directive';
  else if (!m.op) {
    // what the force can carry: everything but the floors of the other stretches
    const can = (o: OpOption): number => { const e = entriesOf(o); return total - stretches.reduce((n, s) => n + (e.includes(s) ? 0 : Math.max(0, s.floor - slack)), 0); };
    const least = (o: OpOption): number => Math.max(taught(o), entriesOf(o).reduce((n, _, k) => n + enemyOf(o, k) * FORCE.minRatio * mul(o), 0));
    // (where the first echelon could not, not again against as much: an event, not a time)
    const fresh = (o: OpOption): boolean => taught(o) <= 0 || can(o) >= least(o);
    const ok = inp.options.filter((o) => sound(o) && (o.kind === 'single' || inp.bold >= FORCE.envelopBold) && fresh(o) && can(o) >= least(o));
    // (the envelopment before the single effort when both arms can be carried; then by worth; then by number)
    // (the direction the player named goes before all of it)
    const named = inp.prefer?.option;
    ok.sort((p, q) => (q.id === named ? 1 : 0) - (p.id === named ? 1 : 0) || (q.kind === 'envelop' ? 1 : 0) - (p.kind === 'envelop' ? 1 : 0) || q.worth - p.worth || p.id - q.id);
    for (const o of inp.options) if (!ok.includes(o)) refused.push(`#${o.id} ${!sound(o) ? 'unsound' : o.kind === 'envelop' && inp.bold < FORCE.envelopBold ? 'not bold' : !fresh(o) ? `failed with ${Math.round(m.failedForce?.[o.id] ?? 0)} against ${Math.round(m.failed[o.id])}, now ${Math.round(allEnemy(o))}` : `needs ${Math.round(least(o))} of ${Math.round(can(o))} above the floors`}`);
    if (ok.length > 0) m.op = { option: ok[0], phase: 'assault', since: inp.now };
    else idle = inp.options.length === 0 ? 'none offered' : 'no force';
  }
  const op = m.op;
  const entryS = op ? entriesOf(op.option) : [];
  const entries = entryS.filter((s): s is Stretch => !!s);
  const assault = !!op && op.phase === 'assault';

  // the needs
  const holds: Need[] = [];
  for (const s of stretches) {
    if (assault && entries.includes(s)) continue; // (the entry stretch is held by the effort that goes through it)
    const hot = s.attacked ?? s.threat >= 2;
    holds.push(need({ key: `hold:${s.id}`, kind: 'hold', area: s.area, facing: s.facing, want: Math.max(s.hold, s.floor), floor: s.floor, level: hot ? 2 : 1, stretch: s.id, hot, why: s.shoulder ? 'plan.shoulder' : 'plan.hold', fallback: { a: { x: s.area.a.x - Math.cos(s.facing) * FORCE.fallbackM, z: s.area.a.z - Math.sin(s.facing) * FORCE.fallbackM }, b: { x: s.area.b.x - Math.cos(s.facing) * FORCE.fallbackM, z: s.area.b.z - Math.sin(s.facing) * FORCE.fallbackM }, depthM: s.area.depthM }, ...(hot || s.shoulder ? {} : { donor: 3 }) }));
    if (s.shoulder) { const h = holds[holds.length - 1]; h.want = Math.max(h.want, slack + 1); h.floor = Math.max(h.floor, slack + 1); }
  }
  const firstNeeds: Need[] = [];
  const blocks: Need[] = [];
  let second: Need | null = null;
  let reduce: Need | null = null;
  if (op && assault) {
    const o = op.option;
    [o.axis, ...(o.kind === 'envelop' ? [o.axis2!] : [])].forEach((axis, k) => {
      const s = entryS[k] ?? { area: { a: { ...axis[0] }, b: { ...axis[0] }, depthM: 250 }, facing: Math.atan2(axis[axis.length - 1].z - axis[0].z, axis[axis.length - 1].x - axis[0].x) };
      firstNeeds.push(need({ key: `attack:${o.id}:${k}${op.through ? ':on' : ''}`, kind: 'attack', area: op.areas?.[k] ?? s.area, facing: op.facings?.[k] ?? s.facing, fixed: !!op.first, axis, want: Math.max(enemyOf(o, k) * FORCE.ratio * mul(o), taught(o) / (o.kind === 'envelop' ? 2 : 1)), least: Math.max(enemyOf(o, k) * FORCE.minRatio * mul(o), taught(o) / (o.kind === 'envelop' ? 2 : 1)), level: 2, opId: o.id, echelon: 0, armour: o.armour, why: 'plan.main' }));
    });
    const through = groups.some((g) => (m.given[g.id] ?? '').startsWith(`attack:${o.id}:`) && g.state === 'done');
    // (once the entry is taken the second echelon's ground is the objective too: a new task, up the axis)
    const exKey = `exploit:${o.id}${op.through ? ':on' : ''}`;
    const exAt = op.through ? o.axis[o.axis.length - 1] : o.axis[0];
    if (through || op.through) m.went[exKey] = true;
    second = need({ key: exKey, kind: 'exploit', area: { a: { ...exAt }, b: { ...exAt }, depthM: 250 }, facing: firstNeeds[0].facing, axis: o.axis, want: firstNeeds[0].want * FORCE.echelonShare, level: 1, opId: o.id, echelon: 1, go: !!m.went[exKey], open: true, donor: 2, why: 'plan.second' });
    // (a siege: the ring round the objective is held while the storm goes in, by what is left after the line's threats)
    if (o.kind === 'single') (o.ring ?? []).forEach((a, k) => blocks.push(need({ key: `block:${o.id}:${k}`, kind: 'block', area: a, facing: Math.atan2(o.axis[o.axis.length - 1].z - mid(a).z, o.axis[o.axis.length - 1].x - mid(a).x), want: slack + 1, level: 1, opId: o.id, why: 'plan.ring' })));
  } else if (op) {
    const o = op.option;
    const inside = o.pocket ?? o.axis[o.axis.length - 1];
    (o.ring ?? []).forEach((a, k) => blocks.push(need({ key: `block:${o.id}:${k}`, kind: 'block', area: a, facing: Math.atan2(inside.z - mid(a).z, inside.x - mid(a).x), want: meanGroup, level: 2, opId: o.id, why: 'plan.block' })));
    reduce = need({ key: `reduce:${o.id}`, kind: 'attack', area: { a: { ...inside }, b: { ...inside }, depthM: 300 }, facing: Math.atan2(inside.z - o.axis[0].z, inside.x - o.axis[0].x), axis: [o.axis[0], inside], want: enemyOf(o, 0) * FORCE.ratio, level: 2, opId: o.id, echelon: 0, why: 'plan.reduce' });
  }
  // (the reserve stands behind the most threatened stretch, and stays behind it while no other is more threatened)
  // (attacked before threatened before the rest: a body on its way moves the reserve closer, and nothing else)
  const danger = (s: Stretch): number => ((s.attacked ?? s.threat >= 2) ? 2 : s.threatened ? 1 : 0);
  const worst = Math.max(0, ...stretches.map(danger));
  const kept = m.resStretch !== null ? byStretch.get(m.resStretch) : undefined;
  const behind = kept && danger(kept) === worst ? kept : stretches.length > 0 ? [...stretches].sort((p, q) => danger(q) - danger(p) || q.enemy - p.enemy || p.id - q.id)[0] : null;
  m.resStretch = behind?.id ?? null;
  // (behind the capital there is nothing, often not even the map: its reserve stands at it)
  const resAt: V2 = behind && behind.id < 0 ? mid(behind.area) : behind ? { x: mid(behind.area).x - Math.cos(behind.facing) * 500, z: mid(behind.area).z - Math.sin(behind.facing) * 500 } : fit[0]?.centre ?? { x: 0, z: 0 };
  const reserve = need({ key: 'reserve', kind: 'reserve', area: { a: { ...resAt }, b: { ...resAt }, depthM: 300 }, facing: behind?.facing ?? 0, want: fit.length >= 4 ? total * FORCE.reserveShare : 0, level: 0, open: !second, why: 'plan.reserve' });
  // places nobody holds: one group each, as far as groups are left after the line's threats (not an operation: many at once)
  // (a group that reports its place taken is free, whatever the place's flag says)
  for (const g of fit) { const key = m.given[g.id]; if (key?.startsWith('take:') && g.state === 'done') { (m.taken ??= {})[key] = true; delete m.given[g.id]; } }
  for (const k of Object.keys(m.taken ?? {})) if (!(inp.takes ?? []).some((t) => `take:${t.id}` === k)) delete m.taken![k];
  const takes = (inp.takes ?? []).filter((t) => !m.taken?.[`take:${t.id}`]).map((t) => need({ key: `take:${t.id}`, kind: 'take', area: { a: { ...t.pos }, b: { ...t.pos }, depthM: 150 }, facing: 0, want: slack + 1, level: 1, donor: 2, why: 'plan.take' }));
  const needs: Need[] = [...holds, ...firstNeeds, ...blocks, ...(reduce ? [reduce] : []), ...takes, reserve, ...(second ? [second] : [])];
  const byKey = new Map(needs.map((n) => [n.key, n]));

  // who keeps its task
  const left: BattleGroup[] = [];
  const give = (n: Need, g: BattleGroup): void => { n.groups.push(g); n.got += w(g); };
  const takeFrom = (n: Need, g: BattleGroup): void => { n.groups.splice(n.groups.indexOf(g), 1); n.got -= w(g); };
  const isOp = (n: Need): boolean => n.kind === 'attack' || n.kind === 'exploit';
  for (const g of fit) {
    const key = m.given[g.id];
    // (the arms of a sealed envelopment hold the ring where they arrived)
    const n = !key ? undefined : byKey.get(key) ?? (op?.phase === 'sealed' && key.startsWith(`attack:${op.option.id}:`) ? blocks.find((x) => x.groups.length === 0) : undefined);
    if (n?.fixed) give(n, g); // (the first echelon is the commitment: its groups stay, blocked or not, until the operation ends)
    else if (n && !(g.state === 'blocked' && isOp(n)) && (n.open || n.groups.length === 0 || n.got < n.want + slack)) give(n, g);
    else left.push(g);
  }
  // (a need over-filled by a whole group gives its farthest group back)
  for (const n of needs) {
    while (!n.open && !n.fixed && n.groups.length > 1) {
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
    // (against known armour no infantry group without anti-tank weapons goes first)
    if (n.armour && n.echelon === 0 && g.kind === 'infantry' && !((g.have?.at_gun ?? 0) > 0)) return Infinity;
    let c = dist(g.centre, n.axis && isOp(n) && n.opId !== undefined ? n.axis[0] : mid(n.area));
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
  /** Fills `n` up to `target`: from the free groups, and for `hard` needs from the reserve, the second echelon, the quiet stretches above their floor. */
  const fill = (n: Need, target: number, hard: boolean, exact = false): void => {
    for (;;) {
      const short = n.groups.length === 0 ? target > (isOp(n) || n.kind === 'block' ? 0 : slack) : n.got < target - (exact ? 0 : slack);
      if (!short) return;
      let g = cheapest(left, n);
      if (g) left.splice(left.indexOf(g), 1);
      else if (hard) {
        for (const rank of [1, 2, 3]) {
          const from = needs.filter((d) => d !== n && d.donor === rank).flatMap((d) => d.groups.filter((x) => rank < 3 || (d.groups.length > 1 ? d.got - w(x) >= d.floor - slack : spare(d))));
          g = cheapest(from, n);
          if (g) {
            const d = needs.find((x) => x.groups.includes(g!))!;
            takeFrom(d, g);
            if (d.groups.length === 0) leaned.add(watcher(d)!);
            break;
          }
        }
      }
      if (!g) return;
      give(n, g);
    }
  };
  // A stretch may stand empty only when its floor is small and a held neighbour watches it (which then cannot be emptied itself).
  const beside = (p: Area, q: Area): boolean => Math.min(dist(p.a, q.a), dist(p.a, q.b), dist(p.b, q.a), dist(p.b, q.b)) <= FORCE.besideM;
  const leaned = new Set<Need>();
  const watcher = (d: Need): Need | undefined => holds.find((e) => e !== d && e.groups.length > 0 && beside(e.area, d.area));
  const spare = (d: Need): boolean => d.floor <= slack && !leaned.has(d) && !!watcher(d);
  // the order in which force is found
  for (const n of holds) if (n.hot) fill(n, Math.max(n.floor, slack + 1), false);
  for (const n of holds) {
    if (n.hot || n.groups.length > 0) continue;
    const by = n.floor <= slack ? watcher(n) : undefined;
    if (by) leaned.add(by);
    else fill(n, Math.max(n.floor, slack + 1), false);
  }
  for (const n of holds) if (!n.hot && n.groups.length > 0) fill(n, n.floor, false);
  // (the reserve carries the uncertainty: it is set aside before anything is raised above its floor, and gives to nobody)
  fill(reserve, reserve.want, false);
  // ATTACK AND DEFENCE IN ONE JUDGEMENT. An attacked stretch must have its hold less what the reserve can bring; if
  // that and the main effort cannot both be had, the effort goes first when what it pins at its entry (the enemy's
  // groups there cannot threaten elsewhere) and the initiative outweigh the hold it leaves uncovered.
  const must = (n: Need): number => Math.max(n.floor, n.want - reserve.got);
  const mustAll = holds.reduce((x, n) => x + (n.hot ? Math.max(0, must(n) - n.got) : 0), 0);
  const leastAll = firstNeeds.reduce((x, n) => x + (n.fixed ? 0 : n.least ?? 0), 0);
  // (what can really be had: the free groups, and of the quiet stretches the groups beyond the first, or the only one where a neighbour watches)
  const spareNow = left.reduce((x, g) => x + w(g), 0) + holds.reduce((x, n) => x + (n.hot || !n.donor ? 0 : n.groups.length > 1 ? n.got - w(n.groups[0]) : n.groups.length === 1 && spare(n) ? n.got : 0), 0);
  const attackFirst = leastAll > 0 && spareNow < mustAll + leastAll && spareNow >= leastAll && firstNeeds.reduce((x, n) => x + (n.least ?? 0) / FORCE.minRatio, 0) * FORCE.pinValue + meanGroup * FORCE.initiative >= mustAll - (spareNow - leastAll);
  const hotMust = (): void => { for (const n of holds) if (n.hot) fill(n, must(n), true, true); };
  if (!attackFirst) hotMust();
  for (const n of firstNeeds) if (!n.fixed) fill(n, n.want, true);
  if (attackFirst) hotMust();
  if (!assault) for (const n of blocks) fill(n, n.want, true);
  if (reduce) fill(reduce, reduce.want, false);
  for (const n of holds) if (n.hot) fill(n, n.want, false, true);
  // (the stretches the player named are held in full before risk is taken elsewhere, nearest first)
  for (const id of inp.prefer?.stretches ?? []) { const n = holds.find((h) => h.stretch === id); if (n && !n.hot) fill(n, n.want, true, true); }
  if (assault) for (const n of blocks) fill(n, n.want, false);
  for (const n of takes) fill(n, n.want, false);
  if (second) fill(second, second.want, false);
  for (const n of holds) if (!n.hot) fill(n, n.want, false);
  const rest = needs.find((n) => n.open) ?? reserve;
  for (const g of left.splice(0)) give(rest, g);

  // an operation whose arms cannot all be given their least is not begun: the next best option, or none
  if (op && assault && op.since === inp.now && firstNeeds.some((n) => n.got < n.least!)) {
    m.op = null;
    const again = planForce({ ...inp, events: [], options: inp.options.filter((o) => o.id !== op.option.id) }, m);
    const mine = `#${op.option.id} its first echelon cannot be found: ${firstNeeds.map((n) => `${Math.round(n.got)} of ${Math.round(n.least!)}`).join(', ')}`;
    return { ...again, refused: [...refused, mine, ...again.refused], idle: again.main ? '' : 'no force' };
  }
  if (op && assault && !op.first) { op.force = firstNeeds.reduce((x, n) => x + n.got, 0); op.first = firstNeeds.map((n) => ids(n)); op.areas = firstNeeds.map((n) => n.area); op.facings = firstNeeds.map((n) => n.facing); for (const n of firstNeeds) n.fixed = true; }

  // WHEN THE ASSAULT GOES: one flag for the groups that attack side by side. It is given when all of them stand ready,
  // or one of them is stuck (the others must not wait for it for ever); with guns behind the lead arm, when the
  // preparation is over as well. Gone stays gone.
  const lead = firstNeeds.find((n) => n.groups.length > 0);
  for (const n of firstNeeds) {
    if (n.groups.length === 0) continue;
    const up = !!op?.judgedReady || n.groups.every((g) => g.state === 'ready' || g.state === 'engaged' || g.state === 'done') || n.groups.some((g) => g.state === 'blocked');
    let fired = true;
    if (n === lead && guns.length > 0) {
      const prep = inp.preparation?.(ids(n)[0]) ?? 'none';
      // ('none' before the guns were told: they have not looked yet; after: they fire nothing for it)
      fired = prep === 'over' || (prep === 'none' && guns.some((g) => (m.given[g.id] ?? '') === `support:${g.id}:${n.key}`));
    }
    if (up && fired) m.went[n.key] = true;
    n.go = !!m.went[n.key];
  }

  // THE COUNTER-ATTACK: on a break-in the reserve attacks into it when it is strong enough; else it relieves a cut group
  if (inp.counter && !inp.counter.relief) {
    const struck = reserve.groups.length > 0 && reserve.got >= inp.counter.enemy * FORCE.counterRatio;
    const why = struck ? 'struck' : reserve.groups.length === 0 ? 'no reserve' : `outweighed: reserve ${Math.round(reserve.got)} < ${FORCE.counterRatio} x ${Math.round(inp.counter.enemy)}`;
    m.counterLooks = (m.counterLooks ?? 0) + 1;
    if (struck) m.counterStruck = (m.counterStruck ?? 0) + 1;
    (m.counterLog ??= []).push({ at: inp.now, enemy: Math.round(inp.counter.enemy), reserve: Math.round(reserve.got), struck, why });
    if (m.counterLog.length > 16) m.counterLog.shift();
  }
  if (inp.counter && reserve.groups.length > 0 && reserve.got >= inp.counter.enemy * FORCE.counterRatio) {
    const c = inp.counter;
    // (as much of the reserve as the blow needs, the nearest first; the rest stays the reserve)
    const near = [...reserve.groups].sort((p, q) => dist(p.centre, c.pos) - dist(q.centre, c.pos) || p.id - q.id);
    const strike: BattleGroup[] = [];
    let sum = 0;
    for (const g of near) { if (sum >= c.enemy * FORCE.counterRatio) break; strike.push(g); sum += w(g); }
    const blow: Need = strike.length === reserve.groups.length ? reserve : { ...reserve, key: 'counter', groups: strike, got: sum, want: sum, open: false };
    if (blow !== reserve) { reserve.groups = reserve.groups.filter((g) => !strike.includes(g)); reserve.got -= sum; needs.push(blow); }
    blow.kind = 'attack';
    blow.level = 2;
    blow.axis = [{ ...resAt }, { ...c.pos }];
    blow.area = { a: { ...c.pos }, b: { ...c.pos }, depthM: 300 };
    blow.facing = Math.atan2(c.pos.z - resAt.z, c.pos.x - resAt.x);
    blow.why = c.relief ? 'plan.relief' : 'plan.counter';
  }

  // the risk taken, and the holding attacks beside the entry
  const risk = new Map<number, number>();
  for (const n of holds) {
    const r = Math.max(0, n.want - n.got);
    risk.set(n.stretch!, r);
    if (r > slack && n.want > 0) n.why = `plan.hold.risk:${(r / n.want).toFixed(1)}`;
  }
  for (const s of entries) if (assault) risk.set(s.id, 0);
  if (op && assault) {
    for (const n of holds) {
      if (n.hot || n.groups.length === 0 || n.got < n.want - slack || !entries.some((s) => beside(s.area, n.area))) continue;
      const c = mid(n.area);
      n.kind = 'pin';
      n.level = 0;
      n.opId = op.option.id;
      n.axis = [c, { x: c.x + Math.cos(n.facing) * FORCE.pinM, z: c.z + Math.sin(n.facing) * FORCE.pinM }];
      n.why = 'plan.pin';
    }
  }

  // (at most one group screens: an empty stretch beside one that has two groups gets the nearer of them)
  for (const n of holds) {
    if (n.groups.length > 0) continue;
    const rich = holds.find((e) => e.groups.length > 1 && beside(e.area, n.area));
    const g = rich ? cheapest(rich.groups, n) : null;
    if (rich && g && rich.got - w(g) >= rich.want - slack) { takeFrom(rich, g); give(n, g); }
  }
  // no stretch without an owner: an uncovered one widens the nearest covered one, as a screen
  const widened = new Map<Need, Area>();
  for (const n of holds) {
    if (n.groups.length > 0) continue;
    const near = holds.filter((x) => x.groups.length === 1 && x.kind === 'hold').sort((p, q) => dist(mid(p.area), mid(n.area)) - dist(mid(q.area), mid(n.area)) || p.key.localeCompare(q.key))[0];
    if (!near) continue;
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
    for (const g of n.groups) { tasks.set(g.id, t); m.given[g.id] = n.key; why.set(g.id, wide ? 'plan.screen' : n.why); }
  }
  for (const g of fighting) {
    if (tasks.has(g.id)) continue;
    // (by its own state: a spent group refits where it stands, a cut one breaks out toward the nearest stretch of ours)
    const cut = g.state === 'cut';
    const home = cut ? at(g.centre) : null;
    const area: Area = home ? home.area : { a: { ...g.centre }, b: { ...g.centre }, depthM: 200 };
    keyed.push([g, cut ? `breakout:${g.id}` : `refit:${g.id}`, need({ key: '', kind: cut ? 'breakout' : 'reserve', area, facing: home?.facing ?? 0, level: cut ? 3 : 0, why: cut ? 'plan.breakout' : 'plan.refit' })]);
  }
  // the guns support the main effort, else the most threatened stretch; their area is where they stand to fire (groupFires.firingArea)
  for (const g of guns) {
    const what = lead ?? holds.find((n) => n.hot && n.groups.length > 0) ?? holds.find((n) => n.groups.length > 0);
    const supported = what ? tasks.get(what.groups[0].id) : undefined;
    const area = supported && inp.firingArea ? inp.firingArea(supported, g) : { a: { ...g.centre }, b: { ...g.centre }, depthM: 200 };
    keyed.push([g, what ? `support:${g.id}:${what.key}` : `support:${g.id}`, need({ key: '', kind: 'support', area, facing: what?.facing ?? 0, level: what?.level ?? 0, opId: what?.opId, supports: what ? ids(what)[0] : undefined, why: 'plan.support' })]);
  }
  for (const [g, key, n] of keyed) { tasks.set(g.id, taskOf(m, key, n)); m.given[g.id] = key; why.set(g.id, n.why); }
  for (const id of Object.keys(m.given).map(Number)) if (!tasks.has(id) || tasks.get(id)!.byPlayer) delete m.given[id];
  const refill = new Map<number, number>();
  for (const [id, t] of tasks) refill.set(id, t.byPlayer ? 1 : t.kind === 'attack' && t.level >= 2 ? FORCE.refillMain : t.kind === 'exploit' || ((t.kind === 'hold' || t.kind === 'block') && t.level >= 2) ? FORCE.refillHot : t.kind === 'garrison' ? FORCE.refillGuard : 1);
  const main = op ? { option: op.option, phase: op.phase, ratio: firstNeeds.map((n, k) => n.got / (enemyOf(op.option, k) * mul(op.option))), first: firstNeeds.map((n) => ids(n)), second: second ? ids(second) : [], entries: entries.map((s) => s.id) } : null;
  return { tasks, main, reserve: ids(reserve), risk, why, refill, refused, idle: main ? '' : idle };
}

/** The task of a need: the same number while it is the same task; its revision counts up when its area, kind or supported group changed. `go` is a flag: it does not. */
function taskOf(m: PlanMemory, key: string, n: Need): GroupTask {
  const old = m.tasks[key];
  // (the same area: its ends moved little, or — a stretch that follows the cut of the line — the new ground lies along the old for most of its length)
  const lenNew = dist(n.area.a, n.area.b);
  const along = !!old && lenNew > 1 && (n.kind === 'hold' || n.kind === 'screen' || n.kind === 'pin') && shared({ a: n.area.a, b: n.area.b, facing: 0 }, { a: old.a, b: old.b, facing: 0 }) >= lenNew * FORCE.sameShare && dist(old.a, old.b) <= lenNew / FORCE.sameShare;
  const moved = !old || (!along && (dist(old.a, n.area.a) > FORCE.sameAreaM || dist(old.b, n.area.b) > FORCE.sameAreaM));
  const sig = `${n.kind}:${n.supports ?? ''}`;
  const rec = !old ? { id: m.seq++, revision: 1, a: { ...n.area.a }, b: { ...n.area.b }, sig } : moved || old.sig !== sig ? { id: old.id, revision: old.revision + 1, a: moved ? { ...n.area.a } : old.a, b: moved ? { ...n.area.b } : old.b, sig } : old;
  m.tasks[key] = rec;
  // (an area that only trembled is given as it was: those below compare revisions, not coordinates)
  return { id: rec.id, kind: n.kind, area: { a: rec.a, b: rec.b, depthM: n.area.depthM }, facing: n.facing, ...(n.axis ? { axis: n.axis } : {}), ...(n.opId !== undefined ? { opId: n.opId } : {}), ...(n.echelon !== undefined ? { echelon: n.echelon } : {}), ...(n.go !== undefined ? { go: n.go } : {}), ...(n.supports !== undefined ? { supports: n.supports } : {}), ...(n.fallback && (n.kind === 'hold' || n.kind === 'screen') ? { fallback: n.fallback } : {}), level: n.level, byPlayer: false, revision: rec.revision };
}

/** Writes the table into the groups; a player's task is never written over. Returns how many tasks changed (`go` alone is not a change of task). */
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
