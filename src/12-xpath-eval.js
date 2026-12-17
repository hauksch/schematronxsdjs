// ==================== XPath evaluator ====================
// Evaluates the AST against the node tree from the XML parser.
// Value model: node sequences (JS arrays, deduplicated, document order) and
// atomics (string | number | boolean | typed date/dateTime/time objects).
// XPath 1.0 conversion semantics with pragmatic sequence handling for the
// XPath 2.0 subset.

(function (NS) {
  'use strict';

  const U = NS.Util;
  const hop = Object.prototype.hasOwnProperty;
  const hasOwn = U.hasOwn;
  const Xml = NS.Xml;

  function truncate(s) { return s.length > 100 ? s.slice(0, 97) + '...' : s; }

  class XPathRuntimeError extends U.ValidationError {
    constructor(message, expression) {
      super(expression ? `${message} (while evaluating: ${truncate(expression)})` : message);
      this.name = 'XPathRuntimeError';
      this.expression = expression || null;
    }
  }

  const isDateValue = (v) => v !== null && typeof v === 'object' && typeof v.__xs === 'string';
  const asItems = (v) => (Array.isArray(v) ? v : [v]);
  const isNode = (it) => it && typeof it === 'object' && it.kind;

  // ------------------------------------------------------------------
  // XPath 1.0 conversions
  // ------------------------------------------------------------------

  function toBoolean(v) {
    if (v === null || v === undefined) return false;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return !(v === 0 || Number.isNaN(v));
    if (typeof v === 'string') return v.length > 0;
    if (Array.isArray(v)) {
      // EBV: empty sequence -> false; otherwise the first item decides
      if (v.length === 0) return false;
      return isNode(v[0]) ? true : toBoolean(v[0]);
    }
    return true; // nodes, dates
  }

  const XPATH_NUMBER_RE = /^-?(\d+(\.\d+)?|\.\d+)$/;
  const stringToNumber = (s) => {
    const t = s.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
    return t === '' || !XPATH_NUMBER_RE.test(t) ? NaN : Number(t);
  };

  function numberToString(n) {
    if (Number.isNaN(n)) return 'NaN';
    if (n === Infinity) return 'Infinity';
    if (n === -Infinity) return '-Infinity';
    if (n === 0) return '0';
    if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
    const s = String(n);
    return s.includes('e') || s.includes('E') ? expandExponent(n) : s;
  }

  function expandExponent(n) {
    const [mant, exp] = String(n).toLowerCase().split('e');
    let negative = false, m = mant;
    if (m.startsWith('-')) { negative = true; m = m.slice(1); }
    const dot = m.indexOf('.');
    const digits = m.replace('.', '');
    const point = (dot >= 0 ? dot : m.length) + parseInt(exp, 10);
    let out;
    if (point <= 0) out = '0.' + U.repeatString('0', -point) + digits;
    else if (point >= digits.length) out = digits + U.repeatString('0', point - digits.length);
    else out = digits.slice(0, point) + '.' + digits.slice(point);
    return (negative ? '-' : '') + out;
  }

  function atomize(v) {
    if (Array.isArray(v)) return v.length === 0 ? '' : atomize(v[0]);
    if (v === null || v === undefined) return '';
    if (typeof v === 'object') {
      if (v.kind) return Xml.nodeStringValue(v);
      if (isDateValue(v)) return v.lexical || '';
    }
    return v;
  }

  function toString(v) {
    const a = atomize(v);
    return typeof a === 'string' ? a
      : typeof a === 'boolean' ? a ? 'true' : 'false'
      : typeof a === 'number' ? numberToString(a)
      : String(a);
  }

  function toNumber(v) {
    if (typeof v === 'number') return v;
    if (Array.isArray(v)) return v.length === 0 ? NaN : toNumber(v[0]);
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

  /** Comparison key in minutes, timezone-normalized. */
  function dateToNumber(d) {
    const tz = d.tzMinutes || 0;
    switch (d.__xs) {
      case 'date': return daysFromCivil(d.year, d.month, d.day) * 1440 - tz;
      case 'dateTime':
        return daysFromCivil(d.year, d.month, d.day) * 1440 + d.hour * 60 + d.minute + (d.second || 0) / 60 - tz;
      case 'time': return d.hour * 60 + d.minute + (d.second || 0) / 60 - tz;
      case 'duration': return d.totalSeconds !== undefined ? d.totalSeconds : NaN;
      case 'gYear': return d.year;
      case 'gYearMonth': return d.year * 12 + d.month;
      case 'gMonth': return d.month;
      case 'gMonthDay': return d.month * 100 + d.day;
      case 'gDay': return d.day;
      default: return NaN;
    }
  }

  function sortNodesUnique(nodes) {
    // fast path: already sorted and unique (indices strictly increasing)
    let sorted = true;
    for (let i = 1; i < nodes.length; i++) {
      if (nodes[i].index <= nodes[i - 1].index) { sorted = false; break; }
    }
    if (sorted) return nodes;
    const seen = new Set(), out = [];
    for (const n of nodes) {
      if (!seen.has(n.index)) { seen.add(n.index); out.push(n); }
    }
    return out.sort((a, b) => a.index - b.index);
  }

  // ------------------------------------------------------------------
  // namespaces and axes
  // ------------------------------------------------------------------

  function lookupNamespace(node, prefix) {
    for (let n = node; n; n = n.parent) {
      if (n.kind === 'element' && n.nsScope && hasOwn(n.nsScope, prefix)) return n.nsScope[prefix] || null;
    }
    // document-level fallback: namespaces declared on the document element
    for (const c of Xml.rootOf(node).children || []) {
      if (c.kind === 'element' && c.nsScope && hasOwn(c.nsScope, prefix)) return c.nsScope[prefix] || null;
    }
    return undefined; // undeclared
  }

  /** Explicit bindings (e.g. <sch:ns>) win over the node's in-scope namespaces. */
  function resolvePrefix(prefix, ctx, node) {
    if (prefix === null) return null;
    if (ctx && ctx.nsBindings && hasOwn(ctx.nsBindings, prefix)) return ctx.nsBindings[prefix] || null;
    return lookupNamespace(node, prefix);
  }

  function collectDescendants(node, includeSelf, out = []) {
    if (includeSelf) out.push(node);
    if (node.children) for (const c of node.children) if (c.kind !== 'attr') collectDescendants(c, true, out);
    return out;
  }

  /** Cached element-only children (avoids re-filtering per axis call). */
  function elemChildren(node) {
    if (node._elems !== undefined) return node._elems;
    node._elems = node.children
      ? node.children.filter((c) => c.kind === 'element')
      : [];
    return node._elems;
  }

  function axisNodes(node, axis) {
    switch (axis) {
      case 'child': return node.children ? node.children.filter((c) => c.kind !== 'attr') : [];
      case 'attribute': return node.kind === 'element' ? node.children.filter((c) => c.kind === 'attr') : [];
      case 'parent': return node.parent ? [node.parent] : [];
      case 'self': return [node];
      case 'descendant':
      case 'descendant-or-self':
        return collectDescendants(node, axis === 'descendant-or-self');
      case 'ancestor':
      case 'ancestor-or-self': {
        const out = [];
        if (axis === 'ancestor-or-self' && node.kind !== 'root') out.push(node);
        for (let n = node.parent; n; n = n.parent) if (n.kind !== 'root') out.push(n);
        return out;
      }
      case 'following-sibling':
      case 'preceding-sibling': {
        if (node.kind === 'attr' || !node.parent) return [];
        const sibs = node.parent.children.filter((c) => c.kind !== 'attr');
        const at = sibs.indexOf(node);
        return axis === 'following-sibling' ? sibs.slice(at + 1) : sibs.slice(0, at);
      }
      case 'following':
      case 'preceding': {
        // doc-order neighbours, excluding ancestors/descendants/attrs/self
        const exclude = new Set();
        for (let n = node; n; n = n.parent) exclude.add(n.index);
        const addDesc = (n) => { if (n.children) for (const c of n.children) { exclude.add(c.index); addDesc(c); } };
        addDesc(node);
        const all = collectDescendants(Xml.rootOf(node), false);
        return all.filter((c) => c.kind !== 'attr' && !exclude.has(c.index) &&
          (axis === 'following' ? c.index > node.index : c.index < node.index));
      }
      default:
        throw new XPathRuntimeError(`unsupported axis '${axis}'`);
    }
  }

  function matchesNodeTest(node, test, nsCtx, expression) {
    switch (test.kind) {
      case 'wildcard':
        return node.kind === 'element' || node.kind === 'attr';
      case 'prefixWildcard': {
        if (node.kind !== 'element' && node.kind !== 'attr') return false;
        const uri = resolvePrefix(test.prefix, nsCtx, nsCtx ? nsCtx.node : node);
        if (uri === undefined) throw new XPathRuntimeError(`undeclared namespace prefix '${test.prefix}'`, expression);
        return node.ns === uri;
      }
      case 'name': {
        if (node.kind !== 'element' && node.kind !== 'attr') return false;
        if (test.prefix === '*') return node.ns !== null && node.local === test.local; // *:local
        if (test.prefix) {
          const uri = resolvePrefix(test.prefix, nsCtx, nsCtx ? nsCtx.node : node);
          if (uri === undefined) throw new XPathRuntimeError(`undeclared namespace prefix '${test.prefix}'`, expression);
          return node.ns === uri && node.local === test.local;
        }
        return node.ns === null && node.local === test.local;
      }
      case 'type':
        switch (test.type) {
          case 'node': return true;
          case 'text': return node.kind === 'text';
          case 'comment': return node.kind === 'comment';
          case 'processing-instruction': return node.kind === 'pi' && (!test.name || test.name === node.name);
          default: throw new XPathRuntimeError(`unsupported node test '${test.type}'`, expression);
        }
      default:
        throw new XPathRuntimeError('unsupported node test kind', expression);
    }
  }

  // ------------------------------------------------------------------
  // comparison semantics
  // ------------------------------------------------------------------

  /** XPath 2.0 lexical cast to boolean: cbc:ChargeIndicator = false(). */
  function castToBooleanForCompare(item) {
    if (typeof item === 'boolean') return item;
    if (typeof item === 'number') return toBoolean(item);
    if (typeof item === 'string') {
      const t = U.collapseWhitespace(item);
      if (t === 'true' || t === '1') return true;
      if (t === 'false' || t === '0' || t === '') return false;
      return item.length > 0;
    }
    if (item && item.kind) {
      const s = Xml.nodeStringValue(item), t = U.collapseWhitespace(s);
      if (t === 'true' || t === '1') return true;
      if (t === 'false' || t === '0' || t === '') return false;
      return s.length > 0;
    }
    return toBoolean(item);
  }

  const atomicStringValue = (a) =>
    typeof a === 'string' ? a
    : typeof a === 'number' ? numberToString(a)
    : typeof a === 'boolean' ? a ? 'true' : 'false'
    : a && a.kind ? Xml.nodeStringValue(a)
    : isDateValue(a) ? a.lexical || ''
    : String(a);

  function pairCmp(op, a, b) {
    // XPath 2.0 general comparison: untyped values adapt to the other
    // operand's type (matches queryBinding="xslt2" schematrons).
    if (typeof a === 'boolean' || typeof b === 'boolean') {
      const x = castToBooleanForCompare(a), y = castToBooleanForCompare(b);
      return op === '=' ? x === y : x !== y;
    }
    if (isDateValue(a) && isDateValue(b)) {
      const x = dateToNumber(a), y = dateToNumber(b);
      return !(Number.isNaN(x) || Number.isNaN(y)) && (op === '=' ? x === y : x !== y);
    }
    if (isDateValue(a) || isDateValue(b)) {
      const x = atomicStringValue(a), y = atomicStringValue(b);
      return op === '=' ? x === y : x !== y;
    }
    if (typeof a === 'number' || typeof b === 'number') {
      const x = toNumber(a), y = toNumber(b);
      if (Number.isNaN(x) || Number.isNaN(y)) return op === '!='; // NaN != y is true
      return op === '=' ? x === y : x !== y;
    }
    const x = atomicStringValue(a), y = atomicStringValue(b);
    return op === '=' ? x === y : x !== y;
  }

  const numOrder = (op, x, y) => {
    switch (op) {
      case 'eq': return x === y;
      case 'ne': return x !== y;
      case 'lt': return x < y;
      case 'le': return x <= y;
      case 'gt': return x > y;
      case 'ge': return x >= y;
      default: throw new XPathRuntimeError(`bad atomic operator '${op}'`);
    }
  };
  const applyOp = (op, cmp, zero) => numOrder(op, cmp, zero);

  function atomicCmp(op, a, b) {
    if (isDateValue(a) && isDateValue(b)) return numOrder(op, dateToNumber(a), dateToNumber(b));
    if (typeof a === 'boolean' || typeof b === 'boolean') {
      return applyOp(op, castToBooleanForCompare(a) === castToBooleanForCompare(b) ? 0 : 1, 0);
    }
    if (typeof a === 'string' && typeof b === 'string') {
      return applyOp(op, a < b ? -1 : a > b ? 1 : 0, 0);
    }
    if (typeof a === 'string' || typeof b === 'string') {
      const x = toNumber(a), y = toNumber(b);
      if (!Number.isNaN(x) && !Number.isNaN(y)) return numOrder(op, x, y);
      const sx = atomicStringValue(a), sy = atomicStringValue(b);
      return applyOp(op, sx < sy ? -1 : sx > sy ? 1 : 0, 0);
    }
    return numOrder(op, toNumber(a), toNumber(b));
  }

  function compareValues(op, l, r, expression) {
    const isKeyword = op === 'eq' || op === 'ne' || op === 'lt' || op === 'le' || op === 'gt' || op === 'ge';
    const L = asItems(l), R = asItems(r);
    if (!L.length || !R.length) return false;

    if (op === '=' || op === '!=') {
      // general comparison: existential over all pairs
      for (const a of L) for (const b of R) if (pairCmp(op, a, b)) return true;
      return false;
    }
    if (isKeyword) {
      for (const a of L) for (const b of R) if (atomicCmp(op, a, b)) return true;
      return false;
    }
    // ordering operators < <= > >= : date-aware numeric comparison
    for (const a of L) {
      for (const b of R) {
        if (typeof a === 'boolean' || typeof b === 'boolean') {
          if (applyOrder(op, castToBooleanForCompare(a) ? 1 : 0, castToBooleanForCompare(b) ? 1 : 0)) return true;
          continue;
        }
        if (isDateValue(a) && isDateValue(b)) {
          if (applyOrder(op, dateToNumber(a), dateToNumber(b))) return true;
          continue;
        }
        if (isDateValue(a) || isDateValue(b)) {
          const dt = isDateValue(a) ? a : b;
          const parsed = NS.DateTime.parse(dt.__xs, String(atomicStringValue(isDateValue(a) ? b : a)));
          if (parsed && applyOrder(op, dateToNumber(dt), dateToNumber(parsed))) return true;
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
      case '<': return x < y;
      case '<=': return x <= y;
      case '>': return x > y;
      case '>=': return x >= y;
      default: throw new XPathRuntimeError(`bad ordering operator '${op}'`);
    }
  }

  // ------------------------------------------------------------------
  // evaluator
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
      this.functions = functions || null; // custom (embedded schematron) functions
      this.globalVars = globalVars || null; // schema-level let variables
    }

    withVars(vars) { return new Context(this.node, this.pos, this.size, vars, this.doc, this.expression, this.nsBindings, this.functions, this.globalVars); }
    withNode(node, pos, size, vars) { return new Context(node, pos, size, vars || this.vars, this.doc, this.expression, this.nsBindings, this.functions, this.globalVars); }
    rootNode() { return this.doc || Xml.rootOf(this.node); }
  }

  function evaluate(ast, ctx) {
    switch (ast.t) {
      case 'lit': return ast.v;
      case 'num': return ast.v;
      case 'var': {
        for (let vars = ctx.vars; vars; vars = Object.getPrototypeOf(vars)) {
          if (hasOwn(vars, ast.name)) return vars[ast.name];
        }
        throw new XPathRuntimeError(`undefined variable $${ast.name}`, ctx.expression);
      }
      case 'or': return toBoolean(evaluate(ast.l, ctx)) || toBoolean(evaluate(ast.r, ctx));
      case 'and': return toBoolean(evaluate(ast.l, ctx)) && toBoolean(evaluate(ast.r, ctx));
      case 'cmp': return compareValues(ast.op, evaluate(ast.l, ctx), evaluate(ast.r, ctx), ctx.expression);
      case 'arith': {
        const a = toNumber(evaluate(ast.l, ctx)), b = toNumber(evaluate(ast.r, ctx));
        switch (ast.op) {
          case '+': return a + b;
          case '-': return a - b;
          case '*': return a * b;
          case 'div': return a / b;
          case 'mod': return Number.isNaN(a) || Number.isNaN(b) || b === 0 ? NaN : a % b;
          default: throw new XPathRuntimeError(`bad arithmetic operator '${ast.op}'`, ctx.expression);
        }
      }
      case 'neg': return -toNumber(evaluate(ast.e, ctx), ctx.expression);
      case 'union': {
        const l = nodeItems(evaluate(ast.l, ctx), ctx.expression);
        const r = nodeItems(evaluate(ast.r, ctx), ctx.expression);
        return sortNodesUnique(l.concat(r));
      }
      case 'range': {
        const from = Math.round(toNumber(evaluate(ast.l, ctx))), to = Math.round(toNumber(evaluate(ast.r, ctx)));
        if (Number.isNaN(from) || Number.isNaN(to) || from > to) return [];
        const out = [];
        for (let v = from; v <= to; v++) out.push(v);
        return out;
      }
      case 'castable': {
        const items = asItems(evaluate(ast.e, ctx));
        return items.length > 0 && NS.XPathFunctions.tryCast(ast.typeName, items[0]).ok;
      }
      case 'cast': {
        const items = asItems(evaluate(ast.e, ctx));
        if (!items.length) throw new XPathRuntimeError(`cannot cast empty sequence to ${ast.typeName}`, ctx.expression);
        const r = NS.XPathFunctions.tryCast(ast.typeName, items[0]);
        if (!r.ok) throw new XPathRuntimeError(`cannot cast '${toString(items[0])}' to ${ast.typeName}`, ctx.expression);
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
        return toBoolean(evaluate(ast.cond, ctx)) ? evaluate(ast.then, ctx) : evaluate(ast.else, ctx);
      case 'quant': {
        const vars = Object.create(ctx.vars || null);
        return ast.kind === 'some'
          ? evalQuant(ast.bindings, 0, vars, ast.test, ctx)
          : evalQuantAll(ast.bindings, 0, vars, ast.test, ctx);
      }
      case 'for': {
        const results = [];
        evalFor(ast.bindings, 0, Object.create(ctx.vars || null), ast.ret, ctx, results);
        return results;
      }
      case 'path': return evaluatePath(ast, ctx);
      case 'call': return NS.XPathFunctions.callFunction(ast.name, ast.args, ctx, evaluate);
      default: throw new XPathRuntimeError(`unknown AST node '${ast.t}'`, ctx.expression);
    }
  }

  /** some: true when any variable combination satisfies the test. */
  function evalQuant(bindings, idx, vars, test, ctx) {
    if (idx === bindings.length) return toBoolean(evaluate(test, ctx.withVars(vars)));
    const b = bindings[idx];
    const items = asItems(evaluate(b.expr, ctx));
    const nextVars = Object.create(vars);
    nextVars[b.name] = null;
    for (const item of items) {
      nextVars[b.name] = item;
      if (evalQuant(bindings, idx + 1, nextVars, test, ctx)) return true;
    }
    return false;
  }

  /** every: true only when all variable combinations satisfy the test. */
  function evalQuantAll(bindings, idx, vars, test, ctx) {
    if (idx === bindings.length) return toBoolean(evaluate(test, ctx.withVars(vars)));
    const b = bindings[idx];
    const items = asItems(evaluate(b.expr, ctx));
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
      const v = evaluate(ret, ctx.withVars(vars));
      if (Array.isArray(v)) results.push(...v);
      else results.push(v);
      return;
    }
    const b = bindings[idx];
    const items = asItems(evaluate(b.expr, ctx));
    const nextVars = Object.create(vars);
    nextVars[b.name] = null;
    for (const item of items) {
      nextVars[b.name] = item;
      evalFor(bindings, idx + 1, nextVars, ret, ctx, results);
    }
  }

  function nodeItems(v, expression) {
    const items = asItems(v);
    for (const it of items) {
      if (!isNode(it)) throw new XPathRuntimeError('union operand must be node sequences', expression);
    }
    return items;
  }

  function applyPredicates(nodes, preds, baseCtx) {
    let current = nodes;
    for (const pred of preds) {
      const next = [], size = current.length;
      for (let i = 0; i < size; i++) {
        const node = current[i];
        const value = evaluate(pred, baseCtx.withNode(node, i + 1, size));
        if (typeof value === 'number') {
          if (!Number.isNaN(value) && Math.round(value) === i + 1) next.push(node);
        } else if (toBoolean(value)) next.push(node);
      }
      current = next;
    }
    return current;
  }

  function evaluatePath(ast, ctx) {
    let startNodes;
    if (ast.start.kind === 'root') startNodes = [ctx.rootNode()];
    else if (ast.start.kind === 'self') startNodes = [ctx.node];
    else {
      const v = evaluate(ast.start.e, ctx);
      const items = asItems(v);
      if (!items.every(isNode)) {
        if (ast.steps.length > 0 || (ast.preds && ast.preds.length > 0)) {
          throw new XPathRuntimeError('cannot apply path steps or predicates to atomic values', ctx.expression);
        }
        return v; // raw atomic value(s), unwrapped
      }
      startNodes = sortNodesUnique(items);
    }

    let current = startNodes;
    if (ast.preds && ast.preds.length > 0 && ast.start.kind === 'expr') {
      current = applyPredicates(current, ast.preds, ctx);
    }

    for (const step of ast.steps) {
      const singleSource = current.length === 1;
      const hasPreds = step.preds && step.preds.length > 0;

      if (step.axis === 'function' || step.axis === 'exprStep') {
        // XPath 3 style steps evaluated with the context item:
        //   cbc:Note[1]/tokenize(. , '#.+#')[last()]   (function)
        //   //(cac:InvoiceLine|cac:CreditNoteLine)/xs:decimal(...)  (expr)
        const seen = new Set();
        let next = [];
        for (const node of current) {
          let items = asItems(
            step.axis === 'function'
              ? NS.XPathFunctions.callFunction(step.call.name, step.call.args, ctx.withNode(node, 1, 1), evaluate)
              : evaluate(step.expr, ctx.withNode(node, 1, 1))
          );
          if (hasPreds) items = applyPredicates(items, step.preds, ctx.withNode(node));
          for (const it of items) {
            if (isNode(it)) {
              if (!seen.has(it.index)) { seen.add(it.index); next.push(it); }
            } else next.push(it);
          }
        }
        current = next.every(isNode) ? sortNodesUnique(next) : next;
        if (current.length === 0) break;
        continue;
      }

      // regular axis step
      if (singleSource && !hasPreds) {
        // fast path: single source node, no predicates -> results from a
        // single axis traversal are already doc-order unique (skip Set+sort)
        const node = current[0];
        let base;
        try {
          base = axisNodes(node, step.axis);
        } catch (e) {
          if (node.kind === 'root' && (step.axis === 'parent' || step.axis === 'self')) { current = []; break; }
          throw e;
        }
        let next = [];
        for (const cand of base) {
          if (matchesNodeTest(cand, step.test, ctx, ctx.expression)) next.push(cand);
        }
        current = next;
        if (current.length === 0) break;
        continue;
      }

      // general case: multiple source nodes or predicates
      const seen = new Set();
      let next = [];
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
        const result = hasPreds ? applyPredicates(matched, step.preds, ctx.withNode(node)) : matched;
        for (const it of result) {
          if (isNode(it)) {
            if (!seen.has(it.index)) { seen.add(it.index); next.push(it); }
          } else next.push(it);
        }
      }

      const allNodes = next.every(isNode);
      current = allNodes ? sortNodesUnique(next) : next;
      if (current.length === 0) break;
    }
    return current;
  }

  NS.XPathEval = {
    evaluate,
    Context,
    toBoolean,
    toNumber,
    toString,
    numberToString,
    stringToNumber,
    atomize,
    asItems,
    isNodeList: (v) => Array.isArray(v) && v.every(isNode),
    isDateValue,
    dateToNumber,
    sortNodesUnique,
    lookupNamespace,
    axisNodes,
    nodeStringValue: Xml.nodeStringValue,
    XPathRuntimeError,
  };
})(NS);
