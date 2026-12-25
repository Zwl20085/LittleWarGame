import { beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { worksAt } from '../src/sim/engineerJobs';
import { groupMates, reportContact } from '../src/sim/fireGroups';
import { type Area, type UnitPurpose, type UnitRole } from '../src/sim/groups/contracts';
import { inArea } from '../src/sim/groups/groupExec';
import { dealEngineers } from '../src/sim/groups/groupWorks';
import { isRoadside } from '../src/sim/roadside';
import { GROUP } from '../src/sim/squadTable';
import { housedIn, noteShellBurst, SHELTER, takeShelter } from '../src/sim/shelter';
import { assignJob, jobOf, underFire } from '../src/sim/structures';
import { Ground } from '../src/sim/terrain';
import { trenchProtection } from '../src/sim/trenchSlots';
import type { Fort, Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import { at, clear, openField, run, squad, work, type Field } from './fixtures/firefight';

/** 6.0 command structure: building, manning, digging in (groups/proposeWork.ts), on hand-made tasks. East (+x) is toward side 1. */
const f: Field = openField(loadGameData());
const w = f.world;
beforeEach(() => { clear(f); });

let rev = 1;
const give = (u: Unit, purpose: UnitPurpose, area: Area, role: UnitRole = 'line', groupId = 1): void => { u.order6 = { groupId, role, purpose, area, facing: 0, revision: rev++ }; };
const disc = (p: V2, r: number): Area => ({ a: p, b: p, depthM: r });
const building = (kind: 'bunker' | 'pillbox', p: V2, progress: number, owner = 0): Fort => {
  const d = w.data.rules.construction.defensive.structures.find((s) => s.id === kind)!;
  const fort = { id: w.newId(), owner, kind, pos: { ...p }, facing: 0, hp: d.max_hp, maxHp: d.max_hp, progress, occupant: null, occupants: [], capacity: d.capacity } as Fort;
  w.forts.push(fort);
  return fort;
};
const bays = (): Fort[] => w.forts.filter((x) => x.kind === 'trench');

describe('building', () => {
  it('an engineer carries out the job it was given, however long it takes, and is then free', () => {
    const u = squad(f, 0, 'engineer', at(f, -40));
    give(u, 'build', disc(at(f, 0), 80), 'work');
    const site = building('bunker', at(f, 0), 0);
    assignJob(u, site);
    run(f, 40);
    expect(site.progress).toBeGreaterThan(0);
    expect(jobOf(u)).toBe(site.id);
    run(f, 200, () => site.progress >= 1);
    expect(site.progress).toBe(1);
    run(f, 2);
    expect(jobOf(u)).toBeNull();
  });
  it('a job dropped under fire is not dealt again while the fire lasts: no walking to and fro', () => {
    const u = squad(f, 0, 'engineer', at(f, -40));
    u.moraleState = 'pinned';
    const site = building('bunker', at(f, 0), 0);
    expect(underFire(w, u, site)).toBe(true);
    give(u, 'standBy', disc(at(f, -40), 40), 'reserve');
    dealEngineers(w, w.factions[0]);
    expect(jobOf(u)).toBeNull();
    u.moraleState = 'normal';
    dealEngineers(w, w.factions[0]);
    expect(jobOf(u)).toBe(site.id);
  });
  it('the job belongs to the ground: a new order of the group, the march and an assault elsewhere do not end it; the enemy on the spot does', () => {
    const u = squad(f, 0, 'engineer', at(f, -200));
    const site = building('bunker', at(f, 0), 0);
    give(u, 'build', disc(at(f, 0), 80), 'work');
    assignJob(u, site);
    for (const p of ['move', 'take', 'withdraw'] as const) {
      give(u, p, disc(at(f, -400), 40));
      run(f, 3);
      expect(jobOf(u)).toBe(site.id);
    }
    expect(dist(u.pos, site.pos)).toBeLessThan(195);
    const foe = squad(f, 1, 'infantry', at(f, 60));
    run(f, 3);
    expect(foe.hp).toBeGreaterThan(0);
    expect(jobOf(u)).toBeNull();
  });
  it('which new site its order lets it take: inside its area; standing by, anywhere; in an assault or on the march, none', () => {
    const u = squad(f, 0, 'engineer', at(f, -40));
    const site = building('bunker', at(f, 60), 0);
    give(u, 'build', disc(at(f, -40), 40), 'work');
    expect(worksAt(u, site.pos)).toBe(false);
    give(u, 'standBy', disc(at(f, -40), 40), 'reserve');
    expect(worksAt(u, site.pos)).toBe(true);
    for (const p of ['take', 'move', 'withdraw'] as const) { give(u, p, disc(at(f, 60), 40)); expect(worksAt(u, site.pos)).toBe(false); }
  });
});

describe('manning', () => {
  it('a pillbox in the area takes one squad, the other stays outside; a new task elsewhere frees it', () => {
    const box = building('pillbox', at(f, 0), 1);
    const us = [squad(f, 0, 'infantry', at(f, -50, -10)), squad(f, 0, 'infantry', at(f, -50, 10))];
    for (const u of us) give(u, 'hold', disc(at(f, 0), 60));
    run(f, 90);
    expect(box.occupants!.length).toBe(1);
    const inn = us.find((u) => u.fortId === box.id)!;
    expect(inn.act6?.p.kind).toBe('idle');
    expect(us.filter((u) => u.fortId !== null)).toEqual([inn]);
    give(inn, 'hold', disc(at(f, -90), 25));
    run(f, 90);
    expect(inn.fortId).toBeNull();
    expect(inArea(inn.pos, inn.order6!.area)).toBe(true);
  });
  it('a gun crew that denies ground mans a bunker; a squad that stands by, and one whose area lies elsewhere, do not', () => {
    const b = building('bunker', at(f, 0), 1);
    const gun = squad(f, 0, 'at_gun', at(f, -20, 0));
    give(gun, 'denyArmour', disc(at(f, 0), 60), 'support');
    const by = squad(f, 0, 'infantry', at(f, -20, 15));
    give(by, 'standBy', disc(at(f, -30, 15), 25), 'reserve');
    const other = squad(f, 0, 'infantry', at(f, -20, -15));
    give(other, 'hold', disc(at(f, -40, -15), 25));
    run(f, 90);
    expect(b.occupants).toEqual([gun.id]);
  });
});

describe('digging in', () => {
  it('a squad that holds digs one bay where it stands, stands in it, and digs no more', () => {
    const u = squad(f, 0, 'infantry', at(f, -20));
    give(u, 'hold', disc(at(f, 0), 40));
    run(f, 120, () => trenchProtection(u) !== null && bays().every((x) => x.progress === 1));
    expect(trenchProtection(u)).not.toBeNull();
    const n = bays().length;
    expect(n).toBeGreaterThan(0);
    run(f, 10);
    const p = { ...u.pos };
    run(f, 60);
    expect(bays().length).toBe(n);
    expect(dist(u.pos, p)).toBeLessThan(1);
    expect(u.act6?.p.kind).toBe('idle');
  });
  it('not standing by, not on an objective it takes, not with the enemy close', () => {
    for (const [p, r] of [['standBy', 'reserve'], ['take', 'assault']] as const) give(squad(f, 0, 'infantry', at(f, -20, p === 'take' ? 20 : -20)), p, disc(at(f, 0, p === 'take' ? 20 : -20), 40), r);
    run(f, 60);
    expect(bays().length).toBe(0);
    clear(f);
    const foe = squad(f, 1, 'light_tank', at(f, 90));
    foe.hp = 1e6;
    const u = squad(f, 0, 'infantry', at(f, 0));
    give(u, 'hold', disc(at(f, 0), 30));
    run(f, 20);
    expect(bays().length).toBe(0);
  });
  it('takes a finished bay beside it instead of digging', () => {
    work(f, 0, 'trench', at(f, 5, 5), 0);
    const u = squad(f, 0, 'infantry', at(f, -20));
    give(u, 'hold', disc(at(f, 0), 25));
    run(f, 90);
    expect(bays().length).toBe(1);
    expect(trenchProtection(u)).not.toBeNull();
  });
});

describe('houses', () => {
  const t = w.terrain;
  const lone = t.buildings.find((b) => isRoadside(w.map, b) && t.inBounds(b.x + 100, b.z) && t.inBounds(b.x - 100, b.z) && t.groundAt(b.x, b.z) !== Ground.Town)!;
  it('a squad that holds takes a house beside its place, keeps it without shelling, and leaves it on a new task', () => {
    const u = squad(f, 0, 'infantry', t.freeNear({ x: lone.x - 15, z: lone.z }, 20));
    give(u, 'hold', disc({ x: lone.x, z: lone.z }, 25));
    run(f, 90, () => housedIn(w, u) >= 0);
    const k = housedIn(w, u);
    expect(k).toBeGreaterThanOrEqual(0);
    expect(bays().length).toBe(0);
    run(f, SHELTER.holdS * 3);
    expect(housedIn(w, u)).toBe(k);
    give(u, 'move', disc(t.freeNear({ x: lone.x - 80, z: lone.z }, 40), 20));
    run(f, 40);
    expect(housedIn(w, u)).toBe(-1);
  });
  it('an assault goes into a house only under heavy shelling (its UnitTask says so, not a front)', () => {
    const u = squad(f, 0, 'infantry', t.freeNear({ x: lone.x - 25, z: lone.z }, 20));
    w.spatial.rebuild(w.aliveUnits);
    noteShellBurst(w, u.pos);
    give(u, 'take', disc({ x: lone.x, z: lone.z }, 60), 'assault');
    expect(takeShelter(w, u)).toBe(false);
    give(u, 'hold', disc({ x: lone.x, z: lone.z }, 60));
    expect(takeShelter(w, u)).toBe(true);
  });
});

describe('fire groups', () => {
  it('are formed within a battle group, not across groups', () => {
    const foe = squad(f, 1, 'infantry', at(f, 60));
    const us = [0, 1, 2].map((i) => squad(f, 0, 'infantry', at(f, -10, i * 10)));
    us.forEach((u, i) => { give(u, 'hold', disc(at(f, 0), 60), 'line', i < 2 ? 7 : 8); });
    w.spatial.rebuild(w.aliveUnits);
    for (let n = 0; n < 3; n++) { for (const u of us) reportContact(w, u, foe, false); w.tick += Math.ceil(GROUP.updateS * w.tickHz); }
    expect([...groupMates(w, us[0])].sort()).toEqual([us[0].id, us[1].id].sort());
    expect(groupMates(w, us[2])).toEqual([us[2].id]);
  });
});
