import { LEVELS } from '../sim/orderPriority';
import { shipCapacity } from '../sim/naval/seaSupply';
import { wingsFor } from '../sim/air';
import { groupOf } from '../sim/groups/battleGroups';
import { isMerchant, isSupplyShip, isTroopShip, isWarship, hasTubes, loadsOf } from '../sim/naval/ships';
import { aliveMembers } from '../sim/formulas';
import { packRounds, roundsMax, type RoundKind } from '../sim/rounds';
import { tows } from '../sim/tow';
import type { Unit } from '../sim/types';
import type { World } from '../sim/world';
import { wingCard, wingSig } from './airPanel';
import type { GameContext } from './context';
import { h } from './dom';
import { natoSymbol, silhouette } from './icons';
import { t, unitName, unitShortName } from './i18n';
import { bodyLabel, bodyOrder, factionLabel, objectiveLabel } from './labels';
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
    const air = this.ctx.renderer.planes.selected;
    for (const id of [...air]) if (sel.length > 0 || !wingsFor(w, this.ctx.playerId).some((g) => g.id === id)) air.delete(id);
    if (air.size > 0) {
      const wings = wingsFor(w, this.ctx.playerId).filter((g) => air.has(g.id));
      const sig = JSON.stringify(wings.map((g) => wingSig(w, g)));
      this.el.style.display = '';
      if (sig === this.sig) return;
      this.sig = sig;
      this.el.innerHTML = '';
      this.el.append(...wingCard(w, wings, this.ctx));
      return;
    }
    if (sel.length === 0 && !enemy) {
      this.el.style.display = 'none';
      this.sig = '';
      return;
    }
    this.el.style.display = '';
    const units = sel.length > 0 ? sel : [enemy!];
    const sig = JSON.stringify(units.map((u) => [u.id, u.upg, Math.round(u.hp), Math.round(u.morale), Math.round(u.suppression), Math.round(u.ammo * 20), u.status, u.ship ? [Math.round(u.ship.sp), u.ship.aboard.length, u.ship.player, u.ship.task.kind] : 0, u.setup, u.manual?.type, u.supplied, u.supplyMark, u.orderLevel, [bodyLabel(this.ctx.match.world, u), bodyOrder(this.ctx.match.world, u), groupOf(w, u)?.sea?.stage, groupOf(w, u)?.sea?.held], u.routing, u.moraleState, packRounds(u) + (u.noTow ? 1024 : 0)]));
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
          isCommander(w, u) ? h('div', { class: 'sel-cmd' }, t('sel.commanderOf6', { front: bodyLabel(w, u) })) : null)),
      h('div', { class: 'sel-sil' }, silhouette(u.fixed ? 'mg' : u.def.id)),
      this.meter(`${t('sel.hp')} ${u.def.kind === 'vehicle' ? '' : `(${aliveMembers(u.def, u.hp, maxHp)}/${u.def.memberCount})`}`, u.hp, maxHp, u.hp < maxHp * 0.3 ? 'danger' : ''),
      ...(u.ship ? [] : [this.meter(t('sel.morale'), u.morale, 100, u.morale < 40 ? 'danger' : ''), this.meter(t('sel.supp'), u.suppression, 100, 'supp')]),
      ...(u.ship && !isWarship(u) ? [] : [this.meter(t('sel.ammo'), u.ammo * 100, 100, u.ammo < 0.3 ? 'danger' : '')]),
      ...this.rounds([u]),
      ...(u.ship ? [] : [h('div', { class: 'kv' }, h('span', {}, t('sel.morale')), h('b', {}, this.moraleText(u)))]),
    );
    if (u.ship) {
      this.ship(u, enemyView);
      return;
    }
    // 3.0: upgrades this unit has been fitted with.
    if (u.upg) this.el.append(h('div', { class: 'kv' }, h('span', {}, t('upg.card')), h('b', { class: 'upg-tags' }, unitUpgradeNames(u).join(' · '))));
    if (enemyView) return;
    this.el.append(h('div', { class: 'kv' }, h('span', {}, t('sel.supply')), h('b', {}, `${t(`sel.supplyState.${(u.supplyMark ?? 0) & 3}`)}${u.supplied ? '' : ` · ${t('sel.noConvoy')}`}`)));
    // Command priority (orderPriority.ts): who commands it now (the player directly, else its battle group's task), and at what level.
    const via = u.manual ? null : bodyOrder(w, u);
    const order = u.manual ? `${t('prio.band.player')} · ${t(`prio.${u.orderLevel ?? 'normal'}`)}` : via ? `${via.who} · ${via.task} · ${t(`prio.${LEVELS[via.level] ?? 'normal'}`)}` : '';
    if (order) this.el.append(h('div', { class: 'kv' }, h('span', {}, t('prio.order')), h('b', {}, order)));
    if (u.def.setupSeconds > 0) this.el.append(h('div', { class: 'kv' }, h('span', {}, '⚙'), h('b', {}, t(`sel.setup.${u.setup}`))));
    this.el.append(
      h('div', { class: 'kv' }, h('span', {}, t('sel.mode')), h('b', { class: u.manual ? 'manual' : '' }, u.manual ? t('sel.manual') : t('sel.auto'))),
      h('div', { class: 'kv' }, h('span', {}, t('sel.group')), h('b', {}, bodyLabel(w, u))),
      h('div', { class: 'status' }, u.status ? t(u.status) : '—'),
    );
  }

  /** A ship: what it carries, what it is doing and on whose word. */
  private ship(u: Unit, enemyView: boolean): void {
    if (enemyView) return;
    const w = this.ctx.match.world;
    const s = u.ship!;
    const kv = (label: string, v: string, cls = ''): HTMLElement => h('div', { class: 'kv' }, h('span', {}, label), h('b', { class: cls }, v));
    if (isSupplyShip(u)) this.el.append(this.meter(t('ship.cargo'), s.sp, shipCapacity(w)), kv(t('ship.trucks'), String(s.aboard.length)));
    if (hasTubes(u)) this.el.append(kv(t('ship.fish'), `${s.fish} / ${loadsOf(u)}`));
    if (isTroopShip(u)) this.el.append(kv(t('ship.men'), String(s.aboard.length)));
    if (s.task.kind === 'trade') this.el.append(this.meter(t('ship.goods'), s.task.left * 100, 100));
    const to = s.task.kind === 'haul' ? s.task.dest : s.task.kind === 'port' || s.task.kind === 'unload' || s.task.kind === 'blockade' || s.task.kind === 'trade' ? s.task.place : s.task.kind === 'load' ? s.task.dest : null;
    if (to) this.el.append(kv(t('ship.to'), objectiveLabel(w, to)));
    this.el.append(kv(t('sel.mode'), t(s.player ? 'ship.player' : 'ship.auto'), s.player ? 'manual' : ''), h('div', { class: 'status' }, u.status ? t(u.status) : '—'));
  }

  private shipCommands(ids: number[], units: Unit[]): void {
    if (units.every(isMerchant)) {
      this.el.append(h('div', { class: 'hint' }, t('ship.merchant')));
      return;
    }
    const order = (o: 'hold' | 'retreat' | 'resume'): void => this.ctx.issue({ type: 'unitOrder', unitIds: ids, order: o });
    this.el.append(
      h('div', { class: 'btn-grid cmds' },
        h('button', { class: 'btn', onclick: () => order('hold') }, t('ship.stop')),
        h('button', { class: 'btn', onclick: () => order('retreat') }, t('ship.home')),
        h('button', { class: 'btn primary', onclick: () => order('resume') }, t('ship.free'))),
      h('div', { class: 'hint' }, t(units.every(isSupplyShip) ? 'ship.hintSupply' : units.every(isTroopShip) ? 'ship.hintTroops' : 'ship.hintWar')));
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

  /** The battle group of those selected: send it over the sea, or call that off. */
  private landingButton(ids: number[]): HTMLElement[] {
    const w = this.ctx.match.world;
    if (!w.map.sea || !w.ships.some((u) => u.owner === this.ctx.playerId && u.hp > 0 && isTroopShip(u))) return [];
    const g = ids.map((id) => w.unitAlive(id)).map((u) => (u && u.owner === this.ctx.playerId ? groupOf(w, u) : null)).find((q) => q && (q.kind === 'infantry' || q.kind === 'armour'));
    if (!g) return [];
    const go = !g.sea || g.sea.stage === 'port' ? [h('button', { class: 'btn', onclick: () => (this.ctx.mode = { kind: 'landing' }) }, t('cmd.land'))] : [];
    if (!g.sea) return go;
    const off = g.sea.stage === 'gather' || g.sea.stage === 'sail';
    return [h('div', { class: 'kv' }, h('span', {}, t('sel.landing')), h('b', {}, t(g.sea.held && g.sea.stage === 'ashore' ? 'landing.held' : `landing.${g.sea.stage}`))), ...go,
      ...(off ? [h('button', { class: 'btn', onclick: () => this.ctx.issue({ type: 'callOffLanding', groupId: g.id }) }, t('landing.cancel'))] : [])];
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
    const chosen = ids.map((id) => this.ctx.match.world.unitAlive(id)).filter((u): u is Unit => !!u);
    if (chosen.length > 0 && chosen.every((u) => u.ship)) return this.shipCommands(ids, chosen);
    const order = (o: 'hold' | 'retreat' | 'resume'): void => this.ctx.issue({ type: 'unitOrder', unitIds: ids, order: o });
    this.el.append(
      h('div', { class: 'btn-grid cmds' },
        h('button', { class: 'btn', onclick: () => (this.ctx.mode = { kind: 'attackMove' }) }, t('cmd.attackMove')),
        h('button', { class: 'btn', onclick: () => order('hold') }, t('cmd.hold')),
        h('button', { class: 'btn danger', onclick: () => order('retreat') }, t('cmd.retreat')),
        h('button', { class: 'btn primary', onclick: () => order('resume') }, t('cmd.resume'))),
      ...this.holdButton(ids),
      ...this.towButton(ids),
      ...this.landingButton(ids),
      h('div', { class: 'hint' }, t('cmd.hint')),
    );
  }
}
