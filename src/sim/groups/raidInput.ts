import { spares } from '../pactRules';
import { leading } from './directiveName';
import type { RaidKind } from '../doctrines';
import { damageEcon, econRules } from '../econ';
import { damageZone } from '../econZones';
import { pointSeen } from '../fogview';
import { isSupplyTruck } from '../formulas';
import { infiltrationReports } from '../infiltration';
import { wouldSee } from '../knownFoes';
import { pointAlong } from '../rail';
import { strengthAt, unitValue } from '../strength';
import type { Faction, Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import type { Area, BattleGroup } from './contracts';
import { profileNow } from './doctrineInput';
import { FORCE, type Stretch } from './forcePlan';
import { inArea } from './groupExec';

/**
 * 6.0 RAIDS AND ESCORTS AS INPUTS OF THE FORCE PLAN (docs/CUTOVER_6.md, gap 9). This module says WHAT is worth a raid and which
 * road of ours wants a guard; the plan gives a group to it only from what the economy of force leaves over.
 *
 *   A RAID     one group against one thing the side has SEEN behind the enemy's line: a supply truck on the road, a depot or
 *              another economic building, a zone, a gun in position, a railway. The doctrine sets how often and against what
 *              (`raid_rate`, `raid_targets`, `raid_on_defence`). At most `share` of the groups are out at once, raids and escorts together. Weakly guarded
 *              targets only, with a thin way in. An offer stands, the same one, until it has been carried out or its target is
 *              gone; the next of its kind comes the doctrine's interval after a group SET OUT for the last.
 *   AN ESCORT  a road of ours where a truck was hit, or a noted report of enemies behind our line lies on a truck's way: a
 *              `block` area across that road. It ends by an event, in every case by one: every raider seen there is
 *              dead, seen elsewhere, or not where he was when he would be seen there (knownFoes.wouldSee); a truck has gone through unhurt; the
 *              place is in sight, nobody is there and no truck of ours is to come that way; or it no longer lies behind our line.
 *              The group sends a squad to look at a raider's last place, so that one of these always comes.
 *
 * What a raid does at a building or a track is done here as well (stepRaids): the executor only brings the group there and home.
 * The memory is plain data in the plan's (PlanMemory.raids).
 */
export const RAID = {
  /** The interval at rate 1 and the first time (s), by kind: the numbers of the old raid parties. */
  everyS: { econ: 120, zone: 120, convoy: 150, rail: 150 } as Record<RaidKind, number>,
  firstS: { econ: 300, zone: 300, convoy: 0, rail: 420 } as Record<RaidKind, number>,
  /** Of a side's infantry and armour groups at most this share is out, raids and escorts together (one group from nine on). */
  share: 0.12,
  /** A target lies this far beyond our line: nearer is the front's own business, farther the group does not come back from (m). */
  rearM: 500,
  rangeM: 1500,
  /** The guard counts within guardR of the target; the way in within wayR of points every wayStepM along it (m). */
  guardR: 300,
  wayR: 100,
  wayStepM: 150,
  /** A guard, and who stands on the way, are outweighed by this. */
  outweigh: 1.2,
  /** The way in may be this much stronger than what stands at the target may be: it is passed, not fought down. */
  wayMul: 3,
  /** Trucks move: the raid follows to another one within this of where it was going (m). */
  followM: 450,
  /** The ground of a raid: a group finds room on it (m). Who stands within workM of the target works at it: how long on a track (s), how many squads on a building at once. */
  areaM: 150,
  workM: 60,
  cutS: 10,
  hands: 4,
  /** An escort's stretch of the road (m), and how near a truck's way a report lies on it (m). */
  roadM: 300,
  onRoadM: 250,
  /** Who stands this near a truck that is hit is taken for the raider (m). */
  foeM: 400,
};

export type RaidWhat = 'truck' | 'building' | 'zone' | 'gun' | 'rail';
export interface RaidOffer {
  id: number;
  what: RaidWhat;
  kind: RaidKind;
  /** Unit, building, zone or railway line. */
  target: number;
  area: Area;
  facing: number;
  /** What stands guard there, in worth. */
  enemy: number;
  /** The groups that may do it: light armour, or infantry that holds no attacked stretch; strong enough for the guard. */
  by: number[];
}
export interface EscortOffer { id: number; area: Area; facing: number }
export interface RaidMemory {
  seq: number;
  /** When the next raid of a kind is due. */
  next: Partial<Record<RaidKind, number>>;
  /** Buildings and zones that have been in sight. */
  seen: Record<string, true>;
  out: (RaidOffer & { /** A group has set out for it. */ group?: number; /** Seconds spent at the track. */ cut?: number })[];
  escorts: (EscortOffer & { /** The raiders seen there, and where last. */ foes: Record<number, V2>; /** Our trucks on that stretch now: true once hit there. */ on: Record<number, boolean> })[];
}
export const newRaidMemory = (): RaidMemory => ({ seq: 1, next: {}, seen: {}, out: [], escorts: [] });

const near = (p: V2, a: Area): V2 => {
  const l2 = (a.b.x - a.a.x) ** 2 + (a.b.z - a.a.z) ** 2;
  const t = l2 < 1 ? 0 : Math.max(0, Math.min(1, ((p.x - a.a.x) * (a.b.x - a.a.x) + (p.z - a.a.z) * (a.b.z - a.a.z)) / l2));
  return { x: a.a.x + (a.b.x - a.a.x) * t, z: a.a.z + (a.b.z - a.a.z) * t };
};
/** How far `p` is from the line of `a`: the distance to `near`, without making the point. */
const offLine = (p: V2, a: Area): number => {
  const l2 = (a.b.x - a.a.x) ** 2 + (a.b.z - a.a.z) ** 2;
  const t = l2 < 1 ? 0 : Math.max(0, Math.min(1, ((p.x - a.a.x) * (a.b.x - a.a.x) + (p.z - a.a.z) * (a.b.z - a.a.z)) / l2));
  const dx = a.a.x + (a.b.x - a.a.x) * t - p.x;
  const dz = a.a.z + (a.b.z - a.a.z) * t - p.z;
  return Math.sqrt(dx * dx + dz * dz);
};
const place = (p: V2): Area => ({ a: { ...p }, b: { ...p }, depthM: RAID.areaM });
const sameSpot = (p: Area, q: Area): boolean => dist(p.a, q.a) < 1 && dist(p.b, q.b) < 1;

/** The target as it is now: where, or null when nothing is left to do there. */
function targetAt(world: World, f: Faction, what: RaidWhat, id: number, at: V2): V2 | null {
  const hostile = (o: number): boolean => o >= 0 && world.isHostile(f.id, o) && !spares(world, f.id, o) && !!world.factions[o]?.alive;
  if (what === 'building' || what === 'zone') {
    const b = what === 'building' ? world.econ.find((x) => x.id === id) : world.econZones.find((x) => x.id === id);
    return b && !b.ruined && hostile(b.owner) ? b.pos : null;
  }
  if (what === 'rail') {
    const l = world.transport?.lines[id];
    return l && !l.cut && hostile(l.heldBy) ? at : null;
  }
  const u = world.unitAlive(id);
  if (!u || !hostile(u.owner)) return null;
  // (out of sight it is still where it was seen, until somebody would see it there: a wood or a hill hides it, it is not gone. A truck
  // is unarmed and has no entry in knownFoes: the same fact is asked for the place itself)
  return world.knows(f.id, u) ? u.pos : wouldSee(world, f.id, u, at) ? null : at;
}

interface Pick { what: RaidWhat; kind: RaidKind; target: number; pos: V2; worth: number }

/** What has been seen of the enemy's rear, with what it is worth to a raider. */
function targets(world: World, f: Faction, m: RaidMemory, kinds: ReadonlySet<RaidKind>, inReach: (p: V2) => boolean): Pick[] {
  const out: Pick[] = [];
  const foes = world.factions.map((o) => world.isHostile(f.id, o.id) && !spares(world, f.id, o.id) && o.alive); // (the same for the whole look)
  const hostile = (o: number): boolean => o >= 0 && foes[o];
  // (without fog everything is in sight, as for units: World.knows)
  const seen = (key: string, p: V2): boolean => world.config.infoMode === 'open' || m.seen[key] || (pointSeen(world, f.id, p) && (m.seen[key] = true));
  if (kinds.has('econ')) for (const b of world.econ) {
    if (!b.ruined && hostile(b.owner) && inReach(b.pos) && seen(`b${b.id}`, b.pos)) out.push({ what: 'building', kind: 'econ', target: b.id, pos: b.pos, worth: b.progress >= 1 ? 1 : 0.5 });
  }
  if (kinds.has('zone')) for (const z of world.econZones) {
    if (!z.ruined && hostile(z.owner) && inReach(z.pos) && seen(`z${z.id}`, z.pos)) out.push({ what: 'zone', kind: 'zone', target: z.id, pos: z.pos, worth: z.progress >= 1 ? 1 : 0.5 });
  }
  if (kinds.has('convoy')) for (const u of world.units.values()) {
    // (what it is and where it stands before whether it is known: most units are neither truck nor gun)
    if (u.hp <= 0 || !hostile(u.owner)) continue;
    const truck = isSupplyTruck(u.def);
    if (!truck && (u.fixed || (u.def.id !== 'howitzer' && u.def.id !== 'mortar') || u.moving)) continue;
    if (!inReach(u.pos) || !world.knows(f.id, u)) continue;
    if (truck) out.push({ what: 'truck', kind: 'convoy', target: u.id, pos: u.pos, worth: 1 });
    else out.push({ what: 'gun', kind: 'convoy', target: u.id, pos: u.pos, worth: u.def.id === 'howitzer' ? 1.5 : 0.5 });
  }
  if (kinds.has('rail')) for (const l of world.transport?.lines ?? []) {
    if (l.cut || !hostile(l.heldBy)) continue;
    const n = Math.max(1, Math.ceil(l.len / RAID.wayStepM));
    // (a railway is known from when a piece of it has been in sight: the rest follows from its stations)
    const pts = Array.from({ length: n + 1 }, (_, k) => pointAlong(l.pts, l.cum, (k / n) * l.len));
    if (!pts.some((p) => seen(`r${l.id}`, p))) continue;
    for (const p of pts) { if (inReach(p)) out.push({ what: 'rail', kind: 'rail', target: l.id, pos: p, worth: 0.7 }); }
  }
  return out;
}

/** What is due now, by the doctrine; empty: none (a contraction, an alarm at home, a side the player commands himself). */
function dueKinds(world: World, f: Faction, m: RaidMemory): Set<RaidKind> {
  const due = new Set<RaidKind>();
  const p = profileNow(world, f);
  const k = leading(f).kind;
  if ((f.isPlayer && !p) || k === 'contract' || ((k === 'defend' || k === 'fortify') && !p?.raid_on_defence) || f.command.homeThreat.alert) return due;
  for (const kind of ['econ', 'zone', 'convoy', 'rail'] as const) {
    if (p && !(p.raid_rate * p.raid_targets[kind] > 0)) continue;
    if (world.time >= Math.max(RAID.firstS[kind], m.next[kind] ?? 0) && !m.out.some((o) => o.kind === kind)) due.add(kind);
  }
  return due;
}

const onRaid = (g: BattleGroup, o: RaidOffer): boolean => g.task?.kind === 'raid' && !g.task.byPlayer && sameSpot(g.task.area, o.area);

/** The raids and escorts to offer to the plan. `worth`: a group's; `hot`: the stretches under attack give nobody. */
export function raidInput(world: World, f: Faction, m: RaidMemory, groups: readonly BattleGroup[], stretches: readonly Stretch[], worth: (g: BattleGroup) => number): { raids: RaidOffer[]; escorts: EscortOffer[] } {
  const line = stretches.filter((s) => s.id >= 0);
  const field = groups.filter((g) => (g.kind === 'infantry' || g.kind === 'armour') && !g.task?.byPlayer);
  const fit = field.filter((g) => g.state !== 'spent' && g.state !== 'cut' && g.state !== 'engaged' && !f.forcePlan?.refit?.[g.id] && !(g.task?.kind === 'hold' && g.task.level >= 2) && g.task?.kind !== 'attack' && g.task?.kind !== 'exploit' && (g.kind === 'infantry' || light(world, g)));
  // the ones that stand: over when the group has done it, could not, or the target is gone
  m.out = m.out.filter((o) => {
    const g = groups.find((x) => onRaid(x, o));
    if (g && o.group === undefined) {
      o.group = g.id;
      const p = profileNow(world, f);
      m.next[o.kind] = world.time + RAID.everyS[o.kind] / (p ? p.raid_rate * p.raid_targets[o.kind] : 1);
      world.note(f.id, 'log.raidLaunched', { n: g.members.length }, 'info');
    }
    if (o.group !== undefined) {
      // (on its way home it keeps the task until it is back: the executor says done, or spent)
      if (!g || g.state === 'done' || g.state === 'spent' || g.state === 'cut' || g.state === 'blocked') return false;
      const now = targetAt(world, f, o.what, o.target, o.area.a);
      if (now && o.what === 'truck' && dist(now, o.area.a) <= RAID.followM && dist(now, o.area.a) > FORCE.sameAreaM && g.exec?.phase !== 'return') o.area = place(now);
      else if (!now && o.what === 'truck' && g.exec?.phase !== 'return') {
        const next = targets(world, f, m, new Set<RaidKind>(['convoy']), (p) => dist(p, o.area.a) <= RAID.followM).filter((t) => t.what === 'truck').sort((a, b) => dist(a.pos, o.area.a) - dist(b.pos, o.area.a) || a.target - b.target)[0];
        if (next) { o.target = next.target; o.area = place(next.pos); }
      }
      o.by = [g.id];
      return true;
    }
    return false; // (nobody was free for it: chosen anew from what is known now)
  });
  const share = Math.floor(field.length * RAID.share);
  const escorts = escortsOf(world, f, m, line).slice(0, Math.max(0, share - m.out.length));
  const room = share - m.out.length - escorts.length;
  const due = room > 0 && line.length > 0 && fit.length > 0 ? dueKinds(world, f, m) : new Set<RaidKind>();
  if (due.size > 0) {
    const nearest = (p: V2): Stretch => {
      let b = line[0];
      let d = Infinity;
      for (const s of line) { const m = offLine(p, s.area); if (m < d) { d = m; b = s; } }
      return b;
    };
    const from = (p: V2): V2 => near(p, nearest(p).area);
    // (beyond the line: on the side it faces)
    const beyond = (p: V2): boolean => {
      const s = nearest(p);
      const n = near(p, s.area);
      const d = dist(n, p);
      return d >= RAID.rearM && d <= RAID.rangeM && (p.x - n.x) * Math.cos(s.facing) + (p.z - n.z) * Math.sin(s.facing) > 0;
    };
    const p = profileNow(world, f);
    const strongest = Math.max(...fit.map(worth));
    let best: (Pick & { guard: number; from: V2; score: number })[] = [];
    for (const t of targets(world, f, m, due, beyond)) {
      const u = t.what === 'gun' || t.what === 'truck' ? world.unitAlive(t.target) : null; // (it does not guard itself)
      const guard = Math.max(0, strengthAt(world, f.id, t.pos, RAID.guardR) - (u ? unitValue(u) : 0));
      if (guard * RAID.outweigh > strongest) continue;
      const a = from(t.pos);
      let way = 0;
      const n = Math.max(1, Math.ceil(dist(a, t.pos) / RAID.wayStepM));
      for (let k = 0; k < n; k++) way += strengthAt(world, f.id, { x: a.x + ((t.pos.x - a.x) * k) / n, z: a.z + ((t.pos.z - a.z) * k) / n }, RAID.wayR);
      if (way * RAID.outweigh > strongest * RAID.wayMul) continue;
      const weight = p ? p.raid_targets[t.kind] : 1;
      best.push({ ...t, guard, from: a, score: (t.worth * weight) / ((1 + (guard + way) / 300) * (1 + dist(a, t.pos) / 700)) });
    }
    best = best.sort((a, b) => b.score - a.score || a.target - b.target);
    let left = room;
    for (const t of best) {
      if (left <= 0) break;
      if (m.out.some((o) => o.kind === t.kind || dist(o.area.a, t.pos) <= RAID.followM)) continue;
      m.out.push({ id: m.seq++, what: t.what, kind: t.kind, target: t.target, area: place(t.pos), facing: Math.atan2(t.pos.z - t.from.z, t.pos.x - t.from.x), enemy: t.guard, by: fit.filter((g) => worth(g) >= t.guard * RAID.outweigh).map((g) => g.id) });
      left--;
    }
  }
  return { raids: m.out.map(({ group: _g, cut: _c, ...o }) => o), escorts };
}

const light = (world: World, g: BattleGroup): boolean => {
  const tanks = g.members.map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u && u.def.kind === 'vehicle');
  return tanks.length > 0 && tanks.filter((u) => u.def.id === 'light_tank').length * 2 > tanks.length;
};

/** Our roads on which a raid is known: a truck hit there, or enemies reported behind our line near a truck's way. */
function escortsOf(world: World, f: Faction, m: RaidMemory, line: readonly Stretch[]): EscortOffer[] {
  /** (At the line it is the fight there, not a raid.) */
  const behind = (p: V2): boolean => line.every((s) => offLine(p, s.area) >= RAID.rearM);
  const trucks: Unit[] = [];
  for (const u of world.unitsOf(f.id)) if (u.hp > 0 && isSupplyTruck(u.def)) trucks.push(u);
  const calls: { pos: V2; road: V2; foes: readonly number[] }[] = [];
  /** The point of the trucks' ways nearest to `p`, and the direction of the road there. */
  const way = (p: V2, only?: number): { at: V2; dir: V2; d: number } | null => {
    let best: { at: V2; dir: V2; d: number } | null = null;
    for (const t of trucks) {
      if (only !== undefined && t.id !== only) continue;
      const pts = [t.pos, ...t.path.slice(t.pathIdx)];
      for (let i = 0; i < Math.max(1, pts.length - 1); i++) {
        const b = pts[i + 1] ?? pts[i];
        const at = near(p, { a: pts[i], b, depthM: 0 });
        const d = dist(at, p);
        if (!best || d < best.d - 1e-6) { const len = dist(pts[i], b); best = { at, d, dir: len < 1 ? { x: 1, z: 0 } : { x: (b.x - pts[i].x) / len, z: (b.z - pts[i].z) / len } }; }
      }
    }
    return best;
  };
  /** The raiders at a truck that was hit: the armed enemies known near it. */
  const foesAt = (p: V2): number[] => {
    const ids: number[] = [];
    for (const e of world.units.values()) if (e.hp > 0 && e.primary && world.isHostile(f.id, e.owner) && dist(e.pos, p) <= RAID.foeM && world.knows(f.id, e)) ids.push(e.id);
    return ids;
  };
  const hit = new Set(f.trucksUnderFire.filter((h) => world.time - h.at <= 1).map((h) => h.id)); // (since the last look)
  for (const id of hit) {
    const t = world.unitAlive(id);
    const w = t ? way(t.pos, t.id) : null;
    if (t && w && behind(t.pos)) calls.push({ pos: { x: t.pos.x, z: t.pos.z }, road: w.dir, foes: foesAt(t.pos) });
  }
  for (const r of infiltrationReports(f)) {
    const w = r.noted ? way(r.pos) : null;
    if (w && w.d <= RAID.onRoadM && behind(w.at)) calls.push({ pos: { ...w.at }, road: w.dir, foes: r.ids });
  }
  const seenAt = (k: { pos: V2; foes: readonly number[] }): Record<number, V2> => Object.fromEntries(k.foes.map((id) => { const p = world.unitAlive(id)?.pos ?? k.pos; return [id, { x: p.x, z: p.z }]; }));
  const ground = (a: Area): Area => ({ ...a, depthM: RAID.roadM });
  const c = world.hqPos(f.id);
  for (const k of calls) {
    const old = m.escorts.find((e) => inArea(k.pos, ground(e.area)));
    if (old) { Object.assign(old.foes, seenAt(k)); continue; }
    const half = RAID.roadM / 2;
    // (toward the raider; not known, away from home)
    const foe = k.foes.length > 0 ? world.unitAlive(k.foes[0])?.pos : undefined;
    const to = foe && dist(foe, k.pos) > 1 ? foe : { x: 2 * k.pos.x - c.x, z: 2 * k.pos.z - c.z };
    m.escorts.push({ id: m.seq++, foes: seenAt(k), on: {}, area: { a: { x: k.pos.x - k.road.x * half, z: k.pos.z - k.road.z * half }, b: { x: k.pos.x + k.road.x * half, z: k.pos.z + k.road.z * half }, depthM: 150 }, facing: Math.atan2(to.z - k.pos.z, to.x - k.pos.x) });
  }
  m.escorts = m.escorts.filter((e) => {
    // a truck has gone through: it was on the stretch, is off it, and was not hit there
    let through = false;
    for (const t of trucks) {
      if (inArea(t.pos, e.area)) e.on[t.id] = !!e.on[t.id] || hit.has(t.id);
      else if (t.id in e.on) { if (!e.on[t.id] && !hit.has(t.id)) through = true; delete e.on[t.id]; }
    }
    for (const id of Object.keys(e.on)) if (!world.unitAlive(Number(id))) delete e.on[Number(id)];
    const named = Object.keys(e.foes).length > 0;
    let left = 0;
    for (const id of Object.keys(e.foes).map(Number)) {
      const u = world.unitAlive(id);
      const at = e.foes[id];
      if (u && world.knows(f.id, u)) { if (dist(near(u.pos, e.area), u.pos) <= RAID.foeM) { e.foes[id] = { x: u.pos.x, z: u.pos.z }; left++; } else delete e.foes[id]; }
      else if (u && !wouldSee(world, f.id, u, at)) left++; // (out of sight he may still be there)
      else delete e.foes[id];
    }
    const gone = named && left === 0;
    const c0 = { x: (e.area.a.x + e.area.b.x) / 2, z: (e.area.a.z + e.area.b.z) / 2 };
    const w = named ? null : way(c0);
    const quiet = !named && !(w && w.d <= RAID.onRoadM) && pointSeen(world, f.id, c0) && foesAt(c0).length === 0;
    return !through && !gone && !quiet && behind(c0);
  });
  return m.escorts.map(({ foes: _f, on: _o, ...e }) => e);
}

/**
 * Where the escorts of side `owner` are to look: the last place of a raider who is out of sight, as long as that place is
 * not looked into (he would not be seen there now: a wood hides him from afar). The escorting group sends one squad there (groupExec, detachments to places); what it sees is the event.
 */
export function escortLooks(world: World, owner: number): { pos: V2; area: Area }[] {
  const out: { pos: V2; area: Area }[] = [];
  for (const e of world.factions[owner]?.forcePlan?.raids?.escorts ?? []) for (const id of Object.keys(e.foes).map(Number)) {
    const u = world.unitAlive(id);
    if (u && !world.knows(owner, u) && !wouldSee(world, owner, u, e.foes[id])) out.push({ pos: e.foes[id], area: e.area });
  }
  return out;
}
/** Is the ground `a` the stretch of that escort? */
export const escortGround = sameSpot;

/** Is there still something for the raid of side `owner` on `area` to do there? (The executor asks before it turns for home.) */
export function raidUnfinished(world: World, owner: number, area: Area): boolean {
  const f = world.factions[owner];
  const o = f?.forcePlan?.raids?.out.find((x) => sameSpot(x.area, area));
  return !!o && (o.what === 'building' || o.what === 'zone' || o.what === 'rail') && targetAt(world, f, o.what, o.target, o.area.a) !== null;
}

/** Once a second (command6.ts): what the raiders do at a building, a zone or a track. Up to `hands` squads work at the rates of the rules. */
export function stepRaids(world: World, f: Faction, groups: readonly BattleGroup[]): void {
  for (const o of f.forcePlan?.raids?.out ?? []) {
    if (o.what === 'truck' || o.what === 'gun' || targetAt(world, f, o.what, o.target, o.area.a) === null) continue;
    const g = groups.find((x) => onRaid(x, o));
    const there = (g?.members ?? []).map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u && !u.routing && !u.fixed && u.primary !== null && dist(u.pos, o.area.a) <= RAID.workM);
    if (there.length === 0) { delete o.cut; continue; }
    if (o.what === 'rail') {
      o.cut = (o.cut ?? 0) + 1;
      const st = world.transport!;
      const l = st.lines[o.target];
      if (o.cut >= RAID.cutS) { l.cut = true; st.version++; world.note(l.heldBy, 'log.railCutRaid', {}, 'warn'); }
      continue;
    }
    const r = econRules(world)?.demolish_hp_per_second;
    if (!r) continue;
    const dmg = there.map((u) => (u.def.id === 'engineer' ? r.engineer : u.def.kind === 'vehicle' ? r.vehicle : r.infantry) * (u.hp / u.def.maxHp)).sort((a, b) => b - a).slice(0, RAID.hands).reduce((a, b) => a + b, 0);
    if (o.what === 'building') damageEcon(world, world.econ.find((b) => b.id === o.target)!, dmg);
    else damageZone(world, world.econZones.find((z) => z.id === o.target)!, dmg);
  }
}
