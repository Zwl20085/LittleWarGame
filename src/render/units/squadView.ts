import { FRONTAGE } from '../../sim/sectorTable';
import * as THREE from 'three';
import { aliveMembers } from '../../sim/formulas';
import { Ground } from '../../sim/terrain';
import type { Unit } from '../../sim/types';
import { choosePattern, slot, vhash, type Pattern, type Situation } from '../formations';
import { SC, snapSoldier, SOL_STRIDE, sortSlots, SS, step, stepSoldierIn, STRIDE_AMP, SV, SX, SZ, walkCap, wrapAngle } from '../soldierMotion';
import { setYZ, writeYZcs } from '../unitMatrices';
import { SOLDIER_SCALE } from '../unitModels';
import { MOVE_SPEED, RUN_SPEED, type PoseInput } from './animClips';
import { menOut } from './convoy';
import { coverSlots, fightPosture, firingMask, takePlace, wallFacing, type SquadLay } from './squadCover';
import type { InstanceBatch } from '../instancing';
import { LAUNCHER_MAN } from './kits';
import type { SoldierArt } from './soldierArt';
import { HALF_LOD, MEMBER_STRIDE, UnitArt } from './unitArt';
import { keepMenOnDeck } from './deckMen';
import { ppmAt } from './lod';
import { tightSlots, tightStateOf, tightWeight } from './squadTight';
import { bayFacingFor, layBay, TRENCH_POSE, trenchIndex } from '../trenchPose';
import { bayCurrent, bayFacing, bayManX, bayManZ, cachedBay, clearBay, trenchSink } from './trenchView';
import { markEnd, markStart } from './syncMarks';
import type { UnitView } from './unitView';
import { CORPSE_LIFT, WALKING, type ViewHost } from './viewHost';

/** Men of one fire team stand this much closer together sideways than the whole squad's pattern. */
const TEAM_TIGHT = 0.4;

/** Infantry squads (split out of unitViews.ts, 5.0 Phase 4 stage 5; behaviour unchanged). */

/** Per soldier to draw: x, ground y, z, facing cos, sin, posture index, speed (UnitArt's member buffer). */
const DRAW_STRIDE = MEMBER_STRIDE;
const _draw = new Float64Array(128 * DRAW_STRIDE);
const POSTURES: readonly PoseInput['posture'][] = ['stand', 'kneel', 'prone'];
const POSTURE_INDEX: Readonly<Record<string, number>> = { stand: 0, kneel: 1, prone: 2 };

/**
 * Freeze key of a squad's draw inputs (places, facings, postures, speeds, firing): equal keys
 * mean last frame's instances are still right (the clips run in the shader).
 */
export function squadKey(draw: Float64Array, n: number, firing: boolean | number): number {
  let h = 0.25 + Number(firing) * 0.25;
  for (let i = 0; i < n * DRAW_STRIDE; i++) h = (h * 1.000173 + draw[i] * (1 + (i % DRAW_STRIDE) * 0.618)) % 1e9;
  return h;
}

/** Bit k of the firing mask (squadCover.firingMask). */
const shoots = (mask: number, k: number): boolean => ((mask >> k) & 1) === 1;

/**
 * Authored squad from the per-soldier inputs gathered in drawSquad: re-appended unchanged when
 * nothing moved since last frame (a halted or held squad still flagged as moving, a paused war),
 * else drawn soldier by soldier and kept for the next frame. A squad with anyone walking cannot
 * be kept (walk and run hand over by themselves), so it skips the key and the keep bookkeeping.
 */
function drawArtSquad(h: ViewHost, art: SoldierArt, v: UnitView, u: Unit, n: number, firing: number, dt: number): void {
  const ua = h.art!;
  // Kit variants: the leader, the gunner (if any), the rest alike (hoisted out of the loop).
  const gunner = v.spec.gunner !== null;
  const v0 = UnitArt.variant(art, 0, gunner, v.spec.soldier);
  const v1 = UnitArt.variant(art, 1, gunner, v.spec.soldier);
  const v2 = UnitArt.variant(art, LAUNCHER_MAN, gunner, v.spec.soldier, u.launcher);
  const vr = UnitArt.variant(art, LAUNCHER_MAN + 1, gunner, v.spec.soldier);
  let walking = false;
  for (let k = 0; k < n; k++) if (_draw[k * DRAW_STRIDE + 6] > MOVE_SPEED) { walking = true; break; }
  // Stage 11: a moving squad keeps its slots and rewrites its soldiers' places (every frame, or
  // every other frame at half rate); `?unitslim=off` re-appends everything every frame instead.
  if (walking && ua.liveGroups) {
    // With Variant A the full frames always rewrite (the frames between are the squad's shift).
    drawHalfRate(ua, art, v, u, n, firing, v0, v1, v2, vr, !ua.spread && halfRateFor(ua.halfRate, dt, ua.squadLevel(v.id), h.selected.has(v.id)));
    return;
  }
  if (walking) {
    for (let k = 0; k < n; k++) {
      const d = k * DRAW_STRIDE;
      ua.drawSoldierAt(art, v.id, n, k, _draw, d, POSTURES[_draw[d + 5]], shoots(firing, k), k === 0 ? v0 : k === 1 ? v1 : k === LAUNCHER_MAN ? v2 : vr, v.color, SOLDIER_SCALE, u.vseed);
    }
    return;
  }
  const key = squadKey(_draw, n, firing) + (u.launcher ? 0.5 : 0);
  if (ua.reuseGroup(art, v.id, n, key)) return;
  const start = ua.groupStartOf(art, v, n);
  for (let k = 0; k < n; k++) {
    const d = k * DRAW_STRIDE;
    ua.drawGroupMemberAt(art, v.id, n, k, _draw, d, POSTURES[_draw[d + 5]], k === 0 ? v0 : k === 1 ? v1 : k === LAUNCHER_MAN ? v2 : vr, v.color, SOLDIER_SCALE, u.vseed, shoots(firing, k));
  }
  ua.freezeGroup(art, v.id, n, key, start);
}

/**
 * Is a moving squad drawn at half rate? Only with the switch on (`?unithalf=off`), the war running
 * (a paused frame keeps the full path), at level HALF_LOD or coarser (levels 0 and 1 stay full
 * rate) and not selected.
 */
export function halfRateFor(on: boolean, dt: number, level: number, selected: boolean): boolean {
  return on && dt > 0 && level >= HALF_LOD && !selected;
}

/**
 * Stage 9: a moving squad at level HALF_LOD or coarser, the war running, not selected: its soldiers
 * are animated and written every other frame, in their kept slots (UnitArt.halfStep). A paused
 * frame (dt 0) never comes here, so the paused path is unchanged.
 */
function drawHalfRate(ua: UnitArt, art: SoldierArt, v: UnitView, u: Unit, n: number, firing: number, v0: number, v1: number, v2: number, vr: number, half: boolean): void {
  // Firing starts and stops change the clips, which the clock versions carry (no redraw).
  const mode = ua.halfStep(art, v.id, n, 0, half);
  if (mode === 'skip') return;
  if (mode === 'rewrite') {
    for (let k = 0; k < n; k++) {
      const d = k * DRAW_STRIDE;
      ua.rewriteMemberAt(art, v.id, n, k, _draw, d, POSTURES[_draw[d + 5]], k === 0 ? v0 : k === 1 ? v1 : k === LAUNCHER_MAN ? v2 : vr, v.color, SOLDIER_SCALE, u.vseed, shoots(firing, k));
    }
    return;
  }
  const start = ua.groupStartOf(art, v, n);
  for (let k = 0; k < n; k++) {
    const d = k * DRAW_STRIDE;
    ua.drawGroupMemberAt(art, v.id, n, k, _draw, d, POSTURES[_draw[d + 5]], k === 0 ? v0 : k === 1 ? v1 : k === LAUNCHER_MAN ? v2 : vr, v.color, SOLDIER_SCALE, u.vseed, shoots(firing, k));
  }
  ua.keepHalf(art, v.id, n, 0, start);
}

/**
 * The smoothed ground speed of a squad or crew, settled exactly on its target once within 0.1 mm/s
 * (units stage 12: a settled unit's stamp stops changing, so it can be skipped).
 */
export function smoothSpeed(v: UnitView, target: number, dt: number): void {
  v.spd += (target - v.spd) * Math.min(1, dt * 3);
  if (Math.abs(v.spd - target) < 1e-4) v.spd = target;
}

/** A squad counts as halted only after this long without moving (s). */
const HALT_AFTER = 0.4;
/** In a fight a squad on its way fires from many halts of a second or two: its men stay on their feet for those (s). */
const LIE_AFTER = 2.5;
/** A squad halted this long starts a fresh marching trail when it moves off (s). */
const TRAIL_RESTART = 1.5;
/** A squad that fired within this long (s) is drawn shooting (authored soldiers). */
const FIRING_S = 2.5;
const _slot: [number, number] = [0, 0];
/** Scratch: per-soldier slot targets (x, z pairs; squads of up to 128). */
const _tgt = new Float32Array(256);
/** Scratch: per-soldier tight slots (forward, right pairs; squadTight.ts), the slots walked to and their front-to-back order. */
const _tight = new Float64Array(256);
const _goalMix = new Float32Array(256);
const _orderMix = new Uint8Array(128);

/**
 * The slots squad v's men walk to this redraw: the pattern's own slots close in, closing up to the
 * squad's tight slots (squadTight.ts) by weight tw at the mid zoom. The men walk between them like
 * between patterns, so a zoom or a change of state never pops a man.
 */
function walkedSlots(v: UnitView, u: Unit, sit: Situation, lay: SquadLay | null, n: number, tw: number): void {
  if (lay) coverSlots(lay.kind, Math.max(n, lay.n), u.vseed, true, _tight);
  else tightSlots(tightStateOf(sit), n, u.vseed, _tight);
  const g = v.goal;
  for (let i = 0; i < n * 2; i++) _goalMix[i] = g[i] + (_tight[i] - g[i]) * tw;
  sortSlots(_goalMix, n, _orderMix);
}
/** Scratch: one soldier blob (x, y, z, facing cos, sin) for ViewHost.soldierBlobAt (no boxed doubles; stage 12). */
const _blobIn = new Float64Array(5);
/** Scratch: stepSoldierIn's (tx, tz, rest face, cap, dt) (stage 12). */
const _stepIn = new Float64Array(5);
/** Scratch: the leader's (x, z, cos, sin) for the trail (stage 12). */
const _trailIn = new Float64Array(4);

/**
 * Variant A (stage 12, `?unitspread=on`; levels 0 and 1 untouched): a moving L2 squad, the war
 * running, not selected, steps and re-animates its men on one frame in SPREAD (staggered by id);
 * on the frames between, each drawn man walks on at his own speed and facing (his kept place shifts
 * by speed x dt), while his true place in `sol` waits for the next full update, which steps him over
 * the whole time since (spreadDt) and rewrites his place. His blob follows the drawn place.
 * True when this was such a frame.
 */
const SPREAD = 3;
/** A squad turning more than this since its last full update (rad) is updated in full. */
const SPREAD_TURN = 0.15;
const _shift = new Float64Array(256);

function spreadFrame(h: ViewHost, v: UnitView, n: number, dt: number, art: SoldierArt, blobs: boolean): boolean {
  const ua = h.art!;
  if (!ua.spread || dt <= 0 || !v.drawn || ua.squadLevel(v.id) < HALF_LOD || h.selected.has(v.id)) return false;
  if ((h.frameNo + v.id) % SPREAD === 0) return false;
  // Turning: his men would walk on along their old facings; take the full path until it settles.
  if (Math.abs(wrapAngle(v.heading - v.spreadHeading)) > SPREAD_TURN) return false;
  const sol = v.sol;
  const d = _shift;
  for (let k = 0; k < n; k++) {
    const o = k * SOL_STRIDE;
    const step = sol[o + SV] * dt;
    d[k * 2] = sol[o + SC] * step;
    d[k * 2 + 1] = sol[o + SS] * step;
  }
  if (!ua.shiftSquad(art, v.id, n, d)) return false;
  v.spreadDt += dt;
  if (!blobs) return true;
  const gc = v.groundAt;
  const b = _blobIn;
  const t = v.spreadDt;
  for (let k = 0; k < n; k++) {
    const o = k * SOL_STRIDE;
    const run = sol[o + SV] * t;
    b[0] = sol[o + SX] + sol[o + SC] * run; b[1] = gc[k * 3 + 2]; b[2] = sol[o + SZ] + sol[o + SS] * run; b[3] = sol[o + SC]; b[4] = sol[o + SS];
    h.soldierBlobAt(b, 0, false);
  }
  return true;
}

/** Drawn sink of a man in a bay (units/trenchView.ts; constant, read once). */
const TRENCH_SINK = trenchSink();
/** The bay layout's index and squad (module scratch: no closure per squad per frame). */
let _bayIndex: ReturnType<typeof trenchIndex> = null;
let _bayUnit: Unit | null = null;
const layoutBay = (x: number, z: number, n: number, out: Float64Array, o: number): number => {
  const i = layBay(_bayIndex!, x, z, _bayUnit!.id, n, _bayUnit!.vseed, out, o);
  return i < 0 ? NaN : bayFacingFor(_bayIndex!, i, _bayUnit!.owner);
};

/** Is halted squad v (unit u) standing in a finished trench bay? Laid out and cached per view (units/trenchView.ts). */
function inBay(h: ViewHost, v: UnitView, u: Unit): boolean {
  // No works at all (and the units' test worlds, which carry none): nothing to look up.
  const ix = trenchIndex(h.world);
  if (!ix) return false;
  _bayIndex = ix;
  _bayUnit = u;
  // A new layout (a bay finished, a neighbour arrived) must not reuse last frame's matrices.
  if (!bayCurrent(v.bay, v.x, v.z, ix.token, v.members)) v.settled = false;
  return cachedBay(v.bay, v.x, v.z, ix.token, v.members, layoutBay);
}

/** The 4.x batches of a squad without art (module scratch, refilled per squad; read only on that path). */
const _b4x: { stand: InstanceBatch | null; kneel: InstanceBatch | null; lead: InstanceBatch | null; gun: InstanceBatch | null } = { stand: null, kneel: null, lead: null, gun: null };

/** Member 0 is the squad leader, member 1 the LMG gunner (casualties come off the end). */
function batches4x(h: ViewHost, v: UnitView): void {
  const stand = h.batch(v.spec.soldier);
  _b4x.stand = stand;
  _b4x.kneel = h.batch('soldierKneel');
  _b4x.lead = v.spec.leader ? h.batch(v.spec.leader) : stand;
  _b4x.gun = v.spec.gunner ? h.batch(v.spec.gunner) : stand;
}

/**
 * Squad soldiers in a situation-dependent pattern (file on roads, wedge/teams/cluster when
 * advancing, skirmish line facing the enemy when engaged) with stable personal jitter. Each
 * soldier walks to his own slot (soldierMotion): on the march, slots behind the leader follow
 * the leader's path, so the squad wheels through turns instead of spinning rigidly.
 */
export function drawSquad(h: ViewHost, v: UnitView, u: Unit, dt: number, draw: boolean): void {
  const w = h.world;
  const alive = aliveMembers(u.def, u.hp, u.def.maxHp);
  const sol = v.sol;
  while (v.members > alive && v.members > 0) {
    v.members--;
    const o = v.members * SOL_STRIDE;
    const wx = v.drawn ? sol[o + SX] : v.x;
    const wz = v.drawn ? sol[o + SZ] : v.z;
    if (h.artSoldierDies(v, u, v.members, wx, wz)) continue;
    const y = h.ground(wx, wz) + CORPSE_LIFT;
    h.addCorpse({
      key: v.spec.soldier, m: setYZ(new THREE.Matrix4(), wx, y, wz, Math.random() * 6, Math.PI / 2, SOLDIER_SCALE),
      color: v.color, wreck: false, maxLife: 25, smoke: false, pos: new THREE.Vector3(wx, y, wz),
    });
  }
  // The sim reports a single still tick at every waypoint: only a sustained stop is a halt.
  const wasStill = v.still;
  v.still = u.moving ? 0 : v.still + dt;
  const state = u.combat ?? 'march';
  let moving = v.still < (v.lay || state === 'march' || state === 'pinned' ? HALT_AFTER : LIE_AFTER);
  smoothSpeed(v, u.speedNow, dt);
  // Unseen squads cost nothing more; soldiers snap into place when they come into view.
  if (!draw) {
    v.drawn = false;
    return;
  }
  const trail = v.trail!;
  const ti = _trailIn;
  ti[0] = v.x; ti[1] = v.z;
  if (!v.drawn || (u.moving && wasStill > TRAIL_RESTART)) trail.resetFrom(ti);
  else if (u.moving) trail.pushFrom(ti);
  const target = u.targetId !== null ? w.unitAlive(u.targetId) : null;
  // 5.2: a halted squad in a fight is laid out along its cover, by its combat state (squadCover.ts).
  // 5.1: a halted squad in a finished trench bay stands in the cut, facing its enemy side (units/trenchView.ts).
  const bay = !moving && inBay(h, v, u);
  const toFoe = target ? Math.atan2(target.pos.z - v.z, target.pos.x - v.x) : u.face ?? v.heading;
  const lay = bay ? null : takePlace(v.lay, state, !moving, v.x, v.z, u.coverKind ?? 'none', u.frontageM && u.frontDir !== undefined ? u.frontDir : toFoe, u.frontageM ?? 0, v.members);
  if (lay !== v.lay) v.settled = false;
  v.lay = lay;
  const fights = lay !== null;
  const kind = lay ? lay.kind : 'none';
  // (a squad that shifts a few metres in its place: nobody gets up for that)
  if (lay) moving = false;
  const sit: Situation = u.moraleState === 'pinned' ? 'pinned'
    : fights || (target && !moving) || u.moraleState === 'suppressed' ? 'engaged'
      : moving ? (w.terrain.groundAt(v.x, v.z) === Ground.Road ? 'road' : 'moving') : 'idle';
  if (moving) clearBay(v.bay);
  // (6.0: a deployed squad's line lies across the way its sector faces.)
  const face = bay ? bayFacing(v.bay) : u.frontageM && u.frontDir !== undefined ? u.frontDir : fights || (target && (sit === 'engaged' || sit === 'pinned')) ? toFoe : v.heading;
  // Halted squads re-face only on a real change (keeps the static matrix cache valid).
  if (moving || !v.drawn || Math.abs(wrapAngle(face - v.patternFace)) > (lay ? 0.2 : 0.04)) v.patternFace = face;
  const pattern = bay ? 'trench' : fights ? `cover-${kind}` : choosePattern(u.vseed, sit);
  const n = v.ride > 0 && u.mounted ? menOut(v.ride, v.members) : v.members; // (getting on its trucks: convoy.stepRide)
  // 6.0: a squad deployed over its frontage (sim/squadFrontage.ts) is drawn in its fire teams along the line; in a bay
  // the men stand in the middle team's bay.
  const frontage = bay ? 0 : lay ? lay.frontageM : u.frontageM ?? 0;
  const layout = frontage > 0 ? `${pattern}:f${frontage}` : pattern;
  // (who is hit leaves his place empty: the others do not close up under fire)
  const places = lay ? Math.max(n, lay.n) : n;
  if (layout !== v.pattern || places !== v.patternN || n > v.patternMen) {
    v.pattern = layout;
    v.patternN = places;
    v.patternMen = n;
    v.settled = false;
    if (lay) coverSlots(kind, places, u.vseed, false, _tight);
    for (let k = 0; k < n; k++) {
      // In a bay the men's places come from the bay layout (trenchView.ts); these only order them.
      if (pattern === 'trench') { _slot[0] = 0; _slot[1] = (k - (n - 1) / 2) * TRENCH_POSE.stepM; }
      else if (fights) { _slot[0] = _tight[k * 2]; _slot[1] = _tight[k * 2 + 1]; }
      else slot(pattern as Pattern, k, n, u.vseed, _slot);
      if (frontage > 0) _slot[1] = _slot[1] * TEAM_TIGHT + (((k % FRONTAGE.teams) + 0.5) / FRONTAGE.teams - 0.5) * frontage;
      v.goal[k * 2] = _slot[0];
      v.goal[k * 2 + 1] = _slot[1];
      // Per-soldier constants: facing jitter and pose roll.
      v.offs[k * 2] = vhash(u.vseed, k, 32) - 0.5;
      v.offs[k * 2 + 1] = vhash(u.vseed, k, 31);
    }
    sortSlots(v.goal, n, v.order);
  }
  const restFace = v.patternFace;
  // Static squads (everyone in place, nothing changed) reuse last frame's matrices.
  const blobs = h.showBlobs;
  if (blobs) h.squadNormal(v.x, v.z);
  const art = h.art?.soldierFor(u.def.id);
  // 4.x batches only for squads without art (stage 12: no 4.x meshes made for new-art squads).
  if (!art) batches4x(h, v);
  const standB = _b4x.stand!;
  const kneelB = _b4x.kneel!;
  const leadB = _b4x.lead!;
  const gunB = _b4x.gun!;
  if (art) h.art!.squadLodOf(art, v, n);
  const firing = firingMask(art !== undefined && u.lastFiredAt > w.time - FIRING_S, n, u.vseed, w.time);
  const drawn = `${sit}:${state}:${kind}`;
  // 5.1: men walk to their squad's tight slots at the mid zoom (squadTight.ts), not in a bay.
  const tw = art && !bay ? tightWeight(ppmAt(h.art!.lod, v.x, v.y, v.z)) : 0;
  if (art && moving && u.moving && spreadFrame(h, v, n, dt, art, blobs)) return;
  if (v.settled && v.drawn && !moving && v.cacheSpread === tw && v.cacheN === n && v.cacheSit === drawn && v.cacheX === v.x && v.cacheZ === v.z && v.cacheFace === restFace) {
    if (art) {
      const t0 = markStart();
      h.art!.drawCachedSquad(art, v, n, firing, u.vseed, u.launcher);
      markEnd('squadArt', t0);
    }
    for (let k = 0; k < n; k++) {
      if (art) {
        if (blobs) {
          const c = v.cache; const o = k * 16; const b = _blobIn;
          b[0] = c[o + 12]; b[1] = v.cacheGround[k]; b[2] = c[o + 14]; b[3] = c[o + 10] / SOLDIER_SCALE; b[4] = -c[o + 8] / SOLDIER_SCALE;
          h.soldierBlobAt(b, 0, v.cacheKneel[k] === 2);
        }
        continue;
      }
      (v.cacheKneel[k] ? kneelB : k === 0 ? leadB : k === 1 ? gunB : standB).pushArray(v.cache, k * 16, v.color);
      if (blobs) {
        const c = v.cache; const o = k * 16; const b = _blobIn;
        b[0] = c[o + 12]; b[1] = v.cacheGround[k]; b[2] = c[o + 14]; b[3] = c[o]; b[4] = c[o + 2];
        h.soldierBlobAt(b, 0, false);
      }
    }
    return;
  }
  const tPlace = markStart();
  // Variant A: the men step over the time since their last full update (the frames between only shifted them).
  const stepDt = dt + v.spreadDt;
  v.spreadDt = 0;
  v.spreadHeading = v.heading;
  const snap = !v.drawn;
  v.drawn = true;
  const jitterAmp = sit === 'engaged' || sit === 'pinned' ? 0.35 : moving ? 0.2 : 0.9;
  // Along a wall the men line up with the house; each still faces the enemy.
  const laid = moving ? v.heading : lay ? (kind === 'wall' || kind === 'house' ? wallFacing(w.terrain, lay.x, lay.z, lay.face) : lay.face) : restFace;
  const atX = lay ? lay.x : v.x;
  const atZ = lay ? lay.z : v.z;
  const ca = Math.cos(laid);
  const sa = Math.sin(laid);
  const cap = walkCap(v.spd);
  // A bound, an assault, a withdrawal or a rout is run, whatever ground it makes.
  const runs = state === 'bound' || state === 'assault' || state === 'withdraw' || state === 'broken';
  if (tw > 0) walkedSlots(v, u, sit, lay, n, tw);
  const goal = tw > 0 ? _goalMix : v.goal;
  let settled = !moving;
  if (moving) {
    const ti = _trailIn;
    ti[0] = v.x; ti[1] = v.z; ti[2] = ca; ti[3] = sa;
    trail.placeAllFrom(ti, goal, tw > 0 ? _orderMix : v.order, n, _tgt);
  }
  else {
    for (let k = 0; k < n; k++) {
      // In a bay the men stand on the drawn floor of the bay chain (trenchPose.ts layBay).
      if (bay) {
        _tgt[k * 2] = bayManX(v.bay, k);
        _tgt[k * 2 + 1] = bayManZ(v.bay, k);
        continue;
      }
      const fwd = goal[k * 2];
      const right = goal[k * 2 + 1];
      _tgt[k * 2] = atX + ca * fwd - sa * right;
      _tgt[k * 2 + 1] = atZ + sa * fwd + ca * right;
    }
  }
  if (!bay) keepMenOnDeck(w.terrain, atX, atZ, _tgt, n); // 5.1: nobody walks beside a bridge
  for (let k = 0; k < n; k++) {
    const tx = _tgt[k * 2];
    const tz = _tgt[k * 2 + 1];
    const rest = restFace - v.offs[k * 2] * jitterAmp;
    if (snap) snapSoldier(sol, k, tx, tz, rest);
    const si = _stepIn;
    si[0] = tx; si[1] = tz; si[2] = rest; si[3] = cap; si[4] = stepDt;
    stepSoldierIn(sol, k, si);
    const stride = step.stride;
    if (!step.settled) settled = false;
    const o = k * SOL_STRIDE;
    const sx = sol[o + SX];
    const sz = sol[o + SZ];
    const sv = sol[o + SV];
    const r = v.offs[k * 2 + 1];
    let kneel = false;
    let tilt = 0;
    let lift = 0;
    let sStride = stride;
    const building = u.def.id === 'engineer' && !u.moving && (u.buildTargetId !== null || u.behavior === 'hold');
    if (sv > WALKING) {
      // Walking: lean into the stride, rise as the legs pass.
      const amp = Math.min(1, sv / 1.2);
      tilt = -0.12 * amp;
      lift = (amp * STRIDE_AMP - Math.abs(stride)) * 0.12 * SOLDIER_SCALE;
    } else if (building) {
      // Engineers actively building works or clearing mines swing their shovel / torso rhythmically.
      const dig = Math.sin(h.frameNo * 0.18 + k * 1.7);
      tilt = -0.34 + dig * 0.22;
      sStride = dig * 0.35;
      settled = false;
    } else if (sit === 'pinned' || (sit === 'engaged' && r > 0.6 && r < 0.85)) {
      tilt = -1.25;
      lift = 0.2 * SOLDIER_SCALE;
    } else if ((sit === 'engaged' && r <= 0.6) || (sit === 'idle' && r < 0.3)) kneel = true;
    if (fights && sv <= WALKING && !building) {
      const p = fightPosture(state, kind, k, v.spec.gunner !== null);
      kneel = p === 'kneel';
      tilt = p === 'prone' ? -1.25 : 0;
      lift = p === 'prone' ? 0.2 * SOLDIER_SCALE : 0;
    }
    if (bay) {
      // On the fire step: everyone stands (kneeling or prone men would vanish into the cut).
      kneel = false;
      tilt = 0;
      lift = 0;
    } else if (kneel && !fights && k === 1 && v.spec.gunner) {
      // The LMG gunner goes prone behind his gun instead of kneeling.
      kneel = false;
      tilt = -1.25;
      lift = 0.2 * SOLDIER_SCALE;
    }
    // Ground under him: re-read only when he moved (a still soldier's height is the same number).
    const gc = v.groundAt;
    let gy: number;
    if (gc[k * 3] === sx && gc[k * 3 + 1] === sz) gy = gc[k * 3 + 2];
    else {
      gc[k * 3] = sx; gc[k * 3 + 1] = sz;
      h.groundInto(gc, k * 3);
      gy = gc[k * 3 + 2];
    }
    if (bay) gy -= TRENCH_SINK;
    if (art) {
      // Authored soldier: the pose comes from the animation clips, not from tilt and lift.
      const posture = tilt < -1 ? 'prone' : kneel ? 'kneel' : 'stand';
      if (!moving) {
        // Static squads reuse this next frame (UnitArt.drawCachedSquad): position, facing, posture.
        writeYZcs(v.cache, k * 16, sx, gy, sz, sol[o + SC], -sol[o + SS], 0, SOLDIER_SCALE);
        v.cacheKneel[k] = posture === 'prone' ? 2 : posture === 'kneel' ? 1 : 0;
        v.cacheGround[k] = gy;
      }
      // Drawn after the loop: an unchanged squad re-appends last frame's block.
      const d = k * DRAW_STRIDE;
      _draw[d] = sx; _draw[d + 1] = gy; _draw[d + 2] = sz; _draw[d + 3] = sol[o + SC]; _draw[d + 4] = sol[o + SS];
      _draw[d + 5] = POSTURE_INDEX[posture]; _draw[d + 6] = runs && sv > MOVE_SPEED ? Math.max(sv, RUN_SPEED * 1.05) : sv;
      if (blobs) h.soldierBlobAt(_draw, d, posture === 'prone');
      continue;
    }
    const y = gy + lift;
    v.cacheKneel[k] = kneel ? 1 : 0;
    v.cacheGround[k] = gy;
    if (blobs) {
      const b = _blobIn;
      b[0] = sx; b[1] = gy; b[2] = sz; b[3] = sol[o + SC]; b[4] = sol[o + SS];
      h.soldierBlobAt(b, 0, tilt < -1);
    }
    if (moving || building) {
      // Marching or actively digging squads never use the static cache: write straight into the batch.
      const b = kneel ? kneelB : k === 0 ? leadB : k === 1 ? gunB : standB;
      const at = b.next(v.color, kneel ? 0 : sStride); // may grow the batch: read matrices after
      writeYZcs(b.matrices, at, sx, y, sz, sol[o + SC], -sol[o + SS], tilt, SOLDIER_SCALE);
    } else {
      writeYZcs(v.cache, k * 16, sx, y, sz, sol[o + SC], -sol[o + SS], tilt, SOLDIER_SCALE);
      (kneel ? kneelB : k === 0 ? leadB : k === 1 ? gunB : standB).pushArray(v.cache, k * 16, v.color, kneel ? 0 : sStride);
    }
  }
  const tArt = markEnd('squadPlace', tPlace);
  if (art) {
    drawArtSquad(h, art, v, u, n, firing, dt);
    markEnd('squadArt', tArt);
  }
  v.settled = settled;
  v.cacheN = n;
  v.cacheSpread = tw;
  v.cacheSit = drawn;
  v.cacheX = v.x;
  v.cacheZ = v.z;
  v.cacheFace = restFace;
}
