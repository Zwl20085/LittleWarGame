import * as THREE from 'three';
import { aliveMembers } from '../../sim/formulas';
import type { Unit } from '../../sim/types';
import { crewSlot, vhash } from '../formations';
import { SC, snapSoldier, SOL_STRIDE, SS, step, stepSoldier, SV, SX, SZ, walkCap } from '../soldierMotion';
import { setYZ, writeYZcs } from '../unitMatrices';
import { SOLDIER_SCALE } from '../unitModels';
import { drawTankUpgrades } from '../upgradeModels';
import { isMissile } from '../../sim/indirectTable';
import { armourLevel, gunLevel } from '../../sim/upgradestats';
import { crewPosture, crewVariant, gunElevation, missileElev, raiseTo, setupAmount, upgradeMask } from './kits';
import { drawStaff } from './staffView';
import { smoothSpeed } from './squadView';
import { GUN_REST_ELEV } from './tankArt';
import type { UnitView } from './unitView';
import { CORPSE_LIFT, WALKING, type ViewHost } from './viewHost';

/**
 * Tanks, trucks and crew-served guns with their crews (split out of unitViews.ts, 5.0 Phase 4
 * stage 5; behaviour unchanged).
 */

/** Unit type whose soldier asset dresses the gun crews. */
const CREW_SOURCE = 'infantry';
const _body = new THREE.Matrix4();
const _turret = new THREE.Matrix4();
const _slot: [number, number] = [0, 0];
/** Authored guns whose crew stand wider apart than the 4.x slots (a big piece needs room). */
const CREW_SPREAD: Readonly<Record<string, number>> = { howitzer: 1.45, aa_gun: 1.25, salvo_launcher: 1.5 };

/**
 * Freeze key of a gun crew at rest (gun still, not recoiling, fully packed or set, everyone at
 * his post), or NaN when it is not at rest. Any change of yaw, setup or numbers changes the key.
 */
function crewKey(v: UnitView, sol: Float32Array, n: number, setup: number): number {
  if (v.recoil !== 0 || v.spd > 0.02 || (setup !== 0 && setup !== 1)) return NaN;
  for (let k = 0; k < n; k++) if (sol[k * SOL_STRIDE + SV] > 0.01) return NaN;
  return v.turretYaw * 64 + setup * 2 + n * 4096;
}

/** Blob under crew number k, drawn out from the gun at (gx, gz) by its boost gb (as the crew are). */
function crewBlob(h: ViewHost, sol: Float32Array, k: number, gx: number, gz: number, gb: number): void {
  const o = k * SOL_STRIDE;
  const x = gx + (sol[o + SX] - gx) * gb;
  const z = gz + (sol[o + SZ] - gz) * gb;
  h.soldierBlob(x, h.ground(x, z), z, sol[o + SC], sol[o + SS]);
}

/** Scratch: one crew blob (x, y, z, facing cos, sin) for ViewHost.soldierBlobAt (stage 12). */
const _blobIn = new Float64Array(5);

export function drawHardware(h: ViewHost, v: UnitView, u: Unit, dt: number, draw: boolean): void {
  const spec = v.spec;
  // Crew casualties (guns keep their crew in turret space; losses fall where they stood).
  const alive = spec.crew.length ? Math.min(spec.crew.length, aliveMembers(u.def, u.hp, u.def.maxHp)) : 0;
  if (spec.turret === 'staff' && drawStaff(h, v, u, dt, draw)) return;
  if (!draw && spec.crew.length === 0) return;
  // The missile truck: without its missile once that has gone, and the cradle upright while one stands ready.
  const missile = isMissile(u);
  if (missile) {
    const goal = u.ammo > 0 ? setupAmount(u.setup, u.setupTimer, u.def.setupSeconds, u.def.packSeconds) : 0;
    v.raise = raiseTo(v.raise, goal, dt);
    v.raising = v.raise !== goal;
  }
  const tank = draw && spec.vehicle ? h.art?.tankFor(u.def.arm === 'missile_launcher' && u.ammo <= 0 ? 'missile_launcher_empty' : u.def.id) : undefined;
  if (tank) {
    if (!h.showSoldiers) v.drawn = false;
    // An asset with authored upgrade parts shows them by mask; else the 4.x parts hang on the
    // same hull / turret frames (no bob).
    const authored = tank.loaded.asset.rig.upgrades;
    // (the tactical truck: its two missiles are such parts, bits 1 and 2)
    const mask = authored && missile ? (u.ammo > 0.75 ? 3 : u.ammo > 0.25 ? 1 : 0) : authored && u.upg !== 0 ? upgradeMask(armourLevel(u.upg), gunLevel(u.upg)) : 0;
    // Filled field by field (no doubles passed as arguments, units stage 10).
    const p = h.art!.tankPose();
    p.x = v.x; p.y = v.y; p.z = v.z; p.heading = v.heading; p.pitch = v.pitch; p.roll = v.roll; p.scale = spec.scale;
    p.turretRel = v.turretRel; p.recoil = v.recoil; p.color = v.color; p.gunElev = missile ? missileElev(v.raise) : GUN_REST_ELEV; p.setup = mask;
    h.art!.drawTankPosed(tank, v.id, dt);
    if (u.upg !== 0 && !authored) {
      const hull = h.bodyMatrix(v, _body);
      drawTankUpgrades(h.batchOf, u, hull, spec.turret ? h.turretMatrix(v, hull, _turret) : hull, v.color);
    }
    return;
  }
  const body = h.bodyMatrix(v, _body);
  const turret = spec.turret ? h.turretMatrix(v, body, _turret) : body;
  // Authored crew gun: the gun and its crew from the unit art (crew from the soldier family).
  const gunArt = spec.crew.length ? h.art?.tankFor(u.def.id) : undefined;
  const crewArt = spec.crew.length ? h.art?.soldierFor(CREW_SOURCE) : undefined;
  const spread = gunArt ? CREW_SPREAD[u.def.id] ?? 1 : 1;
  while (spec.crew.length && v.members > alive && v.members > 0) {
    v.members--;
    const [cx, cz] = crewSlot(u.vseed, v.members, _slot);
    const p = new THREE.Vector3(cx * spread, 0, cz * spread).applyMatrix4(turret);
    p.y = h.ground(p.x, p.z) + CORPSE_LIFT;
    if (crewArt) {
      h.art!.killSoldier(crewArt, v.id, v.members, p.x, p.y - CORPSE_LIFT, p.z, v.turretYaw, SOLDIER_SCALE, v.color, crewVariant(crewArt.variants, v.members), u.vseed + v.members * 13);
      continue;
    }
    h.addCorpse({
      key: 'soldier', m: setYZ(new THREE.Matrix4(), p.x, p.y, p.z, Math.random() * 6, Math.PI / 2, SOLDIER_SCALE),
      color: v.color, wreck: false, maxLife: 25, smoke: false, pos: p,
    });
  }
  if (!draw || !h.showSoldiers) v.drawn = false;
  if (!draw) return;
  const setup = gunArt ? setupAmount(u.setup, u.setupTimer, u.def.setupSeconds, u.def.packSeconds) : 1;
  if (gunArt) {
    // The whole gun traverses: draw it facing its line of fire (the art's turret yaw stays 0).
    const p = h.art!.tankPose();
    p.x = v.x; p.y = v.y; p.z = v.z; p.heading = v.turretYaw; p.pitch = v.pitch; p.roll = v.roll; p.scale = spec.scale;
    p.turretRel = 0; p.recoil = v.recoil; p.color = v.color; p.gunElev = gunElevation(u.def.id, setup); p.setup = setup;
    h.art!.drawTankPosed(gunArt, v.id, dt);
  } else {
    if (spec.body) h.batch(spec.body).push(body, v.color);
    if (spec.turret) h.batch(spec.turret).push(turret, v.color);
  }
  if (u.upg !== 0 && spec.vehicle) drawTankUpgrades(h.batchOf, u, body, turret, v.color);
  if (!h.showSoldiers || spec.crew.length === 0) return;
  // 4.x crew batches only while the gun has no crew art (stage 12: not made for new-art guns).
  const kneelCrew = crewArt ? null : h.batch('soldierKneel');
  const standCrew = crewArt ? null : h.batch('soldier');
  const snap = !v.drawn;
  v.drawn = true;
  smoothSpeed(v, u.speedNow, dt);
  const cap = walkCap(v.spd);
  const sol = v.sol;
  if (crewArt) h.art!.squadLodOf(crewArt, v, spec.crew.length);
  // A gun at rest with its crew at their posts: their instances repeat frame to frame.
  const n = Math.min(v.members, spec.crew.length);
  // 5.1: the crew are drawn out from the gun by its own mid-zoom boost (lodTable.ts HARDWARE_BOOST);
  // they step in the unboosted frame, so a zoom moves them with the gun without a walk.
  const gb = gunArt ? h.art!.hardwareScaleAt(v.x, v.y, v.z) : 1;
  const key = crewArt ? crewKey(v, sol, n, setup) + gb * 1e7 : NaN;
  if (crewArt && key === key && h.art!.reuseGroup(crewArt, v.id, n, key)) {
    if (h.showBlobs) for (let k = 0; k < n; k++) crewBlob(h, sol, k, v.x, v.z, gb);
    return;
  }
  const start = crewArt ? h.art!.groupStartOf(crewArt, v, spec.crew.length) : 0;
  for (let k = 0; k < v.members && k < spec.crew.length; k++) {
    // Crew slots are fixed per gun (computed once into goal/cacheKneel).
    if (!v.laidOut) {
      for (let c = 0; c < spec.crew.length; c++) {
        crewSlot(u.vseed, c, _slot);
        v.goal[c * 2] = _slot[0] * spread;
        v.goal[c * 2 + 1] = _slot[1] * spread;
        v.cacheKneel[c] = spec.crew[c][2] !== vhash(u.vseed, c, 24) < 0.3 ? 1 : 0;
        v.offs[c * 2] = (vhash(u.vseed, c, 25) - 0.5) * 0.8;
      }
      v.laidOut = true;
    }
    // Slot in turret space around the gun's (unrecoiled) pivot at the unit origin, so the
    // crew walk around with the gun as it traverses instead of being carried rigidly.
    // After firing (v.recoil > 0), crew loader #1 steps forward to the breech to ram the next round.
    const te = turret.elements;
    const loadCycle = k === 1 && v.recoil > 0.05 ? Math.sin(v.recoil * Math.PI) : 0;
    const cx = v.goal[k * 2] + loadCycle * 1.15;
    const cz = v.goal[k * 2 + 1] * (1 - loadCycle * 0.55);
    const px = te[0] * cx + te[8] * cz + v.x;
    const pz = te[2] * cx + te[10] * cz + v.z;
    // At their posts the crew face the gun's line of fire.
    const rest = v.turretYaw - v.offs[k * 2];
    if (snap) snapSoldier(sol, k, px, pz, rest);
    stepSoldier(sol, k, px, pz, rest, cap, dt);
    const o = k * SOL_STRIDE;
    const sx = v.x + (sol[o + SX] - v.x) * gb;
    const sz = v.z + (sol[o + SZ] - v.z) * gb;
    const gy = h.ground(sx, sz);
    if (h.showBlobs) {
      // Through a scratch array (no boxed doubles per crew member; stage 12).
      const b = _blobIn;
      b[0] = sx; b[1] = gy; b[2] = sz; b[3] = sol[o + SC]; b[4] = sol[o + SS];
      h.soldierBlobAt(b, 0, false);
    }
    if (crewArt) {
      const posture = crewPosture(k, setup, sol[o + SV] > WALKING, v.recoil);
      if (key === key) h.art!.drawGroupMember(crewArt, v.id, spec.crew.length, k, sx, gy, sz, sol[o + SC], sol[o + SS], posture, sol[o + SV], crewVariant(crewArt.variants, k), v.color, SOLDIER_SCALE, u.vseed);
      else h.art!.drawSoldier(crewArt, v.id, spec.crew.length, k, sx, gy, sz, sol[o + SC], sol[o + SS], posture, sol[o + SV], false, crewVariant(crewArt.variants, k), v.color, SOLDIER_SCALE, u.vseed);
      continue;
    }
    const kneel = v.cacheKneel[k] === 1 && sol[o + SV] <= WALKING;
    const b = (kneel ? kneelCrew : standCrew)!;
    const at = b.next(v.color, kneel ? 0 : step.stride);
    writeYZcs(b.matrices, at, sx, gy, sz, sol[o + SC], -sol[o + SS], 0, SOLDIER_SCALE);
  }
  if (crewArt && key === key) h.art!.freezeGroup(crewArt, v.id, n, key, start);
}
