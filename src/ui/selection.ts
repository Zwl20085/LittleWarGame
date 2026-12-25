import { LEVELS } from '../sim/orderPriority';
import { bandName } from '../sim/unitIntent';
import { aliveMembers } from '../sim/formulas';
import { packRounds, roundsMax, type RoundKind } from '../sim/rounds';
import { tows } from '../sim/tow';
import type { Unit } from '../sim/types';
import type { World } from '../sim/world';
import type { GameContext } from './context';
import { h } from './dom';
import { natoSymbol, silhouette } from './icons';
import { t, unitName, unitShortName } from './i18n';
import { COMMAND6_AB } from '../sim/groups/contracts';
import { bodyLabel, bodyOrder, factionLabel } from './labels';
import { unitUpgradeNames } from './upgrades';

const isCommander = (w: World, u: Unit): boolean => u.def.id === w.data.rules.command.commander_unit;

/** Right detail panel — layer 2, only while something is selected (VISUAL_UX §4.2). */
export class SelectionPanel {
  readonly el: HTMLElement;
  private sig = '';
  inspectEnemy: number | null = null;

  constructor(private readonly ctx: GameContext) {
    this.el = h('aside', { class: 'right panel paper-stack', 'aria-live': 'polite' });
    this.el.style.display = 'none';
  }

  relabel(): void {
    this.sig = '';
  }

  private meter(label: string, v: number, max: number, cls = ''): HTMLElement {
    const frac = Math.max(0, Math.min(1, v / max));
    return h('div', { class: 'meter' }, h('span', { class: 'lbl' }, label),
      h('div', { class: `bar ${cls}` }, h('div', { class: 'fill', style: `transform:scaleX(${frac})` })),
      h('span', { class: 'num small' }, String(Math.round(v))));
  }

  /** 6.0 stage E (sim/rounds.ts): grenades and rockets left, one pip a round for one squad, sums for several; nothing for units that carry none. */
  private rounds(units: Unit[]): HTMLElement[] {
    const row = (kind: RoundKind, label: string, left: (u: Unit) => number): HTMLElement | null => {
      const max = units.reduce((n, u) => n + roundsMax(u, kind), 0);
      if (max === 0) return null;
      const have = units.reduce((n, u) => n + (roundsMax(u, kind) > 0 ? left(u) : 0), 0);
      const held = kind === 'rockets' && units.every((u) => !u.launcher || u.holdRockets) ? ` · ${t('sel.rocketsHeld')}` : '';
      const pips = units.length === 1 ? h('span', { class: 'pips', 'aria-hidden': 'true' }, '●'.repeat(have) + '○'.repeat(Math.max(0, max - have))) : null;
      return h('div', { class: 'kv' }, h('span', {}, label), h('b', {}, pips, ` ${have}/${max}${held}`));
    };
    return [row('grenades', t('sel.grenades'), (u) => u.nades), row('rockets', t('sel.rockets'), (u) => u.rockets)].filter((e): e is HTMLElement => e !== null);
  }

  private moraleText(u: Unit): string {
    if (u.routing) return t('morale.routing');
    if (u.moraleState !== 'normal') return t(`morale.${u.moraleState}`);
    if (u.wavering) return t('morale.wavering');
    return t('morale.normal');
  }

  refresh(): void {
    const w = this.ctx.match.world;
    const sel = [...this.ctx.renderer.units.selected].map((id) => w.unitAlive(id)).filter((u): u is Unit => !!u);
    const enemy = this.inspectEnemy !== null ? w.unitAlive(this.inspectEnemy) : null;
    if (sel.length === 0 && !enemy) {
      this.el.style.display = 'none';
      this.sig = '';
      return;
    }
    this.el.style.display = '';
    const units = sel.length > 0 ? sel : [enemy!];
    const sig = JSON.stringify(units.map((u) => [u.id, u.upg, Math.round(u.hp), Math.round(u.morale), Math.round(u.suppression), Math.round(u.ammo * 20), u.status, u.setup, u.manual?.type, u.supplied, u.supplyMark, u.orderView ? u.orderView.band + 1000 * u.orderView.level + u.orderView.mission * 1e5 + u.orderView.own * 0.1 : 0, COMMAND6_AB.on ? [bodyLabel(this.ctx.match.world, u), bodyOrder(this.ctx.match.world, u)] : 0, u.routing, u.moraleState, packRounds(u) + (u.noTow ? 1024 : 0)]));
    if (sig === this.sig) return;
    this.sig = sig;
    this.el.innerHTML = '';
    if (units.length === 1) this.single(units[0], sel.length === 0);
    else this.multi(units);
    if (sel.length > 0 && !this.ctx.spectator) this.commands();
  }

  private single(u: Unit, enemyView: boolean): void {
    const w = this.ctx.match.world;
    const maxHp = u.fixed ? 1400 : u.def.maxHp;
    const f = w.factions[u.owner];
    this.el.append(
      h('div', { class: 'sel-head' },
        h('div', { class: 'sel-badge', style: `--fc:${f.color}` }, natoSymbol(u.fixed ? 'mg' : u.def.id), h('span', { class: 'roman', style: `background:${f.color}` }, f.roman)),
        h('div', { class: 'sel-id' }, h('div', { class: 'title' }, unitName(u.fixed ? 'mg' : u.def.id)), h('div', { class: 'sub' }, enemyView ? t('sel.enemy') : factionLabel(w, u.owner)),
          isCommander(w, u) ? h('div', { class: 'sel-cmd' }, t(COMMAND6_AB.on ? 'sel.commanderOf6' : 'sel.commanderOf', { front: bodyLabel(w, u) })) : null)),
      h('div', { class: 'sel-sil' }, silhouette(u.fixed ? 'mg' : u.def.id)),
      this.meter(`${t('sel.hp')} ${u.def.kind === 'vehicle' ? '' : `(${aliveMembers(u.def, u.hp, maxHp)}/${u.def.memberCount})`}`, u.hp, maxHp, u.hp < maxHp * 0.3 ? 'danger' : ''),
      this.meter(t('sel.morale'), u.morale, 100, u.morale < 40 ? 'danger' : ''),
      this.meter(t('sel.supp'), u.suppression, 100, 'supp'),
      this.meter(t('sel.ammo'), u.ammo * 100, 100, u.ammo < 0.3 ? 'danger' : ''),
      ...this.rounds([u]),
      h('div', { class: 'kv' }, h('span', {}, t('sel.morale')), h('b', {}, this.moraleText(u))),
    );
    // 3.0: upgrades this unit has been fitted with.
    if (u.upg) this.el.append(h('div', { class: 'kv' }, h('span', {}, t('upg.card')), h('b', { class: 'upg-tags' }, unitUpgradeNames(u).join(' · '))));
    if (enemyView) return;
    this.el.append(h('div', { class: 'kv' }, h('span', {}, t('sel.supply')), h('b', {}, `${t(`sel.supplyState.${(u.supplyMark ?? 0) & 3}`)}${u.supplied ? '' : ` · ${t('sel.noConvoy')}`}`)));
    // Command priority (orderPriority.ts): who commands it now, at what level, since when, and from whom it was taken.
    const ov = u.orderView ?? (u.manual ? { band: 100, level: 1, mission: -1, since: -1, from: 0, own: 1 } : null);
    // (6.0 battle groups: a unit nobody took out of its group stands under its group's task)
    const via = !ov || ov.band === 0 ? bodyOrder(w, u) : null;
    if (via) this.el.append(h('div', { class: 'kv' }, h('span', {}, t('prio.order')), h('b', {}, `${via.who} · ${via.task} · ${t(`prio.${LEVELS[via.level] ?? 'normal'}`)}`)));
    else if (ov) {
      const who = t(`prio.band.${bandName(ov.band)}`) + (ov.mission >= 0 ? ` #${ov.mission}` : '');
      const since = ov.since >= 0 ? ` · ${t('prio.since', { s: Math.max(0, Math.round(this.ctx.match.world.time - ov.since)) })}` : '';
      const from = ov.from > 0 ? ` · ${t('prio.from', { who: t(`prio.band.${bandName(ov.from)}`) })}` : '';
      this.el.append(h('div', { class: 'kv' }, h('span', {}, t('prio.order')), h('b', {}, `${who} · ${t(`prio.${LEVELS[ov.level] ?? 'normal'}`)}${since}${from}`)));
    }
    if (u.def.setupSeconds > 0) this.el.append(h('div', { class: 'kv' }, h('span', {}, '⚙'), h('b', {}, t(`sel.setup.${u.setup}`))));
    this.el.append(
      h('div', { class: 'kv' }, h('span', {}, t('sel.mode')), h('b', { class: u.manual ? 'manual' : '' }, u.manual ? t('sel.manual') : t('sel.auto'))),
      h('div', { class: 'kv' }, h('span', {}, t(COMMAND6_AB.on ? 'sel.group' : 'sel.front')), h('b', {}, bodyLabel(w, u))),
      h('div', { class: 'status' }, u.status ? t(u.status) : '—'),
    );
  }

  private multi(units: Unit[]): void {
    const counts = new Map<string, number>();
    for (const u of units) counts.set(u.def.id, (counts.get(u.def.id) ?? 0) + 1);
    const lowest = Math.min(...units.map((u) => u.morale));
    const unsupplied = units.filter((u) => ((u.supplyMark ?? 0) & 3) === 2).length; // (B4: cut off, by the supply state)
    this.el.append(
      h('div', { class: 'title stencil-head' }, t('sel.multi', { n: units.length })),
      h('div', { class: 'chips' }, ...[...counts].map(([id, n]) => h('span', { class: 'chip' }, natoSymbol(id), `${unitShortName(id)} ×${n}`))),
      ...this.rounds(units),
      h('div', { class: 'kv' }, h('span', {}, t('sel.lowestMorale')), h('b', {}, String(Math.round(lowest)))),
      h('div', { class: 'kv' }, h('span', {}, t('sel.unsupplied')), h('b', {}, String(unsupplied))),
    );
  }

  /** Squads with a launcher among those selected: keep the rockets, or let them be fired again. */
  private holdButton(ids: number[]): HTMLElement[] {
    const w = this.ctx.match.world;
    const own = ids.map((id) => w.unitAlive(id)).filter((u): u is Unit => !!u && u.launcher);
    if (own.length === 0) return [];
    const on = !own.every((u) => u.holdRockets);
    return [h('button', { class: 'btn', onclick: () => this.ctx.issue({ type: 'holdRockets', unitIds: own.map((u) => u.id), on }) }, t(on ? 'cmd.holdRockets' : 'cmd.freeRockets'))];
  }

  /** Towed guns among those selected: forbid the truck, or allow it again. */
  private towButton(ids: number[]): HTMLElement[] {
    const w = this.ctx.match.world;
    const guns = ids.map((id) => w.unitAlive(id)).filter((u): u is Unit => !!u && u.owner === this.ctx.playerId && tows(u));
    if (guns.length === 0) return [];
    const on = !guns.every((u) => u.noTow);
    return [h('button', { class: 'btn', onclick: () => this.ctx.issue({ type: 'holdTow', unitIds: guns.map((u) => u.id), on }) }, t(on ? 'cmd.holdTow' : 'cmd.freeTow'))];
  }

  private commands(): void {
    const ids = [...this.ctx.renderer.units.selected];
    const order = (o: 'hold' | 'retreat' | 'resume'): void => this.ctx.issue({ type: 'unitOrder', unitIds: ids, order: o });
    this.el.append(
      h('div', { class: 'btn-grid cmds' },
        h('button', { class: 'btn', onclick: () => (this.ctx.mode = { kind: 'attackMove' }) }, t('cmd.attackMove')),
        h('button', { class: 'btn', onclick: () => order('hold') }, t('cmd.hold')),
        h('button', { class: 'btn danger', onclick: () => order('retreat') }, t('cmd.retreat')),
        h('button', { class: 'btn primary', onclick: () => order('resume') }, t('cmd.resume'))),
      ...this.holdButton(ids),
      ...this.towButton(ids),
      h('div', { class: 'hint' }, t('cmd.hint')),
    );
  }
}
