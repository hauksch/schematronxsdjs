// ==================== XPath function library ====================
// Full XPath 1.0 core function library plus the XPath 2.0 / EXSLT functions
// commonly referenced by real-world Schematron files (EN 16931, XRechnung,
// ZUGFeRD): matches, tokenize, replace, string-join, ends-with, exists,
// empty, min/max/avg, abs, upper/lower-case, distinct-values, xs:* casts.

(function (NS) {
  'use strict';

  const U = NS.Util;
  const E = NS.XPathEval;
  const Xml = NS.Xml;
  // NOTE: NS.DateTime / NS.XsdRegex are resolved lazily inside the function
  // bodies because their defining modules load after this file.

  const registry = new Map();

  class XPathFunctionError extends U.ValidationError {
    constructor(message, expression) {
      super(message);
      this.name = 'XPathFunctionError';
      this.expression = expression || null;
    }
  }

  function register(names, arityMin, arityMax, impl) {
    const f = { arityMin, arityMax, impl };
    for (const n of names) registry.set(n, f);
  }

  function nodes(v) {
    if (Array.isArray(v)) {
      for (const x of v) {
        if (!(x && typeof x === 'object' && x.kind)) {
          throw new XPathFunctionError('expected a node-set');
        }
      }
      return v;
    }
    if (v && typeof v === 'object' && v.kind) return [v];
    throw new XPathFunctionError('expected a node-set');
  }

  function str(v) {
    return E.toString(v);
  }

  function num(v) {
    return E.toNumber(v);
  }

  function bool(v) {
    return E.toBoolean(v);
  }

  function seqOf(v) {
    if (Array.isArray(v)) return v;
    return [v];
  }

  function stringValuesOf(seq) {
    const out = [];
    for (const item of seqOf(seq)) {
      out.push(typeof item === 'object' && item && item.kind ? Xml.nodeStringValue(item) : E.toString(item));
    }
    return out;
  }

  // ------------------------------------------------------------------
  // Node set functions
  // ------------------------------------------------------------------

  register(['last'], 0, 0, (args, ctx) => ctx.size);

  register(['position'], 0, 0, (args, ctx) => ctx.pos);

  register(['count'], 1, 1, (args) => {
    const v = args[0];
    if (Array.isArray(v)) return v.length;
    return 1;
  });

  register(['id'], 1, 1, (args, ctx) => {
    const ids = stringValuesOf(args[0]);
    const doc = ctx.rootNode();
    const out = [];
    // find candidate ID attributes: unqualified attribute named "id" (or
    // xml:id); real ID-typing requires a schema which we do not have here.
    const index = getIdIndex(doc);
    for (const wanted of ids) {
      const el = index.get(wanted);
      if (el) out.push(el);
    }
    return E.sortNodesUnique(out);
  });

  const idIndexCache = new WeakMap();

  function getIdIndex(doc) {
    let index = idIndexCache.get(doc);
    if (!index) {
      index = new Map();
      const stack = [doc];
      while (stack.length) {
        const n = stack.pop();
        if (n.kind === 'element') {
          for (const c of n.children) {
            if (c.kind === 'attr' && c.ns === null && (c.local === 'id' || c.name === 'xml:id')) {
              if (!index.has(c.value)) index.set(c.value, n);
            }
          }
        }
        if (n.children) {
          for (const c of n.children) if (c.kind === 'element') stack.push(c);
        }
      }
      idIndexCache.set(doc, index);
    }
    return index;
  }

  register(['local-name'], 0, 1, (args, ctx) => {
    const node = pickSingleNode(args, ctx, 'local-name');
    if (!node) return '';
    return node.local || '';
  });

  register(['namespace-uri'], 0, 1, (args, ctx) => {
    const node = pickSingleNode(args, ctx, 'namespace-uri');
    if (!node) return '';
    if (node.kind !== 'element' && node.kind !== 'attr') return '';
    return node.ns || '';
  });

  register(['name'], 0, 1, (args, ctx) => {
    const node = pickSingleNode(args, ctx, 'name');
    if (!node) return '';
    return node.name || '';
  });

  function pickSingleNode(args, ctx, fnName) {
    if (args.length === 0) return ctx.node.kind === 'root' ? null : ctx.node;
    const list = nodes(args[0]);
    if (list.length === 0) return null;
    return E.sortNodesUnique(list)[0];
  }

  register(['generate-id'], 0, 1, (args, ctx) => {
    const node = pickSingleNode(args, ctx, 'generate-id');
    if (!node) return '';
    return 'n' + node.index;
  });

  // ------------------------------------------------------------------
  // String functions
  // ------------------------------------------------------------------

  register(['string'], 0, 1, (args, ctx) => {
    if (args.length === 0) return Xml.nodeStringValue(ctx.node);
    return str(args[0]);
  });

  register(['concat'], 2, Infinity, (args) => args.map(str).join(''));

  register(['starts-with'], 2, 2, (args) => str(args[0]).startsWith(str(args[1])));

  register(['ends-with'], 2, 2, (args) => str(args[0]).endsWith(str(args[1]))); // XPath 2.0

  register(['contains'], 2, 2, (args) => str(args[0]).includes(str(args[1])));

  register(['substring-before'], 2, 2, (args) => {
    const s = str(args[0]);
    const m = str(args[1]);
    if (m === '') return '';
    const i = s.indexOf(m);
    return i < 0 ? '' : s.slice(0, i);
  });

  register(['substring-after'], 2, 2, (args) => {
    const s = str(args[0]);
    const m = str(args[1]);
    if (m === '') return s;
    const i = s.indexOf(m);
    return i < 0 ? '' : s.slice(i + m.length);
  });

  register(['substring'], 2, 3, (args) => {
    // XPath 1.0 spec: characters at positions p (1-based) where
    // p >= round(start) and p < round(start) + round(length)
    const s = str(args[0]);
    const start = roundHalfUp(num(args[1]));
    const length = args.length === 3 ? roundHalfUp(num(args[2])) : Infinity;
    if (Number.isNaN(start) || Number.isNaN(length)) return '';
    let out = '';
    for (let p = 1; p <= s.length; p++) {
      if (p >= start && p < start + length) out += s[p - 1];
    }
    return out;
  });

  function roundHalfUp(n) {
    if (Number.isNaN(n)) return NaN;
    if (n === Infinity || n === -Infinity) return n;
    return Math.floor(n + 0.5);
  }

  register(['string-length'], 0, 1, (args, ctx) => {
    if (args.length === 0) {
      if (ctx.node.kind === 'root') throw new XPathFunctionError('string-length() without arguments requires a context item');
      return Xml.nodeStringValue(ctx.node).length;
    }
    return str(args[0]).length;
  });

  register(['normalize-space'], 0, 1, (args, ctx) => {
    const s = args.length === 0
      ? (ctx.node.kind === 'root' ? '' : Xml.nodeStringValue(ctx.node))
      : str(args[0]);
    return s.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '').replace(/[ \t\r\n]+/g, ' ');
  });

  register(['normalize-unicode'], 1, 2, (args) => {
    // JS engines expose String.prototype.normalize (ES6+) - available in V8.
    const s = str(args[0]);
    const form = args.length === 2 ? str(args[1]) : 'NFC';
    if (s.normalize) return s.normalize(form === '' ? 'NFC' : form);
    return s;
  });

  register(['translate'], 3, 3, (args) => {
    const s = str(args[0]);
    const from = str(args[1]);
    const to = str(args[2]);
    const map = new Map();
    for (let i = 0; i < from.length; i++) {
      if (!map.has(from[i])) map.set(from[i], i < to.length ? to[i] : '');
    }
    let out = '';
    for (const ch of s) {
      out += map.has(ch) ? map.get(ch) : ch;
    }
    return out;
  });

  register(['upper-case'], 1, 1, (args) => str(args[0]).toUpperCase());

  register(['lower-case'], 1, 1, (args) => str(args[0]).toLowerCase());

  register(['matches'], 2, 3, (args) => {
    const s = str(args[0]);
    const re = NS.XsdRegex.compile(str(args[1]), { anchored: false, flags: args.length === 3 ? str(args[2]) : '' });
    return re.test(s);
  });

  register(['tokenize'], 2, 3, (args) => {
    const s = str(args[0]);
    const pattern = str(args[1]);
    const flags = args.length === 3 ? str(args[2]) : '';
    if (s === '') return [];
    const re = NS.XsdRegex.compile(pattern, { anchored: false, flags });
    const parts = s.split(re);
    // XPath: separator must not match empty string
    return parts;
  });

  register(['replace'], 3, 4, (args) => {
    const s = str(args[0]);
    const pattern = str(args[1]);
    const replacement = str(args[2]);
    const flags = args.length === 4 ? str(args[3]) : '';
    const re = NS.XsdRegex.compile(pattern, { anchored: false, flags, global: true });
    return s.replace(re, translateReplacement(replacement));
  });

  function translateReplacement(xsltRepl) {
    // XSLT/XPath replacement syntax ($1..$9 group refs) is directly
    // compatible with JS replacement strings for the common cases.
    return xsltRepl;
  }

  register(['string-join'], 2, 2, (args) => {
    const parts = stringValuesOf(args[0]);
    const sep = str(args[1]);
    return parts.join(sep);
  });

  register(['codepoints-to-string'], 1, 1, (args) => {
    const codes = seqOf(args[0]).map((x) => Math.round(num(x)));
    return String.fromCodePoint(...codes);
  });

  register(['string-to-codepoints'], 1, 1, (args) => {
    const s = str(args[0]);
    const out = [];
    for (const ch of s) out.push(ch.codePointAt(0));
    return out;
  });

  register(['encode-for-uri'], 1, 1, (args) => encodeURIComponent(str(args[0]).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())));
  register(['escape-html-uri'], 1, 1, (args) => str(args[0]));
  register(['iri-to-uri'], 1, 1, (args) => str(args[0]));

  // ------------------------------------------------------------------
  // Boolean functions
  // ------------------------------------------------------------------

  register(['boolean'], 1, 1, (args) => bool(args[0]));
  register(['not'], 1, 1, (args) => !bool(args[0]));
  register(['true'], 0, 0, () => true);
  register(['false'], 0, 0, () => false);
  register(['lang'], 1, 1, (args, ctx) => {
    const wanted = str(args[0]).toLowerCase();
    let n = ctx.node;
    while (n && n.kind !== 'root') {
      if (n.kind === 'element') {
        for (const c of n.children) {
          if (c.kind === 'attr' && c.name === 'xml:lang') {
            const v = c.value.toLowerCase();
            if (v === wanted) return true;
            const prefix = wanted + '-';
            if (v.startsWith(prefix)) return true;
          }
        }
      }
      n = n.parent;
    }
    return false;
  });

  register(['exists'], 1, 1, (args) => seqOf(args[0]).length > 0);
  register(['empty'], 1, 1, (args) => seqOf(args[0]).length === 0);

  register(['deep-equal'], 2, 2, (args) => {
    const a = stringValuesOf(args[0]);
    const b = stringValuesOf(args[1]);
    return a.length === b.length && a.every((x, i) => x === b[i]);
  });

  // ------------------------------------------------------------------
  // Number functions
  // ------------------------------------------------------------------

  register(['number'], 0, 1, (args, ctx) => {
    if (args.length === 0) {
      if (ctx.node.kind === 'root') throw new XPathFunctionError('number() without arguments requires a context item');
      return E.stringToNumber(Xml.nodeStringValue(ctx.node));
    }
    return num(args[0]);
  });

  register(['sum'], 1, 1, (args) => {
    let total = 0;
    for (const item of seqOf(args[0])) {
      total += num(item);
      if (Number.isNaN(total)) return NaN;
    }
    return total;
  });

  register(['min'], 1, 1, (args) => {
    const items = seqOf(args[0]);
    if (items.length === 0) return [];
    let best = Infinity;
    for (const item of items) {
      const v = num(item);
      if (Number.isNaN(v)) return NaN;
      if (v < best) best = v;
    }
    return best;
  });

  register(['max'], 1, 1, (args) => {
    const items = seqOf(args[0]);
    if (items.length === 0) return [];
    let best = -Infinity;
    for (const item of items) {
      const v = num(item);
      if (Number.isNaN(v)) return NaN;
      if (v > best) best = v;
    }
    return best;
  });

  register(['avg'], 1, 1, (args) => {
    const items = seqOf(args[0]);
    if (items.length === 0) return [];
    let total = 0;
    for (const item of items) {
      const v = num(item);
      if (Number.isNaN(v)) return NaN;
      total += v;
    }
    return total / items.length;
  });

  register(['abs'], 1, 1, (args) => Math.abs(num(args[0])));
  register(['round'], 1, 1, (args) => {
    const n = num(args[0]);
    if (Number.isNaN(n) || n === Infinity || n === -Infinity) return n;
    return Math.round(n); // XPath: round half up (towards +inf); JS rounds half up too
  });
  register(['round-half-to-even'], 1, 2, (args) => {
    const n = num(args[0]);
    const precision = args.length === 2 ? Math.round(num(args[1])) : 0;
    if (Number.isNaN(n) || n === Infinity || n === -Infinity) return n;
    const factor = Math.pow(10, precision);
    const scaled = n * factor;
    const floor = Math.floor(scaled);
    const diff = scaled - floor;
    let result;
    if (Math.abs(diff - 0.5) < 1e-12) {
      result = floor % 2 === 0 ? floor : floor + 1;
    } else {
      result = Math.round(scaled);
    }
    return result / factor;
  });
  register(['floor'], 1, 1, (args) => Math.floor(num(args[0])));
  register(['ceiling'], 1, 1, (args) => Math.ceil(num(args[0])));

  register(['format-number'], 2, 3, (args, ctx) => {
    const n = num(args[0]);
    const pattern = str(args[1]);
    const decimalFormat = args.length === 3 ? ctx.decimalFormats && ctx.decimalFormats.get(str(args[2])) : null;
    return formatNumber(n, pattern, decimalFormat);
  });

  function formatNumber(n, pattern, df) {
    df = df || {};
    const decimalSep = df.decimalSeparator || '.';
    const groupingSep = df.groupingSeparator || ',';
    const minusSign = df.minusSign || '-';
    const percent = df.percent || '%';
    const permille = df.permille || '\u2030';
    const infinity = df.infinity || 'Infinity';
    const nan = df.NaN || 'NaN';

    if (Number.isNaN(n)) return nan;
    if (!isFinite(n)) return (n < 0 ? minusSign : '') + infinity;

    let posPattern = pattern;
    let negPattern = null;
    const semi = pattern.indexOf(';');
    if (semi >= 0) {
      posPattern = pattern.slice(0, semi);
      negPattern = pattern.slice(semi + 1);
    }

    let usePattern = posPattern;
    let explicitNegative = false;
    if (n < 0 && negPattern) {
      usePattern = negPattern;
      explicitNegative = true;
    }

    // percent / permille
    let multiplier = 1;
    if (usePattern.includes(percent)) multiplier = 100;
    else if (usePattern.includes(permille)) multiplier = 1000;
    let value = Math.abs(n) * multiplier;

    // split prefix / numeric / suffix
    const m = usePattern.match(/^([^#0,.]*)([#0,.]*)([^#0,.]*)$/);
    if (!m) return String(n);
    let prefix = m[1];
    const numeric = m[2];
    const suffix = m[3];
    if (n < 0 && !explicitNegative) prefix = minusSign + prefix;

    const hasDot = numeric.includes('.');
    const intTemplate = hasDot ? numeric.slice(0, numeric.indexOf('.')) : numeric;
    const fracTemplate = hasDot ? numeric.slice(numeric.indexOf('.') + 1) : '';

    const minInt = (intTemplate.replace(/,/g, '').match(/0/g) || []).length;
    const grouping = numeric.includes(',');
    const minFrac = (fracTemplate.match(/0/g) || []).length;
    const maxFrac = fracTemplate.length;

    const scale = Math.pow(10, maxFrac);
    const scaled = Math.round(value * scale);
    let intString = String(Math.floor(scaled / scale));
    while (intString.length < minInt) intString = '0' + intString;
    if (grouping) intString = groupDigits(intString, groupingSep, 3);

    let fracString = '';
    if (maxFrac > 0) {
      fracString = String(scaled - Math.floor(scaled / scale) * scale);
      fracString = U.repeatString('0', maxFrac).slice(0, maxFrac - fracString.length) + fracString;
      let keep = maxFrac;
      while (keep > minFrac && fracString[keep - 1] === '0') keep--;
      fracString = fracString.slice(0, keep);
    }

    let result = prefix + intString;
    if (fracString.length > 0) result += decimalSep + fracString;
    result += suffix;
    return result;
  }

  function groupDigits(s, sep, size) {
    let out = '';
    let count = 0;
    for (let i = s.length - 1; i >= 0; i--) {
      out = s[i] + out;
      count++;
      if (count % size === 0 && i > 0) out = sep + out;
    }
    return out;
  }

  // ------------------------------------------------------------------
  // Sequence helpers (XPath 2.0)
  // ------------------------------------------------------------------

  register(['reverse'], 1, 1, (args) => seqOf(args[0]).slice().reverse());

  register(['subsequence'], 2, 3, (args) => {
    const items = seqOf(args[0]);
    const start = Math.round(num(args[1]));
    const length = args.length === 3 ? Math.round(num(args[2])) : Infinity;
    const from = Math.max(start, 1);
    const to = Math.min(start + length - 1, items.length);
    if (to < from) return [];
    return items.slice(from - 1, to);
  });

  register(['index-of'], 2, 3, (args) => {
    const items = seqOf(args[0]);
    const wanted = args[1];
    const out = [];
    for (let i = 0; i < items.length; i++) {
      if (E.toString(items[i]) === E.toString(wanted)) out.push(i + 1);
    }
    return out;
  });

  register(['head'], 1, 1, (args) => {
    const items = seqOf(args[0]);
    return items.length ? [items[0]] : [];
  });

  register(['tail'], 1, 1, (args) => seqOf(args[0]).slice(1));

  register(['distinct-values'], 1, 2, (args) => {
    const values = stringValuesOf(args[0]);
    const seen = new Set();
    const out = [];
    for (const v of values) {
      if (!seen.has(v)) {
        seen.add(v);
        out.push(v);
      }
    }
    return out;
  });

  register(['insert-before'], 3, 3, (args) => {
    const items = seqOf(args[0]);
    const pos = Math.round(num(args[1]));
    const inserts = seqOf(args[2]);
    const idx = Math.max(Math.min(pos, items.length + 1), 1) - 1;
    const out = items.slice(0, idx).concat(inserts, items.slice(idx));
    return out;
  });

  register(['remove'], 2, 2, (args) => {
    const items = seqOf(args[0]);
    const pos = Math.round(num(args[1]));
    const out = items.slice();
    if (pos >= 1 && pos <= out.length) out.splice(pos - 1, 1);
    return out;
  });

  register(['unordered'], 1, 1, (args) => seqOf(args[0]));

  register(['exactly-one'], 1, 1, (args) => {
    const items = seqOf(args[0]);
    if (items.length !== 1) throw new XPathFunctionError('exactly-one() expects exactly one item');
    return items;
  });
  register(['one-or-more'], 1, 1, (args) => {
    const items = seqOf(args[0]);
    if (items.length === 0) throw new XPathFunctionError('one-or-more() expects at least one item');
    return items;
  });
  register(['zero-or-one'], 1, 1, (args) => {
    const items = seqOf(args[0]);
    if (items.length > 1) throw new XPathFunctionError('zero-or-one() expects at most one item');
    return items;
  });

  // ------------------------------------------------------------------
  // EXSLT
  // ------------------------------------------------------------------

  register(['exsl:node-set'], 1, 1, (args) => args[0]);
  register(['exsl:object-type'], 1, 1, (args) => {
    const v = args[0];
    if (v && v.kind) return 'node-set';
    if (Array.isArray(v)) return 'node-set';
    if (typeof v === 'number') return 'number';
    if (typeof v === 'boolean') return 'boolean';
    return 'string';
  });

  // ------------------------------------------------------------------
  // xs:* constructor functions (typed values used for comparisons)
  // ------------------------------------------------------------------

  const ATOMIC_TYPES = new Set([
    'string', 'boolean', 'decimal', 'integer', 'int', 'long', 'short', 'byte',
    'nonNegativeInteger', 'nonPositiveInteger', 'positiveInteger', 'negativeInteger',
    'unsignedLong', 'unsignedInt', 'unsignedShort', 'unsignedByte',
    'float', 'double', 'date', 'dateTime', 'time', 'duration', 'gYear',
    'gYearMonth', 'gMonth', 'gMonthDay', 'gDay', 'anyURI', 'untypedAtomic',
    'base64Binary', 'hexBinary', 'QName', 'NOTATION',
  ]);

  for (const typeName of ATOMIC_TYPES) {
    register([`xs:${typeName}`], 1, 1, (args) => castAtomic(typeName, args[0]));
  }

  function castAtomic(typeName, v) {
    // XPath: casting the empty sequence yields the empty sequence
    const items = E.asItems(v);
    if (items.length === 0) return [];
    const s = E.toString(items[0]);
    switch (typeName) {
      case 'string':
        return s;
      case 'untypedAtomic':
        return s;
      case 'boolean':
        if (s === 'true' || s === '1') return true;
        if (s === 'false' || s === '0') return false;
        throw new XPathFunctionError(`cannot cast '${s}' to xs:boolean`);
      case 'date': {
        const d = NS.DateTime.parse('date', s);
        if (!d) throw new XPathFunctionError(`cannot cast '${s}' to xs:date`);
        return d;
      }
      case 'dateTime': {
        const d = NS.DateTime.parse('dateTime', s);
        if (!d) throw new XPathFunctionError(`cannot cast '${s}' to xs:dateTime`);
        return d;
      }
      case 'time': {
        const d = NS.DateTime.parse('time', s);
        if (!d) throw new XPathFunctionError(`cannot cast '${s}' to xs:time`);
        return d;
      }
      case 'duration':
      case 'yearMonthDuration':
      case 'dayTimeDuration': {
        const d = NS.DateTime.parse('duration', s);
        if (!d) throw new XPathFunctionError(`cannot cast '${s}' to xs:duration`);
        return d;
      }
      case 'gYear':
      case 'gYearMonth':
      case 'gMonth':
      case 'gMonthDay':
      case 'gDay': {
        const d = NS.DateTime.parse(typeName, s);
        if (!d) throw new XPathFunctionError(`cannot cast '${s}' to xs:${typeName}`);
        return d;
      }
      case 'anyURI':
      case 'base64Binary':
      case 'hexBinary':
      case 'QName':
      case 'NOTATION':
        return s;
      default:
        // numeric types
        break;
    }
    if (typeName === 'integer' || typeName === 'decimal' || typeName === 'int' || typeName === 'long' ||
        typeName === 'short' || typeName === 'byte' || typeName.startsWith('non') ||
        typeName.startsWith('positive') || typeName.startsWith('negative') || typeName.startsWith('unsigned')) {
      const n = E.stringToNumber(s);
      if (Number.isNaN(n)) throw new XPathFunctionError(`cannot cast '${s}' to xs:${typeName}`);
      if (typeName === 'integer' || typeName.startsWith('non') || typeName.startsWith('positive') || typeName.startsWith('negative') || typeName.startsWith('unsigned')) {
        return Math.trunc(n);
      }
      return n;
    }
    // float/double
    const n = Number(s);
    if (Number.isNaN(n) && !/NaN|INF|-INF/i.test(s)) {
      throw new XPathFunctionError(`cannot cast '${s}' to xs:${typeName}`);
    }
    if (/INF/i.test(s)) return s.toUpperCase() === '-INF' ? -Infinity : Infinity;
    return n;
  }

  // date component accessors
  register([
    'year-from-date', 'year-from-dateTime',
  ], 1, 1, (args) => {
    const d = asDate(args[0], 'year-from-*');
    return d.year;
  });
  register([
    'month-from-date', 'month-from-dateTime',
  ], 1, 1, (args) => {
    const d = asDate(args[0], 'month-from-*');
    return d.month;
  });
  register([
    'day-from-date', 'day-from-dateTime',
  ], 1, 1, (args) => {
    const d = asDate(args[0], 'day-from-*');
    return d.day;
  });
  register(['hours-from-dateTime', 'hours-from-time'], 1, 1, (args) => {
    const d = asDate(args[0], 'hours-from-*');
    return d.hour || 0;
  });
  register(['minutes-from-dateTime', 'minutes-from-time'], 1, 1, (args) => {
    const d = asDate(args[0], 'minutes-from-*');
    return d.minute || 0;
  });
  register(['seconds-from-dateTime', 'seconds-from-time'], 1, 1, (args) => {
    const d = asDate(args[0], 'seconds-from-*');
    return d.second || 0;
  });
  register(['timezone-from-dateTime', 'timezone-from-date', 'timezone-from-time'], 1, 1, (args) => {
    const d = asDate(args[0], 'timezone-from-*');
    if (d.tzMinutes === undefined || d.tzMinutes === null) return '';
    const sign = d.tzMinutes < 0 ? '-' : '+';
    const abs = Math.abs(d.tzMinutes);
    return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  });
  register(['days-from-dateDuration', 'days-from-duration'], 1, 1, (args) => {
    const d = asDate(args[0], 'days-from-duration');
    return d.days || 0;
  });
  register(['months-from-duration'], 1, 1, (args) => {
    const d = asDate(args[0], 'months-from-duration');
    return d.months || 0;
  });
  register(['years-from-duration'], 1, 1, (args) => {
    const d = asDate(args[0], 'years-from-duration');
    return d.years || 0;
  });
  register(['hours-from-duration'], 1, 1, (args) => {
    const d = asDate(args[0], 'hours-from-duration');
    return d.hours || 0;
  });
  register(['minutes-from-duration'], 1, 1, (args) => {
    const d = asDate(args[0], 'minutes-from-duration');
    return d.minutes || 0;
  });
  register(['seconds-from-duration'], 1, 1, (args) => {
    const d = asDate(args[0], 'seconds-from-duration');
    return d.seconds || 0;
  });
  register(['current-dateTime'], 0, 0, () => {
    throw new XPathFunctionError('current-dateTime() is not supported (non-deterministic)');
  });
  register(['current-date'], 0, 0, () => {
    throw new XPathFunctionError('current-date() is not supported (non-deterministic)');
  });
  register(['current-time'], 0, 0, () => {
    throw new XPathFunctionError('current-time() is not supported (non-deterministic)');
  });

  function asDate(v, fn) {
    const item = Array.isArray(v) ? (v.length === 1 ? v[0] : v.length === 0 ? null : v[0]) : v;
    if (item && typeof item === 'object' && item.kind) {
      const parsed = NS.DateTime.parse('date', Xml.nodeStringValue(item)) || NS.DateTime.parse('dateTime', Xml.nodeStringValue(item));
      if (parsed) return parsed;
    }
    if (item && E.isDateValue(item)) return item;
    throw new XPathFunctionError(`${fn} expects a date/dateTime/time value`);
  }

  // ------------------------------------------------------------------
  // Entry point
  // ------------------------------------------------------------------

  function callFunction(rawName, args, ctx, evaluate) {
    // normalize fn: prefix
    let name = rawName;
    if (name.startsWith('fn:')) name = name.slice(3);
    if (name.startsWith('exsl:')) {
      if (registry.has(name)) {
        /* fallthrough */
      } else {
        throw new XPathFunctionError(`unsupported EXSLT function '${rawName}'`);
      }
    }

    let entry = registry.get(name);
    if (!entry) {
      // custom (embedded) functions from the schematron, e.g. u:slack
      const custom = ctx && ctx.functions ? ctx.functions[name] : null;
      if (custom) {
        const evaluated = args.map((a) => evaluate(a, ctx));
        return custom.execute(evaluated, ctx, evaluate);
      }
      throw new XPathFunctionError(
        `unknown function '${rawName}()' (available: XPath 1.0 core + common XPath 2.0 functions + schematron-embedded functions)`,
        ctx.expression
      );
    }
    if (args.length < entry.arityMin || args.length > entry.arityMax) {
      throw new XPathFunctionError(
        `wrong number of arguments for '${rawName}()': got ${args.length}, expected ${entry.arityMin}${entry.arityMax === Infinity ? '+' : '-' + entry.arityMax}`,
        ctx.expression
      );
    }
    const evaluated = args.map((a) => evaluate(a, ctx));
    return entry.impl(evaluated, ctx, evaluate, name);
  }

  /** Try to cast a value to an xs: type; used by 'castable as' and 'cast as'. */
  function tryCast(typeName, value) {
    try {
      // strip fn:/xs: prefixes handled by castAtomic via the registry
      const entry = registry.get(typeName.startsWith('xs:') ? typeName : 'xs:' + typeName);
      if (!entry) return { ok: false, value: undefined };
      return { ok: true, value: entry.impl([value], null, (a) => a, typeName) };
    } catch (e) {
      return { ok: false, value: undefined };
    }
  }

  NS.XPathFunctions = {
    callFunction,
    tryCast,
    XPathFunctionError,
    registry,
  };
})(NS);
