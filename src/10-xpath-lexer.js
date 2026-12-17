// ==================== XPath lexer ====================
// Tokenizes XPath 1.0 expressions (plus pragmatic XPath 2.0 extensions used
// by real-world Schematron files). Role disambiguation (operator name vs
// NCName, '*' multiply vs wildcard) is done in the parser per the XPath 1.0
// spec, Appendix B.1 "Lexical Structure" rules.

(function (NS) {
  'use strict';

  class XPathSyntaxError extends NS.Util.ValidationError {
    constructor(message, expression, pos) {
      super(message);
      this.name = 'XPathSyntaxError';
      this.expression = expression;
      this.pos = typeof pos === 'number' ? pos : -1;
      this.message = `${message} in XPath: ${truncate(expression)}${typeof pos === 'number' ? ` (at ${pos})` : ''}`;
    }
  }

  function truncate(s) {
    if (s.length > 120) return s.slice(0, 117) + '...';
    return s;
  }

  // Tokens that may be followed by a node test (i.e., before which '*' is a
  // wildcard and a bare NCName is a node test / function name position).
  const OPERATOR_TOKENS = new Set([
    'and', 'or', 'div', 'mod',
    'eq', 'ne', 'lt', 'le', 'gt', 'ge',
    'is', 'in', 'return', 'satisfies', 'then', 'else', 'to',
    'union', 'intersect', 'except',
    '*', '+', '-', '=', '!=', '<', '<=', '>', '>=', '|', '/', '//',
    '(', '[', ',', '@', '$', '::',
  ]);

  const AXIS_NAMES = new Set([
    'child', 'parent', 'self', 'attribute', 'descendant', 'descendant-or-self',
    'ancestor', 'ancestor-or-self', 'following-sibling', 'preceding-sibling',
    'following', 'preceding', 'namespace',
  ]);

  const NODE_TYPE_TESTS = new Set(['node', 'text', 'comment', 'processing-instruction']);

  function isDigit(c) {
    return c >= '0' && c <= '9';
  }

  /**
   * Tokenize. Returns array of tokens {k, v, pos, prev}
   *  k: 'name' | 'num' | 'lit' | 'op' | 'eof'
   * For 'name', v is the raw NCName or QName-like string.
   * For 'lit', v is the decoded string value.
   * For 'num', v is the numeric value.
   * For 'op', v is the operator text.
   */
  function tokenize(expr) {
    const tokens = [];
    let i = 0;
    const len = expr.length;

    function prev() {
      return tokens.length ? tokens[tokens.length - 1] : null;
    }

    // A token is in "operand position" (afterOperator === true) if there is
    // no previous token or the previous token is operator-like (operators or
    // infix keywords like else/then/return): names and '*' then denote node
    // tests / expression starters; otherwise names denote infix keywords and
    // '*' denotes multiplication (spec Appendix B.1).
    function push(k, v, pos) {
      const p = tokens.length ? tokens[tokens.length - 1] : null;
      const afterOperator = p === null || OPERATOR_TOKENS.has(p.v);
      tokens.push({ k, v, pos, afterOperator });
    }
    while (i < len) {
      const c = expr[i];

      // whitespace
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
        i++;
        continue;
      }

      // XPath comment (: ... :)
      if (c === '(' && expr[i + 1] === ':') {
        const end = expr.indexOf(':)', i + 2);
        if (end < 0) throw new XPathSyntaxError('unterminated comment', expr, i);
        i = end + 2;
        continue;
      }

      // string literal
      if (c === '"' || c === "'") {
        const quote = c;
        let j = i + 1;
        let out = '';
        let closed = false;
        while (j < len) {
          if (expr[j] === quote) {
            if (expr[j + 1] === quote) {
              out += quote;
              j += 2;
              continue;
            }
            closed = true;
            break;
          }
          out += expr[j];
          j++;
        }
        if (!closed) throw new XPathSyntaxError('unterminated string literal', expr, i);
        push('lit', out, i);
        i = j + 1;
        continue;
      }

      // number (digits or .digits, optional exponent)
      if (isDigit(c) || (c === '.' && isDigit(expr[i + 1]))) {
        const start = i;
        while (i < len && isDigit(expr[i])) i++;
        if (expr[i] === '.') {
          i++;
          while (i < len && isDigit(expr[i])) i++;
        }
        if ((expr[i] === 'e' || expr[i] === 'E') && (isDigit(expr[i + 1]) || ((expr[i + 1] === '+' || expr[i + 1] === '-') && isDigit(expr[i + 2])))) {
          i++; // e
          if (expr[i] === '+' || expr[i] === '-') i++;
          while (i < len && isDigit(expr[i])) i++;
        }
        const text = expr.slice(start, i);
        const value = Number(text);
        if (Number.isNaN(value)) throw new XPathSyntaxError(`invalid number '${text}'`, expr, start);
        push('num', value, start);
        continue;
      }

      // variable reference
      if (c === '$') {
        push('op', '$', i);
        i++;
        continue;
      }

      // names (NCName, QName, keywords, node types)
      if (isNameStart(expr[i])) {
        const start = i;
        let colonSeen = false;
        while (i < len && isNamePart(expr[i])) {
          if (expr[i] === ':') {
            // '::' is the axis separator and must not be absorbed into a name
            if (expr[i + 1] === ':') break;
            if (colonSeen) break; // second colon -> not part of this name
            colonSeen = true;
          }
          i++;
        }
        const name = expr.slice(start, i);
        push('name', name, start);
        continue;
      }

      // multi-char operators
      let matched = null;
      for (const op of ['::', '//', '..', '<=', '>=', '!=']) {
        if (expr.startsWith(op, i)) {
          matched = op;
          break;
        }
      }
      if (matched) {
        push('op', matched, i);
        i += matched.length;
        continue;
      }

      // single-char operators / punctuation
      if ('+-*=<>|/()[],.:@'.includes(c)) {
        push('op', c, i);
        i++;
        continue;
      }

      throw new XPathSyntaxError(`unexpected character '${c}'`, expr, i);
    }

    tokens.push({ k: 'eof', v: null, pos: len });
    return tokens;
  }

  function isNameStart(c) {
    return (
      (c >= 'a' && c <= 'z') ||
      (c >= 'A' && c <= 'Z') ||
      c === '_' ||
      c.charCodeAt(0) > 127
    );
  }

  function isNamePart(c) {
    return (
      isNameStart(c) ||
      (c >= '0' && c <= '9') ||
      c === '-' ||
      c === '.' ||
      c === ':'
    );
  }

  NS.XPathLexer = {
    tokenize,
    XPathSyntaxError,
    AXIS_NAMES,
    NODE_TYPE_TESTS,
    OPERATOR_TOKENS,
  };
})(NS);
