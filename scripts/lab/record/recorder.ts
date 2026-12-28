// Part of the Rust core (scripts/quickwar/watched.ts): after a change run `npm run core:check` (docs/CORE.md).
import { packRounds } from '../../../src/sim/rounds';
import { groupsHash } from '../../../src/sim/groups/battleGroups';
import type { UnitDef, WeaponDef } from '../../../src/data/types';
import type { ArmorFacing } from '../../../src/sim/formulas';
import { housedIn } from '../../../src/sim/shelter';
import { hostileMask } from '../../../src/sim/spatial';
import { garrisonCover, weaponOf } from '../../../src/sim/structures';
import { trenchProtection } from '../../../src/sim/trenchSlots';
import type { Projectile, Unit } from '../../../src/sim/types';
import { dist, type V2 } from '../../../src/sim/vec';
import type { WarTap } from '../../../src/sim/warTap';
import type { World } from '../../../src/sim/world';
import { COMBAT } from '../../../src/sim/config';
import { bandOf, bump, defaultBin, OTHER, RECORD_VERSION, RESERVE, STATES, WORKS, type ClassMeta, type Motion, type PlaceOf, type State, type Sums, type WarRecord, type WeaponMeta } from './record';

/** The shot a hit belongs to. `struck`: it has been counted as a round that struck an enemy. */
interface Round { readonly cls: string; readonly weapon: string; readonly range: number; readonly raw: number; struck: boolean }
interface Known { readonly u: Unit; readonly cls: string; readonly since: number }

export const classOf = (u: Unit): string => (u.fixed ? WORKS : u.def.id);
const NEAR: Unit[] = [];

export function placeOf(w: World, u: Unit): PlaceOf {
  if (u.mounted || u.rail?.stage === 'aboard' || u.ridingTankId != null) return 'riding';
  if (garrisonCover(u) !== null || u.fixed) return 'pillbox';
  if (u.def.kind === 'vehicle') return 'open';
  if (housedIn(w, u) >= 0) return 'house';
  if (u.worksFacing !== null || trenchProtection(u) !== null) return 'trench';
  if (u.fortId !== null) return 'pit';
  return u.cover > 0 ? 'near' : 'open';
}
/** On the way to the rear: by order, by a reflex (groups/proposeSurvive.ts) or hurt. */
const goesBack = (u: Unit): boolean => u.behavior === 'retreat' || u.status === 'status.fallingBackBound' || u.status === 'status.fallingBack' || u.status === 'status.withdraw';
const motionOf = (w: World, u: Unit): Motion => (u.routing ? 'fleeing' : u.moving ? (goesBack(u) ? 'back' : 'moving') : (u.groundUntil ?? 0) > w.time ? 'down' : 'standing');

/** Could `gun` hurt `t` at all (combat.canEngage's rule for small arms and armour)? */
const hurts = (gun: WeaponDef, t: Unit): boolean => gun.penetration > COMBAT.smallArmsPenCutoff || t.def.armorSide <= COMBAT.smallArmsArmorCutoff;

/**
 * War recorder: listens where damage is applied (World.tap, src/sim/warTap.ts) and samples every unit once a second.
 * It reads the world only, so a recorded run is the same run (tests/warRecord.test.ts). Set it up when the armies stand,
 * call `tick()` after every step and `result()` at the end.
 */
export class WarRecorder implements WarTap {
  private readonly start: number;
  private readonly binS: number;
  private readonly tempo: number;
  private readonly hits: Sums = {};
  private readonly shots: Sums = {};
  private readonly bands: Sums = {};
  private readonly victims: Sums = {};
  private readonly plates: Sums = {};
  private readonly alive: Sums = {};
  private readonly where: Sums = {};
  private readonly removals: Sums = {};
  private readonly built: Sums = {};
  private readonly units: Sums = {};
  private readonly firsts: Sums = {};
  private readonly ground: Sums = {};
  private readonly known = new Map<number, Known>();
  private readonly builtSeen: Record<string, number>[];
  /** Rounds in the air, by projectile id. */
  private readonly flying = new Map<number, Round>();
  private shell: Round | null = null;
  private shooter: Unit | null = null;
  /** The direct hit being applied: consumed by the damage call that follows it. */
  private hit: Round | null = null;
  private plate: ArmorFacing | null = null;
  private sampledAt: number;

  constructor(private readonly w: World, plannedS: number, binS = defaultBin(plannedS)) {
    this.start = w.time;
    this.sampledAt = w.time;
    this.binS = binS;
    this.tempo = w.data.rules.proposed_defaults.tempo_damage_multiplier ?? 1;
    this.builtSeen = w.stats.byType.map((t) => Object.fromEntries(Object.entries(t).map(([k, r]) => [k, r.built])));
    for (const u of w.aliveUnits) if (u.hp > 0) this.meet(u, 0);
    w.tap = this;
  }

  private bin(t = this.w.time): number { return Math.max(0, Math.floor((t - this.start + 1e-6) / this.binS)); }

  private meet(u: Unit, slot: 0 | 1 = 1): Known {
    let k = this.known.get(u.id);
    if (k) return k;
    k = { u, cls: classOf(u), since: this.w.time };
    this.known.set(u.id, k);
    const add = [0, 0, 0, 0, 0, 0];
    add[slot] = 1;
    bump(this.units, `${u.owner}|${k.cls}`, add);
    this.first(u.owner, k.cls, 0);
    return k;
  }

  private first(side: number, cls: string, what: 0 | 1 | 2): void {
    const f = (this.firsts[`${side}|${cls}`] ??= [-1, -1, -1]);
    if (f[what] < 0) f[what] = this.w.time - this.start;
  }

  // ---------------------------------------------------------------- the tap

  shot(u: Unit, w: WeaponDef, t: { readonly pos: V2 }): void {
    const cls = classOf(u);
    const range = dist(u.pos, t.pos);
    bump(this.shots, `${this.bin()}|${u.owner}|${cls}|${w.id}`, [1, w.ammoCost, 0, 0]);
    bump(this.bands, `${u.owner}|${cls}|${w.id}|${bandOf(range)}`, [1, 0, 0, 0]);
    this.first(u.owner, cls, 1);
    if (w.fireMode === 'hitscan') return;
    const p = this.w.projectiles[this.w.projectiles.length - 1];
    if (p?.sourceId === u.id) this.flying.set(p.id, { cls, weapon: w.id, range, raw: p.damage * this.tempo, struck: false });
  }

  source(u: Unit): void { this.shooter = u; }

  impact(p: Projectile | null): void {
    this.shell = p ? (this.flying.get(p.id) ?? { cls: p.srcType, weapon: p.weapon?.id ?? p.kind, range: NaN, raw: p.damage * this.tempo, struck: false }) : null;
    if (p) this.flying.delete(p.id);
    this.hit = null;
  }

  direct(t: Unit, from: V2, by: number, src: string, weaponId: string, raw: number, dmg: number, plate: ArmorFacing | null, penetrated: boolean): void {
    const u = this.shooter;
    this.shooter = null;
    this.hit = null;
    const round = this.shell ?? { cls: u ? classOf(u) : src, weapon: weaponId, range: dist(from, t.pos), raw: raw * this.tempo, struck: false };
    if (t.hp <= 0) return;
    if (dmg > 0) { this.hit = round; this.plate = plate; return; } // booked by the damage call that follows
    if (by < 0 || by === t.owner) return;
    this.strike(round, by, !penetrated);
    if (plate) bump(this.plates, `${by}|${round.cls}|${weaponId}|${classOf(t)}|${plate}`, [1, penetrated ? 0 : 1, 0]);
  }

  /** Count the round once as one that struck an enemy. */
  private strike(r: Round, side: number, bounced: boolean): void {
    if (r.struck) return;
    r.struck = true;
    bump(this.shots, `${this.bin()}|${side}|${r.cls}|${r.weapon}`, [0, 0, 1, bounced ? 1 : 0]);
    if (Number.isFinite(r.range)) bump(this.bands, `${side}|${r.cls}|${r.weapon}|${bandOf(r.range)}`, [0, 1, 0, 0]);
  }

  damage(u: Unit, dmg: number, lost: number, by: number, weaponId: string, src: string): void {
    const w = this.w;
    const round = this.hit ?? (this.shell?.weapon === weaponId ? this.shell : null);
    const plate = this.hit ? this.plate : null;
    this.hit = null;
    // A thrower that named itself without a direct hit (closeAssault.ts): its class, no round.
    const thrower = this.shooter?.owner === by ? this.shooter : null;
    this.shooter = null;
    const v = this.meet(u);
    const cls = round?.cls || (thrower ? classOf(thrower) : src === '?' || !src ? OTHER : src);
    const killed = u.hp <= 0 ? 1 : 0;
    const raw = round?.raw ?? dmg;
    bump(this.hits, `${this.bin()}|${by}|${cls}|${weaponId}|${u.owner}|${v.cls}`, [1, raw, lost, dmg - lost, killed]);
    if (killed) {
      this.known.delete(u.id);
      bump(this.units, `${u.owner}|${v.cls}`, [0, 0, 0, 0, w.time - v.since, 1]);
    }
    if (by === u.owner) return;
    if (killed && by >= 0) this.first(by, cls, 2);
    bump(this.victims, `${u.owner}|${v.cls}|${placeOf(w, u)}|${motionOf(w, u)}|${weaponId}`, [1, raw, lost, killed]);
    if (!round) return;
    this.strike(round, by, false);
    if (Number.isFinite(round.range)) bump(this.bands, `${by}|${cls}|${weaponId}|${bandOf(round.range)}`, [0, 0, lost, killed]);
    if (plate) bump(this.plates, `${by}|${cls}|${weaponId}|${v.cls}|${plate}`, [1, 0, lost]);
  }

  removed(u: Unit, cause: string, by: number): void {
    const v = this.meet(u);
    this.known.delete(u.id);
    bump(this.removals, `${this.bin()}|${u.owner}|${v.cls}|${cause}|${by}`, [1]);
    bump(this.units, `${u.owner}|${v.cls}`, [0, 0, 0, 0, this.w.time - v.since, 1]);
  }

  // ---------------------------------------------------------------- samples

  /** After every step of the sim. */
  tick(): void {
    if (this.w.tick % this.w.tickHz === 0) this.sample();
  }

  private stateOf(u: Unit, foe: number): State {
    const gun = weaponOf(u);
    if (u.routing) return 'broken';
    if (!gun) return u.moving ? 'moving' : 'unarmed';
    const since = this.w.time - u.lastFiredAt;
    if (since <= 1 || (u.cooldown1 > 0 && since <= 4 * gun.interval)) return 'firing';
    if (u.ammo + 1e-9 < gun.ammoCost) return 'dry';
    if (u.moraleState === 'pinned') return 'pinned';
    if (u.moving || u.mounted || u.rail || u.ridingTankId != null) return 'moving';
    if (u.def.setupSeconds > 0 && u.setup !== 'set') return 'setup';
    if (this.w.unitAlive(u.targetId)) return 'aiming';
    return foe <= Math.max(RESERVE.minM, RESERVE.rangeMul * gun.range) ? 'noTarget' : 'reserve';
  }

  private foe(u: Unit): number {
    const gun = weaponOf(u);
    if (!gun) return Infinity;
    let d = Infinity;
    for (const e of this.w.spatial.queryOwners(u.pos.x, u.pos.z, Math.max(RESERVE.minM, RESERVE.rangeMul * gun.range), hostileMask(this.w, u.owner), NEAR)) {
      if (e.hp > 0 && hurts(gun, e)) { const x = dist(u.pos, e.pos); if (x < d && x >= gun.minRange) d = x; }
    }
    return d;
  }

  private sample(): void {
    const w = this.w;
    const dt = w.time - this.sampledAt;
    if (dt <= 0) return;
    const b = this.bin(this.sampledAt);
    this.sampledAt = w.time;
    const here = new Set<number>();
    for (const u of w.aliveUnits) {
      if (u.hp <= 0) continue;
      here.add(u.id);
      const cls = this.meet(u).cls;
      const foe = this.foe(u);
      const row = new Array<number>(3 + 2 * STATES.length).fill(0);
      row[0] = dt;
      row[1] = u.ammo * dt;
      const state = STATES.indexOf(this.stateOf(u, foe));
      row[3 + state] = dt;
      if (foe <= (weaponOf(u)?.range ?? -1)) { row[2] = dt; row[3 + STATES.length + state] = dt; }
      bump(this.alive, `${b}|${u.owner}|${cls}`, row);
      bump(this.where, `${u.owner}|${cls}|${placeOf(w, u)}|${motionOf(w, u)}`, [dt]);
    }
    for (const [id, k] of this.known) if (!here.has(id)) { this.known.delete(id); bump(this.units, `${k.u.owner}|${k.cls}`, [0, 0, 1, 0, 0, 0]); }
    this.production(b);
    for (const f of w.factions) this.ground[`${b}|${f.id}`] = [w.objectives.reduce((n, o) => n + (o.owner === f.id ? 1 : 0), 0), f.incomeP, f.incomeM];
  }

  private production(b: number): void {
    this.w.stats.byType.forEach((t, f) => {
      for (const [id, r] of Object.entries(t)) {
        const had = this.builtSeen[f][id] ?? 0;
        if (r.built === had) continue;
        bump(this.built, `${b}|${f}|${id}`, [r.built - had]);
        this.builtSeen[f][id] = r.built;
      }
    });
  }

  result(seed: number): WarRecord {
    const w = this.w;
    this.production(this.bin(w.time - w.dt));
    w.tap = null;
    const units: Sums = structuredClone(this.units);
    const here = new Set(w.aliveUnits.filter((u) => u.hp > 0).map((u) => u.id));
    for (const [id, k] of this.known) bump(units, `${k.u.owner}|${k.cls}`, here.has(id) ? [0, 0, 0, 1, 0, 0] : [0, 0, 1, 0, 0, 0]);
    const nominal = (id: string | null): number => { const g = id ? w.data.weapons.get(id) : undefined; return g && g.interval > 0 ? (g.damage * this.tempo) / g.interval : 0; };
    const meta = (d: UnitDef): ClassMeta => ({ cost: d.costP + d.costM, nominal: nominal(d.primaryWeapon) + nominal(d.secondaryWeapon) });
    const weapons: Record<string, WeaponMeta> = {};
    for (const g of w.data.weapons.values()) weapons[g.id] = { zh: g.labelZh, nominal: nominal(g.id), damage: g.damage * this.tempo };
    return {
      v: RECORD_VERSION, seed, sides: w.factions.length, seconds: w.time - this.start, binS: this.binS,
      classes: Object.fromEntries([...w.data.units.values()].map((d) => [d.id, meta(d)])), weapons,
      hits: this.hits, shots: this.shots, bands: this.bands, victims: this.victims, plates: this.plates, alive: this.alive, where: this.where,
      removed: this.removals, built: this.built, units, firsts: this.firsts, ground: this.ground,
    };
  }
}

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);
/** The two halves of the number `v` mixed into the hash `h`.
 * @rust num::mixed */
function mixed(h: number, v: number): number {
  f64[0] = v;
  return Math.imul(Math.imul(h ^ u32[0], 16777619) ^ u32[1], 16777619) >>> 0;
}
/** Hash of the state that matters (units, economy, places, dice): equal end states have equal hashes. */
const SETUP_CODE: readonly string[] = ['packed', 'setting', 'set'];
export function worldHash(w: World): string {
  let h = 2166136261 >>> 0;
  const mix = (v: number): void => { h = mixed(h, v); };
  mix(w.time);
  for (const u of w.units.values()) for (const v of [u.id, u.pos.x, u.pos.z, u.heading, u.hp, u.morale, u.suppression, u.ammo, u.targetId ?? -1, u.cooldown1, packRounds(u), u.mounted ? 1 : 0, SETUP_CODE.indexOf(u.setup)]) mix(v);
  for (const f of w.factions) { mix(f.p); mix(f.m); mix(f.resolve); mix(f.lostUnits); }
  for (const o of w.objectives) mix(o.owner);
  for (const f of w.forts) { mix(f.id); mix(f.hp); }
  groupsHash(w, mix);
  for (const r of [w.rngAi, w.rngCombat, w.rngScatter]) mix(r.seed);
  return h.toString(16).padStart(8, '0');
}
