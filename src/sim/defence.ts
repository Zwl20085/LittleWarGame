import { cutAt, feedHit } from './supplyState';
import { frontMayAttack, routeContract } from './sectorAxis';
import { cancelAxisTask, openAxisTask } from './drawnAxis';
import { createDefenceBoard, DEFENCE, DEFENCE_AB, type DefenceBoard, type OpReserve, type ThreatRecord } from './defenceTable';
import { groupGoals } from './groupOrder';
import { baysAt, restand, shifted } from './sectorContact';
import { countSector, reserveLent, SECTOR_AB, SECTORS } from './sectorTable';
import { SUPPORT } from './supportPosts';
import { HQ_OPS } from './hqOps';
import type { Sector, SectorBoard } from './sectors';
import { hostileMask } from './spatial';
import { unitValue } from './strength';
import { distToRoute, feedRoute } from './supplyLines';
import { openTask, setTask, taskOver, type Task } from './tasks';
import { onRelease, transfer } from './unitIntent';
import { neckOf } from './neck';
import { NECK } from './commandTable';
import { Ground } from './terrain';
import type { Faction, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage B, third round: THE DEFENDER'S LADDER. What a side does when the enemy concentrates against its line
 * (an attack axis or a pincer: seen first as a mass, later as a penetration). Numbers: defenceTable.ts DEFENCE;
 * switch DEFENCE_AB.
 *
 *  1. DETECT (detect): from the KNOWN enemy only (world.knows), the strength in every sector's lane. A lane far above
 *     the line's median, far above what we have there, or closing, is hot; adjacent hot lanes are one concentration.
 *     Sustained `sustainS` it is a confirmed THREAT RECORD (lanes, strength, direction, confidence, level), kept with
 *     hysteresis and for `clearS` after it was last seen. The same record follows the attack into contact and into a
 *     penetration (pocket, shoulders, depth, distance of its lead from our feed route). Two such records on one line
 *     are one PINCER. Both are reported once ("enemy massing opposite <place>", "enemy pincer").
 *  2. RESPOND, each rung a task on the HQ's board with a force and a limit:
 *     a. thicken   the threatened sectors and their neighbours get squads above their screen (the budget draws them
 *                  from the free squads and from quiet blocks' reserves; never from a screen);
 *     b. reserve   every front that holds sectors keeps an operational reserve (task `reserve`): a share of its
 *                  free force, tanks first, waiting on a road behind the line; committed behind the threatened sector
 *                  (of a pincer: against the weaker arm first);
 *     c. shoulders the sectors on both sides of a penetration hold (sectorContact.contact asks `Sector.shoulder`):
 *                  they do not follow the centre back and bend their inner end back (the refused flank);
 *     d. counter   when the pocket is deep, weak or stalled, the reserve attacks across its base (an `axis` task,
 *                  manual: false) from a shoulder, or from both at once (the counter-pincer), not head-on;
 *     e. trade     a threat beyond all that (level 3) sends the front back one line in order, to the best line
 *                  behind it; the salient between a pincer's arms goes back before the neck closes; a bridge in a
 *                  threatened lane is prepared for demolition (demolition.ts asks defenceTable.threatAsksDemolition),
 *                  but not the one the salient goes out over;
 *     f. axes      the HQ's own attack axes are held, reduced or recalled by the threat's level (sectorAxis.ts).
 *
 * The player's side: detection and the reports always; the responses only while the auto-HQ deals the squads.
 */

const boardOf = (f: Faction): DefenceBoard => (f.command.defence ??= createDefenceBoard());

const adjacent = (p: Sector, q: Sector): boolean => Math.floor(p.ord / 1e6) === Math.floor(q.ord / 1e6) && dist(p.b, q.a) <= 200;

/** Value of a whole rifle squad (the unit of the table's "squads"). */
function squadValue(world: World): number {
  const d = world.data.units.get('infantry');
  return d ? d.costP + d.costM : 80;
}

interface Lane { enemy: number; n: number; cp: number; lead: number; leadPos: V2 | null; pts: { p: number; v: number }[]; sx: number; sz: number }

const tmp: Unit[] = [];

function readLane(world: World, f: Faction, s: Sector, hostile: number): Lane {
  const nx = Math.cos(s.facing);
  const nz = Math.sin(s.facing);
  const half = s.lengthM / 2 + SECTORS.laneSlackM;
  const out: Lane = { enemy: 0, n: 0, cp: 0, lead: Infinity, leadPos: null, pts: [], sx: 0, sz: 0 };
  let l1 = Infinity;
  let l2 = Infinity;
  let u1: Unit | null = null;
  let u2: Unit | null = null;
  tmp.length = 0;
  for (const e of world.spatial.queryOwners(s.mid.x, s.mid.z, DEFENCE.lookM + half, hostile, tmp)) {
    if (e.hp <= 0 || e.primary === null || e.fixed || e.routing || !world.knows(f.id, e)) continue;
    const dx = e.pos.x - s.mid.x;
    const dz = e.pos.z - s.mid.z;
    if (Math.abs(-dx * nz + dz * nx) > half) continue;
    const p = dx * nx + dz * nz;
    if (p < -DEFENCE.lookBackM || p > DEFENCE.lookM) continue;
    const v = unitValue(e);
    out.enemy += v;
    out.n++;
    out.cp += p * v;
    out.sx += e.pos.x * v;
    out.sz += e.pos.z * v;
    out.pts.push({ p, v });
    if (p < l1) { l2 = l1; u2 = u1; l1 = p; u1 = e; } else if (p < l2) { l2 = p; u2 = e; }
  }
  if (out.enemy > 0) out.cp /= out.enemy;
  // The lead: the second deepest (one scout is not a penetration).
  const lead = out.n >= 2 ? u2 : u1;
  out.lead = out.n >= 2 ? l2 : l1;
  out.leadPos = lead ? { ...lead.pos } : null;
  return out;
}

/**
 * 1. DETECT, and the marks the line reads (thicken, shoulders, refused flanks, the trade of space). Every contact look
 * of the sectors. `dealt`: the side's squads are dealt by the budget (else only the records are kept).
 */
export function detect(world: World, f: Faction, b: SectorBoard, dealt: boolean): void {
  const d = boardOf(f);
  const now = world.time;
  const list = b.list;
  const hostile = hostileMask(world, f.id);
  const sq = squadValue(world);
  const minValue = DEFENCE.massMinSquads * sq;
  const lanes = new Map<number, Lane>();
  const idx = new Map<number, number>();
  list.forEach((s, i) => {
    idx.set(s.id, i);
    const l = readLane(world, f, s, hostile);
    lanes.set(s.id, l);
    const prev = d.lanes[s.id];
    const raw = prev && prev.n > 0 && l.n > 0 && now > prev.at ? (prev.cp - l.cp) / (now - prev.at) : 0;
    d.lanes[s.id] = { enemy: l.enemy, n: l.n, cp: l.cp, lead: l.lead, at: now, closing: prev ? prev.closing * 0.6 + raw * 0.4 : raw };
  });
  for (const id of Object.keys(d.lanes)) if (!idx.has(Number(id))) delete d.lanes[Number(id)];
  const sorted = list.map((s) => lanes.get(s.id)!.enemy).sort((p, q) => p - q);
  const median = sorted.length > 0 ? sorted[Math.floor((sorted.length - 1) / 2)] : 0;
  const hot = list.map((s) => {
    const l = lanes.get(s.id)!;
    if (l.enemy < minValue * DEFENCE.closeShare) return false;
    if (l.enemy >= minValue && (l.enemy >= median * DEFENCE.massRatio || l.enemy >= s.own * DEFENCE.overRatio)) return true;
    return d.lanes[s.id].closing >= DEFENCE.closeMps && l.enemy >= Math.max(median, 1) * DEFENCE.massRatio * DEFENCE.closeShare;
  });
  const keep = list.map((s) => lanes.get(s.id)!.enemy >= minValue * DEFENCE.keepShare);
  const claimed = new Set<number>();
  const grow = (members: Set<number>): void => {
    for (let again = true; again;) {
      again = false;
      for (let i = 0; i < list.length; i++) {
        if (!hot[i] || members.has(i) || claimed.has(i)) continue;
        if ((i > 0 && members.has(i - 1) && adjacent(list[i - 1], list[i])) || (i + 1 < list.length && members.has(i + 1) && adjacent(list[i], list[i + 1]))) { members.add(i); again = true; }
      }
    }
  };
  const fill = (t: ThreatRecord, members: Set<number>): void => {
    const ss = [...members].sort((p, q) => p - q).map((i) => list[i]);
    let best = ss[0];
    let strength = 0;
    let units = 0;
    let sx = 0;
    let sz = 0;
    let own = 0;
    let closing = 0;
    for (const s of ss) {
      const l = lanes.get(s.id)!;
      if (l.enemy > lanes.get(best.id)!.enemy) best = s;
      strength += l.enemy;
      units += l.n;
      sx += l.sx;
      sz += l.sz;
      own += s.own;
      closing += d.lanes[s.id].closing * l.enemy;
    }
    t.sectors = ss.map((s) => s.id);
    t.centre = best.id;
    t.strength = strength;
    t.units = units;
    t.own = own;
    if (strength > 0) {
      t.pos = { x: sx / strength, z: sz / strength };
      t.closing = closing / strength;
      t.dir = Math.atan2(best.standMid.z - t.pos.z, best.standMid.x - t.pos.x);
    }
    t.seenAt = now;
    t.confidence = Math.min(1, (now - t.since) / DEFENCE.sustainS) * Math.min(1, 0.4 + (0.6 * units) / (DEFENCE.massMinSquads * 2));
    let near: string | null = null;
    let nd = Infinity;
    for (const o of world.objectives) { const dd = dist(o.pos, best.standMid); if (dd < nd) { nd = dd; near = o.id; } }
    t.place = near;
  };
  // Known threats first: their lanes that still hold enough, grown over adjacent hot lanes; else a hot lane near their middle.
  for (const t of d.threats) {
    const members = new Set<number>();
    for (const id of t.sectors) { const i = idx.get(id); if (i !== undefined && keep[i] && !claimed.has(i)) members.add(i); }
    if (members.size === 0) {
      const c = list.find((s) => s.id === t.centre);
      let bi = -1;
      let bd: number = DEFENCE.matchM;
      list.forEach((s, i) => { if (hot[i] && !claimed.has(i)) { const dd = dist(s.standMid, c ? c.standMid : t.pos); if (dd < bd) { bd = dd; bi = i; } } });
      if (bi >= 0) members.add(bi);
    }
    grow(members);
    for (const i of members) claimed.add(i);
    if (members.size > 0) fill(t, members);
  }
  for (let i = 0; i < list.length; i++) {
    if (!hot[i] || claimed.has(i)) continue;
    const members = new Set<number>([i]);
    grow(members);
    for (const k of members) claimed.add(k);
    const t: ThreatRecord = {
      id: d.seq++, sectors: [], centre: list[i].id, place: null, pos: { ...list[i].standMid }, strength: 0, units: 0, own: 0, ownAll: 0, dir: 0, closing: 0, confidence: 0,
      since: now, confirmedAt: 0, seenAt: now, level: 0, levelAt: now, contact: false, pocket: [], shoulders: [-1, -1], depthM: 0, inPocket: 0, lead: Infinity, leadAt: now, leadPos: null, feedM: Infinity,
    };
    fill(t, members);
    d.threats.push(t);
  }
  // Suspected ones that were not seen again go at once; confirmed ones after clearS.
  d.threats = d.threats.filter((t) => (t.confirmedAt > 0 ? now - t.seenAt < DEFENCE.clearS : now - t.seenAt <= SECTORS.contactEveryS * 2 + 1));
  const byId = new Map(list.map((s) => [s.id, s]));
  for (const s of list) s.thicken = 0;
  d.army = world.unitsOf(f.id).reduce((x, u) => (u.hp > 0 ? x + unitValue(u) : x), 0);
  const shouldered = new Map<number, { t: ThreatRecord; refuse: number }>();
  for (const t of d.threats) {
    if (t.confirmedAt === 0 && now - t.since >= DEFENCE.sustainS) {
      t.confirmedAt = now;
      if (d.firstThreatAt === 0) d.firstThreatAt = now;
      countSector('threatConfirmed');
      world.note(f.id, 'log.enemyMassing', { point: t.place ?? '', n: t.units }, 'warn');
    }
    const ss = t.sectors.map((id) => byId.get(id)).filter((s): s is Sector => !!s);
    if (ss.length === 0 || t.seenAt !== now) continue;
    // Contact, the pocket and its shoulders.
    t.contact = ss.some((s) => lanes.get(s.id)!.lead - s.shiftM <= DEFENCE.contactM);
    const i0 = idx.get(ss[0].id)!;
    const i1 = idx.get(ss[ss.length - 1].id)!;
    // (the third: a sector that slid back without a fall-back of its own (nobody of ours left on the line, or bent
    // back by its neighbour: sectorContact) with the enemy's lead in the ground it left is a penetration all the same)
    const gave = (s: Sector): boolean => (now - s.fellAt <= DEFENCE.pocketMemoryS && s.shiftM <= -SECTORS.shiftStepM) || lanes.get(s.id)!.lead - s.shiftM <= -DEFENCE.pocketLeadM
      || (s.shiftM <= -SECTORS.shiftStepM && lanes.get(s.id)!.lead <= -DEFENCE.pocketLeadM);
    let p0 = -1;
    let p1 = -1;
    for (let i = Math.max(0, i0 - 1); i <= Math.min(list.length - 1, i1 + 1); i++) {
      if (!gave(list[i]) || (i < i0 && !adjacent(list[i], list[i0])) || (i > i1 && !adjacent(list[i1], list[i]))) continue;
      if (p0 < 0) p0 = i;
      p1 = i;
    }
    let leadS: Sector = byId.get(t.centre) ?? ss[0];
    for (const s of ss) if (lanes.get(s.id)!.lead < lanes.get(leadS.id)!.lead) leadS = s;
    const lead = lanes.get(leadS.id)!.lead;
    t.leadPos = lanes.get(leadS.id)!.leadPos;
    // The way its head is going (for the pincer's converging test): from where the head was headStepM ago.
    if (t.leadPos) {
      if (!t.headFrom) t.headFrom = { ...t.leadPos };
      else if (dist(t.headFrom, t.leadPos) >= DEFENCE.headStepM) { t.headDir = Math.atan2(t.leadPos.z - t.headFrom.z, t.leadPos.x - t.headFrom.x); t.headFrom = { ...t.leadPos }; }
    }
    if (lead < t.lead - DEFENCE.counterStallM) { t.lead = lead; t.leadAt = now; }
    if (p0 >= 0) {
      // (contiguous: everything between the first and the last that gave way)
      const was = t.shoulders;
      const li = p0 > 0 && adjacent(list[p0 - 1], list[p0]) ? p0 - 1 : -1;
      const ri = p1 + 1 < list.length && adjacent(list[p1], list[p1 + 1]) ? p1 + 1 : -1;
      t.pocket = list.slice(p0, p1 + 1).map((s) => s.id);
      t.shoulders = [li >= 0 ? list[li].id : -1, ri >= 0 ? list[ri].id : -1];
      const line = [li, ri].filter((i) => i >= 0).map((i) => list[i].shiftM);
      const shoulderLine = line.length > 0 ? line.reduce((x, y) => x + y, 0) / line.length : 0;
      let deep = Infinity;
      let inPocket = 0;
      for (const s of list.slice(p0, p1 + 1)) {
        const l = lanes.get(s.id)!;
        deep = Math.min(deep, s.shiftM, l.lead);
        for (const q of l.pts) if (q.p < shoulderLine) inPocket += q.v;
      }
      t.depthM = Math.max(0, shoulderLine - deep);
      t.inPocket = inPocket;
      if (t.confirmedAt > 0) {
        const floorOf = (s: Sector, k: 0 | 1): number => (s.shoulder === t.id && was[k] === s.id ? s.shoulderFloor : s.shiftM - DEFENCE.shoulderBackM);
        if (li >= 0) { const s = list[li]; s.shoulderFloor = floorOf(s, 0); shouldered.set(s.id, { t, refuse: Math.min(DEFENCE.refuseM, Math.max(0, s.shiftM - list[p0].shiftM)) }); }
        if (ri >= 0) { const s = list[ri]; s.shoulderFloor = floorOf(s, 1); shouldered.set(s.id, { t, refuse: -Math.min(DEFENCE.refuseM, Math.max(0, s.shiftM - list[p1].shiftM)) }); }
      }
    } else {
      t.pocket = [];
      t.shoulders = [-1, -1];
      t.depthM = 0;
      t.inPocket = 0;
    }
    // Supply: how near the lead is to the road that feeds this stretch (supplyLines.ts). A penetration at it is serious.
    const centre = byId.get(t.centre) ?? ss[0];
    t.feedM = t.leadPos && t.confirmedAt > 0 ? distToRoute(feedRoute(world, f.id, shifted(centre, centre.standMid, -120)), t.leadPos) : Infinity;
    // What we can bring: ours round the lanes and the operational reserves within reach.
    let res = 0;
    for (const r of d.reserves) if (r.anchor && dist(r.anchor, t.pos) <= DEFENCE.commitReachM * 1.5) for (const id of r.core ?? r.units) { const u = world.unitAlive(id); if (u) res += unitValue(u); }
    t.ownAll = t.own + res;
    const level: ThreatRecord['level'] = t.confirmedAt === 0 ? 0
      : t.contact && t.strength >= Math.max(1, t.ownAll) * DEFENCE.tradeRatio ? 3
        : t.contact || t.strength >= Math.max(1, t.own) * DEFENCE.seriousRatio || (t.pocket.length > 0 && t.feedM <= DEFENCE.feedNearM) || feedHit(world, f.id, t.leadPos) ? 2 : 1; // feedHit: 6.0 stage D, supplyState.ts
    if (level > t.level) { t.level = level; t.levelAt = now; }
    else if (level < t.level) {
      // Down only after it has read lower for levelDownS (`seenLowAt` is kept in levelAt of the lower reading).
      const low = lowSince.get(t) ?? now;
      lowSince.set(t, low);
      if (now - low >= DEFENCE.levelDownS) { t.level = level; t.levelAt = now; lowSince.delete(t); }
    } else lowSince.delete(t);
    // a. thicken (the budget reads Sector.thicken).
    if (t.confirmedAt > 0 && DEFENCE_AB.on && dealt) {
      for (const s of ss) s.thicken = Math.max(s.thicken, Math.min(DEFENCE.thickenMax, Math.ceil((lanes.get(s.id)!.enemy * DEFENCE.thickenRatio) / sq)));
      for (const i of [i0 - 1, i1 + 1]) {
        const s = list[i];
        if (s && (i < i0 ? adjacent(s, list[i0]) : adjacent(list[i1], s))) s.thicken = Math.max(s.thicken, DEFENCE.thickenNeighbour);
      }
    }
  }
  // c. shoulders: the marks sectorContact.contact reads; the inner end is bent back.
  for (const s of list) {
    const m = DEFENCE_AB.on && dealt ? shouldered.get(s.id) : undefined;
    const refuse = m ? m.refuse : 0;
    s.shoulder = m ? m.t.id : 0;
    if (Math.abs(refuse - s.refuse) >= 20 || (refuse === 0 && s.refuse !== 0)) { s.refuse = refuse; restand(s); }
  }
  pincer(world, f, d, list, dealt);
  if (DEFENCE_AB.on && dealt) trade(world, f, d, list);
}

/** Since when a threat reads lower than its level (not data: a look that forgets it only delays the step down). */
const lowSince = new WeakMap<ThreatRecord, number>();

// ---------------------------------------------------------------- the pincer

/** Do the heads of two penetrations go toward each other (each at least DEFENCE.convergeCos along the line to the other's head)? */
export function converging(a: Pick<ThreatRecord, 'leadPos' | 'headDir'>, c: Pick<ThreatRecord, 'leadPos' | 'headDir'>): boolean {
  if (!a.leadPos || !c.leadPos || a.headDir === undefined || c.headDir === undefined) return false;
  const d = dist(a.leadPos, c.leadPos);
  if (d < 1) return true;
  const vx = (c.leadPos.x - a.leadPos.x) / d;
  const vz = (c.leadPos.z - a.leadPos.z) / d;
  return Math.cos(a.headDir) * vx + Math.sin(a.headDir) * vz >= DEFENCE.convergeCos && -(Math.cos(c.headDir) * vx + Math.sin(c.headDir) * vz) >= DEFENCE.convergeCos;
}

/** Two confirmed threats on one line are one pincer: warn, and take the salient between them back before the neck closes. */
function pincer(world: World, f: Faction, d: DefenceBoard, list: readonly Sector[], dealt: boolean): void {
  const now = world.time;
  // (each a penetration: a mass that only stands opposite is not an arm)
  // BY CONVERGING DIRECTION too: two shallower penetrations (convergeDepthShare of the depth) whose heads turn toward
  // each other are a pincer before either is deep.
  const live = d.threats.filter((t) => t.confirmedAt > 0 && t.pocket.length > 0 && t.depthM >= DEFENCE.pincerArmDepthM * DEFENCE.convergeDepthShare);
  const deep = (t: ThreatRecord): boolean => t.depthM >= DEFENCE.pincerArmDepthM;
  const at = (t: ThreatRecord): number => list.findIndex((s) => s.id === t.centre);
  let pair: [ThreatRecord, ThreatRecord] | null = null;
  const cur = d.pincer;
  if (cur) {
    const a = live.find((t) => t.id === cur.a);
    const c = live.find((t) => t.id === cur.b);
    if (a && c) pair = [a, c];
  }
  for (let i = 0; !pair && i < live.length; i++) for (let j = i + 1; !pair && j < live.length; j++) {
    const a = live[i];
    const c = live[j];
    const ia = at(a);
    const ic = at(c);
    if (ia < 0 || ic < 0 || Math.abs(ia - ic) < 2 || Math.floor(list[ia].ord / 1e6) !== Math.floor(list[ic].ord / 1e6)) continue;
    const apart = dist(list[ia].standMid, list[ic].standMid);
    const conv = converging(a, c);
    if (apart < DEFENCE.pincerMinApartM || apart > (conv ? DEFENCE.pincerWideApartM : DEFENCE.pincerMaxApartM)) continue;
    if (!(deep(a) && deep(c)) && !conv) continue;
    if (conv) countSector('pincerSeen:converging');
    pair = ia < ic ? [a, c] : [c, a];
  }
  if (!pair) { d.pincer = null; d.noBlow = []; return; }
  const [a, c] = pair;
  const ia = Math.max(...a.sectors.map((id) => list.findIndex((s) => s.id === id)), at(a));
  const ic = Math.min(...c.sectors.map((id) => list.findIndex((s) => s.id === id)).filter((i) => i >= 0), at(c));
  // The salient is what stood between the arms when the pincer was first seen: a sector an arm has turned into
  // since is still to be taken out with it (it was dropped, and left standing when the rest went back).
  const nowBetween = list.slice(ia + 1, Math.max(ia + 1, ic));
  const kept = cur && cur.a === a.id && cur.b === c.id ? (cur.between ?? []) : [];
  const salient = list.filter((s) => nowBetween.includes(s) || kept.includes(s.id));
  const gap = a.leadPos && c.leadPos ? dist(a.leadPos, c.leadPos) : Infinity;
  if (!cur || cur.a !== a.id || cur.b !== c.id) {
    d.pincer = { a: a.id, b: c.id, salient: salient.map((s) => s.id), between: salient.map((s) => s.id), since: now, gapM: gap, closing: 0, at: now, withdrawn: false };
    countSector('pincerSeen');
    d.pincersSeen++;
    world.note(f.id, 'log.enemyPincer', { point: (salient[Math.floor(salient.length / 2)] ? a.place : c.place) ?? '' }, 'warn');
  }
  const p = d.pincer!;
  if (now > p.at && Number.isFinite(gap) && Number.isFinite(p.gapM)) p.closing = p.closing * 0.6 + ((p.gapM - gap) / (now - p.at)) * 0.4;
  p.gapM = gap;
  p.at = now;
  p.salient = salient.map((s) => s.id);
  if (salient.length === 0) return;
  // The salient's way out: its feed route. Its bridges are not blown while the salient stands.
  const mid = salient[Math.floor(salient.length / 2)];
  const feed = feedRoute(world, f.id, shifted(mid, mid.standMid, -80));
  d.noBlow = p.withdrawn ? [] : feed.crossings.map((x) => x.pos);
  if (!DEFENCE_AB.on || !dealt || p.withdrawn) return;
  // How deep the arms are behind the salient's line, and how long the way out is on foot.
  const deepest = Math.min(...[a, c].flatMap((t) => t.pocket.map((id) => list.find((s) => s.id === id)?.shiftM ?? 0)), 0);
  const back = Math.max(0, Math.max(...salient.map((s) => s.shiftM)) - deepest);
  const outS = (back / DEFENCE.footMps) * DEFENCE.withdrawSafety;
  const etaS = p.closing > 0.05 ? (gap - DEFENCE.neckMinM) / p.closing : Infinity;
  const feedCut = [a, c].some((t) => t.leadPos && distToRoute(feed, t.leadPos) <= DEFENCE.feedCutM);
  if (back < SECTORS.shiftStepM || !(gap <= DEFENCE.neckMinM || etaS <= outS || feedCut)) return;
  for (const s of salient) {
    if (s.lineId !== null) continue;
    s.shiftM = Math.max(-SECTORS.maxBackM, Math.min(s.shiftM, deepest));
    s.fellAt = now;
    s.holdUntil = now + DEFENCE.tradeHoldS;
    s.shoulder = 0;
    s.refuse = 0;
    restand(s);
  }
  p.withdrawn = true;
  d.withdrawals++;
  countSector(`salientWithdrawn:${gap <= DEFENCE.neckMinM ? 'neck' : feedCut ? 'feed' : 'time'}`);
  world.note(f.id, 'log.salientWithdraws', { point: a.place ?? '', n: salient.length }, 'warn');
}

// ---------------------------------------------------------------- e. trade space

function waterAhead(world: World, s: Sector, m: number): boolean {
  const t = world.terrain;
  const at = shifted(s, s.mid, m);
  const here = t.inBounds(at.x, at.z) ? t.groundAt(at.x, at.z) : Ground.Water;
  if (here === Ground.Water || here === Ground.Ford) return false;
  for (let k = 30; k <= SECTORS.riverLookM; k += 20) {
    const p = shifted(s, s.mid, m + k);
    if (!t.inBounds(p.x, p.z)) return false;
    const g = t.groundAt(p.x, p.z);
    if (g === Ground.Water || g === Ground.Ford) return true;
  }
  return false;
}

/** The front of a level-3 threat goes back one line, in order: the best of the steps for bays, a river and own places. */
function trade(world: World, f: Faction, d: DefenceBoard, list: readonly Sector[]): void {
  const now = world.time;
  if (now - d.tradeAt < DEFENCE.tradeEveryS) return;
  const t = d.threats.find((x) => x.level === 3 && now - x.levelAt >= DEFENCE.tradeS);
  if (!t) return;
  const members = list.filter((s) => t.sectors.includes(s.id));
  const fronts = new Set(members.map((s) => s.frontId));
  const run = members.length > 0 ? Math.floor(members[0].ord / 1e6) : -1;
  const going = list.filter((s) => fronts.has(s.frontId) && Math.floor(s.ord / 1e6) === run && s.lineId === null && s.shiftM - DEFENCE.tradeStepsM[0] >= -SECTORS.maxBackM);
  if (going.length === 0) return;
  const places = world.objectives.filter((o) => o.owner === f.id);
  let best: number = DEFENCE.tradeStepsM[0];
  let bs = -Infinity;
  for (const step of DEFENCE.tradeStepsM) {
    let score = 0;
    for (const s of going) {
      const m = Math.max(-SECTORS.maxBackM, s.shiftM - step);
      score += DEFENCE.wBay * Math.min(3, baysAt(world, f.id, s, m)) + (waterAhead(world, s, m) ? DEFENCE.wRiver : 0);
      const nx = Math.cos(s.facing);
      const nz = Math.sin(s.facing);
      for (const o of places) {
        const dx = o.pos.x - s.mid.x;
        const dz = o.pos.z - s.mid.z;
        if (Math.abs(-dx * nz + dz * nx) > s.lengthM / 2) continue;
        const p = dx * nx + dz * nz;
        if (m - p >= 0 && m - p <= DEFENCE.placeBehindM) score += DEFENCE.wPlace;
        else if (m - p < 0 && s.shiftM - p >= 0) score -= DEFENCE.wPlaceLost;
      }
    }
    if (score > bs) { bs = score; best = step; }
  }
  for (const s of going) {
    s.shiftM = Math.max(-SECTORS.maxBackM, s.shiftM - best);
    s.fellAt = now;
    s.holdUntil = now + DEFENCE.tradeHoldS;
    s.shoulder = 0;
    s.refuse = 0;
    restand(s);
  }
  d.tradeAt = now;
  d.trades++;
  countSector('tradeSpace');
  world.note(f.id, 'log.frontWithdraws', { point: t.place ?? '', n: going.length }, 'warn');
}

// ---------------------------------------------------------------- b. the operational reserve, d. the counter-attack

/** Per reserve: does it take the rest of its front's free force, and since when (HQ_OPS.restHoldS). Not data: forgotten, it is read afresh. */
const restOf = new WeakMap<OpReserve, { rest: boolean; at: number }>();
const NOT_RESERVE = new Set(['engineer', 'recon', 'supply_truck', 'commander', 'train']);
const rank = (u: Unit): number => (u.def.kind === 'vehicle' ? 0 : u.def.id === 'motor_inf' ? 1 : u.def.kind === 'crew' ? 3 : 2);
// Stage E 4.3: a free AT gun (no sector took it: sectors.support runs first) stands with the operational reserve, as
// the anti-tank reserve. It is never of the reserve's core (it goes on no counter-stroke) and a sector short of its
// quota draws on it while the reserve is held (reserveLent). The other crew weapons stay out, as before.
const atReserve = (u: Unit): boolean => SUPPORT.on && SUPPORT.atReserve && u.def.id === 'at_gun';
const fitReserve = (u: Unit): boolean => !u.intent && (u.def.kind !== 'crew' || atReserve(u)) && !NOT_RESERVE.has(u.def.id) && u.taskId === undefined && u.fortId === null
  && (u.behavior === 'advance' || u.behavior === 'rally') && u.hp >= u.def.maxHp * SECTORS.dealMinHp;

/** The point of the nearest road within `withinM` of `p`, or `p`. */
function onRoad(world: World, p: V2, withinM: number): V2 {
  let best = p;
  let bd = withinM;
  for (const road of world.map.roads) {
    for (let i = 1; i < road.length; i++) {
      const a = road[i - 1];
      const c = road[i];
      const vx = c.x - a.x;
      const vz = c.z - a.z;
      const l2 = vx * vx + vz * vz;
      const k = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.z - a.z) * vz) / l2)) : 0;
      const q = { x: a.x + vx * k, z: a.z + vz * k };
      const dd = dist(p, q);
      if (dd < bd) { bd = dd; best = q; }
    }
  }
  return best;
}

// A mission of higher priority, a detachment's planner or the player took a reserve's unit (unitIntent.transfer): it is
// off the reserve's roll at once; the reserve's next look makes its number up.
const reserveOf = new WeakMap<Unit, OpReserve>();
onRelease('reserve', (u: Unit, reason: string) => {
  // (its own writes — a renewal, a drop, its units going over to its own counter-stroke — carry the reason `reserve`: nobody is to be told)
  if (reason === 'reserve') return;
  countSector(`reserveTaken:${reason}`);
  reserveLent.delete(u);
  const r = reserveOf.get(u);
  if (r) { r.units = r.units.filter((id) => id !== u.id); delete r.posts[u.id]; if (u.taskId === r.taskId) u.taskId = undefined; }
});
/** The reserve's own writes of its units' intents (nobody is to be told). */
function give(u: Unit, to: Parameters<typeof transfer>[1]): void {
  transfer(u, to, 'reserve');
}
function dropIntent(u: Unit): void {
  reserveLent.delete(u);
  if (u.intent?.owner === 'reserve') give(u, null);
}

function dropReserve(world: World, f: Faction, r: OpReserve): void {
  for (const id of [r.counterTask, r.counterTask2]) if (id) cancelAxisTask(world, f, id);
  for (const id of r.units) {
    const u = world.unitAlive(id);
    if (!u) continue;
    if (u.taskId === r.taskId) u.taskId = undefined;
    dropIntent(u);
  }
  f.command.tasks.list = f.command.tasks.list.filter((t) => t.id !== r.taskId);
}

/** Give up everything the ladder holds (switch off, the side no longer dealt). */
export function clearDefence(world: World, f: Faction): void {
  const d = f.command.defence;
  if (!d || d.reserves.length === 0) return;
  for (const r of d.reserves) dropReserve(world, f, r);
  d.reserves = [];
}

interface Stroke { points: [V2, V2, V2]; units: Unit[] }

/** The counter-attack(s) wanted now: across the base of the pocket from the nearer shoulder, or from both (counter-pincer). */
function counterWanted(world: World, r: OpReserve, t: ThreatRecord, units: readonly Unit[], list: readonly Sector[]): Stroke[] {
  const now = world.time;
  if (t.pocket.length === 0 || t.level >= 3 || now < r.counterRestUntil || units.length < DEFENCE.counterMinUnits) return [];
  const value = units.reduce((n, u) => n + unitValue(u), 0);
  const deep = t.depthM >= DEFENCE.counterDepthM;
  const weak = t.inPocket > 0 && t.inPocket < value * DEFENCE.counterWeakRatio;
  const stalled = t.inPocket > 0 && now - t.leadAt >= DEFENCE.counterStallS;
  if (!deep && !weak && !stalled) return [];
  if (value < t.inPocket * DEFENCE.counterMinRatio) { countSector('counterRefused:weak'); r.counterRestUntil = now + DEFENCE.counterRestS / 3; return []; }
  const sh = t.shoulders.map((id) => list.find((s) => s.id === id));
  const pk = t.pocket.map((id) => list.find((s) => s.id === id)).filter((s): s is Sector => !!s);
  if (pk.length === 0 || (!sh[0] && !sh[1])) return [];
  // THE NECK (neck.ts, the one corridor model): the stroke aims where the penetration's corridor is narrowest between
  // our own troops, when that is narrower than the base of the pocket; else across the base as before.
  const neckAt = counterNeck(world, t, pk, units[0].owner);
  const stroke = (left: boolean, us: Unit[]): Stroke => {
    const from = (left ? sh[0] : sh[1])!;
    const nearP = left ? pk[0] : pk[pk.length - 1];
    const farP = left ? pk[pk.length - 1] : pk[0];
    // (both sides: each goes to the middle of the base, where they meet)
    const end = both ? pointMid(pk[0].a, pk[pk.length - 1].b) : left ? farP.b : farP.a;
    const last = neckAt ?? shifted(farP, end, from.shiftM);
    return { points: [shifted(from, from.standMid, -DEFENCE.counterTailBackM), shifted(nearP, left ? nearP.a : nearP.b, from.shiftM), last], units: us };
  };
  const dl = (u: Unit): number => (sh[0] ? dist(u.pos, sh[0].standMid) : Infinity) - (sh[1] ? dist(u.pos, sh[1].standMid) : Infinity);
  const both = DEFENCE.counterBothSides && !!sh[0] && !!sh[1] && units.length >= DEFENCE.counterSideMinUnits * 2;
  if (both) {
    const order = [...units].sort((p, q) => dl(p) - dl(q) || p.id - q.id);
    const h = Math.ceil(order.length / 2);
    return [stroke(true, order.slice(0, h)), stroke(false, order.slice(h))];
  }
  const mean = units.reduce((n, u) => n + dl(u), 0) / units.length;
  return [stroke(!!sh[0] && (!sh[1] || mean <= 0), [...units])];
}

const pointMid = (a: V2, b: V2): V2 => ({ x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 });

/** Where the corridor of threat `t` is narrowest between our troops, if that is narrower than the pocket's base (else null: the stroke goes across the base). */
export function counterNeck(world: World, t: ThreatRecord, pk: readonly Sector[], owner: number): V2 | null {
  if (!t.leadPos || pk.length === 0) return null;
  const a = pk[0].a;
  const b = pk[pk.length - 1].b;
  const base = pointMid(a, b);
  const r = dist(base, t.leadPos) + NECK.openM;
  const walls = world.unitsOf(owner).filter((u) => u.hp > 0 && !u.routing && u.primary !== null && dist(u.pos, base) <= r).map((u) => u.pos);
  const c = neckOf(base, t.leadPos, walls);
  if (!c.neck || c.widthM >= Math.min(dist(a, b), NECK.openM * 2 - 1)) return null;
  countSector('counterAtNeck');
  return { ...c.neck.at };
}

/**
 * b / d: the operational reserves and their counter-attacks. Every look of the sectors, after the budget. `free`: the
 * side's attack force now (sectors.attackForce; asked after the reserves' own units are marked again).
 */
export function thinkReserves(world: World, f: Faction, b: SectorBoard, free: () => Unit[]): void {
  const d = boardOf(f);
  const now = world.time;
  if (!DEFENCE_AB.on || !SECTOR_AB.on) return clearDefence(world, f);
  const board = f.command.tasks;
  const fronts = new Set(b.list.map((s) => s.frontId).filter((id): id is number => id !== null && f.fronts.some((x) => x.id === id)));
  for (const r of d.reserves) if (!fronts.has(r.frontId)) dropReserve(world, f, r);
  d.reserves = d.reserves.filter((r) => fronts.has(r.frontId));
  // Their units are the reserve's (the budget unmarked whoever is on no sector).
  for (const r of d.reserves) {
    const onAxis = r.state === 'counter';
    r.units = r.units.filter((id) => {
      const u = world.unitAlive(id);
      const ok = !!u && u.hp > 0 && !u.routing && !u.fixed && u.opRole === 'line' && u.frontId === r.frontId && (u.taskId === r.taskId || (u.taskId === undefined && u.intent?.owner === 'reserve')) && (onAxis || !u.manual) && !u.spearhead;
      if (!ok && u) { if (u.taskId === r.taskId) u.taskId = undefined; dropIntent(u); delete r.posts[id]; }
      return ok;
    });
  }
  const pool = free().filter(fitReserve);
  const threats = d.threats.filter((t) => t.confirmedAt > 0);
  // Of a pincer's two arms the weaker is met first (it is the one that can be stopped: the neck stays open).
  const weaker = d.pincer ? threats.filter((t) => t.id === d.pincer!.a || t.id === d.pincer!.b).sort((p, q) => p.strength - q.strength || p.id - q.id)[0] : undefined;
  for (const frontId of [...fronts].sort((p, q) => p - q)) {
    let r = d.reserves.find((x) => x.frontId === frontId);
    const mine = b.list.filter((s) => s.frontId === frontId);
    const mid = mine[Math.floor((mine.length - 1) / 2)];
    if (!r) {
      const t = openTask(board, { kind: 'reserve', target: `reserve:${frontId}`, pos: mid.standMid, value: 0, need: 0, owner: 'hq' }, now);
      r = { frontId, taskId: t.id, units: [], state: 'held', threatId: 0, since: now, anchor: null, posts: {}, counterTask: 0, counterTask2: 0, counterRestUntil: 0, engagedAt: 0, committedAt: 0 };
      d.reserves.push(r);
    }
    const res: OpReserve = r;
    const task = board.list.find((t) => t.id === res.taskId);
    if (!task) { d.reserves = d.reserves.filter((x) => x !== res); continue; }
    const units = res.units.map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u);
    // The threat it answers: of its own front's sectors first, else one within reach; the highest level, then the nearest.
    const at0 = res.anchor ?? mid.standMid;
    const own = (t: ThreatRecord): number => Number(mine.some((s) => s.id === t.centre));
    const cand = threats.filter((t) => t.level >= DEFENCE.commitLevel && (own(t) > 0 || dist(t.pos, at0) <= DEFENCE.commitReachM));
    cand.sort((p, q) => Number(q === weaker) - Number(p === weaker) || q.level - p.level || own(q) - own(p) || dist(p.pos, at0) - dist(q.pos, at0) || p.id - q.id);
    const cur = threats.find((t) => t.id === res.threatId);
    const threat = res.state !== 'held' && cur && (cur.level >= DEFENCE.commitLevel || now - res.since < DEFENCE.commitMinS) ? cur : cand[0];
    // Strength: a share of the front's free force; members change only when the number is clearly off.
    const mineFree = pool.filter((u) => u.frontId === frontId);
    const all = mineFree.length + units.length;
    // SIZED BY THE THREAT: a small standing reserve; it grows when a threat is detected on (or within reach of) its front, and again when that threat is serious.
    const seen = threats.filter((t) => t.confirmedAt > 0 && (own(t) > 0 || dist(t.pos, at0) <= DEFENCE.commitReachM)).reduce((m, t) => Math.max(m, t.level), 0);
    const share = !DEFENCE.opByThreat ? DEFENCE.opShare : seen >= DEFENCE.commitLevel ? DEFENCE.opShareSerious : seen >= 1 ? DEFENCE.opShare : DEFENCE.opShareStanding;
    // (hqOps: THE RESERVE TAKES THE REST: every fit free unit of the front that no operation took stands in its reserve; the operations draw on it while it is held)
    const fr = f.fronts.find((x) => x.id === frontId);
    const restNow = SECTOR_AB.ops && HQ_OPS.restToReserve && !!fr && fr.mode !== 'push' && fr.mode !== 'breakthrough' && !frontMayAttack(world, f, fr); // (a front that pushes, or may choose to — no operation of the HQ under way, the finish offensive — keeps its free force: only its core is the reserve's)
    // (HQ_OPS.restHoldS: the answer stands that long. It read the fronts' leave to attack, which changes with every
    // operation and threat: in the whole war of 2026-12-24 39 squads joined the reserves and 39 left them per 40 s,
    // each time with a new place 100 - 400 m off)
    const rs = restOf.get(res) ?? { rest: restNow, at: now };
    if (rs.rest !== restNow && now - rs.at >= HQ_OPS.restHoldS) { rs.rest = restNow; rs.at = now; }
    restOf.set(res, rs);
    const rest = rs.rest;
    // Its CORE (the old size) answers the threat and strikes; the rest stands with it and is lent to the HQ's operations at any time.
    const coreN = all >= DEFENCE.opMinFree ? Math.max(DEFENCE.opMin, Math.min(DEFENCE.opMax, Math.round(all * share))) : 0;
    const want = rest ? Math.min(HQ_OPS.reserveMax, all) : coreN;
    let changed = false;
    if (res.state !== 'counter') {
      if (units.length < want - DEFENCE.opSlack || (units.length < want && (!!threat || units.length === 0))) {
        mineFree.sort((p, q) => rank(p) - rank(q) || dist(p.pos, at0) - dist(q.pos, at0) || p.id - q.id);
        for (const u of mineFree.slice(0, want - units.length)) {
          // (the rest beyond the core is on no task of the board: it is the HQ's to draw on, as the free force was)
          if ((!rest || units.length < Math.max(coreN, DEFENCE.opMin)) && u.def.kind !== 'crew') u.taskId = res.taskId;
          reserveOf.set(u, res);
          give(u, { owner: 'reserve', missionId: res.taskId, goal: res.posts[u.id] ?? u.pos, stance: 'hold' });
          if (u.behavior === 'rally') u.behavior = 'advance';
          units.push(u);
          pool.splice(pool.indexOf(u), 1);
          changed = true;
          countSector('opReserveJoined');
        }
      } else if (units.length > want + DEFENCE.opSlack && (!threat || units.length > DEFENCE.opMax + DEFENCE.opSlack)) {
        units.sort((p, q) => rank(p) - rank(q) || p.id - q.id);
        for (const u of units.splice(want)) {
          u.taskId = undefined;
          dropIntent(u);
          delete res.posts[u.id];
          changed = true;
          countSector('opReserveLeft');
        }
      }
    }
    res.units = units.map((u) => u.id);
    // The counter-attack under way.
    if (res.state === 'counter') {
      const cts = [res.counterTask, res.counterTask2].filter((id) => id > 0).map((id) => board.list.find((t) => t.id === id));
      const live = cts.filter((t): t is Task => !!t && !taskOver(t));
      const age = now - res.since;
      const abort = live.length > 0 && age >= DEFENCE.counterMinS && (!threat || threat.level >= 3 || live.every((t) => t.state === 'blocked' && now - t.progressAt >= DEFENCE.counterBlockedS));
      if (abort) { for (const t of live) cancelAxisTask(world, f, t.id); countSector('counterRecalled'); }
      if (live.length === 0 || abort) {
        if (!abort) countSector(`counterEnded:${cts.map((t) => (t ? t.state : 'gone')).join('+')}`);
        if (!abort && cts.some((t) => t?.state === 'done')) d.countersDone++;
        res.counterTask = 0;
        res.counterTask2 = 0;
        res.counterRestUntil = now + DEFENCE.counterRestS;
        res.state = threat ? 'committed' : 'held';
        res.since = now;
        res.anchor = null;
      }
    }
    if (res.state !== 'counter') {
      if (threat && res.state === 'held' && units.length > 0) {
        res.state = 'committed';
        res.since = now;
        res.committedAt = now;
        res.engagedAt = 0;
        countSector('opReserveCommitted');
        world.note(f.id, 'log.reserveCommitted', { point: threat.place ?? '', n: units.length }, 'info');
      } else if (!threat && res.state === 'committed' && now - res.since >= DEFENCE.commitMinS) { res.state = 'held'; res.since = now; }
      res.threatId = threat && res.state === 'committed' ? threat.id : 0;
      // d. counter-attack across the base of the pocket (from both shoulders: the counter-pincer).
      const core = (rest ? [...units].sort((p, q) => rank(p) - rank(q) || p.id - q.id).slice(0, Math.max(coreN, DEFENCE.opMin)) : units).filter((u) => u.def.kind !== 'crew');
      for (const u of units) { if (rest && (!core.includes(u) || (res.state === 'held' && !threat))) reserveLent.add(u); else reserveLent.delete(u); }
      res.core = core.map((u) => u.id);
      const strokes = threat && res.state === 'committed' ? counterWanted(world, res, threat, core, b.list) : [];
      const opened: number[] = [];
      for (const s of strokes) {
        // (its own units go over to its own stroke: not a take)
        // The plan-time contract (sectorAxis.routeContract): only the units that have a way to the stroke's end, there in time.
        const con = routeContract(world, s.points[0], s.points[s.points.length - 1], s.units);
        if (!con.ok || con.units.length < Math.min(s.units.length, DEFENCE.counterSideMinUnits)) { countSector(`counterRefused:${con.ok ? 'unreachable' : con.reason}`); continue; }
        const o = openAxisTask(world, f, { points: s.points, unitIds: con.units.map((u) => u.id), manual: false, mission: 'counter', press: true, by: 'reserve' });
        if (o.ok) { o.task.route = con.route; opened.push(o.task.id); }
        else countSector(`counterRefused:${o.reason}`);
      }
      if (opened.length > 0) {
        res.state = 'counter';
        res.since = now;
        res.counterTask = opened[0];
        res.counterTask2 = opened[1] ?? 0;
        res.posts = {};
        res.anchor = null;
        d.counters++;
        if (opened.length > 1) d.counterPincers++;
        countSector(opened.length > 1 ? 'counterPincerOpened' : 'counterOpened');
        world.note(f.id, 'log.counterAttack', { point: threat!.place ?? '', n: units.length }, 'info');
      } else {
        if (strokes.length > 0) res.counterRestUntil = now + DEFENCE.counterRestS / 3;
        // Where it stands: on a road behind the front's middle; committed: close behind the threatened sector (the deepest of the pocket).
        let anchor: V2;
        if (threat && res.state === 'committed') {
          const ids = threat.pocket.length > 0 ? threat.pocket : [threat.centre];
          const ss = ids.map((id) => b.list.find((s) => s.id === id)).filter((s): s is Sector => !!s);
          const s = ss.reduce((best, x) => (x.shiftM < best.shiftM ? x : best), ss[0] ?? mid);
          anchor = shifted(s, s.standMid, -DEFENCE.commitBackM);
          // (the trace, read through supplyState.cutAt: the reserve does not go to stand on ground that is cut off from home — there the answer is the counter-stroke that reopens it, or the relief)
          if (cutAt(world, f.id, anchor)) { countSector('commitRefused:cut'); anchor = res.anchor ?? onRoad(world, shifted(mid, mid.standMid, -DEFENCE.opBackM), DEFENCE.roadSnapM); }
        } else anchor = onRoad(world, shifted(mid, mid.standMid, -DEFENCE.opBackM), DEFENCE.roadSnapM);
        const t0 = world.terrain;
        anchor = { x: Math.max(20, Math.min(t0.width - 20, anchor.x)), z: Math.max(20, Math.min(t0.depth - 20, anchor.z)) };
        // (hqOps.reserveKeepsPosts: a committed reserve does not chase the threat's middle from sector to sector: it
        // stays where it stands while the new place is within `reserveStayM`, and moves at most every `reserveMoveS`
        // unless the place is more than twice that away. Lab, equal war: 21 moves of a committed reserve in 300 s;
        // its squads moved 70 - 80 % of their time and fired under 1 %.)
        const far = res.anchor ? dist(res.anchor, anchor) : Infinity;
        const sticky = HQ_OPS.reserveKeepsPosts && res.state === 'committed' && !!res.anchor;
        const moved = sticky ? far > HQ_OPS.reserveStayM && (now - (res.movedAt ?? -Infinity) >= HQ_OPS.reserveMoveS || far > HQ_OPS.reserveStayM * 2) : far > DEFENCE.opKeepM;
        if (units.length > 0 && (changed || moved)) {
          // (hqOps.reserveKeepsPosts: a unit that joins or leaves does not send the whole reserve to new places. With
          // the reserve taking the rest, its roll changes whenever an operation draws on it or gives units back, and
          // every change laid all its posts again: the squads that stayed walked to a new place each time.)
          const keep = HQ_OPS.reserveKeepsPosts && !moved ? res.posts : {};
          countSector(moved ? `opReserveMoved:${res.state}` : 'opReserveRollChanged');
          if (moved) { res.anchor = anchor; res.movedAt = now; }
          const g = groupGoals(world, units, res.anchor!).goals;
          res.posts = {};
          const free = [...g.values()];
          for (const u of units) if (keep[u.id]) { res.posts[u.id] = keep[u.id]; let bi = -1; let bd = Infinity; free.forEach((p, i) => { const dd = dist(p, keep[u.id]); if (dd < bd) { bd = dd; bi = i; } }); if (bi >= 0) free.splice(bi, 1); }
          for (const u of units) {
            if (res.posts[u.id]) continue;
            let bi = -1; let bd = Infinity;
            free.forEach((p, i) => { const dd = dist(p, u.pos); if (dd < bd) { bd = dd; bi = i; } });
            const p = bi >= 0 ? free.splice(bi, 1)[0] : g.get(u.id);
            if (p) res.posts[u.id] = p;
          }
        }
      }
    }
    // The reserve's intent reaches its units (unitIntent.ts): wait at the place; committed: go there ready to fight. (On a counter-stroke they are the axis's.)
    if (res.state !== 'counter') for (const u of units) {
      const p = res.posts[u.id];
      if (p && (!u.intent || u.intent.owner === 'reserve')) give(u, { owner: 'reserve', missionId: res.taskId, goal: p, successM: 40, stance: res.state === 'committed' ? 'advance' : 'hold', tempo: res.state === 'committed' ? 'fast' : 'deliberate' });
    }
    if (res.state === 'counter') for (const u of units) { if (rest && u.intent?.owner === 'reserve') reserveLent.add(u); else reserveLent.delete(u); }
    if (res.state !== 'held' && res.engagedAt === 0 && units.some((u) => u.lastFiredAt > res.committedAt)) res.engagedAt = now;
    Object.assign(task, { pos: { ...(res.anchor ?? mid.standMid) } });
    task.need = Math.max(want, units.length);
    task.assigned = units.length;
    if (units.length === 0) setTask(task, want > 0 ? 'blocked' : 'forming', want > 0 ? 'noForce' : '');
    else setTask(task, res.state === 'held' ? 'forming' : 'active');
  }
}

/** Front id -> unit id -> where the reserve's units stand (laid over the front's slots, as the sectors' posts are). */
export function reservePosts(f: Faction, out: Record<number, Record<number, V2>>): void {
  for (const r of f.command.defence?.reserves ?? []) for (const id of Object.keys(r.posts)) (out[r.frontId] ??= {})[Number(id)] = r.posts[Number(id)];
}
