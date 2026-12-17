// ==================== XPath parser ====================
// Recursive-descent parser producing an AST. Implements the full XPath 1.0
// grammar plus pragmatic XPath 2.0 extensions found in real Schematron files:
//   if (...) then ... else ..., some/every ... in ... satisfies ...,
//   for ... in ... return ..., sequence expressions (a, b, c),
//   comparison operators eq/ne/lt/le/gt/ge, xs:* constructor functions.

(function (NS) {
  'use strict';

  const Lexer = NS.XPathLexer;

  const { XPathSyntaxError, AXIS_NAMES, NODE_TYPE_TESTS } = Lexer;

  const KEYWORD_STOP = new Set([
    'then', 'else', 'return', 'satisfies', 'in', 'to', 'castable', 'instance',
    'treat', 'intersect', 'except', 'union',
  ]);

  class Parser {
    constructor(expr) {
      this.expr = expr;
      this.tokens = Lexer.tokenize(expr);
      this.i = 0;
    }

    fail(msg, token) {
      const t = token || this.tok();
      const pos = t && typeof t.pos === 'number' ? t.pos : -1;
      throw new XPathSyntaxError(msg, this.expr, pos);
    }

    tok(offset) {
      return this.tokens[Math.min(this.i + (offset || 0), this.tokens.length - 1)];
    }

    next() {
      const t = this.tokens[this.i];
      this.i = Math.min(this.i + 1, this.tokens.length - 1);
      return t;
    }

    isOp(v, offset) {
      const t = this.tok(offset);
      return t.k === 'op' && t.v === v;
    }

    /**
     * Infix keywords (and, or, eq, lt, then, ...) appear in operator position,
     * i.e. directly after an operand -> afterOperator === false.
     */
    isKw(v, offset) {
      const t = this.tok(offset);
      return t.k === 'name' && t.v === v && t.afterOperator === false;
    }

    /** Expression-starting keywords (if, some, every, for) appear in operand
     * position -> afterOperator === true. */
    isStartKw(v, offset) {
      const t = this.tok(offset);
      return t.k === 'name' && t.v === v && t.afterOperator === true;
    }

    expectStartKw(v) {
      if (!this.isStartKw(v)) {
        this.fail(`expected keyword '${v}' but found '${describe(this.tok())}'`);
      }
      return this.next();
    }

    isAnyKw(offset) {
      const t = this.tok(offset);
      return t.k === 'name' && t.afterOperator === true && KEYWORD_STOP.has(t.v);
    }

    eatOp(v) {
      if (this.isOp(v)) {
        this.next();
        return true;
      }
      return false;
    }

    eatKw(v) {
      if (this.isKw(v)) {
        this.next();
        return true;
      }
      return false;
    }

    expectOp(v) {
      if (!this.eatOp(v)) this.fail(`expected '${v}' but found '${describe(this.tok())}'`);
    }

    expectKw(v) {
      if (!this.eatKw(v)) this.fail(`expected keyword '${v}' but found '${describe(this.tok())}'`);
    }

    // ------------------------------------------------------------------
    // Expression levels (lowest to highest precedence)
    // ------------------------------------------------------------------

    parseExpr() {
      return this.parseExprSingle();
    }

    parseExprSingle() {
      const t = this.tok();
      if (t.k === 'name' && t.afterOperator) {
        if (t.v === 'if') return this.parseIf();
        if (t.v === 'some' || t.v === 'every') return this.parseQuantified(t.v);
        if (t.v === 'for') return this.parseFor();
      }
      return this.parseOr();
    }

    parseIf() {
      this.expectStartKw('if');
      this.expectOp('(');
      const cond = this.parseExpr();
      this.expectOp(')');
      this.expectKw('then');
      const then = this.parseExprSingle();
      this.expectKw('else');
      const els = this.parseExprSingle();
      return { t: 'if', cond, then, else: els };
    }

    parseQuantified(kind) {
      this.next(); // consume some/every (verified by caller)
      const bindings = [];
      for (;;) {
        this.expectOp('$');
        const nameT = this.next();
        if (nameT.k !== 'name') this.fail('expected variable name after $');
        this.expectKw('in');
        const e = this.parseExprSingle();
        bindings.push({ name: nameT.v, expr: e });
        if (this.eatOp(',')) continue;
        break;
      }
      this.expectKw('satisfies');
      const test = this.parseExprSingle();
      return { t: 'quant', kind, bindings, test };
    }

    parseFor() {
      this.expectStartKw('for');
      const bindings = [];
      for (;;) {
        this.expectOp('$');
        const nameT = this.next();
        if (nameT.k !== 'name') this.fail('expected variable name after $');
        this.expectKw('in');
        const e = this.parseExprSingle();
        bindings.push({ name: nameT.v, expr: e });
        if (this.eatOp(',')) continue;
        break;
      }
      this.expectKw('return');
      const ret = this.parseExprSingle();
      return { t: 'for', bindings, ret };
    }

    parseOr() {
      let l = this.parseAnd();
      while (this.isKw('or')) {
        this.next();
        const r = this.parseAnd();
        l = { t: 'or', l, r };
      }
      return l;
    }

    parseAnd() {
      let l = this.parseEquality();
      while (this.isKw('and')) {
        this.next();
        const r = this.parseEquality();
        l = { t: 'and', l, r };
      }
      return l;
    }

    parseEquality() {
      let l = this.parseRelational();
      for (;;) {
        if (this.isOp('=') || this.isOp('!=') || this.isKw('eq') || this.isKw('ne')) {
          const t = this.next();
          const op = t.k === 'op' ? t.v : t.v;
          const r = this.parseRelational();
          l = { t: 'cmp', op, l, r };
        } else break;
      }
      return l;
    }

    parseRelational() {
      let l = this.parseAdditive();
      for (;;) {
        const t = this.tok();
        if ((t.k === 'op' && (t.v === '<' || t.v === '<=' || t.v === '>' || t.v === '>=')) ||
            (t.k === 'name' && t.afterOperator === false && (t.v === 'lt' || t.v === 'le' || t.v === 'gt' || t.v === 'ge'))) {
          this.next();
          const r = this.parseAdditive();
          l = { t: 'cmp', op: t.v, l, r };
        } else break;
      }
      return l;
    }

    parseAdditive() {
      let l = this.parseMultiplicative();
      for (;;) {
        if (this.isOp('+') || this.isOp('-')) {
          const op = this.next().v;
          const r = this.parseMultiplicative();
          l = { t: 'arith', op, l, r };
        } else break;
      }
      return l;
    }

    parseMultiplicative() {
      let l = this.parseUnary();
      for (;;) {
        const t = this.tok();
        if (t.k === 'op' && t.v === '*' && t.afterOperator === false) {
          // '*' in operator position (after a primary) = multiply
          this.next();
          const r = this.parseUnary();
          l = { t: 'arith', op: '*', l, r };
        } else if (t.k === 'name' && t.afterOperator === false && (t.v === 'div' || t.v === 'mod')) {
          this.next();
          const r = this.parseUnary();
          l = { t: 'arith', op: t.v, l, r };
        } else break;
      }
      return l;
    }

    parseUnary() {
      if (this.isOp('-') && this.tok().k === 'op') {
        // Only treat as unary minus when in operand position; lexer emits '-'
        // as op and the parser context decides.
        this.next();
        return { t: 'neg', e: this.parseUnary() };
      }
      return this.parseUnion();
    }

    parseUnion() {
      let l = this.parseRange();
      for (;;) {
        const t = this.tok();
        if (t.k === 'op' && t.v === '|') {
          this.next();
          const r = this.parseRange();
          l = { t: 'union', l, r };
          continue;
        }
        if (t.k === 'name' && t.afterOperator === false) {
          if (t.v === 'union') {
            this.next();
            const r = this.parseRange();
            l = { t: 'union', l, r };
            continue;
          }
          if (t.v === 'intersect' || t.v === 'except') {
            this.fail(`XPath 2.0 '${t.v}' operator is not supported`);
          }
          if (t.v === 'instance' || t.v === 'treat') {
            this.fail(`XPath 2.0 '${t.v} ...' expressions are not supported`);
          }
        }
        break;
      }
      return l;
    }

    /** XPath 2.0 range operator: additive ('to' additive)? */
    parseRange() {
      let l = this.parseCastable();
      if (this.isKw('to')) {
        this.next();
        const r = this.parseCastable();
        l = { t: 'range', l, r };
      }
      return l;
    }

    /** 'castable as' / 'cast as' type checks */
    parseCastable() {
      let l = this.parsePath();
      for (;;) {
        const t = this.tok();
        if (t.k === 'name' && t.afterOperator === false && (t.v === 'castable' || t.v === 'cast')) {
          this.next();
          this.expectKw('as');
          const typeT = this.next();
          if (typeT.k !== 'name') this.fail('expected type name after as');
          if (typeT.v === '*') this.fail('wildcard types are not supported here');
          l =
            t.v === 'castable'
              ? { t: 'castable', e: l, typeName: typeT.v }
              : { t: 'cast', e: l, typeName: typeT.v };
          continue;
        }
        break;
      }
      return l;
    }

    // ------------------------------------------------------------------
    // Paths
    // ------------------------------------------------------------------

    startsPrimary() {
      const t = this.tok();
      if (t.k === 'lit' || t.k === 'num') return true;
      if (t.k === 'op' && (t.v === '$' || t.v === '(')) return true;
      return false;
    }

    parsePath() {
      const t = this.tok();

      // Absolute location path
      if (t.k === 'op' && (t.v === '/' || t.v === '//')) {
        this.next();
        let steps = [];
        if (t.v === '//') {
          steps.push({
            axis: 'descendant-or-self',
            test: { kind: 'type', type: 'node' },
            preds: [],
          });
        }
        // '/' or '//' followed by end -> root
        if (this.tok().k === 'eof' || this.isOp(',') || this.isOp(')') || this.isOp(']')) {
          return { t: 'path', start: { kind: 'root' }, steps };
        }
        steps = steps.concat(this.parseRelativeSteps());
        return { t: 'path', start: { kind: 'root' }, steps };
      }

      // Filter expression (primary with predicates) possibly followed by steps
      if (this.startsPrimary() ||
          (this.tok().k === 'name' && !this.isNodeTypeAt(0) && this.isOp('(', 1))) {
        const primary = this.parsePrimary();
        let preds = this.parsePredicates();
        let steps = [];
        if (this.isOp('/')) {
          this.next();
          steps = this.parseRelativeSteps();
        } else if (this.isOp('//')) {
          this.next();
          steps = [
            { axis: 'descendant-or-self', test: { kind: 'type', type: 'node' }, preds: [] },
          ].concat(this.parseRelativeSteps());
        }
        return { t: 'path', start: { kind: 'expr', e: primary }, steps, preds };
      }

      // Relative location path
      return { t: 'path', start: { kind: 'self' }, steps: this.parseRelativeSteps() };
    }

    isNodeTypeAt(offset) {
      const t = this.tok(offset);
      return t.k === 'name' && NODE_TYPE_TESTS.has(t.v) && this.isOp('(', offset + 1);
    }

    parseRelativeSteps() {
      const steps = [this.parseStep()];
      while (this.isOp('/') || this.isOp('//')) {
        const t = this.next();
        if (t.v === '//') {
          steps.push({
            axis: 'descendant-or-self',
            test: { kind: 'type', type: 'node' },
            preds: [],
          });
        }
        steps.push(this.parseStep());
      }
      return steps;
    }

    parsePredicates() {
      const preds = [];
      while (this.isOp('[')) {
        this.next();
        const e = this.parseExpr();
        this.expectOp(']');
        preds.push(e);
      }
      return preds;
    }

    parseStep() {
      const t = this.tok();
      let axis = 'child';

      // Abbreviations
      if (t.k === 'op' && t.v === '.') {
        this.next();
        return {
          axis: 'self',
          test: { kind: 'type', type: 'node' },
          preds: this.parsePredicates(),
        };
      }
      if (t.k === 'op' && t.v === '..') {
        this.next();
        return {
          axis: 'parent',
          test: { kind: 'type', type: 'node' },
          preds: this.parsePredicates(),
        };
      }
      if (t.k === 'op' && t.v === '@') {
        this.next();
        axis = 'attribute';
      } else if (t.k === 'name' && this.isOp('::', 1)) {
        if (!AXIS_NAMES.has(t.v)) this.fail(`unknown axis '${t.v}'`);
        axis = t.v;
        this.next();
        this.next();
        if (axis === 'namespace') {
          this.fail("the 'namespace' axis is not supported");
        }
      }

      // XPath 3 style parenthesized-expression step: //(a|b)/child
      const tt = this.tok();
      if (tt.k === 'op' && tt.v === '(') {
        this.next();
        const expr = this.parseExpr();
        this.expectOp(')');
        const preds = this.parsePredicates();
        return { axis: 'exprStep', expr, preds };
      }

      // Node test
      const nt = this.tok();
      let test;

      // XPath 3 style function-call step: Note[1]/tokenize(. , '#')[last()]
      if (
        nt.k === 'name' &&
        this.isOp('(', 1) &&
        !NODE_TYPE_TESTS.has(nt.v)
      ) {
        const call = this.parsePrimary();
        const preds = this.parsePredicates();
        return { axis: 'function', call, preds };
      }

      if (nt.k === 'op' && nt.v === '*') {
        this.next();
        // '*:local' — wildcard prefix + local name
        if (this.isOp(':', 0) && this.tok(1).k === 'name') {
          this.next();
          const local = this.next().v;
          test = { kind: 'name', prefix: '*', local };
        } else {
          test = { kind: 'wildcard' };
        }
      } else if (this.isNodeTypeAt(0)) {
        // node(), text(), comment(), processing-instruction()
        const type = this.next().v;
        this.expectOp('(');
        let piName = null;
        if (type === 'processing-instruction' && this.tok().k === 'lit') {
          piName = this.next().v;
        }
        this.expectOp(')');
        test = { kind: 'type', type, name: piName };
      } else if (nt.k === 'name') {
        if (nt.v.endsWith(':') && this.isOp('*', 1)) {
          // prefix:* — name token swallowed the colon
          this.next();
          this.next();
          test = { kind: 'prefixWildcard', prefix: nt.v.slice(0, -1) };
        } else if (nt.v === '*' ) {
          this.next();
          test = { kind: 'wildcard' };
        } else if (nt.v.includes(':')) {
          const colon = nt.v.indexOf(':');
          this.next();
          if (nt.v.endsWith(':')) this.fail(`malformed name test '${nt.v}'`);
          test = {
            kind: 'name',
            prefix: nt.v.slice(0, colon),
            local: nt.v.slice(colon + 1),
          };
        } else {
          this.next();
          test = { kind: 'name', prefix: null, local: nt.v };
        }
      } else {
        this.fail(`expected a node test but found '${describe(nt)}'`);
      }

      const preds = this.parsePredicates();
      return { axis, test, preds };
    }

    // ------------------------------------------------------------------
    // Primaries
    // ------------------------------------------------------------------

    parsePrimary() {
      const t = this.tok();

      if (t.k === 'lit') {
        this.next();
        return { t: 'lit', v: t.v };
      }
      if (t.k === 'num') {
        this.next();
        return { t: 'num', v: t.v };
      }
      if (t.k === 'op' && t.v === '$') {
        this.next();
        const nameT = this.next();
        if (nameT.k !== 'name') this.fail('expected variable name after $');
        if (nameT.v.includes(':')) {
          this.fail(`namespace-prefixed variables are not supported: $${nameT.v}`);
        }
        return { t: 'var', name: nameT.v };
      }
      if (t.k === 'op' && t.v === '(') {
        this.next();
        if (this.eatOp(')')) {
          return { t: 'seq', items: [] }; // empty sequence
        }
        const items = [this.parseExpr()];
        while (this.eatOp(',')) {
          items.push(this.parseExpr());
        }
        this.expectOp(')');
        if (items.length === 1) return items[0];
        return { t: 'seq', items };
      }
      if (t.k === 'name' && this.isOp('(', 1)) {
        const name = this.next().v;
        this.next(); // '('
        const args = [];
        if (!this.isOp(')')) {
          args.push(this.parseExpr());
          while (this.eatOp(',')) {
            args.push(this.parseExpr());
          }
        }
        this.expectOp(')');
        return { t: 'call', name, args };
      }
      this.fail(`unexpected '${describe(t)}'`);
    }

    // ------------------------------------------------------------------

    static parse(expr) {
      if (typeof expr !== 'string') {
        throw new TypeError('XPath expression must be a string');
      }
      const p = new Parser(expr);
      const ast = p.parseExpr();
      const t = p.tok();
      if (t.k !== 'eof') {
        p.fail(`unexpected trailing content '${describe(t)}'`);
      }
      return ast;
    }
  }

  function describe(token) {
    if (!token) return 'end of expression';
    if (token.k === 'eof') return 'end of expression';
    if (token.k === 'lit') return `string "${token.v}"`;
    if (token.k === 'num') return `number ${token.v}`;
    return `'${token.v}'`;
  }

  NS.XPathParser = {
    parse(expr) {
      return Parser.parse(expr);
    },
    XPathSyntaxError,
  };
})(NS);
