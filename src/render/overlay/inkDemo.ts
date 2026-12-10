import * as THREE from 'three';
import { NEUTRAL, type FrontlineField } from '../../sim/frontline';
import type { V2 } from '../../sim/vec';
import type { World } from '../../sim/world';
import type { FrontLines } from '../frontLines';
import type { OpArrows } from '../opArrows';
import type { OrderLines } from '../orderLines';
import type { RouteInk, RouteSpec, RingSpec } from './routeInk';

/**
 * Debug specimen sheet of the 5.0 map ink (`?inkdemo`, window.__inkDemo(x, z)): fixed synthetic
 * operations, standing orders, routes and a two-faction contact line laid out around (x, z), so
 * every ink type can be judged and timed on one page whatever the battle is doing. The real
 * inputs are replaced for the rest of the session (the overlays keep their per-frame zoom work).
 */

export interface InkDemoParts {
  readonly opArrows: OpArrows;
  readonly orderLines: OrderLines;
  readonly routeInk: RouteInk;
  readonly frontLines: FrontLines;
  readonly heightAt: (x: number, z: number) => number;
  readonly towns: readonly { x: number; z: number; r: number }[];
  readonly colors: readonly string[];
  readonly size: readonly [number, number];
}

type Pt = V2;
/** Offsets from the sheet centre, scaled by `k` (1 = the full ±900 m layout). */
const at = (cx: number, cz: number, k: number) => (dx: number, dz: number): Pt => ({ x: cx + dx * k, z: cz + dz * k });

interface DemoFront {
  readonly id: number;
  readonly op: string;
  readonly opPhase: string;
  readonly wing: number;
  readonly opRoute: Pt[];
  readonly order: { kind: string; a: Pt; b: Pt | null; issuedAt: number };
  readonly line: { a: Pt; b: Pt } | null;
  readonly front: Pt;
}

function front(id: number, op: string, phase: string, route: Pt[], order: DemoFront['order'], line: DemoFront['line'], from: Pt): DemoFront {
  return { id, op, opPhase: phase, wing: id % 2 ? 1 : -1, opRoute: route, order, line, front: from };
}

function ring(c: Pt, r: number): Pt[] {
  return Array.from({ length: 9 }, (_, i) => ({ x: c.x + Math.cos((i / 8) * Math.PI * 2) * r, z: c.z + Math.sin((i / 8) * Math.PI * 2) * r }));
}

/** The synthetic world: faction 0 (player) and faction 1, one of each ink type. */
function demoWorld(p: InkDemoParts, cx: number, cz: number, k: number): unknown {
  const o = at(cx, cz, k);
  const none = { kind: 'auto', a: o(0, 0), b: null, issuedAt: 0 };
  const f0 = [
    front(0, 'frontal', 'assault', [o(-700, 350), o(-150, 120)], { kind: 'attack', a: o(250, -260), b: null, issuedAt: 1 }, null, o(-420, 60)),
    front(1, 'siege', 'assault', ring(o(380, 240), Math.max(110, 170 * k)), { kind: 'attack', a: o(-80, -420), b: null, issuedAt: 2 }, null, o(-520, -300)),
    front(2, 'infiltrate', 'assault', [o(-650, -100), o(-300, -40), o(40, -120)], { kind: 'defend', a: o(-200, 420), b: o(200, 520), issuedAt: 3 }, { a: o(-200, 420), b: o(200, 520) }, o(0, 380)),
  ];
  const f1 = [
    front(0, 'flank', 'form', [o(650, -420), o(150, -200)], none, null, o(600, -400)),
    front(1, 'frontal', 'assault', [o(700, 100), o(420, -40)], none, null, o(700, 100)),
  ];
  return {
    terrain: { def: { towns: p.towns } },
    hqPos: (id: number) => (id === 0 ? o(-1400, 0) : o(1400, 0)),
    factions: [
      { id: 0, color: p.colors[0] ?? '#3D78A8', alive: true, mainFront: 0, zones: [], fronts: f0 },
      { id: 1, color: p.colors[1] ?? '#BA7D34', alive: true, mainFront: 0, zones: [], fronts: f1 },
    ],
  };
}

/** Faction 0 west, faction 1 east of a wavy north-south line through (cx, cz), within 900 m. */
function demoField(p: InkDemoParts, cx: number, cz: number, k: number): FrontlineField {
  const cell = 10;
  const nx = Math.ceil(p.size[0] / cell);
  const nz = Math.ceil(p.size[1] / cell);
  const owner = new Int8Array(nx * nz).fill(NEUTRAL);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const x = (i + 0.5) * cell - cx;
      const z = (j + 0.5) * cell - cz;
      if (Math.hypot(x, z) > 900 * k) continue;
      owner[j * nx + i] = x < 60 * Math.sin(z / 140) + 40 ? 0 : 1;
    }
  }
  return { nx, nz, cell, owner, version: 1 } as unknown as FrontlineField;
}

function demoRoutes(cx: number, cz: number, k: number): { routes: RouteSpec[]; rings: RingSpec[] } {
  const o = at(cx, cz, k);
  return {
    routes: [
      { pts: [o(-900, -250), o(-600, -320), o(-350, -250)], color: '#f4ecd9', dashed: true, alpha: 0.95, anchored: true },
      { pts: [o(-900, 200), o(-620, 260)], color: '#e0c070', dashed: false, alpha: 0.9, anchored: false },
      { pts: [o(-620, 260), o(-380, 330)], color: '#a63f36', dashed: true, alpha: 0.9, anchored: false },
    ],
    rings: [{ at: o(-620, 260), radius: Math.max(60, 120 * k), color: '#e0c070', alpha: 0.35 }],
  };
}

/** Replace the overlays' inputs with the specimen sheet centred on (cx, cz), layout scaled by `k`. */
export function runInkDemo(p: InkDemoParts, cx: number, cz: number, k = 1): void {
  const w = demoWorld(p, cx, cz, k) as World;
  const ops = p.opArrows;
  const opSync = ops.sync.bind(ops);
  ops.sync = (_w: World, _id: number, _spec: boolean, visible: boolean): void => opSync(w, 0, true, visible);
  const ol = p.orderLines;
  const olSync = ol.sync.bind(ol);
  ol.sync = (_w: World, _id: number, _spec: boolean, visible: boolean, ppm: number): void => olSync(w, 0, false, visible, ppm);
  const { routes, rings } = demoRoutes(cx, cz, k);
  const ri = p.routeInk;
  const riSet = ri.set.bind(ri);
  ri.set = (): void => riSet(routes, rings);
  riSet(routes, rings);
  const fl = p.frontLines;
  const flRebuild = fl.rebuild.bind(fl);
  flRebuild(demoField(p, cx, cz, k), p.colors.map((c) => new THREE.Color(c)), p.heightAt, p.towns);
  fl.rebuild = (): void => undefined;
  fl.clear = (): void => undefined;
}
