import { alongRoute, ARTY_AIM, steadyWorth } from '../artilleryAim';
import { goalLost } from '../behaviorUtil';
import { hasIndirectSolution } from '../combat';
import { createDefenceBoard } from '../defenceTable';
import { dumpTargets } from '../dumpTargets';
import { fieldTargets } from '../airfields';
import type { BarrageForecast } from '../fireMission';
import { bridgeOnOwnRoute, centreOf, fireBoard, friendWithin, placeSeen, placeSigma, reaches, standsAt } from '../fireMission';
import type { FireFail, FireShape } from '../fireTable';
import { enemyDistance } from '../frontai';
import { HEAVY, heavyAt, heavyDue, heavyTotal, keepsHeavy, loadPrice, paysHeavy, type HeavyWant } from '../heavyAmmo';
import { armOf, indirectRow, isSalvo, type SalvoArm } from '../indirectTable';
import { shellable } from '../observation';
import { knownFoes } from '../knownFoes';
import { spares } from '../pactRules';
import { drawRadius, placeById, placeContested, placeOwner } from '../settlements';
import { unitValue } from '../strength';
import { TOW } from '../tow';
import { ownHullNear, seenHull } from '../naval/airSea';
import { portsOf } from '../naval/seaSupply';
import { dived, hullDist, isWarship, knownShips } from '../naval/ships';
import { aheadOf, hitOf, menaces, stops } from '../naval/coastMissile';
import type { Faction, Place, Unit } from '../types';
import { dist, headingTo, type V2 } from '../vec';
import type { World } from '../world';
import { coreFull, groupOf, groupsOf, isBattery } from './battleGroups';
import type { BattleGroup, GroupTask } from './contracts';
import { inArea } from './groupExec';
import { openCircles } from './prepPlan';

/**
 * THE ROCKET BATTERIES AND THE MISSILE TRUCKS (docs/SALVO_DESIGN.md): the one answer to where they stand and what they fire at. A salvo
 * is all that a battery has aboard at one place, and then it drives back to a capital or a city to be loaded again (heavyAmmo.ts).
 * The arms (rockets, tactical missiles, ballistic missiles) differ by their row in ARMS, in nothing else.
 *
 *   LOADING   at the nearest of our cities that keeps its ammunition, until loadedShare of it is aboard
 *   OUT       on ground of our own from where most of his known foot is in range; there it waits for a crowd that is worth a salvo
 *   EMPTY     back
 *
 * The HQ fires at what one of ours SEES (observation.shellable: whoever sees for a side, an aircraft included, is asked there), clear of our own troops where they are and where they will be when the last round falls. A salvo is one round: seen when it begins, it
 * is fired to the end. The player's salvo needs nobody to see it, falls wider then, and comes before the HQ's.
 *
 * Its state is `Faction.salvo`, written here alone. The battery's place reaches its group through the force plan (the task `salvo:<n>`);
 * nothing here moves a unit: `seatOf` is what the launcher itself proposes (proposeFight.ts).
 */
export interface ArmRow {
  readonly type: string;
  readonly weapon: string;
  /** The rounds of one salvo fall within this of the aim (m), on top of each one's own scatter; what the player draws may be wider. */
  readonly spreadM: number;
  readonly maxSpreadM: number;
  /** What it lays waste round the aim (m): the circle that is shown. */
  readonly beatenM: number;
  /** It goes out with this share of its rounds. */
  readonly loadedShare: number;
  /** Its post: so far from ground he holds (m), and the shares of its range that are tried. */
  readonly enemyM: number;
  readonly back: readonly number[];
  /**
   * WHAT A SALVO IS WORTH: of a unit that stands within fullM of the aim this share of its price is taken to be lost (a vehicle: armourShare), falling to
   * none at noneM. It is fired when that comes to minGain of what its rounds cost.
   */
  readonly lossShare: number;
  readonly armourShare: number;
  readonly fullM: number;
  readonly noneM: number;
  readonly minGain: number;
  /** And only where so many of his units stand together (one on the move counts half, one at the rim of the circle less): a missile is not for one or two of them, whatever they cost. */
  readonly minUnits: number;
  /** Our own are kept clear of where they will be this long from now (s): the flight and the salvo. */
  readonly aheadS: number;
  /** No second salvo within this of one that is not older than againS. */
  readonly sameM: number;
  readonly againS: number;
  /** The HQ builds one from footFrom groups of foot, one more for every footPerBattery, and beyond `start` only when those it has have fired moreFrom salvos each; at most this many (the player: playerMost). */
  readonly footFrom: number;
  readonly footPerBattery: number;
  readonly most: number;
  readonly playerMost: number;
  readonly moreFrom: number;
  readonly start: number;
}
export const ARMS: Readonly<Record<SalvoArm, ArmRow>> = {
  salvo: {
    type: 'salvo_launcher', weapon: 'salvo_rocket', spreadM: 48, maxSpreadM: 85, beatenM: 62, loadedShare: 2 / 3, enemyM: 200, back: [0.6, 0.75, 0.9],
    lossShare: 0.75, armourShare: 0.05, fullM: 45, noneM: 75, minGain: 0.6, minUnits: 2, aheadS: 21, sameM: 120, againS: 25,
    footFrom: 3, footPerBattery: 3, most: 5, playerMost: 6, moreFrom: 1, start: 2,
  },
  // (each truck a battery of its own: many of them, each at a target of its own)
  tactical: {
    type: 'tactical_launcher', weapon: 'tactical_missile', spreadM: 18, maxSpreadM: 45, beatenM: 54, loadedShare: 0.99, enemyM: 300, back: [0.4, 0.6, 0.8],
    lossShare: 0.8, armourShare: 0.4, fullM: 42, noneM: 66, minGain: 0.8, minUnits: 3, aheadS: 31, sameM: 90, againS: 35,
    footFrom: 3, footPerBattery: 1, most: 12, playerMost: 16, moreFrom: 1, start: 12,
  },
  missile: {
    type: 'missile_launcher', weapon: 'missile', spreadM: 0, maxSpreadM: 0, beatenM: 88, loadedShare: 0.99, enemyM: 420, back: [0.35, 0.5, 0.7],
    lossShare: 0.85, armourShare: 0.5, fullM: 70, noneM: 95, minGain: 0.75, minUnits: 4, aheadS: 34, sameM: 200, againS: 45,
    footFrom: 4, footPerBattery: 100, most: 1, playerMost: 3, moreFrom: 1, start: 1,
  },
};
export const ARM_KINDS = Object.keys(ARMS) as readonly SalvoArm[];
export const SALVO = {
  /** It fires when this share of its launchers stands ready. */
  readyShare: 0.5,
  /** The launchers begin this far apart (s), and stand gapM apart (m). */
  apartS: 0.25,
  gapM: 30,
  seatM: 12,
  /** The bearings off the way home that are tried for a post. */
  off: [0, 0.5, -0.5, 1, -1] as readonly number[],
  reach: 0.92,
  /** Where ours are too near the best aim it is moved away from them so far (m), as long as what is hit is still worth it. */
  aside: [20, 40, 60] as readonly number[],
  /** What stands within mainM of where our main attack enters, or of the ground it is to open, is worth mainMul to it: the way is shot open there first. */
  mainM: 260,
  mainMul: 1.6,
  /** In the circles of our attack's covering fire a salvo is fired for this share of the gain it must bring elsewhere. */
  coverGain: 0.5,
  binM: 80,
  /** So many of the squares in range are tried for a clear way up to them. */
  binsTried: 5,
  /** It is laid anew when nothing he has is in reach from it: only for a place with this share of what is known. */
  relayShare: 0.25,
  /** Known to go faster than this when last seen (m/s): it counts as one on the move. No second look, on the same flight, within lookedM of a place looked at. */
  goesMps: 0.4,
  lookedM: 200,
  /** So many aims are looked at closely in a second. */
  tries: 12,
  /** The houses of a town lie within this of its middle (m). */
  townM: 90,
  /** An arm that takes less than this of a tank does not count tanks in a crowd (ArmRow.minUnits). */
  armourCounts: 0.2,
  /** An order of the player's waits this long for a battery (s). */
  orderS: 300,
} as const;

export interface Battery {
  /** It has its rockets and is at the front (or on its way); else it is being loaded (or on its way there). */
  out: boolean;
  /** Where it is to stand, the number of that place, and the way it faces; null: where it is. */
  spot: V2 | null;
  spotId: number;
  facing: number;
  /** The city it is loaded at. */
  depot?: string;
  /** Places no launcher of it could get to, or from where it cannot fire. */
  bad: V2[];
  /** It stands ready and nothing in sight is a target for it. */
  idle?: boolean;
}
export interface SalvoAsk { readonly id: number; readonly arm: SalvoArm; readonly at: V2; readonly spread: number; readonly until: number; /** Why nobody has fired it yet. */ why: FireFail }
export interface SalvoShot { readonly arm: SalvoArm; readonly at: V2; readonly t: number; readonly group: number; readonly spread: number; readonly n: number; readonly byPlayer: boolean; /** At this ship. */ readonly ship?: number }
export interface SalvoBoard {
  seq: number;
  /** By group. */
  by: Record<number, Battery>;
  /** What the player has asked for and nobody has fired yet. */
  asks: SalvoAsk[];
  /** The last ones that were fired (kept againS of their arm). */
  shots: SalvoShot[];
  /** How many there have been. */
  fired: Record<SalvoArm, number>;
  /** The recon aircraft that looks for the missile's target, and where it has been sent on this flight. */
  look?: { readonly plane: number; readonly at: readonly V2[] };
}

const boardOf = (f: Faction): SalvoBoard => (f.salvo ??= { seq: 1, by: {}, asks: [], shots: [], fired: { salvo: 0, tactical: 0, missile: 0 } });
export const salvosOf = (world: World, f: number, arm: SalvoArm = 'salvo'): BattleGroup[] => groupsOf(world, f).filter((g) => g.kind === arm);
const menOf = (world: World, g: BattleGroup): Unit[] => g.members.map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u && isSalvo(u));
const middle = (us: readonly Unit[]): V2 => ({ x: us.reduce((a, u) => a + u.pos.x, 0) / us.length, z: us.reduce((a, u) => a + u.pos.z, 0) / us.length });
const toward = (p: V2, h: number, m: number): V2 => ({ x: p.x + Math.cos(h) * m, z: p.z + Math.sin(h) * m });
const range = (world: World, arm: SalvoArm): { readonly min: number; readonly max: number } => { const w = world.data.weapons.get(ARMS[arm].weapon)!; return { min: w.minRange, max: w.range }; };
/** It has a round aboard. */
const armed = (u: Unit): boolean => u.ammo + 1e-6 >= u.primary!.ammoCost;
/** Ready to fire where it stands. */
const ready = (u: Unit): boolean => u.setup === 'set' && !u.moving && !u.mounted && !u.routing && !u.fireOrder && armed(u);

/** Our own troops are kept this far from the aim (m). */
export const dangerM = (sigma: number, spread: number = ARMS.salvo.spreadM, arm: SalvoArm = 'salvo'): number => indirectRow(ARMS[arm].weapon).safeM + 2.45 * sigma + spread;

const SC_OWN: Unit[] = [];
/** Are we and our allies clear of a salvo at `p`, now and when its last rocket falls? */
export const clearFor = (world: World, f: number, p: V2, r: number, arm: SalvoArm = 'salvo'): boolean => !friendWithin(world, f, p, r) && clearAhead(world, f, p, r, ARMS[arm].aheadS);
/** Will they be, `ahead` seconds from now and half that? */
export function clearAhead(world: World, f: number, p: V2, r: number, ahead: number): boolean {
  for (const o of world.spatial.query(p.x, p.z, r + ahead * 15, SC_OWN)) {
    if (o.hp <= 0 || !o.moving || (o.owner !== f && world.isHostile(f, o.owner))) continue;
    // (its way, not only its end: a column that will have passed by then is in it meanwhile)
    for (const s of [ahead / 2, ahead]) if (dist(alongRoute(o, o.speedNow * s), p) <= r) return false;
  }
  return true;
}

// ---------------------------------------------------------------- what he has

/** Does `p` lie before our main attack, within `m` of where it enters or of the ground it is to open? */
export function beforeMain(f: Faction, p: V2, m: number): boolean {
  const op = f.forcePlan?.op?.option;
  return !!op && (dist(op.entry, p) <= m || (!!op.ground && dist(op.ground, p) <= m));
}

/** A forward dump counts for so many units: a target for a tactical missile by itself, for a ballistic one with troops beside it. */
const DUMP_UNITS = 3;
/** (the same for the railway guns: railGuns.ts) */
export interface Mark { readonly pos: V2; readonly v: number; /** How many units it counts for (ArmRow.minUnits). */ readonly n: number }
/** Is it one of a crowd for this arm (ArmRow.minUnits)? */
const counts = (u: Unit, row: Hits): boolean => u.primary !== null && !(u.def.kind === 'vehicle' && row.armourShare < SALVO.armourCounts);
type Hits = Pick<ArmRow, 'lossShare' | 'armourShare' | 'fullM' | 'noneM'>;
/** What of his is seen now, and what a salvo would take of it. */
export function marksOf(world: World, f: number, row: Hits): Mark[] {
  const out: Mark[] = [];
  for (const e of world.factions) {
    if (!e.alive || !world.isHostile(f, e.id) || spares(world, f, e.id)) continue;
    for (const u of world.unitsOf(e.id)) {
      if (u.hp <= 0 || u.fixed || u.rail?.stage === 'aboard' || !shellable(world, f, u)) continue;
      const steady = steadyWorth(u);
      const v = unitValue(u) * steady * (u.def.kind === 'vehicle' ? row.armourShare : row.lossShare) * (beforeMain(world.factions[f], u.pos, SALVO.mainM) ? SALVO.mainMul : 1);
      if (v > 0) out.push({ pos: u.pos, v, n: counts(u, row) ? steady : 0 });
    }
  }
  for (const { d, v } of dumpTargets(world, f)) out.push({ pos: d.pos, v: v * (beforeMain(world.factions[f], d.pos, SALVO.mainM) ? SALVO.mainMul : 1), n: DUMP_UNITS });
  for (const w of fieldTargets(world, f)) out.push({ pos: w.pos, v: w.v, n: w.planes > 0 ? DUMP_UNITS : 0 });
  return out;
}
const hitShare = (row: Hits, d: number): number => Math.max(0, Math.min(1, (row.noneM - d) / (row.noneM - row.fullM)));
export const gainAt = (ms: readonly Mark[], p: V2, row: Hits): number => ms.reduce((n, m) => n + m.v * hitShare(row, dist(m.pos, p)), 0);
/** Do enough of them stand together round `p` for this arm? */
const crowdedAt = (ms: readonly Mark[], p: V2, row: ArmRow): boolean => ms.reduce((n, m) => n + m.n * hitShare(row, dist(m.pos, p)), 0) >= row.minUnits;

/** The crowds that are known of and that nobody sees now, those with the most units first: where a loaded missile would find its target, were they seen. Counted as marksOf counts what is seen. */
function hiddenCrowds(world: World, f: Faction, row: ArmRow): Bin[] {
  const known = knownFoes(world, f, (f.command.defence ??= createDefenceBoard()));
  const vis = world.visibleTo[f.id];
  interface Known { readonly pos: V2; readonly n: number; readonly seen: boolean }
  const cells = new Map<number, Known[]>();
  const key = (cx: number, cz: number): number => cx * 4096 + cz;
  const cell = (x: number): number => Math.floor(x / row.noneM) + 1;
  const hidden: Known[] = [];
  for (const id of Object.keys(known).map(Number)) {
    const k = known[id];
    const u = world.unitAlive(id);
    if (!u || u.fixed || !counts(u, row) || k.flees || spares(world, f.id, u.owner)) continue;
    const m: Known = { pos: { x: k.x, z: k.z }, n: Math.hypot(k.vx, k.vz) > SALVO.goesMps ? ARTY_AIM.movingWorth : 1, seen: vis.has(id) };
    const c = key(cell(k.x), cell(k.z));
    const l = cells.get(c);
    if (l) l.push(m); else cells.set(c, [m]);
    if (!m.seen) hidden.push(m);
  }
  const out: Bin[] = [];
  for (const m of hidden) {
    let n = 0;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const o of cells.get(key(cell(m.pos.x) + i, cell(m.pos.z) + j)) ?? []) n += o.n * hitShare(row, dist(o.pos, m.pos));
    if (n >= row.minUnits) out.push({ p: { ...m.pos }, v: n });
  }
  return out.sort((a, b) => b.v - a.v || a.p.x - b.p.x || a.p.z - b.p.z);
}

/**
 * A missile lies ready and nothing it can be fired at is in sight: where recon aircraft `plane` is to look (airPlan.lookFor). A crowd that is known of and that it has not looked at
 * on this flight; else (`sure` false) one of his towns in range. Only where it can go (`open`).
 */
export function missileLook(world: World, f: Faction, plane: number, open: (at: V2) => boolean = () => true): { readonly at: V2; readonly sure: boolean } | null {
  const row = ARMS.missile;
  const g = salvosOf(world, f.id, 'missile').find((x) => f.salvo?.by[x.id]?.out && !x.task?.byPlayer);
  if (!g || !fireBoard(f).auto) return null;
  const t = f.salvo!.by[g.id];
  const from = t.spot ?? g.centre;
  if (!t.idle) {
    // (on its way: what it goes for is enough, as long as it is seen)
    const ms = marksOf(world, f.id, row).filter((m) => inRange(world, 'missile', from, m.pos));
    if (ms.some((m) => crowdedAt(ms, m.pos, row))) return null;
  }
  const done = f.salvo!.look?.plane === plane ? f.salvo!.look.at : [];
  const known = hiddenCrowds(world, f, row).filter((b) => open(b.p) && !done.some((q) => dist(q, b.p) < SALVO.lookedM));
  const best = known.find((b) => inRange(world, 'missile', from, b.p)) ?? known[0];
  if (best) return { at: best.p, sure: true };
  const towns = world.places.filter((p) => { const o = placeOwner(world, p); return o >= 0 && world.isHostile(f.id, o) && !spares(world, f.id, o) && inRange(world, 'missile', from, p.pos) && !placeSeen(world, f.id, p.pos) && open(p.pos); });
  // (one after the other, flight after flight)
  return towns.length > 0 ? { at: towns[Math.floor(world.time / 120) % towns.length].pos, sure: false } : null;
}
/** Aircraft `plane` has been sent there; `fresh`: on a new flight. */
export function lookSent(f: Faction, plane: number, at: V2, fresh: boolean): void {
  const b = boardOf(f);
  b.look = { plane, at: [...(!fresh && b.look?.plane === plane ? b.look.at : []), { ...at }] };
}

interface Bin { readonly p: V2; readonly v: number }
/** The same by squares, for the choice of a post. */
function bins(ms: readonly Mark[]): Bin[] {
  const by = new Map<string, { x: number; z: number; v: number }>();
  for (const { pos, v } of ms) {
    const k = `${Math.floor(pos.x / SALVO.binM)},${Math.floor(pos.z / SALVO.binM)}`;
    const b = by.get(k) ?? { x: 0, z: 0, v: 0 };
    by.set(k, { x: b.x + pos.x * v, z: b.z + pos.z * v, v: b.v + v });
  }
  return [...by.values()].map((b) => ({ p: { x: b.x / b.v, z: b.z / b.v }, v: b.v })).sort((a, b) => b.v - a.v || a.p.x - b.p.x || a.p.z - b.p.z);
}

/** What of it lies in range from `p`. */
const covered = (world: World, arm: SalvoArm, bs: readonly Bin[], p: V2): number => { const r = range(world, arm); return bs.reduce((n, b) => { const d = dist(b.p, p); return n + (d >= r.min && d <= r.max * SALVO.reach ? b.v : 0); }, 0); };

/** Could launcher `u` fire on `p` from `q`: in range, and the way up to it not barred by the houses or the hill beside it? */
const laysOn = (world: World, arm: SalvoArm, u: Unit, q: V2, p: V2): boolean => inRange(world, arm, q, p) && hasIndirectSolution(world, { ...u, pos: q, y: world.terrain.heightAt(q.x, q.z) }, u.primary!, p);
/** And on one of these (those worth most)? */
const laysOnAny = (world: World, arm: SalvoArm, u: Unit, q: V2, bs: readonly Bin[]): boolean => {
  let n = 0;
  for (const b of bs) {
    if (!inRange(world, arm, q, b.p)) continue;
    if (laysOn(world, arm, u, q, b.p)) return true;
    if (++n >= SALVO.binsTried) return false;
  }
  return false;
};
/** Where it fires from: where it stands, once it stands ready near its post; else its post. */
const firesFrom = (t: Battery, u: Unit): V2 => (t.spot && ready(u) && dist(u.pos, t.spot) <= SALVO.gapM * 3 ? u.pos : t.spot ?? u.pos);

/** The best ground of our own for launcher `u` to fire on `bs` from; null: there is none. */
/** Where the other batteries stand or go to: each has a post of its own, or one missile gets them all. */
const othersAt = (b: SalvoBoard, group: number): V2[] => Object.entries(b.by).flatMap(([k, x]) => (Number(k) !== group && x.out && x.spot ? [x.spot] : []));

function layPost(world: World, f: Faction, arm: SalvoArm, u: Unit, from: V2, bs: readonly Bin[], bad: readonly V2[]): V2 | null {
  const r = range(world, arm);
  const row = ARMS[arm];
  const home = world.hqPos(f.id);
  const all = bs.reduce((n, b) => n + b.v, 0);
  const tries: { p: V2; s: number }[] = [];
  for (const b of bs.slice(0, 5)) for (const k of row.back) for (const da of SALVO.off) {
    const p = toward(b.p, headingTo(b.p, home) + da, r.max * k);
    const v = covered(world, arm, bs, p);
    if (v > 0) tries.push({ p, s: v / all - dist(p, from) / 4000 });
  }
  tries.sort((a, b) => b.s - a.s || a.p.x - b.p.x || a.p.z - b.p.z);
  for (const t of tries) {
    const q = standsAt(world, f, t.p, null, row.enemyM);
    if (!q || bad.some((x) => dist(x, q) < 100)) continue;
    if (laysOnAny(world, arm, u, q, bs)) return q;
  }
  return null;
}

// ---------------------------------------------------------------- where it is loaded

/** Two spots in it that could not be got to (its own side of the town, then the middle): not this one. */
const shut = (world: World, p: Place, bad: readonly V2[]): boolean => bad.filter((x) => dist(x, p.pos) < drawRadius(world, p)).length > 1;

/** The city a battery at `at` is loaded at: the nearest, one that has rockets lying before one that has not, and one that can have none for now last. */
function depotFor(world: World, f: Faction, arm: SalvoArm, at: V2, bad: readonly V2[]): Place | null {
  let best: Place | null = null;
  let bs = Infinity;
  for (const p of world.places) {
    if (!keepsHeavy(world, f.id, p, arm) || shut(world, p, bad)) continue;
    const s = dist(at, p.pos) - (heavyAt(p, arm) >= 1 ? 400 : 0) + (serves(f, p, arm) ? 0 : 1e5);
    if (s < bs) { bs = s; best = p; }
  }
  return best;
}

/** Can a load be had at `p`: one lies there or is being made, or can be made? */
const serves = (f: Faction, p: Place, arm: SalvoArm): boolean => heavyDue(f, p, arm) > 0 || (p.stock >= HEAVY[arm].sp && paysHeavy(f, arm));

/**
 * The loads that are to lie ready, and where (heavyAmmo.heavySecond): first what a battery that is being loaded still lacks, at ITS city (what
 * lies elsewhere is no use to it); then one for each launcher, those on order included, wherever they lie.
 */
export const salvoLoads = (world: World, f: Faction): HeavyWant[] => ARM_KINDS.flatMap((arm) => loadsOf(world, f, arm));
function loadsOf(world: World, f: Faction, kind: SalvoArm): HeavyWant[] {
  const gs = salvosOf(world, f.id, kind);
  const n = gs.reduce((a, g) => a + menOf(world, g).length, 0) + f.orders.reduce((a, o) => a + (o.unitId === ARMS[kind].type ? 1 : 0), 0);
  if (n === 0) return [];
  const out: HeavyWant[] = [];
  let at: Place | null = null;
  for (const g of gs) {
    const p = placeById(world, f.salvo?.by[g.id]?.depot ?? '');
    if (p && keepsHeavy(world, f.id, p, kind) && (!at || heavyAt(p, kind) < heavyAt(at, kind))) at = p;
    if (!p || f.salvo?.by[g.id]?.out) continue;
    const lacks = menOf(world, g).reduce((a, u) => a + (u.manual ? 0 : 1 - u.ammo), 0);
    const same = out.findIndex((w) => w.at === p);
    if (same >= 0) out[same] = { kind, at: p, n: out[same].n + lacks }; else if (lacks > 0) out.push({ kind, at: p, n: lacks });
  }
  at ??= depotFor(world, f, kind, world.hqPos(f.id), []);
  if (at && heavyTotal(world, f, kind) + 1e-6 < n) out.push({ kind, at, n: heavyDue(f, at, kind) + 1 });
  return out;
}

/** How many the player wants of an arm (undefined: automatic). */
export const batteriesSaid = (f: Faction, arm: SalvoArm): number | undefined => (arm === 'salvo' ? f.salvoGroups : arm === 'tactical' ? f.tacticalGroups : f.missileGroups);

/** How many batteries the production builds: the player's number, else by the size of the foot (groupProduction.targetArmy). */
export function salvosBuilt(world: World, f: Faction, arm: SalvoArm = 'salvo'): number {
  const row = ARMS[arm];
  const has = salvosOf(world, f.id, arm).length;
  const said = batteriesSaid(f, arm);
  const foot = groupsOf(world, f.id).filter((g) => g.kind === 'infantry').length;
  if (said !== undefined) return Math.min(said, Math.max(row.start, has + 1));
  if (foot < row.footFrom) return 0;
  // (one more only when those he has find work)
  const coast = arm === 'tactical' && world.ships.length > 0 && portsOf(world, f.id).length > 0 ? Math.min(SEA.coast, Math.ceil(knownShips(world, f.id).filter((k) => isWarship(k.u)).length / 2)) : 0;
  return coast + Math.min(row.most, 1 + Math.floor((foot - row.footFrom) / row.footPerBattery), Math.max(row.start, (f.salvo?.fired[arm] ?? 0) >= row.moreFrom * has ? has + 1 : has));
}

// ---------------------------------------------------------------- the side's second

/** Once a look (command6.lookCommand), before the force plan reads where they stand. */
export function thinkSalvo(world: World, f: Faction): void {
  const all = groupsOf(world, f.id).filter(isBattery);
  if (all.length === 0 && !f.salvo) return;
  const b = boardOf(f);
  for (const k of Object.keys(b.by)) if (!all.some((g) => g.id === Number(k))) delete b.by[Number(k)];
  b.shots = b.shots.filter((s) => world.time - s.t < ARMS[s.arm].againS);
  for (const a of b.asks) if (world.time >= a.until) world.note(f.id, 'log.barrageDropped', { fail: a.why, x: Math.round(a.at.x), z: Math.round(a.at.z) }, 'warn');
  b.asks = b.asks.filter((a) => world.time < a.until);
  for (const arm of ARM_KINDS) { const gs = all.filter((g) => g.kind === arm); if (gs.length > 0) thinkArm(world, f, b, gs, arm); }
}

function thinkArm(world: World, f: Faction, b: SalvoBoard, gs: readonly BattleGroup[], arm: SalvoArm): void {
  const row = ARMS[arm];
  const ms = marksOf(world, f.id, row);
  // (an arm that is for crowds goes where one is, seen or not: it stands ready when the aircraft finds it)
  const crowds = ms.filter((m) => crowdedAt(ms, m.pos, row));
  const bs = crowds.length > 0 ? bins(crowds) : hiddenCrowds(world, f, row);
  // (one battery is kept for each of the player's salvos; the others go on)
  const held = new Set<number>();
  const open: SalvoAsk[] = [];
  for (const a of b.asks.filter((x) => x.arm === arm)) {
    const by = answer(world, f, b, gs.filter((g) => !held.has(g.id)), a);
    if (by !== null) held.add(by); else if (b.asks.includes(a)) open.push(a);
  }
  const auto = fireBoard(f).auto;
  // (the missile waits for nobody and is kept for nobody: it takes the densest crowd by itself)
  const cover = arm === 'missile' ? [] : openCircles(f);
  const inCover = cover.length > 0 ? ms.filter((m) => cover.some((c) => dist(m.pos, c.at) <= c.r + row.fullM)) : [];
  // (not one that is kept for the player)
  const free = (g: BattleGroup): boolean => { const u = menOf(world, g)[0]; return !held.has(g.id) && !(u && open.some((a) => laysOn(world, arm, u, u.pos, a.at) || laysOn(world, arm, u, b.by[g.id]?.spot ?? u.pos, a.at))); };
  const sea = arm === 'tactical' && auto && world.ships.length > 0 ? seaMark(world, f, b, gs.filter(free)) : null;
  if (sea) volley(world, f, b, sea);
  for (const g of gs) {
    const us = menOf(world, g);
    if (us.length === 0) continue;
    const t = (b.by[g.id] ??= { out: false, spot: null, spotId: 0, facing: 0, bad: [] });
    if (us.some((u) => u.fireOrder && u.behavior !== 'evacuate')) continue; // (it fires: nothing moves)
    // (those the player leads himself are not waited for)
    const ours = us.filter((u) => !u.manual);
    if (ours.length === 0) continue;
    const have = ours.reduce((n, u) => n + u.ammo, 0) / ours.length;
    const wasOut = t.out;
    // (one launcher alone does not go while another is being built for it)
    const whole = us.length >= coreFull(arm) || !f.orders.some((o) => o.unitId === row.type);
    if (t.out ? ours.filter(armed).length < ours.length * SALVO.readyShare : have + 1e-6 >= row.loadedShare && whole) t.out = !t.out;
    if (wasOut !== t.out) t.bad = [];
    if (wasOut && !t.out) t.depot = undefined; // (the nearest from here)
    const at = middle(us);
    // (kept for the player's salvo: it is the one for it, or nobody is yet and it can reach it)
    const post = firesFrom(t, ours[0]);
    const asked = held.has(g.id) || open.some((a) => laysOn(world, arm, ours[0], at, a.at) || laysOn(world, arm, ours[0], post, a.at));
    t.idle = undefined;
    const guard = sea !== null && sea.guards.includes(g);
    if (t.out && auto && !asked && !(guard && sea.now.includes(g))) { // (one that is laid on a ship waits for the others)
      // (THE COVERING FIRE OF OUR ATTACK, prepPlan.ts, before any other crowd; there half of what a salvo costs is enough, for the attack takes the rest)
      if ((inCover.length > 0 && fireBest(world, f, arm, b, g, us, inCover, SALVO.coverGain)) || fireBest(world, f, arm, b, g, us, ms)) continue;
      if (ours.some(ready)) t.idle = true;
    }
    // (nobody can get there: another place)
    if (t.spot && us.every((u) => goalLost(u, seatAt(world, t, us, u), 5))) { t.bad = [...t.bad.slice(-5), t.spot]; t.spot = null; }
    if (!t.out) { goLoad(world, f, g.id, arm, b, t, at); continue; }
    if (held.has(g.id) || open.some((a) => t.spot && laysOn(world, arm, ours[0], post, a.at))) continue; // (on its way for the player)
    const safe = t.spot !== null && enemyDistance(world, f.id, t.spot) >= row.enemyM * 0.6;
    const u = ours[0];
    const own = middle(ours);
    /** It is on its way to a post or sets up there: it turns to another only when it stands there ready and finds nothing (what is in sight changes from second to second, and each turn costs it half a minute), or can no longer stand there. */
    const depot = placeById(world, t.depot ?? '');
    const bound = safe && ours.filter(ready).length < ours.length * SALVO.readyShare && !(depot && dist(t.spot!, depot.pos) < drawRadius(world, depot));
    const loaded = armed(u);
    /** It has a place to fire at these from, or goes to one. */
    const posted = (to: readonly Bin[], stay: boolean, hits: (q: V2) => boolean): boolean => {
      const all = to.reduce((n, x) => n + x.v, 0);
      if (all <= 0) return safe;
      // (from where it is, when there is something worth a salvo: it does not drive on past it to a post farther away)
      if (loaded && (!t.spot || dist(own, t.spot) > SALVO.gapM * 3)) {
        const here = standsAt(world, f, own, null, row.enemyM);
        if (here && dist(here, own) <= SALVO.gapM * 2 && ![...t.bad, ...othersAt(b, g.id)].some((x) => dist(x, here) < 100) && hits(here)) { go(b, t, here, headingTo(here, to[0].p)); return true; }
      }
      if (stay || (safe && laysOnAny(world, arm, u, post, to))) return true;
      if (safe && ready(u) && covered(world, arm, to, t.spot!) > 0) t.bad = [...t.bad.slice(-5), t.spot!]; // (in range, and the way up is barred)
      const p = layPost(world, f, arm, u, at, to, [...t.bad, ...othersAt(b, g.id)]);
      if (!p || (safe && covered(world, arm, to, p) < all * SALVO.relayShare)) return false;
      go(b, t, p, headingTo(p, to[0].p));
      return true;
    };
    if (guard && posted([sea.bin], false, (q) => laysOn(world, arm, u, q, sea.bin.p))) continue;
    if (!posted(bs, bound, (q) => bestAim(world, f, arm, b, ours, q, ms, (p) => laysOn(world, arm, u, q, p)) !== null) && !safe) goLoad(world, f, g.id, arm, b, t, at); // (nowhere to fire from: it waits in the city)
  }
}

// ---------------------------------------------------------------- at ships (docs/SALVO_DESIGN.md 9)

/** A ship to be fired at (`bin`: where the rounds are laid), and the trucks kept for it: as many as take the most of it for what they cost, for what its escort stops comes off every volley once. `now`: those who can fire at it from where they stand. */
interface SeaMark { readonly u: Unit; readonly bin: Bin; readonly guards: readonly BattleGroup[]; readonly now: readonly BattleGroup[] }
const SEA = {
  /** The most trucks in one volley, and the share of those that are loaded that may be kept for it (one, if there is but one or two). */
  most: 6, share: 0.5,
  /** Trucks this far out of range are still sent for it (m). */
  comeM: 700,
  /** One truck more for every two of his warships that are known of, up to so many. */
  coast: 4,
  /** The HQ fires when what it takes is worth so much of what the missiles cost: a ship that fights us costs us more than its price. */
  gain: 0.4,
  /** The player's aim is a ship when it lies on the water this near to one (m). */
  snapM: 30,
} as const;
/** The ship most worth a volley (none within againS of the last at sea or near it: one volley at a time), clear of our own where it is and where the rounds are laid. */
function seaMark(world: World, f: Faction, b: SalvoBoard, gs: readonly BattleGroup[]): SeaMark | null {
  const loaded = gs.filter((g) => { const us = menOf(world, g); return b.by[g.id]?.out && us.length > 0 && !g.task?.byPlayer && us.every((u) => !u.manual && !u.fireOrder); });
  if (loaded.length === 0 || b.shots.some((s) => s.ship !== undefined)) return null;
  const hit = hitOf(world);
  const per = Math.max(1, Math.floor(1 / world.data.weapons.get(ARMS.tactical.weapon)!.ammoCost + 1e-6));
  const r = range(world, 'tactical');
  const danger = dangerM(placeSigma(r.max * SALVO.reach, true, false, 0, ARMS.tactical.weapon), 0, 'tactical');
  const clear = (p: V2): boolean => !ownHullNear(world, f.id, p) && clearFor(world, f.id, p, danger, 'tactical');
  let best: SeaMark | null = null;
  let bs = 0;
  for (const u of menaces(world, f.id)) {
    const at = aheadOf(u);
    const near = loaded.filter((g) => dist(g.centre, at) <= r.max * SALVO.reach + SEA.comeM);
    if (near.length === 0 || b.shots.some((s) => dist(s.at, u.pos) < ARMS.tactical.sameM) || !clear(u.pos) || !clear(at)) continue;
    const lost = stops(world, f.id, u);
    let n = 0;
    let bv = 0;
    for (let k = 1; k <= Math.min(near.length, Math.max(1, Math.floor(loaded.length * SEA.share)), SEA.most); k++) {
      const v = unitValue(u) * Math.min(1, (Math.max(0, k * per - lost) * hit) / u.hp);
      if (v < k * loadPrice('tactical') * SEA.gain) continue;
      if (n === 0 || v / k > bv / n) { n = k; bv = v; }
    }
    if (n === 0 || bv / n <= bs) continue;
    // (those who can fire at it now, then the nearest)
    const now = near.filter((g) => shooters(world, menOf(world, g), at).length > 0);
    const order = [...near].sort((x, y) => Number(now.includes(y)) - Number(now.includes(x)) || dist(x.centre, at) - dist(y.centre, at) || x.id - y.id);
    bs = bv / n;
    best = { u, bin: { p: at, v: bv }, guards: order.slice(0, n), now };
  }
  return best;
}
/** All of them together, or none: one after the other is shot down one after the other. */
function volley(world: World, f: Faction, b: SalvoBoard, m: SeaMark): void {
  if (!world.visibleTo[f.id].has(m.u.id) || !m.guards.every((g) => m.now.includes(g))) return;
  for (const g of m.guards) fire(world, 'tactical', b, g, shooters(world, menOf(world, g), m.bin.p), m.u.pos, 0, false, f.id, m.u);
}

const inRange = (world: World, arm: SalvoArm, from: V2, p: V2): boolean => { const r = range(world, arm); const d = dist(from, p); return d >= r.min && d <= r.max * SALVO.reach; };

function go(b: SalvoBoard, t: Battery, p: V2, facing: number): void {
  if (t.spot && dist(t.spot, p) < SALVO.seatM) return;
  t.spot = p;
  t.spotId = b.seq++;
  t.facing = facing;
}

function goLoad(world: World, f: Faction, group: number, arm: SalvoArm, b: SalvoBoard, t: Battery, at: V2): void {
  const cur = placeById(world, t.depot ?? '');
  const may = cur && keepsHeavy(world, f.id, cur, arm) && !shut(world, cur, t.bad);
  const p = may && serves(f, cur, arm) ? cur : depotFor(world, f, arm, at, t.bad) ?? (may ? cur : null);
  t.depot = p?.id;
  if (!p) { if (!t.out) t.bad = []; return; } // (try them all again: a road may have opened)
  if (t.spot && dist(t.spot, p.pos) < drawRadius(world, p) * 0.7) return;
  // (each at a side of the town of its own: a park of launchers on one square is what the other side's missiles look for)
  const a = group * 2.4;
  const r = drawRadius(world, p) * 0.5;
  const nav = world.nav(true, TOW.slopeDeg, true);
  const side = t.bad.some((x) => dist(x, p.pos) < drawRadius(world, p)) ? null : nav.nearestPassable({ x: p.pos.x + Math.cos(a) * r, z: p.pos.z + Math.sin(a) * r }, r * 0.4);
  const q = side ?? nav.nearestPassable(p.pos, r * 1.2);
  if (q) go(b, t, q, headingTo(world.hqPos(f.id), q)); else t.bad.push(p.pos, p.pos);
}

/** Those of a battery who would fire at `p` now: enough of them, or none. */
function shooters(world: World, us: readonly Unit[], p: V2): Unit[] {
  const r = us.filter((u) => ready(u) && reaches(world, u, p));
  return r.length > 0 && r.length >= us.length * SALVO.readyShare ? r : [];
}

function fire(world: World, arm: SalvoArm, b: SalvoBoard, g: BattleGroup | null, us: readonly Unit[], p: V2, spread: number, byPlayer: boolean, owner: number, at?: Unit): void {
  // (the player's, laid on the water beside a ship, is for the ship)
  const near = !at && byPlayer && arm === 'tactical' && world.map.sea && world.terrain.heightAt(p.x, p.z) < world.map.sea.level ? seenHull(world, owner, p) : null;
  const ship = at ?? (near && hullDist(near, p) < SEA.snapM ? near : undefined);
  const seen = placeSeen(world, owner, p);
  us.forEach((u, i) => { u.fireOrder = { missionId: -1, at: { ...p }, sigma: placeSigma(dist(u.pos, p), seen || !byPlayer, false, 0, ARMS[arm].weapon), notBefore: world.time + i * SALVO.apartS, burst: ship ? 0 : spread, ship: ship?.id, anyway: byPlayer && !at }; });
  b.shots.push({ arm, at: { ...p }, t: world.time, group: g?.id ?? -1, spread, n: us.length, byPlayer, ship: ship?.id });
  if (!b.shots.some((s) => s.group === (g?.id ?? -1) && s.t < world.time && world.time - s.t < ARMS[arm].againS)) b.fired[arm]++; // (launchers ordered one by one: one salvo)
  const t = g ? b.by[g.id] : undefined;
  if (t) { t.out = false; t.bad = []; t.depot = undefined; } // (to be loaded again, whatever is left)
}

const GOING: ReadonlySet<GroupTask['kind']> = new Set(['attack', 'exploit', 'breakout', 'take']);
/** Is it a town an attack of ours is on its way into? What falls on it breaks the houses we are about to hold. (In the open the attack is helped by it: clearFor keeps ours out of it.) */
const taking = (world: World, f: number, p: V2): boolean => world.places.some((x) => dist(x.pos, p) <= SALVO.townM) && groupsOf(world, f).some((g) => g.task && GOING.has(g.task.kind) && g.task.go !== false && inArea(p, g.task.area));

/** The HQ's: the crowd that is worth most of those in range, if it is worth a salvo. */
function fireBest(world: World, f: Faction, arm: SalvoArm, b: SalvoBoard, g: BattleGroup, all: readonly Unit[], ms: readonly Mark[], share = 1): boolean {
  const us = all.filter((u) => !u.manual);
  const able = us.filter(ready);
  if (able.length === 0 || able.length < us.length * SALVO.readyShare) return false;
  const p = bestAim(world, f, arm, b, able, middle(able), ms, (q) => shooters(world, us, q).length > 0, share);
  if (!p) return false;
  fire(world, arm, b, g, shooters(world, us, p), p, ARMS[arm].spreadM, false, f.id);
  return true;
}
/** Where launchers `us` would fire from `from` now; `can`: is there a way up to it? */
function bestAim(world: World, f: Faction, arm: SalvoArm, b: SalvoBoard, us: readonly Unit[], from: V2, ms: readonly Mark[], can: (p: V2) => boolean, share = 1): V2 | null {
  const row = ARMS[arm];
  const price = us.reduce((n, u) => n + u.ammo, 0) * loadPrice(arm) * row.minGain * share;
  const near = ms.filter((m) => inRange(world, arm, from, m.pos));
  const tries: { p: V2; v: number }[] = [];
  for (const m of near) {
    const by = near.filter((o) => dist(o.pos, m.pos) <= row.noneM);
    const v = by.reduce((n, o) => n + o.v, 0);
    if (v < price) continue; // (all of it, were it on one spot)
    // (the middle of them, and each: one of these may be clear of ours where the middle is not)
    for (const p of [{ x: by.reduce((n, o) => n + o.pos.x * o.v, 0) / v, z: by.reduce((n, o) => n + o.pos.z * o.v, 0) / v }, { ...m.pos }]) {
      const gain = gainAt(near, p, row);
      if (gain >= price && crowdedAt(near, p, row)) tries.push({ p, v: gain });
    }
  }
  tries.sort((x, y) => y.v - x.v || x.p.x - y.p.x || x.p.z - y.p.z);
  const done: V2[] = [];
  for (const t of tries) {
    if (done.length >= SALVO.tries) break;
    if (done.some((q) => dist(q, t.p) < 15)) continue;
    done.push(t.p);
    if (b.shots.some((s) => dist(s.at, t.p) < ARMS[s.arm].sameM) || taking(world, f.id, t.p) || bridgeOnOwnRoute(world, f, t.p)) continue;
    const danger = dangerM(placeSigma(dist(from, t.p), true, false, 0, row.weapon), row.spreadM, arm);
    const p = clearFor(world, f.id, t.p, danger, arm) ? t.p : aside(world, f.id, t.p, danger, arm, near, price);
    if (p && can(p)) return p;
  }
  return null;
}

/** `p` moved away from the nearest of ours until they are clear of it, if what is hit there is worth `price` still. */
function aside(world: World, f: number, p: V2, danger: number, arm: SalvoArm, near: readonly Mark[], price: number): V2 | null {
  let own: Unit | null = null;
  for (const o of world.spatial.query(p.x, p.z, danger + 60, SC_OWN)) if (o.hp > 0 && (o.owner === f || !world.isHostile(f, o.owner)) && (!own || dist(o.pos, p) < dist(own.pos, p))) own = o;
  if (!own || dist(own.pos, p) < 1) return null;
  const h = headingTo(own.pos, p);
  for (const m of SALVO.aside) {
    const q = toward(p, h, m);
    if (gainAt(near, q, ARMS[arm]) < price || !crowdedAt(near, q, ARMS[arm])) return null;
    if (world.terrain.inBounds(q.x, q.z) && !taking(world, f, q) && clearFor(world, f, q, danger, arm)) return q;
  }
  return null;
}

// ---------------------------------------------------------------- the player's

/** What he drew, as a circle. */
export const circleOf = (s: FireShape, arm: SalvoArm): { at: V2; spread: number } => ({ at: centreOf(s), spread: Math.max(ARMS[arm].spreadM, Math.min(ARMS[arm].maxSpreadM, Math.max(s.halfW, dist(s.a, s.b) / 2 + s.halfW / 2))) });

export interface SalvoForecast extends BarrageForecast { /** The circle that is beaten, and how far our own are to be from its middle (m). */ readonly spread: number; readonly dangerM: number }
/** What a salvo of the player's at this shape would be, and why it would be refused (reads only). */
export function salvoForecast(world: World, f: Faction, s: FireShape, arm: SalvoArm = 'salvo'): SalvoForecast {
  const { at, spread } = circleOf(s, arm);
  const gs = salvosOf(world, f.id, arm).map((g) => menOf(world, g));
  const us = gs.flat();
  const can = (u: Unit): boolean => ready(u) && reaches(world, u, at);
  const now = us.filter(can);
  const r = range(world, arm);
  const seen = placeSeen(world, f.id, at);
  const sigma = placeSigma(now.length > 0 ? dist(middle(now), at) : r.max * 0.8, seen, false, 0, ARMS[arm].weapon);
  const danger = dangerM(sigma, spread, arm);
  const shots = (u: Unit): number => Math.floor(u.ammo / u.primary!.ammoCost + 1e-6);
  const reach = now.length > 0 || (us.length > 0 && layPost(world, f, arm, us[0], middle(us), [{ p: at, v: 1 }], []) !== null);
  // (an empty battery is loaded and comes: the order waits for it)
  const refused: FireFail | null = us.length === 0 ? 'NO_GUNS' : !clearFor(world, f.id, at, danger, arm) ? 'TOO_CLOSE' : reach ? null : 'OUT_OF_RANGE';
  // (one battery fires it: the one with the most aboard)
  const aboard = (l: readonly Unit[]): number => l.reduce((n, u) => n + u.ammo, 0);
  const from = (now.length > 0 ? gs.map((l) => l.filter(can)) : gs).reduce<readonly Unit[]>((a, l) => (aboard(l) > aboard(a) ? l : a), []);
  return { refused, reach, guns: us.length, inRange: now.length, rounds: from.reduce((n, u) => n + shots(u), 0), sp: aboard(from) * HEAVY[arm].sp, sigma, seen, spread, dangerM: danger };
}

export function orderSalvo(world: World, f: Faction, s: FireShape, arm: SalvoArm = 'salvo'): { ok: true; id: number } | { ok: false; reason: FireFail } {
  const { at, spread } = circleOf(s, arm);
  if (!Number.isFinite(at.x) || !Number.isFinite(at.z) || !Number.isFinite(spread)) return { ok: false, reason: 'BAD_VALUE' };
  if (!world.terrain.inBounds(at.x, at.z)) return { ok: false, reason: 'OUT_OF_BOUNDS' };
  const { refused } = salvoForecast(world, f, s, arm);
  if (refused) return { ok: false, reason: refused };
  const b = boardOf(f);
  const a: SalvoAsk = { id: b.seq++, arm, at, spread, until: world.time + SALVO.orderS, why: 'NO_AMMO' };
  b.asks.push(a);
  return { ok: true, id: a.id };
}

export function cancelSalvo(f: Faction, id: number): boolean {
  const b = f.salvo;
  if (!b?.asks.some((a) => a.id === id)) return false;
  b.asks = b.asks.filter((a) => a.id !== id);
  return true;
}

/** The battery that can fire it now does; else the nearest one that is loaded goes where it can. Returns the one that is kept for it (null: it has fired, or there is none). */
function answer(world: World, f: Faction, b: SalvoBoard, gs: readonly BattleGroup[], a: SalvoAsk): number | null {
  const aboard = (us: readonly Unit[]): number => us.reduce((n, u) => n + u.ammo, 0);
  let best: { g: BattleGroup; us: Unit[] } | null = null;
  for (const g of gs) {
    const go = shooters(world, menOf(world, g), a.at);
    if (go.length === 0 || (!b.by[g.id]?.out && aboard(go) + 1e-6 < go.length * ARMS[a.arm].loadedShare)) continue; // (what is left in one that is being loaded is no salvo)
    if (!best || aboard(go) > aboard(best.us)) best = { g, us: go };
  }
  a.why = 'NO_AMMO';
  if (best) {
    const from = middle(best.us);
    if (!clearFor(world, f.id, a.at, dangerM(placeSigma(dist(from, a.at), placeSeen(world, f.id, a.at), false, 0, ARMS[a.arm].weapon), a.spread, a.arm), a.arm)) { a.why = 'TOO_CLOSE'; return best.g.id; } // (it waits until ours are clear)
    fire(world, a.arm, b, best.g, best.us, a.at, a.spread, true, f.id);
    b.asks = b.asks.filter((x) => x !== a);
    return null;
  }
  const loaded = gs.filter((g) => b.by[g.id]?.out && menOf(world, g).length > 0 && !g.task?.byPlayer);
  const coming = loaded.find((g) => { const u = menOf(world, g)[0]; return b.by[g.id].spot && laysOn(world, a.arm, u, firesFrom(b.by[g.id], u), a.at); });
  if (coming) return coming.id;
  const g = [...loaded].sort((x, y) => dist(x.centre, a.at) - dist(y.centre, a.at) || x.id - y.id)[0];
  if (!g) return null;
  const t = b.by[g.id];
  const lay = (bad: readonly V2[]): V2 | null => layPost(world, f, a.arm, menOf(world, g)[0], g.centre, [{ p: a.at, v: 1 }], bad);
  const p = lay([...t.bad, ...othersAt(b, g.id)]) ?? lay(t.bad);
  if (!p) { a.why = 'OUT_OF_RANGE'; return null; }
  go(b, t, p, headingTo(p, a.at));
  return g.id;
}

/** The player's order to launcher `u` to attack what stands at `at` (ship `t`): its salvo there, when it stands ready and ours are clear. Null: fired; NO_GUNS: not ready yet, or a ship that is out of sight or reach for now. */
export function salvoAt(world: World, u: Unit, at: V2, t?: Unit): FireFail | null {
  const arm = armOf(u);
  const ship = arm === 'tactical' && t?.ship ? t : undefined;
  if (!ready(u) || (ship && (dived(world, ship) || !world.visibleTo[u.owner].has(ship.id)))) return 'NO_GUNS';
  const p = ship ? aheadOf(ship) : at;
  if (!reaches(world, u, p)) return ship ? 'NO_GUNS' : 'OUT_OF_RANGE'; // (she sails: she may come into reach)
  if (!clearFor(world, u.owner, p, dangerM(placeSigma(dist(u.pos, p), placeSeen(world, u.owner, p), false, 0, ARMS[arm].weapon), ARMS[arm].spreadM, arm), arm)) return 'TOO_CLOSE';
  fire(world, arm, boardOf(world.factions[u.owner]), groupOf(world, u) ?? null, [u], ship ? ship.pos : p, ARMS[arm].spreadM, true, u.owner, ship);
  return null;
}

// ---------------------------------------------------------------- the launcher

function seatAt(world: World, t: Battery, us: readonly Unit[], u: Unit): V2 {
  const off = (us.indexOf(u) - (us.length - 1) / 2) * SALVO.gapM;
  return world.navFor(u).nearestPassable(toward(t.spot!, t.facing + Math.PI / 2, off), SALVO.gapM) ?? t.spot!;
}

/** Where launcher `u` is to stand: beside the others at the place of its battery, or in the area the player gave it (an empty one is loaded first, unless he withdraws it). Null: where it is. */
export function seatOf(world: World, u: Unit): V2 | null {
  const g = groupOf(world, u);
  const t = g && isBattery(g) ? world.factions[u.owner].salvo?.by[g.id] : undefined;
  if (!g || !t || u.fireOrder) return null;
  const his = g.task?.byPlayer && (t.out || g.task.kind !== 'reserve') ? g.task : null;
  const at: Battery | null = his ? { ...t, spot: { x: (his.area.a.x + his.area.b.x) / 2, z: (his.area.a.z + his.area.b.z) / 2 } } : t.spot ? t : null;
  if (!at) return null;
  const p = seatAt(world, at, menOf(world, g), u);
  return dist(u.pos, p) <= SALVO.seatM || goalLost(u, p, 5) ? null : p;
}

/** Being loaded: rockets lie where it stands (for its status line). */
export const loading = (world: World, u: Unit): boolean => {
  const p = u.ammo < 1 ? placeById(world, world.factions[u.owner].salvo?.by[groupOf(world, u)?.id ?? -1]?.depot ?? '') : undefined;
  return !!p && !placeContested(world, p) && (HEAVY[armOf(u)].cap[p.kind] ?? 0) > 0 && dist(p.pos, u.pos) <= drawRadius(world, p);
};
