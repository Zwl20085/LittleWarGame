import { cancelMission } from './fireMission';
import { missionLive } from './fireTable';
import { cancelArrow6 } from './groups/playerOrders';
import { playerTakes } from './worksHold';
import {
  armyGuess, createPacts, endReason, enter, enterBlock, groupKey, leave, leaveBlock, mayAsk, proposals, refuse, sidesOut, toWar,
  type DiplomacyRules, type EndReason, type PactState, type Proposal, type Worths,
} from './pactRules';
import { allyGround, groundOf } from './pactGround';
import type { Match } from './sim';
import { isCommander } from './formulas';
import { unitValue } from './strength';
import type { Faction, Unit } from './types';
import { dist } from './vec';
import type { World } from './world';

/**
 * 6.0 PACTS (docs/V6_DESIGN.md §10): the layer ABOVE the plan. It owns `world.hostile`; plan, groups and units go on asking
 * `isHostile` and know nothing of pacts. The rules and the hard limit are in pactRules.ts; here the balance is read from what
 * each side knows, the table is changed, and what was aimed at a new ally is laid down.
 *
 * Off (world.pacts = null) with two sides, in 2v2 and where the set-up says no: then nothing here runs.
 */
export const diplomacyOf = (w: World): DiplomacyRules | null => w.data.rules.diplomacy ?? null;

export function initPacts(w: World): void {
  const on = w.config.pacts === true && w.config.teams !== '2v2' && w.factions.length >= 3 && !!diplomacyOf(w);
  w.pacts = on ? createPacts(w.factions.length) : null;
}

/** Does this side decide by itself (an HQ), or is it asked (a player who commands)? */
const decides = (f: Faction): boolean => !f.isPlayer || f.autoCommand;

/** Does he count in an army's worth? */
const fights = (u: Unit): boolean => !u.fixed && u.primary !== null && !isCommander(u.def);
const whole = (u: Unit): number => u.def.costP + u.def.costM;
const standing = (w: World, f: number, v: (u: Unit) => number): number => w.unitsOf(f).reduce((n, u) => n + (u.hp > 0 && fights(u) ? v(u) : 0), 0);

/** Means a minute from the capital and the places a side holds, by the public tables; what it makes of them is its own affair. */
function meansPerMin(w: World, f: number): number {
  const r = w.data.rules;
  const e = r.economy;
  const terr = r.territory;
  const k = (r.proposed_defaults.army_scale ?? 1) * (r.proposed_defaults.army_scale_income_factor ?? 1);
  let n = (e.base_income_p_per_min + e.base_income_m_per_min + e.allocated_income_per_min * (e.allocation_default[0] + e.allocation_default[1])) * (terr?.capital_income_share ?? 1);
  for (const o of w.objectives) if (o.owner === f) n += terr && o.kind ? ((terr.income_p_per_min[o.kind] ?? 0) + (terr.income_m_per_min[o.kind] ?? 0)) * k : e.node_p_per_min;
  return n;
}

function tallySecond(w: World, st: PactState): void {
  const e = w.data.rules.economy;
  const t = (st.tally ??= { start: w.factions.map((f) => standing(w, f.id, whole)), means: w.factions.map(() => e.starting_p + e.starting_m), dead: w.factions.map(() => new Array<number>(1 << w.factions.length).fill(0)) });
  for (const f of w.factions) if (f.alive) t.means[f.id] += meansPerMin(w, f.id) / 60;
}

/** Before the dead leave the lists (sim.step): who has fallen, and which sides know it. */
export function tallyDead(w: World): void {
  const t = w.pacts?.tally;
  if (!t) return;
  for (const u of w.aliveUnits) {
    if (u.hp > 0 || !fights(u)) continue;
    let mask = 1 << u.owner;
    for (const f of w.factions) if (w.knows(f.id, u)) mask |= 1 << f.id;
    t.dead[u.owner][mask] += whole(u);
  }
}

/**
 * What each army is worth by what `us` know together: their own as they are (they tell); the others' by pactRules.armyGuess, or simply what
 * is known where there is no fog. The same reckoning makes and ends a pact: before it the sides that would join, in it the members.
 */
export function worthBy(w: World, us: readonly number[]): number[] {
  const t = w.config.infoMode === 'open' ? undefined : w.pacts?.tally;
  const known: Record<string, number> = {};
  for (const s of us) { const k = w.factions[s].command.defence?.known ?? {}; for (const id in k) known[id] = Math.max(known[id] ?? 0, k[id].v); }
  const seen = w.factions.map(() => 0);
  const cost = w.factions.map(() => 0);
  for (const id in known) { const u = w.unitAlive(Number(id)); if (u && fights(u)) { seen[u.owner] += known[id]; cost[u.owner] += whole(u); } }
  const all = (v: (u: Unit) => number): number => (t ? us.reduce((n, s) => n + standing(w, s, v), 0) : 0);
  const own = { sides: us, standing: all(whole), worth: all(unitValue) };
  return w.factions.map((e) => (!e.alive ? 0 : us.includes(e.id) ? standing(w, e.id, unitValue) : t ? armyGuess(t, own, e.id, seen[e.id], cost[e.id]) : seen[e.id]));
}

/** worth[v][x]: the same as side v knows it, with its allies. */
export function worthsOf(w: World): number[][] {
  return w.factions.map((f) => (f.alive ? worthBy(w, w.factions.filter((x) => x.id === f.id || (x.alive && w.inPact(f.id, x.id))).map((x) => x.id)) : w.factions.map(() => 0)));
}

const alives = (w: World): boolean[] => w.factions.map((f) => f.alive);
const names = (w: World, m: readonly number[]): string => m.map((s) => w.factions[s].roman).join(' + ');
const x10 = (r: number): string => r.toFixed(1);

function tellAll(w: World, key: string, params: (f: number) => Record<string, string | number>, severity: 'info' | 'warn' | 'alert'): void {
  for (const f of w.factions) if (f.alive) w.note(f.id, key, params(f.id), severity);
}

/** The table everybody asks, from the set-up's table and the pact in force (a pact under notice still holds its fire). */
export function applyTable(w: World): void {
  const m = w.pacts?.pact?.members ?? [];
  for (let a = 0; a < w.hostile.length; a++) for (let b = 0; b < w.hostile.length; b++) w.hostile[a][b] = w.rivals(a, b) && !(m.includes(a) && m.includes(b));
  cutLines(w);
}

/** The line is cut at once, not at its next turn: a front has vanished, or stands again. */
function cutLines(w: World): void {
  for (const f of w.factions) if (f.command.sectors) { f.command.sectors.cutAt = 0; f.command.sectors.contactAt = 0; }
}

/** Peace between the members: whatever was aimed at each other is laid down (shells in the air still land). */
function layDown(w: World, members: readonly number[]): void {
  const ally = (a: number, b: number): boolean => a !== b && members.includes(a) && members.includes(b);
  for (const u of w.aliveUnits) {
    if (!members.includes(u.owner)) continue;
    u.passOf = undefined;
    const t = u.targetId !== null ? w.units.get(u.targetId) : undefined;
    if (t && ally(u.owner, t.owner)) { u.targetId = null; u.targetScore = 0; }
    const at = u.manual?.type === 'focus' ? w.units.get(u.manual.targetId) : undefined;
    if (at && ally(u.owner, at.owner)) u.manual = u.queue.shift() ?? null;
  }
  for (const m of members) {
    const f = w.factions[m];
    for (const x of [...(f.command.fire?.missions ?? [])]) {
      if (missionLive(x) && allyGround(w, m, { x: (x.shape.a.x + x.shape.b.x) / 2, z: (x.shape.a.z + x.shape.b.z) / 2 })) cancelMission(w, f, x.id);
    }
    for (const t of [...f.command.tasks.list]) if (allyGround(w, m, t.axis[t.axis.length - 1])) cancelArrow6(w, f, t.id);
    // (his units are no longer enemies: neither seen nor remembered as such)
    for (const id of [...w.visibleTo[m]]) { const u = w.units.get(id); if (u && ally(m, u.owner)) w.visibleTo[m].delete(id); }
    for (const id of [...w.lastSeen[m].keys()]) { const u = w.units.get(id); if (u && ally(m, u.owner)) w.lastSeen[m].delete(id); }
  }
}

function make(w: World, st: PactState, r: DiplomacyRules, p: Proposal): boolean {
  if (!enter(st, r, p.members, p.against, p.ratio, w.time)) return false;
  st.offer = null;
  applyTable(w);
  layDown(w, st.pact!.members);
  tellAll(w, 'log.pactMade', () => ({ sides: names(w, st.pact!.members), foe: w.factions[p.against].roman, ratio: x10(p.ratio) }), 'alert');
  return true;
}

const END_NOTE: Record<EndReason, string> = { balance: 'log.pactEnd.balance', grown: 'log.pactEnd.grown', left: 'log.pactEnd.left', out: 'log.pactEnd.out' };

function tellEnd(w: World, st: PactState, reason: EndReason): void {
  cutLines(w); // (the line counts him as an enemy from now on)
  tellAll(w, END_NOTE[reason], () => ({ sides: names(w, st.pact!.members), s: diplomacyOf(w)!.notice_s }), 'alert');
}

/** Units of the members that stand on another member's ground. */
function strangers(w: World, members: readonly number[]): { u: Unit; host: number }[] {
  const out: { u: Unit; host: number }[] = [];
  for (const m of members) for (const u of w.unitsOf(m)) {
    if (u.hp <= 0 || u.fixed) continue;
    const host = groundOf(w, u.pos);
    if (host !== m && members.includes(host)) out.push({ u, host });
  }
  return out;
}

/** The way home: to its side's nearest place (a side that commands by itself is told, and leads its own men). */
function sendHome(w: World, u: Unit): void {
  if (!decides(w.factions[u.owner]) || u.manual || u.routing) return;
  let to = w.hqPos(u.owner);
  for (const o of w.objectives) if (o.owner === u.owner && dist(o.pos, u.pos) < dist(to, u.pos)) to = o.pos;
  playerTakes(u);
  u.manual = { type: 'move', dest: { ...to }, arrivedAt: null, hold: false };
  u.thinkAt = 0;
  u.repathAt = 0;
}

/** The notice: everybody goes home and mans his own line; war when nobody is left on the other's ground, not before notice_min_s and at the latest after notice_s. */
function noticeSecond(w: World, st: PactState, r: DiplomacyRules): void {
  const p = st.pact!;
  const away = strangers(w, p.members);
  if (w.time - p.notice!.at < (away.length ? r.notice_s : r.notice_min_s)) {
    for (const s of away) sendHome(w, s.u);
    return;
  }
  const members = [...p.members];
  toWar(st, w.time);
  applyTable(w);
  st.passUntil = w.time + r.notice_s;
  for (const s of away) { s.u.passOf = s.host; sendHome(w, s.u); }
  tellAll(w, 'log.pactWar', () => ({ sides: names(w, members) }), 'alert');
}

/** Safe conduct of who was still there: until he is off his former partner's ground, and never longer than the notice. */
function passSecond(w: World, st: PactState): void {
  if (st.passUntil === undefined) return;
  let any = false;
  for (const u of w.aliveUnits) {
    if (u.passOf === undefined) continue;
    if (w.time >= st.passUntil || groundOf(w, u.pos) !== u.passOf) u.passOf = undefined;
    else { any = true; sendHome(w, u); }
  }
  if (!any) st.passUntil = undefined;
}

/** The strong one is warned in time, by what HE knows: the others may unite against him. */
function warnStrong(w: World, st: PactState, r: DiplomacyRules, worth: Worths): void {
  const alive = alives(w);
  if (st.pact || st.offer || alive.filter(Boolean).length < 3) return;
  for (const f of w.factions) {
    if (!f.alive || !f.isPlayer || w.time - (st.warnedAt ?? -Infinity) < r.change_every_s) continue;
    const weak = alive.map((_, s) => s).filter((s) => alive[s] && s !== f.id && worth[f.id][f.id] >= r.end_margin * r.ratio * worth[f.id][s]);
    if (weak.length < 2) continue;
    st.warnedAt = w.time;
    w.note(f.id, 'log.pactWarn', { sides: names(w, weak) }, 'warn');
  }
}

/** Once a second (sim.step), the balance every look_s. */
export function pactSecond(match: Match): void {
  const w = match.world;
  const st = w.pacts;
  const r = diplomacyOf(w);
  if (!st || !r) return;
  tallySecond(w, st);
  const had = st.pact;
  const noticed = !!had?.notice;
  const before = had ? groupKey(had.members) : '';
  sidesOut(st, alives(w), w.time);
  if (before !== (st.pact ? groupKey(st.pact.members) : '')) applyTable(w);
  if (st.pact?.notice && !noticed) tellEnd(w, st, st.pact.notice.reason);
  passSecond(w, st);
  if (st.pact?.notice) { noticeSecond(w, st, r); return; }
  if (st.pact) { const p = st.pact; const at = (p.places ??= []); w.objectives.forEach((o, k) => { if (p.members.includes(o.owner)) at[k] = o.owner; }); }
  if (st.offer && w.time >= st.offer.until) answerPact(w, st.offer.to, false);
  if (Math.round(w.time) % r.look_s !== 0) return;
  const worth = worthsOf(w);
  const alive = alives(w);
  const judges = w.factions.map((f) => f.alive && decides(f));
  if (st.pact) {
    const p = st.pact;
    const v = p.members.find((m) => judges[m]) ?? p.members[0];
    p.ratio = worth[v][p.against] / Math.max(1, p.members.reduce((n, m) => n + worth[v][m], 0));
    const e = leaveBlock(st, r, w.time) ? null : endReason(st, r, worth, judges);
    if (e && leave(st, r, e.reason, e.by, w.time)) { st.offer = null; tellEnd(w, st, e.reason); return; }
  }
  warnStrong(w, st, r, worth);
  if (st.offer) return;
  for (const p of proposals(st, r, (eyes) => worthBy(w, eyes), alive, judges)) {
    if (enterBlock(st, r, p.members, w.time) || !mayAsk(st, r, p)) continue;
    const asked = p.members.find((m) => !judges[m]);
    if (asked === undefined) { make(w, st, r, p); return; }
    st.offer = { ...p, to: asked, at: w.time, until: w.time + r.answer_s };
    w.note(asked, 'log.pactOffer', { sides: names(w, p.members.filter((m) => m !== asked)), foe: w.factions[p.against].roman, s: r.answer_s }, 'alert');
    return;
  }
}

export type PactFail = 'PACT_OFF' | 'PACT_LIMIT' | 'PACT_NO_REASON' | 'PACT_NONE' | 'BAD_VALUE';

/** The player's answer to an offer (no answer in time is a no). */
export function answerPact(w: World, by: number, yes: boolean): PactFail | null {
  const st = w.pacts;
  const r = diplomacyOf(w);
  if (!st || !r) return 'PACT_OFF';
  const o = st.offer;
  if (!o || o.to !== by) return 'PACT_NONE';
  if (yes) return make(w, st, r, o) ? null : 'PACT_LIMIT';
  st.offer = null;
  refuse(st, o, by);
  return null;
}

/** The player asks side `to` for a pact: it agrees when by ITS knowledge there is a reason, and the limit allows. */
export function askPact(w: World, by: number, to: number): PactFail | null {
  const st = w.pacts;
  const r = diplomacyOf(w);
  if (!st || !r) return 'PACT_OFF';
  if (!Number.isInteger(to) || to === by || !w.factions[to]?.alive) return 'BAD_VALUE';
  // (whoever else is in the same danger joins in the same act, like among the HQs)
  const fit = proposals(st, r, (eyes) => worthBy(w, eyes), alives(w), w.factions.map((f) => f.alive && f.id !== by)).filter((p) => p.members.includes(by) && p.members.includes(to));
  if (!fit.length) return enterBlock(st, r, [...new Set([...(st.pact?.members ?? []), by, to])], w.time) ? 'PACT_LIMIT' : 'PACT_NO_REASON';
  return fit.some((p) => make(w, st, r, p)) ? null : 'PACT_LIMIT';
}

/** The player ends the pact: only when the limit allows it, like everybody. */
export function endPact(w: World, by: number): PactFail | null {
  const st = w.pacts;
  const r = diplomacyOf(w);
  if (!st || !r) return 'PACT_OFF';
  if (!st.pact?.members.includes(by)) return 'PACT_NONE';
  const p = st.pact;
  if (!leave(st, r, 'left', by, w.time)) return 'PACT_LIMIT';
  st.offer = null;
  refuse(st, p, by); // (nor does his own HQ make it again at once)
  tellEnd(w, st, 'left');
  return null;
}
