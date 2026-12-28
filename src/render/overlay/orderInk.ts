import type { V2 } from '../../sim/vec';
import type { OrderKind } from '../orderLines';
import { mark, polyline, sampleSegment, tick } from './inkShapes';
import type { InkBuffer, StrokeStyle } from './inkStroke';
import { inkHex, mixHex, rimHex } from './inkPalette';

/**
 * The place of a directive as staff-map ink (geometry only; render/orderLines.ts owns the mesh). The colours are muted; the
 * shape of the mark says the order first. All sizes are screen pixels at 1440p (render/overlay/inkStroke.ts), all distances metres.
 */

/** A threatened place is a line this far either way through it, square to the bearing from the capital (m). */
const LINE_HALF_M = 240;
/** Half-widths (px) of the line's core and of the highlight in it, half-length of the bar across each end. */
const LINE_HALF = 1.5;
const HIGHLIGHT_HALF = 0.45;
const CAP_PX = 6;
/** The ticks on the enemy side: spacing (m), length (px). */
const TICK_M = 11;
const TICK_PX = 8;
const SAMPLE_M = 8;
const DARK_RIM = '#1c1f1b';
/** Order colours are muted harder than faction inks. */
const ORDER_SAT_K = 0.55;
const ORDER_SAT_MAX = 0.42;
/** Share of the faction hue in the line's highlight. */
const FACTION_TINT = 0.22;

/** An order's place at `at`, for a side whose capital is at `home`. */
export function drawOrder(b: InkBuffer, kind: OrderKind, at: V2, home: V2, orderHex: string, factionHex: string): void {
  if (kind === 'auto') {
    mark(b, at, { x: 1, z: 0 }, [[-6, 6], [6, 6]], { ink: orderHex, rim: DARK_RIM, alpha: 0.9 });
    return;
  }
  if (kind === 'attack') {
    // Four arrowheads closing in on the objective.
    const st: StrokeStyle = { ink: inkHex(orderHex, ORDER_SAT_K, ORDER_SAT_MAX), rim: DARK_RIM, rimK: 0.9, alpha: 0.95 };
    for (let q = 0; q < 4; q++) {
      const ang = (q * Math.PI) / 2 + Math.PI / 4;
      mark(b, at, { x: -Math.cos(ang), z: -Math.sin(ang) }, [[-20, 4.5], [-17, 5.6], [-12, 3], [-7, 0.35]], st);
    }
    return;
  }
  const out = Math.hypot(at.x - home.x, at.z - home.z) || 1;
  const enemy = { x: (at.x - home.x) / out, z: (at.z - home.z) / out };
  const t = { x: -enemy.z, z: enemy.x };
  const on = (s: number): V2 => ({ x: at.x + t.x * s, z: at.z + t.z * s });
  const pts = sampleSegment(on(-LINE_HALF_M), on(LINE_HALF_M), SAMPLE_M);
  const rim = rimHex(factionHex);
  const st: StrokeStyle = { ink: inkHex(factionHex), rim, rimK: 1.3, alpha: 0.95 };
  const dash = kind === 'fallBack' ? 'dash' : 'solid';
  polyline(b, pts, { half: LINE_HALF }, { ...st, dash, taperPx: 6 });
  for (const s of [-LINE_HALF_M, LINE_HALF_M]) tick(b, on(s), enemy, -CAP_PX, CAP_PX, 1.05, st);
  polyline(b, pts, { half: HIGHLIGHT_HALF }, { ink: inkHex(mixHex(orderHex, factionHex, FACTION_TINT), ORDER_SAT_K, 0.5), rim, rimK: 0, alpha: 0.85, dash, taperPx: 6 });
  if (kind !== 'defend') return;
  const n = Math.floor((2 * LINE_HALF_M) / TICK_M);
  for (let i = 0; i < n; i++) tick(b, on(((i + 0.5) / n - 0.5) * 2 * LINE_HALF_M), enemy, LINE_HALF * 0.5, LINE_HALF + TICK_PX, 1.05, st);
}
