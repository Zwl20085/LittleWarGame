// The types of the translated code: how a TypeScript type is laid out in Rust.
//
// A SHAPE is the layout of an object. TypeScript asks only that an object has the fields a function reads, Rust wants one struct: where an object
// of one shape goes to a place of another, the two become one (`unify`). The compiler runs in passes until no more shapes meet.
import ts from 'typescript';

export type T =
  | { k: 'num' | 'bool' | 'str' | 'any' | 'nul' | 'void' | 'never' | 'ref' | 're' }
  | { k: 'opt'; t: T }
  | { k: 'obj'; s: Shape }
  | { k: 'arr'; t: T }
  | { k: 'mix'; t: T }
  | { k: 'tarr'; n: string }
  | { k: 'map'; a: T; b: T }
  | { k: 'set'; a: T }
  | { k: 'dict'; t: T }
  | { k: 'fn'; a: T[]; r: T };

export interface Shape {
  key: string;
  /** What to call it in Rust. */
  name: string;
  props: Map<string, T> | null;
  /** Fills `props` on first use (types are recursive). */
  load: (key: string) => Map<string, T>;
  cls?: ts.ClassDeclaration;
  tuple?: boolean;
}

export const NUM: T = { k: 'num' }, BOOL: T = { k: 'bool' }, STR: T = { k: 'str' }, ANY: T = { k: 'any' }, NUL: T = { k: 'nul' }, VOID: T = { k: 'void' }, REF: T = { k: 'ref' }, NEVER: T = { k: 'never' };
export const opt = (t: T): T => (t.k === 'opt' || t.k === 'nul' ? t : t.k === 'void' ? NUL : { k: 'opt', t });
export const arr = (t: T): T => ({ k: 'arr', t });
export const bare = (t: T): T => (t.k === 'opt' ? t.t : t);

export class Types {
  readonly shapes = new Map<string, Shape>();
  /** Which shape a shape has become (by key; kept from pass to pass). */
  readonly into = new Map<string, string>();
  /** Fields that turned out to be laid out otherwise than declared: `shape key . field` -> opt / any. */
  changed = false;
  readonly errors: string[] = [];
  private readonly merged = new Map<string, Map<string, T>>();
  tenv: Map<ts.Symbol, T> = new Map();

  constructor(readonly c: ts.TypeChecker) {}

  root(s: Shape): Shape {
    let k = s.key;
    while (this.into.has(k)) k = this.into.get(k)!;
    return this.shapes.get(k) ?? s;
  }

  key(t: T): string {
    switch (t.k) {
      case 'opt': return `?${this.key(t.t)}`;
      case 'obj': return `{${this.root(t.s).key}}`;
      case 'arr': return `[${this.key(t.t)}]`;
      case 'mix': return `X(${this.key(t.t)})`;
      case 'tarr': return `<${t.n}>`;
      case 'map': return `M(${this.key(t.a)},${this.key(t.b)})`;
      case 'set': return `S(${this.key(t.a)})`;
      case 'dict': return `D(${this.key(t.t)})`;
      case 'fn': return `F(${t.a.map((x) => this.key(x)).join()})${this.key(t.r)}`;
      default: return t.k;
    }
  }
  same(a: T, b: T): boolean { return a === b || this.key(a) === this.key(b); }

  rust(t: T): string {
    switch (t.k) {
      case 'num': return 'f64';
      case 'bool': return 'bool';
      case 'str': return 'Str';
      case 'any': return 'Any';
      case 'ref': return 'Ref';
      case 're': return 'Str';
      case 'nul': return 'Option<()>';
      case 'void': return '()';
      case 'never': return '()';
      case 'opt': return `Option<${this.rust(t.t)}>`;
      case 'obj': return `P<${this.root(t.s).name}>`;
      case 'arr': return `Arr<${this.rust(t.t)}>`;
      case 'mix': return `Mix<${this.rust(t.t)}>`;
      case 'tarr': return `Tarr<${t.n}>`;
      case 'map': return `Map<${this.rust(t.a)}, ${this.rust(t.b)}>`;
      case 'set': return `Set<${this.rust(t.a)}>`;
      case 'dict': return `Dict<${this.rust(t.t)}>`;
      case 'fn': return `F${t.a.length}<${[...t.a, t.r].map((x) => this.rust(x)).join(', ')}>`;
    }
  }

  /** The fields of a shape, with those of every shape that has joined it. */
  /** Fields that say `null` where nothing is (the others are left out, for whoever reads them as JSON). */
  private readonly nulls = new Set<string>();
  saysNull(s: Shape, n: string): boolean { const r = this.root(s); for (const x of this.shapes.values()) if (this.root(x) === r && this.nulls.has(`${x.key} . ${n}`)) return true; return false; }
  /** Fields some object of the shape does not have, though its type asks for them (kept from pass to pass). */
  private readonly holes = new Set<string>();
  hole(s: Shape, n: string, at = ''): void {
    const k = `${s.key} . ${n}`;
    if (this.holes.has(k)) return;
    this.holes.add(k);
    this.changed = true;
    this.merged.clear();
  }
  props(s: Shape): Map<string, T> {
    const r = this.root(s);
    const had = this.merged.get(r.key);
    if (had) return had;
    const out = new Map<string, T>();
    this.merged.set(r.key, out);
    const of = [r, ...[...this.shapes.values()].filter((x) => x !== r && this.into.has(x.key) && this.root(x) === r)];
    for (const x of of) {
      for (const [n, t] of (x.props ??= x.load(x.key))) {
        const old = out.get(n);
        out.set(n, old ? this.join(old, t, `${r.name}.${n}`) : t);
      }
    }
    for (const x of of) for (const [n, t] of out) if (t.k !== 'opt' && this.holes.has(`${x.key} . ${n}`)) out.set(n, opt(t));
    return out;
  }

  /** One layout for both. */
  join(a: T, b: T, at: string): T {
    if (this.same(a, b)) return a;
    if (a.k === 'never') return b;
    if (b.k === 'never') return a;
    if (a.k === 'nul' || a.k === 'void') return opt(b);
    if (b.k === 'nul' || b.k === 'void') return opt(a);
    if (a.k === 'opt' || b.k === 'opt') return opt(this.join(bare(a), bare(b), at));
    if (a.k === 'obj' && b.k === 'obj') {
      if (this.part(a.s, b.s)) return a;
      if (this.part(b.s, a.s)) return b;
      this.unify(a.s, b.s, at);
      return a;
    }
    if (a.k === 'arr' && b.k === 'arr') return arr(this.join(a.t, b.t, at));
    if (a.k === 'dict' && b.k === 'dict') return { k: 'dict', t: this.join(a.t, b.t, at) };
    if (a.k === 'map' && b.k === 'map') return { k: 'map', a: this.join(a.a, b.a, at), b: this.join(a.b, b.b, at) };
    if (a.k === 'set' && b.k === 'set') return { k: 'set', a: this.join(a.a, b.a, at) };
    if (a.k === 'fn' && b.k === 'fn') return { k: 'fn', a: (a.a.length > b.a.length ? a : b).a, r: this.join(a.r, b.r, at) };
    if (a.k === 'ref' || b.k === 'ref') return REF;
    const prim = (t: T): boolean => t.k === 'num' || t.k === 'str' || t.k === 'bool' || t.k === 'any';
    if (prim(a) && prim(b)) return ANY;
    if (a.k === 'mix' && b.k === 'mix') return { k: 'mix', t: this.join(a.t, b.t, at) };
    if (a.k === 'mix') return prim(b) ? a : { k: 'mix', t: this.join(a.t, b, at) };
    if (b.k === 'mix') return prim(a) ? b : { k: 'mix', t: this.join(b.t, a, at) };
    if (prim(a) && b.k === 'obj') return { k: 'mix', t: b };
    if (prim(b) && a.k === 'obj') return { k: 'mix', t: a };
    this.errors.push(`${at}: ${this.key(a)} and ${this.key(b)} have no common layout`);
    return a;
  }

  /** Is `a` a plain point (numbers only), and `b` something that has its fields and more? Then an `a` is COPIED out of it. */
  part(a: Shape, b: Shape): boolean {
    if (this.root(a) === this.root(b)) return false;
    const p = this.props(a), q = this.props(b);
    return p.size > 0 && p.size <= 3 && q.size > p.size && [...p].every(([n, t]) => t.k === 'num' && q.get(n)?.k === 'num');
  }

  /** Can a `b` be made as a copy of an `a`? A smaller look at it, or a plain point where more could be told of it. */
  view(a: T, b: T): boolean {
    if (this.same(a, b)) return true;
    if (a.k === 'opt' && b.k === 'opt') return this.view(a.t, b.t);
    if (b.k === 'opt') return this.view(a, b.t);
    if (a.k === 'arr' && b.k === 'arr') return this.view(a.t, b.t);
    if (a.k !== 'obj' || b.k !== 'obj') return false;
    if (this.part(b.s, a.s)) return true;
    const p = this.props(a.s), q = this.props(b.s);
    return p.size > 0 && p.size <= 3 && [...p].every(([n, t]) => t.k === 'num' && q.get(n)?.k === 'num') && [...q].every(([n, t]) => p.has(n) || t.k === 'opt');
  }
  /** One layout for both, whatever it takes. */
  meet(a: T, b: T, at: string): void {
    if (this.same(a, b)) return;
    if (a.k === 'obj' && b.k === 'obj') this.unify(a.s, b.s, at);
    else if (a.k === 'opt' || b.k === 'opt') this.meet(bare(a), bare(b), at);
    else if (a.k === 'arr' && b.k === 'arr' || a.k === 'dict' && b.k === 'dict' || a.k === 'mix' && b.k === 'mix') this.meet(a.t, b.t, at);
    else if (a.k === 'map' && b.k === 'map') { this.meet(a.a, b.a, at); this.meet(a.b, b.b, at); } else if (a.k === 'set' && b.k === 'set') this.meet(a.a, b.a, at);
    else if (a.k !== 'never' && b.k !== 'never') this.join(a, b, at);
  }

  unify(a: Shape, b: Shape, at: string): void {
    const x = this.root(a), y = this.root(b);
    if (x === y) return;
    // the named one, then the one first seen, stays
    const [keep, go] = (y.key.startsWith('anon') ? 0 : 1) > (x.key.startsWith('anon') ? 0 : 1) ? [y, x] : [x, y];
    this.into.set(go.key, keep.key);
    this.changed = true;
    this.merged.clear();
    const pk = keep.props ??= keep.load(keep.key), pg = go.props ??= go.load(go.key);
    for (const [n, t] of pg) { const o = pk.get(n); if (o) this.join(o, t, `${at} > ${keep.name}.${n}`); }
  }

  /** `at`: for messages. */
  private depth = 0;
  conv(t: ts.Type, at = ''): T {
    if (this.depth > 60) throw new Error(`endless type at ${at}: ${this.c.typeToString(t)}`);
    this.depth++;
    try { return this.conv0(t, at); } finally { this.depth--; }
  }
  private conv0(t: ts.Type, at: string): T {
    const F = ts.TypeFlags;
    if (t.flags & (F.NumberLike | F.EnumLike)) return NUM;
    if (t.flags & F.StringLike) return STR;
    if (t.flags & F.BooleanLike) return BOOL;
    if (t.flags & (F.Undefined | F.Null)) return NUL;
    if (t.flags & F.Void) return VOID;
    if (t.flags & F.Never) return NEVER;
    if (t.flags & (F.Any | F.Unknown)) return ANY;
    if (t.flags & F.NonPrimitive) return REF;
    if (t.flags & F.TypeParameter) {
      const e = this.tenv.get(t.symbol);
      if (e) return e;
      const b = this.c.getBaseConstraintOfType(t);
      if (b && b !== t) return this.conv(b, at);
      return ANY;
    }
    if (t.flags & F.Union) {
      const parts = (t as ts.UnionType).types;
      const rest = parts.filter((p) => !(p.flags & (F.Undefined | F.Null | F.Void)));
      if (!rest.length) return NUL;
      let r = this.conv(rest[0], at);
      for (const p of rest.slice(1)) r = this.join(r, this.conv(p, at), at || this.c.typeToString(t).slice(0, 80));
      return rest.length < parts.length ? opt(r) : r;
    }
    if (t.flags & (F.IndexedAccess | F.Conditional | F.Substitution | F.Index)) {
      const b = this.c.getBaseConstraintOfType(t);
      return b && b !== t ? this.conv(b, at) : ANY;
    }
    return this.object(t as ts.ObjectType, at);
  }

  private object(t: ts.ObjectType, at: string): T {
    const c = this.c;
    if (c.isArrayType(t)) return arr(this.conv(c.getTypeArguments(t as ts.TypeReference)[0], at));
    if (c.isTupleType(t)) {
      const parts = c.getTypeArguments(t as ts.TypeReference).map((x) => this.conv(x, at));
      const keys = new Set(parts.map((p) => this.key(p)));
      if (keys.size <= 1) return arr(parts[0] ?? NEVER);
      return this.tuple(parts);
    }
    const name = t.symbol?.name ?? '';
    const lib = !!t.symbol?.declarations?.some((d) => /\/lib\.[^/]*\.d\.ts$|@types\//.test(d.getSourceFile().fileName));
    if (lib) {
      const args = (): T[] => c.getTypeArguments(t as ts.TypeReference).map((x) => this.conv(x, at));
      switch (name) {
        case 'Map': case 'ReadonlyMap': case 'WeakMap': { const [a, b] = args(); return { k: 'map', a, b }; }
        case 'Set': case 'ReadonlySet': case 'WeakSet': return { k: 'set', a: args()[0] };
        case 'Float32Array': return { k: 'tarr', n: 'f32' };
        case 'Float64Array': return { k: 'tarr', n: 'f64' };
        case 'Int8Array': return { k: 'tarr', n: 'i8' };
        case 'Uint8Array': return { k: 'tarr', n: 'u8' };
        case 'Int16Array': return { k: 'tarr', n: 'i16' };
        case 'Uint16Array': return { k: 'tarr', n: 'u16' };
        case 'Int32Array': return { k: 'tarr', n: 'i32' };
        case 'Uint32Array': return { k: 'tarr', n: 'u32' };
        case 'RegExp': return { k: 're' };
        case 'Error': case 'Performance': case 'Math': case 'ObjectConstructor': case 'ArrayConstructor': return ANY;
        case 'ArrayLike': case 'Iterable': case 'IterableIterator': case 'Iterator': case 'Generator': case 'MapIterator': case 'SetIterator': case 'ArrayIterator': case 'ConcatArray': return arr(args()[0]);
      }
    }
    const sigs = t.getCallSignatures();
    if (sigs.length && !t.getProperties().length) {
      return { k: 'fn', a: sigs[0].parameters.map((p) => this.param(p, at)), r: this.conv(sigs[0].getReturnType(), at) };
    }
    const rec = recordOf(t);
    if (rec) return { k: 'dict', t: bare(this.conv(rec, at)) };
    const index = t.getStringIndexType() ?? t.getNumberIndexType();
    if (index) return { k: 'dict', t: bare(this.conv(index, at)) };
    const props = t.getProperties();
    // Record<'a' | 'b', T>: fields that nobody has declared
    if (t.objectFlags & ts.ObjectFlags.Mapped && props.length && props.every((p) => !p.declarations?.length || !p.declarations.some((d) => ts.isPropertySignature(d) || ts.isPropertyDeclaration(d) || ts.isParameter(d) || ts.isPropertyAssignment(d) || ts.isShorthandPropertyAssignment(d) || ts.isMethodDeclaration(d) || ts.isMethodSignature(d) || ts.isAccessor(d)))) {
      let v: T = NEVER;
      for (const p of props) v = this.join(v, this.conv(c.getTypeOfSymbol(p), at), at);
      return { k: 'dict', t: bare(v) };
    }
    // Pick<NavGrid, 'ok' | 'at'>: a NavGrid
    if (props.length && !(t.symbol && t.symbol.flags & ts.SymbolFlags.Class)) {
      const of = new Set(props.map((p) => p.declarations?.[0]?.parent));
      const cl = [...of][0];
      if (of.size === 1 && cl && ts.isClassDeclaration(cl)) return this.conv(c.getDeclaredTypeOfSymbol(c.getSymbolAtLocation(cl.name!)!), at);
    }
    const own = (p: ts.Symbol): boolean => !(p.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor) && p.declarations?.some((d) => ts.isMethodDeclaration(d) && ts.isClassDeclaration(d.parent) || ts.isAccessor(d)));
    const load = (key: string): Map<string, T> => {
      const m = new Map<string, T>();
      for (const p of props) {
        if (!own(p)) continue;
        let x = this.conv(c.getTypeOfSymbol(p), `${name}.${p.name}`);
        if (p.flags & ts.SymbolFlags.Optional) x = opt(x);
        const pt = c.getTypeOfSymbol(p);
        if (pt.flags & ts.TypeFlags.Null || pt.isUnion() && pt.types.some((y) => y.flags & ts.TypeFlags.Null)) this.nulls.add(`${key} . ${p.name}`);
        m.set(p.name, x);
      }
      return m;
    };
    const d = t.symbol?.declarations?.[0];
    if (d && (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d))) {
      const args = (c.getTypeArguments(t as ts.TypeReference) ?? []).filter((x) => !(x.flags & ts.TypeFlags.TypeParameter && (x as { isThisType?: boolean }).isThisType)).map((x) => this.key(this.conv(x, at)));
      return { k: 'obj', s: this.shape(`${name}@${short(d.getSourceFile().fileName)}:${d.pos}${args.length ? `<${args.join()}>` : ''}`, name, load, ts.isClassDeclaration(d) ? d : undefined) };
    }
    if (d && ts.isTypeLiteralNode(d) && !(t.objectFlags & (ts.ObjectFlags.Mapped | ts.ObjectFlags.Instantiated))) {
      const alias = t.aliasSymbol?.name ?? (ts.isPropertySignature(d.parent) ? cap(d.parent.name.getText()) : 'T');
      return { k: 'obj', s: this.shape(`${alias}@${short(d.getSourceFile().fileName)}:${d.pos}`, alias, load) };
    }
    return this.anon(load());
  }

  param(p: ts.Symbol, at: string): T {
    const d = p.valueDeclaration;
    let x = this.conv(this.c.getTypeOfSymbol(p), at);
    if (d && ts.isParameter(d) && (d.questionToken || d.initializer)) x = opt(x);
    return x;
  }

  tuple(parts: T[]): T {
    const key = `tup(${parts.map((p) => this.key(p)).join()})`;
    return { k: 'obj', s: this.shape(key, 'Tuple', () => new Map(parts.map((p, i) => [`_${i}`, p])), undefined, true) };
  }

  anon(m: Map<string, T>): T {
    const key = `anon{${[...m].map(([n, x]) => `${n}:${this.key(x)}`).sort().join()}}`;
    return { k: 'obj', s: this.shape(key, 'O', () => m) };
  }

  private readonly names = new Map<string, number>();
  private shape(key: string, name: string, load: (key: string) => Map<string, T>, cls?: ts.ClassDeclaration, tuple = false): Shape {
    let s = this.shapes.get(key);
    if (!s) {
      const n = this.names.get(name) ?? 0;
      this.names.set(name, n + 1);
      s = { key, name: n || name === 'O' || name === 'T' ? `${name}${n}` : RESERVED.has(name) ? `${name}Of` : name, props: null, load, ...(cls ? { cls } : {}), tuple };
      this.shapes.set(key, s);
      this.merged.clear();
    }
    return s;
  }
}
const RESERVED = new Set(['P', 'J', 'Arr', 'Map', 'Set', 'Dict', 'Str', 'Any', 'Val', 'Obj', 'Var', 'Key', 'Table', 'Num', 'Nums', 'Name', 'Past', 'There', 'List', 'Text', 'Walk', 'Weak', 'Fields', 'Tarr', 'Option', 'Some', 'None', 'Box', 'Vec', 'String', 'Tuple', 'Self']);
/** The repository, and its sources (TypeScript names files with `/` on every system). */
export const root = process.cwd().replaceAll('\\', '/');
export const SRC = `${root}/src/`;
/** What is translated: the rules, and those who watch a war without a screen (scripts/quickwar/watched.ts). */
export const ours = (f: string | undefined): boolean => !!f && (f.startsWith(SRC) || f.startsWith(`${root}/scripts/`));
export const short = (f: string): string => f.replace(SRC, '').replace(`${root}/scripts/`, 'scripts/').replace(/\.ts$/, '');
const cap = (s: string): string => s[0].toUpperCase() + s.slice(1);

/** The value type of a Record whose keys are a type parameter (no property is known then). */
function recordOf(t: ts.Type): ts.Type | null {
  if (t.aliasSymbol?.name === 'Record' && t.getProperties().length === 0) return t.aliasTypeArguments![1];
  if (t.aliasSymbol && ['Partial', 'Readonly'].includes(t.aliasSymbol.name) && t.aliasTypeArguments) return recordOf(t.aliasTypeArguments[0]);
  return null;
}
