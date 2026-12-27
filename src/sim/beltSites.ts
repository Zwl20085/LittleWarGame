import type { BeltRules, BeltWorkRule } from '../data/types';
import { beltRules, isBuiltIn, levelOf, levelRule } from './beltTable';
import { structureDef, type StructureKind } from './structures';
import { Ground } from './terrain';
import { isCommTrench } from './trenchSlots';
import type { BeltSite, Fort } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/** What raising one trench bay by one level costs, takes and installs (5.2, beltTable.ts). */
export interface SectionJob {
  readonly level: number;
  readonly costP: number;
  readonly costM: number;
  readonly seconds: number;
  readonly works: readonly BeltSite[];
}

/** Works of one family (MGs, guns) keep the interval among themselves. */
const familyOf = (world: World, kind: Fort['kind']): string => structureDef(world, kind as StructureKind).integral?.crew_unit ?? '';

export interface Taken { readonly pos: V2; readonly family: string }

/** Fort by id without the per-tick index (works are added and removed within a tick here). */
export const workById = (world: World, id: number | undefined): Fort | undefined => (id === undefined ? undefined : world.forts.find((f) => f.id === id));

/** Built-in works of `owner` (ruins too: they are rebuilt where they stand) and those planned by open sections. */
function takenSites(world: World, owner: number, except: Fort): Taken[] {
  const out: Taken[] = [];
  for (const f of world.forts) {
    if (f.owner !== owner) continue;
    if (isBuiltIn(f)) out.push({ pos: f.pos, family: familyOf(world, f.kind) });
    else if (f !== except && f.hp > 0) for (const s of f.upgrade?.works ?? []) if (s.replaceId === undefined) out.push({ pos: s.pos, family: familyOf(world, s.kind) });
  }
  return out;
}

function groundOk(world: World, p: V2): boolean {
  const t = world.terrain;
  if (!t.inBounds(p.x, p.z) || t.buildingH(p.x, p.z) > 0) return false;
  const g = t.groundAt(p.x, p.z);
  return g !== Ground.Water && g !== Ground.Ford && g !== Ground.Road;
}

/** The two joints of the bay, a little ahead of the axis: a work there leaves the bay's fire slot free. */
function joints(bay: Fort, forwardM: number): V2[] {
  const fx = Math.cos(bay.facing) * forwardM;
  const fz = Math.sin(bay.facing) * forwardM;
  return [bay.end!, bay.start!].map((p) => ({ x: p.x + fx, z: p.z + fz }));
}

/** Site for a new work of rule `w` on `bay`, or null when none is due or there is no room. */
function newSite(world: World, r: BeltRules, bay: Fort, w: BeltWorkRule, taken: readonly Taken[]): BeltSite | null {
  const family = familyOf(world, w.kind);
  for (const pos of joints(bay, r.work_forward_m)) {
    if (!groundOk(world, pos) || taken.some((t) => dist(t.pos, pos) < r.work_gap_m)) continue;
    if (taken.some((t) => t.family === family && dist(t.pos, pos) < w.every_m * r.spacing_tolerance)) continue;
    return { kind: w.kind, pos };
  }
  return null;
}

/** The built-in works `bay` gets with level `level`: conversions of its own works, then new ones where due. */
function sectionWorks(world: World, r: BeltRules, bay: Fort, level: number, planned: Taken[]): BeltSite[] {
  const taken = [...takenSites(world, bay.owner, bay), ...planned];
  const own = world.forts.filter((f) => f.bayId === bay.id);
  const out: BeltSite[] = [];
  for (const w of levelRule(r, level)?.works ?? []) {
    const old = own.find((f) => f.kind === w.replaces);
    if (old) {
      out.push({ kind: w.kind, pos: { ...old.pos }, replaceId: old.id });
      continue;
    }
    const site = newSite(world, r, bay, w, taken);
    if (!site) continue;
    out.push(site);
    const mark = { pos: site.pos, family: familyOf(world, site.kind) };
    taken.push(mark);
    planned.push(mark);
  }
  return out;
}

/**
 * The job that takes `bay` to its next level; null when it is not a finished fire bay or already at the top.
 * `planned` collects the new sites: pass one list for several bays to price them together (beltPlan.linePrice).
 */
export function sectionJob(world: World, bay: Fort, planned: Taken[] = []): SectionJob | null {
  const r = beltRules(world);
  if (!r || bay.kind !== 'trench' || !bay.start || !bay.end || bay.progress < 1 || bay.hp <= 0 || isCommTrench(bay)) return null;
  const level = levelOf(bay) + 1;
  const rule = levelRule(r, level);
  if (!rule) return null;
  const share = dist(bay.start, bay.end) / r.per_m;
  const works = sectionWorks(world, r, bay, level, planned);
  let costP = rule.cost_p * share;
  let costM = rule.cost_m * share;
  let seconds = rule.work_seconds * share;
  for (const s of works) {
    const d = structureDef(world, s.kind as StructureKind);
    const from = workById(world, s.replaceId);
    const old = from ? structureDef(world, from.kind as StructureKind) : null;
    costP += Math.max(0, d.cost_p - (old?.cost_p ?? 0));
    costM += Math.max(0, d.cost_m - (old?.cost_m ?? 0));
    seconds += Math.max(0, d.work_seconds - (old?.work_seconds ?? 0));
  }
  return { level, costP, costM, seconds, works };
}
