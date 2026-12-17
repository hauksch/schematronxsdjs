// ==================== XSD schema set ====================
// Assembly of XML Schema documents into a component set: global elements,
// types, attributes, attribute groups, groups; include/import resolution
// (with chameleon includes); lazy interpretation of declarations with
// memoization; the complete built-in datatype library.

(function (NS) {
  'use strict';

  const U = NS.Util;
  const Xml = NS.Xml;
  const DateTime = NS.DateTime;

  const XSD_NS = 'http://www.w3.org/2001/XMLSchema';
  const XSI_NS = 'http://www.w3.org/2001/XMLSchema-instance';

  class XsdSchemaError extends U.ValidationError {
    constructor(message, info) {
      super(message);
      this.name = 'XsdSchemaError';
      if (info) Object.assign(this, info);
    }
  }

  // ------------------------------------------------------------------
  // Character / lexical helpers for builtin types
  // ------------------------------------------------------------------

  function isNameStartCharXml(c) {
    return U.isNameStartChar(c) && c !== ':';
  }

  function lexName(v) {
    if (v.length === 0 || !isNameStartCharXml(v[0])) return false;
    for (let i = 1; i < v.length; i++) if (!U.isNameChar(v[i])) return false;
    return true;
  }

  function lexNcName(v) {
    if (v.length === 0 || !isNameStartCharXml(v[0])) return false;
    for (let i = 1; i < v.length; i++) {
      if (!U.isNcNameChar(v[i])) return false;
    }
    return true;
  }

  function lexNmtoken(v) {
    if (v.length === 0) return false;
    for (const ch of v) if (!U.isNameChar(ch)) return false;
    return true;
  }

  function lexDecimal(v) {
    return /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(v);
  }

  function lexFloatDouble(v) {
    return /^([+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?|[+-]?INF|NaN)$/.test(v);
  }

  function lexBoolean(v) {
    return v === 'true' || v === 'false' || v === '1' || v === '0';
  }

  function lexAnyUri(v) {
    // reject forbidden characters (RFC 2396/3986 superset; XSD 1.0 lax)
    for (const ch of v) {
      const c = ch.codePointAt(0);
      if (c <= 0x20 || c === 0x7f) return false;
      if ('<>"{}|\\^`'.includes(ch)) return false;
    }
    return true;
  }

  function lexBase64(v) {
    // allow whitespace between groups; total length (incl. padding) must be
    // a multiple of four, padding only at the very end (1 or 2 '=')
    let total = 0;
    let pad = 0;
    let padSeen = false;
    for (const ch of v) {
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') continue;
      if (ch === '=') {
        if (!padSeen) {
          padSeen = true;
        }
        pad++;
        if (pad > 2) return false;
        total++;
        continue;
      }
      if (padSeen) return false; // data after padding
      if (!/[A-Za-z0-9+/]/.test(ch)) return false;
      total++;
    }
    if (total === 0 || total % 4 !== 0) return false;
    return true;
  }

  function lexHexBinary(v) {
    return /^([0-9a-fA-F]{2})*$/.test(v);
  }

  function lexQName(v) {
    const i = v.indexOf(':');
    if (i < 0) return lexNcName(v);
    return lexNcName(v.slice(0, i)) && lexNcName(v.slice(i + 1));
  }

  // integer range checks via BigInt to survive unsignedLong magnitudes
  function intInRange(v, min, max) {
    if (!/^[+-]?\d+$/.test(v)) return false;
    const n = BigInt(v);
    if (min !== null && n < BigInt(min)) return false;
    if (max !== null && n > BigInt(max)) return false;
    return true;
  }

  /**
   * Built-in datatype table. `lexical` validates the value; `ws` is the
   * whiteSpace normalization the type applies.
   */
  const BUILTINS = {
    anyType: { name: 'anyType', special: true },
    anySimpleType: { name: 'anySimpleType', special: true },

    string: { name: 'string', base: null, ws: 'preserve', lexical: () => true },
    normalizedString: { name: 'normalizedString', base: 'string', ws: 'replace', lexical: () => true },
    token: { name: 'token', base: 'normalizedString', ws: 'collapse', lexical: () => true },
    language: { name: 'language', base: 'token', ws: 'collapse', lexical: (v) => /^[a-zA-Z]{1,8}(-[a-zA-Z0-9]{1,8})*$/.test(v) },
    Name: { name: 'Name', base: 'token', ws: 'collapse', lexical: lexName },
    NCName: { name: 'NCName', base: 'Name', ws: 'collapse', lexical: lexNcName },
    ID: { name: 'ID', base: 'NCName', ws: 'collapse', lexical: lexNcName },
    IDREF: { name: 'IDREF', base: 'NCName', ws: 'collapse', lexical: lexNcName },
    NMTOKEN: { name: 'NMTOKEN', base: 'token', ws: 'collapse', lexical: lexNmtoken },
    ENTITY: { name: 'ENTITY', base: 'NCName', ws: 'collapse', lexical: lexNcName },

    decimal: { name: 'decimal', base: null, ws: 'collapse', lexical: lexDecimal },
    integer: { name: 'integer', base: 'decimal', ws: 'collapse', lexical: (v) => intInRange(v, null, null) },
    nonPositiveInteger: { name: 'nonPositiveInteger', base: 'integer', ws: 'collapse', lexical: (v) => intInRange(v, null, 0) },
    negativeInteger: { name: 'negativeInteger', base: 'nonPositiveInteger', ws: 'collapse', lexical: (v) => intInRange(v, null, -1) },
    long: { name: 'long', base: 'integer', ws: 'collapse', lexical: (v) => intInRange(v, '-9223372036854775808', '9223372036854775807') },
    int: { name: 'int', base: 'long', ws: 'collapse', lexical: (v) => intInRange(v, '-2147483648', '2147483647') },
    short: { name: 'short', base: 'int', ws: 'collapse', lexical: (v) => intInRange(v, '-32768', '32767') },
    byte: { name: 'byte', base: 'short', ws: 'collapse', lexical: (v) => intInRange(v, '-128', '127') },
    nonNegativeInteger: { name: 'nonNegativeInteger', base: 'integer', ws: 'collapse', lexical: (v) => intInRange(v, 0, null) },
    unsignedLong: { name: 'unsignedLong', base: 'nonNegativeInteger', ws: 'collapse', lexical: (v) => intInRange(v, 0, '18446744073709551615') },
    unsignedInt: { name: 'unsignedInt', base: 'unsignedLong', ws: 'collapse', lexical: (v) => intInRange(v, 0, '4294967295') },
    unsignedShort: { name: 'unsignedShort', base: 'unsignedInt', ws: 'collapse', lexical: (v) => intInRange(v, 0, '65535') },
    unsignedByte: { name: 'unsignedByte', base: 'unsignedShort', ws: 'collapse', lexical: (v) => intInRange(v, 0, '255') },
    positiveInteger: { name: 'positiveInteger', base: 'nonNegativeInteger', ws: 'collapse', lexical: (v) => intInRange(v, 1, null) },

    float: { name: 'float', base: null, ws: 'collapse', lexical: lexFloatDouble },
    double: { name: 'double', base: null, ws: 'collapse', lexical: lexFloatDouble },
    boolean: { name: 'boolean', base: null, ws: 'collapse', lexical: lexBoolean },

    date: { name: 'date', base: null, ws: 'collapse', lexical: (v) => DateTime.isValid('date', v) },
    dateTime: { name: 'dateTime', base: null, ws: 'collapse', lexical: (v) => DateTime.isValid('dateTime', v) },
    time: { name: 'time', base: null, ws: 'collapse', lexical: (v) => DateTime.isValid('time', v) },
    duration: { name: 'duration', base: null, ws: 'collapse', lexical: (v) => DateTime.isValid('duration', v) },
    gYear: { name: 'gYear', base: null, ws: 'collapse', lexical: (v) => DateTime.isValid('gYear', v) },
    gYearMonth: { name: 'gYearMonth', base: null, ws: 'collapse', lexical: (v) => DateTime.isValid('gYearMonth', v) },
    gMonth: { name: 'gMonth', base: null, ws: 'collapse', lexical: (v) => DateTime.isValid('gMonth', v) },
    gMonthDay: { name: 'gMonthDay', base: null, ws: 'collapse', lexical: (v) => DateTime.isValid('gMonthDay', v) },
    gDay: { name: 'gDay', base: null, ws: 'collapse', lexical: (v) => DateTime.isValid('gDay', v) },

    anyURI: { name: 'anyURI', base: null, ws: 'collapse', lexical: lexAnyUri },
    base64Binary: { name: 'base64Binary', base: null, ws: 'collapse', lexical: lexBase64 },
    hexBinary: { name: 'hexBinary', base: null, ws: 'collapse', lexical: lexHexBinary },
    QName: { name: 'QName', base: null, ws: 'collapse', lexical: lexQName },
    NOTATION: { name: 'NOTATION', base: null, ws: 'collapse', lexical: lexQName },

    // list types
    NMTOKENS: { name: 'NMTOKENS', base: 'NMTOKEN', list: true, ws: 'collapse', lexical: null, item: 'NMTOKEN' },
    IDREFS: { name: 'IDREFS', base: 'IDREF', list: true, ws: 'collapse', lexical: null, item: 'IDREF' },
    ENTITIES: { name: 'ENTITIES', base: 'ENTITY', list: true, ws: 'collapse', lexical: null, item: 'ENTITY' },
  };

  function isBuiltin(ns, local) {
    return ns === XSD_NS && U.hasOwn(BUILTINS, local);
  }

  // ------------------------------------------------------------------
  // SchemaSet
  // ------------------------------------------------------------------

  class SchemaSet {
    constructor(options) {
      this.opts = options || {};
      this.files = this.opts.files || {};
      this.loadFn = this.opts.load || null;
      // namespace uri -> components
      this.namespaces = new Map();
      this.memo = new Map(); // source node -> compiled component
      // xsd:element nodes are interpreted as particles AND as element
      // declarations - keep separate caches to avoid key collisions
      this.particleMemo = new Map();
      this.errors = [];
      this.loadedDocs = new Set();
      this.substGroups = new Map(); // head key -> member decls[]
    }

    error(message, info) {
      this.errors.push(Object.assign({ message }, info || {}));
    }

    nsEntry(uri) {
      let e = this.namespaces.get(uri);
      if (!e) {
        e = {
          uri,
          elements: new Map(),
          types: new Map(),
          attributes: new Map(),
          attrGroups: new Map(),
          groups: new Map(),
        };
        this.namespaces.set(uri, e);
      }
      return e;
    }

    resolveHref(href, baseUri) {
      const resolved = U.resolveRelative(baseUri, href);
      if (U.hasOwn(this.files, resolved)) return { text: this.files[resolved], path: resolved };
      if (U.hasOwn(this.files, href)) return { text: this.files[href], path: href };
      if (this.loadFn) {
        const text = this.loadFn(resolved, baseUri);
        if (text !== null && text !== undefined) return { text, path: resolved };
      }
      return null;
    }

    /** Load schema documents. entry: path(s) or text(s). */
    load(entries, baseUri) {
      const list = Array.isArray(entries) ? entries : [entries];
      for (const e of list) {
        if (typeof e === 'string') {
          // heuristic: anything containing XML markup is schema text,
          // otherwise it is a path key into the file map / loader
          if (e.includes('<') && e.includes('>')) {
            this.loadText(e, baseUri || '');
          } else {
            this.loadPath(e, baseUri || '');
          }
        } else if (e && typeof e === 'object' && U.hasOwn(e, 'path') && U.hasOwn(e, 'text')) {
          this.loadText(e.text, e.path || '');
        } else {
          throw new TypeError('compileXsd: entries must be strings or {path, text}');
        }
      }
      return this;
    }

    loadPath(path, baseUri) {
      const resolved = this.resolveHref(path, baseUri || '');
      if (!resolved) {
        throw new XsdSchemaError(`cannot resolve schema '${path}'`);
      }
      this.loadText(resolved.text, resolved.path);
    }

    loadText(text, path) {
      const normPath = U.normalizePath(path || '');
      if (this.loadedDocs.has(normPath)) return;
      this.loadedDocs.add(normPath);
      let parsed;
      try {
        parsed = Xml.parse(text, {});
      } catch (e) {
        this.error(`cannot parse schema '${path || '(text)'}': ${e.message}`);
        return;
      }
      this.processSchemaDoc(parsed, normPath);
    }

    processSchemaDoc(parsed, path) {
      const root = parsed.documentElement;
      if (root.ns !== XSD_NS || root.local !== 'schema') {
        this.error(`document '${path || '(text)'}' is not an XML Schema (root <xsd:schema>)`);
        return;
      }
      const targetNs = attrVal(root, 'targetNamespace') || null;
      const efd = attrVal(root, 'elementFormDefault') || 'unqualified';
      const afd = attrVal(root, 'attributeFormDefault') || 'unqualified';

      const ctx = {
        set: this,
        path,
        targetNs,
        efd,
        afd,
      };

      // First pass: include/import references (breadth-first-ish; recursive)
      for (const child of Xml.childElements(root)) {
        if (child.ns !== XSD_NS) continue;
        if (child.local === 'include' || child.local === 'import' || child.local === 'redefine') {
          if (child.local === 'redefine') {
            this.error('xsd:redefine is not supported', { path });
            continue;
          }
          const loc = attrVal(child, 'schemaLocation');
          if (!loc) continue; // import without location: components preloaded
          const resolved = this.resolveHref(loc, path);
          if (!resolved) {
            this.error(`cannot resolve schemaLocation '${loc}' (from '${path || '(text)'}')`);
            continue;
          }
          const normPath = U.normalizePath(resolved.path);
          if (this.loadedDocs.has(normPath)) continue;
          this.loadedDocs.add(normPath);
          let incParsed;
          try {
            incParsed = Xml.parse(resolved.text, {});
          } catch (e) {
            this.error(`cannot parse schema '${resolved.path}': ${e.message}`);
            continue;
          }
          // chameleon: included doc without targetNs adopts includer's ns
          const incRoot = incParsed.documentElement;
          const incTargetNs = attrVal(incRoot, 'targetNamespace') || null;
          if (child.local === 'include' && !incTargetNs) {
            this.processSchemaDocWithNs(incParsed, resolved.path, targetNs, efd, afd);
          } else {
            this.processSchemaDoc(incParsed, resolved.path);
          }
        }
      }

      this.processSchemaDocWithNs(parsed, path, targetNs, efd, afd);
    }

    processSchemaDocWithNs(parsed, path, targetNs, efd, afd) {
      const root = parsed.documentElement;
      const entry = targetNs ? this.nsEntry(targetNs) : null;

      for (const child of Xml.childElements(root)) {
        if (child.ns !== XSD_NS) continue;
        switch (child.local) {
          case 'element': {
            if (!entry) {
              this.error(`global element in schema without targetNamespace is not supported`);
              continue;
            }
            const name = attrVal(child, 'name');
            if (!name) continue; // local declarations handled elsewhere
            const decl = this.interpretElementDecl(child, {
              targetNs, efd, afd, scope: 'global',
            });
            entry.elements.set(name, decl);
            // substitution group index
            const sg = attrVal(child, 'substitutionGroup');
            if (sg) {
              const resolvedQ = this.resolveQName(sg, child, targetNs);
              if (resolvedQ) {
                const key = resolvedQ.ns + '#' + resolvedQ.local;
                if (!this.substGroups.has(key)) this.substGroups.set(key, []);
                this.substGroups.get(key).push({ name, ns: targetNs, decl });
              }
            }
            break;
          }
          case 'complexType': {
            const name = attrVal(child, 'name');
            if (!name) continue;
            entry.types.set(name, this.interpretComplexType(child, { targetNs, efd, afd }));
            break;
          }
          case 'simpleType': {
            const name = attrVal(child, 'name');
            if (!name) continue;
            entry.types.set(name, this.interpretSimpleType(child, { targetNs, efd, afd }));
            break;
          }
          case 'attribute': {
            const name = attrVal(child, 'name');
            if (!name || !entry) continue;
            entry.attributes.set(name, this.interpretAttribute(child, { targetNs, efd, afd, scope: 'global' }));
            break;
          }
          case 'attributeGroup': {
            const name = attrVal(child, 'name');
            if (!name || !entry) continue;
            entry.attrGroups.set(name, this.interpretAttrGroup(child, { targetNs, efd, afd }));
            break;
          }
          case 'group': {
            const name = attrVal(child, 'name');
            if (!name || !entry) continue;
            entry.groups.set(name, this.interpretGroupDef(child, { targetNs, efd, afd }));
            break;
          }
          default:
            // annotation, notation, etc. - ignored
            break;
        }
      }
    }

    // ---- QName resolution against schema scope ----

    /**
     * Resolve a QName used inside a schema document. Per XML Schema rules,
     * unprefixed QNames in component references (type=, ref=, base=, ...)
     * resolve against the containing schema's target namespace.
     */
    resolveQName(qname, srcNode, defaultNs) {
      if (!qname) return null;
      const { prefix, local } = U.splitQName(qname.trim());
      let ns;
      if (prefix) {
        let n = srcNode;
        ns = undefined;
        while (n) {
          if (n.kind === 'element' && n.nsScope && U.hasOwn(n.nsScope, prefix)) {
            ns = n.nsScope[prefix] || null;
            break;
          }
          n = n.parent;
        }
        if (ns === undefined) return null; // undeclared
      } else {
        ns = defaultNs !== undefined ? defaultNs : null;
      }
      return { ns: ns || null, local };
    }

    // ---- component lookup ----

    findElement(ns, local) {
      const e = this.namespaces.get(ns || '');
      return e ? e.elements.get(local) || null : null;
    }

    findType(ns, local) {
      if (isBuiltin(ns, local)) {
        return this.builtinType(local);
      }
      const e = this.namespaces.get(ns || '');
      return e ? e.types.get(local) || null : null;
    }

    findAttribute(ns, local) {
      const e = this.namespaces.get(ns || '');
      return e ? e.attributes.get(local) || null : null;
    }

    findAttrGroup(ns, local) {
      const e = this.namespaces.get(ns || '');
      return e ? e.attrGroups.get(local) || null : null;
    }

    findGroup(ns, local) {
      const e = this.namespaces.get(ns || '');
      return e ? e.groups.get(local) || null : null;
    }

    builtinType(local) {
      const memoKey = '__builtin__' + local;
      if (this.memo.has(memoKey)) return this.memo.get(memoKey);
      const def = BUILTINS[local];
      let t;
      if (def.special) {
        t = { kind: 'special', name: local, ns: XSD_NS };
      } else if (def.list) {
        t = {
          kind: 'simple',
          name: local,
          ns: XSD_NS,
          variety: 'list',
          builtin: def,
          facets: [],
          itemType: this.builtinType(def.item),
          whiteSpace: def.ws,
        };
      } else {
        t = {
          kind: 'simple',
          name: local,
          ns: XSD_NS,
          variety: 'atomic',
          builtin: def,
          facets: [],
          whiteSpace: def.ws,
        };
      }
      this.memo.set(memoKey, t);
      return t;
    }

    // ---- interpretation (lazy compile of schema components) ----

    memoFor(src) {
      if (!this.memo.has(src)) return null;
      return this.memo.get(src);
    }

    memoSet(src, value) {
      this.memo.set(src, value);
      return value;
    }

    interpretElementDecl(src, ctx) {
      const cached = this.memoFor(src);
      if (cached) return cached;
      const decl = { src };
      this.memoSet(src, decl);

      const name = attrVal(src, 'name');
      const ref = attrVal(src, 'ref');
      decl.minOccurs = attrVal(src, 'minOccurs') !== undefined ? parseInt(attrVal(src, 'minOccurs'), 10) : ctx.minOccurs !== undefined ? ctx.minOccurs : 1;
      decl.maxOccurs = parseOccurs(attrVal(src, 'maxOccurs'));
      decl.nillable = attrVal(src, 'nillable') === 'true';
      decl.abstract = attrVal(src, 'abstract') === 'true';
      decl.fixed = attrVal(src, 'fixed');
      decl.default = attrVal(src, 'default');
      decl.scope = ctx.scope || 'local';
      decl.substitutionGroupHead = null;

      if (ref) {
        // element reference
        const q = this.resolveQName(ref, src, ctx.targetNs);
        decl.refQ = q;
        decl.name = q ? q.local : ref;
        decl.ns = q ? q.ns : null;
        decl.isRef = true;
        decl.type = null;
        return decl;
      }

      const form = attrVal(src, 'form') || (ctx.scope === 'global' ? 'qualified' : ctx.efd);
      decl.form = form;
      decl.name = name;
      decl.ns = form === 'qualified' ? ctx.targetNs : null;

      // type reference or inline definition
      const typeQ = attrVal(src, 'type');
      const inlineComplex = Xml.childElements(src).find((c) => c.ns === XSD_NS && c.local === 'complexType');
      const inlineSimple = Xml.childElements(src).find((c) => c.ns === XSD_NS && c.local === 'simpleType');

      if (inlineComplex) {
        const ctCtx = Object.assign({}, ctx, { scope: ctx.scope || 'local' });
        decl.type = this.interpretComplexType(inlineComplex, ctCtx);
      } else if (inlineSimple) {
        decl.type = this.interpretSimpleType(inlineSimple, ctx);
      } else if (typeQ) {
        const q = this.resolveQName(typeQ, src, ctx.targetNs);
        decl.typeQ = q;
        decl.type = null; // resolved lazily
      } else {
        decl.type = { kind: 'special', name: 'anyType', ns: XSD_NS };
      }

      const sg = attrVal(src, 'substitutionGroup');
      if (sg) {
        decl.substitutionGroupHead = this.resolveQName(sg, src, ctx.targetNs);
        if (decl.scope === 'global' && decl.substitutionGroupHead) {
          const key = decl.substitutionGroupHead.ns + '#' + decl.substitutionGroupHead.local;
          if (!this.substGroups.has(key)) this.substGroups.set(key, []);
          this.substGroups.get(key).push(decl);
        }
      }
      return decl;
    }

    /** Resolve an element reference decl to the global declaration. */
    resolveElementRef(decl) {
      if (!decl.isRef || !decl.refQ) return decl;
      return this.findElement(decl.refQ.ns, decl.refQ.local);
    }

    interpretComplexType(src, ctx) {
      const cached = this.memoFor(src);
      if (cached) return cached;
      const ct = { kind: 'complex', src };
      this.memoSet(src, ct);

      ct.name = attrVal(src, 'name');
      ct.mixed = attrVal(src, 'mixed') === 'true';
      ct.abstract = attrVal(src, 'abstract') === 'true';

      const children = Xml.childElements(src).filter((c) => c.ns === XSD_NS);
      const contentChild = children.find((c) => c.local === 'simpleContent' || c.local === 'complexContent');
      const attrs = [];
      let anyAttribute = null;
      let model = null; // particle
      let contentType = 'element'; // element | simple | empty | mixed
      let derivation = null; // 'extension' | 'restriction'
      let baseRef = null; // {ast-node} resolved lazily
      let simpleRestriction = null;

      const collectAttrChildren = (container) => {
        for (const c of Xml.childElements(container)) {
          if (c.ns !== XSD_NS) continue;
          if (c.local === 'attribute') attrs.push(this.interpretAttribute(c, ctx));
          else if (c.local === 'attributeGroup') attrs.push({ attrGroupRef: this.resolveQName(attrVal(c, 'ref'), c, ctx.targetNs) });
          else if (c.local === 'anyAttribute') anyAttribute = interpretAny(c);
        }
      };

      if (contentChild) {
        const inner = Xml.childElements(contentChild).find((c) => c.ns === XSD_NS);
        if (!inner) {
          this.error(`empty ${contentChild.local} in complexType`, { path: ctx.path });
        } else if (inner.local === 'restriction' || inner.local === 'extension') {
          derivation = inner.local;
          baseRef = attrVal(inner, 'base');
          for (const c of Xml.childElements(inner)) {
            if (c.ns !== XSD_NS) continue;
            if (c.local === 'sequence' || c.local === 'choice' || c.local === 'all' || c.local === 'group') {
              model = this.interpretParticle(c, ctx);
            } else if (contentChild.local === 'simpleContent' && c.local === 'restriction') {
              // simpleContent restriction: facets + attrs
              simpleRestriction = c;
            }
          }
          collectAttrChildren(inner);
        }
        if (contentChild.local === 'simpleContent') {
          contentType = 'simple';
          if (simpleRestriction) {
            const inline = Xml.childElements(simpleRestriction).find((c) => c.ns === XSD_NS && c.local === 'simpleType');
            if (inline) {
              ct.simpleRestrictionType = this.interpretSimpleType(inline, ctx);
            }
          }
        } else {
          contentType = model ? 'element' : 'empty';
        }
      } else {
        // direct model
        for (const c of children) {
          if (c.local === 'sequence' || c.local === 'choice' || c.local === 'all' || c.local === 'group') {
            model = this.interpretParticle(c, ctx);
            break;
          }
        }
        collectAttrChildren(src);
        contentType = model ? (ct.mixed ? 'mixed' : 'element') : ct.mixed ? 'mixed' : 'empty';
        if (ct.mixed && model) contentType = 'mixed';
      }

      ct.derivation = derivation;
      ct.baseRef = baseRef ? this.resolveQName(baseRef, src, ctx.targetNs) : null;
      ct.model = model;
      ct.attributes = attrs;
      ct.anyAttribute = anyAttribute;
      ct.contentType = contentType;
      ct.simpleRestrictionType = ct.simpleRestrictionType || null;
      return ct;
    }

    interpretSimpleType(src, ctx) {
      const cached = this.memoFor(src);
      if (cached) return cached;
      const st = { kind: 'simple', src };
      this.memoSet(src, st);

      st.name = attrVal(src, 'name');
      const children = Xml.childElements(src).filter((c) => c.ns === XSD_NS && (c.local === 'restriction' || c.local === 'list' || c.local === 'union'));
      const main = children[0];

      if (!main) {
        this.error('simpleType without restriction/list/union', { path: ctx.path });
        st.variety = 'atomic';
        st.builtin = BUILTINS.string;
        st.facets = [];
        return st;
      }

      if (main.local === 'restriction') {
        const baseQ = attrVal(main, 'base');
        const inline = Xml.childElements(main).find((c) => c.ns === XSD_NS && c.local === 'simpleType');
        const facets = collectFacets(main);
        if (baseQ) {
          const q = this.resolveQName(baseQ, src, ctx.targetNs);
          st.variety = 'atomic';
          st.baseRef = q;
          st.ownFacets = facets;
        } else if (inline) {
          const inner = this.interpretSimpleType(inline, ctx);
          st.variety = inner.variety;
          st.base = inner;
          st.ownFacets = facets;
        } else {
          this.error('simpleType restriction without base', { path: ctx.path });
          st.variety = 'atomic';
          st.builtin = BUILTINS.string;
          st.facets = [];
        }
      } else if (main.local === 'list') {
        st.variety = 'list';
        const itemQ = attrVal(main, 'itemType');
        const inline = Xml.childElements(main).find((c) => c.ns === XSD_NS && c.local === 'simpleType');
        if (itemQ) {
          st.itemTypeRef = this.resolveQName(itemQ, src, ctx.targetNs);
        } else if (inline) {
          st.itemType = this.interpretSimpleType(inline, ctx);
        } else {
          this.error('list type without itemType', { path: ctx.path });
        }
        st.ownFacets = collectFacets(main);
      } else {
        // union
        st.variety = 'union';
        const memberQs = (attrVal(main, 'memberTypes') || '').split(/\s+/).filter(Boolean);
        st.memberRefs = memberQs.map((q) => this.resolveQName(q, src, ctx.targetNs));
        st.members = [];
        for (const c of Xml.childElements(main)) {
          if (c.ns === XSD_NS && c.local === 'simpleType') {
            st.members.push(this.interpretSimpleType(c, ctx));
          }
        }
        st.ownFacets = collectFacets(main);
      }
      return st;
    }

    /** Fully flatten a simple type: base chain + facets. */
    resolveSimpleType(st) {
      if (st.resolved) return st.resolved;
      if (st.isResolved) return st; // already fully resolved
      const resolved = {
        kind: 'simple',
        name: st.name,
        variety: st.variety,
        facets: [],
        whiteSpace: 'preserve',
        isResolved: true,
      };
      if (st.variety === 'atomic') {
        if (st.builtin) {
          resolved.builtin = st.builtin;
          resolved.whiteSpace = st.builtin.ws;
        } else if (st.base) {
          const inner = this.resolveSimpleType(st.base);
          resolved.builtin = inner.builtin;
          resolved.facets.push(...inner.facets);
          resolved.whiteSpace = inner.whiteSpace;
          if (inner.variety === 'list') resolved.variety = 'list'; // restriction of list
          if (inner.variety === 'union') resolved.variety = 'union';
        } else if (st.baseRef) {
          const base = this.findType(st.baseRef.ns, st.baseRef.local);
          if (!base || base.kind === 'special') {
            resolved.builtin = BUILTINS.string;
          } else {
            const inner = this.resolveSimpleType(base);
            resolved.builtin = inner.builtin;
            resolved.facets.push(...inner.facets);
            resolved.whiteSpace = inner.whiteSpace;
          }
        }
        resolved.facets.push(...(st.ownFacets || st.facets || []));
      } else if (st.variety === 'list') {
        let item = null;
        if (st.itemType) item = this.resolveSimpleType(st.itemType);
        else if (st.itemTypeRef) {
          const t = this.findType(st.itemTypeRef.ns, st.itemTypeRef.local);
          if (t && t.kind === 'simple') item = this.resolveSimpleType(t);
        }
        resolved.itemType = item;
        resolved.whiteSpace = 'collapse';
        resolved.facets.push(...(st.ownFacets || st.facets || []));
        // facets of the builtin list types (NMTOKENS etc.)
        if (st.builtin) resolved.facets.push(...collectFacets(null));
      } else {
        // union
        const members = [];
        for (const m of st.members || []) members.push(this.resolveSimpleType(m));
        for (const ref of st.memberRefs || []) {
          const t = ref ? this.findType(ref.ns, ref.local) : null;
          if (t && t.kind === 'simple') members.push(this.resolveSimpleType(t));
          else if (t && t.kind === 'special') {
            members.push({ kind: 'simple', variety: 'atomic', builtin: BUILTINS.string, facets: [], whiteSpace: 'preserve' });
          }
        }
        resolved.members = members;
        resolved.whiteSpace = 'preserve';
        resolved.facets.push(...(st.ownFacets || st.facets || []));
      }
      st.resolved = resolved;
      return resolved;
    }

    interpretAttribute(src, ctx) {
      const cached = this.memoFor(src);
      if (cached) return cached;
      const a = { src };
      this.memoSet(src, a);
      const ref = attrVal(src, 'ref');
      if (ref) {
        const q = this.resolveQName(ref, src, ctx.targetNs);
        a.refQ = q;
        a.name = q ? q.local : ref;
        a.ns = null; // global attributes in schema are qualified; ref resolves
        a.isRef = true;
        a.use = attrVal(src, 'use'); // may override on referencing attr
        return a;
      }
      const name = attrVal(src, 'name');
      // local attributes default to the schema's attributeFormDefault;
      // global attribute declarations are always qualified
      const form = attrVal(src, 'form') || (ctx.scope === 'global' ? 'qualified' : (ctx.afd || 'unqualified'));
      a.name = name;
      a.ns = form === 'qualified' ? ctx.targetNs : null;
      a.use = attrVal(src, 'use') || 'optional';
      a.fixed = attrVal(src, 'fixed');
      a.default = attrVal(src, 'default');
      const typeQ = attrVal(src, 'type');
      const inline = Xml.childElements(src).find((c) => c.ns === XSD_NS && c.local === 'simpleType');
      if (inline) a.type = this.interpretSimpleType(inline, ctx);
      else if (typeQ) a.typeRef = this.resolveQName(typeQ, src, ctx.targetNs);
      else a.type = { kind: 'simple', variety: 'atomic', builtin: BUILTINS.string, facets: [], whiteSpace: 'preserve' };
      return a;
    }

    interpretAttrGroup(src, ctx) {
      const cached = this.memoFor(src);
      if (cached) return cached;
      const ag = { src, attributes: [] };
      this.memoSet(src, ag);
      for (const c of Xml.childElements(src)) {
        if (c.ns !== XSD_NS) continue;
        if (c.local === 'attribute') ag.attributes.push(this.interpretAttribute(c, ctx));
        else if (c.local === 'attributeGroup') {
          ag.attributes.push({ attrGroupRef: this.resolveQName(attrVal(c, 'ref'), c, ctx.targetNs) });
        }
      }
      return ag;
    }

    interpretGroupDef(src, ctx) {
      const cached = this.memoFor(src);
      if (cached) return cached;
      const g = { src };
      this.memoSet(src, g);
      for (const c of Xml.childElements(src)) {
        if (c.ns === XSD_NS && (c.local === 'sequence' || c.local === 'choice' || c.local === 'all')) {
          g.particle = this.interpretParticle(c, ctx);
          break;
        }
      }
      return g;
    }

    interpretParticle(src, ctx) {
      const cached = this.particleMemo.get(src);
      if (cached) return cached;
      const p = { src };
      this.particleMemo.set(src, p);
      p.min = attrVal(src, 'minOccurs') !== undefined ? parseInt(attrVal(src, 'minOccurs'), 10) : 1;
      p.max = parseOccurs(attrVal(src, 'maxOccurs'));

      switch (src.local) {
        case 'element': {
          p.kind = 'element';
          p.decl = this.interpretElementDecl(src, Object.assign({}, ctx, { scope: 'local', minOccurs: p.min }));
          break;
        }
        case 'any': {
          p.kind = 'any';
          p.nsConstraint = attrVal(src, 'namespace') || '##any';
          p.processContents = attrVal(src, 'processContents') || 'strict';
          break;
        }
        case 'group': {
          // reference to a named group (global defs handled at lookup)
          p.kind = 'groupRef';
          p.refQ = this.resolveQName(attrVal(src, 'ref'), src, ctx.targetNs);
          break;
        }
        case 'sequence':
        case 'choice':
        case 'all': {
          p.kind = 'group';
          p.compositor = src.local;
          p.particles = [];
          for (const c of Xml.childElements(src)) {
            if (c.ns === XSD_NS) {
              p.particles.push(this.interpretParticle(c, ctx));
            }
          }
          break;
        }
        default:
          p.kind = 'sequence';
          p.compositor = 'sequence';
          p.particles = [];
      }
      return p;
    }

    /** Expand a particle (resolving group refs) with occurrence multiplication. */
    expandParticle(p, depth) {
      depth = depth || 0;
      if (depth > 24) throw new XsdSchemaError('group reference nesting too deep');
      if (p.kind === 'groupRef') {
        const g = p.refQ ? this.findGroup(p.refQ.ns, p.refQ.local) : null;
        if (!g || !g.particle) {
          throw new XsdSchemaError(`cannot resolve group reference '${p.refQ ? p.refQ.ns + ':' + p.refQ.local : '?'}'`);
        }
        const inner = this.expandParticle(g.particle, depth + 1);
        // occurrence on group ref duplicates the group
        if (p.min === 1 && p.max === 1) return inner;
        const reps = [];
        for (let i = 0; i < Math.min(p.min, 64); i++) reps.push(cloneParticle(inner));
        if (p.max !== 1 && p.max - p.min > 0 && p.max !== 'unbounded') {
          // extra optional repetitions
          const extra = cloneParticle(inner);
          extra.min = 0;
          extra.max = p.max === 'unbounded' ? 'unbounded' : p.max - p.min;
          reps.push(extra);
        } else if (p.max === 'unbounded' && p.max !== 1) {
          const extra = cloneParticle(inner);
          extra.min = 0;
          extra.max = 'unbounded';
          reps.push(extra);
        }
        return { kind: 'group', compositor: 'sequence', particles: reps, min: 1, max: 1 };
      }
      if (p.kind === 'group') {
        return {
          kind: 'group',
          compositor: p.compositor,
          min: p.min,
          max: p.max,
          particles: p.particles.map((c) => this.expandParticle(c, depth + 1)),
        };
      }
      if (p.kind === 'element') {
        return { kind: 'element', min: p.min, max: p.max, decl: p.decl };
      }
      if (p.kind === 'any') {
        return { kind: 'any', min: p.min, max: p.max, nsConstraint: p.nsConstraint, processContents: p.processContents };
      }
      return p;
    }

    /** Build the substitution-group expansion of a head element name. */
    membersOfHead(ns, local, depth) {
      depth = depth || 0;
      const key = (ns || '') + '#' + local;
      const members = this.substGroups.get(key) || [];
      const out = [];
      for (const m of members) {
        out.push(m);
        if (depth < 8) {
          const nested = this.membersOfHead(m.ns, m.name, depth + 1);
          out.push(...nested);
        }
      }
      return out;
    }
  }

  function attrVal(src, name) {
    for (const c of src.children) {
      if (c.kind === 'attr' && c.local === name && !c.ns) return c.value;
    }
    return undefined;
  }

  function parseOccurs(v) {
    if (v === undefined) return 1;
    if (v === 'unbounded') return 'unbounded';
    const n = parseInt(v, 10);
    return Number.isNaN(n) ? 1 : n;
  }

  function cloneParticle(p) {
    if (p.kind === 'group') {
      return {
        kind: 'group',
        compositor: p.compositor,
        min: p.min,
        max: p.max,
        particles: p.particles.map(cloneParticle),
      };
    }
    return Object.assign({}, p);
  }

  const FACET_NAMES = new Set([
    'length', 'minLength', 'maxLength', 'pattern', 'enumeration',
    'whiteSpace', 'maxInclusive', 'maxExclusive', 'minInclusive', 'minExclusive',
    'totalDigits', 'fractionDigits',
  ]);

  function collectFacets(restrictionEl) {
    if (!restrictionEl) return [];
    const facets = [];
    for (const c of Xml.childElements(restrictionEl)) {
      if (c.ns !== XSD_NS || !FACET_NAMES.has(c.local)) continue;
      facets.push({
        name: c.local,
        value: attrVal(c, 'value'),
      });
    }
    return facets;
  }

  function interpretAny(src) {
    return {
      nsConstraint: attrVal(src, 'namespace') || '##any',
      processContents: attrVal(src, 'processContents') || 'strict',
    };
  }

  NS.XsdSchema = {
    XSD_NS,
    XSI_NS,
    BUILTINS,
    isBuiltin,
    SchemaSet,
    XsdSchemaError,
  };
})(NS);
