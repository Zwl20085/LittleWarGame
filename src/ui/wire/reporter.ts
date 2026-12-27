import { inTheAir, knowsPlane } from '../../sim/air';
import type { Unit } from '../../sim/types';
import { dist, type V2 } from '../../sim/vec';
import type { World } from '../../sim/world';

/** Every moment, and the slots its lines may use besides {p} {h} {a} (textEventsZh.ts). */
export const MOMENTS = {
  lossFoot: 'xf', lossTank: 'xf', lossGun: 'xf', lossTruck: 'xf', lossShip: 'xf', killFoot: 'ef', killTank: 'ef', killGun: 'ef', killTruck: 'ef', killShip: 'ef',
  rout: '', rally: '', pinned: 'ef', shelled: '', hitFoot: 'ef', hitTank: '', critFoot: 'f', critTank: '', ammoLow: 'ef', ammoOut: '', resupplied: '',
  taken: '', lost: 'f', contest: 'f', cut: '', relinked: '', fresh: '',
  foeFoot: 'efd', foeTank: 'efd', duel: 'efd', tankFoot: 'efd', tankGun: 'efd', mgFire: 'efd', atFire: 'efd', mortarFire: 'efd', artyFire: 'efd', salvoFire: 'efd', assault: 'efd',
  aaPlane: '', foePlane: '', ownPlane: '', spotted: 'efdnm', spottedTank: 'efdnm', outnumbered: 'efdnm', upperhand: 'efdnm', retreat: '', homeThreat: '', enemyCapital: 'f',
  advance: '', tankMove: '', ride: '', desant: '', trenchQuiet: '', houseQuiet: '', woodQuiet: '', fieldQuiet: '', tankIdle: '', gunIdle: '', aaWatch: '', truckOut: '', truckBack: '',
  engDig: '', engBridge: '', recon: '', commander: '', garrison: '', morning: '', noon: '', dusk: '', letter: '', food: '', joke: '', thought: '', veteran: '', longWar: '', gaining: '', losing: '',
  seaPatrol: '', seaFight: '', seaHaul: '',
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
}

export const WIRE = {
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
  /** A unit that has just wired is silent for so many game seconds. */
  unitRestS: 90,
  /** A pack just used counts for a share of its weight, for this many lines. */
  keyRest: 7,
  veteranS: 1200,
  longWarS: 2700,
} as const;

type Arm = 'foot' | 'engineer' | 'recon' | 'mg' | 'at' | 'mortar' | 'howitzer' | 'salvo' | 'aa' | 'tank' | 'truck' | 'commander' | 'warship' | 'hauler' | 'other';
const ARMS: Readonly<Record<string, Arm>> = {
  infantry: 'foot', motor_inf: 'foot', engineer: 'engineer', recon: 'recon', mg: 'mg', at_gun: 'at', mortar: 'mortar', howitzer: 'howitzer', salvo_launcher: 'salvo',
  aa_gun: 'aa', light_tank: 'tank', medium_tank: 'tank', heavy_tank: 'tank', supply_truck: 'truck', commander: 'commander', supply_ship: 'hauler',
};
/** The arm of a type; one this list does not know speaks only for itself (a warship excepted). */
export const armOf = (u: Pick<Unit, 'def' | 'primary'>): Arm => ARMS[u.def.id] ?? (u.def.role === 'ship' ? (u.primary ? 'warship' : 'hauler') : 'other');
const ON_FOOT: ReadonlySet<Arm> = new Set(['foot', 'engineer', 'recon', 'mg', 'commander']);
const GUNS: ReadonlySet<Arm> = new Set(['at', 'mortar', 'howitzer', 'salvo', 'aa']);
/** Which text a loss or a kill of this arm has. */
const lossOf = (a: Arm): 'Foot' | 'Gun' | 'Tank' | 'Truck' | 'Ship' | null => (ON_FOOT.has(a) ? 'Foot' : GUNS.has(a) ? 'Gun' : a === 'tank' ? 'Tank' : a === 'truck' ? 'Truck' : a === 'warship' || a === 'hauler' ? 'Ship' : null);
/** Who writes: not a fixed strongpoint, not a train. */
const writes = (u: Unit): boolean => u.hp > 0 && !u.fixed && u.def.id !== 'train' && !u.rail;

interface Was { u: Unit; arm: Arm; hp: number; ammo: number; routing: boolean; pinned: boolean; cut: boolean; x: number; z: number; hitAt: number; since: number; seen: number }
interface Aimed { by: Unit; owner: number; id: string; arm: Arm; x: number; z: number; hitAt: number }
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
  private logAt: unknown = null;
  private readonly restUntil = new Map<number, number>();
  private readonly lastKeys: MomentKey[] = [];
  /** Own places held, a sample every minute (the last six): is the line going forward or back. */
  private readonly held: { t: number; n: number }[] = [];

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
    const gaveUp = this.surrenders();
    const gone: Was[] = [];
    const aimed = new Map<number, Aimed>();
    const shells = w.projectiles.filter((p) => p.kind === 'shell');
    for (const roster of [w.aliveUnits, w.ships]) for (const u of roster) {
      if (!mine.has(u.owner) || !writes(u)) continue;
      const hp = u.hp / u.def.maxHp;
      const o = this.was.get(u.id);
      const pinned = u.moraleState === 'pinned';
      const cut = ((u.supplyMark ?? 0) & 3) === 2;
      if (!o) {
        this.was.set(u.id, { u, arm: armOf(u), hp, ammo: u.ammo, routing: u.routing, pinned, cut, x: u.pos.x, z: u.pos.z, hitAt: u.lastDamagedAt, since: t, seen: this.scans });
        if (!first && armOf(u) !== 'truck' && u.def.role !== 'ship') this.tell('fresh', u, 0.3);
      } else {
        if (!first) this.changes(o, u, hp, pinned, cut, shells);
        o.u = u; o.hp = hp; o.ammo = u.ammo; o.routing = u.routing; o.pinned = pinned; o.cut = cut; o.x = u.pos.x; o.z = u.pos.z; o.hitAt = u.lastDamagedAt; o.seen = this.scans;
      }
      const foe = this.target(u);
      if (foe) aimed.set(foe.id, { by: u, owner: foe.owner, id: foe.def.id, arm: armOf(foe), x: foe.pos.x, z: foe.pos.z, hitAt: foe.lastDamagedAt });
    }
    for (const [id, o] of this.was) if (o.seen !== this.scans) {
      this.was.delete(id);
      // (carried by rail it is not gone; a unit nobody has shot at has been taken off the board, not killed)
      if (!w.units.has(id)) gone.push(o);
    }
    if (!first && !gaveUp) {
      for (const o of gone) if (t - o.hitAt < 12) this.lossNews(o);
      for (const [id, a] of this.aimed) if (!w.units.has(id) && t - a.hitAt < 12) {
        const kind = lossOf(a.arm);
        // (who shot from far behind has not seen it happen)
        if (kind && writes(a.by) && dist(a.by.pos, a) < 900) this.tell(`kill${kind}`, a.by, 5, { enemy: a.id, foe: a.owner, at: { x: a.x, z: a.z } });
      }
    }
    this.aimed = aimed;
    this.places(mine, first);
    if (!this.held.length || t - this.held[this.held.length - 1].t >= 60) {
      this.held.push({ t, n: w.objectives.filter((o) => mine.has(o.owner)).length });
      if (this.held.length > 6) this.held.shift();
    }
    this.news = this.news.filter((n) => t - n.t <= WIRE.newsS && writes(n.m.from)).slice(-60);
  }

  /** The next telegram; null: nobody has anything to say. */
  next(): Moment | null {
    const t = this.world.time;
    const news = this.news.filter((n) => this.rested(n.m.from, t) && !this.lastKeys.slice(-2).includes(n.m.key));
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
    this.news = []; this.owners = []; this.contested = []; this.held.length = 0; this.scans = 0;
  }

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
    this.news.push({ m: { key, from, at: { x: from.pos.x, z: from.pos.z }, ...more }, t: this.world.time, weight });
  }

  /** Has a unit laid down its arms since the last look? Then who is gone was not killed. */
  private surrenders(): boolean {
    const log = this.world.log;
    const from = this.logAt ? log.lastIndexOf(this.logAt as (typeof log)[number]) + 1 : log.length;
    this.logAt = log[log.length - 1] ?? null;
    for (let i = from; i < log.length; i++) if (/surrender|captured|prisoners/i.test(log[i].key)) return true;
    return false;
  }

  /** The enemy it is shooting at, if its side knows him. */
  private target(u: Unit): Unit | null {
    if (u.targetId === null || this.world.time - u.lastFiredAt > 5) return null;
    const e = this.world.units.get(u.targetId);
    return e && e.hp > 0 && this.world.isHostile(u.owner, e.owner) && this.world.knows(u.owner, e) ? e : null;
  }

  /** Enemies its side knows of and own units within `r`; the nearest enemy. */
  private around(u: Unit, r: number): { foes: number; friends: number; nearest: Unit | null } {
    const w = this.world;
    let foes = 0;
    let friends = 0;
    let nearest: Unit | null = null;
    for (const o of w.spatial.query(u.pos.x, u.pos.z, r)) {
      if (o.hp <= 0 || o.def.id === 'supply_truck') continue;
      if (o.owner === u.owner) friends++;
      else if (w.isHostile(u.owner, o.owner) && w.knows(u.owner, o)) {
        foes++;
        if (!o.fixed && (!nearest || dist(o.pos, u.pos) < dist(nearest.pos, u.pos))) nearest = o;
      }
    }
    return { foes, friends, nearest };
  }

  private changes(o: Was, u: Unit, hp: number, pinned: boolean, cut: boolean, shells: readonly { owner: number; pos: V2 }[]): void {
    const w = this.world;
    const soft = ON_FOOT.has(o.arm);
    const foe = (): Partial<Moment> => { const e = this.around(u, WIRE.nearM).nearest; return e ? { foe: e.owner, enemy: e.def.id } : {}; };
    if (soft && u.routing !== o.routing) this.tell(u.routing ? 'rout' : 'rally', u, 3);
    if (pinned && !o.pinned && (soft || GUNS.has(o.arm))) this.tell('pinned', u, 2, foe());
    if (cut && !o.cut) this.tell('cut', u, 3);
    else if (!cut && o.cut) this.tell('relinked', u, 3);
    if (soft && u.primary !== null) {
      if (o.ammo >= 0.05 && u.ammo < 0.05) this.tell('ammoOut', u, 3);
      else if (o.ammo >= 0.3 && u.ammo < 0.3) this.tell('ammoLow', u, 2, foe());
      else if (o.ammo < 0.6 && u.ammo - o.ammo >= 0.2) this.tell('resupplied', u, 3);
    }
    const drop = o.hp - hp;
    if (drop <= 0) return;
    if (o.arm !== 'tank' && u.def.role !== 'ship' && shells.some((s) => w.isHostile(u.owner, s.owner) && dist(s.pos, u.pos) < 260) && !this.around(u, 320).nearest) this.tell('shelled', u, 2.5);
    if (o.hp >= 0.3 && hp < 0.3) { if (soft) this.tell('critFoot', u, 4); else if (o.arm === 'tank') this.tell('critTank', u, 4); }
    else if (drop > 0.12 || (o.hp >= 0.6 && hp < 0.6)) { if (soft) this.tell('hitFoot', u, 2, foe()); else if (o.arm === 'tank') this.tell('hitTank', u, 2); }
  }

  private lossNews(o: Was): void {
    const kind = lossOf(o.arm);
    if (!kind) return;
    const at = { x: o.x, z: o.z };
    // The nearest of its own side who can still write tells of it.
    let by: Unit | null = null;
    let bd = kind === 'Ship' ? 3000 : 700;
    for (const u of kind === 'Ship' ? [...this.world.ships, ...this.world.spatial.query(at.x, at.z, bd)] : this.world.spatial.query(at.x, at.z, bd)) {
      if (u.owner !== o.u.owner || !writes(u)) continue;
      const d = dist(u.pos, at);
      if (d < bd) { bd = d; by = u; }
    }
    if (by) this.tell(`loss${kind}`, by, 5, { lost: o.u.def.id, at, foe: this.around(by, WIRE.nearM).nearest?.owner });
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
      for (const u of w.spatial.query(o.pos.x, o.pos.z, bd)) if (u.owner === side && writes(u) && dist(u.pos, o.pos) < bd) { bd = dist(u.pos, o.pos); by = u; }
      if (!by) return;
      const more = { place: o.id, at: o.pos };
      if (was === o.owner) this.tell('contest', by, 3, { ...more, foe: this.around(by, WIRE.nearM).nearest?.owner });
      else if (side === o.owner) this.tell('taken', by, 6, more);
      else this.tell('lost', by, 6, { ...more, foe: o.owner >= 0 ? o.owner : undefined });
    });
  }

  /** What a dozen units taken at random could write now. */
  private look(): News[] {
    const w = this.world;
    const t = w.time;
    const mine = new Set(this.sides());
    const all = [...w.aliveUnits, ...w.ships].filter((u) => mine.has(u.owner) && writes(u) && this.rested(u, t));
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
      for (const [key, weight, more] of this.doing(u)) out.push({ m: { key, from: u, at: { x: u.pos.x, z: u.pos.z }, ...more }, t, weight });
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
    if (arm === 'warship' || arm === 'hauler') {
      if (foe || w.time - u.lastFiredAt < 6) out.push(['seaFight', 5]);
      else if (arm === 'hauler') out.push(['seaHaul', 2]);
      else out.push(['seaPatrol', 2]);
      return out;
    }
    if (foe) {
      const vs = { enemy: foe.def.id, foe: foe.owner, metres: Math.round(dist(u.pos, foe.pos) / 10) * 10 };
      const him = armOf(foe);
      const key = arm === 'tank' ? (him === 'tank' ? 'duel' : GUNS.has(him) ? 'tankGun' : ON_FOOT.has(him) ? 'tankFoot' : null)
        : arm === 'mg' ? 'mgFire' : arm === 'at' ? (him === 'tank' ? 'atFire' : null) : arm === 'mortar' ? 'mortarFire' : arm === 'howitzer' ? 'artyFire' : arm === 'salvo' ? 'salvoFire'
        : arm === 'aa' ? null : him === 'tank' ? 'foeTank' : ON_FOOT.has(him) ? 'foeFoot' : null;
      if (key) out.push([key, 5, vs]);
      if (u.combat === 'assault' && ON_FOOT.has(arm)) out.push(['assault', 6, vs]);
    } else if (w.time - u.lastFiredAt < 6 && (arm === 'howitzer' || arm === 'salvo' || arm === 'mortar')) {
      // (at a place, not at somebody: the lines that name an enemy stay out)
      out.push([arm === 'howitzer' ? 'artyFire' : arm === 'salvo' ? 'salvoFire' : 'mortarFire', 5]);
    }
    for (const p of w.planes) {
      if (!inTheAir(p) || dist(p, u.pos) > 500) continue;
      if (p.owner === u.owner) out.push(['ownPlane', 4]);
      else if (w.isHostile(u.owner, p.owner) && knowsPlane(w, u.owner, p)) out.push([arm === 'aa' && w.time - u.lastFiredAt < 6 ? 'aaPlane' : 'foePlane', 6]);
    }
    const near = this.around(u, WIRE.nearM);
    const fights = foe !== null || w.time - u.lastDamagedAt < 8;
    if (near.nearest && arm !== 'truck') {
      const vs = { enemy: near.nearest.def.id, foe: near.nearest.owner, metres: Math.round(dist(u.pos, near.nearest.pos) / 10) * 10, foes: near.foes, friends: near.friends };
      if (fights && near.foes >= 5 && near.foes > near.friends * 1.8) out.push(['outnumbered', 3, vs]);
      if (fights && near.friends >= 6 && near.friends > near.foes * 2.2) out.push(['upperhand', 2, vs]);
      if (!fights && !GUNS.has(arm)) out.push([armOf(near.nearest) === 'tank' ? 'spottedTank' : 'spotted', 3, vs]);
    }
    if (u.behavior === 'retreat' && u.moving) out.push(['retreat', 3]);
    const hq = w.hqPos(u.owner);
    const f = w.factions[u.owner];
    if (f?.command?.homeThreat?.alert && dist(hq, u.pos) < 1000) out.push(['homeThreat', 4]);
    for (const e of w.factions) if (e.alive && w.isHostile(u.owner, e.id) && dist(w.hqPos(e.id), u.pos) < 900) out.push(['enemyCapital', 3, { foe: e.id }]);
    if (fights || u.behavior === 'retreat') return out;
    out.push(...this.quiet(u, arm, near.nearest !== null, dist(hq, u.pos) < 700));
    return out;
  }

  private quiet(u: Unit, arm: Arm, enemyNear: boolean, home: boolean): Doing[] {
    const w = this.world;
    const out: Doing[] = [];
    if (arm === 'truck') return [[u.truckState === 'return' ? 'truckBack' : u.truckState === 'out' && u.moving ? 'truckOut' : 'food', 1.2]];
    const digs = /digging|bridging|layingWire/.exec(u.status)?.[0];
    if (u.moving) {
      if (u.ridingTankId != null) out.push(['desant', 4]);
      else if (u.mounted) out.push(['ride', 2]);
      else if (arm === 'tank') out.push(['tankMove', 2]);
      else if (arm === 'recon') out.push(['recon', 3]);
      else if (ON_FOOT.has(arm) && arm !== 'commander') out.push(['advance', 2]);
    } else if (digs && arm === 'engineer') out.push([digs === 'bridging' ? 'engBridge' : 'engDig', 4]);
    else if (arm === 'commander') out.push(['commander', 3]);
    else if (arm === 'recon') out.push(['recon', 2]);
    else if (arm === 'tank') out.push(['tankIdle', 2]);
    else if (arm === 'aa') out.push(['aaWatch', 2]);
    else if (GUNS.has(arm)) out.push(['gunIdle', 1.5]);
    else if (home) out.push(['garrison', 1.5]);
    else if (u.coverKind === 'trench') out.push(['trenchQuiet', 2.5]);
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
    const was = this.was.get(u.id);
    if (was && w.time - was.since > WIRE.veteranS) out.push(['veteran', 0.6]);
    if (w.time > WIRE.longWarS) out.push(['longWar', 0.4]);
    const old = this.held[0];
    const now = this.held[this.held.length - 1];
    if (old && now && now.t - old.t >= 180) {
      if (now.n >= old.n + 3) out.push(['gaining', 0.8]);
      else if (now.n <= old.n - 3) out.push(['losing', 0.8]);
    }
    return out;
  }
}
