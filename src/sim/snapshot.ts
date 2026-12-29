import { placeOwner } from './settlements';
import { HEAVY_KINDS, heavyAt, type HeavyKind } from './heavyAmmo';
import { razeBuilding, razedOf } from './buildings';
import { knowsPlane, planeFor, type Bomb, type Plane, type Wing } from './air';
import { seesFx, seesRound } from './missileSight';
import type { PactState } from './pactRules';
import type { Level } from './orderPriority';
import type { SupplyView } from './supplyView';
import type { SupplyNode } from './supply';
import type { Match } from './sim';
import type { MatchStats } from './stats';
import type {
  Behavior, EconBuilding, Faction, Fort, FxEvent, LogEntry, ManualTask, MatchResult, MoraleState, Objective, Projectile, SetupState, Unit,
} from './types';
import { COMBAT_STATES, COVER_KINDS } from './squadTable';
import type { V2 } from './vec';
import { applyTransport, mirrorRide, packTransport, type TransportSnap } from './transportsnap';
import { refit } from './upgradestats';
import { packRounds, unpackRounds } from './rounds';
import { applyBridges, packBridges, type BridgeSnap } from './bridgeDamage';

/**
 * Worker → main-thread state transfer. The worker owns the authoritative simulation; the main
 * thread keeps a read-only mirror World that the renderer and HUD read exactly as before.
 * Units are packed into one Float64Array (transferable); small collections are cloned.
 */

const SETUP: SetupState[] = ['packed', 'setting', 'set', 'packing'];
const MORALE: MoraleState[] = ['normal', 'suppressed', 'pinned'];
const BEHAVIOR: Behavior[] = ['rally', 'advance', 'hold', 'retreat', 'recover', 'routing', 'evacuate', 'garrison'];
const TRUCK: Unit['truckState'][] = ['load', 'out', 'unload', 'return'];

const SETUP_IDX: Readonly<Record<SetupState, number>> = { packed: 0, setting: 1, set: 2, packing: 3 };
const MORALE_IDX: Readonly<Record<MoraleState, number>> = { normal: 0, suppressed: 1, pinned: 2 };
const BEHAVIOR_IDX: Readonly<Record<Behavior, number>> = {
  rally: 0, advance: 1, hold: 2, retreat: 3, recover: 4, routing: 5, evacuate: 6, garrison: 7,
};
const TRUCK_IDX: Readonly<Record<Unit['truckState'], number>> = { load: 0, out: 1, unload: 2, return: 3 };

/**
 * Field order of the packed unit record.
 * `flags` bit-packs boolean flags (bits 0..7) plus small enums:
 * - bits 8..9: setup (0..3)
 * - bits 10..11: moraleState (0..2)
 * - bits 12..14: behavior (0..7)
 * - bits 15..16: truckState (0..3)
 * - bit 17: riding a tank
 * - bits 18..20: combat state, 21..23: cover kind (5.2 squadTable.ts)
 */
const F = {
  id: 0, owner: 1, def: 2, x: 3, z: 4, px: 5, pz: 6, y: 7, heading: 8, turret: 9, hp: 10, morale: 11, supp: 12,
  ammo: 13, supplyRatio: 14, flags: 15, target: 16, cargo: 17,
  fort: 18, cover: 19, vseed: 20, lastDamaged: 21, lastFired: 22, status: 23, speed: 24, lastSupplied: 25,
  setupTimer: 26, fixedFacing: 27, upg: 28, face: 29, frontage: 30, frontDir: 31, rounds: 32,
} as const;
const STRIDE = 33;

export interface Snapshot {
  readonly tick: number;
  readonly units: Float64Array;
  readonly statusTable: string[];
  readonly manual: [number, ManualTask | null, number][];
  /** Command priority (orderPriority.ts): the level of the player's direct orders, where it is not normal. */
  readonly orders?: [number, Level][];
  /** Null on most snapshots (sent every FACTION_EVERY-th snapshot). */
  readonly factions: Faction[] | null;
  /** 6.0 pacts (with the faction records): the state, and the table of who is whose enemy. */
  readonly pacts?: { state: PactState; hostile: boolean[][] } | null;
  /**
   * Objectives are static apart from owner / contest / activation / capture progress, so only
   * those travel, as flat arrays in map order (no 150 object clones per snapshot).
   */
  readonly objectives: { owner: Int8Array; contested: Uint8Array; activeAt: Float32Array; leader: Int8Array; progress: Float32Array };
  readonly projectiles: Projectile[];
  /** 6.1 aircraft the observer knows of (air.knowsPlane). */
  readonly planes: Plane[];
  /** ... and the observer's own squadrons (a spectator: all). */
  readonly wings: Wing[];
  readonly bombs: Bomb[];
  /** Null on most snapshots: sent every FORT_EVERY-th, and whenever works are added or removed. */
  readonly forts: Fort[] | null;
  /** 6.1 the buildings that are rubble (buildings.razedOf), when there are more of them; null: as before. */
  readonly rubble: number[] | null;
  /** 2.2 supply stock per place (world.places order) and economic buildings (render + town panel). */
  readonly placeStock: Float32Array;
  /** 6.1 loads of heavy ammunition per place, by kind (heavyAmmo.ts). */
  readonly placeHeavy: Readonly<Record<HeavyKind, Float32Array>>;
  readonly placeContestedSince: Float32Array;
  /** The record of every ship by its id, and hit points and bearing of the battery of every place (-1: it has none). */
  readonly ships: readonly (readonly [number, import('./naval/ships').ShipState])[];
  readonly batteries: readonly (readonly [number, number])[];
  readonly econ: EconBuilding[];
  readonly fx: FxEvent[];
  readonly log: LogEntry[];
  /** Observer's visible enemy ids and memory (fog mode only; null in open mode). */
  readonly visible: number[] | null;
  readonly lastSeen: [number, number, V2][] | null;
  readonly front: { owner: Int8Array; version: number } | null;
  readonly frontView: { owner: Int8Array; version: number } | null;
  /** Null on most snapshots (sent with the faction records; only the supply layer reads it). */
  readonly supplyNodes: SupplyNode[][] | null;
  /** 6.0 stage D: the supply overlay's data (with the nodes); of the observer only when he is a player (the others' entries are empty). */
  readonly supplyViews?: SupplyView[] | null;
  /** 6.0 stage D: the hand-overs of the last sim second (sim.Match.supplyFlows), every snapshot: at most 64 x 5 numbers. */
  readonly supplyFlows?: number[];
  readonly supplyFlowsAt?: number;
  readonly result: MatchResult | null;
  readonly stats?: MatchStats | null;
  /** 3.0 roads and railways (transportsnap.ts): line state and trains every snapshot, geometry when it changed. */
  readonly transport: TransportSnap | null;
  /** 5.0 bridge state (bridgeDamage.ts): null unless it changed since this consumer's last snapshot. */
  readonly bridges: BridgeSnap | null;
}

/** Per-consumer cursor so only new log entries / changed fields are sent. */
export interface SnapshotCursor {
  lastLog: LogEntry | null;
  frontVersion: number;
  viewVersion: number;
  statusIndex: Map<string, number>;
  statusSent: number;
  /** Snapshots made so far (faction records go out on every FACTION_EVERY-th). */
  sent: number;
  /** Unit type id → index in `unitOrder` (built once, not per snapshot). */
  defIndex: Map<string, number> | null;
  /** Number of works in the last fort list sent (-1 = never sent). */
  fortCount?: number;
  /** Number of buildings in rubble last sent. */
  rubbleCount?: number;
  /** transport.version last sent (-1 = never). */
  transportVersion?: number;
  /** Bridge ledger version last sent (undefined = never). */
  bridgeVersion?: number;
}

export const newCursor = (): SnapshotCursor => ({ lastLog: null, frontVersion: -1, viewVersion: -1, statusIndex: new Map(), statusSent: 0, sent: 0, defIndex: null });

function packObjectives(objectives: readonly Objective[]): Snapshot['objectives'] {
  const n = objectives.length;
  const out = { owner: new Int8Array(n), contested: new Uint8Array(n), activeAt: new Float32Array(n), leader: new Int8Array(n), progress: new Float32Array(n) };
  for (let i = 0; i < n; i++) {
    const o = objectives[i];
    out.owner[i] = o.owner;
    out.contested[i] = o.contested ? 1 : 0;
    out.activeAt[i] = o.activeAt;
    let leader = -1;
    let best = 0;
    for (const k in o.progress) {
      const v = o.progress[k as unknown as number];
      if (v > best) { best = v; leader = Number(k); }
    }
    out.leader[i] = leader;
    out.progress[i] = best;
  }
  return out;
}

/** Faction records are sent on every N-th snapshot (the HUD refreshes at 5 Hz). */
const FACTION_EVERY = 4;
/** Works (hp, build progress) are cloned every other snapshot: 70–100 records late in a war. */
const FORT_EVERY = 2;

/**
 * A faction's record as the main thread reads it. What only the command itself reads stays in the worker: where every known enemy was last
 * seen, the plan's ledger of them and its races. That was over half of the record, copied and unpacked on both threads several times a second.
 */
function factionRecord(f: Faction): Faction {
  const out = { ...f };
  const board = f.command.defence;
  if (board?.known) out.command = { ...f.command, defence: { ...board, known: undefined } };
  if (f.forcePlan) out.forcePlan = { ...f.forcePlan, enemyAt: undefined, raceBody: undefined };
  return out;
}

export function makeSnapshot(match: Match, cur: SnapshotCursor, observer: number, whole = false): Snapshot {
  const fog = match.world.config.infoMode === 'fog';
  cur.sent++;
  const w = match.world;
  // (land and sea in one array; the mirror's spawnUnit puts each in its roster)
  const raw = w.ships.length > 0 ? [...w.aliveUnits, ...w.ships] : w.aliveUnits;
  let alive = 0;
  for (let i = 0; i < raw.length; i++) if (raw[i].hp > 0) alive++;
  const buf = new Float64Array(alive * STRIDE);
  const defIndex = (cur.defIndex ??= new Map(w.data.unitOrder.map((id, i) => [id, i])));
  const manual: [number, ManualTask | null, number][] = [];
  const orders: [number, Level][] = [];
  let o = 0;
  for (let i = 0; i < raw.length; i++) {
    const u = raw[i];
    if (u.hp <= 0) continue;
    let st = cur.statusIndex.get(u.status);
    if (st === undefined) {
      st = cur.statusIndex.size;
      cur.statusIndex.set(u.status, st);
    }
    buf[o + F.id] = u.id; buf[o + F.owner] = u.owner; buf[o + F.def] = defIndex.get(u.def.id)!;
    buf[o + F.x] = u.pos.x; buf[o + F.z] = u.pos.z; buf[o + F.px] = u.prev.x; buf[o + F.pz] = u.prev.z; buf[o + F.y] = u.y;
    buf[o + F.heading] = u.heading; buf[o + F.turret] = u.turret; buf[o + F.hp] = u.hp; buf[o + F.morale] = u.morale;
    buf[o + F.supp] = u.suppression; buf[o + F.ammo] = u.ammo; buf[o + F.supplyRatio] = u.supplyRatio + 10 * (u.supplyMark ?? 0); // (the mark rides in the tens: supplyRatio is 0, 0.5 or 1)
    buf[o + F.flags] =
      (u.moving ? 1 : 0) | (u.routing ? 2 : 0) | (u.wavering ? 4 : 0) | (u.supplied ? 8 : 0) |
      (u.fixed ? 16 : 0) | (u.pathFailed ? 32 : 0) | (u.mounted ? 64 : 0) | (u.rail?.stage === 'aboard' ? 128 : 0) |
      ((SETUP_IDX[u.setup] & 3) << 8) | ((MORALE_IDX[u.moraleState] & 3) << 10) |
      ((BEHAVIOR_IDX[u.behavior] & 7) << 12) | ((TRUCK_IDX[u.truckState] & 3) << 15) |
      (u.ridingTankId != null ? (1 << 17) : 0) |
      (u.combat ? COMBAT_STATES.indexOf(u.combat) << 18 : 0) | (u.coverKind ? COVER_KINDS.indexOf(u.coverKind) << 21 : 0) | (u.rail?.stage === 'craft' ? 1 << 24 : 0);
    buf[o + F.target] = u.targetId ?? -1; buf[o + F.cargo] = u.cargo;
    buf[o + F.fort] = u.fortId ?? -1; buf[o + F.cover] = u.cover;
    buf[o + F.vseed] = u.vseed; buf[o + F.lastDamaged] = u.lastDamagedAt; buf[o + F.lastFired] = u.lastFiredAt;
    buf[o + F.status] = st; buf[o + F.speed] = u.speedNow; buf[o + F.lastSupplied] = u.lastSuppliedAt;
    buf[o + F.setupTimer] = u.setupTimer; buf[o + F.fixedFacing] = u.fixedFacing; buf[o + F.upg] = u.upg; buf[o + F.face] = u.face ?? u.heading;
    buf[o + F.frontage] = u.frontageM ?? 0; buf[o + F.frontDir] = u.frontDir ?? 0; buf[o + F.rounds] = packRounds(u) + (u.noTow ? 1024 : 0);
    // (command priority, for the unit panel: only units somebody commands, [id, band + level + from packed, mission, since])
    if (u.orderLevel) orders.push([u.id, u.orderLevel]);
    if (u.manual || u.queue.length) manual.push([u.id, u.manual, u.queue.length]);
    o += STRIDE;
  }
  // The status table is tiny (a few dozen keys); send it whole.
  const statusTable: string[] = [];
  for (const [s, i] of cur.statusIndex) statusTable[i] = s;
  // New log entries only (the log is capped, so track the last sent entry by identity).
  const from = cur.lastLog ? w.log.lastIndexOf(cur.lastLog) + 1 : 0;
  const log = w.log.slice(from);
  if (w.log.length) cur.lastLog = w.log[w.log.length - 1];
  const allFx = w.fx.splice(0, w.fx.length);
  const seesAll = w.config.spectate || !w.factions[observer]?.alive; // (one who is out of the war looks on)
  const fx = seesAll ? allFx : allFx.filter((e) => seesFx(w, observer, e));
  const front = match.front.version !== cur.frontVersion ? { owner: match.front.owner.slice(), version: match.front.version } : null;
  cur.frontVersion = match.front.version;
  const fv = match.frontView;
  const frontView = fv && fv.version !== cur.viewVersion ? { owner: fv.owner.slice(), version: fv.version } : null;
  if (fv) cur.viewVersion = fv.version;
  const seen = w.lastSeen[observer];
  const sendForts = cur.sent % FORT_EVERY === 0 || w.forts.length !== (cur.fortCount ?? -1);
  if (sendForts) cur.fortCount = w.forts.length;
  const rubble = razedOf(w.terrain).size !== (cur.rubbleCount ?? 0) ? [...razedOf(w.terrain)] : null;
  if (rubble) cur.rubbleCount = rubble.length;
  const slow = whole || cur.sent % FACTION_EVERY === 0;
  const np = w.places.length;
  const placeStock = new Float32Array(np);
  const placeHeavy = Object.fromEntries(HEAVY_KINDS.map((k) => [k, new Float32Array(np)])) as Record<HeavyKind, Float32Array>;
  const placeContestedSince = new Float32Array(np);
  for (let i = 0; i < np; i++) {
    placeStock[i] = w.places[i].stock;
    if (w.config.spectate || placeOwner(w, w.places[i]) === observer) for (const k of HEAVY_KINDS) placeHeavy[k][i] = heavyAt(w.places[i], k); // (what he has made is not known)
    placeContestedSince[i] = w.places[i].contestedSince;
  }
  return {
    tick: w.tick,
    units: buf,
    statusTable,
    manual,
    orders,
    // Faction records (economy, orders, groups) feed the HUD, which refreshes at 5 Hz: sending
    // them with every snapshot (up to 60 Hz) is wasted cloning on both threads.
    factions: slow ? w.factions.map(factionRecord) : null,
    pacts: slow && w.pacts ? { state: w.pacts, hostile: w.hostile } : null,
    objectives: packObjectives(w.objectives),
    projectiles: seesAll ? w.projectiles : w.projectiles.filter((p) => seesRound(w, observer, p)),
    planes: w.planes.filter((p) => w.config.spectate || knowsPlane(w, observer, p)).map((p) => (w.config.spectate ? p : planeFor(w, observer, p))),
    wings: w.wings.filter((g) => w.config.spectate || g.owner === observer),
    bombs: w.bombs,
    forts: sendForts ? w.forts : null,
    rubble,
    placeStock,
    placeHeavy,
    placeContestedSince,
    ships: w.ships.filter((u) => u.hp > 0).map((u) => [u.id, u.ship!]),
    batteries: w.places.map((p) => (p.battery ? [p.battery.hp, p.battery.dir] : [-1, 0])),
    econ: w.econ,
    fx,
    log,
    // Only the observer's visibility matters on the main thread, and only in fog mode.
    visible: fog && w.visibleTo[observer] ? [...w.visibleTo[observer]] : null,
    lastSeen: fog && seen ? [...seen].map(([id, v]) => [id, v.tick, v.pos]) : null,
    front,
    frontView,
    supplyNodes: slow || cur.sent === 1 ? match.supplyNodes : null,
    supplyViews: slow || cur.sent === 1 ? match.supplyViews : null,
    supplyFlows: match.supplyFlows, supplyFlowsAt: match.supplyFlowsAt,
    result: w.result,
    stats: w.result || cur.sent % 20 === 0 ? w.stats : null,
    transport: packTransport(w, cur, observer),
    bridges: packBridges(w, cur),
  };
}

/** Apply a snapshot to the main-thread mirror (creates/updates/removes Unit objects in place). */
export function applySnapshot(match: Match, snap: Snapshot, observer: number): void {
  const w = match.world;
  const statusTable = snap.statusTable;
  const buf = snap.units;
  const n = buf.length / STRIDE;
  const order = w.data.unitOrder;
  const dtTicks = snap.tick - w.tick;
  const multi = dtTicks > 1 && dtTicks <= 40;
  const batchDt = Math.max(w.dt, dtTicks * w.dt);
  // Mark existing mirror units dead first; every surviving unit in `buf` restores its positive `hp` below.
  for (let i = 0; i < w.aliveUnits.length; i++) w.aliveUnits[i].hp = 0;
  for (const u of w.ships) u.hp = 0;
  for (let k = 0; k < n; k++) {
    const o = k * STRIDE;
    const id = buf[o + F.id];
    const fl = buf[o + F.flags];
    let u = w.units.get(id);
    const had = !!u;
    if (!u) {
      const def = w.data.units.get(order[buf[o + F.def]])!;
      const fixed = (fl & 16) !== 0;
      u = w.spawnUnit(buf[o + F.owner], def.id, { x: buf[o + F.x], z: buf[o + F.z] }, { fixed, mirrorId: id });
    }
    // 3.0 upgrades: the mirror swaps in the same variant def (unit card, render) before the hp is copied.
    if (u.upg !== buf[o + F.upg]) refit(w, u, buf[o + F.upg]);
    const oldX = u.pos.x;
    const oldZ = u.pos.z;
    u.pos.x = buf[o + F.x]; u.pos.z = buf[o + F.z];
    const batchDist = multi && had ? Math.hypot(u.pos.x - oldX, u.pos.z - oldZ) : 0;
    if (multi && had && batchDist < 45) {
      u.prev.x = oldX; u.prev.z = oldZ;
    } else {
      u.prev.x = buf[o + F.px]; u.prev.z = buf[o + F.pz];
    }
    u.y = buf[o + F.y];
    u.heading = buf[o + F.heading]; u.turret = buf[o + F.turret]; u.hp = buf[o + F.hp]; u.morale = buf[o + F.morale];
    u.suppression = buf[o + F.supp]; u.ammo = buf[o + F.ammo]; u.supplyMark = Math.floor(buf[o + F.supplyRatio] / 10); u.supplyRatio = buf[o + F.supplyRatio] - 10 * u.supplyMark;
    u.setup = SETUP[(fl >> 8) & 3] ?? 'packed';
    const movedBatch = multi && had && batchDist > 0.04 && batchDist < 45;
    u.moving = (fl & 1) !== 0 || movedBatch; u.routing = (fl & 2) !== 0; u.wavering = (fl & 4) !== 0; u.supplied = (fl & 8) !== 0; u.pathFailed = (fl & 32) !== 0; u.mounted = (fl & 64) !== 0;
    u.ridingTankId = (fl & (1 << 17)) !== 0 ? 1 : null;
    u.rail = (fl & (128 | (1 << 24))) !== 0 ? (u.rail ?? mirrorRide(u)) : null;
    if (u.rail) u.rail.stage = (fl & 128) !== 0 ? 'aboard' : 'craft';
    u.moraleState = MORALE[(fl >> 10) & 3] ?? 'normal'; u.behavior = BEHAVIOR[(fl >> 12) & 7] ?? 'advance';
    u.targetId = buf[o + F.target] < 0 ? null : buf[o + F.target]; u.cargo = buf[o + F.cargo];
    u.truckState = TRUCK[(fl >> 15) & 3] ?? 'load'; u.fortId = buf[o + F.fort] < 0 ? null : buf[o + F.fort];
    u.cover = buf[o + F.cover] as Unit['cover']; u.lastDamagedAt = buf[o + F.lastDamaged]; u.lastFiredAt = buf[o + F.lastFired];
    u.status = statusTable[buf[o + F.status]] ?? ''; u.speedNow = movedBatch ? Math.max(buf[o + F.speed], batchDist / batchDt) : buf[o + F.speed]; u.lastSuppliedAt = buf[o + F.lastSupplied];
    u.setupTimer = buf[o + F.setupTimer];
    u.combat = COMBAT_STATES[(fl >> 18) & 7]; u.coverKind = COVER_KINDS[(fl >> 21) & 7]; u.face = buf[o + F.face];
    u.frontageM = buf[o + F.frontage] || undefined; u.frontDir = u.frontageM ? buf[o + F.frontDir] : undefined;
    unpackRounds(u, buf[o + F.rounds]);
    u.noTow = (buf[o + F.rounds] & 1024) !== 0 || undefined;
    u.orderLevel = undefined;
    u.manual = null;
    if (u.queue.length > 0) u.queue.length = 0;
  }
  for (const [id, level] of snap.orders ?? []) { const u = w.units.get(id); if (u) u.orderLevel = level; }
  for (const [id, m, q] of snap.manual) {
    const u = w.units.get(id);
    if (u) {
      u.manual = m;
      u.queue = new Array(q).fill(m);
    }
  }
  for (const [id, s] of snap.ships) { const u = w.units.get(id); if (u) u.ship = s; }
  w.removeDead();
  w.tick = snap.tick;
  if (snap.factions) snap.factions.forEach((f, i) => {
    // (the record is the whole side: what it does not have, the side has no more)
    const mine = w.factions[i] as unknown as Record<string, unknown>;
    for (const k in mine) if (!(k in f)) mine[k] = undefined;
    Object.assign(mine, f);
  });
  if (snap.pacts) {
    w.pacts = snap.pacts.state;
    snap.pacts.hostile.forEach((row, a) => row.forEach((h, b) => { w.hostile[a][b] = h; }));
  }
  {
    const so = snap.objectives;
    for (let i = 0; i < w.objectives.length && i < so.owner.length; i++) {
      const o = w.objectives[i];
      o.owner = so.owner[i];
      o.contested = so.contested[i] === 1;
      o.activeAt = so.activeAt[i];
      const leader = so.leader[i];
      // Reuse the progress record when the leader is unchanged (no allocation per snapshot).
      if (leader < 0) {
        if (Object.keys(o.progress).length) o.progress = {};
      } else if (o.progress[leader] === undefined || Object.keys(o.progress).length !== 1) o.progress = { [leader]: so.progress[i] };
      else o.progress[leader] = so.progress[i];
    }
  }
  replace(w.projectiles, snap.projectiles);
  // (several ticks in one snapshot: the way since the last one is the way to draw)
  if (multi) for (const p of snap.planes) {
    const was = w.planes.find((o) => o.id === p.id);
    if (was) { p.px = was.x; p.pz = was.z; p.py = was.y; }
  }
  replace(w.planes, snap.planes);
  replace(w.wings, snap.wings);
  replace(w.bombs, snap.bombs);
  if (snap.forts) replace(w.forts, snap.forts);
  if (snap.rubble) for (const k of snap.rubble) razeBuilding(w.terrain, k);
  for (let i = 0; i < w.places.length && i < snap.placeStock.length; i++) {
    w.places[i].stock = snap.placeStock[i];
    w.places[i].heavy = HEAVY_KINDS.some((k) => snap.placeHeavy[k][i] > 0) ? { salvo: snap.placeHeavy.salvo[i], tactical: snap.placeHeavy.tactical[i], missile: snap.placeHeavy.missile[i] } : undefined;
    w.places[i].contestedSince = snap.placeContestedSince[i];
    const b = w.places[i].battery;
    if (b && snap.batteries) [b.hp, b.dir] = snap.batteries[i];
  }
  replace(w.econ, snap.econ);
  for (const e of snap.fx) w.fx.push(e);
  if (w.fx.length > 4000) w.fx.splice(0, w.fx.length - 4000);
  for (const l of snap.log) w.log.push(l);
  if (w.log.length > 400) w.log.splice(0, w.log.length - 400);
  if (snap.visible && w.visibleTo[observer]) {
    const set = w.visibleTo[observer];
    set.clear();
    for (const id of snap.visible) set.add(id);
  }
  const ls = w.lastSeen[observer];
  if (ls && snap.lastSeen) {
    ls.clear();
    for (const [id, tick, pos] of snap.lastSeen) ls.set(id, { tick, pos });
  }
  if (snap.front) {
    match.front.owner.set(snap.front.owner);
    match.front.version = snap.front.version;
  }
  if (snap.frontView && match.frontView) {
    match.frontView.owner.set(snap.frontView.owner);
    match.frontView.version = snap.frontView.version;
  }
  if (snap.supplyNodes) match.supplyNodes = snap.supplyNodes;
  if (snap.supplyViews) match.supplyViews = snap.supplyViews;
  if (snap.supplyFlows) { match.supplyFlows = snap.supplyFlows; match.supplyFlowsAt = snap.supplyFlowsAt; }
  w.result = snap.result;
  if (snap.stats) w.stats = snap.stats;
  if (snap.transport) applyTransport(w, snap.transport);
  if (snap.bridges) applyBridges(w, snap.bridges);
  w.spatial.markDirty(w.aliveUnits);
}

function replace<T>(target: T[], src: T[]): void {
  target.length = 0;
  for (const x of src) target.push(x);
}
