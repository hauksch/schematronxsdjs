// ==================== XPath parser ====================
// Recursive-descent parser producing an AST. Implements the full XPath 1.0
// grammar plus pragmatic XPath 2.0 extensions found in real Schematron files:
// if/then/else, some/every ... satisfies, for ... return, sequences (a, b),
// range `to`, `castable as`/`cast as`, comparison keywords eq/ne/lt/..., and
// XPath 3 style function-call / parenthesized path steps.

(function (NS) {
  'use strict';

  const Lexer = NS.XPathLexer;
  const { XPathSyntaxError, AXIS_NAMES, NODE_TYPE_TESTS } = Lexer;

  const KEYWORD_STOP = new Set([
    'then', 'else', 'return', 'satisfies', 'in', 'to', 'castable', 'instance',
    'treat', 'intersect', 'except', 'union',
  ]);

  const describe = (t) => !t || t.k === 'eof' ? 'end of expression'
    : t.k === 'lit' ? `string "${t.v}"` : t.k === 'num' ? `number ${t.v}` : `'${t.v}'`;

  class Parser {
    constructor(expr) {
      this.expr = expr;
      this.tokens = Lexer.tokenize(expr);
      this.i = 0;
      this.depth = 0;
    }

    fail(msg, token) {
      const t = token || this.tok();
      throw new XPathSyntaxError(msg, this.expr, t && typeof t.pos === 'number' ? t.pos : -1);
    }

    tok(offset) { return this.tokens[Math.min(this.i + (offset || 0), this.tokens.length - 1)]; }
    /** Consume the current token and return it. */
    next() { const t = this.tokens[this.i]; this.i = Math.min(this.i + 1, this.tokens.length - 1); return t; }
    isOp(v, offset) { const t = this.tok(offset); return t.k === 'op' && t.v === v; }

    /** Infix keyword (appears after an operand): and, or, eq, lt, then, ... */
    isKw(v, offset) {
      const t = this.tok(offset);
      return t.k === 'name' && t.v === v && t.afterOperator === false;
    }

    /** Expression-starting keyword (operand position): if, some, every, for. */
    expectStartKw(v) {
      const t = this.tok();
      if (!(t.k === 'name' && t.v === v && t.afterOperator === true)) {
        this.fail(`expected keyword '${v}' but found '${describe(t)}'`);
      }
      return this.next();
    }

    eatOp(v) { if (this.isOp(v)) { this.next(); return true; } return false; }
    eatKw(v) { if (this.isKw(v)) { this.next(); return true; } return false; }
    expectOp(v) { if (!this.eatOp(v)) this.fail(`expected '${v}' but found '${describe(this.tok())}'`); }
    expectKw(v) { if (!this.eatKw(v)) this.fail(`expected keyword '${v}' but found '${describe(this.tok())}'`); }

    // ---- expression levels (loosest to tightest) ----

    parseExpr() { return this.parseExprSingle(); }

    parseExprSingle() {
      const t = this.tok();
      if (t.k === 'name' && t.afterOperator) {
        if (t.v === 'if') return this.parseIf();
        if (t.v === 'some' || t.v === 'every') return this.parseQuantified(t.v);
        if (t.v === 'for') return this.parseFor();
      }
      return this.parseOr();
    }

    // precedence levels, tightest -> loosest (all left-associative); each
    // level builds on the previous one
    parseOr() {
      return this.binary(this.parseAnd(), [['or']], (op, l, r) => ({ t: 'or', l, r }), this.parseAnd);
    }

    parseAnd() {
      return this.binary(this.parseEquality(), [['and']], (op, l, r) => ({ t: 'and', l, r }), this.parseEquality);
    }

    parseEquality() {
      const cmp = (op, l, r) => ({ t: 'cmp', op, l, r });
      return this.binary(this.parseRelational(), [['=', '!=', 'eq', 'ne']], cmp, this.parseRelational);
    }

    parseRelational() {
      const cmp = (op, l, r) => ({ t: 'cmp', op, l, r });
      const arith = (op, l, r) => ({ t: 'arith', op, l, r });
      return this.binary(
        this.binary(this.parseAdditive(), [['<', '<=', '>', '>=', 'lt', 'le', 'gt', 'ge']], cmp, this.parseAdditive),
        [['=', '!=', 'eq', 'ne']], cmp, this.parseRelational);
    }

    parseAdditive() {
      const arith = (op, l, r) => ({ t: 'arith', op, l, r });
      return this.binary(this.parseMultiplicative(), [['+', '-']], arith, this.parseMultiplicative);
    }

    parseMultiplicative() {
      const arith = (op, l, r) => ({ t: 'arith', op, l, r });
      return this.binary(this.parseUnary(), [['*'], ['div', 'mod']], arith, this.parseUnary);
    }

    /** Generic infix loop: left (binop operand)* with left-associativity. */
    binary(left, ops, make, operandFn) {
      if (++this.depth > 512) {
        this.fail('XPath expression nesting exceeds 512 levels');
      }
      try {
        return this._binary(left, ops, make, operandFn);
      } finally {
        this.depth--;
      }
    }

    _binary(left, ops, make, operandFn) {
      const allOps = ops.flat();
      for (;;) {
        const t = this.tok();
        const isOpMatch = allOps.includes(t.v) &&
          (t.k === 'op' ? t.v !== '*' || t.afterOperator === false : t.afterOperator === false);
        if (!isOpMatch) return left;
        this.next();
        left = make(t.v, left, operandFn.call(this));
      }
    }

    parseMultiplicative() {
      let l = this.parseUnary();
      return this.binary(l, [['*'], ['div', 'mod']], (op, a, b) => ({ t: 'arith', op, l: a, r: b }), this.parseUnary);
    }

    parseIf() {
      this.expectStartKw('if');
      this.expectOp('(');
      const cond = this.parseExpr();
      this.expectOp(')');
      this.expectKw('then');
      const then = this.parseExprSingle();
      this.expectKw('else');
      return { t: 'if', cond, then, else: this.parseExprSingle() };
    }

    parseQuantified(kind) {
      this.next(); // consume some/every (verified by caller)
      const bindings = [];
      for (;;) {
        this.expectOp('$');
        const nameT = this.next();
        if (nameT.k !== 'name') this.fail('expected variable name after $');
        this.expectKw('in');
        bindings.push({ name: nameT.v, expr: this.parseExprSingle() });
        if (!this.eatOp(',')) break;
      }
      this.expectKw('satisfies');
      return { t: 'quant', kind, bindings, test: this.parseExprSingle() };
    }

    parseFor() {
      this.expectStartKw('for');
      const bindings = [];
      for (;;) {
        this.expectOp('$');
        const nameT = this.next();
        if (nameT.k !== 'name') this.fail('expected variable name after $');
        this.expectKw('in');
        bindings.push({ name: nameT.v, expr: this.parseExprSingle() });
        if (!this.eatOp(',')) break;
      }
      this.expectKw('return');
      return { t: 'for', bindings, ret: this.parseExprSingle() };
    }

    parseUnary() {
      if (this.isOp('-')) { this.next(); return { t: 'neg', e: this.parseUnary() }; }
      return this.parseUnion();
    }

    parseUnion() {
      let l = this.parseRange();
      for (;;) {
        const t = this.tok();
        if (t.k === 'op' && t.v === '|') { this.next(); l = { t: 'union', l, r: this.parseRange() }; continue; }
        if (t.k === 'name' && t.afterOperator === false) {
          if (t.v === 'union') { this.next(); l = { t: 'union', l, r: this.parseRange() }; continue; }
          if (t.v === 'intersect' || t.v === 'except') this.fail(`XPath 2.0 '${t.v}' operator is not supported`);
          if (t.v === 'instance' || t.v === 'treat') this.fail(`XPath 2.0 '${t.v} ...' expressions are not supported`);
        }
        return l;
      }
    }

    /** XPath 2.0 range operator: castable ('to' castable)? */
    parseRange() {
      let l = this.parseCastable();
      if (this.isKw('to')) { this.next(); l = { t: 'range', l, r: this.parseCastable() }; }
      return l;
    }

    /** 'castable as' / 'cast as' type checks */
    parseCastable() {
      let l = this.parsePath();
      for (;;) {
        const t = this.tok();
        if (!(t.k === 'name' && t.afterOperator === false && (t.v === 'castable' || t.v === 'cast'))) return l;
        this.next();
        this.expectKw('as');
        const typeT = this.next();
        if (typeT.k !== 'name') this.fail('expected type name after as');
        if (typeT.v === '*') this.fail('wildcard types are not supported here');
        l = t.v === 'castable' ? { t: 'castable', e: l, typeName: typeT.v } : { t: 'cast', e: l, typeName: typeT.v };
      }
    }

    // ---- paths ----

    startsPrimary() {
      const t = this.tok();
      return t.k === 'lit' || t.k === 'num' || (t.k === 'op' && (t.v === '$' || t.v === '('));
    }

    parsePath() {
      const t = this.tok();

      // absolute location path
      if (t.k === 'op' && (t.v === '/' || t.v === '//')) {
        this.next();
        let steps = t.v === '//' ? [{ axis: 'descendant-or-self', test: { kind: 'type', type: 'node' }, preds: [] }] : [];
        if (this.tok().k === 'eof' || this.isOp(',') || this.isOp(')') || this.isOp(']')) {
          return { t: 'path', start: { kind: 'root' }, steps };
        }
        return { t: 'path', start: { kind: 'root' }, steps: steps.concat(this.parseRelativeSteps()) };
      }

      // filter expression (primary + predicates) possibly followed by steps
      if (this.startsPrimary() || (this.tok().k === 'name' && !this.isNodeTypeAt(0) && this.isOp('(', 1))) {
        const primary = this.parsePrimary();
        const preds = this.parsePredicates();
        let steps = [];
        if (this.isOp('/')) { this.next(); steps = this.parseRelativeSteps(); }
        else if (this.isOp('//')) {
          this.next();
          steps = [{ axis: 'descendant-or-self', test: { kind: 'type', type: 'node' }, preds: [] }].concat(this.parseRelativeSteps());
        }
        return { t: 'path', start: { kind: 'expr', e: primary }, steps, preds };
      }

      // relative location path
      return { t: 'path', start: { kind: 'self' }, steps: this.parseRelativeSteps() };
    }

    isNodeTypeAt(offset) {
      const t = this.tok(offset);
      return t.k === 'name' && NODE_TYPE_TESTS.has(t.v) && this.isOp('(', offset + 1);
    }

    parseRelativeSteps() {
      const steps = [this.parseStep()];
      while (this.isOp('/') || this.isOp('//')) {
        if (this.next().v === '//') {
          steps.push({ axis: 'descendant-or-self', test: { kind: 'type', type: 'node' }, preds: [] });
        }
        steps.push(this.parseStep());
      }
      return steps;
    }

    parsePredicates() {
      const preds = [];
      while (this.isOp('[')) {
        this.next();
        preds.push(this.parseExpr());
        this.expectOp(']');
      }
      return preds;
    }

    parseStep() {
      const t = this.tok();

      // abbreviations
      if (t.k === 'op' && t.v === '.') { this.next(); return { axis: 'self', test: { kind: 'type', type: 'node' }, preds: this.parsePredicates() }; }
      if (t.k === 'op' && t.v === '..') { this.next(); return { axis: 'parent', test: { kind: 'type', type: 'node' }, preds: this.parsePredicates() }; }

      let axis = 'child';
      if (t.k === 'op' && t.v === '@') { this.next(); axis = 'attribute'; }
      else if (t.k === 'name' && this.isOp('::', 1)) {
        if (!AXIS_NAMES.has(t.v)) this.fail(`unknown axis '${t.v}'`);
        if (t.v === 'namespace') this.fail("the 'namespace' axis is not supported");
        axis = t.v;
        this.next();
        this.next();
      }

      // XPath 3 style parenthesized-expression step: //(a|b)/child
      const tt = this.tok();
      if (tt.k === 'op' && tt.v === '(') {
        this.next();
        const expr = this.parseExpr();
        this.expectOp(')');
        return { axis: 'exprStep', expr, preds: this.parsePredicates() };
      }

      // XPath 3 style function-call step: Note[1]/tokenize(. , '#')[last()]
      if (tt.k === 'name' && this.isOp('(', 1) && !NODE_TYPE_TESTS.has(tt.v)) {
        const call = this.parsePrimary();
        return { axis: 'function', call, preds: this.parsePredicates() };
      }

      // node test
      let test;
      const nt = this.tok();
      if (nt.k === 'op' && nt.v === '*') {
        this.next();
        if (this.isOp(':', 0) && this.tok(1).k === 'name') { // *:local
          this.next();
          test = { kind: 'name', prefix: '*', local: this.next().v };
        } else test = { kind: 'wildcard' };
      } else if (this.isNodeTypeAt(0)) {
        const type = this.next().v;
        this.expectOp('(');
        let piName = null;
        if (type === 'processing-instruction' && this.tok().k === 'lit') piName = this.next().v;
        this.expectOp(')');
        test = { kind: 'type', type, name: piName };
      } else if (nt.k === 'name') {
        if (nt.v.endsWith(':') && this.isOp('*', 1)) { // prefix:*
          this.next(); this.next();
          test = { kind: 'prefixWildcard', prefix: nt.v.slice(0, -1) };
        } else if (nt.v.includes(':')) {
          const colon = nt.v.indexOf(':');
          if (nt.v.endsWith(':')) this.fail(`malformed name test '${nt.v}'`);
          this.next();
          test = { kind: 'name', prefix: nt.v.slice(0, colon), local: nt.v.slice(colon + 1) };
        } else {
          this.next();
          test = { kind: 'name', prefix: null, local: nt.v };
        }
      } else {
        this.fail(`expected a node test but found '${describe(nt)}'`);
      }

      return { axis, test, preds: this.parsePredicates() };
    }

    // ---- primaries ----

    parsePrimary() {
      const t = this.tok();
      if (t.k === 'lit') { this.next(); return { t: 'lit', v: t.v }; }
      if (t.k === 'num') { this.next(); return { t: 'num', v: t.v }; }
      if (t.k === 'op' && t.v === '$') {
        this.next();
        const nameT = this.next();
        if (nameT.k !== 'name') this.fail('expected variable name after $');
        if (nameT.v.includes(':')) this.fail(`namespace-prefixed variables are not supported: $${nameT.v}`);
        return { t: 'var', name: nameT.v };
      }
      if (t.k === 'op' && t.v === '(') {
        this.next();
        if (this.eatOp(')')) return { t: 'seq', items: [] };
        const items = [this.parseExpr()];
        while (this.eatOp(',')) items.push(this.parseExpr());
        this.expectOp(')');
        return items.length === 1 ? items[0] : { t: 'seq', items };
      }
      if (t.k === 'name' && this.isOp('(', 1)) {
        const name = this.next().v;
        this.next(); // '('
        const args = [];
        if (!this.isOp(')')) {
          args.push(this.parseExpr());
          while (this.eatOp(',')) args.push(this.parseExpr());
        }
        this.expectOp(')');
        return { t: 'call', name, args };
      }
      this.fail(`unexpected '${describe(t)}'`);
    }

    // ---- entry ----

    static parse(expr) {
      if (typeof expr !== 'string') throw new TypeError('XPath expression must be a string');
      const p = new Parser(expr);
      let ast;
      try {
        ast = p.parseExpr();
      } catch (e) {
        if (e instanceof RangeError) {
          throw new XPathSyntaxError('XPath expression too deeply nested', expr, -1);
        }
        throw e;
      }
      if (p.tok().k !== 'eof') p.fail(`unexpected trailing content '${describe(p.tok())}'`);
      return ast;
    }
  }

  NS.XPathParser = {
    parse(expr) { return Parser.parse(expr); },
    XPathSyntaxError,
  };
})(NS);
