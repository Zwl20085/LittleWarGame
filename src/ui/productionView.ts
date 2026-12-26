import type { Why } from '../sim/production';
import type { Faction, ProductionOrder } from '../sim/types';

/** What the production bar, the town panel and the economy panel show, worked out without the DOM (tests/productionView60.test.ts). */

export interface Reason { readonly k: Why; readonly for?: string }
type Queued = Faction['manualQueue'][number] & { readonly why?: Reason };

/** Orders of one type that stand together in the queue: his own that wait, his own that run, the automatic's. */
export interface OrderGroup {
  readonly key: string;
  readonly unitId: string;
  readonly kind: 'waiting' | 'own' | 'auto';
  readonly n: number;
  /** The order a click takes back: the one queued last, or the one least far on. */
  readonly takeId: number;
  /** Share done of the one furthest on (0 while they wait). */
  readonly done: number;
  readonly places: ReadonlyMap<string, number>;
  readonly why?: Reason;
}

const doneOf = (o: ProductionOrder): number => (o.total > 0 ? Math.max(0, Math.min(1, 1 - o.remaining / o.total)) : 1);

/** The orders of a side (`placeId`: at that place only) in groups: what he has ordered himself first. */
export function orderGroups(f: Pick<Faction, 'orders' | 'manualQueue'>, placeId?: string): OrderGroup[] {
  const out = new Map<string, OrderGroup & { n: number; takeId: number; done: number; places: Map<string, number>; why?: Reason }>();
  const add = (kind: OrderGroup['kind'], unitId: string, id: number, done: number, place: string | undefined, why?: Reason): void => {
    const key = `${kind}|${unitId}`;
    const g = out.get(key) ?? { key, unitId, kind, n: 0, takeId: id, done: 0, places: new Map<string, number>(), why };
    // (`least`: how far on the one is that a click takes)
    if (g.n === 0 || kind === 'waiting' || done <= least.get(key)!) { g.takeId = id; least.set(key, done); }
    g.n++;
    g.done = Math.max(g.done, done);
    g.why ??= why;
    if (place !== undefined) g.places.set(place, (g.places.get(place) ?? 0) + 1);
    out.set(key, g);
  };
  const least = new Map<string, number>();
  for (const q of f.manualQueue as readonly Queued[]) if (placeId === undefined || q.placeId === placeId) add('waiting', q.unitId, q.id, 0, q.placeId, q.why);
  for (const own of [true, false]) for (const o of f.orders) if (o.manual === own && (placeId === undefined || o.placeId === placeId)) add(own ? 'own' : 'auto', o.unitId, o.id, doneOf(o), o.placeId);
  return [...out.values()];
}

export interface TypeState {
  /** The automatic builds it beyond its number (his own orders not counted). */
  readonly surplus: boolean;
  /** Share done of the furthest one that is still being built (null: none). */
  readonly building: number | null;
  /** Finished and waiting to come out. */
  readonly ready: number;
  readonly besieged: boolean;
  /** His own that have not started, and why the first of them has not. */
  readonly waiting: number;
  readonly why?: Reason;
}

/** The orders of one type, for its card. `beyond`: units that stand and are on order, less the number the type is to have. */
export function typeState(f: Pick<Faction, 'orders' | 'manualQueue'>, unitId: string, beyond = 0): TypeState {
  let own = 0;
  let auto = false;
  let building: number | null = null;
  let ready = 0;
  let besieged = false;
  for (const o of f.orders) {
    if (o.unitId !== unitId) continue;
    if (o.manual) own++;
    else auto ||= o.remaining > 0;
    if (o.remaining > 0) building = Math.max(building ?? 0, doneOf(o));
    else { ready++; besieged ||= o.besieged === true; }
  }
  const mine = (f.manualQueue as readonly Queued[]).filter((q) => q.unitId === unitId);
  return { surplus: auto && beyond - own > 0, building, ready, besieged, waiting: mine.length, why: mine.find((q) => q.why)?.why };
}

/** A number he typed, or null: an empty field and a refused value change nothing. */
export function typedNumber(raw: string): number | null {
  const v = raw.trim() === '' ? NaN : Number(raw);
  return Number.isFinite(v) && v >= 0 ? v : null;
}

/**
 * The labour shares when he sets share `i` to `v`: the other shares that are not locked make room in their proportion, a locked one
 * stays. Null: both others are locked, nothing can give.
 */
export function spreadShares(alloc: readonly [number, number, number], locks: readonly boolean[], i: number, v: number): [number, number, number] | null {
  const open = [0, 1, 2].filter((k) => k !== i && !locks[k]);
  if (open.length === 0) return null;
  const room = 1 - [0, 1, 2].filter((k) => k !== i && locks[k]).reduce((s, k) => s + alloc[k], 0);
  const next: [number, number, number] = [...alloc];
  next[i] = Math.max(0, Math.min(room, v));
  const sum = open.reduce((s, k) => s + alloc[k], 0);
  for (const k of open) next[k] = (room - next[i]) * (sum > 0 ? alloc[k] / sum : 1 / open.length);
  return next;
}
