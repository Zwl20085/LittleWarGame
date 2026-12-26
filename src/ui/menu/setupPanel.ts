/**
 * Skirmish setup sheet, laid over the live background: map and preview on the left, sides,
 * difficulty, intel, doctrines and spectate on the right, back / begin at the foot. Every field
 * of the 5.0 custom-battle dossier is here (same state, same MatchConfig).
 */
import type { Difficulty, InfoMode } from '../../sim/types';
import { h } from '../dom';
import { t } from '../i18n';
import type { MapPreview } from './mapPreview';
import { DOCTRINE_CHOICES, DOCTRINES, maxFactions, randomSeed, SLOT_ROMAN, type DoctrineChoice, type MapChoice, type MapSize, type SetupState } from './setupState';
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

function doctrineSelect(s: SetupState, i: number, label: string, a: SetupActions): HTMLSelectElement {
  const cur = s.aiDoctrines[i] ?? 'random';
  return h('select', { class: 'sel', 'aria-label': label, onchange: (e: Event) => {
    const v = (e.target as HTMLSelectElement).value as DoctrineChoice;
    const st = a.get();
    a.set({ ...st, aiDoctrines: st.aiDoctrines.map((c, k) => (k === i ? v : c)) }, false);
  } }, ...DOCTRINE_CHOICES.map((c) => h('option', { value: c, selected: c === cur, title: t(c === 'random' ? 'wdoc.random.desc' : `wdoc.desc.${c}`) }, t(c === 'random' ? 'wdoc.random' : `wdoc.${c}`))));
}

/** Map choice, preview, size and seed. */
function mapColumn(s: SetupState, a: SetupActions, opt: Opt, preview: MapPreview): HTMLElement {
  const seedIn = h('input', { class: 'numin', type: 'number', min: 1, value: s.seed, 'aria-label': t('setup.seed'),
    onchange: (e: Event) => a.set({ ...a.get(), seed: Math.max(1, Math.floor(Number((e.target as HTMLInputElement).value)) || 1) }) });
  const generated = s.mapId === 'generated';
  return h('div', { class: 'mn-col map' },
    field(t('setup.map'), h('div', { class: 'seg-group wrap' },
      opt(t('map.generated'), 'generated' as MapChoice, s.mapId, (v) => ({ ...a.get(), mapId: v })),
      opt(t('map.two_wings.short'), 'two_wings' as MapChoice, s.mapId, (v) => ({ ...a.get(), mapId: v, factions: 2 })),
      opt(t('map.four_cities.short'), 'four_cities' as MapChoice, s.mapId, (v) => ({ ...a.get(), mapId: v })),
      opt(t('map.greystone_pinecreek.short'), 'greystone_pinecreek' as MapChoice, s.mapId, (v) => ({ ...a.get(), mapId: v, factions: 2 })))),
    preview.el,
    generated ? field(t('setup.mapSize'), h('div', { class: 'seg-group' },
      ...(['medium', 'large'] as MapSize[]).map((z) => opt(t(`size.${z}`), z, s.mapSize, (v) => ({ ...a.get(), mapSize: v }))))) : null,
    field(t('setup.seed'), h('div', { class: 'mn-seed' }, seedIn,
      h('button', { class: 'btn', onclick: () => a.set({ ...a.get(), seed: randomSeed() }) }, `⟳ ${t('setup.random')}`))));
}

/** Sides, difficulty, intel, doctrines, spectate. */
function forcesColumn(s: SetupState, a: SetupActions, opt: Opt): HTMLElement {
  const maxF = maxFactions(s.mapId);
  const factions = Math.min(maxF, s.factions);
  const aiRows: HTMLElement[] = [];
  for (let i = s.spectate ? 0 : 1; i < factions; i++) {
    const label = `${t('setup.aiDoctrines')} ${t('setup.aiSlot', { roman: SLOT_ROMAN[i] })}`;
    aiRows.push(h('div', { class: 'doctrine-row' }, h('span', { class: 'small' }, t('setup.aiSlot', { roman: SLOT_ROMAN[i] })), doctrineSelect(s, i, label, a)));
  }
  return h('div', { class: 'mn-col forces' },
    field(t('setup.factions'), h('div', { class: 'seg-group' }, ...[2, 3, 4].filter((n) => n <= maxF).map((n) => opt(String(n), n, factions, (v) => ({ ...a.get(), factions: v }))))),
    factions === 4 ? field(t('setup.teams'), h('div', { class: 'seg-group' }, ...(['ffa', '2v2'] as const).map((tm) => opt(t(`teams.${tm}`), tm, s.teams, (v) => ({ ...a.get(), teams: v }))))) : null,
    factions > 2 && !(factions === 4 && s.teams === '2v2') ? h('div', { class: 'field', title: t('setup.pacts.tip') }, h('span', { class: 'lbl' }, t('setup.pacts')),
      h('div', { class: 'seg-group' }, ...(['on', 'off'] as const).map((v) => opt(t(`setup.pacts.${v}`), v, s.pacts ? 'on' : 'off', (x) => ({ ...a.get(), pacts: x === 'on' }))))) : null,
    field(t('setup.difficulty'), h('div', { class: 'seg-group' }, ...(['easy', 'normal', 'hard'] as Difficulty[]).map((d) => opt(t(`diff.${d}`), d, s.difficulty, (v) => ({ ...a.get(), difficulty: v }))))),
    field(t('setup.info'), h('div', { class: 'seg-group' }, ...(['open', 'fog'] as InfoMode[]).map((m) => opt(t(`info.${m}`), m, s.infoMode, (v) => ({ ...a.get(), infoMode: v }))))),
    field(mt('mn.forceMix'), h('div', { class: 'seg-group wrap' }, ...DOCTRINES.map((d) => opt(t(`preset.${d}`), d, s.doctrine, (v) => ({ ...a.get(), doctrine: v }))))),
    h('div', { class: 'small note' }, t(`doctrine.${s.doctrine}`)),
    s.spectate ? null : h('div', { class: 'field', title: t('setup.playerDoctrineTip') }, h('span', { class: 'lbl' }, t('setup.playerDoctrine')),
      h('div', { class: 'doctrine-rows' }, h('div', { class: 'doctrine-row' }, doctrineSelect(s, 0, t('setup.playerDoctrine'), a)))),
    field(t('setup.aiDoctrines'), h('div', { class: 'doctrine-rows' }, ...aiRows)),
    h('label', { class: 'field check' },
      h('input', { type: 'checkbox', checked: s.spectate, onchange: (e: Event) => a.set({ ...a.get(), spectate: (e.target as HTMLInputElement).checked }) }),
      h('span', {}, t('setup.spectate'))),
    s.spectate && s.infoMode === 'fog' ? h('div', { class: 'small note mn-spectate-fog' }, mt('mn.spectateFog')) : null);
}

export function setupSheet(a: SetupActions, preview: MapPreview): HTMLElement {
  const s = a.get();
  const opt = segOption(a);
  preview.show({ mapId: s.mapId, mapSize: s.mapSize, factions: Math.min(maxFactions(s.mapId), s.factions), seed: s.seed });
  return h('div', { class: 'mn-setup' },
    h('div', { class: 'mn-setup-body' }, mapColumn(s, a, opt, preview), forcesColumn(s, a, opt)),
    h('div', { class: 'mn-sheet-foot' },
      h('div', { class: 'small note' }, t('setup.timeLimit')),
      h('button', { class: 'btn mn-back', onclick: a.back }, mt('mn.back')),
      h('button', { class: 'btn primary big mn-go', onclick: a.start }, t('setup.start'))));
}
