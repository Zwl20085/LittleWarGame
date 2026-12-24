// What of src/sim stops running with COMMAND6_AB.on (docs/CUTOVER_6.md). A static call graph of the top-level functions,
// names resolved by the type checker; it runs no game.
//   node scripts/cutover-reach.mjs            per file: lines that stop / still run, the functions that stop, who holds the rest
//   node scripts/cutover-reach.mjs --tests    per test file: the functions it uses that stop
//   node scripts/cutover-reach.mjs NAME ...   who refers to these functions ((L): still runs with the switch on)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : e.name.endsWith('.ts') ? [`${d}/${e.name}`] : []));
const cfg = ts.parseJsonConfigFileContent(ts.readConfigFile(`${root}/tsconfig.json`, ts.sys.readFile).config, ts.sys, root);
const prog = ts.createProgram(['src', 'scripts', 'tests'].flatMap((d) => walk(`${root}/${d}`)), { ...cfg.options, noEmit: true });
const ck = prog.getTypeChecker();
const bySym = new Map();
const nodes = new Map();
for (const sf of prog.getSourceFiles()) {
  if (sf.fileName.includes('node_modules') || !sf.fileName.startsWith(root)) continue;
  const file = path.relative(root, sf.fileName);
  const put = (name, node, st, o = {}) => {
    const k = `${file}#${name}`;
    const line = (p) => sf.getLineAndCharacterOfPosition(p).line;
    nodes.set(k, { k, file, name, node, lines: line(st.end) - line(st.getStart()) + 1, out: new Set(), ...o });
    if (node.name) bySym.set(ck.getSymbolAtLocation(node.name), k);
  };
  for (const st of sf.statements) {
    if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) put(st.name.text, st, st, { fn: true });
    else if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) { if (ts.isIdentifier(d.name)) put(d.name.text, d, st, { fn: !!d.initializer && ts.isArrowFunction(d.initializer) }); }
    else if (!ts.isImportDeclaration(st) && !ts.isExportDeclaration(st) && !ts.isInterfaceDeclaration(st) && !ts.isTypeAliasDeclaration(st)) put(`<top${st.pos}>`, st, st, { top: true });
  }
}
for (const n of nodes.values()) {
  const visit = (x) => {
    if (ts.isTypeNode(x)) return;
    if (ts.isIdentifier(x)) {
      let s = ts.isShorthandPropertyAssignment(x.parent) ? ck.getShorthandAssignmentValueSymbol(x.parent) : ck.getSymbolAtLocation(x);
      if (s && s.flags & ts.SymbolFlags.Alias) s = ck.getAliasedSymbol(s);
      const t = s && bySym.get(s);
      if (t && t !== n.k) n.out.add(t);
    }
    ts.forEachChild(x, visit);
  };
  visit(n.node);
}

// The branches the switch takes. When one of them changes in the code, change it here.
const STEP_OLD = new Set(['thinkHighCommand', 'stepAxisTasks', 'thinkRoamHunt', 'thinkExitBlock', 'thinkFronts']);
const TRUCK_ONLY = new Set(['thinkConvoyTruck', 'needsRetreat', 'readyToReturn', 'runManual', 'moveTo', 'stop', 'selectTarget']);
const NEW = new Set(['thinkCommand6', 'thinkUnit6']);
function reach(on) {
  const seen = new Set();
  const todo = [...nodes.values()].filter((n) => n.top && n.file.startsWith('src/')).map((n) => n.k).concat('src/sim/sim.ts#step');
  while (todo.length) {
    const k = todo.pop();
    if (seen.has(k)) continue;
    seen.add(k);
    for (const o of nodes.get(k)?.out ?? []) {
      const name = o.split('#')[1];
      if (on && k === 'src/sim/sim.ts#step' && STEP_OLD.has(name)) continue;
      if (on && k === 'src/sim/behavior.ts#decide' && !TRUCK_ONLY.has(name)) continue;
      if (!on && NEW.has(name)) continue;
      todo.push(o);
    }
  }
  return seen;
}
const off = reach(false);
const on = reach(true);
const short = (f) => f.replace(/^src\/sim\//, '').replace(/\.ts$/, '');
const args = process.argv.slice(2);
if (args[0] === '--tests') {
  const by = new Map();
  for (const n of nodes.values()) if (n.file.startsWith('tests/')) for (const o of n.out) if (nodes.get(o)?.fn && o.startsWith('src/sim/') && off.has(o) && !on.has(o)) by.set(n.file, (by.get(n.file) ?? new Set()).add(short(o.split('#')[0]) + '#' + o.split('#')[1]));
  for (const [f, s] of [...by].sort((a, b) => b[1].size - a[1].size)) console.log(`${f}: ${[...s].join(' ')}`);
} else if (args.length > 0) {
  for (const w of args) console.log(`${w} <- ${[...nodes.values()].filter((n) => n.file.startsWith('src/') && [...n.out].some((o) => o.endsWith(`#${w}`))).map((n) => `${short(n.file)}#${n.name}${on.has(n.k) ? '(L)' : ''}`).join(' ')}`);
} else {
  const files = new Map();
  for (const k of off) {
    const n = nodes.get(k);
    if (!n || n.top || !n.file.startsWith('src/sim/')) continue;
    const f = files.get(n.file) ?? { stop: 0, run: 0, fns: [], by: new Set() };
    files.set(n.file, f);
    if (on.has(k)) f.run += n.lines; else { f.stop += n.lines; if (n.fn) f.fns.push(n.name); }
  }
  for (const n of nodes.values()) if (on.has(n.k)) for (const o of n.out) { const t = nodes.get(o); if (t && t.fn && t.file !== n.file) files.get(t.file)?.by.add(short(n.file)); }
  const rows = [...files].filter(([, f]) => f.stop > 0).sort((a, b) => b[1].stop - a[1].stop);
  for (const [f, r] of rows) console.log(`${short(f)}: stops ${r.stop}, runs ${r.run} | stops: ${r.fns.join(' ')} | held by: ${[...r.by].join(' ')}`);
  console.log(`${rows.length} files: ${rows.reduce((n, r) => n + r[1].stop, 0)} lines stop, ${rows.reduce((n, r) => n + r[1].run, 0)} still run`);
}
