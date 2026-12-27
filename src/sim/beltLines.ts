import { beltRules, isBuiltIn, levelOf } from './beltTable';
import { structureDef, type StructureKind } from './structures';
import { isCommTrench } from './trenchSlots';
import type { Fort } from './types';
import { dist, type V2 } from './vec';
import { segDist } from './works';
import type { World } from './world';

/** 5.2: trench bays that share end points, as one line (in order from `a` to `b`). */
export interface BeltLine {
  /** Lowest bay id (stable while that bay stands). */
  readonly id: number;
  readonly owner: number;
  readonly bays: readonly Fort[];
  readonly a: V2;
  readonly b: V2;
  readonly mid: V2;
  readonly facing: number;
  readonly lengthM: number;
  /** The line is at the level of its lowest bay. */
  readonly level: number;
}

const key = (p: V2): string => `${p.x.toFixed(2)},${p.z.toFixed(2)}`;

function lineOf(bays: readonly Fort[]): BeltLine {
  const a = bays[0].start!;
  const b = bays[bays.length - 1].end!;
  return {
    id: Math.min(...bays.map((f) => f.id)), owner: bays[0].owner, bays, a, b, mid: { ...bays[bays.length >> 1].pos }, facing: bays[0].facing,
    lengthM: bays.reduce((s, f) => s + dist(f.start!, f.end!), 0), level: Math.min(...bays.map(levelOf)),
  };
}

/** The finished fire-trench lines of `owner` (communication trenches left out), by id. */
export function beltLines(world: World, owner: number): BeltLine[] {
  const bays = world.forts.filter((f) => f.owner === owner && f.kind === 'trench' && f.hp > 0 && f.progress >= 1 && !!f.start && !!f.end && !isCommTrench(f));
  const byStart = new Map<string, Fort>();
  for (const f of bays) if (!byStart.has(key(f.start!))) byStart.set(key(f.start!), f);
  const ends = new Set(bays.map((f) => key(f.end!)));
  const seen = new Set<number>();
  const out: BeltLine[] = [];
  for (const head of [...bays.filter((f) => !ends.has(key(f.start!))), ...bays]) {
    const chain: Fort[] = [];
    for (let c: Fort | undefined = head; c && !seen.has(c.id); c = byStart.get(key(c.end!))) {
      seen.add(c.id);
      chain.push(c);
    }
    if (chain.length > 0) out.push(lineOf(chain));
  }
  return out.sort((x, y) => x.id - y.id);
}

/** The line a bay belongs to, or null. */
export const lineWith = (world: World, bay: Fort): BeltLine | null => beltLines(world, bay.owner).find((l) => l.bays.some((f) => f.id === bay.id)) ?? null;

/** What an attacker faces on a stretch of trench. */
export interface BeltStrength {
  /** Mean level of the bays along the stretch by length (0: no trench), and the highest. */
  readonly level: number;
  readonly maxLevel: number;
  /** Built-in MGs and guns that stand with a living crew, and knocked-out or crewless ones. */
  readonly mgs: number;
  readonly guns: number;
  readonly silent: number;
  /** Mean hit-point share of the standing built-in works (1 when none). */
  readonly hpShare: number;
  /** P + M worth of the crewed works, by hit points: comparable with unit values. */
  readonly value: number;
}

/** Works within this of the stretch belong to it (m). */
const REACH_M = 40;

/** Strength of `owner`'s belt along a-b (5.2 query for the command layer: shell it first, or go round). */
export function beltStrength(world: World, owner: number, a: V2, b: V2, reachM = REACH_M): BeltStrength {
  let len = 0, lv = 0, maxLevel = 0, mgs = 0, guns = 0, silent = 0, hp = 0, standing = 0, value = 0;
  if (!beltRules(world)) return { level: 0, maxLevel, mgs, guns, silent, hpShare: 1, value };
  for (const f of world.forts) {
    if (f.owner !== owner || f.progress < 1 || segDist(f.pos, a, b) > reachM) continue;
    if (f.kind === 'trench' && f.hp > 0 && f.start && f.end && !isCommTrench(f)) {
      const l = dist(f.start, f.end);
      len += l;
      lv += l * levelOf(f);
      maxLevel = Math.max(maxLevel, levelOf(f));
    } else if (isBuiltIn(f)) {
      if (f.hp <= 0 || !world.unitAlive(f.occupant)) {
        silent++;
        continue;
      }
      const d = structureDef(world, f.kind as StructureKind);
      const share = f.hp / f.maxHp;
      if (d.integral?.crew_unit === 'mg') mgs++;
      else guns++;
      hp += share;
      standing++;
      value += (d.cost_p + d.cost_m) * share;
    }
  }
  return { level: len > 0 ? lv / len : 0, maxLevel, mgs, guns, silent, hpShare: standing > 0 ? hp / standing : 1, value };
}
