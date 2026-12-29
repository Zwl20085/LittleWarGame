import { trucksOutFor } from './convoy';
import { pointSeen } from './fogview';
import { dumpsOf } from './supplyDumps';
import { fieldsOf, isFed } from './airfields';
import { enemyPocketsOf, peekField, traceIn, type Pocket } from './supplyField';
import { enemyFeedRoute, vulnerablePoints } from './supplyLines';
import { missionsOf } from './supplyMission';
import { SUPPLY_AB, SUPPLY_NET } from './supplyTable';
import { supplyLevel } from './supplyState';
import type { V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage D step 5: what the SUPPLY OVERLAY shows for one side (plain data: it travels in the snapshot and the
 * renderer draws it; render/selectionOverlays.ts, ui/minimap.ts). Built every 2 s with the supply nodes; reads only
 * what the supply layer already worked out (no flood is run for it, except the enemy's feed routes: one per known
 * enemy capital from what the side knows, cached by the network for 6 s).
 */
export interface ViewRoute { readonly pts: readonly V2[]; /** 0 open, 1 interdicted (under fire or a narrow neck), 2 cut (no route: drawn to where it last stood). */ readonly state: 0 | 1 | 2; /** Trucks out on it now (the stroke's width). */ readonly flow: number }
export interface EnemyRoute { readonly of: number; readonly pts: readonly V2[] }
export interface EnemyPoint { readonly of: number; readonly at: V2; readonly kind: string }
export interface ViewPocket { /** Whose pocket (an enemy's; -1: ours). */ readonly of: number; readonly edges: readonly number[]; readonly sealed: boolean; readonly seal: number; readonly own: boolean; readonly centre: V2; readonly units: number }
export interface SupplyView {
  readonly routes: readonly ViewRoute[];
  /** Depots (stocked sources: capital, towns) with their stock, and whether they are linked to the capital. */
  readonly depots: readonly { readonly at: V2; readonly stock: number; readonly linked: boolean }[];
  readonly dumps: readonly { readonly at: V2; readonly stock: number }[];
  /** The enemy's, where this side sees them. */
  readonly foeDumps: readonly { readonly at: V2; readonly stock: number; readonly owner: number }[];
  readonly pockets: readonly ViewPocket[];
  /** The narrowest place of the way home of the worst-off mission (null: nothing presses). */
  readonly necks: readonly { readonly at: V2; readonly widthM: number }[];
  /** Known enemy feed routes (faint) and the bridges / junctions on them. */
  readonly enemyRoutes: readonly EnemyRoute[];
  readonly enemyPoints: readonly EnemyPoint[];
  /** Unit ids of ours that are cut off (the out-of-supply pip). */
  readonly cut: readonly number[];
  /** Airfields of ours that nothing reaches (airfields.isFed). */
  readonly unfedFields: readonly number[];
}

export const EMPTY_SUPPLY_VIEW: SupplyView = { routes: [], depots: [], dumps: [], foeDumps: [], pockets: [], necks: [], enemyRoutes: [], enemyPoints: [], cut: [], unfedFields: [] };
/**
 * A pocket's outline for the wire: the field gives one segment per cell side (x1, z1, x2, z2 each); the sides in one
 * line that touch are sent as one segment (a 40-cell pocket: some 30 segments become 8 to 12).
 */
export function thinEdges(e: ArrayLike<number>): number[] {
  const h = new Map<number, [number, number][]>();
  const v = new Map<number, [number, number][]>();
  const out: number[] = [];
  for (let i = 0; i + 3 < e.length; i += 4) {
    const x1 = e[i], z1 = e[i + 1], x2 = e[i + 2], z2 = e[i + 3];
    if (z1 === z2) { let a = h.get(z1); if (!a) h.set(z1, (a = [])); a.push([Math.min(x1, x2), Math.max(x1, x2)]); }
    else if (x1 === x2) { let a = v.get(x1); if (!a) v.set(x1, (a = [])); a.push([Math.min(z1, z2), Math.max(z1, z2)]); }
    else out.push(x1, z1, x2, z2);
  }
  const runs = (m: Map<number, [number, number][]>, put: (at: number, a: number, b: number) => void): void => {
    for (const at of [...m.keys()].sort((p, q) => p - q)) {
      const list = m.get(at)!.sort((p, q) => p[0] - q[0]);
      let [a, b] = list[0];
      for (let i = 1; i < list.length; i++) {
        if (list[i][0] <= b + 1e-3) b = Math.max(b, list[i][1]);
        else { put(at, a, b); [a, b] = list[i]; }
      }
      put(at, a, b);
    }
  };
  runs(h, (z, a, b) => out.push(a, z, b, z));
  runs(v, (x, a, b) => out.push(x, a, x, b));
  return out;
}

const pocketView = (p: Pocket, own: boolean, of = -1): ViewPocket => ({ of, edges: thinEdges(p.edges), sealed: p.sealed, seal: p.sealQuality, own, centre: p.centre, units: p.units.length });
/** Every `step`-th point of a path, both ends kept (the overlay does not need 32 m steps). */
const thin = (pts: readonly V2[], step = 3): V2[] => pts.filter((_, i) => i % step === 0 || i === pts.length - 1).map((p) => ({ x: Math.round(p.x), z: Math.round(p.z) }));

/**
 * `prev`: the side's last view; `enemy`: the one hostile side whose pockets and feed route are worked out afresh this
 * time (-1: none). The enemy's part costs a field and a flood, so one (viewer, enemy) pair is done per call round
 * (sim.step) and the rest is carried over from `prev`.
 */
export function supplyViewOf(world: World, f: number, prev?: SupplyView, enemy = -1): SupplyView {
  const fac = world.factions[f];
  if (!fac?.alive || !SUPPLY_AB.field) return EMPTY_SUPPLY_VIEW;
  const fd = peekField(world, f);
  if (!fd) return EMPTY_SUPPLY_VIEW;
  const routes: ViewRoute[] = [];
  const necks: { at: V2; widthM: number }[] = [];
  for (const m of missionsOf(world, f).values()) {
    if (m.count < 3) continue;
    const pts = m.route.length >= 2 ? thin(m.route) : [world.hqPos(f), m.point];
    if (m.trace !== 0 && fd) { const tr = traceIn(fd, m.mid); if (tr.neckAt && tr.neckM < SUPPLY_NET.openNeckM) necks.push({ at: tr.neckAt, widthM: Math.round(tr.neckM) }); }
    routes.push({ pts, state: !m.fed || m.trace === 2 ? 2 : m.trace === 1 || m.fireM > 0 ? 1 : 0, flow: trucksOutFor(world, f, m.key) });
  }
  const cut: number[] = [];
  for (const u of world.unitsOf(f)) if (u.hp > 0 && !u.fixed && supplyLevel(u) === 2) cut.push(u.id);
  const enemyRoutes: EnemyRoute[] = (prev?.enemyRoutes ?? []).filter((r) => r.of !== enemy && world.factions[r.of]?.alive);
  const enemyPoints: EnemyPoint[] = (prev?.enemyPoints ?? []).filter((r) => r.of !== enemy && world.factions[r.of]?.alive);
  const pockets = fd.pockets.filter((p) => p.units.length >= 3).map((p) => pocketView(p, true));
  for (const p of prev?.pockets ?? []) if (!p.own && p.of !== enemy && world.factions[p.of]?.alive) pockets.push(p);
  for (const e of world.factions) {
    if (e.id !== enemy || !e.alive || e.id === f || !world.isHostile(f, e.id)) continue;
    for (const p of enemyPocketsOf(world, f, e.id)) pockets.push(pocketView(p, false, e.id));
    // his line of communication to the part of his front we know best: the middle of his known units
    let x = 0; let z = 0; let n = 0;
    for (const u of world.unitsOf(e.id)) if (u.hp > 0 && !u.fixed && world.knows(f, u)) { x += u.pos.x; z += u.pos.z; n++; }
    if (n < 3) continue;
    const r = enemyFeedRoute(world, f, e.id, { x: x / n, z: z / n });
    if (!r.ok || r.path.length < 2) continue;
    enemyRoutes.push({ of: e.id, pts: thin(r.path, 1) });
    for (const v of vulnerablePoints(r).slice(0, 4)) enemyPoints.push({ of: e.id, at: { x: Math.round(v.pos.x), z: Math.round(v.pos.z) }, kind: v.kind });
  }
  return {
    routes,
    depots: fd.sources.map((s) => ({ at: s.pos, stock: Math.round(s.stock), linked: s.linked })),
    dumps: dumpsOf(world).filter((d) => d.owner === f).map((d) => ({ at: d.pos, stock: Math.round(d.stock) })),
    foeDumps: dumpsOf(world).filter((d) => world.isHostile(f, d.owner) && (world.config.infoMode === 'open' || pointSeen(world, f, d.pos))).map((d) => ({ at: d.pos, stock: Math.round(d.stock), owner: d.owner })),
    pockets, necks, enemyRoutes, enemyPoints, cut,
    unfedFields: fieldsOf(world, f).filter((b) => !isFed(world, b)).map((b) => b.id),
  };
}
