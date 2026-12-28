import type { Unit } from '../sim/types';
import type { World } from '../sim/world';
import { unitIconSlot, type AtlasSlot } from './icons';
import type { ScreenOverlay } from './screenOverlay';
import type { UnitViews } from './unitViews';
import { SpriteAtlas, type AtlasRect } from './spriteAtlas';
import { ScreenBoxes } from './overlay/counterMask';
import { CounterCache, memberCentroid, type CacheStats, type MemberView } from './counterCache';
import { COUNTER_FADE, counterAlpha, counterBand, counterSize } from './units/lodTable';

/**
 * Zoom bands in CSS pixels per metre (5.1: from units/lodTable.ts COUNTER_FADE; `close` is where the
 * individual counters have faded out with the mid setting off).
 */
export const LOD = { far: COUNTER_FADE.farPpm, close: COUNTER_FADE.noneAbovePpm } as const;

/** Priority when one counter stands for an aggregated cell (heavier kit wins). */
const TYPE_RANK: Record<string, number> = {
  rail_gun_super: 12, rail_gun_heavy: 11, rail_gun_light: 10,  heavy_tank: 9, medium_tank: 8, light_tank: 7, salvo_launcher: 6, tactical_launcher: 6, missile_launcher: 7, howitzer: 6, at_gun: 5, aa_gun: 5, mortar: 4, mg: 3, motor_inf: 3, infantry: 2, engineer: 2, recon: 1, supply_truck: 0,
};

interface Cell {
  owner: number;
  n: number;
  sx: number;
  sy: number;
  type: string;
  rank: number;
  hp: number;
  maxHp: number;
  selected: boolean;
  /** Views of the units in the cell (5.0 far-band cache: centroid re-taken between recomputes). */
  members: MemberView[];
}

const P = { x: 0, y: 0 };
const C3 = { x: 0, y: 0, z: 0 };
/** Camera probes (map fractions): their projections change whenever the camera does. */
const PROBES: readonly (readonly [number, number])[] = [[0.25, 0.25], [0.75, 0.25], [0.5, 0.75]];
const BAR_BACK = '#1f231e';
/** Bar fill colours by ratio range (lo, hi], as bar() picks them. */
const BAR_FILLS: readonly (readonly [number, number, string])[] = [[0.6, Infinity, '#7fa05a'], [0.3, 0.6, '#c8a040'], [-Infinity, 0.3, '#a63f36']];
/** Composite atlas pages before the cache is dropped and rebuilt. */
const MAX_COMPOSITE_PAGES = 4;
const BADGE_FONT = '600 10px "Oswald", "Microsoft YaHei", sans-serif';

/**
 * NATO counters + HP bars drawn on the 2D overlay with zoom LOD:
 * far — aggregated per screen cell with a count; medium — individual, decluttered, fading out as
 * the models take over (5.1, units/lodTable.ts); close — models only, counters just for selected /
 * hovered units and commanders.
 */
export class UnitCounters {
  /**
   * 5.1: small individual counters stay above the units through the mid zoom (a setting; also
   * `?counters=mid`). Off: they fade out between COUNTER_FADE.fullBelowPpm and noneAbovePpm.
   */
  midCounters = typeof location !== 'undefined' && /[?&]counters=mid(&|$)/.test(location.search);
  /** Opacity of this frame's individual counters (counterAlpha). */
  private alpha = 1;
  private dpr = 1;
  private readonly slots = new Map<string, Map<string, AtlasSlot>>();
  private occ = new Uint8Array(1);
  private occW = 1;
  private occH = 1;
  private cellW = 1;
  private cellH = 1;

  /** One counter per screen cell: cheap declutter for thousands of counters. */
  private place(x: number, y: number): boolean {
    const i = Math.floor(x / this.cellW);
    const j = Math.floor(y / this.cellH);
    if (i < 0 || j < 0 || i >= this.occW || j >= this.occH) return true;
    const k = j * this.occW + i;
    if (this.occ[k]) return false;
    this.occ[k] = 1;
    return true;
  }
  private readonly cells = new Map<number, Cell>();

  /** Pre-composed counter + badge sprites (Phase 1a), by colour, type and count. */
  private readonly composites = new Map<string, Map<string, Map<number, { rect: AtlasRect; ox: number; oy: number }>>>();
  private compAtlas = new SpriteAtlas();
  /** Pre-drawn HQ pennants (Phase 1a), by colour / scale / dpr; tied to the atlas they live in. */
  private readonly pennants = new Map<string, { rect: AtlasRect; ox: number; oy: number; page: SpriteAtlas }>();
  private compSize = '';
  /** Phase 1a: HP bars of the aggregated counters, x / y / w / ratio, drawn in one go. */
  private readonly bars: number[] = [];
  /** 5.0 overlay lines: rects of the counters blitted by the last draw() (map ink fades under them). */
  private readonly drawn = new ScreenBoxes();
  /** Commander and selected / hovered counters of the last aggregation (unit, x, y). */
  private readonly commanders: [Unit, number, number][] = [];
  private readonly priority: [Unit, number, number][] = [];
  /** Medium band: the counters that won a declutter cell in the last aggregation. */
  private readonly individual: [Unit, number, number][] = [];
  /** 5.0: far-band aggregation cache (counterCache.ts); `cacheStats` for attribution runs. */
  private readonly cache = new CounterCache();
  get cacheStats(): CacheStats {
    return this.cache.stats;
  }
  /** Reused aggregation cells (no per-frame allocation). */
  private readonly pool: Cell[] = [];
  private poolUsed = 0;

  /** `diet` (Phase 1a, default on): pre-composed counter badges and pooled cells; off = the 4.x drawing. */
  constructor(private readonly world: World, private readonly views: UnitViews, private readonly diet = true) {}

  private cell(owner: number, sx: number, sy: number, type: string, rank: number, hp: number, maxHp: number, v: MemberView): Cell {
    if (!this.diet) return { owner, n: 1, sx, sy, type, rank, hp, maxHp, selected: false, members: [v] };
    let c = this.pool[this.poolUsed];
    if (!c) this.pool.push((c = { owner, n: 1, sx, sy, type, rank, hp, maxHp, selected: false, members: [] }));
    this.poolUsed++;
    c.owner = owner; c.n = 1; c.sx = sx; c.sy = sy; c.type = type; c.rank = rank; c.hp = hp; c.maxHp = maxHp; c.selected = false;
    c.members.length = 0;
    c.members.push(v);
    return c;
  }

  /** Rects (x, y, w, h CSS px, top-left) of the counters drawn by the last draw(); returns the count. */
  screenBoxes(out: Float32Array): number {
    return this.drawn.copyTo(out);
  }

  draw(o: ScreenOverlay, ppm: number, playerId: number, fog: boolean): void {
    this.drawn.reset();
    const g = o.ctx;
    const w = this.world;
    const sel = this.views.selected;
    const hov = this.views.hovered;
    const midOn = this.midCounters || this.views.countersMid;
    const band = counterBand(ppm, midOn);
    const scale = this.views.markerScale;
    this.alpha = band === 'medium' ? counterAlpha(ppm, midOn) : 1;
    const cw = (band === 'far' ? 26 : 22 * counterSize(ppm, midOn)) * scale;
    const ch = cw * (2 / 3);
    this.dpr = o.dpr;
    this.cellW = cw * 1.2;
    this.cellH = ch * 1.35;
    this.occW = Math.ceil(o.w / this.cellW) + 1;
    this.occH = Math.ceil(o.h / this.cellH) + 1;
    if (this.occ.length < this.occW * this.occH) this.occ = new Uint8Array(this.occW * this.occH);
    else this.occ.fill(0, 0, this.occW * this.occH);
    // 5.0: the far band's aggregation is cached between snapshots while the camera stands still
    // (counterCache.ts); recompute frames run the original loop unchanged.
    const t0 = performance.now();
    const far = band === 'far';
    const cached = band !== 'close';
    const fresh = !cached || this.cache.shouldRecompute(this.cacheKey(o, band, scale, playerId, fog), w.tick);
    if (fresh) this.aggregate(o, band, ch, scale);
    else this.refreshCached(o);
    if (cached) this.cache.note(fresh, performance.now() - t0);
    // Medium: individual counters in unit id order, as placed by the last aggregation.
    if (this.alpha > 0) for (const [u, x, y] of this.individual) this.counter(g, u, x, y, cw, ch, false, this.alpha);
    if (far) {
      for (const c of this.cells.values()) {
        if (c.n === 0) continue;
        const x = c.sx / c.n;
        const y = c.sy / c.n;
        if (!this.place(x, y - ch / 2)) continue;
        const f = w.factions[c.owner];
        if (this.diet && c.n > 1) this.iconWithBadge(g, c.type, f.color, f.roman, x - cw / 2, y - ch, cw, ch, c.n);
        else {
          this.icon(g, c.type, f.color, f.roman, x - cw / 2, y - ch, cw, ch, false);
          if (c.n > 1) this.badge(g, String(c.n), x + cw / 2, y - ch);
        }
        if (c.hp < c.maxHp * 0.98) {
          if (this.diet) this.bars.push(x - cw / 2, y + 1, cw, c.hp / c.maxHp);
          else this.bar(g, x - cw / 2, y + 1, cw, c.hp / c.maxHp);
        }
      }
      if (this.diet) this.flushBars(g);
    }
    for (const [u, x, y] of this.commanders) {
      const hi = sel.has(u.id) || hov === u.id;
      const cw2 = (hi ? 30 : 24) * scale;
      this.counter(g, u, x, y, cw2, cw2 * (2 / 3), hi);
      if (this.diet) this.pennantSprite(g, x, y - cw2 * (2 / 3), w.factions[u.owner].color, scale);
      else this.pennant(g, x, y - cw2 * (2 / 3), w.factions[u.owner].color, scale);
    }
    // Selected / hovered last, always on top.
    const big = 30 * scale;
    for (const [u, x, y] of this.priority) this.counter(g, u, x, y, big, big * (2 / 3), true);
    this.drawGhosts(o, cw, ch, playerId, fog);
  }

  /** The per-unit pass (projection, culling, far-band aggregation; medium counters drawn inline). */
  private aggregate(o: ScreenOverlay, band: 'far' | 'medium' | 'close', ch: number, scale: number): void {
    const w = this.world;
    const sel = this.views.selected;
    const hov = this.views.hovered;
    this.cells.clear();
    this.poolUsed = 0;
    this.priority.length = 0;
    this.commanders.length = 0;
    this.individual.length = 0;
    const cmdId = w.data.rules.command.commander_unit;
    for (const u of w.aliveUnits) {
      if (u.hp <= 0) continue;
      const v = this.views.views.get(u.id);
      if (!v || !v.visible || !v.onScreen) continue;
      const isSel = sel.has(u.id) || hov === u.id;
      // Close band: only commanders and the selected / hovered get a counter (skip the projection).
      if (band === 'close' && !isSel && u.def.id !== cmdId) continue;
      if (!o.project(v.x, v.y + v.spec.top, v.z, P) || !o.onScreen(P)) continue;
      // Front commanders always show their HQ counter and pennant, at every zoom.
      if (u.def.id === cmdId) {
        this.commanders.push([u, P.x, P.y]);
        continue;
      }
      if (isSel) {
        this.priority.push([u, P.x, P.y]);
        continue;
      }
      if (band === 'close') continue;
      if (band === 'far') {
        this.aggregateFar(u, v, scale);
        continue;
      }
      // Medium: individual counters, first come first placed (stable by id order).
      if (!this.place(P.x, P.y - ch / 2)) continue;
      this.individual.push([u, P.x, P.y]);
    }
  }

  /** Add unit `u` (projected at P) to its screen cell. */
  private aggregateFar(u: Unit, v: MemberView, scale: number): void {
    const cell = 34 * scale;
    const key = (Math.floor(P.y / cell) * 4096 + Math.floor(P.x / cell)) * 16 + u.owner;
    const rank = TYPE_RANK[u.fixed ? 'mg' : u.def.id] ?? 2;
    const c = this.cells.get(key);
    const maxHp = u.fixed ? 1400 : u.def.maxHp;
    if (!c) this.cells.set(key, this.cell(u.owner, P.x, P.y, u.fixed ? 'bunker' : u.def.id, rank, u.hp, maxHp, v));
    else {
      c.n++;
      c.sx += P.x;
      c.sy += P.y;
      c.hp += u.hp;
      c.maxHp += maxHp;
      c.members.push(v);
      if (rank > c.rank) {
        c.rank = rank;
        c.type = u.def.id;
      }
    }
  }

  /** Cached frame: re-take each cell's centroid and the positions of the units with a counter. */
  private refreshCached(o: ScreenOverlay): void {
    for (const c of this.cells.values()) {
      if (!memberCentroid(c.members, C3) || !o.project(C3.x, C3.y, C3.z, P)) continue;
      c.sx = P.x * c.n;
      c.sy = P.y * c.n;
    }
    for (const list of [this.commanders, this.priority, this.individual]) {
      for (const e of list) {
        const v = this.views.views.get(e[0].id);
        if (!v || !o.project(v.x, v.y + v.spec.top, v.z, P)) continue;
        e[1] = P.x;
        e[2] = P.y;
      }
    }
  }

  /** Everything the far-band aggregation depends on except the world tick (camera via 3 probes). */
  private cacheKey(o: ScreenOverlay, band: string, scale: number, playerId: number, fog: boolean): string {
    let cam = '';
    for (const [x, z] of PROBES) cam += o.project(x * this.world.terrain.width, 0, z * this.world.terrain.depth, P) ? `${P.x.toFixed(2)},${P.y.toFixed(2)};` : 'x;';
    let s = 0;
    for (const id of this.views.selected) s = (s * 31 + id) | 0;
    return `${band}|${scale}|${o.dpr}|${o.w}x${o.h}|${cam}|${this.views.selected.size}:${s}:${this.views.hovered}|${playerId}|${fog}`;
  }

  private counter(g: CanvasRenderingContext2D, u: Unit, x: number, y: number, cw: number, ch: number, highlight: boolean, alpha = 1): void {
    const f = this.world.factions[u.owner];
    g.globalAlpha = (u.routing ? 0.55 : 1) * alpha;
    this.icon(g, u.fixed ? 'bunker' : u.def.id, f.color, f.roman, x - cw / 2, y - ch, cw, ch, false);
    if (highlight) {
      g.strokeStyle = '#f4ecd9';
      g.lineWidth = 1.5;
      g.strokeRect(x - cw / 2 + 1.5, y - ch + 2.5, cw - 3, ch - 4);
    }
    g.globalAlpha = 1;
    // 6.0 stage D (Unit.supplyMark): a dot on the corner for the supply state of the ground (amber STRETCHED, red CUT),
    // and an EMPTY MAGAZINE on the other corner when the unit is low and nothing has reached it
    const mark = u.supplyMark ?? 0;
    if (mark !== 0 && !u.fixed) {
      g.globalAlpha = alpha;
      g.strokeStyle = '#1c1a17';
      g.lineWidth = 1;
      if ((mark & 3) !== 0) {
        g.fillStyle = (mark & 3) === 2 ? '#c8463c' : '#e0a040';
        g.beginPath();
        g.arc(x + cw / 2 - 2, y - ch + 3, 3, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      }
      if ((mark & 4) !== 0) {
        const mx = x - cw / 2 - 1;
        const my = y - ch - 1;
        g.fillStyle = '#1c1a17';
        g.fillRect(mx, my, 6, 9);
        g.strokeStyle = (mark & 3) === 2 ? '#c8463c' : '#e0a040';
        g.lineWidth = 1.3;
        g.strokeRect(mx + 0.5, my + 0.5, 5, 8);
        g.beginPath();
        g.moveTo(mx - 1, my + 10);
        g.lineTo(mx + 7, my - 1);
        g.stroke();
      }
      g.globalAlpha = 1;
    }
    const maxHp = u.fixed ? 1400 : u.def.maxHp;
    if (highlight || u.hp < maxHp) {
      g.globalAlpha = alpha;
      this.bar(g, x - cw / 2 + 2, y + 1, cw - 4, u.hp / maxHp);
      g.globalAlpha = 1;
    }
  }

  /** Blit a pre-scaled icon at device-pixel resolution (snapped to whole pixels). */
  private icon(g: CanvasRenderingContext2D, type: string, color: string, roman: string, x: number, y: number, w: number, h: number, ghost: boolean): void {
    const dpr = this.dpr;
    const s = this.slotOf(type, color, roman, Math.round(w * dpr), Math.round(h * dpr), ghost);
    this.drawn.push(x, y, w, h);
    g.drawImage(s.canvas, s.sx, s.sy, s.w, s.h, Math.round(x * dpr) / dpr, Math.round(y * dpr) / dpr, s.w / dpr, s.h / dpr);
  }

  private slotOf(type: string, color: string, roman: string, pw: number, ph: number, ghost: boolean): AtlasSlot {
    // Small per-size cache avoids building string keys for every counter.
    let byType = this.slots.get(color);
    if (!byType) this.slots.set(color, (byType = new Map()));
    const sk = ghost ? `${type}~` : type;
    let s = byType.get(sk);
    if (!s || s.w !== pw || s.h !== ph) {
      s = unitIconSlot(type, color, roman, pw, ph, ghost);
      byType.set(sk, s);
    }
    return s;
  }

  /**
   * Phase 1a: an aggregated counter and its count badge as one pre-composed atlas sprite (one
   * drawImage instead of an icon blit plus a box and a text draw per counter per frame). Same
   * layout as icon() + badge(): the badge's right edge 3 px past the icon, 5 px above its top.
   */
  private iconWithBadge(g: CanvasRenderingContext2D, type: string, color: string, roman: string, x: number, y: number, cw: number, ch: number, n: number): void {
    const dpr = this.dpr;
    const pw = Math.round(cw * dpr);
    const ph = Math.round(ch * dpr);
    const size = `${pw}x${ph}@${dpr}`;
    if (size !== this.compSize || this.compAtlas.pageCount > MAX_COMPOSITE_PAGES) {
      this.compSize = size;
      this.composites.clear();
      this.compAtlas = new SpriteAtlas();
    }
    let byN = this.composites.get(color)?.get(type);
    if (!byN) {
      let byType = this.composites.get(color);
      if (!byType) this.composites.set(color, (byType = new Map()));
      byType.set(type, (byN = new Map()));
    }
    let e = byN.get(n);
    if (!e) {
      const slot = this.slotOf(type, color, roman, pw, ph, false);
      const text = String(n);
      const m = this.measureCtx();
      const tw = m.measureText(text).width + 6;
      const bx = cw - tw + 3;
      const x0 = Math.min(0, bx);
      const y0 = -5;
      const x1 = Math.max(cw, bx + tw);
      const y1 = Math.max(ch, 7);
      const rect = this.compAtlas.add((x1 - x0) * dpr + 1, (y1 - y0) * dpr + 1, (c) => {
        c.drawImage(slot.canvas, slot.sx, slot.sy, slot.w, slot.h, Math.round(-x0 * dpr), Math.round(-y0 * dpr), slot.w, slot.h);
        c.scale(dpr, dpr);
        c.fillStyle = '#272c27';
        c.fillRect(bx - x0, -5 - y0, tw, 12);
        c.font = BADGE_FONT;
        c.fillStyle = '#f4ecd9';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText(text, bx - x0 + tw / 2, 1 - y0);
      });
      byN.set(n, (e = { rect, ox: x0, oy: y0 }));
    }
    const r = e.rect;
    this.drawn.push(x, y, cw, ch);
    g.drawImage(r.canvas, r.sx, r.sy, r.w, r.h, Math.round((x + e.ox) * dpr) / dpr, Math.round((y + e.oy) * dpr) / dpr, r.w / dpr, r.h / dpr);
  }

  private measure: CanvasRenderingContext2D | null = null;
  private measureCtx(): CanvasRenderingContext2D {
    if (!this.measure) {
      this.measure = document.createElement('canvas').getContext('2d')!;
      this.measure.font = BADGE_FONT;
    }
    return this.measure;
  }

  /** HQ pennant on a staff above a commander's counter (swallow-tailed, faction colour). */
  private pennant(g: CanvasRenderingContext2D, x: number, top: number, color: string, scale: number): void {
    const k = scale;
    const px = x - 8 * k;
    const y0 = top - 15 * k;
    g.strokeStyle = '#1f231e';
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(px, top + 1);
    g.lineTo(px, y0);
    g.stroke();
    g.beginPath();
    g.moveTo(px, y0);
    g.lineTo(px + 17 * k, y0);
    g.lineTo(px + 12 * k, y0 + 4 * k);
    g.lineTo(px + 17 * k, y0 + 8 * k);
    g.lineTo(px, y0 + 8 * k);
    g.closePath();
    g.fillStyle = color;
    g.fill();
    g.lineWidth = 1.2;
    g.stroke();
    // A brass star on the pennant.
    g.fillStyle = '#e3c27a';
    g.beginPath();
    g.arc(px + 5 * k, y0 + 4 * k, 1.8 * k, 0, Math.PI * 2);
    g.fill();
  }

  /**
   * Phase 1a: the aggregated counters' HP bars as four filled paths (backs, then one path per
   * fill colour) instead of two fillRects and two colour changes per bar. Same rectangles and
   * colours as bar(); the bars now sit above a neighbouring counter where two overlap.
   */
  private flushBars(g: CanvasRenderingContext2D): void {
    const b = this.bars;
    if (b.length === 0) return;
    g.beginPath();
    for (let i = 0; i < b.length; i += 4) g.rect(b[i] - 1, b[i + 1] - 1, b[i + 2] + 2, 4);
    g.fillStyle = BAR_BACK;
    g.fill();
    for (const [lo, hi, color] of BAR_FILLS) {
      g.beginPath();
      let any = false;
      for (let i = 0; i < b.length; i += 4) {
        const r = Math.max(0, Math.min(1, b[i + 3]));
        if (r <= lo || r > hi) continue;
        g.rect(b[i], b[i + 1], b[i + 2] * r, 2);
        any = true;
      }
      if (!any) continue;
      g.fillStyle = color;
      g.fill();
    }
    b.length = 0;
  }

  /**
   * Phase 1a: the HQ pennant drawn once per colour / scale / dpr into the composite atlas and
   * blitted (about a dozen path calls per commander per frame before).
   */
  private pennantSprite(g: CanvasRenderingContext2D, x: number, top: number, color: string, scale: number): void {
    const dpr = this.dpr;
    const key = `${color}|${scale}|${dpr}`;
    let e = this.pennants.get(key);
    if (!e || e.page !== this.compAtlas) {
      // Bounds of pennant() around (x, top), with the strokes' half widths.
      const x0 = -8 * scale - 1;
      const y0 = -15 * scale - 1;
      const x1 = 9 * scale + 1;
      const y1 = 2;
      const rect = this.compAtlas.add((x1 - x0) * dpr + 1, (y1 - y0) * dpr + 1, (c) => {
        c.scale(dpr, dpr);
        this.pennant(c, -x0, -y0, color, scale);
      });
      this.pennants.set(key, (e = { rect, ox: x0, oy: y0, page: this.compAtlas }));
    }
    const r = e.rect;
    g.drawImage(r.canvas, r.sx, r.sy, r.w, r.h, Math.round((x + e.ox) * dpr) / dpr, Math.round((top + e.oy) * dpr) / dpr, r.w / dpr, r.h / dpr);
  }

  private bar(g: CanvasRenderingContext2D, x: number, y: number, w: number, ratio: number): void {
    const r = Math.max(0, Math.min(1, ratio));
    g.fillStyle = '#1f231e';
    g.fillRect(x - 1, y - 1, w + 2, 4);
    g.fillStyle = r > 0.6 ? '#7fa05a' : r > 0.3 ? '#c8a040' : '#a63f36';
    g.fillRect(x, y, w * r, 2);
  }

  private badge(g: CanvasRenderingContext2D, text: string, x: number, y: number): void {
    g.font = '600 10px "Oswald", "Microsoft YaHei", sans-serif';
    const tw = g.measureText(text).width + 6;
    g.fillStyle = '#272c27';
    g.fillRect(x - tw + 3, y - 5, tw, 12);
    g.fillStyle = '#f4ecd9';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, x - tw / 2 + 3, y + 1);
  }

  private drawGhosts(o: ScreenOverlay, cw: number, ch: number, playerId: number, fog: boolean): void {
    const w = this.world;
    const seen = w.lastSeen[playerId];
    if (!fog || !seen) return;
    for (const [id, s] of seen) {
      if (w.visibleTo[playerId].has(id)) continue;
      const u = w.units.get(id);
      if (!u) continue;
      if (!o.project(s.pos.x, w.terrain.heightAt(s.pos.x, s.pos.z) + 7, s.pos.z, P) || !o.onScreen(P)) continue;
      if (!this.place(P.x, P.y - ch / 2)) continue;
      const f = w.factions[u.owner];
      o.ctx.globalAlpha = 0.8;
      this.icon(o.ctx, u.def.id, f.color, f.roman, P.x - cw / 2, P.y - ch, cw, ch, true);
      o.ctx.globalAlpha = 1;
    }
  }
}
