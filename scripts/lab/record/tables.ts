import { bandName, BANDS, bump, MOTIONS, OTHER, PLACES, STATES, WORKS, type State, type Sums, type WarRecord } from './record';

/** Tables out of war records: one generic shape that the terminal, the CSV files, the HTML report and the comparison share. */
export type KeyKind = 'killer' | 'class' | 'weapon' | 'band' | 'place' | 'motion' | 'plate' | 'cause' | 'side' | 'time';
/** `sum`: a count or total per war (a zero is a zero, and its noise is at least that of a count). */
export interface Col { readonly key: string; readonly en: string; readonly zh: string; readonly d: number; readonly pct?: boolean; readonly sum?: boolean; readonly of?: 'class' | 'side' }
export interface Row { readonly key: readonly string[]; readonly cells: readonly number[] }
export interface Table {
  readonly id: string;
  readonly en: string;
  readonly zh: string;
  readonly keys: readonly KeyKind[];
  readonly cols: readonly Col[];
  readonly rows: readonly Row[];
  /** A matrix: cells are shaded by value; the last row and column are totals. */
  readonly heat?: boolean;
}

export const CLASS_ORDER: readonly string[] = ['infantry', 'motor_inf', 'recon', 'engineer', 'mg', 'mortar', 'howitzer', 'salvo_launcher', 'tactical_launcher', 'missile_launcher', 'rail_gun_light', 'rail_gun_heavy', 'rail_gun_super', 'at_gun', 'aa_gun', 'light_tank', 'medium_tank', 'heavy_tank', 'supply_truck', 'commander', 'train', WORKS, OTHER, 'friendly', 'surrendered', 'evacuated'];
const rank = (order: readonly string[], k: string): number => { const i = order.indexOf(k); return i < 0 ? order.length : i; };
const byOrder = (order: readonly string[]) => (a: string, b: string): number => rank(order, a) - rank(order, b) || (a < b ? -1 : a > b ? 1 : 0);
const div = (a: number, b: number): number => (b > 0 ? a / b : NaN);
const total = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0);

/** Mean war of several: every sum divided by the number of wars; first times are the mean of the wars that saw one. */
export function meanWar(rs: readonly WarRecord[]): WarRecord {
  if (rs.length === 1) return rs[0];
  const n = rs.length;
  const add = (f: (r: WarRecord) => Sums): Sums => {
    const out: Sums = {};
    for (const r of rs) for (const [k, v] of Object.entries(f(r))) bump(out, k, v.map((x) => x / n));
    return out;
  };
  const firsts: Sums = {};
  for (const k of new Set(rs.flatMap((r) => Object.keys(r.firsts)))) {
    firsts[k] = [0, 1, 2].map((i) => { const v = rs.map((r) => r.firsts[k]?.[i] ?? -1).filter((x) => x >= 0); return v.length ? total(v) / v.length : -1; });
  }
  return {
    ...rs[0], seconds: total(rs.map((r) => r.seconds)) / n, firsts,
    hits: add((r) => r.hits), shots: add((r) => r.shots), bands: add((r) => r.bands), victims: add((r) => r.victims), plates: add((r) => r.plates), alive: add((r) => r.alive),
    where: add((r) => r.where), removed: add((r) => r.removed), built: add((r) => r.built), units: add((r) => r.units), ground: add((r) => r.ground),
  };
}

/** Sums grouped again: `pick` names the group of a key ("" leaves the entry out). */
function group(s: Sums, pick: (k: readonly string[]) => string): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const [key, v] of Object.entries(s)) {
    const g = pick(key.split('|'));
    if (g === '') continue;
    const r = out.get(g);
    if (!r) out.set(g, [...v]);
    else v.forEach((x, i) => { r[i] += x; });
  }
  return out;
}

const col = (key: string, en: string, zh: string, d = 0, more: Partial<Col> = {}): Col => ({ key, en, zh, d, ...more });
const sum = (key: string, en: string, zh: string, d = 0): Col => col(key, en, zh, d, { sum: true });
const pc = (key: string, en: string, zh: string, d = 0): Col => col(key, en, zh, d, { pct: true });

type Cells = Map<string, Map<string, number>>;
const put = (m: Cells, row: string, c: string, v: number): void => {
  const r = m.get(row) ?? new Map<string, number>();
  r.set(c, (r.get(c) ?? 0) + v);
  m.set(row, r);
};

const NOT_FIRE: ReadonlySet<string> = new Set(['friendly', 'surrendered', 'evacuated']);

function matrix(id: string, en: string, zh: string, m: Cells): Table {
  const rows = [...m.keys()].filter((k) => total([...m.get(k)!.values()]) > 0).sort(byOrder(CLASS_ORDER));
  const cols = [...new Set(rows.flatMap((r) => [...m.get(r)!.keys()].filter((c) => m.get(r)!.get(c)! > 0)))].sort(byOrder(CLASS_ORDER));
  const line = (r: string): number[] => cols.map((c) => m.get(r)!.get(c) ?? 0);
  const lines = rows.map(line);
  // The share is of what fire did: own fire, prisoners and evacuations are listed, not shared out.
  const byFire = (r: string): boolean => !NOT_FIRE.has(r);
  const all = total(lines.map(total));
  const fired = total(lines.filter((_, i) => byFire(rows[i])).map(total));
  const sums = cols.map((_, i) => total(lines.map((l) => l[i])));
  return {
    id, en, zh, keys: ['killer'], heat: true,
    cols: [...cols.map((c) => col(c, c, c, 0, { sum: true, of: 'class' })), sum('total', 'total', '合计'), pc('share', '% of fire', '火力占比 %', 1)],
    rows: [...rows.map((r, i) => ({ key: [r], cells: [...lines[i], total(lines[i]), byFire(r) ? div(total(lines[i]), fired) : NaN] })), { key: ['total'], cells: [...sums, all, fired > 0 ? 1 : NaN] }],
  };
}

/** Every table of the mean war of `rs`, for all sides (`side` null) or one: what that side did and what it suffered. */
export function tablesOf(rs: readonly WarRecord[], side: number | null = null): Table[] {
  const r = meanWar(rs);
  const S = side === null ? null : String(side);
  const mine = (s: string): boolean => S === null || s === S;
  const enemy = (a: string, v: string): boolean => a !== v;
  const out: Table[] = [];

  // a, b: killer x victim, damage. A whole-war matrix holds every loss; a side's comes twice, made and suffered.
  const mats = (pickA: (a: string, v: string) => boolean): [Cells, Cells] => {
    const kills: Cells = new Map();
    const dmg: Cells = new Map();
    for (const [k, v] of Object.entries(r.hits)) {
      const [, a, ac, , vs, vc] = k.split('|');
      if (!pickA(a, vs)) continue;
      const row = enemy(a, vs) ? ac : 'friendly';
      put(dmg, row, vc, v[2]);
      if (v[4] > 0) put(kills, row, vc, v[4]);
    }
    for (const [k, v] of Object.entries(r.removed)) { const [, vs, vc, cause, by] = k.split('|'); if (pickA(by, vs)) put(kills, cause, vc, v[0]); }
    return [kills, dmg];
  };
  const made = mats((a, v) => S === null || (a === S && v !== S));
  out.push(matrix('casualty', side === null ? 'casualty matrix: killer (down) x victim' : 'kills made: own class x victim', side === null ? '伤亡矩阵：击毁者（行）× 被毁者（列）' : '本方击毁：本方兵种 × 敌方兵种', made[0]));
  if (S !== null) { const l = mats((_, v) => v === S); out.push(matrix('losses', 'losses suffered: enemy class x own class', '本方损失：敌方兵种 × 本方兵种', l[0]), matrix('taken', 'damage taken: enemy class x own class', '本方承受伤害：敌方兵种 × 本方兵种', l[1])); }
  out.push(matrix('damage', side === null ? 'damage matrix (hp removed): attacker (down) x victim' : 'damage done: own class x victim', side === null ? '伤害矩阵（实际扣除生命）：攻击者（行）× 承受者（列）' : '本方造成伤害：本方兵种 × 敌方兵种', made[1]));

  // c, d, e: per class
  const units = group(r.units, ([s, c]) => (mine(s) ? c : ''));
  const did = group(r.hits, ([, a, ac, , vs]) => (mine(a) && enemy(a, vs) ? ac : ''));
  const got = group(r.hits, ([, , , , vs, vc]) => (mine(vs) ? vc : ''));
  // Grenades strike without a round of their own: they stay out of the hit rate.
  const fires = new Set(Object.entries(r.shots).filter(([, v]) => v[0] > 0).map(([k]) => k.split('|')[3]));
  const shot = group(r.shots, ([, s, c, w]) => (mine(s) && fires.has(w) ? c : ''));
  const live = group(r.alive, ([, s, c]) => (mine(s) ? c : ''));
  const cost = (c: string): number => (c === WORKS ? 0 : r.classes[c]?.cost ?? 0);
  const paid = new Map<string, number>();
  for (const [k, v] of Object.entries(r.hits)) { const [, a, ac, , vs, vc] = k.split('|'); if (mine(a) && enemy(a, vs)) paid.set(ac, (paid.get(ac) ?? 0) + v[4] * cost(vc)); }
  const ids = [...new Set([...units.keys(), ...did.keys()])].sort(byOrder(CLASS_ORDER));
  const z5 = [0, 0, 0, 0, 0];
  const z6 = [...z5, 0];
  const st = (v: readonly number[] | undefined, s: State): number => v?.[3 + STATES.indexOf(s)] ?? 0;
  const classRow = (c: string, u: readonly number[], d: readonly number[], g: readonly number[], s: readonly number[], l: readonly number[] | undefined, killed: number, lost: number, fielded: number): Row => ({
    key: [c],
    cells: [u[0], u[1], u[5], u[3], div(l?.[0] ?? 0, r.seconds), d[4], div(d[4], u[5]), d[2], g[2], s[0], div(s[2], s[0]), div(d[2], s[0]), div(d[3], d[2] + d[3]), lost, killed, div(d[2], fielded), div(u[4], u[5]), div(l?.[1] ?? 0, l?.[0] ?? 0)],
  });
  const rowOf = (c: string): Row => { const u = units.get(c) ?? z6; return classRow(c, u, did.get(c) ?? z5, got.get(c) ?? z5, shot.get(c) ?? z5, live.get(c), paid.get(c) ?? 0, u[5] * cost(c), (u[0] + u[1]) * cost(c)); };
  const add = (m: Map<string, number[]>, n: number): number[] => ids.reduce((a, c) => a.map((x, i) => x + (m.get(c)?.[i] ?? 0)), new Array<number>(n).fill(0));
  const uAll = add(units, 6);
  out.push({
    id: 'class', en: 'per class', zh: '各兵种总表', keys: ['class'],
    cols: [
      sum('start', 'start', '开局'), sum('came', 'came', '投入'), sum('lost', 'lost', '损失'), sum('alive', 'alive', '存活'), col('avgN', 'avg n', '平均在场', 1), sum('kills', 'kills', '击毁'), col('kl', 'K/L', '毁损比', 2),
      sum('dmg', 'dmg done', '造成伤害'), sum('taken', 'dmg taken', '承受伤害'), sum('shots', 'rounds', '射击次数'), pc('hit', 'hit %', '命中 %'), col('perShot', 'dmg/round', '每发伤害', 1), pc('over', 'overkill %', '溢出 %'),
      sum('costLost', 'cost lost', '损失造价'), sum('costKilled', 'cost killed', '击毁造价'), col('perCost', 'dmg/cost', '伤害/造价', 2), col('life', 'life s', '阵亡者寿命 s'), pc('ammo', 'ammo %', '平均弹药 %'),
    ],
    rows: [...ids.map(rowOf), classRow('total', uAll, add(did, 5), add(got, 5), add(shot, 4), add(live, 3), total([...paid.values()]), total(ids.map((c) => (units.get(c)?.[5] ?? 0) * cost(c))), total(ids.map((c) => ((units.get(c)?.[0] ?? 0) + (units.get(c)?.[1] ?? 0)) * cost(c))))],
  });
  const armed = ids.filter((c) => (live.get(c)?.[0] ?? 0) > 0 && (c === WORKS || (r.classes[c]?.nominal ?? 0) > 0));
  out.push({
    id: 'dps', en: 'damage per second', zh: '每秒伤害 DPS', keys: ['class'],
    cols: [col('alive', 'dmg / unit-s alive', '在场 DPS', 2), col('firing', 'dmg / s firing', '开火 DPS', 1), col('nominal', 'nominal', '面板 DPS', 1), pc('ofNominal', 'firing/nominal %', '开火/面板 %'), pc('aliveOf', 'alive/nominal %', '在场/面板 %', 1), pc('time', 'time firing %', '开火时间 %', 1), pc('hit', 'hit %', '命中 %'), col('perHit', 'dmg / round that hit', '命中每发伤害', 1), pc('kept', 'effect %: damage / what the rounds carry', '生效 %')],
    rows: armed.map((c) => {
      const l = live.get(c)!;
      const d = did.get(c) ?? z5;
      const s = shot.get(c) ?? z5;
      const n = c === WORKS ? NaN : r.classes[c].nominal;
      const f = div(d[2], st(l, 'firing'));
      return { key: [c], cells: [div(d[2], l[0]), f, n, f / n, div(d[2], l[0]) / n, div(st(l, 'firing'), l[0]), div(s[2], s[0]), div(d[2], s[2]), div(d[2] + d[3], d[1])] };
    }),
  });
  out.push({
    id: 'time', en: 'time budget (% of unit-seconds)', zh: '时间分配（占在场时间 %）', keys: ['class'],
    cols: [pc('firing', 'firing', '开火/装填', 1), pc('moving', 'moving', '移动'), pc('setup', 'setting up', '架设'), pc('aiming', 'target, not firing', '有目标未开火'), pc('noTarget', 'no target', '附近有敌无目标'), pc('dry', 'no ammo', '无弹药'), pc('supp', 'suppressed', '压制/溃散'), pc('reserve', 'reserve', '后方待命'), pc('inRange', 'enemy in range', '射程内有敌'), pc('used', 'firing / in range', '有敌时开火率'), col('hours', 'unit-min', '单位·分钟', 1)],
    rows: armed.map((c) => {
      const l = live.get(c)!;
      const p = (...s: State[]): number => div(total(s.map((x) => st(l, x))), l[0]);
      return { key: [c], cells: [p('firing'), p('moving'), p('setup'), p('aiming'), p('noTarget'), p('dry'), p('broken', 'pinned'), p('reserve', 'unarmed'), div(l[2], l[0]), div(l[3 + STATES.length + STATES.indexOf('firing')] ?? NaN, l[2]), l[0] / 60] };
    }),
  });
  const chance = armed.filter((c) => { const l = live.get(c)!; return l[2] > 0 && l.length > 3 + STATES.length; });
  if (chance.length) out.push({
    id: 'chance', en: 'what it does while an enemy it can hurt is in range (% of those seconds)', zh: '射程内有敌时在做什么（占该时间 %）', keys: ['class'],
    cols: [sum('sec', 'unit-s', '单位·秒'), pc('firing', 'firing', '开火/装填'), pc('moving', 'moving', '移动'), pc('setup', 'setting up', '架设'), pc('aiming', 'target, not firing', '有目标未开火'), pc('noTarget', 'no target taken', '未选目标'), pc('dry', 'no ammo', '无弹药'), pc('supp', 'suppressed', '压制/溃散')],
    rows: chance.map((c) => {
      const l = live.get(c)!;
      const p = (...s: State[]): number => div(total(s.map((x) => l[3 + STATES.length + STATES.indexOf(x)])), l[2]);
      return { key: [c], cells: [l[2], p('firing'), p('moving'), p('setup'), p('aiming'), p('noTarget'), p('dry'), p('broken', 'pinned')] };
    }),
  });

  // per weapon, range, plate
  const wd = group(r.hits, ([, a, ac, w, vs]) => (mine(a) && enemy(a, vs) ? `${ac}|${w}` : ''));
  const ws = group(r.shots, ([, s, c, w]) => (mine(s) ? `${c}|${w}` : ''));
  const two = (a: string, b: string): number => { const [x, y] = [a.split('|'), b.split('|')]; return byOrder(CLASS_ORDER)(x[0], y[0]) || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0); };
  const killsAll = total([...wd.values()].map((v) => v[4]));
  out.push({
    id: 'weapon', en: 'per weapon', zh: '各武器', keys: ['class', 'weapon'],
    cols: [sum('shots', 'rounds', '射击次数'), pc('hit', 'hit %', '命中 %'), sum('bounced', 'bounced', '跳弹'), sum('dmg', 'damage', '伤害'), col('perShot', 'dmg/round', '每发伤害', 1), pc('kept', 'effect %', '生效 %'), pc('over', 'overkill %', '溢出 %'), sum('kills', 'kills', '击毁', 0), pc('share', 'kills %', '击毁占比 %', 1), col('ammo', 'loads used', '耗弹（基数）', 1)],
    rows: [...new Set([...wd.keys(), ...ws.keys()])].sort(two).map((k) => { const d = wd.get(k) ?? z5; const s = ws.get(k) ?? z5; return { key: k.split('|'), cells: [s[0], div(s[2], s[0]), s[3], d[2], div(d[2], s[0]), div(d[2] + d[3], d[1]), div(d[3], d[2] + d[3]), d[4], div(d[4], killsAll), s[1]] }; }),
  });
  const bd = group(r.bands, ([s, c, w, b]) => (mine(s) ? `${c}|${w}|${b}` : ''));
  const bAll = group(r.bands, ([s, c, w]) => (mine(s) ? `${c}|${w}` : ''));
  out.push({
    id: 'range', en: 'range bands (m, shooter to target when fired)', zh: '射击距离分段（米）', keys: ['class', 'weapon', 'band'],
    cols: [sum('shots', 'rounds', '射击次数'), pc('share', '% of rounds', '占射击 %'), pc('hit', 'hit %', '命中 %'), sum('dmg', 'damage', '伤害'), col('perShot', 'dmg/round', '每发伤害', 1), sum('kills', 'kills', '击毁')],
    rows: [...bd.keys()].sort((a, b) => two(a, b) || Number(a.split('|')[2]) - Number(b.split('|')[2])).map((k) => { const [c, w, b] = k.split('|'); const v = bd.get(k)!; return { key: [c, w, bandName(Math.min(BANDS.length, Number(b)))], cells: [v[0], div(v[0], bAll.get(`${c}|${w}`)![0]), div(v[1], v[0]), v[2], div(v[2], v[0]), v[3]] }; }),
  });
  const pl = group(r.plates, ([s, ...k]) => (mine(s) ? k.join('|') : ''));
  const PL = ['front', 'side', 'rear'];
  out.push({
    id: 'plate', en: 'hits on plates', zh: '装甲部位命中', keys: ['class', 'weapon', 'class', 'plate'],
    cols: [sum('hits', 'hits', '命中'), pc('bounced', 'bounced %', '跳弹 %'), sum('dmg', 'damage', '伤害'), col('per', 'dmg/hit', '每次命中伤害')],
    rows: [...pl.keys()].sort((a, b) => { const [x, y] = [a.split('|'), b.split('|')]; return two(a, b) || byOrder(CLASS_ORDER)(x[2], y[2]) || rank(PL, x[3]) - rank(PL, y[3]); }).map((k) => { const v = pl.get(k)!; return { key: k.split('|'), cells: [v[0], div(v[1], v[0]), v[2], div(v[2], v[0])] }; }),
  });

  // f: victims by shelter and motion, with the time they spent there
  const vs = group(r.victims, ([s, c, p, m]) => (mine(s) ? `${c}|${p}|${m}` : ''));
  const wh = group(r.where, ([s, c, p, m]) => (mine(s) ? `${c}|${p}|${m}` : ''));
  const vAll = group(r.victims, ([s, c]) => (mine(s) ? c : ''));
  const wAll = group(r.where, ([s, c]) => (mine(s) ? c : ''));
  const three = (a: string, b: string): number => { const [x, y] = [a.split('|'), b.split('|')]; return byOrder(CLASS_ORDER)(x[0], y[0]) || rank(PLACES, x[1]) - rank(PLACES, y[1]) || rank(MOTIONS, x[2]) - rank(MOTIONS, y[2]); };
  out.push({
    id: 'victim', en: 'victims by shelter and motion', zh: '受害者状态与掩护', keys: ['class', 'place', 'motion'],
    cols: [pc('time', '% of its time', '占在场时间 %'), pc('taken', '% of damage taken', '占承受伤害 %'), col('rate', 'dmg / 100 unit-s', '每百秒承伤', 1), sum('hits', 'hits', '受击次数'), pc('kept', 'effect %', '生效 %'), sum('kills', 'killed', '被毁')],
    rows: [...new Set([...vs.keys(), ...wh.keys()])].sort(three).map((k) => { const c = k.split('|')[0]; const v = vs.get(k) ?? z5; const t = wh.get(k)?.[0] ?? 0; return { key: k.split('|'), cells: [div(t, wAll.get(c)?.[0] ?? 0), div(v[2], vAll.get(c)?.[2] ?? 0), t >= 30 ? (100 * v[2]) / t : NaN, v[0], div(v[2], v[1]), v[3]] }; }),
  });
  const wp = group(r.victims, ([s, c, p, , w]) => (S === null || s !== S) && r.classes[c]?.cost !== undefined ? `${w}|${p}` : '');
  if (S === null) out.push({
    id: 'cover', en: 'what shelter leaves of each weapon (victims without works crews)', zh: '各武器对不同掩护的效果（不含固定工事）', keys: ['weapon', 'place'],
    cols: [sum('hits', 'hits', '命中次数'), pc('kept', 'effect %', '生效 %'), sum('dmg', 'damage', '伤害'), col('per', 'dmg/hit', '每次伤害', 1), sum('kills', 'kills', '击毁')],
    rows: [...wp.keys()].sort((a, b) => { const [x, y] = [a.split('|'), b.split('|')]; return x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : rank(PLACES, x[1]) - rank(PLACES, y[1]); }).map((k) => { const v = wp.get(k)!; return { key: k.split('|'), cells: [v[0], div(v[2], v[1]), v[2], div(v[2], v[0]), v[3]] }; }),
  });

  // g: losses without damage, first times
  const rm = group(r.removed, ([, s, c, cause]) => (mine(s) ? `${c}|${cause}` : ''));
  for (const [k, v] of group(r.hits, ([, , , w, s, c]) => (mine(s) && (w === 'collapse' || w === 'mine') ? `${c}|${w}` : ''))) if (v[4] > 0) rm.set(k, [v[4]]);
  out.push({ id: 'removal', en: 'losses not by fire (collapse: a sunk pontoon, a bridge span, a pillbox)', zh: '非火力损失（坍塌：浮桥沉没、桥跨、碉堡）', keys: ['class', 'cause'], cols: [sum('n', 'units', '单位数')], rows: [...rm.keys()].sort(two).map((k) => ({ key: k.split('|'), cells: [rm.get(k)![0]] })) });
  const firstOf = (c: string, i: number): number => { const v = Object.entries(r.firsts).filter(([k]) => { const [s, x] = k.split('|'); return x === c && mine(s); }).map(([, f]) => f[i]).filter((x) => x >= 0); return v.length ? Math.min(...v) : NaN; };
  out.push({ id: 'first', en: 'first time of each class (s)', zh: '各兵种首次（秒）', keys: ['class'], cols: [col('seen', 'on the field', '首次出现'), col('shot', 'first round', '首次开火'), col('kill', 'first kill', '首次击毁')], rows: ids.filter((c) => c !== OTHER).map((c) => ({ key: [c], cells: [0, 1, 2].map((i) => firstOf(c, i)) })) });
  return [...out, ...curves(r, side)];
}

const T = '|';
/** Over time: a row a bin, a column a class (or a side). */
function curves(r: WarRecord, side: number | null): Table[] {
  const mine = (s: string): boolean => side === null || s === String(side);
  const bins = Math.max(1, Math.ceil(r.seconds / r.binS - 1e-6));
  const at = (b: string): number => Math.min(bins - 1, Number(b));
  const len = (b: number): number => Math.min(r.binS, r.seconds - b * r.binS);
  const hit = group(r.hits, ([b, a, ac, , v]) => (mine(a) && a !== v ? at(b) + T + ac : ''));
  const lost = group(r.hits, ([b, , , , v, vc]) => (mine(v) ? at(b) + T + vc : ''));
  for (const [k, v] of group(r.removed, ([b, s, c]) => (mine(s) ? at(b) + T + c : ''))) { const l = lost.get(k); if (l) l[4] += v[0]; else lost.set(k, [0, 0, 0, 0, v[0]]); }
  const live = group(r.alive, ([b, s, c]) => (mine(s) ? at(b) + T + c : ''));
  const built = group(r.built, ([b, s, c]) => (mine(s) ? at(b) + T + c : ''));
  const killsAt = Array.from({ length: bins }, (_, b) => total([...hit].filter(([k]) => k.startsWith(b + T)).map(([, v]) => v[4])));
  const classes = (ms: readonly Map<string, number[]>[]): string[] => [...new Set(ms.flatMap((m) => [...m.keys()].map((k) => k.split(T)[1])))].sort(byOrder(CLASS_ORDER));
  const table = (id: string, en: string, zh: string, ids: readonly string[], f: (b: number, c: string) => number, more: Partial<Col>, all?: (b: number) => number): Table => ({
    id, en, zh, keys: ['time'],
    cols: [...ids.map((c) => col(c, c, c, 0, { of: 'class', ...more })), ...(all ? [col('total', 'total', '合计', 0, more)] : [])],
    rows: Array.from({ length: bins }, (_, b) => ({ key: [String(b * r.binS)], cells: [...ids.map((c) => f(b, c)), ...(all ? [all(b)] : [])] })),
  });
  const get = (m: Map<string, number[]>, b: number, c: string, i: number): number => m.get(b + T + c)?.[i] ?? 0;
  const summed = (m: Map<string, number[]>, i: number) => { const ids = classes([m]).filter((c) => [...m].some(([k, v]) => k.split(T)[1] === c && v[i] > 0)); return { ids, f: (b: number, c: string): number => get(m, b, c, i), all: (b: number): number => total(ids.map((c) => get(m, b, c, i))) }; };
  const k = summed(hit, 4);
  const l = summed(lost, 4);
  const d = summed(hit, 2);
  const p = summed(built, 0);
  const alive = classes([live]);
  const fighters = alive.filter((c) => d.ids.includes(c));
  const out = [
    table('tSize', 'units on the field (mean of the bin)', '在场单位数（时段平均）', alive, (b, c) => div(get(live, b, c, 0), len(b)), { d: 1 }, (b) => div(total(alive.filter((c) => c !== WORKS).map((c) => get(live, b, c, 0))), len(b))),
    table('tKills', 'kills by class', '各兵种击毁数', k.ids, k.f, { sum: true }, k.all),
    table('tShare', 'share of the kills (%)', '击毁占比（%）', k.ids, (b, c) => div(get(hit, b, c, 4), killsAt[b]), { pct: true }),
    table('tLost', 'losses by class', '各兵种损失数', l.ids, l.f, { sum: true }, l.all),
    table('tDamage', 'damage done by class', '各兵种造成伤害', d.ids, d.f, { sum: true }, d.all),
    table('tDps', 'damage per unit-second alive', '在场 DPS（每单位每秒）', fighters, (b, c) => div(get(hit, b, c, 2), get(live, b, c, 0)), { d: 2 }),
    table('tFire', 'damage per second while firing', '开火 DPS', fighters, (b, c) => div(get(hit, b, c, 2), get(live, b, c, 3 + STATES.indexOf('firing'))), { d: 1 }),
    table('tFiring', 'time firing (%)', '开火时间占比（%）', fighters, (b, c) => div(get(live, b, c, 3 + STATES.indexOf('firing')), get(live, b, c, 0)), { pct: true }),
    table('tAmmo', 'mean ammunition (%)', '平均弹药（%）', fighters.filter((c) => c !== WORKS), (b, c) => div(get(live, b, c, 1), get(live, b, c, 0)), { pct: true }),
    table('tBuilt', 'units produced', '生产单位数', p.ids, p.f, { sum: true }, p.all),
  ];
  if (side !== null) return out;
  const sides = Array.from({ length: r.sides }, (_, i) => i);
  const bySide = (id: string, en: string, zh: string, more: Partial<Col>, f: (b: number, s: number) => number): Table => ({
    id, en, zh, keys: ['time'], cols: sides.map((s) => col(String(s), `side ${s}`, String(s), 0, { of: 'side', ...more })),
    rows: Array.from({ length: bins }, (_, b) => ({ key: [String(b * r.binS)], cells: sides.map((s) => f(b, s)) })),
  });
  const g = (m: Sums, pick: (k: readonly string[]) => string, i: number) => { const x = group(m, pick); return (b: number, s: number): number => x.get(b + T + s)?.[i] ?? 0; };
  const sideLost = g(r.hits, ([b, , , , v, vc]) => (vc === WORKS ? '' : at(b) + T + v), 4);
  const sideGone = g(r.removed, ([b, s]) => at(b) + T + s, 0);
  const sideLive = g(r.alive, ([b, s, c]) => (c === WORKS ? '' : at(b) + T + s), 0);
  return [...out,
    bySide('sSize', 'units on the field by side', '各方在场单位数', { d: 1 }, (b, s) => div(sideLive(b, s), len(b))),
    bySide('sPlaces', 'places held by side', '各方控制据点数', {}, (b, s) => r.ground[b + T + s]?.[0] ?? NaN),
    bySide('sKills', 'enemy units killed by side', '各方击毁敌军', { sum: true }, g(r.hits, ([b, a, , , v, vc]) => (a !== v && vc !== WORKS ? at(b) + T + a : ''), 4)),
    bySide('sLost', 'units lost by side', '各方损失', { sum: true }, (b, s) => sideLost(b, s) + sideGone(b, s)),
    bySide('sDamage', 'damage done by side', '各方造成伤害', { sum: true }, g(r.hits, ([b, a, , , v]) => (a !== v ? at(b) + T + a : ''), 2)),
    bySide('sIncome', 'income (P + M) by side', '各方收入（P + M）', {}, (b, s) => { const x = r.ground[b + T + s]; return x ? x[1] + x[2] : NaN; }),
  ];
}
