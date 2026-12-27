import type { ArmyTally } from './armyWorth';
import type { PactState } from './pactRules';
import { wadesFords } from './riverProfile';
import { limbered, TOW } from './tow';
import type { GameData, UnitDef } from '../data/types';
import { NavGrid } from './nav';
import { navCostFns, wheeledNav } from './transport';
import type { TransportState } from './transportstate';
import { Rng } from './rng';
import type { Bomb, Plane } from './air';
import { SpatialHash } from './spatial';
import { Terrain } from './terrain';
import type { MapDef } from './mapdef';
import { MAPS } from './maps';
import { generateMap } from './mapgen';
import type { FrontInfo } from './frontai';
import type { EconZone } from './econZones';
import type { BatteryReveal } from './operations';
import { createStats, type MatchStats } from './stats';
import type { WarTap } from './warTap';
import { createBattleLog, type BattleLog } from './events';
import type {
  EconBuilding, Faction, Fort, FxEvent, LogEntry, MatchConfig, MatchResult, Objective, Place, Projectile, Unit, Personality,
} from './types';
import type { V2 } from './vec';
import { DEG } from './vec';
import { refitOnSpawn } from './upgradestats';
import { fillRounds } from './rounds';
import { MARCH, TRENCH_NAV } from './formationTable';
import { isSupplyTruck } from './formulas';
import { isShip, newShipState } from './naval/ships';

/** Shallow equality of two flat note-parameter records (no JSON round trip). */
function sameParams(a: Record<string, string | number>, b: Record<string, string | number>): boolean {
  let na = 0;
  for (const k in a) {
    na++;
    if (a[k] !== b[k]) return false;
  }
  let nb = 0;
  for (const _ in b) nb++;
  return na === nb;
}

/** What a runtime change of the terrain may touch round its box (m). */
export const TERRAIN_CHANGE_PAD_M = 24;

export const FACTION_COLORS =['#3D78A8', '#BA7D34', '#856DA8', '#3F8B83', '#A8457A', '#5FA8B8'];
export const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI'];
const PERSONALITIES: Personality[] = ['balanced', 'armor', 'infantry', 'mechanized', 'artillery'];

/**
 * Authoritative match state. Systems (economy, combat, ai …) mutate it only inside
 * `step()` at fixed ticks; UI reads it and issues commands through the CommandBus.
 * (Mutable entity state is intentional here: a 20 Hz simulation of hundreds of
 * entities cannot afford copy-on-write.)
 */
export class World {
  readonly dt: number;
  readonly tickHz: number;
  tick = 0;
  readonly map: MapDef;
  readonly terrain: Terrain;
  readonly units = new Map<number, Unit>();
  /**
   * Units as a flat array for the per-tick loops (Map iteration is several times slower).
   * Spawned units are appended; `removeDead()` compacts it. May contain hp ≤ 0 units until then.
   */
  readonly aliveUnits: Unit[] = [];
  /** Per-owner flat unit arrays (maintained alongside `aliveUnits` to avoid full-world scans). */
  readonly byOwner: Unit[][] = [];
  /** The ships (naval/ships.ts), a roster of their own: `aliveUnits`, `byOwner` and `spatial` hold what is on land. */
  readonly ships: Unit[] = [];
  readonly factions: Faction[] = [];
  readonly objectives: Objective[] = [];
  readonly projectiles: Projectile[] = [];
  /** 6.1 aircraft (air.ts), on the ground and in the air. No units. */
  readonly planes: Plane[] = [];
  readonly bombs: Bomb[] = [];
  planeSeq = 1;
  readonly forts: Fort[] = [];
  /** 2.2 production / supply places (capitals, cities, towns; settlements.ts initPlaces). */
  readonly places: Place[] = [];
  /** 2.2 economic buildings (econ.ts), ruins included. */
  readonly econ: EconBuilding[] = [];
  /** 3.0 engineer-built economic zones (econZones.ts), ruins included. */
  readonly econZones: EconZone[] = [];
  readonly fx: FxEvent[] = [];
  readonly log: LogEntry[] = [];
  readonly spatial = new SpatialHash(40);
  readonly rngCombat: Rng;
  readonly rngScatter: Rng;
  readonly rngAi: Rng;
  /** relation[a][b]: true when hostile. FFA = everyone hostile except self. Written by the set-up and by a pact (pacts.applyTable). */
  readonly hostile: boolean[][] = [];
  /** 6.0 pacts in wars of three and four sides (pacts.ts); null: there are none. */
  pacts: PactState | null = null;
  /** What the guess of an army one does not see rests on (armyWorth.ts); none without fog. */
  tally: ArmyTally | undefined = undefined;
  /** visibleTo[f] = set of enemy unit ids currently observed by faction f. */
  readonly visibleTo: Set<number>[] = [];
  /** lastSeen[f] = enemy id -> {tick, pos}. */
  readonly lastSeen: Map<number, { tick: number; pos: V2 }>[] = [];
  /** Hit resolutions queued during the weapons pass, applied together afterwards. */
  readonly deferred: (() => void)[] = [];
  /** Per-faction battle-front analysis (rebuilt every 2 s). */
  frontInfo: FrontInfo[] = [];
  /** Called when terrain changes at runtime (pontoon bridges): navigation must refresh. */
  onTerrainChanged: ((a: V2, b: V2) => void) | null = (a: V2, b: V2): void => {
    this.terrainChanges.push([{ x: a.x, z: a.z }, { x: b.x, z: b.z }]);
    // Refresh only the changed box on every navigation grid built so far (flow fields reset).
    const pad = TERRAIN_CHANGE_PAD_M;
    for (const g of this.navCache.values()) {
      g.refreshArea(this.terrain, Math.min(a.x, b.x) - pad, Math.min(a.z, b.z) - pad, Math.max(a.x, b.x) + pad, Math.max(a.z, b.z) + pad);
    }
  };
  /** The boxes of those changes, in order (the staff's copy of the terrain follows them: staff.ts). */
  readonly terrainChanges: [V2, V2][] = [];
  /** 3.0 roads and railways (road graph, rail lines, trains, engineer road / rail jobs; initTransport). */
  transport: TransportState | null = null;
  /** Sound-ranged enemy batteries (counter-battery intel). */
  readonly batteryReveals: BatteryReveal[] = [];
  result: MatchResult | null = null;
  /** Numeric analysis ledger (never read by the AI). */
  stats: MatchStats = createStats(0);
  /** 6.0: the labs' war recorder (warTap.ts); null in the game. */
  tap: WarTap | null = null;
  /** Battle-event log: decisions, engagements, captures (never read by the AI; see events.ts). */
  readonly battle: BattleLog = createBattleLog();
  private nextId = 1;
  private readonly navCache = new Map<number, NavGrid>();

  /** `of`: a second world over the same ground (staff.ts); without it the map is made from the config. */
  constructor(readonly data: GameData, readonly config: MatchConfig, of?: { readonly map: MapDef; readonly terrain: Terrain }) {
    this.tickHz = data.rules.simulation.tick_hz;
    this.dt = 1 / this.tickHz;
    this.map = of ? of.map : config.mapId === 'generated'
      ? generateMap({ seed: config.seed, factions: config.factions, size: config.mapSize ?? 'medium' })
      : MAPS[config.mapId]();
    this.terrain = of ? of.terrain : new Terrain(this.map);
    this.spatial.setBounds(this.terrain.width, this.terrain.depth);
    this.rngCombat = new Rng(config.seed);
    this.rngScatter = new Rng(config.seed ^ 0x9e3779b9);
    this.rngAi = new Rng(config.seed ^ 0x7f4a7c15);
    const n = Math.min(config.factions, this.map.cities.length);
    const coalition = config.teams === '2v2' && n === 4;
    for (let a = 0; a < n; a++) {
      this.byOwner.push([]);
      this.hostile.push(Array.from({ length: n }, (_, b) => a !== b && !(coalition && a % 2 === b % 2)));
      this.visibleTo.push(new Set());
      this.lastSeen.push(new Map());
    }
    for (const o of this.map.objectives) {
      const kind = o.kind ?? 'point';
      const radius = o.radius ?? data.rules.victory.point_radius_m;
      this.objectives.push({ id: o.id, type: o.type, pos: o.pos, name: o.name, kind, strategic: o.strategic ?? true, radius, owner: -1, progress: {}, contested: false, activeAt: 0 });
    }
    this.personalitiesFor(n);
    this.stats = createStats(n);
  }

  private personalitiesFor(n: number): Personality[] {
    return Array.from({ length: n }, (_, i) => this.config.personalities?.[i] ?? PERSONALITIES[i % PERSONALITIES.length]);
  }

  get time(): number {
    return this.tick * this.dt;
  }

  newId(): number {
    return this.nextId++;
  }

  isHostile(a: number, b: number): boolean {
    return a !== b && (this.hostile[a]?.[b] ?? false);
  }

  /** Enemies by the set-up: who wins against whom. A pact does not change it (victory stays one side's own). */
  rivals(a: number, b: number): boolean {
    return a !== b && !(this.config.teams === '2v2' && this.hostile.length === 4 && a % 2 === b % 2);
  }

  /** In one pact (also while it is under notice: the fire is still held). */
  inPact(a: number, b: number): boolean {
    const m = this.pacts?.pact?.members;
    return a !== b && !!m && m.includes(a) && m.includes(b);
  }

  /** Do the two tell each other what they see? The sides of a coalition, and a pact until it has been ended. */
  sharesSight(a: number, b: number): boolean {
    return a !== b && (!this.rivals(a, b) || (this.inPact(a, b) && !this.pacts?.pact?.notice));
  }

  /** Is he to be reckoned with as an enemy: at war, or the pact is under notice (the line is cut against him at once). */
  opposes(a: number, b: number): boolean {
    return this.isHostile(a, b) || (this.inPact(a, b) && !!this.pacts?.pact?.notice);
  }

  /** `wheeled` (3.0): same walkability as the vehicle grid, wheeled off-road travel costs (trucks keep to roads). */
  nav(vehicle: boolean, maxSlopeDeg: number, wheeled = false, march = false, noFord = false): NavGrid {
    // Numeric key: this is called several times per unit per tick (no string building).
    const key = maxSlopeDeg * 2 + (vehicle ? 1 : 0) + (wheeled ? 1000 : 0) + (march ? 2000 : 0) + (noFord && !vehicle ? 4000 : 0);
    let g = this.navCache.get(key);
    if (!g) {
      // 5.1 `march` (march.ts): same walkability, off-road cells cost at least MARCH.offRoadCost (routes keep to roads).
      g = new NavGrid(this.terrain, { vehicle, maxSlopeDeg, ...(noFord && !vehicle ? { noFord: true } : {}), ...navCostFns(this.data.rules, vehicle, wheeled), ...(march ? { marchCost: wheeled ? MARCH.wheeledOffRoadCost : MARCH.offRoadCost } : {}), ...(vehicle ? { trenchCost: wheeled ? TRENCH_NAV.wheeledCost : TRENCH_NAV.trackedCost } : {}) });
      this.navCache.set(key, g);
    }
    return g;
  }

  navFor(u: Unit): NavGrid {
    // Called several times per unit per tick: resolve the class once per unit type (and per
    // upgrade variant def) instead of re-deriving it from the transport rules on every call.
    // 6.0: men on foot wade a fordable stretch; a squad riding its trucks and the crew of a towed gun do not
    // (riverProfile.wadesFords): the same foot grid without the fords.
    // 6.0 stage E (tow.ts): a towed gun behind its truck goes where a truck goes (before the caches by unit type: the same gun by hand is on foot).
    if (u.mounted && limbered(u)) return this.nav(true, TOW.slopeDeg, true);
    if (u.def.kind !== 'vehicle' && !wadesFords(u)) {
      let d = this.dryNavOfDef.get(u.def);
      if (!d) this.dryNavOfDef.set(u.def, (d = this.nav(false, u.def.maxSlopeDeg, false, false, true)));
      return d;
    }
    let g = this.navOfDef.get(u.def);
    if (!g) {
      g = this.nav(u.def.kind === 'vehicle', u.def.maxSlopeDeg, u.def.kind === 'vehicle' && wheeledNav(this.data.rules, u.def));
      this.navOfDef.set(u.def, g);
    }
    return g;
  }

  private readonly navOfDef = new Map<UnitDef, NavGrid>();
  private readonly dryNavOfDef = new Map<UnitDef, NavGrid>();

  emit(e: FxEvent): void {
    if (this.fx.length < 4000) this.fx.push(e);
  }

  note(faction: number, key: string, params: Record<string, string | number> = {}, severity: LogEntry['severity'] = 'info'): void {
    // Merge identical notes within 5 s (VISUAL_UX §8.3 rate limit).
    const since = this.tick - 5 * this.tickHz;
    for (let i = this.log.length - 1; i >= 0 && this.log[i].tick >= since; i--) {
      const l = this.log[i];
      if (l.faction === faction && l.key === key && sameParams(l.params, params)) return;
    }
    this.log.push({ tick: this.tick, key, params, faction, severity });
    if (this.log.length > 400) this.log.splice(0, this.log.length - 400);
  }

  private fortIndex: Map<number, Fort> | null = null;
  private fortIndexTick = -1;
  private fortIndexN = -1;

  /**
   * Fort by id through a per-tick index (hits, garrison checks and builders looked the list up
   * linearly; with 100+ works late in a war that was a measurable share of hit resolution).
   */
  fortById(id: number | null): Fort | undefined {
    if (id === null) return undefined;
    if (!this.fortIndex || this.fortIndexTick !== this.tick || this.fortIndexN !== this.forts.length) {
      const m = this.fortIndex ?? new Map<number, Fort>();
      m.clear();
      for (const f of this.forts) m.set(f.id, f);
      this.fortIndex = m;
      this.fortIndexTick = this.tick;
      this.fortIndexN = this.forts.length;
    }
    return this.fortIndex.get(id);
  }

  unitAlive(id: number | null): Unit | null {
    if (id === null) return null;
    const u = this.units.get(id);
    return u && u.hp > 0 ? u : null;
  }

  cityOf(f: number): MapDef['cities'][number] {
    return this.map.cities[this.factions[f].cityIdx];
  }

  /** Does faction `f` currently know about enemy unit `u` (open mode: always). */
  knows(f: number, u: Unit): boolean {
    if (u.owner === f || this.config.infoMode === 'open') return true;
    return this.visibleTo[f].has(u.id);
  }

  /** Is he drawn on the screen of side `f`: seen, or one of those who tell it where they are (2v2, a pact)? */
  shown(f: number, u: { readonly id: number; readonly owner: number }): boolean {
    return u.owner === f || this.sharesSight(f, u.owner) || !!this.visibleTo[f]?.has(u.id);
  }

  spawnUnit(owner: number, unitId: string, pos: V2, opts: { fixed?: boolean; facingDeg?: number; mirrorId?: number } = {}): Unit {
    const def = this.data.units.get(unitId);
    if (!def) throw new Error(`unknown unit ${unitId}`);
    const primary = def.primaryWeapon ? this.data.weapons.get(def.primaryWeapon)! : null;
    const secondary = def.secondaryWeapon ? this.data.weapons.get(def.secondaryWeapon)! : null;
    const city = this.map.cities[this.factions[owner]?.cityIdx ?? owner];
    const heading = opts.facingDeg !== undefined ? opts.facingDeg * DEG : city.forwardDeg * DEG;
    const u: Unit = {
      id: opts.mirrorId ?? this.newId(),
      owner,
      def,
      primary,
      secondary,
      pos: { ...pos },
      prev: { ...pos },
      y: this.terrain.heightAt(pos.x, pos.z),
      heading,
      turret: heading,
      hp: opts.fixed ? 1400 : def.maxHp,
      morale: 100,
      suppression: 0,
      lastSuppressedAt: -1e9,
      routing: false,
      wavering: false,
      moraleState: 'normal',
      ammo: 1,
      nades: 0,
      rockets: 0,
      launcher: false,
      holdRockets: false,
      supplyRatio: 1,
      supplied: true,
      setup: opts.fixed ? 'set' : 'packed',
      setupTimer: 0,
      cooldown1: 0,
      cooldown2: 0,
      targetId: null,
      targetSince: 0,
      targetScore: 0,
      path: [],
      pathIdx: 0,
      dest: null,
      repathAt: 0,
      pathFailed: false,
      moving: false,
      speedNow: 0,
      behavior: opts.fixed ? 'garrison' : 'rally',
      manual: null,
      queue: [],
      cover: opts.fixed ? 3 : 0,
      fortId: null,
      lastDamagedAt: -1e9,
      lastFiredAt: -1e9,
      thinkAt: 0,
      evacuateAt: 0,
      fixed: !!opts.fixed,
      fixedFacing: heading,
      vseed: (this.nextId * 2654435761) >>> 0,
      lastMoraleWipeAt: -1e9,
      buildTargetId: null,
      status: '',
      cargo: isSupplyTruck(def) ? 20 : 0,
      truckState: 'load',
      truckDest: null,
      truckIdleSince: 0,
      lastSuppliedAt: 0,
      slideSide: 1,
      mounted: false,
      mountUntil: 0,
      worksFacing: null,
      detourAt: 0,
      detours: 0,
      salvos: 0,
      pathPartial: false,
      terrainMul: 1,
      terrainMulAt: -1,
      legCheckIdx: -1,
      legClear: false,
      progressIdx: -1,
      progressD: Infinity,
      progressAt: this.time,
      movedX: pos.x,
      movedZ: pos.z,
      movedAt: this.time,
      boxedUntil: 0,
      unstuckAt: -1e9,
      rearming: false,
      rearmAt: 0,
      zocUntil: 0,
      rail: null,
      riderId: null,
      ridingTankId: null,
      upg: 0,
      upgNadeAt: 0,
      // Every optional field is named here, so that all units have ONE shape for the engine: added later in different orders they made ten,
      // and the code that reads units was thrown out of its optimised form again and again (`satisfies` below: none may be left out).
      fireOrder: undefined, supplyMark: undefined, orderLevel: undefined, passOf: undefined, noTow: undefined,
      movePosture: undefined, columnMul: undefined, faceHeading: undefined, combat: undefined, combatAt: undefined,
      coverKind: undefined, face: undefined, frontageM: undefined, frontDir: undefined, liftRide: undefined,
      groundUntil: undefined, fireHalt: undefined, fireMove: undefined, goal: undefined, order6: undefined, act6: undefined,
      ship: isShip(def) ? newShipState(this.time) : undefined,
    } satisfies Unit & Record<keyof Unit, unknown>;
    fillRounds(u); // 6.0 stage E: a full load of grenades (production.spawnOrder empties it with the magazine)
    // 3.0: a new unit rolls out with its faction's upgrades (upgradestats.ts).
    this.units.set(u.id, u);
    if (u.ship) {
      this.ships.push(u);
      return u;
    }
    if (!opts.fixed) refitOnSpawn(this, u);
    this.aliveUnits.push(u);
    (this.byOwner[owner] ?? (this.byOwner[owner] = [])).push(u);
    return u;
  }

  /** Flat array of units owned by `owner` (may include hp ≤ 0 until `removeDead()`, same as `aliveUnits`). */
  unitsOf(owner: number): readonly Unit[] {
    return this.byOwner[owner] ?? [];
  }

  removeDead(): void {
    const list = this.aliveUnits;
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      const u = list[i];
      if (u.hp > 0) list[n++] = u;
      else this.units.delete(u.id);
    }
    list.length = n;
    if (this.ships.some((u) => u.hp <= 0)) {
      let m = 0;
      for (const u of this.ships) {
        if (u.hp > 0) this.ships[m++] = u;
        else this.units.delete(u.id);
      }
      this.ships.length = m;
    }
    if (this.units.size !== n + this.ships.length) {
      for (const [id, u] of this.units) if (u.hp <= 0) this.units.delete(id);
    }
    for (let f = 0; f < this.byOwner.length; f++) {
      const own = this.byOwner[f];
      if (!own) continue;
      let m = 0;
      for (let i = 0; i < own.length; i++) if (own[i].hp > 0 && this.units.has(own[i].id)) own[m++] = own[i];
      own.length = m;
    }
  }

  /** Point of a faction's city HQ. */
  hqPos(f: number): V2 {
    return this.cityOf(f).hq;
  }
}
