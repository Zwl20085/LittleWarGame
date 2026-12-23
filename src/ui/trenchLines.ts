import { beltLines, beltStrength, type BeltLine } from '../sim/beltLines';
import { linePrice } from '../sim/beltPlan';
import { beltRules } from '../sim/beltTable';
import { HOME } from '../sim/homeguard';
import type { Faction } from '../sim/types';
import { dist } from '../sim/vec';
import type { World } from '../sim/world';
import type { GameContext } from './context';
import { h } from './dom';
import { t } from './i18n';
import { frontLabel } from './labels';

/** Shorter stretches are rifle pits, not lines worth a row (m). */
const MIN_LINE_M = 40;
/** The list is computed again after this much game time (s). */
const EVERY_S = 1;

/** Where a line is: the capital's own, else its nearest front. */
function placeOf(w: World, f: Faction, line: BeltLine): string {
  if (dist(line.mid, w.hqPos(f.id)) <= HOME.worksRadiusM + 100) return t('belt.capital');
  const near = [...f.fronts].sort((a, b) => dist(a.front, line.mid) - dist(b.front, line.mid) || a.id - b.id)[0];
  return near ? frontLabel(w, f.id, near.id) : t('zone.unheld');
}

/**
 * Supreme-HQ card section (5.2): the player's trench lines with their level, built-in weapons, sections in
 * work, and the order to raise the whole line by one level. Collapsed at first; renders only on change.
 */
export class TrenchLinesSection {
  readonly el: HTMLElement;
  private open = false;
  private sig = '';
  private nextAt = -1;

  constructor(private readonly ctx: GameContext) {
    this.el = h('div', { class: 'zones' });
  }

  relabel(): void {
    this.sig = '';
    this.nextAt = -1;
  }

  refresh(): void {
    const w = this.ctx.match.world;
    if (w.time < this.nextAt && this.nextAt - w.time <= EVERY_S) return;
    this.nextAt = w.time + EVERY_S;
    const f = w.factions[this.ctx.playerId];
    const lines = f && beltRules(w) ? beltLines(w, f.id).filter((l) => l.lengthM >= MIN_LINE_M) : [];
    const rows = this.open ? lines.map((l) => this.row(w, f, l)) : [];
    const sig = JSON.stringify([this.open, lines.length, rows.map((r) => r.sig)]);
    if (sig === this.sig) return;
    this.sig = sig;
    this.el.innerHTML = '';
    this.el.style.display = lines.length === 0 ? 'none' : '';
    if (lines.length === 0) return;
    this.el.append(h('button', {
      class: 'zones-head', 'aria-expanded': String(this.open),
      onclick: () => { this.open = !this.open; this.relabel(); this.refresh(); },
    }, h('span', { class: 'zh-caret', 'aria-hidden': 'true' }, this.open ? '▾' : '▸'), h('span', {}, t('belt.title')), h('span', { class: 'zh-n num' }, String(lines.length))));
    if (this.open) this.el.append(h('div', { class: 'zones-list' }, ...rows.map((r) => r.make())));
  }

  private row(w: World, f: Faction, line: BeltLine): { sig: unknown; make: () => HTMLElement } {
    const max = beltRules(w)!.levels.length;
    const s = beltStrength(w, f.id, line.a, line.b);
    const inWork = line.bays.filter((b) => b.upgrade).length;
    const ordered = line.bays.some((b) => (b.goal ?? 0) >= line.level);
    const price = line.level < max ? linePrice(w, line) : null;
    const place = placeOf(w, f, line);
    const works = (s.mgs + s.guns + s.silent > 0 ? t('belt.works', { mg: s.mgs, gun: s.guns }) + (s.silent > 0 ? t('belt.silent', { n: s.silent }) : '') : '') + (inWork > 0 ? ` ${t('belt.building', { n: inWork })}` : '');
    const tip = price ? t('belt.upTip', { level: line.level + 1, p: Math.round(price.p), m: Math.round(price.m) }) : t('belt.max');
    const label = t(price ? (ordered ? 'belt.ordered' : 'belt.up') : 'belt.max');
    const make = (): HTMLElement => h('div', { class: `zone-row ${price ? '' : 'done'}`, title: t(`belt.name${Math.min(4, line.level)}`), onclick: () => this.ctx.renderer.rig.lookAt(line.mid.x, line.mid.z) },
      h('span', { class: 'zr-id num' }, t('belt.level', { level: line.level })),
      h('span', { class: 'zr-front' }, `${place} · ${Math.round(line.lengthM)} m`),
      h('span', { class: 'zr-works num', title: t('belt.worksTip') }, works),
      h('button', {
        class: 'btn zr-cancel', title: tip, disabled: !price || ordered || this.ctx.spectator,
        onclick: (e: Event) => { e.stopPropagation(); this.ctx.issue({ type: 'upgradeLine', fortId: line.bays[0].id }); this.nextAt = -1; },
      }, label));
    return { sig: [line.id, line.level, place, Math.round(line.lengthM), works, tip, label], make };
  }
}
