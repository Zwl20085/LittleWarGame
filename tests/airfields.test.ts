import { beforeAll, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { airSecond, airTick, inTheAir, newPlane, newWing, planesIn, raidsShown, sendPlane, sendRaid, wingsOf, type Plane, type Wing } from '../src/sim/air';
import { fieldById, fieldsOf, fieldTargets, fieldWorth, freeStands, isHome, nearestField, offField, onGround, runwayWhole, standAt } from '../src/sim/airfields';
import { fieldSite } from '../src/sim/airPlan';
import { AIR, AIRFIELD, PLANE_KINDS, type PlaneKind } from '../src/sim/airTable';
import { CommandBus, type Command, type CommandOutcome } from '../src/sim/commands';
import { canBuild, damageEconAt, econSecond } from '../src/sim/econ';
import { createMatch, type Match } from '../src/sim/sim';
import { linkedAt } from '../src/sim/supplyField';
import type { EconBuilding, Place } from '../src/sim/types';
import { dist } from '../src/sim/vec';

const data = loadGameData();
let m: Match;
/** A town with room for a runway, side 0's, 500 m from the front at least. */
let town: Place;

beforeAll(() => {
  m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: false });
  town = m.world.places.filter((p) => p.strip && p.objIdx >= 0).sort((a, b) => dist(a.pos, m.world.hqPos(0)) - dist(b.pos, m.world.hqPos(0)))[0];
});

/** Side 0 has the town; no troops, no aircraft, only the capitals' fields; the staff has its hands off. */
function fresh(): Match {
  const w = m.world;
  for (const u of w.aliveUnits) u.hp = 0;
  w.removeDead();
  w.spatial.rebuild(w.aliveUnits);
  w.planes.length = w.wings.length = w.bombs.length = w.log.length = w.projectiles.length = 0;
  for (let i = w.econ.length - 1; i >= 0; i--) if (w.econ[i].kind === 'airfield' && !isHome(w.econ[i])) w.econ.splice(i, 1);
  for (const b of w.econ) b.hp = b.maxHp;
  for (const f of w.factions) { f.air = { auto: false, without: [] }; f.p = f.m = 1e5; f.airFund.m = f.airFund.p = 0; }
  for (const o of w.objectives) o.owner = -1;
  w.objectives[town.objIdx].owner = 0;
  w.tick = (AIR.rows.bomber.unlockS + 1) * w.tickHz;
  return m;
}

function cmd(c: Command): CommandOutcome {
  const bus = new CommandBus();
  let out: CommandOutcome = { ok: true };
  bus.onResult = (_e, o) => { out = o; };
  bus.issue(m, 0, c);
  bus.flush(m);
  return out;
}
function run(seconds: number, until?: () => boolean): void {
  const w = m.world;
  for (let i = 0; i < seconds * w.tickHz && !until?.(); i++) {
    w.tick++;
    airTick(w);
    if (w.tick % w.tickHz === 0) airSecond(w);
  }
}
const home = (): EconBuilding => fieldsOf(m.world, 0).find(isHome)!;
/** The town's airfield, finished. */
function forward(): EconBuilding {
  expect(cmd({ type: 'buildEcon', placeId: town.id, kind: 'airfield' })).toMatchObject({ ok: true });
  const b = m.world.econ.find((x) => x.kind === 'airfield' && x.placeId === town.id)!;
  b.progress = 1;
  b.hp = b.maxHp;
  return b;
}
function wing(kind: PlaneKind, placeId?: string): Wing {
  expect(cmd({ type: 'raiseWing', kind, placeId })).toMatchObject({ ok: true });
  const g = wingsOf(m.world, 0).at(-1)!;
  run(20, () => planesIn(m.world, g).length === g.size);
  for (const p of planesIn(m.world, g)) p.state = 'ready';
  return g;
}
const men = (at: { x: number; z: number }, owner = 1, unit = 'infantry') => { const u = m.world.spawnUnit(owner, unit, { ...at }); m.world.spatial.rebuild(m.world.aliveUnits); return u; };

describe('airfields', () => {
  it('every capital has one from the start; a town with a level strip can get one, on its own ground, beside its other buildings', () => {
    const w = fresh().world;
    for (const f of w.factions) expect(fieldsOf(w, f.id).filter(isHome).length).toBe(1);
    const bare = w.places.find((p) => p.objIdx >= 0 && !p.strip);
    if (bare) { w.objectives[bare.objIdx].owner = 0; expect(canBuild(w, w.factions[0], bare, 'airfield')).toBe('NO_STRIP'); }
    const b = forward();
    expect(b.slot).toBeGreaterThan(town.slotPos.length);
    expect(canBuild(w, w.factions[0], town, 'airfield')).toBe('NO_SLOT');
    expect(canBuild(w, w.factions[0], town, 'factory')).toBeNull();
    // it is never under construction and in service at once
    b.progress = 0.5;
    expect(fieldsOf(w, 0).length).toBe(1);
  });

  it('a squadron needs stands for all of it, and moves to another field on order', () => {
    const w = fresh().world;
    const b = forward();
    expect(freeStands(w, b)).toBe(AIRFIELD.townStands);
    const g = wing('bomber', town.id);
    expect(g.base).toBe(b.id);
    expect(cmd({ type: 'raiseWing', kind: 'attack', placeId: town.id })).toMatchObject({ ok: false, reason: 'NO_STANDS' });
    expect(cmd({ type: 'raiseWing', kind: 'attack', placeId: 'nowhere' })).toMatchObject({ ok: false, reason: 'NO_FIELD' });
    // each on a stand of its own, on the field
    const at = planesIn(w, g).map((p) => `${Math.round(p.x)},${Math.round(p.z)}`);
    expect(new Set(at).size).toBe(6);
    for (const p of planesIn(w, g)) expect(offField(b, p)).toBeLessThan(1);
    const a = wing('attack');
    expect(a.base).not.toBe(b.id);
    expect(cmd({ type: 'wingOrder', wingIds: [a.id], order: 'base', placeId: town.id })).toMatchObject({ ok: false, reason: 'NO_STANDS' });
    const c = home();
    expect(cmd({ type: 'wingOrder', wingIds: [g.id], order: 'base', placeId: c.placeId })).toMatchObject({ ok: true });
    run(300, () => planesIn(w, g).every((p) => p.base === c.id && p.state === 'refit'));
    for (const p of planesIn(w, g)) expect([p.base, offField(c, p) < 1]).toEqual([c.id, true]);
  });

  it('has one runway: one aircraft after the other, up and down', () => {
    const w = fresh().world;
    const g = wing('attack', undefined);
    const b = fieldById(w, g.base)!;
    const to = { x: b.pos.x + Math.cos(b.facing) * 900, z: b.pos.z + Math.sin(b.facing) * 900 };
    if (!w.terrain.inBounds(to.x, to.z)) { to.x = 2 * b.pos.x - to.x; to.z = 2 * b.pos.z - to.z; }
    expect(cmd({ type: 'wingOrder', wingIds: [g.id], order: 'go', pos: to })).toMatchObject({ ok: true });
    const ps = planesIn(w, g);
    const up = new Map<Plane, number>();
    const down = new Map<Plane, number>();
    run(300, () => {
      for (const p of ps) {
        if (p.state === 'out' && !up.has(p)) up.set(p, w.time);
        if (p.state === 'taxi' && !down.has(p)) down.set(p, w.time);
      }
      return ps.every((p) => p.state === 'refit');
    });
    expect(ps.every((p) => p.state === 'refit')).toBe(true);
    for (const at of [up, down]) {
      const t = [...at.values()].sort((x, y) => x - y);
      expect(t.length).toBe(4);
      for (let i = 1; i < t.length; i++) expect(t[i] - t[i - 1]).toBeGreaterThan(AIRFIELD.gapS - 0.2);
    }
  });

  it('on the ground they roll round one way, gather and lose speed, turn in a curve, and pass clear of each other and of what stands there', () => {
    const w = fresh().world;
    const ps = [wing('attack'), wing('bomber'), wing('fighter')].flatMap((g) => planesIn(w, g));
    const b = fieldById(w, ps[0].base)!;
    const to = { x: b.pos.x + Math.cos(b.facing) * 700, z: b.pos.z + Math.sin(b.facing) * 700 };
    if (!w.terrain.inBounds(to.x, to.z)) { to.x = 2 * b.pos.x - to.x; to.z = 2 * b.pos.z - to.z; }
    expect(cmd({ type: 'wingOrder', wingIds: w.wings.map((g) => g.id), order: 'go', pos: to })).toMatchObject({ ok: true });
    // wings and body, each as a line on the ground
    type L = readonly [number, number, number, number];
    const lines = (p: Plane): L[] => { const [c, s] = [Math.cos(p.heading), Math.sin(p.heading)]; return [[p.x - s * 7, p.z + c * 7, p.x + s * 7, p.z - c * 7], [p.x + c * 5.5, p.z + s * 5.5, p.x - c * 5.5, p.z - s * 5.5]]; };
    const side = (a: L, x: number, z: number): number => (a[2] - a[0]) * (z - a[1]) - (a[3] - a[1]) * (x - a[0]);
    const cross = (a: L, c: L): boolean => side(a, c[0], c[1]) * side(a, c[2], c[3]) < 0 && side(c, a[0], a[1]) * side(c, a[2], a[3]) < 0;
    const up = new Set<Plane>();
    const back = new Set<Plane>();
    const was = new Map<Plane, { v: number; h: number }>();
    const bad = new Set<string>();
    run(400, () => {
      const low = ps.filter((p) => onGround(p) && p.y < w.terrain.heightAt(p.x, p.z) + 1.5);
      for (const [i, p] of low.entries()) {
        const o = was.get(p);
        const v = dist({ x: p.px, z: p.pz }, p) * w.tickHz;
        const turn = o ? Math.abs(Math.atan2(Math.sin(p.heading - o.h), Math.cos(p.heading - o.h))) * w.tickHz : 0;
        if (turn > 1.45) bad.add(`${p.state} turns ${turn.toFixed(1)} rad/s`);
        if (o && Math.abs(v - o.v) > 1.2) bad.add(`${p.state} from ${o.v.toFixed(1)} to ${v.toFixed(1)} m/s at once`);
        for (const q of low.slice(i + 1)) if (lines(p).some((x) => lines(q).some((y) => cross(x, y)))) bad.add(`${p.kind} ${p.state} through ${q.kind} ${q.state}`);
      }
      was.clear();
      for (const p of low) was.set(p, { v: dist({ x: p.px, z: p.pz }, p) * w.tickHz, h: p.heading });
      for (const p of ps) if (p.state === 'out') up.add(p); else if (p.state === 'refit' && up.has(p)) back.add(p); // (fighters go again)
      return back.size === ps.length;
    });
    expect(back.size).toBe(ps.length);
    expect([...bad].join('\n')).toBe('');
  });

  it('off the ground it climbs straight on, and turns only when it is up, gently at first', () => {
    for (const kind of PLANE_KINDS) {
      const w = fresh().world;
      const p = planesIn(w, wing(kind))[0];
      const b = fieldById(w, p.base)!;
      // (what it goes for lies across the runway)
      const across = [1, -1].map((s) => ({ x: b.pos.x - Math.sin(b.facing) * 900 * s, z: b.pos.z + Math.cos(b.facing) * 900 * s })).find((q) => w.terrain.inBounds(q.x, q.z))!;
      sendPlane(w, p, across, null, true);
      run(60, () => p.state === 'out');
      const h = p.heading;
      run(AIR.straightS);
      expect([Math.abs(p.heading - h) < 0.01, p.y - w.terrain.heightAt(p.x, p.z) > 30], kind).toEqual([true, true]);
      const turn = (s: number): number => { const h0 = p.heading; run(s); return Math.abs(Math.atan2(Math.sin(p.heading - h0), Math.cos(p.heading - h0))); };
      const first = turn(1);
      run(1);
      expect(turn(1), kind).toBeGreaterThan(first * 2);
      expect(first, kind).toBeGreaterThan(0);
    }
  });

  it('from wherever and however it comes, an aircraft finds the way down', () => {
    const w = fresh().world;
    const late: string[] = [];
    for (const kind of PLANE_KINDS) for (const f of [0, 1]) {
      const b = fieldsOf(w, f).find(isHome)!;
      const g = newWing(w, f, kind, null, 1, b.id);
      const p = newPlane(w, g);
      for (let i = 0; i < 60; i++) {
        // (spread evenly: places within 1500 m, headings)
        const [d, a] = [1500 * Math.sqrt((i + 0.5) / 60), i * 2.39996];
        Object.assign(p, { state: 'home', x: b.pos.x + Math.cos(a) * d, z: b.pos.z + Math.sin(a) * d, y: 120, heading: i * 1.7, dir: i % 2 ? 1 : -1, left: 100, hp: 1e6 });
        const t0 = w.time;
        run(300, () => p.state === 'refit');
        if (w.time - t0 > 150) late.push(`${kind} ${i} at field ${f}: ${(w.time - t0).toFixed(0)} s`);
      }
      w.planes.length = w.wings.length = 0;
    }
    expect(late).toEqual([]);
  }, 60_000);

  it('cratered, nobody takes off from it until it is mended; what stands there is hit', () => {
    const w = fresh().world;
    const b = forward();
    const g = wing('attack', town.id);
    const ps = planesIn(w, g);
    const hp = ps[0].hp;
    damageEconAt(w, { ...standAt(b, ps[0].stand), y: 0 }, 14, 60);
    expect(ps[0].hp).toBeLessThan(hp);
    for (const p of ps) p.hp = AIR.rows.attack.hp;
    b.hp = b.maxHp * (AIRFIELD.craterShare - 0.02);
    expect(runwayWhole(b)).toBe(false);
    cmd({ type: 'wingOrder', wingIds: [g.id], order: 'go', pos: { x: town.pos.x + 400, z: town.pos.z } });
    run(2);
    expect(ps.every((p) => p.state === 'ready')).toBe(true);
    const before = w.factions[0].m;
    run(20, () => ps.every((p) => p.state !== 'ready'));
    expect(runwayWhole(b)).toBe(true);
    expect(ps.every((p) => p.state === 'takeoff' || inTheAir(p))).toBe(true);
    expect(w.factions[0].m).toBeLessThan(before);
  });

  it('the capital\'s is never lost, however hard it is hit', () => {
    const w = fresh().world;
    const b = home();
    for (let i = 0; i < 200; i++) damageEconAt(w, { ...b.pos, y: 0 }, 60, 4000);
    expect([b.ruined, b.hp > 0, runwayWhole(b)]).toEqual([false, true, false]);
  });

  it('without a way for supplies nothing is refitted there', () => {
    const w = fresh().world;
    const b = forward();
    const g = wing('attack', town.id);
    const p = planesIn(w, g)[0];
    // (the enemy all round it, out of sight of the runway)
    const ring = Array.from({ length: 28 }, (_, i) => men({ x: b.pos.x + Math.cos(i * 0.2244) * 330, z: b.pos.z + Math.sin(i * 0.2244) * 330 }, 1, 'medium_tank'));
    run(4);
    p.state = 'refit'; p.paid = false; p.left = 3;
    run(6);
    expect(linkedAt(w, 0, b.pos)).toBe(false);
    expect([p.state, p.paid]).toEqual(['refit', false]);
    for (const u of ring) u.hp = 0;
    w.removeDead();
    w.spatial.rebuild(w.aliveUnits);
    run(15, () => p.state === 'ready');
    expect(p.state).toBe('ready');
  });

  it('the enemy at the runway: what is ready leaves for another field, the rest is lost; the field is his when the town is', () => {
    const w = fresh().world;
    const b = forward();
    const g = wing('attack', town.id);
    const ps = planesIn(w, g);
    ps[0].state = 'refit'; ps[0].paid = false; ps[0].left = 500;
    men({ x: b.pos.x + 12, z: b.pos.z });
    run(1.1);
    expect(g.base).toBe(home().id);
    expect(ps.slice(1).every((p) => p.state === 'takeoff')).toBe(true);
    run(12);
    expect(w.planes.includes(ps[0])).toBe(false);
    expect(w.log.some((l) => l.key === 'log.planeBurnt')).toBe(true);
    run(200, () => ps.slice(1).every((p) => p.state === 'refit'));
    expect(ps.slice(1).every((p) => p.base === home().id && offField(home(), p) < 1)).toBe(true);
    // the town falls
    for (const u of w.aliveUnits) u.hp = 0;
    w.removeDead();
    w.spatial.rebuild(w.aliveUnits);
    w.objectives[town.objIdx].owner = 1;
    econSecond(w);
    expect([b.owner, b.ruined]).toEqual([1, false]);
    expect(nearestField(w, 0, town.pos)).toBe(home());
  });

  it('is a target while it is seen: for the runway, and more for what stands on it', () => {
    const w = fresh().world;
    const b = forward();
    expect(fieldTargets(w, 1)).toEqual([]);
    const bare = fieldWorth(w, 1, b).v;
    expect(bare).toBeGreaterThan(0);
    const g = wing('attack', town.id);
    expect(planesIn(w, g).every(onGround)).toBe(true);
    expect(fieldWorth(w, 1, b).v).toBe(bare); // (nobody sees them)
    for (let k = 0; k < 8; k++) men({ x: b.pos.x + Math.cos(k * 0.785) * 160, z: b.pos.z + Math.sin(k * 0.785) * 160 });
    const [t] = fieldTargets(w, 1).filter((x) => x.b === b);
    if (t) expect([t.planes, t.v > bare]).toEqual([4, true]);
  });

  it('attackers fly only as far as they reach from their field', () => {
    const w = fresh().world;
    const g = wing('attack');
    const b = fieldById(w, g.base)!;
    const far = w.places.map((p) => p.pos).sort((p, q) => dist(q, b.pos) - dist(p, b.pos))[0];
    expect(dist(far, b.pos)).toBeGreaterThan(AIR.rows.attack.radiusM);
    expect(cmd({ type: 'wingOrder', wingIds: [g.id], order: 'go', pos: far })).toMatchObject({ ok: false, reason: 'OUT_OF_REACH' });
  });

  it('the staff builds one near the front out of what it sets aside for the aircraft', () => {
    const w = fresh().world;
    for (const o of w.objectives) if (dist(o.pos, w.hqPos(0)) < dist(o.pos, w.hqPos(1))) o.owner = 0; else o.owner = 1;
    const at = fieldSite(w, w.factions[0])!;
    expect(at.strip).toBeTruthy();
    expect(canBuild(w, w.factions[0], at, 'airfield')).toBeNull();
  });

  it('an attack on something close to the field is flown out, not circled round', () => {
    const w = fresh().world;
    const b = home();
    for (const [d, a] of [[150, 0.4], [220, 2], [280, 3.6], [320, 5.2], [380, 1.2], [320, 2.8]]) {
      w.planes.length = w.wings.length = 0;
      w.factions[0].m = 1e5;
      const g = wing('attack');
      for (const p of planesIn(w, g)) p.bombs = AIR.bombs;
      expect(cmd({ type: 'wingOrder', wingIds: [g.id], order: 'go', pos: { x: b.pos.x + Math.cos(a) * d, z: b.pos.z + Math.sin(a) * d } }).ok).toBe(true);
      const ps = planesIn(w, g);
      run(100, () => ps.every((p) => p.bombs === 0));
      expect(ps.map((p) => p.bombs), `${d} m, ${a}`).toEqual([0, 0, 0, 0]);
    }
  });

  it('a squadron that is to stay down still moves to another field on order, and leaves before the enemy', () => {
    const w = fresh().world;
    forward();
    const g = wing('attack', town.id);
    cmd({ type: 'wingOrder', wingIds: [g.id], order: 'ground' });
    cmd({ type: 'wingOrder', wingIds: [g.id], order: 'base', placeId: home().placeId });
    run(300, () => planesIn(w, g).every((p) => p.base === home().id && p.state === 'refit'));
    expect(planesIn(w, g).every((p) => p.base === home().id)).toBe(true);
    expect(g.order).toEqual({ kind: 'ground' });
  });

  it('buys nothing for a field with the enemy at it', () => {
    const w = fresh().world;
    const b = forward();
    const g = wing('attack', town.id);
    w.planes.length = 0;
    men({ x: b.pos.x + 12, z: b.pos.z });
    const m0 = w.factions[0].m;
    expect(cmd({ type: 'raiseWing', kind: 'recon', placeId: town.id })).toMatchObject({ ok: false, reason: 'FIELD_STORMED' });
    b.hp = b.maxHp;
    run(5);
    expect(w.factions[0].m).toBe(m0);
    expect(planesIn(w, g).length).toBe(0);
  });

  it('an order holds when the runway is hit while they wait for it', () => {
    const w = fresh().world;
    const b = forward();
    const g = wing('attack', town.id);
    const ps = planesIn(w, g);
    for (const p of ps) p.bombs = AIR.bombs;
    cmd({ type: 'wingOrder', wingIds: [g.id], order: 'go', pos: { x: town.pos.x + 700, z: town.pos.z } });
    run(1.1);
    expect([ps.every((p) => p.state === 'takeoff'), g.order]).toEqual([true, null]);
    b.hp = b.maxHp * 0.42;
    run(2);
    // (one that has left its stand gets away, the others wait there)
    const rest = ps.filter((p) => dist(p, standAt(b, p.stand)) < 0.1);
    expect(rest.length).toBeGreaterThanOrEqual(2);
    run(8);
    expect(rest.every((p) => p.state === 'takeoff' && p.ordered && dist(p, standAt(b, p.stand)) < 0.1)).toBe(true);
    run(70, () => rest.every((p) => p.state === 'out'));
    expect(rest.every((p) => p.state === 'out' && p.ordered)).toBe(true);
  });

  it('a raid on it is announced to its side, and passes over it when it has changed hands', () => {
    const w = fresh().world;
    const b = forward();
    w.objectives[town.objIdx].owner = 1;
    econSecond(w);
    expect([b.owner, runwayWhole(b)]).toEqual([1, false]); // (it must be mended first)
    const g = wing('bomber');
    for (const p of planesIn(w, g)) p.bombs = 15;
    sendRaid(w, planesIn(w, g), [{ ...b.pos }], true);
    const told = (): boolean => w.log.some((l) => l.key === 'log.raidInbound' && l.faction === 1);
    expect([told(), raidsShown(w, 1).length]).toEqual([false, 0]);
    run(40, told); // (as soon as one is in the air where he knows of it)
    expect(told()).toBe(true);
    expect(raidsShown(w, 1).length).toBe(1);
    w.objectives[town.objIdx].owner = 0;
    econSecond(w);
    let fell = 0;
    run(200, () => { fell += w.bombs.length; return planesIn(w, g).every((p) => p.state === 'refit'); });
    expect(fell).toBe(0);
  });
});
