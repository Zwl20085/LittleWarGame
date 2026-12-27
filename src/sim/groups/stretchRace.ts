import type { V2 } from '../vec';

/**
 * 6.0 THE RACE FOR A STRETCH: is more of him there than of us at any of his arrivals? One reckoning for every stretch of the
 * line and for the capital, which is one more stretch. Pure: no world, no unit is touched, no time is counted.
 *
 *   WHO RUNS      runsFor: a known unit runs for ONE stretch, the first its way meets; who stands within its own weapon's
 *                 reach of a stretch is there already; who stands farther off is a threat and no race.
 *   WHO WINS      raceGap: summed in the order they arrive, his against ours. A body only (`units`): two scouts call nobody.
 *   HOW LONG      raceAlarm: by events. It stands for the units it was raised for; a unit goes when it is dead, taken in, or
 *                 seen turned away. The arrival of our own help does not end it: else the help would leave. Who comes later is
 *                 reckoned with them (`joined`) but does not keep it up, unless the race is lost again: on a map full of armies
 *                 somebody always marches this way, and an alarm of a minute stood for the rest of the war.
 *   THE ANSWER    answerRaces: whom of the reserve to send, before he is inside, and where the rest stands.
 * (How long he needs to win once he is there is not known to the sim and not guessed: the race errs early.)
 */
export interface Arrival { readonly t: number; readonly worth: number }
/** A known hostile unit. `t`: seconds until it is there; null: it does not come. `gone`: seen turned away. */
export interface RaceSight { readonly id: number; readonly pos: V2; readonly t: number | null; readonly worth: number; readonly gone?: boolean }
export type RaceBody = Record<number, { pos: V2; worth: number; /** A few before the last ground (the capital's circle), the race not lost: no alarm, but somebody is sent. */ few?: true; /** Came while the alarm stood, the race no longer lost: it does not stand for him. */ joined?: true }>;
/** One race that stands: his arrivals, and what of him it is about. */
export interface Race { readonly stretch: number; readonly comes: readonly Arrival[]; readonly worth: number }

/** By how much he is the stronger at his best moment, once a body of him is there (0: never). */
export function raceGap(his: readonly Arrival[], ours: readonly Arrival[], units: number): number {
  const come = [...his].sort((p, q) => p.t - q.t);
  const we = [...ours].sort((p, q) => p.t - q.t);
  let sum = 0;
  let mine = 0;
  let k = 0;
  let gap = 0;
  come.forEach((u, i) => {
    sum += u.worth;
    while (k < we.length && we[k].t <= u.t) mine += we[k++].worth;
    if (i + 1 >= units) gap = Math.max(gap, sum - mine);
  });
  return gap;
}

/** Whom a race stands for after this look (see HOW LONG). `now`: the known units and those of `was` out of sight; who is not in it is dead or its last place was seen empty. `few`: the few before the capital's circle (forcePlanInput.homeFew), marked so until the race is lost. */
export function raceAlarm(was: Readonly<RaceBody>, now: readonly RaceSight[], raised: boolean, few: readonly number[] = []): RaceBody {
  const out: RaceBody = {};
  const cause = (id: number): boolean => !!was[id] && !was[id].few && !was[id].joined;
  const stands = raised || now.some((u) => cause(u.id) && !u.gone);
  for (const u of now) {
    if (u.gone || !(stands ? was[u.id] || u.t !== null || few.includes(u.id) : was[u.id]?.few || few.includes(u.id))) continue;
    out[u.id] = { pos: u.pos, worth: u.worth, ...(!stands ? { few: true as const } : raised || cause(u.id) ? {} : { joined: true as const }) };
  }
  return out;
}

/** At which stretch the race of `men` stands now (those it was raised for; who joined them moves no race): where it stood while one of them runs for it; else where most of those who still run do. */
export function raceHeir(men: Readonly<RaceBody>, now: readonly { readonly stretch: number; readonly men: readonly number[] }[], s: number): number {
  let to = s;
  let most = 0;
  let all = 0;
  for (const q of now) {
    const n = q.men.reduce((k, id) => k + (men[id] && !men[id].joined ? 1 : 0), 0);
    if (q.stretch === s && n > 0) return s;
    all += n;
    if (n > most) { most = n; to = q.stretch; }
  }
  return most * 2 > all ? to : s;
}

/** For which stretch a unit runs. `ways[i]`: seconds until it meets stretch i as it goes now (0: it stands within reach; null: it does not). */
export function runsFor(ways: readonly (number | null)[]): { at: number; t: number } | null {
  let best: { at: number; t: number } | null = null;
  ways.forEach((t, at) => { if (t !== null && (!best || t < best.t)) best = { at, t }; });
  return best;
}

export interface RaceInput {
  readonly races: readonly Race[];
  /** Who defends that stretch without the reserve: on its ground at 0, on the march when he is there. */
  readonly holders: (stretch: number) => readonly Arrival[];
  /** The groups of the reserve, those already sent among them. */
  readonly reserve: readonly { readonly id: number; readonly worth: number }[];
  /** How long that group needs to the stretch, from where it is or (`from`) from that post. */
  readonly arrive: (group: number, stretch: number, from?: V2) => number;
  /** The places where the reserve may stand: behind each stretch, on its own ground. */
  readonly posts: readonly { readonly stretch: number; readonly at: V2 }[];
  /** How far a post is from where the reserve stands. */
  readonly away: (at: V2) => number;
  /** Where it stands now (null: nowhere yet, or its place is no longer behind the line). */
  readonly post: V2 | null;
  /** Is it still on its way there? Then it goes there first. */
  readonly onWay?: boolean;
  /** Who was sent where, at the looks before. */
  readonly sent: Readonly<Record<number, number>>;
  readonly units: number;
  /** How much of the reserve may be out at the races at one time (worth); absent: all of it. */
  readonly most?: number;
}
export interface RaceAnswer {
  /** Group -> the stretch it is sent to. It stands until that race is over. */
  readonly sent: Record<number, number>;
  /** Where the rest stands (null: no post is known). */
  readonly post: V2 | null;
  /** The races nobody of the reserve wins, worst first: the line's own matter (a neighbour, or ground given in time). */
  readonly open: readonly number[];
}

/** THE ANSWER TO THE RACES (pure): the one worth most first; who is soonest goes, as many as win it; where they cannot win it nobody goes. */
export function answerRaces(x: RaceInput): RaceAnswer {
  const races = [...x.races].sort((p, q) => q.worth - p.worth || p.stretch - q.stretch);
  const stand = new Set(races.map((r) => r.stretch));
  const have = new Set(x.reserve.map((g) => g.id));
  const sent: Record<number, number> = {};
  for (const [id, s] of Object.entries(x.sent)) if (have.has(Number(id)) && stand.has(s)) sent[Number(id)] = s;
  const open: Race[] = [];
  let out = x.reserve.reduce((n, g) => n + (sent[g.id] !== undefined ? g.worth : 0), 0);
  const with_ = (s: number): Arrival[] => [...x.holders(s), ...x.reserve.filter((g) => sent[g.id] === s).map((g) => ({ t: x.arrive(g.id, s), worth: g.worth }))];
  for (const r of races) {
    const there = with_(r.stretch);
    if (raceGap(r.comes, there, x.units) <= 0) continue;
    const go: number[] = [];
    let won = false;
    for (const g of x.reserve.filter((y) => sent[y.id] === undefined).map((y) => ({ ...y, t: x.arrive(y.id, r.stretch) })).sort((p, q) => p.t - q.t || p.id - q.id)) {
      go.push(g.id);
      there.push({ t: g.t, worth: g.worth });
      if (raceGap(r.comes, there, x.units) <= 0) { won = true; break; }
    }
    // (NOT EVERYBODY IN HAND goes to the races: two or three stand nearly always, and each group that took the place of one sent was sent as well)
    const more = x.reserve.reduce((n, g) => n + (go.includes(g.id) ? g.worth : 0), 0);
    if (won && out + more <= (x.most ?? Infinity)) { for (const id of go) sent[id] = r.stretch; out += more; }
    else open.push(r);
  }
  // THE POST: the one from which what is left wins most of what is lost, by worth. It is judged again when the reserve is there, and left only for a
  // post that wins more by its own worth. (Races come and go at every look: it was called from one end of the line to the other every second, a
  // kilometre and a half apart, and arrived nowhere. Who can win a race in time is sent to it, above.)
  const rest = x.reserve.filter((g) => sent[g.id] === undefined);
  const wins = (at: V2): number => rest.length === 0 ? 0 : open.reduce((n, r) => n + (raceGap(r.comes, [...with_(r.stretch), ...rest.map((g) => ({ t: x.arrive(g.id, r.stretch, at), worth: g.worth }))], x.units) <= 0 ? r.worth : 0), 0);
  let post = x.post;
  let best = post ? wins(post) + rest.reduce((n, g) => n + g.worth, 0) : -1;
  let far = post ? 0 : Infinity;
  if (!post || !x.onWay) for (const p of x.posts) {
    const n = wins(p.at);
    const d = x.away(p.at);
    if (n > best || (n === best && d < far)) { best = n; far = d; post = p.at; }
  }
  return { sent, post: post ? { ...post } : null, open: open.map((r) => r.stretch) };
}
