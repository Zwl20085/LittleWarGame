import { fullValue } from './formulas';
import { feedHit } from './supplyState';
import { createDefenceBoard, DEFENCE, type DefenceBoard, type ThreatRecord } from './defenceTable';
import { shifted } from './sectorContact';
import { countSector, SECTORS } from './sectorTable';
import type { Sector, SectorBoard } from './sectors';
import { knownFoes, type KnownFoe } from './knownFoes';
import { feedRoute, feedWay } from './supplyLines';
import { routeDist } from './supplyNet';
import type { Faction } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage B, third round: THE THREAT RECORDS. What a side knows of an enemy that concentrates against its line (an
 * attack axis or a pincer: seen first as a mass, later as a penetration). Numbers: defenceTable.ts DEFENCE.
 *
 * From the KNOWN enemy only (knownFoes.ts), the strength in every sector's lane. A lane far above the line's median, far
 * above what we have there, or closing, is hot; adjacent hot lanes are one concentration. It is a THREAT RECORD (lanes,
 * strength, direction, level) at once and for as long as the body is known to be there: what goes out of sight stays where
 * it was last seen until that place is seen empty. The same record follows the attack into contact and into a penetration
 * (pocket, shoulders, depth, distance of its lead from our feed route). Two such records on one line are one PINCER. Both
 * are reported once ("enemy massing opposite <place>", "enemy pincer").
 *
 * Nobody is moved here. The answer is the force plan's (groups/forcePlanInput.ts); read besides by the demolition of a
 * bridge in a threatened lane (demolition.ts asks defenceTable.threatAsksDemolition; not the bridge a salient goes out
 * over) and by the artillery (fireMission.ts).
 */

const boardOf = (f: Faction): DefenceBoard => (f.command.defence ??= createDefenceBoard());

const adjacent = (p: Sector, q: Sector): boolean => Math.floor(p.ord / 1e6) === Math.floor(q.ord / 1e6) && dist(p.b, q.a) <= 200;

/** Value of a whole rifle squad (the unit of the table's "squads"). */
function squadValue(world: World): number {
  const d = world.data.units.get('infantry');
  return d ? fullValue(d) : 80;
}

/**
 * Who stands deeper behind the cut line than the lanes look (lookBackM) and in no lane at all: he belongs to the nearest sector he is
 * behind of. A break-in is not over because it has gone deep; it is over when he is out, dead, or gone from there.
 */
function farBehind(list: readonly Sector[], foes: readonly KnownFoe[]): Map<number, Set<KnownFoe>> {
  const out = new Map<number, Set<KnownFoe>>();
  for (const e of foes) {
    let best: Sector | null = null;
    let bd = Infinity;
    for (const s of list) {
      const dx = e.x - s.mid.x;
      const dz = e.z - s.mid.z;
      if (Math.abs(-dx * Math.sin(s.facing) + dz * Math.cos(s.facing)) > s.lengthM / 2 + SECTORS.laneSlackM) continue;
      const p = dx * Math.cos(s.facing) + dz * Math.sin(s.facing);
      if (p >= -DEFENCE.lookBackM && p <= DEFENCE.lookM) { best = null; break; }
      if (Math.abs(p) < bd) { bd = Math.abs(p); best = p < 0 ? s : null; }
    }
    if (best) out.set(best.id, (out.get(best.id) ?? new Set<KnownFoe>()).add(e));
  }
  return out;
}

interface Lane { enemy: number; n: number; cp: number; closing: number; lead: number; leadPos: V2 | null; pts: { p: number; v: number }[]; sx: number; sz: number }

function readLane(s: Sector, foes: readonly KnownFoe[], deep?: ReadonlySet<KnownFoe>): Lane {
  const nx = Math.cos(s.facing);
  const nz = Math.sin(s.facing);
  const half = s.lengthM / 2 + SECTORS.laneSlackM;
  const out: Lane = { enemy: 0, n: 0, cp: 0, closing: 0, lead: Infinity, leadPos: null, pts: [], sx: 0, sz: 0 };
  let l1 = Infinity;
  let l2 = Infinity;
  let u1: KnownFoe | null = null;
  let u2: KnownFoe | null = null;
  for (const e of foes) {
    const dx = e.x - s.mid.x;
    const dz = e.z - s.mid.z;
    if (Math.abs(-dx * nz + dz * nx) > half) continue;
    const p = dx * nx + dz * nz;
    if ((p < -DEFENCE.lookBackM || p > DEFENCE.lookM) && !deep?.has(e)) continue;
    const v = e.v;
    out.enemy += v;
    out.n++;
    out.cp += p * v;
    // (how fast it comes is how fast its UNITS come: one that dies or comes into sight moves the middle and nobody)
    out.closing -= (e.vx * nx + e.vz * nz) * v;
    out.sx += e.x * v;
    out.sz += e.z * v;
    out.pts.push({ p, v });
    if (p < l1) { l2 = l1; u2 = u1; l1 = p; u1 = e; } else if (p < l2) { l2 = p; u2 = e; }
  }
  if (out.enemy > 0) { out.cp /= out.enemy; out.closing /= out.enemy; }
  // The lead: the second deepest (one scout is not a penetration).
  const lead = out.n >= 2 ? u2 : u1;
  out.lead = out.n >= 2 ? l2 : l1;
  out.leadPos = lead ? { x: lead.x, z: lead.z } : null;
  return out;
}

/**
 * Every contact look of the sectors.
 */
export function detect(world: World, f: Faction, b: SectorBoard): void {
  const d = boardOf(f);
  const now = world.time;
  const list = b.list;
  const known = knownFoes(world, f, d);
  const foes = Object.keys(known).map(Number).filter((id) => !known[id].flees && !world.units.get(id)?.fixed).map((id) => known[id]);
  const sq = squadValue(world);
  const minValue = DEFENCE.massMinSquads * sq;
  const lanes = new Map<number, Lane>();
  const idx = new Map<number, number>();
  const deep = farBehind(list, foes);
  list.forEach((s, i) => {
    idx.set(s.id, i);
    const l = readLane(s, foes, deep.get(s.id));
    lanes.set(s.id, l);
    d.lanes[s.id] = { enemy: l.enemy, n: l.n, cp: l.cp, lead: l.lead, at: now, closing: l.closing };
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
  const keep = list.map((s) => lanes.get(s.id)!.enemy >= minValue * DEFENCE.closeShare * DEFENCE.keepShare);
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
    let near: string | null = null;
    let nd = Infinity;
    for (const o of world.objectives) { const dd = dist(o.pos, best.standMid); if (dd < nd) { nd = dd; near = o.id; } }
    t.place = near;
  };
  // Known threats first: their lanes that still hold enough, grown over adjacent hot lanes; else (the body has moved on, or the
  // line was cut anew under it) a lane near their middle that holds as much.
  for (const t of d.threats) {
    const members = new Set<number>();
    for (const id of t.sectors) { const i = idx.get(id); if (i !== undefined && keep[i] && !claimed.has(i)) members.add(i); }
    if (members.size === 0) {
      const c = list.find((s) => s.id === t.centre);
      let bi = -1;
      let bd: number = DEFENCE.matchM;
      list.forEach((s, i) => { if (keep[i] && !claimed.has(i)) { const dd = dist(s.standMid, c ? c.standMid : t.pos); if (dd < bd) { bd = dd; bi = i; } } });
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
      id: d.seq++, sectors: [], centre: list[i].id, place: null, pos: { ...list[i].standMid }, strength: 0, units: 0, own: 0, dir: 0, closing: 0,
      seenAt: now, level: 1, contact: false, pocket: [], shoulders: [-1, -1], depthM: 0, inPocket: 0, lead: Infinity, leadPos: null, feedM: Infinity,
    };
    fill(t, members);
    d.threats.push(t);
    if (d.firstThreatAt === 0) d.firstThreatAt = now;
    countSector('threatConfirmed');
    world.note(f.id, 'log.enemyMassing', { point: t.place ?? '', n: t.units }, 'warn');
  }
  // A THREAT IS THE BODY: it is over when no lane holds one any more. (That it went out of sight ends nothing: knownFoes.ts.)
  d.threats = d.threats.filter((t) => t.seenAt === now);
  const byId = new Map(list.map((s) => [s.id, s]));
  for (const t of d.threats) {
    const ss = t.sectors.map((id) => byId.get(id)).filter((s): s is Sector => !!s);
    if (ss.length === 0) continue;
    // Contact, the pocket and its shoulders.
    t.contact = ss.some((s) => lanes.get(s.id)!.lead - s.shiftM <= DEFENCE.contactM + (t.contact ? DEFENCE.contactLeaveM : 0));
    const i0 = idx.get(ss[0].id)!;
    const i1 = idx.get(ss[ss.length - 1].id)!;
    // (the third: a sector that slid back without a fall-back of its own (nobody of ours left on the line, or bent
    // back by its neighbour: sectorContact) with the enemy's lead in the ground it left is a penetration all the same)
    const gave = (s: Sector): boolean => lanes.get(s.id)!.lead - s.shiftM <= -DEFENCE.pocketLeadM
      || (s.shiftM <= -SECTORS.shiftStepM && lanes.get(s.id)!.lead <= -DEFENCE.pocketLeadM)
      // (… and a break-in is over when the enemy is OUT, not when its head is a step less deep)
      || (t.pocket.includes(s.id) && lanes.get(s.id)!.lead - s.shiftM < 0);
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
    if (lead < t.lead - DEFENCE.counterStallM) t.lead = lead;
    if (p0 >= 0) {
      // (contiguous: everything between the first and the last that gave way)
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
    } else {
      t.pocket = [];
      t.shoulders = [-1, -1];
      t.depthM = 0;
      t.inPocket = 0;
    }
    // Supply: how near the lead is to the road that feeds this stretch (supplyLines.ts). A penetration at it is serious.
    const centre = byId.get(t.centre) ?? ss[0];
    t.feedM = t.leadPos ? routeDist(feedWay(world, f.id, shifted(centre, centre.standMid, -120)) ?? [], t.leadPos) : Infinity;
    const at = (l: number): number => (t.level >= l ? DEFENCE.levelKeep : 1);
    const level: ThreatRecord['level'] = t.contact && t.strength >= Math.max(1, t.own) * DEFENCE.tradeRatio * at(3) ? 3
      : t.contact || t.strength >= Math.max(1, t.own) * DEFENCE.seriousRatio * at(2) || (t.pocket.length > 0 && t.feedM <= DEFENCE.feedNearM) || feedHit(world, f.id, t.leadPos) ? 2 : 1; // feedHit: 6.0 stage D, supplyState.ts
    t.level = level;
  }
  pincer(world, f, d, list);
}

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
function pincer(world: World, f: Faction, d: DefenceBoard, list: readonly Sector[]): void {
  const now = world.time;
  // (each a penetration: a mass that only stands opposite is not an arm)
  // BY CONVERGING DIRECTION too: two shallower penetrations (convergeDepthShare of the depth) whose heads turn toward
  // each other are a pincer before either is deep.
  const live = d.threats.filter((t) => t.pocket.length > 0 && t.depthM >= DEFENCE.pincerArmDepthM * DEFENCE.convergeDepthShare);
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
    d.pincer = { a: a.id, b: c.id, salient: salient.map((s) => s.id), between: salient.map((s) => s.id), since: now, gapM: gap, closing: 0, at: now };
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
  d.noBlow = feed.crossings.map((x) => x.pos);
}
