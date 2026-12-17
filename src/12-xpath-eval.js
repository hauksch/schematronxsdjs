// ==================== XPath evaluator ====================
// Evaluates the AST against the simple node tree from the XML parser.
// Value model:
//   - node sequences: JS arrays of nodes (deduplicated, document order)
//   - atomics: string | number | boolean | typed date/dateTime/time objects
// XPath 1.0 semantics for conversions and comparisons, with pragmatic
// sequence handling for the XPath 2.0 subset.

(function (NS) {
  'use strict';

  const Xml = NS.Xml;
  const U = NS.Util;

  class XPathRuntimeError extends U.ValidationError {
    constructor(message, expression) {
      super(expression ? `${message} (while evaluating: ${truncate(expression)})` : message);
      this.name = 'XPathRuntimeError';
      this.expression = expression || null;
    }
  }

  function truncate(s) {
    return s.length > 100 ? s.slice(0, 97) + '...' : s;
  }

  // ------------------------------------------------------------------
  // Typed date values (produced by xs:date() etc., compared numerically)
  // ------------------------------------------------------------------

  function isDateValue(v) {
    return v !== null && typeof v === 'object' && typeof v.__xs === 'string';
  }

  // ------------------------------------------------------------------
  // Conversions (XPath 1.0 string()/number()/boolean() semantics)
  // ------------------------------------------------------------------

  function toBoolean(v) {
    if (v === null || v === undefined) return false;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return !(v === 0 || Number.isNaN(v));
    if (typeof v === 'string') return v.length > 0;
    if (Array.isArray(v)) {
      // XPath EBV: empty sequence -> false; otherwise the first item decides
      if (v.length === 0) return false;
      const first = v[0];
      if (first && typeof first === 'object' && first.kind) return true; // nodes
      return toBoolean(first);
    }
    if (isDateValue(v)) return true;
    if (typeof v === 'object' && v.kind) return true; // single node
    return true;
  }

  const XPATH_NUMBER_RE = /^-?(\d+(\.\d+)?|\.\d+)$/;

  function stringToNumber(s) {
    const t = s.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
    if (t === '' || !XPATH_NUMBER_RE.test(t)) return NaN;
    return Number(t);
  }

  function numberToString(n) {
    if (Number.isNaN(n)) return 'NaN';
    if (n === Infinity) return 'Infinity';
    if (n === -Infinity) return '-Infinity';
    if (n === 0) return '0';
    if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
    // Non-integers: avoid exponent form for typical magnitudes
    let s = String(n);
    if (s.includes('e') || s.includes('E')) s = expandExponent(n);
    return s;
  }

  function expandExponent(n) {
    // Convert 1.5e-7 style output to positional notation (XPath 1.0 style)
    const exp = String(n).toLowerCase().split('e');
    let mant = exp[0];
    const e = parseInt(exp[1], 10);
    let negative = false;
    if (mant.startsWith('-')) {
      negative = true;
      mant = mant.slice(1);
    }
    const dot = mant.indexOf('.');
    let digits = mant.replace('.', '');
    let point = (dot >= 0 ? dot : mant.length) + e;
    let out;
    if (point <= 0) {
      out = '0.' + U.repeatString('0', -point) + digits;
    } else if (point >= digits.length) {
      out = digits + U.repeatString('0', point - digits.length);
    } else {
      out = digits.slice(0, point) + '.' + digits.slice(point);
    }
    return (negative ? '-' : '') + out;
  }

  function atomize(v, expression) {
    if (Array.isArray(v)) {
      if (v.length === 0) return '';
      if (v.length > 1) {
        // sequences of nodes for string purposes: use first item (lenient)
      }
      return atomize(v[0], expression);
    }
    if (v === null || v === undefined) return '';
    if (typeof v === 'object') {
      if (v.kind) return Xml.nodeStringValue(v); // node
      if (isDateValue(v)) return v.lexical || '';
    }
    return v;
  }

  function toString(v, expression) {
    const a = atomize(v, expression);
    if (typeof a === 'string') return a;
    if (typeof a === 'boolean') return a ? 'true' : 'false';
    if (typeof a === 'number') return numberToString(a);
    return String(a);
  }

  function toNumber(v, expression) {
    if (typeof v === 'number') return v;
    if (Array.isArray(v)) {
      if (v.length === 0) return NaN;
      return toNumber(v[0], expression);
    }
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'string') return stringToNumber(v);
    if (v && v.kind) return stringToNumber(Xml.nodeStringValue(v));
    if (isDateValue(v)) return dateToNumber(v);
    return NaN;
  }

  // Proleptic Gregorian day count (Howard Hinnant's days_from_civil).
  function daysFromCivil(y, m, d) {
    const yy = m <= 2 ? y - 1 : y;
    const era = Math.floor(yy / 400);
    const yoe = yy - era * 400;
    const mp = (m + (m > 2 ? -3 : 9) + 12) % 12;
    const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
    const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    return era * 146097 + doe - 719468;
  }

  function dateToNumber(d) {
    // normalized to minutes; timezone applied so comparisons are UTC-based
    const tz = d.tzMinutes || 0;
    switch (d.__xs) {
      case 'date':
        return daysFromCivil(d.year, d.month, d.day) * 1440 - tz;
      case 'dateTime':
        return (
          daysFromCivil(d.year, d.month, d.day) * 1440 +
          d.hour * 60 +
          d.minute +
          (d.second || 0) / 60 -
          tz
        );
      case 'time':
        return d.hour * 60 + d.minute + (d.second || 0) / 60 - tz;
      case 'duration':
        return d.totalSeconds !== undefined ? d.totalSeconds : NaN;
      case 'gYear':
        return d.year;
      case 'gYearMonth':
        return d.year * 12 + d.month;
      case 'gMonth':
        return d.month;
      case 'gMonthDay':
        return d.month * 100 + d.day;
      case 'gDay':
        return d.day;
      default:
        return NaN;
    }
  }

  function toEBV(v) {
    return toBoolean(v);
  }

  // ------------------------------------------------------------------
  // Sequence helpers
  // ------------------------------------------------------------------

  function asItems(v) {
    if (Array.isArray(v)) return v;
    return [v];
  }

  function isNodeList(v) {
    if (!Array.isArray(v)) return false;
    for (const x of v) {
      if (!(x && typeof x === 'object' && x.kind)) return false;
    }
    return true;
  }

  function sortNodesUnique(nodes) {
    const seen = new Set();
    const out = [];
    for (const n of nodes) {
      if (!seen.has(n.index)) {
        seen.add(n.index);
        out.push(n);
      }
    }
    out.sort((a, b) => a.index - b.index);
    return out;
  }

  /** Coerce an evaluated value to a node array (for unions/paths). */
  function nodeItems(v, expression) {
    const items = asItems(v);
    for (const it of items) {
      if (!(it && typeof it === 'object' && it.kind)) {
        throw new XPathRuntimeError('union operand must be node sequences', expression);
      }
    }
    return items;
  }

  // ------------------------------------------------------------------
  // Namespace resolution
  // ------------------------------------------------------------------

  function lookupNamespace(node, prefix) {
    let n = node;
    while (n) {
      if (n.kind === 'element' && n.nsScope && U.hasOwn(n.nsScope, prefix)) {
        return n.nsScope[prefix] || null;
      }
      n = n.parent;
    }
    // Document-level fallback: namespaces declared on the document element
    // are in scope for expressions evaluated from the document root.
    const root = Xml.rootOf(node);
    for (const c of root.children || []) {
      if (c.kind === 'element' && c.nsScope && U.hasOwn(c.nsScope, prefix)) {
        return c.nsScope[prefix] || null;
      }
    }
    return undefined; // undeclared
  }

  /**
   * Resolve a prefix for an expression, consulting optional explicit
   * bindings (e.g. from <sch:ns>) before the node's in-scope namespaces.
   * @returns {string|undefined} uri, null for no-namespace, undefined if undeclared
   */
  function resolvePrefix(prefix, ctx, node) {
    if (prefix === null) return null;
    if (ctx && ctx.nsBindings && U.hasOwn(ctx.nsBindings, prefix)) {
      return ctx.nsBindings[prefix] || null;
    }
    return lookupNamespace(node, prefix);
  }

  // ------------------------------------------------------------------
  // Axes
  // ------------------------------------------------------------------

  function axisNodes(node, axis) {
    switch (axis) {
      case 'child':
        return node.children ? node.children.filter((c) => c.kind !== 'attr') : [];
      case 'attribute':
        if (node.kind !== 'element') return [];
        return node.children.filter((c) => c.kind === 'attr');
      case 'parent':
        return node.parent ? [node.parent] : [];
      case 'self':
        return [node];
      case 'descendant':
      case 'descendant-or-self': {
        const out = [];
        if (axis === 'descendant-or-self') out.push(node);
        const stack = [];
        if (node.children) {
          for (const c of node.children) if (c.kind !== 'attr') stack.push(c);
        }
        while (stack.length) {
          const n = stack.pop();
          out.push(n);
          if (n.children) {
            for (const c of n.children) if (c.kind !== 'attr') stack.push(c);
          }
        }
        return out;
      }
      case 'ancestor':
      case 'ancestor-or-self': {
        const out = [];
        let n = node;
        if (axis === 'ancestor-or-self' && n.kind !== 'root') out.push(n);
        n = n.parent;
        while (n) {
          if (n.kind !== 'root') out.push(n);
          n = n.parent;
        }
        return out;
      }
      case 'following-sibling':
      case 'preceding-sibling': {
        if (node.kind === 'attr' || !node.parent) return [];
        const sibs = node.parent.children.filter((c) => c.kind !== 'attr');
        const out = [];
        if (axis === 'following-sibling') {
          for (let i = 0; i < sibs.length; i++) if (sibs[i] === node) {
            for (let j = i + 1; j < sibs.length; j++) out.push(sibs[j]);
          }
        } else {
          for (let i = 0; i < sibs.length; i++) if (sibs[i] === node) {
            for (let j = 0; j < i; j++) out.push(sibs[j]);
          }
        }
        return out;
      }
      case 'following':
      case 'preceding': {
        // all nodes after/before context node in doc order, excluding
        // ancestors/descendants; attribute nodes are not part of these axes.
        const doc = Xml.rootOf(node);
        const all = collectAll(doc);
        const exclude = new Set();
        let n = node;
        while (n) {
          exclude.add(n.index);
          n = n.parent;
        }
        addDescendants(node, exclude);
        const out = [];
        for (const cand of all) {
          if (cand.kind === 'attr') continue;
          if (exclude.has(cand.index)) continue;
          if (axis === 'following' ? cand.index > node.index : cand.index < node.index) {
            out.push(cand);
          }
        }
        return out;
      }
      default:
        throw new XPathRuntimeError(`unsupported axis '${axis}'`);
    }
  }

  function addDescendants(node, set) {
    if (!node.children) return;
    for (const c of node.children) {
      set.add(c.index);
      addDescendants(c, set);
    }
  }

  function collectAll(root) {
    const out = [];
    const stack = [root];
    while (stack.length) {
      const n = stack.pop();
      if (n !== root) out.push(n);
      if (n.children) {
        for (const c of n.children) stack.push(c);
      }
    }
    return out;
  }

  function matchesNodeTest(node, test, nsCtx, expression) {
    switch (test.kind) {
      case 'wildcard':
        return node.kind === 'element' || node.kind === 'attr';
      case 'prefixWildcard': {
        if (node.kind !== 'element' && node.kind !== 'attr') return false;
        const uri = resolvePrefix(test.prefix, nsCtx, nsCtx ? nsCtx.node : node);
        if (uri === undefined) {
          throw new XPathRuntimeError(`undeclared namespace prefix '${test.prefix}'`, expression);
        }
        return node.ns === uri;
      }
      case 'name': {
        if (node.kind !== 'element' && node.kind !== 'attr') return false;
        if (test.prefix === '*') {
          // *:local — any namespace, given local name
          return node.ns !== null && node.local === test.local;
        }
        if (test.prefix) {
          const uri = resolvePrefix(test.prefix, nsCtx, nsCtx ? nsCtx.node : node);
          if (uri === undefined) {
            throw new XPathRuntimeError(`undeclared namespace prefix '${test.prefix}'`, expression);
          }
          return node.ns === uri && node.local === test.local;
        }
        return node.ns === null && node.local === test.local;
      }
      case 'type': {
        switch (test.type) {
          case 'node':
            return true;
          case 'text':
            return node.kind === 'text';
          case 'comment':
            return node.kind === 'comment';
          case 'processing-instruction':
            return node.kind === 'pi' && (!test.name || test.name === node.name);
          default:
            throw new XPathRuntimeError(`unsupported node test '${test.type}'`, expression);
        }
      }
      default:
        throw new XPathRuntimeError(`unsupported node test kind`, expression);
    }
  }

  // ------------------------------------------------------------------
  // Comparison semantics
  // ------------------------------------------------------------------

  function compareValues(op, l, r, expression) {
    // 1.0 ops: = != < <= > >= ; 2.0 aliases: eq ne lt le gt ge
    const general = op === '=' || op === '!=';
    const keywordOp = op === 'eq' || op === 'ne' || op === 'lt' || op === 'le' || op === 'gt' || op === 'ge';

    if (general || keywordOp) {
      const L = asItems(l);
      const R = asItems(r);
      if (keywordOp) {
        // atomic keyword comparison: existentially over pairs, but requires
        // items (we are lenient about multiplicity)
        if (L.length === 0 || R.length === 0) return false;
        for (const a of L) {
          for (const b of R) {
            if (atomicCmp(op, a, b)) return true;
          }
        }
        return false;
      }
      // general comparison (=, !=): existential over all pairs
      if (L.length === 0 || R.length === 0) return false;
      for (const a of L) {
        for (const b of R) {
          if (pairCmp(op, a, b)) return true;
        }
      }
      return false;
    }

    // ordering operators < <= > >= : numeric (or date) comparison
    return orderCmp(op, l, r);
  }

  /**
   * XPath 2.0 lexical cast to boolean for comparisons like
   * cbc:ChargeIndicator = false(): untyped values are cast to the other
   * operand's type, so 'false'/'0'/'' become false, everything else true.
   */
  function stringToBooleanLexical(s) {
    const t = U.collapseWhitespace(s);
    if (t === 'true' || t === '1') return true;
    if (t === 'false' || t === '0' || t === '') return false;
    // not a valid xs:boolean lexical form; fall back to EBV semantics
    return s.length > 0;
  }

  function castToBooleanForCompare(item) {
    if (typeof item === 'boolean') return item;
    if (typeof item === 'number') return toBoolean(item);
    if (typeof item === 'string') return stringToBooleanLexical(item);
    if (item && item.kind) return stringToBooleanLexical(Xml.nodeStringValue(item));
    return toBoolean(item);
  }

  function pairCmp(op, a, b) {
    // XPath 2.0 general comparison rules (untyped values adapt to the other
    // operand's type); matches the queryBinding="xslt2" schematrons.
    const aIsBool = typeof a === 'boolean';
    const bIsBool = typeof b === 'boolean';
    if (aIsBool || bIsBool) {
      const x = castToBooleanForCompare(a);
      const y = castToBooleanForCompare(b);
      return op === '=' ? x === y : x !== y;
    }
    if (isDateValue(a) && isDateValue(b)) {
      const x = dateToNumber(a);
      const y = dateToNumber(b);
      if (Number.isNaN(x) || Number.isNaN(y)) return false;
      return op === '=' ? x === y : x !== y;
    }
    if (isDateValue(a) || isDateValue(b)) {
      // mixed date/atomic: compare lexical forms (lenient)
      const x = String(atomicStringValue(a));
      const y = String(atomicStringValue(b));
      return op === '=' ? x === y : x !== y;
    }
    const aNum = typeof a === 'number';
    const bNum = typeof b === 'number';
    if (aNum || bNum) {
      const x = toNumber(a);
      const y = toNumber(b);
      if (Number.isNaN(x) || Number.isNaN(y)) {
        // NaN never equals anything, so NaN != y is true (XPath 1.0)
        return op === '!=';
      }
      return op === '=' ? x === y : x !== y;
    }
    const x = atomicStringValue(a);
    const y = atomicStringValue(b);
    return op === '=' ? x === y : x !== y;
  }

  function atomicCmp(op, a, b) {
    if (isDateValue(a) && isDateValue(b)) {
      const x = dateToNumber(a);
      const y = dateToNumber(b);
      return numOrder(op, x, y);
    }
    const aIsBool = typeof a === 'boolean';
    const bIsBool = typeof b === 'boolean';
    if (aIsBool || bIsBool) {
      const x = toBoolean(a);
      const y = toBoolean(b);
      return applyOp(op, x === y ? 0 : 1, 0);
    }
    const aStr = typeof a === 'string';
    const bStr = typeof b === 'string';
    if (aStr && bStr) {
      // both strings: compare as strings for eq/ne; as strings for lt etc.
      const x = a < b ? -1 : a > b ? 1 : 0;
      return applyOp(op, x, 0);
    }
    if (aStr || bStr) {
      // mixed string/number: numeric attempt (untyped values)
      const x = toNumber(a);
      const y = toNumber(b);
      if (!Number.isNaN(x) && !Number.isNaN(y)) return numOrder(op, x, y);
      const sx = String(atomicStringValue(a));
      const sy = String(atomicStringValue(b));
      return applyOp(op, sx < sy ? -1 : sx > sy ? 1 : 0, 0);
    }
    return numOrder(op, toNumber(a), toNumber(b));
  }

  function atomicStringValue(a) {
    if (typeof a === 'string') return a;
    if (typeof a === 'number') return numberToString(a);
    if (typeof a === 'boolean') return a ? 'true' : 'false';
    if (a && a.kind) return Xml.nodeStringValue(a);
    if (isDateValue(a)) return a.lexical || '';
    return String(a);
  }

  function numOrder(op, x, y) {
    switch (op) {
      case 'eq':
        return x === y;
      case 'ne':
        return x !== y;
      case 'lt':
        return x < y;
      case 'le':
        return x <= y;
      case 'gt':
        return x > y;
      case 'ge':
        return x >= y;
      default:
        throw new XPathRuntimeError(`bad atomic operator '${op}'`);
    }
  }

  function applyOp(op, cmp, zero) {
    switch (op) {
      case 'eq':
        return cmp === zero;
      case 'ne':
        return cmp !== zero;
      case 'lt':
        return cmp < zero;
      case 'le':
        return cmp <= zero;
      case 'gt':
        return cmp > zero;
      case 'ge':
        return cmp >= zero;
      default:
        throw new XPathRuntimeError(`bad operator '${op}'`);
    }
  }

  function orderCmp(op, l, r) {
    // < <= > >= : if either operand is a date -> date comparison;
    // otherwise XPath 1.0: boolean case, else numeric on atomized values.
    const L = asItems(l);
    const R = asItems(r);
    if (L.length === 0 || R.length === 0) return false;
    for (const a of L) {
      for (const b of R) {
        if (typeof a === 'boolean' || typeof b === 'boolean') {
          const x = toBoolean(a) ? 1 : 0;
          const y = toBoolean(b) ? 1 : 0;
          if (applyOrder(op, x, y)) return true;
          continue;
        }
        if (isDateValue(a) && isDateValue(b)) {
          if (applyOrder(op, dateToNumber(a), dateToNumber(b))) return true;
          continue;
        }
        if (isDateValue(a) || isDateValue(b)) {
          // date vs string: parse the string as a date if possible
          const dt = isDateValue(a) ? a : b;
          const str = String(atomicStringValue(isDateValue(a) ? b : a));
          const parsed = NS.DateTime.parse(dt.__xs, str);
          if (!parsed) return false;
          if (applyOrder(op, dateToNumber(dt), dateToNumber(parsed))) return true;
          continue;
        }
        if (applyOrder(op, toNumber(a), toNumber(b))) return true;
      }
    }
    return false;
  }

  function applyOrder(op, x, y) {
    if (Number.isNaN(x) || Number.isNaN(y)) return false;
    switch (op) {
      case '<':
        return x < y;
      case '<=':
        return x <= y;
      case '>':
        return x > y;
      case '>=':
        return x >= y;
      default:
        throw new XPathRuntimeError(`bad ordering operator '${op}'`);
    }
  }

  // ------------------------------------------------------------------
  // Evaluator
  // ------------------------------------------------------------------

  class Context {
    constructor(node, pos, size, vars, doc, expression, nsBindings, functions, globalVars) {
      this.node = node;
      this.pos = pos || 1;
      this.size = size || 1;
      this.vars = vars || null;
      this.doc = doc || null;
      this.expression = expression || null;
      this.nsBindings = nsBindings || null;
      this.functions = functions || null; // custom (embedded) functions
      this.globalVars = globalVars || null; // schema-level let variables
    }

    withVars(vars) {
      return new Context(this.node, this.pos, this.size, vars, this.doc, this.expression, this.nsBindings, this.functions, this.globalVars);
    }

    withNode(node, pos, size, vars) {
      return new Context(node, pos, size, vars || this.vars, this.doc, this.expression, this.nsBindings, this.functions, this.globalVars);
    }

    rootNode() {
      if (this.doc) return this.doc;
      return Xml.rootOf(this.node);
    }
  }

  function evaluate(ast, ctx) {
    switch (ast.t) {
      case 'lit':
        return ast.v;
      case 'num':
        return ast.v;
      case 'var': {
        let vars = ctx.vars;
        while (vars) {
          if (U.hasOwn(vars, ast.name)) return vars[ast.name];
          vars = Object.getPrototypeOf(vars);
        }
        throw new XPathRuntimeError(`undefined variable $${ast.name}`, ctx.expression);
      }
      case 'or':
        return toBoolean(evaluate(ast.l, ctx)) || toBoolean(evaluate(ast.r, ctx));
      case 'and':
        return toBoolean(evaluate(ast.l, ctx)) && toBoolean(evaluate(ast.r, ctx));
      case 'cmp':
        return compareValues(ast.op, evaluate(ast.l, ctx), evaluate(ast.r, ctx), ctx.expression);
      case 'arith': {
        const l = toNumber(evaluate(ast.l, ctx), ctx.expression);
        const r = toNumber(evaluate(ast.r, ctx), ctx.expression);
        switch (ast.op) {
          case '+':
            return l + r;
          case '-':
            return l - r;
          case '*':
            return l * r;
          case 'div':
            return l / r;
          case 'mod':
            if (Number.isNaN(l) || Number.isNaN(r) || r === 0) return NaN;
            return l % r;
          default:
            throw new XPathRuntimeError(`bad arithmetic operator '${ast.op}'`, ctx.expression);
        }
      }
      case 'neg':
        return -toNumber(evaluate(ast.e, ctx), ctx.expression);
      case 'union': {
        const l = nodeItems(evaluate(ast.l, ctx), ctx.expression);
        const r = nodeItems(evaluate(ast.r, ctx), ctx.expression);
        return sortNodesUnique(l.concat(r));
      }
      case 'range': {
        const from = Math.round(toNumber(evaluate(ast.l, ctx), ctx.expression));
        const to = Math.round(toNumber(evaluate(ast.r, ctx), ctx.expression));
        if (Number.isNaN(from) || Number.isNaN(to) || from > to) return [];
        const out = [];
        for (let n = from; n <= to; n++) out.push(n);
        return out;
      }
      case 'castable': {
        const v = evaluate(ast.e, ctx);
        const items = asItems(v);
        if (items.length === 0) return false;
        return NS.XPathFunctions.tryCast(ast.typeName, items[0]).ok;
      }
      case 'cast': {
        const v = evaluate(ast.e, ctx);
        const items = asItems(v);
        if (items.length === 0) {
          throw new XPathRuntimeError(`cannot cast empty sequence to ${ast.typeName}`, ctx.expression);
        }
        const r = NS.XPathFunctions.tryCast(ast.typeName, items[0]);
        if (!r.ok) {
          throw new XPathRuntimeError(
            `cannot cast '${E.toString(items[0])}' to ${ast.typeName}`,
            ctx.expression
          );
        }
        return r.value;
      }
      case 'seq': {
        const out = [];
        for (const item of ast.items) {
          const v = evaluate(item, ctx);
          if (Array.isArray(v)) out.push(...v);
          else out.push(v);
        }
        return out;
      }
      case 'if':
        return toBoolean(evaluate(ast.cond, ctx))
          ? evaluate(ast.then, ctx)
          : evaluate(ast.else, ctx);
      case 'quant': {
        const vars = Object.create(ctx.vars || null);
        if (ast.kind === 'some') return evalQuant(ast.bindings, 0, vars, ast.test, ctx);
        return evalQuantAll(ast.bindings, 0, vars, ast.test, ctx);
      }
      case 'for': {
        const results = [];
        evalFor(ast.bindings, 0, Object.create(ctx.vars || null), ast.ret, ctx, results);
        return results;
      }
      case 'path':
        return evaluatePath(ast, ctx);
      case 'call':
        return NS.XPathFunctions.callFunction(ast.name, ast.args, ctx, evaluate);
      default:
        throw new XPathRuntimeError(`unknown AST node '${ast.t}'`, ctx.expression);
    }
  }

  // Proper quantified evaluation with variable bindings
  function evalQuant(bindings, idx, vars, test, ctx) {
    if (idx === bindings.length) {
      const innerCtx = ctx.withVars(vars);
      return toBoolean(evaluate(test, innerCtx));
    }
    const b = bindings[idx];
    const value = evaluate(b.expr, ctx);
    const items = asItems(value);
    const nextVars = Object.create(vars);
    nextVars[b.name] = null;
    for (const item of items) {
      nextVars[b.name] = item;
      if (evalQuant(bindings, idx + 1, nextVars, test, ctx)) return true;
    }
    return false;
  }

  /** every: all combinations must satisfy the test */
  function evalQuantAll(bindings, idx, vars, test, ctx) {
    if (idx === bindings.length) {
      const innerCtx = ctx.withVars(vars);
      return toBoolean(evaluate(test, innerCtx));
    }
    const b = bindings[idx];
    const value = evaluate(b.expr, ctx);
    const items = asItems(value);
    const nextVars = Object.create(vars);
    nextVars[b.name] = null;
    for (const item of items) {
      nextVars[b.name] = item;
      if (!evalQuantAll(bindings, idx + 1, nextVars, test, ctx)) return false;
    }
    return true;
  }

  function evalFor(bindings, idx, vars, ret, ctx, results) {
    if (idx === bindings.length) {
      const innerCtx = ctx.withVars(vars);
      const v = evaluate(ret, innerCtx);
      if (Array.isArray(v)) results.push(...v);
      else results.push(v);
      return;
    }
    const b = bindings[idx];
    const value = evaluate(b.expr, ctx);
    const items = asItems(value);
    const nextVars = Object.create(vars);
    nextVars[b.name] = null;
    for (const item of items) {
      nextVars[b.name] = item;
      evalFor(bindings, idx + 1, nextVars, ret, ctx, results);
    }
  }

  function evaluatePath(ast, ctx) {
    let startNodes;
    if (ast.start.kind === 'root') {
      const root = ctx.rootNode();
      startNodes = [root];
    } else if (ast.start.kind === 'self') {
      startNodes = [ctx.node];
    } else {
      const v = evaluate(ast.start.e, ctx);
      const items = asItems(v);
      let allNodes = true;
      for (const it of items) {
        if (!(it && typeof it === 'object' && it.kind)) {
          allNodes = false;
          break;
        }
      }
      if (!allNodes) {
        if (ast.steps.length > 0 || (ast.preds && ast.preds.length > 0)) {
          throw new XPathRuntimeError(
            'cannot apply path steps or predicates to atomic values',
            ctx.expression
          );
        }
        return v; // raw atomic value(s), unwrapped
      }
      startNodes = sortNodesUnique(items);
    }

    // filter-expr predicates on the primary
    let current = startNodes;
    if (ast.preds && ast.preds.length > 0 && ast.start.kind === 'expr') {
      current = applyPredicates(current, ast.preds, ctx);
    }

    for (const step of ast.steps) {
      const next = [];
      const seen = new Set();
      const isNode = (it) => it && typeof it === 'object' && it.kind;
      if (step.axis === 'function' || step.axis === 'exprStep') {
        // XPath 3 style steps evaluated with the context item:
        //   cbc:Note[1]/tokenize(. , '#.+#')[last()]   (function)
        //   //(cac:InvoiceLine|cac:CreditNoteLine)/xs:decimal(...)  (expr)
        for (const node of current) {
          const callCtx = ctx.withNode(node, 1, 1);
          let items = asItems(
            step.axis === 'function'
              ? NS.XPathFunctions.callFunction(step.call.name, step.call.args, callCtx, evaluate)
              : evaluate(step.expr, callCtx)
          );
          if (step.preds.length > 0) {
            items = applyPredicates(items, step.preds, ctx.withNode(node));
          }
          for (const it of items) {
            if (isNode(it)) {
              if (!seen.has(it.index)) {
                seen.add(it.index);
                next.push(it);
              }
            } else {
              next.push(it); // atomics keep order (no dedup)
            }
          }
        }
        const allNodes = next.every(isNode);
        current = allNodes ? sortNodesUnique(next) : next;
        if (current.length === 0) break;
        continue;
      }
      for (const node of current) {
        let base;
        try {
          base = axisNodes(node, step.axis);
        } catch (e) {
          if (node.kind === 'root' && (step.axis === 'parent' || step.axis === 'self')) base = [];
          else throw e;
        }
        const matched = [];
        for (const cand of base) {
          if (matchesNodeTest(cand, step.test, ctx, ctx.expression)) matched.push(cand);
        }
        if (step.preds.length > 0) {
          const withPreds = applyPredicates(matched, step.preds, ctx.withNode(node));
          for (const n of withPreds) {
            if (!seen.has(n.index)) {
              seen.add(n.index);
              next.push(n);
            }
          }
        } else {
          for (const n of matched) {
            if (!seen.has(n.index)) {
              seen.add(n.index);
              next.push(n);
            }
          }
        }
      }
      current = sortNodesUnique(next);
      if (current.length === 0) break;
    }
    return current;
  }

  function applyPredicates(nodes, preds, baseCtx) {
    let current = nodes;
    for (const pred of preds) {
      const next = [];
      const size = current.length;
      for (let i = 0; i < size; i++) {
        const node = current[i];
        const pctx = baseCtx.withNode(node, i + 1, size);
        const value = evaluate(pred, pctx);
        if (typeof value === 'number') {
          if (Number.isNaN(value)) continue;
          if (Math.round(value) === i + 1) next.push(node);
        } else if (toBoolean(value)) {
          next.push(node);
        }
      }
      current = next;
    }
    return current;
  }

  // Public evaluate (single implementation)
  const evaluate2 = evaluate;

  NS.XPathEval = {
    evaluate: evaluate2,
    Context,
    toBoolean,
    toNumber,
    toString,
    numberToString,
    stringToNumber,
    atomize,
    asItems,
    isNodeList,
    isDateValue,
    dateToNumber,
    sortNodesUnique,
    lookupNamespace,
    axisNodes,
    nodeStringValue: Xml.nodeStringValue,
    XPathRuntimeError,
  };
})(NS);
