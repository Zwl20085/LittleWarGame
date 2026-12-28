import { dived } from '../sim/naval/ships';
import { drawShipGlyph } from '../render/ships/shipGlyph';
import { drawPlanes } from './airPanel';
import { ZONE_COLOR } from '../render/orderLines';
import { CONTESTED, NEUTRAL, type FrontlineField } from '../sim/frontline';
import { Ground } from '../sim/terrain';
import { observationRadius } from '../sim/capitalDefence';
import type { GameContext } from './context';
import { h, setText } from './dom';
import { t } from './i18n';
import { minimapOrders } from './minimapOrders';

/** Bottom-right: minimap and layer toggles. */
export class MinimapPanel {
  readonly el: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly base: HTMLCanvasElement;
  private readonly layerBtns: { key: string; el: HTMLButtonElement }[] = [];
  private readonly layerState: Record<string, boolean>;
  private readonly scale: number;

  constructor(private readonly ctx: GameContext) {
    const w = ctx.match.world;
    const size = 210;
    this.scale = size / Math.max(w.terrain.width, w.terrain.depth);
    this.canvas = h('canvas', { width: Math.round(w.terrain.width * this.scale), height: Math.round(w.terrain.depth * this.scale), class: 'minimap' });
    this.base = document.createElement('canvas');
    this.base.width = this.canvas.width;
    this.base.height = this.canvas.height;
    this.paintBase();
    this.canvas.addEventListener('mousedown', (e) => this.jump(e));
    this.canvas.addEventListener('mousemove', (e) => { if (e.buttons & 1) this.jump(e); });
    const layers = h('div', { class: 'layers' });
    // Layers are a plain flag bag on the renderer; 'terrain' appears once the renderer supports it.
    this.layerState = ctx.renderer.layers as unknown as Record<string, boolean>;
    const keys = ['front', 'supply', 'ranges', 'fronts', 'terrain'].filter((k) => k in this.layerState);
    for (const key of keys) {
      const el = h('button', { class: 'btn tag', 'aria-pressed': 'false', onclick: () => {
        this.layerState[key] = !this.layerState[key];
        ctx.renderer.forceFrontRepaint();
      } }, t(`layer.${key}`));
      this.layerBtns.push({ key, el });
      layers.append(el);
    }
    this.el = h('div', { class: 'minipanel panel paper-stack' }, h('div', { class: 'map-frame' }, this.canvas, h('span', { class: 'compass', 'aria-hidden': 'true' }, 'N')), layers);
  }

  relabel(): void {
    for (const l of this.layerBtns) setText(l.el, t(`layer.${l.key}`));
  }

  private paintBase(): void {
    const w = this.ctx.match.world;
    const g = this.base.getContext('2d')!;
    const img = g.createImageData(this.base.width, this.base.height);
    for (let j = 0; j < this.base.height; j++) {
      for (let i = 0; i < this.base.width; i++) {
        const x = i / this.scale;
        const z = j / this.scale;
        const hgt = w.terrain.heightAt(x, z);
        const gr = w.terrain.groundAt(x, z);
        let r = 190, gg = 180, b = 140;
        if (gr === Ground.Forest) { r = 120; gg = 135; b = 90; }
        else if (gr === Ground.Road) { r = 220; gg = 205; b = 165; }
        else if (gr === Ground.Town) { r = 175; gg = 165; b = 150; }
        else if (gr === Ground.Mud) { r = 140; gg = 120; b = 90; }
        // 6.0 rivers read on the map: deep water dark, a fordable stretch pale (sim riverProfile.ts).
        else if (gr === Ground.Water) { r = 78; gg = 112; b = 142; }
        else if (gr === Ground.Ford) { r = 172; gg = 200; b = 196; }
        const shade = gr === Ground.Water || gr === Ground.Ford ? 1 : 0.75 + Math.min(0.4, hgt / 160);
        const k = (j * this.base.width + i) * 4;
        img.data[k] = r * shade;
        img.data[k + 1] = gg * shade;
        img.data[k + 2] = b * shade;
        img.data[k + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
  }

  private jump(e: MouseEvent): void {
    const r = this.canvas.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * this.canvas.width / this.scale;
    const z = ((e.clientY - r.top) / r.height) * this.canvas.height / this.scale;
    this.ctx.renderer.rig.lookAt(x, z);
  }

  /** 2.1 fortified zone: double rail with ticks (concrete stencil); cancelled = faint dashed. */
  private drawZone(g: CanvasRenderingContext2D, a: { x: number; z: number }, b: { x: number; z: number }, cancelled: boolean): void {
    const k = this.scale;
    const len = Math.hypot(b.x - a.x, b.z - a.z) * k;
    if (len < 0.5) return;
    const tx = ((b.x - a.x) * k) / len;
    const tz = ((b.z - a.z) * k) / len;
    const off = 2.2;
    g.save();
    g.setLineDash(cancelled ? [2, 2] : []);
    g.globalAlpha = cancelled ? 0.45 : 1;
    g.strokeStyle = cancelled ? '#9a968a' : ZONE_COLOR;
    g.lineWidth = 1;
    g.beginPath();
    for (const o of [off, -off]) {
      g.moveTo(a.x * k - tz * o, a.z * k + tx * o);
      g.lineTo(b.x * k - tz * o, b.z * k + tx * o);
    }
    if (!cancelled) {
      for (let s = 0; s <= len; s += 4) {
        const x = a.x * k + tx * s;
        const z = a.z * k + tz * s;
        g.moveTo(x - tz * off, z + tx * off);
        g.lineTo(x + tz * off, z - tx * off);
      }
    }
    g.stroke();
    g.restore();
  }

  /** An order's way: a coloured line on a dark one, so that it reads on every ground; an arrow has a head at its end. */
  private drawPath(g: CanvasRenderingContext2D, pts: readonly { x: number; z: number }[], color: string, arrow: boolean): void {
    const k = this.scale;
    const p = pts.map((q) => ({ x: q.x * k, y: q.z * k }));
    const e = p[p.length - 1];
    // (the head's direction is that of the last few pixels of the way, not of a last short leg)
    let i = p.length - 2;
    while (i > 0 && Math.hypot(e.x - p[i].x, e.y - p[i].y) < 6) i--;
    const a = Math.atan2(e.y - p[i].y, e.x - p[i].x);
    for (const [style, width] of [['#1f231e', arrow ? 4 : 3], [color, arrow ? 2.2 : 1.4]] as const) {
      g.strokeStyle = style;
      g.lineWidth = width;
      g.beginPath();
      p.forEach((q, n) => (n === 0 ? g.moveTo(q.x, q.y) : g.lineTo(q.x, q.y)));
      if (arrow) for (const s of [2.5, -2.5]) { g.moveTo(e.x, e.y); g.lineTo(e.x + Math.cos(a + s) * 6, e.y + Math.sin(a + s) * 6); }
      g.stroke();
    }
  }

  /** Standing supreme-HQ orders (the player's; every faction's, thin, when spectating) + front names. */
  private drawOrders(g: CanvasRenderingContext2D): void {
    const w = this.ctx.match.world;
    const spect = this.ctx.spectator;
    g.save();
    g.lineCap = 'round';
    for (const f of w.factions) {
      if ((!spect && f.id !== this.ctx.playerId) || !f.alive) continue;
      for (const z of f.zones ?? []) this.drawZone(g, z.a, z.b, z.cancelled);
      const o = minimapOrders(f);
      for (const l of o.lines) this.drawPath(g, l, ZONE_COLOR, false);
      for (const r of o.arrows) this.drawPath(g, r.points, r.mine ? '#ffd76a' : f.color, true);
    }
    g.restore();
  }

  /** 3.0 railways: each line in its running faction's colour; a cut line is red and dashed; stations are small ticks. */
  private drawRail(g: CanvasRenderingContext2D): void {
    const st = this.ctx.match.world.transport;
    if (!st) return;
    const w = this.ctx.match.world;
    const k = this.scale;
    g.save();
    g.lineCap = 'butt';
    for (const l of st.lines) {
      g.beginPath();
      l.pts.forEach((p, i) => (i === 0 ? g.moveTo(p.x * k, p.z * k) : g.lineTo(p.x * k, p.z * k)));
      g.setLineDash([]);
      g.strokeStyle = 'rgba(31, 35, 30, 0.8)';
      g.lineWidth = 2.6;
      g.stroke();
      g.strokeStyle = l.cut ? '#d4493a' : l.owner >= 0 ? w.factions[l.owner].color : '#cfc8b4';
      g.lineWidth = 1.4;
      g.setLineDash(l.cut ? [2.5, 2.5] : []);
      g.stroke();
    }
    g.setLineDash([]);
    g.fillStyle = '#f4ecd9';
    g.strokeStyle = '#1f231e';
    g.lineWidth = 1;
    for (const s of st.stations) {
      g.fillRect(s.pos.x * k - 2, s.pos.z * k - 2, 4, 4);
      g.strokeRect(s.pos.x * k - 2, s.pos.z * k - 2, 4, 4);
    }
    g.restore();
  }

  private readonly frontLayer = document.createElement('canvas');
  private frontVersion = -1;

  /** Control field as one pixel per cell (faction colour at 1/3 alpha, contested amber). */
  private paintFrontLayer(field: FrontlineField): void {
    this.frontVersion = field.version;
    const { nx, nz } = field;
    if (this.frontLayer.width !== nx || this.frontLayer.height !== nz) {
      this.frontLayer.width = nx;
      this.frontLayer.height = nz;
    }
    const fg = this.frontLayer.getContext('2d')!;
    const img = fg.createImageData(nx, nz);
    const cols = this.ctx.match.world.factions.map((f) => hexRgb(f.color));
    const d = img.data;
    for (let c = 0; c < nx * nz; c++) {
      const o = field.owner[c];
      if (o === NEUTRAL) continue;
      const k = c * 4;
      if (o === CONTESTED) {
        d[k] = 230; d[k + 1] = 190; d[k + 2] = 90; d[k + 3] = 89;
        continue;
      }
      const rgb = cols[o];
      if (!rgb) continue;
      d[k] = rgb[0]; d[k + 1] = rgb[1]; d[k + 2] = rgb[2]; d[k + 3] = 0x55;
    }
    fg.putImageData(img, 0, 0);
  }

  /** 3.0 (infiltration.ts): an infiltration alert (log.infiltrator) blinks where it was reported for 30 s. */
  private drawInfiltrators(g: CanvasRenderingContext2D): void {
    const w = this.ctx.match.world;
    const since = w.tick - 30 * w.tickHz;
    const pulse = 0.5 + 0.5 * Math.sin(w.tick / 3);
    for (let i = w.log.length - 1; i >= 0 && w.log[i].tick >= since; i--) {
      const l = w.log[i];
      if (l.key !== 'log.infiltrator' || (!this.ctx.spectator && l.faction !== this.ctx.playerId)) continue;
      const x = Number(l.params.x) * this.scale;
      const z = Number(l.params.z) * this.scale;
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      g.strokeStyle = `rgba(214, 48, 32, ${(0.4 + 0.6 * pulse).toFixed(2)})`;
      g.lineWidth = 2;
      g.beginPath();
      g.arc(x, z, 5 + 4 * pulse, 0, Math.PI * 2);
      g.stroke();
    }
  }

  /** The capitals of the player's allies: ringed, with the word above (below at the upper edge). Drawn last, so that nothing hides it. */
  private drawAllies(g: CanvasRenderingContext2D): void {
    const w = this.ctx.match.world;
    if (this.ctx.spectator) return;
    for (const f of w.factions) {
      if (!w.inPact(this.ctx.playerId, f.id)) continue;
      const c = w.cityOf(f.id).hq;
      const x = c.x * this.scale;
      const y = c.z * this.scale;
      g.save();
      g.lineWidth = 2;
      g.strokeStyle = '#8fd47a';
      g.beginPath(); g.arc(x, y, 9.5, 0, Math.PI * 2); g.stroke();
      g.font = 'bold 10px sans-serif';
      g.textAlign = 'center';
      g.lineWidth = 3;
      g.strokeStyle = '#1f231e';
      g.fillStyle = '#c9f0b8';
      const ty = y > 24 ? y - 13 : y + 20;
      const tx = Math.max(14, Math.min(this.canvas.width - 14, x));
      g.strokeText(t('pact.tag'), tx, ty); g.fillText(t('pact.tag'), tx, ty);
      g.restore();
    }
  }

  refresh(): void {
    const w = this.ctx.match.world;
    const g = this.canvas.getContext('2d')!;
    g.drawImage(this.base, 0, 0);
    const field = this.ctx.match.frontView ?? this.ctx.match.front;
    if (this.ctx.renderer.layers.front) {
      // One image per field version, drawn scaled (a fillRect per cell cost ~10 ms per refresh
      // on a large map).
      if (field.version !== this.frontVersion || field.nx !== this.frontLayer.width) this.paintFrontLayer(field);
      const cs = field.cell * this.scale;
      g.imageSmoothingEnabled = false;
      g.drawImage(this.frontLayer, 0, 0, field.nx * cs, field.nz * cs);
      g.imageSmoothingEnabled = true;
    }
    for (const o of w.objectives) {
      g.fillStyle = o.owner >= 0 ? w.factions[o.owner].color : '#f4ecd9';
      g.strokeStyle = '#1f231e';
      g.beginPath();
      g.arc(o.pos.x * this.scale, o.pos.z * this.scale, 4, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    }
    this.drawRail(g);
    for (const f of w.factions) {
      const c = w.cityOf(f.id).hq;
      g.fillStyle = f.alive ? f.color : '#555';
      g.fillRect(c.x * this.scale - 5, c.z * this.scale - 5, 10, 10);
      g.strokeRect(c.x * this.scale - 5, c.z * this.scale - 5, 10, 10);
    }
    // 3.0: the capital observation ring (fog mode).
    const ring = observationRadius(w);
    const me = w.factions[this.ctx.playerId];
    if (ring > 0 && me?.alive && !this.ctx.spectator) {
      const c = w.hqPos(me.id);
      g.save();
      g.strokeStyle = me.color;
      g.globalAlpha = 0.7;
      g.setLineDash([4, 3]);
      g.lineWidth = 1.2;
      g.beginPath();
      g.arc(c.x * this.scale, c.z * this.scale, ring * this.scale, 0, Math.PI * 2);
      g.stroke();
      g.restore();
    }
    const fog = w.config.infoMode === 'fog' && !this.ctx.spectator;
    for (const f of w.factions) {
      g.fillStyle = f.color;
      const checkVis = fog && f.id !== this.ctx.playerId && !w.sharesSight(this.ctx.playerId, f.id); // (allies tell where they are)
      const vis = checkVis ? w.visibleTo[this.ctx.playerId] : null;
      for (const u of w.unitsOf(f.id)) {
        if (u.hp <= 0 || u.rail?.stage === 'aboard') continue;
        if (vis && !vis.has(u.id)) continue;
        const s = u.def.kind === 'vehicle' ? 3 : 2;
        g.fillRect(u.pos.x * this.scale - s / 2, u.pos.z * this.scale - s / 2, s, s);
      }
    }
    // Ships: their sign, a little larger than a unit's dot.
    for (const u of w.ships) {
      if (u.hp <= 0 || ((fog || (dived(w, u) && !this.ctx.spectator)) && !w.shown(this.ctx.playerId, u))) continue;
      drawShipGlyph(g, u.def.id, u.pos.x * this.scale, u.pos.z * this.scale + 2, u.def.id === 'battleship' || u.def.id === 'carrier' ? 13 : 10, w.factions[u.owner].color, '#12181c');
    }
    drawPlanes(g, w, this.scale, this.ctx.spectator ? null : this.ctx.playerId);
    this.drawInfiltrators(g);
    if (this.ctx.renderer.layers.fronts) this.drawOrders(g);
    if (this.ctx.renderer.layers.supply) this.drawSupply(g);
    this.drawAllies(g);
    const corners = this.ctx.renderer.rig.viewCorners();
    if (corners.length === 4) {
      g.strokeStyle = '#f4ecd9';
      g.lineWidth = 1.5;
      g.beginPath();
      corners.forEach((c, k) => (k === 0 ? g.moveTo(c.x * this.scale, c.z * this.scale) : g.lineTo(c.x * this.scale, c.z * this.scale)));
      g.closePath();
      g.stroke();
    }
    for (const l of this.layerBtns) {
      const on = !!this.layerState[l.key];
      l.el.classList.toggle('on', on);
      l.el.setAttribute('aria-pressed', String(on));
    }
  }

  /** 6.0 stage D: feed routes by state (wider with more trucks out), forward dumps and pocket outlines (sim/supplyView.ts). */
  private drawSupply(g: CanvasRenderingContext2D): void {
    const sv = this.ctx.match.supplyViews?.[this.ctx.playerId];
    if (!sv) return;
    const k = this.scale;
    for (const l of this.ctx.match.world.factions[this.ctx.playerId]?.navy?.lanes ?? []) {
      if (l.path.length > 1) this.drawPath(g, l.path, SUPPLY_MINI[l.link], false);
    }
    for (const r of sv.routes) {
      if (r.pts.length < 2) continue;
      g.strokeStyle = SUPPLY_MINI[r.state];
      g.lineWidth = 1 + Math.min(2, 0.3 * r.flow);
      g.setLineDash(r.state === 0 ? [] : [3, 2]);
      g.beginPath();
      r.pts.forEach((p, n) => (n === 0 ? g.moveTo(p.x * k, p.z * k) : g.lineTo(p.x * k, p.z * k)));
      g.stroke();
    }
    for (const p of sv.pockets) {
      g.strokeStyle = p.own ? SUPPLY_MINI[2] : SUPPLY_MINI[0];
      g.lineWidth = 1.5;
      g.setLineDash(p.sealed ? [] : [2, 2]);
      g.beginPath();
      for (let n = 0; n + 3 < p.edges.length; n += 4) { g.moveTo(p.edges[n] * k, p.edges[n + 1] * k); g.lineTo(p.edges[n + 2] * k, p.edges[n + 3] * k); }
      g.stroke();
    }
    g.setLineDash([]);
    g.fillStyle = '#e0c070';
    for (const d of sv.dumps) g.fillRect(d.at.x * k - 1.5, d.at.z * k - 1.5, 3, 3);
  }
}

/** 6.0 stage D: the supply overlay's inks on the minimap (as render/selectionOverlays.ts). */
const SUPPLY_MINI = ['#7fbf6a', '#e0a040', '#c8463c'] as const;

/** '#rrggbb' (or '#rgb') → [r, g, b]; anything else → mid grey. */
function hexRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [128, 128, 128];
  const v = m[1].length === 3 ? m[1].split('').map((ch) => ch + ch).join('') : m[1];
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}
