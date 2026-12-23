import type { OrderSkipped } from '../sim/commands';
import { t } from './i18n';

/** The toast for a group order part of the group could not obey: how many of how many, and why (6.0, docs/V6_DESIGN.md 3.3). */
export function orderSkippedText(s: OrderSkipped): string {
  const why: string[] = [];
  if (s.routing > 0) why.push(t('order.skipped.routing', { n: s.routing }));
  if (s.unreachable > 0) why.push(t('order.skipped.unreachable', { n: s.unreachable }));
  return t('order.skipped', { n: s.routing + s.unreachable, of: s.of, why: why.join(t('order.skipped.sep')) });
}
