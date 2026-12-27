// What to look at first in the wars of a battle pack: node scripts/battlepack/check.mjs FILE.json.gz   (docs/LABS.md, "Battle pack")
// FAILS on what is a fault whatever the balance: an error; more than 5 attacks of a side begun within 60 s, or the same one more than 3 times;
// the same attack begun again in the second it ended. The rest is told for the reader.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const d = JSON.parse(gunzipSync(readFileSync(process.argv[2])).toString());
let bad = d.failed.length;
for (const x of d.failed) console.log(`FAILED ${x}`);
const ROMAN = ['I', 'II', 'III', 'IV'];
for (const w of d.wars) {
  console.log(`\n${w.id}: ${w.endS} of ${w.untilS} s, winners ${w.winners ?? 'none'}, ${w.speed}x`);
  if (w.error) { bad++; console.log(`  FAIL error: ${w.error}`); }
  w.command.forEach((c, side) => {
    const a = w.attacks.filter((x) => x.side === side);
    const within = (x) => a.filter((y) => y.at >= x.at && y.at < x.at + 60);
    const most = Math.max(0, ...a.map((x) => within(x).length));
    const same = Math.max(0, ...a.map((x) => within(x).filter((y) => y.id === x.id).length));
    const again = a.filter((x, i) => i > 0 && a[i - 1].id === x.id && a[i - 1].ends !== undefined && x.at - a[i - 1].ends <= 1.5).length;
    const fail = most > 5 || same > 3 || again > 0;
    if (fail) bad++;
    const why = {};
    for (const x of a) why[x.why ?? 'under way'] = (why[x.why ?? 'under way'] ?? 0) + 1;
    const long = a.filter((x) => (x.ends ?? w.endS) - x.at > 600).map((x) => `#${x.id} ${Math.round((x.ends ?? w.endS) - x.at)} s from ${Math.round(x.at)}`);
    const pincers = a.filter((x) => x.kind === 'envelop').map((x) => `${(x.ours / x.enemy.reduce((p, q) => p + q, 0)).toFixed(1)}:1 ${x.why ?? 'under way'}`);
    console.log(`  ${ROMAN[side]}: ${fail ? 'FAIL ' : ''}attacks ${a.length} (most in 60 s ${most}, the same one ${same}, again at once ${again}) ${JSON.stringify(why)}${long.length ? ` | over 10 min: ${long.join(', ')}` : ''}${pincers.length ? ` | pincers ${pincers.join(', ')}` : ''}`);
    console.log(`     raids ${c.raids.begun} begun, ${c.raids.arrived} arrived, ${c.raids.hits} trucks hit ${JSON.stringify(c.raids.byWhat)}; raiders formed ${c.raiders.formed}, dissolved ${c.raiders.dissolved}, most ${c.raiders.most}, seconds by number ${JSON.stringify(c.raiders.seconds)}, more wanted ${c.raiders.wanted} s, idle ${c.raiders.idle} s, refit ${c.raiders.refit} s`);
    console.log(`     anti-tank guns named ${c.guns.named}, fired ${c.guns.fired}, over 60 s without ${c.guns.stale}; capital alert ${c.alertS} s, besieged ${c.besiegedS} s`);
    for (const x of c.still) console.log(`     stood still from ${x.t - 240}: ${x.group} (${x.men}) ${x.task}/${x.state} ${x.reason} at ${x.at.x},${x.at.z}, ${x.homeM} m from the capital`);
  });
}
console.log(bad ? `\nCHECK FAILED (${bad})` : '\nCHECK PASSED');
process.exit(bad ? 1 : 0);
