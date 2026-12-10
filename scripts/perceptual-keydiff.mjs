// Perceptual rendering: for programs created during play (perceptual-programs.mjs output), the
// closest program that already existed (fewest differing cache-key parameters) and the parameters
// that differ. Names the state that forced a recompile. Usage: node scripts/perceptual-keydiff.mjs <programs json> [fromS] [toS]
import { readFileSync } from 'node:fs';

const [, , file, fromArg = '0', toArg = '1e9'] = process.argv;
const data = JSON.parse(readFileSync(file, 'utf8'));
const parts = (k) => k.split(',');
const pool = data.atStart.map((p) => ({ ...p, parts: parts(p.fullKey ?? '') }));
const diffOf = (a, b) => {
  const out = [];
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) out.push(`#${i}: ${String(b[i]).slice(0, 60)} -> ${String(a[i]).slice(0, 60)}`);
  return out;
};
const counts = new Map();
for (const c of data.created.filter((x) => x.t >= Number(fromArg) && x.t <= Number(toArg))) {
  const cp = parts(c.fullKey ?? '');
  let best = null;
  for (const p of pool) {
    if (p.type !== c.type || p.parts.length !== cp.length) continue;
    const d = diffOf(cp, p.parts);
    if (!best || d.length < best.d.length) best = { p, d };
  }
  const line = best ? best.d.join(' | ') : '(no same-type program of equal key length existed)';
  counts.set(line, (counts.get(line) ?? 0) + 1);
  process.stdout.write(`+${c.t.toFixed(1)} s ${c.type} ${c.owners.join('; ').slice(0, 80)}\n    vs closest existing (${best?.p.owners?.join('; ').slice(0, 60) ?? '-'}): ${line}\n`);
  pool.push({ ...c, parts: cp });
}
process.stdout.write('\nDiffering-parameter patterns (count):\n');
for (const [k, v] of [...counts.entries()].sort((a, b) => b[1] - a[1])) process.stdout.write(`  ${v} x ${k}\n`);
