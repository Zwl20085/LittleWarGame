import * as THREE from 'three';
import { inTheAir, type Bomb, type Plane } from '../sim/air';
import { onGround } from '../sim/airfields';
import { STRIP } from '../sim/airstrip';
import { AIR, PLANE_KINDS } from '../sim/airTable';
import type { AirHeight } from './airHeight';
import { hardwareSurface } from './hardwareSurface';
import { tintedMaterial } from './instancing';
import { drawPlaneGlyph } from './planeGlyph';
import { attackGeometry, bombGeometry, bomberGeometry, fighterGeometry, reconGeometry } from './planeModels';
import type { SmokingPlane } from './fx/fxRouter';
import type { ScreenOverlay } from './screenOverlay';
import { counterAlpha } from './units/lodTable';

/**
 * 6.1 aircraft (sim/air.ts): a high-winged observation machine and a low-winged ground-attack one, their propellers, and the
 * bombs on their way down. A model looks along +x, y is up, and it is drawn larger than life like the trains: from the
 * height the battle is watched from a true wing would be a hyphen. On the ground it is as large as its stand allows, and grows as it
 * climbs. How high: airHeight.ts. From afar each has a sign over it as the units have their counters (`draw`). Bank and pitch come from the flight itself (the change of heading and height).
 */
/** (four sides at war have so many of a kind at most) */
const MAX = 120;
const MAX_BOMBS = 160;
const SCALE = 1.75;
/** It is as large as in the air from this height on (m above the ground). */
const GROWN_M = 45;

/** The bomber's propellers (x, y, z). */
const BOMBER_PROPS = [[4.75, -0.05, 3.9], [4.75, -0.05, -3.9], [4.75, 0.27, 7.8], [4.75, 0.27, -7.8]] as const;

/** Where the propeller of a machine with one engine turns, and how large. */
const NOSE: Readonly<Record<Plane['kind'], { readonly x: number; readonly r: number }>> = { recon: { x: 3.85, r: 1.35 }, fighter: { x: 4.2, r: 1.5 }, attack: { x: 4.45, r: 1.75 }, bomber: { x: 0, r: 1.75 } };

/** How long the sign of an aircraft is on the screen (px). */
const SIGN_PX: Readonly<Record<Plane['kind'], number>> = { recon: 20, fighter: 19, attack: 21, bomber: 27 };

interface Pose { bank: number; pitch: number; heading: number; /** Rolling as it falls (rad). */ roll: number }

export class PlaneView {
  readonly group = new THREE.Group();
  private readonly mat = hardwareSurface(tintedMaterial(0.62, 0.18), 'aircraft');
  private readonly discMat = new THREE.MeshBasicMaterial({ color: '#d8d5c8', transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide });
  private readonly bodies: Record<Plane['kind'], THREE.InstancedMesh>;
  private readonly discs: THREE.InstancedMesh;
  private readonly bombs: THREE.InstancedMesh;
  private readonly poses = new Map<number, Pose>();
  private readonly m = new THREE.Matrix4();
  private readonly p = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();
  /** How large each kind is drawn on its stand. */
  private readonly parked: Readonly<Record<Plane['kind'], { readonly size: number; /** From its middle down to its wheels, in its own metres. */ readonly wheels: number }>>;
  private readonly at = { x: 0, y: 0 };
  private readonly nose = { x: 0, y: 0 };
  /** The squadrons the player has selected (sim/air.ts Wing ids). */
  readonly selected = new Set<number>();
  /** Those that trail smoke in this frame (fxRouter.syncProjectiles). */
  readonly smoking: SmokingPlane[] = [];

  constructor(private readonly colorOf: (owner: number) => string, private readonly height: AirHeight) {
    this.group.name = 'planes';
    const mesh = (g: THREE.BufferGeometry, mat: THREE.Material, n: number, shadow: boolean): THREE.InstancedMesh => {
      const x = new THREE.InstancedMesh(g, mat, n);
      x.count = 0;
      x.castShadow = shadow;
      x.frustumCulled = false;
      this.group.add(x);
      return x;
    };
    this.bodies = { recon: mesh(reconGeometry(), this.mat, MAX, true), fighter: mesh(fighterGeometry(), this.mat, MAX, true), attack: mesh(attackGeometry(), this.mat, MAX, true), bomber: mesh(bomberGeometry(), this.mat, MAX, true) };
    const parked = (k: Plane['kind']) => { const g = this.bodies[k].geometry; g.computeBoundingBox(); const b = g.boundingBox!; return { size: Math.min(SCALE, (STRIP.standM - 2.5) / (b.max.z - b.min.z)), wheels: -b.min.y }; };
    this.parked = { recon: parked('recon'), fighter: parked('fighter'), attack: parked('attack'), bomber: parked('bomber') };
    this.discs = mesh(new THREE.CircleGeometry(1, 20).rotateY(Math.PI / 2), this.discMat, MAX * 6, false);
    this.bombs = mesh(bombGeometry(), this.mat, MAX_BOMBS, false);
  }

  /** Every frame, between the last two ticks (`alpha`). */
  update(planes: readonly Plane[], falling: readonly Bomb[], time: number, alpha: number, dt: number): void {
    const n = { recon: 0, fighter: 0, attack: 0, bomber: 0 };
    let discs = 0;
    this.smoking.length = 0;
    let bombs = 0;
    for (const b of falling) {
      if (bombs >= MAX_BOMBS) break;
      const f = Math.min(1, Math.max(0, 1 - (b.at - time) / AIR.bombFallS));
      // it starts under the machine and noses over as it falls
      const g = this.groundY(b.x, b.z);
      // (as high as the machine was drawn where it let go)
      const way = AIR.rows.attack.speed * AIR.bombFallS;
      const top = this.height.drawn(b.x - Math.cos(b.heading) * way, b.y, b.z - Math.sin(b.heading) * way);
      const back = (1 - f) * way;
      this.e.set(0, -b.heading, -f * 1.2, 'YXZ');
      this.p.set(b.x - Math.cos(b.heading) * back, g + (top - g) * (1 - f * f), b.z - Math.sin(b.heading) * back);
      this.bombs.setMatrixAt(bombs++, this.m.compose(this.p, this.q.setFromEuler(this.e), this.s.setScalar(SCALE)));
    }
    for (const p of planes) {
      const stands = p.state === 'ready' || p.state === 'refit';
      if (n[p.kind] >= MAX || (stands && p.ship !== null)) continue; // (what stands on a deck is drawn with the ship)
      let o = this.poses.get(p.id);
      if (!o) this.poses.set(p.id, (o = { bank: 0, pitch: 0, heading: p.heading, roll: 0 }));
      const x = p.px + (p.x - p.px) * alpha;
      const z = p.pz + (p.z - p.pz) * alpha;
      const true_ = p.py + (p.y - p.py) * alpha;
      const { size: small, wheels } = this.parked[p.kind];
      const up = p.ship !== null ? 1 : Math.min(1, Math.max(0, (true_ - this.groundY(x, z)) / GROWN_M));
      const size = small + (SCALE - small) * up;
      const y = this.height.drawn(x, true_, z) + (onGround(p) ? size * wheels : 0);
      if (dt > 0) {
        const turn = Math.atan2(Math.sin(p.heading - o.heading), Math.cos(p.heading - o.heading));
        const ease = Math.min(1, dt * 2.2);
        // the rate of turn of its row at full bank
        const rate = Math.min(1, Math.max(-1, turn / Math.max(1e-3, dt) / ((AIR.rows[p.kind].turnDegps * Math.PI) / 180)));
        o.heading = p.heading;
        o.bank += ((onGround(p) ? 0 : rate * 0.75) - o.bank) * ease;
        const way = Math.hypot(p.x - p.px, p.z - p.pz);
        o.pitch += ((way > 0.01 ? Math.atan2(p.y - p.py, way) : 0) * 0.7 - o.pitch) * ease;
        if (p.state === 'falling') o.roll += dt * 2.6 * (p.id % 2 ? 1 : -1);
      }
      if (p.hp < AIR.rows[p.kind].hp * 0.5 && !onGround(p)) this.smoking.push({ id: p.id, x: x - Math.cos(p.heading) * 3 * size, y: y + 0.3, z: z - Math.sin(p.heading) * 3 * size, falls: p.state === 'falling' });
      this.e.set(o.bank + o.roll, -p.heading, o.pitch, 'YZX');
      this.q.setFromEuler(this.e);
      this.p.set(x, y, z);
      const body = this.bodies[p.kind];
      const i = n[p.kind]++;
      body.setMatrixAt(i, this.m.compose(this.p, this.q, this.s.setScalar(size)));
      body.setColorAt(i, this.c.set(this.colorOf(p.owner)));
      if (stands) continue; // (its propeller stands)
      const nose = NOSE[p.kind].x;
      const r = NOSE[p.kind].r;
      for (const [px, py, pz] of p.kind === 'bomber' ? BOMBER_PROPS : [[nose, 0, 0]]) {
        this.p.set(x, y, z).add(this.s.set(px * size, py * size, pz * size).applyQuaternion(this.q));
        this.discs.setMatrixAt(discs++, this.m.compose(this.p, this.q, this.s.setScalar(r * size)));
      }
    }
    if (this.poses.size > planes.length + 20) for (const id of [...this.poses.keys()]) if (!planes.some((p) => p.id === id)) this.poses.delete(id);
    for (const k of PLANE_KINDS) this.flush(this.bodies[k], n[k]);
    this.flush(this.discs, discs);
    this.flush(this.bombs, bombs);
  }

  /** The signs, over the counters of the units; they fade out where those do, for by then the machines are large enough. */
  draw(o: ScreenOverlay, planes: readonly Plane[], alpha: number, ppm: number, scale: number): void {
    const k = counterAlpha(ppm, false);
    if (k <= 0) return;
    o.ctx.globalAlpha = k;
    for (const p of planes) {
      if (!inTheAir(p)) continue;
      const x = p.px + (p.x - p.px) * alpha;
      const z = p.pz + (p.z - p.pz) * alpha;
      const y = this.height.drawn(x, p.py + (p.y - p.py) * alpha, z);
      if (!o.project(x, y, z, this.at) || !o.onScreen(this.at)) continue;
      if (!o.project(x + Math.cos(p.heading) * 10, y, z + Math.sin(p.heading) * 10, this.nose)) continue;
      // (nearer, where the machine itself can be made out, above it and not on it)
      const up = Math.max(0, ppm - 0.7) * 26;
      drawPlaneGlyph(o.ctx, p.kind, this.at.x, this.at.y - up, SIGN_PX[p.kind] * scale, Math.atan2(this.nose.y - this.at.y, this.nose.x - this.at.x), this.colorOf(p.owner));
    }
    o.ctx.globalAlpha = 1;
  }

  /** `at`: where on the screen the aircraft is drawn. False: off it. */
  private place(o: ScreenOverlay, p: Plane, alpha: number): boolean {
    const x = p.px + (p.x - p.px) * alpha;
    const z = p.pz + (p.z - p.pz) * alpha;
    const y = this.height.drawn(x, p.py + (p.y - p.py) * alpha, z);
    return o.project(x, y, z, this.at) && o.onScreen(this.at);
  }

  /** The aircraft `ok` says yes to that is drawn nearest to the point (CSS px of the overlay), no farther than `maxPx`. */
  pick(o: ScreenOverlay, planes: readonly Plane[], alpha: number, ppm: number, at: { x: number; y: number }, maxPx: number, ok: (p: Plane) => boolean): Plane | null {
    let best: Plane | null = null;
    let bd = maxPx;
    for (const p of planes) {
      if ((p.ship !== null && !inTheAir(p)) || !ok(p) || !this.place(o, p, alpha)) continue;
      const d = Math.min(Math.hypot(this.at.x - at.x, this.at.y - at.y), Math.hypot(this.at.x - at.x, this.at.y - Math.max(0, ppm - 0.7) * 26 - at.y));
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  /** ... and all of them within the box. */
  inBox(o: ScreenOverlay, planes: readonly Plane[], alpha: number, a: { x: number; y: number }, b: { x: number; y: number }, ok: (p: Plane) => boolean): Plane[] {
    return planes.filter((p) => (p.ship === null || inTheAir(p)) && ok(p) && this.place(o, p, alpha) && this.at.x >= Math.min(a.x, b.x) && this.at.x <= Math.max(a.x, b.x) && this.at.y >= Math.min(a.y, b.y) && this.at.y <= Math.max(a.y, b.y));
  }

  /** Brackets round the aircraft of the squadrons that are selected, and a thin line to where each flies. */
  drawSelected(o: ScreenOverlay, planes: readonly Plane[], alpha: number, scale: number): void {
    if (this.selected.size === 0) return;
    const g = o.ctx;
    g.strokeStyle = '#f4ecd9';
    for (const p of planes) {
      if (!this.selected.has(p.wing) || (p.ship !== null && !inTheAir(p))) continue;
      const seen = this.place(o, p, alpha);
      const { x, y } = this.at;
      const to = p.state === 'home' ? null : p.aim;
      if (to && o.project(to.x, this.groundY(to.x, to.z), to.z, this.nose)) {
        g.globalAlpha = 0.5;
        g.lineWidth = 1.2;
        g.setLineDash([5, 5]);
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(this.nose.x, this.nose.y);
        g.stroke();
        g.setLineDash([]);
      }
      if (!seen) continue;
      const r = 15 * scale;
      g.globalAlpha = 0.95;
      g.lineWidth = 1.6;
      g.beginPath();
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
        g.moveTo(x + sx * r, y + sy * r * 0.5);
        g.lineTo(x + sx * r, y + sy * r);
        g.lineTo(x + sx * r * 0.5, y + sy * r);
      }
      g.stroke();
    }
    g.globalAlpha = 1;
  }

  groundY: (x: number, z: number) => number = () => 0;

  private flush(m: THREE.InstancedMesh, n: number): void {
    m.count = n;
    m.visible = n > 0;
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    for (const m of [this.bodies.recon, this.bodies.attack, this.bodies.bomber, this.discs, this.bombs]) { m.geometry.dispose(); m.dispose(); }
    this.mat.dispose();
    this.discMat.dispose();
  }
}
