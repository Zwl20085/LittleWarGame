import { NEVER, packHeat, REC, REC_FLOATS, UPRIGHT } from './layout';
import { landingTime, positionAt, type Vec3 } from './motion';
import { ATLAS } from './proceduralAtlas';
import type { Rng } from './rng';
import { DEFAULT_SCALE, LONG_LIFE_S, type BandId, type PoolId, type Range, type Recipe, type Rgb, type StageSpec } from './recipeTypes';

/** Everything an expansion needs to know about the event and the view. */
export interface SpawnCtx {
  x: number;
  y: number;
  z: number;
  /** Ordnance scale (1 = field-gun HE shell). */
  scale: number;
  /** Forward axis of the event (unit vector; muzzle direction, shell travel). */
  fx: number;
  fy: number;
  fz: number;
  /** Effect clock now (s). */
  now: number;
  /** Ground height under a point. */
  ground: (x: number, z: number) => number;
  wind: Vec3;
  /** 0 at the overview … 1 at the close band: thins optional particle counts. */
  detail: number;
  /** Screen pixels per metre at the event. */
  ppm: number;
  /** Player smoke setting (0 = off … 1.5). */
  smoke: number;
  /** Quality tier (0 high, 1 medium, 2 low). */
  tier: number;
  /** Multiplier on every count (pool pressure, out-of-view events). */
  budget: number;
  /** Skip stages whose longest life is shorter than this (s): events far outside the view keep only their lasting smoke. */
  minLife?: number;
  /** Skip the long-lived stages (the coverage budget is full: coverageBudget.ts). */
  skipLong?: boolean;
}

/** Receives one particle record; returns false when the pool refused it. */
export interface SpawnSink {
  spawn(pool: PoolId, band: BandId, rec: Float32Array): boolean;
}

/** Smoke lives this much longer per unit of the smoke setting above 1 (and shorter below). */
const SMOKE_LIFE_K = 0.5;
/** Low tier: smoke lives this fraction of its authored life. */
const LOW_TIER_LIFE = 0.45;
const DEG = Math.PI / 180;

const pick = (rng: Rng, r: Range): number => (r[0] === r[1] ? r[0] : rng.range(r[0], r[1]));
const pickColor = (rng: Rng, list: readonly Rgb[]): Rgb => list.length === 1 ? list[0] : list[Math.min(list.length - 1, Math.floor(rng.next() * list.length))];

const rec = new Float32Array(REC_FLOATS);
/** Flipbook rate of the particle being written (smoke frames range, else the stage's fps). */
let _fps = 0;
const _p0: Vec3 = { x: 0, y: 0, z: 0 };
const _v0: Vec3 = { x: 0, y: 0, z: 0 };
const _pl: Vec3 = { x: 0, y: 0, z: 0 };
const _d: Vec3 = { x: 0, y: 0, z: 0 };
const _u: Vec3 = { x: 0, y: 0, z: 0 };
const _w: Vec3 = { x: 0, y: 0, z: 0 };

/** Unit vector `out` within `coneDeg` of axis `a` (uniform over the cap). */
function coneDir(rng: Rng, a: Vec3, lo: number, hi: number, out: Vec3): Vec3 {
  // Orthonormal basis around a.
  const ax = a.x, ay = a.y, az = a.z;
  if (Math.abs(ay) < 0.9) { _u.x = -az; _u.y = 0; _u.z = ax; } else { _u.x = 0; _u.y = az; _u.z = -ay; }
  let l = Math.hypot(_u.x, _u.y, _u.z) || 1;
  _u.x /= l; _u.y /= l; _u.z /= l;
  _w.x = ay * _u.z - az * _u.y; _w.y = az * _u.x - ax * _u.z; _w.z = ax * _u.y - ay * _u.x;
  const cMin = Math.cos(hi * DEG);
  const cMax = Math.cos(lo * DEG);
  const c = cMin + (cMax - cMin) * rng.next();
  const s = Math.sqrt(Math.max(0, 1 - c * c));
  const phi = rng.next() * Math.PI * 2;
  out.x = ax * c + (_u.x * Math.cos(phi) + _w.x * Math.sin(phi)) * s;
  out.y = ay * c + (_u.y * Math.cos(phi) + _w.y * Math.sin(phi)) * s;
  out.z = az * c + (_u.z * Math.cos(phi) + _w.z * Math.sin(phi)) * s;
  l = Math.hypot(out.x, out.y, out.z) || 1;
  out.x /= l; out.y /= l; out.z /= l;
  return out;
}

/** Offset of a spawn point inside the stage's shape (unscaled radius r). */
function shapeOffset(rng: Rng, shape: StageSpec['shape'], r: number, out: Vec3): Vec3 {
  out.x = 0; out.y = 0; out.z = 0;
  if (!shape || shape === 'point' || r <= 0) return out;
  const phi = rng.next() * Math.PI * 2;
  if (shape === 'ring' || shape === 'disc') {
    const d = shape === 'ring' ? r : r * Math.sqrt(rng.next());
    out.x = Math.cos(phi) * d;
    out.z = Math.sin(phi) * d;
    return out;
  }
  const cz = shape === 'hemisphere' ? rng.next() : rng.next() * 2 - 1;
  const s = Math.sqrt(1 - cz * cz);
  const d = r * Math.cbrt(rng.next());
  out.x = Math.cos(phi) * s * d;
  out.y = cz * d;
  out.z = Math.sin(phi) * s * d;
  return out;
}

/** Whether a stage spawns at all in this context. */
export function stageActive(st: StageSpec, ctx: SpawnCtx): boolean {
  if ((st.maxTier ?? 2) < ctx.tier) return false;
  if (ctx.minLife && st.life[1] < ctx.minLife) return false;
  if (ctx.skipLong && stageBand(st) === 'long') return false;
  if (st.smoky && ctx.smoke <= 0) return false;
  if (st.scaleRange && (ctx.scale < st.scaleRange[0] || ctx.scale > st.scaleRange[1])) return false;
  if (st.minPx !== undefined) {
    const se = st.scale?.size ?? DEFAULT_SCALE.size;
    const px = Math.max(st.size0[1], st.size1[1]) * ctx.scale ** se * ctx.ppm;
    if (px < st.minPx) return false;
  }
  return true;
}

/** Particle count of a stage in this context (before pool refusals). */
export function stageCount(st: StageSpec, ctx: SpawnCtx, rng: Rng): number {
  const ce = st.scale?.count ?? DEFAULT_SCALE.count;
  const far = st.farCount ?? 1;
  const keep = far + (1 - far) * Math.min(1, Math.max(0, ctx.detail));
  const smoke = st.smoky ? Math.min(1, ctx.smoke) : 1;
  const n = pick(rng, st.count) * ctx.scale ** ce * keep * smoke * ctx.budget;
  // Stochastic rounding keeps small fractional counts unbiased.
  const whole = Math.floor(n);
  return whole + (rng.next() < n - whole ? 1 : 0);
}

/** Lifetime band of a stage. */
export function stageBand(st: StageSpec): BandId {
  return st.band ?? (st.life[1] > LONG_LIFE_S ? 'long' : 'short');
}

/**
 * Write one stage's particles into `sink`, `n` of them, starting at (ox, oy, oz) with an extra
 * delay `baseDelay`. Returns how many the sink accepted.
 */
function emitStage(st: StageSpec, ctx: SpawnCtx, rng: Rng, sink: SpawnSink, n: number, ox: number, oy: number, oz: number, baseDelay: number): number {
  const s = Math.max(0.05, ctx.scale);
  const sc = st.scale ?? {};
  const kPos = s ** (sc.pos ?? DEFAULT_SCALE.pos);
  const kSpeed = s ** (sc.speed ?? DEFAULT_SCALE.speed);
  const kSize = s ** (sc.size ?? DEFAULT_SCALE.size);
  let kLife = s ** (sc.life ?? DEFAULT_SCALE.life);
  if (st.smoky) kLife *= 1 + (ctx.smoke - 1) * SMOKE_LIFE_K;
  if (ctx.tier >= 2 && st.pool === 'smoke') kLife *= LOW_TIER_LIFE;
  const band = stageBand(st);
  const alphaK = st.smoky ? Math.min(1, 0.4 + 0.6 * ctx.smoke) : 1;
  let accepted = 0;
  for (let i = 0; i < n; i++) {
    shapeOffset(rng, st.shape, pick(rng, st.radius ?? [0, 0]) * kPos, _p0);
    const lift = pick(rng, st.lift ?? [0, 0]) * kPos;
    const ahead = pick(rng, st.ahead ?? [0, 0]) * kPos;
    _p0.x += ox + ctx.fx * ahead;
    _p0.y += oy + lift + ctx.fy * ahead;
    _p0.z += oz + ctx.fz * ahead;
    // Direction.
    const axis = st.axis ?? 'up';
    const cone = st.cone ?? [0, 180];
    if (axis === 'radial') {
      // Horizontal heading at random, elevation within the cone range (deg above the horizon).
      const phi = rng.next() * Math.PI * 2;
      const el = pick(rng, cone) * DEG;
      _d.x = Math.cos(phi) * Math.cos(el);
      _d.y = Math.sin(el);
      _d.z = Math.sin(phi) * Math.cos(el);
    } else {
      _pl.x = axis === 'dir' ? ctx.fx : 0;
      _pl.y = axis === 'dir' ? ctx.fy : 1;
      _pl.z = axis === 'dir' ? ctx.fz : 0;
      coneDir(rng, _pl, cone[0], cone[1], _d);
    }
    const sp0 = pick(rng, st.speed) * kSpeed;
    const dx = _d.x, dy = _d.y, dz = _d.z;
    const px = _p0.x, py = _p0.y, pz = _p0.z;
    const ch = st.chain;
    const links = ch ? Math.max(1, Math.round(ch.links)) : 1;
    const delay0 = baseDelay + pick(rng, st.delay ?? [0, 0]);
    const tip = ch ? pickColor(rng, ch.tipColor) : null;
    for (let k = 0; k < links; k++) {
      // Link k of a finger (k 0 = tip): slower, fatter, darker toward the root.
      const f = links > 1 ? k / (links - 1) : 0;
      const sp = ch ? sp0 * (1 + (ch.rootSpeed - 1) * f) : sp0;
      const sizeK = ch ? ch.tipSize + (1 - ch.tipSize) * f : 1;
      _p0.x = px; _p0.y = py; _p0.z = pz;
      _v0.x = dx * sp;
      _v0.y = dy * sp;
      _v0.z = dz * sp;
      const life = Math.max(0.02, pick(rng, st.life) * kLife);
      const delay = delay0 + (ch?.linkDelay ?? 0) * k;
      const drag = pick(rng, st.drag ?? [0, 0]);
      const grav = st.grav ?? 0;
      const wind = st.wind ?? 0;
      const root = pickColor(rng, st.color0);
      const c0: Rgb = tip ? [tip[0] + (root[0] - tip[0]) * f, tip[1] + (root[1] - tip[1]) * f, tip[2] + (root[2] - tip[2]) * f] : root;
      const c1 = st.color1 ? pickColor(rng, st.color1) : c0;
      const j = st.jitter ? 1 + (rng.next() * 2 - 1) * st.jitter : 1;
      rec[REC.px] = _p0.x; rec[REC.py] = _p0.y; rec[REC.pz] = _p0.z; rec[REC.t0] = ctx.now + delay;
      rec[REC.vx] = _v0.x; rec[REC.vy] = _v0.y; rec[REC.vz] = _v0.z; rec[REC.life] = life;
      rec[REC.drag] = drag; rec[REC.grav] = grav; rec[REC.wind] = wind; rec[REC.turb] = pick(rng, st.turb ?? [0, 0]) * kPos;
      rec[REC.size0] = pick(rng, st.size0) * kSize * sizeK; rec[REC.size1] = pick(rng, st.size1) * kSize * sizeK;
      rec[REC.rot] = st.upright ? UPRIGHT + (rng.next() < 0.5 ? 0 : 1) : rng.next() * Math.PI * 2;
      rec[REC.spin] = pick(rng, st.spin ?? [0, 0]) * (rng.next() < 0.5 ? -1 : 1);
      rec[REC.r0] = c0[0] * j; rec[REC.g0] = c0[1] * j; rec[REC.b0] = c0[2] * j; rec[REC.alpha] = pick(rng, st.alpha) * alphaK;
      rec[REC.r1] = c1[0] * j; rec[REC.g1] = c1[1] * j; rec[REC.b1] = c1[2] * j; rec[REC.colT] = Math.max(1e-3, st.colT ?? life);
      rec[REC.fadeIn] = st.fadeIn ?? 0; rec[REC.fadeOut] = st.fadeOut ?? 1;
      rec[REC.frame] = (st.variant ?? 0) + rng.next() * 0.999;
      if (st.frames && st.pool === 'smoke') {
        // Play frames[0]..frames[1] of the variant once over the life (aux = fps, set below).
        const n = ATLAS.smoke.frames;
        const f0 = Math.min(0.99, st.frames[0] + (rng.next() - 0.5) * 0.04);
        rec[REC.frame] = (st.variant ?? 0) + f0;
        _fps = (st.frames[1] * n - f0 * n) / life;
      } else _fps = st.fps ?? 0;
      rec[REC.heat] = st.pool === 'smoke' && st.heat ? packHeat(st.heat, st.heatS ?? 1) : st.heat ?? 0;
      rec[REC.aux] = st.pool === 'smoke' || st.pool === 'fire' ? _fps : pick(rng, st.aux ?? [0, 0]) * (st.pool === 'debris' ? kSize : 1);
      rec[REC.grow] = (st.grow ?? 1) * (st.nearOnly && st.pool === 'smoke' ? -1 : 1);
      rec[REC.add] = st.add ?? 0;
      let land = NEVER;
      if (st.land) {
        const t = landingTime(_p0, _v0, { drag, grav, wind }, ctx.wind, ctx.ground);
        if (Number.isFinite(t)) land = t;
      }
      rec[REC.land] = land;
      if (sink.spawn(st.pool, band, rec)) accepted++;
      if (st.onLand && land < NEVER && land < life && stageActive(st.onLand, ctx)) {
        positionAt(_p0, _v0, { drag, grav, wind }, ctx.wind, land, _pl);
        const lx = _pl.x, ly = _pl.y, lz = _pl.z;
        const child = stageCount(st.onLand, ctx, rng);
        // Child stages consume the shared scratch record: emit after this particle is written.
        emitStage(st.onLand, ctx, rng, sink, child, lx, ly, lz, delay + land);
      }
    }
  }
  return accepted;
}

/** Expand every active stage of `recipe` at the context's event point. Returns particles accepted. */
export function expandRecipe(recipe: Recipe, ctx: SpawnCtx, rng: Rng, sink: SpawnSink): number {
  let n = 0;
  for (const st of recipe.stages) {
    if (!stageActive(st, ctx)) continue;
    const count = stageCount(st, ctx, rng);
    if (count > 0) n += emitStage(st, ctx, rng, sink, count, ctx.x, ctx.y, ctx.z, 0);
  }
  return n;
}
