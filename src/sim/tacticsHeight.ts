import { standsAt } from './standPoint';
import { TACTICS } from './tacticsTable';
import { artilleryOpticsR, bestObservationSpot, heightAdvantageAt, type ObservationSpot } from './vision';
import { enemyDistance } from './frontai';
import { formationOf } from './formationTable';
import { onTrenchCell } from './navWorks';
import { hostileMask } from './spatial';
import { Ground } from './terrain';
import { visionRules, type VisionRules } from './visionRules';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 high ground for tactics: guns, crews and commanders post on heights that observe; infantry
 * under observed shelling prefers a reverse slope. Height queries come from VISION (vision.ts).
 *
 * The gun posts (gunHeightPost and what belongs to it) have no caller since the crews' own planner went: the batteries
 * of the battle groups are laid without regard to height (groups/groupFires.ts layPost; docs/CUTOVER_6.md, the list of
 * behaviours without a counterpart). Kept until that is decided.
 */

export { heightAdvantageAt, bestObservationSpot } from './vision';
export type { ObservationSpot } from './vision';

const SPOT: ObservationSpot = { x: 0, z: 0, advantage: 0, mul: 1 };

/**
 * Observation post for `u` within `leash` of `want`: the best height there if it reaches
 * obsMinAdvantageM and the unit can stand on it, else `want`.
 */
export function observationPost(world: World, u: Unit, want: V2, leash: number): V2 {
  if (leash <= 0) return want;
  const s = bestObservationSpot(world, want, leash, undefined, SPOT); // VISION's default look radius
  return acceptSpot(world, u, want, s, TACTICS.obsMinAdvantageM);
}

/**
 * Howitzer / mortar post: the best height within `leash`, measured over the crew's optics ring, and
 * only one that clears VISION's artillery rule (rules.vision.artillery.min_advantage_m): from there
 * the crew observes for every battery of the faction (visionArtillery). Else `want`.
 */
export function gunObservationPost(world: World, u: Unit, want: V2, leash: number): V2 {
  const v = visionRules(world.data.rules);
  const optics = v.artillery.optics_m[u.def.id] ?? 0;
  if (leash <= 0 || optics <= 0) return want;
  const s = bestObservationSpot(world, want, leash, optics, SPOT);
  if (artilleryOpticsR(v, u.def.id, s.advantage) <= 0) return want;
  return acceptSpot(world, u, want, s, v.artillery.min_advantage_m);
}

function acceptSpot(world: World, u: Unit, want: V2, s: ObservationSpot, minAdv: number): V2 {
  if (s.advantage < minAdv || world.terrain.buildingH(s.x, s.z) > 0) return want;
  const p = { x: s.x, z: s.z };
  return world.navFor(u).passable(p) ? p : want;
}

/** Ground toward `threat` rises at least crestM above p within crestLookM: p is masked from it. */
export function reverseSlope(world: World, p: V2, threat: V2): boolean {
  const t = world.terrain;
  const l = Math.max(1, dist(p, threat));
  const ux = (threat.x - p.x) / l;
  const uz = (threat.z - p.z) / l;
  const h = t.heightAt(p.x, p.z);
  for (let s = 10; s <= TACTICS.crestLookM; s += 10) {
    if (t.heightAt(p.x + ux * s, p.z + uz * s) >= h + TACTICS.crestM) return true;
  }
  return false;
}

/** Nearest reverse-slope spot to `around` within reverseSlopeR (passable, no house), or null. */
export function reverseSlopeSpot(world: World, u: Unit, around: V2, threat: V2): V2 | null {
  const t = world.terrain;
  const r = TACTICS.reverseSlopeR;
  const step = 10;
  let best: V2 | null = null;
  let bd = Infinity;
  for (let dx = -r; dx <= r; dx += step) {
    for (let dz = -r; dz <= r; dz += step) {
      const d = Math.hypot(dx, dz);
      if (d > r || d >= bd) continue;
      const p = { x: around.x + dx, z: around.z + dz };
      if (!t.inBounds(p.x, p.z) || t.buildingH(p.x, p.z) > 0 || !reverseSlope(world, p, threat) || !world.navFor(u).passable(p)) continue;
      bd = d;
      best = p;
    }
  }
  return best;
}

/**
 * 5.1 wide gun posts: a howitzer / mortar crew posts on the best height behind the front that
 * clears VISION's optics rule (rules.vision.artillery.min_advantage_m over its optics ring; optics
 * graded by optics_curve), so it observes for every battery. Searched over TACTICS.gunWideR around
 * the usual post; the post is never nearer enemy ground than the usual post + gunCloserM, reaches the
 * enemy mass no worse than the usual post does (within range x gunInRangeK when the usual post is),
 * stands on the crew's nav (no road, no trench band, no house, no water) and a gun gap away from
 * other guns' posts.
 *
 * Tactics round 2 (probe: posts lived a median 13-45 s, most walks ended with the post dropped):
 * a post is kept while it still reaches the enemy mass or enemy-held ground (keepPost) and the
 * enemy has not closed gunRepostM / 2 on it; the fight point jumping between hot spots no longer
 * re-posts. "No height" is re-searched every gunRetryS.
 */
interface GunPost { anchor: V2; post: V2 | null; at: number; enemyD: number }
const gunPosts = new WeakMap<Unit, GunPost>();
interface Reg { owner: number; x: number; z: number }
const gunRegs = new WeakMap<World, Map<number, Reg>>();

function regOf(world: World): Map<number, Reg> {
  let m = gunRegs.get(world);
  if (!m) gunRegs.set(world, (m = new Map()));
  return m;
}

/** Another friendly gun's post (or a friendly gun) within the gun formation gap of p. */
function gunNear(world: World, u: Unit, p: V2, gap: number): boolean {
  for (const [id, r] of regOf(world)) {
    if (id !== u.id && r.owner === u.owner && (r.x - p.x) ** 2 + (r.z - p.z) ** 2 < gap * gap && world.unitAlive(id)) return true;
  }
  return world.spatial.findOwner(p.x, p.z, gap, 1 << u.owner, (o) => o.id !== u.id && o.hp > 0 && (o.def.id === 'howitzer' || o.def.id === 'mortar')) !== null;
}

/** Probe-only rejection counters for the wide search (read by .probe scripts; never read by the sim). */
export const GUN_POST_DIAG: Record<string, number> = {};
/** Probe-only: per-gun outcome of the last wide-post decision (why it has no post). Never read by the sim. */
export const GUN_WHY = new WeakMap<Unit, string>();
/** Per-search rejection tally (scratch, reset by each wide search). */
let tally: Record<string, number> | null = null;
/** Probe scratch: the last rejection, and the rejection of the best-scoring refused spot of this search. */
let lastRej = '';
let bestRej = '';
const rej = (k: string): false => {
  GUN_POST_DIAG[k] = (GUN_POST_DIAG[k] ?? 0) + 1;
  lastRej = k;
  if (tally) tally[k] = (tally[k] ?? 0) + 1;
  return false;
};
function noteRefused(score: number): void {
  if (!tally || score <= (tally.bestScore ?? -Infinity)) return;
  tally.bestScore = score;
  bestRej = lastRej;
}

/** Dominant reason a wide search found nothing, in check order (range, closer, stand, gap). */
function noneWhy(t: Record<string, number>): string {
  return t.qualifying ? `none:best.${bestRej}` : 'none:noHeightInR';
}

/** Ground a gun may stand on: in bounds, no house, water (ford), road or trench band, on the crew's own connected ground (standPoint.ts). */
function standable(world: World, u: Unit, p: V2): boolean {
  const t = world.terrain;
  if (!t.inBounds(p.x, p.z) || t.buildingH(p.x, p.z) > 0) return rej('bounds/house');
  const g = t.groundAt(p.x, p.z);
  if (g === Ground.Water || g === Ground.Ford || g === Ground.Road || onTrenchCell(t, p)) return rej('water/road/trench');
  // 6.0: the one answer to "can it stand there, and get there from where it is" (standPoint.ts): a top cut off by its
  // own slopes is passable and unreachable, and the gun stopped on the nearest ground below it.
  return standsAt(world, u, p) || rej('nav');
}

function postOk(world: World, u: Unit, p: V2, enemy: V2, reach: number, floor: Floor, gap: number): boolean {
  if (dist(p, enemy) > reach) return rej('range');
  if (!nearOk(world, u, p, floor, '')) return false;
  if (!standable(world, u, p)) return false;
  return !gunNear(world, u, p, gap) || rej('gap');
}

/**
 * Round 3 (owner decision): A/B switch for nearer heights (scripts and tests only). On: the types in
 * TACTICS.gunNearUnits may post nearer the enemy than the usual post - gunCloserM, down to
 * gunNearGroundM from enemy ground and out of direct-fire reach of known enemies (directThreat), and
 * leave the post when a known enemy closes in (keepPost). Off: the round 2 floor.
 */
export const GUN_NEAR_AB = { on: false };
const nearOn = (u: Unit): boolean => GUN_NEAR_AB.on && TACTICS.gunNearUnits.includes(u.def.id);

/** A known live direct-fire enemy (not a ballistic gun) with p inside its range + margin. */
export function directThreat(world: World, u: Unit, p: V2, margin: number): boolean {
  const r = TACTICS.gunDirectMaxM + margin;
  const hit = world.spatial.findOwner(p.x, p.z, r, hostileMask(world, u.owner), (o) => {
    const w = o.primary;
    return o.hp > 0 && !!w && w.fireMode !== 'ballistic' && dist(o.pos, p) <= w.range + margin && world.knows(u.owner, o);
  });
  return hit !== null;
}

/**
 * Enemy-ground floors of a post: `old` = gunCloserM nearer than the usual post (round 2); `min` = the
 * floor applied: nearer heights go down to gunNearGroundM (never stricter than `old`).
 */
interface Floor { min: number; old: number }
function enemyFloor(world: World, u: Unit, base: V2): Floor {
  if (!world.frontInfo[u.owner]) return { min: -Infinity, old: -Infinity };
  const old = enemyDistance(world, u.owner, base) - TACTICS.gunCloserM;
  return { min: nearOn(u) ? Math.min(old, TACTICS.gunNearGroundM) : old, old };
}

/**
 * p clears the enemy-ground floor and, for nearer-height types, direct-fire reach of known enemies
 * (directThreat): range + gunNearMarginM for a spot nearer than the round 2 floor, range +
 * gunLeaveMarginM for any other (keepPost leaves a post inside that at once: r3c soak, posts lived 2-4 s).
 */
function nearOk(world: World, u: Unit, p: V2, f: Floor, pre: string): boolean {
  const ed = world.frontInfo[u.owner] ? enemyDistance(world, u.owner, p) : Infinity;
  if (ed < f.min) return rej(`${pre}closer`);
  if (!nearOn(u)) return true;
  const margin = ed < f.old ? TACTICS.gunNearMarginM : TACTICS.gunLeaveMarginM;
  return !directThreat(world, u, p, margin) || rej(`${pre}danger`);
}

/** Round 3: a spot at or above the optics curve's second point (6 m: the knee where the factor passes 1) scores gunKneeBonusM extra. */
function kneeBonus(v: VisionRules, adv: number): number {
  const knee = v.artillery.optics_curve[1]?.[0] ?? Infinity;
  return GUN_NEAR_AB.on && adv >= knee ? TACTICS.gunKneeBonusM : 0;
}

/**
 * Nearer-height score terms: coming nearer enemy ground than the usual post costs 1 m of advantage per
 * gunNearPerM; a reverse slope toward the enemy earns gunRevSlopeBonusM. Zero for other gun types.
 */
function nearScore(world: World, u: Unit, p: V2, enemy: V2, baseD: number): number {
  if (!nearOn(u)) return 0;
  const closer = world.frontInfo[u.owner] ? Math.max(0, baseD - enemyDistance(world, u.owner, p)) : 0;
  return -closer / TACTICS.gunNearPerM + (reverseSlope(world, p, enemy) ? TACTICS.gunRevSlopeBonusM : 0);
}

/** Search centre: the usual post; for a mortar (short range) mortarSearchFwdM nearer the enemy. */
function searchCentre(u: Unit, base: V2, enemy: V2): V2 {
  if (u.def.id !== 'mortar') return base;
  const l = Math.max(1, dist(base, enemy));
  const k = Math.min(TACTICS.mortarSearchFwdM, l * 0.5) / l;
  return { x: base.x + (enemy.x - base.x) * k, z: base.z + (enemy.z - base.z) * k };
}

/**
 * How far from `enemy` a height post may stand: range x gunInRangeK, or as far as the usual post when
 * that is already farther (it was pulled back to safe ground); holding (no fight, `enemy` = the
 * front point) adds gunHoldBackM, since a post a little farther back costs nothing there.
 */
export function gunReach(range: number, base: V2, enemy: V2, holding: boolean): number {
  const d = dist(base, enemy) + (holding ? TACTICS.gunHoldBackM : 0);
  return Math.max(range * TACTICS.gunInRangeK, d);
}

/** Score penalty of a post beyond range x gunInRangeK: larger than any height difference (advantage is capped at 25). */
const OUT_OF_RANGE_PENALTY = 30;

/** Best qualifying height around `base`, or null (no spot clears the optics rule). */
function searchGunPost(world: World, u: Unit, base: V2, enemy: V2, reach: number): V2 | null {
  const inRange = (u.primary?.range ?? 300) * TACTICS.gunInRangeK;
  const v = visionRules(world.data.rules);
  const optics = v.artillery.optics_m[u.def.id] ?? 0;
  if (optics <= 0) return null;
  const floor = enemyFloor(world, u, base);
  const baseD = world.frontInfo[u.owner] ? enemyDistance(world, u.owner, base) : 0;
  const gap = formationOf(u).minGapM;
  const R = TACTICS.gunWideR;
  const c = searchCentre(u, base, enemy);
  const step = TACTICS.gunWideStepM;
  let best: V2 | null = null;
  let bs = -Infinity;
  for (let dx = -R; dx <= R; dx += step) {
    for (let dz = -R; dz <= R; dz += step) {
      const d = Math.hypot(dx, dz);
      if (d > R) continue;
      const p = { x: c.x + dx, z: c.z + dz };
      const adv = heightAdvantageAt(world, p.x, p.z, optics);
      if (artilleryOpticsR(v, u.def.id, adv) <= 0) continue;
      GUN_POST_DIAG.qualifying = (GUN_POST_DIAG.qualifying ?? 0) + 1;
      if (tally) tally.qualifying = (tally.qualifying ?? 0) + 1;
      // Higher is better (up to the optics cap), nearer the usual post breaks ties; a spot in range of
      // the enemy mass always beats one beyond it (reach may exceed range when the usual post does).
      const score = Math.min(adv, 25) - d / 100 - (dist(p, enemy) > inRange ? OUT_OF_RANGE_PENALTY : 0) + nearScore(world, u, p, enemy, baseD) + kneeBonus(v, adv);
      if (score <= bs) continue;
      if (!postOk(world, u, p, enemy, reach, floor, gap)) {
        noteRefused(score);
        continue;
      }
      bs = score;
      best = p;
    }
  }
  return best;
}

/**
 * Keep the current entry. A post: while the enemy has not closed gunRepostM / 2 on it, and it still
 * reaches the enemy mass (reach x gunKeepRangeK) or enemy-held ground (range x gunKeepRangeK: the
 * front's fight point jitters between hot spots, the enemy's ground does not), or for
 * gunPostMinHoldS whatever happens. "None": until gunRetryS passed or the fight point moved gunRepostM.
 */
function keepPost(world: World, u: Unit, m: GunPost, enemy: V2, anchor: V2, reach: number): boolean {
  if (!m.post) return world.time - m.at < TACTICS.gunRetryS && dist(m.anchor, anchor) <= TACTICS.gunRepostM;
  const fi = world.frontInfo[u.owner];
  const ed = fi ? enemyDistance(world, u.owner, m.post) : 0;
  if (fi && ed < m.enemyD - TACTICS.gunRepostM / 2) return rej('repost.enemyNear');
  if (nearOn(u) && directThreat(world, u, m.post, TACTICS.gunLeaveMarginM)) return rej('repost.danger');
  if (world.time - m.at < TACTICS.gunPostMinHoldS || dist(m.post, enemy) <= reach * TACTICS.gunKeepRangeK) return true;
  return (fi !== undefined && ed <= (u.primary?.range ?? 300) * TACTICS.gunKeepRangeK) || rej('repost.range');
}

/**
 * Wide height post for a gun (crewai.gunPost, behaviorCrew.thinkArtillery): `base` = the usual post,
 * `enemy` = the enemy mass it must reach (holding: the front point), `anchor` = the front's fight
 * point (a "no height" answer is re-searched when it moved gunRepostM). Null = no height: keep the usual post.
 */
export function gunHeightPost(world: World, u: Unit, base: V2, enemy: V2, anchor: V2, holding = false): V2 | null {
  const reach = gunReach(u.primary?.range ?? 300, base, enemy, holding);
  const m = gunPosts.get(u);
  tally = {};
  const kept = m !== undefined && keepPost(world, u, m, enemy, anchor, reach);
  if (m && kept) {
    tally = null;
    return m.post;
  }
  const dropped = m?.post ? Object.keys(tally).find((k) => k.startsWith('repost.')) ?? '' : '';
  tally = {};
  bestRej = '';
  const post = searchGunPost(world, u, base, enemy, reach);
  GUN_WHY.set(u, post ? `found${dropped ? '<' + dropped : ''}` : `${noneWhy(tally)}${dropped ? '<' + dropped : ''}`);
  tally = null;
  GUN_POST_DIAG[post ? 'search.found' : 'search.none'] = (GUN_POST_DIAG[post ? 'search.found' : 'search.none'] ?? 0) + 1;
  setPost(world, u, { x: anchor.x, z: anchor.z }, post);
  return post;
}

function setPost(world: World, u: Unit, anchor: V2, post: V2 | null): void {
  const enemyD = post && world.frontInfo[u.owner] ? enemyDistance(world, u.owner, post) : 0;
  gunPosts.set(u, { anchor, post, at: world.time, enemyD });
  const reg = regOf(world);
  if (post) reg.set(u.id, { owner: u.owner, x: post.x, z: post.z });
  else reg.delete(u.id);
}

/**
 * Best spot within [minR, maxR] of `p` (8 bearings x 3 radii, plus p itself when minR is 0) that
 * still gives this crew optics and that it can stand on, a gun gap from other guns; null if none.
 * Used when the crew must move off its height (shoot-and-scoot, displacement under fire).
 */
export function gunHeightNear(world: World, u: Unit, p: V2, minR: number, maxR: number): V2 | null {
  const v = visionRules(world.data.rules);
  const optics = v.artillery.optics_m[u.def.id] ?? 0;
  if (optics <= 0) return null;
  const gap = formationOf(u).minGapM;
  let best: V2 | null = null;
  let ba = -Infinity;
  for (let k = minR > 0 ? 0 : -1; k < 24; k++) {
    const r = k < 0 ? 0 : minR + ((maxR - minR) * (k % 3)) / 2;
    const a = k < 0 ? 0 : (Math.floor(k / 3) * Math.PI) / 4 + (k % 3) * 0.26;
    const q = { x: p.x + Math.cos(a) * r, z: p.z + Math.sin(a) * r };
    const adv = heightAdvantageAt(world, q.x, q.z, optics);
    if (adv <= ba || artilleryOpticsR(v, u.def.id, adv) <= 0 || !standable(world, u, q) || gunNear(world, u, q, gap)) continue;
    ba = adv;
    best = q;
  }
  return best;
}

/**
 * Round 2 local height (probe: engaged guns fire from where they found a target, 400-650 m from a
 * wide post they never reach). Best spot within gunLocalR of the gun that gives optics, keeps
 * `target` within range (or, failing that, some known enemy within range x gunInRangeK:
 * gunEnemyInReach), is at most gunCloserM nearer enemy ground than where the gun stands (the wide
 * search's rule; enemy distance comes in 32 m cells), and is
 * standable a gun gap from other guns; scored by height minus walk (d / gunLocalWalkPerM). Searched at
 * most once per gunRetryS per gun (null in between).
 */
export function gunLocalHeight(world: World, u: Unit, target: V2): V2 | null {
  const v = visionRules(world.data.rules);
  const optics = v.artillery.optics_m[u.def.id] ?? 0;
  if (optics <= 0 || world.time < (localNext.get(u) ?? -Infinity)) return null;
  localNext.set(u, world.time + TACTICS.gunRetryS);
  const range = u.primary?.range ?? 300;
  const fi = world.frontInfo[u.owner];
  const floor = enemyFloor(world, u, u.pos);
  const hereD = fi ? enemyDistance(world, u.owner, u.pos) : 0;
  const gap = formationOf(u).minGapM;
  const R = TACTICS.gunLocalR;
  const step = TACTICS.gunLocalStepM;
  let best: V2 | null = null;
  let bs = -Infinity;
  for (let dx = -R; dx <= R; dx += step) {
    for (let dz = -R; dz <= R; dz += step) {
      const d = Math.hypot(dx, dz);
      if (d > R) continue;
      const p = { x: u.pos.x + dx, z: u.pos.z + dz };
      const adv = heightAdvantageAt(world, p.x, p.z, optics);
      if (artilleryOpticsR(v, u.def.id, adv) <= 0) continue;
      const score = Math.min(adv, 25) - d / TACTICS.gunLocalWalkPerM + nearScore(world, u, p, target, hereD) + kneeBonus(v, adv);
      if (score <= bs) continue;
      if (dist(p, target) > range && !gunEnemyInReach(world, u, p)) { rej(`local.range.${u.def.id}`); continue; }
      if (!nearOk(world, u, p, floor, `local.${u.def.id}.`)) continue;
      if (!standable(world, u, p) || gunNear(world, u, p, gap)) { rej(`local.stand/gap.${u.def.id}`); continue; }
      bs = score;
      best = p;
    }
  }
  rej(best ? `local.found.${u.def.id}` : `local.none.${u.def.id}`);
  return best;
}
const localNext = new WeakMap<Unit, number>();

/**
 * Round 3b (lead option b): A/B switch for the setup height (scripts and tests only): a packed gun of
 * TACTICS.gunSetupUnits about to set up walks to a >= knee spot first (tacticsCrew.toSetupHeight).
 */
export const GUN_SETUP_AB = { on: true };
const setupNext = new WeakMap<Unit, number>();

/** The optics curve's knee (its second point, 6 m): from here the factor passes 1. */
export function opticsKnee(world: World): number {
  return visionRules(world.data.rules).artillery.optics_curve[1]?.[0] ?? Infinity;
}

/**
 * Setup height: the best spot within gunSetupR of the gun at or above the optics knee that keeps
 * `target` within range x gunInRangeK, is at least gunNearGroundM from enemy ground, outside every known
 * direct-fire enemy's range + gunNearMarginM, standable and a gun gap from other guns; scored by height
 * minus walk (d / gunLocalWalkPerM). At most one search per gunRetryS per gun (null in between).
 */
export function gunSetupHeight(world: World, u: Unit, target: V2): V2 | null {
  const optics = visionRules(world.data.rules).artillery.optics_m[u.def.id] ?? 0;
  if (optics <= 0 || world.time < (setupNext.get(u) ?? -Infinity)) return null;
  setupNext.set(u, world.time + TACTICS.gunRetryS);
  const knee = opticsKnee(world);
  const reach = (u.primary?.range ?? 300) * TACTICS.gunInRangeK;
  const gap = formationOf(u).minGapM;
  const R = TACTICS.gunSetupR;
  let best: V2 | null = null;
  let bs = -Infinity;
  for (let dx = -R; dx <= R; dx += TACTICS.gunSetupStepM) {
    for (let dz = -R; dz <= R; dz += TACTICS.gunSetupStepM) {
      const d = Math.hypot(dx, dz);
      const p = { x: u.pos.x + dx, z: u.pos.z + dz };
      if (d > R || dist(p, target) > reach) continue;
      const adv = heightAdvantageAt(world, p.x, p.z, optics);
      const score = Math.min(adv, 25) - d / TACTICS.gunLocalWalkPerM;
      if (adv < knee || score <= bs || !setupSafe(world, u, p)) continue;
      if (!standable(world, u, p) || gunNear(world, u, p, gap)) continue;
      bs = score;
      best = p;
    }
  }
  rej(best ? `setup.found.${u.def.id}` : `setup.none.${u.def.id}`);
  return best;
}

function setupSafe(world: World, u: Unit, p: V2): boolean {
  if (world.frontInfo[u.owner] && enemyDistance(world, u.owner, p) < TACTICS.gunNearGroundM) return rej('setup.closer');
  return !directThreat(world, u, p, TACTICS.gunNearMarginM) || rej('setup.danger');
}

/** A known live enemy within range x gunInRangeK of p (the gun would have something to shoot from there). */
export function gunEnemyInReach(world: World, u: Unit, p: V2): boolean {
  const r = (u.primary?.range ?? 300) * TACTICS.gunInRangeK;
  return world.spatial.findOwner(p.x, p.z, r, hostileMask(world, u.owner), (o) => o.hp > 0 && world.knows(u.owner, o)) !== null;
}

/** Make `p` the gun's height post (a local height it walks to): kept by the usual rules from now. */
export function adoptGunPost(world: World, u: Unit, p: V2): void {
  setPost(world, u, { x: p.x, z: p.z }, { x: p.x, z: p.z });
}

/** The crew moved off its post on purpose (tacticsCrew displacement, shoot-and-scoot): its height post moves with it. */
export function shiftGunPost(world: World, u: Unit, p: V2): void {
  const m = gunPosts.get(u);
  if (!m || !m.post) return;
  m.post = { x: p.x, z: p.z };
  regOf(world).set(u.id, { owner: u.owner, x: p.x, z: p.z });
}

/** The gun's current height post (null: none found, undefined: never asked). For probes and tests. */
export const gunPostOf = (u: Unit): V2 | null | undefined => gunPosts.get(u)?.post;
