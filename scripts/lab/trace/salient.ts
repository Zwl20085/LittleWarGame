import { readFileSync, writeSync } from 'node:fs';
import { buildGameData } from '../../../src/data/loader';
import { groupsOf } from '../../../src/sim/groups/battleGroups';
import { FORCE_IN, forcePlanOf } from '../../../src/sim/groups/forcePlanInput';
import { updateHeight } from '../../../src/sim/movement';
import { fillRounds } from '../../../src/sim/rounds';
import { setDirective } from '../../../src/sim/directive';
import { step } from '../../../src/sim/sim';
import { isCutOff } from '../../../src/sim/supplyState';
import type { Unit } from '../../../src/sim/types';
import { dist, type V2 } from '../../../src/sim/vec';
import { FOCUS_AB } from '../../../src/sim/warFocus';
import { emptyMatch, labMap, type LabPlace } from '../core/arena';

/**
 * A PIECE OF THE LINE CUT OUT (docs/LABS.md): East holds a line of about four battle groups, of which `--share` stands in a salient round a town
 * before it; West has `--ratio` times as many of everything opposite. Both sides form first (`--settle` s under `defend`), then West alone is
 * told to attack. Frozen as the drills are: nothing is produced, who is not cut off has his ammunition back every second. What is
 * read: pincers begun and shut, who was inside, his losses and ours, the ground at the end.
 *
 *   node scripts/lab/trace/salient.mjs [--ratio 2] [--seed 0] [--until 600] [--settle 60] [--share 0.4] [--nopincer] [--every 60] [--groups]
 */
const num = (k: string, d: number): number => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? Number(process.argv[i + 1]) : d; };
const flag = (k: string): boolean => process.argv.includes(`--${k}`);
const [ratio, seed, until, settle, share, every] = [num('ratio', 2), num('seed', 0), num('until', 600), num('settle', 60), num('share', 0.4), num('every', 60)];
if (flag('nopincer')) (FORCE_IN as { pincers?: number }).pincers = 0;
const say = (s: string): void => { writeSync(1, `${s}\n`); };
const read = (f: string): string => readFileSync(`docs/data/${f}`, 'utf8');
const data = buildGameData(read('units.csv'), read('weapons.csv'), read('rules.json'));
FOCUS_AB.duelLeader = false; FOCUS_AB.duelHome = false; // (a war in its middle, not the end-game duel)
const W = 4000;
const D = 2800;
const Z = D / 2;
const TOWN = { x: 2000, z: Z };
const places: LabPlace[] = [
  { id: 'town', pos: TOWN, kind: 'town', owner: 1, buildings: 14, radius: 90 },
  { id: 'rear', pos: { x: 2800, z: Z }, kind: 'village', owner: 1 }, { id: 'north', pos: { x: 2700, z: 500 }, kind: 'village', owner: 1 }, { id: 'south', pos: { x: 2700, z: D - 500 }, kind: 'village', owner: 1 },
  { id: 'w0', pos: { x: 900, z: Z }, kind: 'village', owner: 0 }, { id: 'w1', pos: { x: 900, z: 500 }, kind: 'village', owner: 0 }, { id: 'w2', pos: { x: 900, z: D - 500 }, kind: 'village', owner: 0 },
];
const map = labMap({ id: 'lab_salient', width: W, depth: D, capitals: [{ x: 250, z: Z }, { x: W - 250, z: Z }], places, rivers: [], roads: [[{ x: 250, z: Z }, { x: 900, z: Z }, TOWN, { x: 2800, z: Z }, { x: W - 250, z: Z }]] });
const match = emptyMatch(data, map, places, data.rules.proposed_defaults.army_scale ?? 1, 420, seed);
const w = match.world;
const put = (side: number, id: string, p: V2): Unit => { const u = w.spawnUnit(side, id, w.nav(true, 31).nearestPassable(p, 60) ?? p); updateHeight(w, u); return u; };
/** The army once: four battle groups' foot and guns, some tanks, a battery. */
const ONCE = { infantry: 40, mg: 8, mortar: 8, at_gun: 8, engineer: 4, light_tank: 4, medium_tank: 4, howitzer: 2 } as const;
const gap = 420;
const front = (z: number): number => (Math.abs(z - Z) <= 260 ? TOWN.x - 90 : TOWN.x + 330); // East's first men
const salient = new Set<number>();
for (const side of [0, 1]) for (const [id, n0] of Object.entries(ONCE)) {
  const n = Math.round(n0 * (side === 0 ? ratio : 1));
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const heavy = id.endsWith('tank') || id === 'howitzer';
    if (side === 1) {
      const inIt = !heavy && t < share;
      const z = inIt ? Z - 230 + (460 * t) / share : ((q: number): number => (q < 0.5 ? 350 + q * 2 * (Z - 300 - 350) : Z + 300 + (q - 0.5) * 2 * (D - 350 - Z - 300)))((heavy ? t : (t - share) / (1 - share)));
      const u = put(1, id, { x: front(z) + (heavy ? 350 : (i % 3) * 45), z });
      if (inIt) salient.add(u.id);
    } else { const z = 350 + t * (D - 700); put(0, id, { x: Math.min(front(z), TOWN.x + 100) - gap - (heavy ? 300 : (i % 4) * 45), z }); }
  }
}
w.spatial.rebuild(w.aliveUnits);
for (const f of w.factions) for (const id of w.data.units.keys()) f.paused[id] = true;
const money = w.factions.map((f) => ({ p: f.p, m: f.m }));
const alive = (o: number): Unit[] => w.unitsOf(o).filter((u) => u.hp > 0 && !u.fixed);
const n0 = [alive(0).length, alive(1).length];
const t0 = w.time;
const P = (p: V2): string => `(${Math.round(p.x)},${Math.round(p.z)})`;
function inPoly(p: V2, poly: readonly V2[]): boolean {
  let is = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i]; const b = poly[j]; if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) is = !is; }
  return is;
}
interface Ring { at: number; ring: V2[]; shut: number | null; inside0: number; ever: Set<number>; insideNow: Set<number>; lostIn: number; lostAfter: number }
const rings: Ring[] = [];
let ring: Ring | null = null;
let opKey = '';
let endedN = 0;
const begun: Record<string, number> = {};
let cut = 0;
say(`salient ratio ${ratio} seed ${seed}: units ${n0.join(' / ')}, in the salient ${salient.size}${flag('nopincer') ? ', no pincers' : ''}`);
for (const f of w.factions) setDirective(w, f, 'defend', null, null, true, true);
let told = false;
for (let t = 1; t <= until; t++) {
  if (!told && t > settle) { told = true; setDirective(w, w.factions[0], 'advance', null, null, true); }
  while (w.time - t0 < t && !w.result) { step(match); w.fx.length = 0; }
  w.factions.forEach((f, i) => { f.p = money[i].p; f.m = money[i].m; });
  for (const u of w.aliveUnits) if (!isCutOff(w, u)) { u.ammo = 1; fillRounds(u); } else if (u.owner === 1) cut++;
  const m = w.factions[0].forcePlan;
  const op = m?.op;
  for (const e of (m?.ended ?? []).filter((x) => x.at > t0 + endedN)) { say(`t=${t} ENDS #${e.id} ${e.kind} ${e.reason} after ${Math.round(e.age)} s; ${(e.detail ?? '').slice(0, 300)}`); if (e.reason === 'sealed' && ring) { ring.shut = t; ring.inside0 = alive(1).filter((u) => inPoly(u.pos, ring!.ring)).length; } }
  endedN = w.time - t0;
  const key = op ? `${op.option.id}|${op.since}` : '';
  const closing = op?.phase === 'sealed' && opKey.startsWith(`${op.option.id}|`); // (the same pincer, shut)
  if (closing) opKey = key;
  if (key !== opKey) {
    opKey = key;
    ring = null;
    if (op) {
      const o = op.option;
      say(`   not chosen: ${(forcePlanOf(w.factions[0])?.refused ?? []).filter((x) => x.startsWith('#')).join(' | ').slice(0, 700)}`);
      begun[o.kind] = (begun[o.kind] ?? 0) + 1;
      say(`t=${t} BEGINS #${o.id} ${o.kind}${o.forward ? ' forward' : ''} ${o.axis.map(P).join('-')}${o.axis2 ? ` and ${o.axis2.map(P).join('-')}` : ''}; enemy ${Math.round(o.enemy)}${o.enemy2 ? ` / ${Math.round(o.enemy2)}` : ''}${o.object ? `, object ${Math.round(o.object)}` : ''}`);
      if (o.kind === 'envelop' && o.axis2) rings.push((ring = { at: t, ring: [o.axis[0], o.axis[1], o.axis[2], o.axis2[1], o.axis2[0]].map((p) => ({ ...p })), shut: null, inside0: 0, ever: new Set(), insideNow: new Set(), lostIn: 0, lostAfter: 0 }));
    } else if (m) say(`t=${t} none: ${(m as unknown as { idle?: string }).idle ?? ''}`);
  }
  if (ring) {
    const r: Ring = ring;
    const now = new Set(alive(1).filter((u) => inPoly(u.pos, r.ring)).map((u) => u.id));
    for (const id of r.insideNow) if (!now.has(id)) { const u = w.units.get(id); if (!u || u.hp <= 0) { r.lostIn++; if (r.shut !== null) r.lostAfter++; } }
    for (const id of now) r.ever.add(id);
    r.insideNow = now;
  }
  if (t % every === 0) {
    say(`t=${t} units ${alive(0).length} / ${alive(1).length}; salient ${[...salient].filter((id) => (w.units.get(id)?.hp ?? 0) > 0).length}; op ${op ? `#${op.option.id} ${op.phase}${op.through ? ' through' : ''}` : 'none'}`);
    if (flag('groups')) for (const g of groupsOf(w, 0)) if (g.members.length > 0) say(`   g${g.id} ${g.kind} ${P(g.centre)} ${m?.given[g.id] ?? '-'} ${g.state}/${g.reason ?? ''} ${g.exec?.phase ?? ''}`);
  }
}
// the ground: of the cells of 100 m, those nearer to one of ours than to one of his
let own = 0;
let all = 0;
for (let x = 50; x < W; x += 100) for (let z = 50; z < D; z += 100) {
  const near = (o: number): number => alive(o).reduce((b, u) => Math.min(b, dist(u.pos, { x, z })), Infinity);
  all++;
  if (near(0) < near(1)) own++;
}
for (const r of rings) say(`RING at ${r.at} ${r.ring.map(P).join(' ')}: ${r.shut === null ? 'not shut' : `shut at ${r.shut} with ${r.inside0} inside`}; ever inside ${r.ever.size}, destroyed inside ${r.lostIn}, of them after the shutting ${r.lostAfter}`);
say(`END ${JSON.stringify({ ratio, seed, single: begun.single ?? 0, pincer: begun.envelop ?? 0, shut: rings.filter((r) => r.shut !== null).length, inside: rings.reduce((n, r) => n + r.lostIn, 0), ownLost: n0[0] - alive(0).length, hisLost: n0[1] - alive(1).length, his: n0[1], salientLost: [...salient].filter((id) => (w.units.get(id)?.hp ?? 0) <= 0).length, salient: salient.size, ground: Math.round((own / all) * 100), places: w.objectives.filter((o) => o.owner === 0).length, cutUnitS: cut })}`);
