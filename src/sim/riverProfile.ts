import type { MapDef, RiverDef, RiverStretch } from './mapdef';
import type { Rng } from './rng';
import { Ground, type Terrain } from './terrain';
import type { V2 } from './vec';

/**
 * 6.0 stage C (docs/V6_DESIGN.md 5.1): a river has two classes along its length. WIDE stretches are deep water,
 * crossed only by a bridge or a pontoon; NARROW stretches are shallow and may be fordable: foot troops wade them
 * slowly and exposed, vehicles still need a deck. This file is the one table and the one geometry of that profile:
 * map generation (mapgen.ts, maps.ts), the carve (terrain.ts), the ford decks (fordDecks.ts), the AI's river
 * queries and the renderer's labels all read it. Pure; no world state.
 */
export const RIVER = {
  /** Width of a narrow stretch (m). The pre-6.0 rivers were 20-30 m. */
  narrowM: [45, 60],
  /** Width of a wide stretch (m). */
  wideM: [90, 140],
  /** Length of a narrow / wide stretch along the river (m). */
  narrowLenM: [220, 380],
  wideLenM: [320, 620],
  /** The width changes over this much of the wider stretch's length at a boundary (m). */
  transitionM: 90,
  /** Every river has at least one fordable stretch per this much of its length (m). */
  fordEveryM: 900,
  /** A fordable stretch is at least this long (m); what a bridge leaves of a narrow stretch below it stays deep. */
  fordMinLenM: 120,
  /** No fordable water within this of a road or rail crossing, along the river (m): the fight spreads away from bridges. */
  fordBridgeClearM: 140,
  /** No fordable water within this of a capital (m). */
  fordCapitalClearM: 350,
  /** No fordable water within this of the sea's shore (m). */
  fordShoreM: 60,
  /** A river's surface where it meets the sea (terrain.ts draws it 0.5 m above), and how fast it may rise from there (m per m). */
  mouthM: -0.5,
  mouthGrade: 0.02,
  /** Laying a river out: within this of the shore (m) a cell costs up to `shoreCost` more. */
  shoreKeepM: 600,
  shoreCost: 16,
  /** Water depth below the surface (m). */
  depthM: { ford: 1.2, deep: 4.5 },
  /** The bank eases down to the water over this (m): gentler at a ford. */
  bankM: { ford: 16, deep: 10 },
  /** A ford point of a river without a profile (hand-made test maps) is shallow this far beyond half the width along the river (m). */
  legacyFordPadM: 8,
  /** The water keeps this far from a settlement's core (m): a wide stretch is narrowed where a place hugs the river. */
  townClearM: 12,
  /** Deep water shelves up to a ford's depth over this much of river before a fordable stretch (m): the bed shows gradually. */
  fordShelveM: 45,
  /** Map generation flattens the valley floor across the channel and this far beyond its banks (m; Gaussian scale). */
  valleyFadeM: 70,
  /** Where a rail line only clips the water the river is narrowed, not below this (m). */
  railClipMinM: 40,
  /** Fordable water wider than this is cut into parallel ford decks this far apart (fordDecks.ts): the capacity of a ford grows with its length. */
  fordLaneM: 80,
  /** Road cost of a river cell in map generation, per 55 m of local width: roads cross at narrow places. */
  roadCrossCost: 30,
  roadCrossRefM: 55,
  /** Rail router cost of a cell in or within 16 m of the water (railgen; as before 6.0, when only the two cells at the centre line cost): a line never follows the channel, and crosses where it is narrow. */
  railCellCost: 20,
  /**
   * A river is at most this wide where a railway crosses it, for railReachM of river either side plus the transition
   * (m): the straight approach of a rail bridge (railApproach.ts) has to fit its chord across the deck, and may move
   * the crossing that far along the river.
   */
  railCrossM: 45,
  railReachM: 150,
  /** ...and the valley is opened there with this fade (m): the line's approach curves need ground under the rail grade limit beside the banks. */
  railValleyFadeM: 240,
  /**
   * A line that crosses one river twice within railWeaveM of river weaves along it (two oblique decks in a bend): the
   * second routing pays railWeaveMul x the river cost within railWeaveM of the middle of the two, and keeps to a bank.
   */
  railWeaveM: 450,
  railWeaveMul: 8,
  /** Routings of the rail net at most, each on the rivers as the last one's crossings left them. */
  railRounds: 4,
  /** A station keeps stationClearM from the water: the river is drawn in beside one that would not, to stationMinM at the least. */
  stationClearM: 8,
  stationMinM: 16,
  /**
   * Dry land cut off from the first capital's land by water alone (a strip between a river and the map edge, land
   * between two rivers) of pocketMinHa or more gets a road over the water (mapgen): land counts as dry pocketBankM
   * from the water, the road runs pocketRoadM past each bank, at most pocketRounds bridges a map.
   */
  pocketMinHa: 1.5,
  pocketBankM: 6,
  pocketRoadM: 40,
  pocketRounds: 6,
} as const;

/** A/B switch (scripts and tests; set before the world is built: the nav grids read it once): true = vehicles wade fords as before 6.0. */
export const FORD_RULES = {
  vehiclesWade: false,
  /** Crews whose gun is towed: they cross on a deck like a vehicle (a machine gun or a mortar is carried: its crew wades). */
  towed: ['at_gun', 'aa_gun', 'howitzer', 'salvo_launcher'] as readonly string[],
};

/**
 * May this unit wade a fordable stretch? Men on foot only: no vehicle, no squad riding its trucks, no towed gun.
 * The one rule for navigation (World.navFor), the bridge choice (corridor.ts) and whoever asks.
 */
export const wadesFords = (u: { readonly mounted?: boolean; readonly def: { readonly id: string; readonly kind: string } }): boolean =>
  FORD_RULES.vehiclesWade || (u.def.kind !== 'vehicle' && !u.mounted && !FORD_RULES.towed.includes(u.def.id));

export type RiverClass = 'ford' | 'deep';

const arcCache = new WeakMap<readonly V2[], Float64Array>();

/** Arc length at each point of a polyline (cached per array). */
export function arcOf(pts: readonly V2[]): Float64Array {
  let a = arcCache.get(pts);
  if (!a) {
    a = new Float64Array(pts.length);
    for (let i = 1; i < pts.length; i++) a[i] = a[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    arcCache.set(pts, a);
  }
  return a;
}

export const riverLength = (river: Pick<RiverDef, 'points'>): number => {
  const a = arcOf(river.points);
  return a[a.length - 1] ?? 0;
};

/** Point and direction (radians, downstream along the point order) at arc length `s`. */
export function pointAtS(river: Pick<RiverDef, 'points'>, s: number): { x: number; z: number; angle: number } {
  const pts = river.points;
  const arc = arcOf(pts);
  let lo = 0;
  let hi = pts.length - 2;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (arc[m] <= s) lo = m;
    else hi = m - 1;
  }
  const a = pts[lo];
  const b = pts[lo + 1] ?? a;
  const len = arc[lo + 1] - arc[lo] || 1;
  const t = Math.max(0, Math.min(1, (s - arc[lo]) / len));
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, angle: Math.atan2(b.z - a.z, b.x - a.x) };
}

export interface RiverHit {
  /** Arc length of the nearest centre-line point. */
  readonly s: number;
  /** Distance to the centre line (m). */
  readonly d: number;
  readonly x: number;
  readonly z: number;
  /** Direction of the river there (radians). */
  readonly angle: number;
}

/** Nearest point of the river's centre line to `p`. */
export function projectOnRiver(river: Pick<RiverDef, 'points'>, p: V2): RiverHit {
  const pts = river.points;
  // (asked for every few metres of every railway tried: the root and the angle are worked out for the nearest segment only)
  let at = -1;
  let share = 0;
  let nearSq = Infinity;
  let x = p.x;
  let z = p.z;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    const qx = a.x + dx * t;
    const qz = a.z + dz * t;
    const sq = (p.x - qx) * (p.x - qx) + (p.z - qz) * (p.z - qz);
    if (sq >= nearSq) continue;
    nearSq = sq;
    at = i;
    share = t;
    x = qx;
    z = qz;
  }
  if (at < 0) return { s: 0, d: Infinity, x, z, angle: 0 };
  const arc = arcOf(pts);
  return { s: arc[at] + (arc[at + 1] - arc[at]) * share, d: Math.hypot(p.x - x, p.z - z), x, z, angle: Math.atan2(pts[at + 1].z - pts[at].z, pts[at + 1].x - pts[at].x) };
}

const smooth = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

function stretchAt(profile: readonly RiverStretch[], s: number): number {
  for (let i = 0; i < profile.length; i++) if (s < profile[i].s1) return i;
  return profile.length - 1;
}

/** Channel width at arc length `s` (m): the stretch's own, easing to a narrower neighbour inside the wider one. */
export function widthAtS(river: Pick<RiverDef, 'points' | 'width' | 'profile'>, s: number): number {
  const pr = river.profile;
  if (!pr || pr.length === 0) return river.width;
  const i = stretchAt(pr, s);
  const st = pr[i];
  let w = st.width;
  const prev = pr[i - 1];
  const next = pr[i + 1];
  if (prev && prev.width < st.width) w = Math.min(w, prev.width + (st.width - prev.width) * smooth((s - st.s0) / RIVER.transitionM));
  if (next && next.width < st.width) w = Math.min(w, next.width + (st.width - next.width) * smooth((st.s1 - s) / RIVER.transitionM));
  return w;
}

/** Fordable intervals [s0, s1] of a river along its arc length, in order. Legacy rivers: around their ford points. */
export function fordIntervals(river: Pick<RiverDef, 'points' | 'width' | 'profile' | 'fords'>): { s0: number; s1: number }[] {
  if (river.profile) return river.profile.filter((st) => st.fordable).map((st) => ({ s0: st.s0, s1: st.s1 }));
  const L = riverLength(river);
  const r = river.width / 2 + RIVER.legacyFordPadM;
  return river.fords.map((f) => projectOnRiver(river, f).s).sort((a, b) => a - b).map((s) => ({ s0: Math.max(0, s - r), s1: Math.min(L, s + r) }));
}

export function fordableAtS(river: Pick<RiverDef, 'points' | 'width' | 'profile' | 'fords'>, s: number): boolean {
  if (river.profile) return river.profile[stretchAt(river.profile, s)]?.fordable ?? false;
  return fordIntervals(river).some((iv) => s >= iv.s0 && s <= iv.s1);
}

/** Maximum channel width of the river (m). */
export const maxWidth = (river: Pick<RiverDef, 'width' | 'profile'>): number =>
  river.profile ? river.profile.reduce((m, st) => Math.max(m, st.width), 0) : river.width;

// ---------------------------------------------------------------------------------------------------------------
// Queries for the sim, the AI and the UI
// ---------------------------------------------------------------------------------------------------------------

export interface RiverAt extends RiverHit {
  /** Index into `MapDef.rivers`. */
  readonly river: number;
  /** Channel width there (m). */
  readonly width: number;
  /** The class of the water at that place of the river. */
  readonly cls: RiverClass;
  /** `p` lies within the channel (by the profile; a bridge or pontoon deck over it does not change this). */
  readonly inChannel: boolean;
}

/** The river nearest `p` within `maxM` of its bank (default: in or at the channel), with width and class there; null: none. Pure geometry: O(river points). */
export function riverAt(def: Pick<MapDef, 'rivers'>, p: V2, maxM = 0): RiverAt | null {
  let best: RiverAt | null = null;
  let bestEdge = Infinity;
  def.rivers.forEach((river, ri) => {
    const h = projectOnRiver(river, p);
    const width = widthAtS(river, h.s);
    const edge = h.d - width / 2;
    if (edge > maxM || edge >= bestEdge) return;
    bestEdge = edge;
    best = { ...h, river: ri, width, cls: fordableAtS(river, h.s) ? 'ford' : 'deep', inChannel: edge <= 0 };
  });
  return best;
}

/**
 * What the water under `p` is for movement, from the ground grid (O(1); what the nav grids read): 'ford' = shallow,
 * foot troops wade it; 'deep' = impassable water; null = not water (dry ground, or a bridge / pontoon deck).
 */
export function riverClassAt(terrain: Terrain, p: V2): RiverClass | null {
  const g = terrain.groundAt(p.x, p.z);
  return g === Ground.Ford ? 'ford' : g === Ground.Water ? 'deep' : null;
}

/** Channel width of the river at `p` (m), or 0 when `p` is farther than `maxM` from every bank. */
export function riverWidthAt(def: Pick<MapDef, 'rivers'>, p: V2, maxM = 30): number {
  return riverAt(def, p, maxM)?.width ?? 0;
}

export interface FordStretch {
  /** Index into `MapDef.rivers`. */
  readonly river: number;
  readonly s0: number;
  readonly s1: number;
  /** Length along the river (m). */
  readonly lengthM: number;
  /** Channel width at its middle (m): what a wader or a pontoon has to cross. */
  readonly widthM: number;
  /** Middle of the stretch on the centre line, and its two ends. */
  readonly mid: V2;
  readonly a: V2;
  readonly b: V2;
  /** Direction across the river at the middle (radians). */
  readonly across: number;
}

const stretchCache = new WeakMap<readonly RiverDef[], readonly FordStretch[]>();

/** Every fordable stretch of the map, river by river in order along each (cached per map). */
export function fordableStretches(def: Pick<MapDef, 'rivers'>): readonly FordStretch[] {
  let out = stretchCache.get(def.rivers);
  if (out) return out;
  const list: FordStretch[] = [];
  def.rivers.forEach((river, ri) => {
    for (const iv of fordIntervals(river)) {
      const m = pointAtS(river, (iv.s0 + iv.s1) / 2);
      const a = pointAtS(river, iv.s0);
      const b = pointAtS(river, iv.s1);
      list.push({
        river: ri, s0: iv.s0, s1: iv.s1, lengthM: iv.s1 - iv.s0, widthM: widthAtS(river, (iv.s0 + iv.s1) / 2),
        mid: { x: m.x, z: m.z }, a: { x: a.x, z: a.z }, b: { x: b.x, z: b.z }, across: m.angle + Math.PI / 2,
      });
    }
  });
  out = Object.freeze(list);
  stretchCache.set(def.rivers, out);
  return out;
}

/**
 * Points for whoever watches the river line (the AI's chokepoints, terrainai.crossings): along every fordable stretch,
 * one per `everyM` of its length (at least its middle). A 300 m ford is two places to watch, not one.
 */
export function fordWatchPoints(def: Pick<MapDef, 'rivers'>, everyM = 160): V2[] {
  const out: V2[] = [];
  for (const st of fordableStretches(def)) {
    const n = Math.max(1, Math.round(st.lengthM / everyM));
    for (let k = 0; k < n; k++) {
      const p = pointAtS(def.rivers[st.river], st.s0 + ((k + 0.5) * st.lengthM) / n);
      out.push({ x: p.x, z: p.z });
    }
  }
  return out;
}

/** The fordable stretch `p` lies on or beside (within `maxM` of its water), or null. */
export function fordStretchAt(def: Pick<MapDef, 'rivers'>, p: V2, maxM = 20): FordStretch | null {
  const at = riverAt(def, p, maxM);
  if (!at || at.cls !== 'ford') return null;
  return fordableStretches(def).find((f) => f.river === at.river && at.s >= f.s0 - 1e-6 && at.s <= f.s1 + 1e-6) ?? null;
}

/**
 * Where a deck (a pontoon) would lie across the river at `p`: the two bank points `bankM` beyond the channel on the
 * line across the river through the nearest centre-line point. `fordable` says whether the water there is a narrow,
 * shallow stretch (the place stage C's pontoons are for). Lay it with `Terrain.addBridge(a, b, width)` + the nav
 * refresh (navWorks / engineering); it then appears in `terrain.bridges` (kind 'pontoon') and every crossing module
 * reads it from there. Null: no river within `maxM`.
 */
export function deckSiteAt(def: Pick<MapDef, 'rivers'>, p: V2, bankM = 4, maxM = 40): { a: V2; b: V2; lengthM: number; widthM: number; fordable: boolean; river: number; s: number } | null {
  const at = riverAt(def, p, maxM);
  if (!at) return null;
  const nx = -Math.sin(at.angle);
  const nz = Math.cos(at.angle);
  const r = at.width / 2 + bankM;
  return {
    a: { x: at.x - nx * r, z: at.z - nz * r }, b: { x: at.x + nx * r, z: at.z + nz * r },
    lengthM: 2 * r, widthM: at.width, fordable: at.cls === 'ford', river: at.river, s: at.s,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------------------------------------------

export interface ProfileTable {
  readonly narrowM: readonly [number, number] | readonly number[];
  readonly wideM: readonly [number, number] | readonly number[];
  readonly narrowLenM: readonly [number, number] | readonly number[];
  readonly wideLenM: readonly [number, number] | readonly number[];
  readonly fordEveryM: number;
  readonly fordMinLenM: number;
  readonly fordBridgeClearM: number;
}

/** Step 1: widths. Alternating wide and narrow stretches over a river of length `L`; every narrow stretch starts fordable. */
export function widthProfile(L: number, rng: Rng, t: ProfileTable = RIVER): RiverStretch[] {
  const out: RiverStretch[] = [];
  let s = 0;
  let narrow = rng.chance(0.35);
  while (s < L - 1) {
    const len = narrow ? rng.range(t.narrowLenM[0], t.narrowLenM[1]) : rng.range(t.wideLenM[0], t.wideLenM[1]);
    const width = narrow ? rng.range(t.narrowM[0], t.narrowM[1]) : rng.range(t.wideM[0], t.wideM[1]);
    // A last piece too short to be a stretch of its own joins the one before.
    let s1 = Math.min(L, s + len);
    if (L - s1 < t.fordMinLenM) s1 = L;
    out.push({ s0: s, s1, width: Math.round(width), fordable: narrow });
    s = s1;
    narrow = !narrow;
  }
  return out;
}

/** `profile` with [s0, s1] replaced by one stretch (width at most the old one's there). */
function overlay(profile: readonly RiverStretch[], s0: number, s1: number, width: number, fordable: boolean): RiverStretch[] {
  const out: RiverStretch[] = [];
  let placed = false;
  for (const st of profile) {
    if (st.s1 <= s0 || st.s0 >= s1) { out.push(st); continue; }
    if (st.s0 < s0) out.push({ ...st, s1: s0 });
    if (!placed) { out.push({ s0, s1, width, fordable }); placed = true; }
    if (st.s1 > s1) out.push({ ...st, s0: s1 });
  }
  return merge(out);
}

/** `profile` with every stretch inside [s0, s1] at most `maxWidth` wide (its fordability kept; a narrowed wide stretch is deep). */
export function narrowed(profile: readonly RiverStretch[], s0: number, s1: number, maxWidth: number): RiverStretch[] {
  const out: RiverStretch[] = [];
  for (const st of profile) {
    if (st.s1 <= s0 || st.s0 >= s1 || st.width <= maxWidth) { out.push(st); continue; }
    if (st.s0 < s0) out.push({ ...st, s1: s0 });
    out.push({ s0: Math.max(st.s0, s0), s1: Math.min(st.s1, s1), width: maxWidth, fordable: st.fordable });
    if (st.s1 > s1) out.push({ ...st, s0: s1 });
  }
  return merge(out);
}

function merge(profile: readonly RiverStretch[]): RiverStretch[] {
  const out: RiverStretch[] = [];
  for (const st of profile) {
    const last = out[out.length - 1];
    if (last && last.width === st.width && last.fordable === st.fordable) out[out.length - 1] = { ...last, s1: st.s1 };
    else if (st.s1 > st.s0) out.push(st);
  }
  return out;
}

/**
 * Step 2: fordability, once the roads and rails are known. A narrow stretch is fordable except within
 * `fordBridgeClearM` of a crossing (`crossings`: arc lengths) and where `blocked(s)` (a capital); a piece shorter than
 * `fordMinLenM` stays deep. Then every gap between fords (and to the river's ends) longer than `fordEveryM` gets new
 * narrow fordable stretches, cut into whatever is there: narrowing a river never floods anything.
 */
export function withFords(profile: readonly RiverStretch[], L: number, crossings: readonly number[], blocked: (s: number) => boolean, rng: Rng, t: ProfileTable = RIVER): RiverStretch[] {
  const STEP = 10;
  const free = (s: number): boolean => !blocked(s) && !crossings.some((c) => Math.abs(c - s) < t.fordBridgeClearM);
  /** Maximal free runs inside [a, b]. */
  const runs = (a: number, b: number): { s0: number; s1: number }[] => {
    const out: { s0: number; s1: number }[] = [];
    let start = -1;
    for (let s = a; s <= b + 1e-6; s += STEP) {
      const ok = free(Math.min(s, b));
      if (ok && start < 0) start = Math.min(s, b);
      if (start >= 0 && (!ok || s + STEP > b + 1e-6)) {
        const end = ok ? b : s - STEP;
        if (end - start >= t.fordMinLenM) out.push({ s0: start, s1: end });
        start = -1;
      }
    }
    return out;
  };
  let pr: RiverStretch[] = [];
  for (const st of profile) {
    if (!st.fordable) { pr.push(st); continue; }
    const keep = runs(st.s0, st.s1);
    let s = st.s0;
    for (const k of keep) {
      if (k.s0 > s) pr.push({ s0: s, s1: k.s0, width: st.width, fordable: false });
      pr.push({ s0: k.s0, s1: k.s1, width: st.width, fordable: true });
      s = k.s1;
    }
    if (s < st.s1) pr.push({ s0: s, s1: st.s1, width: st.width, fordable: false });
  }
  pr = merge(pr);
  // Gaps longer than the table's spacing: add fords, most central free place first.
  for (let guard = 0; guard < 64; guard++) {
    const fords = pr.filter((st) => st.fordable);
    const edges = [0, ...fords.flatMap((f) => [f.s0, f.s1]), L];
    let worst = { a: 0, b: 0, len: 0 };
    for (let i = 0; i < edges.length; i += 2) {
      const len = edges[i + 1] - edges[i];
      if (len > worst.len) worst = { a: edges[i], b: edges[i + 1], len };
    }
    if (worst.len <= t.fordEveryM) break;
    const want = Math.min(rng.range(t.narrowLenM[0], t.narrowLenM[1]), worst.len / 2);
    // Free runs inside the gap, away from the neighbouring fords by a stretch's minimum length.
    const cands = runs(worst.a + t.fordMinLenM, worst.b - t.fordMinLenM);
    if (cands.length === 0) break;
    const mid = (worst.a + worst.b) / 2;
    let best: { s0: number; s1: number } | null = null;
    let bd = Infinity;
    for (const c of cands) {
      const len = Math.min(want, c.s1 - c.s0);
      const centre = Math.max(c.s0 + len / 2, Math.min(c.s1 - len / 2, mid));
      const d = Math.abs(centre - mid);
      if (d < bd) { bd = d; best = { s0: centre - len / 2, s1: centre + len / 2 }; }
    }
    if (!best) break;
    // A ford placed off-centre may leave the gap as long as it was: stop rather than loop.
    if (Math.max(best.s0 - worst.a, worst.b - best.s1) >= worst.len - 1) break;
    const here = Math.min(...pr.filter((st) => st.s1 > best!.s0 && st.s0 < best!.s1).map((st) => st.width));
    const width = Math.min(here, Math.round(rng.range(t.narrowM[0], t.narrowM[1])));
    pr = overlay(pr, best.s0, best.s1, width, true);
  }
  return pr;
}

/**
 * A hand-made river's profile and ford points: `wideM` water, narrowed to `narrowM` for `bridgeM` either side of every
 * crossing of `roads` (deep: a bridge at a narrow place) and for `fordLenM` around each of `fords` (shallow), a ford
 * within `fordLenM / 2 + bridgeM` of a crossing being dropped (a road there is a bridge).
 */
export function handProfile(points: V2[], fords: readonly V2[], roads: readonly (readonly V2[])[], t: { narrowM: number; wideM: number; fordLenM: number; bridgeM: number }): Pick<RiverDef, 'points' | 'width' | 'fords' | 'profile'> {
  const river = { points };
  const L = riverLength(river);
  const cross = crossingsS(river, roads);
  let pr: RiverStretch[] = [{ s0: 0, s1: L, width: t.wideM, fordable: false }];
  for (const c of cross) pr = overlay(pr, Math.max(0, c - t.bridgeM), Math.min(L, c + t.bridgeM), t.narrowM, false);
  for (const f of fords) {
    const s = projectOnRiver(river, f).s;
    if (cross.some((c) => Math.abs(c - s) < t.fordLenM / 2 + t.bridgeM)) continue;
    pr = overlay(pr, Math.max(0, s - t.fordLenM / 2), Math.min(L, s + t.fordLenM / 2), t.narrowM, true);
  }
  return { points, width: t.narrowM, fords: fordPoints(river, pr), profile: pr };
}

/**
 * Where `line` runs into the river's water (within `padM` of it) and out again on the same bank: the stretch of river
 * (arc lengths) and the channel width that would leave the line dry there. Crossings of the centre line are not clips.
 */
export function waterClips(river: Pick<RiverDef, 'points' | 'width' | 'profile'>, line: readonly V2[], maybeWet: (p: V2) => boolean = () => true, padM = 5, stepM = 4): { s0: number; s1: number; width: number }[] {
  const out: { s0: number; s1: number; width: number }[] = [];
  let run: { s0: number; s1: number; minD: number; side: number; crossed: boolean } | null = null;
  const close = (): void => {
    if (run && !run.crossed) out.push({ s0: run.s0, s1: run.s1, width: Math.max(0, 2 * (run.minD - padM - 1)) });
    run = null;
  };
  for (let k = 0; k + 1 < line.length; k++) {
    const a = line[k];
    const b = line[k + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / stepM));
    for (let i = k === 0 ? 0 : 1; i <= n; i++) {
      const p = { x: a.x + ((b.x - a.x) * i) / n, z: a.z + ((b.z - a.z) * i) / n };
      if (!maybeWet(p)) { close(); continue; }
      const h = projectOnRiver(river, p);
      if (h.d - widthAtS(river, h.s) / 2 >= padM) { close(); continue; }
      const side = Math.sign(-Math.sin(h.angle) * (p.x - h.x) + Math.cos(h.angle) * (p.z - h.z)) || 1;
      if (!run) run = { s0: h.s, s1: h.s, minD: h.d, side, crossed: false };
      else {
        run.s0 = Math.min(run.s0, h.s);
        run.s1 = Math.max(run.s1, h.s);
        run.minD = Math.min(run.minD, h.d);
        if (side !== run.side) run.crossed = true;
      }
    }
  }
  close();
  return out;
}

/** Arc lengths at which the polylines `lines` (roads, rails) cross the river's centre line. */
export function crossingsS(river: Pick<RiverDef, 'points'>, lines: readonly (readonly V2[])[]): number[] {
  const pts = river.points;
  const arc = arcOf(pts);
  const out: number[] = [];
  // Bounding box of the river first: most road segments are nowhere near it.
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
  for (const line of lines) {
    for (let r = 0; r + 1 < line.length; r++) {
      const a = line[r];
      const b = line[r + 1];
      if (Math.max(a.x, b.x) < x0 || Math.min(a.x, b.x) > x1 || Math.max(a.z, b.z) < z0 || Math.min(a.z, b.z) > z1) continue;
      for (let s = 0; s + 1 < pts.length; s++) {
        const c = pts[s];
        const d = pts[s + 1];
        const rx = b.x - a.x, rz = b.z - a.z, qx = d.x - c.x, qz = d.z - c.z;
        const den = rx * qz - rz * qx;
        if (Math.abs(den) < 1e-9) continue;
        const t = ((c.x - a.x) * qz - (c.z - a.z) * qx) / den;
        const u = ((c.x - a.x) * rz - (c.z - a.z) * rx) / den;
        if (t < 0 || t > 1 || u < 0 || u > 1) continue;
        out.push(arc[s] + (arc[s + 1] - arc[s]) * u);
      }
    }
  }
  return out.sort((p, q) => p - q);
}

/** The ford points of a profile (middles of its fordable stretches): `RiverDef.fords` of a profiled river. */
export function fordPoints(river: Pick<RiverDef, 'points'>, profile: readonly RiverStretch[]): V2[] {
  return profile.filter((st) => st.fordable).map((st) => {
    const m = pointAtS(river, (st.s0 + st.s1) / 2);
    return { x: m.x, z: m.z };
  });
}
