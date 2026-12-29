import type { UnitDef } from '../../data/types';
import type { Faction, Place, Unit, V3 } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { placeOwner } from '../settlements';
import type { HarbourDef } from './coast';
import type { Danger } from './seaNav';

/**
 * THE SHIPS OF A WAR (docs/NAVAL_DESIGN.md 3.1). A ship is a `Unit` found by its id in `world.units`, but it stands in its own
 * roster `world.ships`: `aliveUnits`, `unitsOf` and the spatial hash hold what is on land, and whoever reads those does not see
 * the sea. What a ship is about to do is its `ship` record, written by navalExec.ts (sailing, loading) and fleetPlan.ts (tasks).
 */
export interface ShipSpec {
  readonly lengthM: number;
  readonly beamM: number;
  /** Metres a second it gains (and loses) in a second. */
  readonly accel: number;
  /** What it counts for in a fight at sea (a destroyer: 1). */
  readonly worth: number;
  /** Shells of one salvo (their scatter: indirectTable.ts). */
  readonly salvo: number;
  /** So many times the interval of its guns between two salvos at troops ashore (at ships and at the battery of a port: once). */
  readonly ashore: number;
  /** Its chance to shoot down one missile that comes down near it (coastMissile.ts). */
  readonly intercept: number;
}
export const SHIPS: Readonly<Record<string, ShipSpec>> = {
  supply_ship: { lengthM: 58, beamM: 10, accel: 0.8, worth: 0, salvo: 0, ashore: 1, intercept: 0 },
  merchant_ship: { lengthM: 66, beamM: 11, accel: 0.8, worth: 0, salvo: 0, ashore: 1, intercept: 0 },
  troop_ship: { lengthM: 84, beamM: 13, accel: 0.8, worth: 0, salvo: 0, ashore: 1, intercept: 0 },
  destroyer: { lengthM: 76, beamM: 9, accel: 1.3, worth: 1, salvo: 4, ashore: 1, intercept: 0.45 },
  submarine: { lengthM: 62, beamM: 6, accel: 0.9, worth: 1, salvo: 0, ashore: 1, intercept: 0 },
  carrier: { lengthM: 134, beamM: 21, accel: 0.45, worth: 2.5, salvo: 2, ashore: 1, intercept: 0.25 },
  battleship: { lengthM: 112, beamM: 17, accel: 0.5, worth: 5, salvo: 9, ashore: 1.5, intercept: 0.2 },
};
/** What a yard builds (merchant ships come over the sea: seaTrade.ts). */
export type ShipType = 'supply_ship' | 'troop_ship' | 'destroyer' | 'submarine' | 'battleship' | 'carrier';
export const SHIP_TYPES: readonly ShipType[] = ['supply_ship', 'troop_ship', 'destroyer', 'submarine', 'battleship', 'carrier'];
export const isShip = (d: UnitDef): boolean => d.role === 'ship';
export const isWarship = (u: Unit): boolean => isShip(u.def) && u.primary !== null;
export const isSupplyShip = (u: Unit): boolean => u.def.arm === 'supply_ship';
export const isTroopShip = (u: Unit): boolean => u.def.arm === 'troop_ship';
/** A merchant ship: nobody commands it, neither the player nor the fleet (seaTrade.ts). */
export const isMerchant = (u: Unit): boolean => u.def.arm === 'merchant_ship';
export const isSubmarine = (u: Unit): boolean => u.def.arm === 'submarine';
/** Has torpedo tubes. */
export const hasTubes = (u: Unit): boolean => loadsOf(u) > 0;
/** Spreads of torpedoes ship `u` has when she leaves port. */
export const loadsOf = (u: Unit): number => TORPEDO.loads[u.def.id] ?? 0;
/** A submarine at sea is under water: no shell harms her, and she is seen only from near by (navy.seaSight). In port (this near it, m: `portM`) she lies on the surface. */
export const DIVE = { depthM: 4.6, sinkMps: 0.8, seenM: 150, hunterM: 330, loudS: 12, loudM: 420, portM: 330 } as const;
export const dived = (world: World, u: Unit): boolean => isSubmarine(u) && u.y < world.map.sea!.level - DIVE.depthM / 2;
export const specOf = (u: Unit): ShipSpec => SHIPS[u.def.id];

/** What a ship is doing. `player`: on his order, the fleet command leaves it alone until he hands it back. */
export type ShipTask =
  /** Lies at anchor off a port (a warship is repaired and takes ammunition there). */
  | { kind: 'port'; place: string }
  /** Supply ships: take cargo and trucks at `place` for `dest`; carry them; hand them over. */
  | { kind: 'load'; place: string; dest: string }
  | { kind: 'haul'; dest: string }
  | { kind: 'unload'; place: string }
  /** Troop ships: carry that battle group over the sea (BattleGroup.sea; seaLift.ts). */
  | { kind: 'lift'; group: number }
  /** Merchant ships: bring what is `left` (0..1) of a cargo to `place`; sail off over the edge of the map (`gone`: she has). */
  | { kind: 'trade'; place: string; left: number }
  | { kind: 'leave'; at: V2; gone: boolean }
  /** Warships: go with a supply or merchant ship; fight a ship; stand off an enemy port. */
  | { kind: 'escort'; ship: number }
  | { kind: 'attack'; target: number }
  | { kind: 'blockade'; place: string; at: V2 }
  /** (the player's order: that place and no other) */
  | { kind: 'bombard'; at: V2; from: V2; shots: number }
  /** Support of the land war: goes to and fro off the coast at `from` and shells what lies in reach, `at` first seen there (squads.bestStation). */
  | { kind: 'support'; at: V2; from: V2; shots: number }
  /** In a squadron: astern of the ship `after`, or in the screen round it (`screen`: which place there; -1: astern). */
  | { kind: 'form'; after: number; screen: number }
  /** The player's: go there, stay there. */
  | { kind: 'move'; at: V2 }
  | { kind: 'hold' };

/** So far off her way (rad), at this share of her speed (below 0: astern), `round`: while the bow comes round. */
export interface Course { off: number; pace: number; round: boolean }

export interface ShipState {
  task: ShipTask;
  player: boolean;
  /** Game second the task, or the step of it a ship is at, began. */
  since: number;
  path: V2[];
  pathIdx: number;
  /** Where the path leads (null: nowhere). */
  goal: V2 | null;
  /** Cargo (SP) and the trucks (or the troops) aboard; the trucks it has called to the quay. */
  sp: number;
  aboard: number[];
  called: number[];
  /** Seconds it has made no way although it wants to. */
  stuckS: number;
  /** When it came to the port of its task and began to wait for the berth (null: not yet): the first to come goes in first. */
  cameAt: number | null;
  /** What the player has told it to do after this. */
  queue: ShipTask[];
  /** The place it was to shell last and had no line of fire to (`support`: where it lay then). */
  noShot: V2 | null;
  /** The share of its speed it makes now (navalExec.ts, seaLift.ts: ships that sail together). */
  pace: number;
  /** How fast she swings now (rad/s, + to starboard): the rudder needs time (seaNav.ts). */
  yaw: number;
  /** ... and what she does about the ships and shoals ahead (seaNav.ts). */
  course: Course;
  /** Spreads of torpedoes left, and when the tubes are laid again (navalFire.ts). */
  fish: number;
  fishAt: number;
  /** ... and the depth charges. */
  chargeAt: number;
  /** ... and when its anti-aircraft guns can take on the next missile (coastMissile.ts). */
  flakAt: number;
  /** Salvos fired one after the other at the same target: the fall of shot is seen and the aim put right (navalFire.ts). */
  ranged: number;
  /** Where on land they were laid last. */
  laid: V2;
  /** The troop ship whose landing this destroyer sails with, till it is ashore (fleetPlan.ts). */
  ward: number | null;
}

/** Order of one ship in the yard of a port. Not `paid` yet: the player's, which has the slip and waits for its money (`Navy.fund`). */
export interface ShipOrder { readonly id: number; readonly unitId: ShipType; readonly place: string; done: number; readonly seconds: number; readonly byPlayer: boolean; paid: boolean }

/** A sea lane of a side. `link`: 0 open, 1 threatened, 2 shut. */
export interface Lane { readonly dest: string; source: string; link: 0 | 1 | 2; path: V2[] }

/** Ships that sail and fight as one (squads.ts): the first leads, her battleships astern of her, the destroyers round them. */
export interface Squad { readonly id: number; ships: number[] }

/** The navy of a side. Plain data: it travels in the snapshot with the faction record. */
export interface Navy {
  orders: ShipOrder[];
  lanes: Lane[];
  /** The player's word on the lane to a port: always, never (absent: the fleet command decides). */
  laneWish: Record<string, 'on' | 'off'>;
  /** The fleet command builds and leads by itself. */
  auto: boolean;
  /** Money set aside for the next ship: the player's that waits for it (fleetPlan.payHis), else `want`. */
  fund: { p: number; m: number };
  want: ShipType | null;
  seq: number;
  /** Trade (seaTrade.ts): goods landed and not yet sold (their worth in P and M); when the next merchant ship may set out for each port. */
  goods: { p: number; m: number };
  nextTrade: Record<string, number>;
  /** For the war report (`trade`: P and M together, prizes with them; `tradeLost`: merchant ships). */
  /** Hostile warships it has seen and that are not known to be sunk (ids); the fleet stays at its home port because one enemy's are so much stronger (both: fleetPlan.ts). */
  foes: number[];
  shelter: boolean;
  squads: Squad[];
  /** Places a landing failed at, and what of the enemy stood there (landing.ts). */
  missed: Record<string, number>;
  tally: { shipped: number; trucks: number; sunkSp: number; sunk: number; lost: number; trade: number; tradeLost: number };
}
export const newNavy = (): Navy => ({ orders: [], lanes: [], laneWish: {}, auto: true, fund: { p: 0, m: 0 }, want: null, seq: 1, goods: { p: 0, m: 0 }, nextTrade: {}, foes: [], shelter: false, squads: [], missed: {}, tally: { shipped: 0, trucks: 0, sunkSp: 0, sunk: 0, lost: 0, trade: 0, tradeLost: 0 } });

export const navyOf = (f: Faction): Navy => (f.navy ??= newNavy());

/**
 * TORPEDOES: a destroyer and a submarine have `loads` spreads of `spread` and take new ones on in port. They run straight at `speed` just under the water, strike the first hull in
 * their way, and leave a track that can be seen. She lets them go within `launchM` when no friend is in the way (navalFire.ts).
 */
export const TORPEDO = { weapon: 'torpedo', loads: { destroyer: 2, submarine: 5 } as Readonly<Record<string, number | undefined>>, spread: 4, fanDeg: 3.2, launchM: 480, minM: 110, speed: 58, runM: 900, gapS: 45, armM: 60 } as const;

export const newShipState = (now: number, type: string): ShipState => ({ task: { kind: 'hold' }, player: false, since: now, path: [], pathIdx: 0, goal: null, sp: 0, aboard: [], called: [], stuckS: 0, cameAt: null, queue: [], noShot: null, pace: 1, yaw: 0, course: { off: 0, pace: 1, round: false }, fish: TORPEDO.loads[type] ?? 0, fishAt: 0, chargeAt: 0, flakAt: 0, ranged: 0, laid: { x: 0, z: 0 }, ward: null });

/**
 * The gun battery at the quay of every port: it belongs to whoever holds the town. It delays warships and makes them pay, it does not close the
 * coast: a pair of destroyers silences it, under fire it shoots half as fast (`underFireS` after a hit), and while a hostile warship is seen near
 * (`clearM`) nobody repairs it. Knocked out it has `hp` below 0, which the repair must make up first: it fires again with the share `backAt` of its strength.
 */
export interface Battery {
  hp: number; cooldown: number; hitAt: number; dir: number;
  /** The side whose HOME PORT this is (its nearest port to the capital when the match begins; -1: nobody's), where its heavy guns stand, and which of them fires next. */
  readonly home: number; readonly guns: readonly V3[]; next: number;
}
export const BATTERY = { hp: 6000, weapon: 'coastal_gun', guns: 2, repairPerS: 20, repairAfterS: 60, clearM: 800, underFireS: 8, backAt: 0.5, spPerShot: 0.6, muzzleY: 5 } as const;
/**
 * THE HOME PORT: a row of heavy guns along the shore that fire at ships only and that nothing at sea or in the air can hurt, so that a side that has lost
 * the sea keeps a harbour to build and lie in. They cover the waters before the port and no more, fire
 * one after the other, and have magazines of their own. They serve nobody but the side whose home it is: when the town falls the crews spike them (the new owner has the ordinary battery), and they are
 * manned again when it is won back.
 */
export const HOME_PORT = { weapon: 'home_gun', guns: 8, muzzleY: 7, stepM: 30, inlandM: [9, 26], alongM: 420 } as const;
export const homeWorks = (p: Place, owner: number): boolean => !!p.battery && owner >= 0 && p.battery.home === owner && p.battery.guns.length > 0;
/** Reach (m) of the guns of port `p` in the hands of `owner` (0: they are silent). */
export function gunReach(world: World, p: Place, owner: number): number {
  if (!p.battery || owner < 0) return 0;
  const id = homeWorks(p, owner) ? HOME_PORT.weapon : p.battery.hp > 0 ? BATTERY.weapon : null;
  return id ? world.data.weapons.get(id)?.range ?? 0 : 0;
}

export function harbourOf(world: World, place: string): HarbourDef | null {
  const list = world.map.sea?.harbours;
  if (list) for (const h of list) if (h.place === place) return h;
  return null;
}

/** Waters no ship of side `f` goes into by itself: under the heavy guns of a hostile home port. */
export function forbidden(world: World, f: number): Danger[] {
  const out: Danger[] = [];
  for (const h of world.map.sea?.harbours ?? []) {
    const p = world.places.find((q) => q.id === h.place);
    const o = p ? placeOwner(world, p) : -1;
    if (p && world.isHostile(f, o) && homeWorks(p, o)) out.push({ pos: h.quay, r: gunReach(world, p, o) + 40 });
  }
  return out;
}

/** The farthest a ship fires at another (m): a mark that moves is not hit from as far as a place on land. */
export const seaRange = (u: Unit): number => Math.min(SEA_FIGHT_M, u.primary?.range ?? 0);
const SEA_FIGHT_M = 880;

/** Half the length of the line that stands for a hull (m): the hull is a line as long as the ship, as thick as its beam. */
const halfHull = (u: Unit): number => { const s = specOf(u); return Math.max(0, (s.lengthM - s.beamM) / 2); };

/** The water between two hulls (m; below 0: one is in the other) and the way `u` must go to have more of it (a unit vector). */
export interface HullGap { m: number; x: number; z: number }

/** The gap between ship `u` lying at `p` with heading `a` and ship `o` lying at `q`; null: farther apart than `within`. */
export function hullGap(u: Unit, p: V2, a: number, o: Unit, q: V2, within: number): HullGap | null {
  const hu = halfHull(u);
  const ho = halfHull(o);
  const beams = (specOf(u).beamM + specOf(o).beamM) / 2;
  const dx = p.x - q.x;
  const dz = p.z - q.z;
  if (Math.hypot(dx, dz) > hu + ho + beams + within) return null;
  const ux = Math.cos(a) * hu;
  const uz = Math.sin(a) * hu;
  const ox = Math.cos(o.heading) * ho;
  const oz = Math.sin(o.heading) * ho;
  // Two lines are nearest at an end of one of them. (x, z): from the hull of `o` to the hull of `u`.
  let d = Infinity;
  let x = 0;
  let z = 0;
  const lu = Math.max(1e-6, hu * hu);
  const lo = Math.max(1e-6, ho * ho);
  for (let k = -1; k <= 1; k += 2) {
    // an end of u against the line of o
    const ex = dx + ux * k;
    const ez = dz + uz * k;
    const t = Math.max(-1, Math.min(1, (ex * ox + ez * oz) / lo));
    const h = Math.hypot(ex - ox * t, ez - oz * t);
    if (h < d) { d = h; x = ex - ox * t; z = ez - oz * t; }
    // an end of o against the line of u
    const fx = ox * k - dx;
    const fz = oz * k - dz;
    const s = Math.max(-1, Math.min(1, (fx * ux + fz * uz) / lu));
    const g = Math.hypot(fx - ux * s, fz - uz * s);
    if (g < d) { d = g; x = ux * s - fx; z = uz * s - fz; }
  }
  const side = (ax: number, az: number, bx: number, bz: number): number => ax * bz - az * bx;
  const crossed = side(ox, oz, dx - ux, dz - uz) * side(ox, oz, dx + ux, dz + uz) < 0 && side(ux, uz, -dx - ox, -dz - oz) * side(ux, uz, -dx + ox, -dz + oz) < 0;
  // (one across the other: back over the nearest end)
  const m = (crossed ? -d : d) - beams;
  if (m > within) return null;
  if (d < 0.01) { const b = o.heading + (u.id > o.id ? 1 : -1) * Math.PI / 2; return { m, x: Math.cos(b), z: Math.sin(b) }; }
  const n = (crossed ? -1 : 1) / d;
  return { m, x: x * n, z: z * n };
}

/** Distance (m) from `p` to the hull of ship `u` (0: on it). */
export function hullDist(u: Unit, p: V2): number {
  const s = specOf(u);
  const half = halfHull(u);
  const c = Math.cos(u.heading);
  const n = Math.sin(u.heading);
  const along = Math.max(-half, Math.min(half, (p.x - u.pos.x) * c + (p.z - u.pos.z) * n));
  return Math.max(0, Math.hypot(p.x - u.pos.x - c * along, p.z - u.pos.z - n * along) - s.beamM / 2);
}

/** Ships of side `f` afloat. */
export const shipsOf = (world: World, f: number): Unit[] => world.ships.filter((u) => u.owner === f && u.hp > 0);

/** A hostile ship as far as `f` knows: where it is, or where it was last seen (the memory of `sim.updateVisibility`). */
export interface KnownShip { readonly u: Unit; readonly pos: V2; readonly seen: boolean }
export function knownShips(world: World, f: number): KnownShip[] {
  const out: KnownShip[] = [];
  for (const u of world.ships) {
    if (u.hp <= 0 || !world.isHostile(f, u.owner)) continue;
    if (world.knows(f, u)) out.push({ u, pos: u.pos, seen: true });
    else {
      const s = world.lastSeen[f]?.get(u.id);
      if (s) out.push({ u, pos: s.pos, seen: false });
    }
  }
  return out;
}

/** The weight of a warship in a fight at sea now. */
export const shipWorth = (u: Unit): number => specOf(u).worth * (0.3 + (0.7 * u.hp) / u.def.maxHp) * (u.ammo > 0.05 ? 1 : 0.2);
/** The weight of side `f`'s own warships within `r` of `p`. */
export const ownWorth = (world: World, f: number, p: V2, r: number): number => world.ships.reduce((a, u) => a + (u.owner === f && u.hp > 0 && u.primary && dist(u.pos, p) <= r ? shipWorth(u) : 0), 0);

/** Is there a working battery of a side hostile to `f` at the port `p`? (Everybody knows whose flag flies over a town.) */
export const batteryAgainst = (world: World, f: number, p: Place, owner: number): boolean => owner >= 0 && world.isHostile(f, owner) && !!p.battery && p.battery.hp > 0 && !homeWorks(p, owner);
