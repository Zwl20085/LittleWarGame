/**
 * Start-screen camera: slow cinematic drifts over the live diorama. It cycles through the map's
 * picturesque places (scenicSpots.ts) and slots in live shots when the battle offers them (a
 * running train, a column on a road). Each shot is a slow lateral track with
 * a gentle push-in and yaw drift; cuts dip briefly to black. Deterministic order for a given
 * map (seeded, no Math.random), so the first shot matches the pre-rendered still.
 */
import type { GameRenderer } from '../../render/renderer';
import type { World } from '../../sim/world';
import { Rng } from '../../sim/rng';
import { columnSpot, SPOT_ZOOM, staticCycle, type MovingThing, type ScenicSpot } from './scenicSpots';

/** Shot pacing and motion (tunable). */
export const SCENIC = {
  shotSeconds: 15,
  /** Dip-to-black lead before a cut (s). */
  fadeLead: 0.45,
  /** Lateral track speed (m/s) and its share of the view height per shot. */
  trackMps: 3.2,
  /** Push-in over a shot (zoom multiplier at its end). */
  pushIn: 1.12,
  /** Yaw drift (rad/s). */
  yawRate: 0.012,
  /** Cinematic pitch (degrees; the rig's player floor is 35, the menu lowers it to this). */
  elevationDeg: 23,
  /** Every Nth shot is a live one (column/train/battle) when available. */
  liveEvery: 3,
  /**
   * Composition: the subject sits this share of the half-width right of centre, clear of the
   * menu column on the left.
   */
  subjectRight: 0.3,
} as const;

function centreSpot(world: World): ScenicSpot {
  return { kind: 'battle', x: world.terrain.width / 2, z: world.terrain.depth / 2, heading: -Math.PI / 2, zoom: SPOT_ZOOM.battle, score: 0 };
}

export class ScenicDirector {
  private readonly cycle: ScenicSpot[];
  private readonly rng: Rng;
  private idx = 0;
  private shot: ScenicSpot | null = null;
  private t = 0;
  private dipping = false;
  private side = 1;
  private liftTimer = 0;

  constructor(
    private readonly world: World,
    private readonly renderer: GameRenderer,
    private readonly fadeEl: HTMLElement,
    private readonly still: boolean,
  ) {
    this.cycle = staticCycle(world.map, 6);
    if (this.cycle.length === 0) this.cycle.push(centreSpot(world));
    this.rng = new Rng(world.map.seed ^ 0x51ced);
  }

  start(): void {
    this.frame(this.cycle[0]);
  }

  update(dt: number): void {
    const s = this.shot;
    if (!s || this.still) return;
    const rig = this.renderer.rig;
    this.t += dt;
    const k = Math.min(1, this.t / SCENIC.shotSeconds);
    if (s.kind !== 'train') {
      // Track sideways across the view (perpendicular to the heading), so the frame keeps revealing.
      const px = -Math.sin(s.heading) * this.side, pz = Math.cos(s.heading) * this.side;
      const off = (k - 0.5) * SCENIC.trackMps * SCENIC.shotSeconds;
      const c = this.composed(s);
      rig.lookAt(c.x + px * off, c.z + pz * off);
    }
    rig.rotate(SCENIC.yawRate * this.side * dt);
    rig.setZoom(s.zoom * (1 + (SCENIC.pushIn - 1) * k));
    const left = SCENIC.shotSeconds - this.t;
    if (left < SCENIC.fadeLead && !this.dipping) {
      this.dipping = true;
      this.fadeEl.classList.add('dip');
    }
    if (left <= 0) this.next();
  }

  dispose(): void {
    clearTimeout(this.liftTimer);
    this.renderer.rig.follow = null;
  }

  private next(): void {
    this.idx++;
    const live = this.idx % SCENIC.liveEvery === SCENIC.liveEvery - 1 ? this.liveSpot() : null;
    this.frame(live ?? this.cycle[this.idx % this.cycle.length]);
  }

  /** Frame a shot at once (behind the dip), then lift the black after a beat. */
  private frame(s: ScenicSpot): void {
    const rig = this.renderer.rig;
    this.shot = s;
    this.t = 0;
    this.side = this.rng.next() < 0.5 ? -1 : 1;
    rig.follow = s.kind === 'train' ? this.trainFollow() : null;
    rig.faceHeading(s.heading, true);
    rig.setElevation(SCENIC.elevationDeg);
    rig.setZoom(s.zoom);
    const c = this.composed(s);
    rig.lookAt(c.x, c.z);
    this.dipping = false;
    clearTimeout(this.liftTimer);
    this.liftTimer = window.setTimeout(() => this.fadeEl.classList.remove('dip'), 140);
  }

  /** Screen-centre target that puts the subject right of centre (screen right = (-sin h, cos h)). */
  private composed(s: ScenicSpot): { x: number; z: number } {
    const rig = this.renderer.rig;
    const o = SCENIC.subjectRight * (160 / s.zoom) * rig.aspect;
    return { x: s.x + Math.sin(s.heading) * o, z: s.z - Math.cos(s.heading) * o };
  }

  /** A running train first, then a marching column (null = keep to the static cycle). */
  private liveSpot(): ScenicSpot | null {
    const tr = this.world.transport?.trains.find((x) => x.state === 'running');
    if (tr) return { kind: 'train', x: tr.pos.x, z: tr.pos.z, heading: tr.heading + Math.PI / 2, zoom: SPOT_ZOOM.train, score: 1 };
    const movers: MovingThing[] = [];
    for (const u of this.world.aliveUnits) {
      if (!u.moving || u.fixed || u.speedNow < 0.5) continue;
      movers.push({ x: u.pos.x, z: u.pos.z, heading: u.heading, w: u.def.kind === 'vehicle' ? 3 : 1 });
    }
    return columnSpot(movers);
  }

  private trainFollow(): () => { readonly x: number; readonly z: number } | null {
    return () => this.world.transport?.trains.find((x) => x.state === 'running')?.pos ?? null;
  }
}
