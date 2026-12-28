import { arcOf, widthAtS } from '../../sim/riverProfile';
import * as THREE from 'three';
import type { Terrain } from '../../sim/terrain';
import { buildBridges } from '../bridges';
import { WaterView } from '../water';
import type { ApproachRamp } from './approach';
import { BridgeArt, DECK_DROP } from './bridgeArt';
import { MODULE_LEN, type CrossingInput, type RailWaterProbe, bridgeStateFromSearch, ROAD_HALF, type StubStates, bridgeType, pierSpots, planBridge, railCrossings, roadLengthAt, type BridgePlan } from './bridgeLayout';
import type { ShoreData } from './shoreField';
import { bridgeSites, nearestBridgeSite, type BridgeSite } from '../../sim/bridgeSites';
import type { RailCrossing } from '../railField';
import { TRACK_SPEC } from '../railField';
import { BRIDGE_DAMAGE, bridgeView, bridgesBlockMovement } from '../../sim/bridgeDamage';
import type { World } from '../../sim/world';
import { INTACT_LOOK, lookFor, siteIdsFor, stubLooksFor } from './bridgeStates';
import { placeShoreProps } from './shoreProps';
import { ShorePropsView } from './shorePropsView';
import { SHORE_UNIFORMS } from './shoreShader';
import type { PierSpot } from './waterField';
import { WaterSurface, seasonFromSearch } from './waterSurface';
import { RailCrossingSync, matchCrossings, type SetCrossingState } from './railCrossingState';

/** Approach ramps for the road bridges (rail approaches are railField's track bed). */
export function approachRamps(plans: readonly BridgePlan[]): ApproachRamp[] {
  return plans.filter((p) => p.type !== 'rail').map((p) => ({
    x: p.x, z: p.z, angle: p.angle, length: p.length, halfWidth: ROAD_HALF[p.type],
    deck: p.deckY - DECK_DROP[p.type], endLen: MODULE_LEN[p.type as 'arch' | 'truss' | 'timber'].end,
  }));
}

/** The parts of railField the water uses (railField.ts, owned by the trains engineer). */
export interface RailFieldLike {
  railCrossings(): readonly RailCrossing[];
  setGirdersVisible(on: boolean): void;
  /** Per-crossing state with the fallen span's gap range (railField.setCrossingState). */
  setCrossingState?: SetCrossingState;
}

/** The one place that names railField's crossing-state API (null until it exists). */
export function railCrossingControl(rail: RailFieldLike): SetCrossingState | null {
  return rail.setCrossingState ? rail.setCrossingState.bind(rail) : null;
}

/** Rail span deck plate top under the module origin plus DECK_DROP.rail (m; bridge_modules.py R_DECK). */
const RAIL_DECK_BELOW_ORIGIN = 0.1;

/** A railField crossing (bridged track pieces, bed height y) as a rail bridge with its abutments on the banks. */
export function railCrossingInput(c: RailCrossing): CrossingInput {
  const len = Math.hypot(c.x1 - c.x0, c.z1 - c.z0) + 2 * MODULE_LEN.rail.end;
  // Sleepers sit on the deck plate: its top (module y = -0.05 under the origin at deckY - 0.05)
  // at the crossing's y + TRACK_SPEC.sleeperBottomY. Local +x runs from the crossing's first end
  // (x0, z0), where railField's track and the repair span both start.
  return { x: (c.x0 + c.x1) / 2, z: (c.z0 + c.z1) / 2, angle: Math.atan2(c.z1 - c.z0, c.x1 - c.x0), length: len, deckY: c.y + TRACK_SPEC.sleeperBottomY + RAIL_DECK_BELOW_ORIGIN, bedWidth: 2 * TRACK_SPEC.bedHalfTop };
}

/**
 * Rail plans from railField's crossings: a crossing within 15 m of a rail plan replaces it (index,
 * plan); the others (lines built during the match) are added.
 */
export function railPlanUpdates(list: readonly RailCrossing[], plans: readonly BridgePlan[]): { replace: [number, BridgePlan][]; add: BridgePlan[] } {
  const replace: [number, BridgePlan][] = [];
  const add: BridgePlan[] = [];
  for (const c of list) {
    const plan = planBridge(railCrossingInput(c), 'rail');
    const k = plans.findIndex((p) => p.type === 'rail' && Math.hypot(p.x - plan.x, p.z - plan.z) < 15);
    if (k >= 0) replace.push([k, plan]);
    else if (!add.some((p) => Math.hypot(p.x - plan.x, p.z - plan.z) < 15)) add.push(plan);
  }
  return { replace, add };
}

/** What the terrain view hands over when the 5.0 water is on (computed once with the tiles). */
export interface WaterInputs {
  readonly plans: readonly BridgePlan[];
  readonly shore: ShoreData;
  readonly roadDist: ArrayLike<number>;
  heightAt(x: number, z: number): number;
}

/** `?water=old` keeps the 4.x river sheet and bridges (the "before" of the water A/B). */
export function waterFromSearch(search: string): 'old' | 'new' {
  return new URLSearchParams(search).get('water') === 'old' ? 'old' : 'new';
}

/** Bridges of the map: the fixed road bridges and the rail lines' water crossings. */
/** Water depth over the drawn ground and the water surface at a point (rail crossing search). */
export function waterProbe(t: Terrain, heights: ArrayLike<number>): RailWaterProbe {
  const cellAt = (x: number, z: number): number => Math.min(t.nz - 1, Math.max(0, Math.round(z / t.cell))) * t.nx + Math.min(t.nx - 1, Math.max(0, Math.round(x / t.cell)));
  return {
    depthAt: (x: number, z: number) => { const k = cellAt(x, z); const s = t.waterSurface[k]; return Number.isNaN(s) ? -1 : s - heights[k]; },
    surfaceAt: (x: number, z: number) => t.waterSurface[cellAt(x, z)],
  };
}

export function planBridges(t: Terrain, heights: ArrayLike<number>): BridgePlan[] {
  const plans: BridgePlan[] = [];
  for (const b of t.bridges) {
    if (b.kind === 'pontoon') continue;
    plans.push(planBridge(b, bridgeType(b.length, roadLengthAt(t.def.roads, b.x, b.z))));
  }
  const probe = waterProbe(t, heights);
  for (const l of t.def.rails ?? []) for (const c of railCrossings(l.pts, probe)) plans.push(planBridge(c, 'rail'));
  return plans;
}

/**
 * Timber trestle bents under an engineer road's water gap (railField draws its plank deck at the
 * water level + 1.2 m): the bents' cap meets the deck's underside.
 */
export function gapTrestle(a: { x: number; z: number }, b: { x: number; z: number }, water: number): BridgePlan {
  const len = Math.hypot(b.x - a.x, b.z - a.z) + 4;
  const p = planBridge({ x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, angle: Math.atan2(b.z - a.z, b.x - a.x), length: len, deckY: water + GAP_DECK }, 'timber');
  return { ...p, parts: p.parts.filter((q) => q.module === 'timber.bent') };
}

/** Bent cap at railField's road deck underside (water + 1.2): module origin 0.62 m above it. */
const GAP_DECK = 1.2 + 0.62 + DECK_DROP.timber;

/**
 * The 5.0 water: the river sheet, the shore term of the ground, reeds and bank stones and the
 * authored bridges, with the 4.x sheet and bridges kept beside them for the same-session A/B
 * (`setEnabled`). With `?water=old` only the 4.x parts are built.
 */
export class WaterArt {
  readonly group = new THREE.Group();
  readonly surface: WaterSurface | null;
  readonly bridges: BridgeArt | null;
  readonly plans: readonly BridgePlan[];
  readonly props: ShorePropsView | null;
  private readonly winter: boolean;
  private readonly old: WaterView;
  private readonly oldBridges: THREE.Group;
  private enabled: boolean;
  private tier = -1;
  private readonly flag: StubStates;
  /** Sim bridge site per plan (-1: none; draws intact). */
  private readonly siteIds: number[];
  private readonly sites: readonly BridgeSite[];
  private railSeen: readonly RailCrossing[] | null = null;
  private girders: boolean | null = null;
  private railSync: RailCrossingSync | null = null;
  private railPlanOf: number[] = [];
  private bridgeVersion = -1;
  private transportVersion = -1;
  private readonly probe: RailWaterProbe;

  /** `inputs`: null keeps the 4.x water (`?water=old`). */
  constructor(terrain: Terrain, heights: Float32Array, tier: number, search: string, inputs: WaterInputs | null) {
    this.group.name = 'water';
    this.probe = waterProbe(terrain, heights);
    const fresh = inputs !== null && waterFromSearch(search) === 'new';
    this.old = new WaterView(terrain, heights);
    this.oldBridges = buildBridges(terrain);
    if (this.old.mesh) this.group.add(this.old.mesh);
    this.group.add(this.oldBridges);
    this.plans = fresh && inputs ? inputs.plans : [];
    const piers: PierSpot[] = this.plans.flatMap(pierSpots);
    // 6.0: the channel's own half width along a profiled river (the flow slows toward the banks of the water as it is there).
    const rivers = terrain.def.rivers.map((r) => ({ points: r.points, width: r.width, ...(r.profile ? { halves: Array.from(arcOf(r.points), (s) => widthAtS(r, s) / 2) } : {}) }));
    this.surface = fresh ? new WaterSurface(terrain, heights, rivers, piers, tier, seasonFromSearch(search)) : null;
    if (this.surface?.mesh) this.group.add(this.surface.mesh);
    // Bridge damage: the sim's per-crossing record (polled in update); `?bridges=damaged|
    // destroyed|repair|mixed` overrides it for the media.
    this.flag = bridgeStateFromSearch(search);
    this.sites = bridgeSites(terrain);
    this.siteIds = fresh ? siteIdsFor(this.plans, this.sites) : [];
    this.bridges = fresh ? new BridgeArt(this.plans, this.flag ? stubLooksFor(this.plans, this.flag) : []) : null;
    if (this.bridges) {
      this.bridges.onDebris = (spots) => this.surface?.setDebris(spots);
      this.group.add(this.bridges.group);
    }
    if (fresh && inputs) {
      const avoid = this.plans.map((p) => ({ x: p.x, z: p.z, r: p.length / 2 + 10 }));
      const placed = placeShoreProps({ nx: terrain.nx, nz: terrain.nz, cell: terrain.cell, heights, ground: terrain.ground, shore: inputs.shore, roadDist: inputs.roadDist, avoid, heightAt: inputs.heightAt, seed: terrain.def.seed });
      this.props = new ShorePropsView(placed.reeds, placed.stones, seasonFromSearch(search) === 'winter');
      this.group.add(this.props.group);
    } else this.props = null;
    this.winter = seasonFromSearch(search) === 'winter';
    this.enabled = fresh;
    this.setTier(tier);
    this.apply();
  }


  /**
   * Engineer road gaps built during the match: timber bents under railField's plank decks
   * (drawn intact; rail lines come from railField's crossings, pollRail).
   */
  private pollTransport(world: World): void {
    const st = world.transport;
    const art = this.bridges;
    if (!st || !art || st.version === this.transportVersion) return;
    this.transportVersion = st.version;
    const extra: BridgePlan[] = [];
    const have = (x: number, z: number): boolean => [...art.allPlans, ...extra].some((p) => Math.hypot(p.x - x, p.z - z) < 15);
    for (const r of st.builtRoads) {
      for (const [a, b] of r.gaps ?? []) {
        const w = this.probe.surfaceAt((a.x + b.x) / 2, (a.z + b.z) / 2);
        if (Number.isNaN(w) || have((a.x + b.x) / 2, (a.z + b.z) / 2)) continue;
        extra.push(gapTrestle(a, b, w));
      }
    }
    art.addPlans(extra);
  }

  /**
   * Rail bridges from railField's own crossing list (rebuilt with the track): each carries its
   * bed (width from TRACK_SPEC, height from the crossing); a crossing near a planned rail bridge
   * replaces it, a new one (a line built during the match) is added and matched to its sim site.
   * railField's own side girders go off while the authored rail bridges are drawn.
   */
  private pollRail(rail: RailFieldLike): void {
    const art = this.bridges;
    if (!art) return;
    const girders = !(this.enabled && art.loaded);
    if (girders !== this.girders) {
      this.girders = girders;
      rail.setGirdersVisible(girders);
    }
    this.railSync = this.railSync ?? new RailCrossingSync(railCrossingControl(rail));
    const list = rail.railCrossings();
    if (list === this.railSeen) {
      this.railSync.apply(this.railPlanOf, art.allLooks, art.allPlans);
      return;
    }
    this.railSeen = list;
    this.railSync.reset();
    const { replace, add } = railPlanUpdates(list, art.allPlans);
    for (const [k, plan] of replace) art.replacePlan(k, plan);
    for (const p of add) this.siteIds.push(nearestBridgeSite(this.sites, 'rail', p.x, p.z));
    art.addPlans(add, this.flag ? stubLooksFor(add, this.flag) : undefined);
    this.railPlanOf = matchCrossings(list, art.allPlans);
    this.bridgeVersion = -1;
  }

  /** Poll the sim's bridge record; rebuild the bridges only when its version moved. */
  private pollBridges(world: World): void {
    if (!this.bridges || this.flag) return;
    const v = bridgeView(world);
    if (v.version === this.bridgeVersion) return;
    this.bridgeVersion = v.version;
    const blocks = bridgesBlockMovement(world);
    this.bridges.setLooks(this.siteIds.map((id) => (id >= 0 && id < v.state.length ? lookFor(v.state[id], v.wear[id], BRIDGE_DAMAGE.damagedFrac, v.repair?.[id] ?? 0, blocks) : INTACT_LOOK)));
  }

  /** Render quality tier; follows the renderer's tier at run time. */
  setTier(tier: number): void {
    if (tier === this.tier) return;
    this.tier = tier;
    this.surface?.setTier(tier);
    this.props?.setTier(tier);
  }

  /** The river sheet drawn now (perf-attrib.mjs). */
  get mesh(): THREE.Object3D | null {
    return this.enabled && this.surface ? this.surface.mesh : this.old.mesh;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  /** Same-session A/B: the 5.0 water (true) or the 4.x sheet and bridges (false). */
  setEnabled(on: boolean): void {
    this.enabled = on && this.surface !== null;
    this.apply();
  }

  private apply(): void {
    const on = this.enabled;
    if (this.surface?.mesh) this.surface.mesh.visible = on;
    if (this.old.mesh) this.old.mesh.visible = !on;
    // The authored bridges replace the 4.x ones once they have loaded.
    const art = on && this.bridges !== null && this.bridges.loaded;
    this.oldBridges.visible = !art;
    if (this.bridges) this.bridges.group.visible = art;
    this.props?.setVisible(on);
    SHORE_UNIFORMS.uShoreOn.value = on ? 1 : 0;
    SHORE_UNIFORMS.uShoreIce.value = on && this.winter ? 1 : 0;
  }

  /** The ground's snow cover at (x, z) (terrainView.snowAt): how much the bank dusts the winter ice. */
  setSnowAt(fn: ((x: number, z: number) => number) | null): void {
    if (fn) this.surface?.setBankSnow(fn);
  }

  /**
   * Frozen-frame captures: pin every water clock (ripples, flow, foam, shoreline, winter ice, reed
   * sway) to exactly `t` s; `null` resumes from there with no jump (same contract as
   * VegetationArt.setWindTime). The 4.x `?water=old` view is not covered.
   */
  setWaterTime(t: number | null): void {
    this.surface?.setTime(t);
    this.props?.setTime(t);
  }

  /** `ppm` (screen pixels per metre), `tier` (render quality) and the world (bridge damage) come from the renderer each frame. */
  update(dt: number, camera: THREE.Camera, sunDir: THREE.Vector3, mapMode: boolean, ppm = 3, tier = this.tier, world: World | null = null, rail: RailFieldLike | null = null): void {
    if (rail) this.pollRail(rail);
    if (world) {
      this.pollBridges(world);
      this.pollTransport(world);
    }
    if (this.bridges && this.bridges.loaded && this.enabled && this.oldBridges.visible) this.apply();
    this.setTier(tier);
    if (this.enabled && this.surface) {
      this.surface.update(dt, camera, sunDir, mapMode, ppm);
      // The screen path absorbs per colour itself: the bed keeps less of the ground's own tint.
      SHORE_UNIFORMS.uBedTint.value = this.surface.lastMode > 0 ? 0.35 : 1;
    } else this.old.update(dt, camera, sunDir, mapMode);
    this.props?.update(dt, ppm);
  }
}
