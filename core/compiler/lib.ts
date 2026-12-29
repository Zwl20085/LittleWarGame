// JavaScript's own library, method by method: what each becomes on the Rust side (rust/src/rt).
import ts from 'typescript';
import type { Fn, R } from './emit';
import { arr, bare, BOOL, NEVER, NUL, NUM, opt, STR, VOID, type T } from './types';

const TYPED: Record<string, string> = { Float32Array: 'f32', Float64Array: 'f64', Int8Array: 'i8', Uint8Array: 'u8', Int16Array: 'i16', Uint16Array: 'u16', Int32Array: 'i32', Uint32Array: 'u32' };
const strip = (e: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) ? strip(e.expression) : e);

/** Math.PI and the like. */
export function libGlobal(o: string, n: string): R | null {
  if (o === 'Math') {
    const c = (Math as unknown as Record<string, unknown>)[n];
    if (typeof c === 'number') return { c: `${c}f64`, t: NUM };
  }
  if (o === 'Number') { const c = (Number as unknown as Record<string, number>)[n]; if (typeof c === 'number') return { c: n === 'POSITIVE_INFINITY' ? 'f64::INFINITY' : n === 'NEGATIVE_INFINITY' ? 'f64::NEG_INFINITY' : `${c.toExponential()}`.replace('e+', 'e') + 'f64', t: NUM }; }
  if (n === 'BYTES_PER_ELEMENT' && TYPED[o]) return { c: `${TYPED[o] === 'f64' ? 8 : /32/.test(TYPED[o]) ? 4 : /16/.test(TYPED[o]) ? 2 : 1}.0`, t: NUM };
  return null;
}

/** Math.max(a, b), Object.keys(o), Number(s) ... */
export function libCall(x: Fn, o: string, n: string, e: ts.CallExpression, want?: T): R | null {
  const a = e.arguments;
  const num = (i: number): string => x.num(a[i]);
  if (o === 'Math') {
    switch (n) {
      case 'max': case 'min': {
        if (!a.length) return { c: n === 'max' ? 'f64::NEG_INFINITY' : 'f64::INFINITY', t: NUM };
        let r = '';
        for (const q of a) {
          const v = ts.isSpreadElement(q) ? `${x.items(q.expression, NUM).c}.${n}()` : x.num(q);
          r = r ? `num::${n}(${r}, ${v})` : v;
        }
        return { c: r, t: NUM };
      }
      case 'hypot': return { c: a.length === 2 && !a.some(ts.isSpreadElement) ? `num::hypot(${num(0)}, ${num(1)})` : `num::hypot3(&[${a.map((_, i) => num(i)).join(', ')}])`, t: NUM };
      case 'abs': case 'floor': case 'ceil': case 'sqrt': case 'trunc': return { c: `f64::${n}(${num(0)})`, t: NUM };
      case 'fround': return { c: `(${num(0)} as f32 as f64)`, t: NUM };
      case 'imul': case 'atan2': case 'pow': return { c: `num::${n}(${num(0)}, ${num(1)})`, t: NUM };
      case 'round': case 'sign': case 'sin': case 'cos': case 'tan': case 'asin': case 'acos': case 'atan': case 'exp': case 'log': return { c: `num::${n}(${num(0)})`, t: NUM };
    }
    return null;
  }
  if (o === 'Object') {
    if (n === 'fromEntries') {
      const w = want && bare(want);
      const it = x.iter(a[0]);
      let v: T, m: string;
      if (it.pair) { v = it.pair[1]; m = '|(k, v)| (k.name(), v)'; } else if (it.t.k === 'obj') { const p = x.ty.props(it.t.s); v = p.get('_1')!; m = '|p| (p._0.name(), p._1)'; } else if (it.t.k === 'arr') { v = it.t.t; m = '|p| (p.at(0.0).name(), p.at(1.0))'; } else return null;
      if (w?.k === 'dict' && !x.ty.same(w.t, v)) { m = m.replace(/, (p\._1|v|p\.at\(1\.0\))\)$/, (_, q: string) => `, ${x.fit({ c: q, t: v }, w.t)})`); v = w.t; }
      return { c: `Dict::from_iter(${it.c}.into_iter().map(${m}))`, t: { k: 'dict', t: v } };
    }
    if (n === 'assign') return assign(x, e);
    const r = x.ex(a[0]);
    if (n === 'freeze') return r;
    if (n === 'create' && r.t.k === 'obj') return { c: `gc::new(*${r.c})`, t: r.t }; // (the object behind it is never changed through the copy)
    if (r.t.k === 'dict') {
      if (n === 'keys') return { c: `${r.c}.keys()`, t: arr(STR) };
      if (n === 'values') return { c: `${r.c}.values()`, t: arr(r.t.t) };
      if (n === 'entries') return x.pairs(`${r.c}.pairs().into_iter()`, STR, r.t.t);
    }
    if (r.t.k === 'obj' && (n === 'keys' || n === 'values' || n === 'entries')) {
      const v = x.g.tmp('o');
      const props = [...x.ty.props(r.t.s)];
      let t: T = NEVER;
      for (const [, p] of props) t = x.ty.join(t, bare(p), 'Object.values');
      const rows = props.map(([k, p]) => {
        const put = (q: string): string => (n === 'keys' ? `l.push(${x.g.lit(k)});` : n === 'values' ? `l.push(${x.fit({ c: q, t: bare(p) }, t)});` : `l.push((${x.g.lit(k)}, ${x.fit({ c: q, t: bare(p) }, t)}));`);
        const f = `${v}.${x.field({ c: 'q', t: r.t }, k, e).c.slice(2)}`;
        return p.k === 'opt' ? `if let Some(x) = ${f} { ${put('x')} }` : put(f);
      });
      const l = `{ let ${v} = ${r.c}; let mut l = Vec::new(); ${rows.join(' ')} l }`;
      if (n === 'keys') return { c: `Arr::<Str>::of(${l})`, t: arr(STR) };
      if (n === 'values') return { c: `Arr::<${x.ty.rust(t)}>::of(${l})`, t: arr(t) };
      return x.pairs(`${l}.into_iter()`, STR, t);
    }
    return null;
  }
  if (o === 'Array' && n === 'isArray') { const r = x.exRaw(a[0], true); return { c: r.t.k === 'opt' && r.t.t.k === 'arr' ? `${r.c}.is_some_and(|x__| !x__.is_unset())` : r.t.k === 'arr' ? `!${r.c}.is_unset()` : `{ let _ = ${r.c}; false }`, t: BOOL }; }
  if ((o === 'Array' || TYPED[o]) && n === 'from') {
    const s = strip(a[0]);
    let r: R;
    const el = want && bare(want).k === 'arr' ? (bare(want) as { t: T }).t : undefined;
    if (ts.isObjectLiteralExpression(s)) {
      const l = (s.properties[0] as ts.PropertyAssignment).initializer;
      const len = l ? x.num(l) : x.ident((s.properties[0] as ts.ShorthandPropertyAssignment).name).c;
      if (!a[1]) return x.g.err(e, 'Array.from without a function');
      const f = x.closure(a[1], [NUL, NUM], TYPED[o] ? NUM : el && el.k !== 'any' && el.k !== 'never' ? el : undefined);
      r = { c: `count(${len}, ${f.c})`, t: arr(f.t) };
    } else {
      r = x.items(a[0]);
      if (a[1]) { const f = x.closure(a[1], [(r.t as { t: T }).t, NUM], el && el.k !== 'any' && el.k !== 'never' ? el : undefined); r = { c: `${r.c}.map(${f.c})`, t: arr(f.t) }; } else if (!TYPED[o]) r = { c: `${r.c}.slice(0.0, None)`, t: r.t };
    }
    if (TYPED[o]) return { c: `Tarr::<${TYPED[o]}>::from_arr(${r.c})`, t: { k: 'tarr', n: TYPED[o] } };
    return r;
  }
  if (o === 'Number') {
    if (n === 'isFinite') return { c: `${num(0)}.is_finite()`, t: BOOL };
    if (n === 'isNaN') return { c: `${num(0)}.is_nan()`, t: BOOL };
    if (n === 'isInteger') return { c: `num::is_int(${num(0)})`, t: BOOL };
  }
  if (o === 'performance' && n === 'now') return { c: 'num::now()', t: NUM };
  if (o === '') {
    if (n === 'Number') { const r = x.ex(a[0]); return { c: r.t.k === 'str' ? `num::parse(&${r.c}.0.s)` : r.t.k === 'bool' ? `(${r.c} as i32 as f64)` : x.fit(r, NUM), t: NUM }; }
    if (n === 'String') return x.text([a[0]]);
    if (n === 'Boolean') return { c: x.cond(a[0]), t: BOOL };
    if (n === 'structuredClone') { const r = x.ex(a[0], want); return { c: `${r.c}.deep()`, t: r.t }; }
  }
  return null;
}

function assign(x: Fn, e: ts.CallExpression): R {
  const to = x.ex(e.arguments[0]);
  const v = x.g.tmp('to');
  let s = `let ${v} = ${to.c}; `;
  if (to.t.k !== 'obj' && to.t.k !== 'dict') return x.g.err(e, 'Object.assign');
  for (const a of e.arguments.slice(1)) {
    const lit = strip(a);
    if (ts.isObjectLiteralExpression(lit) && !lit.properties.some(ts.isSpreadAssignment) && to.t.k === 'obj') {
      const set: string[] = [];
      for (const p of lit.properties) {
        const n = (p.name as ts.Identifier).text;
        const f = x.field({ c: v, t: to.t }, n, e);
        const w = x.g.tmp('w');
        s += `let ${w}: ${x.ty.rust(f.t)} = ${ts.isShorthandPropertyAssignment(p) ? x.fit(x.narrow(p.name, x.ident(p.name)), f.t) : x.exAs((p as ts.PropertyAssignment).initializer, f.t)}; `;
        set.push(`${v}.m().${f.c.slice(v.length + 1)} = ${w}; `);
      }
      s += set.join('');
      continue;
    }
    const r = x.ex(a, to.t.k === 'dict' ? to.t : undefined);
    if (to.t.k === 'dict' && r.t.k === 'dict') { if (!x.ty.same(to.t, r.t)) x.ty.join(to.t, r.t, 'assign'); s += `${v}.assign(${r.c}); `; continue; }
    if (to.t.k !== 'obj' || r.t.k !== 'obj') return x.g.err(e, 'Object.assign');
    const w = x.g.tmp('w');
    s += `let ${w} = ${r.c}; `;
    // (the source is a whole object: what it does not have is taken away from the target as well)
    const from = x.c.getTypeAtLocation(a);
    if (from.aliasSymbol?.name === 'Partial') return x.g.err(e, 'Object.assign of a Partial: whether a field is missing or undefined cannot be told');
    for (const [n] of x.ty.props(r.t.s)) {
      if (!x.c.getPropertyOfType(from, n)) continue;
      const f = x.field({ c: v, t: to.t }, n, e), g = x.field({ c: w, t: r.t }, n, e);
      const l = `${v}.m().${f.c.slice(v.length + 1)}`;
      s += g.t.k === 'opt' && f.t.k !== 'opt' ? `${l} = match ${g.c} { Some(q) => ${x.fit({ c: 'q', t: g.t.t }, f.t)}, None => unset() }; ` : `${l} = ${x.fit(g, f.t)}; `;
    }
  }
  return { c: `{ ${s}${v} }`, t: to.t };
}

/** new Map(), new Float32Array(n) ... */
export function libNew(x: Fn, e: ts.NewExpression, want?: T): R | null {
  const n = e.expression.getText();
  const a = e.arguments ?? [];
  if (TYPED[n]) {
    const t: T = { k: 'tarr', n: TYPED[n] };
    const R = `Tarr::<${TYPED[n]}>`;
    if (!a.length) return { c: `${R}::zeros(0.0)`, t };
    const r = ts.isArrayLiteralExpression(strip(a[0])) ? x.ex(a[0], arr(NUM)) : x.ex(a[0]);
    if (r.t.k === 'num') return { c: `${R}::zeros(${r.c})`, t };
    if (r.t.k === 'arr') return { c: `${R}::from_arr(${r.c})`, t };
    if (r.t.k === 'tarr') return { c: `${R}::from_nums(${r.c})`, t };
    if (r.t.k === 'set') return { c: `${R}::from_arr(${r.c}.keys())`, t };
    return null;
  }
  const w = want && bare(want);
  const own = x.ty.conv(x.c.getTypeAtLocation(e), 'new');
  if (n === 'Map' || n === 'WeakMap') {
    let t: T = w?.k === 'map' ? w : own;
    if (!a.length || a[0].kind === ts.SyntaxKind.NullKeyword) return { c: `<${x.ty.rust(t)}>::empty()`, t };
    const lit = strip(a[0]);
    if (ts.isArrayLiteralExpression(lit) && t.k === 'map' && lit.elements.every((q) => ts.isArrayLiteralExpression(q))) {
      const m = t;
      return { c: `<${x.ty.rust(t)}>::from_iter(vec![${lit.elements.map((q) => { const p = (q as ts.ArrayLiteralExpression).elements; return `(${x.exAs(p[0], m.a)}, ${x.exAs(p[1], m.b)})`; }).join(', ')}].into_iter())`, t };
    }
    const it = x.iter(a[0]);
    let k = 'x.0', v = 'x.1', kt: T, vt: T;
    if (it.pair) [kt, vt] = it.pair;
    else if (it.t.k === 'obj') { const p = x.ty.props(it.t.s); kt = p.get('_0')!; vt = p.get('_1')!; k = 'x._0'; v = 'x._1'; } else if (it.t.k === 'arr') { kt = vt = it.t.t; k = 'x.at(0.0)'; v = 'x.at(1.0)'; } else return null;
    if (w?.k !== 'map') t = { k: 'map', a: kt, b: vt };
    if (t.k !== 'map') return null;
    return { c: `<${x.ty.rust(t)}>::from_iter(${it.c}.into_iter().map(|x| (${x.fit({ c: k, t: kt }, t.a)}, ${x.fit({ c: v, t: vt }, t.b)})))`, t };
  }
  if (n === 'Set' || n === 'WeakSet') {
    const t: T = w?.k === 'set' ? w : own;
    if (!a.length) return { c: `<${x.ty.rust(t)}>::empty()`, t };
    const r = x.items(a[0], t.k === 'set' ? t.a : undefined);
    const el = (r.t as { t: T }).t;
    const st: T = el.k === 'never' ? t : w?.k === 'set' ? t : { k: 'set', a: el };
    if (st.k === 'set' && el.k !== 'never' && !x.ty.same(st.a, el)) return { c: `<${x.ty.rust(st)}>::of_arr(${r.c}.map(|x, _| ${x.fit({ c: 'x', t: el }, st.a)}))`, t: st };
    return { c: `<${x.ty.rust(st)}>::of_arr(${r.c})`, t: st };
  }
  if (n === 'Array') {
    const t: T = w?.k === 'arr' ? w : own;
    if (t.k !== 'arr') return null;
    if (!a.length) return { c: `Arr::<${x.ty.rust(t.t)}>::of(Vec::new())`, t };
    return { c: `Arr::<${x.ty.rust(t.t)}>::of(vec![unset(); ${x.num(a[0])} as usize])`, t };
  }
  if (n === 'Error') return a.length ? x.ex(a[0]) : { c: 's("error")', t: STR };
  return null;
}

/** A member of an array, a map, a text ...: with `call` it is called. */
export function libProp(x: Fn, r: R, n: string, at: ts.Node, call?: ts.CallExpression, want?: T): R | null {
  const a = call?.arguments ?? [];
  const t = r.t;
  const num = (i: number): string => x.num(a[i]);
  const on = (i: number): string => (i < a.length ? `Some(${x.num(a[i])})` : 'None');
  const c = r.c;
  if (!call) {
    if (n === 'length' && (t.k === 'arr' || t.k === 'tarr' || t.k === 'str')) return { c: `${c}.len()`, t: NUM };
    if (n === 'size' && (t.k === 'map' || t.k === 'set')) return { c: `${c}.size()`, t: NUM };
    if (n === 'byteLength' && t.k === 'tarr') return { c: `${c}.bytes()`, t: NUM };
    return null;
  }
  if (t.k === 'arr') {
    const el = t.t;
    const args = [el, NUM];
    switch (n) {
      case 'filter': {
        // a filter that is a type guard gives another type: `(x): x is Unit => !!x`
        const f = x.closure(a[0], [...args, t], BOOL);
        const nt = x.ty.conv(x.c.getTypeAtLocation(call), 'filter');
        if (el.k === 'opt' && nt.k === 'arr' && nt.t.k !== 'opt') return { c: `${c}.filter3(${f.c}).map(|x, _| x.v())`, t: arr(el.t) };
        return { c: `${c}.filter3(${f.c})`, t };
      }
      case 'some': case 'every': return { c: `${c}.${n}(${x.closure(a[0], args, BOOL).c})`, t: BOOL };
      case 'find': return { c: `${c}.find(${x.closure(a[0], args, BOOL).c})${el.k === 'opt' ? '.flatten()' : ''}`, t: opt(el) };
      case 'findIndex': return { c: `${c}.find_index(${x.closure(a[0], args, BOOL).c})`, t: NUM };
      case 'forEach': return { c: `${c}.for_each(${x.closure(a[0], args, VOID).c})`, t: VOID };
      case 'map': {
        const w = want && bare(want);
        const f = x.closure(a[0], args, w?.k === 'arr' && w.t.k !== 'any' && w.t.k !== 'never' ? w.t : undefined);
        return { c: `${c}.map(${f.c})`, t: arr(f.t) };
      }
      case 'flatMap': {
        const w = want && bare(want);
        const f = x.closure(a[0], args, w?.k === 'arr' && w.t.k !== 'any' && w.t.k !== 'never' && x.c.getTypeAtLocation(a[0]).getCallSignatures().every((s) => x.c.isArrayType(s.getReturnType())) ? w : undefined);
        if (f.t.k !== 'arr') return x.g.err(call, `flatMap gives ${x.ty.key(f.t)}`);
        return { c: `${c}.flat_map(${f.c})`, t: f.t };
      }
      case 'reduce': {
        if (a.length < 2) { const f = x.closure(a[0], [el, el, NUM], el); return { c: `${c}.reduce1(${f.c})`, t: el }; }
        const ct = x.ty.conv(x.c.getTypeAtLocation(call), 'reduce');
        let i = x.ex(a[1], ct.k === 'any' ? undefined : ct);
        if (i.t.k === 'nul' || ct.k === 'opt') i = { c: x.fit(i, ct), t: ct };
        const f = x.closure(a[0], [i.t, el, NUM], i.t);
        return { c: `${c}.reduce(${f.c}, ${i.c})`, t: i.t };
      }
      case 'sort': {
        if (!a.length) return el.k === 'str' ? { c: `${c}.sort_plain()`, t } : null;
        return { c: `${c}.sort(${x.closure(a[0], [el, el], NUM).c})`, t };
      }
      case 'push': case 'unshift': {
        let s = '';
        const v = x.g.tmp('a');
        for (const q of n === 'unshift' ? [...a].reverse() : a) {
          if (ts.isSpreadElement(q)) {
            const it = x.items(q.expression, el);
            const st = (it.t as { t: T }).t;
            if (st.k !== 'never' && !x.ty.same(st, el)) { if (x.needs(st, el) && !x.ty.view(st, el)) x.ty.meet(st, el, x.at(call)); else { s += `${v}.${n}_all(${it.c}.map(|x, _| ${x.fit({ c: 'x', t: st }, el)})); `; continue; } }
            s += `${v}.${n}_all(${it.c}); `;
          } else s += `${v}.${n}(${x.exAs(q, el)}); `;
        }
        if (a.length === 1 && !ts.isSpreadElement(a[0])) return { c: `${c}.${n}(${x.exAs(a[0], el)})`, t: NUM };
        return { c: `{ let ${v} = ${c}; ${s}${v}.len() }`, t: NUM };
      }
      case 'pop': case 'shift': return { c: `${c}.${n}()${el.k === 'opt' ? '.flatten()' : ''}`, t: opt(el) };
      case 'slice': return { c: `${c}.slice(${a.length ? num(0) : '0.0'}, ${on(1)})`, t };
      case 'splice': if (a.length === 3 && ts.isSpreadElement(a[2])) return { c: `${c}.splice(${num(0)}, ${on(1)}, ${x.items(a[2].expression, el).c}.v().clone())`, t };
        return { c: `${c}.splice(${num(0)}, ${on(1)}, vec![${a.slice(2).map((q) => (ts.isSpreadElement(q) ? x.g.err(q, 'spread').c : x.exAs(q, el))).join(', ')}])`, t };
      case 'reverse': return { c: `${c}.reverse()`, t };
      case 'concat': return { c: `${c}.concat(${x.exAs(a[0], t)})`, t };
      case 'fill': return { c: `${c}.fill(${x.exAs(a[0], el)})`, t };
      case 'includes': case 'indexOf': case 'lastIndexOf': {
        const f = n === 'includes' ? 'includes' : n === 'indexOf' ? 'index_of' : 'last_index_of';
        const v = x.exRaw(a[0], true);
        const res = n === 'includes' ? BOOL : NUM;
        if (v.t.k === 'opt' && el.k !== 'opt') return { c: `${v.c}.map_or(${n === 'includes' ? 'false' : '-1.0'}, |x__| ${c}.${f}(${x.fit({ c: 'x__', t: v.t.t }, el)}))`, t: res };
        return { c: `${c}.${f}(${x.fit(v, el)})`, t: res };
      }
      case 'join': { const by = a.length ? x.exAs(a[0], STR) : 's(",")'; return el.k === 'str' ? { c: `${c}.join(${by})`, t: STR } : { c: `${c}.map(|x, _| s(&${x.shown({ c: 'x', t: el })}.to_string())).join(${by})`, t: STR }; }
      case 'flat': return el.k === 'arr' ? { c: `${c}.flat()`, t: el } : null;
      case 'values': return r;
      case 'keys': return { c: `count(${c}.len(), |_, i| i)`, t: arr(NUM) };
      case 'entries': return x.pairs(`each(${c}).enumerate().map(|(i, x)| (i as f64, x))`, NUM, el);
      case 'at': return { c: `{ let l__ = ${c}; let i__ = ${num(0)}; l__.get(if i__ < 0.0 { l__.len() + i__ } else { i__ }) }`, t: opt(el) };
    }
    return null;
  }
  if (t.k === 'tarr') {
    switch (n) {
      case 'sort': return { c: `Tarr::<${t.n}>::from_arr(${c}.to_arr().sort(${x.closure(a[0], [NUM, NUM], NUM).c}))`, t };
      case 'fill': return { c: `${c}.fill(${num(0)}, ${on(1)}, ${on(2)})`, t };
      case 'set': { const v = x.ex(a[0]); return { c: `${c}.${v.t.k === 'arr' ? 'set_arr' : 'set_all'}(${v.c}, ${on(1)})`, t: VOID }; }
      case 'slice': return { c: `${c}.slice(${on(0)}, ${on(1)})`, t };
      case 'subarray': return { c: `${c}.subarray(${a.length ? num(0) : '0.0'}, ${on(1)})`, t };
      case 'some': case 'every': return { c: `${c}.${n}(${x.closure(a[0], [NUM, NUM], BOOL).c})`, t: BOOL };
      case 'findIndex': return { c: `${c}.find_index(${x.closure(a[0], [NUM, NUM], BOOL).c})`, t: NUM };
      case 'forEach': return { c: `${c}.for_each(${x.closure(a[0], [NUM, NUM], VOID).c})`, t: VOID };
      case 'map': return { c: `${c}.map(${x.closure(a[0], [NUM, NUM], NUM).c})`, t };
      case 'reduce': { const f = x.closure(a[0], [NUM, NUM, NUM], NUM); return { c: `${c}.reduce(${f.c}, ${num(1)})`, t: NUM }; }
    }
    return null;
  }
  if (t.k === 'map') {
    const key = (): string => { const v = x.exRaw(a[0], true); return x.fit(v, t.a); };
    switch (n) {
      case 'get': return { c: `${c}.get(${key()})${t.b.k === 'opt' ? '.flatten()' : ''}`, t: opt(t.b) };
      case 'has': return { c: `${c}.has(${key()})`, t: BOOL };
      case 'delete': return { c: `${c}.delete(${key()})`, t: BOOL };
      case 'set': return { c: `${c}.set(${key()}, ${x.exAs(a[1], t.b)})`, t };
      case 'clear': return { c: `${c}.clear()`, t: VOID };
      case 'keys': return { c: `${c}.keys()`, t: arr(t.a) };
      case 'values': return { c: `${c}.values()`, t: arr(t.b) };
      case 'entries': return x.pairs(`${c}.walk()`, t.a, t.b);
      case 'forEach': return { c: `${c}.for_each(${x.closure(a[0], [t.b, t.a], VOID).c})`, t: VOID };
    }
    return null;
  }
  if (t.k === 'set') {
    const key = (): string => x.fit(x.exRaw(a[0], true), t.a);
    switch (n) {
      case 'has': return { c: `${c}.has(${key()})`, t: BOOL };
      case 'delete': return { c: `${c}.delete(${key()})`, t: BOOL };
      case 'add': if (ts.isNonNullExpression(a[0])) {
        // (`set.add(f(x)!)` with nothing there adds `undefined`, which nobody ever asks for)
        const v = x.exRaw(a[0].expression, true);
        if (v.t.k === 'opt' && t.a.k !== 'opt') return { c: `{ let s__ = ${c}; if let Some(k__) = ${v.c} { s__.add(${x.fit({ c: 'k__', t: v.t.t }, t.a)}); } s__ }`, t };
      }
        return { c: `${c}.add(${key()})`, t };
      case 'clear': return { c: `${c}.clear()`, t: VOID };
      case 'keys': case 'values': return { c: `${c}.keys()`, t: arr(t.a) };
      case 'forEach': return { c: `${c}.keys().for_each(${x.closure(a[0], [t.a, NUM], VOID).c})`, t: VOID };
    }
    return null;
  }
  if (t.k === 'str') {
    switch (n) {
      case 'charCodeAt': return { c: `${c}.code_at(${num(0)})`, t: NUM };
      case 'padStart': if (a.length !== 2 || !ts.isStringLiteral(a[1]) || a[1].text.length !== 1) break; return { c: `${c}.pad_start(${num(0)}, ${x.exAs(a[1], STR)})`, t: STR };
      case 'indexOf': if (a.length === 1) return { c: `${c}.index_of(${x.exAs(a[0], STR)})`, t: NUM }; break;
      case 'startsWith': return { c: `${c}.starts_with(${x.exAs(a[0], STR)})`, t: BOOL };
      case 'endsWith': return { c: `${c}.ends_with(${x.exAs(a[0], STR)})`, t: BOOL };
      case 'includes': return { c: `${c}.includes(${x.exAs(a[0], STR)})`, t: BOOL };
      case 'slice': return { c: `${c}.slice(${num(0)}, ${on(1)})`, t: STR };
      case 'split': return { c: `${c}.split(${x.exAs(a[0], STR)})`, t: arr(STR) };
      case 'replace': {
        const re = x.ex(a[0]);
        if (re.t.k === 'str') return { c: `${c}.replace_once(${re.c}, ${x.exAs(a[1], STR)})`, t: STR };
        if (re.t.k !== 're') return null;
        if (x.c.getTypeAtLocation(a[1]).flags & ts.TypeFlags.StringLike) return { c: `re::replace(${re.c}, ${c}, |_, _| ${x.exAs(a[1], STR)})`, t: STR };
        return { c: `re::replace(${re.c}, ${c}, ${x.closure(a[1], [STR, STR], STR).c})`, t: STR };
      }
      case 'toUpperCase': return { c: `${c}.upper()`, t: STR };
      case 'localeCompare': return { c: `${c}.locale(${x.exAs(a[0], STR)})`, t: NUM };
    }
    return null;
  }
  if (t.k === 're') {
    if (n === 'test') return { c: `re::test(${c}, ${x.exAs(a[0], STR)})`, t: BOOL };
    if (n === 'exec') return { c: `re::exec(${c}, ${x.exAs(a[0], STR)})`, t: opt(arr(STR)) };
  }
  if (t.k === 'num' && n === 'toString' && a.length === 1 && a[0].getText() === '16') return { c: `s(&num::to_hex(${c}))`, t: STR };
  if (t.k === 'num' && n === 'toFixed') return { c: `s(&num::to_fixed(${c}, ${a.length ? num(0) : '0.0'}))`, t: STR };
  void at;
  return null;
}
