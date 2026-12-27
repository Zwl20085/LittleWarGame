import { audio } from '../audio';
import { h } from './dom';
import { lang, setLang, t } from './i18n';
import { settings, TELEGRAM_RATES, updateSettings } from './settings';
import { lastShellStatus, setShellAutoDownload, shellBridge } from '../update/shell';

/** Settings controls shared by the title screen and the pause menu. */
export function settingsFields(onLang?: () => void): HTMLElement {
  const s = settings();
  const pct = (v: number): string => `${Math.round(v * 100)}%`;
  const scaleOut = h('span', { class: 'num' }, pct(s.uiScale));
  const smokeOut = h('span', { class: 'num' }, pct(s.smoke));
  const langBtn = (l: 'zh' | 'en', label: string): HTMLButtonElement =>
    h('button', { class: `btn seg ${lang() === l ? 'on' : ''}`, 'aria-pressed': String(lang() === l), onclick: () => { setLang(l); onLang?.(); } }, label);
  return h('div', { class: 'settings-form' },
    h('div', { class: 'field' }, h('span', { class: 'lbl' }, t('set.lang')),
      h('div', { class: 'seg-group' }, langBtn('zh', '中文'), langBtn('en', 'English'))),
    h('label', { class: 'field' }, h('span', { class: 'lbl' }, t('set.uiScale')),
      h('input', { type: 'range', min: 80, max: 150, step: 5, value: Math.round(s.uiScale * 100),
        oninput: (e: Event) => { const v = Number((e.target as HTMLInputElement).value) / 100; scaleOut.textContent = pct(v); },
        onchange: (e: Event) => updateSettings({ uiScale: Number((e.target as HTMLInputElement).value) / 100 }) }),
      scaleOut),
    h('label', { class: 'field' }, h('span', { class: 'lbl' }, t('set.smoke')),
      h('input', { type: 'range', min: 0, max: 150, step: 5, value: Math.round(s.smoke * 100),
        oninput: (e: Event) => { const v = Number((e.target as HTMLInputElement).value) / 100; smokeOut.textContent = pct(v); updateSettings({ smoke: v }); } }),
      smokeOut),
    h('label', { class: 'field check' },
      h('input', { type: 'checkbox', checked: s.shake, onchange: (e: Event) => updateSettings({ shake: (e.target as HTMLInputElement).checked }) }),
      h('span', {}, t('set.shake'))),
    h('div', { class: 'field' }, h('span', { class: 'lbl' }, t('set.quality')),
      h('div', { class: 'seg-group' }, ...(['auto', 'high', 'medium', 'low'] as const).map((q) =>
        h('button', { class: `btn seg ${s.quality === q ? 'on' : ''}`, 'aria-pressed': String(s.quality === q), onclick: () => { updateSettings({ quality: q }); onLang?.(); } }, t(`quality.${q}`))))),
    h('div', { class: 'field' }, h('span', { class: 'lbl' }, t('set.telegrams')),
      h('div', { class: 'seg-group' }, ...TELEGRAM_RATES.map((r) =>
        h('button', { class: `btn seg ${s.telegrams === r ? 'on' : ''}`, 'aria-pressed': String(s.telegrams === r), onclick: () => { updateSettings({ telegrams: r }); onLang?.(); } }, t(`telegrams.${r}`))))),
    volumeField('set.volMaster', 'volMaster'),
    volumeField('set.volMusic', 'volMusic'),
    nowPlayingField(),
    volumeField('set.volSfx', 'volSfx'),
    h('label', { class: 'field check' },
      h('input', { type: 'checkbox', checked: s.muted, onchange: (e: Event) => updateSettings({ muted: (e.target as HTMLInputElement).checked }) }),
      h('span', {}, t('set.mute'))),
    h('label', { class: 'field check' },
      h('input', { type: 'checkbox', checked: s.checkUpdates, onchange: (e: Event) => updateSettings({ checkUpdates: (e.target as HTMLInputElement).checked }) }),
      h('span', {}, t('set.checkUpdates'))),
    checkField('set.dayCycle', 'dayCycle'),
    checkField('set.depthBlur', 'depthOfField'),
    checkField('set.ao', 'ambientOcclusion'),
    checkField('set.countersMid', 'unitCountersMid'),
    autoDownloadField(),
  );
}

/** One on/off setting, applied live. */
function checkField(label: string, key: 'dayCycle' | 'depthOfField' | 'unitCountersMid' | 'ambientOcclusion'): HTMLElement {
  return h('label', { class: 'field check' },
    h('input', { type: 'checkbox', checked: settings()[key], onchange: (e: Event) => updateSettings({ [key]: (e.target as HTMLInputElement).checked }) }),
    h('span', {}, t(label)));
}

/** Desktop app only: let the shell download verified updates in the background (default on). */
function autoDownloadField(): HTMLElement | null {
  const bridge = shellBridge();
  if (!bridge) return null;
  return h('label', { class: 'field check' },
    h('input', { type: 'checkbox', checked: lastShellStatus()?.autoDownload ?? true,
      onchange: (e: Event) => { void setShellAutoDownload(bridge, (e.target as HTMLInputElement).checked); } }),
    h('span', {}, t('set.autoDownload')));
}

/** One audio volume slider (0–100%), applied live. */
function volumeField(label: string, key: 'volMaster' | 'volMusic' | 'volSfx'): HTMLElement {
  const v0 = settings()[key];
  const out = h('span', { class: 'num' }, `${Math.round(v0 * 100)}%`);
  return h('label', { class: 'field' }, h('span', { class: 'lbl' }, t(label)),
    h('input', { type: 'range', min: 0, max: 100, step: 5, value: Math.round(v0 * 100),
      oninput: (e: Event) => { const v = Number((e.target as HTMLInputElement).value) / 100; out.textContent = `${Math.round(v * 100)}%`; updateSettings({ [key]: v }); } }),
    out);
}

/** The piece of music playing now, and a button for the next one. */
function nowPlayingField(): HTMLElement {
  const out = h('span', { class: 'now-playing' });
  const show = (): void => {
    const p = audio.nowPlaying();
    out.textContent = p ? (lang() === 'zh' ? p.zh : p.title) : t('set.musicPause');
  };
  const el = h('div', { class: 'field' }, h('span', { class: 'lbl' }, t('set.nowPlaying')), out,
    h('button', { class: 'btn seg', onclick: () => audio.nextTrack() }, t('set.nextTrack')));
  show();
  const timer = setInterval(() => {
    if (el.isConnected) show();
    else clearInterval(timer);
  }, 500);
  return el;
}

/** In-match pause dossier (Esc). Returns a close function. */
export function showPauseMenu(root: HTMLElement, actions: { resume: () => void; quit: () => void }): () => void {
  const el = h('div', { class: 'results pause' });
  const render = (): void => {
    el.innerHTML = '';
    el.append(h('div', { class: 'results-card panel dossier', role: 'dialog', 'aria-label': t('menu.title') },
      h('div', { class: 'stamp big' }, t('menu.title')),
      settingsFields(render),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', onclick: actions.resume }, t('menu.resume')),
        h('button', { class: 'btn', onclick: actions.quit }, t('menu.quit')))));
    (el.querySelector('.btn.primary') as HTMLButtonElement | null)?.focus();
  };
  render();
  root.append(el);
  return () => el.remove();
}
