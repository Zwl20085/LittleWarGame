import { afterEach, describe, expect, it } from 'vitest';
import type { InstancedMesh } from 'three';
import { FieldWorks } from '../src/render/fieldWorks';
import { structureKind } from '../src/render/structureKinds';
import { registerWorksModels } from '../src/render/worksModels';
import { applyWorks } from '../src/sim/worksCommands';
import { loadGameData } from '../src/data';
import { homeWorksM } from '../src/sim/capitalSize';
import { beltLines, beltStrength } from '../src/sim/beltLines';
import { beltSpentM, linePrice, planBelts } from '../src/sim/beltPlan';
import { sectionJob } from '../src/sim/beltSites';
import { BELT_AB, beltRules, isBuiltIn, levelOf } from '../src/sim/beltTable';
import { beltSecond, beltShellBonus, wireSpeedMul } from '../src/sim/beltWorks';
import { canEngage } from '../src/sim/combat';
import { resolveBlast, resolveDirectHit } from '../src/sim/damage';
import { newBay } from '../src/sim/fieldworks';
import { applySnapshot, makeSnapshot, newCursor } from '../src/sim/snapshot';
import { createMatch, step, type Match } from '../src/sim/sim';
import { damageStructure, garrisonBlind, structureDef, structureSiteOk, weaponOf } from '../src/sim/structures';
import { Ground } from '../src/sim/terrain';
import { refreshTrenchSlot, TRENCH_BAY_AB, trenchProtection } from '../src/sim/trenchSlots';
import type { Fort, Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';
import { needsWork, startUpgrade, tierStep, upgradeOf } from '../src/sim/worksTiers';

/** 5.2 trench levels with built-in weapons (src/sim/belt*.ts). */
const data = loadGameData();
const supplied = (): boolean => true;
const cut = (): boolean => false;

interface Scene { readonly m: Match; readonly w: World; readonly bays: Fort[]; readonly facing: number; readonly mid: V2 }

// (map 3: 6.0 the capitals' four ring roads left map 7 without such a stretch in reach of the capital's works)
const newMatch = (): Match => createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 3, difficulty: 'normal', playerSlot: 0, armyScale: 1 });
/** One map for all tests (making it is what costs time); `scene` empties it each time. */
let shared: Match | null = null;
let ground: { mid: V2; facing: number } | null = null;

/** Eight 16 m bays of faction 0 on open ground near its capital, facing outward; every unit and work cleared away. */
function scene(level = 1): Scene {
  const m = (shared ??= newMatch());
  const w = m.world;
  for (const u of w.units.values()) u.hp = 0;
  w.removeDead();
  w.forts.length = 0;
  w.tick += w.tickHz;
  w.factions[0].p = w.factions[0].m = 1e5;
  const { mid, facing } = (ground ??= openGround(w));
  const ux = -Math.sin(facing);
  const uz = Math.cos(facing);
  const at = (d: number): V2 => ({ x: mid.x + ux * d, z: mid.z + uz * d });
  const bays: Fort[] = [];
  for (let i = -4; i < 4; i++) bays.push(newBay(w, 0, at(i * 16), at((i + 1) * 16), facing, 1));
  w.forts.push(...bays);
  for (let l = 1; l < level; l++) for (const b of bays) raise(w, b);
  tick(w);
  return { m, w, bays, facing, mid };
}

function openGround(w: World): { mid: V2; facing: number } {
  const hq = w.hqPos(0);
  // (to 900 m: 6.0 the capital's suburbs reach 440 m)
  for (let r = 180; r < 900; r += 20) for (let a = 0; a < Math.PI * 2; a += 0.2) {
    const mid = { x: hq.x + Math.cos(a) * r, z: hq.z + Math.sin(a) * r };
    let ok = true;
    for (let s = -40; s <= 120 && ok; s += 10) for (let l = -70; l <= 70 && ok; l += 10) {
      const p = { x: mid.x + Math.cos(a) * s - Math.sin(a) * l, z: mid.z + Math.sin(a) * s + Math.cos(a) * l };
      const g = w.terrain.inBounds(p.x, p.z) ? w.terrain.groundAt(p.x, p.z) : Ground.Water;
      ok = g !== Ground.Water && g !== Ground.Ford && g !== Ground.Road && g !== Ground.Forest && w.terrain.buildingH(p.x, p.z) === 0;
    }
    if (ok && structureSiteOk(w, mid)) return { mid, facing: a };
  }
  throw new Error('no open ground');
}

function tick(w: World, seconds = 1, conn = supplied): void {
  for (let i = 0; i < seconds; i++) {
    w.spatial.rebuild(w.aliveUnits);
    beltSecond(w, conn);
    w.removeDead();
    w.tick += w.tickHz;
  }
  w.spatial.rebuild(w.aliveUnits);
}

/** An engineer works the site until it needs no more; returns the steps (0.4 s each). */
function build(w: World, site: Fort): number {
  const u = w.spawnUnit(site.owner, 'engineer', { ...site.pos });
  let n = 0;
  while (needsWork(site) && n < 5000) {
    u.pos = { x: site.pos.x - Math.cos(site.facing) * 7.5, z: site.pos.z - Math.sin(site.facing) * 7.5 };
    tierStep(w, u, site);
    n++;
  }
  u.hp = 0;
  w.removeDead();
  return n;
}

function raise(w: World, bay: Fort): void {
  expect(startUpgrade(w, w.factions[0], bay)).toBeNull();
  build(w, bay);
}

const works = (w: World, kind?: string): Fort[] => w.forts.filter((f) => isBuiltIn(f) && (!kind || f.kind === kind));
const crewOf = (w: World, f: Fort): Unit => w.unitAlive(f.occupant)!;
/** A unit of `owner` `ahead` m in front of the work (negative: behind) and `side` m along the line. */
function put(s: Scene, owner: number, id: string, at: V2, ahead: number, side = 0): Unit {
  const c = Math.cos(s.facing);
  const n = Math.sin(s.facing);
  const u = s.w.spawnUnit(owner, id, { x: at.x + c * ahead - n * side, z: at.z + n * ahead + c * side });
  s.w.spatial.rebuild(s.w.aliveUnits);
  return u;
}

afterEach(() => {
  BELT_AB.on = true;
  TRENCH_BAY_AB.on = true;
});

describe('trench level upgrade', () => {
  it('a section costs its share of the level plus the works it carries, takes that work, and ends a level up', () => {
    const { w, bays } = scene();
    const r = beltRules(w)!;
    const f = w.factions[0];
    const job = sectionJob(w, bays[0])!;
    const nest = structureDef(w, 'mg_nest');
    expect(job.level).toBe(2);
    expect(job.works.map((x) => x.kind)).toEqual(['mg_nest']);
    expect(job.costM).toBeCloseTo((r.levels[1].cost_m * 16) / r.per_m + nest.cost_m);
    expect(job.costP).toBeCloseTo((r.levels[1].cost_p * 16) / r.per_m + nest.cost_p);
    expect(job.seconds).toBeCloseTo((r.levels[1].work_seconds * 16) / r.per_m + nest.work_seconds);
    const m0 = f.m;
    const hp0 = bays[0].maxHp;
    expect(startUpgrade(w, f, bays[0])).toBeNull();
    expect(m0 - f.m).toBeCloseTo(job.costM);
    expect(works(w)).toHaveLength(0);
    expect(build(w, bays[0]) * 0.4).toBeCloseTo(job.seconds, -0.5);
    expect(levelOf(bays[0])).toBe(2);
    expect(bays[0].maxHp).toBeCloseTo(hp0 * r.levels[1].hp_mul);
    expect(works(w, 'mg_nest')).toHaveLength(1);
    expect(works(w)[0].bayId).toBe(bays[0].id);
  });

  it('works keep their interval, level 3 adds casemates, level 4 rebuilds both in place, and there it ends', () => {
    const { w, bays } = scene(3);
    expect(bays.every((b) => levelOf(b) === 3)).toBe(true);
    const nests = works(w, 'mg_nest');
    expect(nests.length).toBe(2);
    expect(works(w, 'gun_casemate').length).toBeGreaterThanOrEqual(1);
    const ids = works(w).map((f) => f.id);
    for (const b of bays) raise(w, b);
    expect(works(w, 'mg_nest')).toHaveLength(0);
    expect(works(w, 'gun_casemate')).toHaveLength(0);
    expect(ids.every((id) => ['mg_cupola', 'gun_fort'].includes(w.fortById(id)!.kind))).toBe(true);
    expect(upgradeOf(w, bays[0])).toBeNull();
    expect(startUpgrade(w, w.factions[0], bays[0])).toBe('NO_UPGRADE');
  });

  it('two neighbouring sections open at once do not both plan the same nest', () => {
    const { w, bays } = scene();
    startUpgrade(w, w.factions[0], bays[3]);
    startUpgrade(w, w.factions[0], bays[4]);
    expect((bays[3].upgrade?.works?.length ?? 0) + (bays[4].upgrade?.works?.length ?? 0)).toBe(1);
  });

  it('switch off: one fortified tier, no built-in works', () => {
    BELT_AB.on = false;
    const { w, bays } = scene(2);
    expect(bays[0].tier).toBe(1);
    expect(works(w)).toHaveLength(0);
    expect(startUpgrade(w, w.factions[0], bays[0])).toBe('NO_UPGRADE');
  });
});

describe('built-in weapons', () => {
  it('has an integral crew off the roster, fires to the front and is blind to the rear', () => {
    const s = scene(3);
    for (const work of works(s.w)) {
      const crew = crewOf(s.w, work);
      expect(crew.fixed).toBe(true);
      const def = structureDef(s.w, work.kind as 'mg_nest');
      const foe = def.integral!.crew_unit === 'mg' ? 'infantry' : 'light_tank';
      const front = put(s, 1, foe, work.pos, 60);
      const rear = put(s, 1, foe, work.pos, -40);
      s.w.visibleTo[0].add(front.id).add(rear.id);
      expect(garrisonBlind(crew, front.pos)).toBe(false);
      expect(garrisonBlind(crew, rear.pos)).toBe(true);
      expect(canEngage(s.w, crew, weaponOf(crew)!, rear)).toBe('NO_LOS');
      front.hp = rear.hp = 0;
      s.w.removeDead();
    }
  });

  it('fires slowly alone, at the full rate beside a manning squad, and slower still when cut off', () => {
    const s = scene(2);
    const r = beltRules(s.w)!;
    const work = works(s.w)[0];
    const base = s.w.data.weapons.get('nest_mg')!;
    const crew = crewOf(s.w, work);
    expect(weaponOf(crew)!.interval).toBeCloseTo(base.interval * r.crew.unmanned.interval_mul);
    expect(weaponOf(crew)!.id).toBe('pillbox_mg');
    tick(s.w, 1, cut);
    expect(weaponOf(crew)!.interval).toBeCloseTo(base.interval * r.crew.unmanned.interval_mul * r.crew.unsupplied_interval_mul);
    put(s, 0, 'infantry', work.pos, -4, 6);
    tick(s.w);
    expect(weaponOf(crew)!.interval).toBeCloseTo(base.interval * r.crew.manned.interval_mul);
    expect(weaponOf(crew)!.accuracy).toBeGreaterThan(base.accuracy * r.crew.unmanned.accuracy_mul);
  });
});

describe('knocking out, taking and mending', () => {
  it('guns and shells wear a casemate down; its crew dies with it and the ruin stays with the bay', () => {
    const s = scene(3);
    const work = works(s.w, 'gun_casemate')[0];
    const crew = crewOf(s.w, work);
    const hp = work.hp;
    resolveBlast(s.w, { ...work.pos, y: s.w.terrain.heightAt(work.pos.x, work.pos.z) }, 18, 180, 50, 1, 'howitzer_shell', 'shell', null);
    expect(work.hp).toBeLessThan(hp);
    const mid = work.hp;
    resolveDirectHit(s.w, crew, { x: work.pos.x + 50, z: work.pos.z }, 1, { id: 'medium_cannon', damage: 130, penetration: 100, suppression: 12 }, 1);
    expect(work.hp).toBeLessThan(mid);
    damageStructure(s.w, work, 1e6, 1);
    expect(work.hp).toBe(0);
    expect(crew.hp).toBe(0);
    // sim.ts drops destroyed works every 10 s: not this one.
    s.w.tick = Math.ceil(s.w.tick / (10 * s.w.tickHz)) * 10 * s.w.tickHz - 1;
    for (let i = 0; i < 2; i++) step(s.m);
    expect(s.w.forts.some((f) => f.id === work.id)).toBe(true);
  });

  it('foot blows a nest up faster from its blind side than from the front', () => {
    const loss = (ahead: number): number => {
      const s = scene(2);
      const work = works(s.w)[0];
      put(s, 1, 'infantry', work.pos, ahead);
      tick(s.w);
      return work.maxHp - work.hp;
    };
    expect(loss(-8)).toBeGreaterThan(loss(8) * 2);
    expect(loss(8)).toBeGreaterThan(0);
  });

  it('ground held only by enemy foot takes the work; a defending squad prevents it', () => {
    const run = (guard: boolean): Fort => {
      const s = scene(3);
      const work = works(s.w, 'gun_casemate')[0];
      put(s, 1, 'infantry', work.pos, -20);
      if (guard) put(s, 0, 'infantry', work.pos, -2, 8);
      tick(s.w, beltRules(s.w)!.capture.seconds + 1);
      return work;
    };
    expect(run(false).hp).toBe(0);
    expect(run(true).hp).toBeGreaterThan(0);
  });

  it('engineers rebuild a ruin (paid in part) and mend a damaged work; the crew returns after a while', () => {
    const s = scene(2);
    const r = beltRules(s.w)!;
    const f = s.w.factions[0];
    const work = works(s.w)[0];
    damageStructure(s.w, work, 1e6, 1);
    tick(s.w);
    const m0 = f.m;
    planBelts(s.w, f);
    expect(m0 - f.m).toBeCloseTo(structureDef(s.w, 'mg_nest').cost_m * r.repair.rebuild_cost_share);
    expect(work.progress).toBe(0);
    work.progress = 1;
    tick(s.w);
    expect(s.w.unitAlive(work.occupant)).toBeFalsy();
    tick(s.w, r.crew.respawn_seconds + 1);
    expect(crewOf(s.w, work).hp).toBeGreaterThan(0);
    work.hp *= 0.5;
    expect(needsWork(work)).toBe(true);
    build(s.w, work);
    expect(work.hp).toBeGreaterThan(work.maxHp * 0.99);
  });

  it('the works go when their bay is destroyed', () => {
    const s = scene(2);
    const work = works(s.w)[0];
    const crew = crewOf(s.w, work);
    s.w.fortById(work.bayId!)!.hp = 0;
    tick(s.w);
    expect(s.w.fortById(work.id)).toBeUndefined();
    expect(crew.hp).toBe(0);
  });
});

describe('protection, wire and the strength query', () => {
  it('the squad that mans a bay has the trench protection (5.1 lost it to its fortId), more with each level', () => {
    const s = scene();
    const u = put(s, 0, 'infantry', s.bays[2].pos, 0);
    u.fortId = s.bays[2].id;
    const seen: number[] = [];
    for (let l = 1; l <= 4; l++) {
      s.bays[2].tier = l - 1;
      refreshTrenchSlot(s.w, u);
      seen.push(trenchProtection(u)!.smallArms);
    }
    expect(seen).toEqual([...seen].sort((a, b) => b - a));
    expect(new Set(seen).size).toBe(4);
    TRENCH_BAY_AB.on = false;
    refreshTrenchSlot(s.w, u);
    expect(trenchProtection(u)).toBeNull();
  });

  it('level 4 wire slows the enemy in the strip, not its own side', () => {
    const s = scene(4);
    const w4 = beltRules(s.w)!.levels[3].wire!;
    const tank = put(s, 1, 'medium_tank', s.bays[3].pos, w4.front_m);
    const own = put(s, 0, 'medium_tank', s.bays[3].pos, w4.front_m);
    tick(s.w);
    expect(wireSpeedMul(s.w, tank)).toBe(w4.vehicle_mul);
    expect(wireSpeedMul(s.w, own)).toBe(1);
  });

  it('beltStrength rises with the level and falls when works are silenced; shells prefer a level 3 belt', () => {
    const values = [1, 2, 3, 4].map((l) => {
      const s = scene(l);
      return beltStrength(s.w, 0, s.bays[0].start!, s.bays[7].end!);
    });
    expect(values.map((v) => Math.round(v.level * 100) / 100)).toEqual([1, 2, 3, 4]);
    expect(values[0].value).toBe(0);
    for (let i = 1; i < 4; i++) expect(values[i].value).toBeGreaterThan(values[i - 1].value);
    const s = scene(3);
    const work = works(s.w)[0];
    expect(beltShellBonus(s.w, crewOf(s.w, work))).toBeGreaterThan(0);
    damageStructure(s.w, work, 1e6, 1);
    expect(beltStrength(s.w, 0, s.bays[0].start!, s.bays[7].end!).silent).toBe(1);
  });
});

describe('the HQ and the player', () => {
  it('raises the capital line within its share of the spending, and nothing without a budget', () => {
    const s = scene();
    const f = s.w.factions[0];
    const hq = s.w.hqPos(0);
    const r = beltRules(s.w)!;
    for (const b of s.bays) b.doneAt = s.w.time - 3000;
    s.w.tick += 200 * s.w.tickHz; // past ai.start_s
    f.autoEngineering = true;
    f.spentTotalM = 0;
    planBelts(s.w, f);
    expect(s.bays.some((b) => b.upgrade)).toBe(false);
    f.spentTotalM = 1000;
    for (let i = 0; i < 40; i++) {
      planBelts(s.w, f);
      for (const b of s.bays) if (b.upgrade) build(s.w, b);
    }
    // (beltPlan.ts: the capital's own line lies within its works radius + 100 m)
    expect(Math.hypot(s.mid.x - hq.x, s.mid.z - hq.z)).toBeLessThan(homeWorksM(s.w, 0) + 100);
    expect(beltSpentM(f)).toBeGreaterThan(0);
    expect(beltSpentM(f)).toBeLessThanOrEqual(r.ai.budget_share * f.spentTotalM);
  });

  it('the player orders a whole line up one level; two sections open at a time', () => {
    const s = scene();
    const f = s.w.factions[0];
    expect(beltLines(s.w, 0)).toHaveLength(1);
    expect(applyWorks(s.m, f, { type: 'upgradeLine', fortId: s.bays[2].id }).ok).toBe(true);
    expect(applyWorks(s.m, s.w.factions[1], { type: 'upgradeLine', fortId: s.bays[2].id }).ok).toBe(false);
    const price = linePrice(s.w, beltLines(s.w, 0)[0]);
    const m0 = f.m;
    planBelts(s.w, f);
    expect(s.bays.filter((b) => b.upgrade)).toHaveLength(beltRules(s.w)!.ai.max_open_sections);
    for (let i = 0; i < 8; i++) {
      for (const b of s.bays) if (b.upgrade) build(s.w, b);
      planBelts(s.w, f);
    }
    expect(s.bays.map(levelOf)).toEqual(Array(8).fill(2));
    // Quoted from end to end, built from the middle outward: the nests may fall one more or less.
    expect(Math.abs(m0 - f.m - price.m)).toBeLessThanOrEqual(structureDef(s.w, 'mg_nest').cost_m + 1);
  });
});

describe('drawing', () => {
  it('every built-in work has a model, and each level adds to what the bays show', () => {
    registerWorksModels();
    for (const k of ['mg_nest', 'gun_casemate', 'mg_cupola', 'gun_fort']) expect(structureKind(k)?.body).toBeDefined();
    const s = scene();
    const count = (tier: number): number => {
      const fw = new FieldWorks(s.w.terrain, () => '#808080');
      fw.sync(s.bays.map((b) => ({ ...b, tier })), 0);
      return fw.group.children.reduce((n, c) => n + ((c as InstancedMesh).isInstancedMesh ? (c as InstancedMesh).count : 0), 0);
    };
    const n = [0, 1, 2, 3].map(count);
    expect(n).toEqual([...n].sort((a, b) => a - b));
    expect(new Set(n).size).toBe(4);
  });
});

describe('snapshot', () => {
  it('levels, works and open sections reach the mirror world', () => {
    const s = scene(3);
    startUpgrade(s.w, s.w.factions[0], s.bays[0]);
    const snap = structuredClone(makeSnapshot(s.m, newCursor(), 0));
    const mirror = newMatch();
    applySnapshot(mirror, snap, 0);
    expect(mirror.world.forts).toEqual(s.w.forts);
    expect(mirror.world.forts.filter(isBuiltIn).length).toBe(works(s.w).length);
    const work = works(s.w)[0];
    expect(mirror.world.unitAlive(work.occupant)?.fixed).toBe(true);
  });
});
