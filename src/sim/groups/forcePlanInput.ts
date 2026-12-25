import { LANE_M } from './ownSectors';
import { fireShare } from './groupAmmo';
import { directivePrefer } from './directiveInput';
import { leading, nameDirective } from './directiveName';
import { threatsOf } from '../defenceTable';
import { ENVELOP } from '../envelopTable';
import { ENVELOP_STAT, inPoly, planEnvelop, trappedIn } from '../envelop';
import { paceOf } from './arrive';
import { liftOffer } from '../liftRide';
import { pairRate, pairTime, type RingPart, type PairEnemy, type PairGroup } from './envelopPair';
import { pocketClosed, POCKET_CLOSED, ringOfArms } from './pocketClosed';
import { denyRadii } from '../supplyField';
import { AXES, boldness } from '../sectorAxis';
import { shifted } from '../sectorContact';
import { lookSectors, sectorsOf, type Sector } from '../sectors';
import { strengthAt, unitValue } from '../strength';
import type { Faction, Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { groupsOf, GROUPS, slotOf } from './battleGroups';
import type { Area, BattleGroup, Level } from './contracts';
import { firingArea, preparationOf } from './groupFires';
import { GROUP_EXEC, worldView } from './groupExec';
import { planStyle } from './doctrineInput';
import { SECTOR_COUNT } from '../sectorTable';
import { contractLine, insideLine, layOnLine } from './contractLine';
import { answerDirective } from './directiveAnswer';
import { tellPlan } from './handOver';
import { newRaidMemory, raidInput } from './raidInput';
import { siegeRing } from './siegeRing';
import { pointSeen } from '../fogview';
import { FORMATION } from '../formationTable';
import { envelopNeed, FORCE, newPlanMemory, planForce, type ForcePlan, type OpOption, type PlanInput, type PlanMemory, type Stretch } from './forcePlan';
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
 *   FLOOR / HOLD   floor: the screen the sector's cut asks for. hold: `holdShare` of what he can bring (the drill's
 *                  2 : 1 read from the defender's side), never less than the floor.
 *   THE OPTIONS    an enemy place within reach of a stretch that is not threatened (entry: the nearest); and
 *                  the grand envelopment's geometry (envelop.planEnvelop). The operation under way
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
  /** The ring's groups gather this far behind their entry, on a line of this half width (m). */
  gatherBackM: 200,
  gatherHalfM: 300,
  /** A way over the ground is this much longer than the straight one (measured over the marches of two wars: median 1.14). */
  wayShare: 1.15,
  /** `hold` of what the enemy can bring. */
  holdShare: 0.5,
  /** A river on the way: the option is worth this much less (m of way). */
  riverCostM: 400,
  /** The enemy's capital with no place of his left before it is worth this much more (m of way). */
  capitalBonusM: 2000,
  /** Home: the enemy known within this of the capital is its threat (m); the capital's own ground. */
  /** A place a third hostile side is as near to as we are costs this much way (m) per such side; what an owner has opposite us counts this share of the entry's own enemy cost. */
  contestCostM: 1500,
  ownerShare: 0.25,
  /** A place is defended by what is known to stand AT it: within this (m), the ground of a take task. Men passing by, or racing for it, do not defend it. */
  takeAtM: 150,
  homeM: 900,
  /** So many known enemy units near the capital are a body. */
  homeBodyUnits: 4,
  homeDepthM: 300,
  homeForecastM: 2000,
  /** The price of an entry (see `price`). */
  entryM: 400,
  reachShare: 0.5,
  homeConeRad: 0.5,
  /** An enemy place with less than this share of a mean group's worth near it is not an operation: one group takes it. */
  emptyShare: 0.5,
  /** The ring's ground (m). */
  ringDepthM: 150,
  /** The wish for production: one armour group in this many groups. */
  armourPer: 5,
};
const ENVELOP_ID = 100000;
const CAPITAL_ID = 200000;
const FORWARD_ID = 300000;

const last = new WeakMap<Faction, ForcePlan>();
/** The last table of the side (traces, the HUD). Derived: not saved. */
export const forcePlanOf = (f: Faction): ForcePlan | null => last.get(f) ?? null;
const toSeg = (p: V2, a: Area): number => {
  const len = dist(a.a, a.b);
  if (len < 1) return dist(p, a.a);
  const t = Math.max(0, Math.min(1, ((p.x - a.a.x) * (a.b.x - a.a.x) + (p.z - a.a.z) * (a.b.z - a.a.z)) / (len * len)));
  return dist(p, { x: a.a.x + (a.b.x - a.a.x) * t, z: a.a.z + (a.b.z - a.a.z) * t });
};

/** The place on a stretch nearest to `p`. */
const toOn = (p: V2, a: Area): V2 => {
  const l2 = Math.max(1e-6, (a.b.x - a.a.x) ** 2 + (a.b.z - a.a.z) ** 2);
  const t = Math.max(0, Math.min(1, ((p.x - a.a.x) * (a.b.x - a.a.x) + (p.z - a.a.z) * (a.b.z - a.a.z)) / l2));
  return { x: a.a.x + (a.b.x - a.a.x) * t, z: a.a.z + (a.b.z - a.a.z) * t };
};

/** From the capital toward the known enemies near it, weighed by what they are worth (null: none known). */
function homeBearing(world: World, f: Faction): number | null {
  const c = world.hqPos(f.id);
  let x = 0;
  let z = 0;
  for (const u of world.aliveUnits) {
    const d = dist(u.pos, c);
    if (d < 1 || d > FORCE_IN.homeForecastM || u.hp <= 0 || u.primary === null || !world.isHostile(f.id, u.owner) || !world.knows(f.id, u)) continue;
    x += ((u.pos.x - c.x) / d) * unitValue(u);
    z += ((u.pos.z - c.z) / d) * unitValue(u);
  }
  return x === 0 && z === 0 ? null : Math.atan2(z, x);
}

/** An enemy unit as the home alarm reads it: where it is known to be (`d` from the capital; -1: out of sight, its last place not in sight either). */
export interface HomeSight { id: number; pos: V2; d: number; worth: number }
/**
 * THE HOME ALARM (pure): whom it stands for after this look. `was`: whom it stood for. `now`: the hostile units that
 * are known, and those of `was` that are out of sight with their last place unseen (dead units and units whose last
 * place is in sight and empty are simply not in it). `body`: a body stands at the capital at this look.
 */
export function homeAlarm(was: Readonly<Record<number, { pos: V2; worth: number }>>, now: readonly HomeSight[], body: boolean, homeM: number, forecastM: number): Record<number, { pos: V2; worth: number }> {
  const out: Record<number, { pos: V2; worth: number }> = {};
  for (const u of now) {
    const keep = !!was[u.id] && u.d <= forecastM;
    const join = body && u.d >= 0 && u.d <= homeM;
    if (keep || join) out[u.id] = { pos: u.pos, worth: u.worth };
  }
  return out;
}

export function forceInput(world: World, f: Faction, m: PlanMemory = (f.forcePlan ??= newPlanMemory())): PlanInput {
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
      if (!g.task?.byPlayer && (g.kind === 'infantry' || g.kind === 'armour')) force.push(u);
    }
    worthOf.set(g.id, v);
    value += v;
  }
  const mean = units > 0 ? value / units : 1;

  // the stretches: the sectors' cut, matched to the lasting ones
  const sectors = sectorsOf(f) as readonly Sector[];
  const book = (m.book ??= newStretchBook());
  const { ids, events } = matchStretches(book, sectors.map((s) => ({ a: shifted(s, s.a), b: shifted(s, s.b), facing: s.facing })));
  const areas = sectors.map((s) => ({ a: shifted(s, s.a), b: shifted(s, s.b), depthM: FORCE_IN.depthM }));
  const hot = new Map<number, Level>();
  // (the forecast: a confirmed body on the march toward the line threatens its stretches before it is there)
  // THREE DIFFERENT THINGS. ATTACKED: a body stands inside our line there (`inner`, below): only this raises its hold before an operation.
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
  const seen = new Set<number>();
  for (const k of Object.keys(led).map(Number)) {
    const u = world.units.get(k);
    const r = led[k];
    if (u && u.hp > 0 && world.isHostile(f.id, u.owner) && !world.knows(f.id, u) && r.p && !pointSeen(world, f.id, r.p) && ids.includes(r.s)) seen.add(k);
  }
  for (const u of world.units.values()) {
    if (u.hp <= 0 || u.primary === null || !world.isHostile(f.id, u.owner) || !world.knows(f.id, u)) continue;
    let at = -1;
    let bd = FORCE_IN.enemyReachM;
    areas.forEach((a, i) => { const d = toSeg(u.pos, a); if (d < bd - 1e-6) { bd = d; at = i; } });
    if (at < 0) continue;
    seen.add(u.id);
    const rec = led[u.id];
    if (!rec) led[u.id] = { s: ids[at], v: u.def.costP + u.def.costM, armour: slotOf(u) === 'tank', p: { x: u.pos.x, z: u.pos.z } };
    else { rec.s = ids[at]; rec.p = { x: u.pos.x, z: u.pos.z }; }
  }
  for (const k of Object.keys(led)) if (!seen.has(Number(k))) delete led[Number(k)];
  const entered = new Map<number, number>();
  const armour = new Set<number>();
  for (const r of Object.values(led)) { entered.set(r.s, (entered.get(r.s) ?? 0) + r.v); if (r.armour) armour.add(r.s); }
  const beside = (p: Area, q: Area): boolean => Math.min(dist(p.a, q.a), dist(p.a, q.b), dist(p.b, q.a), dist(p.b, q.b)) <= FORCE.besideM;
  // (THE ENEMY IS A BUDGET TOO: every unit of his is entered at ONE stretch, so the holds together never ask for more than his real force can)
  const enemyAt = (i: number): number => entered.get(ids[i]) ?? 0;
  // HOME: the capital is a stretch of its own. What is known of the enemy near it is its hold, in full (nothing behind it).
  // (a BODY, not a sighting: a confirmed threat near it, or at least homeBodyUnits known within homeM. One scout takes no group and stops no economy.)
  // (AND NOT WHAT STANDS BEFORE OUR LINE: that is the line's, and is entered there. Where two capitals lie 960 m apart the
  // enemy's army at its own base was within homeM of ours; it was entered at the line and at the capital, and 13 of 18
  // groups stood in the town for the whole war.)
  /** How far a place lies before our line (m; negative: behind it), at the stretch nearest to it; null: no stretch within reach. */
  const beforeLine = (p: V2): number | null => {
    let i = -1;
    let bd = FORCE_IN.enemyReachM;
    areas.forEach((a, k) => { const d = toSeg(p, a); if (d < bd - 1e-6) { bd = d; i = k; } });
    if (i < 0) return null;
    const a = areas[i];
    const len2 = Math.max(1e-6, (a.b.x - a.a.x) ** 2 + (a.b.z - a.a.z) ** 2);
    const t = Math.max(0, Math.min(1, ((p.x - a.a.x) * (a.b.x - a.a.x) + (p.z - a.a.z) * (a.b.z - a.a.z)) / len2));
    const facing = sectors[i].facing;
    return (p.x - a.a.x - (a.b.x - a.a.x) * t) * Math.cos(facing) + (p.z - a.a.z - (a.b.z - a.a.z) * t) * Math.sin(facing);
  };
  const atHome = (p: V2): boolean => dist(p, world.hqPos(f.id)) <= FORCE_IN.homeM && (beforeLine(p) ?? -1) <= 0;
  let homeN = 0;
  let homeW = 0;
  for (const u of world.units.values()) if (u.hp > 0 && u.primary !== null && world.isHostile(f.id, u.owner) && world.knows(f.id, u) && atHome(u.pos)) { homeN++; homeW += u.def.costP + u.def.costM; }
  const homeBody = homeN >= FORCE_IN.homeBodyUnits || threatsOf(f).some((t) => atHome(t.pos));
  // (THE SAME ECONOMY AT HOME: what the body at the capital weighs, in the table's own measure, and not more; the
  // capital's own garrison counts first, so only what it cannot carry is asked of the field force)
  const garrison = groups.reduce((n, g) => n + (g.task?.kind === 'garrison' && dist(g.centre, world.hqPos(f.id)) <= FORCE_IN.homeM ? worthOf.get(g.id) ?? 0 : 0), 0);
  const homeAll = homeBody ? homeW : 0;
  // THE HOME ALARM ENDS BY AN EVENT, not by a step over a radius: it is raised when a body stands at the capital and
  // stands for the units it was raised for (and who joins them there). A unit goes from it by the events of the
  // enemy ledger: it is dead; it is seen beyond the forecast distance (where a body is no longer even a threat to
  // the capital) or before our line, out of its ground; or the place it was last seen at is in sight and it is not there.
  {
    const c = world.hqPos(f.id);
    const was = m.homeBody ?? {};
    const now: HomeSight[] = [];
    for (const u of world.units.values()) {
      if (u.hp <= 0 || u.primary === null || !world.isHostile(f.id, u.owner)) continue;
      if (world.knows(f.id, u)) {
        const before = beforeLine(u.pos) ?? -1;
        // (out of our ground again: gone from the capital; before the line but still in the line's ground: nobody new, and whom it stands for stays)
        if (before <= FORCE_IN.depthM) now.push({ id: u.id, pos: { ...u.pos }, d: before > 0 ? Math.max(dist(u.pos, c), FORCE_IN.homeM + 1) : dist(u.pos, c), worth: u.def.costP + u.def.costM });
      }
      else if (was[u.id] && !pointSeen(world, f.id, was[u.id].pos)) now.push({ id: u.id, pos: was[u.id].pos, d: -1, worth: was[u.id].worth });
    }
    m.homeBody = homeAlarm(was, now, homeAll > 0, FORCE_IN.homeM, FORCE_IN.homeForecastM);
  }
  const alarm = Object.values(m.homeBody);
  const alarmW = alarm.reduce((n, r) => n + r.worth, 0);
  // (the capital's hold is what the alarm stands for: it does not go when one of them steps over the radius)
  const home = Math.max(0, alarmW - garrison);
  let homeComing = false;
  // (the forecast: a confirmed body within homeForecastM whose head points at the capital)
  for (const t of threatsOf(f)) {
    const c = world.hqPos(f.id);
    const d = dist(t.pos, c);
    if (d <= FORCE_IN.homeM || d > FORCE_IN.homeForecastM || !(t.closing > 0)) continue;
    const to = Math.atan2(c.z - t.pos.z, c.x - t.pos.x);
    const off = Math.abs(Math.atan2(Math.sin(to - (t.headDir ?? t.dir)), Math.cos(to - (t.headDir ?? t.dir))));
    // (a body on its way is a THREAT to the capital: it places the reserve; it raises no hold before it is there)
    if (off <= FORCE_IN.homeConeRad) homeComing = true;
  }
  // (INSIDE IS BEHIND THE LINE AS IT IS HELD: a body, not a scout, by where each of them was last seen. ThreatRecord.inPocket counts from the
  // shoulders beside a dent of the cut, mostly ground before our line: it stood in 84 - 95 % of all looks, and a line that is always
  // broken into always falls back)
  // (… and behind a stretch, not past an end of the line: where no line runs nobody is behind it)
  const facesUs = (p: V2): boolean => {
    let i = -1;
    let bd = Infinity;
    areas.forEach((a, k) => { const d = toSeg(p, a); if (d < bd - 1e-6) { bd = d; i = k; } });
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
  const inner = new Map<number, { n: number; v: number; x: number; z: number }>();
  for (const r of Object.values(led)) {
    if (!r.p || (beforeLine(r.p) ?? 1) >= 0 || !facesUs(r.p)) continue;
    const b = inner.get(r.s) ?? { n: 0, v: 0, x: 0, z: 0 };
    b.n++; b.v += r.v; b.x += r.p.x * r.v; b.z += r.p.z * r.v;
    inner.set(r.s, b);
  }
  const bodies = [...inner].filter(([, b]) => b.n >= FORCE_IN.homeBodyUnits).sort((p, q) => p[1].v - q[1].v || p[0] - q[0]);
  const bodyAt = new Map(bodies);
  /** Who is in the fight for a stretch: of what is entered there, what stands within `entryM` of it. (Not all that stands behind it for a kilometre: one squad inside our line asked for a hold against his whole army) */
  const fights = (i: number): number => { let n = 0; for (const r of Object.values(led)) if (r.s === ids[i] && r.p && toSeg(r.p, areas[i]) <= FORCE_IN.entryM) n += r.v; return n; };
  const stretches: Stretch[] = sectors.map((s, i) => {
    const enemy = enemyAt(i);
    const floor = s.required * mean;
    // (ATTACKED is only a confirmed body inside our ground. In contact and outmatched is THREATENED: it places the reserve and raises no hold.)
    const attacked = bodyAt.has(ids[i]);
    const threatened = !attacked && ((hot.get(s.id) ?? 0) >= 1 || s.threat === 2);
    return { id: ids[i], area: areas[i], facing: s.facing, floor, hold: attacked ? Math.max(floor, fights(i) * FORCE_IN.holdShare) : floor, enemy, threat: (attacked ? 3 : threatened ? 1 : 0) as Level, attacked, threatened };
  });

  // (the shoulders of a break-in: the stretches beside a threatened one are held in full and give nothing away)
  stretches.forEach((s, i) => { if (s.threat < 2 && stretches.some((o, k) => k !== i && o.threat >= 2 && beside(areas[k], areas[i]))) s.shoulder = true; });
  if (home > 0 || homeComing || sectors.length === 0) stretches.push({ id: -1, area: { a: { ...world.hqPos(f.id) }, b: { ...world.hqPos(f.id) }, depthM: FORCE_IN.homeDepthM }, facing: 0, floor: 0, hold: home, enemy: home, threat: (home > 0 ? 3 : homeComing ? 1 : 0) as Level, attacked: home > 0, threatened: home <= 0 && homeComing });

  // the options
  const capitals = world.factions.filter((e) => e.alive && e.id !== f.id).map((e) => world.hqPos(e.id));
  const options: OpOption[] = [];
  const placesOf = new Map<number, number>();
  // (a) THE PRICE OF AN ENTRY: what the defender can bring to it in the time our approach takes — the enemy known
  // within `entryM` of the ground before it, widened by `reachShare` of the way our nearest groups have to it.
  const freeG = groups.filter((g) => (g.kind === 'infantry' || g.kind === 'armour') && !g.task?.byPlayer);
  // His units entered at ANOTHER stretch of ours are needed there (what our line holds cannot come), so they are not in
  // the price unless they stand within `entryM` already.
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
  // (THE PRICE IS WHO CAN BE THERE WHEN WE ARE: whoever stands beside the way (`besideWay`) from the entry to the ground the effort goes
  // for, and whoever comes to it over the ground, at the pace his groups march at (reckoned like ours), in the time our effort takes across it. Before, everybody
  // in a circle that grew with our approach counted, at no time of his own, and what he would raise meanwhile on top; ours was not
  // counted. Where two armies stand 700 m apart that was his whole army at every entry, and neither side ever began.)
  const footG = freeG.filter((g) => g.kind === 'infantry');
  const slowestOf = (g: BattleGroup): number => Math.min(50, ...g.members.map((id) => world.units.get(id)).filter((u): u is Unit => !!u && u.hp > 0).map((u) => u.def.speed));
  const effortMps = footG.length > 0 ? footG.reduce((n, g) => n + paceOf('infantry', slowestOf(g), tempo), 0) / footG.length : 1;
  /** How far beside a thrust what stands there is met by it (m): as far as the thrust is long, `entryM` at most, a weapon's reach at least. */
  const besideWay = (a: V2, b: V2): number => Math.max(FORCE.attackDepthM, Math.min(FORCE_IN.entryM, dist(a, b)));
  const price = (entry: V2, to: V2): number => {
    const way: Area = { a: entry, b: to, depthM: 0 };
    const wide = besideWay(entry, to);
    const inS = (dist(entry, to) * FORCE_IN.wayShare) / Math.max(0.5, effortMps);
    let own = -1;
    let bd = Infinity;
    areas.forEach((a, i) => { const d = toSeg(entry, a); if (d < bd - 1e-6) { bd = d; own = ids[i]; } });
    let sum = 0;
    for (const u of world.units.values()) {
      if (u.hp <= 0 || u.primary === null || !world.isHostile(f.id, u.owner) || !world.knows(f.id, u)) continue;
      const d = toSeg(u.pos, way);
      if (d <= wide) { sum += u.def.costP + u.def.costM; continue; }
      const rec = led[u.id];
      if (rec && rec.s !== own && heldNow.has(rec.s)) continue;
      if (((d - wide) * FORCE_IN.wayShare) / Math.max(0.1, paceOf(u.def.kind === 'vehicle' ? 'armour' : 'infantry', u.def.speed, tempo)) <= inS) sum += u.def.costP + u.def.costM;
    }
    return sum;
  };
  // THE ENEMY'S GROUND before an entry: the middle of what is entered at that stretch, when it stands clearly before the
  // objective (else the effort goes for the objective itself).
  // (a) WHAT IS KNOWN ON THE AXIS: everything in the ledger within entryM of the line from the entry to its ground.
  // The price at the choice is never less; the decisions after it (go, feed, give up) read this and nothing else.
  const onAxis = (entry: V2, to: V2): number => { let n = 0; for (const r of Object.values(led)) if (r.p && toSeg(r.p, { a: entry, b: to, depthM: 0 }) <= besideWay(entry, to)) n += r.v; return n; };
  // (c) WHAT HE RAISES WHILE WE APPROACH, from what is known: both sides raise men by the same rules, so his rate is
  // ours (what we raised since the start, per second) by his places against ours; over our approach time; and of
  // that the share that reaches an entry (reachShare, as for his units in reach).
  const ownPlaces = Math.max(1, world.objectives.filter((o) => o.owner === f.id).length);
  const grown = (m.grown ??= { at: world.time, worth: force.reduce((n, u) => n + u.def.costP + u.def.costM, 0) });
  const raised = Math.max(0, force.reduce((n, u) => n + u.def.costP + u.def.costM, 0) - grown.worth) / Math.max(1, world.time - grown.at);
  const pace = Math.max(0.5, force.length > 0 ? Math.min(...force.map((u) => u.def.speed).filter((v) => v > 0), 99) : 1);
  const raisedBy = (owner: number, entry: V2): number => {
    const ds = freeG.map((g) => dist(g.centre, entry)).sort((p, q) => p - q).slice(0, 4);
    const approach = ds.length > 0 ? ds.reduce((p, q) => p + q, 0) / ds.length : 0;
    const his = world.objectives.filter((o) => o.owner === owner).length;
    return raised * (his / ownPlaces) * (approach / pace) * FORCE_IN.reachShare;
  };
  // (BEFORE it: nearer to the entry than the objective is, and on the way there. The middle of everything entered at the stretch lay
  // behind the objective wherever his army stands in depth: on the smallest map, at his capital, and the effort was priced against all of it)
  const groundOf = (sid: number, obj: V2, entry: V2): V2 | undefined => {
    const way = dist(entry, obj);
    const before = (p: V2): boolean => dist(p, entry) < way && toSeg(p, { a: entry, b: obj, depthM: 0 }) <= FORCE_IN.entryM;
    let n = 0;
    let x = 0;
    let z = 0;
    for (const r of Object.values(led)) if (r.s === sid && r.p && before(r.p)) { n++; x += r.p.x; z += r.p.z; }
    if (n === 0) return undefined;
    const g = { x: x / n, z: z / n };
    return dist(g, obj) > FORCE.attackDepthM ? g : undefined;
  };
  // WHOSE PLACE: the enemy who is weakest opposite us before the stronger ones (what stands opposite us of each, from
  // the ledger), and not a meeting place: a place that a third hostile side has no farther to than we have is one where
  // he will be met as well, and costs what his arrival there would.
  const opposite = new Map<number, number>();
  for (const [k, r] of Object.entries(led)) { const u = world.units.get(Number(k)); if (u) opposite.set(u.owner, (opposite.get(u.owner) ?? 0) + r.v); }
  const contest = (p: V2, owner: number): number => {
    let n = 0;
    for (const e of world.factions) if (e.alive && e.id !== f.id && e.id !== owner && world.isHostile(f.id, e.id) && dist(world.hqPos(e.id), p) <= dist(world.hqPos(f.id), p)) n++;
    return n * FORCE_IN.contestCostM;
  };
  const walkIns: { id: number; pos: V2 }[] = [];
  const fitG = groups.filter((g) => g.kind === 'infantry' || g.kind === 'armour');
  const meanGroup = fitG.length > 0 ? fitG.reduce((n, g) => n + (worthOf.get(g.id) ?? 0), 0) / fitG.length : 0;
  const hq = world.hqPos(f.id);
  world.objectives.forEach((o, k) => {
    if (o.owner < 0 || o.owner === f.id || !world.isHostile(f.id, o.owner) || capitals.some((c) => dist(c, o.pos) <= AXES.capitalClearM)) return;
    placesOf.set(o.owner, (placesOf.get(o.owner) ?? 0) + 1);
    let best = -1;
    sectors.forEach((s, i) => {
      const d = dist(s.standMid, o.pos);
      if (d > AXES.targetMaxM || d < 120 || stretches[i].threat >= 2) return;
      if (best < 0 || d < dist(sectors[best].standMid, o.pos) - 1e-6) best = i;
    });
    if (best < 0) return;
    const s = sectors[best];
    const ground0 = groundOf(ids[best], o.pos, s.standMid);
    const axisEnemy = onAxis(s.standMid, ground0 ?? o.pos);
    const enemy = Math.max(price(s.standMid, ground0 ?? o.pos), strengthAt(world, f.id, o.pos, 250), axisEnemy);
    const river = s.river === 'crossing';
    // (an approach march is not a main effort: a place with next to nothing near it is taken by one group)
    if (enemy < meanGroup * FORCE_IN.emptyShare) { walkIns.push({ id: k + 1, pos: { ...o.pos } }); return; }
    // (worth: near and weakly held first, a river costs; the same measure for every side)
    options.push({ id: k + 1, kind: 'single', entry: { ...s.standMid }, axis: [shifted(s, s.standMid, -AXES.tailBackM), { ...o.pos }], ground: ground0, enemy, axisEnemy, armour: armour.has(ids[best]), river, worth: -(dist(s.standMid, o.pos) + enemy * AXES.enemyCostM + (river ? FORCE_IN.riverCostM : 0) + contest(o.pos, o.owner) + (opposite.get(o.owner) ?? 0) * AXES.enemyCostM * FORCE_IN.ownerShare) });
  });
  // THE ENEMY CAPITAL, the objective that ends a war: a siege. Offered for the FINISH TARGET: the hostile side with
  // the fewest places left whose capital is within reach of the line (ties: the nearer, then the lower number).
  let finish: { e: Faction; d: number; i: number } | null = null;
  for (const e of world.factions) {
    if (!e.alive || e.id === f.id || !world.isHostile(f.id, e.id)) continue;
    const c = world.hqPos(e.id);
    let best = -1;
    sectors.forEach((s, i) => { if (stretches[i].threat < 2 && (best < 0 || dist(s.standMid, c) < dist(sectors[best].standMid, c) - 1e-6)) best = i; });
    if (best < 0 || dist(sectors[best].standMid, c) > AXES.targetMaxM) continue;
    const d = dist(sectors[best].standMid, c);
    // (a siege under way keeps its target: the choice changes when that side is gone or out of reach)
    const rank = (x: { e: Faction; d: number }): number => (m.op?.option.id === CAPITAL_ID + x.e.id ? -1e9 : 0) + (placesOf.get(x.e.id) ?? 0) * 1e6 + x.d;
    if (!finish || rank({ e, d }) < rank(finish) - 1e-6) finish = { e, d, i: best };
  }
  if (finish) {
    const c = world.hqPos(finish.e.id);
    const s = sectors[finish.i];
    const enemy = Math.max(stretches[finish.i].enemy, strengthAt(world, f.id, c, AXES.capitalClearM));
    const from = Math.atan2(s.standMid.z - c.z, s.standMid.x - c.x);
    // (the ring: the two far sides, so that nothing comes in or out while the storm goes in from ours)
    const ring: Area[] = siegeRing(world, finish.e.id, from, FORCE_IN.ringDepthM);
    // (worth: the war's end is worth the way to it once the places before it are gone)
    options.push({ id: CAPITAL_ID + finish.e.id, kind: 'single', entry: { ...s.standMid }, axis: [shifted(s, s.standMid, -AXES.tailBackM), { ...c }], ground: groundOf(ids[finish.i], c, s.standMid), enemy, armour: armour.has(ids[finish.i]), river: s.river === 'crossing', ring, worth: -(finish.d + enemy * AXES.enemyCostM) + (placesOf.get(finish.e.id) ? 0 : FORCE_IN.capitalBonusM) });
  }
  options.sort((p, q) => q.worth - p.worth || p.id - q.id);
  const offered = options.slice(0, FORCE_IN.options);
  // THE SMALLER BLOW: his bodies that stand forward, before a stretch of ours, each with what is known round it. Where two armies are
  // alike no place of his can be paid for as long as he stands behind it in mass; what he has pushed forward can. A limited attack: it
  // takes that ground and ends. The plan turns to these when nothing better can be paid (OpOption.forward).
  sectors.forEach((s, i) => {
    if (stretches[i].threat >= 2) return;
    let n = 0;
    let x = 0;
    let z = 0;
    let v = 0;
    for (const r of Object.values(led)) {
      if (r.s !== ids[i] || !r.p) continue;
      const b = beforeLine(r.p);
      if (b === null || b <= 0 || b > FORCE_IN.entryM) continue;
      n++; v += r.v; x += r.p.x * r.v; z += r.p.z * r.v;
    }
    if (n < FORCE_IN.homeBodyUnits) return;
    const ground = { x: x / v, z: z / v };
    const c = toOn(ground, areas[i]);
    const enemy = Math.max(price(c, ground), onAxis(c, ground));
    const back = { x: c.x - Math.cos(s.facing) * AXES.tailBackM, z: c.z - Math.sin(s.facing) * AXES.tailBackM };
    offered.push({ id: FORWARD_ID + ids[i], kind: 'single', forward: true, entry: c, axis: [back, { ...ground }], ground, enemy, axisEnemy: onAxis(c, ground), armour: armour.has(ids[i]), river: false, worth: v / Math.max(1, enemy) });
  });
  // (the one the player named is on the table whatever its rank)
  const wanted = f.directive.manual ? directivePrefer(f.directive, options, stretches)?.option : undefined;
  const byName = options.find((o) => o.id === wanted);
  if (byName && !offered.includes(byName)) offered.push(byName);
  // (the operation under way stays offered while its reason stands, whatever its rank among the options now)
  const cur = m.op?.option;
  // (d) an objective is offered as long as it is the enemy's, whatever its entry reads now; `gone` says it is not
  const gone: number[] = [];
  if (cur?.forward) {
    // (as it was begun: its ground does not follow him. Nobody known on it any more: it is ours for the walking)
    const k = offered.findIndex((o) => o.id === cur.id);
    if (k >= 0) offered.splice(k, 1);
    const known = onAxis(cur.entry, cur.ground!);
    if (known > 0) offered.push({ ...cur, enemy: Math.max(1, price(cur.entry, cur.ground!)), axisEnemy: known });
    else gone.push(cur.id);
  } else if (cur && cur.kind === 'single' && !offered.some((o) => o.id === cur.id)) {
    const still = options.find((o) => o.id === cur.id);
    if (still) offered.push(still);
    else if (cur.id >= CAPITAL_ID) { if (world.factions[cur.id - CAPITAL_ID]?.alive) offered.push({ ...cur, enemy: Math.max(1, price(cur.entry, cur.ground ?? cur.axis[cur.axis.length - 1])), axisEnemy: onAxis(cur.entry, cur.ground ?? cur.axis[cur.axis.length - 1]) }); else gone.push(cur.id); }
    else { const o = world.objectives[cur.id - 1]; if (o && o.owner >= 0 && o.owner !== f.id && world.isHostile(f.id, o.owner)) offered.push({ ...cur, enemy: Math.max(1, price(cur.entry, cur.ground ?? cur.axis[cur.axis.length - 1])), axisEnemy: onAxis(cur.entry, cur.ground ?? cur.axis[cur.axis.length - 1]) }); else gone.push(cur.id); }
  }
  const bold = boldness(world, f);
  /** What a group holds standing (m): its fighting units two deep, each pair its denied width and the gap that still lets nobody through (a chain one deep would hold twice as much and is what a group does not stand in). */
  const standM = (g: BattleGroup): number => Math.max(1, g.members.reduce((n, id) => { const u = world.units.get(id); return n + (u && u.hp > 0 && u.primary !== null ? denyRadii(u).deny + POCKET_CLOSED.gapM / 2 : 0); }, 0));
  // (WHAT AN ARM FACES: what is known at its break-in, and on its run to the junction what stands OUTSIDE the ring.
  // What stands inside the ring beside the run is the body being cut off — the object, not the price.)
  const armFacesOf = (tails: readonly V2[], breaks: readonly V2[], junction: V2, k: number): number => {
    const ringP = [tails[0], breaks[0], junction, breaks[1], tails[1]];
    return onAxis(tails[k], breaks[k]) + Object.values(led).reduce((n, r) => n + (r.p && toSeg(r.p, { a: breaks[k], b: junction, depthM: 0 }) <= FORCE_IN.entryM && toSeg(r.p, { a: tails[k], b: breaks[k], depthM: 0 }) > besideWay(tails[k], breaks[k]) && !inPoly(r.p, ringP) ? r.v : 0), 0);
  };
  /** What is KNOWN between two arms (worth): the ledger's entries last seen inside the ring. */
  const between = (ring: readonly V2[]): number => Object.values(led).reduce((n, r) => n + (r.p && inPoly(r.p, ring) ? r.v : 0), 0);
  // THE GROUND'S BEST PAIR OF ENTRIES is asked of envelop.planEnvelop: ways are found there (tens of milliseconds), so
  // the question belongs to DECISION POINTS only: a choice of operation after one has ended; the entry taken or the
  // first echelon stopped (`arm`); and, while nothing is under way, when what is known opposite the line or our own
  // number has changed by the failure lesson's step (FORCE.againShare) since it was last asked. Between those the
  // last answer stands. A pair without an object (known between the arms against what the arms face) is refused
  // before any way is looked for.
  const askEnvelop = (point: 'choice' | 'arm'): { e: NonNullable<PlanMemory['envAsk']>['e']; why: string } => {
    const known = sectors.reduce((n, s) => n + s.enemy, 0);
    const ended = m.ended?.length ? m.ended[m.ended.length - 1].at : -1;
    const a = m.envAsk;
    const step = !!a && (known * FORCE.againShare > a.known || known < a.known * FORCE.againShare || force.length * FORCE.againShare > a.force || force.length < a.force * FORCE.againShare);
    if (!a || point === 'arm' || (!m.op && (a.ended !== ended || step))) {
      const before = { ...SECTOR_COUNT };
      ENVELOP_STAT.note = '';
      // (THE RATING of a pair: the worth still inside when the RING BEHIND IT STANDS, per force needed and per hour that force is tied up, from now until the ring stands — the time by where our groups
      // stand now, envelopPair.pairTime; the price of the envelopment as a whole, forcePlan.envelopNeed; refused when it
      // has no object, cannot be paid from what stands above the floors, or when nobody is there to stand on the ring)
      const fitG2 = groups.filter((g) => (g.kind === 'infantry' || g.kind === 'armour') && !g.task?.byPlayer && g.state !== 'spent' && g.state !== 'cut');
      const have = fitG2.reduce((n, g) => n + (worthOf.get(g.id) ?? 0), 0);
      const meanG = fitG2.length > 0 ? have / fitG2.length : 1;
      const frontM = fitG2.length > 0 ? fitG2.reduce((n, g) => n + standM(g), 0) / fitG2.length : 800;
      const spend = have - stretches.reduce((n, x) => n + x.floor, 0);
      const style2 = planStyle(world, f);
      const foeId = world.factions.find((x) => x.alive && x.id !== f.id && world.isHostile(f.id, x.id))?.id ?? -1;
      const slowest = (g: BattleGroup): number => paceOf(g.kind, Math.min(...g.members.map((id) => world.units.get(id)).filter((u): u is Unit => !!u && u.hp > 0).map((u) => u.def.speed), 50), world.data.rules.proposed_defaults.tempo_move_multiplier ?? 1);
      // (two deep on the ring: half looks in, half looks out, as envelopNeed prices it)
      const ringers: PairGroup[] = fitG2.map((g) => ({ id: g.id, armour: g.kind === 'armour', at: g.centre, mps: slowest(g), standM: standM(g) / 2, squads: g.kind === 'infantry' ? g.members.length : 0 }));
      const lift = liftOffer(world, f.id);
      const dealt = new Map<string, readonly RingPart[]>();
      const pairKey = (j: V2, a: V2, b: V2): string => [j, a, b].map((q) => `${Math.round(q.x)},${Math.round(q.z)}`).join(' ');
      const foes: PairEnemy[] = Object.entries(led).flatMap(([id, r]) => {
        const u = world.units.get(Number(id));
        if (!r.p || !u) return [];
        return [{ at: r.p, mps: u.def.speed, worth: r.v, held: !!world.spatial.findOwner(r.p.x, r.p.z, (u.primary?.range ?? 0) + ENVELOP.pinReachM, 1 << f.id, (o) => o.hp > 0 && o.primary !== null && !o.routing) }];
      });
      const e = planEnvelop(world, f, force, true, (tails, breaks, junction) => {
        const object = between([tails[0], breaks[0], junction, breaks[1], tails[1]]);
        const faced = [0, 1].reduce((n, k) => n + Math.max(1, armFacesOf(tails, breaks, junction, k)) + raisedBy(foeId, tails[k]), 0);
        if (object <= faced) return 'noObject';
        const need = envelopNeed({ faced, ringM: dist(tails[0], junction) + dist(junction, tails[1]), object, meanGroup: meanG, frontageM: frontM, minRatio: FORCE.minRatio * style2.ratio });
        ENVELOP_STAT.note = `the last pair rated needs ${Math.round(need.all)} (spearheads ${Math.round(need.spear)}, ring ${Math.round(need.ring)}, clearing ${Math.round(need.clear)}) of ${Math.round(spend)} above the floors, to cut off ${Math.round(object)}`;
        if (need.all > spend) return 'cannotPay';
        const ringP = [tails[0], breaks[0], junction, breaks[1], tails[1]];
        const t = pairTime({ tails, breaks, junction }, ringers, foes.filter((x) => inPoly(x.at, ringP)), lift);
        if (!Number.isFinite(t.ringS)) return 'noRing';
        dealt.set(pairKey(junction, tails[0], tails[1]), t.ring);
        // (what is caught must be worth more than the arms face: the same rule on the straight ways, before any way is looked for)
        if (t.caught <= faced) return 'bodyOutFirst';
        return { rate: pairRate(t, need.all), faced, shutS: (p) => t.shutS(p) - t.knowS };
      });
      const why = e ? '' : (ENVELOP_STAT.note ? `${ENVELOP_STAT.note}: ` : '') + (Object.keys(SECTOR_COUNT).filter((k) => k.startsWith('envelopRefused:') && SECTOR_COUNT[k] !== (before[k] ?? 0)).map((k) => k.slice(15)).join(',') || 'the ground gave no pair of entries');
      m.envAsk = { key: '', known, force: force.length, ended, at: world.time, e: e ? { tails: [{ ...e.tails[0] }, { ...e.tails[1] }], breaks: [{ ...e.breaks[0] }, { ...e.breaks[1] }], junction: { ...e.junction }, score: e.score, caught: e.caught ?? 0, deal: (dealt.get(pairKey(e.junction, e.tails[0], e.tails[1])) ?? []).map((x) => ({ id: x.id, arm: x.arm })), note: ENVELOP_STAT.note } : null, why };
    }
    return { e: m.envAsk!.e, why: m.envAsk!.why };
  };
  if (cur && cur.kind === 'envelop') {
    // (assault: as it was begun; sealed: while somebody is left in the ring)
    const ring = [cur.entry, cur.axis[1] ?? cur.entry, cur.axis[cur.axis.length - 1], cur.axis2?.[1] ?? cur.entry2!, cur.entry2!];
    const inside = trappedIn(world, f, ring);
    if (m.op!.phase === 'assault') {
      offered.push(cur);
      // (A PINCER MADE OF A SINGLE EFFORT keeps that one's objective: its place no longer the enemy's AND nobody known between the arms is its end)
      if (cur.ground && inside.length === 0) {
        const o = world.objectives[cur.id - 1];
        if (cur.id >= CAPITAL_ID ? !world.factions[cur.id - CAPITAL_ID]?.alive : !!o && !(o.owner >= 0 && o.owner !== f.id && world.isHostile(f.id, o.owner))) gone.push(cur.id);
      }
    } else if (inside.length > 0) {
      // (THE CLEARING FORCE GOES WHERE HE IS: it stays at a place while a known body stands on that ground, then goes to the one nearest to it)
      const was = cur.clearAt ?? cur.pocket ?? cur.axis[cur.axis.length - 1];
      const near = [...inside].sort((p, q) => dist(p.pos, was) - dist(q.pos, was) || p.id - q.id)[0];
      offered.push(dist(near.pos, was) <= FORCE_IN.clearM ? cur : { ...cur, clearAt: { ...near.pos } });
    } else gone.push(cur.id);
  } else if (force.length > 0) {
    // (offered at every look, whatever the boldness and whether or not a single operation is under way — one may end
    // and the next be chosen in the same look; the ground is asked again only on new knowledge: askEnvelop)
    const { e } = askEnvelop('choice');
    if (e) {
      const nearest = (p: V2): number => { let b = 0; areas.forEach((a, i) => { if (toSeg(p, a) < toSeg(p, areas[b]) - 1e-6) b = i; }); return b; };
      const i0 = nearest(e.tails[0]);
      const i1 = nearest(e.tails[1]);
      const pocket = { x: (e.tails[0].x + e.tails[1].x + e.junction.x) / 3, z: (e.tails[0].z + e.tails[1].z + e.junction.z) / 3 };
      /** Where the ring's groups gather: across the way in, behind the entry (out of the arm's way), on the map. */
      const gatherAt = ([tail, brk]: [V2, V2]): Area => {
        const d = Math.max(1, dist(tail, brk));
        const ux = (brk.x - tail.x) / d, uz = (brk.z - tail.z) / d;
        const edge = GROUP_EXEC.areaMaxM;
        const at = (side: number): V2 => ({ x: Math.max(edge, Math.min(world.terrain.width - edge, tail.x - ux * FORCE_IN.gatherBackM - uz * side)), z: Math.max(edge, Math.min(world.terrain.depth - edge, tail.z - uz * FORCE_IN.gatherBackM + ux * side)) });
        return { a: at(-FORCE_IN.gatherHalfM), b: at(FORCE_IN.gatherHalfM), depthM: FORCE.attackDepthM };
      };
      const armFaces = (k: 0 | 1): number => armFacesOf(e.tails, e.breaks, e.junction, k);
      // (the object: of what is known between the arms, the part that cannot be out before they close)
      const object = Math.min(e.caught, between([e.tails[0], e.breaks[0], e.junction, e.breaks[1], e.tails[1]]));
      // (what an arm faces is what the pair was rated on, not the whole stretch at its entry: much of that stands inside the ring and is the object)
      if (areas.length > 1 && i0 !== i1) offered.push({
        id: ENVELOP_ID, kind: 'envelop', worth: e.score,
        entry: { ...e.tails[0] }, axis: [e.tails[0], e.breaks[0], e.junction].map((p) => ({ ...p })), enemy: Math.max(1, armFaces(0)) + raisedBy(world.factions.find((x) => x.alive && x.id !== f.id && world.isHostile(f.id, x.id))?.id ?? -1, e.tails[0]), armour: armour.has(ids[i0]) || armour.has(ids[i1]),
        entry2: { ...e.tails[1] }, axis2: [e.tails[1], e.breaks[1], e.junction].map((p) => ({ ...p })), enemy2: Math.max(1, armFaces(1)),
        // (the ring runs from each ENTRY, not from the break-in: the entry stretch is held by nobody else once the arm is through, and is a way out)
        ring: [{ a: { ...e.tails[0] }, b: { ...e.junction }, depthM: FORCE_IN.ringDepthM }, { a: { ...e.junction }, b: { ...e.tails[1] }, depthM: FORCE_IN.ringDepthM }],
        pocket, object, deal: e.deal, gather: [gatherAt([e.tails[0], e.breaks[0]]), gatherAt([e.tails[1], e.breaks[1]])],
      });
    }
  }
  // places nobody holds, nearest to the capital first: as many as there are groups
  const takes = world.objectives.map((o, k) => ({ id: k + 1, pos: o.pos, owner: o.owner })).filter((o) => o.owner < 0).sort((p, q) => dist(p.pos, hq) - dist(q.pos, hq) || p.id - q.id).map((o) => ({ id: o.id, pos: { ...o.pos } })).concat(walkIns).sort((p, q) => dist(p.pos, hq) - dist(q.pos, hq) || p.id - q.id).map((t) => ({ ...t, far: world.factions.some((e) => e.alive && e.id !== f.id && world.isHostile(f.id, e.id) && dist(world.hqPos(e.id), t.pos) < dist(hq, t.pos)), enemy: Object.values(led).reduce((n, r) => n + (r.p && dist(r.p, t.pos) <= FORCE_IN.takeAtM ? r.v : 0), 0) }));
  // a break-in: the confirmed threat that has gone deepest into our line; else a cut group to relieve
  let counter: PlanInput['counter'] = null;
  // (two arms closing: strike the WEAKER arm; one break-in: that one)
  if (bodies.length > 0) { const b = bodies[0][1]; counter = { pos: { x: b.x / b.v, z: b.z / b.v }, enemy: b.v }; }
  const innerAt = new Set(bodies.map(([sid]) => sectors[ids.indexOf(sid)]?.id));
  const ins = threatsOf(f).filter((t) => t.level >= 2 && t.sectors.some((id) => innerAt.has(id)));
  // THE DEFENCE IS OVER BY AN EVENT, not by a step over the line: a body that broke in is what the side defends against
  // until it is dead or no confirmed threat to the line any more (its record goes, or falls below level 2).
  const inside = new Set([...(m.inside ?? []), ...ins.map((t) => t.id)]);
  m.inside = threatsOf(f).filter((t) => t.level >= 2 && inside.has(t.id)).map((t) => t.id);
  if (!counter) { const cutG = groups.find((g) => g.state === 'cut' && !g.task?.byPlayer); if (cutG) counter = { pos: { ...cutG.centre }, enemy: strengthAt(world, f.id, cutG.centre, 400), relief: true, of: cutG.id }; }
  m.out = { finishTarget: finish ? finish.e.id : null, mood: 'hold', aggression: bold, need: 0, homeAlert: alarm.length > 0, homeEnemy: alarmW };
  const rangeOf = (g: BattleGroup): number => Math.max(0, ...g.members.map((id) => world.units.get(id)?.primary?.range ?? 0));
  // THE SECOND ARM for the single operation under way, asked at its decision points only (op.wantArm): the ground's
  // best pair of entries is taken when one of them is the stretch our operation went in at; the other is the second
  // entry, its way to the junction the second axis.
  let arm2: PlanInput['arm2'] = null;
  let arm2Why: string | undefined;
  if (m.op?.wantArm && m.op.option.kind === 'single' && force.length > 0) {
    const { e, why: noPair } = askEnvelop('arm');
    if (!e) arm2Why = noPair;
    else {
      const nearest = (p: V2): number => { let b = 0; areas.forEach((a, i) => { if (toSeg(p, a) < toSeg(p, areas[b]) - 1e-6) b = i; }); return b; };
      const mine = nearest(m.op.option.entry);
      const hit = nearest(e.tails[0]) === mine ? 1 : nearest(e.tails[1]) === mine ? 0 : -1;
      const k: 0 | 1 = hit === 1 ? 1 : 0;
      if (areas.length < 2 || hit < 0) arm2Why = 'the best pair of entries does not include the stretch this operation went in at';
      else if (nearest(e.tails[k]) === mine) arm2Why = 'both entries on one stretch';
      else {
        // (THE JUNCTION IS THE OPERATION'S OBJECTIVE: the second arm goes in at the pair's other entry and closes on the
        // place the first arm goes for; the ring runs from each arm's way in to that place, the pocket lies between)
        const o1 = m.op.option;
        const jn = o1.axis[o1.axis.length - 1];
        const in1 = o1.ground ?? o1.entry;
        arm2 = {
          id: o1.id, entry: { ...e.tails[k] }, axis: [e.tails[k], e.breaks[k], jn].map((q) => ({ ...q })),
          enemy: Math.max(onAxis(e.tails[k], jn), stretches[nearest(e.tails[k])]?.enemy ?? 0),
          object: between([o1.entry, in1, jn, e.breaks[k], e.tails[k]]),
          ring: [{ a: { ...in1 }, b: { ...jn }, depthM: FORCE_IN.ringDepthM }, { a: { ...jn }, b: { ...e.breaks[k] }, depthM: FORCE_IN.ringDepthM }],
          pocket: { x: (o1.entry.x + e.tails[k].x + jn.x) / 3, z: (o1.entry.z + e.tails[k].z + jn.z) / 3 },
        };
      }
    }
  }
  const style = planStyle(world, f);
  const frontage = (g: BattleGroup): number => { const sq = g.have?.infantry ?? 0; return Math.max(Math.ceil(sq / 2) * FORMATION.infantry.lateralM, sq > 0 ? 0 : (g.have?.tank ?? 0) * FORMATION.tank.lateralM, FORMATION.infantry.lateralM); };
  // (a side that contracts holds the line its force can fill, nearer home; what lies outside is not wanted)
  let held = stretches;
  const lead = leading(f);
  if (lead.kind === 'contract') {
    const width = groups.filter((g) => (g.kind === 'infantry' || g.kind === 'armour') && !g.task?.byPlayer && g.state !== 'spent' && g.state !== 'cut').reduce((n, g) => n + frontage(g), 0);
    m.line = contractLine(stretches, hq, width, FORCE.reserveShare * style.reserve, m.line);
    held = layOnLine(stretches, m.line, hq);
  } else delete m.line;
  const line = m.line;
  const raid = raidInput(world, f, (m.raids ??= newRaidMemory()), groups, held, (g) => worthOf.get(g.id) ?? 1);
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
  return {
    owner: f.id,
    now: world.time,
    lost,
    closed,
    groups,
    stretches: held,
    // (an envelopment is judged by what its arms FACE, the measure it was chosen by: what stands inside the ring is the object, not the price)
    ahead: (g) => groundAhead(world, g),
    opAxis: m.op && m.op.option.kind === 'envelop' && !m.op.option.ground && m.op.option.axis2 && m.op.option.axis.length >= 3 && m.op.option.axis2.length >= 3 ? { id: m.op.option.id, enemy: armFacesOf([m.op.option.axis[0], m.op.option.axis2[0]], [m.op.option.axis[1], m.op.option.axis2[1]], m.op.option.axis[2], 0), enemy2: armFacesOf([m.op.option.axis[0], m.op.option.axis2[0]], [m.op.option.axis[1], m.op.option.axis2[1]], m.op.option.axis[2], 1) } : m.op ? { id: m.op.option.id, enemy: onAxis(m.op.option.entry, m.op.through ? m.op.option.axis[m.op.option.axis.length - 1] : m.op.option.ground ?? m.op.option.axis[m.op.option.axis.length - 1]), ...(m.op.option.entry2 && m.op.option.axis2 ? { enemy2: onAxis(m.op.option.entry2, m.op.option.axis2[m.op.option.axis2.length - 1]) } : {}) } : undefined,
    arm2,
    arm2Why,
    raids: raid.raids,
    escorts: raid.escorts,
    events,
    gone,
    options: offered,
    takes: line ? takes.filter((t) => insideLine(line, hq, t.pos)) : takes,
    counter,
    noAttack: lead.kind === 'defend' || lead.kind === 'fortify' || lead.kind === 'contract',
    prefer: directivePrefer(lead, offered, stretches),
    bold,
    worth: (g) => worthOf.get(g.id) ?? 1,
    style,
    // (the executor's measure, groupExec.frontageOf: lanes two squads deep; a tank a lane)
    frontage,
    standM,
    arrive,
    home: { ...world.hqPos(f.id) },
    size: { x: world.terrain.width, z: world.terrain.depth },
    shoulderM: GROUP_EXEC.lineSeatM * 3,
    taskIds: m.regIds,
    // (inside the register's reach of the gate new units leave by, battleGroups; some way inside, so that who comes finds it there)
    base: { at: world.cityOf(f.id).exit, reachM: GROUPS.reachM * 0.8 },
    firingArea: (task, g) => firingArea(task, rangeOf(g), world.terrain),
    // (the go of an ENVELOPMENT waits for no one but its arms: guns that are up by then fire, the others follow)
    preparation: (id) => (m.op?.option.kind === 'envelop' ? 'over' : preparationOf(world, id)),
  };
}

/**
 * One computation for the side, once a second (groups/command6.ts, after thinkGroups): the look, the table, and the
 * table into the register. A group is told only when its task changed; `go` alone is set as a flag on the task it has.
 * A player's task is never written over.
 */
export function thinkForce(world: World, f: Faction): ForcePlan | null {
  if (!f.alive) return null;
  lookSectors(world, f);
  const m = (f.forcePlan ??= newPlanMemory());
  const inp = forceInput(world, f, m);
  const plan = planForce(inp, m);
  answerDirective(world, f, inp, plan);
  last.set(f, plan);
  if (m.out) {
    const holdAll = inp.stretches.reduce((n, s) => n + s.hold, 0);
    m.out.mood = plan.main ? 'attack' : inp.stretches.some((s) => s.threat >= 2) ? 'defend' : 'hold';
    m.out.need = holdAll > 0 ? Math.min(1, [...plan.risk.values()].reduce((a, b) => a + b, 0) / holdAll) : 0;    // THE BRIDGE to the city, production and investment code: with the switch on nobody else writes these fields of
    // the old high command, so the plan's outputs are written into them and every reader reads as before.
    f.command.finishTarget = m.out.finishTarget ?? -1;
    f.command.homeThreat.alert = m.out.homeAlert;
    // (the capital's line, its mines and the command card read these: under threat, and from where)
    f.command.homeThreat.active = m.out.homeAlert;
    f.command.homeThreat.enemy = m.out.homeEnemy;
    if (m.out.homeAlert) f.command.homeThreat.bearing = homeBearing(world, f) ?? f.command.homeThreat.bearing;
  }
  nameDirective(world, f, m, plan);
  tellPlan(world, inp.groups, plan, m);
  // The groups wanted (production): infantry to cover every stretch's hold, the reserve and a main effort with its
  // second echelon against the best option; one armour group per `armourPer` infantry groups; guns for the effort.
  const fit = inp.groups.filter((g) => g.kind === 'infantry' || g.kind === 'armour');
  const meanGroup = fit.length > 0 ? fit.reduce((n, g) => n + inp.worth(g), 0) / fit.length : 0;
  if (meanGroup > 0) {
    const holdAll = inp.stretches.reduce((n, s) => n + s.hold, 0);
    const effort = inp.options.length > 0 ? Math.min(...inp.options.map((o) => o.enemy)) * FORCE.ratio * (inp.style?.ratio ?? 1) * (1 + FORCE.echelonShare) : 0;
    const all = Math.ceil(((holdAll + effort) / meanGroup) / (1 - FORCE.reserveShare * (inp.style?.reserve ?? 1)));
    const armour = Math.floor(all / FORCE_IN.armourPer);
    m.wish = { infantry: Math.max(1, all - armour), armour, artillery: effort > 0 ? 1 : 0 };
  }
  return plan;
}

/**
 * A player's arrow without named units (playerOrders.ts): the nearest groups that are `free` for it (default: the player
 * has not tasked them; playerOrders passes its level rule: also those on a command of his of a lower level), enough to be
 * FORCE.ratio x what the enemy can bring to its tip (known within concRadius-like 600 m), at least one. Nearest to the tail first.
 */
export function sizeArrow(world: World, f: Faction, tail: V2, tip: V2, free: (g: BattleGroup) => boolean = (g) => !g.task?.byPlayer): BattleGroup[] {
  const enemy = strengthAt(world, f.id, tip, 600);
  const cand = groupsOf(world, f.id).filter((g) => (g.kind === 'infantry' || g.kind === 'armour') && free(g as BattleGroup) && g.state !== 'spent' && g.state !== 'cut' && g.members.length > 0)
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
  const { worth, firingArea: _f, preparation: _p, groups, ...rest } = inp;
  return { ...rest, groups: groups.map((g) => ({ ...g, task: g.task ? { id: g.task.id, kind: g.task.kind, byPlayer: g.task.byPlayer } : null, worth: worth(g) })) };
}

/** What stands on the ground a group on an assault goes for next (its lanes, to the next point of its way; before the assault: round it), ours and what is known of his: groupExec.stripOdds, read by the plan for a group that is held. */
function groundAhead(world: World, g: BattleGroup): { own: number; foe: number } | null {
  const x = g.exec;
  if (!x || !g.task) return null;
  const view = worldView(world);
  const c = g.centre;
  if (!x.way?.length || !x.front) return view.strength!(g.owner, { a: { ...c }, b: { ...c }, depthM: GROUP_EXEC.areaMaxM + GROUP_EXEC.enemyClearM });
  const to = x.way[Math.min(x.wp ?? 0, x.way.length - 1)];
  const len = Math.max(1, dist(c, to));
  const rear = { x: c.x - ((to.x - c.x) / len) * GROUP_EXEC.areaMaxM, z: c.z - ((to.z - c.z) / len) * GROUP_EXEC.areaMaxM };
  return view.strength!(g.owner, { a: rear, b: { ...to }, depthM: Math.max(dist(x.front.a, x.front.b) / 2, GROUP_EXEC.areaMaxM) });
}
