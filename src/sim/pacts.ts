import { callHome } from './air';
import { cancelMission } from './fireMission';
import { missionLive } from './fireTable';
import { cancelArrow6 } from './groups/playerOrders';
import { clearDuty } from './engineerDuty';
import {
  createPacts, endReason, enter, enterBlock, groupKey, leave, leaveBlock, mayAsk, proposals, reasonFor, refuse, sidesOut, toWar,
  type DiplomacyRules, type EndReason, type PactState, type Proposal, type Worths,
} from './pactRules';
import { groupOf } from './groups/battleGroups';
import { cancelSalvo } from './groups/salvoPlan';
import { allyGround, cutOffPlaces, farFrom, groundOf } from './pactGround';
import type { Match } from './sim';
import { worthBy } from './armyWorth';
import type { Faction, Unit } from './types';
import { dist, type V2 } from './vec';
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

/** Does this side judge the balance by itself (an HQ), or does the player do it? (The player is asked before he enters a pact in any case: `askedOf`.) */
const decides = (f: Faction): boolean => !f.isPlayer || f.autoCommand;

/** Whom a pact needs the word of: a player who commands himself, and one whose HQ does when he would enter (then his silence is a yes, else a no). */
function askedOf(w: World, p: Proposal): number | undefined {
  const cur = w.pacts?.pact?.members ?? [];
  return p.members.find((m) => !decides(w.factions[m])) ?? p.members.find((m) => w.factions[m].isPlayer && !cur.includes(m));
}

/** The time for the answer is over. An HQ says yes for its player if the reason still stands. */
function offerOver(w: World, st: PactState, r: DiplomacyRules): void {
  const o = st.offer!;
  if (!decides(w.factions[o.to])) { answerPact(w, o.to, false); return; }
  st.offer = null;
  // (with the margin of a pact that stands: one offer after the other would lapse while the balance is about there)
  if (reasonFor(worthBy(w, o.members), alives(w), r, o.members, o.members) === o.against) make(w, st, r, o);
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
    for (const x of [...(f.salvo?.asks ?? [])]) if (allyGround(w, m, x.at)) cancelSalvo(f, x.id);
    f.railBooks = f.railBooks?.filter((b) => !allyGround(w, m, b.at));
    for (const g of w.wings) if (g.owner === m && (g.kind === 'attack' || g.kind === 'bomber') && (g.order?.kind === 'place' || g.order?.kind === 'unit') && allyGround(w, m, g.order.at)) g.order = null;
    // (an attacker on its way there turns back; the bombers pass over his towns: air.overTowns)
    for (const p of w.planes) if (p.owner === m && p.kind === 'attack' && p.aim && allyGround(w, m, p.aim)) callHome(w, p);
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
  tellAll(w, END_NOTE[reason], () => ({ sides: names(w, st.pact!.members), a: Math.round(diplomacyOf(w)!.notice_min_s / 60), b: Math.round(diplomacyOf(w)!.notice_s / 60) }), 'alert');
}

/** Units of the members that stand on another member's ground, not just over the border. */
function strangers(w: World, members: readonly number[]): { u: Unit; host: number }[] {
  const out: { u: Unit; host: number }[] = [];
  for (const m of members) for (const u of w.unitsOf(m)) {
    if (u.hp <= 0 || u.fixed || u.railGun) continue; // (a railway gun stands on its own side's line)
    const host = groundOf(w, u.pos);
    if (host !== m && members.includes(host) && farFrom(w, m, u.pos)) out.push({ u, host });
  }
  return out;
}

/** The places a side's men go home to: those whose ground hangs together with its capital's (not a town of its own in the middle of the other's land). */
function homesOf(w: World, f: number): V2[] {
  const cut = cutOffPlaces(w, f);
  return [w.hqPos(f), ...w.objectives.filter((o, k) => o.owner === f && !cut.includes(k)).map((o) => o.pos)];
}

/** Is he on the way home (`ManualTask.home`)? */
const goesHome = (u: Unit): boolean => u.manual?.type === 'move' && !!u.manual.home;

/** The way home, for the player's men too; only what he has ordered himself goes first: a squad he sent, a group on his arrow or line. */
function sendHome(w: World, away: readonly Unit[]): void {
  const homes = new Map<number, V2[]>();
  for (const u of away) {
    if (u.routing || u.manual || groupOf(w, u)?.task?.byPlayer) continue; // (on his way already, or the player's)
    if (!homes.has(u.owner)) homes.set(u.owner, homesOf(w, u.owner));
    const all = homes.get(u.owner)!;
    const nav = w.navFor(u);
    const here = nav.regionFrom(u.pos);
    const dry = all.filter((p) => nav.regionFrom(p) === here);
    if (!dry.length) continue; // (over the water: his group sees to it)
    const to = dry.reduce((a, b) => (dist(b, u.pos) < dist(a, u.pos) ? b : a));
    clearDuty(u);
    u.manual = { type: 'move', dest: { ...to }, arrivedAt: null, hold: false, home: true };
    u.thinkAt = 0;
    u.repathAt = 0;
  }
}

/**
 * Who is on his own side's ground again is his group's, if what it has for him is there too (else it would lead him straight back: he goes home
 * first); and who has got the player's order in the meantime, at once. `all`: there is no more notice and no safe conduct.
 */
function homeAgain(w: World, all = false): void {
  for (const u of w.aliveUnits) {
    if (!goesHome(u)) continue;
    const task = groupOf(w, u)?.task;
    if (!all && !task?.byPlayer) {
      const area = task && (u.order6?.area ?? task.area);
      if (!area || groundOf(w, u.pos) !== u.owner || farFrom(w, u.owner, { x: (area.a.x + area.b.x) / 2, z: (area.a.z + area.b.z) / 2 })) continue;
    }
    u.manual = u.queue.shift() ?? null;
    u.thinkAt = 0;
  }
}

/**
 * The notice: everybody goes home and mans his own line, nobody fires. When nobody is left on the other's ground (not before notice_min_s, and at
 * the latest at notice_s) the hour of the war is set and told to all, war_in_s ahead: it takes nobody unawares.
 */
function noticeSecond(w: World, st: PactState, r: DiplomacyRules): void {
  const p = st.pact!;
  const n = p.notice!;
  const guests = strangers(w, p.members);
  const away = guests.map((s) => s.u);
  const gone = w.time - n.at;
  if (n.warAt === undefined && gone >= (away.length ? r.notice_s : r.notice_min_s) - r.war_in_s) {
    n.warAt = w.time + r.war_in_s;
    tellAll(w, 'log.pactSoon', () => ({ sides: names(w, p.members), s: r.war_in_s }), 'alert');
  }
  sendHome(w, away);
  homeAgain(w);
  if (n.warAt === undefined || w.time < n.warAt) return;
  const members = [...p.members];
  toWar(st, w.time);
  applyTable(w);
  st.passUntil = w.time + r.pass_s;
  for (const s of guests) if (leaves(w, s.u)) s.u.passOf = s.host;
  tellAll(w, 'log.pactWar', () => ({ sides: names(w, members) }), 'alert');
}

/** Safe conduct is for who leaves, also when the player leads him out himself; not for who stands there by his order. */
const leaves = (w: World, u: Unit): boolean => u.routing || u.manual?.type === 'retreat' || (u.manual?.type === 'move' && groundOf(w, u.manual.dest) === u.owner);

/** Safe conduct of who was still there: until he is off his former partner's ground, and never longer than pass_s. */
function passSecond(w: World, st: PactState): void {
  if (st.passUntil === undefined) return;
  const under = w.aliveUnits.filter((u) => u.passOf !== undefined);
  const over = w.time >= st.passUntil;
  const away = over ? [] : under.filter((u) => groundOf(w, u.pos) === u.passOf);
  sendHome(w, away);
  homeAgain(w);
  const still = new Set(away.filter((u) => leaves(w, u)).map((u) => u.id));
  for (const u of under) if (!still.has(u.id)) u.passOf = undefined;
  if (!still.size) { homeAgain(w, true); st.passUntil = undefined; }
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
  const had = st.pact;
  const noticed = !!had?.notice;
  const before = had ? groupKey(had.members) : '';
  sidesOut(st, alives(w), w.time);
  if (before !== (st.pact ? groupKey(st.pact.members) : '')) applyTable(w);
  if (st.pact?.notice && !noticed) tellEnd(w, st, st.pact.notice.reason);
  if (noticed && !st.pact) homeAgain(w, true); // (a member is out of the war)
  passSecond(w, st);
  if (st.pact?.notice) { noticeSecond(w, st, r); return; }
  if (st.pact) { const p = st.pact; const at = (p.places ??= []); w.objectives.forEach((o, k) => { if (p.members.includes(o.owner)) at[k] = o.owner; }); }
  if (st.offer && w.time >= st.offer.until) offerOver(w, st, r);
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
    if (enterBlock(st, r, p.members, w.time) || !mayAsk(st, r, p, worth)) continue;
    const asked = askedOf(w, p);
    if (asked === undefined) { make(w, st, r, p); return; }
    st.offer = { ...p, to: asked, at: w.time, until: w.time + r.answer_s };
    w.note(asked, judges[asked] ? 'log.pactOfferAuto' : 'log.pactOffer', { sides: names(w, p.members.filter((m) => m !== asked)), foe: w.factions[p.against].roman, s: r.answer_s }, 'alert');
    return;
  }
}

export type PactFail = 'PACT_OFF' | 'PACT_LIMIT' | 'PACT_NO_REASON' | 'PACT_NONE' | 'BAD_VALUE';

/** The player's answer to an offer (no answer in time: offerOver). */
export function answerPact(w: World, by: number, yes: boolean): PactFail | null {
  const st = w.pacts;
  const r = diplomacyOf(w);
  if (!st || !r) return 'PACT_OFF';
  const o = st.offer;
  if (!o || o.to !== by) return 'PACT_NONE';
  if (yes) return make(w, st, r, o) ? null : 'PACT_LIMIT';
  st.offer = null;
  refuse(st, o.against, by, worthsOf(w));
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
  refuse(st, p.against, by, worthsOf(w)); // (nor does his own HQ make it again at once)
  tellEnd(w, st, 'left');
  return null;
}
