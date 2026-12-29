import * as THREE from 'three';
import type { Terrain } from '../sim/terrain';
import type { Faction, Objective } from '../sim/types';
import { WIND } from './effects';
import { FLAG_TIME } from './flags';

/** Radius (m) about a marker's mast foot that must miss the view before it is left out: its ring, mast and long evening shadow. */
const CULL_R = 70;

/**
 * Settlement markers (pole, cloth flag, owner ring, capture-progress arc) for every objective,
 * drawn as four instanced meshes instead of four meshes per settlement: on a 150-settlement map
 * that is 4 scene objects and 2 shadow casters instead of ~600 and ~300. Only the markers near the
 * view are instances (cull): their list and buffers are rewritten when it changes, or when an owner,
 * contest state or capture progress in it does; an arc is drawn only while a capture is under way.
 */

export class ObjectiveMarkers {
  readonly group = new THREE.Group();
  private readonly poles: THREE.InstancedMesh;
  private readonly flags: THREE.InstancedMesh;
  private readonly rings: THREE.InstancedMesh;
  private readonly arcs: THREE.InstancedMesh;
  private readonly arcFrac: THREE.InstancedBufferAttribute;
  private readonly index = new Map<string, number>();
  /** Last synced state per objective (owner, contested, progress leader, progress fraction). */
  private readonly lastOwner: Int16Array;
  private readonly lastContested: Uint8Array;
  private readonly lastLeader: Int16Array;
  private readonly lastFrac: Float32Array;
  /** Per objective: ground point, ring and flag colours, arc colour (what the instances are written from). */
  private readonly at: Float32Array;
  private readonly flagCol: Float32Array;
  private readonly ringCol: Float32Array;
  private readonly arcCol: Float32Array;
  /** Objectives drawn now, in order; `next` is this frame's. */
  private shown: Int32Array;
  private next: Int32Array;
  private nShown = -1;
  private dirty = true;
  private readonly frustum = new THREE.Frustum();
  private readonly pv = new THREE.Matrix4();
  private readonly ball = new THREE.Sphere(new THREE.Vector3(), CULL_R);
  private readonly flagQ = new THREE.Quaternion();
  private readonly m = new THREE.Matrix4();
  private readonly color = new THREE.Color();
  private readonly neutral = new THREE.Color('#d8cfb8');
  private readonly contestedColor = new THREE.Color('#e0b050');

  constructor(objectives: readonly Objective[], terrain: Terrain) {
    const n = objectives.length;
    const windYaw = -Math.atan2(WIND.z, WIND.x);
    const poleGeo = new THREE.CylinderGeometry(0.25, 0.25, 14, 6);
    this.poles = new THREE.InstancedMesh(poleGeo, new THREE.MeshStandardMaterial({ color: '#4a4236' }), n);
    this.poles.castShadow = true;
    this.flags = new THREE.InstancedMesh(flagGeometry(), clothMaterial(), n);
    this.flags.castShadow = true;
    const ringGeo = new THREE.RingGeometry(28.5, 30, 48).rotateX(-Math.PI / 2);
    this.rings = new THREE.InstancedMesh(ringGeo, new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.65, depthWrite: false }), n);
    this.rings.renderOrder = 2;
    const arcGeo = new THREE.RingGeometry(26, 28.4, 48, 1, Math.PI / 2, -Math.PI * 2).rotateX(-Math.PI / 2);
    this.arcFrac = new THREE.InstancedBufferAttribute(new Float32Array(n), 1);
    this.arcFrac.setUsage(THREE.DynamicDrawUsage);
    arcGeo.setAttribute('aFrac', this.arcFrac);
    this.arcs = new THREE.InstancedMesh(arcGeo, arcMaterial(), n);
    this.arcs.renderOrder = 3;
    this.lastOwner = new Int16Array(n).fill(-9);
    this.lastContested = new Uint8Array(n).fill(9);
    this.lastLeader = new Int16Array(n).fill(-9);
    this.lastFrac = new Float32Array(n).fill(-1);
    this.flagQ.setFromAxisAngle(UP, windYaw);
    this.at = new Float32Array(n * 3);
    this.flagCol = new Float32Array(n * 3);
    this.ringCol = new Float32Array(n * 3);
    this.arcCol = new Float32Array(n * 3);
    this.shown = new Int32Array(n);
    this.next = new Int32Array(n);
    objectives.forEach((o, i) => {
      this.index.set(o.id, i);
      this.at.set([o.pos.x, terrain.heightAt(o.pos.x, o.pos.z), o.pos.z], i * 3);
      for (const c of [this.flagCol, this.ringCol, this.arcCol]) this.neutral.toArray(c, i * 3);
    });
    // Instance colours exist from the start: the program variant does not change when the first is set.
    for (const im of [this.flags, this.rings, this.arcs]) if (n) im.setColorAt(0, this.neutral);
    for (const im of [this.poles, this.flags, this.rings, this.arcs]) {
      im.frustumCulled = false; // cull() picks the instances
      im.count = 0;
      im.matrixAutoUpdate = false;
      this.group.add(im);
    }
    this.group.matrixAutoUpdate = false;
  }

  /** Reflect owners, contests and capture progress (drawn by the next cull). */
  sync(objectives: readonly Objective[], factions: readonly Faction[], captureSecondsOf: (o: Objective) => number): void {
    for (const o of objectives) {
      const i = this.index.get(o.id);
      if (i === undefined) continue;
      const contested = o.contested ? 1 : 0;
      if (o.owner !== this.lastOwner[i] || contested !== this.lastContested[i]) {
        this.lastOwner[i] = o.owner;
        this.lastContested[i] = contested;
        const own = o.owner >= 0 ? this.color.set(factions[o.owner].color) : this.neutral;
        own.toArray(this.flagCol, i * 3);
        (o.contested ? this.contestedColor : own).toArray(this.ringCol, i * 3);
        this.dirty = true;
      }
      let leader = -1;
      let best = 0;
      for (const k in o.progress) {
        const v = o.progress[k as unknown as number];
        if (v > best) { best = v; leader = Number(k); }
      }
      // (as stored, in single precision: else most values would never compare equal)
      const frac = Math.fround(leader >= 0 ? Math.min(1, best / captureSecondsOf(o)) : 0);
      if (frac !== this.lastFrac[i]) {
        this.lastFrac[i] = frac;
        this.dirty = true;
      }
      if (leader !== this.lastLeader[i]) {
        this.lastLeader[i] = leader;
        if (leader >= 0) this.color.set(factions[leader].color).toArray(this.arcCol, i * 3);
        this.dirty = true;
      }
    }
  }

  /** Write the instances of the markers in this view (nothing is written while neither view nor state change them). */
  cull(camera: THREE.Camera): void {
    this.frustum.setFromProjectionMatrix(this.pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    let n = 0;
    let same = true;
    for (let i = 0; i < this.next.length; i++) {
      this.ball.center.fromArray(this.at, i * 3);
      if (!this.frustum.intersectsSphere(this.ball)) continue;
      if (this.shown[n] !== i) same = false;
      this.next[n++] = i;
    }
    if (same && n === this.nShown && !this.dirty) return;
    this.dirty = false;
    this.nShown = n;
    [this.shown, this.next] = [this.next, this.shown];
    let arcs = 0;
    for (let k = 0; k < n; k++) {
      const i = this.shown[k];
      const x = this.at[i * 3], y = this.at[i * 3 + 1], z = this.at[i * 3 + 2];
      this.poles.setMatrixAt(k, this.m.makeTranslation(x, y + 7, z));
      this.flags.setMatrixAt(k, this.m.makeRotationFromQuaternion(this.flagQ).setPosition(x, y + 12, z));
      this.flags.setColorAt(k, this.color.fromArray(this.flagCol, i * 3));
      this.rings.setMatrixAt(k, this.m.makeTranslation(x, y + 1.2, z));
      this.rings.setColorAt(k, this.color.fromArray(this.ringCol, i * 3));
      if (this.lastFrac[i] <= 0) continue;
      this.arcs.setMatrixAt(arcs, this.m);
      this.arcs.setColorAt(arcs, this.color.fromArray(this.arcCol, i * 3));
      this.arcFrac.setX(arcs++, this.lastFrac[i]);
    }
    for (const [im, count] of [[this.poles, n], [this.flags, n], [this.rings, n], [this.arcs, arcs]] as const) {
      im.count = count;
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
    this.arcFrac.needsUpdate = true;
  }

  dispose(): void {
    for (const im of [this.poles, this.flags, this.rings, this.arcs]) {
      im.geometry.dispose();
      (im.material as THREE.Material).dispose();
    }
  }
}

const UP = new THREE.Vector3(0, 1, 0);
const FLAG_W = 6;
const FLAG_H = 3.6;

function flagGeometry(): THREE.BufferGeometry {
  return new THREE.PlaneGeometry(FLAG_W, FLAG_H, 10, 1).translate(FLAG_W / 2, 0, 0);
}

/** Same travelling-wave cloth as flags.ts, phased by the instance position (instanced variant). */
function clothMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', side: THREE.DoubleSide, roughness: 1 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uFlagTime = FLAG_TIME;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uFlagTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float fly = clamp(position.x / ${FLAG_W.toFixed(1)}, 0.0, 1.0);
        float ph = instanceMatrix[3].x * 0.13 + instanceMatrix[3].z * 0.07;
        transformed.z += sin(position.x * 1.15 - uFlagTime * 5.5 + ph) * 0.42 * fly
          + sin(position.x * 2.3 + position.y * 0.8 - uFlagTime * 8.0 + ph) * 0.12 * fly;
        transformed.y -= fly * fly * 0.35;`,
      );
  };
  mat.customProgramCacheKey = () => 'cloth-flag-instanced';
  return mat;
}

/** Capture arc: a full ring whose visible angular span is the per-instance fraction `aFrac`. */
function arcMaterial(): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.85, depthWrite: false });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aFrac;\nvarying float vFrac;\nvarying vec2 vArc;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFrac = aFrac;\nvArc = vec2(position.x, position.z);');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vFrac;\nvarying vec2 vArc;')
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
        // Angle measured clockwise from "north" (−z), matching the ring's start angle of π/2.
        float ang = atan(vArc.x, -vArc.y);
        if (ang < 0.0) ang += 6.2831853;
        if (vFrac <= 0.0 || ang > vFrac * 6.2831853) discard;`,
      );
  };
  mat.customProgramCacheKey = () => 'capture-arc';
  return mat;
}
