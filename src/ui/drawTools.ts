import type { SalvoArm } from '../sim/indirectTable';
import { ARM_KINDS, ARMS, circleOf } from '../sim/groups/salvoPlan';
import { ARROW6 } from '../sim/groups/playerOrders';
import { nextLevel, type Level } from '../sim/orderPriority';
import { AXIS } from '../sim/commandTable';
import { layoutDefenceLine, lineSide, templateAvailable, type LineLayout } from '../sim/drawnLines';
import { attackAxes, DEFENCE_TEMPLATES, DRAWN, polyDist, polyLength, type AttackAxisView, type DefenceTemplate, type DrawnLine } from '../sim/drawnOrders';
import type { BarrageForecast } from '../sim/fireMission';
import { groundSeenBy } from '../sim/frontline';
import { FIRE, missionLive, type FireMission, type FireShape } from '../sim/fireTable';
import { DISPERSION } from '../sim/config';
import type { V2 } from '../sim/vec';
import type { GameContext } from './context';
import { h, PressGuard } from './dom';
import { lang, t } from './i18n';

/** Hotkeys of the two drawing tools (ui/input.ts keeps the list of taken keys). */
export const DRAW_KEYS = { line: 'l', arrow: 't', barrage: 'm' } as const;
/** Command priority: urgent / back to normal, for the selected drawn command. */
export const PRIORITY_KEY = '.';

/** A press that moved less than this (CSS px) is a click (one vertex); more is a freehand stroke. */
const STROKE_PX = 12;
/** Freehand strokes are reduced to vertices no nearer the stroke than this (m). */
const SIMPLIFY_M = 10;
/** The layout preview is computed at most this often (ms). */
const PREVIEW_MS = 120;
/** A click this near a drawn line or arrow selects it (m). */
const PICK_M = 28;

/** Douglas-Peucker. */
function simplify(pts: readonly V2[], eps: number): V2[] {
  if (pts.length <= 2) return [...pts];
  const a = pts[0];
  const b = pts[pts.length - 1];
  let worst = 0;
  let at = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = polyDist(pts[i], [a, b]);
    if (d > worst) { worst = d; at = i; }
  }
  if (worst <= eps) return [a, b];
  return [...simplify(pts.slice(0, at + 1), eps).slice(0, -1), ...simplify(pts.slice(at), eps)];
}

/** A stroke as at most `max` vertices. */
export function strokeVertices(raw: readonly V2[], max: number): V2[] {
  let eps = SIMPLIFY_M;
  let out = simplify(raw, eps);
  while (out.length > max && eps < 400) {
    eps *= 1.5;
    out = simplify(raw, eps);
  }
  return out.slice(0, max);
}

type Tool = 'line' | 'arrow' | 'barrage';
const toolOfKey = (k: string): Tool | null => (k === DRAW_KEYS.line ? 'line' : k === DRAW_KEYS.arrow ? 'arrow' : k === DRAW_KEYS.barrage ? 'barrage' : null);

/** The barrage a press at `a` and a release at `b` mean: a circle (a click), a line, with `box` a box between the two corners. */
export function barrageShape(a: V2, b: V2, box: boolean): FireShape {
  const c = (v: V2): V2 => ({ x: v.x, z: v.z });
  if (Math.hypot(b.x - a.x, b.z - a.z) < FIRE.minLineM) return { a: c(a), b: c(a), halfW: FIRE.clickR };
  if (box) {
    const z = (a.z + b.z) / 2;
    const x = Math.min(FIRE.maxLineM, Math.max(2 * FIRE.lineHalfM, Math.abs(b.x - a.x))) / 2;
    const m = (a.x + b.x) / 2;
    return { a: { x: m - x, z }, b: { x: m + x, z }, halfW: Math.min(FIRE.maxHalfM, Math.max(FIRE.lineHalfM, Math.abs(b.z - a.z) / 2)) };
  }
  const k = Math.min(1, FIRE.maxLineM / Math.hypot(b.x - a.x, b.z - a.z)) * 0.9999;
  return { a: c(a), b: { x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k }, halfW: FIRE.lineHalfM };
}

/**
 * 6.0 drawn orders (docs/V6_DESIGN.md 3.2): the toolbar entry, the drawing state and the panel of the two tools.
 *  - Defence line (L): drag a freehand line or click its vertices, choose a works template (1-8) and the side the enemy
 *    is on (F); the panel shows what will be built and what it costs, the map shows the ghost; Enter orders it.
 *  - Attack arrow (T): drag from the start position to the objective and release, or click the start, Shift+click
 *    waypoints, click the objective. The selected units are its force (none selected: the front under the tail).
 *  - Barrage (M): click = a circle, drag = a line, Shift+drag = a box; ordered on release. The panel shows the guns in
 *    range, the shells and the scatter (the dotted second outline).
 * The panel also lists the standing lines and arrows with their state; a click on one on the map selects it and Delete
 * cancels it. Everything goes through the command bus (the sim validates); the tools work while the game is paused
 * (orders are applied on the next tick and drawn as ghosts until then). ui/input.ts feeds the mouse and the keys.
 */
/** " · 1.2 : 1" for an arrow of battle groups with an enemy known at its tip, with "!" when it is weak. */
const ratioText = (a: AttackAxisView): string => (a.ratio === undefined ? '' : ` · ${a.ratio < 0.1 ? '< 0.1' : a.ratio.toFixed(1)} : 1${a.ratio < ARROW6.weakBelow ? ` ⚠ ${t('draw.weak')}` : ''}`);

export class DrawTools {
  /** The toolbar strip. */
  readonly el: HTMLElement;
  readonly panel: HTMLElement;
  private readonly guard: PressGuard;
  private points: V2[] = [];
  private stroke: { x: number; y: number; raw: V2[]; live: boolean } | null = null;
  private cursor: V2 | null = null;
  private template: DefenceTemplate = 'trench1';
  private flip = false;
  private layout: LineLayout | null = null;
  private layoutSig = '';
  private layoutAt = 0;
  private listOpen = false;
  private sig = '';
  private pendingUntil: number[] = [];
  private wasTool = false;
  private box = false;
  private forecast: BarrageForecast | null = null;
  private forecastAt = 0;
  /** The barrage is a salvo of rockets, a missile; null: the howitzers. */
  private arm: SalvoArm | null = null;

  /** 6.0 stage C: the engineer tools beside the draw tools (pontoon, demolish a bridge); set by the HUD (ui/engineering.ts pickTool). */
  onEngineerTool: ((tool: 'pontoon' | 'demolish') => void) | null = null;

  constructor(private readonly ctx: GameContext) {
    this.el = h('div', { class: 'draw-tools plate' });
    this.panel = h('div', { class: 'draw-panel panel' });
    this.panel.style.display = 'none';
    this.guard = new PressGuard(this.panel);
    if (ctx.spectator) this.el.style.display = 'none';
    const d = ctx.renderer.drawn;
    d.lineLabel = (l) => t('draw.mapLine', { tpl: t(`draw.tpl.${l.template}`), built: l.built, sites: l.sites }) + (l.state === 'blocked' ? ` · ${t(`draw.reason.${l.reason || 'site'}`)}` : l.state === 'done' ? ` · ${t('draw.state.done')}` : '');
    d.fireLabel = (m) => t('draw.mapFire', { kind: t(`draw.fire.${m.kind}`), left: Math.max(0, m.rounds - m.fired), state: t(m.state === 'waiting' ? 'draw.fireWaiting' : 'draw.fireFiring') });
    // (6.0 battle groups: the ratio the arrow has at its tip, with a warning when it is weak: the player can name more groups)
    d.axisLabel = (a) => t('draw.mapArrow', { units: a.force.length, state: this.axisState(a) }) + ratioText(a);
    this.buildBar();
  }

  dispose(): void {
    this.guard.dispose();
    const d = this.ctx.renderer.drawn;
    d.lineLabel = null;
    d.axisLabel = null;
    d.fireLabel = null;
    d.setPreview(null);
  }

  relabel(): void {
    this.sig = '';
    this.buildBar();
  }

  private get tool(): Tool | null {
    const m = this.ctx.mode;
    return m.kind === 'draw' ? m.tool : null;
  }

  private buildBar(): void {
    const tool = this.tool;
    this.el.innerHTML = '';
    this.el.append(
      h('span', { class: 'lbl' }, t('draw.bar')),
      h('button', { class: `key draw-key ${tool === 'line' ? 'on' : ''}`, title: t('draw.lineTip'), 'aria-pressed': String(tool === 'line'), onclick: () => this.pick('line') }, `${t('draw.line')} [${DRAW_KEYS.line.toUpperCase()}]`),
      h('button', { class: `key draw-key ${tool === 'arrow' ? 'on' : ''}`, title: t('draw.arrowTip'), 'aria-pressed': String(tool === 'arrow'), onclick: () => this.pick('arrow') }, `${t('draw.arrow')} [${DRAW_KEYS.arrow.toUpperCase()}]`),
      h('button', { class: `key draw-key ${tool === 'barrage' ? 'on' : ''}`, title: t('draw.barrageTip'), 'aria-pressed': String(tool === 'barrage'), onclick: () => this.pick('barrage') }, `${t('draw.barrage')} [${DRAW_KEYS.barrage.toUpperCase()}]`),
      ...(['pontoon', 'demolish'] as const).map((k) => {
        const m = this.ctx.mode;
        const on = m.kind === 'engineer' && m.tool === k;
        return h('button', { class: `key draw-key ${on ? 'on' : ''}`, title: t(k === 'pontoon' ? 'eng.pontoonTip' : 'eng.demolishTip'), 'aria-pressed': String(on), onclick: () => { this.onEngineerTool?.(k); this.buildBar(); } }, t(k === 'pontoon' ? 'eng.pontoon' : 'eng.demolish'));
      }),
      h('button', { class: `key draw-key ${this.listOpen && !tool ? 'on' : ''}`, title: t('draw.listTip'), onclick: () => { this.listOpen = !this.listOpen; this.sig = ''; this.buildBar(); } }, t('draw.list')),
    );
  }

  /** Toolbar / hotkey: take up a tool (the same again puts it down). */
  pick(tool: Tool): void {
    if (this.ctx.spectator) return;
    const same = this.tool === tool;
    this.reset();
    this.ctx.mode = same ? { kind: 'normal' } : { kind: 'draw', tool };
    this.sig = '';
    this.buildBar();
  }

  private reset(): void {
    this.points = [];
    this.stroke = null;
    this.cursor = null;
    this.layout = null;
    this.layoutSig = '';
    this.ctx.renderer.drawn.setPreview(null);
  }

  private leave(): void {
    this.reset();
    if (this.ctx.mode.kind === 'draw') this.ctx.mode = { kind: 'normal' };
    this.sig = '';
    this.buildBar();
  }

  /** Map-pick hint for the HUD mode strip ('' when not drawing). */
  modeHint(): string {
    const tool = this.tool;
    if (!tool) return '';
    if (tool === 'barrage') return t('draw.hintBarrage');
    if (tool === 'line') return t(this.points.length >= 2 ? 'draw.hintLine2' : 'draw.hintLine');
    return t(this.points.length >= 1 ? 'draw.hintArrow2' : 'draw.hintArrow');
  }

  // ---------------------------------------------------------------- mouse (ui/input.ts)

  /** Left button down on the map while a tool is up. */
  press(p: V2, x: number, y: number): void {
    this.stroke = { x, y, raw: [p], live: false };
  }

  /** Pointer moved (`p` null off the ground). */
  move(p: V2 | null, x: number, y: number, shift = false): void {
    if (!this.tool) return;
    this.box = shift;
    if (p) this.cursor = p;
    const s = this.stroke;
    if (s && p) {
      if (!s.live && Math.hypot(x - s.x, y - s.y) >= STROKE_PX) s.live = true;
      const last = s.raw[s.raw.length - 1];
      if (s.live && Math.hypot(p.x - last.x, p.z - last.z) >= 4) s.raw.push(p);
    }
    this.preview();
  }

  /** Left button up. */
  release(p: V2 | null, shift: boolean): void {
    const s = this.stroke;
    this.stroke = null;
    const tool = this.tool;
    if (!s || !tool) return;
    if (tool === 'barrage') {
      this.orderBarrage(barrageShape(s.raw[0], (s.live ? p : null) ?? s.raw[0], shift));
      return;
    }
    const max = tool === 'line' ? DRAWN.maxPoints : DRAWN.maxAxisPoints;
    if (s.live) {
      if (p) s.raw.push(p);
      const room = Math.max(2, max - this.points.length);
      const add = strokeVertices(s.raw, room);
      // A stroke that starts where the line ended carries on from there.
      const joined = this.points.length > 0 && Math.hypot(add[0].x - this.points[this.points.length - 1].x, add[0].z - this.points[this.points.length - 1].z) < 12;
      this.points = [...this.points, ...(joined ? add.slice(1) : add)].slice(0, max);
      // An arrow is ordered on release.
      if (tool === 'arrow' && this.points.length >= 2) this.confirm(shift);
    } else {
      const v = s.raw[0];
      if (this.points.length < max) this.points = [...this.points, v];
      // Arrow by clicks: the second click is the objective unless Shift adds a waypoint.
      if (tool === 'arrow' && this.points.length >= 2 && !shift) this.confirm(false);
    }
    this.sig = '';
    this.preview();
  }

  /** Right button: take back the last point; with none left, put the tool down. Returns true when used. */
  rightClick(): boolean {
    if (!this.tool) return false;
    this.stroke = null;
    if (this.points.length > 0) {
      this.points = this.points.slice(0, -1);
      this.sig = '';
      this.preview();
    } else this.leave();
    return true;
  }

  /** Keys while a tool is up, and Delete on a selected drawn order. True = the key was used here. */
  keydown(e: KeyboardEvent, k: string): boolean {
    if (this.ctx.spectator || e.ctrlKey || e.altKey || e.metaKey) return false;
    const tool = this.tool;
    const d = this.ctx.renderer.drawn;
    if (!tool) {
      const take = toolOfKey(k);
      if (take) {
        this.pick(take);
        return true;
      }
      // (command priority: `.` makes the selected drawn command urgent, again: normal)
      if (k === PRIORITY_KEY && d.selected) {
        const me = this.ctx.match.world.factions[this.ctx.playerId];
        const s = d.selected;
        const cur = s.kind === 'arrow' ? me?.command.tasks.list.find((x) => x.id === s.id)?.level : s.kind === 'line' ? me?.drawn?.lines.find((x) => x.id === s.id)?.level : me?.command.fire?.missions.find((x) => x.id === s.id)?.level;
        this.ctx.issue({ type: 'setPriority', target: s.kind, id: s.id, level: cur === 'urgent' ? 'normal' : 'urgent' });
        this.sig = '';
        return true;
      }
      if ((k === 'delete' || k === 'backspace') && d.selected) {
        this.cancelSelected();
        return true;
      }
      if (k === 'escape' && d.selected) {
        d.selected = null;
        this.sig = '';
        return true;
      }
      return false;
    }
    const other = toolOfKey(k);
    if (other) {
      this.pick(other);
      return true;
    }
    if (k === 'shift' && tool === 'barrage') {
      this.box = true;
      return false;
    }
    if (k === 'escape') {
      this.leave();
      return true;
    }
    if (k === 'enter') {
      this.confirm(e.shiftKey);
      e.preventDefault();
      return true;
    }
    if (k === 'backspace' || k === 'delete') {
      this.rightClick();
      return true;
    }
    if (tool === 'line') {
      if (k === 'f') {
        this.flip = !this.flip;
        this.layoutAt = 0;
        this.sig = '';
        this.preview();
        return true;
      }
      const n = Number(k);
      if (Number.isInteger(n) && n >= 1 && n <= DEFENCE_TEMPLATES.length) {
        this.setTemplate(DEFENCE_TEMPLATES[n - 1]);
        return true;
      }
    }
    return false;
  }

  private setTemplate(tpl: DefenceTemplate): void {
    if (!templateAvailable(this.ctx.match.world, tpl)) return;
    this.template = tpl;
    this.layoutAt = 0;
    this.sig = '';
    this.preview();
  }

  // ---------------------------------------------------------------- preview and order

  /** The polyline as it would be ordered now: the vertices, the stroke being dragged, the rubber band to the cursor. */
  private shown(): V2[] {
    const s = this.stroke;
    const tool = this.tool;
    const max = tool === 'line' ? DRAWN.maxPoints : DRAWN.maxAxisPoints;
    if (s?.live) return [...this.points, ...strokeVertices(s.raw, Math.max(2, max - this.points.length))].slice(0, max);
    const out = [...this.points];
    if (this.cursor && out.length > 0 && out.length < max && tool === 'arrow') out.push(this.cursor);
    return out;
  }

  private preview(): void {
    const tool = this.tool;
    const d = this.ctx.renderer.drawn;
    if (!tool) {
      d.setPreview(null);
      return;
    }
    const pts = this.shown();
    const w = this.ctx.match.world;
    const me = w.factions[this.ctx.playerId];
    if (tool === 'barrage') {
      const s = this.stroke;
      const a = s?.raw[0] ?? this.cursor;
      if (!a || !me) return;
      const shape = this.asFired(barrageShape(a, s?.live && this.cursor ? this.cursor : a, this.box));
      const now = performance.now();
      if (now - this.forecastAt >= PREVIEW_MS) {
        this.forecastAt = now;
        this.ctx.barrageForecast(shape, this.arm, (f) => { this.forecast = f; });
      }
      d.setPreview({ tool, points: [a], shape, scatterM: DISPERSION.ninetyFiveFactor * (this.forecast?.sigma ?? 0) }, me.color);
      return;
    }
    if (tool === 'arrow' || pts.length < 2) {
      this.layout = null;
      this.layoutSig = '';
      d.setPreview({ tool, points: pts }, me?.color);
      return;
    }
    const sig = `${this.template}|${this.flip}|${pts.map((p) => `${Math.round(p.x)},${Math.round(p.z)}`).join(';')}`;
    const now = performance.now();
    if (sig !== this.layoutSig && now - this.layoutAt >= PREVIEW_MS) {
      this.layoutAt = now;
      this.layoutSig = sig;
      try {
        this.layout = layoutDefenceLine(w, this.ctx.playerId, pts, this.template, { flip: this.flip, ownerAt: (p) => groundSeenBy(this.ctx.match, this.ctx.playerId).ownerAt(p) });
      } catch {
        this.layout = null;
      }
      this.sig = '';
    }
    const lay = this.layout;
    let side = lay?.side;
    if (side === undefined) {
      try { side = lineSide(w, this.ctx.playerId, pts, this.flip); } catch { side = 1; }
    }
    d.setPreview({
      tool, points: pts, side,
      badSegments: lay && lay.segments.length === pts.length - 1 ? lay.segments.map((s, i) => (s.ok ? -1 : i)).filter((i) => i >= 0) : [],
      sites: lay && lay.segments.length === pts.length - 1 ? lay.sites : [],
    }, me?.color);
  }

  /** Selected units of the player (ids), all or only the engineers. */
  private selected(engineersOnly: boolean): number[] {
    const w = this.ctx.match.world;
    const out: number[] = [];
    for (const id of this.ctx.renderer.units.selected) {
      const u = w.unitAlive(id);
      if (u && u.owner === this.ctx.playerId && !u.fixed && (!engineersOnly || u.def.id === 'engineer')) out.push(id);
    }
    return out;
  }

  /** The tool stays up for the next barrage (Esc or the right button puts it down). */
  private orderBarrage(drawn: FireShape): void {
    const shape = this.asFired(drawn);
    this.ctx.issue({ type: 'orderBarrage', a: shape.a, b: shape.b, halfW: shape.halfW, ...(this.arm ? { arm: this.arm } : {}) });
    this.ghost('barrage', [shape.a, shape.b], 1, shape);
    this.listOpen = true;
    this.reset();
    this.sig = '';
  }

  /** A salvo beats a circle, whatever is drawn. */
  private asFired(s: FireShape): FireShape {
    if (!this.arm) return s;
    const c = circleOf(s, this.arm);
    return { a: c.at, b: { ...c.at }, halfW: c.spread || ARMS[this.arm].beatenM };
  }

  /** Issue the order being drawn. `keep`: stay in the tool for another one. */
  confirm(keep: boolean): void {
    const tool = this.tool;
    if (!tool) return;
    const pts = this.points.map((p) => ({ x: p.x, z: p.z }));
    const w = this.ctx.match.world;
    if (pts.length < 2) return;
    const len = polyLength(pts);
    if (tool === 'line') {
      if (len < DRAWN.minLineM) return this.ctx.toast(t('draw.tooShort', { m: DRAWN.minLineM }), 'warn');
      if (len > DRAWN.maxLineM) return this.ctx.toast(t('draw.tooLong', { m: DRAWN.maxLineM }), 'warn');
      const eng = this.selected(true);
      this.ctx.issue({ type: 'drawDefenceLine', points: pts, template: this.template, flip: this.flip, ...(eng.length > 0 ? { unitIds: eng } : {}) });
      let side = 1;
      try { side = lineSide(w, this.ctx.playerId, pts, this.flip); } catch { /* the sim decides */ }
      this.ghost('line', pts, side);
    } else {
      if (len < DRAWN.minAxisM) return this.ctx.toast(t('fail.AXIS_SHORT'), 'warn');
      const ids = this.selected(false);
      this.ctx.issue({ type: 'drawAttackArrow', points: pts, ...(ids.length > 0 ? { unitIds: ids } : {}) });
      this.ghost('arrow', pts, 1);
    }
    this.listOpen = true;
    if (keep) {
      this.reset();
      this.sig = '';
    } else this.leave();
  }

  /** An order just issued is drawn as a ghost until the sim has ticked (it shows in the state then, or was refused). */
  private ghost(tool: Tool, points: V2[], side: number, shape?: FireShape): void {
    this.ctx.renderer.drawn.pending.push({ tool, points, side, shape });
    this.pendingUntil.push(this.ctx.match.world.tick + 2);
  }

  // ---------------------------------------------------------------- selection of standing orders

  private fires(): FireMission[] {
    return (this.ctx.match.world.factions[this.ctx.playerId]?.command.fire?.missions ?? []).filter(missionLive);
  }

  private mine(): { lines: DrawnLine[]; axes: AttackAxisView[] } {
    const f = this.ctx.match.world.factions[this.ctx.playerId];
    return { lines: f?.drawn?.lines ?? [], axes: attackAxes(f) };
  }

  /** A click on the map (no unit under it): select the drawn order there. True when one was hit. */
  pickAt(p: V2 | null): boolean {
    const d = this.ctx.renderer.drawn;
    if (this.ctx.spectator || !p) return false;
    const { lines, axes } = this.mine();
    let best: { kind: 'line' | 'arrow' | 'barrage'; id: number } | null = null;
    let bd = PICK_M;
    for (const a of axes) {
      const dd = a.points.length >= 2 ? polyDist(p, a.points) : Infinity;
      if (dd < bd) { bd = dd; best = { kind: 'arrow', id: a.id }; }
    }
    for (const l of lines) {
      const dd = polyDist(p, l.points);
      if (dd < bd) { bd = dd; best = { kind: 'line', id: l.id }; }
    }
    if (!best) for (const m of this.fires()) if (polyDist(p, [m.shape.a, m.shape.b]) <= m.shape.halfW + 5) best = { kind: 'barrage', id: m.id };
    if (!best && !d.selected) return false;
    d.selected = best;
    if (best) this.listOpen = true;
    this.sig = '';
    this.buildBar();
    return !!best;
  }

  private cancelSelected(): void {
    const d = this.ctx.renderer.drawn;
    const s = d.selected;
    if (!s) return;
    this.ctx.issue(s.kind === 'barrage' ? { type: 'cancelBarrage', missionId: s.id } : s.kind === 'line' ? { type: 'cancelDefenceLine', lineId: s.id } : { type: 'cancelAttackArrow', taskId: s.id });
    d.selected = null;
    this.sig = '';
  }

  private axisState(a: AttackAxisView): string {
    const why = a.reason && (a.state === 'blocked' || a.state === 'failed') ? ` (${t(`draw.taskWhy.${a.reason}`)})` : '';
    return t(`draw.task.${a.state}`) + why;
  }

  // ---------------------------------------------------------------- panel

  refresh(): void {
    const w = this.ctx.match.world;
    const d = this.ctx.renderer.drawn;
    // Ghosts of issued orders end once the sim has ticked past them.
    if (this.pendingUntil.length > 0 && w.tick >= this.pendingUntil[0]) {
      const n = this.pendingUntil.filter((x) => w.tick >= x).length;
      this.pendingUntil.splice(0, n);
      d.pending = d.pending.slice(n);
    }
    const tool = this.tool;
    // Another picker took the mode (a directive, the engineering tools): drop the drawing. Otherwise keep the ghost
    // current (the layout is throttled, and nothing moves while the game is paused).
    if (!tool && this.wasTool) {
      this.reset();
      this.buildBar();
    } else if (tool) this.preview();
    this.wasTool = !!tool;
    const { lines, axes } = this.mine();
    const fires = this.fires();
    if (d.selected && !(d.selected.kind === 'barrage' ? fires.some((m) => m.id === d.selected!.id) : d.selected.kind === 'line' ? lines.some((l) => l.id === d.selected!.id) : axes.some((a) => a.id === d.selected!.id))) d.selected = null;
    const open = !this.ctx.spectator && (!!tool || this.listOpen);
    this.panel.style.display = open ? '' : 'none';
    if (!open) {
      this.sig = '';
      return;
    }
    const me = w.factions[this.ctx.playerId];
    const lay = this.layout;
    const sel = [...this.ctx.renderer.units.selected].length;
    const sig = JSON.stringify([
      tool, this.template, this.flip, this.points.length, lang(), sel, d.selected, d.pending.length,
      lay ? [Math.round(lay.lengthM), lay.okSites, lay.badSites, Math.round(lay.costP), Math.round(lay.costM), Math.round(lay.laterM), lay.segments.map((s) => s.reason ?? '')] : null,
      me ? [me.p >= (lay?.costP ?? 0), me.m >= (lay?.costM ?? 0)] : null,
      lines.map((l) => [l.id, l.state, l.reason, l.built, l.sites, l.engineers.length]),
      axes.map((a) => [a.id, a.state, a.reason, a.force.length]),
      fires.map((m) => [m.id, m.state, m.rounds - m.fired]), me?.command.fire?.auto, this.arm, me?.salvo?.asks.map((a) => a.id),
      tool === 'barrage' && this.forecast ? [this.forecast.refused, this.forecast.inRange, this.forecast.guns, this.forecast.rounds, Math.round(this.forecast.sigma), this.forecast.seen] : null,
    ]);
    if (sig === this.sig || this.guard.held) return;
    this.sig = sig;
    this.buildBar();
    this.panel.innerHTML = '';
    const close = h('button', { class: 'btn icon close', title: t('draw.close'), onclick: () => { this.listOpen = false; this.leave(); } }, '×');
    if (tool === 'line') this.panel.append(h('div', { class: 'title' }, t('draw.titleLine'), close), ...this.linePanel(lay, me));
    else if (tool === 'arrow') this.panel.append(h('div', { class: 'title' }, t('draw.titleArrow'), close), ...this.arrowPanel());
    else if (tool === 'barrage') this.panel.append(h('div', { class: 'title' }, t('draw.titleBarrage'), close), ...this.barragePanel());
    else this.panel.append(h('div', { class: 'title' }, t('draw.titleList'), close));
    this.panel.append(...this.listRows(lines, axes), ...this.fireRows(fires, me?.command.fire?.auto !== false));
  }

  private linePanel(lay: LineLayout | null, me: { p: number; m: number } | undefined): HTMLElement[] {
    const w = this.ctx.match.world;
    const eng = this.selected(true).length;
    const out: HTMLElement[] = [
      h('div', { class: 'small' }, t('draw.template')),
      h('div', { class: 'draw-tpls' }, ...DEFENCE_TEMPLATES.map((tpl, i) => h('button', {
        class: `btn ${this.template === tpl ? 'on' : ''}`, title: t(`draw.tplTip.${tpl}`), disabled: !templateAvailable(w, tpl), 'aria-pressed': String(this.template === tpl),
        onclick: () => this.setTemplate(tpl),
      }, `${i + 1} ${t(`draw.tpl.${tpl}`)}`))),
      h('div', { class: 'small draw-tip' }, t(`draw.tplTip.${this.template}`)),
    ];
    if (lay && this.points.length >= 2) {
      const short = !!me && (me.p < lay.costP || me.m < lay.costM);
      const reasons = [...new Set(lay.segments.filter((s) => !s.ok).map((s) => t(`draw.why.${s.reason ?? 'BAD_SITE'}`)))];
      const nBad = lay.segments.filter((s) => !s.ok).length;
      out.push(
        h('div', { class: 'row small' }, h('span', { class: 'num' }, t('draw.len', { m: Math.round(lay.lengthM) })), h('span', { class: 'num' }, t('draw.sites', { ok: lay.okSites }) + (lay.badSites > 0 ? t('draw.sitesBad', { bad: lay.badSites }) : ''))),
        h('div', { class: `row small num ${short ? 'draw-warn' : ''}` }, t('draw.cost', { p: Math.ceil(lay.costP), m: Math.ceil(lay.costM) }) + (short ? ` — ${t('draw.costShort')}` : '')),
      );
      if (lay.laterP + lay.laterM > 0) out.push(h('div', { class: 'small num' }, t('draw.later', { p: Math.round(lay.laterP), m: Math.round(lay.laterM) })));
      if (nBad > 0) out.push(h('div', { class: 'small draw-warn' }, t('draw.badSeg', { n: nBad, why: reasons.join(lang() === 'zh' ? '、' : ', ') })));
      if (lay.lengthM < DRAWN.minLineM) out.push(h('div', { class: 'small draw-warn' }, t('draw.tooShort', { m: DRAWN.minLineM })));
      else if (lay.lengthM > DRAWN.maxLineM) out.push(h('div', { class: 'small draw-warn' }, t('draw.tooLong', { m: DRAWN.maxLineM })));
      else if (lay.okSites === 0) out.push(h('div', { class: 'small draw-warn' }, t('draw.noSite')));
    }
    out.push(
      h('div', { class: 'small' }, eng > 0 ? t('draw.engSel', { n: eng }) : t('draw.engAuto')),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', disabled: this.points.length < 2 || !lay || lay.okSites === 0, onclick: () => this.confirm(false) }, `${t('draw.confirm')} [Enter]`),
        h('button', { class: `btn ${this.flip ? 'on' : ''}`, title: t('draw.flipTip'), onclick: () => { this.flip = !this.flip; this.sig = ''; this.layoutAt = 0; this.preview(); } }, `${t('draw.flip')} [F]`),
        h('button', { class: 'btn', disabled: this.points.length === 0, onclick: () => { this.reset(); this.sig = ''; } }, t('draw.clear'))),
    );
    return out;
  }

  private arrowPanel(): HTMLElement[] {
    const n = this.selected(false).length;
    return [
      h('div', { class: 'small' }, n > 0 ? t('draw.forceSel', { n }) : t('draw.forceAuto', { share: Math.round(AXIS.frontShare * 100) })),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', disabled: this.points.length < 2, onclick: () => this.confirm(false) }, `${t('draw.confirm')} [Enter]`),
        h('button', { class: 'btn', disabled: this.points.length === 0, onclick: () => { this.reset(); this.sig = ''; } }, t('draw.clear'))),
    ];
  }

  private barragePanel(): HTMLElement[] {
    const c = this.forecast;
    const arm = h('div', { class: 'row' }, ...[null, ...ARM_KINDS].map((a) => h('button', { class: `btn ${this.arm === a ? 'on' : ''}`, title: t(`draw.arm.${a ?? 'guns'}Tip`), 'aria-pressed': String(this.arm === a), onclick: () => { this.arm = a; this.forecast = null; this.forecastAt = 0; this.sig = ''; this.preview(); } }, t(`draw.arm.${a ?? 'guns'}`))));
    if (!c) return [arm, h('div', { class: 'small' }, t('draw.hintBarrage'))];
    if (c.refused) return [arm, h('div', { class: 'small draw-warn' }, t(`fail.${c.refused}`))]; // (the words the order would be refused with)
    return [
      arm,
      h('div', { class: `row small num ${c.inRange === 0 ? 'draw-warn' : ''}` }, t(this.arm ? 'draw.fireLaunchers' : 'draw.fireGuns', { n: c.inRange, all: c.guns }) + (c.inRange === 0 ? ` — ${t('draw.fireMoves')}` : '')),
      h('div', { class: 'row small num' }, t('draw.fireRounds', { n: c.rounds, sp: c.sp.toFixed(1) })),
      h('div', { class: 'row small num' }, t('draw.fireScatter', { m: Math.round(c.sigma) }) + ` · ${t(c.seen ? 'draw.fireSeen' : 'draw.fireMap')}`),
    ];
  }

  /** Command priority (orderPriority.ts): the level of one of the player's commands; one click takes it to the next (low, normal, high, urgent, low ...). */
  private levelBtn(target: 'arrow' | 'line' | 'barrage', id: number, level: Level | undefined, disabled = false): HTMLElement {
    const lv = level ?? 'normal';
    return h('button', { class: `btn dr-btn dr-level lv-${lv}`, title: t('prio.tip'), disabled, onclick: (e: Event) => { e.stopPropagation(); this.ctx.issue({ type: 'setPriority', target, id, level: nextLevel(lv) }); this.sig = ''; } }, t(`prio.${lv}`));
  }

  /** "Issued, takes effect in a moment", under the heading of the kind of order it is about. */
  private waiting(tool: 'line' | 'arrow' | 'barrage'): HTMLElement[] {
    return this.ctx.renderer.drawn.pending.some((p) => p.tool === tool) ? [h('div', { class: 'small' }, t('draw.pending'))] : [];
  }

  private fireRows(fires: readonly FireMission[], auto: boolean): HTMLElement[] {
    const d = this.ctx.renderer.drawn;
    const asks = this.ctx.match.world.factions[this.ctx.playerId]?.salvo?.asks ?? [];
    const out: HTMLElement[] = [h('div', { class: 'title small' }, t('draw.fires'), h('span', { class: 'num draw-n' }, String(fires.length + asks.length)))];
    if (fires.length + asks.length === 0) out.push(h('div', { class: 'small' }, t('draw.noFires')));
    for (const m of fires) {
      const on = d.selected?.kind === 'barrage' && d.selected.id === m.id;
      out.push(h('div', { class: `draw-row ${on ? 'on' : ''}`, onclick: () => { d.selected = { kind: 'barrage', id: m.id }; this.sig = ''; this.ctx.renderer.rig.lookAt((m.shape.a.x + m.shape.b.x) / 2, (m.shape.a.z + m.shape.b.z) / 2); } },
        h('span', { class: 'dr-name' }, t(`draw.fire.${m.kind}`)),
        h('span', { class: 'dr-state' }, m.state === 'waiting' ? t('draw.fireWaiting') : t('draw.fireLeft', { n: Math.max(0, m.rounds - m.fired) })),
        ...(m.kind === 'player' ? [this.levelBtn('barrage', m.id, m.level)] : []),
        h('button', { class: 'btn dr-btn', title: t('draw.fireCancelTip'), onclick: (e: Event) => { e.stopPropagation(); this.ctx.issue({ type: 'cancelBarrage', missionId: m.id }); this.sig = ''; } }, t('draw.cancel'))));
    }
    for (const a of asks) {
      out.push(h('div', { class: 'draw-row', onclick: () => this.ctx.renderer.rig.lookAt(a.at.x, a.at.z) },
        h('span', { class: 'dr-name' }, t(`draw.arm.${a.arm}`)),
        h('span', { class: 'dr-state' }, t('draw.fireWaiting')),
        h('button', { class: 'btn dr-btn', title: t('draw.fireCancelTip'), onclick: (e: Event) => { e.stopPropagation(); this.ctx.issue({ type: 'cancelBarrage', missionId: a.id, arm: a.arm }); this.sig = ''; } }, t('draw.cancel'))));
    }
    out.push(...this.waiting('barrage'));
    out.push(h('button', { class: `btn ${auto ? 'on' : ''}`, title: t('draw.fireAutoTip'), 'aria-pressed': String(auto), onclick: () => { this.ctx.issue({ type: 'setAutoArtillery', on: !auto }); this.sig = ''; } }, t(auto ? 'draw.fireAutoOn' : 'draw.fireAutoOff')));
    return out;
  }

  private listRows(lines: readonly DrawnLine[], axes: readonly AttackAxisView[]): HTMLElement[] {
    const d = this.ctx.renderer.drawn;
    const eng = this.selected(true);
    const look = (p: V2): void => this.ctx.renderer.rig.lookAt(p.x, p.z);
    const out: HTMLElement[] = [h('div', { class: 'title small' }, t('draw.lines'), h('span', { class: 'num draw-n' }, String(lines.length)))];
    if (lines.length === 0) out.push(h('div', { class: 'small' }, t('draw.noLines')));
    for (const l of lines) {
      const on = d.selected?.kind === 'line' && d.selected.id === l.id;
      const state = t(`draw.state.${l.state}`) + (l.state === 'blocked' && l.reason ? ` (${t(`draw.reason.${l.reason}`)})` : '');
      out.push(h('div', { class: `draw-row ${on ? 'on' : ''} s-${l.state}`, onclick: () => { d.selected = { kind: 'line', id: l.id }; this.sig = ''; look(l.points[l.points.length >> 1]); } },
        h('span', { class: 'dr-name' }, `#${l.id} ${t('draw.rowLine', { tpl: t(`draw.tpl.${l.template}`), built: l.built, sites: l.sites })}`),
        h('span', { class: 'dr-bar' }, h('i', { style: `width:${Math.round((l.built / Math.max(1, l.sites)) * 100)}%` })),
        h('span', { class: 'dr-state' }, state),
        ...(l.manual ? [this.levelBtn('line', l.id, l.level)] : []),
        h('button', { class: 'btn dr-btn', title: t('draw.assignTip'), disabled: eng.length === 0 || l.state === 'done', onclick: (e: Event) => { e.stopPropagation(); this.ctx.issue({ type: 'assignLineEngineers', lineId: l.id, unitIds: eng }); } }, t('draw.assign')),
        h('button', { class: 'btn dr-btn', title: t('draw.cancelTip'), onclick: (e: Event) => { e.stopPropagation(); this.ctx.issue({ type: 'cancelDefenceLine', lineId: l.id }); this.sig = ''; } }, t('draw.cancel'))));
    }
    out.push(...this.waiting('line'));
    out.push(h('div', { class: 'title small' }, t('draw.arrows'), h('span', { class: 'num draw-n' }, String(axes.length))));
    if (axes.length === 0) out.push(h('div', { class: 'small' }, t('draw.noArrows')));
    for (const a of axes) {
      const on = d.selected?.kind === 'arrow' && d.selected.id === a.id;
      const over = a.state === 'done' || a.state === 'failed';
      out.push(h('div', { class: `draw-row ${on ? 'on' : ''} s-${a.state}`, onclick: () => { d.selected = { kind: 'arrow', id: a.id }; this.sig = ''; look(a.objective); } },
        h('span', { class: 'dr-name' }, t('draw.rowArrow', { n: a.id, units: a.force.length })),
        h('span', { class: `dr-state ${a.ratio !== undefined && a.ratio < ARROW6.weakBelow ? 'dr-weak' : ''}`, title: a.ratio !== undefined ? t('draw.ratioTip') : '' }, this.axisState(a) + ratioText(a)),
        this.levelBtn('arrow', a.id, a.level, over),
        h('button', { class: 'btn dr-btn', title: t('draw.recallTip'), disabled: over, onclick: (e: Event) => { e.stopPropagation(); this.ctx.issue({ type: 'cancelAttackArrow', taskId: a.id }); this.sig = ''; } }, t('draw.recall'))));
    }
    out.push(...this.waiting('arrow'));
    return out;
  }
}
