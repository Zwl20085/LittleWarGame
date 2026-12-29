import { fullValue } from './formulas';
import type { Faction, Unit } from './types';

/**
 * Numeric analysis (user request): per-unit-type combat ledger and an economy timeline, so the
 * balance can be tuned from data — damage dealt/taken, kills, losses, value traded, ammo used.
 * Plain counters only (a few additions per damage event); never read by the AI, so it cannot
 * change the deterministic outcome of a match.
 */
export interface TypeStats {
  built: number;
  lost: number;
  spent: number; // P + M paid for units of this type
  shots: number;
  dmgDealt: number; // HP actually removed (no overkill)
  dmgTaken: number;
  kills: number;
  killValue: number; // P + M of enemy units destroyed
  aliveSeconds: number; // unit-seconds on the field (for per-minute rates)
}

export interface TimelinePoint {
  readonly t: number;
  readonly f: ReadonlyArray<{
    p: number; m: number; incP: number; incM: number; units: number; pop: number; popCap: number;
    held: number; resolve: number; lost: number; value: number;
  }>;
}

/** Row of MatchStats.matrix for what a side's own fire did to it. */
export const OWN_FIRE = 'ownFire';

export interface MatchStats {
  /** [faction][unitType] */
  readonly byType: Record<string, TypeStats>[];
  /** attacker type (OWN_FIRE: shells of the victim's own side; '?': a collapse) → victim type ('fixed': the crew of an emplacement) → { dmg, kills } (all factions pooled). */
  readonly matrix: Record<string, Record<string, { dmg: number; kills: number }>>;
  readonly timeline: TimelinePoint[];
  /** 6.0 live battle report (docs/V6_DESIGN.md 3.4): casualties by arm and cause, a loss timeline, captures. */
  readonly report: BattleReport;
}

/** Seconds per bucket of the casualty timeline. */
export const REPORT_BUCKET_S = 30;
/** Buckets kept (6 h of game time); later losses are added to the last one. */
export const REPORT_MAX_BUCKETS = 720;
/** Captures kept in the list (the newest); the per-side counters keep counting past it. */
export const REPORT_MAX_CAPTURES = 300;

/**
 * What destroyed a unit, as far as the damage code can tell (from the weapon id). `collapse`: a
 * pillbox or a bridge span coming down with the unit in or on it.
 */
export const REPORT_CAUSES = ['rifle', 'mg', 'assault', 'mortar', 'howitzer', 'salvo', 'missile', 'railGun', 'tankGun', 'atGun', 'rocket', 'aaGun', 'air', 'naval', 'collapse', 'surrendered', 'evacuated', 'other'] as const;
export type ReportCause = (typeof REPORT_CAUSES)[number];

const CAUSE_OF: Record<string, ReportCause> = {
  rifle: 'rifle', recon_rifle: 'rifle', engineer_rifle: 'rifle', commander_pistols: 'rifle',
  mg: 'mg', pillbox_mg: 'mg', coax_mg: 'mg',
  grenade: 'assault',
  mortar_shell: 'mortar', howitzer_shell: 'howitzer', salvo_rocket: 'salvo', missile: 'missile', tactical_missile: 'missile', rail_light: 'railGun', rail_heavy: 'railGun', rail_super: 'railGun',
  light_cannon: 'tankGun', medium_cannon: 'tankGun', heavy_cannon: 'tankGun',
  at_cannon: 'atGun', rocket_launcher: 'rocket', destroyer_gun: 'naval', battleship_gun: 'naval', coastal_gun: 'naval', home_gun: 'naval', torpedo: 'naval', depth_charge: 'naval',
  aa_cannon: 'aaGun', air_bomb: 'air', plane: 'air', collapse: 'collapse',
};

/** Cause class of a weapon id; ids the table does not know fall back on their suffix, then `other`. */
export function causeOf(weaponId: string | undefined): ReportCause {
  if (!weaponId) return 'other';
  const known = CAUSE_OF[weaponId];
  if (known) return known;
  if (weaponId.endsWith('_mg')) return 'mg';
  if (weaponId.endsWith('_rifle')) return 'rifle';
  if (weaponId.endsWith('_cannon')) return 'tankGun';
  return 'other';
}

/** One side's part of the battle report. Every `…Total` equals the sum of its by-arm / by-cause table. */
export interface FactionReport {
  /** Units produced, by unit type. */
  produced: Record<string, number>;
  producedTotal: number;
  /** Units lost, by the victim's unit type (emplacement crews are counted in `worksLost` instead). */
  lost: Record<string, number>;
  /** Units lost, by cause. */
  lostByCause: Partial<Record<ReportCause, number>>;
  lostTotal: number;
  /** P + M of the units lost. */
  lostValue: number;
  /** Enemy units this side destroyed, by the victim's unit type. */
  kills: Record<string, number>;
  /** Enemy units this side destroyed, by the destroying unit's type (`other`: mines, collapses). */
  killsByArm: Record<string, number>;
  /** Enemy units this side destroyed, by cause. */
  killsByCause: Partial<Record<ReportCause, number>>;
  killsTotal: number;
  killValue: number;
  /** Emplacement (pillbox / bunker) crews lost and destroyed; outside the unit totals. */
  worksLost: number;
  worksKilled: number;
  /** Units lost / enemy units destroyed per REPORT_BUCKET_S bucket (index = floor(time / bucket)). */
  lostSeries: number[];
  killSeries: number[];
  /** Places taken and places lost to another side. */
  captured: number;
  placesLost: number;
  /** 6.0 stage D: squads that surrendered in a sealed pocket (ours lost as prisoners / taken by us as the captor). In `lostTotal` / `killsTotal` too. */
  prisonersLost?: number;
  prisonersTaken?: number;
  /** 6.0 stage D: cargo handed to units by trucks and dumps / lost (trucks destroyed loaded, dumps overrun), cargo units. */
  supplyDelivered?: number;
  supplyLost?: number;
}

export interface ReportCapture {
  readonly t: number;
  /** Objective id. */
  readonly obj: string;
  readonly kind: string;
  /** Previous owner (-1: nobody) and the new one. */
  readonly from: number;
  readonly to: number;
}

export interface BattleReport {
  readonly bucketS: number;
  readonly f: FactionReport[];
  /** Newest last; at most REPORT_MAX_CAPTURES. */
  readonly captures: ReportCapture[];
}

function blankFactionReport(): FactionReport {
  return {
    produced: {}, producedTotal: 0, lost: {}, lostByCause: {}, lostTotal: 0, lostValue: 0,
    kills: {}, killsByArm: {}, killsByCause: {}, killsTotal: 0, killValue: 0, worksLost: 0, worksKilled: 0,
    lostSeries: [], killSeries: [], captured: 0, placesLost: 0, prisonersLost: 0, prisonersTaken: 0, supplyDelivered: 0, supplyLost: 0,
  };
}

export function createReport(factions: number): BattleReport {
  return { bucketS: REPORT_BUCKET_S, f: Array.from({ length: factions }, blankFactionReport), captures: [] };
}

function bump<K extends string>(tbl: Partial<Record<K, number>>, key: K): void {
  tbl[key] = (tbl[key] ?? 0) + 1;
}

/** Add one to the bucket of time `t`, growing the series with zeros (dense, so it charts directly). */
function bumpSeries(series: number[], t: number): void {
  const i = Math.min(REPORT_MAX_BUCKETS - 1, Math.max(0, Math.floor(t / REPORT_BUCKET_S)));
  while (series.length <= i) series.push(0);
  series[i]++;
}

/**
 * One unit destroyed: the victim's side books the loss (arm, cause, time bucket); the attacking
 * side, when it is another side, books the kill (victim arm, its own arm `src`, cause).
 */
export function recordLoss(r: BattleReport, srcOwner: number, src: string, victim: Unit, weaponId: string | undefined, t: number): void {
  const v = r.f[victim.owner];
  const a = srcOwner !== victim.owner ? r.f[srcOwner] : undefined;
  if (victim.fixed) {
    if (v) v.worksLost++;
    if (a) a.worksKilled++;
    return;
  }
  const arm = victim.def.id;
  const cause = causeOf(weaponId);
  const value = fullValue(victim.def);
  if (v) {
    bump(v.lost, arm);
    bump(v.lostByCause, cause);
    v.lostTotal++;
    v.lostValue += value;
    bumpSeries(v.lostSeries, t);
  }
  if (a) {
    bump(a.kills, arm);
    bump(a.killsByArm, src === '?' || !src ? 'other' : src);
    bump(a.killsByCause, cause);
    a.killsTotal++;
    a.killValue += value;
    bumpSeries(a.killSeries, t);
  }
}

/** Causes of a loss that no weapon made (the non-damage door). */
export type RemovalCause = 'surrendered' | 'evacuated';

/**
 * 6.0 stage D: THE DOOR FOR LOSSES NO DAMAGE MADE. A unit is taken off the map whole: it surrendered (the captor,
 * when there is one, books prisoners and the kill), or its side was eliminated and it left the map (booked as lost,
 * nobody's kill). The caller sets hp to 0; damage.applyDamage is not involved, so nothing is counted twice.
 */
export function recordRemoval(s: MatchStats, victim: Unit, cause: RemovalCause, by: number, t: number): void {
  const r = s.report;
  const v = r.f[victim.owner];
  const a = by >= 0 && by !== victim.owner ? r.f[by] : undefined;
  const arm = victim.def.id;
  const value = fullValue(victim.def);
  row(s, victim.owner, victim.fixed ? 'fixed' : arm).lost++;
  if (victim.fixed) {
    // The crew of an emplacement: outside the unit totals, as in recordLoss.
    if (v) v.worksLost++;
    if (a) a.worksKilled++;
    return;
  }
  if (v) {
    bump(v.lost, arm);
    bump(v.lostByCause, cause);
    v.lostTotal++;
    v.lostValue += value;
    bumpSeries(v.lostSeries, t);
    if (cause === 'surrendered') v.prisonersLost = (v.prisonersLost ?? 0) + 1;
  }
  if (a) {
    bump(a.kills, arm);
    bump(a.killsByArm, 'other');
    bump(a.killsByCause, cause);
    a.killsTotal++;
    a.killValue += value;
    bumpSeries(a.killSeries, t);
    if (cause === 'surrendered') a.prisonersTaken = (a.prisonersTaken ?? 0) + 1;
  }
}

/** A place changed hands (capture.ts). `from` = -1 for a place nobody held. */
export function recordCapture(r: BattleReport, t: number, obj: string, kind: string, from: number, to: number): void {
  const a = r.f[to];
  if (a) a.captured++;
  const b = r.f[from];
  if (b) b.placesLost++;
  r.captures.push({ t, obj, kind, from, to });
  if (r.captures.length > REPORT_MAX_CAPTURES) r.captures.shift();
}

export const STATS_SAMPLE_SECONDS = 30;

export function createStats(factions: number): MatchStats {
  return { byType: Array.from({ length: factions }, () => ({})), matrix: {}, timeline: [], report: createReport(factions) };
}

function row(s: MatchStats, f: number, type: string): TypeStats {
  const tbl = s.byType[f];
  if (!tbl) return blank();
  return (tbl[type] ??= blank());
}

function blank(): TypeStats {
  return { built: 0, lost: 0, spent: 0, shots: 0, dmgDealt: 0, dmgTaken: 0, kills: 0, killValue: 0, aliveSeconds: 0 };
}

export function recordBuilt(s: MatchStats, u: Unit): void {
  const r = row(s, u.owner, u.def.id);
  r.built++;
  r.spent += fullValue(u.def);
  const rep = s.report.f[u.owner];
  if (rep) {
    bump(rep.produced, u.def.id);
    rep.producedTotal++;
  }
}

export function recordShot(s: MatchStats, u: Unit): void {
  row(s, u.owner, u.def.id).shots++;
}

/**
 * `src` = attacker unit type; `srcOwner` = attacking faction. `weaponId` and the game time `t` feed
 * the battle report when the hit killed.
 */
export function recordDamage(s: MatchStats, srcOwner: number, src: string, victim: Unit, hp: number, killed: boolean, weaponId?: string, t = 0): void {
  const vt = victim.fixed ? 'fixed' : victim.def.id;
  const own = srcOwner === victim.owner; // its own shells: damage taken and a loss, nobody's work
  const a = row(s, srcOwner, src);
  if (!own) a.dmgDealt += hp;
  const v = row(s, victim.owner, vt);
  v.dmgTaken += hp;
  const m = ((s.matrix[own ? OWN_FIRE : src] ??= {})[vt] ??= { dmg: 0, kills: 0 });
  m.dmg += hp;
  if (!killed) return;
  recordLoss(s.report, srcOwner, src, victim, weaponId, t);
  m.kills++;
  v.lost++;
  if (own) return;
  a.kills++;
  a.killValue += fullValue(victim.def);
}

/** Once per STATS_SAMPLE_SECONDS: alive time per type plus the economy snapshot. */
export function sampleStats(s: MatchStats, t: number, units: Iterable<Unit>, factions: readonly Faction[], extra: (f: Faction) => { popCap: number; held: number }): void {
  const count = factions.map(() => ({ n: 0, value: 0 }));
  for (const u of units) {
    if (u.hp <= 0 || u.fixed) continue;
    row(s, u.owner, u.def.id).aliveSeconds += STATS_SAMPLE_SECONDS;
    const c = count[u.owner];
    if (c) {
      c.n++;
      c.value += fullValue(u.def);
    }
  }
  s.timeline.push({
    t,
    f: factions.map((f, i) => {
      const x = extra(f);
      return {
        p: Math.round(f.p), m: Math.round(f.m), incP: Math.round(f.incomeP), incM: Math.round(f.incomeM),
        units: count[i].n, pop: f.popPresent + f.popReserved, popCap: x.popCap, held: x.held,
        resolve: Math.round(f.resolve), lost: f.lostUnits, value: count[i].value,
      };
    }),
  });
}
