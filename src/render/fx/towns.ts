import { COLUMN } from './battleLook';
import { hashFinal, hashMix, makeRng } from './rng';

/** A settlement that can smoulder: centre, radius (m) and the ground height there. */
export interface TownSite {
  readonly x: number;
  readonly z: number;
  readonly r: number;
  readonly y: number;
}

/** The buildings' damage ledger, read only (BuildingArt.ledger): 0 intact, 1 damaged, 2 ruined. */
export interface BurnLedger {
  readonly version: number;
  stateOf(k: number): number;
}

/** A building's footprint centre and height (terrain buildings, read only). */
export interface BurnBuilding {
  readonly x: number;
  readonly z: number;
  readonly h: number;
  /** Footprint (m) and heading (rad), for flames at the top-floor windows (optional). */
  readonly w?: number;
  readonly d?: number;
  readonly rot?: number;
}

/** The buildings' burning look (BuildingArt): building k at 0 none, 1 charred, 2 burnt through. Pass a stable object. */
export interface BurnLook {
  setBurning(k: number, level: 0 | 1 | 2): void;
}

/** A soft ground shadow under a column at (x, z) for a column of height h (once every few seconds per building). */
export type TownShadow = (x: number, z: number, h: number, seed: number) => void;

/** Column variety per building (stable): recipe (normal, tall, low), rate factor and start delay (s). */
export function columnVariant(k: number): { recipe: string; rateK: number; delay: number } {
  const h = hashFinal(hashMix(0x2c1b3c6d, k));
  const recipe = h % 3 === 0 ? 'town.smoke' : h % 3 === 1 ? 'town.smoke.tall' : 'town.smoke.low';
  return { recipe, rateK: 0.8 + ((h >>> 8) % 1000) / 2500, delay: ((h >>> 20) % 1000) / 1000 * TOWN.columnDelayS };
}

export const TOWN = {
  burnPoints: 4,
  maxHeat: 4,
  /** Heat lost per second: a heavily shelled town keeps smoking for a few minutes. */
  coolRate: 1 / 75,
  heatPerRadius: 0.05,
  /** Smoke and flame ticks per second as heat builds (old look, fixed spots). */
  smokeRate: 0.6,
  smokeRatePerHeat: 0.8,
  flameFrom: 1,
  flameRatePerHeat: 2.2,
  /** Height above the ground of the burning roofs (m; fixed spots). */
  roofLift: 5,
  /** Most buildings burning in one town (new look): 1 + floor(heat), at most this. */
  maxBurning: 3,
  /** Above this heat a town counts as hot: its house chimneys stop smoking. */
  hotFrom: 1,
  /** A freshly gutted shell smoulders this long (s), this many wisps a second (new look). */
  ruinSmoulderS: 120,
  ruinSmoulderRate: 0.8,
  /** A column starts within this many seconds after its building starts burning (per building). */
  columnDelayS: 8,
  /** Window flames per second per burning building; a ground shadow blob every this many seconds. */
  windowFlameRate: 10,
  shadowEveryS: 6,
  /** A burning building shows charred (level 1) at once, burnt through (level 2) after this many seconds (seeded per building). */
  burnEscalateS: [15, 30],
  /** The column's first puffs start this far below the roof top, inside the flames (m). */
  columnSink: 1.2,
  /** Burnt-through roof: tongues per second from inside it, this far below the top (m). Embers per second (near view). */
  coreFlameRate: 14,
  coreSink: 0.2,
  /** Window flames start this far out from the wall (m; clear of the fire's soft-particle fade, 0.3 x the quad); the fire light this far out, at half height. */
  windowOut: 1,
  /** Window flames rise from the window head: this far above the top-floor window line (0.75 of the height). */
  windowHead: 0.6,
  /** Embers only on this many burning buildings nearest the view (near view): the streak pool is shared. */
  emberFires: 4,
  lightOut: 2,
  emberRate: 6,
  /** Column ground shadow: radius (m), darkness, life (s), and the seconds of wind drift it sits downwind by. */
  shadowRadius: 14,
  shadowDark: 0.55,
  shadowLife: 18,
  shadowDriftS: 8,
  /** A lit building burns at least this long (s, seeded per building) unless it collapses, even if its town cools or a newer hit outranks it. */
  burnMinS: [60, 120],
  /** Emission heat of a building still burning in a cooled town. */
  stickyHeat: 1,
} as const;

/** Seconds building k burns at least once lit (stable per building). */
export function burnMinAt(k: number): number {
  const h = hashFinal(hashMix(0x1b873593, k));
  return TOWN.burnMinS[0] + ((h % 1000) / 1000) * (TOWN.burnMinS[1] - TOWN.burnMinS[0]);
}

/** Why burning buildings went out (diagnostics; the duration probe reads it). */
export interface PutOutCounts { evicted: number; cooled: number; collapsed: number; look: number }

/** The 2-3 roof flame tongue anchors of building k (stable), spread over the middle of its roof. */
export function flameTongues(k: number, b: BurnBuilding): { x: number; z: number }[] {
  const h = hashFinal(hashMix(0x3c6ef372, k));
  const n = 2 + (h % 2);
  const w = b.w ?? 6;
  const d = b.d ?? 6;
  const c = Math.cos(b.rot ?? 0);
  const s = Math.sin(b.rot ?? 0);
  const out: { x: number; z: number }[] = [];
  for (let i = 0; i < n; i++) {
    const g = hashFinal(hashMix(h, i));
    const lx = ((g % 1000) / 1000 - 0.5) * 0.6 * w;
    const lz = (((g >>> 10) % 1000) / 1000 - 0.5) * 0.6 * d;
    out.push({ x: b.x + lx * c - lz * s, z: b.z + lx * s + lz * c });
  }
  return out;
}

/** The 2 top-floor window anchors of building k (stable): on its long sides, TOWN.windowOut outside the wall, with the wall's outward normal. */
export function windowAnchors(k: number, b: BurnBuilding): { x: number; z: number; nx: number; nz: number }[] {
  const w = b.w ?? 6;
  const d = b.d ?? 6;
  const c = Math.cos(b.rot ?? 0);
  const sn = Math.sin(b.rot ?? 0);
  const out: { x: number; z: number; nx: number; nz: number }[] = [];
  const o = TOWN.windowOut;
  for (let i = 0; i < 2; i++) {
    const seed = hashFinal(hashMix(hashMix(0x6a09e667, k), i));
    const u = ((seed % 1000) / 1000 - 0.5) * 0.8;
    // Long (street-facing) sides only: the x-facing pair (sides 2/3) when the footprint is deeper than wide, else the z-facing pair (0/1).
    const side = (d > w ? 2 : 0) + ((seed >>> 10) % 2);
    const sg = side === 0 || side === 2 ? 1 : -1;
    const lx = side < 2 ? u * w : sg * (0.5 * w + o);
    const lz = side < 2 ? sg * (0.5 * d + o) : u * d;
    const ln = side < 2 ? [0, sg] : [sg, 0];
    out.push({ x: b.x + lx * c - lz * sn, z: b.z + lx * sn + lz * c, nx: ln[0] * c - ln[1] * sn, nz: ln[0] * sn + ln[1] * c });
  }
  return out;
}

/** Where a column's ground shadow sits: downwind by the drift of its middle part (wind in m/s, x/z used). */
export function shadowSpot(x: number, z: number, wind: { x: number; z: number }, windK: number): { x: number; z: number } {
  const k = windK * TOWN.shadowDriftS;
  return { x: x + wind.x * k, z: z + wind.z * k };
}

/** Seconds after a building starts burning before its roof burns through (stable per building). */
export function burnEscalateAt(k: number): number {
  const h = hashFinal(hashMix(0x5bd1e995, k));
  return TOWN.burnEscalateS[0] + ((h % 1000) / 1000) * (TOWN.burnEscalateS[1] - TOWN.burnEscalateS[0]);
}

/** A fire light at (x, y, z) of intensity k (0..1), once per frame per burning building. */
export type TownLight = (x: number, y: number, z: number, k: number) => void;

/** (recipe, x, y, z, heat, seed) */
export type TownEmit = (recipe: string, x: number, y: number, z: number, heat: number, seed: number) => void;

/**
 * The burning buildings of a town at `heat`: damaged or ruined buildings inside it, in a stable
 * order per building (hash), the first 1 + floor(heat) of them (at most TOWN.maxBurning).
 */
export function burningBuildings(t: TownSite, bs: readonly BurnBuilding[], ledger: BurnLedger, heat: number): number[] {
  const cand: number[] = [];
  for (let k = 0; k < bs.length; k++) {
    const b = bs[k];
    if ((b.x - t.x) ** 2 + (b.z - t.z) ** 2 > t.r * t.r) continue;
    if (ledger.stateOf(k) >= 1) cand.push(k);
  }
  cand.sort((a, b) => hashFinal(hashMix(0x7f4a7c15, a)) - hashFinal(hashMix(0x7f4a7c15, b)));
  return cand.slice(0, Math.min(TOWN.maxBurning, 1 + Math.floor(heat)));
}

/**
 * Building fires from nearby shelling: each explosion inside a settlement adds heat. Old look:
 * hot towns send up big puffs from a few fixed spots. New look (with the buildings' damage ledger):
 * each burning building (burningBuildings) sends up a continuous column from its roof at
 * COLUMN.townRate puffs per second, flames at its base while the heat is high; a town with no
 * damaged building in it falls back to the spots. Deterministic (accumulators, seeded spots).
 */
export class TownFires {
  private sites: readonly TownSite[] = [];
  private heat = new Float32Array(0);
  private pts = new Float32Array(0);
  private acc = new Float32Array(0);
  private hot = new Uint8Array(0);
  private ticks = 0;
  private ledger: BurnLedger | null = null;
  private buildings: readonly BurnBuilding[] = [];
  /** Per town: buildings inside it (filled on setBurnSource), the damage-ranked list (want) and the key it was made for, burning now. */
  private members: number[][] = [];
  private want: number[][] = [];
  private burning: number[][] = [];
  private burnKey = new Float64Array(0);
  /** 'new' (columns on burning buildings) or 'old' (fixed spots), switchable at runtime (A/B). */
  look: 'old' | 'new' = 'new';
  /** Changes whenever a town crosses TOWN.hotFrom (the chimney smoke re-reads its pots). */
  hotVersion = 0;
  private time = 0;
  /** Game time (s) from the renderer (setGameTime), NaN until set: the burn clocks (minimum, escalation) run on it. */
  private gameT = NaN;
  /** Ruins seen so far (by building) and the fresh ones still smouldering: building, town ground, until. */
  private ruinSeen = new Uint8Array(0);
  private ruinVersion = NaN;
  private fresh: { k: number; y: number; until: number; acc: number }[] = [];
  private viewX = 0;
  private viewZ = 0;
  private viewExt = Infinity;
  /** Per building: when it started burning (NaN: not burning), per-building column variety (cached). */
  private burnSince = new Float32Array(0);
  private variants: { recipe: string; rateK: number; delay: number }[] = [];
  private shadowAt = new Float32Array(0);
  private tongues: { x: number; z: number }[][] = [];
  private windows: { x: number; z: number; nx: number; nz: number }[][] = [];
  /** Per building: emission accumulators (column, flame, core, ember, window), lit-until time, its town. */
  private bAcc = new Float32Array(0);
  private litUntil = new Float32Array(0);
  private townOf = new Int32Array(0);
  /** debugHold: the building held burnt-through (stills), null for none. */
  private held: number | null = null;
  /** Why buildings went out so far (diagnostics). */
  readonly putOuts: PutOutCounts = { evicted: 0, cooled: 0, collapsed: 0, look: 0 };
  /** Burning look per building as last sent, the buildings burning now (any look), and the frame each was last burning in. */
  private burnLook: BurnLook | null = null;
  private burnLevel = new Uint8Array(0);
  private lit: number[] = [];
  private seen = new Uint32Array(0);
  private active = new Uint8Array(0);
  /** Frame in which building k was among the TOWN.emberFires nearest burning buildings; per-frame burning lists per town. */
  private emberAt = new Uint32Array(0);
  private frameBurn: number[][] = [];
  private frameHeat: number[] = [];
  private frame = 0;

  /**
   * The game clock (world time, s), once a frame. A fire's minimum and its escalation are game seconds, not
   * effect seconds: at high speeds the sim lags the nominal effect clock (8x shown, ~3x simulated).
   */
  setGameTime(t: number): void {
    this.gameT = t;
  }

  /** Burn clock: game time when given, else the effect clock. */
  private get clock(): number {
    return Number.isFinite(this.gameT) ? this.gameT : this.time;
  }

  /** The view (far towns emit their columns at COLUMN.farRateK of the rate). */
  setView(cx: number, cz: number, ext: number): void {
    this.viewX = cx; this.viewZ = cz; this.viewExt = ext;
  }

  setSites(sites: readonly TownSite[]): void {
    this.sites = sites;
    this.heat = new Float32Array(sites.length);
    this.acc = new Float32Array(sites.length * 2);
    this.hot = new Uint8Array(sites.length);
    this.burnKey = new Float64Array(sites.length).fill(NaN);
    this.burning = sites.map(() => []);
    this.want = sites.map(() => []);
    this.pts = new Float32Array(sites.length * TOWN.burnPoints * 2);
    const rng = makeRng(1234567);
    sites.forEach((t, i) => {
      for (let k = 0; k < TOWN.burnPoints; k++) {
        const a = rng.next() * Math.PI * 2;
        const d = t.r * (0.15 + rng.next() * 0.4);
        this.pts[(i * TOWN.burnPoints + k) * 2] = t.x + Math.cos(a) * d;
        this.pts[(i * TOWN.burnPoints + k) * 2 + 1] = t.z + Math.sin(a) * d;
      }
    });
    this.indexMembers();
  }

  /** The buildings' damage (null: none, e.g. `?buildings=old`). Re-indexes only when either changes. */
  setBurnSource(ledger: BurnLedger | null, buildings: readonly BurnBuilding[], look: BurnLook | null = null): void {
    if (ledger === this.ledger && buildings === this.buildings && look === this.burnLook) return;
    // The old source's burning looks survive a mark clear: put them out before switching.
    for (const k of this.lit) if (this.burnLevel[k]) this.burnLook?.setBurning(k, 0);
    this.lit = [];
    this.burnLook = look;
    this.burnLevel = new Uint8Array(buildings.length);
    this.seen = new Uint32Array(buildings.length);
    this.active = new Uint8Array(buildings.length);
    this.emberAt = new Uint32Array(buildings.length);
    this.bAcc = new Float32Array(buildings.length * 5);
    this.litUntil = new Float32Array(buildings.length);
    this.townOf = new Int32Array(buildings.length).fill(-1);
    this.held = null;
    this.burning = this.sites.map(() => []);
    this.ledger = ledger;
    this.buildings = buildings;
    this.burnKey.fill(NaN);
    this.indexMembers();
    // Ruins already standing when the source arrives are old: only new ones smoulder.
    this.ruinSeen = new Uint8Array(buildings.length);
    if (ledger) for (let k = 0; k < buildings.length; k++) this.ruinSeen[k] = ledger.stateOf(k) === 2 ? 1 : 0;
    this.ruinVersion = ledger ? ledger.version : NaN;
    this.burnSince = new Float32Array(buildings.length).fill(NaN);
    this.shadowAt = new Float32Array(buildings.length).fill(-Infinity);
    this.variants = [];
    this.tongues = [];
    this.windows = [];
    this.fresh = [];
  }

  private indexMembers(): void {
    const bs = this.buildings;
    this.members = this.sites.map((t) => {
      const m: number[] = [];
      for (let k = 0; k < bs.length; k++) if ((bs[k].x - t.x) ** 2 + (bs[k].z - t.z) ** 2 <= t.r * t.r) m.push(k);
      return m;
    });
  }

  /** Shelling at (x, z) with blast radius r heats any settlement it falls in. */
  addHeat(x: number, z: number, r: number): void {
    for (let i = 0; i < this.sites.length; i++) {
      const t = this.sites[i];
      if ((x - t.x) ** 2 + (z - t.z) ** 2 > t.r * t.r) continue;
      this.heat[i] = Math.min(TOWN.maxHeat, this.heat[i] + r * TOWN.heatPerRadius);
    }
  }

  /** Heat of the settlement containing (x, z) (0 outside every settlement). */
  heatAt(x: number, z: number): number {
    let h = 0;
    for (let i = 0; i < this.sites.length; i++) {
      const t = this.sites[i];
      if ((x - t.x) ** 2 + (z - t.z) ** 2 <= t.r * t.r && this.heat[i] > h) h = this.heat[i];
    }
    return h;
  }

  /** Is (x, z) inside a hot settlement (heat above TOWN.hotFrom)? */
  isHot(x: number, z: number): boolean {
    return this.heatAt(x, z) > TOWN.hotFrom;
  }

  /** The damage-ranked buildings of town `i` at its heat (cached per ledger version and count). */
  private wantOf(i: number, L: BurnLedger): number[] {
    const n = Math.min(TOWN.maxBurning, 1 + Math.floor(this.heat[i]));
    const key = L.version * 8 + n;
    if (this.burnKey[i] !== key) {
      this.burnKey[i] = key;
      const sub = this.members[i].map((k) => this.buildings[k]);
      this.want[i] = burningBuildings(this.sites[i], sub, { version: L.version, stateOf: (j) => L.stateOf(this.members[i][j]) }, this.heat[i]).map((j) => this.members[i][j]);
    }
    return this.want[i];
  }

  /**
   * The burning buildings of town `i` now. Sticky: a building lit earlier keeps burning until its
   * burnMinAt has passed (unless it collapsed), whatever the ranking or the heat; the rest of the
   * town's quota (1 + floor(heat), while the town is warm) is filled from the ranking.
   */
  private burningNow(i: number, warm: boolean): number[] {
    const L = this.ledger;
    if (!L || this.look !== 'new') return [];
    const prev = this.burning[i];
    if (prev.length === 0 && !warm) return prev;
    const out: number[] = [];
    for (const k of prev) if (this.active[k] && this.clock < this.litUntil[k] && L.stateOf(k) !== 2) out.push(k);
    if (warm) {
      const want = this.wantOf(i, L);
      for (const k of want) {
        if (out.length >= want.length) break;
        if (!out.includes(k)) out.push(k);
      }
    }
    this.burning[i] = out;
    return out;
  }

  /**
   * Stills only: hold building `k` burnt through (burning look 2, flames, column) until cleared with
   * null, whatever its damage or its town's heat. Reached as `__game.renderer.effects.debugBurnHold(k)`.
   */
  debugHold(k: number | null): void {
    const was = this.held;
    this.held = k !== null && k >= 0 && k < this.buildings.length ? k : null;
    if (was !== null && was !== this.held) this.litUntil[was] = this.clock;
    if (this.held !== null && Number.isNaN(this.burnSince[this.held])) this.burnSince[this.held] = this.clock - TOWN.columnDelayS - 1;
  }

  /** The town whose ground building k stands on (its member town, else the nearest). */
  private siteFor(k: number): number {
    for (let i = 0; i < this.members.length; i++) if (this.members[i].includes(k)) return i;
    const b = this.buildings[k];
    let best = -1;
    let bd = Infinity;
    this.sites.forEach((t, i) => { const d = (t.x - b.x) ** 2 + (t.z - b.z) ** 2; if (d < bd) { bd = d; best = i; } });
    return best;
  }

  update(dt: number, emit: TownEmit, light?: TownLight, shadow?: TownShadow): void {
    if (dt <= 0) return;
    this.time += dt;
    this.frame++;
    if (this.look === 'new') this.smoulderRuins(dt, emit);
    for (let i = 0; i < this.sites.length; i++) {
      const h = this.heat[i];
      const hot = h > TOWN.hotFrom ? 1 : 0;
      if (hot !== this.hot[i]) {
        this.hot[i] = hot;
        this.hotVersion++;
      }
      const warm = h > 0.05;
      if (warm) this.heat[i] = Math.max(0, h - dt * TOWN.coolRate);
      this.frameHeat[i] = h;
      this.frameBurn[i] = this.burningNow(i, warm);
    }
    this.pickEmbers();
    for (let i = 0; i < this.sites.length; i++) {
      const burn = this.frameBurn[i];
      const h = this.frameHeat[i];
      if (burn.length > 0) this.columns(i, this.sites[i], burn, Math.max(h, TOWN.stickyHeat), dt, emit, light, shadow);
      else if (h > 0.05) this.spots(i, this.sites[i], h, dt, emit);
    }
    const k = this.held;
    if (k !== null && this.seen[k] !== this.frame) {
      const i = this.siteFor(k);
      if (i >= 0) this.columns(i, this.sites[i], [k], Math.max(this.heat[i], 2), dt, emit, light, shadow);
    }
    this.putOut();
  }

  /** Mark the TOWN.emberFires burning buildings nearest the view centre (this frame's lists and the held one). */
  private pickEmbers(): void {
    const bs = this.buildings;
    const c: [number, number][] = [];
    for (const burn of this.frameBurn) for (const k of burn) c.push([(bs[k].x - this.viewX) ** 2 + (bs[k].z - this.viewZ) ** 2, k]);
    if (this.held !== null) c.push([(bs[this.held].x - this.viewX) ** 2 + (bs[this.held].z - this.viewZ) ** 2, this.held]);
    c.sort((a, b) => a[0] - b[0]);
    for (let n = 0; n < Math.min(TOWN.emberFires, c.length); n++) this.emberAt[c[n][1]] = this.frame;
  }

  /** Building k is burning this frame: charred at once, burnt through after burnEscalateAt(k), nothing once it is a ruin. */
  private markBurning(k: number, i: number): void {
    if (!this.active[k]) { this.active[k] = 1; this.lit.push(k); this.litUntil[k] = this.clock + burnMinAt(k); }
    this.seen[k] = this.frame;
    this.townOf[k] = i;
    const ruin = this.ledger?.stateOf(k) === 2;
    const level = k === this.held ? 2 : ruin ? 0 : this.clock - this.burnSince[k] >= burnEscalateAt(k) ? 2 : 1;
    this.setLevel(k, level);
  }

  /** Buildings that stopped burning this frame (town cooled, list changed, old look): look back to 0, burn clock reset. */
  private putOut(): void {
    let w = 0;
    for (const k of this.lit) {
      if (this.seen[k] === this.frame) { this.lit[w++] = k; continue; }
      const i = this.townOf[k];
      const why: keyof PutOutCounts = this.look !== 'new' || !this.ledger ? 'look' : this.ledger.stateOf(k) === 2 ? 'collapsed' : i >= 0 && this.heat[i] <= 0.05 ? 'cooled' : 'evicted';
      this.putOuts[why]++;
      this.active[k] = 0;
      this.burnSince[k] = NaN;
      this.setLevel(k, 0);
    }
    this.lit.length = w;
  }

  private setLevel(k: number, level: 0 | 1 | 2): void {
    const was = this.burnLevel[k];
    if (was === level) return;
    this.burnLevel[k] = level;
    this.burnLook?.setBurning(k, level);
  }

  /**
   * New look: per burning building a column (its own variant, rate and start delay), flames on the
   * roof line and at the top-floor windows, a fire light, and every few seconds a soft ground
   * shadow under the column.
   */
  private columns(i: number, t: TownSite, burn: readonly number[], h: number, dt: number, emit: TownEmit, light?: TownLight, shadow?: TownShadow): void {
    const bs = this.buildings;
    const far = Math.max(Math.abs(t.x - this.viewX), Math.abs(t.z - this.viewZ)) > this.viewExt * COLUMN.farExtents;
    const farK = far ? COLUMN.farRateK : 1;
    for (let j = 0; j < burn.length; j++) {
      const k = burn[j];
      const s = k * 5;
      const b = bs[k];
      const top = t.y + b.h;
      if (Number.isNaN(this.burnSince[k])) this.burnSince[k] = this.clock;
      this.markBurning(k, i);
      const v = (this.variants[k] ??= columnVariant(k));
      if (this.clock - this.burnSince[k] >= v.delay) {
        this.bAcc[s] += dt * COLUMN.townRate * v.rateK * farK;
        while (this.bAcc[s] >= 1) {
          this.bAcc[s] -= 1;
          emit(v.recipe, b.x, top - TOWN.columnSink, b.z, h, hashFinal(hashMix(hashMix(i, ++this.ticks), j)));
        }
        if (shadow && this.time - this.shadowAt[k] >= TOWN.shadowEveryS) {
          this.shadowAt[k] = this.time;
          shadow(b.x, b.z, 40, hashFinal(hashMix(k, ++this.ticks)));
        }
      }
      // Flame tongues on the roof (2-3 stable anchors, round-robin), and a fire light: the cause of the column.
      // A burnt-through roof has one dominant flame in its opening instead (below).
      const tg = (this.tongues[k] ??= flameTongues(k, b));
      if (this.burnLevel[k] !== 2) this.bAcc[s + 1] += dt * COLUMN.flameRate * farK;
      while (this.bAcc[s + 1] >= 1) {
        this.bAcc[s + 1] -= 1;
        const a = tg[++this.ticks % tg.length];
        emit('town.fire', a.x, top, a.z, h, hashFinal(hashMix(hashMix(i, this.ticks), 16 + j)));
      }
      // Burnt-through roof: a big tongue from inside it.
      if (this.burnLevel[k] === 2) {
        this.bAcc[s + 2] += dt * TOWN.coreFlameRate * farK;
        while (this.bAcc[s + 2] >= 1) {
          this.bAcc[s + 2] -= 1;
          emit('town.fire.core', b.x, top - TOWN.coreSink, b.z, h, hashFinal(hashMix(hashMix(i, ++this.ticks), 48 + j)));
        }
      }
      // Embers rising in the column's first metres (the TOWN.emberFires burning buildings nearest the view).
      if (!far && this.emberAt[k] === this.frame) {
        this.bAcc[s + 3] += dt * TOWN.emberRate;
        while (this.bAcc[s + 3] >= 1) {
          this.bAcc[s + 3] -= 1;
          emit('town.embers', b.x, top, b.z, h, hashFinal(hashMix(hashMix(i, ++this.ticks), 64 + j)));
        }
      }
      // Flames licking out of the top-floor windows: a point on the footprint's edge, three quarters up.
      if (b.w && b.d && !far) {
        this.bAcc[s + 4] += dt * TOWN.windowFlameRate;
        while (this.bAcc[s + 4] >= 1) {
          this.bAcc[s + 4] -= 1;
          const seed = hashFinal(hashMix(hashMix(i, ++this.ticks), 32 + j));
          const wa = (this.windows[k] ??= windowAnchors(k, b));
          const a = wa[this.ticks % wa.length];
          emit('town.fire.window', a.x, t.y + b.h * 0.75 + TOWN.windowHead, a.z, h, seed);
        }
      }
      // The fire light in front of a burning window, at half height: it lights the facade and the street, not just the roof.
      const la = (this.windows[k] ??= windowAnchors(k, b))[0];
      const lo = TOWN.lightOut - TOWN.windowOut;
      light?.(la.x + la.nx * lo, t.y + b.h * 0.5, la.z + la.nz * lo, this.burnLevel[k] === 2 ? 1 : Math.min(1, 0.4 + h * 0.15));
    }
  }

  /** New look: a building that has just collapsed smoulders (thin pale smoke) for TOWN.ruinSmoulderS. */
  private smoulderRuins(dt: number, emit: TownEmit): void {
    const L = this.ledger;
    if (L && L.version !== this.ruinVersion) {
      this.ruinVersion = L.version;
      for (let i = 0; i < this.sites.length; i++) {
        for (const k of this.members[i]) {
          if (this.ruinSeen[k] || L.stateOf(k) !== 2) continue;
          this.ruinSeen[k] = 1;
          this.fresh.push({ k, y: this.sites[i].y, until: this.time + TOWN.ruinSmoulderS, acc: 0 });
        }
      }
    }
    if (this.fresh.length === 0) return;
    let w = 0;
    for (const f of this.fresh) {
      if (f.until <= this.time) continue;
      this.fresh[w++] = f;
      f.acc += dt * TOWN.ruinSmoulderRate;
      while (f.acc >= 1) {
        f.acc -= 1;
        const b = this.buildings[f.k];
        emit('smoulder', b.x, f.y + Math.min(4, b.h * 0.4), b.z, 1, hashFinal(hashMix(f.k, ++this.ticks)));
      }
    }
    this.fresh.length = w;
  }

  /** Old look (and towns without a damaged building): big puffs from the fixed spots. */
  private spots(i: number, t: TownSite, h: number, dt: number, emit: TownEmit): void {
    const spots = Math.min(TOWN.burnPoints, 1 + Math.floor(h));
    this.acc[i * 2] += dt * (TOWN.smokeRate + h * TOWN.smokeRatePerHeat);
    this.acc[i * 2 + 1] += h > TOWN.flameFrom ? dt * h * TOWN.flameRatePerHeat : 0;
    for (let kind = 0; kind < 2; kind++) {
      while (this.acc[i * 2 + kind] >= 1) {
        this.acc[i * 2 + kind] -= 1;
        const seed = hashFinal(hashMix(hashMix(i, ++this.ticks), kind));
        const k = (i * TOWN.burnPoints + (seed % spots)) * 2;
        emit(kind === 0 ? 'town.smoke' : 'town.fire', this.pts[k], t.y + TOWN.roofLift - kind * 3, this.pts[k + 1], h, seed);
      }
    }
  }
}
