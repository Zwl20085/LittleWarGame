/**
 * Skirmish setup sheet, laid over the live background: map and preview on the left, sides,
 * difficulty, intel, tactical configurations and spectate on the right, back / begin at the foot. Every field
 * of the 5.0 custom-battle dossier is here (same state, same MatchConfig).
 */
import { loadGameData } from '../../data';
import type { MapLand } from '../../sim/mapgen';
import type { TemplateChoice } from '../../sim/template';
import type { Difficulty, InfoMode } from '../../sim/types';
import { h } from '../dom';
import { t } from '../i18n';
import { templateText } from '../templateText';
import type { MapPreview } from './mapPreview';
import { randomSeed, SLOT_ROMAN, TEMPLATE_CHOICES, type MapSize, type SetupState } from './setupState';
import { mt } from './text';

export interface SetupActions {
  readonly get: () => SetupState;
  /** Replace the state; `rerender` false keeps focus inside text inputs. */
  readonly set: (s: SetupState, rerender?: boolean) => void;
  readonly start: () => void;
  readonly back: () => void;
}

type Opt = <T extends string | number>(label: string, value: T, cur: T, next: (v: T) => SetupState) => HTMLButtonElement;

function segOption(a: SetupActions): Opt {
  return (label, value, cur, next) => h('button', {
    class: `btn seg ${cur === value ? 'on' : ''}`, 'aria-pressed': String(cur === value), 'data-v': String(value),
    onclick: () => a.set(next(value)),
  }, label);
}

const field = (label: string, ...body: (HTMLElement | null)[]): HTMLElement =>
  h('div', { class: 'field' }, h('span', { class: 'lbl' }, label), ...body);

const rules = loadGameData().rules.templates;

function templateSelect(s: SetupState, i: number, label: string, a: SetupActions): HTMLSelectElement {
  const cur = s.templates[i] ?? 'random';
  const tip = (c: TemplateChoice): string => (c === 'random' ? t('setup.templatesTip') : templateText(rules, c));
  const sel = h('select', { class: 'sel', 'aria-label': label, title: tip(cur), onchange: () => {
    const v = TEMPLATE_CHOICES[sel.selectedIndex];
    const st = a.get();
    sel.title = tip(v);
    a.set({ ...st, templates: st.templates.map((c, k) => (k === i ? v : c)) }, false);
  } }, ...TEMPLATE_CHOICES.map((c) => h('option', { value: String(c), selected: c === cur, title: tip(c) }, c === 'random' ? t('tpl.random') : t('tpl.set', { n: c }))));
  return sel;
}

/** Preview, size and seed of the map. */
function mapColumn(s: SetupState, a: SetupActions, opt: Opt, preview: MapPreview): HTMLElement {
  const seedIn = h('input', { class: 'numin', type: 'number', min: 1, value: s.seed, 'aria-label': t('setup.seed'),
    onchange: (e: Event) => a.set({ ...a.get(), seed: Math.max(1, Math.floor(Number((e.target as HTMLInputElement).value)) || 1) }) });
  return h('div', { class: 'mn-col map' },
    preview.el,
    field(t('setup.mapSize'), h('div', { class: 'seg-group' },
      ...(['medium', 'large'] as MapSize[]).map((z) => opt(t(`size.${z}`), z, s.mapSize, (v) => ({ ...a.get(), mapSize: v }))))),
    field(t('setup.land'), h('div', { class: 'seg-group' },
      ...(['plains', 'mountains'] as MapLand[]).map((z) => opt(t(`land.${z}`), z, s.land, (v) => ({ ...a.get(), land: v }))))),
    field(t('setup.seed'), h('div', { class: 'mn-seed' }, seedIn,
      h('button', { class: 'btn', onclick: () => a.set({ ...a.get(), seed: randomSeed() }) }, `⟳ ${t('setup.random')}`))));
}

/** Sides, difficulty, intel, tactical configurations, spectate. */
function forcesColumn(s: SetupState, a: SetupActions, opt: Opt): HTMLElement {
  const factions = s.factions;
  const rows = Array.from({ length: factions }, (_, i) => {
    const mine = i === 0 && !s.spectate;
    const who = mine ? t('setup.templateMine') : t('setup.aiSlot', { roman: SLOT_ROMAN[i] });
    return h('div', { class: 'template-row', title: mine ? t('setup.templateMineTip') : '' }, h('span', { class: 'small' }, who), templateSelect(s, i, `${t('setup.templates')} ${who}`, a));
  });
  return h('div', { class: 'mn-col forces' },
    field(t('setup.factions'), h('div', { class: 'seg-group' }, ...[2, 3, 4].map((n) => opt(String(n), n, factions, (v) => ({ ...a.get(), factions: v }))))),
    factions === 4 ? field(t('setup.teams'), h('div', { class: 'seg-group' }, ...(['ffa', '2v2'] as const).map((tm) => opt(t(`teams.${tm}`), tm, s.teams, (v) => ({ ...a.get(), teams: v }))))) : null,
    factions > 2 && !(factions === 4 && s.teams === '2v2') ? h('div', { class: 'field', title: t('setup.pacts.tip') }, h('span', { class: 'lbl' }, t('setup.pacts')),
      h('div', { class: 'seg-group' }, ...(['on', 'off'] as const).map((v) => opt(t(`setup.pacts.${v}`), v, s.pacts ? 'on' : 'off', (x) => ({ ...a.get(), pacts: x === 'on' }))))) : null,
    field(t('setup.difficulty'), h('div', { class: 'seg-group' }, ...(['easy', 'normal', 'hard'] as Difficulty[]).map((d) => opt(t(`diff.${d}`), d, s.difficulty, (v) => ({ ...a.get(), difficulty: v }))))),
    field(t('setup.info'), h('div', { class: 'seg-group' }, ...(['open', 'fog'] as InfoMode[]).map((m) => opt(t(`info.${m}`), m, s.infoMode, (v) => ({ ...a.get(), infoMode: v }))))),
    h('div', { class: 'field', title: t('setup.templatesTip') }, h('span', { class: 'lbl' }, t('setup.templates')), h('div', { class: 'template-rows' }, ...rows)),
    h('label', { class: 'field check' },
      h('input', { type: 'checkbox', checked: s.spectate, onchange: (e: Event) => a.set({ ...a.get(), spectate: (e.target as HTMLInputElement).checked }) }),
      h('span', {}, t('setup.spectate'))),
    s.spectate && s.infoMode === 'fog' ? h('div', { class: 'small note mn-spectate-fog' }, mt('mn.spectateFog')) : null);
}

export function setupSheet(a: SetupActions, preview: MapPreview): HTMLElement {
  const s = a.get();
  const opt = segOption(a);
  preview.show({ mapId: 'generated', mapSize: s.mapSize, land: s.land, factions: s.factions, seed: s.seed });
  return h('div', { class: 'mn-setup' },
    h('div', { class: 'mn-setup-body' }, mapColumn(s, a, opt, preview), forcesColumn(s, a, opt)),
    h('div', { class: 'mn-sheet-foot' },
      h('div', { class: 'small note' }, t('setup.timeLimit')),
      h('button', { class: 'btn mn-back', onclick: a.back }, mt('mn.back')),
      h('button', { class: 'btn primary big mn-go', onclick: a.start }, t('setup.start'))));
}
