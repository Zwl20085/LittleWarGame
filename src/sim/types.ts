import type { Why } from './production';
import type { CombatState, CoverKind } from './squadTable';
import type { HighCommand } from './command';
import type { FireOrder } from './fireTable';
import type { EconKind, PlaceKind, UnitDef, WeaponDef } from '../data/types';
import type { ObjectiveType } from './mapdef';
import type { V2 } from './vec';

export interface V3 {
  x: number;
  y: number;
  z: number;
}

export type Behavior = 'rally' | 'advance' | 'hold' | 'retreat' | 'recover' | 'routing' | 'evacuate' | 'garrison';
export type SetupState = 'packed' | 'setting' | 'set' | 'packing';
export type MoraleState = 'normal' | 'suppressed' | 'pinned';
export type InfoMode = 'open' | 'fog';
export type Difficulty = 'easy' | 'normal' | 'hard';

export type ManualTask =
  | { type: 'move'; dest: V2; arrivedAt: number | null; hold: boolean }
  | { type: 'attackMove'; dest: V2; clearSince: number | null }
  | { type: 'focus'; targetId: number; startedAt: number }
  | { type: 'retreat' }
  /** `facing` (rad): the player's own word which way hull or gun points (order `face`). */
  | { type: 'hold'; pos: V2; facing?: number };

export interface Unit {
  readonly id: number;
  readonly owner: number;
  /** Refit (upgradestats.ts) swaps these for upgraded variants; the base ids stay the same. */
  def: UnitDef;
  primary: WeaponDef | null;
  secondary: WeaponDef | null;
  /** 3.0 upgrade bits this unit carries (upgradestats.ts); 0 = stock unit. */
  upg: number;
  /** 3.0 next time the AP grenades may be thrown (upgradekit.ts). */
  upgNadeAt: number;
  pos: V2;
  prev: V2;
  y: number;
  heading: number;
  turret: number;
  hp: number;
  morale: number;
  suppression: number;
  lastSuppressedAt: number;
  routing: boolean;
  wavering: boolean;
  moraleState: MoraleState;
  ammo: number;
  /** 6.0 stage E (rounds.ts; in the snapshot): grenade volleys and rockets left, a rocket launcher in the squad, the player's "hold the rockets". */
  nades: number;
  rockets: number;
  launcher: boolean;
  holdRockets: boolean;
  /** 6.0 stage E: the place a gun of the HQ's artillery group fires at next (fireMission.ts; combat.updateWeapons takes it before targetId). Sim side only. */
  fireOrder?: FireOrder;
  supplyRatio: number;
  /** 6.0 stage D, for the eye only (convoy.convoySecond writes, the counters read): bits 0-1 the supply state (1 STRETCHED, 2 CUT), bit 2 DRY: the magazine is low and no truck, dump or stock has reached the unit lately (or it is cut off). */
  supplyMark?: number;
  /** Command priority (orderPriority.ts): the level of the player's direct orders to this unit (absent: normal). */
  orderLevel?: import('./orderPriority').Level;
  supplied: boolean;
  setup: SetupState;
  setupTimer: number;
  cooldown1: number;
  cooldown2: number;
  targetId: number | null;
  targetSince: number;
  targetScore: number;
  path: V2[];
  pathIdx: number;
  dest: V2 | null;
  repathAt: number;
  pathFailed: boolean;
  moving: boolean;
  speedNow: number;
  behavior: Behavior;
  /** 6.0 pacts: safe conduct off the ground of this side, a pact with which has ended (pacts.ts). */
  passOf?: number;
  manual: ManualTask | null;
  queue: ManualTask[];
  cover: 0 | 1 | 2 | 3;
  fortId: number | null;
  lastDamagedAt: number;
  lastFiredAt: number;
  thinkAt: number;
  evacuateAt: number;
  /** Fixed strongpoints: immobile map-defined fortifications with an MG. */
  readonly fixed: boolean;
  readonly fixedFacing: number;
  /** Visual-only seed for squad layout. */
  readonly vseed: number;
  lastMoraleWipeAt: number;
  buildTargetId: number | null;
  status: string;
  /** Convoy state (supply trucks only). */
  cargo: number;
  truckState: 'load' | 'out' | 'unload' | 'return';
  truckDest: V2 | null;
  truckIdleSince: number;
  /** Last time a convoy handed this unit ammunition (or reached it). */
  lastSuppliedAt: number;
  /** Preferred wall-slide side (+1 / −1) when a building blocks the way. */
  slideSide: number;
  /** Motorized infantry riding its trucks (fast, but fights only after dismounting). */
  mounted: boolean;
  /** Mount/dismount in progress until this time. */
  mountUntil: number;
  /** 6.0 stage E (tow.ts): the player's standing choice that this gun is moved by hand, never behind its truck (command `holdTow`). */
  noTow?: boolean;
  /** 5.1 (march.ts): 'march' keeps long vehicle routes on roads, 'deployed' routes direct; unset = automatic. Not in snapshots. */
  movePosture?: 'march' | 'deployed';
  /** 5.1 column following (column.ts): speed share behind a friendly mover ahead (1 = free). Per-tick scratch. */
  columnMul?: number;
  /** 5.1 (movement.ts): a stopped vehicle turns its hull toward this heading (rad) at its hull rate; cleared when it gets a route. Not in snapshots. */
  faceHeading?: number;
  /** 5.2 (squadState.ts; foot units, in the snapshot): what it does in the fight and since when, what it lies behind, the way it faces (rad). */
  combat?: CombatState;
  combatAt?: number;
  coverKind?: CoverKind;
  face?: number;
  /** 6.0 (squadFrontage.ts; in the snapshot): deployed in fire teams over this frontage (m) across `frontDir` (rad, toward the enemy); absent / 0: compact. */
  frontageM?: number;
  frontDir?: number;
  /** Facing of the finished field work sheltering this unit (null = none). */
  worksFacing: number | null;
  /** Earliest time for the next local building detour search. */
  detourAt: number;
  /** Local detours planned on the current waypoint leg (repath after a few). */
  detours: number;
  /** Indirect-fire salvos since the battery last moved (shoot-and-scoot). */
  salvos: number;
  /** Current path stops at the navigation horizon (ask for the next stretch on arrival). */
  pathPartial: boolean;
  /** Cached terrain speed factor (ground × grade) and the tick it was sampled (perf). */
  terrainMul: number;
  terrainMulAt: number;
  /** Waypoint index whose "next leg is wall-free" test has been evaluated, and its result (perf). */
  legCheckIdx: number;
  legClear: boolean;
  /** Stuck watchdog: waypoint index and distance at the last progress, and when that was. */
  progressIdx: number;
  progressD: number;
  progressAt: number;
  /**
   * Last-resort watchdog on real displacement: where the unit stood when it last got 4 m
   * anywhere (detours and skipped waypoints advance the path index without moving it), and when.
   */
  movedX: number;
  movedZ: number;
  movedAt: number;
  /** Boxed into a closed yard (no raster way out): walks straight to open ground until then. */
  boxedUntil: number;
  /** When the displacement watchdog last walked it out of a stuck spot (see movement.ts). */
  unstuckAt: number;
  /** 2.2: walking to a stock / truck to rearm (hysteresis between logistics.rearm_below and rearm_until). */
  rearming: boolean;
  /** 2.2: earliest time to search for a rearm point again after none was found. */
  rearmAt: number;
  /** 3.0 (zoc.ts): inside an enemy front's zone of control until this time (moves at infiltration.zoc_speed_mul). */
  zocUntil: number;
  /** 3.0: rail trip in progress (rail.ts): walking to the station, waiting, or aboard (hidden). */
  rail: RailRide | null;
  /** 4.0 Tank Desant: infantry unit id riding on this tank, or null. */
  riderId?: number | null;
  /** 4.0 Tank Desant: tank unit id this infantry squad is riding on, or null. */
  ridingTankId?: number | null;
  /** 5.1 reinforcement lift (liftRide.ts): holds a ride ticket on a capital truck to its front (motorized for the trip). Not in snapshots. */
  liftRide?: boolean;
  /** 5.1 tactics (tacticsFire.ts): gone to ground until this time (harder to hit, fires slower); not in snapshots. */
  groundUntil?: number;
  /** 5.1 (fireHalt.ts): stands and fires, its route kept for later; may fire on the move. Not in snapshots. */
  fireHalt?: boolean;
  fireMove?: boolean;
  /** 5.2 what became of the unit's last movement goal; read it through goalState() (goalState.ts), written by the movement layer only. Not in snapshots. */
  goal?: import('./goalState').GoalRecord;
  /** 6.0: what its battle group gives it (groups/contracts.ts); written by groupExec.ts alone, read by unitAction.ts. */
  order6?: import('./groups/contracts').UnitTask;
  /** 6.0: what it is doing about it; written by unitAction.ts alone. */
  act6?: import('./groups/unitContext').Act6;
  /** A ship's own record (naval/ships.ts); only units of role `ship`, which stand in `world.ships`, have one. */
  ship?: import('./naval/ships').ShipState;
}

/**
 * A unit that is carried. By rail (3.0): board at station `from`, ride to `to`, then walk on to `dest`. By ship (a supply truck:
 * naval/seaSupply.board): `aboard` from the quay to the quay, no stations, `trainId` = -(id of the ship).
 */
export interface RailRide {
  /** `craft`: in a landing craft on its way from the ship to the beach (naval/seaLift.ts): in the open, to be seen and shot at. */
  stage: 'toStation' | 'waiting' | 'aboard' | 'craft';
  readonly from: number;
  readonly to: number;
  /** Final destination (updated when a new order arrives while aboard). */
  dest: V2;
  /** Train carrying the unit (−1 until boarded); a ship: minus its id. */
  trainId: number;
  /** When the current stage began (a walk to the station that takes too long is abandoned). */
  since: number;
}

/**
 * 2.2 universal directive of the supreme HQ (docs/V22_SPEC.md §1): one command for the whole army;
 * the force plan of the battle groups answers it (groups/forcePlan.ts).
 */
export type DirectiveKind = 'offensive' | 'advance' | 'defend' | 'fortify' | 'contract';

export interface Directive {
  readonly kind: DirectiveKind;
  /** Main effort / threatened place (optional). */
  readonly axis: V2 | null;
  /** Fortify only: a drawn line that becomes a permanent fortified zone. */
  readonly line: { readonly a: V2; readonly b: V2 } | null;
  readonly issuedAt: number;
  /** Issued by the player or chosen by the AI supreme HQ. */
  readonly manual: boolean;
  /** 3.0 (compliance.ts): the player insisted (re-issued within insist_window_s, or the Force toggle): a binding order. */
  readonly forced?: boolean;
  /** A stance only: the side is so much the stronger that its whole line goes forward (groups/stance.ts, template `press_above`). */
  readonly press?: boolean;
  /** 6.0 what the force plan makes of the direction the player named, or why it does not go there (groups/directiveAnswer.ts). */
  readonly answer?: { readonly key: string; readonly params: Record<string, string | number> };
}

/**
 * 2.1 fortified zone (筑垒地域): a permanent engineering project along a line, created by a
 * Fortify order and kept until finished, cancelled or lost — a later order to the same front
 * does not abandon it (user finding: 筑垒地域是永备工事). Works are built by fortplans.ts.
 */
export interface Zone {
  readonly id: number;
  readonly a: V2;
  readonly b: V2;
  readonly createdAt: number;
  /** Set by the supreme HQ to stop work and release what was escrowed. */
  cancelled: boolean;
}

export interface ProductionOrder {
  readonly id: number;
  readonly unitId: string;
  readonly facility: string;
  readonly slot: number;
  readonly manual: boolean;
  remaining: number;
  total: number;
  readonly costP: number;
  readonly costM: number;
  blocked: boolean;
  /** Finished, and held back because the capital is besieged (production.ts). */
  besieged?: boolean;
  /** Where the finished unit rolls out (its production place). */
  readonly spawn: V2;
  /** 2.2: production place (Place.id) whose queue and slot this order occupies. */
  readonly placeId: string;
}

/** 5.1 muster: per capital gate (index = capitalGates order), plain numbers so it clones with the faction. */
export interface MusterGateState {
  /** Earliest time the gate may roll the next unit out. */
  nextAt: number[];
  /** Since when completed orders wait at the gate (-1 = none waiting). */
  waitSince: number[];
  /** The long-wait note was given for the current wait. */
  noted: boolean[];
}

/**
 * 2.2 production / supply place (V22_SPEC §3–4): every capital, city and town. Owner is read live
 * from the objective (or the capital's faction); `stock` is its supply stock in cargo units.
 */
export interface Place {
  readonly id: string;
  readonly kind: PlaceKind;
  readonly pos: V2;
  /** Index in world.objectives (−1 for a capital). */
  readonly objIdx: number;
  /** Faction whose capital this is (−1 for a settlement). */
  readonly capitalOf: number;
  /** Economic-building slot positions (empty for the capital / villages). */
  readonly slotPos: readonly V2[];
  stock: number;
  /** Owner seen at the last logistics second (a change = stock lost, queue refunded). */
  lastOwner: number;
  /** 6.1 loads of heavy ammunition that lie here, by kind (heavyAmmo.ts, the one writer). */
  heavy?: Partial<Record<import('./heavyAmmo').HeavyKind, number>>;
  /** Time the place became contested (−1 = not contested). */
  contestedSince: number;
  /** The guns at the quay of a port (naval/ships.ts). */
  battery?: import('./naval/ships').Battery;
}

/** 2.2 economic building (工厂 / 征兵站 / 仓库) on a place's slot; hp 0 = ruin (rebuildable). */
export interface EconBuilding {
  readonly id: number;
  kind: EconKind;
  readonly placeId: string;
  readonly slot: number;
  readonly pos: V2;
  readonly facing: number;
  owner: number;
  hp: number;
  maxHp: number;
  /** Construction progress 0..1 (1 = working). */
  progress: number;
  /** Destroyed: rubble on the slot until rebuilt. */
  ruined: boolean;
}

export interface Faction {
  readonly id: number;
  /** 6.0 the register of battle groups (groups/battleGroups.ts). Plain data: it travels in the snapshot. */
  groups?: import('./groups/battleGroups').GroupRegister;
  /** 6.0 the memory of the force plan (groups/forcePlan.ts). Plain data: it travels in the snapshot. */
  forcePlan?: import('./groups/forcePlan').PlanMemory;
  /** Ships being built, sea lanes, the fleet's money (naval/ships.ts). Plain data: it travels in the snapshot. */
  navy?: import('./naval/ships').Navy;
  /** 6.1 what the side has said about its aircraft (air.ts). */
  air: import('./air').AirOrders;
  /** It has seen an enemy aircraft (6.1): from then on its army has anti-aircraft guns. */
  airMet?: boolean;
  /** Set aside for the next aircraft or refit (airPlan.ts); `want`: there is one to pay for. */
  airFund: { p: number; m: number; want: boolean };
  readonly color: string;
  readonly roman: string;
  readonly isPlayer: boolean;
  readonly cityIdx: number;
  /** The parameters this side's HQ commands by (template.ts). */
  readonly template: import('./template').TacticalTemplate;
  readonly difficulty: Difficulty;
  alive: boolean;
  eliminatedAt: number | null;
  p: number;
  m: number;
  alloc: [number, number, number];
  locks: [boolean, boolean, boolean];
  autoEconomy: boolean;
  /** 2.2.1: the steward invests in economic buildings (default on, the player can hand it back). */
  autoInvest: boolean;
  /** 3.0.1: the HQ staff buy upgrades for the player too (upgrades.aiBuy); off = research by hand only. */
  autoResearch: boolean;
  /** 3.0.1: the engineers lay road links / repair rail on their own for the player too (transportjobs.thinkTransport). */
  autoEngineering: boolean;
  /** Nothing rolls out of the capital: a superior enemy in the town or around it (capitalState.capitalSecond, once a second). */
  besieged?: boolean;
  /** No way out of the capital is open (capitalState.capitalSecond, once a second). */
  cutOff?: boolean;
  /** 3.0.1: the HQ commands the player's side while no manual directive is in force (directive.autoCommandActive). */
  autoCommand: boolean;
  /** 6.0: the raiding groups the player wants (raiders.ts); absent: the commander decides. */
  raidGroups?: number;
  /** 6.1: the rocket batteries the player wants (groups/salvoPlan.ts); absent: the commander decides. */
  salvoGroups?: number;
  /** 6.4: the same for the missile trucks. */
  missileGroups?: number;
  /** 6.1: what the rocket batteries are doing and the player's salvos (groups/salvoPlan.ts), and the loads being made (heavyAmmo.ts). Plain data. */
  salvo?: import('./groups/salvoPlan').SalvoBoard;
  heavyOrders?: import('./heavyAmmo').HeavyOrder[];
  /** 3.0.1: why the engineers' last HQ think started no job (i18n key `eng.why.*`; '' = not thought yet). */
  autoEngReason: string;
  stewardHoldUntil: number;
  stewardLastDir: number;
  stewardReason: string;
  stewardParams: Record<string, string | number>;
  resolve: number;
  popPresent: number;
  popReserved: number;
  logistics: number;
  supplyDemand: number;
  weights: Record<string, number>;
  /** What he has cancelled of the automatic, by type: taken off its number (production.declineOrder). */
  declined?: Record<string, number>;
  /** The type whose order he has just cancelled: the slot goes to another first (production.automatic). */
  passOver?: string;
  /** The weights of the mix he chose at the start: what resetProduction goes back to. */
  startWeights?: Record<string, number>;
  /** Why the automatic does not build a type now, furthest below its number first (production.Why; `for`: who has the room or the money). */
  why?: Record<string, { k: Why; for?: string }>;
  /** The army its automatic production builds toward: units of each type that are to stand (production.ts, once a second; the cards show it). */
  army?: Record<string, number>;
  /** Trucks the convoys ask for, mean of the last minute. */
  truckNeed?: number;
  caps: Record<string, number>;
  paused: Record<string, boolean>;
  /** Set aside for the unit that is furthest below its number and cannot be paid yet (production.saveSecond); `for` = its type, null = nobody waits for money. */
  saving?: { p: number; m: number; for: string | null };
  /** Population lost so far, what of it the scheduler has seen, and the mean a minute (production.countLosses). */
  losses?: { pop: number; seen: number; perMin: number };
  /** Pace of the last minutes, a minute: growth of the population cap, P and M spent on other things than units (production.keepPace). */
  pace?: { cap: number; otherP: number; otherM: number; secs: number; lastCap: number; lastP: number; lastM: number };
  /** Engineers the waiting works ask for, standing and on order (fortplans.requestEngineers; 0 = none). */
  engineersAsked?: number;
  /** Theatre commander state (directives, attack bias). */
  command: HighCommand;
  /** 2.2: total supply stock over the faction's places (display; the stocks live on world.places). */
  depot: number;
  /** 2.2: income from economic buildings (per minute, included in incomeP / incomeM). */
  econP: number;
  econM: number;
  /** 2.2 AI: P/M set aside for the next economic building (econai.ts); `active` = a safe slot exists. */
  econFund: { p: number; m: number; active: boolean };
  /** P + M spent on economic buildings so far (investment share metric). */
  econInvested: number;
  orders: ProductionOrder[];
  /** 5.1 muster (muster.ts): per capital gate, the roll-out clock (created on first use; plain data, travels with the faction). */
  musterGates?: MusterGateState;
  /** The player's own orders that have not started; `placeId` = queued at a chosen place (2.2). */
  manualQueue: { id: number; unitId: string; placeId?: string; why?: { k: Why; for?: string } }[];
  /** 2.2: the supreme HQ's universal directive (player: `setDirective`; AI: groups/stance.ts). */
  directive: Directive;
  /** 6.0 battle groups: whether the side's own HQ attacks at all (groups/stance.ts); `directive` then is the name of what the plan does (groups/directiveName.ts). */
  stance?: Directive;
  /** Permanent fortified-zone projects (2.1). */
  zones: Zone[];
  zoneSeq: number;
  /** 6.0 drawn defence lines (drawnOrders.ts; created on first use, plain data, travels with the faction). */
  drawn?: import('./drawnOrders').DrawnOrders;
  /** 6.0 stage C: the open engineer jobs, best rank first (engineerJobs.ts; plain data for the panel). */
  engJobs?: import('./engineerJobs').EngineerJobView[];
  incomeP: number;
  incomeM: number;
  /** 6.0 stage D step 4: M spent on supply entering the stocks, over the match (settlements.stockSecond). */
  supplyPaid?: number;
  overflowWarnAt: number;
  hqProgress: Record<number, number>;
  lostUnits: number;
  producedUnits: number;
  spentTotalP: number;
  spentTotalM: number;
  aiThinkAt: number;
  /** Supply trucks of this faction hit recently (id, time, where: the first shots may kill it); escorts read this short list (perf). */
  trucksUnderFire: { id: number; at: number; pos?: V2 }[];
  /** 3.0 unit upgrades: owned bits and the research at the capital (upgrades.ts). */
  upgrades: UpgradeState;
}

/** 3.0 per-faction upgrade tree state (upgrades.ts). */
export interface UpgradeState {
  /** Bit k set = item UPGRADE_IDS[k] researched. */
  owned: number;
  /** Research under way (one at a time): item, start, end and the price paid (refunds). */
  research: { id: string; startedAt: number; endsAt: number; p: number; m: number } | null;
  /** AI: next purchase check; income samples (P + M per minute) for the trend test. */
  aiAt: number;
  incomeSamples: number[];
  /** AI: the item it is saving for and the P/M set aside for it (a share of income, like econFund). */
  want: string | null;
  fundP: number;
  fundM: number;
}

export interface Objective {
  readonly id: string;
  readonly type: ObjectiveType;
  readonly pos: V2;
  readonly name: { zh: string; en: string };
  readonly kind: 'point' | 'village' | 'town' | 'city';
  readonly strategic: boolean;
  /** Capture radius (m). */
  readonly radius: number;
  owner: number;
  progress: Record<number, number>;
  contested: boolean;
  activeAt: number;
}

export type ProjectileKind = 'ap' | 'shell';

export interface Projectile {
  readonly id: number;
  readonly owner: number;
  readonly weapon: WeaponDef | null;
  readonly kind: ProjectileKind;
  pos: V3;
  prev: V3;
  vel: V3;
  readonly targetId: number | null;
  readonly intendedHit: boolean;
  readonly sourceId: number;
  /** Attacker unit type for the stats ledger. */
  readonly srcType: string;
  readonly damage: number;
  readonly blastRadius: number;
  readonly suppression: number;
  readonly penetration: number;
  age: number;
  done: boolean;
}

/** 2.0: pillbox (炮楼) and bunker (堡垒) are engineer-built defensive buildings manned by squads. */
export type FortKind = 'field_cover' | 'mg_bunker' | 'trench' | 'sandbag' | 'pontoon' | 'pillbox' | 'bunker'
  /** 3.0 (V30 §8, worksTiers.ts / capitalDefence.ts). */
  | 'fortress' | 'at_emplacement' | 'strongpoint' | 'minefield'
  /** 5.2 (beltWorks.ts): works built into a trench line of level 2 / 3 / 4. */
  | 'mg_nest' | 'gun_casemate' | 'mg_cupola' | 'gun_fort'
  /** 6.0 stage C (wire.ts): one section of a wire belt, start to end. */
  | 'wire';

/** 5.2: a built-in work a trench section will get (`replaceId`: rebuilt in place from that work). */
export interface BeltSite {
  readonly kind: FortKind;
  readonly pos: V2;
  readonly replaceId?: number;
}

export interface Fort {
  readonly id: number;
  owner: number;
  /**
   * field_cover: sandbagged foxhole (1 squad). mg_bunker: concrete MG nest.
   * trench: dug line from start to end (siege works / field lines; many squads along it).
   * sandbag: barricade wall across a street or town edge, start to end (town defence).
   * pontoon: engineer bridge (start/end = banks).
   * 3.0: changes in place when engineers upgrade it (pillbox → bunker → fortress).
   */
  kind: FortKind;
  readonly pos: V2;
  readonly facing: number;
  /** Pontoon bridges: span endpoints (bank to bank) and deck length. */
  readonly start?: V2;
  readonly end?: V2;
  readonly length?: number;
  hp: number;
  maxHp: number;
  progress: number;
  occupant: number | null;
  /** Defensive buildings: squads it can hold (default 1); occupants beyond `occupant` (bunkers). */
  capacity?: number;
  occupants?: number[];
  /** 3.0: trench tier (1 = fortified trench); an engineer upgrade in progress; perimeter works are never cleared. */
  tier?: number;
  /** 5.2: a trench bay's upgrade also carries its work seconds and the built-in works it installs. */
  upgrade?: { readonly to: FortKind; progress: number; readonly seconds?: number; readonly works?: readonly BeltSite[] } | null;
  permanent?: boolean;
  /** 5.2 trench levels (belt*.ts): the bay a built-in work belongs to (its ruin stays while the bay stands). */
  bayId?: number;
  /** 5.2 built-in work: since when its crew is dead (s), and for how long only the enemy holds the ground (s). */
  crewDeadAt?: number;
  takenS?: number;
  /** 5.2 trench bay: tier ordered by the player (upgradeLine), and when it was finished (s). */
  goal?: number;
  doneAt?: number;
  /** 5.0: a `pontoon` work site that repairs fallen bridge site `repairOf` (bridgeRepair.ts). */
  repairOf?: number;
}

export type FxEvent =
  | { t: 'muzzle'; pos: V3; dir: number; big: boolean; weapon: string }
  | { t: 'tracer'; from: V3; to: V3; hit: boolean; weapon: string }
  /** `radius` tells the ordnance (and what works, craters and sounds see); `burst` = the blast radius against troops when it is wider (5.1 artillery splash scale): the size of flash, smoke and dust. */
  | { t: 'explosion'; pos: V3; radius: number; kind: ProjectileKind | 'he'; burst?: number }
  | { t: 'death'; pos: V3; vehicle: boolean; unitType: string }
  | { t: 'ricochet'; pos: V3 }
  /** 6.1: an anti-aircraft shell bursting in the air. */
  | { t: 'flak'; pos: V3 };

export interface LogEntry {
  readonly tick: number;
  readonly key: string;
  readonly params: Record<string, string | number>;
  readonly faction: number;
  readonly severity: 'info' | 'warn' | 'alert';
}

export interface MatchConfig {
  /** 'generated' = procedural map from seed (default); the two hand-made maps remain as test maps. */
  readonly mapId: 'generated' | 'greystone_pinecreek' | 'four_cities' | 'two_wings';
  readonly mapSize?: 'medium' | 'large';
  /** The land of a generated map: plains (default) or mountains (highland.ts). */
  readonly land?: import('./mapgen').MapLand;
  /** Force-size multiplier (default from rules.json proposed_defaults.army_scale). */
  readonly armyScale?: number;
  readonly factions: number;
  readonly infoMode: InfoMode;
  readonly seed: number;
  readonly difficulty: Difficulty;
  /** Configuration of the tactical template per slot, 1 ... ('random' or absent: drawn from the seed, all different while they last). */
  readonly templates?: readonly (import('./template').TemplateChoice | undefined)[];
  readonly playerSlot: number;
  readonly spectate?: boolean;
  /** 6.0 pacts in wars of three and four sides (pacts.ts). Only `true` turns them on: the set-up panel says so by default, tests and labs ask for them. */
  readonly pacts?: boolean;
  /** 'ffa' (default) = everyone hostile; '2v2' = Coalition War (slots 0 & 2 vs. slots 1 & 3). */
  readonly teams?: 'ffa' | '2v2';
}

export interface MatchResult {
  readonly winners: number[];
  readonly reason: 'last_standing' | 'mutual';
  readonly tick: number;
}
