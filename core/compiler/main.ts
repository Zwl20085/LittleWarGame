// Translates what the entry functions reach.  node core/compile.mjs [--check]
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { Compiler, fnDecl } from './emit';
import { Ints } from './ints';
import { ours, root, Types } from './types';

/** What the host calls (core/rust/src/lib.rs): the border of the core, and the map alone. */
const ENTRIES = [...['openWar', 'warOpened', 'warCommand', 'warFlush', 'warWaits', 'warTick', 'warOver', 'warStep', 'warSkip', 'warRunTo', 'warSnapshot', 'takeResults', 'warForecast', 'warAsked', 'takeAsks', 'answerStaff', 'staffHere', 'openStaff', 'judge'].map((n) => `sim/war:${n}`), 'sim/mapgen:generateMap', ...['watchWar', 'watchSecond', 'watchResult'].map((n) => `../scripts/quickwar/watched:${n}`)].join(',');
const fileOf = (f: string): string => resolve(`${root}/src/${f}.ts`).replaceAll('\\', '/');
const cfg = ts.parseJsonConfigFileContent(ts.readConfigFile(`${root}/tsconfig.json`, ts.sys.readFile).config, ts.sys, root);
const entries = (process.env.ENTRY ?? ENTRIES).split(',').map((x) => x.split(':') as [string, string]);
const t0 = Date.now();
const program = ts.createProgram([...new Set(entries.map(([f]) => fileOf(f)))], { ...cfg.options, noEmit: true });
const checker = program.getTypeChecker();
const types = new Types(checker);
/** Fields that are filled from the data files: nobody here knows what is written there. */
const foreign = new Set<string>();
const keysOf = (v: unknown): void => { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { foreign.add(k); keysOf(x); } };
keysOf(JSON.parse(readFileSync(`${root}/docs/data/rules.json`, 'utf8')));
for (const f of ['units', 'weapons']) for (const k of readFileSync(`${root}/docs/data/${f}.csv`, 'utf8').split(/\r?\n/)[0].split(',')) foreign.add(k.trim());
const ints = new Ints(checker, program.getSourceFiles().filter((f) => !f.isDeclarationFile), foreign);

/** The order in which the modules would run. */
const order = new Map<string, number>();
const visit = (sf: ts.SourceFile): void => {
  if (order.has(sf.fileName)) return;
  order.set(sf.fileName, -1);
  for (const s of sf.statements) {
    if ((ts.isImportDeclaration(s) && !s.importClause?.isTypeOnly || ts.isExportDeclaration(s)) && s.moduleSpecifier) {
      const m = checker.getSymbolAtLocation(s.moduleSpecifier)?.valueDeclaration;
      if (m && ts.isSourceFile(m) && ours(m.fileName)) visit(m);
    }
  }
  order.set(sf.fileName, [...order.values()].filter((v) => v >= 0).length);
};

let g!: Compiler;
let made: { name: string; f: ReturnType<Compiler['fn']> }[] = [];
let pass = 0;
do {
  pass++;
  types.changed = false;
  types.errors.length = 0;
  g = new Compiler(checker, types, ints);
  made = [];
  for (const [f, n] of entries) {
    const sf = program.getSourceFile(fileOf(f))!;
    visit(sf);
    const s = checker.getExportsOfModule(checker.getSymbolAtLocation(sf)!).find((x) => x.name === n)!;
    made.push({ name: n, f: g.fn(fnDecl(s)!, n, sf.fileName, [], new Map()) });
  }
  while (g.todo.length) g.todo.pop()!();
  console.log(`pass ${pass}: ${[...g.out.values()].flat().join('').split('\n').length} lines, ${types.shapes.size} shapes, ${types.into.size} joined, ${g.errors.size + types.errors.length} problems, ${Date.now() - t0} ms`);
} while (types.changed && pass < 20);

const errs = [...g.errors.keys(), ...types.errors];

const dir = `${root}/core/rust/src/gen`;
mkdirSync(dir, { recursive: true });
const head = '// Made by core/compiler from the TypeScript rules. Do not edit.\n';
const files = new Map<string, string>();
for (const [m, l] of g.out) files.set(`${m}.rs`, `${head}use super::shapes::*;\nuse super::*;\n\n${l.join('\n')}`);
// what the functions use of the shapes has asked for more shapes: only those that are named are written
const seen = new Set<string>();
const text = [...files.values()].join('\n');
let shapes = `${head}use super::*;\nuse crate::shape;\n\n`;
const named = () => new Map([...types.shapes.values()].filter((s) => types.root(s) === s).map((s) => [s.name, s]));
let byName = named(), known = types.shapes.size;
const want = (code: string): void => {
  // (the fields of a shape written last may have named new ones)
  if (types.shapes.size !== known) { known = types.shapes.size; byName = named(); }
  for (const [w] of code.matchAll(/\b[A-Za-z_]\w*\b/g)) {
    const s = byName.get(w);
    if (!s || seen.has(w)) continue;
    seen.add(w);
    const id = (n: string): string => (/^(_\d+|[A-Za-z_]\w*)$/.test(n) ? ident(n) : `f_${n.replace(/\W/g, '_')}`);
    const fields = [...types.props(s)].map(([n, t]) => `    ${id(n)} ${JSON.stringify(n)} ${types.saysNull(s, n)}: ${types.rust(t)},`);
    shapes += `// ${s.key.replace(/\n/g, ' ').slice(0, 160)}\nshape!(${s.name} {\n${fields.join('\n')}\n});\n`;
    want(fields.join('\n'));
  }
};
import { id as ident } from './emit';
want(text);
want(made.map(({ f }) => [...f.params, f.ret].map((t) => types.rust(t)).join()).join());
files.set('shapes.rs', shapes);
const globals = [...g.globals.values()].sort((a, b) => (order.get(a.file) ?? 0) - (order.get(b.file) ?? 0) || a.pos - b.pos);
const lits = [...g.lits.keys()];
files.set('mod.rs', `${head}#![allow(unused, non_snake_case, non_camel_case_types, non_upper_case_globals, static_mut_refs, unreachable_code, clippy::all)]
pub use crate::rt::*;
pub use crate::{g, set};
pub mod shapes;
${[...g.out.keys()].map((m) => `pub mod ${m};`).join('\n')}
pub mod entry;

static LITS: [&str; ${lits.length}] = [${lits.map((l) => JSON.stringify(l).replace(/\\u([0-9a-f]{4})/g, '\\u{$1}')).join(', ')}];
static mut LIT: Vec<Str> = Vec::new();
#[inline(always)]
pub fn lit(i: usize) -> Str {
    unsafe { *LIT.get_unchecked(i) }
}
/// What the modules do when they are loaded, in their order.
pub fn init() {
    unsafe {
        LIT = LITS.iter().map(|t| s(t)).collect();
    }
${globals.map((x) => `    set!(${x.path}, { use shapes::*; use ${x.path.split('::')[0]}::*; ${x.init} });`).join('\n')}
}
/// The module state that keeps things alive.
pub fn mark_globals() {
${globals.filter((x) => !x.weak).map((x) => `    g!(${x.path}).mark();`).join('\n')}
}
/// The module's WeakMaps and WeakSets.
pub fn weak() -> Vec<&'static dyn gc::Weak> {
    unsafe { vec![${globals.filter((x) => x.weak).map((x) => `(*std::ptr::addr_of!(${x.path})).0.assume_init_ref()`).join(', ')}] }
}
`);
files.set('entry.rs', `${head}use super::shapes::*;\nuse super::*;\n\n${made.map(({ name, f }) => `pub type ${name}_ret = ${types.rust(f.ret)};\n${f.params.map((p, i) => `pub type ${name}_${i} = ${types.rust(p)};`).join('\n')}\npub use super::${f.name} as ${name};\n`).join('\n')}`);
for (const f of readdirSync(dir)) if (!files.has(f)) rmSync(`${dir}/${f}`);
for (const [f, c] of files) { let old = ''; try { old = readFileSync(`${dir}/${f}`, 'utf8'); } catch { /* new */ } if (old !== c) writeFileSync(`${dir}/${f}`, c); }
console.log(`${files.size} files, ${globals.length} module variables, ${lits.length} texts, ${errs.length} problems`);
for (const e of errs) console.error(`  src/${e}`);
if (errs.length) process.exit(1);
