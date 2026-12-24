import { canEngage, hasIndirectSolution } from '../../../src/sim/combat';
import { hostileMask } from '../../../src/sim/spatial';
import { targetBias, VETO } from '../../../src/sim/tacticsHooks';
import type { Unit } from '../../../src/sim/types';
import { dist } from '../../../src/sim/vec';
import type { World } from '../../../src/sim/world';
import { layout, num, pct } from './table';

/**
 * Artillery meter of the combat and command labs (scenario key `fires`): kills and damage by arm, and where the time of
 * every mortar and howitzer goes. Reads the world only (no dice, nothing written), so a metered run is the same run.
 */
export const GUN_IDS = ['mortar', 'howitzer'] as const;
export type GunId = (typeof GUN_IDS)[number];

/**
 * What a living gun is doing at a sample, first match wins: broken (routing), moving, dry (not one round left), setup
 * (packing or setting up), empty (no known enemy between its shortest and longest range), blocked (enemies there, all too
 * near our own troops), refused (enemies there, none worth a shell or none it can reach), waiting (a target, loaded, not
 * fired: laying, no clear arc), reloading (a target, between rounds: this is a gun in action).
 */
export const GUN_STATES = ['broken', 'moving', 'dry', 'setup', 'empty', 'blocked', 'refused', 'waiting', 'reloading'] as const;
export type GunState = (typeof GUN_STATES)[number];
const SAMPLE_TICKS = 10;

export interface GunLedger {
  /** Guns that stood on the field at any time, their cost, and gun-seconds lived. */
  guns: number;
  cost: number;
  seconds: number;
  states: Record<GunState, number>;
  shells: number;
  /** Shells that burst, and those of them that did an enemy harm. */
  bursts: number;
  hits: number;
  kills: number;
  damage: number;
  /** Ammunition spent, in cargo units (SP): share of a load x supply_demand. */
  sp: number;
}
export interface Fires {
  readonly guns: Readonly<Record<GunId, GunLedger>>;
  /** Kills of both sides by the cause classes of the battle report; damage by the shooter's unit type. */
  readonly kills: Readonly<Record<string, number>>;
  readonly damage: Readonly<Record<string, number>>;
  /** Unit types of the armies: seconds lived by type (the mix that fought). */
  readonly mix: Readonly<Record<string, number>>;
  readonly seconds: number;
}

const blank = (): GunLedger => ({ guns: 0, cost: 0, seconds: 0, states: Object.fromEntries(GUN_STATES.map((s) => [s, 0])) as Record<GunState, number>, shells: 0, bursts: 0, hits: 0, kills: 0, damage: 0, sp: 0 });
const isGun = (id: string): id is GunId => id === 'mortar' || id === 'howitzer';

export function gunState(w: World, u: Unit): GunState {
  const gun = u.primary!;
  if (u.routing) return 'broken';
  if (u.moving) return 'moving';
  if (u.ammo + 1e-9 < gun.ammoCost) return 'dry';
  if (u.setup !== 'set') return 'setup';
  const t = w.unitAlive(u.targetId);
  if (t) return u.cooldown1 > 0 && canEngage(w, u, gun, t) === null ? 'reloading' : 'waiting';
  let seen = 0;
  let open = 0;
  for (const e of w.spatial.queryOwners(u.pos.x, u.pos.z, gun.range, hostileMask(w, u.owner))) {
    if (e.hp <= 0 || !w.knows(u.owner, e)) continue;
    const d = dist(u.pos, e.pos);
    if (d > gun.range || d < gun.minRange) continue;
    seen++;
    if (targetBias(w, u, gun, e) !== VETO && hasIndirectSolution(w, u, gun, e.pos)) open++;
  }
  return seen === 0 ? 'empty' : open === 0 ? 'blocked' : 'refused';
}

export class FiresMeter {
  private readonly guns: Record<GunId, GunLedger> = { mortar: blank(), howitzer: blank() };
  private readonly seen = new Set<number>();
  private readonly mix: Record<string, number> = {};
  private readonly start: number;
  private open: { id: GunId; before: number } | null = null;

  constructor(private readonly w: World) {
    this.start = w.time;
    const emit = w.emit.bind(w);
    (w as { emit: World['emit'] }).emit = (e) => {
      // resolveBlast emits the burst first and does its damage after: the shooter's damage since then is this shell's.
      if (e.t === 'explosion' && e.kind === 'shell') {
        this.close();
        const p = w.projectiles.find((x) => x.kind === 'shell' && x.done && Math.hypot(x.pos.x - e.pos.x, x.pos.z - e.pos.z) < 3) ?? w.projectiles.find((x) => x.kind === 'shell' && Math.hypot(x.pos.x - e.pos.x, x.pos.z - e.pos.z) < 3);
        if (p?.srcType && isGun(p.srcType)) this.open = { id: p.srcType, before: this.dealt(p.srcType) };
      }
      emit(e);
    };
  }

  private dealt(id: string): number {
    return this.w.stats.byType.reduce((n, f) => n + (f[id]?.dmgDealt ?? 0), 0);
  }

  private close(): void {
    if (!this.open) return;
    const g = this.guns[this.open.id];
    g.bursts++;
    if (this.dealt(this.open.id) > this.open.before) g.hits++;
    this.open = null;
  }

  /** After every tick. */
  tick(): void {
    this.close();
    if (this.w.tick % SAMPLE_TICKS !== 0) return;
    const dt = SAMPLE_TICKS / this.w.tickHz;
    for (const u of this.w.aliveUnits) {
      if (u.hp <= 0 || u.fixed) continue;
      const id = u.def.id;
      this.mix[id] = (this.mix[id] ?? 0) + dt;
      if (!isGun(id)) continue;
      const g = this.guns[id];
      if (!this.seen.has(u.id)) { this.seen.add(u.id); g.guns++; g.cost += u.def.costP + u.def.costM; }
      g.seconds += dt;
      g.states[gunState(this.w, u)] += dt;
    }
  }

  result(): Fires {
    const { stats, data, time } = this.w;
    const kills: Record<string, number> = {};
    for (const f of stats.report.f) for (const [k, n] of Object.entries(f.killsByCause)) kills[k] = (kills[k] ?? 0) + (n ?? 0);
    const damage: Record<string, number> = {};
    for (const f of stats.byType) for (const [k, r] of Object.entries(f)) if (r.dmgDealt > 0) damage[k] = (damage[k] ?? 0) + r.dmgDealt;
    for (const id of GUN_IDS) {
      const g = this.guns[id];
      g.shells = stats.byType.reduce((n, f) => n + (f[id]?.shots ?? 0), 0);
      g.damage = damage[id] ?? 0;
      g.kills = kills[id] ?? 0;
      const d = data.units.get(id)!;
      g.sp = g.shells * data.weapons.get(d.primaryWeapon!)!.ammoCost * d.supplyDemand;
    }
    return { guns: this.guns, kills, damage, mix: this.mix, seconds: time - this.start };
  }
}

// ------------------------------------------------------------------ numbers and tables

export const ARMS: Readonly<Record<string, readonly string[]>> = { rifle: ['rifle'], MG: ['mg'], tank: ['tankGun'], AT: ['atGun'], mortar: ['mortar'], howitzer: ['howitzer'], other: ['assault', 'fortGun', 'mine', 'collapse', 'other'] };
const total = (r: Readonly<Record<string, number>>, keys: readonly string[]): number => keys.reduce((n, k) => n + (r[k] ?? 0), 0);

/** Runs pooled: shares are of all runs' kills together (a run has too few kills for a mean of shares). */
export function firesMetrics(rs: readonly Fires[]): Record<string, number> {
  const kills: Record<string, number> = {};
  const damage: Record<string, number> = {};
  const mix: Record<string, number> = {};
  for (const r of rs) {
    for (const [k, n] of Object.entries(r.kills)) if (k !== 'surrendered' && k !== 'evacuated') kills[k] = (kills[k] ?? 0) + n;
    for (const [k, n] of Object.entries(r.damage)) damage[k] = (damage[k] ?? 0) + n;
    for (const [k, n] of Object.entries(r.mix)) if (k !== 'supply_truck' && k !== 'commander') mix[k] = (mix[k] ?? 0) + n;
  }
  const allKills = total(kills, Object.keys(kills));
  const allDamage = total(damage, Object.keys(damage));
  const allMix = total(mix, Object.keys(mix));
  const minutes = rs.reduce((n, r) => n + r.seconds, 0) / 60;
  const out: Record<string, number> = { killsAll: allKills / rs.length, killsPerMin: allKills / minutes };
  for (const [arm, causes] of Object.entries(ARMS)) out[`kill_${arm}`] = total(kills, causes) / allKills;
  // Per run, for a standard error of the artillery share.
  const per = rs.map((r) => { const all = total(r.kills, Object.values(ARMS).flat()); return all > 0 ? total(r.kills, GUN_IDS) / all : NaN; }).filter(Number.isFinite);
  const m = per.reduce((a, b) => a + b, 0) / per.length;
  out.artyKills = out.kill_mortar + out.kill_howitzer;
  out.artyKillsSe = per.length > 1 ? Math.sqrt(per.reduce((a, b) => a + (b - m) ** 2, 0) / (per.length - 1) / per.length) : NaN;
  out.artyDamage = total(damage, GUN_IDS) / allDamage;
  out.gunShare = total(mix, GUN_IDS) / allMix;
  for (const id of GUN_IDS) {
    const g = rs.map((r) => r.guns[id]);
    const sum = (f: (x: GunLedger) => number): number => g.reduce((n, x) => n + f(x), 0);
    const min = sum((x) => x.seconds) / 60;
    out[`${id}N`] = sum((x) => x.guns) / rs.length;
    for (const s of GUN_STATES) out[`${id}_${s}`] = sum((x) => x.states[s]) / (min * 60);
    out[`${id}Rpm`] = sum((x) => x.shells) / min;
    out[`${id}Shells`] = sum((x) => x.shells) / rs.length;
    out[`${id}Hit`] = sum((x) => x.hits) / sum((x) => x.bursts);
    out[`${id}DmgShell`] = sum((x) => x.damage) / sum((x) => x.shells);
    out[`${id}KillsPerShell`] = sum((x) => x.kills) / sum((x) => x.shells);
    out[`${id}KillsMin`] = sum((x) => x.kills) / min;
    out[`${id}KillsMinCost`] = (1000 * out[`${id}KillsMin`]) / (sum((x) => x.cost) / sum((x) => x.guns));
    out[`${id}SpMin`] = sum((x) => x.sp) / min;
  }
  return out;
}

export interface FiresRow { readonly name: string; readonly variant: string; readonly rs: readonly Fires[] }

/** Two blocks: kills by arm; then one line per gun type with its time budget and yield. */
export function firesTable(rows: readonly FiresRow[]): string {
  const p1 = (x: number): string => (Number.isFinite(x) ? num(100 * x, 1) : '-');
  const ms = rows.map((r) => ({ ...r, m: firesMetrics(r.rs) }));
  const arms = Object.keys(ARMS);
  const a = layout(
    ['kills by arm %', 'variant', 'kills/run', 'kills/min', ...arms, 'mortar+howitzer', 'their damage %', 'guns % of units'],
    ms.map(({ name, variant, m }) => [name, variant, num(m.killsAll, 1), num(m.killsPerMin, 1), ...arms.map((k) => p1(m[`kill_${k}`])), `${p1(m.artyKills)} ±${p1(m.artyKillsSe)}`, p1(m.artyDamage), p1(m.gunShare)]),
    [true, true],
  );
  const lines = ms.flatMap(({ name, variant, m }) => GUN_IDS.filter((id) => m[`${id}N`] > 0).map((id) => [
    name, variant, id, num(m[`${id}N`], 1), ...GUN_STATES.map((s) => pct(m[`${id}_${s}`])), num(m[`${id}Shells`], 1), num(m[`${id}Rpm`], 2), pct(m[`${id}Hit`]), num(m[`${id}DmgShell`]), num(m[`${id}KillsPerShell`], 3), num(m[`${id}KillsMin`], 3), num(m[`${id}KillsMinCost`], 2), num(m[`${id}SpMin`], 2),
  ]));
  const b = layout(['gun time %', 'variant', 'gun', 'n/run', ...GUN_STATES, 'shells/run', 'shells/gun/min', 'hit %', 'damage/shell', 'kills/shell', 'kills/gun/min', '.. per 1000 cost', 'SP/gun/min'], lines, [true, true, true]);
  return `${a}\n\n${b}`;
}
