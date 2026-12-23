import * as THREE from 'three';
import { BRIDGE_STATE, bridgeView } from '../sim/bridgeDamage';
import { bridgeSites, type BridgeSite } from '../sim/bridgeSites';
import { chargePoints } from '../sim/demolition';
import type { World } from '../sim/world';

/**
 * 6.0 stage C: a bridge going down, drawn (docs/V6_DESIGN.md 4.5: "animation of the span collapsing"). The sim cuts
 * the crossing at once (bridgeCut.ts) and the bridge art switches to its destroyed look, the wreck in the river
 * (water/bridgeArt.ts); this view plays what happens in between, for a few seconds:
 *  - charges on a span (BridgeView.charge) show as satchels at the pier lines, with a lamp when they are ready;
 *  - on the fall the charges flash, the deck breaks at the pier lines into slabs, each slab hinges on one end and
 *    drops into the river (a splash and spray where it lands, dust where it broke), settles tilted and sinks out
 *    of sight under the wreck the art leaves.
 * No camera shake, no lights, no new assets: boxes of the bridge's own colours in two instanced meshes (slabs,
 * satchels) and one of flashes; splash and dust are the effect system's existing recipes. On the low tier the spray
 * and dust are left out and half the slabs are drawn. Reads the bridge ledger only; plays on real effect time.
 */
export const COLLAPSE = {
  /** The charges flash for this long (s), the slabs start to go within `staggerS` of each other. */
  flashS: 0.28,
  staggerS: 0.16,
  /** Fall: gravity (m/s2), hinge turn rate (rad/s), the angle a slab comes to rest at (rad). */
  g: 9.8,
  turn: 1.5,
  restAngle: 0.62,
  /** After landing a slab settles for `settleS`, then sinks by `sinkM` over `sinkS` and is gone. */
  settleS: 2.2,
  sinkS: 5,
  sinkM: 3.2,
  /** Deck thickness and width of a slab (m). */
  thickM: 0.9,
  widthM: 7.6,
  /** Most slabs and satchels drawn at once. */
  maxSlabs: 96,
  maxCharges: 96,
} as const;

interface Slab {
  /** Centre along the span (m from its middle) and length. */
  readonly along: number;
  readonly len: number;
  /** +1 / -1: the end that stays up longest. */
  readonly hinge: number;
  readonly delay: number;
  landed: boolean;
  landedAt: number;
}

interface Fall {
  readonly site: BridgeSite;
  readonly surf: number;
  readonly slabs: Slab[];
  readonly blown: boolean;
  t: number;
}

/** What the collapse asks of the effect system (renderer.ts wires FxRouter.fire in). */
export type SpanFx = (recipe: 'impact.water' | 'impact.ground', x: number, y: number, z: number, scale: number, seed: number) => void;

const BOX = new THREE.BoxGeometry(1, 1, 1);

/** The slabs of a span: it breaks at its charge lines (demolition.chargePoints). Pure. */
export function slabsFor(site: Pick<BridgeSite, 'x' | 'z' | 'angle' | 'length'>, lowTier: boolean): { along: number; len: number; hinge: number; delay: number }[] {
  const cuts = chargePoints(site).map((p) => (p.x - site.x) * Math.cos(site.angle) + (p.z - site.z) * Math.sin(site.angle)).sort((a, b) => a - b);
  const edges = [-site.length / 2, ...cuts, site.length / 2];
  const out: { along: number; len: number; hinge: number; delay: number }[] = [];
  for (let k = 0; k + 1 < edges.length; k++) {
    // The bank slabs hang from their abutment; the others alternate.
    const hinge = k === 0 ? -1 : k === edges.length - 2 ? 1 : k % 2 ? 1 : -1;
    // The middle goes first.
    const mid = (edges.length - 2) / 2;
    out.push({ along: (edges[k] + edges[k + 1]) / 2, len: edges[k + 1] - edges[k], hinge, delay: COLLAPSE.flashS * 0.5 + Math.abs(k - mid) * COLLAPSE.staggerS });
  }
  return lowTier ? out.filter((_, k) => k % 2 === 0 || out.length <= 3) : out;
}

/** Pose of a slab `t` s after its own start: drop (m below the deck), tilt (rad), and whether it has reached the water `fallM` below. Pure. */
export function slabPose(t: number, fallM: number): { drop: number; tilt: number; landed: boolean } {
  if (t <= 0) return { drop: 0, tilt: 0, landed: false };
  const tLand = Math.sqrt((2 * Math.max(0.5, fallM)) / COLLAPSE.g);
  if (t < tLand) return { drop: 0.5 * COLLAPSE.g * t * t, tilt: Math.min(COLLAPSE.restAngle, COLLAPSE.turn * t), landed: false };
  const after = t - tLand;
  const sink = after <= COLLAPSE.settleS ? 0 : Math.min(1, (after - COLLAPSE.settleS) / COLLAPSE.sinkS) * COLLAPSE.sinkM;
  return { drop: fallM + sink, tilt: COLLAPSE.restAngle, landed: true };
}

export class BridgeCollapse {
  readonly group = new THREE.Group();
  private readonly slabMesh: THREE.InstancedMesh;
  private readonly chargeMesh: THREE.InstancedMesh;
  private readonly flashMesh: THREE.InstancedMesh;
  private readonly falls: Fall[] = [];
  private prev: Uint8Array | null = null;
  private version = -1;
  private chargeSig = '';
  private clock = 0;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly qy = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly Y = new THREE.Vector3(0, 1, 0);

  constructor(private readonly world: World, private readonly fx: SpanFx | null) {
    this.group.name = 'bridgeCollapse';
    const mk = (mat: THREE.Material, cap: number, name: string): THREE.InstancedMesh => {
      const mesh = new THREE.InstancedMesh(BOX, mat, cap);
      mesh.name = name;
      mesh.count = 0;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      return mesh;
    };
    this.slabMesh = mk(new THREE.MeshStandardMaterial({ color: '#8f8676', roughness: 0.95, metalness: 0.02 }), COLLAPSE.maxSlabs, 'bridgeCollapse:slabs');
    this.slabMesh.castShadow = true;
    this.chargeMesh = mk(new THREE.MeshStandardMaterial({ color: '#4a4334', roughness: 1, metalness: 0 }), COLLAPSE.maxCharges, 'bridgeCollapse:charges');
    this.flashMesh = mk(new THREE.MeshBasicMaterial({ color: '#ffd9a0', transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }), COLLAPSE.maxCharges, 'bridgeCollapse:flash');
  }

  /** Falls being played (tests, the lab readout). */
  get active(): number {
    return this.falls.length;
  }

  /** Start the fall of site `i` now (the poll calls it on a state change; labs and the screenshot hook call it directly). */
  start(i: number, blown: boolean, lowTier: boolean): void {
    const site = bridgeSites(this.world.terrain)[i];
    if (!site) return;
    const t = this.world.terrain;
    const ci = Math.min(t.nx - 1, Math.max(0, Math.round(site.x / t.cell)));
    const cj = Math.min(t.nz - 1, Math.max(0, Math.round(site.z / t.cell)));
    const ws = t.waterSurface[cj * t.nx + ci];
    const surf = Number.isNaN(ws) ? site.deckY - 3 : ws;
    this.falls.push({ site, surf, blown, t: 0, slabs: slabsFor(site, lowTier).map((s) => ({ ...s, landed: false, landedAt: 0 })) });
  }

  /** Per frame: `dt` = effect time (0 while the war is paused), `tier` = the renderer's quality level (2 = low). */
  update(dt: number, tier: number): void {
    const v = bridgeView(this.world);
    const low = tier >= 2;
    if (v.version !== this.version) {
      this.version = v.version;
      if (this.prev && this.prev.length === v.state.length) {
        for (let i = 0; i < v.state.length; i++) {
          const down = v.state[i] === BRIDGE_STATE.destroyed || v.state[i] === BRIDGE_STATE.repairing;
          const was = this.prev[i] === BRIDGE_STATE.destroyed || this.prev[i] === BRIDGE_STATE.repairing;
          if (down && !was) this.start(i, v.blown[i] === 1, low);
        }
      }
      this.prev = v.state.slice();
      this.syncCharges(v.charge);
    }
    this.clock += dt;
    this.blinkCharges(v.charge);
    if (this.falls.length === 0) {
      if (this.slabMesh.count !== 0) { this.slabMesh.count = 0; this.flashMesh.count = 0; }
      return;
    }
    let n = 0;
    let nf = 0;
    for (let k = this.falls.length - 1; k >= 0; k--) {
      const f = this.falls[k];
      f.t += dt;
      const s = f.site;
      const c = Math.cos(s.angle);
      const sn = Math.sin(s.angle);
      const fallM = Math.max(1, s.deckY - COLLAPSE.thickM / 2 - f.surf + 0.3);
      let done = true;
      this.qy.setFromAxisAngle(this.Y, -s.angle);
      for (let j = 0; j < f.slabs.length; j++) {
        const sl = f.slabs[j];
        const pose = slabPose(f.t - sl.delay, fallM);
        const x = s.x + c * sl.along;
        const z = s.z + sn * sl.along;
        if (pose.landed && !sl.landed) {
          sl.landed = true;
          sl.landedAt = f.t;
          // Where it hits the river: a splash; on the low tier only every other slab's.
          if (this.fx && (!low || j % 2 === 0)) this.fx('impact.water', x, f.surf, z, Math.min(1.6, 0.7 + sl.len / 20), (s.id * 131 + j * 17) | 0);
        }
        if (pose.drop < fallM + COLLAPSE.sinkM - 0.01) done = false;
        if (n >= COLLAPSE.maxSlabs) continue;
        // Hinged: the far end drops faster, so the slab tips about the hinge end while it falls.
        this.e.set(0, 0, -sl.hinge * pose.tilt);
        this.q.setFromEuler(this.e).premultiply(this.qy);
        this.p.set(x, s.deckY - COLLAPSE.thickM / 2 - pose.drop, z);
        this.s.set(sl.len * 0.985, COLLAPSE.thickM, Math.min(COLLAPSE.widthM, s.halfWidth * 2));
        this.m.compose(this.p, this.q, this.s);
        this.slabMesh.setMatrixAt(n++, this.m);
      }
      // The charges flash at the pier lines; dust where the deck breaks (not on the low tier).
      if (f.blown && f.t < COLLAPSE.flashS) {
        const k01 = 1 - f.t / COLLAPSE.flashS;
        for (const p of chargePoints(s)) {
          if (nf >= COLLAPSE.maxCharges) break;
          this.p.set(p.x, s.deckY - 0.8, p.z);
          this.s.setScalar(1.2 + 3.2 * k01);
          this.m.compose(this.p, this.qy, this.s);
          this.flashMesh.setMatrixAt(nf++, this.m);
        }
      }
      if (f.t - dt <= 0 && this.fx && !low) {
        for (const [j, p] of chargePoints(s).entries()) this.fx('impact.ground', p.x, s.deckY, p.z, 0.7, (s.id * 977 + j * 53) | 0);
      }
      if (done) this.falls.splice(k, 1);
    }
    this.slabMesh.count = n;
    this.slabMesh.instanceMatrix.needsUpdate = true;
    this.flashMesh.count = nf;
    this.flashMesh.instanceMatrix.needsUpdate = true;
  }

  /** Satchels at the pier lines of every span that carries charges. */
  private syncCharges(charge: Uint8Array): void {
    let sig = '';
    for (let i = 0; i < charge.length; i++) if (charge[i] > 0) sig += `${i}:${charge[i] >= 255 ? 2 : charge[i] > 127 ? 1 : 0},`;
    if (sig === this.chargeSig) return;
    this.chargeSig = sig;
    const sites = bridgeSites(this.world.terrain);
    let n = 0;
    for (let i = 0; i < charge.length && n < COLLAPSE.maxCharges; i++) {
      if (charge[i] === 0) continue;
      const s = sites[i];
      const pts = chargePoints(s);
      // They appear one by one as the engineers lay them.
      const laid = Math.max(1, Math.ceil((charge[i] / 255) * pts.length));
      this.qy.setFromAxisAngle(this.Y, -s.angle);
      for (let k = 0; k < laid && n < COLLAPSE.maxCharges; k++) {
        for (const side of [-1, 1]) {
          if (n >= COLLAPSE.maxCharges) break;
          const off = side * (s.halfWidth - 0.5);
          this.p.set(pts[k].x - Math.sin(s.angle) * off, s.deckY + 0.3, pts[k].z + Math.cos(s.angle) * off);
          this.s.set(0.9, 0.6, 0.7);
          this.m.compose(this.p, this.qy, this.s);
          this.chargeMesh.setMatrixAt(n++, this.m);
        }
      }
    }
    this.chargeMesh.count = n;
    this.chargeMesh.instanceMatrix.needsUpdate = true;
  }

  /** Ready charges show a lamp that blinks (one flash instance per span, when no fall is playing). */
  private blinkCharges(charge: Uint8Array): void {
    if (this.falls.length > 0) return;
    let n = 0;
    if (Math.floor(this.clock * 2) % 2 === 0) {
      const sites = bridgeSites(this.world.terrain);
      for (let i = 0; i < charge.length && n < COLLAPSE.maxCharges; i++) {
        if (charge[i] < 255) continue;
        const s = sites[i];
        this.p.set(s.x, s.deckY + 1.1, s.z);
        this.s.setScalar(0.55);
        this.m.compose(this.p, this.qy.identity(), this.s);
        this.flashMesh.setMatrixAt(n++, this.m);
      }
    }
    if (n === 0 && this.flashMesh.count === 0) return;
    this.flashMesh.count = n;
    this.flashMesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    for (const mesh of [this.slabMesh, this.chargeMesh, this.flashMesh]) {
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    }
  }
}
