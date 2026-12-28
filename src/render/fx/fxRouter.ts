import * as THREE from 'three';
import { decayShake } from './shake';
import type { FxEvent, Projectile } from '../../sim/types';
import type { Terrain } from '../../sim/terrain';
import type { FireLights } from '../fireLights';
import { bandRamp } from '../post/postSettings';
import { isTorpedo } from '../../sim/naval/navalFire';
import { isMissile, missileAt, missileSize } from '../missiles';
import { muzzleShift } from '../unitModels';
import type { ScarSink } from './decals';
import { BattleSmoke } from './battleSmoke';
import { EventSpawner } from './eventQueue';
import { FX_MARKS_ON, fxMarks } from './fxMarks';
import { ChimneyLayer } from './chimneyLayer';
import { FxSystem } from './fxSystem';
import { NEVER, REC, REC_FLOATS } from './layout';
import { burstScale, planExplosion, planMuzzle, SKY_M, tracerLook, type BlastKind, type Surface } from './ordnance';
import { HOT } from './recipes/palette';
import type { TrailLook } from './ribbons';
import { eventSeed, hashFinal, hashMix, makeRng, strCode } from './rng';
import { HazeField, Streams, STREAM } from './streams';
import { shadowSpot, TOWN, TownFires, type PutOutCounts, type TownSite } from './towns';
import { TOWN_COLUMN_WIND } from './battleLook';
import { waterHitAt } from './waterHit';

/** Spawn-time level of detail: full detail from this ppm, overview detail below `detailOff`. */
const LOD = {
  detailOff: 0.9,
  detailFull: 3,
  /** Events farther than this many view extents from the view centre keep only lasting smoke. */
  farExtents: 1.5,
  farMinLife: 6,
} as const;

/** Shell flight visuals (per frame: a hot head streak; behind it a smoke trail). */
const SHELL = {
  mortar: { width: 0.3, stretch: 0.012 },
  howitzer: { width: 0.45, stretch: 0.016 },
  rail: { width: 1, stretch: 0.02 },
  /** A rocket of a salvo, its motor burning. */
  salvo: { width: 0.7, stretch: 0.03 },
  missile: { width: 2.6, stretch: 0.05 },
  ap: { width: 0.2, stretch: 0.03 },
  /** The head gets brighter as the shell plunges (the "incoming" streak). */
  plungeGain: 0.8,
} as const;

const RAIL_WEAPONS: ReadonlySet<string> = new Set(['rail_light', 'rail_heavy', 'rail_super']);

const TRAIL_MORTAR: TrailLook = { width: 0.5, grow: 1.1, life: 2.2, alpha: 0.18, spacing: 5, maxGap: 0.05, rise: 0.25, wind: 0.6 };
const TRAIL_HOWITZER: TrailLook = { width: 0.7, grow: 1.4, life: 3, alpha: 0.2, spacing: 7, maxGap: 0.05, rise: 0.25, wind: 0.6 };
const TRAIL_AP: TrailLook = { width: 0.25, grow: 0.9, life: 0.9, alpha: 0.22, spacing: 8, maxGap: 0.04, rise: 0.1, wind: 0.4 };
/** Stage E: an infantry rocket burns all the way: a short, thick white trail that hangs over the ground it crossed (at most 25 segments a rocket). */
const TRAIL_ROCKET: TrailLook = { width: 1.7, grow: 2, life: 3.2, alpha: 0.9, spacing: 3.5, maxGap: 0.05, rise: 0.3, wind: 0.6 };

/** ... and one of a salvo: its motor burns for the first SALVO_BURN_S of the flight, then only a thread is left (a battery has up to 108 of them in the air at once; their way is nearly straight: long segments). */
const TRAIL_SALVO: TrailLook = { width: 1.3, grow: 2.2, life: 5, alpha: 0.7, spacing: 8, maxGap: 0.08, rise: 0.3, wind: 0.6 };
const TRAIL_COAST: TrailLook = { width: 0.6, grow: 1.2, life: 2.4, alpha: 0.28, spacing: 17, maxGap: 0.15, rise: 0.25, wind: 0.6 };
/** A torpedo just under the water: a white line of bubbles that spreads and fades. */
const TRAIL_TORPEDO: TrailLook = { width: 1.1, grow: 0.5, life: 7, alpha: 0.85, spacing: 5, maxGap: 0.3, rise: 0, wind: 0 };
const SALVO_BURN_S = 2.2;
/** The ballistic missile: a thick white column as long as its motor burns, that stands over the field for a while. */
const TRAIL_MISSILE: TrailLook = { width: 4.2, grow: 3.2, life: 16, alpha: 0.95, spacing: 9, maxGap: 0.08, rise: 0.2, wind: 0.5 };
const TRAIL_TACTICAL: TrailLook = { ...TRAIL_MISSILE, width: 2.4, grow: 2.4, life: 9, spacing: 12 };
/** ... its motor burns so long (s), a small one's that share of it. */
const MISSILE_BURN_S = 13;
/** Round a missile's burst: smaller ones, thrown out to this share of its radius, over so many seconds. */
const MISSILE_BURSTS = { n: 12, out: 0.62, overS: 0.5, scale: 1.5 } as const;

/** Track dust rises this far behind a vehicle's centre (m); work-site splashes per second. */
const TRACK_BACK_M = 4.5;
const WORK_SITE_RATE = 4;

/** Cast shadows: plume height and radius per unit of ordnance scale, darkness and life (s). */
const PLUME_SHADOW = { height: 16, radius: 12, dark: 0.65, life: 6, minScale: 0.35 } as const;
/** A burning wreck's smoke column throws a long shadow while it burns. */
const COLUMN_SHADOW = { height: 26, radius: 9, dark: 0.5, life: 70 } as const;
/** Explosion light: a fraction of the blast radius and a short life (the flash is 2-3 frames). */
const FLASH_LIGHT = { radiusK: 0.5, life: 0.1 } as const;
/** Below this zoom (ppm) impacts feed the battlefield haze this many times faster. */
const HAZE_LOW_PPM = 1.6;
const HAZE_LOW_PPM_GAIN = 2;
/** Longest shadow offset from its caster (m), for a sun near the horizon. */
const SHADOW_MAX_OFFSET = 40;
/** Fraction of the plume height whose shadow the blob is centred on. */
const SHADOW_HEIGHT_K = 0.6;

/** Wreck stream sits on the hull (m above the ground). */
const WRECK_LIFT = 4.2;
/** Vehicle hits are guessed from a vehicle standing within this distance of an AP burst. */
export const VEHICLE_HIT_M = 3.5;

const KIND_CODE: Record<FxEvent['t'], number> = { muzzle: 1, tracer: 2, explosion: 3, death: 4, ricochet: 5, flak: 6 };
const rec = new Float32Array(REC_FLOATS);
const _at = new THREE.Vector3();
const _way = new THREE.Vector3();

/** What the renderer tells the effects about the view each frame. */
export interface FxView {
  ppm: number;
  cx: number;
  cz: number;
  /** Half extent of the view on the ground (m). */
  ext: number;
}

/**
 * Turns the simulation's effect events into recipe spawns: decides the surface hit, the
 * ordnance scale, level of detail and seeds; runs the streams (wrecks, ground fires, smoulder),
 * town fires and battlefield haze; draws shells in flight and tracers; feeds the fire lights and
 * camera shake. Purely cosmetic: reads the sim, never writes it.
 */
export class FxRouter {
  readonly sys: FxSystem;
  readonly group: THREE.Group;
  private readonly streams = new Streams();
  private readonly haze = new HazeField();
  private readonly towns = new TownFires();
  private tierK = 0;
  private siteAcc = 0;
  terrain: Terrain | null = null;
  /** Is a vehicle standing within `r` m of (x, z)? (vehicle hits; set by the renderer). */
  vehicleNear: ((x: number, z: number, r: number) => boolean) | null = null;
  fireLights: FireLights | null = null;
  /**
   * 5.0 ground: the persistent scar map takes the lasting marks (craters, burnt ground under
   * wrecks); null leaves them to the decal ring buffer (`?ground=off`).
   */
  scars: (ScarSink & { scorch(x: number, z: number, radius: number, soot: number, churn: number, seed: number): void }) | null = null;
  smokeScale = 1;
  /** 6.0 auto-quality relief (quality.ts GOVERNOR.relief): a factor on the player's smoke amount. */
  smokeRelief = 1;
  reducedMotion = false;
  shake = 0;
  /** Real-time clock (ms) the shake decays on while the war is paused (tests inject one). */
  clock: () => number = () => performance.now();
  private lastUpdateAt = -1;
  /** CSS pixels per metre (set by the renderer). */
  pxPerM = 3;
  readonly view: FxView = { ppm: 3, cx: 0, cz: 0, ext: 300 };
  /** `?fx=off`: nothing is spawned (A/B perf runs measure the effects against this). */
  enabled = true;
  /** Big gun fired at (x, z): lets unit views kick the turret back. */
  onBigMuzzle: ((x: number, z: number) => void) | null = null;

  /** House chimney smoke (chimneyLayer.ts): `chimneys.source` = the buildings' pots, `enabled` = not `?chimneys=off`. */
  readonly chimneys: ChimneyLayer;
  /** Battle smoke look switch and coverage budget (battleSmoke.ts). */
  readonly battle: BattleSmoke;
  /** Snapshot events spawned over the frames within a budget (eventQueue.ts); `spawner.enabled = false` spawns at once. */
  readonly spawner: EventSpawner<FxEvent>;
  /** Effect time the current queued event arrived at (null: now). */
  spawnAt: number | null = null;
  private markMs = 0;
  private markArrived = false;

  /** The height to draw what is up there (airHeight.ts): the aircraft are drawn lower from near by, and the fire at them follows. */
  skyY: (x: number, y: number, z: number) => number = (_, y) => y;

  constructor(readonly heightAt: (x: number, z: number) => number, soft: boolean) {
    this.sys = new FxSystem(heightAt, soft);
    this.group = this.sys.group;
    this.chimneys = new ChimneyLayer(this.sys);
    this.battle = new BattleSmoke(this.sys, this.towns, this.streams, this.chimneys);
    this.spawner = new EventSpawner<FxEvent>(this);
  }

  /** The effect time spawns are stamped with: the queued event's arrival time while it is spawned. */
  private get tNow(): number {
    return this.spawnAt ?? this.sys.now;
  }

  get detail(): number {
    return this.tierK;
  }

  /** Render quality tier (0 high, 1 medium, 2 low). */
  set detail(v: number) {
    this.tierK = v;
    this.sys.tier = v;
  }

  setTowns(sites: readonly TownSite[]): void {
    this.towns.setSites(sites);
  }

  /** Shelling at (x, z) with blast radius r heats the settlements it falls in (lab, tests). */
  heatTowns(x: number, z: number, r: number): void {
    this.towns.addHeat(x, z, r);
  }

  /** Point the shared spawn context at (x, y, z) with ordnance scale `scale` and forward axis f. */
  private at(x: number, y: number, z: number, scale: number, fx = 1, fy = 0, fz = 0, now = this.tNow): void {
    const c = this.sys.ctx;
    const v = this.view;
    c.x = x; c.y = y; c.z = z; c.scale = scale; c.fx = fx; c.fy = fy; c.fz = fz; c.now = now;
    c.ppm = v.ppm;
    c.detail = bandRamp(v.ppm, LOD.detailOff, LOD.detailFull);
    c.smoke = this.smokeScale * this.smokeRelief;
    c.budget = 1;
    c.minLife = Math.hypot(x - v.cx, z - v.cz) > v.ext * LOD.farExtents ? LOD.farMinLife : 0;
  }

  /** Spawn a recipe directly (lab, streams). */
  fire(recipe: string, x: number, y: number, z: number, scale: number, seed: number, dir = 0, elev = 0): number {
    if (!this.enabled) return 0;
    this.at(x, y, z, scale, Math.cos(dir) * Math.cos(elev), Math.sin(elev), Math.sin(dir) * Math.cos(elev));
    this.battle.gate(recipe, scale, x, z);
    return this.sys.emit(recipe, seed);
  }

  /** Handle this frame's events (`tick` = the sim tick they were emitted on; seeds). */
  handleAll(events: readonly FxEvent[], tick: number): void {
    if (!this.enabled) return;
    const t0 = FX_MARKS_ON ? performance.now() : 0;
    this.spawner.handleAll(events, tick);
    if (FX_MARKS_ON) {
      this.markMs += performance.now() - t0;
      this.markArrived ||= events.length > 0;
    }
  }

  handle(e: FxEvent, tick: number, index: number): void {
    const p = e.t === 'tracer' ? e.from : e.pos;
    const seed = eventSeed(tick, index, p.x, p.y, p.z, KIND_CODE[e.t]);
    switch (e.t) {
      case 'muzzle': this.muzzle(e.pos.x, e.pos.y, e.pos.z, e.dir, e.big, e.weapon, seed); break;
      case 'tracer': this.tracer(e.from, e.to, e.weapon, e.hit, seed); break;
      case 'explosion': this.explosion(e.pos.x, e.pos.y, e.pos.z, e.radius, e.kind, seed, burstScale(e.radius, e.burst)); break;
      case 'flak': this.fire('impact.flak', e.pos.x, this.skyY(e.pos.x, e.pos.y, e.pos.z), e.pos.z, 1, seed); break;
      case 'ricochet':
        this.fire('impact.ricochet', e.pos.x, e.pos.y, e.pos.z, 1, seed);
        break;
      case 'death':
        if (e.vehicle) this.vehicleKill(e.pos.x, e.pos.z, seed);
        else this.fire('infantry.down', e.pos.x, this.heightAt(e.pos.x, e.pos.z), e.pos.z, 1, seed);
        break;
    }
  }

  private muzzle(x0: number, y0: number, z0: number, dir: number, big: boolean, weapon: string, seed: number): void {
    const plan = planMuzzle(weapon, big);
    let x = x0;
    let y = y0;
    let z = z0;
    if (big) {
      // Flash at the visible (scaled-up) barrel tip; recoil is keyed to the unit's sim position.
      const sh = muzzleShift(weapon);
      if (sh) {
        x += Math.cos(dir) * sh[0];
        y += sh[1];
        z += Math.sin(dir) * sh[0];
      }
      this.onBigMuzzle?.(x0, z0);
    }
    this.fire(plan.recipe, x, y, z, plan.scale ?? 1, seed, dir, plan.elevation);
    if (plan.dust) {
      const g = this.heightAt(x, z);
      if (y - g < 6 || plan.scale) this.fire('muzzle.dust', x, g, z, plan.scale ?? 1, hashFinal(hashMix(seed, 1)), dir, 0);
    }
    if (plan.light) this.fireLights?.muzzle(x, y, z);
  }

  private tracer(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }, weapon: string, hit: boolean, seed: number): void {
    const look = tracerLook(weapon);
    const dx = b.x - a.x;
    const ay = this.skyY(a.x, a.y, a.z);
    const dy = this.skyY(b.x, b.y, b.z) - ay;
    const dz = b.z - a.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 1) return;
    const life = dist / look.speed;
    const k = look.speed / dist;
    const now = this.tNow;
    rec.fill(0);
    rec[REC.px] = a.x; rec[REC.py] = ay; rec[REC.pz] = a.z; rec[REC.t0] = now;
    rec[REC.vx] = dx * k; rec[REC.vy] = dy * k; rec[REC.vz] = dz * k; rec[REC.life] = life;
    rec[REC.size0] = rec[REC.size1] = look.width;
    const c = look.color === 'mg' ? HOT.tracerMg : HOT.tracerRifle;
    rec[REC.r0] = rec[REC.r1] = c[0]; rec[REC.g0] = rec[REC.g1] = c[1]; rec[REC.b0] = rec[REC.b1] = c[2];
    rec[REC.alpha] = look.alpha; rec[REC.colT] = 1; rec[REC.land] = NEVER; rec[REC.fadeOut] = 0.3;
    rec[REC.aux] = look.stretch; rec[REC.grow] = 1; rec[REC.add] = 1;
    this.sys.spawn('streak', 'short', rec);
    // (fire at an aircraft that misses goes on into the sky)
    if (!hit && b.y < this.heightAt(b.x, b.z) + SKY_M) {
      // A miss into a river throws a small splash, not a dirt puff (5.0 water).
      const w = this.terrain ? waterHitAt(this.terrain, this.heightAt, b.x, b.z) : NaN;
      this.at(b.x, Number.isNaN(w) ? this.heightAt(b.x, b.z) : w, b.z, 0.1, 1, 0, 0, now + life);
      this.sys.emit(Number.isNaN(w) ? 'impact.small' : 'impact.splash', seed);
    }
  }

  /** The surface under an explosion. */
  private surface(x: number, y: number, z: number, kind: BlastKind): Surface {
    const t = this.terrain;
    if (t) {
      const bh = t.buildingH(x, z);
      // Open water only: eased dry banks and bridge decks keep their ground bursts (5.0 water).
      if (bh <= 0 && !Number.isNaN(waterHitAt(t, this.heightAt, x, z, y))) return 'water';
      if (bh > 0) return 'building';
    }
    if (kind === 'ap' && this.vehicleNear?.(x, z, VEHICLE_HIT_M)) return 'vehicle';
    return 'ground';
  }

  private explosion(x: number, y: number, z: number, radius: number, kind: BlastKind, seed: number, size = 1): void {
    const ground = this.heightAt(x, z);
    const lift = y - ground;
    const surface = this.surface(x, y, z, kind);
    const plan = planExplosion(radius, kind, surface, lift);
    const up = this.skyY(x, y, z); // (an aircraft shot down bursts where it is drawn)
    let oy = plan.at === 'ground' ? ground : up;
    if (plan.recipe === 'impact.water' && this.terrain) {
      const t = this.terrain;
      const i = Math.min(t.nx - 1, Math.max(0, Math.round(x / t.cell)));
      const j = Math.min(t.nz - 1, Math.max(0, Math.round(z / t.cell)));
      oy = t.waterSurface[j * t.nx + i];
    }
    // `size`: flash, smoke and dust as wide as the blast; scars, town fires and shake keep the ordnance's own.
    this.fire(plan.recipe, x, oy, z, plan.scale * size, seed);
    if (plan.recipe === 'impact.missile') this.missileBursts(x, z, radius * size, seed);
    if (plan.scar) (this.scars ?? this.sys.decals).stamp(x, z, plan.scar.radius, plan.scar.soot, plan.scar.earth, seed);
    if (plan.light > 0) this.fireLights?.explosion(x, up, z, plan.light * size * FLASH_LIGHT.radiusK, FLASH_LIGHT.life);
    if (plan.recipe === 'impact.ground' && plan.scale >= PLUME_SHADOW.minScale) {
      const s = plan.scale * size;
      this.castShadow(x, z, PLUME_SHADOW.height * s, PLUME_SHADOW.radius * s, PLUME_SHADOW.dark, PLUME_SHADOW.life, seed);
    }
    if (plan.townHeat > 0) this.towns.addHeat(x, z, plan.townHeat);
    if (plan.shake > 0 && !this.reducedMotion) this.shake = Math.max(this.shake, plan.shake);
    const now = this.tNow;
    if (plan.haze > 0) {
      // From above, single impacts read as specks: merge their dust into the haze sooner.
      const mass = plan.haze * (this.view.ppm < HAZE_LOW_PPM ? HAZE_LOW_PPM_GAIN : 1);
      const puff = this.haze.add(x, z, mass, now);
      if (puff) this.fire('haze', puff.x, this.heightAt(puff.x, puff.z), puff.z, Math.min(2, puff.mass / 2.5), hashFinal(hashMix(seed, 7)));
    }
    const rng = makeRng(hashFinal(hashMix(seed, 3)));
    if (rng.next() < plan.groundFire) this.streams.add('groundFire', x + rng.range(-1, 1), ground, z + rng.range(-1, 1), now, rng.range(8, 22), seed);
    else if (rng.next() < plan.smoulder) this.streams.add('smoulder', x, ground, z, now, rng.range(10, 25), seed);
  }

  /** The ground all round a missile's burst goes up with it: its circle is seen for what it is. */
  private missileBursts(x: number, z: number, radius: number, seed: number): void {
    const b = MISSILE_BURSTS;
    const rng = makeRng(hashFinal(hashMix(seed, 11)));
    for (let i = 0; i < b.n; i++) {
      const a = (i / b.n) * Math.PI * 2 + rng.range(-0.2, 0.2);
      const r = radius * b.out * (i % 2 ? 1 : 0.5) * rng.range(0.85, 1.1);
      const px = x + Math.cos(a) * r;
      const pz = z + Math.sin(a) * r;
      this.at(px, this.heightAt(px, pz), pz, b.scale * rng.range(0.8, 1.1), 1, 0, 0, this.tNow + 0.06 + (r / radius) * b.overS);
      this.sys.emit('impact.ground', hashFinal(hashMix(seed, 20 + i)));
      if (i % 3 === 0) this.streams.add('groundFire', px, this.heightAt(px, pz), pz, this.tNow, rng.range(15, 35), seed + i);
    }
  }

  private vehicleKill(x: number, z: number, seed: number): void {
    const g = this.heightAt(x, z);
    this.fire('vehicle.kill', x, g + 1, z, 1, seed);
    if (this.scars) this.scars.scorch(x, z, 4.5, 0.9, 0.3, seed);
    else this.sys.decals.stamp(x, z, 4.5, 0.9, 0.3, seed);
    this.streams.add('wreck', x, g + WRECK_LIFT, z, this.tNow, STREAM.wreck.life, seed);
    this.fireLights?.explosion(x, g + 1, z, 6);
    this.castShadow(x, z, COLUMN_SHADOW.height, COLUMN_SHADOW.radius, COLUMN_SHADOW.dark, COLUMN_SHADOW.life, seed);
    // Fixed (4.x bug): a vehicle death used to shake the camera even with screen shake off.
    if (!this.reducedMotion) this.shake = Math.max(this.shake, 0.3);
  }

  /** A soft shadow blob on the ground for a plume of height `h`, thrown away from the sun. */
  private castShadow(x: number, z: number, h: number, radius: number, dark: number, life: number, seed: number): void {
    const L = this.sys.light;
    if (!L) return;
    const d = L.sunDir;
    const horiz = Math.hypot(d.x, d.z) || 1;
    // The blob sits under the plume's middle-to-upper part: most of a plume's shadow falls there.
    const off = Math.min(SHADOW_MAX_OFFSET, (h * SHADOW_HEIGHT_K * horiz) / Math.max(0.15, d.y));
    this.sys.shadows.stamp(x - (d.x / horiz) * off, z - (d.z / horiz) * off, radius, dark, life, seed);
  }

  /**
   * Shells in flight (interpolated): a hot head streak each frame, brighter on the plunge, and
   * a smoke trail; AP shot a bright short streak and a faint trail.
   */
  syncProjectiles(list: readonly Projectile[], alpha: number, dt: number): void {
    const tp = FX_MARKS_ON ? performance.now() : 0;
    const trails = this.sys.trails;
    trails.begin();
    if (!this.enabled) list = [];
    const now = this.sys.now;
    // Each head lives just past the next frame's clock so it is drawn exactly once.
    const life = Math.max(1 / 240, dt * 1.02);
    for (const p of list) {
      if (isMissile(p)) { this.missile(p, alpha, dt, life); continue; }
      if (isTorpedo(p)) { trails.track(p.id, p.prev.x + (p.pos.x - p.prev.x) * alpha, p.pos.y + 0.35, p.prev.z + (p.pos.z - p.prev.z) * alpha, TRAIL_TORPEDO, p.id); continue; }
      const x = p.prev.x + (p.pos.x - p.prev.x) * alpha;
      const y = p.prev.y + (p.pos.y - p.prev.y) * alpha;
      const z = p.prev.z + (p.pos.z - p.prev.z) * alpha;
      const shell = p.kind === 'shell';
      const howitzer = shell && p.weapon?.id === 'howitzer_shell';
      const salvo = p.weapon?.id === 'salvo_rocket';
      const burns = salvo && p.age < SALVO_BURN_S;
      const rail = shell && RAIL_WEAPONS.has(p.weapon?.id ?? '');
      const look = !shell ? SHELL.ap : rail ? SHELL.rail : burns ? SHELL.salvo : howitzer ? SHELL.howitzer : SHELL.mortar;
      const sp = Math.hypot(p.vel.x, p.vel.y, p.vel.z) || 1;
      const plunge = shell && p.vel.y < 0 ? Math.min(1, (-p.vel.y / sp) * 1.4) : 0;
      const gain = 1 + SHELL.plungeGain * plunge;
      rec.fill(0);
      // The clock moves on by dt before this is drawn, and the head flies on with it: put it that much back, so it is at the shell.
      rec[REC.px] = x - p.vel.x * dt; rec[REC.py] = y - p.vel.y * dt; rec[REC.pz] = z - p.vel.z * dt; rec[REC.t0] = now;
      rec[REC.vx] = p.vel.x; rec[REC.vy] = p.vel.y; rec[REC.vz] = p.vel.z; rec[REC.life] = life;
      rec[REC.size0] = rec[REC.size1] = look.width * (burns ? 0.8 + 0.4 * Math.abs(Math.sin(p.age * 53 + p.id)) : 1);
      const c = shell ? HOT.shellHead : HOT.tracerAp;
      rec[REC.r0] = rec[REC.r1] = c[0] * gain; rec[REC.g0] = rec[REC.g1] = c[1] * gain; rec[REC.b0] = rec[REC.b1] = c[2] * gain;
      rec[REC.alpha] = 1; rec[REC.colT] = 1; rec[REC.land] = NEVER; rec[REC.fadeOut] = 0;
      rec[REC.aux] = look.stretch * (1 + plunge); rec[REC.grow] = 1; rec[REC.add] = 1;
      if (dt > 0) this.sys.spawn('streak', 'short', rec); // (paused: the last one stays, more would pile up on it)
      if (this.smokeScale > 0) trails.track(p.id, x, y, z, !shell ? (p.weapon?.id === 'rocket_launcher' ? TRAIL_ROCKET : TRAIL_AP) : burns ? TRAIL_SALVO : salvo ? TRAIL_COAST : howitzer || rail ? TRAIL_HOWITZER : TRAIL_MORTAR, p.id);
    }
    trails.end();
    if (FX_MARKS_ON) this.markMs += performance.now() - tp;
  }

  /** A missile in flight: the flame at its tail and its column of smoke while the motor burns; coming down, a glowing point. */
  private missile(p: Projectile, alpha: number, dt: number, life: number): void {
    missileAt(p, alpha, 0.05, _at, _way);
    const size = missileSize(p);
    const burns = p.age < MISSILE_BURN_S * size;
    const falls = p.vel.y < 0 ? Math.min(1, -p.vel.y / 120) : 0;
    if (dt <= 0 || (!burns && falls <= 0)) return;
    const c = HOT.shellHead;
    const k = burns ? 1 : falls;
    const flick = 0.85 + 0.3 * Math.abs(Math.sin(p.age * 47));
    rec.fill(0);
    const v = burns ? 150 * flick : Math.hypot(p.vel.x, p.vel.y, p.vel.z);
    rec[REC.px] = _at.x - _way.x * v * dt; rec[REC.py] = _at.y - _way.y * v * dt; rec[REC.pz] = _at.z - _way.z * v * dt; rec[REC.t0] = this.sys.now;
    rec[REC.vx] = _way.x * v; rec[REC.vy] = _way.y * v; rec[REC.vz] = _way.z * v; rec[REC.life] = life;
    rec[REC.size0] = rec[REC.size1] = size * SHELL.missile.width * (burns ? flick : 0.7);
    rec[REC.r0] = rec[REC.r1] = c[0] * k * 1.4; rec[REC.g0] = rec[REC.g1] = c[1] * k * 1.2; rec[REC.b0] = rec[REC.b1] = c[2] * k;
    rec[REC.alpha] = 1; rec[REC.colT] = 1; rec[REC.land] = NEVER; rec[REC.fadeOut] = 0;
    rec[REC.aux] = SHELL.missile.stretch; rec[REC.grow] = 1; rec[REC.add] = 1;
    this.sys.spawn('streak', 'short', rec);
    if (burns) {
      // the white core of the flame
      rec[REC.size0] = rec[REC.size1] = size * SHELL.missile.width * 0.42 * flick;
      rec[REC.aux] = SHELL.missile.stretch * 0.55;
      rec[REC.b0] = rec[REC.b1] = c[0] * 1.1; rec[REC.g0] = rec[REC.g1] = c[0] * 1.25;
      this.sys.spawn('streak', 'short', rec);
    }
    if (burns && this.smokeScale > 0) this.sys.trails.track(p.id, _at.x, _at.y, _at.z, size < 1 ? TRAIL_TACTICAL : TRAIL_MISSILE, p.id);
  }

  /**
   * Stills only: hold building `k` (world.terrain.buildings index) burnt through with its flames and
   * column until cleared with null. Debug surface: `window.__game.renderer.effects.debugBurnHold(k)`.
   */
  debugBurnHold(k: number | null): void {
    this.towns.debugHold(k);
  }

  /** The game clock (world time, s), once a frame: town fires' minimum burn and escalation run on it. */
  setGameTime(t: number): void {
    this.towns.setGameTime(t);
  }

  /** Why burning buildings went out so far (evicted / cooled / collapsed / look), for the duration probe. */
  get burnPutOuts(): Readonly<PutOutCounts> {
    return this.towns.putOuts;
  }

  /** Advance streams, towns and the effect clock; upload and refresh uniforms. */
  update(dt: number, camera: THREE.Camera, bufferHeight: number): void {
    const tm = FX_MARKS_ON ? performance.now() : 0;
    this.spawner.drain();
    const now = this.sys.now;
    if (!this.enabled) this.streams.clear();
    this.streams.update(now, dt, (recipe, x, y, z, k, seed) => {
      this.fire(recipe, x, y, z, Math.max(0.2, k), seed);
    }, (x, y, z, k) => this.fireLights?.fire(x, y, z, k));
    this.towns.update(dt, (recipe, x, y, z, heat, seed) => {
      this.fire(recipe, x, y, z, Math.min(1.5, 0.5 + heat * 0.25), seed);
    }, (x, y, z, k) => this.fireLights?.fire(x, y, z, k), (x, z, h, seed) => {
      // A burning building's column: a soft blob under its middle part, downwind, then thrown away from the sun.
      const p = shadowSpot(x, z, this.sys.u.uWind.value, TOWN_COLUMN_WIND);
      this.castShadow(p.x, p.z, h, TOWN.shadowRadius, TOWN.shadowDark, TOWN.shadowLife, seed);
    });
    const v = this.view;
    this.battle.frame(v.cx, v.cz, v.ext, v.ppm, bufferHeight * bufferHeight * ((camera as THREE.PerspectiveCamera).aspect || 16 / 9));
    this.chimneys.update(this.enabled, { now, dt, ppm: v.ppm, tier: this.tierK, smoke: this.smokeScale * this.smokeRelief });
    this.sys.update(dt, camera, bufferHeight, this.view.ppm);
    const wall = this.clock();
    const real = this.lastUpdateAt < 0 ? 0 : Math.min(0.1, (wall - this.lastUpdateAt) / 1000);
    this.lastUpdateAt = wall;
    this.shake = decayShake(this.shake, dt, real);
    if (FX_MARKS_ON) this.recordMarks(performance.now() - tm);
  }

  /** `?perf`: this frame's effects time, on snapshot frames (events arrived) or the others. */
  private recordMarks(updateMs: number): void {
    const ms = this.markMs + updateMs;
    if (this.markArrived) { fxMarks.snapFrames++; fxMarks.snapMs += ms; } else { fxMarks.otherFrames++; fxMarks.otherMs += ms; }
    fxMarks.dropped = this.spawner.dropped;
    fxMarks.maxQueued = Math.max(fxMarks.maxQueued, this.spawner.queue.size);
    this.markMs = 0;
    this.markArrived = false;
  }

  /** Tracks churn a little dust off dry ground (unitViews rate-limits the calls). */
  trackDust(x: number, y: number, z: number, heading: number): void {
    if (this.smokeScale <= 0) return;
    const bx = x - Math.cos(heading) * TRACK_BACK_M;
    const bz = z - Math.sin(heading) * TRACK_BACK_M;
    this.fire('track.dust', bx, y, bz, 1, FxRouter.ambientSeed('track', bx + this.sys.now, bz));
  }

  /** Factory chimney or locomotive: a faint grey wisp drifting with the wind. */
  chimneySmoke(x: number, y: number, z: number): void {
    if (this.smokeScale <= 0) return;
    this.fire('chimney', x, y, z, 1, FxRouter.ambientSeed('chimney', x + this.sys.now, z));
  }

  /** Engineer work site: splashes and sawdust, about four a second across all sites. */
  workSite(p: { x: number; y: number; z: number }, dt: number): void {
    this.siteAcc += dt * WORK_SITE_RATE;
    if (this.siteAcc < 1) return;
    this.siteAcc -= 1;
    this.fire('work.site', p.x, p.y, p.z, 1, FxRouter.ambientSeed('site', p.x + this.sys.now, p.z));
  }

  /** Burning wrecks and fires currently running (lab readout). */
  get streamCount(): number {
    return this.streams.list.length;
  }

  /** Forget everything (lab reset). */
  clear(): void {
    this.sys.clear();
    this.streams.clear();
    this.haze.clear();
    this.fireLights?.clear();
    this.shake = 0;
  }

  /** Stable per-call seed for ambient emitters that have no sim event (dust, chimneys). */
  static ambientSeed(tag: string, a: number, b: number): number {
    return hashFinal(hashMix(hashMix(strCode(tag), Math.round(a * 10)), Math.round(b * 10)));
  }

  dispose(): void {
    this.sys.dispose();
  }
}
