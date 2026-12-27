import type { FeatureKind, MapDef, MapFeature } from '../sim/mapdef';
import type { Terrain } from '../sim/terrain';
import { Declutter, type ScreenOverlay } from './screenOverlay';
import { SpriteAtlas, type AtlasRect } from './spriteAtlas';

interface Style {
  readonly font: (px: number) => string;
  readonly size: number;
  readonly color: string;
  readonly halo: string;
  readonly caps: boolean;
  readonly spacing: number;
  /** Minimum pixels-per-metre at which the label appears. */
  readonly minPpm: number;
  readonly priority: number;
  readonly symbol?: 'peak' | 'pass' | 'city' | 'town';
}

const SERIF = '"Georgia", "Times New Roman", "Songti SC", "SimSun", serif';
const SANS = '"Oswald", "Noto Sans SC", "Microsoft YaHei", sans-serif';
const HALO = 'rgba(244,236,217,0.88)';

/** Cartographic conventions: caps for cities, italic blue for water, brown for relief. */
const STYLES: Record<FeatureKind, Style> = {
  city: { font: (px) => `700 ${px}px ${SANS}`, size: 17, color: '#23261f', halo: HALO, caps: true, spacing: 0.18, minPpm: 0, priority: 10, symbol: 'city' },
  mountain: { font: (px) => `italic 700 ${px}px ${SERIF}`, size: 15, color: '#5a3d22', halo: HALO, caps: false, spacing: 0.08, minPpm: 0, priority: 9, symbol: 'peak' },
  river: { font: (px) => `italic 600 ${px}px ${SERIF}`, size: 15, color: '#1f5878', halo: 'rgba(235,242,240,0.85)', caps: false, spacing: 0.22, minPpm: 0, priority: 8 },
  lake: { font: (px) => `italic 600 ${px}px ${SERIF}`, size: 14, color: '#1f5878', halo: 'rgba(235,242,240,0.85)', caps: false, spacing: 0.15, minPpm: 0, priority: 7 },
  town: { font: (px) => `600 ${px}px ${SANS}`, size: 13, color: '#2b2e27', halo: HALO, caps: false, spacing: 0.06, minPpm: 0.3, priority: 6, symbol: 'town' },
  hill: { font: (px) => `italic 600 ${px}px ${SERIF}`, size: 12, color: '#6b4a2b', halo: HALO, caps: false, spacing: 0.05, minPpm: 0.5, priority: 5, symbol: 'peak' },
  pass: { font: (px) => `italic 600 ${px}px ${SERIF}`, size: 12, color: '#6b4a2b', halo: HALO, caps: false, spacing: 0.05, minPpm: 0.5, priority: 5, symbol: 'pass' },
  forest: { font: (px) => `italic ${px}px ${SERIF}`, size: 12, color: '#36502a', halo: 'rgba(236,236,214,0.8)', caps: false, spacing: 0.12, minPpm: 0.7, priority: 3 },
  wonder: { font: (px) => `italic 700 ${px}px ${SERIF}`, size: 14, color: '#5b3a5e', halo: HALO, caps: false, spacing: 0.12, minPpm: 0, priority: 9 },
  bridge: { font: (px) => `${px}px ${SANS}`, size: 11, color: '#3a3a33', halo: HALO, caps: false, spacing: 0.04, minPpm: 2.2, priority: 2 },
  ford: { font: (px) => `italic ${px}px ${SERIF}`, size: 11, color: '#1f5878', halo: HALO, caps: false, spacing: 0.04, minPpm: 1.6, priority: 2 },
};

const P = { x: 0, y: 0 };

interface LabelSprite {
  readonly canvas: HTMLCanvasElement;
  /** CSS-pixel size (the bitmap is dpr times larger). */
  readonly w: number;
  readonly h: number;
}

interface LabelLook {
  readonly px: number;
  readonly lang: 'zh' | 'en';
  readonly dpr: number;
  readonly tw: number;
  readonly sprite: LabelSprite;
  /** Elevation sprite of peaks (made on first use). */
  elev: LabelSprite | null;
  /** Phase 1a: symbol + name (+ elevation) pre-composed, offset from the anchor (CSS px). */
  comp: { readonly rect: AtlasRect; readonly ox: number; readonly oy: number } | null;
}

/** Label composite atlas pages before the cache is dropped and rebuilt. */
const MAX_LABEL_PAGES = 4;

/** Map name labels drawn on the overlay, scaled with zoom and decluttered by priority. */
export class MapLabels {
  private readonly features: MapFeature[];
  private readonly declutter = new Declutter();
  /** Measured text widths by font/spacing/text (perf: no measureText per label per frame). */
  private readonly widths = new Map<string, number>();
  /** Pre-rendered label text (halo + fill) at device resolution, keyed by font/text/colour/dpr. */
  private readonly sprites = new Map<string, LabelSprite>();
  /** Per feature: width and sprites for the current size / language / dpr (Phase 1a). */
  private readonly looks = new Map<MapFeature, LabelLook>();
  private atlas = new SpriteAtlas();

  /** `memo` (Phase 1a diet, default on): keep each label's width and sprites between frames. */
  constructor(map: MapDef, private readonly terrain: Terrain, private readonly memo = true) {
    const list = [...(map.features ?? [])];
    // Hand-made maps without features: at least name the capitals.
    for (const c of map.cities) {
      if (!list.some((f) => f.kind === 'city' && Math.hypot(f.pos.x - c.hq.x, f.pos.z - c.hq.z) < 200)) {
        list.push({ kind: 'city', name: c.name, pos: c.hq, radius: 120 });
      }
    }
    this.features = list.sort((a, b) => STYLES[b.kind].priority - STYLES[a.kind].priority || b.radius - a.radius);
  }

  get all(): readonly MapFeature[] {
    return this.features;
  }

  /**
   * `stockOf` (2.2): supply-stock fill 0..1 of the settlement a label names (null = no bar), drawn
   * as a thin ink-outlined gauge under the name. `allyOf`: held by an ally of the player's, a green tag with `allyWord` above it.
   */
  draw(o: ScreenOverlay, ppm: number, zoom: number, lang: 'zh' | 'en', avoid: Declutter | null, stockOf: ((f: MapFeature) => number | null) | null = null, allyOf: ((f: MapFeature) => boolean) | null = null, allyWord = ''): void {
    const g = o.ctx;
    this.declutter.clear();
    const k = Math.max(0.8, Math.min(1.45, 0.95 + 0.3 * Math.log2(Math.max(0.2, zoom))));
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    for (const f of this.features) {
      const st = STYLES[f.kind];
      if (ppm < st.minPpm) continue;
      const y = this.terrain.heightAt(f.pos.x, f.pos.z);
      if (!o.project(f.pos.x, y, f.pos.z, P) || !o.onScreen(P, 60)) continue;
      const px = Math.round(st.size * k * (f.kind === 'city' && f.radius >= 140 ? 1.15 : 1));
      if (!this.memo) this.looks.delete(f);
      const look = this.lookOf(f, st, px, lang, g, o.dpr);
      if (!this.memo) {
        // `?diet=off`: the 4.x per-label canvas state changes, for A/B measurements.
        g.font = st.font(px);
        (g as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = `${(st.spacing * px).toFixed(1)}px`;
      }
      const tw = look.tw;
      // Settlements: label above the centre; relief: under the peak symbol.
      const ly = st.symbol === 'peak' ? P.y + px * 0.9 : st.symbol === 'city' || st.symbol === 'town' ? P.y - px * 1.2 : P.y;
      const x0 = P.x - tw / 2 - 4;
      const x1 = P.x + tw / 2 + 4;
      if (!this.declutter.place(x0, ly - px * 0.7, x1, ly + px * 0.7)) continue;
      avoid?.place(x0, ly - px * 0.7, x1, ly + px * 0.7, true);
      if (this.memo) {
        const c = look.comp ?? this.compose(look, f, st, px, y, o.dpr);
        const r = c.rect;
        const dpr = o.dpr;
        g.drawImage(r.canvas, r.sx, r.sy, r.w, r.h, Math.round((P.x + c.ox) * dpr) / dpr, Math.round((P.y + c.oy) * dpr) / dpr, r.w / dpr, r.h / dpr);
      } else {
        this.symbol(g, st, P.x, P.y, px);
        const sprite = look.sprite;
        g.drawImage(sprite.canvas, P.x - sprite.w / 2, ly - sprite.h / 2, sprite.w, sprite.h);
        if (f.kind === 'mountain' || f.kind === 'hill') {
          const es = this.elevSprite(look, st, px, y, o.dpr);
          g.drawImage(es.canvas, P.x - es.w / 2, ly + px * 0.95 - es.h / 2, es.w, es.h);
        }
      }
      const fill = stockOf && (st.symbol === 'city' || st.symbol === 'town') ? stockOf(f) : null;
      if (fill !== null) this.stockGauge(g, P.x, ly + px * 0.75, Math.max(26, Math.min(52, tw * 0.85)), fill);
      if (allyOf && (st.symbol === 'city' || st.symbol === 'town') && allyOf(f)) this.allyTag(g, P.x, ly - px * 0.75, allyWord);
    }
    if (!this.memo) (g as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = '0px';
  }

  /**
   * Phase 1a: a label's text width and sprites only change with its pixel size, the language and
   * the device pixel ratio, so they are kept per feature and the canvas font / letter spacing are
   * set only when a width has to be measured (setting them for every label every frame was most
   * of the labels' cost at the overview).
   */
  private lookOf(f: MapFeature, st: Style, px: number, lang: 'zh' | 'en', g: CanvasRenderingContext2D, dpr: number): LabelLook {
    const hit = this.looks.get(f);
    if (hit && hit.px === px && hit.lang === lang && hit.dpr === dpr) return hit;
    const raw = f.name[lang] ?? f.name.en;
    const text = st.caps && lang === 'en' ? raw.toUpperCase() : raw;
    const font = st.font(px);
    const spacing = `${(st.spacing * px).toFixed(1)}px`;
    // measureText is the most expensive call per label: widths only depend on font, spacing, text.
    const wk = `${font}|${spacing}|${text}`;
    let tw = this.widths.get(wk);
    if (tw === undefined) {
      g.font = font;
      (g as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = spacing;
      tw = g.measureText(text).width;
      (g as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = '0px';
      if (this.widths.size > 4000) this.widths.clear();
      this.widths.set(wk, tw);
    }
    const sprite = this.sprite(font, spacing, text, st.color, st.halo, Math.max(3, px * 0.28), dpr);
    const look: LabelLook = { px, lang, dpr, tw, sprite, elev: null, comp: null };
    this.looks.set(f, look);
    return look;
  }

  private elevSprite(look: LabelLook, st: Style, px: number, y: number, dpr: number): LabelSprite {
    return (look.elev ??= this.sprite(`${Math.round(px * 0.68)}px ${SANS}`, '0px', `${Math.round(y)} m`, st.color, st.halo, Math.max(3, px * 0.28), dpr));
  }

  /**
   * Phase 1a: the label's symbol, name and (peaks) elevation drawn once into the atlas, laid out
   * exactly as the per-frame path draws them around the anchor, so a label is one drawImage.
   */
  private compose(look: LabelLook, f: MapFeature, st: Style, px: number, y: number, dpr: number): NonNullable<LabelLook['comp']> {
    if (this.atlas.pageCount > MAX_LABEL_PAGES) {
      this.atlas = new SpriteAtlas();
      for (const l of this.looks.values()) l.comp = null;
    }
    const dy = st.symbol === 'peak' ? px * 0.9 : st.symbol === 'city' || st.symbol === 'town' ? -px * 1.2 : 0;
    const sym = st.symbol ? px * 0.42 * 2.2 + 2 : 0;
    const t = look.sprite;
    const e = f.kind === 'mountain' || f.kind === 'hill' ? this.elevSprite(look, st, px, y, dpr) : null;
    const ey = dy + px * 0.95;
    const x0 = Math.min(-sym, -t.w / 2, e ? -e.w / 2 : 0);
    const x1 = Math.max(sym, t.w / 2, e ? e.w / 2 : 0);
    const y0 = Math.min(-sym, dy - t.h / 2, e ? ey - e.h / 2 : 0);
    const y1 = Math.max(sym, dy + t.h / 2, e ? ey + e.h / 2 : 0);
    // Whole device pixels for the sprites inside the composite (they stay crisp).
    const snap = (v: number): number => Math.round(v * dpr) / dpr;
    const rect = this.atlas.add((x1 - x0) * dpr + 1, (y1 - y0) * dpr + 1, (c) => {
      c.scale(dpr, dpr);
      c.lineJoin = 'round';
      this.symbol(c, st, -x0, -y0, px);
      c.drawImage(t.canvas, snap(-x0 - t.w / 2), snap(dy - y0 - t.h / 2), t.w, t.h);
      if (e) c.drawImage(e.canvas, snap(-x0 - e.w / 2), snap(ey - y0 - e.h / 2), e.w, e.h);
    });
    look.comp = { rect, ox: x0, oy: y0 };
    return look.comp;
  }

  private sprite(font: string, spacing: string, text: string, color: string, halo: string, lineWidth: number, dpr: number): LabelSprite {
    const key = `${font}|${spacing}|${text}|${color}|${halo}|${dpr}`;
    const hit = this.sprites.get(key);
    if (hit) return hit;
    if (this.sprites.size > 1500) this.sprites.clear();
    const px = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 14);
    const measure = document.createElement('canvas').getContext('2d')!;
    measure.font = font;
    (measure as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = spacing;
    const tw = measure.measureText(text).width;
    const w = Math.ceil(tw + lineWidth * 2 + 6);
    const h = Math.ceil(px * 1.5 + lineWidth * 2);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(w * dpr));
    canvas.height = Math.max(1, Math.ceil(h * dpr));
    const c = canvas.getContext('2d')!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.font = font;
    (c as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = spacing;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.lineJoin = 'round';
    c.strokeStyle = halo;
    c.lineWidth = lineWidth;
    c.strokeText(text, w / 2, h / 2);
    c.fillStyle = color;
    c.fillText(text, w / 2, h / 2);
    const sprite = { canvas, w, h };
    this.sprites.set(key, sprite);
    return sprite;
  }

  private allyTag(g: CanvasRenderingContext2D, cx: number, bottom: number, word: string): void {
    g.font = `700 12px ${SANS}`;
    const w = g.measureText(word).width + 10;
    g.fillStyle = '#3f7a35';
    g.fillRect(cx - w / 2, bottom - 16, w, 16);
    g.strokeStyle = 'rgba(244, 236, 217, 0.9)';
    g.lineWidth = 1;
    g.strokeRect(cx - w / 2, bottom - 16, w, 16);
    g.fillStyle = '#fff';
    g.fillText(word, cx, bottom - 7.5);
  }

  /** Supply gauge: dark well, khaki fill (amber when low), ink outline — a war-room tally strip. */
  private stockGauge(g: CanvasRenderingContext2D, cx: number, y: number, w: number, fill: number): void {
    const h = 4;
    const x = Math.round(cx - w / 2) + 0.5;
    const yy = Math.round(y) + 0.5;
    const k = Math.max(0, Math.min(1, fill));
    g.fillStyle = 'rgba(35, 38, 31, 0.7)';
    g.fillRect(x, yy, w, h);
    g.fillStyle = k < 0.25 ? '#c98a4a' : '#d8c68c';
    g.fillRect(x, yy, w * k, h);
    g.strokeStyle = 'rgba(244, 236, 217, 0.85)';
    g.lineWidth = 1;
    g.strokeRect(x - 0.5, yy - 0.5, w + 1, h + 1);
  }

  private symbol(g: CanvasRenderingContext2D, st: Style, x: number, y: number, px: number): void {
    const s = px * 0.42;
    g.fillStyle = st.color;
    g.strokeStyle = st.halo;
    g.lineWidth = 2;
    switch (st.symbol) {
      case 'peak':
        g.beginPath();
        g.moveTo(x, y - s);
        g.lineTo(x + s * 0.9, y + s * 0.6);
        g.lineTo(x - s * 0.9, y + s * 0.6);
        g.closePath();
        g.stroke();
        g.fill();
        break;
      case 'pass':
        g.lineWidth = 2.2;
        g.strokeStyle = st.color;
        g.beginPath();
        g.arc(x - s * 1.1, y, s, -0.9, 0.9);
        g.stroke();
        g.beginPath();
        g.arc(x + s * 1.1, y, s, Math.PI - 0.9, Math.PI + 0.9);
        g.stroke();
        break;
      case 'city':
        g.fillStyle = '#23261f';
        g.fillRect(x - s * 0.6, y - s * 0.6, s * 1.2, s * 1.2);
        g.strokeRect(x - s * 0.6, y - s * 0.6, s * 1.2, s * 1.2);
        g.fillStyle = '#f4ecd9';
        g.fillRect(x - s * 0.22, y - s * 0.22, s * 0.44, s * 0.44);
        break;
      case 'town':
        g.beginPath();
        g.arc(x, y, s * 0.45, 0, Math.PI * 2);
        g.stroke();
        g.fill();
        break;
      default:
        break;
    }
  }
}
