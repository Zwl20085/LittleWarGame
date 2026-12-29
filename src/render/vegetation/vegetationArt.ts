import * as THREE from 'three';
import { burstsAloft } from '../fx/arsenal';
import type { FxEvent } from '../../sim/types';
import { newLodView, setLodView } from '../units/lod';
import { loadVegAssets, type LoadedVeg } from './assetLoader';
import { bakeImpostors, type ImpostorAtlas } from './impostor';
import { VEG_LOD, castLevels, groupOf, type LodGroup } from './lod';
import { seasonIndex, vegSeasonFromSearch } from './manifest';
import { SPECIES, edgeShrubs, floorDebris, floorFerns, forestPlants, hedgePlants, orchardPlants, rockPlants, speciesFamily, understory, type Plant, type VegTerrain } from './placement';
import { VegField, type FieldSpecies } from './vegField';
import { SHRUB_GAIN, newVegUniforms, vegDepthMaterial, vegMaterial, vegSolidDepthMaterial, type VegUniforms } from './vegMaterial';
import { vegTier, type VegTier } from './vegTiers';
import { RebuildGate } from './rebuildGate';
import { RevealMap } from './reveal';
import { GeometryCopies } from './geometryCopies';
import { billboardSet, type BillboardSet } from './billboards';
import { CROWN_GAIN, CROWN_TWIG_LIGHT, fillCrownAtlas, newCrownShared, newCrownSpecies, type CrownAtlasSpecies } from './crownAtlas';
import { seatLevelAt, type SnowAt } from './snowSeat';
import { clearNear, HEDGE_SPECIES, townTreePlants, type TownTreePoint, type TownTreeSink } from './townTrees';

/**
 * 5.0 authored vegetation (stage 1): forests, forest edges and floor, orchards and hedgerows drawn
 * from the vegetation assets, replacing the 4.x trees (vegetation.ts), edge shrubs (scatter.ts)
 * and placeholder hedges (ground/cover/hedgerows.ts) once they load. `?veg=old` never builds it.
 * The host (TerrainView) shows or hides those 4.x parts; an asset that fails leaves its part 4.x.
 * Shell damage comes from the explosion events the renderer already receives.
 */

export interface VegHost {
  /** Show (true) or hide the 4.x trees and the 4.x edge shrubs + hedges. */
  showOld(trees: boolean, shrubs: boolean): void;
}

export type HedgePoint = { x: number; z: number; scale: number; rot: number; v: number; kind: number };

const TREE_SPECIES = ['oak', 'beech', 'birch', 'spruce', 'fir', 'pine', 'fruit', 'poplar'];
const SHRUB_SPECIES = ['hedge_a', 'hedge_b', 'fern', 'log', 'stump', 'rock_a', 'rock_b', 'rock_c'];
/** Explosions kept in the ledger (x, z, radius each): re-applied when the field is rebuilt. */
const LEDGER_CAP = 60000;
/** Frames between level rebuilds while the camera moves. */
const REBUILD_EVERY = 3;
/** Canopy reveal: refreshed every this many frames, between these ppm (mid and close bands). */
const REVEAL_EVERY = 3;
/** Tree shadow quads are cast out to this multiple of the camera's target distance (the near part of the shadow box). */
const SHADOW_REACH = 1.2;
const REVEAL_PPM: readonly [number, number] = [0.9, 16];

/** What the reveal reads from a unit (sim Unit fields). */
export interface RevealUnit {
  readonly pos: { readonly x: number; readonly z: number };
  readonly def: { readonly kind: string };
}

export class VegetationArt implements TownTreeSink {
  readonly group = new THREE.Group();
  readonly uniforms: VegUniforms;
  loaded = false;
  private enabled = true;
  private assets: LoadedVeg | null = null;
  private atlas: ImpostorAtlas | null = null;
  private field: VegField | null = null;
  private hedges: readonly HedgePoint[] = [];
  private extras: Plant[] = [];
  /** Town trees (townTrees.ts): their own small field, rebuilt alone when the set changes. */
  private town: Plant[] = [];
  private townField: VegField | null = null;
  private snowAt: SnowAt | null = null;
  /** Stage 10: the atlas uniforms of the level-1 crowns (filled after the impostor bake). */
  private readonly crownShared = newCrownShared();
  private readonly crownSpecies: CrownAtlasSpecies[] = [];
  /** The town field's own geometry copies (an InstanceLayer owns its geometry). */
  private readonly townGeo = new GeometryCopies();
  private readonly townListeners: ((active: boolean) => void)[] = [];
  private townShown: boolean | null = null;
  private active = { trees: false, shrubs: false };
  /** Every blast seen (applied to the field, and again to a rebuilt one). */
  private ledger: number[] = [];
  private dirty = true;
  private readonly reveal = new RevealMap(256, 2);
  private revealXZ = new Float32Array(2048);
  private revealTick = 0;
  private readonly fwd = new THREE.Vector3();
  private readonly view = newLodView();
  private readonly gate = new RebuildGate(REBUILD_EVERY);
  /** The wind clock is pinned by setWindTime (captures). */
  private windPinned = false;
  /** Billboard materials per field role, kept for the match (billboards.ts BillboardSet). */
  private readonly bbSets = new Map<'field' | 'town', BillboardSet>();
  private readonly frustum = new THREE.Frustum();
  private readonly pv = new THREE.Matrix4();
  private mats: { meshFor(g: LodGroup, l: number, species?: number, id?: string): THREE.Material; depth: THREE.Material; solidDepth: THREE.Material; thresholds: Record<LodGroup, readonly number[]>; all: THREE.Material[] } | null = null;
  private readonly tier: VegTier;

  /** `tierLevel`: the quality tier the match starts on (vegTiers.ts). */
  constructor(private readonly terrain: VegTerrain, private readonly surfaceAt: (x: number, z: number) => number, private readonly host: VegHost, tierLevel = 0) {
    this.ready = new Promise<void>((resolve) => { this.markReady = resolve; });
    this.uniforms = newVegUniforms(seasonIndex(vegSeasonFromSearch(location.search)));
    this.uniforms.uReveal.value = this.reveal.texture;
    this.tier = vegTier(tierLevel);
  }

  /** One material per group and level (own fade uniforms; level 1 and below without the normal-map frame). */
  private makeMaterials(maps: NonNullable<LoadedVeg['maps']>): NonNullable<VegetationArt['mats']> {
    const off = (t: readonly number[]): readonly number[] => (this.tier.level0 ? t : [1e9, ...t.slice(1)]);
    const thresholds: Record<LodGroup, readonly number[]> = {
      tree: off(VEG_LOD.tree), bush: off(VEG_LOD.bush), fern: VEG_LOD.fern, debris: VEG_LOD.debris, rock: off(VEG_LOD.rock),
    };
    const cache = new Map<string, THREE.Material>();
    // Stage 10: level-1 trees get one material per species (same program), dressed from the atlas.
    const meshFor = (g: LodGroup, l: number, species = -1, sid?: string): THREE.Material => {
      const crowned = g === 'tree' && l === 1 && species >= 0;
      // Stage 10: level-1 shrubs with a tone gain get their own material (same program).
      const gain = g === 'bush' && l === 1 && sid !== undefined ? SHRUB_GAIN[sid] : undefined;
      const key = crowned ? `${g}:${l}:${species}` : gain !== undefined ? `${g}:${l}:${sid}` : `${g}:${l}`;
      let m = cache.get(key);
      if (!m) {
        // Atlas row = index among the loaded tree species (as bakeImpostors); its per-species tone gain.
        const id = crowned ? TREE_SPECIES.filter((t) => this.assets?.species.has(t) ?? true)[species] : undefined;
        const crown = crowned ? { shared: this.crownShared, species: newCrownSpecies(species, (id && CROWN_GAIN[id]) || 1, (id !== undefined ? CROWN_TWIG_LIGHT[id] : undefined) ?? CROWN_TWIG_LIGHT.default) } : undefined;
        if (crown) {
          this.crownSpecies.push(crown.species);
          if (this.atlas) fillCrownAtlas(this.crownShared, [crown.species], this.atlas);
        }
        cache.set(key, (m = vegMaterial(maps, this.uniforms, { level: l, thresholds: thresholds[g], keepWinter: g === 'fern' }, l > 0 || g === 'debris', crown, gain)));
      }
      return m;
    };
    const depth = vegDepthMaterial(maps, this.uniforms);
    const solidDepth = vegSolidDepthMaterial(this.uniforms);
    return { meshFor, depth, solidDepth, thresholds, get all() { return [...cache.values(), depth, solidDepth]; } };
  }

  /**
   * Winter: the ground's snow cover at (x, z) (terrainView.snowAt, ground/groundSnow.ts), sampled
   * once per plant to seat it (snowSeat.ts: drift skirt and trunk snow line). Null keeps the full
   * stage-6 skirt. Summer ignores it. Setting it after load re-places the plants once.
   */
  setSnowAt(fn: SnowAt | null): void {
    this.snowAt = fn;
    const winter = this.uniforms.uSeason.value > 1.5 && this.uniforms.uSeason.value < 2.5;
    if (this.loaded && winter) {
      this.rebuildField();
      this.rebuildTownField();
    }
  }

  /** Hedge points from the ground plan (ground/cover/coverPlace.ts hedgePoints), before load ends. */
  setHedges(points: readonly HedgePoint[]): void {
    this.hedges = points;
    if (this.loaded) this.rebuildField();
  }

  /**
   * Resolves once load() has finished: textures fetched and decoded, impostor atlases baked and padded
   * (mipmaps built), materials made, the field and town field built (or the 4.x fallback chosen). No
   * texture or mesh of this art is swapped later, except town trees, which arrive with the buildings'
   * town props (setTownTrees): capture harnesses await this and the buildings' own readiness.
   */
  readonly ready: Promise<void>;
  private markReady: () => void = () => undefined;

  /** Load the assets, bake the impostors, place every plant (never rejects). */
  async load(renderer: THREE.WebGLRenderer, onError: (what: string, err: unknown) => void): Promise<void> {
    const veg = await loadVegAssets({ onError });
    this.assets = veg;
    try {
      if (veg.maps && veg.species.size > 0) {
        this.mats = this.makeMaterials(veg.maps);
        const trees = TREE_SPECIES.filter((s) => veg.species.has(s));
        this.atlas = trees.length > 0 ? bakeImpostors(renderer, trees.map((s) => ({ geometry: veg.species.get(s)!.levels[0] })), veg.maps, this.uniforms.uSeason.value) : null;
        if (this.atlas) fillCrownAtlas(this.crownShared, this.crownSpecies, this.atlas);
        this.active = { trees: TREE_SPECIES.every((s) => veg.species.has(s)), shrubs: SHRUB_SPECIES.every((s) => veg.species.has(s)) };
        this.rebuildField();
        this.rebuildTownField();
      }
    } catch (err: unknown) {
      // Anything unexpected while building: keep the 4.x vegetation.
      onError('vegetation', err);
      this.field?.dispose();
      this.field = null;
      this.townField?.dispose();
      this.townField = null;
      this.active = { trees: false, shrubs: false };
    }
    this.loaded = true;
    this.applyEnabled();
    this.markReady();
  }

  private plants(): Plant[] {
    const t = this.terrain;
    const lists: Plant[][] = [];
    if (this.active.trees) lists.push(forestPlants(t), orchardPlants(t));
    if (this.active.shrubs) {
      const tr = this.tier;
      lists.push(tr.edgeShrubs ? edgeShrubs(t) : [], tr.ferns ? floorFerns(t) : [], tr.understory ? understory(t) : [], tr.debris ? floorDebris(t) : [], tr.rocks ? rockPlants(t) : []);
      const h = tr.hedges ? hedgePlants(this.hedges) : [];
      lists.push(this.active.trees ? h : h.filter((p) => groupOf(speciesFamily(p.sp)) !== 'tree'));
    }
    lists.push(this.extras);
    // concat, not push(...list): a forest is far more plants than a call takes arguments.
    return ([] as Plant[]).concat(...lists);
  }

  private rebuildField(): void {
    const veg = this.assets;
    if (!veg || !veg.maps || !this.mats) return;
    this.field?.dispose();
    if (this.field) this.group.remove(this.field.group);
    this.field = this.makeField(this.plants(), SPECIES, 'field');
    this.dirty = true;
  }

  /** A field over these plants and species (impostors from the shared atlas, past blasts applied). */
  private makeField(plants: readonly Plant[], ids: readonly string[], role: 'field' | 'town', copies?: GeometryCopies): VegField | null {
    const veg = this.assets;
    if (!veg || !veg.maps || !this.mats) return null;
    const trees = TREE_SPECIES.filter((s) => veg.species.has(s));
    const species: FieldSpecies[] = ids.filter((s) => veg.species.has(s)).map((s) => {
      const ls = veg.species.get(s)!;
      const group = groupOf(ls.spec.family);
      return { id: s, group, levels: copies ? copies.of(s, ls.levels) : ls.levels, impostor: trees.indexOf(s), castBelow: castLevels(group, ls.levels.length) };
    });
    const winter = this.uniforms.uSeason.value > 1.5 && this.uniforms.uSeason.value < 2.5;
    const seat = winter ? (x: number, z: number): number => seatLevelAt(this.snowAt, x, z) : null;
    const field = new VegField(plants, species, this.surfaceAt, this.terrain.width, this.terrain.depth, { ...this.mats, uniforms: this.uniforms }, seat);
    // One billboard material pair per role for the whole match: a rebuilt field re-points it.
    if (this.atlas) {
      let set = this.bbSets.get(role);
      if (!set) { set = billboardSet(this.atlas, this.uniforms, field.levelsTexture); this.bbSets.set(role, set); }
      field.attachBillboards(this.atlas, set);
    }
    this.group.add(field.group);
    for (let i = 0; i < this.ledger.length; i += 3) field.damage(this.ledger[i], this.ledger[i + 1], this.ledger[i + 2]);
    return field;
  }

  private rebuildTownField(): void {
    if (this.townField) {
      this.townField.dispose();
      this.group.remove(this.townField.group);
      this.townField = null;
    }
    if (this.town.length > 0 && this.active.trees) {
      const used = new Set<string>(this.town.map((p) => p.sp));
      this.townField = this.makeField(this.town, [...TREE_SPECIES, ...HEDGE_SPECIES].filter((s) => used.has(s)), 'town', this.townGeo);
    }
    this.dirty = true;
  }

  /**
   * Town trees from the buildings' town-prop points: replaces the previous set. Safe before or after
   * load (kept until the assets are in). LOD, wind, damage, tiers and reveal as for every tree.
   */
  setTownTrees(points: readonly TownTreePoint[]): void {
    this.town = townTreePlants(points);
    if (this.loaded) this.rebuildTownField();
  }

  /** Remove the town trees within r m of (x, z) (beside a ruin). */
  clearTownTreesNear(x: number, z: number, r: number): void {
    const left = clearNear(this.town, x, z, r);
    if (left.length === this.town.length) return;
    this.town = left;
    // In place (stage 10, buildings: a full town-field rebuild per collapse was a hitch, 1,700 ruins 6 s):
    // the plants collapse to zero scale and only their slots upload. The kept list serves later rebuilds.
    if (this.townField) {
      if (this.townField.remove(x, z, r) > 0) this.townField.flush();
    } else if (this.loaded) this.rebuildTownField();
  }

  /** True while the authored town trees draw, or will once loaded: the 4.x town trees hide then. */
  get townTreesActive(): boolean {
    return this.enabled && (!this.loaded || this.active.trees);
  }

  /** Called whenever `townTreesActive` changes (load result, the A/B switch). */
  onTownTreesActive(cb: (active: boolean) => void): void {
    this.townListeners.push(cb);
  }

  get townTreeCount(): number {
    return this.town.length;
  }

  /**
   * Per frame: wind clock, this frame's explosions, levels on a real camera move.
   * `shake`: the rig's shake amplitude. Explosions shake the camera on snapshot frames; without it the
   * shake counts as a camera move and rebuilds + re-uploads every instance buffer (perceptual, stage 10).
   * The wind clock accumulates real `dt` (wind is weather: it does not run 8x at 8x) unless a capture
   * pins it with setWindTime.
   */
  frame(fx: readonly FxEvent[], camera: THREE.Camera, ppm: number, dist: number, dt: number, units?: Iterable<RevealUnit>, shake = 0): void {
    this.updateReveal(camera, ppm, dist, units);
    if (!this.windPinned) this.uniforms.uTime.value += dt;
    // Level fade: the camera's scale constant every frame (the dither follows a zoom smoothly).
    const persp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    setLodView(this.view, camera.position.x, camera.position.y, camera.position.z, ppm, dist, persp);
    this.uniforms.uLodK.value = this.view.k;
    this.uniforms.uLodOrtho.value = persp ? 0 : 1;
    // Tree shadows are cast only within SHADOW_REACH x the target distance of the camera.
    this.uniforms.uMainCam.value.set(camera.position.x, camera.position.y, camera.position.z, dist * SHADOW_REACH);
    let hitField = false, hitTown = false;
    for (let i = 0; i < fx.length; i++) {
      const e = fx[i];
      if (e.t !== 'explosion' || burstsAloft(e.weapon)) continue;
      if (this.ledger.length < LEDGER_CAP * 3) this.ledger.push(e.pos.x, e.pos.z, e.radius);
      if (this.field?.damage(e.pos.x, e.pos.z, e.radius)) hitField = true;
      if (this.townField?.damage(e.pos.x, e.pos.z, e.radius)) hitTown = true;
    }
    // New plant states go to the drawn instances in place (one upload range per layer, no rebuild).
    if (hitField) this.field?.flush();
    if (hitTown) this.townField?.flush();
    if (!this.field || !this.enabled) return;
    // Levels and culling: only on a real view move (every REBUILD_EVERY frames while it moves) or a
    // changed field (rebuildGate.ts). Damage does not rebuild: it is written in place above.
    if (!this.gate.frame(camera, ppm, dist, this.dirty, shake)) return;
    this.dirty = false;
    this.pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pv);
    this.field.rebuild(this.view, this.frustum);
    this.townField?.rebuild(this.view, this.frustum);
  }

  /** Unit clearings in the canopy around the view centre (mid and close bands only). */
  private updateReveal(camera: THREE.Camera, ppm: number, dist: number, units?: Iterable<RevealUnit>): void {
    if (!units || ppm < REVEAL_PPM[0] || ppm > REVEAL_PPM[1]) {
      this.uniforms.uRevealXf.value.w = 0;
      return;
    }
    if (this.revealTick++ % REVEAL_EVERY !== 0) return;
    camera.getWorldDirection(this.fwd);
    const cx = camera.position.x + this.fwd.x * dist, cz = camera.position.z + this.fwd.z * dist;
    const h = Math.sqrt(this.fwd.x * this.fwd.x + this.fwd.z * this.fwd.z) || 1;
    // Every unit kind (infantry, guns, vehicles): the Lead's decision, no setting.
    // Unit positions into a reused array (grown on demand, never per frame).
    let n = 0;
    for (const u of units) {
      if (2 * n + 2 > this.revealXZ.length) { const b = new Float32Array(this.revealXZ.length * 2); b.set(this.revealXZ); this.revealXZ = b; }
      this.revealXZ[2 * n] = u.pos.x;
      this.revealXZ[2 * n + 1] = u.pos.z;
      n++;
    }
    this.reveal.updateXZ(cx, cz, this.revealXZ, n, this.fwd.x / h, this.fwd.z / h, true);
    this.uniforms.uRevealXf.value.copy(this.reveal.xf);
  }

  /** A/B switch at runtime (perf scripts): authored vegetation or the 4.x parts it replaces. */
  setEnabled(on: boolean): void {
    this.enabled = on;
    this.applyEnabled();
    this.dirty = true;
    this.gate.reset();
  }

  private applyEnabled(): void {
    this.group.visible = this.enabled;
    const on = this.enabled && this.field !== null;
    this.host.showOld(!(on && this.active.trees), !(on && this.active.shrubs));
    const town = this.townTreesActive;
    if (town !== this.townShown) {
      this.townShown = town;
      for (const cb of this.townListeners) cb(town);
    }
  }

  /** Debug / media: one plant of every species in a row from (x, z) along `heading` (rad). */
  showcase(x: number, z: number, heading = 0, spacing = 16): void {
    const dx = Math.cos(heading), dz = Math.sin(heading);
    this.extras = SPECIES.map((sp, k) => ({ x: x + dx * k * spacing, z: z + dz * k * spacing, scale: 1, rot: 0.6, tint: 0, sp }));
    if (this.loaded) this.rebuildField();
  }

  stats(): Record<string, number> {
    const f = this.field;
    const [alive, burnt, blown] = f ? f.states() : [0, 0, 0];
    return { rebuilds: this.gate.rebuilds, town: this.townField?.count ?? 0, plants: f?.count ?? 0, level0: f?.drawn[0] ?? 0, level1: f?.drawn[1] ?? 0, alive, burnt, blown, loaded: this.loaded ? 1 : 0 };
  }

  /** A hedge point near (x, z) within r m with the most hedge around it (media scripts), or null. */
  hedgeSpot(x: number, z: number, r: number): { x: number; z: number } | null {
    let best: { x: number; z: number } | null = null;
    let bn = 0;
    for (let k = 0; k < this.hedges.length; k += 7) {
      const p = this.hedges[k];
      if (Math.hypot(p.x - x, p.z - z) > r) continue;
      let n = 0;
      for (let j = Math.max(0, k - 400); j < Math.min(this.hedges.length, k + 400); j++) if (Math.hypot(this.hedges[j].x - p.x, this.hedges[j].z - p.z) < 25) n++;
      if (n > bn) { bn = n; best = { x: p.x, z: p.z }; }
    }
    return best;
  }

  /**
   * Captures (stage 10, perceptual: two loads of one frozen frame differed in the crowns, the wind clock
   * having run from asset load): t pins the wind clock to exactly t and frame() stops accumulating, and
   * the next frame rebuilds the field from the exact current view; null resumes accumulating from the
   * pinned value (no jump). Harnesses call it after fastForwardTo and after placing the camera.
   */
  setWindTime(t: number | null): void {
    if (t === null) { this.windPinned = false; return; }
    this.windPinned = true;
    this.uniforms.uTime.value = t;
    // The drawn cells, levels and shadow casters follow the pose of the last rebuild (a move under the
    // gate's tolerance keeps them): a capture rebuilds from the exact current view (perceptual: tree-shadow
    // outlines differed between two loads of one frame).
    this.gate.force();
  }

  /** Debug (stage 10 A/B and swap measures): level-1 crowns dressed from the atlas (true) or the stage-9 look. */
  debugCrown(on: boolean): void {
    this.crownShared.uCrownOn.value = on ? 1 : 0;
    this.dirty = true;
  }

  /** Debug (stage 10 swap measures): draw every plant at mesh level 0 or 1 where its cell has that level; null = off. */
  debugForceLevel(level: number | null): void {
    this.uniforms.uVegForce.value = level === null ? -1 : level;
    this.dirty = true;
  }

  /** Debug / attribution: which species levels and whether the impostors draw. */
  debugShow(show: (species: string, level: number) => boolean, billboards = true): void {
    this.field?.debugShow(show, billboards);
    this.townField?.debugShow(show, billboards);
  }

  /** Per species: plants and instances per mesh level (debug, media scripts). */
  census(): Record<string, number[]> {
    return this.field?.census() ?? {};
  }

  dispose(): void {
    this.field?.dispose();
    this.townField?.dispose();
    this.townGeo.dispose();
    this.atlas?.dispose();
    for (const m of this.mats?.all ?? []) m.dispose();
    for (const b of this.bbSets.values()) { b.color.dispose(); b.depth.dispose(); }
    this.bbSets.clear();
    this.reveal.dispose();
  }
}

