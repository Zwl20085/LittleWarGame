import { FIRE, type Battery, type Fix, type FireBoard } from './fireTable';
import { enemyDistance } from './frontai';
import { missionOf, placeSeen, standsAt } from './fireMission';
import { eyesNeeded } from './observation';
import { OPS } from './operations';
import { shifted } from './sectorContact';
import type { Sector } from './sectors';
import type { Faction, Unit } from './types';
import { dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage E: THE COUNTER-BATTERY (docs/STAGE_E_SPEC.md 5.11, table FIRE.counter). Two halves:
 *
 * FIXES. Every shot of an enemy gun gives a rough sound-ranging fix (operations.revealBattery: up to 60 m off each way).
 * The side keeps them: fixes near each other are one battery, and their mean is the better the more there are. A battery
 * that shifts after firing starts a new one: that is the answer to it.
 *
 * THE FORWARD BATTERY. Some of the howitzers stand close behind the line, where the enemy's guns are within range. Only
 * behind a sector that is manned and not threatened; it goes back when that is over, and shifts after it has fired.
 */
const C = FIRE.counter;

/** Take in the fixes of the last second; forget old ones. */
export function stepFixes(world: World, f: Faction, b: FireBoard): void {
  const from = b.fixAt;
  for (const r of world.batteryReveals) {
    const at = r.until - OPS.batteryRevealSeconds;
    if (at <= from || !world.isHostile(f.id, r.by)) continue;
    b.fixAt = Math.max(b.fixAt, at);
    let best: Fix | null = null;
    for (const x of b.fixes) if (dist(x.p, r.pos) <= C.mergeM && (!best || dist(x.p, r.pos) < dist(best.p, r.pos))) best = x;
    if (!best) { b.fixes.push({ p: { ...r.pos }, n: 1, at, shelledAt: -1e9 }); continue; }
    // (a running mean of the last meanN: a battery that creeps is followed)
    best.n = Math.min(C.meanN, best.n + 1);
    best.p = { x: best.p.x + (r.pos.x - best.p.x) / best.n, z: best.p.z + (r.pos.z - best.p.z) / best.n };
    best.at = at;
  }
  b.fixes = b.fixes.filter((x) => world.time - x.at < C.keepS);
}

/** Half the side of the ground to be shelled round a fix of `n` shots. */
export const fixHalfM = (n: number): number => Math.max(C.minHalfM, OPS.batteryRevealError / Math.sqrt(n));

/** Guns wanted in the forward battery of a side with `n` howitzers. */
export const counterSize = (n: number): number => (n < C.fromHowitzers ? 0 : Math.max(C.guns[0], Math.min(C.guns[1], Math.round(n * C.share))));

const sound = (world: World, f: Faction, s: Sector): boolean => (s.state === 'manned' || s.state === 'stretched') && s.threat === 0 && world.time - s.fellAt > C.calmS
  && !(f.command.defence?.threats ?? []).some((t) => t.confirmedAt > 0 && t.level >= 2 && (t.sectors.includes(s.id) || dist(t.pos, s.standMid) < C.threatM));

/** Must it leave? Later than it would come: a sector in contact is held, one that is outmatched is not. */
const giving = (world: World, f: Faction, s: Sector): boolean => s.state === 'unmanned' || s.threat === 2 || world.time - s.fellAt < C.calmS
  || (f.command.defence?.threats ?? []).some((t) => t.confirmedAt > 0 && t.level >= 3 && (t.sectors.includes(s.id) || dist(t.pos, s.standMid) < C.threatM));

/** Can the crew be seen from the ground in front of the line? */
const hidden = (world: World, s: Sector, q: V2): boolean => {
  const e = shifted(s, s.standMid, C.eyesM);
  return !world.terrain.inBounds(e.x, e.z) || !world.terrain.los(e.x, world.terrain.heightAt(e.x, e.z) + 1.7, e.z, q.x, world.terrain.heightAt(q.x, q.z) + 1.2, q.z);
};

function forwardPost(world: World, f: Faction, b: FireBoard, from: V2, range: number, away: V2 | null): { p: V2; s: Sector } | null {
  let best: { p: V2; s: Sector } | null = null;
  let bs = 0;
  const fixes = b.fixes.filter((x) => !eyesNeeded() || placeSeen(world, f.id, x.p)); // only what may be shelled
  if (fixes.length === 0) return null;
  for (const s of f.command.sectors?.list ?? []) {
    if (!sound(world, f, s)) continue;
    for (const back of C.backM) for (const side of C.sideM) {
      const m = shifted(s, s.standMid, -back);
      const p = standsAt(world, f, { x: m.x - Math.sin(s.facing) * side, z: m.z + Math.cos(s.facing) * side }, null, C.enemyM);
      if (!p || dist(p, from) > C.tripM || (away && dist(p, away) < C.shiftM * 0.8)) continue;
      const reach = fixes.reduce((n, x) => n + (dist(p, x.p) <= range * FIRE.reach ? Math.min(3, x.n) : 0), 0);
      if (reach === 0) continue; // nothing to answer from there: its guns do more where they are
      const score = reach * C.fixWorth + (hidden(world, s, p) ? C.hiddenWorth : 0) - dist(p, from) * C.tripWorth;
      if (!best || score > bs) { bs = score; best = { p, s }; }
    }
  }
  return best;
}

/** Lay the forward battery's post: once a group step (fireMission.formGroup). */
export function layCounter(world: World, f: Faction, b: FireBoard, t: Battery, us: readonly Unit[]): void {
  const now = world.time;
  const range = us[0].primary!.range;
  const mid = { x: us.reduce((n, u) => n + u.pos.x, 0) / us.length, z: us.reduce((n, u) => n + u.pos.z, 0) / us.length };
  const here = t.post ?? mid;
  const s = f.command.sectors?.list.find((x) => x.id === t.sector);
  const go = (p: V2, sector: number | undefined, stance: 'hold' | 'withdraw'): void => {
    t.post = p;
    t.sector = sector;
    t.movedAt = now;
    const aim = b.fixes.length > 0 ? [...b.fixes].sort((x, y) => dist(x.p, p) - dist(y.p, p))[0].p : null;
    const sec = f.command.sectors?.list.find((x) => x.id === sector);
    t.facing = aim ? headingTo(p, aim) : sec?.facing ?? t.facing;
    us.forEach((u, i) => {
      if (!u.intent) return;
      const off = (i - (us.length - 1) / 2) * FIRE.gunGapM;
      const want = { x: p.x - Math.sin(t.facing) * off, z: p.z + Math.cos(t.facing) * off };
      u.intent.goal = world.navFor(u).nearestPassable(want, 40) ?? { ...p };
      u.intent.stance = stance;
      u.intent.facing = t.facing;
      u.salvos = 0;
    });
  };
  // Its sector is no longer held, or enemy ground has come near: back, and wait until it has been calm.
  if (t.sector !== undefined && (!s || giving(world, f, s) || enemyDistance(world, f.id, here) < C.enemyM * 0.6)) {
    const m = missionOf(b, t.mission);
    if (m) m.until = Math.min(m.until, now);
    const home = world.hqPos(f.id);
    const h = headingTo(here, home);
    let p: V2 | null = null;
    for (const k of [1, 0.75, 0.5]) p ??= standsAt(world, f, { x: here.x + Math.cos(h) * C.fallBackM * k, z: here.z + Math.sin(h) * C.fallBackM * k }, null);
    t.calmAt = now + C.calmS;
    go(p ?? here, undefined, 'withdraw');
    return;
  }
  if (now < (t.calmAt ?? 0) || missionOf(b, t.mission)) return;
  const fired = us.reduce((n, u) => Math.max(n, u.salvos), 0) >= C.shiftRounds;
  const near = b.fixes.some((x) => dist(x.p, here) <= range * FIRE.reach);
  const due = t.sector === undefined || fired || (b.fixes.length > 0 && !near && now - t.movedAt >= C.moveS);
  if (!due) return;
  const to = forwardPost(world, f, b, mid, range, fired && t.sector !== undefined ? here : null);
  if (to) go(to.p, to.s.id, 'hold');
}
