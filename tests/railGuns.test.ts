import { beforeAll, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { CommandBus, type Command, type CommandOutcome } from '../src/sim/commands';
import { onBridgeDestroyed } from '../src/sim/bridgeCut';
import { ledger } from '../src/sim/bridgeLedger';
import { ownOrders, scheduleProduction } from '../src/sim/production';
import { cutLine, pathS, pointAlong } from '../src/sim/rail';
import { bookRail, cancelRail, orderRailFire, orderRailGuns, railCan, railDangerM, railGunSecond, railGunTick, railGunsOf, railGunsWanted, railYard, sidingPoint } from '../src/sim/railGuns';
import { bookRails, calledOff, PREP, type FirePrep } from '../src/sim/groups/prepPlan';
import { RAIL_GUN, RAIL_GUN_IDS, RAIL_GUNS } from '../src/sim/railGunTable';
import { newCursor } from '../src/sim/snapshot';
import { applyTransport, packTransport } from '../src/sim/transportsnap';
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
/** How far it stands from the nearest rail, the line's or a siding's. */
const onRails = (w: World, u: Unit): number => {
  let d = Infinity;
  const l = w.transport!.lines[u.railGun!.line];
  for (let s = Math.max(0, u.railGun!.s - 5); s <= Math.min(l.len, u.railGun!.s + 5); s += 0.1) for (const x of [null, ...w.transport!.sidings.filter((q) => q.line === l.id)]) d = Math.min(d, dist(u.pos, sidingPoint(l, s, x)));
  return d;
};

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

  it('runs along the rails to its place, turns its mounting to the target and never leaves them; a booked place is shelled from its hour on and not before', () => {
    clear();
    const u = gun();
    const f = w.factions[0];
    const at = target(u);
    const can = railCan(w, f, at)[0];
    const from = w.time + can.inS + 20;
    bookRail(w, f, { id: 1, at, spread: 40, from, until: from + 60 });
    let worst = 0;
    let early = 0;
    run(w, can.inS + 15, () => { if (w.tick % 5 === 0) worst = Math.max(worst, onRails(w, u)); early = u.railGun!.fired; });
    expect(worst).toBeLessThan(1);
    expect(early).toBe(0);
    expect(u.setup).toBe('set');
    expect(onRails(w, u)).toBeLessThan(0.2);
    expect(Math.cos(u.turret - Math.atan2(at.z - u.pos.z, at.x - u.pos.x))).toBeGreaterThan(0.98);
    const shells = w.projectiles.length;
    run(w, 40);
    expect(w.projectiles.length - shells).toBeGreaterThanOrEqual(3);
    cancelRail(f, 1);
    const n = w.projectiles.length;
    run(w, 30);
    expect(w.projectiles.length).toBe(n);
  });

  it('a siding is joined to the line at both ends, is built once, and the mirror has it; in fog only what is known', () => {
    const st = w.transport!;
    expect(st.sidings.length).toBeGreaterThan(0);
    for (const x of st.sidings) {
      const l = st.lines[x.line];
      for (const e of [-1, 1]) expect(dist(sidingPoint(l, x.s + e * RAIL_GUN.sidingM, x), sidingPoint(l, x.s + e * RAIL_GUN.sidingM, null))).toBeLessThan(1e-6);
      expect(dist(sidingPoint(l, x.s, x), sidingPoint(l, x.s, null))).toBeCloseTo(RAIL_GUN.sidingOffM, 6);
    }
    expect(new Set(st.sidings.map((x) => `${x.line}:${x.s}`)).size).toBe(st.sidings.length);
    const mirror = make().world;
    applyTransport(mirror, packTransport(w, newCursor(), 0)!);
    expect(mirror.transport!.sidings).toHaveLength(st.sidings.length);
    const was = w.config;
    (w as { config: typeof was }).config = { ...was, infoMode: 'fog', spectate: false };
    for (const x of st.sidings) x.seenBy = 1;
    expect(packTransport(w, newCursor(), 1)!.sidings).toHaveLength(0);
    expect(packTransport(w, newCursor(), 0)!.sidings).toHaveLength(3 * st.sidings.length);
    (w as { config: typeof was }).config = was;
  });

  it('runs onto a siding by its switches: never sideways, wherever it is sent on from', () => {
    clear();
    const u = gun('rail_gun_heavy');
    const places = w.transport!.sidings.filter((x) => w.transport!.lines[x.line].owner === 0).map((x) => sidingPoint(w.transport!.lines[x.line], x.s, null));
    expect(places.length).toBeGreaterThan(0);
    let was = { ...u.pos };
    let worst = 0;
    const look = (): void => { worst = Math.max(worst, dist(was, u.pos)); was = { ...u.pos }; };
    for (let i = 0; i < 24; i++) {
      orderRailGuns(w, [u], 'move', places[i % places.length]);
      // (told to hold beside the place, on the line, and then sent into it)
      run(w, 25 + 7 * (i % 5), look);
      if (i % 2 === 0) { orderRailGuns(w, [u], 'hold'); run(w, 8, look); }
      orderRailGuns(w, [u], i % 3 === 0 ? 'retreat' : 'move', places[(i + 1) % places.length]);
      run(w, 20 + 5 * (i % 4), look);
    }
    expect(worst).toBeLessThan(1.6 * u.def.speed * (w.data.rules.proposed_defaults.tempo_move_multiplier ?? 1) * w.dt);
  });

  it('a place it is sent to for a target at the end of its range reaches it', () => {
    clear();
    const u = gun();
    const f = w.factions[0];
    const p = railYard(w, f)!;
    let laid = 0;
    let tried = 0;
    for (let i = 0; i < 40; i++) {
      const at = { x: p.x + Math.cos(i * 0.7) * (1500 + 23 * i), z: p.z + Math.sin(i * 0.7) * (1500 + 23 * i) };
      if (!w.terrain.inBounds(at.x, at.z)) continue;
      bookRail(w, f, { id: 100 + i, at, spread: 1, from: w.time + 9999, until: w.time + 99999 });
      const c = railCan(w, f, at)[0];
      if (c) {
        tried++;
        run(w, c.inS + 5);
        if (u.setup === 'set' && railCan(w, f, at)[0].inS < 30 && dist(u.pos, at) <= u.primary!.range * RAIL_GUN.reach) laid++;
      }
      cancelRail(f, 100 + i);
    }
    expect(tried).toBeGreaterThan(3);
    expect(laid).toBe(tried);
  });

  it('a side that uses a siding of the enemy knows of it', () => {
    clear();
    const u = gun();
    const x = w.transport!.sidings[0];
    x.seenBy = 2;
    orderRailGuns(w, [u], 'move', sidingPoint(w.transport!.lines[x.line], x.s, null));
    run(w, 240);
    expect(u.railGun!.at).toBe(0);
    expect(x.seenBy & 1).toBe(1);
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

  const move = (u: Unit, pos: V2, queue = false): CommandOutcome => tell({ type: 'unitOrder', unitIds: [u.id], order: 'move', pos, queue });
  const lineOf = (u: Unit) => w.transport!.lines[u.railGun!.line];

  it('an order outlives a cut: once the line is mended it goes on to where the player sent it', () => {
    clear();
    const u = gun();
    const l = lineOf(u);
    expect(move(u, pointAlong(l.pts, l.cum, l.len * 0.6)).ok).toBe(true);
    const to = { ...(u.manual as { dest: V2 }).dest };
    run(w, 4);
    expect(u.setup).toBe('packed');
    for (let i = 0; i < 200; i++) { w.tick++; for (const x of w.transport!.lines) x.owner = -1; railGunTick(w, u); if (i % 20 === 0) railGunSecond(w); }
    const p = { ...u.pos };
    expect(dist(p, to)).toBeGreaterThan(50);
    expect(u.manual?.type).toBe('move');
    run(w, l.len / u.def.speed + 40);
    expect(u.setup).toBe('set');
    expect(dist(u.pos, to)).toBeLessThan(RAIL_GUN.thereM);
  });

  it('told to hold on its way it stops there; told to face its mounting turns; an order that waits its turn comes after the first', () => {
    clear();
    const u = gun();
    const l = lineOf(u);
    move(u, pointAlong(l.pts, l.cum, l.len * 0.8));
    run(w, 30);
    const p = { ...u.pos };
    expect(tell({ type: 'unitOrder', unitIds: [u.id], order: 'hold' }).ok).toBe(true);
    run(w, 30);
    expect(dist(u.pos, p)).toBeLessThan(RAIL_GUN.thereM);
    expect(u.manual?.type).toBe('hold');
    clear();
    const v = gun();
    move(v, pointAlong(l.pts, l.cum, l.len * 0.3));
    const first = { ...(v.manual as { dest: V2 }).dest };
    move(v, pointAlong(l.pts, l.cum, l.len * 0.7), true);
    expect((v.manual as { dest: V2 }).dest).toEqual(first);
    let by = Infinity;
    run(w, l.len / v.def.speed + 60, () => { by = Math.min(by, dist(v.pos, first)); });
    expect(by).toBeLessThan(RAIL_GUN.sidingOffM + 1);
    expect(v.setup).toBe('set');
    expect(dist(v.pos, first)).toBeGreaterThan(100);
    // (a way it has room for)
    let turned = false;
    for (let k = 1; k < 12 && !turned; k++) {
      const h = v.turret + k * 0.5;
      tell({ type: 'unitOrder', unitIds: [v.id], order: 'face', pos: { x: v.pos.x + Math.cos(h) * 300, z: v.pos.z + Math.sin(h) * 300 } });
      if (v.railGun!.face === null) continue;
      const want = v.railGun!.face;
      run(w, 50);
      expect(Math.cos(v.turret - want)).toBeGreaterThan(0.999);
      turned = true;
    }
    expect(turned).toBe(true);
  });

  it('in a station whose line is lost it takes the next line there that is ours', () => {
    clear();
    const st = w.transport!;
    const s = st.stations.find((x) => x.lines.length >= 2)!;
    expect(s).toBeDefined();
    const u = gun();
    const [a, b] = s.lines;
    u.railGun!.line = a;
    u.railGun!.s = st.lines[a].a === s.id ? 0 : st.lines[a].len;
    st.lines[a].owner = 1;
    railGunSecond(w);
    expect(u.railGun!.line).not.toBe(a);
    expect(s.lines).toContain(u.railGun!.line);
    expect(b).toBeDefined();
    own(w);
  });

  it('nobody saves for the next gun: it has a fund of its own, and is ordered when its price is there', () => {
    clear();
    const f = w.factions[0];
    const tick = w.tick;
    w.tick = Math.max(tick, (data.units.get('rail_gun_light')!.unlockSeconds + 1) * w.tickHz);
    f.p = f.m = 0;
    f.incomeP = 1800; f.incomeM = 720;
    let others = 0;
    let n = 0;
    for (; n < 1200 && !f.orders.some((o) => o.unitId === 'rail_gun_light'); n++) {
      w.tick += w.tickHz;
      f.p += 30; f.m += 12;
      scheduleProduction(w, f);
      expect(RAIL_GUN_IDS).not.toContain(f.saving!.for);
      others += f.orders.filter((o) => !RAIL_GUN_IDS.includes(o.unitId)).length;
      f.orders = f.orders.filter((o) => RAIL_GUN_IDS.includes(o.unitId));
    }
    expect(f.orders.some((o) => o.unitId === 'rail_gun_light')).toBe(true);
    expect(n).toBeGreaterThan(60);
    expect(others).toBeGreaterThan(20); // (the army is made up meanwhile)
    f.orders = [];
    w.tick = tick;
    f.m = 1e6;
  });
  it('what the player names is shelled only while one of ours sees it, and the order waits meanwhile', () => {
    clear();
    const u = gun();
    const e = w.spawnUnit(1, 'infantry', target(u));
    w.visibleTo[0].delete(e.id);
    expect(tell({ type: 'focus', unitIds: [u.id], targetId: e.id }).ok).toBe(true);
    const n = w.projectiles.length;
    run(w, 400, () => { e.hp = e.def.maxHp; });
    expect(u.setup).toBe('set');
    expect(w.projectiles.length).toBe(n);
    expect(u.manual?.type).toBe('focus');
    run(w, 40, () => { e.hp = e.def.maxHp; w.visibleTo[0].add(e.id); });
    expect(w.projectiles.length).toBeGreaterThan(n);
    e.hp = 0;
    w.units.delete(e.id);
  });

  it('the covering fire of an attack: a gun comes up while the circle is looked at, is booked from the opening on, only where one of ours sees it, and is free when the circle is gone', () => {
    clear();
    const u = gun();
    const f = w.factions[0];
    const at = target(u);
    const p: FirePrep = { id: 7, of: 'x', groups: [], circles: [{ at, r: PREP.circleM, there: 100, need: 60 }], off: [], quiet: [] };
    bookRails(w, f, p);
    expect(f.railBooks).toHaveLength(1);
    expect(f.railBooks![0]).toMatchObject({ id: 7, at, from: undefined });
    p.from = w.time;
    bookRails(w, f, p); // (nobody of ours is anywhere near)
    expect(f.railBooks ?? []).toHaveLength(0);
    const eye = w.spawnUnit(0, 'infantry', { x: at.x + 40, z: at.z });
    w.spatial.rebuild(w.aliveUnits);
    bookRails(w, f, p);
    expect(f.railBooks![0].from).toBe(p.from);
    // (what the player calls off stays off for this attack)
    f.prep = [p];
    calledOff(f, 7);
    bookRails(w, f, p);
    expect(f.railBooks ?? []).toHaveLength(0);
    p.railOff = false;
    expect(bookRails(w, f, p)).toBe(true);
    f.prep = undefined;
    p.circles = [];
    bookRails(w, f, p);
    expect(f.railBooks ?? []).toHaveLength(0);
    eye.hp = 0;
  });

  it('a gun the player has placed serves his circle from where it stands, and no booking of the HQ', () => {
    clear();
    const u = gun();
    const f = w.factions[0];
    const at = target(u);
    const l = lineOf(u);
    move(u, pointAlong(l.pts, l.cum, 120));
    run(w, 90);
    expect(u.setup).toBe('set');
    expect(railCan(w, f, at)).toHaveLength(0);
    expect(railCan(w, f, at, true)).toHaveLength(1);
    const p = { ...u.pos };
    expect(orderRailFire(w, f, { a: at, b: at, halfW: 30 })).toBeNull();
    const n = w.projectiles.length;
    run(w, 90);
    expect(w.projectiles.length).toBeGreaterThan(n);
    expect(dist(u.pos, p)).toBeLessThan(RAIL_GUN.thereM);
  });

  it('an aim just inside its least range does not send it from place to place', () => {
    clear();
    const u = gun();
    const f = w.factions[0];
    const l = lineOf(u);
    const from = pointAlong(l.pts, l.cum, l.len / 2);
    const r = u.primary!.minRange * 1.03;
    const at = Array.from({ length: 24 }, (_, k) => ({ x: from.x + Math.cos(k / 3.8) * r, z: from.z + Math.sin(k / 3.8) * r })).find((p) => w.terrain.inBounds(p.x, p.z) && railCan(w, f, p).length > 0)!;
    bookRail(w, f, { id: 3, at, spread: 1, until: w.time + 2000 });
    let laid = 0;
    let was = u.setup;
    run(w, 900, () => { if (u.setup === 'setting' && was !== 'setting') laid++; was = u.setup; });
    expect(laid).toBe(1);
    expect(u.setup).toBe('set');
  });

  it('a railway gun that can not be built takes no stock from the others, and says why', () => {
    clear();
    const f = w.factions[0];
    w.tick = Math.max(w.tick, 1200 * w.tickHz);
    for (let k = 0; k < RAIL_GUNS.rail_gun_super!.most; k++) w.spawnUnit(0, 'rail_gun_super', yard);
    expect(tell({ type: 'queueUnit', unitId: 'rail_gun_super' })).toEqual({ ok: false, reason: 'RAIL_LIMIT' });
    f.manualQueue = [{ id: w.newId(), unitId: 'rail_gun_super' }];
    expect(ownOrders(w, f)).toBeNull();
    expect(f.manualQueue[0].why).toEqual({ k: 'most' });
    for (const l of w.transport!.lines) l.owner = -1;
    expect(ownOrders(w, f)).toBeNull();
    expect(f.manualQueue[0].why).toEqual({ k: 'noRail' });
    expect(tell({ type: 'queueUnit', unitId: 'rail_gun_light' })).toEqual({ ok: false, reason: 'NO_RAILWAY' });
    f.manualQueue = [];
    own(w);
  });

  it('goes down with a railway bridge it stands on', () => {
    clear();
    const sites = ledger(w).sites;
    const i = sites.findIndex((s) => s.kind === 'rail');
    expect(i).toBeGreaterThanOrEqual(0);
    const u = gun();
    const s = sites[i];
    const l = w.transport!.lines[s.line];
    u.railGun!.line = l.id;
    u.railGun!.s = pathS(l.pts, l.cum, s);
    u.setup = 'packed';
    Object.assign(u.pos, pointAlong(l.pts, l.cum, u.railGun!.s));
    w.removeDead();
    onBridgeDestroyed(w, i, 1);
    expect(u.hp).toBe(0);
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
    expect(railGunsWanted(w, f, 'rail_gun_light', () => 0)).toBe(1);
    expect(railGunsWanted(w, f, 'rail_gun_super', () => 0)).toBe(0);
    expect(railGunsWanted(w, f, 'rail_gun_super', () => 1)).toBe(1);
    expect(railGunsWanted(w, f, 'rail_gun_light', (id) => (id === 'rail_gun_super' ? 0 : 1))).toBe(1);
    expect(railGunsWanted(w, f, 'rail_gun_light', () => 1)).toBe(RAIL_GUNS.rail_gun_light!.auto);
    // (one he has switched off is not waited for)
    expect(railGunsWanted(w, f, 'rail_gun_light', (id) => (id === 'rail_gun_super' ? 0 : 1), (id) => id !== 'rail_gun_super')).toBe(RAIL_GUNS.rail_gun_light!.auto);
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
