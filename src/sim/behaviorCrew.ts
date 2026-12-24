import { selectTarget, hasIndirectSolution } from './combat';
import { FORT } from './config';
import { MOVE_CONTRACT_AB } from './goalTable';
import { moveTo, stop } from './movement';
import { standPoint } from './standPoint';
import { commanderPost } from './fronts';
import { boundLine } from './frontref';
import { hostileMask } from './spatial';
import { trySpend } from './economy';
import { availableM } from './production';
import { thinkBridgeBuilder } from './engineering';
import { enemyDistance, safeRear } from './frontai';
import { EAGER, eagerOn, stormOn } from './strategyai';
import { betterSpot, crewStand, holdsGun, mayWait, noteTarget, sightedTarget } from './crewHold';
import { crewPost, gunPost, holdAfterFire, shiftPost } from './crewai';
import { behind, homeFor, siegeDig, slotCover, spread } from './behaviorUtil';
import { crewReact, setupHeightFor, toLocalHeight, toSetupHeight, walkToHeight } from './tacticsCrew';
import { adoptGunPost, gunHeightNear, gunHeightPost, gunLocalHeight, gunPostOf } from './tacticsHeight';
import { sense } from './tacticsSense';
import { atHoldsFire } from './tacticsThreat';
import { waitsForSide } from './armourFacing';
import { hidden } from './rocketTeam';
import { thinkFireGun } from './fireMission';
import { gunStay } from './artilleryAim';
import { MORTAR_POST, mortarPost, workInReach } from './mortarPost';
import { TACTICS_AB } from './tacticsUnit';
import { observationPost } from './tacticsHeight';
import { LADDER_AB } from './squadTable';
import { TACTICS } from './tacticsTable';
import type { Front, Unit } from './types';
import { dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/** Per-type executors for guns, crews, recon, front commanders and engineers (split out of behavior.ts). */

export function thinkArtillery(world: World, u: Unit, s: Front): void {
  if (thinkFireGun(world, u)) return; // 6.0 stage E: a gun of the HQ's artillery group (fireMission.ts)
  const w = u.primary!;
  const how = u.def.id === 'howitzer';
  // Round 2: guns sat 0.55–0.6 × range behind the line and ≥300 / 180 m from enemy ground, so the
  // nearest enemy was out of range 40–80 % of the time; deploy closer (still inside our ground).
  const ratio = eagerOn() ? (how ? EAGER.howitzerBack : EAGER.mortarBack) : how ? 0.55 : 0.6;
  const safe = eagerOn() ? (how ? EAGER.howitzerSafe : EAGER.mortarSafe) : how ? 300 : 180;
  const want0 = behind(world, u, s.front, homeFor(world, u), w.range * ratio);
  // Guns stay inside friendly territory, well clear of enemy-held ground.
  // Round 4: deploy within range of the group's fight / the besieged capital, and keep the post (crewai.ts).
  const hot = (s.op === 'siege' && dist(u.pos, s.targetPos) < MORTAR_POST.siegeM ? null : mortarPost(world, u, homeFor(world, u), safe)) ?? (stormOn() ? gunPost(world, u, s, safe) : null);
  const usual = hot ?? safeRear(world, u.owner, want0, homeFor(world, u), safe);
  // 5.1: no fight to deploy on (holding front): still take a height post near the line-based post (tacticsHeight).
  const post = hot ?? (TACTICS_AB.on ? gunHeightPost(world, u, usual, s.front, s.front, true) : null);
  const want = post ?? usual;
  const off = post ? { x: 0, z: 0 } : spread(u, 20);
  const pos = { x: want.x + off.x, z: want.z + off.z };
  // 5.1: shelled → displace sideways (tacticsCrew).
  if (TACTICS_AB.on && !LADDER_AB.on && crewReact(world, u, s, sense(world, u))) {
    u.targetId = null;
    return;
  }
  selectTarget(world, u, s.targetPos);
  const t = world.unitAlive(u.targetId);
  if (stormOn() && !t && !u.moving && holdAfterFire(world, u, true)) {
    u.status = 'status.covering';
    return;
  }
  // 6.0: somebody seen in range and nobody worth a shell yet: a mortar waits set up (mortarPost.ts).
  if (!t && workInReach(world, u)) {
    stop(u);
    u.status = 'status.covering';
    return;
  }
  // 5.1: walk to the height post before setting up (tacticsCrew.walkToHeight); round 2: a gun set up
  // off a near height post (gunSetWalkMaxM) with nothing to shoot packs and goes too (it used to stay
  // where it first set up; a longer walk would cost the battery its fire between targets).
  // 6.0: with a target a mortar crew does not walk past `stay.walkM` for it (artilleryAim.ts).
  const stay = gunStay(u);
  const height = gunPostOf(u);
  const walks = !t || !height || dist(u.pos, height) <= stay.walkM;
  if (TACTICS_AB.on && walks && (u.setup !== 'set' || (!t && setNearPost(u))) && walkToHeight(world, u, t)) return;
  // Shoot and scoot: after a few salvos the battery relocates (it has been sound-ranged).
  if (u.salvos >= stay.salvos && u.setup === 'set') {
    u.salvos = 0;
    moveTo(world, u, scootTo(world, u, pos, t));
    u.status = 'status.relocating';
    return;
  }
  // Stay put while we have a legal target; otherwise reposition. Round 2: a gun that has a target
  // where it stands fires from there unless enemy ground is too close (it used to keep walking).
  const fireHere = eagerOn() && !!t && enemyDistance(world, u.owner, u.pos) >= safe * 0.6;
  if (t && (dist(u.pos, pos) < 140 || fireHere)) {
    // Round 2: before setting up here, a short walk to a local height that keeps the target in range;
    // round 3b: first a >= 6 m spot within gunSetupR when there is one (tacticsCrew.toSetupHeight).
    if (TACTICS_AB.on && u.setup === 'packed' && stay.walkM > TACTICS.gunLocalR && (toSetupHeight(world, u, t) || toLocalHeight(world, u, t))) return;
    if (u.setup !== 'set' && !u.moving) stop(u);
    if (!hasIndirectSolution(world, u, w, t.pos)) u.status = 'status.noArc';
    else u.status = 'status.firing';
    stop(u);
    return;
  }
  u.status = 'status.positioning';
  if (dist(u.pos, pos) > 25) moveTo(world, u, pos);
  else stop(u);
}

/** A set gun's height post is within TACTICS.gunSetWalkMaxM. */
function setNearPost(u: Unit): boolean {
  const h = gunPostOf(u);
  return !!h && dist(u.pos, h) <= TACTICS.gunSetWalkMaxM;
}

/**
 * Shoot-and-scoot destination: 80 m from the post on a bearing from vseed + time; round 2: a gun on
 * its height post scoots along the height instead (tacticsHeight.gunHeightNear), and the post moves
 * with it, so it keeps observing (it used to scoot off the hill and lose its optics); a gun firing
 * without optics scoots to a local height that keeps its target in range when there is one (round 3b:
 * first a >= 6 m spot within gunSetupR when the gun stands below the knee).
 */
function scootTo(world: World, u: Unit, pos: V2, t: Unit | null): V2 {
  const h = TACTICS_AB.on ? gunPostOf(u) : null;
  if (h && dist(u.pos, h) <= TACTICS.gunOnPostM * 2) {
    const q = gunHeightNear(world, u, h, TACTICS.gunScootMinM, TACTICS.gunScootMaxM);
    if (q) {
      shiftPost(world, u, q);
      return q;
    }
  } else if (TACTICS_AB.on && t) {
    // Round 3b: a >= 6 m spot within gunSetupR first (tacticsCrew.setupHeightFor), else a local height.
    const q = setupHeightFor(world, u, t) ?? gunLocalHeight(world, u, t.pos);
    if (q && dist(q, u.pos) >= TACTICS.gunScootMinM) {
      adoptGunPost(world, u, q);
      return q;
    }
  }
  const a = ((u.vseed + Math.floor(world.time)) % 628) / 100;
  return { x: pos.x + Math.cos(a) * 80, z: pos.z + Math.sin(a) * 80 };
}

export function thinkCrewWeapon(world: World, u: Unit, s: Front): void {
  const back = u.def.id === 'mg' ? 45 : u.def.id === 'at_gun' ? 60 : 130;
  const front = s.front;
  const slot = s.slots[u.id];
  // Round 4: on the axis of the group's fight, inside range of the enemy mass (crewai.ts).
  // 2.1: on a binding line order the crew takes its slot on the ordered line.
  // 6.0: a mission's crew stands where its mission says, or at the place near by it took itself (crewHold.crewStand).
  const hot = stormOn() && !boundLine(s) ? crewPost(world, u, s) : null;
  const post = crewStand(u, hot) ?? hot;
  const want = post ?? slot ?? behind(world, u, front, homeFor(world, u), back);
  const off = post || slot ? { x: 0, z: 0 } : spread(u, 25);
  const pos = { x: want.x + off.x, z: want.z + off.z };
  const sn = TACTICS_AB.on ? sense(world, u) : null;
  // 5.1: shelled → displace sideways (tacticsCrew).
  if (sn && !LADDER_AB.on && crewReact(world, u, s, sn)) {
    u.targetId = null;
    return;
  }
  selectTarget(world, u, s.targetPos);
  const t = sightedTarget(world, u, world.unitAlive(u.targetId)); // 6.0: a packed crew sets up for an enemy it sees (crewHold.ts)
  u.targetId = t ? t.id : null;
  if (t) noteTarget(world, u);
  // 5.1: an AT gun holds fire until the shot is worth giving the gun away (tacticsThreat.atHoldsFire).
  if (sn && t && ((atHoldsFire(u, t, sn.tank !== null) && mayWait(hidden(world, u), sn.underFire)) || (u.setup === 'set' && hidden(world, u) && waitsForSide(world, u, t, sn.underFire)))) { // stage E: or, set up and hidden, waits for a side shot (armourFacing.ts)
    u.targetId = null;
    stop(u);
    u.status = 'status.holdFire';
    return;
  }
  if (stormOn() && !t && !u.moving && holdAfterFire(world, u, false)) {
    if (u.setup === 'set') u.turret = u.intent?.facing ?? s.facing; // (6.0: a mission's gun faces as its mission says)
    u.status = 'status.covering';
    return;
  }
  if (t && u.setup === 'set') {
    u.status = 'status.firing';
    stop(u);
    return;
  }
  // 6.0: enemies in range and none in sight: a few metres to where the gun sees them (crewHold.ts).
  const spot = t ? null : betterSpot(world, u);
  if (spot) {
    shiftPost(world, u, spot);
    moveTo(world, u, spot);
    u.status = 'status.positioning';
    return;
  }
  // 6.0: it does not leave the gun it has just set up because the target is out of sight for a moment (crewHold.ts).
  if (!t && holdsGun(world, u)) {
    stop(u);
    u.status = u.setup === 'set' ? 'status.covering' : 'status.settingUp';
    return;
  }
  // Has a target but packed: set up here instead of walking into fire.
  if (t && dist(u.pos, t.pos) < (u.primary?.range ?? 100) * 0.95) {
    stop(u);
    u.status = 'status.settingUp';
    return;
  }
  if (dist(u.pos, pos) > 20) {
    u.status = 'status.positioning';
    moveTo(world, u, pos);
  } else {
    stop(u);
    if (u.setup === 'set') u.turret = u.intent?.facing ?? s.facing; // (6.0: a mission's gun faces as its mission says)
    u.status = u.setup === 'set' ? 'status.covering' : 'status.settingUp';
  }
}

/** A place at `p` to step back to, or the way out of town when there is none. */
function awayPlace(world: World, u: Unit, p: V2, exit: V2): V2 {
  if (!MOVE_CONTRACT_AB.stand) return world.navFor(u).nearestPassable(p, 40) ?? exit;
  const s = standPoint(world, u, p);
  return s.verdict === 'unreachable' ? exit : s.point;
}

export function thinkRecon(world: World, u: Unit, s: Front): void {
  selectTarget(world, u, s.targetPos);
  const threatNear = world.spatial.query(u.pos.x, u.pos.z, 110).some((o) => o.hp > 0 && world.isHostile(u.owner, o.owner) && world.knows(u.owner, o));
  const obs = behind(world, u, s.front, homeFor(world, u), threatNear ? 140 : 40);
  const off = spread(u, 30);
  const pos = { x: obs.x + off.x, z: obs.z + off.z };
  // Cover search cached until the observation post moves (2.0 profile: recon was 3.8 % of sim CPU).
  moveTo(world, u, slotCover(world, u, pos, s.targetPos));
  u.status = 'status.observing';
}

/**
 * 2.0 front commander: posts at the nearest own settlement behind its front (town or city
 * preferred) and stays there; it fights only in self-defence. Losing it costs the front its
 * cohesion for a while (fronts.leaderless), so it is a target worth protecting.
 */
/**
 * Front commander (COMMAND_V2 §4): walks to its post (fronts.commanderPost — an own uncontested
 * town near the line, or behind a front that advanced past our towns), takes cover there, and
 * fights only in self-defence: armed enemies within `withdrawM` make it step back away from them,
 * toward the capital, wherever it is.
 */
export function thinkCommander(world: World, u: Unit, s: Front): void {
  const f = world.factions[u.owner];
  const post = commanderPost(world, f, s);
  const off = spread(u, 14);
  const want = { x: post.x + off.x, z: post.z + off.z };
  // Hysteresis: once stepping back it keeps clear of the enemy by a wider margin, else it walked
  // back toward a post beyond the enemy, re-entered 160 m and turned again every second (2.2 soak:
  // commanders 'stuck' for minutes on the edge of the radius).
  const withdrawing = world.time < (withdrawUntil.get(u) ?? -1);
  const r = withdrawing ? COMMANDER_WITHDRAW_M * COMMANDER_WITHDRAW_HOLD_K : COMMANDER_WITHDRAW_M;
  const near = world.spatial.findOwner(u.pos.x, u.pos.z, r, hostileMask(world, u.owner), (o) => o.hp > 0 && !!o.primary && world.knows(u.owner, o));
  if (near) {
    withdrawUntil.set(u, world.time + COMMANDER_WITHDRAW_HOLD_S);
    const exit = world.cityOf(u.owner).exit;
    const away = headingTo(near.pos, u.pos);
    const toExit = headingTo(u.pos, exit);
    const p = { x: u.pos.x + (Math.cos(away) + Math.cos(toExit)) * 60, z: u.pos.z + (Math.sin(away) + Math.sin(toExit)) * 60 };
    moveTo(world, u, awayPlace(world, u, p, exit));
    u.status = 'status.commanderWithdraw';
  } else if (withdrawing) {
    // The enemy dropped out of sight a moment ago (spotting flickers): keep stepping back on the
    // current route rather than turning toward the post and back again every second.
    u.status = 'status.commanderWithdraw';
  } else {
    // The spot in cover near the post (cached per post: no cover search every think).
    // 5.1: near its post the commander observes from a height when there is one (tacticsHeight), else takes cover.
    const c = dist(u.pos, want) > 80 ? want : commanderSpot(world, u, want, s.targetPos);
    const d = dist(u.pos, c);
    if (d > 6) moveTo(world, u, c);
    else stop(u);
    u.status = d > 40 ? 'status.commanderMove' : 'status.commanderPost';
  }
  selectTarget(world, u, null);
}

const commanderSpots = new WeakMap<Unit, { post: V2; at: V2 }>();

/** Commander's spot near its post: the best height within commanderObsR, else cover; cached until the post moves > 8 m. */
function commanderSpot(world: World, u: Unit, post: V2, faceFrom: V2): V2 {
  if (!TACTICS_AB.on) return slotCover(world, u, post, faceFrom);
  const c = commanderSpots.get(u);
  if (c && dist(c.post, post) < 8) return c.at;
  const obs = observationPost(world, u, post, TACTICS.commanderObsR);
  const at = obs === post ? slotCover(world, u, post, faceFrom) : obs;
  commanderSpots.set(u, { post: { x: post.x, z: post.z }, at });
  return at;
}

/** Armed enemies this close make a front commander step back (it fights only in self-defence). */
const COMMANDER_WITHDRAW_M = 160;
/** While withdrawing (and this long after the last sighting) the radius is this much wider. */
const COMMANDER_WITHDRAW_HOLD_K = 1.35;
const COMMANDER_WITHDRAW_HOLD_S = 10;
const withdrawUntil = new WeakMap<Unit, number>();

/** Engineers build field cover near held objectives when posture is fortify/hold. Returns true if busy. */
export function thinkEngineer(world: World, u: Unit, s: Front): boolean {
  if (s.bridgeSite && thinkBridgeBuilder(world, u, s, s.bridgeSite)) return true;
  if (siegeDig(world, u, s, world.unitAlive(u.targetId))) return true;
  if (s.posture !== 'fortify' && s.posture !== 'hold') return false;
  const obj = world.objectives.find((o) => o.id === s.targetObjective);
  if (!obj || obj.owner !== u.owner) return false;
  let fort = world.forts.find((f) => f.id === u.buildTargetId && f.progress < 1 && f.hp > 0);
  const f = world.factions[u.owner];
  if (!fort) {
    const existing = world.forts.filter((x) => x.owner === u.owner && dist(x.pos, obj.pos) < 80 && x.hp > 0);
    if (existing.length >= 3) return false;
    const enemyDir = nearestEnemyBearing(world, u.owner, obj.pos);
    const a = enemyDir + ((existing.length - 1) * Math.PI) / 5;
    const pos = { x: obj.pos.x + Math.cos(a) * 32, z: obj.pos.z + Math.sin(a) * 32 };
    if (existing.some((x) => dist(x.pos, pos) < 25)) return false;
    // Works budget ~60 M/min per faction (one 30 M cover per 30 s) and never the protected reserve.
    if (world.time - f.lastWorksAt < 30 || availableM(world, f) < FORT.field_cover.costM || !trySpend(f, 0, FORT.field_cover.costM).ok) {
      u.status = 'status.noBudget';
      return false;
    }
    fort = { id: world.newId(), owner: u.owner, kind: 'field_cover', pos, facing: enemyDir, hp: FORT.field_cover.hp, maxHp: FORT.field_cover.hp, progress: 0, occupant: null };
    world.forts.push(fort);
    f.lastWorksAt = world.time;
    u.buildTargetId = fort.id;
  }
  if (dist(u.pos, fort.pos) > 12) moveTo(world, u, fort.pos);
  else {
    stop(u);
    if (u.moraleState === 'normal') fort.progress = Math.min(1, fort.progress + 0.4 / FORT.field_cover.work);
  }
  u.status = 'status.building';
  selectTarget(world, u, s.targetPos);
  return true;
}

function nearestEnemyBearing(world: World, f: number, from: V2): number {
  let best = 0;
  let bd = Infinity;
  for (const e of world.factions) {
    if (!e.alive || !world.isHostile(f, e.id)) continue;
    const d = dist(world.hqPos(e.id), from);
    if (d < bd) {
      bd = d;
      best = headingTo(from, world.hqPos(e.id));
    }
  }
  return best;
}

