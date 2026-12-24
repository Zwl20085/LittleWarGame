import type { Match } from '../sim/sim';
import type { ScreenOverlay } from './screenOverlay';

/**
 * 6.0 stage D (owner's request): resupply in contact, made VISIBLE. Marks only, no entities, drawn on the 2D screen
 * overlay from projected points (no mesh, no per-frame allocation: fixed typed arrays):
 * - a FLOW from the truck or forward dump to each squad that is receiving ammunition: small brass chevrons that run
 *   along the ground line toward the squad, more of them and thicker with more SP per second, fading in and out;
 * - a CRATE pip that pops over the squad for `popS` when it is handed ammunition;
 * - a crate stack on the ground at each forward dump of the viewer (sim/supplyView.ts `dumps`).
 * With the supply layer on the same flows are drawn stronger. Hidden when zoomed far out (below `minPpm` px per metre).
 * (The empty-magazine pip of a squad nobody reaches is the out-of-supply pip of render/unitCounters.ts.)
 *
 * Data: `Match.supplyFlows` (sim/convoy.ts supplyFlowsOf): the hand-overs of the last sim second, at most 64.
 */
export const SUPPLY_FLOW_VIEW = {
  /** A flow stays this long after its last hand-over (s of wall time): hand-overs come once a sim second. */
  keepS: 1.6,
  fadeS: 0.35,
  popS: 1.5,
  /** Flows drawn at most: normal view on the low tier / otherwise. */
  capLow: 16,
  cap: 64,
  /** Hidden below this many CSS px per metre. */
  minPpm: 0.35,
  /** Shorter than this on the ground (m) only the crate pops (the squad stands at the truck). */
  minFlowM: 14,
  /** Chevron spacing (px) and speed (px/s). */
  gapPx: 22,
  speedPx: 34,
  brass: '#d9a441',
  brassDark: '#3a2a10',
} as const;

const N = SUPPLY_FLOW_VIEW.cap;
const P = { x: 0, y: 0 };
const Q = { x: 0, y: 0 };

export class SupplyFlowMarks {
  private readonly fx = new Float32Array(N);
  private readonly fz = new Float32Array(N);
  private readonly unit = new Int32Array(N).fill(-1);
  private readonly rate = new Float32Array(N);
  private readonly born = new Float64Array(N);
  private readonly seen = new Float64Array(N).fill(-1e9);
  private stamp = -1;

  /** Take the sim's list when it is of a new second: a flow to the same unit is continued, not restarted. */
  private take(match: Match, playerId: number, spectator: boolean, now: number): void {
    const at = match.supplyFlowsAt ?? -1;
    const list = match.supplyFlows;
    if (!list || at === this.stamp) return;
    this.stamp = at;
    for (let i = 0; i + 4 < list.length; i += 5) {
      if (!spectator && list[i + 4] !== playerId) continue;
      const id = list[i + 2];
      let slot = -1;
      let oldest = 0;
      for (let k = 0; k < N; k++) {
        if (this.unit[k] === id && now - this.seen[k] < SUPPLY_FLOW_VIEW.keepS) { slot = k; break; }
        if (this.seen[k] < this.seen[oldest]) oldest = k;
      }
      if (slot < 0) { slot = oldest; if (now - this.seen[slot] < SUPPLY_FLOW_VIEW.keepS) continue; this.born[slot] = now; this.unit[slot] = id; }
      this.fx[slot] = list[i];
      this.fz[slot] = list[i + 1];
      this.rate[slot] = list[i + 3];
      this.seen[slot] = now;
    }
  }

  draw(o: ScreenOverlay, match: Match, playerId: number, spectator: boolean, layerOn: boolean, ppm: number, lowTier: boolean, now: number): void {
    this.take(match, playerId, spectator, now);
    if (ppm < SUPPLY_FLOW_VIEW.minPpm) return;
    const w = match.world;
    const g = o.ctx;
    const V = SUPPLY_FLOW_VIEW;
    const strong = layerOn ? 1 : 0.75;
    // forward dumps: a crate stack on the ground
    const sv = match.supplyViews?.[playerId];
    if (sv) for (const d of sv.dumps) {
      if (!o.project(d.at.x, w.terrain.heightAt(d.at.x, d.at.z), d.at.z, P) || !o.onScreen(P)) continue;
      crate(g, P.x - 5, P.y - 3, 7, strong);
      crate(g, P.x + 2, P.y - 3, 7, strong);
      crate(g, P.x - 1.5, P.y - 9, 7, strong);
    }
    let drawn = 0;
    const cap = lowTier && !layerOn ? V.capLow : V.cap;
    for (let k = 0; k < N && drawn < cap; k++) {
      const age = now - this.seen[k];
      if (age >= V.keepS) continue;
      const u = w.units.get(this.unit[k]);
      if (!u || u.hp <= 0) continue;
      if (!o.project(u.pos.x, w.terrain.heightAt(u.pos.x, u.pos.z), u.pos.z, Q)) continue;
      const a = Math.min(1, (now - this.born[k]) / V.fadeS, (V.keepS - age) / V.fadeS) * strong;
      if (a <= 0) continue;
      const far = Math.hypot(u.pos.x - this.fx[k], u.pos.z - this.fz[k]) >= V.minFlowM;
      if (far && o.project(this.fx[k], w.terrain.heightAt(this.fx[k], this.fz[k]), this.fz[k], P) && (o.onScreen(P) || o.onScreen(Q))) {
        const dx = Q.x - P.x;
        const dy = Q.y - P.y;
        const len = Math.hypot(dx, dy);
        if (len > 18) {
          const ux = dx / len;
          const uy = dy / len;
          const size = (layerOn ? 4.5 : 3.5) + Math.min(2.5, this.rate[k] * 0.6);
          const gap = V.gapPx / (1 + Math.min(1, this.rate[k] * 0.25));
          g.lineCap = 'round';
          g.lineJoin = 'round';
          for (let pass = 0; pass < 2; pass++) {
            g.strokeStyle = pass === 0 ? V.brassDark : V.brass;
            g.lineWidth = pass === 0 ? 3.2 : 1.6;
            g.beginPath();
            for (let s = (now * V.speedPx) % gap; s < len - 8; s += gap) {
              if (s < 6) continue;
              const cx = P.x + ux * s;
              const cy = P.y + uy * s;
              g.moveTo(cx - ux * size - uy * size, cy - uy * size + ux * size);
              g.lineTo(cx, cy);
              g.lineTo(cx - ux * size + uy * size, cy - uy * size - ux * size);
            }
            g.globalAlpha = a * (pass === 0 ? 0.55 : 1);
            g.stroke();
          }
          g.globalAlpha = 1;
          drawn++;
        }
      }
      // the crate pops over the squad that is handed ammunition
      const pop = now - this.born[k];
      if (o.onScreen(Q) && (pop < V.popS || layerOn)) {
        const t = Math.min(1, pop / V.popS);
        const rise = pop < V.popS ? 10 * t : 10;
        crate(g, Q.x + 8, Q.y - 26 - rise, 8, (pop < V.popS ? 1 - t * t * 0.6 : 0.7) * Math.min(1, a / strong));
      }
    }
  }
}

/** A small ammunition crate: a brass box with a dark rim and a lid line (top-left corner x, y; side s). */
function crate(g: CanvasRenderingContext2D, x: number, y: number, s: number, alpha: number): void {
  g.globalAlpha = alpha;
  g.fillStyle = SUPPLY_FLOW_VIEW.brass;
  g.strokeStyle = SUPPLY_FLOW_VIEW.brassDark;
  g.lineWidth = 1;
  g.fillRect(x, y, s, s * 0.75);
  g.strokeRect(x + 0.5, y + 0.5, s - 1, s * 0.75 - 1);
  g.beginPath();
  g.moveTo(x + 1, y + s * 0.28);
  g.lineTo(x + s - 1, y + s * 0.28);
  g.stroke();
  g.globalAlpha = 1;
}
