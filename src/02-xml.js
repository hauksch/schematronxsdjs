// ==================== XML parser ====================
// Namespace-aware, well-formedness checking parser producing a simple
// DOM-like tree: entities, CDATA, comments, PIs, DOCTYPE internal subset,
// UTF-8 byte input, attribute-value normalization, line/column tracking.

(function (NS) {
  'use strict';

  const U = NS.Util;

  const XML_NS = 'http://www.w3.org/XML/1998/namespace';
  const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';

  class XmlParseError extends U.ValidationError {
    constructor(message, parser, offset) {
      super(message);
      this.name = 'XmlParseError';
      const pos = typeof offset === 'number' ? offset : parser ? parser.pos : 0;
      this.offset = pos;
      if (parser && parser.lineIndex) {
        const lc = parser.lineIndex.lookup(pos);
        this.line = lc.line;
        this.column = lc.column;
        this.message = `${message} (line ${lc.line}, column ${lc.column})`;
      }
    }
  }

  function nodeStringValue(node) {
    if (node.kind === 'attr' || node.kind === 'text' || node.kind === 'comment' || node.kind === 'pi') {
      return node.value;
    }
    let s = '';
    const stack = node.children.slice();
    while (stack.length) {
      const n = stack.pop();
      if (n.kind === 'text') s = n.value + s;
      else if (n.kind === 'element') for (const c of n.children) stack.push(c);
    }
    return s;
  }

  const isWhitespaceTextNode = (node) => node.kind === 'text' && /^\s*$/.test(node.value);
  const childElements = (node) => node.children.filter((c) => c.kind === 'element');
  const attrNodes = (node) => node.children.filter((c) => c.kind === 'attr');

  /** XSLT-like path for error messages, e.g. /ubl:Invoice/cbc:ID[2] */
  function nodePath(node) {
    const parts = [];
    for (let n = node; n && n.kind !== 'root'; n = n.parent) {
      if (n.kind === 'attr') { parts.unshift('@' + n.name); continue; }
      if (n.kind !== 'element') continue;
      let position = 1, sameName = 0;
      for (const sib of n.parent.children) {
        if (sib.kind === 'element' && sib.name === n.name) {
          sameName++;
          if (sib === n) position = sameName;
        }
      }
      parts.unshift(sameName > 1 ? `${n.name}[${position}]` : n.name);
    }
    return '/' + parts.join('/');
  }

  const rootOf = (node) => { let n = node; while (n.parent) n = n.parent; return n; };

  function documentElementOf(node) {
    for (const c of rootOf(node).children) if (c.kind === 'element') return c;
    return null;
  }

  class XmlParser {
    constructor(text, options) {
      this.text = text;
      this.opts = options || {};
      this.pos = 0;
      this.len = text.length;
      this.lineIndex = U.makeLineIndex(text);
      this.counter = 0;
      this.entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
      this.externalEntities = Object.create(null);
      this.stack = [];
      this.rootNode = null;
      // entity expansion budget (total characters across all expansions)
      this.entityBudget = 10 * 1024 * 1024; // 10 MB
    }

    fail(msg, offset) {
      throw new XmlParseError(msg, this, offset);
    }

    startsWith(s) { return this.text.startsWith(s, this.pos); }
    startsWithIgnoreCase(s) { return this.text.substr(this.pos, s.length).toLowerCase() === s.toLowerCase(); }

    skipWhitespace() {
      let any = false;
      while (this.pos < this.len && U.isXmlWhitespace(this.text[this.pos])) { this.pos++; any = true; }
      return any;
    }

    // ---- names ----

    readQName(strictNc) {
      const s = this.text;
      if (this.pos >= this.len || !U.isNameStartChar(s[this.pos])) {
        this.fail(`expected a name at '${this.text.substr(this.pos, 10)}'`);
      }
      const start = this.pos;
      let colonCount = 0;
      while (this.pos < this.len && U.isNameChar(s[this.pos])) {
        if (s[this.pos] === ':') colonCount++;
        this.pos++;
      }
      const name = s.slice(start, this.pos);
      if (strictNc) {
        if (name.includes(':')) this.fail(`NCName expected but found '${name}'`);
        if (!U.isValidNcName(name)) this.fail(`invalid NCName '${name}'`);
        return name;
      }
      if (colonCount > 1) this.fail(`multiple colons in QName '${name}'`);
      if (name.startsWith(':') || name.endsWith(':')) this.fail(`malformed QName '${name}'`);
      return name;
    }

    // ---- entities ----

    declareEntity(name, value, isExternal) {
      if (isExternal) this.externalEntities[name] = value;
      else this.entities[name] = value;
    }

    expandEntityRef(name, inAttrValue, depth) {
      depth = depth || 0;
      if (depth > 16) this.fail(`entity reference recursion too deep: '&${name};'`);
      if (U.hasOwn(this.entities, name)) return this.expandEntityText(this.entities[name], inAttrValue, depth);
      if (U.hasOwn(this.externalEntities, name)) return ''; // external content unavailable - ignore
      if (this.opts.allowUnknownEntities) return `&${name};`;
      this.fail(`undefined entity reference '&${name};'`);
    }

    expandEntityText(text, inAttrValue, depth) {
      let out = '', i = 0;
      while (i < text.length) {
        // entity expansion budget: check DURING expansion, not after
        if (this.entityBudget <= 0) {
          this.fail('entity expansion budget exhausted (entity expansion attack)');
        }
        const c = text[i];
        if (c === '&') {
          const semi = text.indexOf(';', i + 1);
          if (semi < 0) { out += c; i++; continue; }
          const ent = text.slice(i + 1, semi);
          const expanded = ent.startsWith('#')
            ? this.charRefValue(ent)
            : this.expandEntityRef(ent, inAttrValue, depth + 1);
          this.entityBudget -= expanded.length;
          out += expanded;
          i = semi + 1;
        } else {
          out += inAttrValue && U.isXmlWhitespace(c) ? ' ' : c;
          this.entityBudget--;
          i++;
        }
      }
      return out;
    }

    charRefValue(refName) {
      const hex = refName[1] === 'x' || refName[1] === 'X';
      const digits = hex ? refName.slice(2) : refName.slice(1);
      const ok = hex ? /^[0-9a-fA-F]+$/.test(digits) : /^[0-9]+$/.test(digits);
      if (!digits || !ok) this.fail(`malformed character reference '&${refName};'`);
      const cp = parseInt(digits, hex ? 16 : 10);
      if (!(cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) ||
        (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff))) {
        this.fail(`character reference '&${refName};' is not a valid XML character`);
      }
      return String.fromCodePoint(cp);
    }

    /** Parse `&...;` AT this.pos. */
    parseEntityRef(inAttrValue) {
      this.pos++;
      const semi = this.text.indexOf(';', this.pos);
      if (semi < 0) this.fail("expected ';' after entity reference");
      const name = this.text.slice(this.pos, semi);
      if (!name) this.fail('empty entity reference');
      this.pos = semi + 1;
      return name.startsWith('#') ? this.charRefValue(name) : this.expandEntityRef(name, inAttrValue, 0);
    }

    // ---- prolog ----

    parseComment() {
      const start = this.pos;
      this.pos += 4;
      const end = this.text.indexOf('-->', this.pos);
      if (end < 0) this.fail('unterminated comment', start);
      const content = this.text.slice(this.pos, end);
      if (content.includes('--')) this.fail('illegal "--" inside comment');
      this.pos = end + 3;
      this.attach(this.mk('comment', '', content, start));
    }

    parsePI() {
      const start = this.pos;
      this.pos += 2;
      const target = this.readQName(true);
      if (target === 'xml' ? start !== 0 : target.toLowerCase() === 'xml') {
        this.fail("processing instruction target matching 'xml' is reserved");
      }
      const end = this.text.indexOf('?>', this.pos);
      if (end < 0) this.fail('unterminated processing instruction', start);
      const data = this.text.slice(this.pos, end).replace(/[\r\n\t]/g, ' ');
      this.pos = end + 2;
      this.attach(this.mk('pi', target, data, start));
    }

    parseDoctype() {
      const start = this.pos;
      this.pos += 9;
      this.skipWhitespace();
      const rootName = this.readQName(true);
      this.skipWhitespace();
      if (this.startsWithIgnoreCase('SYSTEM') || this.startsWithIgnoreCase('PUBLIC')) {
        this.skipExternalId();
        this.skipWhitespace();
      }
      if (this.text[this.pos] === '[') {
        this.parseInternalSubset();
        this.skipWhitespace();
      }
      if (this.text[this.pos] !== '>') this.fail("expected '>' at end of DOCTYPE declaration", start);
      this.pos++;
      this.doctypeRootName = rootName;
    }

    skipExternalId() {
      if (this.startsWithIgnoreCase('PUBLIC')) {
        this.pos += 6;
        this.skipWhitespace();
        this.skipQuotedLiteral();
        this.skipWhitespace();
        this.skipQuotedLiteral();
      } else {
        this.pos += 6;
        this.skipWhitespace();
        this.skipQuotedLiteral();
      }
    }

    skipQuotedLiteral() {
      const q = this.text[this.pos];
      if (q !== '"' && q !== "'") this.fail('expected quoted literal');
      const end = this.text.indexOf(q, this.pos + 1);
      if (end < 0) this.fail('unterminated literal');
      this.pos = end + 1;
    }

    /** Internal subset: ENTITY declarations parsed, everything else skipped. */
    parseInternalSubset() {
      this.pos++;
      for (;;) {
        this.skipWhitespace();
        if (this.pos >= this.len) this.fail('unterminated DOCTYPE internal subset');
        const c = this.text[this.pos];
        if (c === ']') { this.pos++; return; }
        if (c === '<') {
          if (this.startsWith('<!--')) this.parseComment();
          else if (this.startsWith('<?')) this.parsePI();
          else if (this.startsWithIgnoreCase('<!ENTITY')) this.parseEntityDecl();
          else this.skipDeclaration();
        } else if (c === '%') {
          const semi = this.text.indexOf(';', this.pos + 1);
          if (semi < 0) this.fail("expected ';' after parameter entity reference");
          this.pos = semi + 1;
        } else {
          this.fail(`unexpected '${c}' in DOCTYPE internal subset`);
        }
      }
    }

    parseEntityDecl() {
      this.pos += 8;
      this.skipWhitespace();
      if (this.text[this.pos] === '%') { // parameter entity - skip
        this.pos++;
        this.skipWhitespace();
        this.readQName(true);
        this.skipWhitespace();
        if (this.startsWithIgnoreCase('SYSTEM') || this.startsWithIgnoreCase('PUBLIC')) this.skipExternalId();
        else this.skipQuotedLiteral();
        this.skipWhitespace();
        return this.expectGT();
      }
      const name = this.readQName(true);
      this.skipWhitespace();
      if (this.startsWithIgnoreCase('SYSTEM') || this.startsWithIgnoreCase('PUBLIC')) {
        this.skipExternalId();
        this.skipWhitespace();
        if (this.startsWithIgnoreCase('NDATA')) {
          this.pos += 5;
          this.skipWhitespace();
          this.readQName(true);
        }
        this.skipWhitespace();
        this.expectGT();
        return this.declareEntity(name, null, true);
      }
      const q = this.text[this.pos];
      if (q !== '"' && q !== "'") this.fail('expected entity value literal');
      this.pos++;
      const end = this.text.indexOf(q, this.pos);
      if (end < 0) this.fail('unterminated entity value');
      const raw = this.text.slice(this.pos, end);
      this.pos = end + 1;
      // keep internal references symbolic (forward references); expand char refs
      let value = '', i = 0;
      while (i < raw.length) {
        if (raw[i] === '&') {
          const semi = raw.indexOf(';', i);
          if (semi > i) {
            const ref = raw.slice(i + 1, semi);
            if (ref.startsWith('#')) {
              try { value += this.charRefValue(ref); i = semi + 1; continue; } catch (e) { /* keep literal */ }
            } else {
              value += `&${ref};`;
              i = semi + 1;
              continue;
            }
          }
        }
        value += raw[i];
        i++;
      }
      this.skipWhitespace();
      this.expectGT();
      this.declareEntity(name, value, false);
    }

    /** Skip a <!NAME ...> declaration respecting quotes and [ ]. */
    skipDeclaration() {
      const start = this.pos;
      this.pos++;
      while (this.pos < this.len) {
        const c = this.text[this.pos];
        if (c === '"' || c === "'") {
          const end = this.text.indexOf(c, this.pos + 1);
          if (end < 0) this.fail('unterminated literal', start);
          this.pos = end + 1;
        } else if (c === '>') { this.pos++; return; }
        else if (c === '[') {
          let depth = 1;
          this.pos++;
          while (this.pos < this.len && depth > 0) {
            const c2 = this.text[this.pos];
            if (c2 === '"' || c2 === "'") {
              const end2 = this.text.indexOf(c2, this.pos + 1);
              if (end2 < 0) this.fail('unterminated literal', start);
              this.pos = end2 + 1;
              continue;
            }
            if (c2 === '[') depth++;
            else if (c2 === ']') depth--;
            this.pos++;
          }
        } else this.pos++;
      }
      this.fail('unterminated declaration', start);
    }

    expectGT() {
      if (this.text[this.pos] !== '>') this.fail("expected '>'");
      this.pos++;
    }

    // ---- node construction ----

    mk(kind, name, value, offset) {
      const node = {
        kind, name, prefix: null, local: name || null, ns: null, value,
        children: kind === 'root' || kind === 'element' ? [] : null,
        parent: null, owner: null, nsScope: null, offset,
        index: this.counter++,
      };
      const li = this.lineIndex.lookup(offset);
      node.line = li.line;
      node.column = li.column;
      return node;
    }

    attach(node) {
      const parent = this.stack.length ? this.stack[this.stack.length - 1] : this.rootNode;
      node.parent = parent;
      if (parent && parent.children) parent.children.push(node);
      return node;
    }

    // ---- document ----

    parse() {
      this.rootNode = this.mk('root', '', null, 0);
      const root = this.rootNode;

      if (this.startsWith('<?xml')) this.parsePI(); // XML declaration
      for (;;) {
        this.skipWhitespace();
        if (this.startsWith('<!--')) this.parseComment();
        else if (this.startsWith('<?')) this.parsePI();
        else if (this.startsWithIgnoreCase('<!DOCTYPE')) this.parseDoctype();
        else break;
      }

      this.skipWhitespace();
      if (!this.startsWith('<') || this.startsWith('</') || this.startsWith('<!--') || this.startsWith('<?')) {
        this.fail('expected document element');
      }
      const docElem = this.parseElement();

      for (;;) {
        this.skipWhitespace();
        if (this.pos >= this.len) break;
        if (this.startsWith('<!--')) this.parseComment();
        else if (this.startsWith('<?')) this.parsePI();
        else this.fail(`content after document element: '${this.text.substr(this.pos, 12)}'`);
      }
      if (this.stack.length > 0) this.fail(`unclosed element <${this.stack[this.stack.length - 1]}>`);
      return { root, documentElement: docElem };
    }

    // ---- elements ----

    /** Base scope (root): prototype chain resolves xml/xmlns automatically. */
    static baseScope() {
      if (XmlParser._baseScope) return XmlParser._baseScope;
      const s = Object.create(null);
      s.xml = XML_NS;
      s.xmlns = XMLNS_NS;
      XmlParser._baseScope = s;
      return s;
    }

    parseElement() {
      if (this.stack.length > 2048) {
        this.fail('element nesting depth exceeds 2048 (possible denial of service)');
      }
      const start = this.pos;
      this.pos++;
      const name = this.readQName(false);
      const { prefix, local } = U.splitQName(name);

      const parentEl = this.stack.length ? this.stack[this.stack.length - 1] : null;
      // Reuse the parent scope when there are no xmlns declarations (the
      // common case) - avoids an object copy per element. Copy-on-write
      // kicks in only when xmlns declarations are found below.
      const parentScopeRef = parentEl && parentEl.kind === 'element'
        ? parentEl.nsScope
        : XmlParser.baseScope();
      let scope = parentScopeRef;

      const pendingAttrs = [];
      const nsDecls = [];

      for (;;) {
        const hadWs = this.skipWhitespace();
        if (this.startsWith('/>') || this.text[this.pos] === '>') break;
        if (!hadWs) this.fail(`expected whitespace before attribute '${this.text.substr(this.pos, 10)}'`, start);
        const attrStart = this.pos;
        const attrName = this.readQName(false);
        this.skipWhitespace();
        if (this.text[this.pos] !== '=') this.fail(`expected '=' after attribute name '${attrName}'`, attrStart);
        this.pos++;
        this.skipWhitespace();
        const q = this.text[this.pos];
        if (q !== '"' && q !== "'") this.fail(`expected quoted value for attribute '${attrName}'`, attrStart);
        this.pos++;
        const endQ = this.text.indexOf(q, this.pos);
        if (endQ < 0) this.fail(`unterminated attribute value for '${attrName}'`, attrStart);
        const rawValue = this.text.slice(this.pos, endQ);
        this.pos = endQ + 1;

        if (attrName === 'xmlns') {
          // copy-on-write: clone the shared parent scope before mutating
          if (scope === parentScopeRef) scope = Object.assign(Object.create(Object.getPrototypeOf(scope)), scope);
          scope[''] = rawValue;
          nsDecls.push({ name: 'xmlns', value: rawValue });
          continue;
        }
        const aSplit = U.splitQName(attrName);
        if (aSplit.prefix === 'xmlns') {
          if (aSplit.local === 'xmlns') this.fail('cannot bind prefix "xmlns"');
          if (!U.isValidNcName(aSplit.local)) this.fail(`invalid namespace prefix '${aSplit.local}'`);
          if (scope === parentScopeRef) scope = Object.assign(Object.create(Object.getPrototypeOf(scope)), scope);
          scope[aSplit.local] = rawValue;
          nsDecls.push({ name: attrName, value: rawValue });
          continue;
        }
        pendingAttrs.push({ name: attrName, prefix: aSplit.prefix, local: aSplit.local, rawValue, offset: attrStart });
      }

      const selfClosing = this.startsWith('/>');
      if (selfClosing) this.pos += 2;
      else {
        if (this.text[this.pos] !== '>') this.fail("expected '>' or '/>'");
        this.pos++;
      }

      // resolve element namespace
      let ns;
      if (prefix === null) ns = (U.hasOwn(scope, '') ? scope[''] : undefined) || null;
      else if (U.hasOwn(scope, prefix)) ns = scope[prefix] || null;
      else if (this.opts.ignoreUndeclaredPrefix) ns = 'urn:undeclared:' + prefix;
      else this.fail(`undeclared namespace prefix '${prefix}' for element <${name}>`, start);

      const elem = this.mk('element', name, null, start);
      elem.prefix = prefix;
      elem.local = local;
      elem.ns = ns;
      elem.nsScope = scope;
      elem.nsDecls = nsDecls;
      this.attach(elem);

      // resolve attribute namespaces + duplicate detection (expanded name)
      const seen = Object.create(null);
      for (const a of pendingAttrs) {
        let attrNs;
        if (a.prefix) {
          if (U.hasOwn(scope, a.prefix)) attrNs = scope[a.prefix] || null;
          else if (this.opts.ignoreUndeclaredPrefix) attrNs = 'urn:undeclared:' + a.prefix;
          else this.fail(`undeclared namespace prefix '${a.prefix}' for attribute '${a.name}'`, a.offset);
        } else attrNs = null; // attributes without prefix have NO namespace
        const expanded = (attrNs || '') + '#' + a.local;
        if (U.hasOwn(seen, expanded)) this.fail(`duplicate attribute '${a.name}' (same expanded name)`, a.offset);
        seen[expanded] = true;
        const attrNode = this.mk('attr', a.name, this.expandAttrValue(a.rawValue), a.offset);
        attrNode.prefix = a.prefix;
        attrNode.local = a.local;
        attrNode.ns = attrNs;
        attrNode.parent = elem;
        attrNode.owner = elem;
        elem.children.push(attrNode);
      }

      if (selfClosing) return elem;
      this.stack.push(elem);
      try {
        this.parseContent(elem, name);
      } finally {
        this.stack.pop();
      }
      return elem;
    }

    expandAttrValue(raw) {
      let out = '', i = 0;
      while (i < raw.length) {
        const c = raw[i];
        if (c === '&') {
          const semi = raw.indexOf(';', i);
          if (semi < 0) this.fail("expected ';' in entity reference in attribute value");
          const ref = raw.slice(i + 1, semi);
          out += ref.startsWith('#') ? this.charRefValue(ref) : this.expandEntityRef(ref, true, 0);
          i = semi + 1;
        } else if (c === '<') this.fail("'<' not allowed in attribute value");
        else { out += U.isXmlWhitespace(c) ? ' ' : c; i++; }
      }
      return out;
    }

    parseContent(elem, elemName) {
      let lastText = null;
      const pushText = (value, start) => {
        if (lastText) lastText.value += value;
        else {
          lastText = this.mk('text', '', value, start);
          elem.children.push(lastText);
        }
      };
      for (;;) {
        if (this.pos >= this.len) this.fail(`unexpected end of input inside <${elemName}>`);
        const c = this.text[this.pos];
        if (c === '<') {
          if (this.startsWith('</')) {
            this.pos += 2;
            const name = this.readQName(false);
            this.skipWhitespace();
            if (this.text[this.pos] !== '>') this.fail("expected '>' after end tag name");
            this.pos++;
            if (name !== elemName) {
              this.fail(`mismatched end tag: expected </${elemName}> but found </${name}>`);
            }
            return;
          }
          if (this.startsWith('<!--')) { this.parseComment(); lastText = null; continue; }
          if (this.startsWith('<?')) { this.parsePI(); lastText = null; continue; }
          if (this.startsWith('<![CDATA[')) {
            const start = this.pos;
            this.pos += 9;
            const end = this.text.indexOf(']]>', this.pos);
            if (end < 0) this.fail('unterminated CDATA section', start);
            pushText(this.text.slice(this.pos, end), start);
            this.pos = end + 3;
            continue;
          }
          this.parseElement();
          lastText = null;
        } else if (c === '&') {
          const start = this.pos;
          pushText(this.parseEntityRef(false), start);
        } else {
          const start = this.pos;
          const run = this.readTextRun();
          if (!run.length) this.fail(`unexpected character '${c}' in content of <${elemName}>`);
          if (run.includes(']]>')) this.fail("']]>' not allowed in element content");
          pushText(run, start);
        }
      }
    }

    readTextRun() {
      const start = this.pos;
      while (this.pos < this.len) {
        const c = this.text[this.pos];
        if (c === '<' || c === '&') break;
        this.pos++;
      }
      return this.text.slice(start, this.pos);
    }

    // ---- public entry points ----

    /** Parse an XML document. input: string | Uint8Array | ArrayBuffer. */
    static parse(input, options) {
      const text = U.decodeInput(input).replace(/\r\n?/g, '\n'); // normalize line endings
      const parser = new XmlParser(text, options);
      const result = parser.parse();
      result.text = text;
      result.lineIndex = parser.lineIndex;
      return result;
    }

    /** Parse, collecting errors instead of throwing. */
    static tryParse(input, options) {
      try {
        const doc = XmlParser.parse(input, options);
        return { ok: true, doc, errors: [] };
      } catch (e) {
        if (e instanceof XmlParseError) {
          return { ok: false, doc: null, errors: [{ message: e.message, line: e.line, column: e.column, offset: e.offset }] };
        }
        if (e instanceof RangeError) {
          return { ok: false, doc: null, errors: [{ message: 'input too deeply nested or too large: ' + e.message }] };
        }
        throw e;
      }
    }
  }

  // ------------------------------------------------------------------
  // Serialization (debugging / tests)
  // ------------------------------------------------------------------

  function serialize(node) {
    let s = '';
    const escText = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const walk = (n) => {
      if (n.kind === 'root') { for (const c of n.children) walk(c); return; }
      if (n.kind === 'element') {
        s += `<${n.name}`;
        for (const d of n.nsDecls || []) s += ` ${d.name}="${escAttr(d.value)}"`;
        for (const c of n.children) if (c.kind === 'attr') s += ` ${c.name}="${escAttr(c.value)}"`;
        const hasContent = n.children.some((c) => c.kind === 'element' || c.kind === 'text');
        if (!hasContent) { s += '/>'; return; }
        s += '>';
        for (const c of n.children) if (c.kind !== 'attr') walk(c);
        s += `</${n.name}>`;
        return;
      }
      if (n.kind === 'text') { s += escText(n.value); return; }
      if (n.kind === 'comment') { s += `<!--${n.value}-->`; return; }
      if (n.kind === 'pi') s += `<?${n.name}${n.value ? ' ' + n.value : ''}?>`;
    };
    const escAttr = (t) => escText(t).replace(/"/g, '&quot;');
    walk(node);
    return s;
  }

  NS.Xml = {
    parse: XmlParser.parse.bind(XmlParser),
    tryParse: XmlParser.tryParse.bind(XmlParser),
    serialize,
    nodeStringValue,
    isWhitespaceTextNode,
    childElements,
    attrNodes,
    nodePath,
    rootOf,
    documentElementOf,
    XmlParseError,
    XML_NS,
    XMLNS_NS,
  };
})(NS);
