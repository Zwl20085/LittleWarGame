import type { Lang } from '../i18n';
import { linesOf } from './deck';
import { TELEGRAMS_EN } from './textEn';
import { EVENTS_ZH } from './textEventsZh';
import { FIGHT_ZH } from './textFightZh';
import { QUIET_ZH } from './textQuietZh';

/** Every telegram there is, by language and moment. */
export const TELEGRAMS: Readonly<Record<Lang, Readonly<Record<string, readonly string[]>>>> = {
  zh: linesOf({ ...EVENTS_ZH, ...FIGHT_ZH, ...QUIET_ZH }),
  en: linesOf(TELEGRAMS_EN),
};
