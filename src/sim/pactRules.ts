/**
 * 6.0 PACTS IN WARS OF THREE AND FOUR SIDES: the rules, as plain data and plain functions (docs/V6_DESIGN.md §10). Nothing here
 * knows the world; `pacts.ts` feeds it and carries out what it says.
 *
 * WHY a pact: the balance of power as each side KNOWS it. The weak unite against the one that could beat each of them singly.
 * HOW OFTEN: strictly limited (the owner's wish), the same for the HQs and the player. Every change goes through `enter` and
 * `leave`, and these refuse what the limit forbids, so no caller can exceed it.
 */

export interface DiplomacyRules {
  /** A pact cannot be ended earlier than this after its last change. */
  readonly pact_min_s: number;
  /** The same two sides cannot join again for so long after a pact between them has ended. */
  readonly rejoin_s: number;
  /** A side earns the right to one change in this time ... */
  readonly change_every_s: number;
  /** ... and keeps at most so many. */
  readonly changes_kept: number;
  /** Changes of a side in the whole war (entering and leaving are one each). */
  readonly changes_max: number;
  /** The strongest is a danger to a side when he has so many times its worth. */
  readonly ratio: number;
  /** The reason to be allied is gone only below this share of `ratio`. */
  readonly end_margin: number;
  /** Who refused is asked again only when the danger has grown by so much (or is another side). */
  readonly ask_again: number;
  readonly answer_s: number;
  /** The longest time between the end of a pact and war: the men go home, nobody fires. */
  readonly notice_s: number;
  /** ... and the shortest, also when nobody is on the other's ground: time to man the line. */
  readonly notice_min_s: number;
  /** So long before the war its hour is set and told. */
  readonly war_in_s: number;
  /** The longest safe conduct for who is still on the other's ground then. */
  readonly pass_s: number;
  readonly look_s: number;
}

export interface Pact {
  members: number[];
  /** The strong side it is made against. */
  against: number;
  /** Its last change (made, or a third side taken in). */
  since: number;
  /** The strong one against the members together when it was made, for the display. */
  ratio: number;
  /** Per place: the member that held it last while the pact stood (undefined: none), so that what an outsider takes from one can be taken back. */
  places?: (number | undefined)[];
  /** Set when it has been ended: the troops go home, war follows. */
  notice: { at: number; reason: EndReason; by: number; /** The hour of the war, once it is set. */ warAt?: number } | null;
}

export type EndReason = 'balance' | 'grown' | 'left' | 'out';

export interface PactOffer { members: number[]; against: number; to: number; at: number; until: number; ratio: number }

export interface PactChange { t: number; kind: 'enter' | 'leave'; sides: number[]; members: number[] }

export interface PactState {
  pact: Pact | null;
  offer: PactOffer | null;
  /** Per side: changes made, and the right to the next as of `at`. */
  sides: { used: number; credit: number; at: number }[];
  /** 'a-b' (a < b): when a pact between the two last ended. */
  ended: Record<string, number>;
  /** Per side that refused (or left): the danger as it was, him against that side. */
  refused: Record<number, { against: number; danger: number }>;
  /** Every counted change, for the display, the lab and the test. */
  changes: PactChange[];
  /** Safe conduct after the last pact holds at the latest until then (Unit.passOf). */
  passUntil?: number;
  /** The player was last warned that the others may unite against him. */
  warnedAt?: number;
}

/** What forbids a change now. */
export type PactBlock = 'none_left' | 'too_soon' | 'rejoin' | 'min_time' | 'notice' | 'no_pact';

/** worth[v][x]: the worth of side x as side v knows it. */
export type Worths = readonly (readonly number[])[];

const EPS = 1e-6;
export const pairKey = (a: number, b: number): string => (a < b ? `${a}-${b}` : `${b}-${a}`);
export const groupKey = (m: readonly number[]): string => [...m].sort((a, b) => a - b).join('-');

export function createPacts(n: number): PactState {
  return { pact: null, offer: null, sides: Array.from({ length: n }, () => ({ used: 0, credit: 0, at: 0 })), ended: {}, refused: {}, changes: [] };
}

/** Rights to a change that side `s` has at `t`. */
export function creditOf(st: PactState, r: DiplomacyRules, s: number, t: number): number {
  const e = st.sides[s];
  return Math.min(r.changes_kept, e.credit + (t - e.at) / r.change_every_s);
}

/** The side a pact of `f` is made against, first in its plans while the pact stands; -1: none. */
export function commonEnemy(w: { readonly pacts: PactState | null }, f: number): number {
  const p = w.pacts?.pact;
  return p && !p.notice && p.members.includes(f) ? p.against : -1;
}

/**
 * A side outside the pact of `f` that is not the one it was made against: the plan of `f` lets it be while the pact stands, for the weak do
 * not fall upon each other then. Except where he attacks: a place he took from a member (`place`: its number) is fought for.
 */
export function spares(w: { readonly pacts: PactState | null }, f: number, other: number, place = -1): boolean {
  const p = w.pacts?.pact;
  if (!p || p.notice || other < 0 || !p.members.includes(f) || p.members.includes(other) || other === p.against) return false;
  return p.places?.[place] === undefined;
}

/** May the plan of `f` have things of side `o` fired at: hostile to it, and not let be? */
export const fairGame = (w: { readonly pacts: PactState | null; isHostile(a: number, b: number): boolean }, f: number, o: number): boolean => o >= 0 && w.isHostile(f, o) && !spares(w, f, o);

/** Seconds until side `s` has the right to a change (Infinity: it has none left). */
export function nextChangeIn(st: PactState, r: DiplomacyRules, s: number, t: number): number {
  if (st.sides[s].used >= r.changes_max) return Infinity;
  return Math.max(0, (1 - creditOf(st, r, s, t)) * r.change_every_s);
}

/** May exactly these sides be in one pact from `t` on? With a pact in being it can only grow. */
export function enterBlock(st: PactState, r: DiplomacyRules, members: readonly number[], t: number): PactBlock | null {
  const cur = st.pact;
  if (cur?.notice) return 'notice';
  if (cur && (members.length <= cur.members.length || cur.members.some((m) => !members.includes(m)))) return 'min_time';
  // (who enters must still be able to leave: nobody is caught in a pact)
  if (members.some((m) => st.sides[m].used + 2 > r.changes_max)) return 'none_left';
  for (const a of members) for (const b of members) {
    if (a >= b || (cur && cur.members.includes(a) && cur.members.includes(b))) continue;
    const e = st.ended[pairKey(a, b)];
    if (e !== undefined && t - e < r.rejoin_s - EPS) return 'rejoin';
  }
  return members.some((m) => creditOf(st, r, m, t) < 1 - EPS) ? 'too_soon' : null;
}

export function leaveBlock(st: PactState, r: DiplomacyRules, t: number): PactBlock | null {
  const p = st.pact;
  if (!p) return 'no_pact';
  if (p.notice) return 'notice';
  if (t - p.since < r.pact_min_s - EPS) return 'min_time';
  if (p.members.some((m) => st.sides[m].used >= r.changes_max)) return 'none_left';
  return p.members.some((m) => creditOf(st, r, m, t) < 1 - EPS) ? 'too_soon' : null;
}

function charge(st: PactState, r: DiplomacyRules, sides: readonly number[], t: number): void {
  for (const s of sides) st.sides[s] = { used: st.sides[s].used + 1, credit: Math.max(0, creditOf(st, r, s, t) - 1), at: t };
}

/** Makes the pact (or takes the third side in). False, and nothing done, when the limit forbids it. */
export function enter(st: PactState, r: DiplomacyRules, members: readonly number[], against: number, ratio: number, t: number): boolean {
  if (enterBlock(st, r, members, t)) return false;
  const m = [...members].sort((a, b) => a - b);
  charge(st, r, m, t);
  st.pact = { members: m, against, since: t, ratio, notice: null };
  st.changes.push({ t, kind: 'enter', sides: m, members: m });
  return true;
}

/** Gives notice. False, and nothing done, when the limit forbids it. */
export function leave(st: PactState, r: DiplomacyRules, reason: EndReason, by: number, t: number): boolean {
  if (leaveBlock(st, r, t)) return false;
  const p = st.pact!;
  charge(st, r, p.members, t);
  p.notice = { at: t, reason, by };
  st.changes.push({ t, kind: 'leave', sides: [...p.members], members: [...p.members] });
  return true;
}

/** The notice is over: war between the former members. */
export function toWar(st: PactState, t: number): void {
  const p = st.pact;
  if (!p?.notice) return;
  for (const a of p.members) for (const b of p.members) if (a < b) st.ended[pairKey(a, b)] = t;
  st.pact = null;
}

/** The only change that is free: a side is out of the war (a member, or the one the pact is against). */
export function sidesOut(st: PactState, alive: readonly boolean[], t: number): void {
  if (st.offer && (!alive[st.offer.against] || st.offer.members.some((m) => !alive[m]))) st.offer = null;
  const p = st.pact;
  if (!p) return;
  if (p.members.some((m) => !alive[m])) p.members = p.members.filter((m) => alive[m]);
  if (p.members.length < 2) st.pact = null;
  else if (!p.notice && !alive[p.against]) p.notice = { at: t, reason: 'out', by: p.against };
}

const sum = (w: readonly number[], m: readonly number[]): number => m.reduce((a, s) => a + w[s], 0);

/** What the armies are worth by what these sides know TOGETHER (armyWorth.worthBy): of themselves the truth, of the others the reckoning. */
export type See = (eyes: readonly number[]) => readonly number[];

/** The strongest side (the lowest number of equals). */
export function strongest(worth: readonly number[], alive: readonly boolean[]): number {
  let best = -1;
  for (let s = 0; s < alive.length; s++) if (alive[s] && (best < 0 || worth[s] > worth[best])) best = s;
  return best;
}

/**
 * Is there a reason for this pact: one outside who could beat each member singly? Returns him, or -1. Who is in a pact already
 * (`cur`) is asked by the rule for its end: it can take others in as long as one of its members is still in danger.
 */
export function reasonFor(worth: readonly number[], alive: readonly boolean[], r: DiplomacyRules, members: readonly number[], cur: readonly number[] = []): number {
  const s = strongest(worth, alive);
  const over = (m: number, k: number): boolean => worth[s] >= k * worth[m];
  return s >= 0 && !members.includes(s) && members.every((m) => cur.includes(m) || over(m, r.ratio)) && (!cur.length || cur.some((m) => over(m, r.end_margin * r.ratio))) ? s : -1;
}

export interface Proposal { members: number[]; against: number; ratio: number }

/**
 * The pacts the balance asks for, the best first. NO MORE JOIN THAN ARE NEEDED to be a match for the strong one: the weakest of those he could beat
 * singly, as few as together have his strength; all of them where even that is not enough. Who is left out is let be (`spares`), and is taken in
 * when the members no longer match him. (Before, all three joined at once against one who had less than half of what they had together.)
 * The groups after the first are for when the limits keep somebody out.
 * `judges`: the sides whose eyes count (a player who commands by himself is asked instead). WHO WOULD JOIN TELL EACH OTHER WHAT THEY KNOW AND HOW
 * STRONG THEY ARE, before and in a pact alike: with each judging alone, a guess at the partner that was too high forbade the pact (fog, seed 11).
 */
export function proposals(st: PactState, r: DiplomacyRules, see: See, alive: readonly boolean[], judges: readonly boolean[]): Proposal[] {
  const cur = st.pact;
  if (cur?.notice || alive.filter(Boolean).length < 3) return [];
  const found: (Proposal & { sum: number })[] = [];
  for (let mask = 1; mask < 1 << alive.length; mask++) {
    const members = alive.map((_, s) => s).filter((s) => mask & (1 << s));
    if (members.length < 2 || members.some((s) => !alive[s])) continue;
    if (cur && (members.length <= cur.members.length || cur.members.some((s) => !members.includes(s)))) continue;
    const eyes = members.filter((s) => judges[s]);
    if (!eyes.length) continue;
    const worth = see(eyes);
    const against = reasonFor(worth, alive, r, members, cur?.members);
    if (against < 0 || (cur && against !== cur.against)) continue;
    const own = sum(worth, members);
    if (cur && sum(worth, cur.members) >= worth[against]) continue; // (they are a match for him as they are)
    found.push({ members, against, ratio: worth[against] / Math.max(1, own), sum: own });
  }
  const match = (p: Proposal): boolean => p.ratio <= 1;
  found.sort((a, b) => Number(match(b)) - Number(match(a)) || (match(a) ? a.members.length - b.members.length || a.sum - b.sum : b.members.length - a.members.length || b.sum - a.sum) || (groupKey(a.members) < groupKey(b.members) ? -1 : 1));
  return found.map(({ members, against, ratio }) => ({ members, against, ratio }));
}

/** Is the reason of the pact gone, with a margin, in the eyes of one of its members? */
export function endReason(st: PactState, r: DiplomacyRules, worth: Worths, judges: readonly boolean[]): { reason: EndReason; by: number } | null {
  const p = st.pact;
  if (!p || p.notice) return null;
  for (const v of p.members) {
    if (!judges[v]) continue;
    const s = worth[v][p.against]; // (him alone: a pact does not turn against another, and never takes him in. A new danger is met by a new pact)
    if (p.members.some((m) => r.end_margin * worth[v][m] > s)) return { reason: 'grown', by: v };
    if (p.members.every((m) => s < r.end_margin * r.ratio * worth[v][m])) return { reason: 'balance', by: v };
  }
  return null;
}

/** How much stronger he is than side `s`, in its eyes. (Not than the group proposed: another group against the same side was then a new question.) */
const danger = (worth: Worths, s: number, against: number): number => worth[s][against] / Math.max(1, worth[s][s]);

/** May a pact of these members be proposed: has none of them refused one against the same danger? */
export function mayAsk(st: PactState, r: DiplomacyRules, p: Proposal, worth: Worths): boolean {
  return p.members.every((m) => { const no = st.refused[m]; return !no || no.against !== p.against || danger(worth, m, p.against) >= no.danger * (1 + r.ask_again) - EPS; });
}

export function refuse(st: PactState, against: number, by: number, worth: Worths): void {
  st.refused[by] = { against, danger: danger(worth, by, against) };
}

export function validateDiplomacy(d: DiplomacyRules | undefined): void {
  if (!d) return;
  for (const k of ['pact_min_s', 'rejoin_s', 'change_every_s', 'answer_s', 'notice_s', 'notice_min_s', 'war_in_s', 'pass_s', 'look_s', 'ask_again'] as const) if (!(d[k] > 0)) throw new Error(`rules.json: diplomacy.${k} must be > 0`);
  if (!(d.changes_kept >= 1) || !(d.changes_max >= 2)) throw new Error('rules.json: diplomacy.changes_kept must be >= 1 and changes_max >= 2');
  if (!(d.war_in_s <= d.notice_min_s && d.notice_min_s <= d.notice_s)) throw new Error('rules.json: diplomacy: war_in_s <= notice_min_s <= notice_s');
  if (!(d.ratio > 1) || !(d.end_margin > 0 && d.end_margin < 1)) throw new Error('rules.json: diplomacy.ratio must be > 1 and end_margin in (0, 1)');
}
