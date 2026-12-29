import { readFileSync } from 'node:fs';
import { buildGameData } from '../../../src/data/loader';
import type { UnitDef } from '../../../src/data/types';
import { CommandBus, type Command } from '../../../src/sim/commands';
import { removeUnit } from '../../../src/sim/damage';
import { targetArmy } from '../../../src/sim/groups/groupProduction';
import { capitalSecond } from '../../../src/sim/capitalState';
import { advanceProduction, populationCap, populationOf, scheduleProduction } from '../../../src/sim/production';
import type { Match } from '../../../src/sim/sim';
import type { Faction, Unit } from '../../../src/sim/types';
import type { World } from '../../../src/sim/world';
import { emptyMatch, labMap, type LabPlace } from '../core/arena';

/** The ground of the production cells and what they do to it (cells.ts). */
export const data = buildGameData(readFileSync('docs/data/units.csv', 'utf8'), readFileSync('docs/data/weapons.csv', 'utf8'), readFileSync('docs/data/rules.json', 'utf8'));
export const TANKS = ['light_tank', 'medium_tank', 'heavy_tank'];
export const def = (id: string): UnitDef => data.units.get(id)!;

/** What a cell has to say: a `!` stands before each figure outside its limit. */
export class Report {
  readonly notes: string[] = [];
  ok = true;
  check(what: string, good: boolean): void {
    this.notes.push((good ? '' : '! ') + what);
    if (!good) this.ok = false;
  }
  info(what: string): void { this.notes.push(what); }
}

// a capital, a city and a town a side; the army scale is the shipped one
const places: LabPlace[] = [{ id: 'west', pos: { x: 900, z: 800 }, kind: 'city', owner: 0 }, { id: 'w2', pos: { x: 700, z: 300 }, kind: 'town', owner: 0 }, { id: 'east', pos: { x: 2100, z: 800 }, kind: 'city', owner: 1 }, { id: 'e2', pos: { x: 2300, z: 1300 }, kind: 'town', owner: 1 }];
export const map = labMap({ id: 'lab_prodcells', width: 3000, depth: 1600, capitals: [{ x: 60, z: 800 }, { x: 2940, z: 800 }], places, roads: [[{ x: 60, z: 800 }, { x: 900, z: 800 }, { x: 2100, z: 800 }, { x: 2940, z: 800 }]], rivers: [] });

export interface Side { readonly match: Match; readonly w: World; readonly f: Faction; readonly bus: CommandBus; /** Orders started, by type (`*`: his own). */ readonly made: Record<string, number>; readonly seen: Set<number>; parked: number }
export const sideOf = (match: Match, side = 0): Side => ({ match, w: match.world, f: match.world.factions[side], bus: new CommandBus(), made: {}, seen: new Set(), parked: 0 });
export function field(startS: number, side = 0, player = false): Side {
  const s = sideOf(emptyMatch(data, map, places, 36, startS, 1), side);
  if (player) { Object.assign(s.f, { isPlayer: true }); s.f.weights = { ...data.rules.proposed_defaults.production_unit_weights }; }
  s.f.p = 2000;
  s.f.m = 100;
  return s;
}
export const cmd = (s: Side, c: Command): boolean => {
  let r = false;
  s.bus.onResult = (_e, o) => { r = o.ok; };
  s.bus.issue(s.match, s.f.id, c);
  s.bus.flush(s.match);
  return r;
};
/** A park well inside the own ground, away from the gates. */
const parkAt = (s: Side) => { const k = s.parked++; return { x: (s.f.id ? 2450 : 250) + (k % 30) * 10, z: 150 + (Math.floor(k / 30) % 40) * 10 }; };
export const put = (s: Side, id: string, n: number): Unit[] => Array.from({ length: Math.max(0, n) }, () => s.w.spawnUnit(s.f.id, id, parkAt(s)));
export const units = (s: Side, id?: string): Unit[] => [...s.w.unitsOf(s.f.id)].filter((u) => u.hp > 0 && !u.fixed && (!id || u.def.id === id));
export const popOf = (s: Side): number => { const p = populationOf(s.w, s.f); return p.present + p.reserved; };
export const count = (s: Side, ids: string[]): number => units(s).filter((u) => ids.includes(u.def.id)).length + s.f.orders.filter((o) => ids.includes(o.unitId)).length;
export const lose = (s: Side, us: Unit[]): void => { for (const u of us) removeUnit(s.w, u, 'evacuated', -1); s.w.removeDead(); };
/** One second of production alone, by the game's own scheduler and roll-out, with the given income. */
export function second(s: Side, mps: number, pps = 35): void {
  const { w, f } = s;
  w.tick += w.tickHz; 
  f.incomeP = pps * 60; f.incomeM = mps * 60;
  f.p = Math.min(data.rules.economy.cap_p * 18, f.p + pps); f.m = Math.min(data.rules.economy.cap_m * 18, f.m + mps);
  scheduleProduction(w, f);
  for (const o of f.orders) if (!s.seen.has(o.id)) { s.seen.add(o.id); const k = o.unitId + (o.manual ? '*' : ''); s.made[k] = (s.made[k] ?? 0) + 1; }
  const had = new Set(w.unitsOf(f.id).map((u) => u.id));
  w.spatial.rebuild(w.aliveUnits);
  capitalSecond(w, () => true);
  advanceProduction(w, f, 1);
  for (const u of w.unitsOf(f.id)) if (!had.has(u.id)) { const at = parkAt(s); u.pos.x = at.x; u.pos.z = at.z; }
  w.fx.length = 0;
}
/** Stand the side's own target army, scaled by `k`; `noTanks`: infantry in the place of the tanks. */
export function fill(s: Side, k = 1, noTanks = false): void {
  const cap = populationCap(s.w, s.f) - 3;
  let room = cap * k;
  for (const [id, n] of targetArmy(s.w, s.f)) {
    if (TANKS.includes(id) && noTanks) continue;
    const m = Math.floor(n * k);
    if (id === 'infantry') continue;
    const c = Math.min(m, Math.floor(room / def(id).population));
    put(s, id, c);
    room -= c * def(id).population;
  }
  put(s, 'infantry', Math.floor(room / 2));
}
/** The whole plan stands, guns too (their number goes by the tanks that stand). */
export function fillPlan(s: Side): void {
  for (const [id, n] of targetArmy(s.w, s.f)) if (TANKS.includes(id)) put(s, id, Math.round(n));
  for (const [id, n] of targetArmy(s.w, s.f)) if (!TANKS.includes(id)) put(s, id, Math.floor(n));
}
export const targetTanks = (s: Side): number => { const a = targetArmy(s.w, s.f); return TANKS.reduce((n, id) => n + (a.get(id) ?? 0), 0); };
/** The place `id` changes hands (-1: nobody's). */
export const give = (s: Side, id: string, owner: number): void => { s.w.objectives.find((o) => o.id === id)!.owner = owner; };
