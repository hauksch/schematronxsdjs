// ==================== XPath lexer ====================
// Tokenizes XPath 1.0 expressions (plus pragmatic XPath 2.0 extensions).
// Role disambiguation (operator name vs NCName, '*' multiply vs wildcard)
// is done in the parser per the XPath 1.0 spec, Appendix B.1.

(function (NS) {
  'use strict';

  class XPathSyntaxError extends NS.Util.ValidationError {
    constructor(message, expression, pos) {
      super(message);
      this.name = 'XPathSyntaxError';
      this.expression = expression;
      this.pos = typeof pos === 'number' ? pos : -1;
      this.message = `${message} in XPath: ${expression.length > 120 ? expression.slice(0, 117) + '...' : expression}${this.pos >= 0 ? ` (at ${this.pos})` : ''}`;
    }
  }

  // Tokens after which an operand may start: names and '*' then denote node
  // tests / expression starters; otherwise names denote infix keywords and
  // '*' denotes multiplication (spec Appendix B.1).
  const OPERATOR_TOKENS = new Set([
    'and', 'or', 'div', 'mod', 'eq', 'ne', 'lt', 'le', 'gt', 'ge',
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

  const isDigit = (c) => c >= '0' && c <= '9';
  const isNameStart = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c.charCodeAt(0) > 127;
  const isNamePart = (c) => isNameStart(c) || isDigit(c) || c === '-' || c === '.' || c === ':';

  /**
   * Tokenize. Tokens: {k:'name'|'num'|'lit'|'op'|'eof', v, pos, afterOperator}
   * afterOperator=true means the token sits in operand position.
   */
  function tokenize(expr) {
    const tokens = [];
    const push = (k, v, pos) => {
      const p = tokens.length ? tokens[tokens.length - 1] : null;
      tokens.push({ k, v, pos, afterOperator: p === null || OPERATOR_TOKENS.has(p.v) });
    };
    let i = 0;
    const len = expr.length;

    while (i < len) {
      const c = expr[i];

      if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { i++; continue; }

      // XPath comment (: ... :)
      if (c === '(' && expr[i + 1] === ':') {
        const end = expr.indexOf(':)', i + 2);
        if (end < 0) throw new XPathSyntaxError('unterminated comment', expr, i);
        i = end + 2;
        continue;
      }

      // string literal ('' and "" escapes via doubled quote)
      if (c === '"' || c === "'") {
        let j = i + 1, out = '';
        for (;;) {
          if (j >= len) throw new XPathSyntaxError('unterminated string literal', expr, i);
          if (expr[j] === c) {
            if (expr[j + 1] === c) { out += c; j += 2; continue; }
            break;
          }
          out += expr[j++];
        }
        push('lit', out, i);
        i = j + 1;
        continue;
      }

      // number: digits [.digits] [eE[+-]digits]
      if (isDigit(c) || (c === '.' && isDigit(expr[i + 1]))) {
        const start = i;
        while (i < len && isDigit(expr[i])) i++;
        if (expr[i] === '.') { i++; while (i < len && isDigit(expr[i])) i++; }
        if ((expr[i] === 'e' || expr[i] === 'E') && (isDigit(expr[i + 1]) || ((expr[i + 1] === '+' || expr[i + 1] === '-') && isDigit(expr[i + 2])))) {
          i += 2;
          while (i < len && isDigit(expr[i])) i++;
        }
        const value = Number(expr.slice(start, i));
        if (Number.isNaN(value)) throw new XPathSyntaxError(`invalid number '${expr.slice(start, i)}'`, expr, start);
        push('num', value, start);
        continue;
      }

      if (c === '$') { push('op', '$', i); i++; continue; }

      // names: NCName/QName/keywords; '::' must not be absorbed
      if (isNameStart(c)) {
        const start = i;
        let colonSeen = false;
        while (i < len && isNamePart(expr[i])) {
          if (expr[i] === ':') {
            if (expr[i + 1] === ':') break; // axis separator
            if (colonSeen) break; // second colon -> not part of this name
            colonSeen = true;
          }
          i++;
        }
        push('name', expr.slice(start, i), start);
        continue;
      }

      // multi-char operators, then single-char
      const multi = ['::', '//', '..', '<=', '>=', '!='].find((op) => expr.startsWith(op, i));
      if (multi) { push('op', multi, i); i += multi.length; continue; }
      if ('+-*=<>|/()[],.:@'.includes(c)) { push('op', c, i); i++; continue; }

      throw new XPathSyntaxError(`unexpected character '${c}'`, expr, i);
    }

    tokens.push({ k: 'eof', v: null, pos: len, afterOperator: false });
    return tokens;
  }

  NS.XPathLexer = { tokenize, XPathSyntaxError, AXIS_NAMES, NODE_TYPE_TESTS, OPERATOR_TOKENS };
})(NS);
