// TypeScript -> Rust, expression by expression. Types are worked out from below (`R.t`), so that a function called with another shape of
// object than it declares gets a copy of its own for that shape; the checker's types serve for annotations, literals and narrowing.
import ts from 'typescript';
import type { Ints } from './ints';
import { ANY, arr, bare, BOOL, NEVER, NUL, NUM, opt, ours, short, STR, Types, VOID, type Shape, type T } from './types';
import { libCall, libGlobal, libNew, libProp } from './lib';

/** A piece of Rust and the type of its value. */
export interface R { c: string; t: T }

/** `int`: kept as i64 (ints.ts). */
interface Local { name: string; t: T; cell: boolean; int?: boolean }
interface Lifted { name: string; caps: ts.Symbol[]; self: boolean; params: T[]; ret: T }
interface Loop { label: string | undefined; brk: string; cont: string | null; sw?: boolean }

const K = ts.SyntaxKind;
type FnNode = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration | ts.ConstructorDeclaration | ts.GetAccessorDeclaration;
const WORDS = new Set('as break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while async await dyn abstract become box do final macro override priv typeof unsized virtual yield try gen s new P J opt num'.split(' '));
export const id = (n: string): string => { const x = n.replace(/\$/g, '_S'); return WORDS.has(x) ? `${x}_` : x; };
export const modName = (file: string): string => id(short(file).replace(/^sim\//, '').replace(/[^A-Za-z0-9]/g, '_'));

export class Compiler {
  readonly out = new Map<string, string[]>();
  readonly todo: (() => void)[] = [];
  private readonly fns = new Map<string, { name: string; ret: T; params: T[] }>();
  private readonly fnNames = new Map<string, number>();
  readonly globals = new Map<ts.Symbol, { path: string; t: T; file: string; pos: number; init: string; weak: boolean }>();
  private readonly consts = new Map<ts.Symbol, string>();
  readonly errors = new Map<string, number>();
  readonly lits = new Map<string, number>();
  readonly shifts = new Set<string>();
  n = 0;

  constructor(readonly c: ts.TypeChecker, readonly ty: Types, readonly ints: Ints) {}

  err(n: ts.Node, msg: string): R {
    const sf = n.getSourceFile();
    const at = `${short(sf.fileName)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
    const key = `${at}: ${msg}`;
    this.errors.set(key, (this.errors.get(key) ?? 0) + 1);
    return { c: `todo!(${JSON.stringify(key).replace(/[{}]/g, '')})`, t: NEVER };
  }
  tmp(p = 't'): string { return `${p}_${++this.n}`; }
  lit(s: string): string {
    let i = this.lits.get(s);
    if (i === undefined) this.lits.set(s, (i = this.lits.size));
    return `lit(${i}/*${s.replace(/[*/]/g, ' ').replace(/[\n\r]/g, ' ')}*/)`;
  }
  write(file: string, code: string): void {
    const m = modName(file);
    let l = this.out.get(m);
    if (!l) this.out.set(m, (l = []));
    l.push(code);
  }

  sym(n: ts.Node): ts.Symbol | undefined {
    let s = ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n ? this.c.getShorthandAssignmentValueSymbol(n.parent) : this.c.getSymbolAtLocation(n);
    if (s && s.flags & ts.SymbolFlags.Alias) s = this.c.getAliasedSymbol(s);
    return s;
  }

  /** The Rust function for a declaration, called with these types where they differ from the declared ones. */
  fn(decl: FnNode, base: string, file: string, over: (T | null)[], tenv: Map<ts.Symbol, T>, thisT?: T, given = 0): { name: string; ret: T; params: T[] } {
    const ty = this.ty;
    const key = `${file}:${decl.pos}|${over.map((o) => (o ? ty.key(o) : '')).join('|')}|${[...tenv].map(([, t]) => ty.key(t)).join()}|${given || ''}`;
    let f = this.fns.get(key);
    if (f) return f;
    const nk = `${file}:${base}`;
    const k = this.fnNames.get(nk) ?? 0;
    this.fnNames.set(nk, k + 1);
    const saved = ty.tenv;
    ty.tenv = tenv;
    const params = decl.parameters.map((p, i) => over[i] ?? this.paramT(p));
    const ret = ts.isConstructorDeclaration(decl) ? thisT! : this.retT(decl);
    ty.tenv = saved;
    f = { name: `${modName(file)}::${id(base)}${k ? `_${k + 1}` : ''}`, ret, params };
    this.fns.set(key, f);
    const g = f;
    this.todo.push(() => {
      ty.tenv = tenv;
      this.n = 0;
      const cx = new Fn(this, file);
      cx.thisT = thisT;
      cx.given = given;
      const ps = (thisT && !ts.isConstructorDeclaration(decl) ? [`this: ${ty.rust(thisT)}`] : []);
      const code = cx.body(decl, g.params, g.ret, ps);
      this.write(file, `pub fn ${g.name.split('::')[1]}(${ps.join(', ')})${g.ret.k === 'void' ? '' : ` -> ${ty.rust(g.ret)}`} {\n${code}}\n`);
      ty.tenv = new Map();
    });
    return f;
  }
  paramT(p: ts.ParameterDeclaration): T {
    let t = this.ty.conv(this.c.getTypeAtLocation(p), p.name.getText());
    if (p.questionToken || p.initializer) t = opt(t);
    return t;
  }
  retT(d: ts.SignatureDeclaration): T {
    const s = this.c.getSignatureFromDeclaration(d)!;
    const r = this.c.getReturnTypeOfSignature(s);
    const p = this.c.getTypePredicateOfSignature(s);
    if (p) return BOOL;
    const t = this.ty.conv(r, 'return');
    return t.k === 'never' || t.k === 'nul' ? VOID : t;
  }

  /** A module-level variable. */
  global(s: ts.Symbol, d: ts.VariableDeclaration): R {
    const c = this.consts.get(s);
    if (c) return { c, t: NUM };
    const had = this.globals.get(s);
    if (had) return { c: `g!(${had.path})`, t: had.t };
    const file = d.getSourceFile().fileName;
    const path = `${modName(file)}::C_${s.name}`;
    const isConst = !!(d.parent.flags & ts.NodeFlags.Const);
    const v = isConst && d.initializer ? this.fold(d.initializer) : null;
    if (v !== null) {
      this.write(file, `pub const C_${s.name}: f64 = ${flt(v)};\n`);
      this.consts.set(s, path);
      return { c: path, t: NUM };
    }
    return this.slot(s, s.name, d);
  }
  /** A variable that lives as long as the program: of a module, or a static one of a class. */
  slot(s: ts.Symbol, name: string, d: ts.VariableDeclaration | ts.PropertyDeclaration): R {
    const had = this.globals.get(s);
    if (had) return { c: `g!(${had.path})`, t: had.t };
    const file = d.getSourceFile().fileName;
    const path = `${modName(file)}::G_${name}`;
    const nt = this.c.getTypeAtLocation(d.name);
    const g = { path, t: this.ty.conv(nt, s.name), file, pos: d.pos, init: '', weak: /^Weak/.test(nt.symbol?.name ?? '') };
    this.globals.set(s, g);
    this.todo.push(() => {
      this.ty.tenv = new Map();
      this.n = 0;
      const cx = new Fn(this, file);
      const init = d.initializer ? cx.exAs(d.initializer, g.t) : g.t.k === 'opt' ? 'None' : 'unset()';
      g.init = `${cx.take()}${init}`;
      this.write(file, `pub static mut G_${name}: Slot<${this.ty.rust(g.t)}> = Slot::uninit();\n`);
    });
    return { c: `g!(${path})`, t: g.t };
  }
  /** A number known now. */
  fold(e: ts.Expression): number | null {
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) return this.fold(e.expression);
    if (ts.isNumericLiteral(e)) return Number(e.text.replace(/_/g, ''));
    if (ts.isPrefixUnaryExpression(e) && e.operator === K.MinusToken) { const v = this.fold(e.operand); return v === null ? null : -v; }
    if (ts.isBinaryExpression(e)) {
      const a = this.fold(e.left), b = this.fold(e.right);
      if (a === null || b === null) return null;
      switch (e.operatorToken.kind) {
        case K.PlusToken: return a + b;
        case K.MinusToken: return a - b;
        case K.AsteriskToken: return a * b;
        case K.SlashToken: return a / b;
      }
      return null;
    }
    if (ts.isIdentifier(e)) {
      const s = this.sym(e), d = s?.valueDeclaration;
      if (d && ts.isVariableDeclaration(d) && isTop(d) && d.parent.flags & ts.NodeFlags.Const && d.initializer) return this.fold(d.initializer);
    }
    return null;
  }
}

export const flt = (v: number): string => (Number.isNaN(v) ? 'f64::NAN' : v === Infinity ? 'f64::INFINITY' : v === -Infinity ? 'f64::NEG_INFINITY' : Object.is(v, -0) ? '(-0.0f64)' : v < 0 ? `(${flt(-v).replace(/f64$/, '')}f64)`.replace('(', '(-') : /[e.]/.test(String(v)) ? `${String(v).replace('e+', 'e')}f64` : `${v}.0f64`);
export const isTop = (d: ts.VariableDeclaration): boolean => ts.isVariableStatement(d.parent.parent) && ts.isSourceFile(d.parent.parent.parent);
const isFnNode = (n: ts.Node): n is FnNode => ts.isFunctionLike(n) && !ts.isMethodSignature(n) && !ts.isCallSignatureDeclaration(n) && !ts.isFunctionTypeNode(n);
const strip = (e: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) ? strip(e.expression) : e);

/** The library methods whose function is called at once and never kept: it becomes a Rust closure. */
const INLINE = new Set(['filter', 'map', 'some', 'every', 'find', 'findIndex', 'forEach', 'reduce', 'sort', 'flatMap', 'from']);

export class Fn {
  readonly locals = new Map<ts.Symbol, Local>();
  readonly lifted = new Map<ts.Symbol, Lifted>();
  thisT: T | undefined;
  thisC = 'this';
  /** Bit i: parameter i is given, be it null: its default is not for it. */
  given = 0;
  private pre: string[] = [];
  private loops: Loop[] = [];
  ret: T = VOID;

  constructor(readonly g: Compiler, readonly file: string) {}
  get ty(): Types { return this.g.ty; }
  get c(): ts.TypeChecker { return this.g.c; }
  take(): string { const p = this.pre.join(''); this.pre = []; return p; }

  // ---- functions ----

  body(d: FnNode, params: T[], ret: T, sig: string[]): string {
    this.ret = ret;
    let head = '';
    if (ts.isConstructorDeclaration(d)) head += this.ctorHead(d.parent as ts.ClassDeclaration);
    head += this.params(d, params, sig);
    if (ts.isConstructorDeclaration(d)) {
      for (const p of d.parameters) if (p.modifiers?.length) head += `this.m().${id(p.name.getText())} = ${this.fit(this.ident(p.name as ts.Identifier), this.ty.props((this.thisT as { s: Shape }).s).get(p.name.getText())!)};\n`;
      this.ret = VOID;
      return `${head}${this.stmts(d.body!.statements)}this\n`;
    }
    return head + this.inner(d, ret);
  }
  /** What comes after the parameters: the statements, or the one expression of an arrow function. */
  inner(d: FnNode, ret: T): string {
    const b = d.body!;
    // (what a generator gives is made at once: those of the rules read nothing that changes meanwhile)
    if ((ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d)) && d.asteriskToken) return `let y_: ${this.ty.rust(ret)} = Arr::of(Vec::new());\n${this.stmts((b as ts.Block).statements)}y_\n`;
    if (!ts.isBlock(b)) {
      if (ret.k === 'void') { const r = this.stmtEx(b as ts.Expression); return `${r}\n`; }
      return `${this.exAs(b as ts.Expression, ret)}\n`;
    }
    const code = this.stmts(b.statements);
    if (ret.k === 'void') return code;
    const last = b.statements[b.statements.length - 1];
    if (last && ts.isReturnStatement(last)) return code;
    return `${code}${ret.k === 'opt' ? 'None' : 'unreachable!()'}\n`;
  }
  private ctorHead(cls: ts.ClassDeclaration): string {
    let s = `let this = gc::new(<${this.ty.rust(this.thisT!).slice(2, -1)} as gc::Obj>::blank());\n`;
    const props = this.ty.props((this.thisT as { s: Shape }).s);
    for (const m of cls.members) {
      if (!ts.isPropertyDeclaration(m) || m.modifiers?.some((x) => x.kind === K.StaticKeyword)) continue;
      const n = m.name.getText();
      const t = props.get(n)!;
      if (m.initializer) s += `this.m().${id(n)} = ${this.exAs(m.initializer, t)};\n`;
      else if (t.k === 'opt') s += `this.m().${id(n)} = None;\n`;
    }
    return s;
  }
  /** Declares the parameters (and what they are taken apart into); `sig` gets their Rust declarations. */
  params(d: ts.SignatureDeclaration, params: T[], sig: string[]): string {
    let head = '';
    d.parameters.forEach((p, i) => {
      let t = params[i];
      if (ts.isIdentifier(p.name)) {
        const s = this.sym(p.name)!;
        const name = id(p.name.text);
        sig.push(`${name === '_' ? '' : 'mut '}${name}: ${this.ty.rust(t)}`);
        if (p.initializer) {
          const pt = this.c.getTypeAtLocation(p.name), nil = pt.isUnion() && pt.types.some((q) => q.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined));
          if (nil) {
            // (null given stays null, nothing given takes the default: here both are None)
            if (!((this.given >> i) & 1)) head += `let mut ${name} = match ${name} { Some(x) => Some(x), None => ${this.exAs(p.initializer, t)} };\n`;
          } else {
          const inner = bare(this.g.paramT(p));
          t = t.k === 'opt' ? (this.ty.same(t.t, inner) ? inner : t.t) : t;
          head += `let mut ${name} = match ${name} { Some(x) => x, None => ${this.exAs(p.initializer, t)} };\n`;
          }
        }
        const cell = this.shared(s, d);
        if (cell) head += `let ${name} = gc::new(Var { val: ${name} });\n`;
        this.locals.set(s, { name, t, cell });
        if (p.modifiers?.length) for (const q of this.c.getSymbolsOfParameterPropertyDeclaration(p as ts.ParameterPropertyDeclaration, p.name.text)) this.locals.set(q, { name, t, cell });
      } else {
        const v = this.g.tmp('p');
        sig.push(`${v}: ${this.ty.rust(t)}`);
        if (p.initializer) { head += `let ${v} = match ${v} { Some(x) => x, None => ${this.exAs(p.initializer, bare(t))} };\n`; t = bare(t); }
        head += this.unpack(p.name, { c: v, t });
      }
    });
    return head;
  }

  sym(n: ts.Node): ts.Symbol | undefined { return this.g.sym(n); }

  private readonly sharedMemo = new Map<ts.Symbol, boolean>();
  /** Written by somebody after its declaration, and held by a function value: then both must see one variable. */
  shared(s: ts.Symbol, within: ts.Node): boolean {
    const had = this.sharedMemo.get(s);
    if (had !== undefined) return had;
    const d = s.valueDeclaration!;
    let owner: ts.Node = d;
    while (owner.parent && !isFnNode(owner) && !ts.isSourceFile(owner)) owner = owner.parent;
    let written = false, held = false;
    const walk = (n: ts.Node, inFn: boolean): void => {
      if (ts.isTypeNode(n)) return;
      if (ts.isIdentifier(n) && n.text === s.name && this.sym(n) === s && n.parent !== d) {
        if (inFn) held = true;
        if (isWrite(n) && !inTurn(n, d)) written = true;
      }
      ts.forEachChild(n, (x) => walk(x, inFn || (n !== owner && isFnNode(n) && !isInlineArg(n))));
    };
    walk(owner, false);
    const r = written && held;
    this.sharedMemo.set(s, r);
    void within;
    return r;
  }

  /** The variables of the makers a function uses, `this` apart. */
  free(d: ts.Node): { syms: ts.Symbol[]; self: boolean } {
    const syms = new Set<ts.Symbol>();
    let self = false;
    const add = (s: ts.Symbol): void => {
      if (this.locals.has(s)) syms.add(s);
      const l = this.lifted.get(s);
      if (l) { l.caps.forEach((x) => syms.add(x)); self ||= l.self; }
    };
    const walk = (n: ts.Node): void => {
      if (ts.isTypeNode(n)) return;
      if (n.kind === K.ThisKeyword) self = true;
      if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n)) {
        const s = this.sym(n);
        const v = s?.valueDeclaration;
        if (s && v && (v.pos < d.pos || v.end > d.end)) add(s);
      }
      ts.forEachChild(n, walk);
    };
    walk(d);
    return { syms: [...syms], self };
  }

  /** Functions of this block that use something declared further down: they are written when all of it is there. */
  private waiting: { s: ts.Symbol; d: FnNode }[] = [];
  private settle(): string {
    let s = '';
    for (;;) {
      // the largest set of them that needs nothing but itself and what is declared
      let set = [...this.waiting];
      for (;;) { const names = new Set(set.map((w) => w.s)); const next = set.filter((w) => this.missing(w.d).every((x) => names.has(x))); if (next.length === set.length) break; set = next; }
      if (!set.length) return s;
      this.waiting = this.waiting.filter((w) => !set.includes(w));
      // what one of them holds, those that call it hold too
      const caps = new Map(set.map((w) => [w.s, this.free(w.d)] as const));
      const uses = new Map(set.map((w) => [w.s, this.outer(w.d).filter((x) => caps.has(x))] as const));
      for (let more = true; more;) {
        more = false;
        for (const w of set) { const c = caps.get(w.s)!; for (const u of uses.get(w.s)!) { const o = caps.get(u)!; for (const y of o.syms) if (!c.syms.includes(y)) { c.syms.push(y); more = true; } if (o.self && !c.self) { c.self = true; more = true; } } }
      }
      for (const w of set) { const c = caps.get(w.s)!; this.lifted.set(w.s, { name: `${id(w.s.name)}_${++this.g.n}`, caps: c.syms, self: c.self, params: w.d.parameters.map((p) => this.g.paramT(p)), ret: this.g.retT(w.d) }); }
      for (const w of set) s += this.liftAs(this.lifted.get(w.s)!, w.d);
    }
  }
  /** The names of the makers' variables and functions that a function uses. */
  private outer(d: ts.Node): ts.Symbol[] {
    const out = new Set<ts.Symbol>();
    const walk = (n: ts.Node): void => {
      if (ts.isTypeNode(n)) return;
      if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n)) {
        const s = this.sym(n), v = s?.valueDeclaration;
        if (s && v && (v.pos < d.pos || v.end > d.end) && v.getSourceFile() === d.getSourceFile()) {
          let p: ts.Node = v.parent;
          while (!isFnNode(p) && !ts.isSourceFile(p)) p = p.parent;
          if (!ts.isSourceFile(p) && (ts.isVariableDeclaration(v) || ts.isParameter(v) || ts.isBindingElement(v) || ts.isFunctionDeclaration(v))) out.add(s);
        }
      }
      ts.forEachChild(n, walk);
    };
    walk(d);
    return [...out];
  }
  private missing(d: ts.Node): ts.Symbol[] { return this.outer(d).filter((s) => !this.locals.has(s) && !this.lifted.has(s)); }

  /** A function inside a function: a Rust function of its own, given the variables it uses. */
  lift(s: ts.Symbol, d: FnNode): string {
    this.waiting.push({ s, d });
    return this.settle();
  }
  private liftAs({ name, caps: syms, self, params, ret }: Lifted, d: FnNode): string {
    const cx = this.child();
    const sig = [...(self ? [`${this.thisC}: ${this.ty.rust(this.thisT!)}`] : []), ...syms.map((x) => { const v = this.locals.get(x)!; return `mut ${v.name}: ${this.localT(v)}`; })];
    const head = cx.params(d, params, sig);
    cx.ret = ret;
    return `fn ${name}(${sig.join(', ')})${ret.k === 'void' ? '' : ` -> ${this.ty.rust(ret)}`} {\n${head}${cx.inner(d, ret)}}\n`;
  }
  private child(): Fn {
    const cx = new Fn(this.g, this.file);
    for (const [k, v] of this.locals) cx.locals.set(k, v);
    for (const [k, v] of this.lifted) cx.lifted.set(k, v);
    cx.thisT = this.thisT;
    cx.thisC = this.thisC;
    return cx;
  }
  private capArgs(l: Lifted): string[] { return [...(l.self ? [this.thisC] : []), ...l.caps.map((x) => this.locals.get(x)!.name)]; }

  /** A function as a value (kept in a field, given to a function of the game). */
  value(d: FnNode, want: T | undefined): R {
    const { syms, self } = this.free(d);
    const w = want && bare(want);
    const own = d.parameters.map((p) => this.g.paramT(p));
    const params = w?.k === 'fn' ? w.a.map((a, i) => (i < own.length && d.parameters[i].type ? own[i] : a)) : own;
    const ret = w?.k === 'fn' && w.r.k !== 'any' && w.r.k !== 'never' ? w.r : this.g.retT(d);
    const cx = this.child();
    const sig: string[] = [];
    const head = cx.params(d, params, sig);
    for (let i = d.parameters.length; i < params.length; i++) sig.push(`_: ${this.ty.rust(params[i])}`);
    cx.ret = ret;
    const names = [...(self ? [this.thisC] : []), ...syms.map((x) => this.locals.get(x)!.name)];
    const types = [...(self ? [this.ty.rust(this.thisT!)] : []), ...syms.map((x) => { const v = this.locals.get(x)!; return this.localT(v); })];
    const env = names.length ? `(${names.join(', ')},)` : '()';
    if (names.length > 24) return this.g.err(d, `a function value holds ${names.length} variables`);
    const envT = names.length ? `(${types.join(', ')},)` : '()';
    const open = names.length ? `let (${names.map((n) => `mut ${n}`).join(', ')},) = *e_;\n` : '';
    return { c: `F${params.length}::new(${env}, |e_: P<${envT}>${sig.length ? ', ' : ''}${sig.join(', ')}| -> ${this.ty.rust(ret)} {\n${open}${head}${cx.inner(d, ret)}})`, t: { k: 'fn', a: params, r: ret } };
  }
  /** A function that exists by name, as a value. */
  wrap(name: string, caps: string[], capT: string[], params: T[], ret: T, want: T | undefined): R {
    const w = want && bare(want);
    const n = w?.k === 'fn' ? w.a.length : params.length;
    const a = Array.from({ length: Math.max(n, 0) }, (_, i) => `a${i}`);
    const at = a.map((_, i) => (w?.k === 'fn' ? w.a[i] : params[i]));
    const args = params.map((p, i) => (i < n ? this.fit({ c: a[i], t: at[i] }, p) : 'None'));
    const r: T = w?.k === 'fn' && w.r.k !== 'any' ? w.r : ret;
    const cn = caps.map((_, i) => `c${i}`);
    return {
      c: `F${n}::new(${caps.length ? `(${caps.join(', ')},)` : '()'}, |e_: P<${capT.length ? `(${capT.join(', ')},)` : '()'}>${a.map((x, i) => `, ${x}: ${this.ty.rust(at[i])}`).join('')}| -> ${this.ty.rust(r)} { ${cn.length ? `let (${cn.join(', ')},) = *e_; ` : ''}${this.fit({ c: `${name}(${[...cn, ...args].join(', ')})`, t: ret }, r)} })`,
      t: { k: 'fn', a: at, r },
    };
  }

  /** A function given to a library method: a Rust closure. `args`: the types it is called with. */
  closure(e: ts.Expression, args: T[], want?: T): R {
    const f = strip(e);
    if (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) {
      const sig: string[] = [];
      let head = '';
      f.parameters.forEach((p, i) => {
        if (i >= args.length && p.initializer) { head += this.decl(p.name as ts.Identifier, this.ex(p.initializer)); return; } // (`(_, i, a = …)`: a variable in the clothes of a parameter)
        if (i >= args.length) { this.g.err(p, 'a parameter the library does not give'); return; }
        const t = args[i];
        if (ts.isIdentifier(p.name)) {
          const s = this.sym(p.name)!;
          const cell = this.shared(s, f);
          this.locals.set(s, { name: id(p.name.text), t, cell });
          sig.push(`${p.name.text === '_' ? '' : 'mut '}${id(p.name.text)}: ${this.ty.rust(t)}`);
          if (cell) head += `let ${id(p.name.text)} = gc::new(Var { val: ${id(p.name.text)} });\n`;
        } else {
          const v = this.g.tmp('p');
          sig.push(`${v}: ${this.ty.rust(t)}`);
          head += this.unpack(p.name, { c: v, t });
        }
      });
      for (let i = f.parameters.length; i < args.length; i++) sig.push(`_: ${this.ty.rust(args[i])}`);
      const savedRet = this.ret, savedLoops = this.loops;
      this.loops = [];
      let t: T, code: string;
      if (ts.isBlock(f.body)) {
        t = want ?? this.g.retT(f);
        this.ret = t;
        code = this.inner(f, t);
      } else {
        const r = want?.k === 'void' ? { c: `{ ${this.stmtEx(f.body)} }`, t: VOID } : want ? { c: want.k === 'bool' ? this.cond(f.body) : this.exAs(f.body, want), t: want } : this.ex(f.body, bodyWant(this, f));
        t = r.t;
        code = r.c;
      }
      this.ret = savedRet;
      this.loops = savedLoops;
      return { c: `|${sig.join(', ')}| -> ${this.ty.rust(t)} {\n${head}${code}}`, t };
    }
    // a function by name, or any expression that gives one
    const names = args.map((_, i) => `a${i}`);
    const call = (code: string, params: T[], ret: T, before = ''): R => {
      const given = params.map((p, i) => (i < args.length ? this.fit({ c: names[i], t: args[i] }, p) : 'None'));
      let r: R = { c: `${code}(${[before, given.join(', ')].filter(Boolean).join(', ')})`, t: ret };
      if (want?.k === 'bool') r = { c: this.truth(r), t: BOOL };
      else if (want) r = { c: this.fit(r, want), t: want };
      return { c: `|${names.map((n, i) => `${n}: ${this.ty.rust(args[i])}`).join(', ')}| -> ${this.ty.rust(r.t)} { ${r.c} }`, t: r.t };
    };
    if (ts.isIdentifier(f)) {
      const s = this.sym(f)!;
      if (f.text === 'Boolean') return { c: `|a0: ${this.ty.rust(args[0])}${args.slice(1).map((a) => `, _: ${this.ty.rust(a)}`).join('')}| -> bool { ${this.truth({ c: 'a0', t: args[0] })} }`, t: BOOL };
      if (f.text === 'Number') return { c: `|a0: ${this.ty.rust(args[0])}${args.slice(1).map((a) => `, _: ${this.ty.rust(a)}`).join('')}| -> f64 { ${args[0].k === 'str' ? 'num::parse(&a0.0.s)' : 'a0'} }`, t: NUM };
      const l = this.lifted.get(s);
      if (l) return call(l.name, l.params, l.ret, this.capArgs(l).join(', '));
      const d = fnDecl(s);
      if (d) {
        const over = d.parameters.map((p, i) => { if (i >= args.length) return null; const w = this.g.paramT(p); return this.needs(args[i], w) ? (w.k === 'opt' ? opt(args[i]) : args[i]) : null; });
        const g = this.g.fn(d, s.name, d.getSourceFile().fileName, over, new Map());
        return call(g.name, g.params, g.ret);
      }
    }
    const r = this.ex(e);
    if (r.t.k !== 'fn') return this.g.err(e, 'not a function');
    const v = this.g.tmp('f');
    this.pre.push('');
    const x = call(`${v}.call`, r.t.a, r.t.r);
    return { c: `{ let ${v} = ${r.c}; move ${x.c} }`, t: x.t };
  }

  // ---- statements ----

  stmts(l: readonly ts.Statement[]): string {
    let s = '';
    // functions first: they may be used above the place where they are written
    const saved = this.waiting;
    this.waiting = [];
    for (const x of l) if (ts.isFunctionDeclaration(x) && x.body) this.waiting.push({ s: this.sym(x.name!)!, d: x });
    s += this.settle();
    for (const x of l) { s += this.stmt(x); if (this.waiting.length) s += this.settle(); }
    for (const w of this.waiting) this.g.err(w.d, `${w.s.name} uses what is never declared`);
    this.waiting = saved;
    return s;
  }
  block(x: ts.Statement): string { return ts.isBlock(x) ? this.stmts(x.statements) : this.stmt(x); }

  stmt(x: ts.Statement): string {
    const r = this.stmt0(x);
    return this.take() + r;
  }
  private cur: ts.Node | undefined;
  private where(): string { return this.cur ? `${this.at(this.cur)} fit` : 'fit'; }
  private stmt0(x: ts.Statement): string {
    this.cur = x;
    if (ts.isExpressionStatement(x) && ts.isYieldExpression(x.expression)) return `y_.push(${this.exAs(x.expression.expression!, (this.ret as { t: T }).t)});\n`;
    if (ts.isExpressionStatement(x)) return `${this.stmtEx(x.expression)}\n`;
    if (ts.isVariableStatement(x)) return x.declarationList.declarations.map((d) => this.varDecl(d)).join('');
    if (ts.isReturnStatement(x)) {
      if (!x.expression) return this.ret.k === 'opt' ? 'return None;\n' : 'return;\n';
      if (this.ret.k === 'void') return `${this.stmtEx(x.expression)} return;\n`;
      return `return ${this.exAs(x.expression, this.ret)};\n`;
    }
    if (ts.isIfStatement(x)) {
      const c = this.cond(x.expression);
      const a = this.block(x.thenStatement);
      return `if ${c} {\n${a}}${x.elseStatement ? ` else {\n${this.block(x.elseStatement)}}` : ''}\n`;
    }
    if (ts.isBlock(x)) return `{\n${this.stmts(x.statements)}}\n`;
    if (ts.isForOfStatement(x)) return this.forOf(x);
    if (ts.isForStatement(x)) return this.forLoop(x);
    if (ts.isForInStatement(x)) {
      const o = this.ex(x.expression);
      if (o.t.k !== 'dict') return this.g.err(x, `for in over ${this.ty.key(o.t)}`).c + ';\n';
      const d = (x.initializer as ts.VariableDeclarationList).declarations[0];
      return this.loop(x, (b) => { const n = this.bindName(d.name as ts.Identifier, STR); return `for ${n} in ${o.c}.keys().v().clone() {\n${b()}}\n`; }, x.statement, false);
    }
    if (ts.isWhileStatement(x)) return this.loop(x, (b) => `while ${this.cond(x.expression)} {\n${b()}}\n`, x.statement, false);
    if (ts.isDoStatement(x)) return this.loop(x, (b) => `loop {\n${b()}if !(${this.cond(x.expression)}) { break; }\n}\n`, x.statement, true);
    if (ts.isBreakStatement(x)) {
      const l = this.loops.filter((q) => !x.label || q.label === x.label.text).pop()!;
      return `break '${l.brk};\n`;
    }
    if (ts.isContinueStatement(x)) {
      const l = this.loops.filter((q) => !q.sw && (!x.label || q.label === x.label.text)).pop()!;
      return l.cont ? `break '${l.cont};\n` : `continue '${l.brk};\n`;
    }
    if (ts.isLabeledStatement(x)) return this.stmt(x.statement);
    if (ts.isSwitchStatement(x)) return this.switchStmt(x);
    if (ts.isThrowStatement(x)) return `panic!("{}", ${ts.isNewExpression(x.expression) && x.expression.arguments?.[0] ? this.ex(x.expression.arguments[0]).c : '"error"'});\n`;
    if (ts.isFunctionDeclaration(x)) return '';
    if (ts.isEmptyStatement(x) || ts.isInterfaceDeclaration(x) || ts.isTypeAliasDeclaration(x)) return '';
    if (ts.isTryStatement(x)) {
      // (`try { return e; } finally { ... }`: a panic ends the program, so that the end is only reached by the way of the value)
      const r = x.tryBlock.statements[0];
      if (!x.finallyBlock || x.catchClause || x.tryBlock.statements.length !== 1 || !ts.isReturnStatement(r) || !r.expression) return `${this.g.err(x, 'try').c};\n`;
      const v = this.g.tmp('r');
      return `let ${v} = ${this.exAs(r.expression, this.ret)};\n${this.stmts(x.finallyBlock.statements)}return ${v};\n`;
    }
    return `${this.g.err(x, K[x.kind]).c};\n`;
  }
  private label(x: ts.Node): string | undefined { return x.parent && ts.isLabeledStatement(x.parent) ? x.parent.label.text : undefined; }
  private loop(x: ts.Node, make: (body: () => string) => string, body: ts.Statement, tail: boolean, after = ''): string {
    const n = ++this.g.n;
    const jumps = tail && hasContinue(body);
    const l: Loop = { label: this.label(x), brk: `l${n}`, cont: jumps ? `c${n}` : null };
    const code = make(() => {
      this.loops.push(l);
      const b = this.block(body);
      this.loops.pop();
      return jumps ? `'${l.cont}: {\n${b}}\n${after}` : b + after;
    });
    return code.replace(/^((?:let [^\n]*\n)*)(for|while|loop)/, `$1'${l.brk}: $2`);
  }

  private forLoop(x: ts.ForStatement): string {
    let init = '';
    if (x.initializer) init = ts.isVariableDeclarationList(x.initializer) ? x.initializer.declarations.map((d) => this.varDecl(d)).join('') : `${this.stmtEx(x.initializer)}\n`;
    init += this.take();
    // a variable of the loop that a function value keeps would need one instance per turn
    if (x.initializer && ts.isVariableDeclarationList(x.initializer)) for (const d of x.initializer.declarations) if (ts.isIdentifier(d.name) && this.locals.get(this.sym(d.name)!)?.cell) this.g.err(d, 'a loop variable held by a function');
    const c = x.condition ? this.cond(x.condition) : null;
    const pre = this.take();
    if (pre) this.g.err(x, 'a condition that needs statements');
    const inc = x.incrementor ? `${this.stmtEx(x.incrementor)}\n` : '';
    const l = this.loop(x, (b) => `${c ? `while ${c}` : 'loop'} {\n${b()}}\n`, x.statement, true, inc);
    return `{\n${init}${l}}\n`;
  }

  /** What `for (const x of e)` walks, as a Rust iterator, and the type of an item; `pair`: the items are (key, value). */
  iter(e: ts.Expression): { c: string; t: T; pair?: [T, T] } {
    const x = strip(e);
    if (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && !x.questionDotToken && !x.expression.questionDotToken) {
      const n = x.expression.name.text;
      const obj = x.expression.expression;
      if (ts.isIdentifier(obj) && obj.text === 'Object' && n === 'entries') {
        const r = this.ex(x.arguments[0]);
        if (r.t.k === 'dict') return { c: `${r.c}.pairs()`, t: NEVER, pair: [STR, r.t.t] };
      }
      if (['values', 'keys', 'entries'].includes(n)) {
        const r = this.ex(obj);
        if (r.t.k === 'map') return n === 'entries' ? { c: `${r.c}.walk()`, t: NEVER, pair: [r.t.a, r.t.b] } : { c: `${r.c}.walk().map(|x| x.${n === 'keys' ? 0 : 1})`, t: n === 'keys' ? r.t.a : r.t.b };
        if (r.t.k === 'set') return { c: `${r.c}.walk().map(|x| x.0)`, t: r.t.a };
        if (r.t.k === 'arr' && n === 'entries') return { c: `each(${r.c}).enumerate().map(|(i, x)| (i as f64, x))`, t: NEVER, pair: [NUM, r.t.t] };
      }
    }
    const r = this.ex(e);
    if (r.t.k === 'map') return { c: `${r.c}.walk()`, t: NEVER, pair: [r.t.a, r.t.b] };
    if (r.t.k === 'set') return { c: `${r.c}.walk().map(|x| x.0)`, t: r.t.a };
    if (r.t.k === 'arr') return { c: `each(${r.c})`, t: r.t.t };
    if (r.t.k === 'tarr') return { c: `each_num(${r.c})`, t: NUM };
    if (r.t.k === 'never') return { c: `each::<()>(${r.c})`, t: NEVER };
    return { c: this.g.err(e, `cannot walk ${this.ty.key(r.t)}`).c, t: NEVER };
  }
  /** `for (const x of [a, b])`, `for (const [x, y] of [[a, b], [c, d]])` and `for (const x of list ?? [])` make no list for it. */
  private inPlace(e: ts.Expression, name: ts.BindingName): { c: string; t: T; pair?: undefined; row?: boolean } | null {
    const x = strip(e);
    if (ts.isBinaryExpression(x) && x.operatorToken.kind === K.QuestionQuestionToken && ts.isArrayLiteralExpression(strip(x.right)) && !(strip(x.right) as ts.ArrayLiteralExpression).elements.length) {
      const a = this.exRaw(x.left, true);
      return a.t.k === 'opt' && a.t.t.k === 'arr' ? { c: `${a.c}.into_iter().flat_map(each)`, t: a.t.t.t } : null;
    }
    if (!ts.isArrayLiteralExpression(x) || !x.elements.length || x.elements.some((q) => ts.isSpreadElement(q) || ts.isOmittedExpression(q))) return null;
    const num = (q: ts.Expression): boolean => !!(this.c.getTypeAtLocation(q).flags & ts.TypeFlags.NumberLike) && !this.mayMiss(q);
    if (ts.isIdentifier(name)) return x.elements.every(num) ? { c: `[${x.elements.map((q) => this.exAs(q, NUM)).join(', ')}]`, t: NUM } : null;
    if (!ts.isArrayBindingPattern(name) || name.elements.some((q) => ts.isBindingElement(q) && (q.initializer || q.dotDotDotToken))) return null;
    const rows = x.elements.map(strip);
    if (!rows.every((q): q is ts.ArrayLiteralExpression => ts.isArrayLiteralExpression(q) && q.elements.length > 1 && q.elements.length >= name.elements.length && q.elements.every((w) => !ts.isSpreadElement(w) && num(w))) || new Set(rows.map((q) => q.elements.length)).size > 1) return null;
    return { c: `[${rows.map((q) => `(${q.elements.map((w) => this.exAs(w, NUM)).join(', ')})`).join(', ')}]`, t: NUM, row: true };
  }
  private forOf(x: ts.ForOfStatement): string {
    if (!ts.isVariableDeclarationList(x.initializer)) return `${this.g.err(x, 'for of into a variable').c};\n`;
    const d = x.initializer.declarations[0];
    const it = this.inPlace(x.expression, d.name) ?? this.iter(x.expression);
    const v = this.g.tmp('i');
    return this.loop(x, (b) => {
      let head = '', pat = v;
      if (it.row) (d.name as ts.ArrayBindingPattern).elements.forEach((el, i) => { if (ts.isBindingElement(el)) head += this.bind(el, { c: `${v}.${i}`, t: NUM }); });
      else if (it.pair) {
        if (ts.isArrayBindingPattern(d.name)) {
          const [a, c] = [this.g.tmp('k'), this.g.tmp('v')];
          pat = `(${a}, ${c})`;
          d.name.elements.forEach((el, i) => { if (ts.isBindingElement(el)) head += this.bind(el, { c: i ? c : a, t: it.pair![i] }); });
        } else {
          const t = this.ty.same(it.pair[0], it.pair[1]) ? arr(it.pair[0]) : this.ty.tuple(it.pair);
          head = this.unpack(d.name, { c: t.k === 'arr' ? `Arr::of(vec![${v}.0, ${v}.1])` : `gc::new(${this.ty.root((t as { s: Shape }).s).name} { _0: ${v}.0, _1: ${v}.1 })`, t });
        }
      } else if (ts.isIdentifier(d.name)) head = this.decl(d.name, { c: v, t: it.t });
      else head = this.unpack(d.name, { c: v, t: it.t });
      return `for ${pat} in ${it.c} {\n${head}${b()}}\n`;
    }, x.statement, false);
  }
  private switchStmt(x: ts.SwitchStatement): string {
    const v = this.g.tmp('sw'), n = ++this.g.n;
    const e = this.exRaw(x.expression);
    const t = e.t;
    let s = `let ${v} = ${e.c};\n's${n}: {\n`;
    this.loops.push({ label: undefined, brk: `s${n}`, cont: null, sw: true });
    let tests: string[] = [], other = '';
    x.caseBlock.clauses.forEach((c, i) => {
      if (ts.isCaseClause(c)) tests.push(this.eq({ c: v, t }, this.exRaw(c.expression)));
      if (!c.statements.length && i < x.caseBlock.clauses.length - 1) { if (ts.isDefaultClause(c)) this.g.err(c, 'default above a case'); return; }
      const st = c.statements.length === 1 && ts.isBlock(c.statements[0]) ? c.statements[0].statements : c.statements;
      const b = this.stmts(st);
      if (ts.isDefaultClause(c)) other = `{\n${b}}\n`;
      else { s += `if ${tests.join(' || ')} {\n${b}break 's${n};\n}\n`; tests = []; }
    });
    this.loops.pop();
    return `${s}${other}}\n`;
  }

  // ---- variables ----

  private varDecl(d: ts.VariableDeclaration): string {
    if (!ts.isIdentifier(d.name)) return this.unpack(d.name, this.ex(d.initializer!, d.type ? this.ty.conv(this.c.getTypeAtLocation(d), 'let') : this.litWant(d)));
    const s = this.sym(d.name)!;
    const isConst = !!(d.parent.flags & ts.NodeFlags.Const);
    if (isConst && d.initializer) {
      const f = strip(d.initializer);
      if (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) return this.lift(s, f);
    }
    if (!d.initializer) {
      const dt = this.c.getTypeAtLocation(d.name);
      const t = this.ty.conv(dt, d.name.text);
      return this.decl(d.name, { c: t.k === 'opt' ? 'None' : `unset::<${this.ty.rust(t)}>()`, t }, null);
    }
    if (d.type) { const t = this.ty.conv(this.c.getTypeAtLocation(d.name), d.name.text); return this.decl(d.name, { c: this.exAs(d.initializer, t), t }, d.initializer); }
    let r = this.mayMiss(d.initializer) && (!(this.c.getTypeAtLocation(d.name).flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike)) || this.tested(s, d) || this.inTable(d.initializer)) ? this.exRaw(d.initializer, true) : this.ex(d.initializer, this.litWant(d));
    if (!isConst) {
      const t = this.ty.conv(this.c.getTypeAtLocation(d.name), d.name.text);
      if (r.t.k === 'nul' || r.t.k === 'never' || (t.k === 'opt' && r.t.k !== 'opt') || t.k === 'any') r = { c: this.fit(r, t), t };
    }
    if (r.t.k === 'nul') { const t = this.ty.conv(this.c.getTypeAtLocation(d.name), d.name.text); r = { c: 'None', t }; }
    return this.decl(d.name, r, d.initializer);
  }
  /** The checker's type for a literal that has no annotation. */
  private litWant(d: ts.VariableDeclaration): T | undefined {
    const e = strip(d.initializer!);
    if (ts.isArrayLiteralExpression(e) || ts.isObjectLiteralExpression(e) || ts.isNewExpression(e)) { const t = this.ty.conv(this.c.getTypeAtLocation(d.name), d.name.getText()); if (this.ty.key(t).includes('any')) return undefined; return t; }
    return undefined;
  }
  /** An element that may be past the end though its type does not say so. */
  mayMiss(e: ts.Expression): boolean { const x = strip(e); return ts.isElementAccessExpression(x) || (ts.isBinaryExpression(x) && x.operatorToken.kind === K.QuestionQuestionToken && this.mayMiss(x.right)) || (ts.isConditionalExpression(x) && (this.mayMiss(x.whenTrue) || this.mayMiss(x.whenFalse))); }
  /** An element of a plain object used as a table. */
  private inTable(e: ts.Expression): boolean { const x = strip(e); return ts.isElementAccessExpression(x) && bare(this.ty.conv(this.c.getTypeAtLocation(x.expression), 'table')).k === 'dict'; }
  private tested(s: ts.Symbol, d: ts.VariableDeclaration): boolean {
    let hit = false;
    let owner: ts.Node = d;
    while (!ts.isBlock(owner) && !ts.isSourceFile(owner) && !ts.isForStatement(owner) && !ts.isForOfStatement(owner)) owner = owner.parent;
    const prim = !!(this.c.getTypeAtLocation(d.name).flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike | ts.TypeFlags.BooleanLike));
    const walk = (n: ts.Node): void => {
      if (hit || ts.isTypeNode(n)) return;
      if (ts.isIdentifier(n) && n.text === s.name && this.sym(n) === s) {
        const p = n.parent;
        if (ts.isBinaryExpression(p) && (p.operatorToken.kind === K.QuestionQuestionToken && p.left === n || [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken, K.ExclamationEqualsToken].includes(p.operatorToken.kind) && (isNul(p.left) || isNul(p.right) || !(this.c.getTypeAtLocation(d.name).flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike))))) hit = true;
        if (ts.isPropertyAccessExpression(p) && p.questionDotToken || ts.isElementAccessExpression(p) && p.questionDotToken && p.expression === n) hit = true;
        if (!prim && (ts.isPrefixUnaryExpression(p) && p.operator === K.ExclamationToken || ts.isIfStatement(p) || ts.isConditionalExpression(p) && p.condition === n || ts.isBinaryExpression(p) && [K.AmpersandAmpersandToken, K.BarBarToken].includes(p.operatorToken.kind))) hit = true;
      }
      ts.forEachChild(n, walk);
    };
    walk(owner);
    return hit;
  }
  private bindName(n: ts.Identifier, t: T): string { const s = this.sym(n)!; const name = id(n.text); if (this.shared(s, n)) this.g.err(n, 'held'); this.locals.set(s, { name, t, cell: false }); return name; }
  private localT(v: Local): string { return v.cell ? `P<Var<${this.ty.rust(v.t)}>>` : v.int ? 'i64' : this.ty.rust(v.t); }
  /** Whole, and worth to be counted as such. */
  isInt(e: ts.Expression): boolean { return this.g.ints.whole(e); }
  /** The i64 for an expression that `isInt`. */
  int(e: ts.Expression): string {
    const x = strip(e);
    if (ts.isNumericLiteral(x)) return `${Number(x.text.replace(/_/g, ''))}i64`;
    if (ts.isIdentifier(x)) { const l = this.locals.get(this.sym(x)!); if (l?.int) return l.name; }
    if (ts.isConditionalExpression(x)) return `(if ${this.cond(x.condition)} { ${this.int(x.whenTrue)} } else { ${this.int(x.whenFalse)} })`;
    if (ts.isPrefixUnaryExpression(x)) {
      if (x.operator === K.MinusToken) return `(-${this.int(x.operand)})`;
      if (x.operator === K.TildeToken) return `(!${this.int32(x.operand)} as i64)`;
      const l = this.whole(x.operand); if (l) return `{ ${l} ${x.operator === K.PlusPlusToken ? '+' : '-'}= 1; ${l} }`;
    }
    if (ts.isPostfixUnaryExpression(x)) { const l = this.whole(x.operand); if (l) return `{ let i__ = ${l}; ${l} ${x.operator === K.PlusPlusToken ? '+' : '-'}= 1; i__ }`; }
    if (ts.isBinaryExpression(x)) {
      const o = x.operatorToken.kind;
      switch (o) {
        case K.PlusToken: return `(${this.int(x.left)} + ${this.int(x.right)})`;
        case K.MinusToken: return `(${this.int(x.left)} - ${this.int(x.right)})`;
        case K.AsteriskToken: return `(${this.int(x.left)} * ${this.int(x.right)})`;
        case K.PercentToken: return ts.isNumericLiteral(strip(x.right)) ? `(${this.int(x.left)} % ${this.int(x.right)})` : `num::rem(${this.int(x.left)}, ${this.int(x.right)})`;
        case K.AmpersandToken: return `((${this.int32(x.left)} & ${this.int32(x.right)}) as i64)`;
        case K.BarToken: return ts.isNumericLiteral(x.right) && x.right.text === '0' ? `(${this.int32(x.left)} as i64)` : `((${this.int32(x.left)} | ${this.int32(x.right)}) as i64)`;
        case K.CaretToken: return `((${this.int32(x.left)} ^ ${this.int32(x.right)}) as i64)`;
        case K.LessThanLessThanToken: return `(${this.int32(x.left)}.wrapping_shl(${this.int32(x.right)} as u32) as i64)`;
        case K.GreaterThanGreaterThanToken: return `(${this.int32(x.left)}.wrapping_shr(${this.int32(x.right)} as u32) as i64)`;
        case K.GreaterThanGreaterThanGreaterThanToken: return `((${this.int32(x.left)} as u32).wrapping_shr(${this.int32(x.right)} as u32) as i64)`;
      }
    }
    if (ts.isElementAccessExpression(x)) { const o = this.ex(x.expression); if (o.t.k === 'tarr') return `${o.c}.whole_at(${this.at_(x.argumentExpression)})`; }
    if (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && x.expression.expression.getText() === 'Math') {
      const n = x.expression.name.text, a = x.arguments;
      if (n === 'min' || n === 'max') return a.map((q) => this.int(q)).reduce((p, q) => `${p}.${n}(${q})`);
      if (n === 'abs') return `${this.int(a[0])}.abs()`;
      if ((n === 'floor' || n === 'ceil' || n === 'round' || n === 'trunc') && this.isInt(a[0])) return this.int(a[0]);
    }
    const c = this.fit(this.ex(x), NUM);
    const n = /^(.*)\.(len|size)\(\)$/s.exec(c);
    const w = /^\((\w+) as f64\)$/.exec(c);
    return w ? w[1] : n ? `${n[1]}.count()` : `num::whole(${c})`;
  }
  /** The variable, if it is kept as i64. */
  private whole(e: ts.Expression): string | null { const x = strip(e); const l = ts.isIdentifier(x) ? this.locals.get(this.sym(x)!) : undefined; return l?.int ? l.name : null; }
  private int32(e: ts.Expression): string { return this.isInt(e) ? `(${this.int(e)} as i32)` : `num::i(${this.num(e)})`; }
  /** An index: i64 where it is whole. */
  at_(e: ts.Expression): string { return this.isInt(e) ? this.int(e) : this.num(e); }
  decl(n: ts.Identifier, r: R, from?: ts.Expression | null): string {
    const s = this.sym(n)!;
    const name = id(n.text);
    const cell = this.shared(s, n);
    // (`from`: what it starts with; null: with nothing)
    if (from !== undefined && !cell && r.t.k === 'num' && this.g.ints.kept(s)) { const i = from ? this.int(from) : '0'; this.locals.set(s, { name, t: NUM, cell, int: true }); return `let mut ${name}: i64 = ${i};\n`; }
    this.locals.set(s, { name, t: r.t, cell });
    return cell ? `let ${name} = gc::new(Var::<${this.ty.rust(r.t)}> { val: ${r.c} });\n` : `let mut ${name}: ${this.ty.rust(r.t)} = ${r.c};\n`;
  }
  private bind(el: ts.BindingElement, r: R): string {
    if (el.initializer) { const v = this.g.tmp('d'); const t = bare(r.t); const s = `let ${v} = match ${this.fit(r, opt(t))} { Some(x) => x, None => ${this.exAs(el.initializer, t)} };\n`; r = { c: v, t }; return s + (ts.isIdentifier(el.name) ? this.decl(el.name, r) : this.unpack(el.name, r)); }
    return ts.isIdentifier(el.name) ? this.decl(el.name, r) : this.unpack(el.name, r);
  }
  unpack(p: ts.BindingName, r: R): string {
    if (ts.isIdentifier(p)) return this.decl(p, r);
    const v = this.g.tmp('u');
    let s = `let ${v} = ${r.c};\n`;
    if (r.t.k === 'opt') r = { c: `${v}.v()`, t: r.t.t }; else r = { c: v, t: r.t };
    if (ts.isArrayBindingPattern(p)) {
      p.elements.forEach((el, i) => {
        if (!ts.isBindingElement(el)) return;
        if (el.dotDotDotToken) { s += this.unpack(el.name, { c: `${r.c}.slice(${i}.0, None)`, t: r.t }); return; }
        const x: R = r.t.k === 'arr' && this.solid(bare(r.t.t)) ? { c: `${r.c}.get(${i}.0)${flat(r.t.t)}`, t: opt(r.t.t) } : r.t.k === 'arr' ? { c: el.initializer ? `${r.c}.get(${i}.0)${flat(r.t.t)}` : `${r.c}.at(${i}.0)`, t: el.initializer ? opt(r.t.t) : r.t.t } : r.t.k === 'tarr' ? { c: `${r.c}.at(${i}.0)`, t: NUM } : this.field(r, `_${i}`, p);
        s += this.bind(el, x);
      });
    } else {
      for (const el of p.elements) {
        if (el.dotDotDotToken) {
          const t = this.ty.conv(this.c.getTypeAtLocation(el.name), 'rest') as T & { k: 'obj' };
          if (t.k !== 'obj' || r.t.k !== 'obj') { s += `${this.g.err(el, 'the rest of a table').c};\n`; continue; }
          const from = r;
          const gone = new Set(p.elements.filter((q) => q !== el).map((q) => ((q.propertyName ?? q.name) as ts.Identifier).text));
          s += this.unpack(el.name, { c: `gc::new(${this.ty.root(t.s).name} { ${[...this.ty.props(t.s)].map(([n, ft]) => `${id(n)}: ${gone.has(n) || !this.ty.props((from.t as { s: Shape }).s).has(n) ? (ft.k === 'opt' ? 'None' : 'unset()') : this.fit(this.field(from, n, el), ft)}`).join(', ')} })`, t });
          continue;
        }
        if (el.propertyName && !ts.isIdentifier(el.propertyName) && !ts.isStringLiteral(el.propertyName)) { s += `${this.g.err(el, 'a computed name').c};\n`; continue; }
        s += this.bind(el, this.prop(r, ((el.propertyName ?? el.name) as ts.Identifier).text, el));
      }
    }
    return s;
  }

  // ---- expressions ----

  /** The expression with nothing done to its null. `maybe`: a missing element is None. */
  exRaw(e: ts.Expression, maybe = false, want?: T): R {
    if (ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression(e)) return this.exRaw(e.expression, maybe, want);
    if (ts.isAsExpression(e)) {
      const r = this.exRaw(e.expression, maybe, want);
      if (r.t.k === 'any' || r.t.k === 'never') { const t = this.ty.conv(this.c.getTypeAtLocation(e), 'as'); if (t.k === 'num' || t.k === 'str' || t.k === 'bool') return { c: this.fit(r, t), t }; }
      return r;
    }
    if (e.flags & ts.NodeFlags.OptionalChain && !ts.isNonNullExpression(e)) return this.chain(e as ts.CallExpression, (r) => r);
    if (ts.isIdentifier(e)) return this.ident(e, want);
    if (ts.isPropertyAccessExpression(e)) return this.access(e, want);
    if (ts.isElementAccessExpression(e)) return this.index(this.ex(e.expression), e, maybe);
    if (maybe && ts.isConditionalExpression(e)) { const a = this.exRaw(e.whenTrue, true), b = this.exRaw(e.whenFalse, true); const t = opt(this.ty.join(bare(a.t), bare(b.t), 'cond')); return { c: `(if ${this.cond(e.condition)} { ${this.fit(a, t)} } else { ${this.fit(b, t)} })`, t }; }
    if (ts.isCallExpression(e)) return this.call(e, want);
    if (maybe && ts.isBinaryExpression(e) && e.operatorToken.kind === K.QuestionQuestionToken) return this.binary(e, want, true);
    return this.ex(e, want);
  }

  exAs(e: ts.Expression, t: T): string {
    if (t.k === 'opt' && this.mayMiss(e)) return this.fit(this.exRaw(e, true, t), t);
    if (t.k === 'opt') { const x = strip(e); if (ts.isIdentifier(x) || ts.isPropertyAccessExpression(x) || ts.isCallExpression(x)) return this.fit(this.exRaw(e, false, t), t); }
    return this.fit(this.ex(e, t), t);
  }

  /** The value of an expression; where the checker knows that it is not null, it is taken out of its Option. */
  ex(e: ts.Expression, want?: T): R {
    if (ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression(e)) return this.ex(e.expression, want);
    if (ts.isAsExpression(e)) {
      const r = this.ex(e.expression, want);
      if (r.t.k === 'any' || r.t.k === 'never') return this.exRaw(e, false, want);
      if (r.t.k === 'opt' && !this.nullable(e)) return { c: `${r.c}.v()`, t: r.t.t };
      return r;
    }
    if (ts.isNonNullExpression(e)) {
      if (e.flags & ts.NodeFlags.OptionalChain) { const r = this.exRaw(e.expression); return r; }
      const r = this.exRaw(e.expression, false, want);
      return r.t.k === 'opt' ? { c: `${r.c}.v()`, t: r.t.t } : r;
    }
    if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isCallExpression(e)) {
      const r = this.exRaw(e, false, want);
      return this.narrow(e, r);
    }
    if (ts.isNumericLiteral(e)) return { c: flt(Number(e.text.replace(/_/g, ''))), t: NUM };
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return { c: this.g.lit(e.text), t: STR };
    if (ts.isRegularExpressionLiteral(e)) return { c: this.g.lit(e.text), t: { k: 're' } };
    switch (e.kind) {
      case K.TrueKeyword: return { c: 'true', t: BOOL };
      case K.FalseKeyword: return { c: 'false', t: BOOL };
      case K.NullKeyword: return { c: 'None', t: NUL };
      case K.ThisKeyword: return { c: this.thisC, t: this.thisT ?? NEVER };
    }
    if (ts.isTemplateExpression(e)) return this.text([e.head.text, ...e.templateSpans.flatMap((s) => [s.expression, s.literal.text])]);
    if (ts.isPrefixUnaryExpression(e)) {
      switch (e.operator) {
        case K.ExclamationToken: return { c: this.cond(e), t: BOOL };
        case K.MinusToken: { const v = this.g.fold(e); return v !== null && ts.isNumericLiteral(e.operand) ? { c: flt(v), t: NUM } : { c: `(-${this.num(e.operand)})`, t: NUM }; }
        case K.PlusToken: { const r = this.ex(e.operand); return { c: r.t.k === 'str' ? `num::parse(&${r.c}.0.s)` : this.fit(r, NUM), t: NUM }; }
        case K.TildeToken: return { c: `(!num::i(${this.num(e.operand)}) as f64)`, t: NUM };
        default: return this.bump(e.operand, e.operator === K.PlusPlusToken ? '+' : '-', false);
      }
    }
    if (ts.isPostfixUnaryExpression(e)) return this.bump(e.operand, e.operator === K.PlusPlusToken ? '+' : '-', true);
    if (ts.isBinaryExpression(e)) return this.binary(e, want);
    if (ts.isConditionalExpression(e)) {
      const c = this.cond(e.condition);
      // (`c ? { a } : {}`: the checker's type for both says that `a` may be missing)
      if (!want && [e.whenTrue, e.whenFalse].some((q) => ts.isObjectLiteralExpression(strip(q)))) { const t = this.ty.conv(this.c.getTypeAtLocation(e), this.at(e)); if (!this.ty.key(t).includes('any')) want = t; }
      if (want && want.k !== 'any' && want.k !== 'fn') return { c: `(if ${c} { ${this.exAs(e.whenTrue, want)} } else { ${this.exAs(e.whenFalse, want)} })`, t: want };
      const a = this.ex(e.whenTrue, want), b = this.ex(e.whenFalse, want);
      const t = this.ty.join(a.t, b.t, `${this.at(e)} ? :`);
      return { c: `(if ${c} { ${this.fit(a, t)} } else { ${this.fit(b, t)} })`, t };
    }
    if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return this.value(e, want);
    if (ts.isObjectLiteralExpression(e)) return this.object(e, want);
    if (ts.isArrayLiteralExpression(e)) return this.array(e, want);
    if (ts.isNewExpression(e)) return this.make(e, want);
    if (ts.isTypeOfExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'performance') return { c: this.g.lit('object'), t: STR };
    if (ts.isTypeOfExpression(e)) { const r = this.exRaw(e.expression); if (r.t.k === 'opt') return { c: `(match ${r.c} { Some(x) => ${bare(r.t).k === 'any' || bare(r.t).k === 'mix' ? 'x.kind()' : this.g.lit(({ num: 'number', str: 'string', bool: 'boolean', fn: 'function' } as Record<string, string>)[bare(r.t).k] ?? 'object')}, None => ${this.g.lit('undefined')} })`, t: STR }; return r.t.k === 'any' || r.t.k === 'mix' ? { c: `${r.c}.kind()`, t: STR } : { c: this.g.lit(r.t.k === 'num' ? 'number' : r.t.k === 'str' ? 'string' : r.t.k === 'bool' ? 'boolean' : r.t.k === 'fn' ? 'function' : 'object'), t: STR }; }
    if (ts.isDeleteExpression(e)) return { c: `{ ${this.stmtEx(e)} true }`, t: BOOL };
    if (ts.isVoidExpression(e)) return { c: `{ ${this.stmtEx(e.expression)} None }`, t: NUL };
    return this.g.err(e, K[e.kind]);
  }
  at(e: ts.Node): string { const sf = e.getSourceFile(); return `${short(sf.fileName)}:${sf.getLineAndCharacterOfPosition(e.getStart()).line + 1}`; }
  /** `table[k]?.x`: null when the element is missing, though the checker takes every element to be there. */
  private loose(e: ts.Expression): boolean {
    let x = strip(e);
    if (!(x.flags & ts.NodeFlags.OptionalChain)) return false;
    for (;;) {
      if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) || ts.isCallExpression(x)) { if (x.questionDotToken && this.mayMiss(x.expression)) return true; x = strip(x.expression); } else if (ts.isNonNullExpression(x)) return false; else return false;
    }
  }
  nullable(e: ts.Expression): boolean {
    if (this.loose(e)) return true;
    const t = this.c.getTypeAtLocation(e);
    const f = (x: ts.Type): boolean => !!(x.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void | ts.TypeFlags.Any | ts.TypeFlags.Unknown)) || x.isUnion() && x.types.some(f) || !!(x.flags & ts.TypeFlags.TypeParameter) && f(this.c.getBaseConstraintOfType(x) ?? x);
    return f(t);
  }
  narrow(e: ts.Expression, r: R): R {
    if (r.t.k === 'opt' && !this.nullable(e)) r = { c: `${r.c}.v()`, t: r.t.t };
    if (r.t.k === 'mix') {
      const t = this.ty.conv(this.c.getTypeAtLocation(e), 'narrow');
      if (t.k !== 'mix' && t.k !== 'any') return { c: this.fit(r, t.k === 'obj' ? r.t.t : t), t: t.k === 'obj' ? r.t.t : t };
    }
    if (r.t.k === 'any') {
      const t = this.ty.conv(this.c.getTypeAtLocation(e), 'narrow');
      if (t.k === 'num' || t.k === 'str' || t.k === 'bool') return { c: this.fit(r, t), t };
    }
    return r;
  }

  num(e: ts.Expression): string { return this.fit(this.ex(e, NUM), NUM); }

  /** Is `from` another layout than `to`, beyond an Option to add? */
  needs(from: T, to: T): boolean {
    const a = bare(from), b = bare(to);
    if (a.k === 'never' || a.k === 'nul' || b.k === 'never') return false;
    if (this.ty.key(from).includes('never')) return false;
    if (a.k === 'tarr' && b.k === 'arr') return true;
    return !this.ty.same(a, b) && a.k === b.k && a.k !== 'fn';
  }

  /** A value of one type where another is asked for. */
  fit(r: R, to: T): string {
    const { ty } = this;
    if (ty.same(r.t, to) || to.k === 'never') return r.c;
    if (r.t.k === 'never') return r.c;
    if (to.k === 'opt') {
      if (r.t.k === 'nul') return r.c === 'None' ? 'None' : `{ let _ = ${r.c}; None }`;
      if (r.t.k === 'void') return `{ ${r.c}; None }`;
      if (r.t.k === 'opt') {
        if (this.needs(r.t, to) && !ty.view(r.t.t, to.t)) { ty.meet(r.t.t, to.t, this.where()); return r.c; }
        return `${r.c}.map(|x_| ${this.fit({ c: 'x_', t: r.t.t }, to.t)})`;
      }
      return `Some(${this.fit(r, to.t)})`;
    }
    if (to.k === 'void') return `{ ${r.c}; }`;
    if (r.t.k === 'opt') return this.fit({ c: `${r.c}.v()`, t: r.t.t }, to);
    if (r.t.k === 'nul' && to.k !== 'any') return `{ let _: Option<()> = ${r.c}; panic!("null") }`;
    if (to.k === 'mix') return r.t.k === 'num' ? `Mix::N(${r.c})` : r.t.k === 'str' ? `Mix::S(${r.c})` : r.t.k === 'bool' ? `Mix::B(${r.c})` : r.t.k === 'mix' ? (ty.join(r.t, to, this.where()), r.c) : `Mix::O(${this.fit(r, to.t)})`;
    if (r.t.k === 'mix') return to.k === 'num' ? `${r.c}.n()` : to.k === 'str' ? `${r.c}.s()` : to.k === 'bool' ? `${r.c}.b()` : this.fit({ c: `${r.c}.o()`, t: r.t.t }, to);
    if (to.k === 'any' && r.t.k === 'nul') return `{ let _ = ${r.c}; Any::B(false) }`;
    if (to.k === 'any') { if (r.t.k === 'num') return `Any::N(${r.c})`; if (r.t.k === 'str') return `Any::S(${r.c})`; if (r.t.k === 'bool') return `Any::B(${r.c})`; }
    if (r.t.k === 'any') { if (to.k === 'num') return `${r.c}.n()`; if (to.k === 'str') return `${r.c}.s()`; if (to.k === 'bool') return `${r.c}.b()`; }
    if (r.t.k === 'obj' && to.k === 'dict') return this.asTable(r, to.t);
    if (to.k === 'ref') return `Ref::of(${r.c})`;
    if (r.t.k === 'arr' && to.k === 'arr' && r.t.t.k === 'never') return r.c === 'Arr::of(Vec::new())' ? r.c : `Arr::<${ty.rust(to.t)}>::of(Vec::new())`;
    if (r.t.k === 'arr' && to.k === 'arr' && ty.view(r.t.t, to.t)) return `${r.c}.map(|x_, _| ${this.fit({ c: 'x_', t: r.t.t }, to.t)})`;
    if (r.t.k === 'obj' && to.k === 'obj' && ty.view(r.t, to)) {
      const v = this.g.tmp('w');
      return `{ let ${v} = ${r.c}; gc::new(${ty.root(to.s).name} { ${[...ty.props(to.s)].map(([n]) => `${id(n)}: ${ty.props((r.t as { s: Shape }).s).has(n) ? `${v}.${id(n)}` : 'None'}`).join(', ')} }) }`;
    }
    if (r.t.k === 'fn' && to.k === 'fn') {
      const v = this.g.tmp('f');
      const a = to.a.map((x, i) => `a${i}: ${ty.rust(x)}`);
      const args = r.t.a.map((x, i) => (i < to.a.length ? this.fit({ c: `a${i}`, t: to.a[i] }, x) : 'None'));
      return `{ let ${v} = ${r.c}; F${to.a.length}::new((${v},), |e_: P<(${ty.rust(r.t)},)>${a.map((x) => `, ${x}`).join('')}| -> ${ty.rust(to.r)} { let (f_,) = *e_; ${this.fit({ c: `f_.call(${args.join(', ')})`, t: r.t.r }, to.r)} }) }`;
    }
    if (r.t.k === to.k) { ty.meet(r.t, to, this.where()); return r.c; }
    ty.errors.push(`${this.where()}: ${ty.key(r.t).slice(0, 90)} into ${ty.key(to)}: ${r.c.slice(0, 90)}`);
    return `todo!("fit")`;
  }

  /** The fields of an object as a table. */
  asTable(r: R, v: T): string {
    if (r.t.k !== 'obj') return r.c;
    const o = this.g.tmp('o'), d = this.g.tmp('d');
    const rows = [...this.ty.props(r.t.s)].map(([n, t]) => (t.k === 'opt' ? `if let Some(x) = ${o}.${id(n)} { ${d}.set(${this.g.lit(n)}, ${this.fit({ c: 'x', t: t.t }, v)}); }` : `${d}.set(${this.g.lit(n)}, ${this.fit({ c: `${o}.${id(n)}`, t }, v)});`));
    return `{ let ${o} = ${r.c}; let ${d}: Dict<${this.ty.rust(v)}> = Dict::empty(); ${rows.join(' ')} ${d} }`;
  }

  // -- truth --

  truth(r: R): string {
    switch (r.t.k) {
      case 'bool': return r.c;
      case 'num': return `num::truthy(${r.c})`;
      case 'str': case 'any': case 'mix': return `${r.c}.truthy()`;
      case 'opt': { const i = r.t.t; return i.k === 'bool' ? `(${r.c} == Some(true))` : i.k === 'num' || i.k === 'str' || i.k === 'any' || i.k === 'mix' ? `${r.c}.is_some_and(|x| ${this.truth({ c: 'x', t: i })})` : `${r.c}.is_some()`; }
      case 'nul': case 'void': return r.c === 'None' ? 'false' : `{ let _ = ${r.c}; false }`;
      case 'never': return r.c;
      default: return `{ let _ = ${r.c}; true }`;
    }
  }
  cond(e: ts.Expression): string {
    const x = strip(e);
    if (ts.isPrefixUnaryExpression(x) && x.operator === K.ExclamationToken) return `!(${this.cond(x.operand)})`;
    if (ts.isBinaryExpression(x)) {
      const o = x.operatorToken.kind;
      if (o === K.AmpersandAmpersandToken) return `(${this.cond(x.left)} && ${this.cond(x.right)})`;
      if (o === K.BarBarToken) return `(${this.cond(x.left)} || ${this.cond(x.right)})`;
    }
    return this.truth(this.exRaw(x, true));
  }

  eq(a: R, b: R): string {
    const none = (r: R): string => (r.t.k === 'opt' ? `${r.c}.is_none()` : r.t.k === 'nul' ? 'true' : `{ let _ = ${r.c}; false }`);
    if (b.t.k === 'nul') return none(a);
    if (a.t.k === 'nul') return none(b);
    if (this.ty.same(a.t, b.t)) return `(${a.c} == ${b.c})`;
    if (a.t.k === 'never' || b.t.k === 'never') return `(${a.c} == ${b.c})`;
    const x = bare(a.t), y = bare(b.t);
    if (x.k === 'mix' || y.k === 'mix') { const m = x.k === 'mix' ? x : y; const t = a.t.k === 'opt' || b.t.k === 'opt' ? opt(m) : m; return `(${this.fit(a, t)} == ${this.fit(b, t)})`; }
    if (x.k === 'any' || y.k === 'any') { const t = a.t.k === 'opt' || b.t.k === 'opt' ? opt(ANY) : ANY; return `(${this.fit(a, t)} == ${this.fit(b, t)})`; }
    if (x.k === 'obj' && y.k === 'obj' && !this.ty.same(x, y)) return `(${addr(a)} == ${addr(b)})`;
    if (x.k !== y.k) { this.ty.errors.push(`== between ${this.ty.key(a.t)} and ${this.ty.key(b.t)}: ${a.c.slice(0, 60)}`); return 'false'; }
    if (!this.ty.same(x, y)) this.ty.join(x, y, '==');
    if (a.t.k === 'opt' && b.t.k !== 'opt') return `(${a.c} == Some(${b.c}))`;
    if (b.t.k === 'opt' && a.t.k !== 'opt') return `(Some(${a.c}) == ${b.c})`;
    return `(${a.c} == ${b.c})`;
  }

  // -- operators --

  /** Pieces of a text. */
  text(parts: (string | ts.Expression)[]): R {
    let f = '';
    const args: string[] = [];
    for (const p of parts) {
      if (typeof p === 'string') { f += p.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[{}]/g, '$&$&').replace(/\n/g, '\\n'); continue; }
      f += '{}';
      args.push(this.shown(this.ex(p)));
    }
    return { c: `s(&format!("${f}"${args.map((a) => `, ${a}`).join('')}))`, t: STR };
  }
  shown(r: R): string {
    switch (r.t.k) {
      case 'num': return `num::to_text(${r.c})`;
      case 'opt': return `(match ${r.c} { Some(x) => ${this.shown({ c: 'x', t: r.t.t })}.to_string(), None => "undefined".to_string() })`;
      case 'str': case 'any': case 'bool': case 'never': return r.c;
      case 'arr': if (r.t.t.k === 'num' || r.t.t.k === 'str') return `${r.c}.map(|x, _| s(&${this.shown({ c: 'x', t: r.t.t })}.to_string())).join(s(","))`;
    }
    this.ty.errors.push(`text of ${this.ty.key(r.t)}: ${r.c.slice(0, 60)}`);
    return '"?"';
  }
  private isStr(e: ts.Expression): boolean { const t = this.c.getTypeAtLocation(e); const f = (x: ts.Type): boolean => !!(x.flags & ts.TypeFlags.StringLike) || x.isUnion() && x.types.some(f); return f(t); }

  private arith(op: ts.SyntaxKind, a: string, b: string): string | null {
    switch (op) {
      case K.PlusToken: case K.PlusEqualsToken: return `(${a} + ${b})`;
      case K.MinusToken: case K.MinusEqualsToken: return `(${a} - ${b})`;
      case K.AsteriskToken: case K.AsteriskEqualsToken: return `(${a} * ${b})`;
      case K.SlashToken: case K.SlashEqualsToken: return `(${a} / ${b})`;
      case K.PercentToken: case K.PercentEqualsToken: return `num::modulo(${a}, ${b})`;
      case K.AsteriskAsteriskToken: return `num::pow(${a}, ${b})`;
      case K.AmpersandToken: case K.AmpersandEqualsToken: return `((num::i(${a}) & num::i(${b})) as f64)`;
      case K.BarToken: case K.BarEqualsToken: return `((num::i(${a}) | num::i(${b})) as f64)`;
      case K.CaretToken: case K.CaretEqualsToken: return `((num::i(${a}) ^ num::i(${b})) as f64)`;
      case K.LessThanLessThanToken: case K.LessThanLessThanEqualsToken: return `(num::i(${a}).wrapping_shl(num::i(${b}) as u32) as f64)`;
      case K.GreaterThanGreaterThanToken: case K.GreaterThanGreaterThanEqualsToken: return `(num::i(${a}).wrapping_shr(num::i(${b}) as u32) as f64)`;
      case K.GreaterThanGreaterThanGreaterThanToken: return `((num::i(${a}) as u32).wrapping_shr(num::i(${b}) as u32) as f64)`;
    }
    return null;
  }

  /** `a ?? list[k] ?? b`: the middle one may be missing. */
  private leads(e: ts.Expression): boolean {
    let n: ts.Node = e;
    while (ts.isParenthesizedExpression(n.parent)) n = n.parent;
    const p = n.parent;
    return ts.isBinaryExpression(p) && p.left === n && p.operatorToken.kind === K.QuestionQuestionToken;
  }
  /** The right side of `&&` and `||`, which may be an element that is not there. */
  private arm(e: ts.Expression, want?: T): R {
    if (!this.mayMiss(e)) return this.ex(e, want);
    const r = this.exRaw(e, true, want);
    return r.t.k === 'opt' && r.t.t.k === 'bool' ? { c: this.truth(r), t: BOOL } : r;
  }
  private binary(e: ts.BinaryExpression, want?: T, maybe = false): R {
    const o = e.operatorToken.kind;
    switch (o) {
      case K.EqualsToken: return this.assign(e, true);
      case K.QuestionQuestionEqualsToken: case K.BarBarEqualsToken: case K.AmpersandAmpersandEqualsToken: return this.assignIf(e, true);
      case K.CommaToken: { const a = this.stmtEx(e.left); const b = this.ex(e.right, want); return { c: `{ ${a} ${b.c} }`, t: b.t }; }
      case K.AmpersandAmpersandToken: {
        const lt = this.exRaw(e.left, true);
        if (lt.t.k !== 'opt' && this.solid(lt.t) && lt.t.k !== 'nul' && lt.t.k !== 'never' && lt.t.k !== 'void') { const b = this.exRaw(e.right, true, want); return { c: `{ let _ = ${lt.c}; ${b.c} }`, t: b.t }; }
        if (lt.t.k === 'bool' && (!want || want.k === 'bool')) {
          const b = this.exRaw(e.right, true);
          if (b.t.k === 'bool' || want?.k === 'bool') return { c: `(${lt.c} && ${this.truth(b)})`, t: BOOL };
        }
        if (want?.k === 'bool') return { c: this.cond(e), t: BOOL };
        const w = want && want.k !== 'any' ? want : undefined;
        const b = this.arm(e.right, w);
        const v = this.g.tmp();
        // `x && y`: x where it does not hold: null for an object, false, 0 or '' for the others
        if (lt.t.k === 'bool') { const t = this.solid(bare(b.t)) ? opt(bare(b.t)) : this.ty.join(BOOL, b.t, this.at(e)); if (t.k === 'any' || t.k === 'opt') { if (w && w.k === 'opt') return { c: `(if ${lt.c} { ${this.fit(b, w)} } else { None })`, t: w }; const ot = opt(bare(b.t)); return { c: `(if ${lt.c} { ${this.fit(b, ot)} } else { None })`, t: ot }; } }
        const t = w ?? this.ty.join(lt.t.k === 'opt' && this.solid(lt.t.t) ? NUL : lt.t, b.t, this.at(e));
        const no = lt.t.k === 'opt' && this.solid(lt.t.t) || lt.t.k === 'nul' ? 'None' : this.fit({ c: v, t: lt.t }, t);
        return { c: `{ let ${v} = ${lt.c}; if ${this.truth({ c: v, t: lt.t })} { ${this.fit(b, t)} } else { ${no} } }`, t };
      }
      case K.BarBarToken: {
        const a = this.exRaw(e.left, true);
        if (a.t.k === 'bool' && (!want || want.k === 'bool')) { const b = this.exRaw(e.right, true); if (b.t.k === 'bool' || want?.k === 'bool') return { c: `(${a.c} || ${this.truth(b)})`, t: BOOL }; }
        if (want?.k === 'bool') return { c: this.cond(e), t: BOOL };
        const b = this.arm(e.right, want ?? bare(a.t));
        const v = this.g.tmp();
        const t = want && want.k !== 'any' ? want : this.ty.join(bare(a.t), b.t, this.at(e));
        return { c: `{ let ${v} = ${a.c}; if ${this.truth({ c: v, t: a.t })} { ${this.fit(a.t.k === 'opt' ? { c: `${v}.v()`, t: a.t.t } : { c: v, t: a.t }, t)} } else { ${this.fit(b, t)} } }`, t };
      }
      case K.QuestionQuestionToken: {
        const a = this.exRaw(e.left, true, want && opt(want));
        if (a.t.k === 'nul') return this.ex(e.right, want);
        if (a.t.k !== 'opt') return a;
        const er = strip(e.right); const b = this.exRaw(e.right, this.mayMiss(e.right), ts.isArrayLiteralExpression(er) && !er.elements.length ? a.t.t : want ?? (this.nullable(er) ? opt(a.t.t) : a.t.t));
        const t = want && want.k !== 'any' ? want : this.ty.join(a.t.t, this.nullable(e.right) || (b.t.k === 'opt' && (maybe || this.leads(e))) ? b.t : bare(b.t), `${this.at(e)} ??`);
        return { c: `(match ${a.c} { Some(x_) => ${this.fit({ c: 'x_', t: a.t.t }, t)}, None => ${this.fit(b, t)} })`, t };
      }
      case K.EqualsEqualsEqualsToken: case K.EqualsEqualsToken: case K.ExclamationEqualsEqualsToken: case K.ExclamationEqualsToken: {
        if (o === K.EqualsEqualsEqualsToken || o === K.ExclamationEqualsEqualsToken) {
          const x = isNul(e.left) ? e.right : isNul(e.right) ? e.left : null;
          const has = (f: ts.TypeFlags): boolean => { const t = this.c.getTypeAtLocation(x!); return !!(t.flags & f) || (t.isUnion() && t.types.some((y) => y.flags & f)); };
          // (both are None here: ask `.has(key)`, or give the two meanings two names)
          if (x && has(ts.TypeFlags.Null) && has(ts.TypeFlags.Undefined)) this.g.err(e, 'null and undefined told apart');
          // (asked for the one that it never is: always the same answer in TypeScript, the other one here)
          else if (x && has((x === e.right ? e.left : e.right).kind === K.NullKeyword ? ts.TypeFlags.Undefined : ts.TypeFlags.Null)) this.g.err(e, 'asked for undefined where it is null, or the other way round');
        }
        if (this.isInt(e.left) && this.isInt(e.right)) return { c: `(${this.int(e.left)} ${o === K.EqualsEqualsEqualsToken || o === K.EqualsEqualsToken ? '==' : '!='} ${this.int(e.right)})`, t: BOOL };
        const a = this.exRaw(e.left, true), b = this.exRaw(e.right, true);
        // (an element that is no element equals nothing: Option against a plain value)
        const q = this.eq(a, b);
        return { c: o === K.EqualsEqualsEqualsToken || o === K.EqualsEqualsToken ? q : `!${q}`, t: BOOL };
      }
      case K.LessThanToken: case K.GreaterThanToken: case K.LessThanEqualsToken: case K.GreaterThanEqualsToken: {
        const op = ts.tokenToString(o)!;
        if (this.isStr(e.left)) return { c: `(${this.exAs(e.left, STR)}.cmp(${this.exAs(e.right, STR)}) ${op.replace(/[<>]/, '')
          ? op : op} std::cmp::Ordering::Equal)`, t: BOOL };
        if (this.isInt(e.left) && this.isInt(e.right)) return { c: `(${this.int(e.left)} ${op} ${this.int(e.right)})`, t: BOOL };
        return { c: `(${this.num(e.left)} ${op} ${this.num(e.right)})`, t: BOOL };
      }
      case K.InKeyword: {
        const b = this.ex(e.right);
        if (b.t.k === 'dict') return { c: `${b.c}.has(${this.ex(e.left).c})`, t: BOOL };
        if (b.t.k === 'obj' && ts.isStringLiteral(e.left)) { const f = this.ty.props(b.t.s).get(e.left.text); if (f?.k === 'opt') return { c: `${b.c}.${id(e.left.text)}.is_some()`, t: BOOL }; if (f && f.k !== 'bool') return { c: `!${b.c}.${id(e.left.text)}.gone(false)`, t: BOOL }; }
        if (b.t.k === 'obj') { const names = [...this.ty.props(b.t.s)].filter(([, t]) => t.k !== 'opt').map(([n]) => this.g.lit(n)); if (names.length === this.ty.props(b.t.s).size) return { c: `{ let _ = ${b.c}; [${names.join(', ')}].contains(&${this.exAs(e.left, STR)}) }`, t: BOOL }; }
        return this.g.err(e, 'in');
      }
      case K.PlusToken: if (this.isStr(e)) { const p: ts.Expression[] = []; const w = (x: ts.Expression): void => { if (ts.isBinaryExpression(x) && x.operatorToken.kind === K.PlusToken && this.isStr(x)) { w(x.left); p.push(x.right); } else p.push(x); }; w(e); return this.text(p); }
    }
    if (o >= K.FirstAssignment && o <= K.LastAssignment) return this.compound(e, true);
    if (o === K.AsteriskAsteriskToken) { const c = this.arith(o, this.num(e.left), this.num(e.right))!; return { c, t: NUM }; }
    if (o !== K.SlashToken && this.isInt(e)) return { c: `(${this.int(e)} as f64)`, t: NUM };
    const c = this.arith(o, this.num(e.left), this.num(e.right));
    return c ? { c, t: NUM } : this.g.err(e, `operator ${K[o]}`);
  }
  /** Never false when it is there. */
  solid(t: T): boolean { return !['num', 'str', 'bool', 'any', 'mix'].includes(t.k); }

  // -- places that are written --

  /** `hold`: what must be worked out once; `get`; `set`. */
  place(e: ts.Expression): { hold: string; get: R; set: (v: string) => string } {
    const x = strip(e);
    if (ts.isIdentifier(x)) {
      const s = this.sym(x)!;
      const l = this.locals.get(s);
      if (l) return l.cell ? { hold: '', get: { c: `${l.name}.val`, t: l.t }, set: (v) => `${l.name}.m().val = ${v};` } : l.int ? { hold: '', get: { c: `(${l.name} as f64)`, t: NUM }, set: (v) => `${l.name} = num::whole(${v});` } : { hold: '', get: { c: l.name, t: l.t }, set: (v) => `${l.name} = ${v};` };
      const d = s.valueDeclaration;
      if (d && ts.isVariableDeclaration(d)) { const g = this.g.global(s, d); return { hold: '', get: g, set: (v) => `set!(${g.c.slice(3, -1)}, ${v});` }; }
    }
    if (ts.isNonNullExpression(x)) return this.place(x.expression);
    if (ts.isPropertyAccessExpression(x)) {
      const cd = ts.isIdentifier(x.expression) ? this.sym(x.expression)?.valueDeclaration : undefined;
      if (cd && ts.isClassDeclaration(cd)) { const g = this.statics(cd, x.name.text, x); return { hold: '', get: g, set: (v) => `set!(${g.c.slice(3, -1)}, ${v});` }; }
      const o = this.ex(x.expression);
      const n = x.name.text;
      const simple = /^[\w.()!:]*$/.test(o.c) && !o.c.includes('call(');
      const v = simple ? o.c : this.g.tmp('o');
      const hold = simple ? '' : `let ${v} = ${o.c}; `;
      if (n === 'length' && o.t.k === 'arr') return { hold, get: { c: `${v}.len()`, t: NUM }, set: (q) => `${v}.set_len(${q});` };
      if (o.t.k === 'dict') { const vt = o.t.t; return { hold, get: { c: `${v}.get(${this.g.lit(n)})${flat(vt)}`, t: opt(vt) }, set: (q) => `${v}.set(${this.g.lit(n)}, ${q});` }; }
      const f = this.field({ c: v, t: o.t }, n, x);
      return { hold, get: f, set: (q) => `${v}.m().${id(n)} = ${q};` };
    }
    if (ts.isElementAccessExpression(x)) {
      const o = this.ex(x.expression);
      const v = this.g.tmp('o'), i = this.g.tmp('i');
      if (o.t.k === 'arr' || o.t.k === 'tarr' || o.t.k === 'dict') {
        const k = o.t.k === 'dict' ? this.dictKey(x.argumentExpression) : this.at_(x.argumentExpression);
        const hold = `let ${v} = ${o.c}; let ${i} = ${k}; `;
        return { hold, get: o.t.k === 'dict' ? { c: `${v}.get(${i})${flat(o.t.t)}`, t: opt(o.t.t) } : { c: `${v}.at(${i})`, t: o.t.k === 'arr' ? o.t.t : NUM }, set: (q) => `${v}.set(${i}, ${q});` };
      }
      if (o.t.k === 'obj' && ts.isNumericLiteral(x.argumentExpression)) { const n = `_${x.argumentExpression.text}`; return { hold: `let ${v} = ${o.c}; `, get: this.field({ c: v, t: o.t }, n, x), set: (q) => `${v}.m().${n} = ${q};` }; }
    }
    if (ts.isElementAccessExpression(x)) {
      const o = this.ex(x.expression);
      if (o.t.k === 'obj') {
        const names = this.fieldNames(x.argumentExpression);
        if (names.length) {
          const v = this.g.tmp('o'), k = this.g.tmp('k');
          const fs = names.map((n) => this.field({ c: v, t: o.t }, n, x));
          return {
            hold: `let ${v} = ${o.c}; let ${k} = ${this.exAs(x.argumentExpression, STR)}; `,
            get: { c: `{ ${names.map((n, i) => `if ${k} == ${this.g.lit(n)} { ${fs[i].c} }`).join(' else ')} else { panic!("no such field") } }`, t: fs[0].t },
            set: (q) => `{ let q = ${q}; ${names.map((n) => `if ${k} == ${this.g.lit(n)} { ${v}.m().${id(n)} = q; }`).join(' else ')} }`,
          };
        }
      }
    }
    const r = this.g.err(e, 'a place that cannot be written');
    return { hold: '', get: r, set: () => `${r.c};` };
  }
  dictKey(e: ts.Expression): string { const r = this.ex(e); if (r.t.k === 'num' || r.t.k === 'str' || r.t.k === 'any' || r.t.k === 'never') return r.c; if (r.t.k === 'opt') return `${r.c}.v()`; return this.g.err(e, `a key of ${this.ty.key(r.t)}`).c; }
  /** The type a place takes (an entry of a table is written as itself). */
  private stored(e: ts.Expression, t: T): T { const x = strip(e); if ((ts.isElementAccessExpression(x) || ts.isPropertyAccessExpression(x)) && !(ts.isIdentifier(x.expression) && (this.sym(x.expression)?.flags ?? 0) & ts.SymbolFlags.Class) && this.ex(x.expression).t.k === 'dict') return bare(t); return t; }

  private assign(e: ts.BinaryExpression, value: boolean): R {
    if (ts.isArrayLiteralExpression(e.left)) {
      const right = strip(e.right);
      let s = '';
      if (ts.isArrayLiteralExpression(right)) {
        const vs = right.elements.map((q) => { const v = this.g.tmp(); const r = this.ex(q); s += `let ${v} = ${r.c}; `; return { c: v, t: r.t }; });
        e.left.elements.forEach((q, i) => { const p = this.place(q); s += `${p.hold}${p.set(this.fit(vs[i], p.get.t))} `; });
      } else {
        const v = this.g.tmp(); const r = this.ex(e.right); s += `let ${v} = ${r.c}; `;
        e.left.elements.forEach((q, i) => { if (ts.isOmittedExpression(q)) return; const p = this.place(q); s += `${p.hold}${p.set(this.fit(r.t.k === 'arr' ? { c: `${v}.at(${i}.0)`, t: r.t.t } : this.field({ c: v, t: r.t }, `_${i}`, e), p.get.t))} `; });
      }
      return { c: `{ ${s}}`, t: VOID };
    }
    const w = this.whole(e.left);
    if (w) return value ? { c: `{ ${w} = ${this.int(e.right)}; (${w} as f64) }`, t: NUM } : { c: `${w} = ${this.int(e.right)};`, t: VOID };
    const p = this.place(e.left);
    const t = this.stored(e.left, p.get.t);
    if (!value && this.isInt(e.right) && ts.isElementAccessExpression(strip(e.left)) && this.ex((strip(e.left) as ts.ElementAccessExpression).expression).t.k === 'tarr') return { c: `{ ${p.hold}${p.set(this.int(e.right))} }`, t: VOID };
    const v = this.exAs(e.right, t);
    if (!value) return { c: p.hold ? `{ ${p.hold}${p.set(v)} }` : p.set(v), t: VOID };
    const x = this.g.tmp();
    return { c: `{ ${p.hold}let ${x}: ${this.ty.rust(t)} = ${v}; ${p.set(x)} ${x} }`, t };
  }
  private assignIf(e: ts.BinaryExpression, value: boolean): R {
    const p = this.place(e.left);
    const t = this.stored(e.left, p.get.t);
    const v = this.g.tmp();
    const test = e.operatorToken.kind === K.QuestionQuestionEqualsToken ? (p.get.t.k === 'opt' ? `${p.get.c}.is_none()` : /^o_\d+\.at\(i_\d+\)$/.test(p.get.c) ? `${p.get.c.replace('.at(', '.get(')}.is_none()` : this.ty.root === undefined ? 'false' : `{ let _ = ${p.get.c}; false }`) : e.operatorToken.kind === K.BarBarEqualsToken ? `!${this.truth(p.get)}` : this.truth(p.get);
    const set = `if ${test} { let ${v} = ${this.exAs(e.right, t)}; ${p.set(v)} }`;
    if (!value) return { c: `{ ${p.hold}${set} }`, t: VOID };
    const n = bare(p.get.t);
    return { c: `{ ${p.hold}${set} ${p.get.t.k === 'opt' ? `${p.get.c}.v()` : p.get.c} }`, t: n };
  }
  private compound(e: ts.BinaryExpression, value: boolean): R {
    const o = e.operatorToken.kind;
    const w = this.whole(e.left);
    const plain = o === K.PlusEqualsToken ? '+' : o === K.MinusEqualsToken ? '-' : o === K.AsteriskEqualsToken ? '*' : null;
    if (w && plain) return value ? { c: `{ ${w} = ${w} ${plain} ${this.int(e.right)}; (${w} as f64) }`, t: NUM } : { c: `${w} = ${w} ${plain} ${this.int(e.right)};`, t: VOID };
    const p = this.place(e.left);
    if (bare(p.get.t).k === 'str') {
      const v = this.fit({ c: `s(&format!("{}{}", ${this.shown({ c: this.fit(p.get, STR), t: STR })}, ${this.shown(this.ex(e.right))}))`, t: STR }, this.stored(e.left, p.get.t));
      return { c: `{ ${p.hold}${p.set(v)} }`, t: VOID };
    }
    const pure = !/[({]/.test(this.num(e.right).replace(/num::\w+\(|\.(at|len)\(|\(|\)/g, (q) => (q === '(' || q === ')' || q.startsWith('num') ? '' : '')));
    const old = this.g.tmp();
    const r = this.num(e.right);
    const a = this.fit(p.get, NUM);
    const st = this.stored(e.left, p.get.t);
    const c = pure ? p.set(this.fit({ c: this.arith(o, a, r)!, t: NUM }, st)) : `let ${old} = ${a}; ${p.set(this.fit({ c: this.arith(o, old, r)!, t: NUM }, st))}`;
    if (!value) return { c: `{ ${p.hold}${c} }`, t: VOID };
    return { c: `{ ${p.hold}${c} ${this.fit(p.get, NUM)} }`, t: NUM };
  }
  private bump(e: ts.Expression, op: string, post: boolean): R {
    const w = this.whole(e);
    if (w) return { c: post ? `{ let i__ = ${w}; ${w} ${op}= 1; (i__ as f64) }` : `{ ${w} ${op}= 1; (${w} as f64) }`, t: NUM };
    const p = this.place(e);
    const st = this.stored(e, p.get.t);
    const v = this.g.tmp();
    return { c: `{ ${p.hold}let ${v} = ${this.fit(p.get, NUM)}; ${p.set(this.fit({ c: `${v} ${op} 1.0`, t: NUM }, st))} ${post ? v : `${v} ${op} 1.0`} }`, t: NUM };
  }

  /** An expression for what it does. */
  stmtEx(e: ts.Expression): string {
    const x = strip(e);
    if (ts.isBinaryExpression(x)) {
      const o = x.operatorToken.kind;
      if (o === K.EqualsToken) return this.assign(x, false).c;
      if (o === K.QuestionQuestionEqualsToken || o === K.BarBarEqualsToken || o === K.AmpersandAmpersandEqualsToken) return this.assignIf(x, false).c;
      if (o >= K.FirstAssignment && o <= K.LastAssignment) return this.compound(x, false).c;
      if (o === K.CommaToken) return `${this.stmtEx(x.left)} ${this.stmtEx(x.right)}`;
      if (o === K.AmpersandAmpersandToken) return `if ${this.cond(x.left)} { ${this.stmtEx(x.right)} }`;
      if (o === K.BarBarToken) return `if !(${this.cond(x.left)}) { ${this.stmtEx(x.right)} }`;
    }
    if (ts.isConditionalExpression(x)) return `if ${this.cond(x.condition)} { ${this.stmtEx(x.whenTrue)} } else { ${this.stmtEx(x.whenFalse)} }`;
    if (ts.isPostfixUnaryExpression(x) || ts.isPrefixUnaryExpression(x) && (x.operator === K.PlusPlusToken || x.operator === K.MinusMinusToken)) {
      const w = this.whole(x.operand);
      if (w) return `${w} ${x.operator === K.PlusPlusToken ? '+' : '-'}= 1;`;
      const p = this.place(x.operand);
      return `{ ${p.hold}${p.set(this.fit({ c: `${this.fit(p.get, NUM)} ${x.operator === K.PlusPlusToken ? '+' : '-'} 1.0`, t: NUM }, this.stored(x.operand, p.get.t)))} }`;
    }
    if (ts.isVoidExpression(x)) return this.stmtEx(x.expression);
    if (ts.isDeleteExpression(x)) {
      const t = strip(x.expression);
      if (ts.isElementAccessExpression(t) && t.questionDotToken) { const o = this.exRaw(t.expression, true); const k = this.dictKey(t.argumentExpression); if (bare(o.t).k === 'dict') return o.t.k === 'opt' ? `if let Some(x__) = ${o.c} { x__.delete(${k}); }` : `${o.c}.delete(${k});`; }
      if (ts.isElementAccessExpression(t)) { const o = this.ex(t.expression); if (o.t.k === 'dict') return `${o.c}.delete(${this.dictKey(t.argumentExpression)});`; }
      if (ts.isPropertyAccessExpression(t)) { const o = this.ex(t.expression); if (o.t.k === 'dict') return `${o.c}.delete(${this.g.lit(t.name.text)});`; const p = this.place(t); return `{ ${p.hold}${p.set('None')} }`; }
      return `${this.g.err(x, 'delete').c};`;
    }
    const r = this.exRaw(x);
    return r.t.k === 'void' && r.c.endsWith('}') ? r.c : `${r.c};`;
  }

  // -- names, fields, elements --

  ident(e: ts.Identifier, want?: T): R {
    if (e.text === 'undefined') return { c: 'None', t: NUL };
    if (e.text === 'Infinity') return { c: 'f64::INFINITY', t: NUM };
    if (e.text === 'globalThis') return { c: 'None', t: NUL };
    if (e.text === 'NaN') return { c: 'f64::NAN', t: NUM };
    const s = this.sym(e);
    if (!s) return this.g.err(e, `unknown name ${e.text}`);
    const l = this.locals.get(s);
    if (l) return { c: l.cell ? `${l.name}.val` : l.int ? `(${l.name} as f64)` : l.name, t: l.t };
    const f = this.lifted.get(s);
    if (f) {
      const caps = this.capArgs(f);
      const capT = [...(f.self ? [this.ty.rust(this.thisT!)] : []), ...f.caps.map((x) => { const v = this.locals.get(x)!; return this.localT(v); })];
      return this.wrap(f.name, caps, capT, f.params, f.ret, want);
    }
    const d = fnDecl(s);
    if (d) { const g = this.g.fn(d, s.name, d.getSourceFile().fileName, [], new Map()); return this.wrap(g.name, [], [], g.params, g.ret, want); }
    const v = s.valueDeclaration;
    if (v && ts.isVariableDeclaration(v) && isTop(v)) return this.g.global(s, v);
    if (v && ts.isBindingElement(v)) return this.g.err(e, `${e.text}: taken apart at the top of a module`);
    return this.g.err(e, `name ${e.text}`);
  }

  field(r: R, n: string, at: ts.Node): R {
    if (r.t.k === 'never') return { c: r.c, t: NEVER };
    if (r.t.k !== 'obj') return this.g.err(at, `field ${n} of ${this.ty.key(r.t)}`);
    let t = this.ty.props(r.t.s).get(n);
    if (!t) {
      // the checker knows a member the layout has not met: another shape is the same object
      const e = ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at) ? at.expression : undefined;
      if (e) { const o = bare(this.ty.conv(this.c.getTypeAtLocation(e), 'field')); if (o.k === 'obj') { this.ty.unify(r.t.s, o.s, this.at(at)); t = this.ty.props(r.t.s).get(n); } }
      if (!t) return this.g.err(at, `no field ${n} in ${this.ty.root(r.t.s).name}`);
    }
    return { c: `${r.c}.${id(n)}`, t };
  }

  /** `r.n`, whatever `r` is. */
  prop(r: R, n: string, at: ts.Node, want?: T): R {
    if (r.t.k === 'opt') r = { c: `${r.c}.v()`, t: r.t.t };
    if (r.t.k === 'nul') return { c: 'None', t: NUL };
    if (r.t.k === 'dict') return { c: `${r.c}.get(${this.g.lit(n)})${flat(r.t.t)}`, t: opt(r.t.t) };
    if (r.t.k === 'obj') {
      const cls = this.cls(r.t.s);
      const m = cls && member(cls, n);
      if (m && ts.isGetAccessorDeclaration(m)) { const g = this.g.fn(m, `${cls.name!.text}_${n}`, cls.getSourceFile().fileName, [], new Map(), r.t); return { c: `${g.name}(${r.c})`, t: g.ret }; }
      if (m && ts.isMethodDeclaration(m)) { const g = this.g.fn(m, `${cls.name!.text}_${n}`, cls.getSourceFile().fileName, [], new Map(), r.t); return this.wrap(g.name, [r.c], [this.ty.rust(r.t)], g.params, g.ret, want); }
      return this.field(r, n, at);
    }
    return libProp(this, r, n, at) ?? this.g.err(at, `.${n} of ${this.ty.key(r.t)}`);
  }
  cls(s: Shape): ts.ClassDeclaration | undefined {
    const r = this.ty.root(s);
    if (r.cls) return r.cls;
    for (const x of this.ty.shapes.values()) if (x.cls && this.ty.root(x) === r) return x.cls;
    return undefined;
  }

  private access(e: ts.PropertyAccessExpression, want?: T): R {
    const n = e.name.text;
    if (ts.isIdentifier(e.expression)) {
      const g = libGlobal(e.expression.text, n);
      if (g && !ours(this.sym(e.expression)?.valueDeclaration?.getSourceFile().fileName)) return g;
      const s = this.sym(e.expression);
      const d = s?.valueDeclaration;
      if (d && ts.isClassDeclaration(d)) return this.statics(d, n, e);
      if (s && s.flags & ts.SymbolFlags.ValueModule) return this.ident(e.name, want);
      if (s && s.flags & ts.SymbolFlags.Enum) { const v = this.c.getConstantValue(e); if (typeof v === 'number') return { c: `${flt(v)}/*${n}*/`, t: NUM }; }
    }
    return this.prop(this.ex(e.expression), n, e, want);
  }
  private statics(d: ts.ClassDeclaration, n: string, e: ts.Node): R {
    const m = d.members.find((x) => x.name?.getText() === n);
    if (m && ts.isPropertyDeclaration(m)) return this.g.slot(this.sym(m.name)!, `${d.name!.text}_${n}`, m);
    return this.g.err(e, `static ${n}`);
  }

  index(o: R, e: ts.ElementAccessExpression, maybe: boolean): R {
    if (o.t.k === 'opt') o = { c: `${o.c}.v()`, t: o.t.t };
    const a = e.argumentExpression;
    if (o.t.k === 'dict') return { c: `${o.c}.get(${this.dictKey(a)})${flat(o.t.t)}`, t: opt(o.t.t) };
    if (o.t.k === 'arr') return maybe ? { c: `${o.c}.get(${this.at_(a)})${flat(o.t.t)}`, t: opt(o.t.t) } : { c: `${o.c}.at(${this.at_(a)})`, t: o.t.t };
    if (o.t.k === 'tarr') return maybe ? { c: `${o.c}.get(${this.at_(a)})`, t: opt(NUM) } : { c: `${o.c}.at(${this.at_(a)})`, t: NUM };
    if (o.t.k === 'str') return { c: `${o.c}.char_at(${this.num(a)})`, t: STR };
    if (o.t.k === 'obj') {
      if (ts.isNumericLiteral(a)) return this.field(o, `_${a.text}`, e);
      if (ts.isStringLiteral(a)) return this.prop(o, a.text, e);
      return this.byName(o, a, e);
    }
    if (o.t.k === 'never') return o;
    return this.g.err(e, `element of ${this.ty.key(o.t)}`);
  }
  private fieldNames(a: ts.Expression): string[] {
    let kt = this.c.getTypeAtLocation(a);
    if (kt.flags & (ts.TypeFlags.TypeParameter | ts.TypeFlags.Index)) kt = this.c.getBaseConstraintOfType(kt) ?? kt;
    return (kt.isUnion() ? kt.types : [kt]).filter((x) => x.isStringLiteral()).map((x) => (x as ts.StringLiteralType).value);
  }
  /** A field whose name is a value: one of those the checker allows. */
  private byName(o: R, a: ts.Expression, e: ts.Node): R {
    const names = this.fieldNames(a);
    if (!names.length || o.t.k !== 'obj') return this.g.err(e, 'a field by name');
    const v = this.g.tmp('o'), k = this.g.tmp('k');
    const fs = names.map((n) => this.field({ c: v, t: o.t }, n, e));
    let t = fs[0].t;
    for (const f of fs) t = this.ty.join(t, f.t, this.at(e));
    return { c: `{ let ${v} = ${o.c}; let ${k} = ${this.exAs(a, STR)}; ${names.map((n, i) => `if ${k} == ${this.g.lit(n)} { ${this.fit(fs[i], t)} }`).join(' else ')} else { panic!("no such field") } }`, t };
  }

  // -- a?.b.c?.(d) --

  private chain(e: ts.PropertyAccessExpression | ts.ElementAccessExpression | ts.CallExpression | ts.NonNullExpression, k: (r: R) => R): R {
    if (ts.isNonNullExpression(e)) return this.chain(e.expression as ts.CallExpression, (r) => k(r.t.k === 'opt' ? { c: `${r.c}.v()`, t: r.t.t } : r));
    // a call of a member: the receiver is what may be missing
    const callee = ts.isCallExpression(e) ? e.expression : null;
    if (callee && ts.isPropertyAccessExpression(callee) && !(e as ts.CallExpression).questionDotToken) {
      return this.link(callee.expression, !!callee.questionDotToken, (r) => k(this.method(r, callee.name.text, e as ts.CallExpression, callee)));
    }
    if (ts.isCallExpression(e)) return this.link(e.expression, !!e.questionDotToken, (r) => k(this.callValue(r, e)));
    if (ts.isPropertyAccessExpression(e)) return this.link(e.expression, !!e.questionDotToken, (r) => k(this.prop(r, e.name.text, e)));
    return this.link(e.expression, !!e.questionDotToken, (r) => k(this.index(r, e, true)));
  }
  private link(base: ts.Expression, q: boolean, next: (r: R) => R): R {
    const go = (r: R): R => {
      if (!q) return next(r.t.k === 'opt' ? { c: `${r.c}.v()`, t: r.t.t } : r);
      if (r.t.k === 'nul') return { c: 'None', t: NUL };
      if (r.t.k !== 'opt') { const b = next(r); return { c: this.fit(b, opt(b.t)), t: opt(b.t) }; }
      const v = this.g.tmp('q');
      const b = next({ c: v, t: r.t.t });
      if (b.t.k === 'void') return { c: `match ${r.c} { Some(${v}) => { ${b.c}; None } None => None::<()> }`, t: NUL };
      const t = opt(b.t);
      return { c: `(match ${r.c} { Some(${v}) => ${this.fit(b, t)}, None => None })`, t };
    };
    const x = base;
    if (x.flags & ts.NodeFlags.OptionalChain) return this.chain(x as ts.CallExpression, go);
    return go(q ? this.exRaw(x, true) : this.ex(x));
  }

  // -- calls --

  call(e: ts.CallExpression, want?: T): R {
    const f = e.expression;
    if (ts.isPropertyAccessExpression(f)) {
      const n = f.name.text;
      if (ts.isIdentifier(f.expression)) {
        const s = this.sym(f.expression);
        const d = s?.valueDeclaration ?? s?.declarations?.[0];
        if (d && ts.isClassDeclaration(d)) { const m = d.members.find((q): q is ts.MethodDeclaration => ts.isMethodDeclaration(q) && q.name.getText() === n); if (m) return this.callFn(m, `${d.name!.text}_${n}`, d.getSourceFile().fileName, e, undefined, want); }
        if (!d || !ours(d.getSourceFile().fileName)) { const r = libCall(this, f.expression.text, n, e, want); if (r) return r; }
        if (s && s.flags & ts.SymbolFlags.ValueModule) return this.callName(f.name, e, want);
      }
      return this.method(this.ex(f.expression, undefined), n, e, f, want);
    }
    const x = strip(f);
    if (ts.isIdentifier(x)) return this.callName(x, e, want);
    if (ts.isArrowFunction(x)) { const v = this.value(x, undefined); return this.callValue(v, e); }
    return this.callValue(this.ex(f), e);
  }
  private callName(x: ts.Identifier, e: ts.CallExpression, want?: T): R {
    const s = this.sym(x);
    if (!s) return this.g.err(x, `unknown name ${x.text}`);
    const l = this.lifted.get(s);
    if (l) return { c: `${l.name}(${[...this.capArgs(l), ...this.args(e, l.params)].join(', ')})`, t: l.ret };
    if (s.name === 'shifted' && x.getSourceFile().fileName.endsWith('sim/mapgen.ts')) { const r = this.ex(e.arguments[0]); return { c: this.shifted(r, ''), t: r.t }; }
    const d = fnDecl(s);
    // (`@rust num::f`: written by hand in the runtime, numbers in and a number out: what has no other word in Rust)
    const own = d && ts.getJSDocTags(d).find((t) => t.tagName.text === 'rust');
    if (own) return { c: `${String(own.comment).trim()}(${e.arguments.map((a) => this.num(a)).join(', ')})`, t: NUM };
    if (d) return this.callFn(d, s.name, d.getSourceFile().fileName, e, undefined, want);
    const al = s.valueDeclaration && ts.isVariableDeclaration(s.valueDeclaration) && s.valueDeclaration.initializer;
    if (al && ts.isPropertyAccessExpression(al) && ts.isIdentifier(al.expression) && al.expression.text === 'Math') return libCall(this, 'Math', al.name.text, e, want)!;
    if (!this.locals.has(s) && !ours(s.valueDeclaration?.getSourceFile().fileName)) { const r = libCall(this, '', x.text, e, want); if (r) return r; }
    return this.callValue(this.ident(x), e);
  }
  /** mapgen.shifted: every point at any depth moved. TypeScript walks the object as a table; here the types say where the points are. */
  private shifted(r: R, field: string): string {
    const t = r.t, v = this.g.tmp('v');
    if (field === 'out') return r.c;
    if (t.k === 'opt') return `${r.c}.map(|${v}| ${this.shifted({ c: v, t: t.t }, '')})`;
    if (t.k === 'arr') return ['num', 'str', 'bool', 'never', 'any'].includes(t.t.k) ? r.c : `${r.c}.map(|${v}, _| ${this.shifted({ c: v, t: t.t }, '')})`;
    if (t.k !== 'obj') return r.c;
    // (a function for each shape: the shapes are recursive)
    const name = `shifted_${this.ty.root(t.s).name}`;
    if (!this.g.shifts.has(name)) {
      this.g.shifts.add(name);
      const ps = [...this.ty.props(t.s)];
      let mv = '';
      if (['x', 'z'].every((q) => ps.some(([n, p]) => n === q && p.k === 'num'))) {
        const m = this.c.getSymbolsInScope(this.cur!, ts.SymbolFlags.Value | ts.SymbolFlags.Alias).find((q) => q.name === 'moved')!;
        const d = fnDecl(m.flags & ts.SymbolFlags.Alias ? this.c.getAliasedSymbol(m) : m)!;
        const f = this.g.fn(d, 'moved', d.getSourceFile().fileName, [], new Map());
        mv = `let q = ${f.name}(gc::new(${this.ty.root((f.params[0] as { s: Shape }).s).name} { x: o.x, z: o.z })); n.m().x = q.x; n.m().z = q.z;`;
      }
      const T = this.ty.rust(t);
      this.g.write(this.file, `pub fn ${name}(o: ${T}) -> ${T} {\nlet n = gc::new(*o);\n${ps.filter(([, p]) => ['obj', 'arr', 'opt'].includes(p.k)).map(([n, p]) => `n.m().${id(n)} = ${this.shifted({ c: `o.${id(n)}`, t: p }, n)};\n`).join('')}${mv}\nn\n}\n`);
    }
    return `${name}(${r.c})`;
  }
  callValue(r: R, e: ts.CallExpression): R {
    if (r.t.k === 'opt') r = { c: `${r.c}.v()`, t: r.t.t };
    if (r.t.k !== 'fn') return r.t.k === 'never' ? r : this.g.err(e, `call of ${this.ty.key(r.t)}`);
    return { c: `${r.c}.call(${this.args(e, r.t.a).join(', ')})`, t: r.t.r };
  }
  /** Arguments for the declared types; missing ones are None. */
  args(e: ts.CallExpression, params: T[]): string[] {
    const a = e.arguments;
    return params.map((p, i) => (i < a.length ? (ts.isSpreadElement(a[i]) ? this.g.err(a[i], 'spread argument').c : this.exAs(a[i], p)) : 'None'));
  }
  /** A function of the game: with a copy of its own where the arguments are laid out otherwise than its parameters. */
  callFn(d: FnNode, name: string, file: string, e: ts.CallExpression | ts.NewExpression, self: R | undefined, want?: T): R {
    const tenv = new Map<ts.Symbol, T>();
    const saved = this.ty.tenv;
    const args = e.arguments ?? ts.factory.createNodeArray<ts.Expression>();
    const given: (R | null)[] = [];
    const tps = d.typeParameters ?? [];
    if (tps.length) {
      // the type parameters from the arguments
      const infer = (pt: ts.Type, t: T): void => {
        if (pt.flags & ts.TypeFlags.TypeParameter) { if (!tenv.has(pt.symbol) && t.k !== 'never') tenv.set(pt.symbol, bare(t)); return; }
        if (this.c.isArrayType(pt) && t.k === 'arr') infer(this.c.getTypeArguments(pt as ts.TypeReference)[0], t.t);
      };
      d.parameters.forEach((p, i) => { if (args[i] && !ts.isArrowFunction(args[i])) { const r = this.quiet(() => this.ex(args[i])); infer(this.c.getTypeAtLocation(p), r.t); } });
      for (const tp of tps) { const s = this.sym(tp.name)!; if (!tenv.has(s)) { const c = tp.constraint ? this.ty.conv(this.c.getTypeAtLocation(tp.constraint), 'tp') : want ?? ANY; tenv.set(s, c); } }
    }
    const over: (T | null)[] = d.parameters.map((p, i) => {
      if (p.dotDotDotToken) { given.push(null); return null; }
      if (i >= args.length) { given.push({ c: 'None', t: NUL }); return null; }
      this.ty.tenv = tenv.size ? tenv : saved;
      const w = this.g.paramT(p);
      this.ty.tenv = saved;
      const a = args[i];
      if (ts.isSpreadElement(a)) { given.push(this.g.err(a, 'spread argument')); return null; }
      const lit = strip(a);
      const r = w.k === 'opt' ? (this.mayMiss(a) ? this.exRaw(a, true, w) : ts.isIdentifier(lit) || ts.isPropertyAccessExpression(lit) || ts.isCallExpression(lit) ? this.exRaw(a, false, w) : this.ex(a, w)) : this.ex(a, w);
      given.push(r);
      return this.needs(r.t, w) ? (w.k === 'opt' ? opt(bare(r.t)) : bare(r.t)) : null;
    });
    let filled = 0;
    d.parameters.forEach((p, i) => { if (p.initializer && !isNul(p.initializer) && i < args.length && this.nullable(p.name as ts.Identifier)) filled |= 1 << i; });
    const f = this.g.fn(d, name, file, over, tenv, self?.t, filled);
    const out = f.params.map((p, i) => {
      if (d.parameters[i].dotDotDotToken) return `Arr::of(vec![${args.slice(i).map((a) => this.exAs(a, (p as { t: T }).t)).join(', ')}])`;
      return this.fit(given[i]!, p);
    });
    return { c: `${f.name}(${[...(self && !ts.isConstructorDeclaration(d) ? [self.c] : []), ...out].join(', ')})`, t: f.ret };
  }
  /** The type of an expression, without the traces of having worked it out. */
  quiet<X>(f: () => X): X { return f(); }

  method(r: R, n: string, e: ts.CallExpression, at: ts.Node, want?: T): R {
    if (r.t.k === 'opt') r = { c: `${r.c}.v()`, t: r.t.t };
    if (r.t.k === 'never') return r;
    if (r.t.k === 'obj') {
      const cls = this.cls(r.t.s);
      const m = cls && member(cls, n);
      if (m && ts.isMethodDeclaration(m)) return this.callFn(m, `${cls.name!.text}_${n}`, cls.getSourceFile().fileName, e, r, want);
      return this.callValue(this.prop(r, n, at), e);
    }
    return libProp(this, r, n, at, e, want) ?? this.g.err(e, `.${n}() of ${this.ty.key(r.t)}`);
  }

  // -- things that are made --


  private make(e: ts.NewExpression, want?: T): R {
    const s = this.sym(e.expression);
    const d = s?.valueDeclaration;
    if (d && ts.isClassDeclaration(d)) {
      const t = this.ty.conv(this.c.getTypeAtLocation(e), 'new') as T & { k: 'obj' };
      const ctor = d.members.find((m): m is ts.ConstructorDeclaration => ts.isConstructorDeclaration(m) && !!m.body);
      const file = d.getSourceFile().fileName;
      if (ctor) return this.callFn(ctor, `${d.name!.text}_new`, file, e, { c: '', t });
      const cx = new Fn(this.g, file);
      cx.thisT = t;
      return { c: `{ ${cx.ctorHead(d)} this }`, t };
    }
    return libNew(this, e, want) ?? this.g.err(e, `new ${e.expression.getText()}`);
  }

  /** What a spread brings: for `...(c ? { a } : {})` the arms, each there or not. */
  private sources(e: ts.Expression, when: string | null, pre: (x: string) => void): R[] {
    const x = strip(e);
    if (ts.isConditionalExpression(x)) {
      const c = this.g.tmp('c');
      pre(`let ${c} = ${when ? `${when} && ` : ''}${this.cond(x.condition)};\n`);
      const n = this.g.tmp('c');
      pre(`let ${n} = ${when ? `${when} && ` : ''}!${c};\n`);
      return [...this.sources(x.whenTrue, c, pre), ...this.sources(x.whenFalse, n, pre)];
    }
    if (ts.isObjectLiteralExpression(x) && !x.properties.length) return [];
    if (ts.isBinaryExpression(x) && x.operatorToken.kind === K.QuestionQuestionToken) { const q = strip(x.right); if (ts.isObjectLiteralExpression(q) && !q.properties.length) return this.sources(x.left, when, pre); }
    const r = this.exRaw(x, true);
    if (!when || r.t.k === 'nul') return [r];
    return [{ c: `(if ${when} { ${this.fit(r, opt(r.t))} } else { None })`, t: opt(r.t) }];
  }

  private object(e: ts.ObjectLiteralExpression, want?: T): R {
    let w = want && bare(want);
    if (!w || (w.k !== 'obj' && w.k !== 'dict')) w = this.ty.conv(this.c.getTypeAtLocation(e), 'literal');
    if (w.k === 'dict') return this.table(e, w.t);
    if (w.k !== 'obj') return this.g.err(e, `literal of ${this.ty.key(w)}`);
    const t = w;
    // every name the literal has must have a place
    for (const p of e.properties) {
      const n = p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) || ts.isNumericLiteral(p.name)) ? p.name.text : null;
      if (n !== null && !this.ty.props(t.s).has(n)) { const o = this.ty.conv(this.c.getTypeAtLocation(e), 'literal'); if (o.k === 'obj') this.ty.unify(t.s, o.s, this.at(e)); }
    }
    const vals = new Map<string, string>();
    let pre = '';
    for (const p of e.properties) {
      const props = this.ty.props(t.s);
      if (ts.isSpreadAssignment(p)) for (const from of this.sources(p.expression, null, (x) => { pre += x; })) {
        if (from.t.k === 'nul') continue;
        const b = bare(from.t);
        const v = this.g.tmp('sp');
        if (b.k === 'bool') { continue; }
        if (b.k !== 'obj') { this.g.err(p, `spread of ${this.ty.key(from.t)}`); continue; }
        pre += `let ${v} = ${from.c};\n`;
        for (const [n] of this.ty.props(b.s)) {
          if (e.properties.some((q) => q.pos > p.pos && (ts.isPropertyAssignment(q) || ts.isShorthandPropertyAssignment(q)) && (q.name as ts.Identifier).text === n)) continue;
          if (!props.has(n)) continue; // (carried along, but no type tells of it: nobody can ask for it)
          const ft = this.ty.props(t.s).get(n)!;
          const x = this.field({ c: from.t.k === 'opt' ? 'x' : v, t: b }, n, p);
          const old = vals.get(n) ?? (ft.k === 'opt' ? 'None' : 'unset()');
          const val = this.fit(x, ft);
          let c = x.t.k === 'opt' && old !== 'None' && old !== 'unset()' ? (ft.k === 'opt' ? `${val}.or(${old})` : `match ${x.c} { Some(y_) => ${this.fit({ c: 'y_', t: x.t.t }, ft)}, None => ${old} }`) : val;
          if (x.t.k === 'opt' && ft.k !== 'opt' && old === 'unset()') c = `match ${x.c} { Some(y_) => ${this.fit({ c: 'y_', t: x.t.t }, ft)}, None => unset() }`;
          const nv = this.g.tmp('f');
          pre += `let ${nv}: ${this.ty.rust(ft)} = ${from.t.k === 'opt' ? `match ${v} { Some(x) => ${c}, None => ${old} }` : c};\n`;
          vals.set(n, nv);
        }
      }
      if (ts.isSpreadAssignment(p)) continue;
      if (ts.isMethodDeclaration(p)) { const n = p.name.getText(); vals.set(n, this.fit(this.value(p, props.get(n)), props.get(n)!)); continue; }
      const n = (p.name as ts.Identifier).text ?? this.g.err(p, 'computed name').c;
      const ft = props.get(n);
      if (!ft) { this.g.err(p, `no place for ${n}`); continue; }
      const val = ts.isShorthandPropertyAssignment(p) ? this.fit(ft.k === 'opt' ? this.ident(p.name) : this.narrow(p.name, this.ident(p.name)), ft) : this.exAs((p as ts.PropertyAssignment).initializer, ft);
      const v = this.g.tmp('f');
      pre += `let ${v}: ${this.ty.rust(ft)} = ${val};\n`;
      vals.set(n, v);
    }
    for (const [n, ft] of this.ty.props(t.s)) if (ft.k !== 'opt' && !vals.has(n)) if (!ts.isAsExpression(e.parent) && this.ty.props(t.s).size <= 25 && [...this.ty.props(t.s)].some(([, q]) => bare(q).k !== 'num')) this.ty.hole(t.s, n, this.at(e));
    const name = this.ty.root(t.s).name;
    const fields = [...this.ty.props(t.s)].map(([n, ft]) => `${id(n)}: ${vals.get(n) ?? (ft.k === 'opt' ? 'None' : 'unset()')}`);
    // short ones on one line
    return { c: `{\n${pre}gc::new(${name} { ${fields.join(', ')} })\n}`, t };
  }
  private table(e: ts.ObjectLiteralExpression, v: T): R {
    const d = this.g.tmp('d');
    let s = `let ${d}: Dict<${this.ty.rust(v)}> = Dict::empty();\n`;
    for (const p of e.properties) {
      if (ts.isSpreadAssignment(p)) {
        for (const r of this.sources(p.expression, null, (q) => { s += q; })) {
        const b = bare(r.t);
        if (b.k === 'nul' || b.k === 'bool') continue;
        if (b.k === 'obj' && !this.ty.props(b.s).size) continue;
        if (b.k === 'obj') { s += r.t.k === 'opt' ? `if let Some(x) = ${r.c} { ${d}.assign(${this.asTable({ c: 'x', t: b }, v)}); }\n` : `${d}.assign(${this.asTable(r, v)});\n`; continue; }
        if (b.k !== 'dict') { this.g.err(p, `spread of ${this.ty.key(r.t)} into a table`); continue; }
        if (!this.ty.same(b.t, v)) this.ty.meet(b.t, v, this.at(p));
        s += r.t.k === 'opt' ? `if let Some(x) = ${r.c} { ${d}.assign(x); }\n` : `${d}.assign(${r.c});\n`;
        }
        continue;
      }
      if (ts.isShorthandPropertyAssignment(p)) { s += `${d}.set(${this.g.lit(p.name.text)}, ${this.fit(this.narrow(p.name, this.ident(p.name)), v)});\n`; continue; }
      if (!ts.isPropertyAssignment(p)) { this.g.err(p, 'member of a table'); continue; }
      const k = ts.isComputedPropertyName(p.name) ? this.dictKey(p.name.expression) : this.g.lit((p.name as ts.Identifier).text);
      if (this.nullable(p.initializer) && v.k !== 'opt') { const x = this.exAs(p.initializer, opt(v)); s += `if let Some(x__) = ${x} { ${d}.set(${k}, x__); }\n`; continue; }
      s += `{ let k__ = ${k}; let v__ = ${this.exAs(p.initializer, v)}; ${d}.set(k__, v__); }\n`;
    }
    return { c: `{\n${s}${d}\n}`, t: { k: 'dict', t: v } };
  }

  private array(e: ts.ArrayLiteralExpression, want?: T): R {
    const w = want && bare(want);
    if (w?.k === 'obj' && this.ty.root(w.s).tuple) {
      const ps = [...this.ty.props(w.s)];
      const vs = e.elements.map((x, i) => this.exAs(x, ps[i][1]));
      return { c: `gc::new(${this.ty.root(w.s).name} { ${ps.map(([n], i) => `${n}: ${vs[i] ?? 'None'}`).join(', ')} })`, t: w };
    }
    if ((w?.k === 'map' || w?.k === 'set' || w?.k === 'tarr') && !e.elements.length) return { c: w.k === 'tarr' ? `${this.ty.rust(w).replace('<', '::<')}::zeros(0.0)` : `<${this.ty.rust(w)}>::empty()`, t: w };
    let t: T = w?.k === 'arr' ? w.t : w?.k === 'set' ? w.a : NEVER;
    if (t.k === 'never' || t.k === 'any') {
      if (!w) { const ct = this.ty.conv(this.c.getTypeAtLocation(e), 'array'); if (ct.k === 'obj') return this.array(e, ct); if (ct.k === 'arr') t = ct.t; }
      if (t.k === 'never' || t.k === 'any') t = e.elements.length ? t : t;
    }
    if (!e.elements.some(ts.isSpreadElement)) {
      const rs = e.elements.map((x) => this.ex(x, t.k === 'never' ? undefined : t));
      if (!w) for (const r of rs) t = this.ty.join(t, r.t, this.at(e));
      if (t.k === 'never' && !e.elements.length) return { c: 'Arr::of(Vec::new())', t: arr(t) };
      return { c: `Arr::<${this.ty.rust(t)}>::of(vec![${e.elements.map((x, i) => (t.k === 'opt' ? this.exAs(x, t) : this.fit(rs[i], t))).join(', ')}])`, t: arr(t) };
    }
    const v = this.g.tmp('l');
    const parts = e.elements.map((x): { spread: boolean; r: R } => (ts.isSpreadElement(x) ? { spread: true, r: this.items(x.expression, t) } : { spread: false, r: this.ex(x, t.k === 'never' ? undefined : t) }));
    if (!w) { t = NEVER; for (const p of parts) t = this.ty.join(t, p.spread ? (p.r.t as { t: T }).t : p.r.t, this.at(e)); }
    let s = '';
    for (const p of parts) {
      if (!p.spread) { s += `${v}.push(${this.fit(p.r, t)}); `; continue; }
      const it = (p.r.t as { t: T }).t;
      if (it.k !== 'never' && !this.ty.same(it, t)) {
        if (this.needs(it, t) && !this.ty.view(it, t)) this.ty.meet(it, t, this.at(e));
        else { s += `${v}.push_all(${p.r.c}.map(|x, _| ${this.fit({ c: 'x', t: it }, t)})); `; continue; }
      }
      s += `${v}.push_all(${p.r.c}); `;
    }
    return { c: `{ let ${v}: Arr<${this.ty.rust(t)}> = Arr::of(Vec::new()); ${s}${v} }`, t: arr(t) };
  }
  /** Anything that can be walked, as an array. */
  items(e: ts.Expression, want?: T): R {
    const r = this.ex(e, want && want.k !== 'never' && ts.isArrayLiteralExpression(strip(e)) ? arr(want) : undefined);
    if (r.t.k === 'arr') return r;
    if (r.t.k === 'set') return { c: `${r.c}.keys()`, t: arr(r.t.a) };
    if (r.t.k === 'tarr') return { c: `${r.c}.to_arr()`, t: arr(NUM) };
    if (r.t.k === 'map') return this.pairs(`${r.c}.walk()`, r.t.a, r.t.b);
    if (r.t.k === 'never') return { c: r.c, t: arr(NEVER) };
    this.g.err(e, `items of ${this.ty.key(r.t)}`);
    return { c: 'todo!()', t: arr(NEVER) };
  }
  pairs(it: string, a: T, b: T): R {
    if (this.ty.same(a, b)) return { c: `Arr::of(${it}.map(|x| Arr::of(vec![x.0, x.1])).collect())`, t: arr(arr(a)) };
    const t = this.ty.tuple([a, b]) as T & { k: 'obj' };
    return { c: `Arr::of(${it}.map(|x| gc::new(${this.ty.root(t.s).name} { _0: x.0, _1: x.1 })).collect::<Vec<_>>())`, t: arr(t) };
  }
}

const flat = (t: T): string => (t.k === 'opt' ? '.flatten()' : '');
const addr = (r: R): string => (r.t.k === 'opt' ? `${r.c}.map_or(0, |x| x.addr())` : `${r.c}.addr()`);
const isNul = (e: ts.Node): boolean => e.kind === K.NullKeyword || (ts.isIdentifier(e) && e.text === 'undefined');
const member = (c: ts.ClassDeclaration, n: string): ts.ClassElement | undefined => c.members.find((m) => m.name?.getText() === n && (ts.isMethodDeclaration(m) && !!m.body || ts.isGetAccessorDeclaration(m)));
/** The type a closure's one expression should have, where it is a literal the checker has given a type. */
const bodyWant = (cx: Fn, f: ts.ArrowFunction | ts.FunctionExpression): T | undefined => {
  if (!ts.isArrowFunction(f)) return undefined;
  if (f.type) return cx.g.retT(f);
  const b = strip(f.body as ts.Expression);
  if (ts.isArrayLiteralExpression(b)) {
    const c = cx.c.getContextualType(b);
    if (c && !(c.flags & (ts.TypeFlags.TypeParameter | ts.TypeFlags.Union))) { const t = cx.ty.conv(c, 'body'); if (t.k === 'arr' || t.k === 'obj') return cx.ty.key(t).includes('any') ? undefined : t; }
  }
  return undefined;
};

/** The function a name stands for: a declaration, or an arrow in a const at the top of a module. */
export function fnDecl(s: ts.Symbol): FnNode | null {
  for (const d of s.declarations ?? []) {
    if (ts.isFunctionDeclaration(d) && d.body && ts.isSourceFile(d.parent)) return d;
    if (ts.isVariableDeclaration(d) && isTop(d) && d.parent.flags & ts.NodeFlags.Const && d.initializer) { const x = strip(d.initializer); if (ts.isArrowFunction(x) || ts.isFunctionExpression(x)) return x; }
  }
  return null;
}
function isInlineArg(n: ts.Node): boolean {
  let p = n.parent, c = n;
  while (ts.isParenthesizedExpression(p)) { c = p; p = p.parent; }
  return ts.isCallExpression(p) && p.arguments.includes(c as ts.Expression) && ts.isPropertyAccessExpression(p.expression) && INLINE.has(p.expression.name.text);
}
function isWrite(n: ts.Identifier): boolean {
  let c: ts.Node = n, p = n.parent;
  while (ts.isParenthesizedExpression(p) || ts.isNonNullExpression(p) || ts.isArrayLiteralExpression(p)) { c = p; p = p.parent; }
  if (ts.isBinaryExpression(p)) return p.left === c && p.operatorToken.kind >= K.FirstAssignment && p.operatorToken.kind <= K.LastAssignment;
  return ts.isPostfixUnaryExpression(p) || ts.isPrefixUnaryExpression(p) && (p.operator === K.PlusPlusToken || p.operator === K.MinusMinusToken);
}
/** Written by the step of its own `for`: each turn of the loop has its own instance, and the step writes the next. */
function inTurn(n: ts.Node, d: ts.Node): boolean {
  const f = d.parent?.parent;
  return !!f && ts.isForStatement(f) && !!f.incrementor && n.pos >= f.incrementor.pos && n.end <= f.incrementor.end;
}
function hasContinue(s: ts.Node): boolean {
  let hit = false;
  const walk = (n: ts.Node): void => { if (hit || isFnNode(n)) return; if (ts.isContinueStatement(n)) hit = true; ts.forEachChild(n, walk); };
  walk(s);
  return hit;
}
