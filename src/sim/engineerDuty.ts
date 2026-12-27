import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * WHO WORKS ON WHAT: one book, one line per unit. A line is a works job (`works`: a fort, given by groups/groupWorks.dealEngineers)
 * or an ERRAND: a fallen bridge, an ordered pontoon, a breach for an attack, charges on a bridge, a road or a railway. A new line
 * replaces the old one, so nobody has two jobs. No imports of sim logic: every planner reads it and none keeps a list of its own.
 *
 * The planners say what is NEEDED (`Need`), once a second; `dealErrands` alone says who goes. There is no clock: an errand ends when
 * its need is no longer asked for, or its engineer can not go on with it.
 */
export type ErrandKind = 'repair' | 'pontoon' | 'breach' | 'demolition' | 'road';
export interface Duty {
  readonly kind: ErrandKind | 'works';
  /** Work (fort) id, bridge site id (demolition), or transport job id. */
  readonly target: number;
}

const book = new WeakMap<Unit, Duty>();

export const dutyOf = (u: Unit): Duty | null => book.get(u) ?? null;
/** On an errand: nobody's to take but the player's. */
export const onErrand = (u: Unit): boolean => { const d = book.get(u); return d !== undefined && d.kind !== 'works'; };
export function setDuty(u: Unit, kind: Duty['kind'], target: number): void { book.set(u, { kind, target }); }
/** The end of what `u` does; `kind`: only if it is that. */
export function clearDuty(u: Unit, kind?: Duty['kind']): void { if (!kind || book.get(u)?.kind === kind) book.delete(u); }

/** The engineers of `f` on `kind` at `target`. */
export const workersOf = (world: World, f: number, kind: Duty['kind'], target: number): Unit[] =>
  world.unitsOf(f).filter((u) => { const d = u.hp > 0 ? book.get(u) : undefined; return d?.kind === kind && d.target === target; });

export interface Need {
  readonly kind: ErrandKind;
  readonly owner: number;
  /** What is to be worked on; with several (a breach) each engineer takes the one nearest to him. */
  readonly targets: readonly { readonly id: number; readonly pos: V2 }[];
  readonly want: number;
  /** Nobody is sent from farther than this (m), but those in `hands`. */
  readonly reachM: number;
  /** Taken first: named by the order, or of the force the errand is for. */
  readonly hands?: readonly number[];
  /** While one of `hands` can go (or is on it already), nobody else does; all of them on other errands or on their trucks: anybody. */
  readonly handsOnly?: boolean;
  /** An engineer on a works job is taken off it when none is free. */
  readonly takesWorks: boolean;
}

/** In this order the errands are served. */
const ORDER: readonly ErrandKind[] = ['repair', 'pontoon', 'breach', 'demolition', 'road'];

const able = (u: Unit): boolean => u.hp > 0 && u.def.id === 'engineer' && !u.manual && !u.routing && !u.rail && !u.fixed;

/** Once a second (engineerJobs.engineerSecond), over everything that is needed: who is on it stays, then the gaps are filled by the shortest way. */
export function dealErrands(world: World, needs: readonly Need[]): void {
  for (const f of world.factions) {
    const mine = f.alive ? needs.filter((n) => n.owner === f.id && n.targets.length > 0) : [];
    const crew = world.unitsOf(f.id).filter((u) => u.def.id === 'engineer');
    const have = new Map<Need, number>();
    const reach = (n: Need, u: Unit): number => {
      const d = Math.min(...n.targets.map((t) => dist(u.pos, t.pos)));
      return n.hands?.includes(u.id) || d <= n.reachM ? d : Infinity;
    };
    for (const u of crew) {
      const d = book.get(u);
      if (!d || d.kind === 'works') continue;
      const n = mine.find((x) => x.kind === d.kind && x.targets.some((t) => t.id === d.target) && (have.get(x) ?? 0) < x.want);
      // (on its trucks it is on its way there)
      if (n && able(u) && reach(n, u) < Infinity) have.set(n, (have.get(n) ?? 0) + 1);
      else book.delete(u);
    }
    for (const n of mine.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))) {
      const on = (u: Unit): boolean => { const d = book.get(u); return d?.kind === n.kind && n.targets.some((t) => t.id === d.target); };
      const only = n.handsOnly && crew.some((u) => able(u) && n.hands!.includes(u.id) && (on(u) || (!u.mounted && !onErrand(u))));
      for (let k = have.get(n) ?? 0; k < n.want; k++) {
        let best: Unit | null = null;
        let bd = Infinity;
        for (const u of crew) {
          const named = n.hands?.includes(u.id) ?? false;
          if (!able(u) || u.mounted || onErrand(u) || (only && !named)) continue;
          const works = book.has(u);
          if (works && !n.takesWorks) continue;
          // Named engineers first, then free ones, then those on a works job.
          const d = reach(n, u) + (named ? 0 : 1e6) + (works ? 1e5 : 0);
          if (d < bd) { bd = d; best = u; }
        }
        if (!best) break;
        const at = best.pos;
        setDuty(best, n.kind, n.targets.reduce((b, t) => (dist(t.pos, at) < dist(b.pos, at) ? t : b)).id);
      }
    }
  }
}
