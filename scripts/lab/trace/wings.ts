import { readFileSync, writeSync } from 'node:fs';
import { buildGameData } from '../../../src/data/loader';
import { ENVELOP_STAT, inPoly, planEnvelop, trappedIn } from '../../../src/sim/envelop';
import { ENVELOP } from '../../../src/sim/envelopTable';
import { groupsOf } from '../../../src/sim/groups/battleGroups';
import type { BattleGroup } from '../../../src/sim/groups/contracts';
import { envelopNeed, FORCE } from '../../../src/sim/groups/forcePlan';
import { forcePlanOf } from '../../../src/sim/groups/forcePlanInput';
import { liftOffer } from '../../../src/sim/liftRide';
import { rideUnsafe } from '../../../src/sim/movement';
import { paceOf } from '../../../src/sim/groups/arrive';
import { pairRate, pairTime } from '../../../src/sim/groups/envelopPair';
import { groupPhase } from '../../../src/sim/groups/groupExec';
import { pocketClosed, ringOfArms } from '../../../src/sim/groups/pocketClosed';
import { MAPS } from '../../../src/sim/maps';
import { updateHeight } from '../../../src/sim/movement';
import { fillRounds } from '../../../src/sim/rounds';
import { SECTOR_COUNT } from '../../../src/sim/sectorTable';
import { boldness, boldTotal, valueOfForce } from '../../../src/sim/sectorAxis';
import { setDirective } from '../../../src/sim/directive';
import { step } from '../../../src/sim/sim';
import { denyRadii } from '../../../src/sim/supplyField';
import { isCutOff } from '../../../src/sim/supplyState';
import type { Unit } from '../../../src/sim/types';
import { dist, type V2 } from '../../../src/sim/vec';
import { FOCUS_AB } from '../../../src/sim/warFocus';
import { emptyMatch, type LabPlace } from '../core/arena';

/**
 * THE PREPARED FRONT ON TWO WINGS PLAIN (docs/LABS.md): two armies stand along the formed line of the map
 * (src/sim/mapWings.ts), West `--ratio` times East (or `--strong 1`: East the stronger), both sides in battle groups
 * under their own HQ, nothing ordered. The question is what the force plan makes of ground for operations
 * in depth: is an envelopment OFFERED (else why not), chosen, do the arms go together, break in, meet, does the ring
 * hold, and what does the defender do. Frozen as the drills are: nothing is produced; a unit that is not cut off has its
 * ammunition back every second (one that is cut off lives on what it carries).
 *
 *   node scripts/lab/trace/wings.mjs [--ratio 2] [--until 600] [--every 20] [--seed 0] [--strong 0]
 *     [--march S]  ENVELOP.marchMaxS for this run
 *     [--noguns]      no anti-tank guns and mortars on either side (the pace of an arm is that of its slowest unit)
 *     [--settle S]    both sides are under `defend` for S s first: the front forms, each side learns what stands
 *                     opposite, and the first operation is chosen on a formed line, not in the first second
 *     [--probe]       at every sample, ask the envelopment's planner for the stronger side whether or not an operation
 *                     is under way (the force plan asks only when none is); the answer changes nothing in the match
 *     [--ways]        each group of an arm or a ring: the way its order names, the legs it marches, where a unit of it is sent
 *     [--pair x,z,x,z] the envelopment takes the pair of entries nearest to these two points, whatever its rating
 *     [--noenvelop]   no pair is offered to either side: the control, thrusts alone
 *     [--pairs]       the pairs of entries of the stronger side when the line is formed, each with its cost and its time
 *     [--only]        the operations' lines alone, not every group
 */
const num = (k: string, d: number): number => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? Number(process.argv[i + 1]) : d; };
const flag = (k: string): boolean => process.argv.includes(`--${k}`);
const ratio = num('ratio', 2);
const until = num('until', 600);
const every = num('every', 20);
const seed = num('seed', 0);
const strong = num('strong', 0);
const settle = num('settle', 0);
ENVELOP.marchMaxS = num('march', ENVELOP.marchMaxS);
const list = (k: string): number[] => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1].split(',').map(Number) : []; };
const pairAt = list('pair');
if (pairAt.length === 4) ENVELOP.only = [{ x: pairAt[0], z: pairAt[1] }, { x: pairAt[2], z: pairAt[3] }];
if (process.argv.includes('--noenvelop')) ENVELOP.maxApartM = 0;
const say = (s: string): void => { writeSync(1, `${s}\n`); };

const read = (f: string): string => readFileSync(`docs/data/${f}`, 'utf8');
const data = buildGameData(read('units.csv'), read('weapons.csv'), read('rules.json'));
FOCUS_AB.duelLeader = false; FOCUS_AB.duelHome = false; // a war in its middle, not the end-game duel
const def = MAPS.two_wings();
const places: LabPlace[] = def.objectives.map((o) => ({ id: o.id, pos: o.pos, kind: o.kind === 'point' ? 'village' : (o.kind as LabPlace['kind']), owner: o.id.startsWith('w_') ? 0 : o.id.startsWith('e_') ? 1 : -1 }));
const match = emptyMatch(data, def, places, data.rules.proposed_defaults.army_scale ?? 1, 420, seed);
const w = match.world;
const turned = (p: V2): V2 => ({ x: def.width - p.x, z: def.depth - p.z });

/** West's line, from the north wing round its bulge to the south wing; East's is this one turned. */
const LINE: readonly V2[] = [[2380, 260], [2420, 640], [2800, 790], [2905, 900], [2800, 1030], [2450, 1180], [2420, 1420], [2480, 1800], [2380, 2180], [2090, 2480], [2070, 2720], [2130, 2980], [2200, 3340]].map(([x, z]) => ({ x, z }));
/** The army once (x ratio): what holds the line, what stands behind it. By the battle group's establishment. */
const ARMY = {
  line: { infantry: 45, mg: 10, mortar: 10, at_gun: 10, engineer: 5 },
  reserve: { infantry: 9, mg: 2, mortar: 2, at_gun: 2, engineer: 1 },
  tanks: { light_tank: 7, medium_tank: 5 },
  guns: { howitzer: 4 },
} as const;
/** Behind the line, West's: the reserve, the tanks in two parks, the guns. */
const BEHIND = { reserve: [{ x: 1780, z: 1420 }, { x: 1780, z: 2230 }], tanks: [{ x: 1950, z: 1330 }, { x: 1900, z: 2260 }], guns: [{ x: 1950, z: 1500 }, { x: 1800, z: 2100 }] } as const;

function along(t: number): V2 {
  const lens = LINE.slice(1).map((b, i) => dist(LINE[i], b));
  let s = t * lens.reduce((a, b) => a + b, 0);
  for (let i = 0; i < lens.length; i++) { if (s <= lens[i]) return { x: LINE[i].x + ((LINE[i + 1].x - LINE[i].x) * s) / lens[i], z: LINE[i].z + ((LINE[i + 1].z - LINE[i].z) * s) / lens[i] }; s -= lens[i]; }
  return LINE[LINE.length - 1];
}
function army(side: number, k: number): void {
  const put = (id: string, p: V2): void => {
    const q = side === 0 ? p : turned(p);
    const at = w.nav(true, 31).nearestPassable(q, 60) ?? q;
    updateHeight(w, w.spawnUnit(side, id, at));
  };
  const list = (o: Readonly<Record<string, number>>): string[] => Object.entries(o).flatMap(([id, n]) => (flag('noguns') && (id === 'at_gun' || id === 'mortar') ? [] : Array.from({ length: Math.round(n * k) }, () => id)));
  // (every class spread over the whole line)
  for (const [id, n] of Object.entries(ARMY.line)) { const us = list({ [id]: n }); us.forEach((_, i) => { const back = id === 'infantry' ? (i % 2) * 35 : 60; const p = along((i + 0.5) / us.length); put(id, { x: p.x - back, z: p.z }); }); }
  const blob = (ids: string[], at: readonly V2[]): void => ids.forEach((id, i) => { const c = at[i % at.length]; const r = 11 * Math.sqrt(Math.floor(i / at.length) + 0.5); put(id, { x: c.x + Math.cos(i * 2.4) * r, z: c.z + Math.sin(i * 2.4) * r }); });
  blob(list(ARMY.reserve), BEHIND.reserve);
  blob(list(ARMY.tanks), BEHIND.tanks);
  blob(list(ARMY.guns), BEHIND.guns);
}
army(strong, ratio);
army(1 - strong, 1);
w.spatial.rebuild(w.aliveUnits);
for (const f of w.factions) for (const id of w.data.units.keys()) f.paused[id] = true;
const money = w.factions.map((f) => ({ p: f.p, m: f.m }));
// THE PRICE OF RIDING, a side: seconds squads rode a lift truck, squads killed aboard (each costs the truck), squads hit aboard, times they got on
const rides = w.factions.map(() => ({ s: 0, lost: 0, hit: 0, on: 0 }));
const aboardWas = new Map<number, number>();
function countRides(): void {
  for (const [id, hp] of aboardWas) { const u = w.units.get(id); const r = rides[u?.owner ?? 0]; if (!u || u.hp <= 0) r.lost++; else if (u.hp < hp) r.hit++; }
  const was = new Set(aboardWas.keys());
  aboardWas.clear();
  for (const u of w.aliveUnits) if (u.hp > 0 && u.liftRide && u.mounted) { const r = rides[u.owner]; r.s++; if (!was.has(u.id)) r.on++; aboardWas.set(u.id, u.hp); }
}
const n0 = w.factions.map((f) => w.unitsOf(f.id).filter((u) => !u.fixed).length);
const t0 = w.time;
say(`Two Wings Plain, ratio ${ratio} : 1 for side ${strong}, seed ${seed}; units ${n0.join(' / ')}; marchMaxS ${ENVELOP.marchMaxS}`);

const P = (p: V2): string => `(${Math.round(p.x)},${Math.round(p.z)})`;
const alive = (g: BattleGroup): Unit[] => g.members.map((id) => w.units.get(id)).filter((u): u is Unit => !!u && u.hp > 0);
const refusals = (from: Record<string, number>): string => Object.entries(SECTOR_COUNT).filter(([k, v]) => k.startsWith('envelopRefused') && v > (from[k] ?? 0)).map(([k, v]) => `${k.slice(15)} ${v - (from[k] ?? 0)}`).join(', ');
interface Seen { id: number; phase: string; since: number }
const seen: (Seen | null)[] = [null, null];
let count = { ...SECTOR_COUNT };
/** Trapped at the sealing, and the most ever cut off, per side. */
const first: Record<string, number> = {};
const mark = (k: string): void => { if (first[k] === undefined) first[k] = Math.round(w.time - t0); };
const cutMax = [0, 0];
const armsSaid = ['', ''];
/** How often an operation of each form was begun. */
const begun: Record<string, number> = {};
let probes = 0;

/**
 * THE FATE OF THE BODY: from the start of an envelopment, every fighting unit of the other side that was ever inside its
 * ring (tails, break-ins, junction), as it truly is, not as it is known. `lost`: gone from the field, last seen inside or
 * outside; `out`: alive and outside at the end of the run; before or after the ring was sealed.
 */
interface Fate { side: number; id: number; ring: V2[]; sealedAt: number | null; atSeal: number; body: Map<number, { inside: boolean; lost: boolean; at: number; cut: boolean }> }
const fates: Fate[] = [];
const fighting = (u: Unit): boolean => u.hp > 0 && u.def.role === 'combat' && !u.fixed;
function track(t: number): void {
  for (const f of w.factions) {
    const op = f.forcePlan?.op;
    if (op?.option.kind !== 'envelop') continue;
    let x = fates.find((y) => y.side === f.id && y.id === op.option.id && y.ring.length > 0 && dist(y.ring[2], op.option.axis[op.option.axis.length - 1]) < 1);
    if (!x) { const o = op.option; fates.push((x = { side: f.id, id: o.id, ring: [o.entry, o.axis[1] ?? o.entry, o.axis[o.axis.length - 1], o.axis2?.[1] ?? o.entry2!, o.entry2!].map((p) => ({ ...p })), sealedAt: null, atSeal: 0, body: new Map() })); }
    if (op.phase === 'sealed' && x.sealedAt === null) { x.sealedAt = t; x.atSeal = w.aliveUnits.filter((u) => u.owner !== f.id && fighting(u) && inPoly(u.pos, x!.ring)).length; }
  }
  for (const x of fates) {
    for (const u of w.unitsOf(1 - x.side)) if (fighting(u)) {
      const inside = inPoly(u.pos, x.ring);
      const b = x.body.get(u.id);
      if (b) { if (b.inside !== inside) b.at = t; b.inside = inside; b.cut ||= isCutOff(w, u); } else if (inside) x.body.set(u.id, { inside, lost: false, at: t, cut: isCutOff(w, u) });
    }
    for (const [id, b] of x.body) if (!b.lost) { const u = w.units.get(id); if (!u || u.hp <= 0) { b.lost = true; b.at = t; } }
  }
}
function fateLine(x: Fate): string {
  const all = [...x.body.values()];
  const n = (g: (b: { inside: boolean; lost: boolean; at: number; cut: boolean }) => boolean): number => all.filter(g).length;
  const late = (b: { at: number }): boolean => x.sealedAt !== null && b.at >= x.sealedAt;
  return `side ${x.side} #${x.id} ring ${x.ring.map(P).join(' ')}: ${x.sealedAt === null ? 'never sealed' : `sealed at ${x.sealedAt} with ${x.atSeal} inside`}; ever inside ${all.length}: lost inside ${n((b) => b.lost && b.inside && !late(b))} before / ${n((b) => b.lost && b.inside && late(b))} after the seal, got out alive ${n((b) => !b.lost && !b.inside && !late(b))} / ${n((b) => !b.lost && !b.inside && late(b))}, got out and lost later ${n((b) => b.lost && !b.inside)}, still inside ${n((b) => !b.lost && b.inside)}; ever cut off ${n((b) => b.cut)}`;
}

const probeCount: Record<string, number> = {};
/** What the planner says now, with the force the plan gives it (the members of the infantry and armour groups). */
function probe(side: number): string {
  const f = w.factions[side];
  const force = groupsOf(w, side).filter((g) => g.kind === 'infantry' || g.kind === 'armour').flatMap(alive);
  const before = { ...SECTOR_COUNT };
  const asked = ENVELOP_STAT.plans;
  const e = planEnvelop(w, f, force, true);
  probes += ENVELOP_STAT.plans - asked;
  const why = e ? 'OFFERED' : Object.keys(SECTOR_COUNT).filter((k) => k.startsWith('envelopRefused') && SECTOR_COUNT[k] > (before[k] ?? 0)).map((k) => k.slice(15)).join(',');
  for (const k of Object.keys(SECTOR_COUNT)) SECTOR_COUNT[k] = before[k] ?? 0;
  probeCount[why] = (probeCount[why] ?? 0) + 1;
  const slow = force.reduce((a, u) => Math.min(a, u.def.speed), Infinity);
  return `${why}; pairs ${ENVELOP_STAT.pairs}, slowest unit ${slow.toFixed(1)} m/s${e ? `; ${e.tails.map(P).join(' and ')} apart ${Math.round(dist(e.tails[0], e.tails[1]))} m, junction ${P(e.junction)}, march ${e.cons.map((c) => Math.round(c.marchS)).join(' / ')} s, inside ${Math.round(100 * e.share)} %, arms ${e.arms.map((a) => a.length).join(' / ')}` : ''}`;
}

/**
 * THE PAIRS OF ENTRIES of the stronger side at the moment the line is formed, each rated from what stands there: what
 * the arms face, the ring, the body; and the TIME by the ways really marched: armour to its entry and round, foot to
 * its entry and on to its place in the ring (first there goes furthest), against the body's way out past the junction
 * (half pace for who is in contact) from the first break-through on.
 */
function pairTable(side: 0 | 1): void {
  const f = w.factions[side];
  const gs = groupsOf(w, f.id).filter((g) => (g.kind === 'infantry' || g.kind === 'armour') && alive(g).length > 0);
  const slowestOf = (g: BattleGroup): number => Math.max(0.5, Math.min(...alive(g).map((u) => u.def.speed)));
  const at = (g: BattleGroup): V2 => { const us = alive(g); return { x: us.reduce((s, u) => s + u.pos.x, 0) / us.length, z: us.reduce((s, u) => s + u.pos.z, 0) / us.length }; };
  const worth = (us: readonly Unit[]): number => valueOfForce(us as Unit[]);
  const G = gs.map((g) => ({ g, c: at(g), v: worth(alive(g)), pace: slowestOf(g), stand: alive(g).filter((u) => u.primary !== null).reduce((n, u) => n + denyRadii(u).deny + 32, 0) }));
  for (const x of G) say(`GROUP ${x.g.name} at ${P(x.c)} worth ${Math.round(x.v)} pace ${x.pace.toFixed(1)} stands on ${Math.round(x.stand)} m`);
  const foes = w.aliveUnits.filter((u) => u.hp > 0 && !u.fixed && u.primary !== null && w.isHostile(f.id, u.owner) && w.knows(f.id, u));
  const ours = w.unitsOf(f.id).filter((u) => u.hp > 0 && u.primary !== null);
  say(`KNOWN ${foes.length} units worth ${Math.round(worth(foes))}; our infantry and armour groups ${Math.round(G.reduce((n, x) => n + x.v, 0))}`);
  const meanG = G.reduce((n, x) => n + x.v, 0) / G.length;
  const frontM = G.reduce((n, x) => n + x.stand, 0) / G.length;
  const near = (p: V2, a: V2, b: V2, m: number): boolean => { const l2 = (b.x - a.x) ** 2 + (b.z - a.z) ** 2; const k = l2 < 1 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / l2)); return dist(p, { x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k }) <= m; };
  const rows: { r: number; s: string }[] = [];
  planEnvelop(w, f, ours.filter((u) => !u.fixed), true, (tails, breaks, junction) => {
    const poly = [tails[0], breaks[0], junction, breaks[1], tails[1]];
    const body = foes.filter((e) => inPoly(e.pos, poly));
    const faced = [0, 1].map((k) => worth(foes.filter((e) => near(e.pos, tails[k], breaks[k], 250) || (near(e.pos, breaks[k], junction, 250) && !inPoly(e.pos, poly)))));
    const ringM = dist(tails[0], junction) + dist(junction, tails[1]);
    const held = (e: Unit): boolean => ours.some((u) => dist(u.pos, e.pos) <= (e.primary?.range ?? 0) + ENVELOP.pinReachM);
    const T = pairTime({ tails, breaks, junction }, G.map((x) => ({ id: x.g.id, armour: x.g.kind === 'armour', at: x.c, mps: paceOf(x.g.kind, x.pace, w.data.rules.proposed_defaults.tempo_move_multiplier ?? 1), standM: x.stand / 2, squads: x.g.kind === 'infantry' ? x.g.members.length : 0 })), body.map((e) => ({ at: e.pos, mps: e.def.speed, worth: worth([e]), held: held(e) })), liftOffer(w, f.id));
    const need = envelopNeed({ faced: Math.max(1, faced[0]) + Math.max(1, faced[1]), ringM, object: worth(body), meanGroup: meanG, frontageM: frontM, minRatio: FORCE.minRatio });
    const outBy = (s: number): number => body.filter((e) => dist(e.pos, junction) / (Math.max(0.5, e.def.speed) * (held(e) ? 0.5 : 1)) + T.knowS <= s).length;
    rows.push({ r: pairRate(T, need.all), s: `entries ${P(tails[0])} and ${P(tails[1])} apart ${Math.round(dist(tails[0], tails[1]))}, junction ${P(junction)}; ring ${Math.round(ringM)} m by ${T.ring.length} groups${T.shortM > 0 ? ` (${Math.round(T.shortM)} m short)` : ''}; inside ${body.length} worth ${Math.round(worth(body))}, in contact ${body.filter(held).length}, faced ${faced.map(Math.round).join('+')}; need ${Math.round(need.all)} (${Math.round(need.spear)}+${Math.round(need.ring)}+${Math.round(need.clear)}); at the entries ${Math.round(T.goS)} s, heads meet ${Math.round(T.meetS)} s, ring stands ${Math.round(T.ringS)} s, riding ${T.riders.length}; caught ${Math.round(T.caught)}; now-rating ${(worth(body) / need.all).toFixed(2)}, out by 180/420/660 s ${[180, 420, 660].map(outBy).join('/')}, caught per need ${(T.caught / need.all).toFixed(3)}, per need and hour ${pairRate(T, need.all).toFixed(3)}` });
    return 'looked';
  });
  rows.sort((p, q) => q.r - p.r);
  rows.forEach((x, k) => say(`PAIR ${k + 1}/${rows.length} ${x.s}`));
}

/**
 * WHY THE POCKET IS NOT CLOSED: pocketClosed's own answer for the envelopment under way, each open way with the nearest
 * unit of the ring and why it denies nothing there; and the same question if the units on the march counted where they
 * are, and if every group stood along the ground its task names. The state is put back: the match is not changed.
 */
const refusedAt: Record<number, string> = {};
let pocketLast: string[] = [];
function pocketLook(t: number): string | null {
  for (const f of w.factions) {
    const m = f.forcePlan;
    const o = m?.op?.option;
    if (!m || !o || o.kind !== 'envelop' || !o.axis2) continue;
    const arms: [V2[], V2[]] = [o.axis, o.axis2];
    const ask = () => pocketClosed(w, f, arms, () => 1);
    const a = ask();
    const poly = ringOfArms(arms);
    const inside = w.aliveUnits.filter((u) => u.hp > 0 && !u.fixed && u.primary !== null && w.isHostile(f.id, u.owner) && inPoly(u.pos, poly));
    const gs = groupsOf(w, f.id).filter((g) => (m.given[g.id] ?? '').includes(`:${o.id}:`));
    const moving = (u: Unit): boolean => u.order6?.purpose === 'move';
    const us = gs.flatMap(alive).filter((u) => u.primary !== null);
    const [marching, routing] = [us.filter((u) => moving(u) && !u.routing), us.filter((u) => u.routing)];
    const keep = us.map((u) => ({ u, x: u.pos.x, z: u.pos.z, o: u.order6 }));
    for (const u of marching) u.order6 = undefined;
    const b = ask();
    for (const g of gs.filter((x) => (m.given[x.id] ?? '').startsWith('block:') && x.task)) {
      const area = g.task!.area;
      const own = alive(g).filter((u) => !u.routing);
      own.forEach((u, k) => { const s = own.length > 1 ? k / (own.length - 1) : 0.5; u.pos.x = area.a.x + (area.b.x - area.a.x) * s; u.pos.z = area.a.z + (area.b.z - area.a.z) * s; });
    }
    const c = ask();
    for (const q of keep) { q.u.pos.x = q.x; q.u.pos.z = q.z; q.u.order6 = q.o; }
    const line = `POCKET t=${t} side ${f.id} #${o.id} ${m.op!.phase}: ${a.closed ? 'CLOSED' : 'open'} (${a.why}); inside ${inside.length} (known ${a.body.length}), cut off ${inside.filter((u) => isCutOff(w, u)).length}; the operation's units: standing ${us.length - marching.length - routing.length}, marching ${marching.length}, routing ${routing.length}; if the marching counted: ${b.closed ? 'closed' : b.why}; if every ring group stood on its ground: ${c.closed ? 'closed' : c.why}`;
    pocketLast = [line];
    for (const x of a.ways) {
      const near = (list: readonly Unit[]): string => { const u = [...list].sort((p, q) => dist(p.pos, x.gate) - dist(q.pos, x.gate))[0]; return u ? `${u.def.id} at ${Math.round(dist(u.pos, x.gate))} m (denies ${Math.round(denyRadii(u).deny)}${u.routing ? ', routing' : moving(u) ? ', marching' : ''})` : 'none'; };
      pocketLast.push(`   ${x.heldBy.length ? `held by ${x.heldBy.join(',')}` : 'OPEN'} way at ${P(x.gate)} to ${x.capital ? 'the capital' : P(x.goal)}, ${Math.round(x.routeM)} m; nearest unit of ours ${near(w.unitsOf(f.id).filter((u) => u.hp > 0 && u.primary !== null))}, standing ${near(w.unitsOf(f.id).filter((u) => u.hp > 0 && u.primary !== null && !moving(u) && !u.routing))}`);
    }
    for (const g of gs) {
      const own = alive(g).filter((u) => u.primary !== null);
      const mid = g.task ? { x: (g.task.area.a.x + g.task.area.b.x) / 2, z: (g.task.area.a.z + g.task.area.b.z) / 2 } : null;
      pocketLast.push(`   ${g.name} ${m.given[g.id]} ${g.state}: ${own.length} units, standing ${own.filter((u) => !moving(u) && !u.routing).length}; ${mid && own.length ? `its middle ${Math.round(dist({ x: own.reduce((s, u) => s + u.pos.x, 0) / own.length, z: own.reduce((s, u) => s + u.pos.z, 0) / own.length }, mid))} m from its ground of ${Math.round(dist(g.task!.area.a, g.task!.area.b))} m` : ''}`);
    }
    return line;
  }
  return null;
}

// (as a player's directive: it alone binds the plan; `advance` hands the side back to its HQ)
const order = (kind: 'defend' | 'advance'): void => { for (const f of w.factions) if (f.directive.kind !== kind || !f.directive.manual) setDirective(w, f, kind, null, null, true, kind === 'defend'); };
if (settle > 0) order('defend');
const cpu0 = process.cpuUsage();
while (w.time - t0 < until && !w.result) {
  step(match);
  w.fx.length = 0;
  if (w.tick % w.tickHz !== 0) continue;
  countRides();
  const t = Math.round(w.time - t0);
  w.factions.forEach((f, k) => { f.p = money[k].p; f.m = money[k].m; });
  if (t < settle) order('defend');
  // (why an envelopment that the ground offers is not chosen, as the plan says it at that look)
  for (const f of w.factions) { const r = forcePlanOf(f)?.refused.find((x) => x.startsWith('#100000')); if (r && r.replace(/[0-9]+/g, '') !== refusedAt[f.id]) { refusedAt[f.id] = r.replace(/[0-9]+/g, ''); say(`t=${t} side ${f.id} does not envelop: ${r}`); } }
  if (flag('pairs') && t === Math.max(1, settle)) pairTable(strong as 0 | 1);
  if (settle > 0 && t === settle) { order('advance'); say(`t=${t} the line is formed: both HQs decide for themselves`); }
  const cut = [0, 0];
  for (const u of w.aliveUnits) if (u.hp > 0) { if (isCutOff(w, u)) cut[u.owner]++; else { u.ammo = 1; fillRounds(u); } }
  for (const s of [0, 1]) cutMax[s] = Math.max(cutMax[s], cut[s]);
  track(t);
  // what changes between two samples: an operation begun, its phase, its end
  for (const f of w.factions) {
    const m = f.forcePlan;
    const op = m?.op ?? null;
    const was = seen[f.id];
    if (op && (!was || was.id !== op.option.id || was.phase !== op.phase || was.since !== op.since)) {
      const o = op.option;
      say(`t=${t} side ${f.id} ${was?.id === o.id && was.phase !== op.phase ? 'PHASE' : 'BEGINS'} #${o.id} ${o.kind} ${op.phase}${op.limited ? ' (limited)' : ''}: ${o.axis.map(P).join('-')}${o.axis2 ? ` and ${o.axis2.map(P).join('-')}` : ''}; enemy ${Math.round(o.enemy)}${o.enemy2 !== undefined ? ` / ${Math.round(o.enemy2)}` : ''}`);
      mark(`side ${f.id} ${o.kind} ${op.phase}`);
      if (was?.phase !== 'assault' || op.phase === 'assault') { const k = `side ${f.id} ${o.kind}`; begun[k] = (begun[k] ?? 0) + 1; }
    }
    if (was && (!op || op.option.id !== was.id || op.since !== was.since && op.phase === 'assault')) { const e = m?.ended?.[m.ended.length - 1]; say(`t=${t} side ${f.id} ENDS #${was.id}: ${e ? `${e.kind} ${e.reason} after ${Math.round(e.age)} s. ${e.detail ?? ''}` : '?'}`); }
    seen[f.id] = op ? { id: op.option.id, phase: op.phase, since: op.since } : null;
    // (the arms of an envelopment: when each goes, when each is through, when they meet)
    if (op?.option.kind === 'envelop') {
      const o = op.option;
      const j = o.axis[o.axis.length - 1];
      const heads = [0, 1].map((k) => groupsOf(w, f.id).filter((g) => m!.given[g.id]?.startsWith(`attack:${o.id}:${k}`) || m!.given[g.id]?.startsWith(`feed:${o.id}:${k}`)).flatMap(alive).sort((p, q) => dist(p.pos, j) - dist(q.pos, j)));
      const names = [0, 1].map((k) => groupsOf(w, f.id).filter((g) => m!.given[g.id]?.startsWith(`attack:${o.id}:${k}`)).map((g) => { if (g.task?.go !== false && g.task?.kind === 'attack') mark(`side ${f.id} arm ${k} goes`); return `${g.name} ${g.state}`; }).join('+'));
      heads.forEach((us, k) => { const h = us[Math.floor(us.length / 5)]; if (!h) return; const br = (k === 0 ? o.axis : o.axis2!)[1]; if (dist(h.pos, j) < dist(br, j)) mark(`side ${f.id} arm ${k} past its break-in`); if (dist(h.pos, j) < ENVELOP.linkM) mark(`side ${f.id} arm ${k} at the junction`); });
      if (t % every === 0) { const ring = [o.entry, o.axis[1], j, o.axis2![1], o.entry2!]; say(`t=${t} side ${f.id} arms: ${heads.map((us, k) => `${k}: ${us.length} units, head ${us.length ? Math.round(dist(us[Math.floor(us.length / 5)].pos, j)) : '-'} m, middle ${us.length ? Math.round(dist(us[us.length >> 1].pos, j)) : '-'} m from the junction (${names[k]})`).join(' | ')}; enemy inside the ring ${trappedIn(w, f, ring).length}, cut off ${cut[1 - f.id]}`); }
    }
  }
  for (const f of w.factions) { const op = f.forcePlan?.op; const now = op ? JSON.stringify([op.option.id, op.armAgain ?? [0, 0], op.meet ?? null, (op.held ?? []).map((x) => !!x)]) : ''; if (op?.option.kind === 'envelop' && now !== armsSaid[f.id]) say(`ARMS t=${t} side ${f.id} held ${(op.held ?? []).map((x, k) => (x ? `${k} (${Math.round(x.own)} against ${Math.round(x.foe)})` : '')).filter(Boolean).join(' ') || '-'}; sent again ${(op.armAgain ?? [0, 0]).join(' / ')}${op.meet ? `; arm ${op.meet.arm} goes to meet at ${P(op.meet.at)}` : ''}`); armsSaid[f.id] = now; }
  // THE RING: how much of it is stood on (metres its groups on the spot deny, against its length), who is still coming, who rides, and what the enemy has near each entry
  if (t % every === 0) for (const f of w.factions) {
    const m = f.forcePlan; const o = m?.op?.option;
    if (!m || !o || o.kind !== 'envelop' || !o.axis2) continue;
    const rows = [0, 1].map((k) => groupsOf(w, f.id).filter((g) => m.given[g.id] === `block:${o.id}:${k}` && alive(g).length > 0));
    const s = rows.map((gs, k) => {
      const len = dist((k === 0 ? o.axis : o.axis2!)[0], o.axis[o.axis.length - 1]);
      const near = (g: BattleGroup): number => { const a = g.task!.area; const l2 = (a.b.x - a.a.x) ** 2 + (a.b.z - a.a.z) ** 2; const c = g.centre; const u = l2 < 1 ? 0 : Math.max(0, Math.min(1, ((c.x - a.a.x) * (a.b.x - a.a.x) + (c.z - a.a.z) * (a.b.z - a.a.z)) / l2)); return dist(c, { x: a.a.x + (a.b.x - a.a.x) * u, z: a.a.z + (a.b.z - a.a.z) * u }); };
      const on = gs.filter((g) => g.task?.kind === 'block' && near(g) <= 150);
      const stood = on.reduce((n, g) => n + alive(g).filter((u) => u.primary !== null).reduce((q, u) => q + denyRadii(u).deny + 32, 0) / 2, 0);
      const foe = w.aliveUnits.filter((u) => u.hp > 0 && !u.fixed && u.primary !== null && w.isHostile(f.id, u.owner) && dist(u.pos, (k === 0 ? o.axis : o.axis2!)[0]) <= 700).length;
      return `${k}: ${gs.length} groups, ${on.length} on the ring = ${Math.min(100, Math.round((100 * stood) / len))} %, coming ${gs.filter((g) => !on.includes(g)).map((g) => `${g.kind === 'armour' ? 'a' : 'i'}${Math.round(near(g))}`).join(' ') || '-'}, aboard ${gs.flatMap(alive).filter((u) => u.mounted).length}, enemy within 700 m of the entry ${foe}`;
    });
    say(`RING t=${t} side ${f.id} ${m.op!.ringAt === undefined ? 'gathering' : `since the go ${Math.round(w.time - m.op!.ringAt)} s`}: ${s.join(' | ')}; trucks free ${liftOffer(w, f.id).trucks}`);
  }
  if (t % 240 === 0) say(`RIDES t=${t}: ${rides.map((r, k) => `side ${k}: ${r.s} squad-seconds aboard, got on ${r.on}, hit aboard ${r.hit}, lost with the truck ${r.lost}`).join(' | ')}`);
  if (t % 240 === 0) { say(`AT t=${t}: units left ${w.factions.map((f) => w.unitsOf(f.id).filter((u) => u.hp > 0 && !u.fixed).length).join(' / ')} of ${n0.join(' / ')}; places ${w.factions.map((f) => w.objectives.filter((o) => o.owner === f.id).length).join(' / ')}`); for (const x of fates) say(`BODY t=${t} ${fateLine(x)}`); }
  if (t % every !== 0) continue;
  if (flag('ways')) for (const f of w.factions) for (const g of groupsOf(w, f.id)) {
    const given = f.forcePlan?.given[g.id] ?? '';
    if (!/^(block|attack):/.test(given) || !g.task) continue;
    const own = alive(g);
    const move = own.find((u) => u.order6?.purpose === 'move')?.order6;
    const lead = own.find((u) => u.path.length > u.pathIdx);
    // (why it walks: what the lift asks of a group, liftRide.offerGroupLift)
    const lg = g.exec?.legs ?? []; const li = g.exec?.leg ?? 0;
    const left = g.exec?.phase === 'march' && lg[li] ? lg.slice(li + 1).reduce((n, q, i) => n + dist(lg[li + i], q), dist(g.centre, lg[li])) : 0;
    const close = own.filter((u) => rideUnsafe(w, u));
    const lift = `; lift: ${Math.round(left)} m left, named ${f.forcePlan?.riders?.includes(g.id) ? 'yes' : 'no'}, ${close.length} of ${own.length} on a road under fire, ${own.filter((u) => u.routing).length} routing, ${own.filter((u) => u.liftRide).length} with a ticket`;
    say(`WAY t=${t} ${g.name} ${given} ${g.exec?.phase}: ordered ${g.task.axis?.map(P).join('-') ?? 'no axis'}; legs ${g.exec?.legs.map(P).join('-')} (now ${g.exec?.leg});${g.exec?.way?.length ? ` the assault's way from ${g.exec.start ? P(g.exec.start) : '-'}: ${g.exec.way.map(P).join('-')} (now ${g.exec.wp}); go ${g.task.go ?? '-'};` : ''} a unit's order ${move ? `move to ${P(move.area.a)}` : 'none to move'}; stands ${own.length ? P({ x: own.reduce((s, u) => s + u.pos.x, 0) / own.length, z: own.reduce((s, u) => s + u.pos.z, 0) / own.length }) : '-'}${lead ? `; ${own.filter((u) => u.mounted).length} aboard; its first mover at ${P(lead.pos)} bound for ${lead.dest ? P(lead.dest) : '-'} by ${lead.path.slice(lead.pathIdx).filter((_, i, a) => i % Math.max(1, Math.ceil(a.length / 7)) === 0 || i === a.length - 1).map(P).join('-')}` : ''}${lift}`);
  }
  const pocket = pocketLook(t);
  if (pocket) say(pocket);
  for (const f of w.factions) {
    const plan = forcePlanOf(f);
    const gs = groupsOf(w, f.id);
    const us = w.unitsOf(f.id).filter((u) => u.hp > 0 && !u.fixed);
    const kinds: Record<string, number> = {};
    for (const g of gs) kinds[`${g.task?.kind ?? 'none'}/${g.state}`] = (kinds[`${g.task?.kind ?? 'none'}/${g.state}`] ?? 0) + 1;
    say(`t=${t} side ${f.id}: units ${us.length}/${n0[f.id]} routing ${us.filter((u) => u.routing).length} cut ${cut[f.id]}; superiority ${boldTotal(w, f).toFixed(2)} boldness ${boldness(w, f).toFixed(2)}; places ${w.objectives.filter((o) => o.owner === f.id).length}; op ${plan?.main ? `#${plan.main.option.id} ${plan.main.option.kind} ${plan.main.phase} first ${plan.main.first.map((x) => x.length).join('+')} second ${plan.main.second.length}` : `none (${plan?.idle ?? '-'})`}; pairs ${ENVELOP_STAT.pairs}`);
    say(`      groups ${Object.entries(kinds).sort().map(([k, v]) => `${k} ${v}`).join(', ')}${plan?.refused.length ? `; refused ${plan.refused.slice(0, 4).join(' ; ')}` : ''}`);
    if (!flag('only')) for (const g of gs) if (g.task && !['hold', 'garrison', 'screen', 'support'].includes(g.task.kind)) say(`        ${g.name} ${g.task.kind}${g.task.go === false ? ' (no go)' : ''} e${g.task.echelon ?? '-'} ${g.state}/${groupPhase(g) ?? '-'} ${g.reason.replace('reason.group.', '')} ${alive(g).length}u ${P(g.centre)} -> ${P(g.task.area.a)}-${P(g.task.area.b)}`);
  }
  for (const f of w.factions) {
    const m = f.forcePlan;
    if (m?.envAsk && !m.op?.option.kind.startsWith('env')) say(`      side ${f.id} envelopment: ${m.envAsk.why || 'the ground offers one'}`);
    for (const x of (m?.armLog ?? []).filter((y) => y.at - t0 > t - every)) say(`      side ${f.id} second arm asked at t=${Math.round(x.at - t0)} for #${x.id} (${x.on}): ${x.why}`);
  }
  if (flag('probe')) say(`      probe, side ${strong}: ${probe(strong)}`);
  const r = refusals(count);
  if (r) say(`      no envelopment (both sides, since the last sample): ${r}`);
  count = { ...SECTOR_COUNT };
}
const c = process.cpuUsage(cpu0);
say(`operations begun ${JSON.stringify(begun)}; the planner of envelopments was asked ${ENVELOP_STAT.plans - probes} times (superiority enough)`);
say(`END t=${Math.round(w.time - t0)}: first times ${JSON.stringify(first)}; most cut off ${cutMax.join(' / ')}; units left ${w.factions.map((f) => w.unitsOf(f.id).filter((u) => u.hp > 0 && !u.fixed).length).join(' / ')} of ${n0.join(' / ')}; places ${w.factions.map((f) => w.objectives.filter((o) => o.owner === f.id).length).join(' / ')}; CPU ${Math.round((c.user + c.system) / 1e6)} s`);
if (flag('probe')) say(`probe, side ${strong}, all samples: ${JSON.stringify(probeCount)}`);
for (const x of pocketLast) say(x);
for (const x of fates) say(`BODY ${fateLine(x)}`);
say(`COST the pair was asked ${ENVELOP_STAT.plans} times, ${ENVELOP_STAT.planMs} ms in all`);
for (const f of w.factions) for (const e of f.forcePlan?.ended ?? []) say(`ended: side ${f.id} ${e.kind}#${e.id} ${e.reason} at ${Math.round(e.at - t0)} after ${Math.round(e.age)} s. ${e.detail ?? ''}`);
for (const f of w.factions) say(`side ${f.id} operations: ${(f.forcePlan?.ended ?? []).map((e) => `#${e.id} ${e.kind} ${e.reason} at ${Math.round(e.at - t0)} (${Math.round(e.age)} s)`).join('; ') || 'none ended'}; break-ins answered: ${(f.forcePlan?.counterLog ?? []).map((x) => `${Math.round(x.at - t0)} ${x.why}`).join('; ') || 'none'}`);
