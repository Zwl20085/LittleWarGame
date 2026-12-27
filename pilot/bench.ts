/**
 * The Rust pilot against the TypeScript sim, inside a real war: `npx esbuild pilot/bench.ts --bundle --platform=node --format=esm --outfile=/tmp/pilot.mjs`,
 * then `node /tmp/pilot.mjs <seed> <minutes> <army scale> [sides]`. Both sides get the same state and the same calls; every result is compared bit for bit.
 */
import { readFileSync } from 'node:fs';
import { buildGameData } from '../src/data/loader';
import { arbiterInfo } from '../src/sim/crossingArbiter';
import { pivotRate } from '../src/sim/armourFacing';
import { COMBAT } from '../src/sim/config';
import { bridgesNear } from '../src/sim/column';
import { spanOf } from '../src/sim/deckGeom';
import { FlowField } from '../src/sim/flowfield';
import { FORD_DECKS, fordDecks } from '../src/sim/fordDecks';
import { FORMATION, formationKindOf } from '../src/sim/formationTable';
import { mineSpeedMul } from '../src/sim/minefields';
import { goalBlocked } from '../src/sim/goalState';
import { heldSince, motorSpeed, updateMovement } from '../src/sim/movement';
import { moveScale } from '../src/sim/moveScale';
import { NavGrid, type PathResult } from '../src/sim/nav';
import { aboard } from '../src/sim/rail';
import { createMatch, step } from '../src/sim/sim';
import { SpatialHash } from '../src/sim/spatial';
import { supplyMoveMul, supplyMoveMulAs } from '../src/sim/supplyState';
import { rideSpeedShare, tows } from '../src/sim/tow';
import { groundMul, moveClassOf, transportRules } from '../src/sim/transport';
import type { Unit } from '../src/sim/types';
import { isMotorized } from '../src/sim/upgradestats';
import type { V2 } from '../src/sim/vec';
import { infilRules } from '../src/sim/zoc';

const [seed, minutes, scale, sides] = [Number(process.argv[2] ?? 7), Number(process.argv[3] ?? 5), Number(process.argv[4] ?? 36), Number(process.argv[5] ?? 4)];
const D = 'docs/data/';
const rules = JSON.parse(readFileSync(D + 'rules.json', 'utf8'));
rules.proposed_defaults.army_scale = scale;
const data = buildGameData(readFileSync(D + 'units.csv', 'utf8'), readFileSync(D + 'weapons.csv', 'utf8'), JSON.stringify(rules));
const match = createMatch(data, { mapId: 'generated', mapSize: 'medium', factions: sides, infoMode: 'open', seed, difficulty: 'normal', playerSlot: 0, spectate: true } as never);
const world = match.world;
const ter = world.terrain;

// ---- the module and its memory
type Fn = (...a: number[]) => number;
const wasm = readFileSync('pilot/rust-core/target/wasm32-unknown-unknown/release/lw_core.wasm');
const { sin, cos, atan2, atan, hypot } = Math;
const inst = await WebAssembly.instantiate(wasm, { m: { sin, cos, atan2, atan, hypot } });
const core = inst.instance.exports as unknown as Record<string, Fn> & { memory: WebAssembly.Memory };
const F = (at: number, n: number): Float64Array => new Float64Array(core.memory.buffer, at, n);
const I = (at: number, n: number): Int32Array => new Int32Array(core.memory.buffer, at, n);
function put(a: Uint8Array | Float32Array): number {
  const at = core.alloc(a.byteLength);
  new Uint8Array(core.memory.buffer, at, a.byteLength).set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
  return at;
}
const gAt = put(ter.ground);
const hAt = put(ter.heights);
const bAt = put(ter.bldH);
core.init(ter.nx, ter.nz, hAt, gAt, ter.bnx, ter.bnz, bAt, ter.width, ter.depth);
/** The rasters again: houses fall (buildings.ts), bridges are cut, roads are laid. */
function sendTerrain(): void {
  new Uint8Array(core.memory.buffer, bAt, ter.bldH.length).set(ter.bldH);
  new Uint8Array(core.memory.buffer, gAt, ter.ground.length).set(ter.ground);
  new Float32Array(core.memory.buffer, hAt, ter.heights.length).set(ter.heights);
}
core.hash_size(40);

const CAP = 20000, PATHS = 1 << 21;
const BYTES = core.unit_bytes();
const NF = 40;
const unitsAt = core.alloc(CAP * BYTES), pathAt = core.alloc(PATHS * 16), parAt = core.alloc(8 * 64), outAt = core.alloc(16 * 8192), qAt = core.alloc(32 * 400000), foundAt = core.alloc(4 * 4000000);
core.mover_setup(unitsAt, CAP, pathAt, PATHS, parAt);
const KINDS = ['infantry', 'gun', 'tank', 'truck', 'light'] as const;
const CLASSES = ['infantry', 'wheeled', 'tracked', 'towed'] as const;
core.mover_gap(Math.max(...Object.values(FORMATION).map((r) => r.columnGapM)));
const tr = transportRules(world.data.rules);

// ---- nav grids, sent again when their costs change
interface Grid { id: number; at: number; walk: number; built: number; dirty: boolean }
type Inner = { cost: Float32Array; walk: Uint8Array; built: Uint8Array; offRoadBias: number; nx: number; nz: number; cls: { hMul?: number } };
const grids = new Map<NavGrid, Grid>();
function grid(nav: NavGrid): number {
  const n = nav as unknown as Inner;
  let g = grids.get(nav);
  if (!g) {
    const [walk, at, built] = [put(n.walk), put(n.cost), put(n.built)];
    grids.set(nav, (g = { id: core.nav_add(n.nx, n.nz, walk, at, built, n.cls.hMul ?? 0.74, n.offRoadBias > 1 ? 1 : 0), at, walk, built, dirty: false }));
  } else if (g.dirty) {
    new Float32Array(core.memory.buffer, g.at, n.cost.length).set(n.cost);
    new Uint8Array(core.memory.buffer, g.walk, n.walk.length).set(n.walk);
    new Uint8Array(core.memory.buffer, g.built, n.built.length).set(n.built);
    sendTerrain();
    core.nav_changed(g.id);
    g.dirty = false;
  }
  return g.id;
}

// ---- path finding: every call of the war, repeated in Rust
const path = { calls: 0, stale: 0, js: 0, queueJs: 0, rust: 0, bad: 0, worstJs: 0, worstRust: 0 };
let warm = false;
let depth = 0;
const P = NavGrid.prototype as unknown as { pathByField: (a: V2, b: V2, h?: number, q?: boolean) => PathResult; findPath: (a: V2, b: V2, m?: number, r?: boolean) => PathResult; refreshArea: (...a: never[]) => void };
function compare(nav: NavGrid, r: PathResult, field: number, relax: number, max: number, a: V2, b: V2, ms: number): void {
  if (!r.ok && r.reason === 'STALE') { path.stale++; return; }
  const id = grid(nav);
  const t = performance.now();
  const k = core.route(id, field, relax, max, a.x, a.z, b.x, b.z, outAt);
  const took = performance.now() - t;
  if (warm) {
    path.calls++;
    path.js += ms;
    path.rust += took;
    path.worstJs = Math.max(path.worstJs, ms);
    path.worstRust = Math.max(path.worstRust, took);
  }
  const p = F(outAt, 16384);
  let same = r.ok === k >= 0;
  if (same && r.ok) same = k >> 3 === r.points.length && (k & 1) === (r.partial ? 1 : 0) && (k & 2) === (r.bestEffort ? 2 : 0) && r.points.every((q, i) => p[2 * i] === q.x && p[2 * i + 1] === q.z);
  if (!same && path.bad++ < 5) console.log('route differs', { field, max, a, b, k, r: r.ok ? { n: r.points.length, partial: r.partial, be: r.bestEffort } : r });
}
const { pathByField, findPath, refreshArea } = P;
P.pathByField = function (this: NavGrid, a, b, h = 4000, q = false) {
  depth++;
  const t = performance.now();
  const r = pathByField.call(this, a, b, h, q);
  const ms = performance.now() - t;
  if (--depth === 0) compare(this, r, 1, 0, h, a, b, ms);
  return r;
};
P.findPath = function (this: NavGrid, a, b, m = 30000, relax = false) {
  if (depth > 0) return findPath.call(this, a, b, m, relax);
  depth++;
  const t = performance.now();
  const r = findPath.call(this, a, b, m, relax);
  const ms = performance.now() - t;
  depth--;
  compare(this, r, 0, relax ? 1 : 0, m, a, b, ms);
  return r;
};
P.refreshArea = function (this: NavGrid, ...a) {
  refreshArea.apply(this, a);
  const g = grids.get(this);
  if (g) g.dirty = true;
};

// The searches the route queue pays for after a change of the terrain (routeQueue.ts): Rust does the same work inside its next route.
for (const name of ['settleUpTo', 'rewind'] as const) {
  const F0 = FlowField.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const was = F0[name];
  F0[name] = function (this: FlowField, ...a) {
    if (depth > 0) return was.apply(this, a);
    const t = performance.now();
    const r = was.apply(this, a);
    if (warm) path.queueJs += performance.now() - t;
    return r;
  };
}

// ---- neighbour queries: those of one tick, run again as a batch
const asked: number[] = [];
let logging = false;
const { queryOwners } = SpatialHash.prototype;
SpatialHash.prototype.queryOwners = function (x, z, r, owners, out) {
  if (logging && this === world.spatial) asked.push(x, z, r, owners);
  return queryOwners.call(this, x, z, r, owners, out);
};
const query = { n: 0, js: 0, rust: 0, bad: 0, buildJs: 0, buildRust: 0 };

// ---- the movement phase
const KEYS = ['x', 'z', 'prevx', 'prevz', 'heading', 'turret', 'terrainMul', 'columnMul', 'speedNow', 'faceHeading', 'repathAt', 'progressD', 'progressAt', 'movedX', 'movedZ', 'movedAt', 'boxedUntil', 'setupTimer', 'slideSide',
  'terrainMulAt', 'pathLen', 'pathIdx', 'legCheckIdx', 'progressIdx', 'setup', 'detours', 'moving', 'legClear'] as const;
const SETUP: Record<string, number> = { packed: 0, setting: 1, set: 2, packing: 3 };
const SETUPS = ['packed', 'setting', 'set', 'packing'] as const;
const stateOf = (u: Unit): number[] => [u.pos.x, u.pos.z, u.prev.x, u.prev.z, u.heading, u.turret, u.terrainMul, u.columnMul ?? 1, u.speedNow, u.faceHeading ?? NaN, u.repathAt, u.progressD, u.progressAt, u.movedX, u.movedZ, u.movedAt, u.boxedUntil, u.setupTimer, u.slideSide,
  u.terrainMulAt, u.path.length, u.pathIdx, u.legCheckIdx, u.progressIdx, SETUP[u.setup], u.detours, u.moving ? 1 : 0, u.legClear ? 1 : 0];
/** Where KEYS lie in the Rust unit (below 100: f64 fields; from 100: i32). */
const AT = [0, 1, 2, 3, 4, 5, 14, 15, 16, 17, 20, 24, 25, 26, 27, 28, 29, 31, 34, 103, 105, 106, 107, 108, 113, 116];

function decks(): void {
  const all = [...ter.bridges, ...fordDecks(world)];
  const at = core.alloc(all.length * 64);
  const f = F(at, all.length * 8);
  all.forEach((b, i) => {
    const kind = i >= ter.bridges.length ? 2 : (b as { gone?: true }).gone ? 3 : (b as { kind?: string }).kind === 'pontoon' ? 1 : 0;
    f.set([b.x, b.z, b.angle, b.length, Math.cos(b.angle), Math.sin(b.angle), spanOf(b), kind], i * 8);
  });
  core.mover_decks(at, all.length, ter.bridges.length);
}
let decksRev = -1;

function send(list: readonly Unit[]): void {
  const pr = world.data.rules.proposed_defaults;
  const gm: number[] = [];
  for (const c of CLASSES) for (let g = 0; g < 7; g++) gm.push(groundMul(tr, g as never, c));
  F(parAt, 45).set([world.time, world.dt, world.tick, world.aliveUnits.length, pr.tempo_move_multiplier ?? 1, moveScale(world), motorSpeed(world), 1, pr.army_scale ?? 10,
    COMBAT.lowHpVehicleSpeedMul, world.data.rules.supply.empty_vehicle_speed_multiplier, infilRules(world).zoc_speed_mul, ...gm, ...KINDS.map((k) => FORMATION[k].columnGapM)]);
  for (const u of list) grid(world.navFor(u)); // (may grow the memory: before the views are made)
  const f = F(unitsAt, (list.length * BYTES) / 8), n = I(unitsAt, (list.length * BYTES) / 4), p = F(pathAt, PATHS * 2);
  let at = 0;
  list.forEach((u, i) => {
    const o = (i * BYTES) / 8, k = (i * BYTES) / 4 + NF * 2;
    const veh = u.def.kind === 'vehicle', tow = tows(u), info = arbiterInfo(u);
    f[o] = u.pos.x; f[o + 1] = u.pos.z; f[o + 2] = u.prev.x; f[o + 3] = u.prev.z; f[o + 4] = u.heading; f[o + 5] = u.turret; f[o + 6] = u.def.speed; f[o + 7] = u.def.maxSlopeDeg;
    f[o + 8] = u.def.hullTurnDegps; f[o + 9] = u.def.turretTurnDegps; f[o + 10] = pivotRate(u.def); f[o + 11] = u.hp; f[o + 12] = u.def.maxHp; f[o + 13] = u.ammo; f[o + 14] = u.terrainMul; f[o + 15] = u.columnMul ?? 1;
    f[o + 16] = u.speedNow; f[o + 17] = u.faceHeading ?? NaN; f[o + 18] = u.dest?.x ?? 0; f[o + 19] = u.dest?.z ?? 0; f[o + 20] = u.repathAt; f[o + 21] = u.detourAt; f[o + 22] = u.mountUntil; f[o + 23] = u.lastDamagedAt;
    f[o + 24] = u.progressD; f[o + 25] = u.progressAt; f[o + 26] = u.movedX; f[o + 27] = u.movedZ; f[o + 28] = u.movedAt; f[o + 29] = u.boxedUntil; f[o + 31] = u.setupTimer; f[o + 32] = u.def.setupSeconds; f[o + 33] = u.def.packSeconds; f[o + 34] = u.slideSide;
    f[o + 35] = u.zocUntil; f[o + 36] = mineSpeedMul(world, u); f[o + 37] = u.mounted ? supplyMoveMulAs(world, u, tow) : supplyMoveMul(world, u); f[o + 38] = heldSince(u) ?? NaN; f[o + 39] = rideSpeedShare(u);
    const pontoon = bridgesNear(world, u.pos.x, u.pos.z).some((b) => b.kind === 'pontoon' && Math.abs(u.pos.x - b.x) <= b.length + 3 && Math.abs(u.pos.z - b.z) <= b.length + 3);
    n[k] = u.id; n[k + 1] = u.owner;
    n[k + 2] = (veh ? 1 : 0) | (aboard(u) ? 2 : 0) | (aboard(u) || u.ridingTankId != null ? 4 : 0) | (u.mounted ? 8 : 0) | (isMotorized(u) ? 16 : 0) | (tow ? 32 : 0) | (u.routing ? 64 : 0) | (u.fireHalt ? 128 : 0) | (u.primary !== null ? 256 : 0)
      | (u.pathPartial ? 512 : 0) | (u.dest ? 1024 : 0) | (u.def.kind === 'infantry' ? 2048 : 0) | (u.targetId !== null ? 4096 : 0) | (u.fixed ? 8192 : 0) | (u.moving ? 16384 : 0) | (u.legClear ? 32768 : 0) | (info.held ? 65536 : 0)
      | (info.passed >= 0 && info.passed === info.route && info.passedSide === info.side ? 131072 : 0) | (pontoon || goalBlocked(u) || (tow && u.mounted) ? 262144 : 0) | (u.moraleState === 'pinned' ? 1 << 19 : 0) | (u.moraleState === 'suppressed' ? 1 << 20 : 0);
    n[k + 3] = u.terrainMulAt; n[k + 4] = at; n[k + 5] = u.path.length; n[k + 6] = u.pathIdx; n[k + 7] = u.legCheckIdx; n[k + 8] = u.progressIdx; n[k + 9] = u.order6?.groupId ?? -1; n[k + 10] = grids.get(world.navFor(u))!.id;
    n[k + 11] = CLASSES.indexOf(moveClassOf(tr, u.def)); n[k + 12] = KINDS.indexOf(formationKindOf(u)); n[k + 13] = SETUP[u.setup];
    n[k + 14] = info.route < 0 ? -1 : info.route >= FORD_DECKS.idBase ? info.route - FORD_DECKS.idBase + ter.bridges.length : info.route; n[k + 15] = info.side; n[k + 16] = u.detours; n[k + 17] = 0;
    for (const q of u.path) { p[2 * at] = q.x; p[2 * at + 1] = q.z; at++; }
  });
}

const move = { ticks: 0, units: 0, walking: 0, deferred: 0, deferredWalking: 0, js: 0, rust: 0, bad: 0, compared: 0, jsAll: 0 };
const SAVE = ['heading', 'turret', 'terrainMul', 'columnMul', 'speedNow', 'faceHeading', 'repathAt', 'progressD', 'progressAt', 'movedX', 'movedZ', 'movedAt', 'boxedUntil', 'setupTimer', 'slideSide', 'terrainMulAt', 'pathIdx', 'legCheckIdx', 'progressIdx', 'setup', 'detours', 'moving', 'legClear', 'path'] as const;
function trial(): void {
  if (decksRev !== ter.bridgesRev) { decksRev = ter.bridgesRev; decks(); }
  const list = world.aliveUnits.slice();
  let t = performance.now();
  world.spatial.rebuild(list);
  query.buildJs += performance.now() - t;
  const goals = list.map((u) => u.goal);
  const kept = list.map((u) => SAVE.map((k) => u[k]));
  const pos = list.map((u) => [u.pos.x, u.pos.z, u.prev.x, u.prev.z]);
  send(list);
  t = performance.now();
  core.rebuild(list.length);
  query.buildRust += performance.now() - t;
  // First run: which units need a part that is not ported (they then stand still on both sides).
  core.move_all(list.length);
  const off = list.map((_, i) => I(unitsAt + i * BYTES + NF * 8 + 17 * 4, 1)[0]);
  send(list);
  list.forEach((u, i) => { I(unitsAt + i * BYTES + NF * 8 + 17 * 4, 1)[0] = off[i]; });
  t = performance.now();
  const again = core.move_all(list.length);
  const rust = performance.now() - t;
  const go = list.filter((u, i) => u.hp > 0 && !off[i]);
  if (again !== list.filter((u, i) => u.hp > 0 && off[i]).length) { move.bad++; console.log('a unit was put off only the second time', world.tick); }
  for (const u of list) u.goal = undefined; // (goalTick, every 10th tick, is not ported)
  t = performance.now();
  for (let i = 0; i < go.length; i++) updateMovement(world, go[i]);
  const js = performance.now() - t;
  if (warm) {
    move.ticks++;
    move.units += list.length;
    move.js += js;
    move.rust += rust;
  }
  const f = F(unitsAt, (list.length * BYTES) / 8), n = I(unitsAt, (list.length * BYTES) / 4);
  list.forEach((u, i) => {
    const walking = (kept[i][SAVE.indexOf('path')] as V2[]).length > 0;
    if (warm && walking) move.walking++;
    if (off[i]) {
      if (warm) { move.deferred++; if (walking) move.deferredWalking++; }
      return;
    }
    if (u.hp <= 0) return;
    move.compared++;
    const o = (i * BYTES) / 8, k = (i * BYTES) / 4 + NF * 2;
    const s = stateOf(u);
    const r = AT.map((a) => (a < 100 ? f[o + a] : n[k + a - 100]));
    r.push(n[k + 2] & 16384 ? 1 : 0, n[k + 2] & 32768 ? 1 : 0);
    for (let j = 0; j < s.length; j++) {
      if (Object.is(s[j], r[j]) || s[j] === r[j]) continue;
      if (move.bad++ < 12) console.log('unit differs', world.tick, u.id, u.def.id, KEYS[j], s[j], r[j]);
      break;
    }
  });
  list.forEach((u, i) => {
    SAVE.forEach((k, j) => { (u as unknown as Record<string, unknown>)[k] = kept[i][j]; });
    [u.pos.x, u.pos.z, u.prev.x, u.prev.z] = pos[i];
    u.goal = goals[i];
  });
}

function queries(): void {
  const n = asked.length / 4;
  F(qAt, asked.length).set(asked);
  const out: Unit[] = [];
  let sum = 0;
  let t = performance.now();
  for (let i = 0; i < asked.length; i += 4) { queryOwners.call(world.spatial, asked[i], asked[i + 1], asked[i + 2], asked[i + 3], out); sum += out.length; }
  query.js += performance.now() - t;
  t = performance.now();
  const k = core.query_batch(n, qAt, foundAt, 4000000);
  query.rust += performance.now() - t;
  query.n += n;
  if (k !== sum) { query.bad++; return; }
  const ids = I(foundAt, k);
  const list = (world.spatial as unknown as { units: Unit[] }).units;
  let at = 0;
  for (let i = 0; i < asked.length; i += 4) for (const u of queryOwners.call(world.spatial, asked[i], asked[i + 1], asked[i + 2], asked[i + 3], out)) if (list[ids[at++]] !== u) { query.bad++; return; }
}

let warMs = 0;
const ticks = minutes * 60 * 20;
for (let k = 0; k < ticks && !world.result; k++) {
  warm = k > ticks / 3;
  const test = k % 7 === 0;
  sendTerrain();
  if (k % 10 === 3 || k % 10 === 6 || k % 7 === 0) trial();
  logging = test && warm;
  asked.length = 0;
  const t = performance.now();
  step(match);
  if (warm) warMs += performance.now() - t;
  if (logging) { logging = false; queries(); }
  world.fx.length = 0;
}
const r2 = (v: number): number => Math.round(v * 100) / 100;
console.log(JSON.stringify({
  seed, minutes, scale, sides, units: world.aliveUnits.length, cells: [...grids.keys()][0].cost.length, grids: grids.size,
  movement: { msPerTickTs: r2(move.js / move.ticks), msPerTickRust: r2(move.rust / move.ticks), times: r2(move.js / move.rust), compared: move.compared, differ: move.bad, deferredShare: r2(move.deferred / move.units), deferredOfWalking: r2(move.deferredWalking / move.walking), walkingShare: r2(move.walking / move.units) },
  routes: { ...path, js: r2(path.js), rust: r2(path.rust), queueJs: r2(path.queueJs), times: r2((path.js + path.queueJs) / path.rust), fieldsBuiltRust: core.stat(1), evictedRust: core.stat(2), fieldsBuiltTs: NavGrid.builds, rebuiltTs: NavGrid.rebuilds },
  // Both together per tick, and with the grid's build.
  overall: ((): object => {
    const t = ticks - Math.floor(ticks / 3) - 1, js = move.js / move.ticks + (path.js + path.queueJs) / t, rust = move.rust / move.ticks + path.rust / t;
    return { msPerTickTs: r2(js), msPerTickRust: r2(rust), times: r2(js / rust), wholeTickTs: r2(warMs / t) };
  })(),
  queries: { ...query, times: r2(query.js / query.rust), build: r2(query.buildJs / query.buildRust) },
}, null, 1));
