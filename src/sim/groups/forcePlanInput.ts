import { BODY_UNITS } from '../commandTable';
import { fullValue, isCommander } from '../formulas';
import { homeGrowM } from '../capitalSize';
import { allyGround, partnersSide, sparedGround, startsAbroad } from '../pactGround';
import { commonEnemy, spares } from '../pactRules';
import { LANE_M } from './ownSectors';
import { fireShare, isDry } from './groupAmmo';
import { directivePrefer } from './directiveInput';
import { legNow } from './campaignGoal';
import { goalNow, goalOffers, legsTo, stepLook, type GoalSight } from './campaignInput';
import { leading, nameDirective } from './directiveName';
import { createDefenceBoard, threatsOf } from '../defenceTable';
import { inPoly, trappedIn } from '../envelop';
import { paceOf } from './arrive';
import { pincerShapes, type PincerFoe } from './pincer';
import { pocketClosed, POCKET_CLOSED, ringOfArms } from './pocketClosed';
import { denyRadii } from '../supplyField';
import { AXES } from '../sectorAxis';
import { shifted } from '../sectorContact';
import { lookSectors, sectorsOf, type Sector } from '../sectors';
import { hostileMask } from '../spatial';
import { FIRE } from '../fireTable';
import { strengthAt, unitValue } from '../strength';
import type { Faction, Objective, Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { groupsOf, GROUPS, isBattery, slotOf } from './battleGroups';
import type { Area, BattleGroup, Level } from './contracts';
import { firingGround, gunsWay, preparationOf } from './groupFires';
import { GROUP_EXEC, inArea, worldView } from './groupExec';
import { planStyle } from '../template';
import { contractLine, insideLine, layOnLine } from './contractLine';
import { giveAnswer, newAnswer, type DirectiveAnswer } from './directiveAnswer';
import { tellPlan } from './handOver';
import { newRaidMemory, raidInput } from './raidInput';
import { siegeRing } from './siegeRing';
import { wayTo } from './wayTo';
import { stretchRaces } from './raceInput';
import { raceAlarm, raceGap, type Arrival, type Race, type RaceSight } from './stretchRace';
import { bodiesOn, keepEntered, onGround, type Entered, type EnteredSight } from './enteredGround';
import { knownFoes } from '../knownFoes';
import { FORMATION } from '../formationTable';
import { corridorOf, FORCE, type BodyBefore, newPlanMemory, planForce, type ForcePlan, type OpOption, type PlanInput, type PlanMemory, type Stretch } from './forcePlan';
import { matchStretches, newStretchBook, type StretchEvent } from './stretches';

/**
 * 6.0 THE FORCE PLAN IN THE WORLD: builds planForce's input from the pure judgement that exists (the cut of the line,
 * the contact, the confirmed threats, the objectives, the superiority, the envelopment's geometry) and writes the
 * table into the register. It touches no unit.
 *
 *   THE LOOK       sectors.lookSectors: cut, contact, threats, without the dealing.
 *   THE STRETCHES  lasting (stretches.ts): each new cut is matched to them by the ground shared.
 *   THE ENEMY      a ledger, changed by events: a unit is entered when it is first known near a stretch, struck when
 *                  it is destroyed or no longer known, moved when another stretch is nearer. What he can bring to a
 *                  stretch in time: what is entered there.
 *   FLOOR / HOLD   floor: the screen the sector's cut asks for. hold: where a body has come in, against what came in,
 *                  never less than the floor. Who stands before the line threatens it and raises no hold.
 *   THE OPTIONS    an enemy place within reach of a stretch that is not threatened (entry: the nearest); and
 *                  the pincers round a body of his line (pincer.pincerShapes). The operation under way
 *                  stays offered while its reason stands: the place is the enemy's, the ring holds somebody.
 * The memory is on the faction (`f.forcePlan`) and travels in the save.
 */
export const FORCE_IN = {
  /** A stretch's ground behind its line (m). */
  depthM: 250,
  /** Options offered: the best this many by worth. */
  options: 6,
  /** An enemy unit is entered at a stretch within this of it (m); of what is entered beside a stretch this share can come in time. */
  enemyReachM: 1200,
  /** A clearing force is done with a place when nobody known stands within this of it (m; the depth of its area, forcePlan `reduce`). */
  clearM: 300,
  /** Pincers offered: the best this many by worth. */
  pincers: 3,
  /** A way over the ground is this much longer than the straight one (measured over the marches of two wars: median 1.14). */
  wayShare: 1.15,
  /** A river on the way: the option is worth this much less (m of way). */
  riverCostM: 400,
  /** A place a third hostile side is as near to as we are costs this much way (m) per such side; what an owner has opposite us counts this share of the entry's own enemy cost. */
  contestCostM: 1500,
  ownerShare: 0.25,
  /** A place is defended by what is known to stand AT it: within this (m), the ground of a take task. Men passing by, or racing for it, do not defend it. */
  takeAtM: 150,
  /** The ground of the command post (m). Who stands AT the capital, his or ours, stands within this and its suburbs (`homeM`). */
  homeDepthM: 300,
  /** A group that is told to go to the post has set out after this long (s). */
  setOutS: 30,
  /** The price of an entry (see `price`). */
  entryM: 400,
  /** An enemy place with less than this share of a mean group's worth near it is not an operation: one group takes it. */
  emptyShare: 0.5,
  /** The ring's ground (m). */
  ringDepthM: 150,
};
const KNOWN: Unit[] = [];
/** A pincer's number: this, and the first stretch its body stands before. */
const PINCER_ID = 100000;
const CAPITAL_ID = 200000;
const FORWARD_ID = 300000;

const last = new WeakMap<Faction, ForcePlan>();
/** The last table of the side (traces, the HUD). Derived: not saved. */
export const forcePlanOf = (f: Faction): ForcePlan | null => last.get(f) ?? null;
const toSeg = (p: V2, a: Area): number => {
  return segM(segOf(a.a, a.b), p.x, p.z);
};
/** A stretch or a way measured once, for the many places held against it in one look (plain numbers: these loops make nothing). */
interface Seg { readonly ax: number; readonly az: number; readonly dx: number; readonly dz: number; readonly len: number }
const segOf = (a: V2, b: V2): Seg => ({ ax: a.x, az: a.z, dx: b.x - a.x, dz: b.z - a.z, len: dist(a, b) });
function segM(s: Seg, x: number, z: number): number {
  let ex = x - s.ax;
  let ez = z - s.az;
  if (s.len >= 1) {
    const t = Math.max(0, Math.min(1, (ex * s.dx + ez * s.dz) / (s.len * s.len)));
    ex = x - (s.ax + s.dx * t);
    ez = z - (s.az + s.dz * t);
  }
  return Math.sqrt(ex * ex + ez * ez);
}
/** Which of them is nearest to the place and within `m` (-1: none). */
function nearestSeg(segs: readonly Seg[], x: number, z: number, m: number): number {
  let at = -1;
  for (let i = 0; i < segs.length; i++) { const d = segM(segs[i], x, z); if (d < m - 1e-6) { m = d; at = i; } }
  return at;
}

/** The place on a stretch nearest to `p`. */
const toOn = (p: V2, a: Area): V2 => {
  const l2 = Math.max(1e-6, (a.b.x - a.a.x) ** 2 + (a.b.z - a.a.z) ** 2);
  const t = Math.max(0, Math.min(1, ((p.x - a.a.x) * (a.b.x - a.a.x) + (p.z - a.a.z) * (a.b.z - a.a.z)) / l2));
  return { x: a.a.x + (a.b.x - a.a.x) * t, z: a.a.z + (a.b.z - a.a.z) * t };
};

/** From where the capital is threatened (rad): the middle of those the alarm stands for, by worth. */
function homeBearing(c: V2, body: readonly { pos: V2; worth: number }[]): number | null {
  let x = 0;
  let z = 0;
  for (const r of body) {
    const d = Math.max(1, dist(r.pos, c));
    x += ((r.pos.x - c.x) / d) * r.worth;
    z += ((r.pos.z - c.z) / d) * r.worth;
  }
  return x === 0 && z === 0 ? null : Math.atan2(z, x);
}

/** An enemy unit as the home alarm reads it. `t`: seconds until it can be at the capital as it goes now, no line of ours between; null: it does not come. `gone`: seen turned away, or the line lies between again. */
export type HomeSight = RaceSight;
/** IS THE CAPITAL THREATENED (pure): a body (`units` or more) that is stronger than all who can be there before it. `ours`: our groups, when each can be at the capital. */
export const homeRace = (his: readonly HomeSight[], ours: readonly { t: number; worth: number }[], units: number): boolean => raceGap(his.filter((u): u is HomeSight & { t: number } => u.t !== null), ours, units) > 0;
/**
 * FEWER THAN A BODY, AND THE POST CANNOT HOLD AGAINST THEM (pure): the first of those who come (at most one less than a body), when they outweigh what
 * stands at the post at this moment (`there`). Nobody sets out by himself for so few: two squads that walk in where nobody stands win the war as well as
 * twenty. They fetch a holder for the post and are no attack on the capital (stretchRace.raceAlarm: `few`), and not before he has to set out: `help`,
 * the seconds the soonest of ours needs to the post. (Somebody two kilometres off always happens to face the capital: a group stood at the post nearly all of a war)
 */
export function homeFew(his: readonly HomeSight[], there: number, units: number, help: number): number[] {
  const come = his.filter((u) => u.t !== null && u.t <= help).sort((p, q) => p.t! - q.t! || p.id - q.id).slice(0, units - 1);
  return come.reduce((n, u) => n + u.worth, 0) > there ? come.map((u) => u.id) : [];
}

const ALLY_SECTOR = 10000;
/**
 * The line the plan works from: the side's own. A member of a pact whose line does not reach the common enemy, or who has none left (allies all
 * round), works from its allies' line opposite him as well, over their ground: else no effort against him is ever offered.
 */
function planLine(world: World, f: Faction): readonly Sector[] {
  const own = sectorsOf(f) as readonly Sector[];
  const foe = commonEnemy(world, f.id);
  if (foe < 0) return own;
  const his = [world.hqPos(foe), ...world.objectives.filter((o) => o.owner === foe).map((o) => o.pos)];
  const reaches = (s: Sector): boolean => his.some((p) => dist(p, s.standMid) <= AXES.targetMaxM);
  if (own.some(reaches)) return own;
  // (ways in for our efforts, not ground of ours: nothing of it is held, counted as lost, or won back: `abroad`. Numbers of their own, so that
  // a threat to our stretch 3 is none to an ally's)
  return own.concat(world.pacts!.pact!.members.filter((a) => a !== f.id).flatMap((a) => (sectorsOf(world.factions[a]) as readonly Sector[]).filter(reaches).map((s) => ({ ...s, id: (a + 1) * ALLY_SECTOR + s.id }))));
}

/** `prep`: how the fires for the attack of a group stand (groupFires.preparationOf; the staff was told with the look). */
export function forceInput(world: World, f: Faction, m: PlanMemory = (f.forcePlan ??= newPlanMemory()), prep: (id: number) => ReturnType<typeof preparationOf> = (id) => preparationOf(world, id)): PlanInput {
  const groups = groupsOf(world, f.id);
  const worthOf = new Map<number, number>();
  let units = 0;
  let value = 0;
  const force: Unit[] = [];
  for (const g of groups) {
    let v = 0;
    for (const id of g.members) {
      const u = world.units.get(id);
      if (!u || u.hp <= 0) continue;
      v += unitValue(u) * fireShare(world, u); // (who has no round left attacks nobody and holds nothing: groupAmmo.ts)
      units++;
      if (!g.task?.byPlayer && !g.sea && (g.kind === 'infantry' || g.kind === 'armour')) force.push(u);
    }
    worthOf.set(g.id, v);
    value += v;
  }
  const mean = units > 0 ? value / units : 1;

  // the stretches: the sectors' cut, matched to the lasting ones
  const sectors = planLine(world, f);
  const abroad = (i: number): boolean => sectors[i].id >= ALLY_SECTOR;
  const book = (m.book ??= newStretchBook());
  const { ids, events } = matchStretches(book, sectors.map((s) => ({ a: shifted(s, s.a), b: shifted(s, s.b), facing: s.facing })));
  const areas = sectors.map((s) => ({ a: shifted(s, s.a), b: shifted(s, s.b), depthM: FORCE_IN.depthM }));
  const lineSegs = areas.map((a) => segOf(a.a, a.b));
  const hot = new Map<number, Level>();
  // (the forecast: a confirmed body on the march toward the line threatens its stretches before it is there)
  // THREE DIFFERENT THINGS. ATTACKED: a body stands on ground he entered there (`bodyAt`, below): only this raises its hold before an operation.
  // THREATENED: a confirmed body is on its way to it, or in contact with it: this moves the reserve closer and nothing else. POSSIBLE: floors.
  // (ONCE PER ENEMY: a body is inside at ONE stretch, the one its units are entered at.)
  for (const t of threatsOf(f)) {
    for (const id of t.sectors) hot.set(id, Math.max(hot.get(id) ?? 0, t.level) as Level);
  }

  // the enemy ledger: entered, struck and moved by events
  const led = (m.enemyAt ??= {});
  for (const e of events as readonly StretchEvent[]) if (e.kind === 'merge') for (const k of Object.keys(led)) if (led[Number(k)].s === e.from) led[Number(k)].s = e.into;
  // (an entry goes by an EVENT: the unit is dead, or the place it was last seen at is in sight and it is not there.
  // The end of sight alone strikes nothing: what went out of view is still where it was, as far as we know.)
  // (WHERE HE IS KNOWN TO BE is one thing for the line, the threats, this ledger and the home alarm: knownFoes.ts. "In sight" is by sight
  // lines and cover there: a unit in a wood, or behind a ridge, is not gone because the wood is within somebody's radius.)
  const known = knownFoes(world, f, (f.command.defence ??= createDefenceBoard()));
  const seen = new Set<number>();
  const wasFar = new Set(m.far ?? []);
  const far: number[] = m.far = [];
  const stoodAt = new Map<number, V2>(); // (where each of them was at the last look)
  for (const [k, r] of Object.entries(led)) if (r.p) stoodAt.set(Number(k), r.p);
  for (const k of Object.keys(led).map(Number)) {
    const u = world.units.get(k);
    const e = known[k];
    if (u && e && !world.knows(f.id, u) && ids.includes(led[k].s)) { seen.add(k); led[k].p = { x: e.x, z: e.z }; }
  }
  for (const u of world.aliveUnits) {
    if (u.hp <= 0 || u.primary === null || !world.isHostile(f.id, u.owner) || !world.knows(f.id, u)) continue;
    const at = nearestSeg(lineSegs, u.pos.x, u.pos.z, FORCE_IN.enemyReachM);
    if (at < 0) { far.push(u.id); continue; }
    seen.add(u.id);
    const rec = led[u.id];
    if (!rec) led[u.id] = { s: ids[at], v: fullValue(u.def), armour: slotOf(u) === 'tank', p: { x: u.pos.x, z: u.pos.z } };
    else { rec.s = ids[at]; rec.p = { x: u.pos.x, z: u.pos.z }; }
  }
  for (const k of Object.keys(led)) if (!seen.has(Number(k))) delete led[Number(k)];
  const entered = new Map<number, number>();
  const armour = new Set<number>();
  for (const r of Object.values(led)) { entered.set(r.s, (entered.get(r.s) ?? 0) + r.v); if (r.armour) armour.add(r.s); }
  const beside = (p: Area, q: Area): boolean => Math.min(dist(p.a, q.a), dist(p.a, q.b), dist(p.b, q.a), dist(p.b, q.b)) <= FORCE.besideM;
  // (THE ENEMY IS A BUDGET TOO: every unit of his is entered at ONE stretch, so the holds together never ask for more than his real force can)
  const enemyAt = (i: number): number => entered.get(ids[i]) ?? 0;
  // HOME: the capital is a stretch of its own (nothing behind it); who is at it or on his way to it is judged below.
  let homeComing = false;
  let homeNow: readonly HomeSight[] = [];
  /** How far a place lies before our line (m; negative: behind it), at the stretch nearest to it; null: no stretch within reach. */
  const beforeLine = (p: V2): number | null => {
    const i = nearestSeg(lineSegs, p.x, p.z, FORCE_IN.enemyReachM);
    if (i < 0) return null;
    const a = areas[i];
    const len2 = Math.max(1e-6, (a.b.x - a.a.x) ** 2 + (a.b.z - a.a.z) ** 2);
    const t = Math.max(0, Math.min(1, ((p.x - a.a.x) * (a.b.x - a.a.x) + (p.z - a.a.z) * (a.b.z - a.a.z)) / len2));
    const facing = sectors[i].facing;
    return (p.x - a.a.x - (a.b.x - a.a.x) * t) * Math.cos(facing) + (p.z - a.a.z - (a.b.z - a.a.z) * t) * Math.sin(facing);
  };
  // (only a stretch that is truly held pins what stands opposite it: one that lies in the sector of a group of ours)
  const heldNow = new Set(m.held ?? []);
  const tempo = world.data.rules.proposed_defaults.tempo_move_multiplier ?? 1;
  // WHEN IS A GROUP THERE: over the ground, at the pace of its slowest member (one reckoning for the whole plan).
  const paceBy = new Map<number, number>();
  const arrive = (g: BattleGroup, to: V2): number => {
    let v = paceBy.get(g.id);
    if (v === undefined) paceBy.set(g.id, v = paceOf(g.kind, Math.min(50, ...g.members.map((id) => world.units.get(id)).filter((u): u is Unit => !!u && u.hp > 0).map((u) => u.def.speed)), tempo));
    return (dist(g.centre, to) * FORCE_IN.wayShare) / v;
  };
  /** Seconds until somebody who goes on as he goes now is within `wide` of the way; null: he does not come to it. */
  const meets = (p: V2, cx: number, cz: number, d0: number, seg: Seg, way: Area, wide: number, mps: number): number | null => {
    // (`d0`: how far he is from it now. As far as he is from it, so far he can go and not come to it: the steps before that are not looked at.
    // Once a step takes him away from it every later one does: it lies on one side of him)
    let was = d0;
    let not = d0 - wide - 1e-3;
    for (let m = wide / 2; m <= d0 + seg.len; m += wide / 2) {
      if (m < not) continue;
      const d = segM(seg, p.x + cx * m, p.z + cz * m);
      if (d <= wide) return m <= Math.max(dist(p, way.a), dist(p, way.b)) ? (m * FORCE_IN.wayShare) / mps : null;
      if (d > was + 1e-6) return null;
      was = d;
      not = m + d - wide - 1e-3;
    }
    return null;
  };
  const hqAt = world.hqPos(f.id);
  const homeM = FORCE_IN.homeDepthM + homeGrowM(world, f.id);
  const capital: Area = { a: hqAt, b: hqAt, depthM: 0 };
  const capitalSeg = segOf(hqAt, hqAt);
  /** No stretch of ours that is held lies across the straight way from there to the capital. */
  const side = (p: V2, q: V2, r: V2): number => (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
  const across = (p: V2, a: Area): boolean => side(p, hqAt, a.a) * side(p, hqAt, a.b) < 0 && side(a.a, a.b, p) * side(a.a, a.b, hqAt) < 0;
  const open = (p: V2): boolean => !areas.some((a, i) => heldNow.has(ids[i]) && across(p, a));
  // THE CAPITAL IS THREATENED WHEN A BODY THAT COULD TAKE IT CAN BE THERE BEFORE HELP: he stands at it, or marches to it and no stretch of ours will stop him
  // on his way, and at his coming more of him is there than of us. (It was a radius of 900 m behind the line's geometry: on
  // the map whose capitals lie 950 m apart the neighbours in their own bases were in it, 190 to 250 men, the hold 18,000, and three
  // quarters of the army stood in the town all game.) IT ENDS BY AN EVENT: it stands for the units it was raised for, not for who comes later (stretchRace.raceAlarm);
  // a unit goes when it is dead, seen turned away, before our line again, or its last place is in sight and it is not there.
  {
    const was = m.homeBody ?? {};
    const now: HomeSight[] = [];
    // (WHO IS THROUGH: in the suburbs, or with no stretch between him and the capital, or on his way to one whose race nobody of ours wins. Any other man
    // before the line runs for the stretch his way meets, and that race is the stretch's. Of the hundreds on the march two kilometres off thirty always
    // happen to face the capital: they rang the alarm and went elsewhere. Whom the alarm counts already goes from it by its own events alone)
    const lostTo = new Set((m.raceOpen ?? []).flatMap((s) => Object.keys(m.raceBody?.[s] ?? {}).map(Number)));
    const through = (u: Unit, d: number): boolean => d <= homeM || !!was[u.id] || lostTo.has(u.id) || !areas.some((a) => across(u.pos, a));
    const mpsOfHim = (u: Unit): number => Math.max(0.1, paceOf(u.def.kind === 'vehicle' ? 'armour' : 'infantry', u.def.speed, tempo));
    for (const u of world.aliveUnits) {
      if (u.hp <= 0 || u.primary === null || isCommander(u.def) || !world.isHostile(f.id, u.owner)) continue;
      if (world.knows(f.id, u)) {
        const way = open(u.pos);
        const d = dist(u.pos, hqAt);
        const mps = mpsOfHim(u);
        // (at the post, standing in the suburbs, or on the march to the post; who marches off through the suburbs is going)
        const comes = way && (d <= FORCE_IN.homeDepthM || (u.moving ? through(u, d) && meets(u.pos, Math.cos(u.heading), Math.sin(u.heading), d, capitalSeg, capital, FORCE_IN.homeDepthM, mps) !== null : d <= homeM));
        now.push({ id: u.id, pos: { ...u.pos }, t: comes ? (d * FORCE_IN.wayShare) / mps : null, worth: fullValue(u.def), gone: !way || (u.moving && !comes) });
      } else if (was[u.id] && known[u.id]) now.push({ id: u.id, pos: { x: known[u.id].x, z: known[u.id].z }, t: null, worth: was[u.id].worth });
    }
    // (who can help: whoever is not held where he is by a fight, or stands at the capital already)
    // (… or, whatever it is, at the post itself. Raiders come for a siege alone, guns and guards for nothing, and the player's groups go where he says:
    // counted as help, they kept the alarm from ringing)
    const comes = (g: BattleGroup): boolean => (g.kind === 'infantry' || g.kind === 'armour') && !g.task?.byPlayer && !g.sea;
    const near = groups.filter((g) => dist(g.centre, hqAt) <= FORCE_IN.homeDepthM || (comes(g) && (dist(g.centre, hqAt) <= homeM || (g.state !== 'engaged' && g.state !== 'cut' && g.state !== 'spent'))));
    const lost = (by: readonly BattleGroup[]): boolean => homeRace(now, by.map((g) => ({ t: arrive(g, hqAt), worth: worthOf.get(g.id) ?? 0 })), BODY_UNITS);
    let there = 0; // (what stands in the circle of the command post, able to fight)
    for (const u of world.unitsOf(f.id)) if (u.hp > 0 && u.primary !== null && !isCommander(u.def) && !u.routing && dist(u.pos, hqAt) <= world.data.rules.victory.command_radius_m) there += fullValue(u.def);
    // (the soonest whom the plan can send: not guns, guards and raiders, nor who is in a fight. Nor who has been fetched for them: counted, he sent himself away again on the way)
    const help = FORCE_IN.setOutS + Math.min(Infinity, ...near.filter((g) => comes(g) && g.state !== 'engaged' && g.state !== 'blocked' && g.state !== 'cut' && g.state !== 'spent' && m.given[g.id] !== 'hold:-1').map((g) => arrive(g, hqAt)));
    // (one of the few who has halted, or is out of sight, where he could not be at the post before ours any more: he is one again when he goes on from nearer)
    for (let i = 0; i < now.length; i++) {
      const u = now[i];
      const him = was[u.id]?.few && u.t === null ? world.units.get(u.id) : undefined;
      if (him && (dist(u.pos, hqAt) * FORCE_IN.wayShare) / mpsOfHim(him) > help) now[i] = { ...u, gone: true };
    }
    m.homeBody = raceAlarm(was, now, lost(near), homeFew(now, there, BODY_UNITS, help));
    homeNow = now;
    // (the reserve is placed for it when it is the reserve that wins this race: without it he would be there first)
    homeComing = lost(near.filter((g) => m.given[g.id] !== 'reserve' && m.given[g.id] !== 'hold:-1'));
  }
  // THE RACE FOR EACH STRETCH, and for the capital as one more (stretchRace.ts, raceInput.ts): who is there first, before he is inside.
  const run = stretchRaces(world, f.id, m.raceBody ?? {}, {
    ids, areas, known, groups, given: m.given, worth: (g) => worthOf.get(g.id) ?? 0, arrive,
    meets: (p, cos, sin, i, off, wide, mps) => meets(p, cos, sin, off, lineSegs[i], areas[i], wide, mps), off: (p, i) => segM(lineSegs[i], p.x, p.z),
    pace: (u) => Math.max(0.1, paceOf(u.def.kind === 'vehicle' ? 'armour' : 'infantry', u.def.speed, tempo)), wayShare: FORCE_IN.wayShare, units: BODY_UNITS,
  });
  m.raceBody = run.body;
  // (whom the reserve sent goes with the race when his men run for another stretch, or the line was cut anew)
  for (const g of Object.keys(m.sent ?? {}).map(Number)) { const to = run.follows[m.sent![g]]; if (to !== undefined) { m.sent![g] = to; if (m.given[g]?.startsWith('meet:')) m.given[g] = `meet:${to}`; } }
  const races: Race[] = run.races;
  if (Object.keys(m.homeBody).length > 0 || homeComing) races.push({ stretch: -1, comes: homeNow.filter((u) => u.t !== null).map((u) => ({ t: u.t!, worth: u.worth })), worth: Object.values(m.homeBody).reduce((n, u) => n + u.worth, 0) });
  const garrison = groups.reduce((n, g) => n + (g.task?.kind === 'garrison' && dist(g.centre, hqAt) <= homeM ? worthOf.get(g.id) ?? 0 : 0), 0);
  const alarm = Object.values(m.homeBody);
  const alarmW = alarm.reduce((n, r) => n + r.worth, 0);
  // (its hold is what the alarm stands for, less the garrison. Who comes and is met in time by who is near places the reserve and raises no hold)
  // (THE ALERT, which stops building, research and raids, is the race's alone: a few men who come fetch who holds the post, and nothing else. Against
  // them the garrison counted where it stands in the circle, homeFew)
  // (A BESIEGED CAPITAL IS THREATENED TOO: who stands at it and does not come on wins no race, and research and building went on under his guns)
  const race = alarm.some((r) => !r.few);
  const alert = race || f.besieged === true;
  const siege = race ? alarm : [...alarm, ...homeNow.filter((r) => !m.homeBody![r.id] && dist(r.pos, hqAt) <= (world.data.rules.victory.siege_blocks_production_outer_radius_m ?? 0))];
  const home = race ? Math.max(0, alarmW - garrison) : alarmW;
  // (INSIDE IS BEHIND THE LINE AS IT IS HELD: a body, not a scout, by where each of them was last seen. ThreatRecord.inPocket counts from the
  // shoulders beside a dent of the cut, mostly ground before our line: it stood in 84 - 95 % of all looks, and a line that is always
  // broken into always falls back)
  // (… and behind a stretch, not past an end of the line: where no line runs nobody is behind it)
  const facesUs = (p: V2): boolean => {
    const i = nearestSeg(lineSegs, p.x, p.z, Infinity);
    if (i < 0) return false;
    const q = toOn(p, areas[i]);
    const end = [areas[i].a, areas[i].b].find((e) => dist(e, q) < 1);
    if (!end) return true;
    // (at a joint he is behind the neighbour as well: past the end of one stretch and before the next he is before the line)
    return areas.some((a, k) => {
      if (k === i) return false;
      const e = dist(a.a, end) <= dist(a.b, end) ? a.a : a.b;
      const gap = dist(e, end);
      if (gap > FORCE.besideM || (p.x - e.x) * Math.cos(sectors[k].facing) + (p.z - e.z) * Math.sin(sectors[k].facing) >= 0) return false;
      const on = toOn(p, a);
      return gap <= 2 * LANE_M || Math.min(dist(on, a.a), dist(on, a.b)) > 1;
    });
  };
  // (… AND HE CAME IN: he crossed the line as it lies now since the last look, or was first found behind it. A cut that is drawn forward over
  // men who stand where they stood is no break-in: they were 70 - 95 % of the marks, each time with a fallback, a counter and a hold)
  const lies = new Map<object, number | null>(); // (how far each entry of the ledger lies before our line)
  for (const [k, r] of Object.entries(led)) {
    if (!r.p) continue;
    const b = beforeLine(r.p);
    lies.set(r, b);
    const was = stoodAt.get(Number(k));
    const from = was ? beforeLine(was) : null;
    // (a step across changes his distance to the line by no more than he walked. More: another stretch is the nearest now, at a joint or past an
    // end, or the line was cut anew, and he crossed nothing)
    const walked = !!was && from !== null && b !== null && Math.abs(from - b) <= dist(was, r.p) + 1e-6;
    // (HIS OWN WALK BACK takes the mark away, over the line as it lies now or past where he came in. A line cut anew behind him does not: it
    // ran behind him within a minute, swung over him again, and he who had come in was then one who never did)
    if (r.in && ((walked && from! < 0 && b! >= 0) || (r.p.x - r.in.x) * Math.cos(r.in.facing) + (r.p.z - r.in.z) * Math.sin(r.in.facing) > 1e-6)) delete r.in;
    if (r.in || b === null || b >= 0) continue;
    // (known already, but too far off for the ledger: the line came to him)
    if (was ? walked && from! >= 0 : !wasFar.has(Number(k))) {
      const facing = sectors[nearestSeg(lineSegs, r.p.x, r.p.z, FORCE_IN.enemyReachM)].facing;
      r.in = { x: r.p.x - Math.cos(facing) * b, z: r.p.z - Math.sin(facing) * b, facing };
    }
  }
  // THE GROUND HE HAS ENTERED (enteredGround.ts), stretch by stretch: opened by a body that came over the line as it is held there, kept by the ground and
  // not by him, over when nobody of his is known on it any more and a group of ours stands there (or by the plan, which draws the line back behind it).
  // (The cut runs behind him by itself within a minute, and a body of four that loses one is none any more: neither gives us the ground back)
  const nowAt = (i: number): Pick<Entered, 'area' | 'facing'> => ({ area: m.fell?.[ids[i]] ?? areas[i], facing: sectors[i].facing });
  const onIt = (p: V2, g: Pick<Entered, 'area' | 'facing'>, frontM = 0): boolean => onGround(p, g, FORCE.fallbackM, frontM, FORCE.besideM / 2);
  const placed = Object.values(led).filter((r) => r.p);
  // (their places and worth as plain numbers: these are held against every place, way and arm of the look)
  const placedX = Float64Array.from(placed, (r) => r.p!.x);
  const placedZ = Float64Array.from(placed, (r) => r.p!.z);
  const placedV = Float64Array.from(placed, (r) => r.v);
  const placedWithin = (i: number, p: V2, r: number): boolean => { const dx = placedX[i] - p.x; const dz = placedZ[i] - p.z; return Math.sqrt(dx * dx + dz * dz) <= r; };
  const standsOn = (g: Pick<Entered, 'area' | 'facing'>, who: (p: V2) => boolean = () => true): { n: number; v: number; pos: V2 | null } => {
    let [n, v, x, z] = [0, 0, 0, 0];
    // (nobody farther from its end than this is on it: most men are not even near)
    const far = dist(g.area.a, g.area.b) + 2 * (FORCE.fallbackM + FORCE.besideM);
    for (const r of placed) if (r.p && Math.abs(r.p.x - g.area.a.x) <= far && Math.abs(r.p.z - g.area.a.z) <= far && onIt(r.p, g) && who(r.p)) { n++; v += r.v; x += r.p.x * r.v; z += r.p.z * r.v; }
    return { n, v, pos: v > 0 ? { x: x / v, z: z / v } : null };
  };
  const mans = groups.filter((g) => !g.sea && (g.kind === 'infantry' || g.kind === 'armour') && g.state !== 'spent' && g.state !== 'cut');
  const open0 = keepEntered(m.entered ?? {}, events as readonly StretchEvent[], [], () => false, world.time);
  const onOpen = (p: V2): boolean => Object.values(open0).some((e) => onIt(p, e));
  const came = Object.values(led).filter((r) => r.p && r.in && (lies.get(r) ?? 0) < 0 && facesUs(r.p) && !onOpen(r.p)).map((r) => r.p!);
  const opens = bodiesOn(came, ids.map((id, i) => ({ stretch: id, ...nowAt(i) })).filter((o, i) => !open0[o.stretch] && !abroad(i)), BODY_UNITS, onIt);
  m.entered = keepEntered(open0, [], opens, (e) => standsOn(e).n === 0 && mans.some((g) => onIt(g.centre, e, FORCE.fallbackM) /* (on it, or before it: it is behind us) */), world.time);
  // (a stretch is ATTACKED while he stands on ground that is open, as far as the line is held there now)
  const openNow = Object.values(m.entered);
  const bodyAt = new Map(openNow.length === 0 ? [] : ids.map((id, i) => [id, standsOn(nowAt(i), (p) => openNow.some((e) => onIt(p, e))).v] as const).filter(([, v]) => v > 0));
  // (A BROKEN-INTO STRETCH HOLDS AGAINST WHO CAME IN, second by second as more follow. Who stands before it THREATENS it and raises no hold, as
  // everywhere else: four men inside asked for a hold against all 17,000 opposite, 8,000 of an army of 14,000, and no attack was payable any more)
  const stretches: Stretch[] = sectors.map((s, i) => {
    const enemy = enemyAt(i);
    const floor = abroad(i) ? 0 : s.required * mean;
    // (ATTACKED is only a confirmed body inside our ground. In contact and outmatched is THREATENED: it places the reserve and raises no hold.)
    const attacked = bodyAt.has(ids[i]);
    const threatened = !attacked && ((hot.get(s.id) ?? 0) >= 1 || s.threat === 2);
    return { id: ids[i], area: areas[i], facing: s.facing, floor, hold: attacked ? Math.max(floor, bodyAt.get(ids[i])!) : floor, enemy, threat: (attacked ? 3 : threatened ? 1 : 0) as Level, attacked, threatened };
  });

  // (the shoulders of a break-in: the stretches beside a threatened one are held in full and give nothing away)
  stretches.forEach((s, i) => { if (s.threat < 2 && stretches.some((o, k) => k !== i && o.threat >= 2 && beside(areas[k], areas[i]))) s.shoulder = true; });

  // the options
  const capitals = world.factions.filter((e) => e.alive && e.id !== f.id).map((e) => ({ at: world.hqPos(e.id), r: AXES.capitalClearM + homeGrowM(world, e.id) }));
  /** It lies in another side's capital, its suburbs included. */
  const ofCapital = (p: V2): boolean => capitals.some((c) => dist(c.at, p) <= c.r);
  const options: OpOption[] = [];
  // (NOT PRICED YET: of these only the least they cost is known, who stands on the way and at the place, so their worth is the most it can be.
  // The full price is reckoned for the ways that can be among the first, and for one that is named)
  const style = planStyle(world, f);
  const unpriced = new Map<number, { to: V2; worth: (enemy: number) => number }>();
  const priced = (o: OpOption): OpOption => {
    const u = unpriced.get(o.id);
    if (!u) return o;
    unpriced.delete(o.id);
    o.enemy = Math.max(o.enemy, price(o.entry, u.to));
    o.worth = u.worth(o.enemy);
    return o;
  };
  const placesOf = new Map<number, number>();
  // (a) THE PRICE OF AN ENTRY: what the defender can bring to it in the time our approach takes — the enemy known
  // within `entryM` of the ground before it, widened by `reachShare` of the way our nearest groups have to it.
  const freeG = groups.filter((g) => !g.sea && (g.kind === 'infantry' || g.kind === 'armour') && !g.task?.byPlayer);
  // His units entered at ANOTHER stretch of ours are needed there (what our line holds cannot come), so they are not in
  // the price unless they stand within `entryM` already.
  // THE COMMAND POST IS A FLOOR OF THE PLAN IN PEACE TOO: it asks for the least body that comes through unreported (rearAnswer
  // sends nobody after less). A body known to be coming is the alarm's (`home`, `homeComing`), not counted here again. A
  // group whose own ground takes the post in mans it already (groupExec `posts`): nothing is asked then.
  const post = world.hqPos(f.id);
  const manned = groups.some((g) => g.kind !== 'guard' && g.kind !== 'raiders' && g.kind !== 'artillery' && !isBattery(g) && g.task && g.state !== 'spent' && g.state !== 'cut' && m.given[g.id] !== 'hold:-1'
    && (g.task.kind === 'hold' || g.task.kind === 'screen' || g.task.kind === 'block') && inArea(post, g.task.area) && inArea(g.centre, g.task.area));
  const postFloor = manned ? 0 : world.data.rules.infiltration.report_min_value;
  if (home > 0 || homeComing || postFloor > 0 || sectors.length === 0) stretches.push({ id: -1, area: { a: { ...world.hqPos(f.id) }, b: { ...world.hqPos(f.id) }, depthM: FORCE_IN.homeDepthM }, facing: 0, floor: postFloor, hold: Math.max(home, postFloor), enemy: home, threat: (home > 0 ? 3 : homeComing ? 1 : 0) as Level, attacked: home > 0, threatened: home <= 0 && homeComing });
  // (THE PRICE IS WHO CAN BE THERE WHEN WE ARE: whoever stands beside the way (`corridorOf`) from the entry to the ground the effort goes
  // for, and whoever comes to it over the ground, at the pace his groups march at (reckoned like ours), in the time our effort takes across it. Before, everybody
  // in a circle that grew with our approach counted, at no time of his own, and what he would raise meanwhile on top; ours was not
  // counted. Where two armies stand 700 m apart that was his whole army at every entry, and neither side ever began.)
  const footG = freeG.filter((g) => g.kind === 'infantry');
  const slowestOf = (g: BattleGroup): number => Math.min(50, ...g.members.map((id) => world.units.get(id)).filter((u): u is Unit => !!u && u.hp > 0).map((u) => u.def.speed));
  const effortMps = footG.length > 0 ? footG.reduce((n, g) => n + paceOf('infantry', slowestOf(g), tempo), 0) / footG.length : 1;
  // (whom he has standing where we know it, looked up once for all the entries of this look; likewise his places in the ledger)
  const foes = [...world.aliveUnits].filter((u) => u.hp > 0 && u.primary !== null && world.isHostile(f.id, u.owner) && world.knows(f.id, u));
  const mpsOf = new Map<Unit['def'], number>();
  const foeMps = foes.map((u) => { let v = mpsOf.get(u.def); if (v === undefined) mpsOf.set(u.def, v = Math.max(0.1, paceOf(u.def.kind === 'vehicle' ? 'armour' : 'infantry', u.def.speed, tempo))); return v; });
  const foeAt = foes.map((u) => led[u.id]?.s);
  const foeV = foes.map((u) => fullValue(u.def));
  const foeX = Float64Array.from(foes, (u) => u.pos.x);
  const foeZ = Float64Array.from(foes, (u) => u.pos.z);
  const foeCos = Float64Array.from(foes, (u) => (u.moving ? Math.cos(u.heading) : 0));
  const foeSin = Float64Array.from(foes, (u) => (u.moving ? Math.sin(u.heading) : 0));
  const standAt = (p: V2): number => { let n = 0; for (let i = 0; i < placedV.length; i++) if (placedWithin(i, p, FORCE.attackDepthM)) n += placedV[i]; return n; };
  // (`enough`: the asker has a cheaper one; once what stands beside the way is dearer than that, the rest is not reckoned. Any answer from it on means: not cheaper.)
  const offWay = new Float64Array(foes.length);
  const price = (entry: V2, to: V2, enough = Infinity): number => {
    const way: Area = { a: entry, b: to, depthM: 0 };
    const wide = corridorOf(entry, to);
    const inS = (dist(entry, to) * FORCE_IN.wayShare) / Math.max(0.5, effortMps);
    const seg = segOf(entry, to);
    const own = ids[nearestSeg(lineSegs, entry.x, entry.z, Infinity)] ?? -1;
    let beside = 0;
    for (let i = 0; i < foes.length; i++) {
      if ((offWay[i] = segM(seg, foeX[i], foeZ[i])) <= wide) beside += foeV[i];
    }
    if (beside >= enough) return beside;
    let sum = 0;
    const onWay: { s: number; v: number }[] = [];
    for (let i = 0; i < foes.length; i++) {
      const d = offWay[i];
      if (d <= wide) { sum += foeV[i]; continue; }
      const mps = foeMps[i];
      if (foes[i].moving) { const s = meets(foes[i].pos, foeCos[i], foeSin[i], d, seg, way, wide, mps); if (s !== null) { onWay.push({ s, v: foeV[i] }); continue; } }
      const s = foeAt[i];
      if (s !== undefined && s !== own && heldNow.has(s)) continue;
      if (((d - wide) * FORCE_IN.wayShare) / mps <= inS) sum += foeV[i];
    }
    // (AND WHO IS ON THE MARCH TO IT NOW, as he is seen to go: he is met if he is there before our effort is through, our own way to the
    // entry included. At the start of a war 3,650 stood at the entry and 10,800 were walking to it: begun, and called off half a minute later.
    // Who stands farther off than our crossing takes him is not taken to come: that priced his whole army at every entry)
    if (onWay.length > 0) {
      onWay.sort((p, q) => p.s - q.s);
      let ours = 0;
      let k = 0;
      for (const { t, v } of freeG.map((g) => ({ t: arrive(g, entry), v: worthOf.get(g.id) ?? 0 })).sort((p, q) => p.t - q.t)) {
        ours += v;
        while (k < onWay.length && onWay[k].s <= t + inS) sum += onWay[k++].v;
        if (ours >= sum) break;
      }
    }
    return sum;
  };
  // THE ENEMY'S GROUND before an entry: the middle of what is entered at that stretch, when it stands clearly before the
  // objective (else the effort goes for the objective itself).
  // (a) WHAT IS KNOWN ON THE AXIS: everything in the ledger within entryM of the line from the entry to its ground.
  // The price at the choice is never less; the decisions after it (go, feed, give up) read this and nothing else.
  const onAxis = (entry: V2, to: V2): number => { const way = segOf(entry, to); const wide = corridorOf(entry, to); let n = 0; for (let i = 0; i < placedV.length; i++) if (segM(way, placedX[i], placedZ[i]) <= wide) n += placedV[i]; return n; };
  // (BEFORE it: nearer to the entry than the objective is, and on the way there. The middle of everything entered at the stretch lay
  // behind the objective wherever his army stands in depth: on the smallest map, at his capital, and the effort was priced against all of it)
  const groundOf = (sid: number, obj: V2, entry: V2): V2 | undefined => {
    const way = dist(entry, obj);
    const seg = segOf(entry, obj);
    const before = (p: V2): boolean => dist(p, entry) < way && segM(seg, p.x, p.z) <= FORCE.corridorM;
    let n = 0;
    let x = 0;
    let z = 0;
    for (const r of placed) if (r.s === sid && r.p && before(r.p)) { n++; x += r.p.x; z += r.p.z; }
    if (n === 0) return undefined;
    const g = { x: x / n, z: z / n };
    return dist(g, obj) > FORCE.attackDepthM ? g : undefined;
  };
  // WHOSE PLACE: the enemy who is weakest opposite us before the stronger ones (what stands opposite us of each, from
  // the ledger), and not a meeting place: a place that a third hostile side has no farther to than we have is one where
  // he will be met as well, and costs what his arrival there would.
  // (in a pact, though: the one it was made against before the others, pacts.ts)
  const common = commonEnemy(world, f.id);
  // (… and a side outside it is let be, except for what he took from us: pactRules.spares. An axis the player gives by hand goes before that)
  const byHand = f.directive.manual && !!f.directive.axis;
  const spared = (e: number, place = -1): boolean => !byHand && spares(world, f.id, e, place);
  const opposite = new Map<number, number>();
  for (const [k, r] of Object.entries(led)) { const u = world.units.get(Number(k)); if (u) opposite.set(u.owner, (opposite.get(u.owner) ?? 0) + r.v); }
  const contest = (p: V2, owner: number): number => {
    let n = 0;
    for (const e of world.factions) if (e.alive && e.id !== f.id && e.id !== owner && world.isHostile(f.id, e.id) && dist(world.hqPos(e.id), p) <= dist(world.hqPos(f.id), p)) n++;
    return n * FORCE_IN.contestCostM;
  };
  // (answered once a look for every place: it is asked for the objectives, for the goal and for the operation)
  // (a free town on a partner's side while the pact is under notice is neither gone for nor walked into: pacts.ts)
  const free = new Map(world.objectives.map((o): [Objective, boolean] => [o, o.owner < 0 && !partnersSide(world, f.id, o.pos)]));
  const his = new Map(world.objectives.map((o, k): [Objective, boolean] => {
    if (o.owner >= 0) return [o, o.owner !== f.id && world.isHostile(f.id, o.owner) && !spared(o.owner, k)];
    let n = 0;
    for (let i = 0; i < placedV.length; i++) if (placedWithin(i, o.pos, FORCE_IN.takeAtM)) n++;
    return [o, n >= BODY_UNITS && free.get(o)!];
  }));
  const hisPlace = (o: Objective): boolean => his.get(o)!;
  // (AN OBJECTIVE ONCE BEGUN stays one until the place is somebody's who is not his: a place nobody owns is not reached because one man fewer of his is
  // known at it. Asked as at the choice, an effort for such a place ended as `reached` whenever fewer than a body were seen there, and was chosen again a second
  // later, three times in twenty seconds, the place in nobody's hands from the first minute to the last)
  const stillHis = (o: Objective): boolean => free.get(o)! || hisPlace(o);
  const walkIns: { id: number; pos: V2 }[] = [];
  const fitG = groups.filter((g) => g.kind === 'infantry' || g.kind === 'armour');
  const meanGroup = fitG.length > 0 ? fitG.reduce((n, g) => n + (worthOf.get(g.id) ?? 0), 0) / fitG.length : 0;
  const hq = world.hqPos(f.id);
  // (A PLACE NOBODY OWNS WHERE A BODY OF HIS STANDS is an objective as one of his is: it cannot be walked into, and who was sent to take
  // it stood before it as `placeHeld`, on both sides, from the first minute to the end of the war)
  world.objectives.forEach((o, k) => {
    if (!hisPlace(o) || ofCapital(o.pos)) return;
    if (o.owner >= 0) placesOf.set(o.owner, (placesOf.get(o.owner) ?? 0) + 1);
    // (WHAT IS FALLING TO US ALREADY needs no effort: ours stand on it and nobody of his is known there. Chosen all the same, an effort was `reached` one second old)
    if ((o.progress[f.id] ?? 0) > 0 && !placed.some((r) => dist(r.p!, o.pos) <= o.radius)) { if (o.owner >= 0) walkIns.push({ id: k + 1, pos: { ...o.pos } }); return; }
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < sectors.length; i++) {
      const d = dist(sectors[i].standMid, o.pos);
      if (d > AXES.targetMaxM || (d < 120 && o.owner >= 0) || stretches[i].threat >= 2) continue;
      if (best < 0 || d < bestD - 1e-6) { best = i; bestD = d; }
    }
    if (best < 0) return;
    const s = sectors[best];
    const ground0 = groundOf(ids[best], o.pos, s.standMid);
    const axisEnemy = onAxis(s.standMid, ground0 ?? o.pos);
    let enemy = Math.max(strengthAt(world, f.id, o.pos, 250), axisEnemy);
    const river = s.river === 'crossing';
    // (an approach march is not a main effort: a place with next to nothing near it is taken by one group)
    if (enemy < meanGroup * FORCE_IN.emptyShare) enemy = Math.max(enemy, price(s.standMid, ground0 ?? o.pos, meanGroup * FORCE_IN.emptyShare));
    if (enemy < meanGroup * FORCE_IN.emptyShare) { walkIns.push({ id: k + 1, pos: { ...o.pos } }); return; }
    // (worth: near and weakly held first, a river costs; the same measure for every side)
    const by = dist(s.standMid, o.pos);
    const worth = (n: number): number => -(by + n * AXES.enemyCostM + (river ? FORCE_IN.riverCostM : 0) + contest(o.pos, o.owner) + (common < 0 ? (opposite.get(o.owner) ?? 0) * AXES.enemyCostM * FORCE_IN.ownerShare : o.owner === common ? 0 : FORCE_IN.contestCostM));
    unpriced.set(k + 1, { to: ground0 ?? o.pos, worth });
    options.push({ id: k + 1, kind: 'single', entry: { ...s.standMid }, axis: [shifted(s, s.standMid, -AXES.tailBackM), { ...o.pos }], ground: ground0, enemy, axisEnemy, armour: armour.has(ids[best]), river, worth: worth(enemy), ...(abroad(best) ? { abroad: true } : {}) });
  });
  // THE GOAL OF THE WAR (campaignGoal.ts): how it stands at this look, or what it could be. The player's arrow names it for him.
  const goalOf: GoalSight = {
    places: world.objectives.map((o, k) => ({ id: k + 1, pos: o.pos, owner: o.owner, his: hisPlace(o) })).filter((o) => o.his && !ofCapital(o.pos)).map(({ his: _h, ...o }) => ({ ...o, walk: walkIns.some((x) => x.id === o.id) })),
    capitals: world.factions.filter((e) => e.alive && e.id !== f.id && world.isHostile(f.id, e.id) && !spared(e.id)).map((e) => ({ id: CAPITAL_ID + e.id, enemy: e.id, pos: world.hqPos(e.id), common: e.id === common })),
    known,
    spared: (id) => { const u = world.units.get(id); return !u || spared(u.owner); },
    lineM: (p) => areas.reduce((n, a) => Math.min(n, toSeg(p, a)), Infinity),
  };
  const goal: PlanInput['goal'] = m.goal ? goalNow(world, f, goalOf, m.goal) : undefined;
  if (m.goal && goal === 'stands') stepLook(world, f, m.goal, groups);
  // (HE POINTS AT A PLACE OF HIS, OR AT HIS CAPITAL: that is the goal, however many legs away. At anything nearer it is the operation he means, as before)
  const point = f.directive.manual && (f.directive.kind === 'offensive' || f.directive.kind === 'advance') ? f.directive.axis : null;
  const named = point ? [...goalOf.capitals, ...goalOf.places.map((p) => ({ id: p.id, enemy: p.owner, pos: p.pos, common: false }))].filter((x) => dist(x.pos, point) <= AXES.capitalClearM + (x.id >= CAPITAL_ID ? homeGrowM(world, x.enemy) : 0)).sort((p, q) => dist(p.pos, point) - dist(q.pos, point) || p.id - q.id)[0] : undefined;
  const order = named ? { enemy: named.enemy, kind: named.id >= CAPITAL_ID ? 'capital' as const : 'cut' as const, id: named.id, place: { ...named.pos }, legs: legsTo(world, f, goalOf, named, m.goal ?? null), cuts: { places: 0, force: 0 }, has: 0 } : undefined;
  const orderLeg = legNow(order);
  const leg = orderLeg ?? (goal === 'stands' ? legNow(m.goal) : null);
  // (nothing of his before it, not even an empty village: only then is it offered from farther away)
  const nextLeg = leg !== null && (order ?? m.goal)?.legs[0] === leg;
  // THE ENEMY'S CAPITALS, the objectives that end a war: a siege. One is offered when the line has come within reach of it, or when it is the next leg.
  for (const e of world.factions) {
    if (!e.alive || e.id === f.id || !world.isHostile(f.id, e.id) || spared(e.id)) continue;
    const c = world.hqPos(e.id);
    const id = CAPITAL_ID + e.id;
    let best = -1;
    sectors.forEach((s, i) => { if (stretches[i].threat < 2 && (best < 0 || dist(s.standMid, c) < dist(sectors[best].standMid, c) - 1e-6)) best = i; });
    if (best < 0 || (dist(sectors[best].standMid, c) > AXES.targetMaxM && !(leg?.id === id && nextLeg))) continue;
    const s = sectors[best];
    const ground = groundOf(ids[best], c, s.standMid);
    // (… and never less than what is known on the way there, which is what every later look reads: without it an attack on the capital was begun
    // at 1,500 and called off at the next look at 4,300, once a second, up to 134 times in one drill)
    const axisEnemy = onAxis(s.standMid, ground ?? c);
    const enemy = Math.max(stretches[best].enemy, strengthAt(world, f.id, c, AXES.capitalClearM + homeGrowM(world, e.id)), axisEnemy);
    const from = Math.atan2(s.standMid.z - c.z, s.standMid.x - c.x);
    // (the ring: the two far sides, so that nothing comes in or out while the storm goes in from ours)
    const ring: Area[] = siegeRing(world, e.id, from, FORCE_IN.ringDepthM);
    const d = dist(s.standMid, c);
    const worth = (n: number): number => -(d + n * AXES.enemyCostM);
    unpriced.set(id, { to: ground ?? c, worth });
    options.push({ id, kind: 'single', entry: { ...s.standMid }, axis: [shifted(s, s.standMid, -AXES.tailBackM), { ...c }], ground, enemy, axisEnemy, armour: armour.has(ids[best]), river: s.river === 'crossing', ring, worth: worth(enemy), ...(abroad(best) ? { abroad: true } : {}) });
  }
  const better = (p: OpOption, q: OpOption): number => q.worth - p.worth || p.id - q.id;
  options.sort(better);
  let offered: OpOption[] = [];
  for (const o of options) {
    if (offered.length === FORCE_IN.options && offered[FORCE_IN.options - 1].worth > o.worth) break;
    offered = [...offered, priced(o)].sort(better).slice(0, FORCE_IN.options);
  }
  // THE SMALLER BLOW: his bodies that stand forward, before a stretch of ours, each with what is known round it. Where two armies are
  // alike no place of his can be paid for as long as he stands behind it in mass; what he has pushed forward can. It ends with that ground: it
  // takes that ground and ends, and the way to a place is open. The plan turns to these when nothing better can be paid (OpOption.forward).
  const blocks = new Map<number, () => number>();
  const before: BodyBefore[] = [];
  const goals = world.objectives.filter((o, k) => o.owner !== f.id && (free.get(o)! || (world.isHostile(f.id, o.owner) && !spared(o.owner, k))));
  // (the ledger by stretch, without those we let be: read once, not once a stretch)
  const ledBy = new Map<number, (typeof placed)[number][]>();
  for (const [k, r] of Object.entries(led)) {
    if (!r.p || spared(world.units.get(Number(k))?.owner ?? -1)) continue;
    const l = ledBy.get(r.s);
    if (l) l.push(r); else ledBy.set(r.s, [r]);
  }
  sectors.forEach((s, i) => {
    if (stretches[i].threat >= 2) return;
    let n = 0;
    let x = 0;
    let z = 0;
    let v = 0;
    for (const r of ledBy.get(ids[i]) ?? []) {
      const b = lies.get(r) ?? null;
      if (b === null || b <= 0 || b > FORCE_IN.entryM) continue;
      n++; v += r.v; x += r.p!.x * r.v; z += r.p!.z * r.v;
    }
    if (n < BODY_UNITS) {
      // (nobody stands there: the nearest place of his before it; his capital is a siege, not this)
      if (abroad(i)) return;
      let near: BodyBefore | null = null;
      let least = FORCE.pressM;
      for (const o of goals) {
        if (o.owner < 0 || ofCapital(o.pos)) continue;
        const from = toOn(o.pos, areas[i]);
        const d = dist(from, o.pos);
        if (d >= least || (o.pos.x - from.x) * Math.cos(s.facing) + (o.pos.z - from.z) * Math.sin(s.facing) <= 0) continue;
        least = d;
        near = { stretch: ids[i], from, pos: { ...o.pos }, place: world.objectives.indexOf(o) };
      }
      if (near) before.push(near);
      return;
    }
    const ground = { x: x / v, z: z / v };
    const c = toOn(ground, areas[i]);
    before.push({ stretch: ids[i], from: c, pos: ground });
    // (IT SERVES A PLACE: he stands on our way to one we want, or beside it, and is worth the more the more of that way's price he is. A body
    // that blocks no way is left where it stands: eleven of fourteen efforts in two wars went for one, and no place followed)
    const ways = goals.map((o) => ({ to: o.pos, m: dist(c, o.pos) })).filter((w) => w.m <= AXES.targetMaxM && segM(segOf(c, w.to), ground.x, ground.z) <= corridorOf(c, w.to));
    if (ways.length === 0) return;
    // (how much of the cheapest way's price he is: asked by the plan, and only when it has to choose between two such blows. The shortest
    // way first: it is mostly the cheapest, and what costs more beside the way alone is not reckoned to the end)
    blocks.set(FORWARD_ID + ids[i], () => {
      let least = Infinity;
      for (const w of ways.sort((p, q) => p.m - q.m)) { if (least <= v) break; least = Math.min(least, price(c, w.to, least)); }
      return v / Math.max(v, least);
    });
    const enemy = Math.max(price(c, ground), onAxis(c, ground));
    const back = { x: c.x - Math.cos(s.facing) * AXES.tailBackM, z: c.z - Math.sin(s.facing) * AXES.tailBackM };
    offered.push({ id: FORWARD_ID + ids[i], kind: 'single', forward: true, entry: c, axis: [back, { ...ground }], ground, enemy, axisEnemy: onAxis(c, ground), armour: armour.has(ids[i]), river: false, worth: 0, ...(abroad(i) ? { abroad: true } : {}) });
  });
  // (the one the player named is on the table whatever its rank)
  const wanted = f.directive.manual && !order ? directivePrefer(f.directive, options, stretches)?.option : undefined;
  // (… and the next leg of the goal)
  for (const id of [wanted, leg?.id]) { const o = options.find((x) => x.id === id); if (o && !offered.includes(o)) offered.push(priced(o)); }
  // (the operation under way stays offered while its reason stands, whatever its rank among the options now)
  // (at the price of every other: never less than what is known on its axis. At less, an effort that was outweighed was begun again in the same second, 62 times in a row)
  const asBegun = (o: OpOption): OpOption => { const to = (m.op?.through ? undefined : o.ground) ?? o.axis[o.axis.length - 1]; const known = onAxis(o.entry, to); return { ...o, enemy: Math.max(1, known, price(o.entry, to)), axisEnemy: known }; };
  const cur = m.op?.option;
  // (d) an objective is offered as long as it is the enemy's, whatever its entry reads now; `gone` says it is not
  const gone: number[] = [];
  if (cur?.forward) {
    // (as it was begun: its ground does not follow him. Nobody known on it any more: it is ours for the walking)
    const k = offered.findIndex((o) => o.id === cur.id);
    if (k >= 0) offered.splice(k, 1);
    const known = onAxis(cur.entry, cur.ground!);
    // (nor is it gone on with on the ground of a side that a pact made since lets be, or has made an ally)
    const off = allyGround(world, f.id, cur.ground!) || (!byHand && sparedGround(world, f.id, cur.ground!));
    if (known > 0 && !off) offered.push(asBegun(cur));
    else gone.push(cur.id);
  } else if (cur && cur.kind === 'single' && !offered.some((o) => o.id === cur.id)) {
    const still = options.find((o) => o.id === cur.id);
    if (still) offered.push(priced(still));
    else if (cur.id >= CAPITAL_ID) { if (world.factions[cur.id - CAPITAL_ID]?.alive && world.isHostile(f.id, cur.id - CAPITAL_ID) && !spared(cur.id - CAPITAL_ID)) offered.push(asBegun(cur)); else gone.push(cur.id); }
    else { const o = world.objectives[cur.id - 1]; if (o && stillHis(o)) offered.push(asBegun(cur)); else gone.push(cur.id); }
  }
  /** What a group holds standing (m): its fighting units two deep, each pair its denied width and the gap that still lets nobody through (a chain one deep would hold twice as much and is what a group does not stand in). */
  const standM = (g: BattleGroup): number => Math.max(1, g.members.reduce((n, id) => { const u = world.units.get(id); return n + (u && u.hp > 0 && u.primary !== null ? denyRadii(u).deny + POCKET_CLOSED.gapM / 2 : 0); }, 0));
  // (WHAT AN ARM FACES: who is known within the corridor of its way in and round, OUTSIDE the ring, each man at the arm he is nearer to, so that
  // nobody is paid for twice. Who stands inside is the body being cut off: the object, not the price.)
  const armWay = (o: Pick<OpOption, 'entry' | 'axis' | 'entry2' | 'axis2'>): { ring: V2[]; segs: [Seg[], Seg[]]; wide: number } | null => {
    if (!o.axis2 || o.axis.length < 3 || o.axis2.length < 3) return null;
    const of = (a: readonly V2[]): Seg[] => [segOf(a[0], a[1]), segOf(a[1], a[2])];
    return { ring: [o.axis[0], o.axis[1], o.axis[2], o.axis2[1], o.axis2[0]], segs: [of(o.axis), of(o.axis2)], wide: FORCE.attackDepthM };
  };
  /** Which arm meets who stands at `p`, and how far from its way; null: he is inside the ring. */
  const meetsArm = (w: NonNullable<ReturnType<typeof armWay>>, p: V2): { k: 0 | 1; m: number } | null => {
    if (inPoly(p, w.ring)) return null;
    const [m0, m1] = w.segs.map((x) => Math.min(segM(x[0], p.x, p.z), segM(x[1], p.x, p.z)));
    return m0 <= m1 ? { k: 0, m: m0 } : { k: 1, m: m1 };
  };
  const armsFace = (o: OpOption): [number, number] | null => {
    const w = armWay(o);
    if (!w) return null;
    const n: [number, number] = [0, 0];
    for (const r of placed) { const x = meetsArm(w, r.p!); if (x && x.m <= w.wide) n[x.k] += r.v; }
    return n;
  };
  if (cur && cur.kind === 'envelop') {
    // (assault: as it was begun; sealed: while somebody is left in the ring)
    const ring = [cur.entry, cur.axis[1] ?? cur.entry, cur.axis[cur.axis.length - 1], cur.axis2?.[1] ?? cur.entry2!, cur.entry2!];
    const inside = trappedIn(world, f, ring);
    // (a pact has been made with the side whose ground it was, or against another: it is called off)
    if (allyGround(world, f.id, cur.axis[cur.axis.length - 1]) || (!byHand && m.op!.phase === 'assault' && sparedGround(world, f.id, cur.axis[cur.axis.length - 1]))) gone.push(cur.id);
    else if (m.op!.phase === 'assault') {
      // (THE BODY IS GONE, destroyed or out, when fewer than a body of men are known inside)
      if (inside.length < BODY_UNITS) gone.push(cur.id);
      else offered.push(cur); // (one that ends at this look is not on the table at it: it was begun again on what had been known at its first choice)
    } else if (inside.length > 0) {
      // (THE CLEARING FORCE GOES WHERE HE IS: it stays at a place while a known body stands on that ground, then goes to the one nearest to it)
      const was = cur.clearAt ?? cur.pocket ?? cur.axis[cur.axis.length - 1];
      const near = [...inside].sort((p, q) => dist(p.pos, was) - dist(q.pos, was) || p.id - q.id)[0];
      offered.push(dist(near.pos, was) <= FORCE_IN.clearM ? cur : { ...cur, clearAt: { ...near.pos } });
    } else gone.push(cur.id);
  } else if (force.length > 0) {
    // THE PINCERS (pincer.ts): a part of his line cut out, one shape a stretch at most, on straight lines. The best few by the measure of every option
    // (way, price, and what is destroyed at the same rate as what is met) are offered when their ground can be walked to and round.
    const alive = foes.map((u, i) => ({ u, i })).filter(({ u }) => !spared(u.owner));
    const seen: PincerFoe[] = [];
    const unitOf = new Map<PincerFoe, Unit>();
    for (const { u, i } of alive) {
      const r = led[u.id];
      const b = r ? lies.get(r) ?? null : null;
      if (!r?.p || b === null || b <= 0) continue;
      const x: PincerFoe = { at: r.p, worth: r.v, mps: foeMps[i], stretch: r.s, aheadM: b };
      seen.push(x);
      unitOf.set(x, u);
    }
    /** One of ours can fire at him, or is a holding attack's depth from it. */
    const heldBy = new Map<PincerFoe, boolean>();
    const isHeld = (x: PincerFoe): boolean => {
      let v = heldBy.get(x);
      if (v === undefined) heldBy.set(x, v = !!world.spatial.findOwner(x.at.x, x.at.z, (unitOf.get(x)!.primary?.range ?? 0) + FORCE.pinM, 1 << f.id, (o) => o.hp > 0 && o.primary !== null && !o.routing));
      return v;
    };
    const edge = GROUP_EXEC.areaMaxM;
    const onMap = (p: V2): V2 => world.terrain.landward(p, edge);
    const shapes = pincerShapes(
      sectors.map((x, i) => ({ id: ids[i], area: areas[i], facing: x.facing, usable: stretches[i].threat < 2 && !abroad(i) })), seen, isHeld,
      world.objectives.filter((o) => hisPlace(o)).map((o) => ({ pos: o.pos, r: o.radius })),
      { groupWorth: meanGroup, bodyUnits: BODY_UNITS, depthM: FORCE.attackDepthM, besideM: FORCE.besideM, mps: effortMps, wayShare: FORCE_IN.wayShare }, onMap,
    ).filter((x) => !allyGround(world, f.id, x.junction) && (byHand || !sparedGround(world, f.id, x.junction)));
    const pincers = shapes.map((x): OpOption => {
      const o: OpOption = {
        id: PINCER_ID + x.stretch, kind: 'envelop', worth: 0, pins: x.pins, pocket: x.middle, object: x.object,
        entry: { ...x.tails[0] }, axis: [x.tails[0], x.breaks[0], x.junction].map((p) => ({ ...p })), enemy: 1,
        entry2: { ...x.tails[1] }, axis2: [x.tails[1], x.breaks[1], x.junction].map((p) => ({ ...p })), enemy2: 1,
        ring: [{ a: { ...x.breaks[0] }, b: { ...x.junction }, depthM: FORCE_IN.ringDepthM }, { a: { ...x.junction }, b: { ...x.breaks[1] }, depthM: FORCE_IN.ringDepthM }],
      };
      // (the price of each arm, as of every effort: who stands beside its way, and who can come to it before the arms have met)
      const w = armWay(o)!;
      const n: [number, number] = [0, 0];
      for (const { u, i } of alive) {
        const m = meetsArm(w, u.pos);
        if (!m) continue;
        const s = foeAt[i];
        if (m.m <= w.wide || ((s === undefined || x.pins.includes(s) || !heldNow.has(s)) && ((m.m - w.wide) * FORCE_IN.wayShare) / foeMps[i] <= x.shutS)) n[m.k] += foeV[i];
      }
      const known = armsFace(o)!;
      o.enemy = Math.max(1, n[0], known[0]); o.enemy2 = Math.max(1, n[1], known[1]);
      o.axisEnemy = known[0]; o.axisEnemy2 = known[1];
      o.worth = -(x.wayM + (o.enemy + o.enemy2 - x.object * style.pincer) * AXES.enemyCostM);
      return o;
    }).sort(better);
    const walkers = freeG.filter((g) => g.kind === 'infantry' && g.state !== 'spent' && g.state !== 'cut');
    const spot = (p: V2): Area => ({ a: p, b: p, depthM: FORCE_IN.ringDepthM });
    let n = 0;
    for (const o of pincers) {
      if (n === FORCE_IN.pincers) break;
      if (!walkers.some((g) => [o.axis[1], o.axis2![1], o.axis[2]].every((p) => wayTo(world, g, spot(p))))) continue;
      offered.push(o);
      n++;
    }
  }
  // places nobody holds, nearest to the capital first: as many as there are groups
  const rivals = world.factions.filter((e) => e.alive && e.id !== f.id && world.isHostile(f.id, e.id)).map((e) => world.hqPos(e.id));
  const worthAt = (p: V2): number => { let n = 0; for (let i = 0; i < placedV.length; i++) if (placedWithin(i, p, FORCE_IN.takeAtM)) n += placedV[i]; return n; };
  const allTakes = world.objectives.map((o, k) => ({ id: k + 1, pos: o.pos, free: free.get(o)! })).filter((o) => o.free && m.op?.option.id !== o.id /* (the effort goes for it) */).sort((p, q) => dist(p.pos, hq) - dist(q.pos, hq) || p.id - q.id).map((o) => ({ id: o.id, pos: { ...o.pos } })).concat(walkIns).sort((p, q) => dist(p.pos, hq) - dist(q.pos, hq) || p.id - q.id).map((t) => ({ ...t, far: rivals.some((at) => dist(at, t.pos) < dist(hq, t.pos)), enemy: worthAt(t.pos) }));
  // (A PLACE NOBODY HAS A WAY TO RESTS, whatever the reason: no bridge, a bridge blown. It is back when the nav grid says so)
  const goers = groups.filter((g) => !g.sea && (g.kind === 'infantry' || g.kind === 'armour') && g.members.length > 0);
  const noWay = goers.length === 0 ? [] : allTakes.filter((o) => !goers.some((g) => wayTo(world, g, { a: o.pos, b: o.pos, depthM: 0 }))).map((o) => o.id);
  const takes = allTakes.filter((o) => !noWay.includes(o.id));
  // the ground he has entered, each with who stands on it and who marches to it, and when he is there. (Not who stands opposite: an attack walks
  // into them, but this is behind our own line. With them counted 320 inside were left alone by 3,700 of ours, and one ground of twenty was struck for)
  const middle = (a: Area): V2 => ({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 });
  const ground: EnteredSight[] = Object.entries(m.entered).filter(([, e]) => !m.line || insideLine(m.line, hq, middle(e.area))).map(([k, e]) => {
    const c = middle(e.area);
    const seg = segOf(e.area.a, e.area.b);
    const on = standsOn(e);
    const own = ids.includes(Number(k)) ? Number(k) : ids[nearestSeg(lineSegs, c.x, c.z, Infinity)];
    const comes: Arrival[] = [];
    const now = ids.includes(own) ? nowAt(ids.indexOf(own)) : e;
    const line1 = segOf(now.area.a, now.area.b);
    let front = 0;
    foes.forEach((u, i) => {
      if (onIt(u.pos, e)) return;
      // (before the line AND not on his way in: who comes in is counted there, once. Counted in both, he kept the holders on a line he was about to leave)
      const before = segM(line1, foeX[i], foeZ[i]) <= (u.primary?.range ?? 0) ? foeV[i] : 0;
      front += before;
      if (!u.moving) return;
      const t = meets(u.pos, foeCos[i], foeSin[i], segM(seg, foeX[i], foeZ[i]), seg, e.area, e.area.depthM, foeMps[i]);
      if (t === null) return;
      // (who runs into another stretch of ours before this one, and we hold that: he is met there. His whole attack was counted at each ground he had come in at)
      if (ids.some((id, j) => id !== own && heldNow.has(id) && (meets(u.pos, foeCos[i], foeSin[i], segM(lineSegs[j], foeX[i], foeZ[i]), lineSegs[j], areas[j], areas[j].depthM, foeMps[i]) ?? Infinity) < t)) return;
      front -= before;
      comes.push({ t, worth: foeV[i] });
    });
    const pos = on.pos ?? c;
    // (ON THE WAY, not beyond it: who stands opposite behind the ground is not met on the way to it. Counted, the reserve 100 m behind 400 men saw all his front)
    const way = (from: V2): number => {
      const seg0 = segOf(from, pos);
      const wide = corridorOf(from, pos);
      const [dx, dz] = [pos.x - from.x, pos.z - from.z];
      let v = on.v;
      for (const r of placed) if ((r.p!.x - pos.x) * dx + (r.p!.z - pos.z) * dz <= 0 && segM(seg0, r.p!.x, r.p!.z) <= wide && !onIt(r.p!, e)) v += r.v;
      return v;
    };
    return { stretch: Number(k), pos, stand: on.v, comes, front, way };
  });
  const cutG = groups.find((g) => g.state === 'cut' && g.kind !== 'raiders' && !isBattery(g) && !g.task?.byPlayer);
  const relief: PlanInput['relief'] = cutG ? { pos: { ...cutG.centre }, enemy: strengthAt(world, f.id, cutG.centre, 400), of: cutG.id } : null;
  m.out = { homeAlert: alert, homeEnemy: alert ? siege.reduce((n, r) => n + r.worth, 0) : 0, homeFrom: alert ? homeBearing(hqAt, siege) : null };
  const rangeOf = (g: BattleGroup): number => Math.max(0, ...g.members.map((id) => world.units.get(id)?.primary?.range ?? 0));
  /** Worth of the enemies this side knows of within `r` of `p`, who are not running. */
  const knownWithin = (p: V2, r: number): number => {
    let v = 0;
    for (const u of world.spatial.queryOwners(p.x, p.z, r, hostileMask(world, f.id), KNOWN)) if (u.hp > 0 && !u.routing && dist(u.pos, p) <= r && world.knows(f.id, u)) v += unitValue(u);
    return v;
  };
  const pincerFaces = m.op?.option.kind === 'envelop' ? armsFace(m.op.option) : null;
  const frontage = (g: BattleGroup): number => { const sq = g.have?.infantry ?? 0; return Math.max(Math.ceil(sq / 2) * FORMATION.infantry.lateralM, sq > 0 ? 0 : (g.have?.tank ?? 0) * FORMATION.tank.lateralM, FORMATION.infantry.lateralM); };
  // (a side that contracts holds the line its force can fill, nearer home; what lies outside is not wanted)
  let held = stretches.filter((s) => s.id < 0 || !abroad(ids.indexOf(s.id)));
  const lead = leading(f);
  if (lead.kind === 'contract') {
    const width = groups.filter((g) => !g.sea && (g.kind === 'infantry' || g.kind === 'armour') && !g.task?.byPlayer && g.state !== 'spent' && g.state !== 'cut').reduce((n, g) => n + frontage(g), 0);
    m.line = contractLine(held, hq, width, FORCE.reserveShare * style.reserve, m.line);
    held = layOnLine(held, m.line, hq);
  } else delete m.line;
  const line = m.line;
  const raid = raidInput(world, f, (m.raids ??= newRaidMemory()), groups, held, (g) => worthOf.get(g.id) ?? 1, m.resAt?.p, m.over);
  // ARE THE WAYS OUT OF THE POCKET HELD (pocketClosed.ts: ways are found, so it is asked only from the look a group
  // of the envelopment stands done on its ground, and while the ring stands)? The open way, if any, is where a group is sent.
  let closed: PlanInput['closed'];
  const ax2 = m.op?.option.axis2;
  if (m.op && m.op.option.kind === 'envelop' && ax2) {
    const o = m.op.option;
    const arrived = groups.some((g) => g.state === 'done' && (m.given[g.id] ?? '').startsWith(`attack:${o.id}:`));
    if (m.op.phase === 'sealed' || arrived) {
      // (asked again on an event only: a group of ours arrives, leaves, is stopped or spent — its state or its task changes)
      // (… how many of its units STAND there, which is what denies a way; and who is known inside)
      const standing = (g: BattleGroup): number => g.members.reduce((n, id) => { const u = world.units.get(id); return n + (u && u.hp > 0 && u.primary !== null && !u.routing && u.order6?.purpose !== 'move' ? 1 : 0); }, 0);
      const caught = trappedIn(world, f, ringOfArms([o.axis, ax2])).map((u) => u.id).sort((p, q) => p - q);
      const key = `${o.id}|${groups.filter((g) => g.task?.opId === o.id).map((g) => `${g.id}:${g.state}:${standing(g)}:${m.given[g.id] ?? ''}`).join(',')}|${caught.join(',')}`;
      if (m.pocketAsk?.key !== key) {
        const a = pocketClosed(world, f, [o.axis, ax2], unitValue);
        m.pocketAsk = { key, answer: { id: o.id, closed: a.closed, why: a.why, body: a.worth, ...(a.open ? { open: { area: a.open.area, facing: a.open.facing } } : {}) } };
      }
      closed = m.pocketAsk.answer;
    } else closed = { id: o.id, closed: false, why: 'no group of an arm stands on its ground yet' };
  }
  // PLACES OF OURS LOST since the last look: an event for the operation under way (forcePlan: weighed once)
  const oursNow = world.objectives.map((o, k) => (o.owner === f.id ? k + 1 : 0)).filter((k) => k > 0);
  const lost = (m.ours ?? []).filter((k) => { const o = world.objectives[k - 1]; return !!o && o.owner >= 0 && o.owner !== f.id && world.isHostile(f.id, o.owner); }).map((k) => ({ id: k, pos: { ...world.objectives[k - 1].pos } }));
  m.ours = oursNow;
  // (HIS ORDER MEANS ONE EFFORT: it was read anew every second as the option nearest to his point, and a forced attack was dropped as outweighed
  // eight seconds after it began, because another option had come nearer)
  const means = (p: PlanInput['prefer']): PlanInput['prefer'] => (p?.option !== undefined && lead.manual && m.op && m.meant?.at === lead.issuedAt && m.meant.option === m.op.option.id ? { ...p, option: m.op.option.id } : p);
  // (over a partner's ground no attack goes on once the pact is under notice, except by the player's hand)
  if (!byHand && world.pacts?.pact?.notice) {
    if (cur && !gone.includes(cur.id) && startsAbroad(world, f.id, cur)) gone.push(cur.id);
    offered = offered.filter((o) => !startsAbroad(world, f.id, o));
  }
  return {
    owner: f.id,
    now: world.time,
    lost,
    closed,
    groups,
    stretches: held,
    // (an envelopment is judged by what its arms FACE, the measure it was chosen by: what stands inside the ring is the object, not the price)
    ahead: (g) => groundAhead(world, g),
    dry: (g) => isDry(world, g),
    common: (p, q) => {
      const segs = [p, q].map((ways) => ways.map(([a, b, wide]) => ({ seg: segOf(a, b), wide: wide ?? corridorOf(a, b) })));
      return placed.reduce((n, r) => n + (segs.every((ws) => ws.some((s) => segM(s.seg, r.p!.x, r.p!.z) <= s.wide)) ? r.v : 0), 0);
    },
    opAxis: pincerFaces ? { id: m.op!.option.id, enemy: pincerFaces[0], enemy2: pincerFaces[1] } : m.op ? { id: m.op.option.id, enemy: onAxis(m.op.option.entry, m.op.through ? m.op.option.axis[m.op.option.axis.length - 1] : m.op.option.ground ?? m.op.option.axis[m.op.option.axis.length - 1]), there: standAt(m.op.option.axis[m.op.option.axis.length - 1]), ...(m.op.option.entry2 && m.op.option.axis2 ? { enemy2: onAxis(m.op.option.entry2, m.op.option.axis2[m.op.option.axis2.length - 1]) } : {}) } : undefined,
    races,
    raiders: raid.raiders,
    escorts: raid.escorts,
    salvos: f.salvo?.by,
    events,
    gone,
    options: offered,
    blocks: (id) => blocks.get(id)?.() ?? 0,
    takes: line ? takes.filter((t) => insideLine(line, hq, t.pos)) : takes,
    entered: ground, relief, before, stands: onAxis, hisPlace: (id) => world.objectives[id].owner >= 0 && world.isHostile(f.id, world.objectives[id].owner) && !spared(world.objectives[id].owner, id),
    noAttack: lead.kind === 'defend' || lead.kind === 'contract',
    prefer: means(order && orderLeg ? { option: orderLeg.id, ...(lead.forced ? { force: true } : {}) } : directivePrefer(lead, offered, stretches)),
    goal,
    goalOrder: order,
    goals: () => goalOffers(world, f, goalOf),
    worth: (g) => worthOf.get(g.id) ?? 1,
    style,
    // (how wide a group attacks: lanes two squads deep; a tank a lane)
    frontage,
    standM,
    arrive,
    way: (g, area) => wayTo(world, g, area),
    noWay,
    home: { ...world.hqPos(f.id) },
    roomM: (p, ux, uz) => world.terrain.landRoomM(p, ux, uz, FORCE.fallbackM),
    onLand: (p) => world.terrain.landward(p),
    shoulderM: GROUP_EXEC.lineSeatM * 3,
    taskIds: m.regIds,
    // (inside the register's reach of the gate new units leave by, battleGroups; some way inside, so that who comes finds it there)
    base: { at: world.cityOf(f.id).exit, reachM: GROUPS.reachM * 0.8 },
    firingArea: (task, g, on) => firingGround(world, f, task, rangeOf(g), on),
    gunsWay: (g, area, on) => gunsWay(world, f, g, area, on),
    inReach: (area, g) => knownWithin({ x: (area.a.x + area.b.x) / 2, z: (area.a.z + area.b.z) / 2 }, rangeOf(g) * FIRE.reach),
    // (the go of an ENVELOPMENT waits for no one but its arms: guns that are up by then fire, the others follow)
    preparation: (id) => (m.op?.option.kind === 'envelop' ? 'over' : prep(id)),
  };
}

/**
 * ONE COMPUTATION FOR THE SIDE, once a second (groups/command6.ts, after thinkGroups), in three steps:
 *   lookForce    on the world as it is: the line, and where the enemy is known to be;
 *   judgeForce   the table. It reads the world, writes the plan's own memory alone and tells what is to be told in its result: the heavy
 *                part, which the staff does on its own copy of the world (staff.ts);
 *   takeForce    the result into the side, on the world as it is by then.
 * A group is told only when its task changed; `go` alone is set as a flag on the task it has. A player's task is never written over.
 */
export function lookForce(world: World, f: Faction): PlanMemory {
  lookSectors(world, f);
  knownFoes(world, f, (f.command.defence ??= createDefenceBoard()));
  return (f.forcePlan ??= newPlanMemory());
}

export interface Judgement {
  /** The plan's memory after it, and its table. */
  readonly m: PlanMemory;
  readonly plan: ForcePlan;
  /** What the player's directive is answered, and which one (Directive.issuedAt); null: nothing new. */
  readonly answer: { readonly at: number; readonly a: DirectiveAnswer } | null;
}

export function judgeForce(world: World, f: Faction, m: PlanMemory, prep?: Parameters<typeof forceInput>[3]): Judgement {
  const inp = forceInput(world, f, m, prep);
  const plan = planForce(inp, m);
  if (f.directive.manual && m.op && inp.prefer?.option === m.op.option.id) m.meant = { at: f.directive.issuedAt, option: m.op.option.id };
  const a = newAnswer(world, f, inp, plan);
  m.written = { tasks: [...plan.tasks], refill: [...plan.refill], op: plan.main ? { groups: [...plan.main.first.flat(), ...plan.main.second], option: plan.main.option.id } : null, foes: world.factions.filter((e) => world.isHostile(f.id, e.id)).map((e) => e.id) };
  return { m, plan, answer: a && { at: f.directive.issuedAt, a } };
}

export function takeForce(world: World, f: Faction, j: Judgement): void {
  const { m, plan } = j;
  f.forcePlan = m;
  last.set(f, plan);
  // (given meanwhile: the new one is answered at its own look)
  if (j.answer && f.directive.manual && f.directive.issuedAt === j.answer.at) giveAnswer(world, f, j.answer.a);
  if (m.out) {
    // THE BRIDGE to the city, production and investment code: with the switch on nobody else writes these fields of
    // the old high command, so the plan's outputs are written into them and every reader reads as before.
    f.command.homeThreat.alert = m.out.homeAlert;
    f.command.homeThreat.enemy = m.out.homeEnemy;
    if (m.out.homeAlert) f.command.homeThreat.bearing = m.out.homeFrom ?? f.command.homeThreat.bearing;
  }
  nameDirective(world, f, m, plan);
}

/** The three at once on the world itself (labs and tests of the plan alone). */
export function thinkForce(world: World, f: Faction): ForcePlan | null {
  if (!f.alive) return null;
  const j = judgeForce(world, f, lookForce(world, f));
  takeForce(world, f, j);
  return j.plan;
}

/**
 * THE ORDER, a fixed number of ticks after the look it was written at (command6.ts). It is told to the groups as they are NOW: a group that is
 * no more has no row, one the player has taken meanwhile keeps his task, and an operation whose place is ours or an ally's, or
 * whose side is gone by now, is not begun. What is dropped is not mended here: the next look sees it.
 */
export function orderForce(world: World, f: Faction): void {
  const m = f.forcePlan;
  const w = m?.written;
  if (!m || !w) return;
  delete m.written;
  const tasks = new Map(w.tasks);
  const id = w.op?.option ?? 0;
  // (a blow at a body in the field is at nobody's place: a pact made since the look ends it, the next look says against whom it may be)
  const field = id >= FORWARD_ID || (id >= PINCER_ID && id < CAPITAL_ID);
  const over = field ? w.foes.some((e) => !world.isHostile(f.id, e)) : id >= CAPITAL_ID ? !world.factions[id - CAPITAL_ID]?.alive || !world.isHostile(f.id, id - CAPITAL_ID) : (world.objectives[id - 1]?.owner ?? -1) >= 0 && !world.isHostile(f.id, world.objectives[id - 1].owner);
  if (over) for (const g of w.op!.groups) tasks.delete(g);
  tellPlan(world, groupsOf(world, f.id) as BattleGroup[], { tasks, refill: new Map(w.refill) }, m);
}

/**
 * A player's arrow without named units (playerOrders.ts): the nearest groups that are `free` for it (default: the player
 * has not tasked them; playerOrders passes its level rule: also those on a command of his of a lower level), enough to be
 * FORCE.ratio x what the enemy can bring to its tip (known within concRadius-like 600 m), at least one. Nearest to the tail first.
 */
export function sizeArrow(world: World, f: Faction, tail: V2, tip: V2, free: (g: BattleGroup) => boolean = (g) => !g.task?.byPlayer): BattleGroup[] {
  const enemy = strengthAt(world, f.id, tip, 600);
  const cand = groupsOf(world, f.id).filter((g) => !g.sea && (g.kind === 'infantry' || g.kind === 'armour') && free(g as BattleGroup) && g.state !== 'spent' && g.state !== 'cut' && g.members.length > 0)
    .sort((p, q) => dist(p.centre, tail) - dist(q.centre, tail) || p.id - q.id);
  const out: BattleGroup[] = [];
  let got = 0;
  for (const g of cand) {
    if (out.length > 0 && got >= enemy * FORCE.ratio) break;
    out.push(g as BattleGroup);
    for (const id of g.members) { const u = world.units.get(id); if (u && u.hp > 0) got += unitValue(u); }
  }
  return out;
}

/** A PlanInput as plain data (the trace saves it; `scripts/lab/trace` replays planForce over the file offline). */
export function plainInput(inp: PlanInput): Record<string, unknown> {
  const { worth, blocks, goals: _g, firingArea: _f, gunsWay: _w, preparation: _p, groups, options, ...rest } = inp;
  return { ...rest, options: options.map((o) => (o.forward ? { ...o, worth: blocks?.(o.id) ?? o.worth } : o)), groups: groups.map((g) => ({ ...g, task: g.task ? { id: g.task.id, kind: g.task.kind, byPlayer: g.task.byPlayer } : null, worth: worth(g) })) };
}

/** What stands on the ground a group on an assault goes for next (its lanes, to the next point of its way; before the assault: round it), ours and what is known of his: groupExec.stripOdds, read by the plan for a group that is held. */
function groundAhead(world: World, g: BattleGroup): { own: number; foe: number } | null {
  const x = g.exec;
  if (!x || !g.task) return null;
  // (stopped as the weaker: the scale it was stopped by, as its executor reads it now)
  if (x.phase === 'held' && x.why === 'reason.group.outmatched' && x.own !== undefined && x.foe !== undefined) return { own: x.own, foe: x.foe };
  const view = worldView(world);
  const c = g.centre;
  if (!x.way?.length || !x.front) return view.strength!(g.owner, { a: { ...c }, b: { ...c }, depthM: GROUP_EXEC.areaMaxM + GROUP_EXEC.enemyClearM });
  const to = x.way[Math.min(x.wp ?? 0, x.way.length - 1)];
  const len = Math.max(1, dist(c, to));
  const rear = { x: c.x - ((to.x - c.x) / len) * GROUP_EXEC.areaMaxM, z: c.z - ((to.z - c.z) / len) * GROUP_EXEC.areaMaxM };
  return view.strength!(g.owner, { a: rear, b: { ...to }, depthM: Math.max(dist(x.front.a, x.front.b) / 2, GROUP_EXEC.areaMaxM) });
}
