import { shipFunded } from '../sim/naval/fleetPlan';
import { approach } from '../sim/naval/seaLink';
import { cargoWorth } from '../sim/naval/seaTrade';
import { BATTERY, harbourOf, homeWorks, navyOf, SHIP_TYPES } from '../sim/naval/ships';
import { placeContested, placeOwner } from '../sim/settlements';
import type { Place } from '../sim/types';
import type { GameContext } from './context';
import { h } from './dom';
import { t, unitName, unitShortName } from './i18n';
import { silhouette } from './icons';
import { objectiveLabel } from './labels';

const WISHES = ['auto', 'on', 'off'] as const;

/** What the port section of the town panel is built from: it is made anew when this changes. */
export function portSig(ctx: GameContext, p: Place): unknown {
  const w = ctx.match.world;
  if (!harbourOf(w, p.id)) return null;
  const f = w.factions[ctx.playerId];
  const n = f ? navyOf(f) : null;
  const o = n?.orders.find((q) => q.place === p.id);
  const lane = n?.lanes.find((l) => l.dest === p.id);
  return [o?.id ?? 0, n?.laneWish[p.id] ?? 'auto', lane ? [lane.link, lane.source] : null, SHIP_TYPES.map((id) => open(ctx, id))];
}

const open = (ctx: GameContext, id: string): boolean => ctx.match.world.time >= ctx.match.world.data.units.get(id)!.unlockSeconds;

/**
 * The port of an own town (sim/naval/ships.ts): the battery, the slip and what can be laid down on it, the sea lane that ends here. `span` / `bar`: text and
 * bars of the town panel that follow the war without a rebuild.
 */
export function portSection(ctx: GameContext, p: Place, mine: boolean, span: (read: () => string, cls: string) => HTMLElement, bar: (read: () => number, cls: string) => HTMLElement): HTMLElement | null {
  const w = ctx.match.world;
  if (!harbourOf(w, p.id)) return null;
  const now = (): Place => ctx.match.world.places.find((q) => q.id === p.id) ?? p;
  const sec = h('div', { class: 'tsec port' }, h('div', { class: 'tsec-h' }, `⚓ ${t('port.title')}`,
    span(() => { const q = now(); const b = q.battery; return b && homeWorks(q, placeOwner(ctx.match.world, q)) ? t('port.homeGuns') : b ? `${t('port.battery')} ${b.hp > 0 ? `${Math.round((100 * b.hp) / BATTERY.hp)}%` : t('port.batteryOut')}` : ''; }, 'small')));
  if (!mine) return sec;
  // Trade: what is on its way to this port, and what a cargo is worth.
  const cargo = cargoWorth(w);
  const trade = (): string => {
    const cur = ctx.match.world;
    const u = cur.ships.find((q) => q.owner === ctx.playerId && q.hp > 0 && q.ship?.task.kind === 'trade' && q.ship.task.place === p.id);
    return t(approach(cur, ctx.playerId, ctx.playerId, p.id) === 2 ? 'port.tradeShut' : !u ? 'port.tradeNext' : u.status === 'status.shipUnloading' ? 'port.tradeBerth' : 'port.tradeIn');
  };
  sec.append(h('div', { class: 'port-slip', title: t('port.tradeTip') }, h('span', {}, `${t('port.trade')} · ${t('port.cargoWorth', { p: Math.round(cargo.p), m: Math.round(cargo.m) })}`), span(trade, 'small')));
  const f = w.factions[ctx.playerId];
  const n = navyOf(f);
  const order = n.orders.find((o) => o.place === p.id);
  if (order) {
    const live = (): number => { const o = navyOf(ctx.match.world.factions[ctx.playerId]).orders.find((q) => q.id === order.id); return !o ? 1 : o.paid ? o.done / o.seconds : shipFunded(ctx.match.world, ctx.match.world.factions[ctx.playerId], o); };
    const paid = (): boolean => navyOf(ctx.match.world.factions[ctx.playerId]).orders.find((q) => q.id === order.id)?.paid ?? true;
    sec.append(h('div', { class: 'port-slip' }, h('span', {}, `${t('port.yard')} · ${unitShortName(order.unitId)}`), span(() => `${paid() ? '' : `${t('port.saving')} `}${Math.floor(live() * 100)}%`, 'small num'),
      h('button', { class: 'btn icon', title: t('port.cancel'), 'aria-label': t('port.cancel'), onclick: () => ctx.issue({ type: 'cancelShip', orderId: order.id }) }, '×')), bar(live, ''));
  }
  sec.append(h('div', { class: 'small' }, t('port.build')));
  const add = h('div', { class: 'tadd' });
  for (const id of SHIP_TYPES) {
    const d = w.data.units.get(id)!;
    const locked = w.time < d.unlockSeconds;
    add.append(h('button', {
      class: 'btn tship', disabled: !!order || placeContested(w, p) || locked, title: `${unitName(id)} · ${d.buildSeconds}s${locked ? ` · ${t('fail.LOCKED')}` : ''}`,
      onclick: () => ctx.issue({ type: 'buildShip', unitId: id, placeId: p.id }),
    }, silhouette(id), h('b', {}, unitShortName(id)), h('span', { class: 'small num' }, locked ? `${Math.ceil(d.unlockSeconds / 60)}′` : `${d.costP}P · ${d.costM}M`)));
  }
  sec.append(add);
  const lane = n.lanes.find((l) => l.dest === p.id);
  const wish = n.laneWish[p.id] ?? 'auto';
  sec.append(h('div', { class: 'port-slip', title: t('port.laneTip') }, h('span', {}, t('port.lane')),
    h('span', { class: `small ${lane && lane.link > 0 ? 'warn' : ''}` }, lane ? t('port.from', { state: t(`port.link.${lane.link}`), place: objectiveLabel(w, lane.source) }) : t('port.link.none'))),
  h('div', { class: 'tadd' }, ...WISHES.map((k) => h('button', { class: `btn tunit ${wish === k ? 'on' : ''}`, 'aria-pressed': String(wish === k), title: t('port.laneTip'), onclick: () => ctx.issue({ type: 'seaLane', placeId: p.id, wish: k === 'auto' ? null : k }) }, t(`port.lane.${k}`)))));
  return sec;
}
