import { beforeAll, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { CommandBus, type Command, type CommandOutcome } from '../src/sim/commands';
import { cutLine, pathS, pointAlong } from '../src/sim/rail';
import { bookRail, cancelRail, orderRailFire, railCan, railDangerM, railGunSecond, railGunTick, railGunsOf, railGunsWanted, railYard } from '../src/sim/railGuns';
import { RAIL_GUN, RAIL_GUN_IDS, RAIL_GUNS } from '../src/sim/railGunTable';
import { createMatch, step, type Match } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

const data = loadGameData();
const make = (): Match => createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true });
/** All lines are the first side's, whoever holds the towns: the guns alone are looked at. */
function own(w: World): void { for (const l of w.transport!.lines) l.owner = 0; }
/** Runs the guns alone for `s` seconds. */
function run(w: World, s: number, each?: () => void): void {
  for (let i = 0; i < s * w.tickHz; i++) {
    w.tick++;

    for (const u of railGunsOf(w, 0)) railGunTick(w, u);
    each?.();
    if (i % w.tickHz === 0) { own(w); railGunSecond(w); }
  }
}
const offTrack = (w: World, u: Unit): number => { const l = w.transport!.lines[u.railGun!.line]; return dist(u.pos, pointAlong(l.pts, l.cum, pathS(l.pts, l.cum, u.pos))); };

describe('railway guns', () => {
  let m: Match;
  let w: World;
  const tell = (cmd: Command): CommandOutcome => { const bus = new CommandBus(); let out: CommandOutcome | null = null; bus.onResult = (_e, o) => { out = o; }; bus.issue(m, 0, cmd); bus.flush(m); return out!; };
  let yard: V2;
  const gun = (id = 'rail_gun_light'): Unit => { const u = w.spawnUnit(0, id, yard); run(w, 1.1); return u; };
  beforeAll(() => { m = make(); w = m.world; own(w); yard = railYard(w, w.factions[0])!; w.factions[0].m = 1e6; });
  const clear = (): void => { for (const u of railGunsOf(w, 0)) u.hp = 0; w.factions[0].railBooks = undefined; };
  /** A target of the enemy's far enough from everybody of ours, that a gun can get to. */
  const target = (u: Unit): V2 => {
    const r = u.primary!;
    for (let k = 0; k < 72; k++) for (const d of [0.5, 0.7]) {
      const p = { x: yard.x + Math.cos(k / 11.5) * r.range * d, z: yard.z + Math.sin(k / 11.5) * r.range * d };
      if (w.terrain.inBounds(p.x, p.z) && !w.unitsOf(0).some((x) => dist(x.pos, p) < railDangerM(u, r.range) * 1.6) && railCan(w, w.factions[0], p).length > 0) return p;
    }
    throw new Error('no target');
  };

  it('three sizes, each reaches farther and hits harder than the one before, and fewer of it may stand', () => {
    const rows = RAIL_GUN_IDS.map((id) => ({ u: data.units.get(id)!, r: RAIL_GUNS[id]! }));
    const w0 = rows.map((x) => data.weapons.get(x.u.primaryWeapon!)!);
    for (let i = 1; i < 3; i++) {
      expect(w0[i].range).toBeGreaterThan(w0[i - 1].range);
      expect(w0[i].damage).toBeGreaterThan(w0[i - 1].damage);
      expect(rows[i].r.most).toBeLessThan(rows[i - 1].r.most);
      expect(rows[i].u.speed).toBeLessThan(rows[i - 1].u.speed);
    }
    expect(w0.map((x) => Math.round(1 / x.ammoCost))).toEqual([16, 10, 4]);
  });

  it('runs along the rails to its place, swings out beside them and faces the target; a booked place is shelled from its hour on and not before', () => {
    clear();
    const u = gun();
    const f = w.factions[0];
    const at = target(u);
    const can = railCan(w, f, at)[0];
    const from = w.time + can.inS + 20;
    bookRail(w, f, { id: 1, at, spread: 40, from, until: from + 60 });
    let worst = 0;
    let early = 0;
    run(w, can.inS + 15, () => { if (u.setup === 'packed') worst = Math.max(worst, offTrack(w, u)); early = u.railGun!.fired; });
    expect(worst).toBeLessThan(1);
    expect(early).toBe(0);
    expect(u.setup).toBe('set');
    expect(offTrack(w, u)).toBeGreaterThan(RAIL_GUN.spurM - 1);
    expect(Math.cos(u.heading - Math.atan2(at.z - u.pos.z, at.x - u.pos.x))).toBeGreaterThan(0.98);
    const shells = w.projectiles.length;
    run(w, 40);
    expect(w.projectiles.length - shells).toBeGreaterThanOrEqual(3);
    cancelRail(f, 1);
    const n = w.projectiles.length;
    run(w, 30);
    expect(w.projectiles.length).toBe(n);
  });

  it('does not fire while our own stand near the aim', () => {
    clear();
    const u = gun();
    const f = w.factions[0];
    const at = target(u);
    expect(orderRailFire(w, f, { a: at, b: at, halfW: 20 })).toBeNull();
    const friend = w.spawnUnit(0, 'infantry', at);
    w.spatial.rebuild(w.aliveUnits);
    const n = w.projectiles.length;
    run(w, 150);
    expect(u.setup).toBe('set');
    expect(w.projectiles.length).toBe(n);
    expect(orderRailFire(w, f, { a: at, b: at, halfW: 20 })).toBe('TOO_CLOSE');
    friend.hp = 0;
    w.removeDead();
    w.spatial.rebuild(w.aliveUnits);
  });

  it('the player sends it to a place on the line, and refuses one with no track near', () => {
    clear();
    const u = gun();
    const l = w.transport!.lines.find((x) => x.id === u.railGun!.line)!;
    const to = pointAlong(l.pts, l.cum, l.len * 0.6);
    const r = tell({ type: 'unitOrder', unitIds: [u.id], order: 'move', pos: to });
    expect(r.ok).toBe(true);
    run(w, l.len / u.def.speed + 40);
    expect(u.setup).toBe('set');
    expect(dist(u.pos, to)).toBeLessThan(RAIL_GUN.stepM + 40);
    expect(u.manual?.type).toBe('move');
    // a place far from every line
    let far: V2 | null = null;
    for (let x = 200; x < w.terrain.def.width && !far; x += 100) for (let z = 200; z < w.terrain.def.depth; z += 100) if (w.transport!.lines.every((q) => dist({ x, z }, pointAlong(q.pts, q.cum, pathS(q.pts, q.cum, { x, z }))) > RAIL_GUN.clickM + 50)) { far = { x, z }; break; }
    if (far) expect(tell({ type: 'unitOrder', unitIds: [u.id], order: 'move', pos: far })).toMatchObject({ ok: false, reason: 'NO_TRACK' });
  });

  it('a line that is cut holds it where it is and gives it no shells', () => {
    clear();
    const u = gun();
    const l = w.transport!.lines[u.railGun!.line];
    u.ammo = 0.2;
    cutLine(w, l, l.len / 2, 'rail.cut');
    l.owner = -1;
    const p = { ...u.pos };
    for (let i = 0; i < 400; i++) { w.tick++; railGunTick(w, u); if (i % 20 === 0) { for (const x of w.transport!.lines) x.owner = -1; railGunSecond(w); } }
    expect(dist(u.pos, p)).toBeLessThan(0.01);
    expect(u.ammo).toBeCloseTo(0.2, 6);
    expect(u.status).toBe('status.rail.cutOff');
    l.cut = false;
  });

  it('after a volley it is somewhere else', () => {
    clear();
    const u = gun('rail_gun_heavy');
    const at = target(u);
    const foes = [0, 1, 2, 3, 4, 5].map((k) => w.spawnUnit(1, 'infantry', { x: at.x + k * 4, z: at.z }));
    const places: V2[] = [];
    run(w, 700, () => {
      for (const e of foes) { e.hp = e.def.maxHp; w.visibleTo[0].add(e.id); }
      if (u.setup === 'set' && !places.some((p) => dist(p, u.pos) < 60)) places.push({ ...u.pos });
    });
    expect(places.length).toBeGreaterThanOrEqual(2);
    expect(dist(places[0], places[1])).toBeGreaterThan(RAIL_GUN.awayM * 0.7);
    for (const e of foes) { e.hp = 0; w.units.delete(e.id); }
  });

  it('the HQ wants none without a railway of its own, and the big ones only after the small', () => {
    const f = w.factions[0];
    own(w);
    expect(railGunsWanted(w, f, 'rail_gun_light', () => 0)).toBe(RAIL_GUNS.rail_gun_light!.auto);
    expect(railGunsWanted(w, f, 'rail_gun_super', () => 0)).toBe(0);
    expect(railGunsWanted(w, f, 'rail_gun_super', () => 1)).toBe(1);
    for (const l of w.transport!.lines) l.owner = -1;
    expect(railGunsWanted(w, f, 'rail_gun_light', () => 1)).toBe(0);

  });

  it('a whole war with them runs', () => {
    const m = make();
    for (let i = 0; i < 20 * m.world.tickHz; i++) step(m);
    own(m.world);
    for (const id of RAIL_GUN_IDS) m.world.spawnUnit(0, id, railYard(m.world, m.world.factions[0])!);
    for (let i = 0; i < 40 * m.world.tickHz; i++) step(m);
    expect(railGunsOf(m.world, 0)).toHaveLength(3);
  });
});
