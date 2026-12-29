import { inTheAir, knowsPlane } from '../../sim/air';
import type { PlaneKind } from '../../sim/airTable';
import type { LogEntry, Unit } from '../../sim/types';
import { dist, type V2 } from '../../sim/vec';
import type { World } from '../../sim/world';

/** Every moment, and the slots its lines may use besides {p} {h} {a} (textEventsZh.ts). */
export const MOMENTS = {
  lossFoot: 'xf', lossTank: 'xf', lossGun: 'xf', lossTruck: 'xf', lossShip: 'xf', lossBigShip: 'xf', lossRail: 'xf', killFoot: 'ef', killTank: 'ef', killGun: 'ef', killTruck: 'ef', killShip: 'ef', killBigShip: 'ef', killRail: 'ef',
  rout: '', rally: '', pinned: 'ef', shelled: '', hitFoot: 'ef', hitTank: '', critFoot: 'f', critTank: '', ammoLow: 'ef', ammoOut: '', resupplied: '', refit: '',
  rocketHit: '', missileHit: '', railHit: '', navalHit: '', bombed: '', raidWarn: 'n', prisoners: '', pactMade: 'f', pactEnd: 'f', sideOut: 'f', landed: '', landHold: '',
  taken: '', takenFree: '', lost: 'f', contest: 'f', contestOut: 'f', cut: '', ring: '', relinked: '', fresh: '',
  foeFoot: 'efd', foeTank: 'efd', duel: 'efd', tankFoot: 'efd', tankGun: 'efd', mgFire: 'efd', atFire: 'efd', mortarFire: 'efd', artyFire: 'efd', salvoFire: 'efd', assault: 'efd',
  lastStand: 'efdn', tacticalFire: '', missileFire: '', railFire: '', heavyHelp: '', shoreFire: 'ef', subFight: '', craftRun: '', beachFight: 'efd', foeBomber: '', ownBomber: '',
  aaPlane: 'BR', foePlane: 'BR', ownPlane: '', dogfight: '', foeDown: '', ownDown: '', spotted: 'efdnm', spottedTank: 'efdnm', outnumbered: 'efdnm', upperhand: 'efdnm', retreat: '', withdraw: '', homeThreat: '', enemyCapital: 'f',
  advance: '', tankMove: '', ride: '', desant: '', houseQuiet: '', woodQuiet: '', fieldQuiet: '', tankIdle: '', gunIdle: '', aaWatch: '', truckOut: '', truckBack: '',
  mourn: 'x', afterBattle: '', alone: '', missileIdle: '', railMove: '', railIdle: '', engRoad: '', engRail: '', engBridge: '', recon: '', commander: '', garrison: '', morning: '', noon: '', dusk: '', letter: '', food: '', joke: '', thought: '', veteran: '', longWar: '', gaining: '', losing: '',
  seaPatrol: '', seaFight: '', seaHaul: '', subPatrol: '', carrierSea: '', convoy: '', troopSea: '', tradeSea: '', aboard: '',
} as const;
export type MomentKey = keyof typeof MOMENTS;

/**
 * WHAT THE TROOPS WOULD WIRE HOME. Reads the mirror world of the main thread and nothing else: no order, no state of the
 * simulation depends on it, its dice are the caller's. `scan` (about once a second) compares every own unit with what it was
 * and keeps what happened for a few seconds; `next` (every few seconds, when the feed wants a line) takes one of those, or
 * looks at a dozen units and asks what they are doing. It speaks of an enemy only when `world.knows` him.
 */
export interface Moment {
  /** Which pack of texts (texts.ts). */
  readonly key: MomentKey;
  readonly from: Unit;
  /** Its strength and ammunition (0 to 1) when it happened. */
  readonly hp: number;
  readonly ammo: number;
  readonly at: V2;
  /** The place the text means (a settlement by its id); absent: where the sender stands. */
  readonly place?: string;
  /** Type ids of the own unit lost and of the enemy unit; the side of the enemy. */
  readonly lost?: string;
  readonly enemy?: string;
  readonly foe?: number;
  readonly metres?: number;
  readonly foes?: number;
  readonly friends?: number;
  readonly plane?: PlaneKind;
}

export const WIRE = {
  /** Aircraft of two sides so near to each other are at it. */
  dogfightM: 220,
  /** What has happened is news for so many game seconds. */
  newsS: 25,
  /** Units looked at when a line is wanted and nothing has happened. */
  sample: 12,
  /** So many of them out of those in a fight, while there are any. */
  sampleFighting: 6,
  /** Share of lines taken from the news while there is some. */
  newsShare: 0.55,
  /** Metres round a unit in which an enemy concerns it. */
  nearM: 650,
  /** An enemy further off is somebody else's sighting. */
  sightM: 300,
  /** Places won from and lost to an enemy count so long for the mood. */
  moodS: 360,
  /** A unit that has just wired is silent for so many game seconds. */
  unitRestS: 90,
  /** A pack just used counts for a share of its weight, for this many lines. */
  keyRest: 7,
  /** A heavy shell is known to have struck here for so long after it came down (s). */
  struckS: 4.5,
  /** ... and its own side speaks of it for so long. */
  heardS: 8,
  /** What has just landed fights on the beach for so long (s). */
  beachS: 100,
  /** The guns have been silent for no longer than this (s). */
  lullS: 100,
  /** A unit lost so near (m) is mourned, not at once and not for ever (s). */
  mournM: 450,
  mournS: [90, 480],
  /** Hardly anybody is left (share of the strength), hardly anybody is by (m). */
  lastHp: 0.3,
  lastM: 350,
  veteranS: 1200,
  longWarS: 2700,
} as const;

type Arm = 'foot' | 'engineer' | 'recon' | 'mg' | 'at' | 'mortar' | 'howitzer' | 'salvo' | 'aa' | 'tank' | 'truck' | 'commander' | 'tactical' | 'missile' | 'railgun' | 'warship' | 'submarine' | 'carrier' | 'hauler' | 'trooper' | 'merchant' | 'other';
const ARMS: Readonly<Record<string, Arm>> = {
  infantry: 'foot', motor_inf: 'foot', engineer: 'engineer', recon: 'recon', mg: 'mg', at_gun: 'at', mortar: 'mortar', howitzer: 'howitzer', salvo_launcher: 'salvo',
  aa_gun: 'aa', light_tank: 'tank', medium_tank: 'tank', heavy_tank: 'tank', supply_truck: 'truck', commander: 'commander', supply_ship: 'hauler', troop_ship: 'trooper',
  tactical_launcher: 'tactical', missile_launcher: 'missile', rail_gun_light: 'railgun', rail_gun_heavy: 'railgun', rail_gun_super: 'railgun',
  submarine: 'submarine', carrier: 'carrier', merchant_ship: 'merchant',
};
/** The arm of a type; one this list does not know speaks only for itself (a warship excepted). */
export const armOf = (u: Pick<Unit, 'def' | 'primary'>): Arm => ARMS[u.def.id] ?? (u.def.role === 'ship' ? (u.primary ? 'warship' : 'hauler') : 'other');
const ON_FOOT: ReadonlySet<Arm> = new Set(['foot', 'engineer', 'recon', 'mg', 'commander']);
const GUNS: ReadonlySet<Arm> = new Set(['at', 'mortar', 'howitzer', 'salvo', 'aa', 'tactical', 'missile', 'railgun']);
/** The tags of the lines it may send (wire/deck.ts). */
export const groupOfArm = (u: Unit): string => { const a = armOf(u); return u.def.role === 'ship' ? 'S' : `L${ON_FOOT.has(a) ? 'F' : a === 'tank' ? 'T' : GUNS.has(a) ? 'G' : ''}`; };
/** What a side has few of, and feels the loss of for long. */
const BIG_SHIPS: ReadonlySet<string> = new Set(['battleship', 'carrier']);
/** Which text a loss or a kill of such a unit has. */
const lossOf = (u: Pick<Unit, 'def' | 'primary'>): 'Foot' | 'Gun' | 'Tank' | 'Truck' | 'Ship' | 'BigShip' | 'Rail' | null => {
  const a = armOf(u);
  if (u.def.role === 'ship') return BIG_SHIPS.has(u.def.id) ? 'BigShip' : 'Ship';
  return ON_FOOT.has(a) ? 'Foot' : a === 'railgun' ? 'Rail' : GUNS.has(a) ? 'Gun' : a === 'tank' ? 'Tank' : a === 'truck' ? 'Truck' : null;
};
/** What comes down from far off and is known by its size: the text of those it strikes, and how near it strikes them (m). */
const HEAVY: Readonly<Record<string, readonly [MomentKey, number]>> = {
  salvo_rocket: ['rocketHit', 60], missile: ['missileHit', 110], tactical_missile: ['missileHit', 80], rail_light: ['railHit', 50], rail_heavy: ['railHit', 80], rail_super: ['railHit', 140],
  battleship_gun: ['navalHit', 60], destroyer_gun: ['navalHit', 40],
};
/** Whose fate is told: not a fixed strongpoint's, not a train's. Who writes: not while it is carried. */
const counts = (u: Unit): boolean => u.hp > 0 && !u.fixed && u.def.id !== 'train';
const onLand = (u: Unit): boolean => counts(u) && !u.rail;
/** Between its troop ship and the beach (sim/naval/seaLift.ts). */
const inCraft = (u: Unit): boolean => u.rail?.stage === 'craft';
const isCut = (u: Unit): boolean => ((u.supplyMark ?? 0) & 3) === 2;
/** Entries of the HQ's log that somebody on the spot wires about: the text, how near he is (m), its weight. */
const TIDINGS: Readonly<Record<string, readonly [MomentKey, number, number]>> = {
  'log.raidInbound': ['raidWarn', 900, 6], 'log.landingTaken': ['landHold', 500, 7], 'log.prisoners': ['prisoners', 350, 4], 'log.squadCaptured': ['prisoners', 350, 4],
};
/** Is the news still so when it is told? */
const HOLDS: Partial<Record<MomentKey, (u: Unit) => boolean>> = {
  rout: (u) => u.routing, pinned: (u) => u.moraleState === 'pinned', cut: isCut, ring: isCut, relinked: (u) => !isCut(u), rally: (u) => !u.routing,
  ammoLow: (u) => u.ammo < 0.35, ammoOut: (u) => u.ammo < 0.1,
};

interface Was { u: Unit; arm: Arm; hp: number; worn: boolean; craft: boolean; landedAt: number; ammo: number; low: boolean; routing: boolean; pinned: boolean; cut: boolean; x: number; z: number; hitAt: number; since: number; seen: number }
interface Aimed { by: Unit; owner: number; id: string; kind: ReturnType<typeof lossOf>; x: number; z: number; hitAt: number }
/** Something heavy that comes down (or a bomb): whose, where and when. */
interface Fall { owner: number; key: MomentKey; reach: number; x: number; z: number; at: number }
interface Grave { side: number; id: string; x: number; z: number; t: number }
type Doing = [key: MomentKey, weight: number, more?: Partial<Moment>];
interface News { m: Moment; t: number; weight: number }

export class Reporter {
  private was = new Map<number, Was>();
  private aimed = new Map<number, Aimed>();
  private owners: number[] = [];
  private contested: boolean[] = [];
  private news: News[] = [];
  private scans = 0;
  private lastT = -1;
  /** The last entry of the HQ's log that has been read. */
  private heard: LogEntry | null = null;
  private falls = new Map<string, Fall>();
  private graves: Grave[] = [];
  /** Who is aboard which troop ship under way (the mirror knows it from the ship's record alone). */
  private aboard = new Map<number, Unit>();
  /** Who was the enemy of whom, and who was still in the war, at the last look. */
  private standing: { hostile: boolean[][]; alive: boolean[] } | null = null;
  private readonly restUntil = new Map<number, number>();
  private readonly lastKeys: MomentKey[] = [];
  /** Places won from an enemy (+1) and lost to one (-1), by side: is the line going forward or back. */
  private turns: { t: number; side: number; n: number }[] = [];

  /** `sides`: whose troops write (the player's own; for a spectator everybody's). `phase`: the hour of the day on the screen, 0 dawn to 1 dusk. `unread`: the share of a pack that has not been dealt yet (a pack nearly read through is taken less). */
  constructor(private readonly world: World, private readonly sides: () => readonly number[], private readonly random: () => number, private readonly phase: () => number,
    private readonly unread: (key: MomentKey) => number = () => 1) {}

  /** How much is going on: the news waiting. */
  get waiting(): number { return this.news.reduce((n, x) => n + (x.weight >= 1 ? 1 : 0), 0); }

  scan(): void {
    const w = this.world;
    const t = w.time;
    if (t === this.lastT) return;
    if (t < this.lastT) this.forget();
    // (the first look, and one after a leap in time, only learns how things are)
    const first = this.scans === 0 || t - this.lastT > 30;
    this.lastT = t;
    this.scans++;
    const mine = new Set(this.sides());
    const gone: Was[] = [];
    const aimed = new Map<number, Aimed>();
    this.watchTheSky();
    this.aboard.clear();
    for (const s of w.ships) if (s.status === 'status.shipTroops' && mine.has(s.owner)) for (const id of s.ship?.aboard ?? []) this.aboard.set(id, s);
    const shells = w.projectiles.filter((p) => p.kind === 'shell');
    for (const roster of [w.aliveUnits, w.ships]) for (const u of roster) {
      if (!mine.has(u.owner) || !counts(u)) continue;
      const hp = u.hp / u.def.maxHp;
      const o = this.was.get(u.id);
      const pinned = u.moraleState === 'pinned';
      const cut = isCut(u);
      if (!o) {
        this.was.set(u.id, { u, arm: armOf(u), hp, worn: false, craft: inCraft(u), landedAt: -Infinity, ammo: u.ammo, low: false, routing: u.routing, pinned, cut, x: u.pos.x, z: u.pos.z, hitAt: u.lastDamagedAt, since: t, seen: this.scans });
        if (!first && onLand(u) && armOf(u) !== 'truck' && u.def.role !== 'ship') this.tell('fresh', u, 0.3);
      } else {
        if (!first && onLand(u)) this.changes(o, u, hp, pinned, cut, shells);
        o.u = u; o.hp = hp; o.craft = inCraft(u); o.ammo = u.ammo; o.routing = u.routing; o.pinned = pinned; o.cut = cut; o.x = u.pos.x; o.z = u.pos.z; o.hitAt = u.lastDamagedAt; o.seen = this.scans;
      }
      const foe = this.target(u);
      if (foe) aimed.set(foe.id, { by: u, owner: foe.owner, id: foe.def.id, kind: lossOf(foe), x: foe.pos.x, z: foe.pos.z, hitAt: foe.lastDamagedAt });
    }
    for (const [id, o] of this.was) if (o.seen !== this.scans) {
      this.was.delete(id);
      gone.push(o);
    }
    if (!first) {
      // (the HQ's log says who fell and by whom: who surrendered, went home or was struck by another is not told of)
      for (const o of gone) if (t - o.hitAt < 12) { const by = this.fallen(o.u.owner, o.u.def.id); if (by !== null) this.lossNews(o, by); }
      for (const [id, a] of this.aimed) if (!w.units.has(id) && t - a.hitAt < 12 && this.fallen(a.owner, a.id, a.by.owner) !== null) {
        // (who shot from far behind has not seen it happen)
        if (a.kind && this.writes(a.by) && dist(a.by.pos, a) < 900) this.tell(`kill${a.kind}`, a.by, 5, { enemy: a.id, foe: a.owner, at: { x: a.x, z: a.z } });
      }
    }
    this.aimed = aimed;
    this.places(mine, first);
    if (!first) this.tidings(mine);
    this.sidesChanged(mine, first);
    this.heard = w.log[w.log.length - 1] ?? null;
    this.graves = this.graves.filter((g) => t - g.t < WIRE.mournS[1]);
    this.turns = this.turns.filter((x) => t - x.t < WIRE.moodS);
    this.news = this.news.filter((n) => t - n.t <= WIRE.newsS && this.writes(n.m.from)).slice(-60);
  }

  /** The next telegram; null: nobody has anything to say. */
  next(): Moment | null {
    const t = this.world.time;
    const news = this.news.filter((n) => this.writes(n.m.from) && (HOLDS[n.m.key]?.(n.m.from) ?? true) && this.rested(n.m.from, t) && !this.lastKeys.slice(-2).includes(n.m.key));
    const pool = news.length > 0 && this.random() < WIRE.newsShare ? news : this.look();
    const pick = this.draw(pool.length > 0 ? pool : news);
    if (!pick) return null;
    this.news = this.news.filter((n) => n !== pick);
    this.restUntil.set(pick.m.from.id, t + WIRE.unitRestS);
    if (this.restUntil.size > 400) for (const [id, s] of this.restUntil) if (s < t) this.restUntil.delete(id);
    this.lastKeys.push(pick.m.key);
    if (this.lastKeys.length > WIRE.keyRest) this.lastKeys.shift();
    return pick.m;
  }

  private forget(): void {
    this.was.clear(); this.aimed.clear(); this.restUntil.clear();
    this.news = []; this.owners = []; this.contested = []; this.turns = []; this.scans = 0;
    this.falls.clear(); this.aboard.clear(); this.graves = []; this.standing = null; this.heard = null;
  }

  /** Not while a train carries it. */
  private writes(u: Unit): boolean { return counts(u) && (!u.rail || inCraft(u) || this.aboard.has(u.id)); }

  private rested(u: Unit, t: number): boolean { return (this.restUntil.get(u.id) ?? -1) <= t; }

  private draw(pool: readonly News[]): News | null {
    const of = (n: News): number => {
      const i = this.lastKeys.lastIndexOf(n.m.key);
      return n.weight * (0.2 + 0.8 * this.unread(n.m.key)) * (i < 0 ? 1 : 0.15 * ((this.lastKeys.length - i) / WIRE.keyRest));
    };
    let r = this.random() * pool.reduce((s, n) => s + of(n), 0);
    for (const n of pool) if ((r -= of(n)) <= 0) return n;
    return pool[pool.length - 1] ?? null;
  }

  private tell(key: MomentKey, from: Unit, weight: number, more: Partial<Moment> = {}): void {
    this.news.push({ m: { key, from, hp: from.hp / from.def.maxHp, ammo: from.ammo, at: { x: from.pos.x, z: from.pos.z }, ...more }, t: this.world.time, weight });
  }

  /** Did a unit of that side and type fall in the last seconds (struck by `of`)? By whom, out of the event log, which writes the same loss once in 5 s; null: none did. */
  private fallen(side: number, type: string, of?: number): number | null {
    const { log, tick, tickHz } = this.world;
    for (let i = log.length - 1; i >= 0 && log[i].tick >= tick - 9 * tickHz; i--) {
      const l = log[i];
      if (l.key === 'log.unitLost' && l.faction === side && l.params.unit === type && (of === undefined || l.params.by === of)) return Number(l.params.by);
    }
    return null;
  }

  /** The enemy it is shooting at, if its side knows him. */
  private target(u: Unit): Unit | null {
    if (u.targetId === null || this.world.time - u.lastFiredAt > 5) return null;
    const e = this.world.units.get(u.targetId);
    return e && e.hp > 0 && this.world.isHostile(u.owner, e.owner) && this.world.knows(u.owner, e) ? e : null;
  }

  /** Enemies its side knows of and own units within `r`; the nearest enemy. */
  private around(u: Unit, r: number): { foes: number; friends: number; others: number; nearest: Unit | null } {
    const w = this.world;
    let foes = 0;
    let friends = 0;
    let others = 0;
    let nearest: Unit | null = null;
    for (const o of w.spatial.query(u.pos.x, u.pos.z, r)) {
      if (o.hp <= 0 || o.def.id === 'supply_truck') continue;
      if (o.owner === u.owner) friends++;
      else if (!w.isHostile(u.owner, o.owner)) others++;
      else if (w.isHostile(u.owner, o.owner) && w.knows(u.owner, o)) {
        foes++;
        if (!o.fixed && (!nearest || dist(o.pos, u.pos) < dist(nearest.pos, u.pos))) nearest = o;
      }
    }
    return { foes, friends, others, nearest };
  }

  private changes(o: Was, u: Unit, hp: number, pinned: boolean, cut: boolean, shells: readonly { owner: number; pos: V2 }[]): void {
    const w = this.world;
    const soft = ON_FOOT.has(o.arm);
    const foe = (): Partial<Moment> => { const e = this.around(u, WIRE.nearM).nearest; return e ? { foe: e.owner, enemy: e.def.id } : {}; };
    if (soft && u.routing !== o.routing) this.tell(u.routing ? 'rout' : 'rally', u, 3);
    if (pinned && !o.pinned && (soft || GUNS.has(o.arm))) this.tell('pinned', u, 2, foe());
    if (cut && !o.cut) this.tell(this.around(u, WIRE.nearM).foes >= 3 ? 'ring' : 'cut', u, 3);
    else if (!cut && o.cut) this.tell('relinked', u, 3);
    if (soft && u.primary !== null) {
      if (o.ammo >= 0.05 && u.ammo < 0.05) this.tell('ammoOut', u, 3);
      else if (o.ammo >= 0.3 && u.ammo < 0.3) this.tell('ammoLow', u, 2, foe());
      // (it fills slowly: from low to well filled; a new unit that fills up for the first time has shot nothing away)
      if (u.ammo < 0.3 && u.lastFiredAt >= o.since) o.low = true;
      else if (o.low && u.ammo >= 0.6) { o.low = false; this.tell('resupplied', u, 3); }
    }
    if (o.craft) { o.landedAt = w.time; this.tell('landed', u, 5); }
    if (soft || o.arm === 'tank') {
      if (hp < 0.4) o.worn = true;
      else if (o.worn && hp >= 0.9) { o.worn = false; this.tell('refit', u, 3); }
    }
    const drop = o.hp - hp;
    if (drop <= 0) return;
    const struck = drop > 0.03 && u.def.role !== 'ship' ? this.struckBy(u) : null;
    if (struck) this.tell(struck, u, 4.5);
    else if (o.arm !== 'tank' && u.def.role !== 'ship' && shells.some((s) => w.isHostile(u.owner, s.owner) && dist(s.pos, u.pos) < 260) && !this.around(u, 320).nearest) this.tell('shelled', u, 2.5);
    if (o.hp >= 0.3 && hp < 0.3) { if (soft) this.tell('critFoot', u, 4, foe()); else if (o.arm === 'tank') this.tell('critTank', u, 4); }
    else if (drop > 0.12 || (o.hp >= 0.6 && hp < 0.6)) { if (soft) this.tell('hitFoot', u, 2, foe()); else if (o.arm === 'tank') this.tell('hitTank', u, 2); }
  }

  private lossNews(o: Was, killer: number): void {
    const kind = lossOf(o.u);
    if (!kind || o.craft) return; // (who goes down off the beach has nobody by to tell of it)
    const at = { x: o.x, z: o.z };
    const sea = o.u.def.role === 'ship';
    if (!sea && kind !== 'Truck') this.graves.push({ side: o.u.owner, id: o.u.def.id, x: o.x, z: o.z, t: this.world.time });
    // The nearest of its own side who can still write tells of it.
    let by: Unit | null = null;
    let bd = sea ? 3000 : 700;
    for (const u of sea ? [...this.world.ships, ...this.world.spatial.query(at.x, at.z, bd)] : this.world.spatial.query(at.x, at.z, bd)) {
      if (u.owner !== o.u.owner || !onLand(u)) continue;
      const d = dist(u.pos, at);
      if (d < bd) { bd = d; by = u; }
    }
    if (by) this.tell(`loss${kind}`, by, 5, { lost: o.u.def.id, at, foe: killer >= 0 && this.world.isHostile(o.u.owner, killer) ? killer : undefined });
  }

  /** Notes where the heavy shells and the bombs in the air will come down. Oftener than `scan`: at a high speed of the game a bomb falls between two of those. */
  watchTheSky(): void {
    const w = this.world;
    const g = w.data.rules.simulation.gravity_mps2;
    for (const p of w.projectiles) {
      const heavy = HEAVY[p.weapon?.id ?? ''];
      if (!heavy) continue;
      const s = (p.vel.y + Math.sqrt(Math.max(0, p.vel.y ** 2 + 2 * g * (p.pos.y - w.terrain.heightAt(p.pos.x, p.pos.z))))) / g;
      this.falls.set(`${p.id}`, { owner: p.owner, key: heavy[0], reach: heavy[1], x: p.pos.x + p.vel.x * s, z: p.pos.z + p.vel.z * s, at: w.time + s });
    }
    // (an attack aircraft's few bombs are not told of here)
    for (const b of w.bombs) if (w.planes.some((p) => p.kind === 'bomber' && p.owner === b.owner && dist(p, b) < 500)) {
      this.falls.set(`${Math.round(b.x)},${Math.round(b.z)}`, { owner: b.owner, key: 'bombed', reach: 50, x: b.x, z: b.z, at: b.at });
    }
    for (const [id, f] of this.falls) if (f.at < w.time - WIRE.heardS) this.falls.delete(id);
  }

  /** The heavy thing of an enemy's that has just come down on `u`. */
  private struckBy(u: Unit): MomentKey | null {
    const { time } = this.world;
    for (const f of this.falls.values()) if (f.at <= time + 0.5 && f.at > time - WIRE.struckS && this.world.isHostile(u.owner, f.owner) && dist(f, u.pos) <= f.reach) return f.key;
    return null;
  }

  /** The unit of `side` nearest to `at` that can write. */
  private nearestTo(side: number, at: V2, r: number): Unit | null {
    let by: Unit | null = null;
    for (const u of this.world.spatial.query(at.x, at.z, r)) if (u.owner === side && onLand(u) && armOf(u) !== 'other' && (!by || dist(u.pos, at) < dist(by.pos, at))) by = u;
    return by;
  }

  /** What the HQ's log has had since the last look that the troops on the spot have a word on. */
  private tidings(mine: ReadonlySet<number>): void {
    const { log } = this.world;
    for (let i = log.length - 1; i >= 0 && log[i] !== this.heard; i--) {
      const { key, faction, params } = log[i];
      const what = TIDINGS[key];
      if (!what || !mine.has(faction)) continue;
      const at = { x: Number(params.x), z: Number(params.z) };
      const by = this.nearestTo(faction, at, what[1]);
      if (by) this.tell(what[0], by, what[2], what[0] === 'raidWarn' ? { at, foes: Number(params.n) } : { at });
    }
  }

  /** Friends that were enemies, enemies that were friends, enemies that are out of the war. */
  private sidesChanged(mine: ReadonlySet<number>, first: boolean): void {
    const w = this.world;
    const was = this.standing;
    const now = this.standing = { hostile: w.factions.map((a) => w.factions.map((b) => w.isHostile(a.id, b.id))), alive: w.factions.map((f) => f.alive) };
    if (first || !was) return;
    for (const a of mine) if (now.alive[a]) for (const e of w.factions) {
      if (e.id === a || !was.alive[e.id]) continue;
      const key = !e.alive ? (was.hostile[a][e.id] ? 'sideOut' : null) : was.hostile[a][e.id] === now.hostile[a][e.id] ? null : now.hostile[a][e.id] ? 'pactEnd' : 'pactMade';
      if (!key) continue;
      const men = w.aliveUnits.filter((u) => u.owner === a && onLand(u) && ON_FOOT.has(armOf(u)));
      if (men.length > 0) this.tell(key, men[Math.min(men.length - 1, Math.floor(this.random() * men.length))], 8, { foe: e.id });
    }
  }

  /** Settlements that have changed hands or are being fought for. */
  private places(mine: ReadonlySet<number>, first: boolean): void {
    const w = this.world;
    w.objectives.forEach((o, i) => {
      const was = this.owners[i];
      const c = this.contested[i];
      this.owners[i] = o.owner;
      this.contested[i] = o.contested;
      if (first || was === undefined) return;
      const side = was !== o.owner ? (mine.has(o.owner) ? o.owner : was) : o.owner;
      if (!mine.has(side) || (was === o.owner && (!o.contested || c))) return;
      let by: Unit | null = null;
      let bd = o.radius + 900;
      for (const u of w.spatial.query(o.pos.x, o.pos.z, bd)) if (u.owner === side && onLand(u) && dist(u.pos, o.pos) < bd) { bd = dist(u.pos, o.pos); by = u; }
      if (was !== o.owner && was >= 0 && o.owner >= 0) this.turns.push({ t: w.time, side: o.owner, n: 1 }, { t: w.time, side: was, n: -1 });
      if (!by) return;
      const more = { place: o.id, at: o.pos };
      if (was === o.owner) {
        const lead = Object.keys(o.progress).map(Number).find((k) => k >= 0 && w.isHostile(side, k));
        this.tell(bd <= o.radius ? 'contest' : 'contestOut', by, 3, { ...more, foe: lead });
      }
      else if (side === o.owner) this.tell(was < 0 ? 'takenFree' : 'taken', by, was < 0 ? 4 : 6, more);
      else this.tell('lost', by, 6, { ...more, foe: o.owner >= 0 ? o.owner : undefined });
    });
  }

  /** What a dozen units taken at random could write now. */
  private look(): News[] {
    const w = this.world;
    const t = w.time;
    const mine = new Set(this.sides());
    const all = [...w.aliveUnits, ...w.ships].filter((u) => mine.has(u.owner) && this.writes(u) && this.rested(u, t));
    const out: News[] = [];
    const take = (from: Unit[]): Unit => {
      const i = Math.min(from.length - 1, Math.floor(this.random() * from.length));
      const u = from[i];
      from[i] = from[from.length - 1];
      from.pop();
      return u;
    };
    const fighting = all.filter((u) => t - u.lastFiredAt < 5);
    const picked = new Set<Unit>();
    while (picked.size < WIRE.sampleFighting && fighting.length > 0) picked.add(take(fighting));
    while (picked.size < WIRE.sample && all.length > 0) picked.add(take(all));
    for (const u of picked) {
      for (const [key, weight, more] of this.doing(u)) out.push({ m: { key, from: u, hp: u.hp / u.def.maxHp, ammo: u.ammo, at: { x: u.pos.x, z: u.pos.z }, ...more }, t, weight });
    }
    return out;
  }

  /** What one unit is doing: the packs it could write from, each with its weight. */
  doing(u: Unit): Doing[] {
    const w = this.world;
    const arm = armOf(u);
    if (arm === 'other') return [];
    if (u.routing) return ON_FOOT.has(arm) ? [['rout', 1]] : [];
    const out: Doing[] = [];
    const foe = this.target(u);
    if (u.def.role === 'ship') return this.afloat(u, arm, foe);
    if (u.rail) {
      const ship = this.aboard.get(u.id);
      if (inCraft(u)) out.push(['craftRun', 9]);
      else if (ship) out.push(['aboard', 3, { at: { x: ship.pos.x, z: ship.pos.z } }]);
      return out;
    }
    const was = this.was.get(u.id);
    if (foe) {
      const vs = { enemy: foe.def.id, foe: foe.owner, metres: Math.round(dist(u.pos, foe.pos) / 10) * 10 };
      const him = armOf(foe);
      const key = arm === 'tank' ? (him === 'tank' ? 'duel' : GUNS.has(him) ? 'tankGun' : ON_FOOT.has(him) ? 'tankFoot' : null)
        : arm === 'mg' ? (ON_FOOT.has(him) ? 'mgFire' : null) : arm === 'at' ? (him === 'tank' ? 'atFire' : null) : arm === 'mortar' ? 'mortarFire' : arm === 'howitzer' ? 'artyFire' : arm === 'salvo' ? 'salvoFire'
        : arm === 'aa' ? null : him === 'tank' ? 'foeTank' : ON_FOOT.has(him) ? 'foeFoot' : null;
      if (key) out.push([key, 5, vs]);
      if (key && was && w.time - was.landedAt < WIRE.beachS) out.push(['beachFight', 7, vs]);
      if (u.combat === 'assault' && ON_FOOT.has(arm)) out.push(['assault', 6, vs]);
    } else if (w.time - u.lastFiredAt < 6 && (arm === 'howitzer' || arm === 'salvo' || arm === 'mortar')) {
      // (at a place, not at somebody: the lines that name an enemy stay out)
      out.push([arm === 'howitzer' ? 'artyFire' : arm === 'salvo' ? 'salvoFire' : 'mortarFire', 5]);
    }
    const fired = w.time - u.lastFiredAt;
    if (arm === 'missile' && fired < 25) out.push(['missileFire', 8]);
    if (arm === 'tactical' && fired < 20 && u.ammo < 0.1) out.push(['tacticalFire', 7]);
    if (arm === 'railgun' && fired < 15) out.push(['railFire', 7]);
    if (ON_FOOT.has(arm) || arm === 'tank') for (const f of this.falls.values()) if (f.owner === u.owner && f.at <= w.time && f.key !== 'bombed' && f.key !== 'missileHit' && dist(f, u.pos) > f.reach && dist(f, u.pos) < 500) { out.push(['heavyHelp', 4]); break; }
    for (const p of w.planes) {
      if (dist(p, u.pos) > 500) continue;
      // (a burning aircraft is seen by everybody under it)
      if (p.state === 'falling') { if (p.owner === u.owner) out.push(['ownDown', 8]); else if (w.isHostile(u.owner, p.owner)) out.push(['foeDown', 8]); continue; }
      if (!inTheAir(p)) continue;
      if (p.owner === u.owner && w.planes.some((o) => inTheAir(o) && (o.kind === 'fighter' || p.kind === 'fighter') && w.isHostile(p.owner, o.owner) && dist(o, p) < WIRE.dogfightM && knowsPlane(w, u.owner, o))) { out.push(['dogfight', 7]); continue; }
      if (p.owner === u.owner) out.push([p.kind === 'bomber' ? 'ownBomber' : 'ownPlane', 4]);
      else if (w.isHostile(u.owner, p.owner) && knowsPlane(w, u.owner, p)) out.push([arm === 'aa' && w.time - u.lastFiredAt < 6 ? 'aaPlane' : p.kind === 'bomber' ? 'foeBomber' : 'foePlane', 6, { plane: p.kind }]);
    }
    const near = this.around(u, WIRE.nearM);
    const fights = foe !== null || w.time - Math.max(u.lastDamagedAt, u.lastFiredAt) < 10;
    if (near.nearest && arm !== 'truck') {
      const vs = { enemy: near.nearest.def.id, foe: near.nearest.owner, metres: Math.round(dist(u.pos, near.nearest.pos) / 10) * 10, foes: near.foes, friends: near.friends };
      if (fights && arm !== 'commander' && u.hp / u.def.maxHp < WIRE.lastHp && u.combat !== 'withdraw' && u.behavior !== 'retreat') {
        const by = this.around(u, WIRE.lastM);
        if (by.foes >= 3 && by.friends <= 2) out.push(['lastStand', 9, { ...vs, foes: by.foes }]); // (itself and one more)
      }
      if (fights && near.foes >= 5 && near.foes > near.friends * 1.8) out.push(['outnumbered', 3, vs]);
      if (fights && near.friends >= 6 && near.friends > near.foes * 2.2) out.push(['upperhand', 2, vs]);
      const him = armOf(near.nearest);
      if (!fights && !GUNS.has(arm) && vs.metres <= WIRE.sightM && (him === 'tank' || ON_FOOT.has(him))) out.push([him === 'tank' ? 'spottedTank' : 'spotted', 3, vs]);
    }
    if (u.combat === 'withdraw' && fights) out.push(['withdraw', 3]);
    else if (u.behavior === 'retreat' && u.moving) out.push(['retreat', 3]);
    const hq = w.hqPos(u.owner);
    const f = w.factions[u.owner];
    if (f?.command?.homeThreat?.alert && dist(hq, u.pos) < 1000) out.push(['homeThreat', 4]);
    for (const e of w.factions) if (e.alive && w.isHostile(u.owner, e.id) && dist(w.hqPos(e.id), u.pos) < 900) out.push(['enemyCapital', 3, { foe: e.id }]);
    if (fights || u.behavior === 'retreat') return out;
    out.push(...this.quiet(u, arm, near.nearest !== null, dist(hq, u.pos) < 700, near.friends <= 1 && near.others === 0));
    return out;
  }

  /** What a ship is doing. In port she says nothing. */
  private afloat(u: Unit, arm: Arm, foe: Unit | null): Doing[] {
    const w = this.world;
    const task = u.ship?.task.kind;
    const fires = foe !== null || w.time - u.lastFiredAt < 6;
    if (arm === 'trooper') return u.status === 'status.shipTroops' ? [['troopSea', 3]] : [];
    if (arm === 'merchant') return u.ship?.task.kind === 'trade' && u.ship.task.left >= 1 ? [['tradeSea', 1.5]] : [];
    if (arm === 'hauler') return task === 'haul' || task === 'unload' ? [['seaHaul', 2]] : [];
    if (arm === 'submarine') return w.time - u.lastFiredAt < 12 ? [['subFight', 7]] : task === 'port' ? [] : [['subPatrol', 3]];
    if (fires) {
      if (foe) return foe.def.role === 'ship' ? [['seaFight', 5]] : [['shoreFire', 5, { enemy: foe.def.id, foe: foe.owner }]];
      // (guns laid on the land have no target by name: her shells are in the air; torpedoes and depth charges say nothing)
      return u.targetId === null && w.projectiles.some((p) => p.sourceId === u.id && HEAVY[p.weapon?.id ?? '']?.[0] === 'navalHit') ? [['shoreFire', 5]] : [];
    }
    if (task === 'port') return [];
    if (arm === 'carrier' && w.planes.some((p) => p.ship === u.id && inTheAir(p))) return [['carrierSea', 4]];
    return [[task === 'escort' || (u.ship?.ward ?? null) !== null ? 'convoy' : 'seaPatrol', 2]];
  }

  private quiet(u: Unit, arm: Arm, enemyNear: boolean, home: boolean, alone: boolean): Doing[] {
    const w = this.world;
    const out: Doing[] = [];
    if (arm === 'truck') return [[u.truckState === 'return' && u.cargo < 0.5 ? 'truckBack' : u.truckState === 'out' && u.moving ? 'truckOut' : 'food', 1.2]];
    const digs = /bridging|buildingRoad|buildingRail/.exec(u.status)?.[0];
    if (arm === 'railgun') {
      if (u.status === 'status.rail.moving') out.push(['railMove', 2.5]);
      else if (!/laying|leaving|booked/.test(u.status)) out.push(['railIdle', 2.5]);
    }
    else if (u.moving) {
      if (u.ridingTankId != null) out.push(['desant', 4]);
      else if (u.mounted && !GUNS.has(arm)) out.push(['ride', 2]);
      else if (arm === 'tank') out.push(['tankMove', 2]);
      else if (arm === 'recon') out.push(['recon', 3]);
      else if (ON_FOOT.has(arm) && arm !== 'commander' && !enemyNear) out.push(['advance', 2]);
    } else if (digs && arm === 'engineer') out.push([digs === 'bridging' ? 'engBridge' : digs === 'buildingRail' ? 'engRail' : 'engRoad', 4]);
    else if (arm === 'commander') out.push(['commander', 3]);
    else if (arm === 'recon') out.push(['recon', 2]);
    else if (enemyNear) return out; // (what follows says that all is quiet)
    else if (arm === 'tank') out.push(['tankIdle', 2]);
    else if (arm === 'aa') out.push(['aaWatch', 2]);
    else if (arm === 'missile' || arm === 'tactical') out.push([u.ammo > 0.5 ? 'missileIdle' : 'gunIdle', 2.5]);
    else if (GUNS.has(arm)) out.push(['gunIdle', 1.5]);
    else if (home) out.push(['garrison', 1.5]);
    else if (u.coverKind === 'house') out.push(['houseQuiet', 3]);
    else if (u.coverKind === 'wood') out.push(['woodQuiet', 2.5]);
    else out.push(['fieldQuiet', 1.5]);
    if (enemyNear) return out;
    // Nobody about: what a man thinks of.
    const h = this.phase();
    if (h < 0.24) out.push(['morning', 0.7]);
    else if (h > 0.42 && h < 0.58) out.push(['noon', 0.6]);
    else if (h > 0.86) out.push(['dusk', 0.8]);
    if (!u.moving) out.push(['letter', 0.8], ['food', 0.6], ['joke', 0.9]);
    out.push(['thought', 0.8]);
    if (alone && !home) out.push(['alone', 1.5]);
    if (w.time - u.lastFiredAt < WIRE.lullS) out.push(['afterBattle', 3]);
    const grave = this.graves.find((g) => g.side === u.owner && w.time - g.t > WIRE.mournS[0] && dist(g, u.pos) < WIRE.mournM);
    if (grave) out.push(['mourn', 3, { lost: grave.id, at: { x: grave.x, z: grave.z } }]);
    const was = this.was.get(u.id);
    if (was && was.since < 30 && w.time > WIRE.veteranS) out.push(['veteran', 0.6]);
    if (w.time > WIRE.longWarS) out.push(['longWar', 0.4]);
    const turn = this.turns.reduce((n, x) => n + (x.side === u.owner ? x.n : 0), 0);
    if (turn >= 2) out.push(['gaining', 0.8]);
    else if (turn <= -2) out.push(['losing', 0.8]);
    return out;
  }
}
