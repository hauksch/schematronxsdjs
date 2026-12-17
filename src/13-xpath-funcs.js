// ==================== XPath function library ====================
// Full XPath 1.0 core plus the XPath 2.0 / EXSLT functions commonly used by
// real-world Schematron files (EN 16931, XRechnung, ZUGFeRD): matches,
// tokenize, replace, string-join, ends-with, exists, empty, min/max/avg,
// abs, upper/lower-case, distinct-values, xs:* casts.

(function (NS) {
  'use strict';

  const U = NS.Util;
  const E = NS.XPathEval;
  const Xml = NS.Xml;
  // NS.DateTime / NS.XsdRegex are resolved lazily inside the function bodies
  // because their defining modules load after this file.

  const registry = new Map();

  class XPathFunctionError extends U.ValidationError {
    constructor(message, expression) {
      super(message);
      this.name = 'XPathFunctionError';
      this.expression = expression || null;
    }
  }

  const reg = (names, min, max, impl) => {
    const f = { arityMin: min, arityMax: max, impl };
    for (const n of names) registry.set(n, f);
  };
  const str = E.toString;
  const num = E.toNumber;
  const bool = E.toBoolean;
  const seqOf = (v) => (Array.isArray(v) ? v : [v]);
  const stringValuesOf = (seq) =>
    seqOf(seq).map((item) => (item && typeof item === 'object' && item.kind ? Xml.nodeStringValue(item) : E.toString(item)));
  const roundHalfUp = (n) => (Number.isNaN(n) || n === Infinity || n === -Infinity ? n : Math.floor(n + 0.5));

  // ------------------------------------------------------------------
  // node set functions
  // ------------------------------------------------------------------

  reg(['last'], 0, 0, (a, c) => c.size);
  reg(['position'], 0, 0, (a, c) => c.pos);
  reg(['count'], 1, 1, (a) => (Array.isArray(a[0]) ? a[0].length : 1));
  reg(['id'], 1, 1, (a, c) => {
    const index = getIdIndex(c.rootNode());
    return E.sortNodesUnique(stringValuesOf(a[0]).map((id) => index.get(id)).filter(Boolean));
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
            if (c.kind === 'attr' && c.ns === null && (c.local === 'id' || c.name === 'xml:id') && !index.has(c.value)) {
              index.set(c.value, n);
            }
          }
        }
        if (n.children) for (const c of n.children) if (c.kind === 'element') stack.push(c);
      }
      idIndexCache.set(doc, index);
    }
    return index;
  }

  function pickNode(args, ctx) {
    if (args.length === 0) return ctx.node.kind === 'root' ? null : ctx.node;
    const list = E.sortNodesUnique(nodes(args[0]));
    return list.length ? list[0] : null;
  }
  const nodes = (v) => {
    const list = Array.isArray(v) ? v : [v];
    for (const x of list) {
      if (!(x && typeof x === 'object' && x.kind)) throw new XPathFunctionError('expected a node-set');
    }
    return list;
  };
  const pickName = (fnName) => (args, ctx) => {
    const node = pickNode(args, ctx);
    if (!node) return '';
    return fnName === 'local' ? node.local || '' : fnName === 'uri' ? (node.kind === 'element' || node.kind === 'attr' ? node.ns || '' : '') : node.name || '';
  };

  reg(['local-name'], 0, 1, pickName('local'));
  reg(['namespace-uri'], 0, 1, pickName('uri'));
  reg(['name'], 0, 1, pickName('name'));
  reg(['generate-id'], 0, 1, (a, c) => { const n = pickNode(a, c); return n ? 'n' + n.index : ''; });

  // ------------------------------------------------------------------
  // string functions
  // ------------------------------------------------------------------

  reg(['string'], 0, 1, (a, c) => (a.length === 0 ? Xml.nodeStringValue(c.node) : str(a[0])));
  reg(['concat'], 2, Infinity, (a) => a.map(str).join(''));
  reg(['starts-with'], 2, 2, (a) => str(a[0]).startsWith(str(a[1])));
  reg(['ends-with'], 2, 2, (a) => str(a[0]).endsWith(str(a[1]))); // XPath 2.0
  reg(['contains'], 2, 2, (a) => str(a[0]).includes(str(a[1])));
  reg(['substring-before'], 2, 2, (a) => {
    const m = str(a[1]);
    if (!m) return '';
    const i = str(a[0]).indexOf(m);
    return i < 0 ? '' : str(a[0]).slice(0, i);
  });
  reg(['substring-after'], 2, 2, (a) => {
    const s = str(a[0]), m = str(a[1]);
    if (!m) return s;
    const i = s.indexOf(m);
    return i < 0 ? '' : s.slice(i + m.length);
  });
  reg(['substring'], 2, 3, (a) => {
    // XPath 1.0: characters at positions p (1-based) where
    // p >= round(start) and p < round(start) + round(length)
    const s = str(a[0]);
    const start = roundHalfUp(num(a[1]));
    const length = a.length === 3 ? roundHalfUp(num(a[2])) : Infinity;
    if (Number.isNaN(start) || Number.isNaN(length)) return '';
    let out = '';
    for (let p = 1; p <= s.length; p++) {
      if (p >= start && p < start + length) out += s[p - 1];
    }
    return out;
  });
  reg(['string-length'], 0, 1, (a, c) => (a.length === 0 ? Xml.nodeStringValue(c.node) : str(a[0])).length);
  reg(['normalize-space'], 0, 1, (a, c) =>
    (a.length === 0 ? Xml.nodeStringValue(c.node) : str(a[0])).replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '').replace(/[ \t\r\n]+/g, ' '));
  reg(['normalize-unicode'], 1, 2, (a) => {
    const s = str(a[0]);
    const form = a.length === 2 ? str(a[1]) : 'NFC';
    return s.normalize ? s.normalize(form === '' ? 'NFC' : form) : s;
  });
  reg(['translate'], 3, 3, (a) => {
    const from = str(a[1]), to = str(a[2]);
    const map = new Map();
    for (let i = 0; i < from.length; i++) if (!map.has(from[i])) map.set(from[i], i < to.length ? to[i] : '');
    let out = '';
    for (const ch of str(a[0])) out += map.has(ch) ? map.get(ch) : ch;
    return out;
  });
  reg(['upper-case'], 1, 1, (a) => str(a[0]).toUpperCase());
  reg(['lower-case'], 1, 1, (a) => str(a[0]).toLowerCase());

  const MAX_REGEX_INPUT = 65536; // ReDoS mitigation: cap matched value length
  const checkRegexInput = (s, fn) => {
    if (s.length > MAX_REGEX_INPUT) {
      throw new XPathFunctionError(`${fn}(): input too long for regex matching (${s.length} chars, max ${MAX_REGEX_INPUT})`);
    }
  };
  reg(['matches'], 2, 3, (a) => {
    const input = str(a[0]);
    checkRegexInput(input, 'matches');
    return NS.XsdRegex.compile(str(a[1]), { anchored: false, flags: a.length === 3 ? str(a[2]) : '' }).test(input);
  });
  reg(['tokenize'], 2, 3, (a) => {
    const s = str(a[0]);
    checkRegexInput(s, 'tokenize');
    if (!s) return [];
    return s.split(NS.XsdRegex.compile(str(a[1]), { anchored: false, flags: a.length === 3 ? str(a[2]) : '' }));
  });
  reg(['replace'], 3, 4, (a) => {
    const s = str(a[0]);
    checkRegexInput(s, 'replace');
    return s.replace(
      NS.XsdRegex.compile(str(a[1]), { anchored: false, flags: a.length === 4 ? str(a[3]) : '', global: true }),
      str(a[2]), // $1..$9 group refs are directly compatible with JS
    );
  });
  reg(['string-join'], 2, 2, (a) => stringValuesOf(a[0]).join(str(a[1])));
  reg(['codepoints-to-string'], 1, 1, (a) => String.fromCodePoint(...seqOf(a[0]).map((x) => Math.round(num(x)))));
  reg(['string-to-codepoints'], 1, 1, (a) => {
    const out = [];
    for (const ch of str(a[0])) out.push(ch.codePointAt(0));
    return out;
  });
  reg(['encode-for-uri'], 1, 1, (a) => encodeURIComponent(str(a[0]).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())));
  reg(['escape-html-uri'], 1, 1, (a) => str(a[0]));
  reg(['iri-to-uri'], 1, 1, (a) => str(a[0]));

  // ------------------------------------------------------------------
  // boolean functions
  // ------------------------------------------------------------------

  reg(['boolean'], 1, 1, (a) => bool(a[0]));
  reg(['not'], 1, 1, (a) => !bool(a[0]));
  reg(['true'], 0, 0, () => true);
  reg(['false'], 0, 0, () => false);
  reg(['lang'], 1, 1, (a, c) => {
    const wanted = str(a[0]).toLowerCase();
    for (let n = c.node; n && n.kind !== 'root'; n = n.parent) {
      if (n.kind !== 'element') continue;
      for (const at of n.children) {
        if (at.kind === 'attr' && at.name === 'xml:lang') {
          const v = at.value.toLowerCase();
          if (v === wanted || v.startsWith(wanted + '-')) return true;
        }
      }
    }
    return false;
  });
  reg(['exists'], 1, 1, (a) => seqOf(a[0]).length > 0);
  reg(['empty'], 1, 1, (a) => seqOf(a[0]).length === 0);
  reg(['deep-equal'], 2, 2, (a) => {
    const x = stringValuesOf(a[0]), y = stringValuesOf(a[1]);
    return x.length === y.length && x.every((v, i) => v === y[i]);
  });

  // ------------------------------------------------------------------
  // number functions
  // ------------------------------------------------------------------

  reg(['number'], 0, 1, (a, c) => (a.length === 0 ? E.stringToNumber(Xml.nodeStringValue(c.node)) : num(a[0])));
  reg(['sum'], 1, 1, (a) => {
    let total = 0;
    for (const item of seqOf(a[0])) {
      total += num(item);
      if (Number.isNaN(total)) return NaN;
    }
    return total;
  });
  reg(['min'], 1, 1, (a) => extremum(a[0], Infinity, (x, y) => x < y));
  reg(['max'], 1, 1, (a) => extremum(a[0], -Infinity, (x, y) => x > y));
  reg(['avg'], 1, 1, (a) => {
    const items = seqOf(a[0]);
    if (!items.length) return [];
    let total = 0;
    for (const item of items) {
      const v = num(item);
      if (Number.isNaN(v)) return NaN;
      total += v;
    }
    return total / items.length;
  });

  function extremum(v, init, better) {
    const items = seqOf(v);
    if (!items.length) return [];
    let best = init;
    for (const item of items) {
      const n = num(item);
      if (Number.isNaN(n)) return NaN;
      if (better(n, best)) best = n;
    }
    return best;
  }

  reg(['abs'], 1, 1, (a) => Math.abs(num(a[0])));
  reg(['round'], 1, 1, (a) => {
    const n = num(a[0]);
    return Number.isNaN(n) || n === Infinity || n === -Infinity ? n : Math.round(n); // XPath: half up
  });
  reg(['round-half-to-even'], 1, 2, (a) => {
    const n = num(a[0]);
    if (Number.isNaN(n) || n === Infinity || n === -Infinity) return n;
    const factor = Math.pow(10, a.length === 2 ? Math.round(num(a[1])) : 0);
    const scaled = n * factor;
    const floor = Math.floor(scaled);
    const diff = scaled - floor;
    const rounded = Math.abs(diff - 0.5) < 1e-12 ? (floor % 2 === 0 ? floor : floor + 1) : Math.round(scaled);
    return rounded / factor;
  });
  reg(['floor'], 1, 1, (a) => Math.floor(num(a[0])));
  reg(['ceiling'], 1, 1, (a) => Math.ceil(num(a[0])));
  reg(['format-number'], 2, 3, (a, c) => {
    const df = a.length === 3 && c.decimalFormats ? c.decimalFormats.get(str(a[2])) : null;
    return formatNumber(num(a[0]), str(a[1]), df);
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

    let posPattern = pattern, negPattern = null;
    const semi = pattern.indexOf(';');
    if (semi >= 0) { posPattern = pattern.slice(0, semi); negPattern = pattern.slice(semi + 1); }

    let usePattern = posPattern, explicitNegative = false;
    if (n < 0 && negPattern) { usePattern = negPattern; explicitNegative = true; }

    const multiplier = usePattern.includes(percent) ? 100 : usePattern.includes(permille) ? 1000 : 1;
    const value = Math.abs(n) * multiplier;

    const m = usePattern.match(/^([^#0,.]*)([#0,.]*)([^#0,.]*)$/);
    if (!m) return String(n);
    let prefix = m[1];
    const numeric = m[2], suffix = m[3];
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
    return result + suffix;
  }

  function groupDigits(s, sep, size) {
    let out = '', count = 0;
    for (let i = s.length - 1; i >= 0; i--) {
      out = s[i] + out;
      if (++count % size === 0 && i > 0) out = sep + out;
    }
    return out;
  }

  // ------------------------------------------------------------------
  // sequence helpers (XPath 2.0)
  // ------------------------------------------------------------------

  reg(['reverse'], 1, 1, (a) => seqOf(a[0]).slice().reverse());
  reg(['subsequence'], 2, 3, (a) => {
    const items = seqOf(a[0]);
    const start = Math.round(num(a[1]));
    const length = a.length === 3 ? Math.round(num(a[2])) : Infinity;
    const from = Math.max(start, 1), to = Math.min(start + length - 1, items.length);
    return to < from ? [] : items.slice(from - 1, to);
  });
  reg(['index-of'], 2, 3, (a) => {
    const out = [];
    seqOf(a[0]).forEach((item, i) => { if (E.toString(item) === E.toString(a[1])) out.push(i + 1); });
    return out;
  });
  reg(['head'], 1, 1, (a) => seqOf(a[0]).slice(0, 1));
  reg(['tail'], 1, 1, (a) => seqOf(a[0]).slice(1));
  reg(['distinct-values'], 1, 2, (a) => {
    const seen = new Set(), out = [];
    for (const v of stringValuesOf(a[0])) {
      if (!seen.has(v)) { seen.add(v); out.push(v); }
    }
    return out;
  });
  reg(['insert-before'], 3, 3, (a) => {
    const items = seqOf(a[0]);
    const idx = Math.max(Math.min(Math.round(num(a[1])), items.length + 1), 1) - 1;
    return items.slice(0, idx).concat(seqOf(a[2]), items.slice(idx));
  });
  reg(['remove'], 2, 2, (a) => {
    const out = seqOf(a[0]).slice();
    const pos = Math.round(num(a[1]));
    if (pos >= 1 && pos <= out.length) out.splice(pos - 1, 1);
    return out;
  });
  reg(['unordered'], 1, 1, (a) => seqOf(a[0]));
  for (const [name, condition] of [['exactly-one', 1], ['one-or-more', '1+'], ['zero-or-one', '0-1']]) {
    reg([name], 1, 1, (a) => {
      const items = seqOf(a[0]);
      const ok = condition === 1 ? items.length === 1 : condition === '1+' ? items.length > 0 : items.length <= 1;
      if (!ok) throw new XPathFunctionError(`${name}() cardinality violation (${items.length} items)`);
      return items;
    });
  }

  // ------------------------------------------------------------------
  // EXSLT
  // ------------------------------------------------------------------

  reg(['exsl:node-set'], 1, 1, (a) => a[0]);
  reg(['exsl:object-type'], 1, 1, (a) => {
    const v = a[0];
    if ((v && v.kind) || Array.isArray(v)) return 'node-set';
    if (typeof v === 'number') return 'number';
    if (typeof v === 'boolean') return 'boolean';
    return 'string';
  });

  // ------------------------------------------------------------------
  // xs:* constructor functions (typed values used for comparisons)
  // ------------------------------------------------------------------

  const NUMERIC_TYPES = new Set([
    'integer', 'decimal', 'int', 'long', 'short', 'byte',
    'nonNegativeInteger', 'nonPositiveInteger', 'positiveInteger', 'negativeInteger',
    'unsignedLong', 'unsignedInt', 'unsignedShort', 'unsignedByte',
  ]);
  const ATOMIC_TYPES = new Set([
    ...NUMERIC_TYPES,
    'string', 'boolean', 'float', 'double', 'date', 'dateTime', 'time', 'duration',
    'gYear', 'gYearMonth', 'gMonth', 'gMonthDay', 'gDay', 'anyURI', 'untypedAtomic',
    'base64Binary', 'hexBinary', 'QName', 'NOTATION',
  ]);
  const isIntegerType = (t) => t === 'integer' || /^(non|un)?(Positive|Negative|signed)?/.test(t) && /Integer|int|long|short|byte/.test(t);

  for (const typeName of ATOMIC_TYPES) {
    reg([`xs:${typeName}`], 1, 1, (a) => castAtomic(typeName, a[0]));
  }

  function castAtomic(typeName, v) {
    const items = E.asItems(v);
    if (items.length === 0) return []; // XPath: casting the empty sequence yields ()
    const s = E.toString(items[0]);
    switch (typeName) {
      case 'string': return s;
      case 'untypedAtomic': return s;
      case 'boolean':
        if (s === 'true' || s === '1') return true;
        if (s === 'false' || s === '0') return false;
        throw new XPathFunctionError(`cannot cast '${s}' to xs:boolean`);
      case 'date': return castDate('date', s, typeName);
      case 'dateTime': return castDate('dateTime', s, typeName);
      case 'time': return castDate('time', s, typeName);
      case 'duration':
      case 'yearMonthDuration':
      case 'dayTimeDuration': return castDate('duration', s, typeName);
      case 'gYear':
      case 'gYearMonth':
      case 'gMonth':
      case 'gMonthDay':
      case 'gDay': return castDate(typeName, s, typeName);
      case 'anyURI':
      case 'base64Binary':
      case 'hexBinary':
      case 'QName':
      case 'NOTATION': return s;
      default:
        if (NUMERIC_TYPES.has(typeName)) {
          const n = E.stringToNumber(s);
          if (Number.isNaN(n)) throw new XPathFunctionError(`cannot cast '${s}' to xs:${typeName}`);
          return isIntegerType(typeName) ? Math.trunc(n) : n;
        }
        if (typeName === 'float' || typeName === 'double') {
          if (/INF/i.test(s)) return s.toUpperCase() === '-INF' ? -Infinity : Infinity;
          const n = Number(s);
          if (Number.isNaN(n) && !/NaN/i.test(s)) throw new XPathFunctionError(`cannot cast '${s}' to xs:${typeName}`);
          return n;
        }
        throw new XPathFunctionError(`cannot cast to xs:${typeName}`);
    }
  }

  function castDate(kind, s, typeName) {
    const d = NS.DateTime.parse(kind, s);
    if (!d) throw new XPathFunctionError(`cannot cast '${s}' to xs:${typeName}`);
    return d;
  }

  // date component accessors
  const dateField = (field) => (a) => {
    const item = Array.isArray(a[0]) ? (a[0].length === 1 ? a[0][0] : a[0].length ? a[0][0] : null) : a[0];
    if (item && E.isDateValue(item)) return item[field] || 0;
    if (item && item.kind) {
      const parsed = NS.DateTime.parse('date', Xml.nodeStringValue(item)) || NS.DateTime.parse('dateTime', Xml.nodeStringValue(item));
      if (parsed) return parsed[field] || 0;
    }
    throw new XPathFunctionError('expects a date/dateTime/time value');
  };
  reg(['year-from-date', 'year-from-dateTime'], 1, 1, dateField('year'));
  reg(['month-from-date', 'month-from-dateTime'], 1, 1, dateField('month'));
  reg(['day-from-date', 'day-from-dateTime'], 1, 1, dateField('day'));
  reg(['hours-from-dateTime', 'hours-from-time'], 1, 1, dateField('hour'));
  reg(['minutes-from-dateTime', 'minutes-from-time'], 1, 1, dateField('minute'));
  reg(['seconds-from-dateTime', 'seconds-from-time'], 1, 1, dateField('second'));

  reg(['timezone-from-dateTime', 'timezone-from-date', 'timezone-from-time'], 1, 1, (a) => {
    const d = asDateArg(a);
    if (d.tzMinutes === undefined || d.tzMinutes === null) return '';
    const abs = Math.abs(d.tzMinutes);
    return `${d.tzMinutes < 0 ? '-' : '+'}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  });
  const durationField = (field) => (a) => {
    const d = asDateArg(a);
    return d[field] || 0;
  };
  reg(['days-from-dateDuration', 'days-from-duration'], 1, 1, durationField('days'));
  reg(['months-from-duration'], 1, 1, durationField('months'));
  reg(['years-from-duration'], 1, 1, durationField('years'));
  reg(['hours-from-duration'], 1, 1, durationField('hours'));
  reg(['minutes-from-duration'], 1, 1, durationField('minutes'));
  reg(['seconds-from-duration'], 1, 1, durationField('seconds'));

  function asDateArg(a) {
    const item = Array.isArray(a[0]) ? (a[0].length === 1 ? a[0][0] : a[0].length ? a[0][0] : null) : a[0];
    if (item && item.kind) {
      const s = Xml.nodeStringValue(item);
      const parsed = NS.DateTime.parse('date', s) || NS.DateTime.parse('dateTime', s);
      if (parsed) return parsed;
    }
    if (item && E.isDateValue(item)) return item;
    throw new XPathFunctionError('expects a date/dateTime/time/duration value');
  }

  for (const fn of ['current-dateTime', 'current-date', 'current-time']) {
    reg([fn], 0, 0, () => {
      throw new XPathFunctionError(`${fn}() is not supported (non-deterministic)`);
    });
  }

  // ------------------------------------------------------------------
  // entry point
  // ------------------------------------------------------------------

  function callFunction(rawName, args, ctx, evaluate) {
    let name = rawName.startsWith('fn:') ? rawName.slice(3) : rawName;
    const entry = registry.get(name);
    if (!entry) {
      const custom = ctx && ctx.functions ? ctx.functions[name] : null;
      if (custom) return custom.execute(args.map((a) => evaluate(a, ctx)), ctx, evaluate);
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
    return entry.impl(args.map((a) => evaluate(a, ctx)), ctx, evaluate, name);
  }

  /** Try to cast a value to an xs: type; used by 'castable as' and 'cast as'. */
  function tryCast(typeName, value) {
    try {
      const entry = registry.get(typeName.startsWith('xs:') ? typeName : 'xs:' + typeName);
      return entry ? { ok: true, value: entry.impl([value], null, (a) => a, typeName) } : { ok: false, value: undefined };
    } catch (e) {
      return { ok: false, value: undefined };
    }
  }

  NS.XPathFunctions = { callFunction, tryCast, XPathFunctionError, registry };
})(NS);
