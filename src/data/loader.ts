import { parseCsv, num, bool, type CsvRow } from './csv';
import { validateDoctrineRules } from './doctrineRules';
import { validateFrontRules } from './frontRules';
import { validateInfiltrationRules } from './infiltrationRules';
import { artyDamageOf, artySplashOf, withShellDamage, withSplash } from './artySplash';
import { moveScaleOf } from './moveScale';
import { validateTransportRules } from './transportRules';
import type { DefensiveRules, FireMode, GameData, Rules, UnitDef, UnitKind, WeaponDef, Facility, UnitRole } from './types';

const KINDS: readonly UnitKind[] = ['infantry', 'crew', 'vehicle'];
const FACILITIES: readonly Facility[] = ['barracks', 'vehicle', 'support'];
const ROLES: readonly UnitRole[] = ['combat', 'supply', 'command', 'transport'];
const FIRE_MODES: readonly FireMode[] = ['hitscan', 'direct_projectile', 'ballistic'];

function oneOf<T extends string>(row: CsvRow, field: string, allowed: readonly T[]): T {
  const v = row[field] as T;
  if (!allowed.includes(v)) {
    throw new Error(`line ${row.__line}: field "${field}" must be one of ${allowed.join('/')} ("${v}")`);
  }
  return v;
}

function parseWeapon(row: CsvRow): WeaponDef {
  const w: WeaponDef = {
    id: row.id,
    labelZh: row.label_zh,
    fireMode: oneOf(row, 'fire_mode', FIRE_MODES),
    range: num(row, 'range_m'),
    minRange: num(row, 'min_range_m'),
    interval: num(row, 'interval_seconds'),
    damage: num(row, 'damage'),
    penetration: num(row, 'penetration'),
    accuracy: num(row, 'accuracy'),
    blastRadius: num(row, 'blast_radius_m'),
    suppression: num(row, 'suppression'),
    canFireMoving: bool(row, 'can_fire_moving'),
    ammoCost: num(row, 'ammo_cost'),
    muzzleSpeed: num(row, 'muzzle_speed_mps'),
    minElevationDeg: num(row, 'min_elevation_deg'),
    maxElevationDeg: num(row, 'max_elevation_deg'),
  };
  if (w.range < w.minRange) throw new Error(`weapons line ${row.__line}: range_m < min_range_m`);
  if (w.interval <= 0) throw new Error(`weapons line ${row.__line}: interval_seconds must be > 0`);
  if (w.fireMode !== 'hitscan' && w.muzzleSpeed <= 0) {
    throw new Error(`weapons line ${row.__line}: projectile weapon needs muzzle_speed_mps > 0`);
  }
  return w;
}

function parseUnit(row: CsvRow): UnitDef {
  const u: UnitDef = {
    id: row.id,
    labelZh: row.label_zh,
    kind: oneOf(row, 'kind', KINDS),
    facility: oneOf(row, 'facility', FACILITIES),
    costP: num(row, 'cost_p'),
    costM: num(row, 'cost_m'),
    population: num(row, 'population'),
    supplyDemand: num(row, 'supply_demand'),
    buildSeconds: num(row, 'build_seconds'),
    unlockSeconds: num(row, 'unlock_seconds'),
    maxHp: num(row, 'max_hp'),
    memberCount: num(row, 'member_count'),
    speed: num(row, 'speed_mps'),
    vision: num(row, 'vision_m'),
    primaryWeapon: row.primary_weapon || null,
    secondaryWeapon: row.secondary_weapon || null,
    armorFront: num(row, 'armor_front'),
    armorSide: num(row, 'armor_side'),
    armorRear: num(row, 'armor_rear'),
    maxSlopeDeg: num(row, 'max_slope_deg'),
    hullTurnDegps: num(row, 'hull_turn_degps'),
    turretTurnDegps: num(row, 'turret_turn_degps'),
    setupSeconds: num(row, 'setup_seconds'),
    packSeconds: num(row, 'pack_seconds'),
    // 3.0: optional column; false = never bought (the commander is appointed, the train is rail stock).
    producible: row.producible === undefined || row.producible === '' ? true : bool(row, 'producible'),
    // 6.0 stage E: required column (no default: a new truck must say what it is).
    role: oneOf(row, 'role', ROLES),
  };
  if (u.costP < 0 || u.costM < 0) throw new Error(`units line ${row.__line}: negative cost`);
  if (u.maxHp <= 0) throw new Error(`units line ${row.__line}: max_hp must be > 0`);
  if (u.producible && u.population <= 0) throw new Error(`units line ${row.__line}: population must be > 0`);
  return u;
}

function indexUnique<T extends { id: string }>(items: T[], table: string): Map<string, T> {
  const map = new Map<string, T>();
  for (const it of items) {
    if (!it.id) throw new Error(`${table}: empty id`);
    if (map.has(it.id)) throw new Error(`${table}: duplicate id "${it.id}"`);
    map.set(it.id, it);
  }
  return map;
}

export function buildGameData(unitsCsv: string, weaponsCsv: string, rulesJson: string): GameData {
  const weapons = indexUnique(parseCsv(weaponsCsv).map(parseWeapon), 'weapons.csv');
  const unitList = parseCsv(unitsCsv).map(parseUnit);
  const units = indexUnique(unitList, 'units.csv');
  for (const u of unitList) {
    for (const ref of [u.primaryWeapon, u.secondaryWeapon]) {
      if (ref && !weapons.has(ref)) throw new Error(`units.csv: unit "${u.id}" references unknown weapon "${ref}"`);
    }
  }
  const rules = JSON.parse(rulesJson) as Rules;
  if (!(rules.simulation?.gravity_mps2 > 0)) throw new Error('rules.json: simulation.gravity_mps2 must be > 0');
  if (!(rules.simulation?.tick_hz > 0)) throw new Error('rules.json: simulation.tick_hz must be > 0');
  for (const id of Object.keys(rules.proposed_defaults.production_unit_weights)) {
    if (!units.has(id)) throw new Error(`rules.json: production weight for unknown unit "${id}"`);
  }
  if (!rules.command || !units.has(rules.command.commander_unit)) throw new Error('rules.json: command.commander_unit must name a unit in units.csv');
  validateDefensive(rules.construction?.defensive, units, weapons);
  validateLogistics(rules);
  validateFrontRules(rules.fronts, rules.command.compliance_threshold, rules.command.compliance);
  validateInfiltrationRules(rules.infiltration);
  validateZones(rules, units);
  validateTransportRules(rules.transport, units);
  validateDoctrineRules(rules.doctrines, new Set(units.keys()));
  // 2.2 endurance (V22_SPEC §3.1): one documented lever, every weapon's ammo cost × multiplier.
  const ammoMul = rules.logistics?.ammo_cost_multiplier ?? 1;
  const effWeapons = ammoMul === 1 ? weapons : new Map([...weapons].map(([id, w]) => [id, { ...w, ammoCost: w.ammoCost * ammoMul }]));
  const moveScale = moveScaleOf(rules);
  const effUnits = moveScale === 1 ? units : new Map([...units].map(([id, u]) => [id, { ...u, speed: u.speed * moveScale }]));
  const artySplash = artySplashOf(rules);
  return { units: effUnits, weapons: withShellDamage(withSplash(effWeapons, artySplash), artyDamageOf(rules)), rules, moveScale, artySplash, unitOrder: unitList.map((u) => u.id) };
}

/** rules.json `logistics` / `econ` (2.2): positive caps, rates and costs. */
function validateLogistics(rules: Rules): void {
  const l = rules.logistics;
  if (l) {
    if (!(l.ammo_cost_multiplier > 0)) throw new Error('rules.json: logistics.ammo_cost_multiplier must be > 0');
    for (const k of ['capital', 'city', 'town'] as const) {
      if (!(l.stock_cap_k?.[k] > 0) || !(l.draw_radius_m?.[k] > 0)) throw new Error(`rules.json: logistics stock_cap_k / draw_radius_m missing for ${k}`);
    }
    if (!(l.rearm_per_second > 0) || !(l.rearm_until > l.rearm_below)) throw new Error('rules.json: logistics rearm rates invalid');
    if (l.tank_rearm_multiplier !== undefined && !(l.tank_rearm_multiplier > 0)) throw new Error('rules.json: logistics.tank_rearm_multiplier must be > 0');
    if (l.place_fill_burst !== undefined && !(l.place_fill_burst > 0)) throw new Error('rules.json: logistics.place_fill_burst must be > 0');
    if (l.steward_stock_target !== undefined && !(l.steward_stock_target > 0 && l.steward_stock_target <= 1)) throw new Error('rules.json: logistics.steward_stock_target must be in (0, 1]');
  }
  const e = rules.econ;
  if (e) {
    for (const k of ['factory', 'recruit', 'depot'] as const) {
      const b = e.buildings?.[k];
      if (!b || !(b.max_hp > 0) || !(b.build_seconds > 0) || b.cost_p < 0 || b.cost_m < 0) throw new Error(`rules.json: econ.buildings.${k} invalid`);
    }
    if (!(e.captured_hp_ratio > 0 && e.captured_hp_ratio <= 1)) throw new Error('rules.json: econ.captured_hp_ratio must be in (0, 1]');
  }
}

/** rules.json `construction.defensive`: unique ids, positive HP / work, known units and weapons. */
function validateDefensive(d: DefensiveRules | undefined, units: Map<string, UnitDef>, weapons: Map<string, WeaponDef>): void {
  if (!d || !Array.isArray(d.structures)) throw new Error('rules.json: construction.defensive.structures is required');
  const seen = new Set<string>();
  for (const s of d.structures) {
    if (!STRUCTURE_IDS.includes(s.id)) throw new Error(`rules.json: unknown defensive structure "${s.id}"`);
    if (seen.has(s.id)) throw new Error(`rules.json: duplicate defensive structure "${s.id}"`);
    seen.add(s.id);
    if (!(s.max_hp > 0) || !(s.work_seconds > 0)) throw new Error(`rules.json: ${s.id} needs max_hp > 0 and work_seconds > 0`);
    if (s.cost_p < 0 || s.cost_m < 0) throw new Error(`rules.json: ${s.id} has a negative cost`);
    if (!(s.capacity >= 1) || s.max_crews < 0 || s.max_crews > s.capacity) throw new Error(`rules.json: ${s.id} capacity / max_crews invalid`);
    if (s.weapon !== null && !weapons.has(s.weapon)) throw new Error(`rules.json: ${s.id} references unknown weapon "${s.weapon}"`);
    if (s.fire_mul && !(s.fire_mul.damage > 0 && s.fire_mul.range > 0 && (s.fire_mul.accuracy ?? 1) > 0)) throw new Error(`rules.json: ${s.id} fire_mul needs damage, range (and accuracy) > 0`);
    if (s.absorb_share !== undefined && !(s.absorb_share >= 0 && s.absorb_share <= 1)) throw new Error(`rules.json: ${s.id} absorb_share must be in [0, 1]`);
    for (const id of s.accepts) if (!units.has(id)) throw new Error(`rules.json: ${s.id} accepts unknown unit "${id}"`);
  }
  validateTiers(d, seen);
  validateBelts(d, weapons, units);
  const g = d.garrison;
  if (!g || !(g.enter_radius_m > 0) || !(g.leave_radius_m >= g.enter_radius_m) || g.absorb_share < 0 || g.absorb_share > 1) {
    throw new Error('rules.json: construction.defensive.garrison invalid');
  }
}

const STRUCTURE_IDS: readonly string[] = ['pillbox', 'bunker', 'fortress', 'at_emplacement', 'strongpoint', 'mg_nest', 'gun_casemate', 'mg_cupola', 'gun_fort'];

/** rules.json `construction.defensive.belts` (5.2): levels with known built-in works and sane costs. */
function validateBelts(d: DefensiveRules, weapons: ReadonlyMap<string, WeaponDef>, units: ReadonlyMap<string, UnitDef>): void {
  for (const s of d.structures) {
    if (s.integral && (!units.has(s.integral.crew_unit) || !weapons.has(s.integral.fires_as) || s.weapon === null)) throw new Error(`rules.json: ${s.id} integral needs a known crew_unit, fires_as and a weapon`);
  }
  const b = d.belts;
  if (!b) return;
  if (!Array.isArray(b.levels) || b.levels.length < 1 || !(b.per_m > 0)) throw new Error('rules.json: belts needs levels and per_m > 0');
  const builtIn = (k: string): boolean => !!d.structures.find((s) => s.id === k)?.integral;
  for (const [i, l] of b.levels.entries()) {
    if (l.cost_p < 0 || l.cost_m < 0 || !(l.hp_mul > 0) || (i > 0 && !(l.work_seconds > 0))) throw new Error(`rules.json: belts.levels[${i}] invalid cost / work / hp_mul`);
    for (const w of l.works) {
      if (!builtIn(w.kind) || (w.replaces && !builtIn(w.replaces)) || !(w.every_m > 0)) throw new Error(`rules.json: belts.levels[${i}] names an unknown built-in work "${w.kind}"`);
    }
  }
  if (b.ai.level_after_s.length < b.levels.length) throw new Error('rules.json: belts.ai.level_after_s needs one entry per level');
  if (!(b.ai.budget_share >= 0 && b.ai.budget_share <= 1)) throw new Error('rules.json: belts.ai.budget_share must be in [0, 1]');
}

/** rules.json `construction.defensive.tiers` (3.0): upgrades between known kinds, a sane minefield. */
function validateTiers(d: DefensiveRules, kinds: ReadonlySet<string>): void {
  const t = d.tiers;
  if (!t) return;
  for (const u of t.upgrades ?? []) {
    const known = (k: string): boolean => kinds.has(k) || k === 'trench';
    if (!known(u.from) || !known(u.to)) throw new Error(`rules.json: tiers upgrade ${u.from} → ${u.to} names an unknown work`);
    if (!(u.work_seconds > 0) || u.cost_p < 0 || u.cost_m < 0) throw new Error(`rules.json: tiers upgrade ${u.from} → ${u.to} invalid cost / work`);
  }
  const m = t.minefield;
  if (!m || !(m.max_hp > 0) || !(m.charge_hp > 0) || !(m.length_m > 0) || !(m.depth_m > 0) || !(m.work_seconds > 0)) throw new Error('rules.json: tiers.minefield invalid');
  if (!(m.vehicle_speed_mul > 0 && m.vehicle_speed_mul <= 1) || !(m.trigger_chance_per_second >= 0 && m.trigger_chance_per_second <= 1)) throw new Error('rules.json: tiers.minefield speed / chance out of range');
}

/** rules.json `econ_zones` and `capital_defence` (3.0). */
function validateZones(rules: Rules, units: Map<string, UnitDef>): void {
  const z = rules.econ_zones;
  if (z) {
    if (!Array.isArray(z.levels) || z.levels.length < 1) throw new Error('rules.json: econ_zones.levels must list at least one level');
    for (const [i, l] of z.levels.entries()) {
      if (!(l.max_hp > 0) || !(l.work_seconds > 0) || l.cost_p < 0 || l.cost_m < 0) throw new Error(`rules.json: econ_zones.levels[${i}] invalid`);
      for (const k of ['p_per_min_k', 'm_per_min_k'] as const) {
        if (typeof l[k] !== 'number' || !(l[k] >= 0)) throw new Error(`rules.json: econ_zones.levels[${i}].${k} must be a number >= 0`);
      }
    }
    if (!(z.road_link_m > 0)) throw new Error('rules.json: econ_zones.road_link_m must be > 0');
    if (!(Number.isInteger(z.max_per_faction) && z.max_per_faction >= 0)) throw new Error('rules.json: econ_zones.max_per_faction must be an integer >= 0');
    if (z.beaten_output !== undefined && !(z.beaten_output >= 0 && z.beaten_output <= 1)) throw new Error('rules.json: econ_zones.beaten_output must be in [0, 1]');
    if (!(z.unlinked_output >= 0 && z.unlinked_output <= 1)) throw new Error('rules.json: econ_zones.unlinked_output must be in [0, 1]');
    if (!(z.captured_hp_ratio > 0 && z.captured_hp_ratio <= 1)) throw new Error('rules.json: econ_zones.captured_hp_ratio must be in (0, 1]');
  }
  const c = rules.capital_defence;
  if (c) {
    if (!units.has(c.crew_unit) || !units.has(c.artillery_unit)) throw new Error('rules.json: capital_defence crew_unit / artillery_unit must name units in units.csv');
    if (!(c.radius_m > 0) || c.strongpoints < 0 || !(c.observation?.radius_m > 0)) throw new Error('rules.json: capital_defence radius / strongpoints / observation invalid');
    if (!(c.crew_respawn_seconds > 0)) throw new Error('rules.json: capital_defence.crew_respawn_seconds must be > 0');
    if (!(c.quiet_m >= 0)) throw new Error('rules.json: capital_defence.quiet_m must be >= 0');
  }
}
