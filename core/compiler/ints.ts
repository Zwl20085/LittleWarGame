// Which numbers are whole: variables, parameters, fields and results that nothing but a whole number ever reaches. They are counted in i64,
// so that an index needs no way back from f64. All start as whole, and what contradicts it falls out until nothing changes.
import ts from 'typescript';
import { SRC } from './types';

const K = ts.SyntaxKind;
type Key = ts.Symbol | ts.Node | string;
type FnLike = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration | ts.ConstructorDeclaration | ts.GetAccessorDeclaration;
const isFn = (n: ts.Node): n is FnLike => ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n) || ts.isGetAccessorDeclaration(n);
const WHOLE_ARRAYS = new Set(['Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array']);
const ARRAYS = /^(Array|ReadonlyArray|Map|ReadonlyMap|Set|ReadonlySet|(Int|Uint|Float)\d+(Clamped)?Array)$/;
export const strip = (e: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e) ? strip(e.expression) : e);

export class Ints {
  private readonly defs = new Map<Key, ts.Expression[]>();
  private readonly not = new Set<Key>();
  private readonly memo = new Map<ts.Expression, boolean>();
  private done = false;

  /** `foreign`: names of fields that come from the data files. */
  constructor(private readonly c: ts.TypeChecker, files: readonly ts.SourceFile[], foreign: ReadonlySet<string>) {
    foreign.forEach((n) => this.not.add(`.${n}`));
    const asked = (n: ts.Node): void => { if ((ts.isMethodSignature(n) || ts.isPropertySignature(n)) && ts.isIdentifier(n.name)) this.declared.add(n.name.text); ts.forEachChild(n, asked); };
    files.forEach(asked);
    files.forEach((f) => this.walk(f));
    for (let more = true; more;) {
      more = false;
      for (const [k, l] of this.defs) if (!this.not.has(k) && !l.every((e) => this.whole(e))) { this.not.add(k); more = true; }
    }
    this.done = true;
  }

  private sym(n: ts.Node): ts.Symbol | undefined {
    let s = ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n ? this.c.getShorthandAssignmentValueSymbol(n.parent) : this.c.getSymbolAtLocation(n);
    if (s && s.flags & ts.SymbolFlags.Alias) s = this.c.getAliasedSymbol(s);
    return s;
  }
  private isNumber(n: ts.Node): boolean { return !!(this.c.getTypeAtLocation(n).flags & ts.TypeFlags.NumberLike); }
  private def(k: Key | undefined, e: ts.Expression | null): void {
    if (!k) return;
    if (!e) { this.not.add(k); return; }
    const l = this.defs.get(k);
    if (l) l.push(e); else this.defs.set(k, [e]);
  }
  /** The function a name stands for, if it can be called by that name only. */
  private fnOf(s: ts.Symbol | undefined): FnLike | null {
    const d = s?.valueDeclaration;
    if (!d) return null;
    if (isFn(d)) return d;
    if (ts.isVariableDeclaration(d) && d.initializer && ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) { const i = strip(d.initializer); if (isFn(i)) return i; }
    return null;
  }
  private open(d: FnLike): void { d.parameters.forEach((p) => this.def(ts.isIdentifier(p.name) ? this.sym(p.name) : undefined, null)); }

  private target(e: ts.Expression, v: ts.Expression | null): void {
    const x = strip(e);
    if (ts.isIdentifier(x)) this.def(this.sym(x), v);
    else if (ts.isPropertyAccessExpression(x)) { const d = this.classField(x.name); this.def(d ?? `.${x.name.text}`, v); if (!d && this.isNumber(x)) this.def(`=${x.name.text}`, v); }
    else if (ts.isArrayLiteralExpression(x)) x.elements.forEach((q) => this.target(q, null));
    else if (ts.isObjectLiteralExpression(x)) x.properties.forEach((p) => { if (ts.isShorthandPropertyAssignment(p)) this.def(this.sym(p.name), null); else if (ts.isPropertyAssignment(p)) this.target(p.initializer, null); });
  }
  private args(d: ts.SignatureDeclaration | undefined, given: readonly ts.Expression[]): void {
    d?.parameters.forEach((p, i) => {
      if (!ts.isIdentifier(p.name)) return;
      const a = given[i];
      if (p.dotDotDotToken || given.slice(0, i + 1).some(ts.isSpreadElement)) this.def(this.sym(p.name), null);
      else if (a) this.def(this.sym(p.name), a);
      else if (!p.initializer) this.def(this.sym(p.name), null);
    });
  }

  private walk(n: ts.Node): void {
    if (ts.isTypeNode(n)) return;
    if (ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n)) {
      if (ts.isIdentifier(n.name)) {
        const s = this.sym(n.name);
        const each = ts.isVariableDeclaration(n) && ts.isForOfStatement(n.parent.parent) ? this.c.getTypeAtLocation(n.parent.parent.expression).symbol?.name : null;
        if (ts.isBindingElement(n) || !this.isNumber(n.name) || ts.isParameter(n) && (n.questionToken || n.dotDotDotToken) || each !== null && !WHOLE_ARRAYS.has(each ?? '')) this.def(s, null);
        else if (n.initializer) this.def(s, n.initializer);
        else if (s && !this.defs.has(s)) this.defs.set(s, []);
        if (ts.isParameter(n) && n.modifiers?.length && s) this.def(n, n.name);
      }
    } else if (ts.isBinaryExpression(n) && n.operatorToken.kind >= K.FirstAssignment && n.operatorToken.kind <= K.LastAssignment) {
      const o = n.operatorToken.kind;
      if (o === K.EqualsToken) this.target(n.left, n.right);
      else if (o === K.PlusEqualsToken || o === K.MinusEqualsToken || o === K.AsteriskEqualsToken || o === K.PercentEqualsToken) this.target(n.left, n.right);
      else if (o === K.SlashEqualsToken || o === K.AsteriskAsteriskEqualsToken || o === K.QuestionQuestionEqualsToken || o === K.BarBarEqualsToken || o === K.AmpersandAmpersandEqualsToken) this.target(n.left, null);
    } else if (ts.isPropertyAssignment(n)) { if (!this.key(n.name)) return this.walk(n.initializer); this.def(this.key(n.name)!, n.initializer); }
    else if (ts.isShorthandPropertyAssignment(n)) this.def(`.${n.name.text}`, n.name);
    else if (ts.isPropertyDeclaration(n)) { if (n.initializer) this.def(n, n.initializer); else if (!this.defs.has(n)) this.defs.set(n, []); }
    else if (ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n)) this.def(this.key(n.name) ?? undefined, null);
    if (ts.isNewExpression(n) || ts.isCallExpression(n)) {
      const d = this.c.getResolvedSignature(n)?.declaration;
      if (d && isFn(d)) this.args(d, n.arguments ?? []);
    }
    if (ts.isReturnStatement(n) && n.expression) { let f: ts.Node = n; while (!isFn(f)) f = f.parent; this.def(f, n.expression); }
    if (ts.isArrowFunction(n) && !ts.isBlock(n.body)) this.def(n, n.body);
    if (isFn(n)) {
      // (a function that is handed on is called with who knows what: only one under a name of its own that is never more than called)
      const own = ts.isFunctionDeclaration(n) || ts.isConstructorDeclaration(n) || ts.isMethodDeclaration(n) && ts.isClassDeclaration(n.parent) && !n.parent.heritageClauses || ts.isArrowFunction(n) && ts.isVariableDeclaration(n.parent) && !!(ts.getCombinedNodeFlags(n.parent) & ts.NodeFlags.Const);
      if (!own) this.open(n);
      if (ts.isMethodDeclaration(n) && ts.isIdentifier(n.name) && this.declared.has(n.name.text)) this.open(n);
    }
    if (ts.isIdentifier(n) && !ts.isShorthandPropertyAssignment(n.parent)) this.use(n);
    else if (ts.isIdentifier(n)) { const d = this.fnOf(this.sym(n)); if (d) this.open(d); }
    ts.forEachChild(n, (x) => this.walk(x));
  }
  /** The declaration of a field of a class: known by itself, others by their name alone, as an object may pass from one interface to another. */
  private classField(n: ts.Node): ts.Node | null { const d = this.c.getSymbolAtLocation(n)?.valueDeclaration; return d && (ts.isPropertyDeclaration(d) || ts.isParameter(d)) ? d : null; }
  /** Names of the methods that an interface asks for. */
  private readonly declared = new Set<string>();
  private key(n: ts.PropertyName): string | null { return ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNumericLiteral(n) ? `.${n.text}` : null; }
  private use(n: ts.Identifier): void {
    const p = n.parent;
    if (ts.isImportSpecifier(p) || ts.isExportSpecifier(p) || (p as ts.NamedDeclaration).name === n && !ts.isPropertyAccessExpression(p)) return;
    const d = this.fnOf(this.sym(n));
    if (!d) return;
    let q: ts.Node = ts.isPropertyAccessExpression(p) && p.name === n ? p : n;
    while (ts.isParenthesizedExpression(q.parent) || ts.isNonNullExpression(q.parent)) q = q.parent;
    if (!((ts.isCallExpression(q.parent) || ts.isNewExpression(q.parent)) && q.parent.expression === q)) this.open(d);
  }

  /** Is this a variable (no parameter) that holds whole numbers only? */
  kept(s: ts.Symbol): boolean { const d = s.valueDeclaration; return !!d && ts.isVariableDeclaration(d) && this.defs.has(s) && !this.not.has(s); }

  /** The typed array of whole numbers, if `e` is one. */
  private wholes(e: ts.Expression): boolean { const t = this.c.getTypeAtLocation(e); return !t.isUnion() && WHOLE_ARRAYS.has(t.symbol?.name ?? ''); }

  whole(e: ts.Expression): boolean {
    if (!this.done) return this.look(e);
    let r = this.memo.get(e);
    if (r === undefined) this.memo.set(e, (r = this.look(e)));
    return r;
  }
  private look(e: ts.Expression): boolean {
    if (ts.isAsExpression(e) || ts.isNonNullExpression(e)) return this.isNumber(e.expression) && this.whole(e.expression);
    if (ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression(e)) return this.whole(e.expression);
    if (ts.isNumericLiteral(e)) { const v = Number(e.text.replace(/_/g, '')); return Number.isInteger(v) && v < 2 ** 53; }
    if (ts.isIdentifier(e)) {
      const s = this.sym(e);
      if (!s || !this.isNumber(e)) return false;
      const d = s.valueDeclaration;
      return !!d && (ts.isVariableDeclaration(d) || ts.isParameter(d)) && this.defs.has(s) && !this.not.has(s);
    }
    if (ts.isPrefixUnaryExpression(e)) {
      if (e.operator === K.MinusToken) return ts.isNumericLiteral(e.operand) && Number(e.operand.text) !== 0 && this.whole(e.operand);
      if (e.operator === K.TildeToken) return true;
      if (e.operator === K.PlusPlusToken || e.operator === K.MinusMinusToken) return this.whole(e.operand);
      return false;
    }
    if (ts.isPostfixUnaryExpression(e)) return this.whole(e.operand);
    if (ts.isConditionalExpression(e)) return this.whole(e.whenTrue) && this.whole(e.whenFalse);
    if (ts.isBinaryExpression(e)) {
      switch (e.operatorToken.kind) {
        case K.PlusToken: case K.MinusToken: case K.AsteriskToken: return this.whole(e.left) && this.whole(e.right);
        case K.PercentToken: return this.whole(e.left) && this.whole(e.right);
        case K.AmpersandToken: case K.BarToken: case K.CaretToken: case K.LessThanLessThanToken: case K.GreaterThanGreaterThanToken: case K.GreaterThanGreaterThanGreaterThanToken: return this.isNumber(e);
        case K.EqualsToken: return this.whole(e.right) && this.isNumber(e.left);
      }
      return false;
    }
    if (ts.isPropertyAccessExpression(e)) {
      if (e.flags & ts.NodeFlags.OptionalChain || !this.isNumber(e)) return false;
      const s = this.sym(e.expression);
      if (s && s.flags & ts.SymbolFlags.Enum) return Number.isInteger(this.c.getConstantValue(e));
      const n = e.name.text;
      const t = this.c.getTypeAtLocation(e.expression);
      if (n === 'length' || n === 'size') { if (t.flags & ts.TypeFlags.StringLike || ARRAYS.test(t.symbol?.name ?? '') || this.c.isTupleType(t)) return true; }
      const p = this.c.getSymbolAtLocation(e.name)?.valueDeclaration;
      if (!p || !p.getSourceFile().fileName.startsWith(`${SRC}sim/`) || !(ts.isPropertySignature(p) || ts.isPropertyDeclaration(p) || ts.isParameter(p) || ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p))) return false;
      if (ts.isPropertyDeclaration(p) || ts.isParameter(p)) return this.defs.has(p) && !this.not.has(p) && !this.not.has(`=${n}`);
      return this.defs.has(`.${n}`) && !this.not.has(`.${n}`);
    }
    if (ts.isElementAccessExpression(e)) return !(e.flags & ts.NodeFlags.OptionalChain) && this.wholes(e.expression);
    if (ts.isCallExpression(e)) {
      if (e.flags & ts.NodeFlags.OptionalChain) return false;
      const f = e.expression;
      if (ts.isPropertyAccessExpression(f) && ts.isIdentifier(f.expression) && f.expression.text === 'Math') {
        const n = f.name.text;
        if (['floor', 'ceil', 'round', 'trunc', 'imul', 'clz32'].includes(n)) return true;
        return ['min', 'max', 'abs'].includes(n) && e.arguments.length > 0 && e.arguments.every((a) => !ts.isSpreadElement(a) && this.whole(a));
      }
      const d = this.c.getResolvedSignature(e)?.declaration;
      return !!d && isFn(d) && this.isNumber(e) && this.defs.has(d) && !this.not.has(d);
    }
    return false;
  }
}
