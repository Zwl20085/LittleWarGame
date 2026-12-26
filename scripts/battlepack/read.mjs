// Condenses a battle pack's result into short text for a reader: node scripts/battlepack/read.mjs FILE.json.gz OUTDIR
// Writes 00-machine.txt and one text a war (every 60 s a row a side, all events, tick times, losses by class).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

const [file, out] = process.argv.slice(2);
if (!file || !out) { console.error('read.mjs FILE.json.gz OUTDIR'); process.exit(1); }
const d = JSON.parse(gunzipSync(readFileSync(resolve(file))).toString());
mkdirSync(out, { recursive: true });
const t = (x) => Object.entries(x).map(([k, v]) => `${k} ${v}`).join(', ');
const head = [`build ${d.build}, node ${d.node}, ${d.os}, ${d.cpu}, ${d.cores} cores, ${d.memGB} GB, ${d.lanes} wars at once (the first alone)`, `planned: ${d.planned.join(' | ')}`, `failed: ${d.failed.join(' | ') || 'none'}`];
d.wars.forEach((w, i) => {
  head.push(`${w.id}: played ${w.endS} of ${w.untilS} s in ${w.wallS} s = ${w.speed}x; winners ${w.winners ?? 'none'}; error ${w.error || 'none'}; tick ms ${t(w.tickMs)}`);
  const o = [`WAR ${w.id} ${JSON.stringify(w.config)}, build ${d.build}`, '', 'TICKS PER MINUTE', ...w.perMinute.map((m) => t(m)), '', 'EVENTS', ...w.events.map(([s, e]) => `${s} ${e}`)];
  w.rows.forEach((rows, side) => {
    o.push('', `SIDE ${side}: pop present+reserved/cap`);
    for (const r of rows) {
      if (r.t % 60) continue;
      const army = [...new Set([...Object.keys(r.plan), ...Object.keys(r.have)])].map((k) => `${k} ${r.have[k] ?? 0}/${r.plan[k] ?? '-'}`).join(', ');
      o.push(`t=${r.t} pop ${r.pop[0]}+${r.pop[1]}/${r.pop[2]} P ${r.p} (+${r.inP}) M ${r.m} (+${r.inM}) split ${r.split} | places ${r.places} worth ${r.worth} lost ${r.lost} made ${r.made} attack ${r.attack} | orders ${r.orders}, ready ${r.ready} | near capital ${r.nearHome}, stuck ${r.stuck} (at capital ${r.stuckHome}), no group ${r.noGroup}, dry ${r.dry}, routing ${r.broken}, firing ${r.firing}`);
      o.push(`   army have/plan: ${army}`, `   tasks: ${t(r.tasks)}`, `   why: ${t(r.why)}`, ...(r.reasons ? [`   attack age ${r.opAge} s; not fighting because: ${Object.entries(r.reasons).filter(([k]) => /blocked|gathering|ready/.test(k)).map(([k, v]) => `${k} ${v}`).join(', ')}`] : []));
    }
  });
  writeFileSync(join(out, `${String(i + 1).padStart(2, '0')}.txt`), `${o.join('\n')}\n`);
});
writeFileSync(join(out, '00-machine.txt'), `${head.join('\n')}\n`);
console.log(head.join('\n'));
