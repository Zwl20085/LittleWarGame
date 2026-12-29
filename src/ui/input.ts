import * as THREE from 'three';
import { ORDER_COLOR } from '../render/orderLines';
import { inTheAir, wingById, wingsFor, type Plane } from '../sim/air';
import { fieldsOf, offField } from '../sim/airfields';
import { bridgeSites } from '../sim/bridgeSites';
import { stationOwner } from '../sim/rail';
import type { DirectiveKind, Unit } from '../sim/types';
import type { V2 } from '../sim/vec';
import type { GameContext } from './context';
import { DIRECTIVE_TONE } from './hqPanel';
import type { Hud } from './hud';
import { t } from './i18n';
import { TerrainTip } from './terrainTip';

/** 2.2 directive hotkeys (A/H/R/G/F/U/Q/E/W/S/D/I/K/O/Y/J/Tab/Space/1-8 are taken; J = battle report, ui/hud.ts; 6.0: V is free, L = draw a defence line, T = draw an attack arrow, M = barrage, ui/drawTools.ts; N, P = ui/engineering.ts). */
export const DIRECTIVE_KEYS: Record<string, DirectiveKind> = { z: 'offensive', x: 'advance', c: 'defend', b: 'contract' };

/** What the keys for hold, retreat and rejoin mean to a squadron. */
const WING_KEYS: Readonly<Record<string, 'ground' | 'home' | 'resume' | undefined>> = { h: 'ground', r: 'home', g: 'resume' };

/** Mouse/keyboard → camera moves and CommandBus commands. Never mutates the sim directly. */
export class InputController {
  private readonly keys = new Set<string>();
  private dragStart: { x: number; y: number } | null = null;
  private panDrag: { x: number; y: number } | null = null;
  private readonly box: HTMLDivElement;
  private readonly off: (() => void)[] = [];
  private lastPointer = new THREE.Vector2();
  private readonly terrainTip: TerrainTip;
  /** Directive place being picked: the ground under the press. */
  private orderAt: V2 | null = null;
  /** 6.0 drawn orders: the left button went down on the map with a drawing tool up. */
  private drawDrag = false;
  /** 3.0 engineering pick: the press point of a map click / drag. */
  private engDrag: { x: number; y: number; p: V2 } | null = null;
  private previewOn = false;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly ctx: GameContext, private readonly hud: Hud) {
    this.box = document.createElement('div');
    this.box.className = 'select-box';
    document.body.append(this.box);
    this.terrainTip = new TerrainTip(canvas, ctx);
    hud.root.append(this.terrainTip.el);
    const on = <K extends keyof WindowEventMap>(target: Window | HTMLElement, ev: K, fn: (e: WindowEventMap[K]) => void, opts?: AddEventListenerOptions): void => {
      target.addEventListener(ev, fn as EventListener, opts);
      this.off.push(() => target.removeEventListener(ev, fn as EventListener));
    };
    on(canvas, 'mousedown', (e) => this.down(e));
    on(window, 'mousemove', (e) => this.move(e));
    on(window, 'mouseup', (e) => this.up(e));
    on(canvas, 'contextmenu', (e) => e.preventDefault());
    on(canvas, 'wheel', (e) => this.wheel(e), { passive: false });
    on(window, 'keydown', (e) => this.keydown(e));
    on(window, 'keyup', (e) => this.keys.delete(e.key.toLowerCase()));
    on(window, 'blur', () => this.keys.clear());
  }

  dispose(): void {
    for (const f of this.off) f();
    this.terrainTip.dispose();
    this.box.remove();
  }

  private ndc(e: MouseEvent): THREE.Vector2 {
    const r = this.canvas.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  private viewport(): { w: number; h: number } {
    return { w: this.canvas.clientWidth, h: this.canvas.clientHeight };
  }

  private mine = (u: Unit): boolean => u.owner === this.ctx.playerId && !u.fixed && !this.ctx.spectator;

  private myPlane = (p: Plane): boolean => {
    if (p.owner !== this.ctx.playerId || this.ctx.spectator) return false;
    const g = wingById(this.ctx.match.world, p.wing);
    return !!g && wingsFor(this.ctx.match.world, p.owner).includes(g);
  };

  private down(e: MouseEvent): void {
    if (e.button === 1) {
      this.panDrag = { x: e.clientX, y: e.clientY };
      e.preventDefault();
      return;
    }
    if (e.button === 0) {
      if (this.ctx.mode.kind === 'directive') {
        const a = this.ctx.renderer.groundAt(this.ndc(e));
        // Never fail silently: a press off the terrain says so and keeps the mode for another try.
        if (a) this.orderAt = a;
        else this.ctx.toast(t('fail.noGround'), 'warn');
        return;
      }
      if (this.ctx.mode.kind === 'engineer') {
        const p = this.ctx.renderer.groundAt(this.ndc(e));
        if (p) this.engDrag = { x: e.clientX, y: e.clientY, p };
        else this.ctx.toast(t('fail.noGround'), 'warn');
        return;
      }
      if (this.ctx.mode.kind === 'draw') {
        // 6.0 drawn orders: a press starts a vertex or a freehand stroke (ui/drawTools.ts).
        const p = this.ctx.renderer.groundAt(this.ndc(e));
        if (p) {
          this.hud.draw.press(p, e.clientX, e.clientY);
          this.drawDrag = true;
        } else this.ctx.toast(t('fail.noGround'), 'warn');
        return;
      }
      if (this.ctx.mode.kind !== 'normal') {
        this.modeClick(e);
        return;
      }
      this.dragStart = { x: e.clientX, y: e.clientY };
    }
    if (e.button === 2) this.rightClick(e);
  }

  private modeClick(e: MouseEvent): void {
    const p = this.ctx.renderer.groundAt(this.ndc(e));
    const m = this.ctx.mode;
    this.ctx.mode = { kind: 'normal' };
    if (!p) return;
    if (m.kind === 'groupTask') {
      this.ctx.issue({ type: 'groupTask', groupId: m.groupId, task: m.task, pos: p });
      this.ctx.renderer.orderMarker(p, m.task === 'attack' ? '#e08050' : '#7fb0d8');
    }
    if (m.kind === 'landing') {
      this.ctx.issue({ type: 'landing', pos: p, unitIds: [...this.ctx.renderer.units.selected] });
      this.ctx.renderer.orderMarker(p, '#e08050');
    }
    if (m.kind === 'attackMove') {
      const ids = [...this.ctx.renderer.units.selected];
      this.ctx.issue({ type: 'unitOrder', unitIds: ids, order: 'attackMove', pos: p, queue: e.shiftKey });
      this.ctx.renderer.orderMarker(p, '#e08050');
    }
  }

  /** Drag shorter than this (CSS px) is a point order, longer draws a line. */
  private static readonly LINE_DRAG_PX = 25;

  /**
   * Place the directive: the press names the main effort or the threatened place. The command bus validates it; a refusal
   * comes back as a toast (game.ts). Shift keeps the mode.
   */
  private finishOrder(e: MouseEvent): void {
    const at = this.orderAt;
    this.orderAt = null;
    const m = this.ctx.mode;
    if (!at || m.kind !== 'directive') return;
    this.ctx.issue({ type: 'setDirective', kind: m.directive, axis: at, ...this.hud.hq.forceFlag() });
    this.ctx.renderer.orderMarker(at, ORDER_COLOR[DIRECTIVE_TONE[m.directive]]);
    this.hud.hq.placed(m.directive, at);
    if (!e.shiftKey) this.ctx.mode = { kind: 'normal' };
    this.clearPreview();
  }

  /** Ghost of the directive's place under the cursor. */
  private previewOrder(at: V2): void {
    const m = this.ctx.mode;
    if (m.kind !== 'directive') return;
    const w = this.ctx.match.world;
    const f = w.factions[this.ctx.playerId];
    if (!f) return;
    this.ctx.renderer.orderLines.setPreview({ kind: DIRECTIVE_TONE[m.directive], at, home: w.hqPos(f.id), color: f.color });
    this.previewOn = true;
  }

  private clearPreview(): void {
    this.orderAt = null;
    if (!this.previewOn) return;
    this.previewOn = false;
    this.ctx.renderer.orderLines.setPreview(null);
  }

  /**
   * 3.0 engineering picks. Road: a click starts, a second click ends it (or press-drag a segment);
   * extend rail: click an own station, then an own town / city or open ground (a railhead). The command bus validates; a
   * refusal comes back as a toast (game.ts).
   */
  private finishEngineer(e: MouseEvent): void {
    const drag = this.engDrag;
    this.engDrag = null;
    const m = this.ctx.mode;
    if (!drag || m.kind !== 'engineer') return;
    const w = this.ctx.match.world;
    const me = this.ctx.playerId;
    if (m.tool === 'road') {
      const end = Math.hypot(e.clientX - drag.x, e.clientY - drag.y) >= InputController.LINE_DRAG_PX ? this.ctx.renderer.groundAt(this.ndc(e)) : null;
      const a = end ? drag.p : m.a;
      const b = end ?? (m.a ? drag.p : null);
      if (a && b) {
        this.ctx.issue({ type: 'buildRoad', a, b });
        this.ctx.renderer.orderMarker(a, '#d9c27a');
        this.ctx.renderer.orderMarker(b, '#d9c27a');
        this.ctx.mode = e.shiftKey ? { kind: 'engineer', tool: 'road', a: null } : { kind: 'normal' };
      } else {
        this.ctx.mode = { kind: 'engineer', tool: 'road', a: drag.p };
        this.ctx.renderer.orderMarker(drag.p, '#d9c27a');
      }
      return;
    }
    if (m.tool === 'pontoon') {
      // 6.0 stage C: a pontoon across the river at the click (the selected engineers first).
      this.ctx.issue({ type: 'buildPontoon', pos: drag.p, unitIds: this.selectedEngineers() });
      this.ctx.renderer.orderMarker(drag.p, '#d9c27a');
      if (!e.shiftKey) this.ctx.mode = { kind: 'normal' };
      return;
    }
    if (m.tool === 'demolish') {
      let best = -1;
      let bd = Infinity;
      for (const s of bridgeSites(w.terrain)) {
        const d = Math.hypot(s.x - drag.p.x, s.z - drag.p.z);
        if (d <= s.length / 2 + 25 && d < bd) { bd = d; best = s.id; }
      }
      if (best < 0) {
        this.ctx.toast(t('eng.noBridgeHere'), 'warn');
        return;
      }
      this.ctx.issue({ type: 'prepareDemolition', site: best, unitIds: this.selectedEngineers(), blow: e.shiftKey });
      this.ctx.renderer.orderMarker(drag.p, '#e0563a');
      this.ctx.mode = { kind: 'normal' };
      return;
    }
    const st = w.transport;
    if (!st) return;
    if (m.station === null) {
      const near = st.stations.filter((s) => stationOwner(w, s) === me && Math.hypot(s.pos.x - drag.p.x, s.pos.z - drag.p.z) < 140).sort((p, q) => Math.hypot(p.pos.x - drag.p.x, p.pos.z - drag.p.z) - Math.hypot(q.pos.x - drag.p.x, q.pos.z - drag.p.z))[0];
      if (!near) this.ctx.toast(t('eng.noStationHere'), 'warn');
      else this.ctx.mode = { kind: 'engineer', tool: 'extend', station: near.id };
      return;
    }
    let best = -1;
    let bd = 220;
    w.objectives.forEach((o, i) => {
      const d = Math.hypot(o.pos.x - drag.p.x, o.pos.z - drag.p.z);
      if (o.owner === me && (o.kind === 'town' || o.kind === 'city') && d < Math.min(bd, o.radius + 40) && !st.stations.some((s) => s.placeIdx === i)) { bd = d; best = i; }
    });
    // (a town without a station, else a railhead where he clicked)
    this.ctx.issue(best >= 0 ? { type: 'extendRail', stationIdx: m.station, to: best } : { type: 'extendRail', stationIdx: m.station, to: -1, at: { x: drag.p.x, z: drag.p.z } });
    this.ctx.renderer.orderMarker(drag.p, '#d9c27a');
    this.ctx.mode = { kind: 'normal' };
  }

  /** The player's selected engineers (ids). */
  private selectedEngineers(): number[] {
    const w = this.ctx.match.world;
    const out: number[] = [];
    for (const id of this.ctx.renderer.units.selected) {
      const u = w.unitAlive(id);
      if (u && u.owner === this.ctx.playerId && u.def.arm === 'engineer') out.push(id);
    }
    return out;
  }

  /** Squadrons that are selected (no troops with them). */
  private wings(): number[] {
    return this.ctx.renderer.units.selected.size > 0 ? [] : [...this.ctx.renderer.planes.selected];
  }

  /** A right click with squadrons selected: at the enemy under it, else to that place (ui/airPanel.ts has the buttons). */
  private sendWings(wingIds: number[], ndc: THREE.Vector2): void {
    const w = this.ctx.match.world;
    const enemy = this.ctx.renderer.units.pick(ndc, this.ctx.renderer.rig.camera, 22, this.viewport(), (u) => w.isHostile(this.ctx.playerId, u.owner) && w.knows(this.ctx.playerId, u));
    const fighters = wingIds.every((id) => wingById(w, id)?.kind === 'fighter');
    // (an aircraft in the air before what stands under it: fighters meet it, or go with one of ours)
    const plane = this.ctx.renderer.planeAt(ndc, 20, (x) => inTheAir(x) && !wingIds.includes(x.wing) && (fighters || w.isHostile(this.ctx.playerId, x.owner)));
    if (plane) {
      this.ctx.issue({ type: 'wingOrder', wingIds, order: 'plane', planeId: plane.id });
      this.ctx.renderer.orderMarker({ x: plane.x, z: plane.z }, plane.owner === this.ctx.playerId ? '#7fb0d8' : '#e08050');
      return;
    }
    const own = fighters && !enemy ? this.ctx.renderer.units.pick(ndc, this.ctx.renderer.rig.camera, 22, this.viewport(), (u) => u.owner === this.ctx.playerId) : null;
    if (own) {
      this.ctx.issue({ type: 'wingOrder', wingIds, order: 'target', targetId: own.id });
      this.ctx.renderer.orderMarker(own.pos, '#7fb0d8');
      return;
    }
    const p = enemy ? enemy.pos : this.ctx.renderer.groundAt(ndc);
    if (!p) return;
    // (an airfield of ours: they belong there from now on)
    const base = enemy ? undefined : fieldsOf(w, this.ctx.playerId).find((b) => offField(b, p) <= 0);
    this.ctx.issue(base ? { type: 'wingOrder', wingIds, order: 'base', placeId: base.placeId } : enemy ? { type: 'wingOrder', wingIds, order: 'target', targetId: enemy.id } : { type: 'wingOrder', wingIds, order: 'go', pos: { x: p.x, z: p.z } });
    const looks = fighters || wingIds.every((id) => wingById(w, id)?.kind === 'recon');
    this.ctx.renderer.orderMarker(p, looks || base ? '#7fb0d8' : '#e08050');
  }

  private rightClick(e: MouseEvent): void {
    if (this.ctx.mode.kind === 'draw') {
      this.drawDrag = false;
      this.hud.draw.rightClick();
      return;
    }
    if (this.ctx.mode.kind !== 'normal') {
      this.ctx.mode = { kind: 'normal' };
      this.clearPreview();
      return;
    }
    const ids = [...this.ctx.renderer.units.selected];
    if (this.ctx.spectator) return;
    const ndc = this.ndc(e);
    const wings = this.wings();
    if (wings.length > 0) return this.sendWings(wings, ndc);
    if (ids.length === 0) return;
    const w = this.ctx.match.world;
    const enemy = this.ctx.renderer.units.pick(ndc, this.ctx.renderer.rig.camera, 22, this.viewport(), (u) => w.isHostile(this.ctx.playerId, u.owner) && w.knows(this.ctx.playerId, u));
    if (enemy) {
      this.ctx.issue({ type: 'focus', unitIds: ids, targetId: enemy.id });
      this.ctx.renderer.orderMarker(enemy.pos, '#a63f36');
      return;
    }
    const p = this.ctx.renderer.groundAt(ndc);
    if (!p) return;
    if (e.altKey) {
      // Stage E: hold here and face that way.
      this.ctx.issue({ type: 'unitOrder', unitIds: ids, order: 'face', pos: p });
      this.ctx.renderer.orderMarker(p, '#d9a640');
      return;
    }
    this.ctx.issue({ type: 'unitOrder', unitIds: ids, order: e.ctrlKey ? 'moveHold' : 'move', pos: p, queue: e.shiftKey });
    this.ctx.renderer.orderMarker(p, '#9fd08a');
  }

  private move(e: MouseEvent): void {
    this.lastPointer = this.ndc(e);
    if (this.panDrag) {
      const dx = e.clientX - this.panDrag.x;
      const dy = e.clientY - this.panDrag.y;
      this.panDrag = { x: e.clientX, y: e.clientY };
      const k = 1 / this.ctx.renderer.rig.zoom;
      this.ctx.renderer.rig.pan(-dx * k * 0.5, dy * k * 0.7);
      return;
    }
    if (this.ctx.mode.kind === 'draw') {
      if (this.drawDrag || e.target === this.canvas) this.hud.draw.move(this.ctx.renderer.groundAt(this.lastPointer), e.clientX, e.clientY, e.shiftKey);
      return;
    }
    if (this.ctx.mode.kind === 'directive' && (this.orderAt || e.target === this.canvas)) {
      const p = this.ctx.renderer.groundAt(this.lastPointer);
      const at = this.orderAt ?? p;
      if (at) this.previewOrder(at);
      return;
    }
    if (this.dragStart) {
      const x0 = Math.min(this.dragStart.x, e.clientX);
      const y0 = Math.min(this.dragStart.y, e.clientY);
      const w = Math.abs(e.clientX - this.dragStart.x);
      const hgt = Math.abs(e.clientY - this.dragStart.y);
      if (w > 4 || hgt > 4) {
        Object.assign(this.box.style, { display: 'block', left: `${x0}px`, top: `${y0}px`, width: `${w}px`, height: `${hgt}px` });
      }
    } else if (e.target === this.canvas) {
      const u = this.ctx.renderer.units.pick(this.lastPointer, this.ctx.renderer.rig.camera, 18, this.viewport(), () => true);
      this.ctx.renderer.units.hovered = u?.id ?? null;
    }
  }

  private up(e: MouseEvent): void {
    if (e.button === 1) {
      this.panDrag = null;
      return;
    }
    if (e.button === 0 && this.drawDrag) {
      this.drawDrag = false;
      this.hud.draw.release(this.ctx.renderer.groundAt(this.ndc(e)), e.shiftKey);
      return;
    }
    if (e.button === 0 && this.engDrag) {
      this.finishEngineer(e);
      return;
    }
    if (e.button === 0 && this.orderAt) {
      this.finishOrder(e);
      return;
    }
    if (e.button !== 0 || !this.dragStart) return;
    const start = this.dragStart;
    this.dragStart = null;
    this.box.style.display = 'none';
    const sel = this.ctx.renderer.units.selected;
    const additive = e.shiftKey;
    const dragged = Math.abs(e.clientX - start.x) > 4 || Math.abs(e.clientY - start.y) > 4;
    const cam = this.ctx.renderer.rig.camera;
    const wings = this.ctx.renderer.planes.selected;
    if (!additive) { sel.clear(); wings.clear(); }
    this.hud.selection.inspectEnemy = null;
    if (dragged) {
      const r = this.canvas.getBoundingClientRect();
      const a = new THREE.Vector2(((start.x - r.left) / r.width) * 2 - 1, -((start.y - r.top) / r.height) * 2 + 1);
      for (const u of this.ctx.renderer.units.inRect(a, this.ndc(e), cam, this.mine)) sel.add(u.id);
      // (a box over both takes the troops)
      if (sel.size === 0) for (const p of this.ctx.renderer.planesInBox(a, this.ndc(e), this.myPlane)) wings.add(p.wing);
      return;
    }
    // (what flies is over what stands below it)
    const plane = this.ctx.renderer.planeAt(this.ndc(e), 18, this.myPlane);
    if (plane) {
      sel.clear();
      if (additive && wings.has(plane.wing)) wings.delete(plane.wing);
      else wings.add(plane.wing);
      return;
    }
    const u = this.ctx.renderer.units.pick(this.ndc(e), cam, 20, this.viewport(), () => true);
    // 2.2 (logistics): a click on empty ground opens the town panel of the place under it (or closes it).
    const ground = u ? null : this.ctx.renderer.groundAt(this.ndc(e));
    // 6.0: a drawn defence line or attack arrow under the click is selected (Delete cancels it).
    this.hud.town.pickAt(this.hud.draw.pickAt(ground) ? null : ground);
    if (!u) return;
    if (this.mine(u)) {
      if (additive && sel.has(u.id)) sel.delete(u.id);
      else sel.add(u.id);
    } else {
      this.hud.selection.inspectEnemy = u.id;
    }
  }

  private wheel(e: WheelEvent): void {
    e.preventDefault();
    if (e.ctrlKey) {
      this.ctx.renderer.rig.setElevation(this.ctx.renderer.rig.elevationGoal - Math.sign(e.deltaY) * 3);
      return;
    }
    this.ctx.renderer.rig.zoomBy(e.deltaY > 0 ? 0.88 : 1.14);
  }

  private keydown(e: KeyboardEvent): void {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    const k = e.key.toLowerCase();
    this.keys.add(k);
    for (const fn of this.keyHandlers) if (fn(e, k)) return;
    const ids = [...this.ctx.renderer.units.selected];
    const wings = this.wings();
    const wing = wings.length > 0 && !this.ctx.spectator ? WING_KEYS[k] : undefined;
    if (wing) { this.ctx.issue({ type: 'wingOrder', wingIds: wings, order: wing }); return; }
    const rig = this.ctx.renderer.rig;
    switch (k) {
      case ' ':
        this.ctx.paused = !this.ctx.paused;
        e.preventDefault();
        break;
      case 'a':
        if (ids.length > 0 && !this.ctx.spectator) this.ctx.mode = { kind: 'attackMove' };
        break;
      case 'h':
        if (ids.length) this.ctx.issue({ type: 'unitOrder', unitIds: ids, order: 'hold' });
        break;
      case 'r':
        if (ids.length) this.ctx.issue({ type: 'unitOrder', unitIds: ids, order: 'retreat' });
        break;
      case 'g':
        if (ids.length) this.ctx.issue({ type: 'unitOrder', unitIds: ids, order: 'resume' });
        break;
      case 'q':
        rig.rotate(Math.PI / 8);
        break;
      case 'e':
        rig.rotate(-Math.PI / 8);
        break;
      case 'pageup':
        rig.setElevation(rig.elevationGoal + 5);
        break;
      case 'pagedown':
        rig.setElevation(rig.elevationGoal - 5);
        break;
      // Tab (overview), F (follow) and the other camera-mode keys: ui/cameraControls.ts.
      case 'i':
        if (!this.ctx.spectator) this.hud.engineering.toggle();
        break;
      case 'u':
        this.ctx.hudHidden = !this.ctx.hudHidden;
        break;
      case 'y':
        // 3.0 Upgrades panel.
        if (!this.ctx.spectator) this.hud.upgrades.toggle();
        break;
      case 'p':
        // 6.0 stage C: the pontoon tool; N: bridge demolition (ui/engineering.ts).
        if (!this.ctx.spectator) this.hud.engineering.pickTool('pontoon');
        break;
      case 'n':
        if (!this.ctx.spectator) this.hud.engineering.pickTool('demolish');
        break;
      case 'j':
        // 6.0 live battle report (spectators too).
        this.hud.report.toggle();
        break;
      case 'z': case 'x': case 'c': case 'b':
        if (!this.ctx.spectator) {
          this.clearPreview();
          this.hud.hq.pickDirective(DIRECTIVE_KEYS[k]);
        }
        break;
      case 'escape':
        if (this.ctx.mode.kind !== 'normal') {
          this.ctx.mode = { kind: 'normal' };
          this.clearPreview();
        }
        else if (this.ctx.renderer.units.selected.size > 0) this.ctx.renderer.units.selected.clear();
        else if (this.ctx.renderer.planes.selected.size > 0) this.ctx.renderer.planes.selected.clear();
        else this.onEscape?.();
        break;
      case '1': case '2': case '3': case '4': case '5': case '6': case '7': case '8': {
        // (6.0 battle groups: the keys count along the groups list, in the place of the fronts)
        if (!this.ctx.spectator) this.hud.groups.selectNth(Number(k) - 1); break;
      }
      default:
        break;
    }
  }

  onEscape: (() => void) | null = null;
  /** Extra key handlers run before the built-in keys (3.0 camera modes); true = consumed. */
  readonly keyHandlers: ((e: KeyboardEvent, key: string) => boolean)[] = [];

  /** Continuous keyboard panning; call each frame. */
  update(dt: number): void {
    if (this.previewOn && this.ctx.mode.kind !== 'directive') this.clearPreview();
    const rig = this.ctx.renderer.rig;
    const sp = (420 * dt) / rig.zoom;
    let right = 0;
    let fwd = 0;
    if (this.keys.has('w') || this.keys.has('arrowup')) fwd += sp;
    if (this.keys.has('s') || this.keys.has('arrowdown')) fwd -= sp;
    if (this.keys.has('d') || this.keys.has('arrowright')) right += sp;
    if (this.keys.has('arrowleft')) right -= sp;
    if (this.keys.has('a') && this.ctx.renderer.units.selected.size === 0) right -= sp;
    if (right !== 0 || fwd !== 0) rig.pan(right, fwd);
  }
}
