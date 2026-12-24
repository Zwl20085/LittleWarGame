import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { DEFENCE_AB } from '../src/sim/defenceTable';
import { envelopHolds, openEnvelop, planEnvelop, trappedIn } from '../src/sim/envelop';
import { ENVELOP } from '../src/sim/envelopTable';
import { frontMayAttack, thinkAxes } from '../src/sim/sectorAxis';
import { SECTOR_AB, SECTOR_COUNT, SECTORS } from '../src/sim/sectorTable';
import { attackForce, sectorsOf, thinkSectors, type Sector } from '../src/sim/sectors';
import { taskOver } from '../src/sim/tasks';
import type { Match } from '../src/sim/sim';
import type { Faction, Unit } from '../src/sim/types';
import { dist } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0 the grand envelopment (envelop.ts, envelopTable.ts): planned only from great superiority, two arms far apart
 * round the body between them to a junction behind it, contracted leg by leg; the phases to the sealed ring; the
 * ring's standing parties; the fronts wait until it is sealed.
 */
const data = loadGameData();
const W = 4400;
const D = 2400;
const ZS = [200, 600, 1000, 1400, 1800, 2200];
const places: LabPlace[] = [
  ...ZS.map((z, i): LabPlace => ({ id: `w${i}`, pos: { x: 1700, z }, kind: 'town', owner: 0 })),
  ...ZS.map((z, i): LabPlace => ({ id: `e${i}`, pos: { x: 2300, z }, kind: 'town', owner: 1 })),
  { id: 'rear', pos: { x: 3100, z: 1200 }, kind: 'town', owner: 1 },
];
const def = labMap({ id: 'lab_envelop', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [], rivers: [] });

function field(): { match: Match; world: World; f: Faction } {
  const match = emptyMatch(data, def, places, 1, 300, 1);
  return { match, world: match.world, f: match.world.factions[0] };
}
function row(world: World, owner: number, x: number, z0: number, z1: number, n: number, id = 'infantry'): Unit[] {
  const front = world.factions[owner].fronts[0].id;
  const out: Unit[] = [];
  for (let i = 0; i < n; i++) {
    const u = world.spawnUnit(owner, id, { x: x + (i % 3) * 14, z: z0 + ((z1 - z0) * i) / Math.max(1, n - 1) }, front);
    u.behavior = 'advance';
    out.push(u);
  }
  world.spatial.rebuild(world.aliveUnits);
  return out;
}
const look = (world: World, f: Faction): readonly Sector[] => {
  if (f.command.sectors) f.command.sectors.cutAt = 0;
  thinkSectors(world, f);
  return sectorsOf(f);
};
const again = (world: World, f: Faction, s: number = SECTORS.contactEveryS + 1): readonly Sector[] => {
  world.tick += s * world.tickHz;
  thinkSectors(world, f);
  return sectorsOf(f);
};
const show = (world: World, us: readonly Unit[]): void => { for (const e of us) world.visibleTo[0]?.add(e.id); world.spatial.rebuild(world.aliveUnits); };
const count = (k: string): number => SECTOR_COUNT[k] ?? 0;

/** West 96 along its towns, East 24 known along its own; populations as given. */
function war(own: number, enemy: number): { world: World; f: Faction; east: Unit[]; force: Unit[] } {
  const { world, f } = field();
  DEFENCE_AB.on = false; // (no operational reserve: the whole free force is the attack force)
  f.popPresent = own;
  world.factions[1].popPresent = enemy;
  f.autoCommand = true;
  f.directive = { ...f.directive, kind: 'offensive' };
  row(world, 0, 1560, 150, 2250, 84);
  row(world, 0, 1480, 400, 2000, 12, 'medium_tank');
  look(world, f);
  const east = row(world, 1, 2260, 300, 2100, 24);
  show(world, east);
  again(world, f);
  again(world, f);
  return { world, f, east, force: attackForce(world, f) };
}

afterEach(() => {
  ENVELOP.on = true; ENVELOP.atTotal = 1.8; DEFENCE_AB.on = true; SECTOR_AB.pincer = true;
  for (const k of Object.keys(SECTOR_COUNT)) delete SECTOR_COUNT[k];
});

describe('the grand envelopment is planned from great superiority only (envelop.planEnvelop)', () => {
  it('never at parity, nor below atTotal; off: never', () => {
    const { world, f, force } = war(100, 100);
    expect(planEnvelop(world, f, force)).toBeNull();
    expect(count('envelopRefused:ratio')).toBe(1);
    f.popPresent = 170;
    expect(planEnvelop(world, f, force)).toBeNull();
    f.popPresent = 300;
    ENVELOP.on = false;
    expect(planEnvelop(world, f, force)).toBeNull();
  });

  it('at 3 : 1: two entries far apart, the junction behind the body between them, each arm contracted over both legs', () => {
    const { world, f, east, force } = war(300, 100);
    const plan = planEnvelop(world, f, force);
    expect(plan).not.toBeNull();
    if (!plan) return;
    expect(dist(plan.tails[0], plan.tails[1])).toBeGreaterThanOrEqual(ENVELOP.minApartM);
    // behind the enemy's line (x 2260), between the entries
    expect(plan.junction.x).toBeGreaterThan(2260 + 200);
    expect(plan.junction.z).toBeGreaterThan(Math.min(plan.tails[0].z, plan.tails[1].z));
    expect(plan.junction.z).toBeLessThan(Math.max(plan.tails[0].z, plan.tails[1].z));
    for (const k of [0, 1] as const) {
      expect(plan.breaks[k].x).toBeGreaterThan(plan.tails[k].x + 150);
      expect(plan.arms[k].length).toBeGreaterThanOrEqual(Math.max(ENVELOP.armMin, Math.ceil(force.length * ENVELOP.armMinShare)));
      expect(plan.cons[k].ok).toBe(true);
      expect(plan.cons[k].routeM).toBeGreaterThan(dist(plan.tails[k], plan.breaks[k]) + dist(plan.breaks[k], plan.junction) - 5);
    }
    // nobody is in both arms; a good share of what is known stands inside
    const ids = new Set(plan.arms[0].map((u) => u.id));
    expect(plan.arms[1].some((u) => ids.has(u.id))).toBe(false);
    expect(plan.share).toBeGreaterThanOrEqual(ENVELOP.insideShare);
    const ring = [plan.tails[0], plan.breaks[0], plan.junction, plan.breaks[1], plan.tails[1]];
    expect(trappedIn(world, f, ring).length).toBeGreaterThanOrEqual(Math.floor(east.length * 0.3));
  });
});

describe('the operation (envelop.openEnvelop, stepEnvelop through sectorAxis.thinkAxes)', () => {
  it('opened by the HQ before any pincer; two arms of three points that wait for each other; the fronts wait until it is sealed; sealed, the ring has its posts and the arms turn inward', () => {
    const { world, f, force } = war(300, 100);
    f.command.sectors!.axisNextAt = 0;
    thinkAxes(world, f);
    expect(count('envelopOpened')).toBe(1);
    expect(count('pincerOpened')).toBe(0);
    const op = f.command.sectors!.ops.find((o) => o.kind === 'envelop')!;
    expect(op.phase).toBe('forming');
    const arms = op.arms.map((id) => f.command.tasks.list.find((t) => t.id === id)!);
    expect(arms.length).toBe(2);
    for (const t of arms) { expect(t.axis!.length).toBe(3); expect(t.hold).toBe(true); expect(t.manual).toBe(false); }
    expect(force.length).toBeGreaterThan(0);
    expect(envelopHolds(f)).toBe(true);
    expect(frontMayAttack(world, f, f.fronts[0])).toBe(false);
    // both arms under way: breakthrough; both past their breakthrough point: the run
    for (const t of arms) { t.state = 'active'; t.ready = true; }
    world.tick += 5 * world.tickHz;
    thinkAxes(world, f);
    expect(op.phase).toBe('breakthrough');
    for (const t of arms) t.leg = 2;
    world.tick += 5 * world.tickHz;
    thinkAxes(world, f);
    expect(op.phase).toBe('run');
    expect(arms.every((t) => t.tempo === 'fast')).toBe(true);
    // both bodies at the junction: sealed, what is inside is counted, the posts stand, the arms turn inward
    for (const t of arms) for (const id of t.force ?? []) { const u = world.unitAlive(id); if (u) u.pos = { x: op.junction.x + (id % 7) * 6 - 20, z: op.junction.z + (id % 5) * 6 - 12 }; }
    world.spatial.rebuild(world.aliveUnits);
    world.tick += 5 * world.tickHz;
    thinkAxes(world, f);
    expect(count('envelopSealed')).toBe(1);
    expect(op.trapped0).toBeGreaterThan(0);
    expect((op.posts ?? []).length).toBeGreaterThanOrEqual(2);
    const posts = (op.posts ?? []).map((id) => f.command.tasks.list.find((t) => t.id === id)!);
    expect(posts.every((t) => t.shoulderOf !== undefined && !taskOver(t))).toBe(true);
    expect(envelopHolds(f)).toBe(false);
    // the pocket empties: the operation is over, posts and arms stand down
    for (const e of world.unitsOf(1)) e.hp = 0;
    world.spatial.rebuild(world.aliveUnits);
    world.tick += 5 * world.tickHz;
    thinkAxes(world, f);
    world.tick += 5 * world.tickHz;
    thinkAxes(world, f);
    expect(op.state).toBe('done');
    expect(count('envelopDone')).toBe(1);
    expect(f.command.tasks.list.filter((t) => t.kind === 'axis' && !taskOver(t) && (op.arms.includes(t.id) || (op.posts ?? []).includes(t.id))).length).toBe(0);
  });

  it('one arm lost before the junction: the other goes on as a single axis', () => {
    const { world, f, force } = war(300, 100);
    const plan = planEnvelop(world, f, force)!;
    const op = openEnvelop(world, f, plan)!;
    const arms = op.arms.map((id) => f.command.tasks.list.find((t) => t.id === id)!);
    for (const t of arms) { t.state = 'active'; t.ready = true; }
    thinkAxes(world, f);
    arms[0].state = 'failed';
    world.tick += 5 * world.tickHz;
    thinkAxes(world, f);
    expect(op.kind).toBe('single');
    expect(count('envelopToSingle')).toBe(1);
    expect(arms[1].stay).toBe(false);
  });
});
