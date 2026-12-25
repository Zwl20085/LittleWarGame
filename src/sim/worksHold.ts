
/**
 * ENGINEERS AT WORK. An engineer on a live works job (structures.assignJob, a road / rail job) is held as `works`; one
 * on a crossing errand (charges on a bridge, an ordered pontoon, a breach for an attack, the repair of a fallen bridge)
 * as `crossing`. The registries that give those jobs call `holdWorks` when they assign and renew; the hold lapses with
 * the job. The job-givers take only FREE engineers (`freeForWorks`) unless the order named one. The player's direct
 * order takes any engineer and has the job dropped (`onWorksRelease`).
 */
export type WorksKind = 'works' | 'crossing';
interface WorksHold { kind: WorksKind; until: number }
const worksHolds = new WeakMap<object, WorksHold>();
/** The works clock (game s). Written by sim.step at its start and after its tick; entries that tests call without a step set it too. */
let ownNow = 0;
export const setOwnClock = (now: number): void => { ownNow = now; };
export function holdWorks(u: object, kind: WorksKind, until: number): void {
  const h = worksHolds.get(u);
  // (a crossing errand is not downgraded by a works job renewed beside it)
  if (h && h.kind === 'crossing' && kind === 'works' && h.until >= ownNow) return;
  worksHolds.set(u, { kind, until });
}
/** The registry's own end of a job (no one is told). `kind`: only a hold of that kind. */
export function endWorks(u: object, kind?: WorksKind): void {
  if (!kind || worksHolds.get(u)?.kind === kind) worksHolds.delete(u);
}
export function worksOf(u: object, now: number = ownNow): WorksKind | null {
  const h = worksHolds.get(u);
  return h && now <= h.until ? h.kind : null;
}
const worksReleases: ((u: never, reason: string) => void)[] = [];
/** A job registry says how it is told that somebody else took its engineer. */
export function onWorksRelease<U>(fn: (u: U, reason: string) => void): void {
  worksReleases.push(fn as (u: never, reason: string) => void);
}
/** May a job-giver take `u` for works: under no direct order and on no crossing errand? */
export const freeForWorks = (u: { manual: unknown }): boolean => !u.manual && worksOf(u) !== 'crossing';

/** The player gives `u` a direct order (commands/units.ts): its reflex ends, its works job is dropped. */
export function playerTakes(u: object): void {
  if (worksHolds.delete(u)) for (const fn of worksReleases) fn(u as never, 'player');
}
