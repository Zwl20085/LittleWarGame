/**
 * Bridge layout (5.0 water, stage 1; pure): which authored bridge a crossing gets and how its
 * modules (public/assets/water/bridges.glb) are strung along it. Module lengths here must match
 * assets-src/water/bridge_modules.py (checked against bridges.json when the assets load).
 *
 * Local frame: x along the bridge (from -length/2 to +length/2), deck top at y = 0.
 */

export type BridgeType = 'arch' | 'truss' | 'timber' | 'rail';

/** Module lengths along the bridge (m) and the end pieces' length, per type. */
export const MODULE_LEN = {
  arch: { bay: 12, end: 4 },
  truss: { panel: 6, end: 3, maxSpan: 40 },
  timber: { bay: 5, end: 2.5 },
  rail: { span: 15, end: 3 },
} as const;

/** Pier radius in the water (m), for the foam around and behind it. */
export const PIER_R: Readonly<Record<BridgeType, number>> = { arch: 1.6, truss: 1.4, timber: 0.9, rail: 1.4 };

/** Road half widths between the parapets / kerbs per bridge type (the approach keeps them flat; squads walk inside them, units/deckMen.ts). */
export const ROAD_HALF: Readonly<Record<string, number>> = { arch: 3.7, truss: 3.3, timber: 2.6 };

/**
 * Road classes by the length of the road polyline the bridge sits on (m; generated maps split
 * roads into 200-600 m pieces between junctions, seeds 3 / 7 / 21): short local links get timber
 * bridges, the long through roads steel trusses, the rest stone arches. Spans longer than an arch bridge's
 * reach always get a truss.
 */
export const ROAD_CLASS = { localMax: 262, trunkMin: 420, archMaxSpan: 46, timberMaxSpan: 40 } as const;

export function bridgeType(span: number, roadLen: number): BridgeType {
  if (span > ROAD_CLASS.archMaxSpan || roadLen >= ROAD_CLASS.trunkMin) return 'truss';
  if (roadLen < ROAD_CLASS.localMax && span <= ROAD_CLASS.timberMaxSpan) return 'timber';
  return 'arch';
}

export interface BridgePart {
  /** Module name in bridges.glb. */
  readonly module: string;
  /** Centre along the bridge (m, local x). */
  readonly x: number;
  /** Stretch along x (module length x sx = the length it covers). */
  readonly sx: number;
  /** Turned half a revolution about the vertical (far-end pieces). */
  readonly flip: boolean;
  /** Destroyed bridges: dropped this far (m) and tilted along (pitch) and across (roll) the bridge. */
  readonly drop?: number;
  readonly pitch?: number;
  readonly roll?: number;
}

export interface BridgePlan {
  readonly type: BridgeType;
  readonly x: number;
  readonly z: number;
  /** Bridge direction (radians, sim heading: atan2(dz, dx)). */
  readonly angle: number;
  readonly deckY: number;
  readonly length: number;
  /** Stretch across the bridge (rail: bed width / RAIL_BED_WIDTH; 1 otherwise). */
  readonly widthScale: number;
  readonly parts: readonly BridgePart[];
  /** Pier centres along the bridge (local x). */
  readonly piers: readonly number[];
}

export interface CrossingInput {
  readonly x: number;
  readonly z: number;
  readonly angle: number;
  readonly length: number;
  readonly deckY: number;
  /** Rail bridges: the track bed width they carry (m; default RAIL_BED_WIDTH, the authored one). */
  readonly bedWidth?: number;
}

/** Track bed width the rail modules are authored for (railField's 4.x ballast bed, m). */
export const RAIL_BED_WIDTH = 4.4;

/** Split `len` into whole modules of about `unit` m (at least `min`): count and stretch. */
export function fit(len: number, unit: number, min = 1): { n: number; sx: number } {
  const n = Math.max(min, Math.round(len / unit));
  return { n, sx: len / (n * unit) };
}

function ends(type: BridgeType, L: number, endLen: number): BridgePart[] {
  return [
    { module: `${type}.end`, x: -L / 2 + endLen / 2, sx: 1, flip: false },
    { module: `${type}.end`, x: L / 2 - endLen / 2, sx: 1, flip: true },
  ];
}

/** Bridge damage states (the sim's per-crossing record; water stage 2). */
export const BRIDGE_STATE = { intact: 0, damaged: 1, destroyed: 2 } as const;
export type BridgeState = 0 | 1 | 2;

/** Stable id of a crossing from map data: type and the rounded centre (m). */
export function bridgeId(p: { readonly type: BridgeType; readonly x: number; readonly z: number }): string {
  return `${p.type}:${Math.round(p.x)}:${Math.round(p.z)}`;
}

export type StubStates = 'damaged' | 'destroyed' | 'repair' | 'mixed' | null;

/** `?bridges=damaged|destroyed|repair|mixed`: debug states overriding the sim's record (media). */
export function bridgeStateFromSearch(search: string): StubStates {
  const q = new URLSearchParams(search).get('bridges');
  return q === 'damaged' || q === 'destroyed' || q === 'repair' || q === 'mixed' ? q : null;
}

/** Repair progress the `repair` debug state shows. */
export const STUB_REPAIR = 0.5;

/** Local stand-in for the sim's bridge state (`bridgeStateOf(id)`), driven by the debug flag. */
export function stubStateOf(id: string, flag: StubStates): BridgeState {
  if (flag === 'damaged') return 1;
  if (flag === 'destroyed' || flag === 'repair') return 2;
  if (flag !== 'mixed') return 0;
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return ((h >>> 0) % 3) as BridgeState;
}

/** Spans (bays, panels, spans) of a type and its damaged / destroyed stand-ins. */
const SPAN: Readonly<Record<BridgeType, string>> = { arch: 'arch.bay', truss: 'truss.panel', timber: 'timber.bay', rail: 'rail.span' };
/** Road bridges carry the water 2.9 m under the deck, rail bridges about 1.0 m (debris lift, m). */
const RAIL_DEBRIS_LIFT = 1.9;
/** How far a fallen span drops (m, to the water and below) and how it tilts. */
const FALL = { truss: { drop: 4.2, sag: 1.2, pitch: 0.12, roll: 0.1 } } as const;
/**
 * The collapsed rail span (rail.span_x) is authored fallen, its bearing end on the pier; once a
 * timber span goes over the gap (repair, or crossable) the wreck is lowered clear of it (m).
 */
const RAIL_WRECK_CLEAR = 2.1;
/** The engineers' yard (repair.yard) behind the near abutment: x past the plan end, drop (m). */
const YARD = { back: 2.5, drop: { rail: 1.2, road: 0.3 } } as const;

/** The parts of an intact plan with damage applied (pure). */
function withState(plan: BridgePlan, state: BridgeState, crossable: boolean, light = false, repair = 0): BridgePlan {
  if (state === BRIDGE_STATE.intact && !light) return plan;
  if (state === BRIDGE_STATE.intact) {
    // Worn, not yet damaged: the middle span shows the damaged module.
    const spans = plan.parts.filter((p) => p.module === SPAN[plan.type]);
    const m = spans[Math.floor(spans.length / 2)];
    return { ...plan, parts: plan.parts.map((p) => (p === m ? { ...p, module: `${p.module}_d` } : p)) };
  }
  const t = plan.type;
  const spans = plan.parts.map((p, k) => ({ p, k })).filter((e) => e.p.module === SPAN[t] || e.p.module === 'truss.portal');
  const mid = spans[Math.floor(spans.length / 2)];
  const parts: BridgePart[] = [];
  let spanIdx = 0;
  for (const p of plan.parts) {
    const isSpan = p.module === SPAN[t];
    const isPortal = p.module === 'truss.portal';
    if (state === BRIDGE_STATE.destroyed && t === 'truss' && (isSpan || isPortal)) {
      // The truss has dropped into the river, sagging toward the middle.
      const u = p.x / (plan.length / 2);
      parts.push({ ...p, module: isSpan ? 'truss.panel_d' : p.module, drop: FALL.truss.drop + FALL.truss.sag * (1 - u * u), pitch: -FALL.truss.pitch * Math.sign(u) * Math.min(1, Math.abs(u) * 2), roll: FALL.truss.roll });
      continue;
    }
    if (isSpan) {
      const k = spanIdx++;
      if (state === BRIDGE_STATE.destroyed && mid && p === mid.p) {
        if (t === 'rail') parts.push({ ...p, module: 'rail.span_x', ...(crossable || repair > 0 ? { drop: RAIL_WRECK_CLEAR } : {}) });
        else parts.push({ ...p, module: `${SPAN[t]}_x` });
        continue;
      }
      parts.push(k % 2 === 0 ? { ...p, module: `${p.module}_d` } : p);
      continue;
    }
    if (t === 'arch' && p.module === 'arch.end') {
      parts.push({ ...p, module: 'arch.end_d' });
      continue;
    }
    parts.push(p);
  }
  if (state === BRIDGE_STATE.destroyed && mid && (crossable || repair > 0)) {
    // An engineers' timber span across the gap: whole while the sim still lets units cross,
    // otherwise growing from the near side with the repair progress (bents first, then bays).
    const gap = t === 'truss'
      ? { x: 0, len: plan.length - 2 * MODULE_LEN.truss.end }
      : { x: mid.p.x, len: (t === 'arch' ? MODULE_LEN.arch.bay : t === 'timber' ? MODULE_LEN.timber.bay : MODULE_LEN.rail.span) * mid.p.sx };
    const { n, sx } = fit(gap.len, MODULE_LEN.timber.bay);
    const bay = MODULE_LEN.timber.bay * sx;
    const progress = crossable ? 1 : repair;
    const bays = Math.floor(n * progress + 1e-9);
    const bents = Math.min(n - 1, Math.ceil(n * progress));
    const dy = t === 'rail' ? 0.15 : 0;
    for (let k = 0; k < bays; k++) parts.push({ module: 'timber.bay', x: gap.x - gap.len / 2 + bay * (k + 0.5), sx, flip: false, drop: dy });
    for (let k = 1; k <= bents; k++) parts.push({ module: 'timber.bent', x: gap.x - gap.len / 2 + bay * k, sx: 1, flip: false, drop: dy });
  }
  if (state === BRIDGE_STATE.destroyed && mid) {
    // Debris is authored at the road bridges' water level; the rail deck sits nearer the water.
    const lift = t === 'rail' ? -RAIL_DEBRIS_LIFT : 0;
    const debris = { arch: 'debris.stone', truss: 'debris.slab', timber: 'debris.timber', rail: 'debris.steel' }[t];
    parts.push({ module: debris, x: t === 'rail' ? mid.p.x + 4 : mid.p.x, sx: 1, flip: false, drop: lift });
    if (t === 'truss') parts.push({ module: 'debris.slab', x: mid.p.x + 5, sx: 1, flip: true, drop: lift });
    if (!crossable && repair > 0) parts.push({ module: 'repair.yard', x: -plan.length / 2 - YARD.back, sx: 1, flip: false, drop: t === 'rail' ? YARD.drop.rail : YARD.drop.road });
  }
  return { ...plan, parts };
}

/**
 * `light`: worn but intact (one span scarred). `crossable` (destroyed bridges): the sim still
 * lets units cross, so the dropped span is bridged by a timber deck; otherwise `repair` (0..1)
 * grows that deck across the gap as engineers rebuild it (0: the open gap).
 */
export function planBridge(c: CrossingInput, type: BridgeType, state: BridgeState = BRIDGE_STATE.intact, crossable = true, light = false, repair = 0): BridgePlan {
  return withState(planIntact(c, type), state, crossable, light, repair);
}

function planIntact(c: CrossingInput, type: BridgeType): BridgePlan {
  const L = Math.max(c.length, 12);
  const parts: BridgePart[] = [];
  const piers: number[] = [];
  const widthScale = type === 'rail' ? (c.bedWidth ?? RAIL_BED_WIDTH) / RAIL_BED_WIDTH : 1;
  const base = { type, x: c.x, z: c.z, angle: c.angle, deckY: c.deckY, length: L, widthScale };
  if (type === 'arch') {
    const M = MODULE_LEN.arch;
    const inner = L - 2 * M.end;
    const { n, sx } = fit(inner, M.bay);
    const bay = M.bay * sx;
    for (let k = 0; k < n; k++) parts.push({ module: 'arch.bay', x: -inner / 2 + bay * (k + 0.5), sx, flip: false });
    for (let k = 1; k < n; k++) {
      const x = -inner / 2 + bay * k;
      parts.push({ module: 'arch.pier', x, sx: 1, flip: false });
      piers.push(x);
    }
    parts.push(...ends(type, L, M.end));
  } else if (type === 'truss') {
    const M = MODULE_LEN.truss;
    const inner = L - 2 * M.end;
    const { n, sx } = fit(inner, M.panel, 4);
    const panel = M.panel * sx;
    for (let k = 0; k < n; k++) {
      const x = -inner / 2 + panel * (k + 0.5);
      const first = k === 0 || k === n - 1;
      // One panel module: turning it half a revolution mirrors its diagonal (and swaps the two
      // identical trusses), so the diagonals lean toward mid-span on both halves.
      parts.push({ module: first ? 'truss.portal' : 'truss.panel', x, sx, flip: k >= n / 2 });
    }
    const spans = Math.ceil(inner / M.maxSpan);
    for (let s = 1; s < spans; s++) {
      // Piers sit on the nearest panel joint.
      const x = -inner / 2 + panel * Math.round((n * s) / spans);
      parts.push({ module: 'truss.pier', x, sx: 1, flip: false });
      piers.push(x);
    }
    parts.push(...ends(type, L, M.end));
  } else if (type === 'timber') {
    const M = MODULE_LEN.timber;
    const inner = L - 2 * M.end;
    const { n, sx } = fit(inner, M.bay);
    const bay = M.bay * sx;
    for (let k = 0; k < n; k++) parts.push({ module: 'timber.bay', x: -inner / 2 + bay * (k + 0.5), sx, flip: false });
    for (let k = 1; k < n; k++) {
      const x = -inner / 2 + bay * k;
      parts.push({ module: 'timber.bent', x, sx: 1, flip: false });
      piers.push(x);
    }
    parts.push(...ends(type, L, M.end));
  } else {
    const M = MODULE_LEN.rail;
    const inner = L - 2 * M.end;
    const { n, sx } = fit(inner, M.span);
    const span = M.span * sx;
    for (let k = 0; k < n; k++) parts.push({ module: 'rail.span', x: -inner / 2 + span * (k + 0.5), sx, flip: false });
    for (let k = 1; k < n; k++) {
      const x = -inner / 2 + span * k;
      parts.push({ module: 'rail.pier', x, sx: 1, flip: false });
      piers.push(x);
    }
    parts.push(...ends(type, L, M.end));
  }
  return { ...base, parts, piers };
}

/** World positions of a plan's piers (for the water foam). */
export function pierSpots(p: BridgePlan): { x: number; z: number; r: number }[] {
  const ca = Math.cos(p.angle);
  const sa = Math.sin(p.angle);
  return p.piers.map((s) => ({ x: p.x + ca * s, z: p.z + sa * s, r: PIER_R[p.type] }));
}

/** Total length of a road polyline (m). */
export function polylineLength(pts: readonly { readonly x: number; readonly z: number }[]): number {
  let s = 0;
  for (let k = 1; k < pts.length; k++) s += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].z - pts[k - 1].z);
  return s;
}

/** Length of the road that passes nearest to (x, z) (0 without roads). */
export function roadLengthAt(roads: readonly (readonly { readonly x: number; readonly z: number }[])[], x: number, z: number): number {
  let best = Infinity;
  let len = 0;
  for (const r of roads) {
    for (let k = 1; k < r.length; k++) {
      const a = r[k - 1];
      const ex = r[k].x - a.x;
      const ez = r[k].z - a.z;
      const L2 = ex * ex + ez * ez;
      if (L2 < 1e-6) continue;
      const t = Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.z) * ez) / L2));
      const d = Math.hypot(a.x + ex * t - x, a.z + ez * t - z);
      if (d < best) { best = d; len = polylineLength(r); }
    }
  }
  return len;
}

/** A rail line's water crossings: runs of samples over visible water, padded onto the banks. */
export interface RailWaterProbe {
  /** Water depth over the drawn ground at (x, z) (<= 0: dry), and the water surface there. */
  depthAt(x: number, z: number): number;
  surfaceAt(x: number, z: number): number;
}

export const RAIL_BRIDGE = { step: 2, pad: 5, minRun: 6, deckAboveWater: 1.2 } as const;

export function railCrossings(pts: readonly { readonly x: number; readonly z: number }[], w: RailWaterProbe): CrossingInput[] {
  // Samples along the whole line (arc length), so a crossing over a polyline vertex stays one.
  const samples: { x: number; z: number }[] = [];
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1];
    const b = pts[k];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const n = Math.max(1, Math.ceil(len / RAIL_BRIDGE.step));
    for (let s = k === 1 ? 0 : 1; s <= n; s++) samples.push({ x: a.x + ((b.x - a.x) * s) / n, z: a.z + ((b.z - a.z) * s) / n });
  }
  const pad = Math.round(RAIL_BRIDGE.pad / RAIL_BRIDGE.step);
  const out: CrossingInput[] = [];
  let start = -1;
  let level = -Infinity;
  const close = (end: number): void => {
    if ((end - start) * RAIL_BRIDGE.step >= RAIL_BRIDGE.minRun) {
      const p0 = samples[Math.max(0, start - pad)];
      const p1 = samples[Math.min(samples.length - 1, end + pad)];
      const L = Math.hypot(p1.x - p0.x, p1.z - p0.z);
      out.push({ x: (p0.x + p1.x) / 2, z: (p0.z + p1.z) / 2, angle: Math.atan2(p1.z - p0.z, p1.x - p0.x), length: L, deckY: level + RAIL_BRIDGE.deckAboveWater });
    }
    start = -1;
    level = -Infinity;
  };
  samples.forEach((p, k) => {
    if (w.depthAt(p.x, p.z) > 0.3) {
      if (start < 0) start = k;
      level = Math.max(level, w.surfaceAt(p.x, p.z));
    } else if (start >= 0) close(k);
  });
  if (start >= 0) close(samples.length - 1);
  return out;
}

/**
 * The fallen span of a destroyed rail bridge as fractions of railField's crossing (0: its first
 * end, local -x; 1: its last), for railField's gap range; null without spans. `plan`: the
 * intact rail plan.
 */
export function railGapRange(plan: BridgePlan): { from: number; to: number } | null {
  const spans = plan.parts.filter((p) => p.module === SPAN.rail);
  const mid = spans[Math.floor(spans.length / 2)];
  const run = plan.length - 2 * MODULE_LEN.rail.end;
  if (!mid || run <= 0) return null;
  const half = (MODULE_LEN.rail.span * mid.sx) / 2;
  const f = (x: number): number => Math.min(1, Math.max(0, (x + run / 2) / run));
  return { from: f(mid.x - half), to: f(mid.x + half) };
}
