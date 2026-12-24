import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { FamilyRow } from '../core/family';
import { BT, STAGES, type BtResult, type Sample } from './run';

/**
 * The drill's report: ONE HTML for the run set (in Chinese) and CSV files for the engineers, written to
 * LAB_BT_OUT (default .probe/6.0/breakthrough/<LAB_BT_NAME or the first scenario's id>). Numbers are means over the
 * seeds; the film strip, the task and the defence time lines are those of the first seed.
 */
const STAGE_ZH: Record<string, string> = { present: '在场', assigned: '已分配到进攻', onWay: '已出发', formed: '编队完成(任务离开forming)', overStart: '越过出发线', within400: '距敌400m内', inRange: '进入射程', seesTarget: '有目标', fires: '开火', entersLine: '进入敌线', pastLine: '越过敌线', objective: '到达目标点' };
const GLOSS: readonly [RegExp, string][] = [
  [/^advancing$/, '前进中'], [/^dead$/, '阵亡'], [/^routing$/, '溃逃'], [/^pinned$/, '被压制(pinned)'], [/^suppressed$/, '受压制'], [/^no path$/, '无路径'],
  [/^waits at a crossing$/, '等待渡口'], [/^goal blocked: (.*)$/, '目标受阻: $1'], [/^movement waits: halt$/, '移动层停步: halt(火力停顿/交战停步规则)'], [/^movement waits: column$/, '移动层等待: column(纵队跟随/前方友军挡道)'],
  [/^movement waits: queue$/, '移动层等待: queue(排队)'], [/^movement waits: setup$/, '移动层等待: setup(架设/收起)'], [/^movement waits: stall$/, '移动层等待: stall(无进展)'], [/^movement waits: stopped$/, '被上级叫停(stopped)'], [/^movement waits: (.*)$/, '移动层等待: $1'],
  [/^sets up \/ packs \/ mounts$/, '架设/收起/上下车'], [/^task forming(.*)$/, '任务编队中(等待集结)$1'], [/^party holds: (.*)$/, '突击群停住(holds): $1'], [/^on its slot, party (.*)$/, '已在队形位, 突击群战线不动: $1'], [/^stands short of its slot, party (.*)$/, '未到队形位却原地不动, 突击群: $1'], [/^no slot, party (.*)$/, '无队形位, 突击群: $1'],
  [/^task (.*)$/, '任务状态: $1'], [/^moves, not forward (.*)$/, '在移动但不是向前 $1'], [/^front (.*)$/, '归方面军(无任务), 方面军: $1'], [/^stands and fires$/, '原地射击'], [/^stands: (.*)$/, '原地: $1'],
];
const OWNER_ZH: Record<string, string> = { arrow: '玩家箭头', axis: 'HQ轴线', counter: '反击', sector: '防区(守线)', reserve: '预备队', front: '方面军', manual: '直接命令', works: '工事', home: '首都守备' };
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
function zh(reason: string): string {
  const i = reason.indexOf(' | ');
  const own = i < 0 ? '' : reason.slice(0, i);
  let r = i < 0 ? reason : reason.slice(i + 3);
  for (const [re, to] of GLOSS) if (re.test(r)) { r = r.replace(re, to); break; }
  return `${own ? `[${OWNER_ZH[own] ?? own}] ` : ''}${r}`;
}
const fin = (v: number[]): number[] => v.filter((x) => Number.isFinite(x));
const avg = (v: number[]): number => { const f = fin(v); return f.length ? f.reduce((a, b) => a + b, 0) / f.length : NaN; };
const f0 = (x: number, d = 0): string => (Number.isFinite(x) ? x.toFixed(d) : '–');
const sumMaps = (ms: readonly Readonly<Record<string, number>>[]): [string, number][] => {
  const out: Record<string, number> = {};
  for (const m of ms) for (const [k, v] of Object.entries(m)) out[k] = (out[k] ?? 0) + v / ms.length;
  return Object.entries(out).sort((a, b) => b[1] - a[1]);
};
const tableHtml = (head: string[], rows: (string | number)[][]): string => `<table><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((x) => `<td>${typeof x === 'number' ? f0(x, 1) : x}</td>`).join('')}</tr>`).join('')}</table>`;
const csv = (head: string[], rows: (string | number)[][]): string => [head, ...rows].map((r) => r.map((x) => (typeof x === 'number' ? (Number.isFinite(x) ? String(Math.round(x * 100) / 100) : '') : /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x)).join(',')).join('\n') + '\n';

interface Row { readonly name: string; readonly rs: readonly BtResult[] }

/** Mean series over the seeds (sample by sample). */
function meanSeries(rs: readonly BtResult[]): Sample[] {
  const n = Math.max(...rs.map((r) => r.series.length));
  const out: Sample[] = [];
  for (let i = 0; i < n; i++) {
    const ss = rs.map((r) => r.series[i]).filter(Boolean);
    const o: Record<string, number> = {};
    for (const k of Object.keys(ss[0]) as (keyof Sample)[]) o[k] = avg(ss.map((s) => s[k]));
    out.push(o as unknown as Sample);
  }
  return out;
}

function chart(title: string, s: readonly Sample[], lines: readonly { key: keyof Sample; name: string; color: string }[], zero = false): string {
  const W = 520; const H = 150; const L = 40; const B = 18;
  const vals = lines.flatMap((l) => s.map((x) => x[l.key])).filter((x) => Number.isFinite(x));
  if (vals.length === 0) return '';
  let lo = Math.min(...vals, zero ? 0 : Infinity); let hi = Math.max(...vals, zero ? 0 : -Infinity);
  if (hi - lo < 1e-9) { hi = lo + 1; }
  const tMax = Math.max(1, s[s.length - 1].t);
  const px = (t: number): number => L + ((W - L - 6) * t) / tMax;
  const py = (v: number): number => 6 + (H - B - 12) * (1 - (v - lo) / (hi - lo));
  const paths = lines.map((l) => `<polyline fill="none" stroke="${l.color}" stroke-width="1.6" points="${s.filter((x) => Number.isFinite(x[l.key])).map((x) => `${px(x.t).toFixed(1)},${py(x[l.key]).toFixed(1)}`).join(' ')}"/>`).join('');
  const zeroLine = lo < 0 && hi > 0 ? `<line x1="${L}" x2="${W - 6}" y1="${py(0)}" y2="${py(0)}" stroke="#999" stroke-dasharray="3 3"/>` : '';
  const ticks = [0, 60, 120, 180, 240, 300, 360, 420, 480].filter((t) => t <= tMax).map((t) => `<text x="${px(t)}" y="${H - 4}" font-size="9" text-anchor="middle">${t}s</text>`).join('');
  const legend = lines.map((l, i) => `<tspan fill="${l.color}" dx="${i ? 8 : 0}">■ ${l.name}</tspan>`).join('');
  return `<div class="chart"><div class="ct">${title}</div><svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect x="${L}" y="6" width="${W - L - 6}" height="${H - B - 12}" fill="#fafafa" stroke="#ccc"/>${zeroLine}${paths}<text x="${L - 4}" y="12" font-size="9" text-anchor="end">${f0(hi)}</text><text x="${L - 4}" y="${H - B - 6}" font-size="9" text-anchor="end">${f0(lo)}</text>${ticks}<text x="${L + 4}" y="16" font-size="9">${legend}</text></svg></div>`;
}

function filmStrip(r: BtResult): string {
  const hx = Math.min(r.ground.halfX, 900); const hz = Math.min(r.ground.halfZ, r.ground.halfZ > 900 ? 1550 : 760);
  const W = 150; const H = Math.round((W * 2 * hz) / (2 * hx));
  const px = (x: number): number => ((x + hx) / (2 * hx)) * W; const pz = (z: number): number => ((z + hz) / (2 * hz)) * H;
  const tr = r.ground.trenches; const pl = r.ground.places;
  const frames = r.film.filter((f) => f.t % BT.filmS === 0 || f.t === 1).map((f, fi, all) => {
    let s = `<rect width="${W}" height="${H}" fill="#f4f1e6" stroke="#999"/>`;
    s += `<line x1="${px(BT.defLineX)}" x2="${px(BT.defLineX)}" y1="0" y2="${H}" stroke="#c88" stroke-dasharray="2 2"/><line x1="${px(BT.startLineX)}" x2="${px(BT.startLineX)}" y1="0" y2="${H}" stroke="#88c" stroke-dasharray="2 2"/>`;
    for (let i = 0; i < tr.length; i += 2) s += `<rect x="${px(tr[i]) - 0.6}" y="${pz(tr[i + 1]) - 1}" width="1.2" height="2" fill="#7a5"/>`;
    // places: owner now is not in the frame; show the first owner, and at the last frame the owner at the end
    for (let i = 0; i < pl.length; i += 4) { const o = fi === all.length - 1 ? pl[i + 3] : pl[i + 2]; s += `<rect x="${px(pl[i]) - 3}" y="${pz(pl[i + 1]) - 3}" width="6" height="6" fill="none" stroke="${o === 0 ? '#06c' : '#c30'}" stroke-width="1.2"/>`; }
    // the attack's forward edge per 100 m of the line
    const edge = new Map<number, number>();
    for (let i = 0; i < f.u.length; i += 5) if (f.u[i + 2] === 0 && f.u[i + 4] !== 3 && !/mortar|howitzer|commander|truck/.test(r.classes[f.u[i + 3]] ?? '')) { const k = Math.floor(f.u[i + 1] / 100); edge.set(k, Math.max(edge.get(k) ?? -Infinity, f.u[i])); }
    const ks = [...edge.keys()].sort((a, b) => a - b);
    if (ks.length > 1) s += `<polyline fill="none" stroke="#06c" stroke-width="1" points="${ks.map((k) => `${px(edge.get(k)!).toFixed(1)},${pz(k * 100 + 50).toFixed(1)}`).join(' ')}"/>`;
    for (let i = 0; i < f.u.length; i += 5) {
      const [x, z, side, ci, st] = [f.u[i], f.u[i + 1], f.u[i + 2], f.u[i + 3], f.u[i + 4]];
      const cls = r.classes[ci] ?? '';
      const col = st === 3 ? '#999' : side === 0 ? (st === 1 ? '#003a8c' : st === 2 ? '#7fb2ff' : '#2a7de1') : st === 1 ? '#8c1500' : st === 2 ? '#ffab99' : '#e0492a';
      s += /tank/.test(cls) ? `<rect x="${px(x) - 1.6}" y="${pz(z) - 1.6}" width="3.2" height="3.2" fill="${col}"/>` : /mortar|howitzer/.test(cls) ? `<path d="M${px(x)} ${pz(z) - 2}l2 4h-4z" fill="${col}"/>` : `<circle cx="${px(x)}" cy="${pz(z)}" r="1.3" fill="${col}"/>`;
    }
    return `<div class="fr"><svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${s}</svg><div>${f.t}s</div></div>`;
  }).join('');
  return `<div class="film">${frames}</div><div class="note">俯视图（种子 ${r.seed}）：西(左)=进攻方蓝，东(右)=防守方红；圆=步兵/班组，方=坦克，三角=火炮；深色=正在射击，浅色=被压制，灰=溃逃；蓝虚线=出发线，红虚线=防线，绿=战壕，蓝折线=进攻前沿；方框=据点（最后一帧为终局归属）。</div>`;
}

function verdict(name: string, rs: readonly BtResult[]): string[] {
  const lost = sumMaps(rs.map((r) => r.lostS));
  const short = avg(rs.map((r) => r.shortS));
  const adv = avg(rs.map((r) => r.advancingS));
  const out: string[] = [];
  out.push(`<b>${esc(name)}</b>：${f0(avg(rs.map((r) => r.n)))} 个进攻单位，300 s 时前锋越过防线 ${f0(avg(rs.map((r) => r.depth300)))} m（中位 ${f0(avg(rs.map((r) => r.median300)))} m），占领据点 ${f0(avg(rs.map((r) => r.taken)), 2)} 个，损失 攻 ${f0(avg(rs.map((r) => r.lost[0])), 1)} / 守 ${f0(avg(rs.map((r) => r.lost[1])), 1)}。未越线的单位·秒中只有 ${f0((100 * adv) / Math.max(1, short))}% 在前进。`);
  const top = lost.slice(0, 4).map(([k, v]) => `${zh(k)}（${f0((100 * v) / Math.max(1, short))}%）`);
  if (top.length) out.push(`损失时间最多的原因：${top.join('；')}。`);
  const fn = STAGES.map((_, j) => avg(rs.map((r) => r.funnel[j].n)));
  let worst = 1; let drop = 0;
  for (let j = 1; j < fn.length; j++) { const d = fn[j - 1] - fn[j]; if (d > drop) { drop = d; worst = j; } }
  if (drop > 0) {
    const why = sumMaps(rs.map((r) => r.stuckAt[STAGES[worst - 1]] ?? {})).slice(0, 2).map(([k]) => zh(k)).join('；');
    out.push(`漏斗最大的一级损失：「${STAGE_ZH[STAGES[worst - 1]]}」→「${STAGE_ZH[STAGES[worst]]}」少了 ${f0(drop, 1)} 个单位${why ? `，停在这一级的主要原因：${why}` : ''}。`);
  }
  const gapRuns = rs.filter((r) => Number.isFinite(r.gapS));
  if (gapRuns.length) out.push(`防线出现 ≥${BT.gapM} m 缺口：${gapRuns.length}/${rs.length} 局，平均第 ${f0(avg(gapRuns.map((r) => r.gapS)))} s，持续 ${f0(avg(gapRuns.map((r) => r.gapOpenS)))} s；缺口出现后 30/60/90 s 越线单位 ${[0, 1, 2].map((i) => f0(avg(gapRuns.map((r) => r.follow?.past[i] ?? NaN)), 1)).join(' / ')}。`);
  else out.push(`防线从未出现 ≥${BT.gapM} m 的缺口。`);
  return out;
}

function block(row: Row): string {
  const rs = row.rs; const r0 = rs[0]; const n = avg(rs.map((r) => r.n));
  const short = avg(rs.map((r) => r.shortS));
  const s = meanSeries(rs);
  const funnel = tableHtml(['阶段', '到达单位数', '占比 %', '到达时间中位 s', '停在上一级的主要原因（单位·秒）'], STAGES.map((st, j) => {
    const cnt = avg(rs.map((r) => r.funnel[j].n));
    const why = j === 0 ? '' : sumMaps(rs.map((r) => r.stuckAt[STAGES[j - 1]] ?? {})).slice(0, 3).map(([k, v]) => `${esc(zh(k))} ${f0(v)}`).join('<br>');
    return [`${j}. ${STAGE_ZH[st]}`, f0(cnt, 1), f0((100 * cnt) / Math.max(1, n)), f0(avg(rs.map((r) => r.funnel[j].medianS))), why];
  }));
  const lost = sumMaps(rs.map((r) => r.lostS));
  const reasons = tableHtml(['未前进的原因（越线之前）', '单位·秒', '占未越线时间 %', '<span class="bar-h">条</span>'], lost.slice(0, 18).map(([k, v]) => [esc(zh(k)), f0(v), f0((100 * v) / Math.max(1, short), 1), `<div class="bar" style="width:${Math.round((300 * v) / Math.max(1, lost[0][1]))}px"></div>`]));
  const jumps = sumMaps(rs.map((r) => r.jumpsBy)).slice(0, 12);
  const dmg = sumMaps(rs.map((r) => Object.fromEntries(Object.entries(r.damage).map(([k, v]) => [k, v[0]]))));
  const kills = Object.fromEntries(sumMaps(rs.map((r) => Object.fromEntries(Object.entries(r.damage).map(([k, v]) => [k, v[1]])))));
  const side = (sd: string): (string | number)[][] => dmg.filter(([k]) => k.startsWith(`${sd}|`)).slice(0, 10).map(([k, v]) => { const [, a, b] = k.split('|'); return [a, b, f0(v), f0(kills[k] ?? 0, 1)]; });
  const routs = rs.flatMap((r) => r.routs);
  const routBy = (sd: number): string => { const m: Record<string, number> = {}; for (const x of routs.filter((y) => y.side === sd)) { const k = `${x.cls} ${x.cause.startsWith('under') ? '受火' : '未受火'}`; m[k] = (m[k] ?? 0) + 1 / rs.length; } return Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k} ${f0(v, 1)}`).join('，') || '无'; };
  const seg = (title: string, list: BtResult['tasks']): string => `<div class="ct">${title}</div><table>${list.filter((x) => x.to - x.from >= 3).slice(0, 40).map((x) => `<tr><td>${x.from}–${x.to}s</td><td>${esc(x.label)}</td></tr>`).join('')}</table>`;
  const fol = rs.filter((r) => r.follow);
  const folHtml = fol.length === 0 ? '<p>没有出现缺口，无后续数据。</p>' : `<p>缺口出现时未接敌的第二梯队平均 ${f0(avg(fol.map((r) => r.follow!.echelon)), 1)} 个单位；其后 ${BT.followS} s 内它们的时间花在：${sumMaps(fol.map((r) => r.follow!.reasons)).slice(0, 6).map(([k, v]) => `${esc(zh(k))} ${f0(v)}`).join('；')}。</p><p class="note">种子 ${fol[0].seed} 缺口时 HQ 任务：${esc(fol[0].follow!.tasks)}</p>`;
  const counts = Object.entries(r0.counts).map(([k, v]) => `${esc(k)}${v === 1 ? '' : `=${v}`}`).join(', ');
  return `<details open><summary>${esc(row.name)}（${rs.length} 局）</summary>
${verdict(row.name, rs).map((x) => `<p>${x}</p>`).join('')}
<h4>俯视胶片（每 ${BT.filmS} s）</h4>${filmStrip(r0)}
<h4>漏斗（每个进攻机动单位）</h4>${funnel}
<h4>停止原因排行（损失的单位·秒）</h4>${reasons}
<h4>时间序列（各局平均）</h4>
${chart('进攻纵深：前锋(第3名)/中位/尾部(10%)，相对防线 m', s, [{ key: 'lead', name: '前锋', color: '#06c' }, { key: 'median', name: '中位', color: '#393' }, { key: 'tail', name: '尾部', color: '#c60' }], true)}
${chart('突击群战线(队形位) / 队形位中位 / 控制图接触线 / 实际中位，相对防线 m', s, [{ key: 'partyX', name: '突击群战线', color: '#909' }, { key: 'slotX', name: '队形位中位', color: '#c60' }, { key: 'contactX', name: '接触线(控制图)', color: '#999' }, { key: 'median', name: '单位中位', color: '#393' }], true)}
${chart('同时开火单位数（3 s 内开过火）', s, [{ key: 'firingA', name: '进攻方', color: '#06c' }, { key: 'firingD', name: '防守方', color: '#c30' }], true)}
${chart('存活 / 接触带内进攻单位 / 已分配进攻', s, [{ key: 'aliveA', name: '攻存活', color: '#06c' }, { key: 'aliveD', name: '守存活', color: '#c30' }, { key: 'contactA', name: `距防线${BT.contactM}m内`, color: '#393' }, { key: 'assignedA', name: '在进攻任务中', color: '#909' }], true)}
${chart('接触线局部兵力比（按造价，每100m格及相邻格）与名义兵力比', s, [{ key: 'localMedian', name: '局部中位', color: '#06c' }, { key: 'localMax', name: '局部最高', color: '#393' }, { key: 'nominal', name: '名义', color: '#999' }], true)}
${chart('防线缺口宽度 m / 越线单位数×20 ', s.map((x) => ({ ...x, past: x.past * 20 })), [{ key: 'gap', name: '最大缺口', color: '#c30' }, { key: 'past', name: '越线×20', color: '#06c' }], true)}
${chart('士气与压制（平均）', s, [{ key: 'moraleA', name: '攻士气', color: '#06c' }, { key: 'suppressionA', name: '攻压制', color: '#7fb2ff' }, { key: 'moraleD', name: '守士气', color: '#c30' }, { key: 'suppressionD', name: '守压制', color: '#ffab99' }], true)}
${chart('溃逃 / 被压制(pinned) / 侧翼调入突破口的守军 / 战壕内守军', s, [{ key: 'routingA', name: '攻溃逃', color: '#06c' }, { key: 'pinnedA', name: '攻pinned', color: '#7fb2ff' }, { key: 'routingD', name: '守溃逃', color: '#c30' }, { key: 'shifted', name: '守调入', color: '#909' }, { key: 'inTrenchD', name: '战壕内', color: '#7a5' }], true)}
<p>进攻宽度（前半部 10–90%）平均 ${f0(avg(s.map((x) => x.width)))} m。</p>
<h4>命令变化</h4>
<p>目标变化 ${f0(avg(rs.map((r) => r.goalChanges)))} 次，其中跳变 &gt;${BT.jumpM} m：${f0(avg(rs.map((r) => r.jumps)))} 次（${f0(avg(rs.map((r) => r.jumpsPerUnitMin)), 2)} 次/单位/分钟）。归属变化：${sumMaps(rs.map((r) => r.ownerChanges)).slice(0, 8).map(([k, v]) => `${esc(k)} ${f0(v, 1)}`).join('，') || '无'}。</p>
${jumps.length ? tableHtml(['谁下的跳变（归属 | 调用处 file:line）', '次/局'], jumps.map(([k, v]) => [esc(k), f0(v, 1)])) : ''}
${seg(`进攻方轴线任务状态（种子 ${r0.seed}）`, r0.tasks)}
<table><tr><th>任务</th><th>类型</th><th>下达 s</th><th>展开(active) s</th><th>结束 s</th><th>下达时兵力</th><th>结束时兵力</th><th>结局</th></tr>${(r0.taskEnds ?? []).map((e) => `<tr><td>#${e.id}</td><td>${esc(e.what)}</td><td>${e.from}</td><td>${Number.isNaN(e.activeAt) ? '-' : e.activeAt}</td><td>${e.to}</td><td>${e.units0}</td><td>${e.unitsEnd}</td><td>${esc(e.end)}</td></tr>`).join('')}</table>
<h4>防守方</h4>
<p>识别威胁：第 ${f0(avg(rs.map((r) => r.threatS)))} s；预备队开始移动：${f0(avg(rs.map((r) => r.reserveStartS)))} s；预备队开火：${f0(avg(rs.map((r) => r.reserveFireS)))} s；反击次数 ${f0(avg(rs.map((r) => r.counters)), 1)}。溃逃事件/局：守方 ${routBy(1)}；攻方 ${routBy(0)}。</p>
${seg(`防守方阶梯（种子 ${r0.seed}）`, r0.defence)}
<h4>缺口之后</h4>${folHtml}
<h4>火力（伤害，按来源兵种→受害兵种，各局平均）</h4>
<div class="two"><div><div class="ct">进攻方造成</div>${tableHtml(['来源', '目标', '伤害', '击毁'], side('0'))}</div><div><div class="ct">防守方造成</div>${tableHtml(['来源', '目标', '伤害', '击毁'], side('1'))}</div></div>
<p class="note">计数器（种子 ${r0.seed}）：${counts}</p>
</details>`;
}

export function ladderRows(rows: readonly Row[]): { head: string[]; body: (string | number)[][] } {
  const m = (rs: readonly BtResult[], f: (r: BtResult) => number): number => avg(rs.map(f));
  return {
    head: ['scenario', 'runs', 'attackers', 'depth120', 'depth300', 'depthMax', 'median300', 'taken', 'takenS', 'lostA', 'lostD', 'gapS', 'gapRuns', 'gapOpenS', 'pastEnd', 'pastMax', 'assigned%', 'entered%', 'passed%', 'advancing%', 'jumpsPerUnitMin', 'threatS', 'reserveStartS', 'reserveFireS', 'counters'],
    body: rows.map(({ name, rs }) => [name, rs.length, m(rs, (r) => r.n), m(rs, (r) => r.depth120), m(rs, (r) => r.depth300), m(rs, (r) => r.depthMax), m(rs, (r) => r.median300), m(rs, (r) => r.taken), m(rs, (r) => r.takenS), m(rs, (r) => r.lost[0]), m(rs, (r) => r.lost[1]),
      m(rs, (r) => r.gapS), rs.filter((r) => Number.isFinite(r.gapS)).length, m(rs, (r) => r.gapOpenS), m(rs, (r) => r.pastEnd), m(rs, (r) => r.pastMax), m(rs, (r) => (100 * r.funnel[1].n) / Math.max(1, r.n)), m(rs, (r) => (100 * r.funnel[9].n) / Math.max(1, r.n)), m(rs, (r) => (100 * r.funnel[10].n) / Math.max(1, r.n)),
      m(rs, (r) => (100 * r.advancingS) / Math.max(1, r.shortS)), m(rs, (r) => r.jumpsPerUnitMin), m(rs, (r) => r.threatS), m(rs, (r) => r.reserveStartS), m(rs, (r) => r.reserveFireS), m(rs, (r) => r.counters)]),
  };
}

/** Rows in the ladder's order: by ratio, then rung (5o after 5), then variants as they came. */
function orderOf(name: string): number {
  const m = /^bt-r(\d)(o?)(?:-(\d)to1)?/.exec(name);
  return m ? Number(m[3] ?? 1) * 1000 + Number(m[1]) * 10 + (m[2] ? 5 : 0) + (name.includes('[') ? 1 : 0) : 1e6;
}

export function writeReport(raw: readonly FamilyRow<BtResult>[]): string {
  let last = '';
  if (raw.length === 0) return '';
  const fresh: Row[] = raw.filter((r) => r.results.length > 0).map((r) => { if (r.name) last = r.name; return { name: r.variant && r.variant !== 'as is' ? `${last} [${r.variant}]` : last, rs: r.results }; });
  const dir = `${process.env.LAB_BT_OUT ?? '.probe/6.0/breakthrough'}/${process.env.LAB_BT_NAME ?? fresh[0].name.replace(/[^\w.-]+/g, '_')}`;
  mkdirSync(dir, { recursive: true });
  // LAB_BT_APPEND=1: a ladder run rung by rung (one command a rung) fills ONE report: rows of the same name are replaced.
  const kept: Row[] = process.env.LAB_BT_APPEND && existsSync(`${dir}/results.json`) ? (JSON.parse(readFileSync(`${dir}/results.json`, 'utf8'), (_, v) => (v === null ? NaN : v)) as Row[]) : [];
  const rows: Row[] = [...kept.filter((k) => !fresh.some((f) => f.name === k.name)), ...fresh].sort((p, q) => orderOf(p.name) - orderOf(q.name));
  writeFileSync(`${dir}/results.json`, JSON.stringify(rows));
  const lad = ladderRows(rows);
  const ZH_HEAD = ['场景', '局数', '进攻单位', '120s纵深m', '300s纵深m', '最大纵深m', '300s中位m', '占领据点', '首次占领s', '攻损', '守损', '首次缺口s', '出缺口局数', '缺口持续s', '终局越线', '最多越线', '分配%', '进入敌线%', '越线%', '前进时间%', '目标跳变/单位/分', '识别威胁s', '预备队出动s', '预备队开火s', '反击'];
  // The rung at which it dies: the first row whose depth at 300 s is under half of the first row's, or that takes no place when the first did.
  const base = rows[0].rs;
  const d0 = avg(base.map((r) => r.depth300)); const t0 = avg(base.map((r) => r.taken));
  const dies = rows.findIndex((r, i) => i > 0 && (avg(r.rs.map((x) => x.depth300)) < Math.max(0, d0) * 0.5 || (t0 >= 0.5 && avg(r.rs.map((x) => x.taken)) < t0 * 0.5)));
  const summary = [
    `共 ${rows.length} 组，每组 ${rows[0].rs.length} 局。纵深=进攻方第 3 靠前的机动单位越过防线(x=${BT.defLineX} m)的距离，负数=还没到防线。`,
    d0 > BT.pastM ? `基准组「${esc(rows[0].name)}」突入 ${f0(d0)} m、占领 ${f0(t0, 2)} 个据点。` : `<b>基准组「${esc(rows[0].name)}」自己就没有突破（300 s 纵深 ${f0(d0)} m）：问题在这一组包含的层里（纯战斗/兵力比），不在后面加的指挥层。</b>`,
    dies > 0 ? `<b>突破在「${esc(rows[dies].name)}」这一级死掉</b>（300 s 纵深 ${f0(avg(rows[dies].rs.map((x) => x.depth300)))} m，占领 ${f0(avg(rows[dies].rs.map((x) => x.taken)), 2)}；上一级「${esc(rows[dies - 1].name)}」为 ${f0(avg(rows[dies - 1].rs.map((x) => x.depth300)))} m / ${f0(avg(rows[dies - 1].rs.map((x) => x.taken)), 2)}）。这一级新增的层就是嫌疑层。` : rows.length > 1 ? '各组之间没有出现「纵深减半或占领数减半」的断点。' : '',
  ].filter(Boolean);
  const html = `<!doctype html><html lang="zh"><meta charset="utf-8"><title>局部突破演习</title><style>
body{font:13px/1.5 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;margin:16px;color:#222;max-width:1250px}
table{border-collapse:collapse;margin:6px 0}td,th{border:1px solid #ccc;padding:2px 6px;font-size:12px;vertical-align:top}th{background:#eee}
details{border:1px solid #bbb;border-radius:4px;margin:12px 0;padding:6px 10px}summary{font-weight:bold;font-size:15px;cursor:pointer}
.film{display:flex;flex-wrap:wrap;gap:4px}.fr{font-size:10px;text-align:center}.note{color:#666;font-size:11px}.chart{display:inline-block;margin:4px 8px 4px 0}.ct{font-weight:bold;font-size:12px;margin-top:6px}
.bar{height:10px;background:#c30}.two{display:flex;gap:24px}.sum{background:#fff8e0;border:1px solid #e0c060;padding:8px 12px;border-radius:4px}
</style><h2>局部突破演习（breakthrough drill）</h2>
<div class="sum"><h3>突不动的原因（自动小结）</h3>${summary.map((x) => `<p>${x}</p>`).join('')}${rows.map((r) => `<p>${verdict(r.name, r.rs).slice(0, 2).join(' ')}</p>`).join('')}</div>
<h3>梯级表</h3>${tableHtml(ZH_HEAD, lad.body.map((r) => r.map((x, i) => (typeof x === 'number' ? f0(x, i === 7 || i === 20 ? 2 : i >= 16 && i <= 19 ? 0 : 1) : esc(x)))))}
<p class="note">梯级：1 纯战斗（进攻方已编队、一支玩家箭头；守方站桩、无战壕/火炮/预备队） 2 +战壕 3 +守方火炮 4 +守方 HQ 指挥、预备队与反击 5 进攻方改由 HQ 指挥 5o 由 HQ 的 openSingle 下令（只执行不选择） 6 HQ 还要从防区和据点集结兵力 7 两翼有活的邻接方面军。</p>
${rows.map(block).join('\n')}</html>`;
  writeFileSync(`${dir}/report.html`, html);
  writeFileSync(`${dir}/ladder.csv`, csv(lad.head, lad.body));
  writeFileSync(`${dir}/funnel.csv`, csv(['scenario', 'seed', 'stage', 'units', 'medianS'], rows.flatMap((r) => r.rs.flatMap((x) => x.funnel.map((f) => [r.name, x.seed, f.stage, f.n, f.medianS])))));
  writeFileSync(`${dir}/reasons.csv`, csv(['scenario', 'seed', 'kind', 'reason', 'unitSeconds'], rows.flatMap((r) => r.rs.flatMap((x) => [
    ...Object.entries(x.lostS).map(([k, v]) => [r.name, x.seed, 'lost (not advancing, short of the line)', k, v]), ...Object.entries(x.allS).map(([k, v]) => [r.name, x.seed, 'all', k, v]),
    ...Object.entries(x.stuckAt).flatMap(([st, mm]) => Object.entries(mm).map(([k, v]) => [r.name, x.seed, `stuck at ${st}`, k, v])),
    ...(x.follow ? Object.entries(x.follow.reasons).map(([k, v]) => [r.name, x.seed, 'second echelon after the gap', k, v]) : []),
  ]))));
  const sk = [...new Set(rows.flatMap((r) => Object.keys(r.rs[0]?.series[0] ?? { t: 0 })))];
  writeFileSync(`${dir}/series.csv`, csv(['scenario', 'seed', ...sk], rows.flatMap((r) => r.rs.flatMap((x) => x.series.map((s) => [r.name, x.seed, ...sk.map((k) => (s as unknown as Record<string, number>)[k])])))));
  writeFileSync(`${dir}/jumps.csv`, csv(['scenario', 'seed', 't', 'unit', 'class', 'owner', 'fromX', 'fromZ', 'toX', 'toZ', 'm', 'by'], rows.flatMap((r) => r.rs.flatMap((x) => x.jumpList.map((j) => [r.name, x.seed, j.t, j.unit, j.cls, j.owner, j.from[0], j.from[1], j.to[0], j.to[1], j.m, j.by])))));
  writeFileSync(`${dir}/jumpsBy.csv`, csv(['scenario', 'seed', 'ownerAndCaller', 'jumps'], rows.flatMap((r) => r.rs.flatMap((x) => Object.entries(x.jumpsBy).map(([k, v]) => [r.name, x.seed, k, v])))));
  writeFileSync(`${dir}/taskEnds.csv`, csv(['scenario', 'seed', 'task', 'what', 'orderedS', 'activeS', 'endS', 'unitsAtOrder', 'unitsAtEnd', 'need', 'end'], rows.flatMap((r) => r.rs.flatMap((x) => (x.taskEnds ?? []).map((e) => [r.name, x.seed, e.id, e.what, e.from, e.activeAt, e.to, e.units0, e.unitsEnd, e.need, e.end])))));
  writeFileSync(`${dir}/tasks.csv`, csv(['scenario', 'seed', 'who', 'fromS', 'toS', 'state'], rows.flatMap((r) => r.rs.flatMap((x) => [...x.tasks.map((s) => [r.name, x.seed, 'attacker axis tasks', s.from, s.to, s.label]), ...x.defence.map((s) => [r.name, x.seed, 'defender ladder', s.from, s.to, s.label])]))));
  writeFileSync(`${dir}/routs.csv`, csv(['scenario', 'seed', 't', 'side', 'class', 'x', 'z', 'cause'], rows.flatMap((r) => r.rs.flatMap((x) => x.routs.map((o) => [r.name, x.seed, o.t, o.side, o.cls, o.x, o.z, o.cause])))));
  writeFileSync(`${dir}/damage.csv`, csv(['scenario', 'seed', 'side', 'class', 'victimClass', 'damage', 'kills'], rows.flatMap((r) => r.rs.flatMap((x) => Object.entries(x.damage).map(([k, v]) => { const [a, b, c] = k.split('|'); return [r.name, x.seed, a, b, c, v[0], v[1]]; })))));
  return `written: ${dir}/report.html (+ ladder, funnel, reasons, series, jumps, jumpsBy, tasks, routs, damage .csv)`;
}
