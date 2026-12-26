import { playerTasksOf } from '../sim/commands/groups';
import { establishmentOf, groupsOf, registerOf } from '../sim/groups/battleGroups';
import type { BattleGroup, GroupTaskKind } from '../sim/groups/contracts';
import { raidersDo } from '../sim/groups/raidInput';
import type { World } from '../sim/world';
import type { GameContext } from './context';
import { fmtTime, h, PressGuard } from './dom';
import { lang, t } from './i18n';
import { groupLabel as groupName, pincerSign } from './labels';

export { groupLabel as groupName } from './labels';

/** The parts of the list, in this order: the player's own commands, then the HQ's by task; `none` last. */
/**
 * The sections of the list, in their order: the player's own commands, every kind of task, and the groups without a
 * task. The record is over GroupTaskKind, so a new kind does not compile until it has its place; a kind the list does
 * not know at run time goes under `none`: EVERY group is in a section (15 of 17 were in none at the start of a game on
 * the generated map: their task was `take`, which had no section).
 */
const ORDER: Record<GroupTaskKind | 'own' | 'none', number> = { own: 0, attack: 1, exploit: 2, breakout: 3, take: 4, raid: 5, pin: 6, hold: 7, block: 8, screen: 9, garrison: 10, support: 11, reserve: 12, withdraw: 13, none: 14 };
export const SECTIONS = (Object.keys(ORDER) as (keyof typeof ORDER)[]).sort((a, b) => ORDER[a] - ORDER[b]);
export const sectionOf = (g: Pick<BattleGroup, 'task'>): string => (g.task?.byPlayer ? 'own' : g.task && g.task.kind in ORDER ? g.task.kind : 'none');

/** The side's commanders: how many of how many, and the seconds until the next one comes (null: nobody is missing; 0 or less: his time is up, he waits for his price). Null: no commanders in this war. */
export function staffLine(world: World, side: number): { n: number; all: number; due: number | null } | null {
  const f = world.factions[side];
  const staff = f && registerOf(f).staff;
  if (!staff) return null;
  const next = staff.due.length > 0 ? Math.min(...staff.due) : null;
  return { n: staff.seen, all: staff.seen + staff.due.length, due: next === null ? null : Math.ceil(next - world.time) };
}

/**
 * 6.0 battle groups, the player's side (docs/ARCHITECTURE_6.md section 5): the list of his groups with strength, state
 * and task; a click selects the group (its units, the camera); the task buttons then wait for a place on the map
 * (ui/input.ts, mode `groupTask`).
 */
export class GroupsPanel {
  readonly el: HTMLElement;
  private sig = '';
  private readonly guard: PressGuard;
  /** The group the player has selected (null: none). */
  selected: number | null = null;
  /** Parts the player folded or unfolded himself (default: only his own commands are open). */
  private readonly open = new Map<string, boolean>();

  constructor(private readonly ctx: GameContext) {
    // (double-click a row: the camera follows that group; rows are rebuilt, so the list listens)
    this.el = h('div', { class: 'groups-panel panel', ondblclick: (e: Event) => {
      const at = (e.target as HTMLElement | null)?.closest?.('[data-group]')?.getAttribute('data-group');
      if (at !== null && at !== undefined) this.ctx.camera?.followGroup(Number(at));
    } });
    this.el.style.display = 'none';
    this.guard = new PressGuard(this.el);
  }

  /** The group just opened is to be scrolled to the top of the list at the next drawing (its buttons and facts are below its row). */
  private reveal = false;

  /** Groups seen with a commander (so that 'no commander' is said only of a group that lost one). */
  private readonly led = new Set<number>();

  dispose(): void { this.guard.dispose(); }

  private select(g: BattleGroup): void {
    this.selected = g.id;
    this.ctx.selectedGroup = g.id;
    const sel = this.ctx.renderer.units.selected;
    sel.clear();
    for (const id of g.members) sel.add(id);
    this.ctx.renderer.rig.lookAt(g.centre.x, g.centre.z);
    this.sig = '';
    this.reveal = true;
  }

  /** The player's groups in the order of the list (his own commands first, then by task): the number keys count along it. */
  private ordered(): BattleGroup[] {
    const gs = groupsOf(this.ctx.match.world, this.ctx.playerId);
    return SECTIONS.flatMap((key) => gs.filter((g) => sectionOf(g) === key));
  }

  /** Number keys 1 to 8 (ui/input.ts, in the place of the fronts' keys): select the nth group of the list; the same key again lets it go. */
  selectNth(n: number): void {
    const g = this.ordered()[n];
    if (!g) return;
    if (this.selected === g.id) { this.selected = null; this.ctx.selectedGroup = null; this.ctx.renderer.units.selected.clear(); this.sig = ''; return; }
    this.select(g);
  }

  /** The map mark of the selected group: a ring round its units and the outline of its task area. */
  private mark(gs: readonly BattleGroup[]): void {
    const g = this.selected === null ? undefined : gs.find((x) => x.id === this.selected);
    if (!g) { this.ctx.renderer.groupMark.set(null); return; }
    const w = this.ctx.match.world;
    // (the ring goes round the body: four in five of its members, so that one straggler does not blow it up)
    const ds: number[] = [];
    for (const id of g.members) { const u = w.units.get(id); if (u) ds.push(Math.hypot(u.pos.x - g.centre.x, u.pos.z - g.centre.z)); }
    ds.sort((x, y) => x - y);
    const r = Math.max(60, (ds[Math.floor((ds.length - 1) * 0.8)] ?? 0) + 30);
    this.ctx.renderer.groupMark.set({ label: groupName(g), centre: g.centre, r, area: g.task?.area ?? null, color: g.task?.byPlayer ? '#ffd76a' : '#f1e6c8' });
  }

  refresh(): void {
    if (this.ctx.spectator) { this.el.style.display = 'none'; this.ctx.renderer.groupMark.set(null); this.ctx.renderer.groupMark.setNames([]); return; }
    this.el.style.display = '';
    const w = this.ctx.match.world;
    const gs = groupsOf(w, this.ctx.playerId);
    if (this.selected !== null && !gs.some((g) => g.id === this.selected)) this.selected = null;
    this.ctx.selectedGroup = this.selected;
    this.mark(gs);
    // every group's name for the far view (render/groupMark.ts keeps them few): the player's own commands first, then those in a fight
    const rank = (g: BattleGroup): number => (g.task?.byPlayer ? 0 : g.state === 'engaged' || g.state === 'blocked' || g.state === 'cut' ? 1 : g.task ? 2 : 3);
    const pincer = pincerSign(w.factions[this.ctx.playerId]); // (first, so that no group's plate takes its place)
    this.ctx.renderer.groupMark.setNames([...(pincer ? [{ ...pincer, color: '#ff8a6a' }] : []), ...gs.filter((g) => g.members.length > 0 && g.id !== this.selected).sort((a, b) => rank(a) - rank(b) || a.id - b.id)
      .map((g) => ({ label: groupName(g), at: g.centre, color: g.task?.byPlayer ? '#ffd76a' : rank(g) === 1 ? '#ffb38a' : '#f1e6c8' }))]);
    const m = this.ctx.mode;
    const picking = m.kind === 'groupTask' ? `${m.groupId}:${m.task}` : '';
    const sel = this.selected !== null ? gs.find((g) => g.id === this.selected) : undefined;
    for (const g of gs) if (g.commanderId !== undefined) this.led.add(g.id);
    const staff = staffLine(w, this.ctx.playerId);
    const sig = JSON.stringify([staff, sel ? this.facts(sel) : '', lang(), this.selected, picking, [...this.open], gs.map((g) => [g.id, g.members.length, Math.round(g.strength * 20), g.state, g.reason, raidersDo(w, g), g.task?.id, g.task?.revision, g.task?.kind, g.task?.byPlayer])]);
    if (sig === this.sig || this.guard.held) return;
    this.sig = sig;
    this.el.innerHTML = '';
    this.el.append(h('div', { class: 'title small' }, t('group.title'), h('span', { class: 'num draw-n' }, String(gs.length))));
    if (staff) {
      const { n, all, due } = staff;
      this.el.append(h('div', { class: `small num ${due === null ? '' : 'draw-warn'}` }, due === null ? t('group.staff', { n, all }) : due <= 0 ? t('group.staffPay', { n, all }) : t('group.staffDue', { n, all, t: fmtTime(due) })));
    }
    if (gs.length === 0) this.el.append(h('div', { class: 'small' }, t('group.none')));
    // by task: the player's own commands first (open), then what the HQ gave, each part folded with its count
    const parts = new Map<string, BattleGroup[]>();
    for (const g of gs) {
      const key = sectionOf(g);
      const l = parts.get(key);
      if (l) l.push(g);
      else parts.set(key, [g]);
    }
    for (const key of SECTIONS) {
      const list = parts.get(key);
      if (!list) continue;
      const open = this.open.get(key) ?? key === 'own';
      // (the part with the selected group is shown whatever its fold: a group whose task changes does not vanish from sight)
      const shown = open || list.some((g) => g.id === this.selected);
      this.el.append(h('div', { class: `grp-sec ${shown ? 'open' : ''}`, onclick: () => { this.open.set(key, !open); this.sig = ''; } },
        h('span', { class: 'grp-fold' }, shown ? '▾' : '▸'), h('span', { class: 'grp-sec-name' }, t(key === 'own' ? 'group.sec.own' : `group.task.${key}`)), h('span', { class: 'num draw-n' }, String(list.length))));
      if (!shown) continue;
      for (const g of list) this.row(g, picking);
    }
    if (this.reveal) {
      this.reveal = false;
      const at = this.el.querySelector<HTMLElement>('.grp-row.on');
      if (at) this.el.scrollTop += at.getBoundingClientRect().top - this.el.getBoundingClientRect().top;
    }
  }

  private row(g: BattleGroup, picking: string): void {
    const raid = raidersDo(this.ctx.match.world, g);
    const on = g.id === this.selected;
    this.el.append(h('div', { class: `draw-row grp-row ${on ? 'on' : ''}`, 'data-group': g.id, onclick: () => this.select(g) },
      h('span', { class: 'dr-name' }, `${groupName(g)} · ${g.members.length}`),
      h('span', { class: 'dr-bar' }, h('i', { style: `width:${Math.round(Math.min(1, g.strength) * 100)}%` })),
      h('span', { class: 'dr-state', title: g.reason ? t(g.reason) : '' }, raid ? t(`group.raid.${raid}`) : `${t(`group.state.${g.state}`)} · ${g.task ? t(`group.task.${g.task.kind}`) + (g.task.byPlayer ? ' ★' : '') : t('group.task.none')}`)));
    if (!on) return;
    this.el.append(h('div', { class: 'row grp-btns' },
      ...(playerTasksOf(g.kind).length === 0 ? [h('span', { class: 'small' }, t('group.fixed'))] : []),
      ...playerTasksOf(g.kind).map((k) => h('button', { class: `btn dr-btn ${picking === `${g.id}:${k}` ? 'on' : ''}`, title: t(g.kind === 'artillery' && (k === 'attack' || k === 'hold') ? 'group.taskTipGuns' : 'group.taskTip'), onclick: (e: Event) => { e.stopPropagation(); this.ctx.mode = picking === `${g.id}:${k}` ? { kind: 'normal' } : { kind: 'groupTask', groupId: g.id, task: k }; this.sig = ''; } }, t(`group.task.${k}`))),
      h('button', { class: 'btn dr-btn', title: t('group.freeTip'), disabled: !g.task?.byPlayer, onclick: (e: Event) => { e.stopPropagation(); this.ctx.issue({ type: 'groupTask', groupId: g.id, task: 'none' }); this.sig = ''; } }, t('group.free'))));
    // (what the old front card showed and the list did not: the way to the task's place, and the commander)
    const w = this.ctx.match.world;
    const c = g.commanderId !== undefined && g.commanderId !== null ? w.unitAlive(g.commanderId) : null;
    const area = g.task?.area;
    // (the commander's line only for a group that HAS one or has lost the one it had: the side has a few, by design)
    if (c) this.led.add(g.id);
    const lost = !c && this.led.has(g.id);
    // (the side has a few commanders, each with the group where it counts; one who fell is replaced at the earliest `due`)
    const due = registerOf(w.factions[this.ctx.playerId]).staff?.due.slice().sort((p, q) => p - q)[0];
    this.el.append(h('div', { class: 'row grp-btns' },
      h('button', { class: 'btn dr-btn', disabled: !area, onclick: (e: Event) => { e.stopPropagation(); if (area) this.ctx.renderer.rig.lookAt((area.a.x + area.b.x) / 2, (area.a.z + area.b.z) / 2); } }, t('group.gotoTask')),
      h('span', { class: 'small' }, `${t('group.size', { n: g.members.length, full: establishmentOf(g.kind) })}${c ? ` · ${t('group.commander', { hp: Math.round((c.hp / c.def.maxHp) * 100) })}` : lost ? ` · ${due !== undefined ? t('group.commanderDue', { t: fmtTime(Math.max(0, due - w.time)) }) : t('group.noCommander')}` : ''}`)));
    const facts = this.facts(g);
    if (g.reason || facts) this.el.append(h('div', { class: 'small' }, `${g.reason ? t(g.reason) : ''}${facts}`));
  }

  /**
   * Facts of the group for its reason line, counted in the worker (sim/groups/groupFacts.ts): its members in place of those
   * with an order, how long it has been in its state, and its strip against what its squads fill when the strip is longer.
   */
  private facts(g: BattleGroup): string {
    const x = g.facts;
    const out: string[] = [];
    if (x && x.n > 0) out.push(`${x.at}/${x.n}`);
    out.push(fmtTime(Math.max(0, this.ctx.match.world.time - g.stateAt)));
    if (x?.strip !== undefined && x.fill !== undefined && x.strip > x.fill) out.push(t('group.stretched', { strip: Math.round(x.strip), fill: Math.round(x.fill) }));
    return ` ${out.join(' · ')}`;
  }
}
