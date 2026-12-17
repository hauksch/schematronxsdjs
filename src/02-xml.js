// ==================== XML parser ====================
// Namespace-aware, well-formedness checking XML parser producing a simple
// DOM-like tree. Supports: processing instructions, comments, CDATA,
// DOCTYPE with internal subset (entity declarations), predefined + numeric +
// internal entities, namespace declarations and resolution, attribute-value
// normalization, UTF-8 byte input decoding, and line/column tracking.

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

  // ------------------------------------------------------------------
  // Node helpers
  // ------------------------------------------------------------------

  function nodeStringValue(node) {
    switch (node.kind) {
      case 'root':
      case 'element': {
        let s = '';
        const stack = node.children.slice();
        while (stack.length) {
          const n = stack.pop();
          if (n.kind === 'text') s = n.value + s;
          else if (n.kind === 'element') {
            for (const c of n.children) stack.push(c);
          }
        }
        return s;
      }
      case 'attr':
      case 'text':
      case 'comment':
      case 'pi':
        return node.value;
      default:
        return '';
    }
  }

  function isWhitespaceTextNode(node) {
    return node.kind === 'text' && /^\s*$/.test(node.value);
  }

  function childElements(node) {
    const out = [];
    for (const c of node.children) if (c.kind === 'element') out.push(c);
    return out;
  }

  function attrNodes(node) {
    const out = [];
    for (const c of node.children) if (c.kind === 'attr') out.push(c);
    return out;
  }

  /** XSLT-like path for error messages, e.g. /ubl:Invoice/cbc:ID[2] */
  function nodePath(node) {
    const parts = [];
    let n = node;
    while (n && n.kind !== 'root') {
      if (n.kind === 'attr') {
        parts.unshift('@' + n.name);
      } else if (n.kind === 'element') {
        let position = 1;
        let sameName = 0;
        for (const sib of n.parent.children) {
          if (sib.kind === 'element' && sib.name === n.name) {
            sameName++;
            if (sib === n) position = sameName;
          }
        }
        parts.unshift(sameName > 1 ? `${n.name}[${position}]` : n.name);
      }
      n = n.parent;
    }
    return '/' + parts.join('/');
  }

  function rootOf(node) {
    let n = node;
    while (n.parent) n = n.parent;
    return n;
  }

  function documentElementOf(node) {
    const root = rootOf(node);
    for (const c of root.children) if (c.kind === 'element') return c;
    return null;
  }

  // ------------------------------------------------------------------
  // Parser
  // ------------------------------------------------------------------

  class XmlParser {
    constructor(text, options) {
      this.text = text;
      this.opts = options || {};
      this.pos = 0;
      this.len = text.length;
      this.lineIndex = U.makeLineIndex(text);
      this.counter = 0; // document order counter
      this.entities = {
        amp: '&',
        lt: '<',
        gt: '>',
        quot: '"',
        apos: "'",
      };
      this.externalEntities = Object.create(null);
      this.stack = [];
      this.rootNode = null;
    }

    fail(msg, offset) {
      throw new XmlParseError(msg, this, offset);
    }

    startsWith(s) {
      return this.text.startsWith(s, this.pos);
    }

    startsWithIgnoreCase(s) {
      return this.text.substr(this.pos, s.length).toLowerCase() === s.toLowerCase();
    }

    skipWhitespace() {
      let any = false;
      while (this.pos < this.len && U.isXmlWhitespace(this.text[this.pos])) {
        this.pos++;
        any = true;
      }
      return any;
    }

    // ---- name scanning ----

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
      if (U.hasOwn(this.entities, name)) {
        return this.expandEntityText(this.entities[name], inAttrValue, depth);
      }
      if (U.hasOwn(this.externalEntities, name)) {
        // External entity content unavailable; ignore (lenient, matches tools
        // invoked without the external DTD).
        return '';
      }
      if (this.opts.allowUnknownEntities) return `&${name};`;
      this.fail(`undefined entity reference '&${name};'`);
    }

    expandEntityText(text, inAttrValue, depth) {
      let out = '';
      let i = 0;
      while (i < text.length) {
        const c = text[i];
        if (c === '&') {
          const semi = text.indexOf(';', i + 1);
          if (semi < 0) {
            out += c;
            i++;
            continue;
          }
          const ent = text.slice(i + 1, semi);
          if (ent.startsWith('#')) out += this.charRefValue(ent);
          else out += this.expandEntityRef(ent, inAttrValue, depth + 1);
          i = semi + 1;
        } else {
          if (inAttrValue && U.isXmlWhitespace(c)) out += ' ';
          else out += c;
          i++;
        }
      }
      return out;
    }

    charRefValue(refName) {
      let cp;
      if (refName[1] === 'x' || refName[1] === 'X') {
        const hex = refName.slice(2);
        if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length === 0) {
          this.fail(`malformed character reference '&${refName};'`);
        }
        cp = parseInt(hex, 16);
      } else {
        const dec = refName.slice(1);
        if (!/^[0-9]+$/.test(dec) || dec.length === 0) {
          this.fail(`malformed character reference '&${refName};'`);
        }
        cp = parseInt(dec, 10);
      }
      if (
        !(
          cp === 0x9 ||
          cp === 0xa ||
          cp === 0xd ||
          (cp >= 0x20 && cp <= 0xd7ff) ||
          (cp >= 0xe000 && cp <= 0xfffd) ||
          (cp >= 0x10000 && cp <= 0x10ffff)
        )
      ) {
        this.fail(`character reference '&${refName};' is not a valid XML character`);
      }
      return String.fromCodePoint(cp);
    }

    // Parse `&...;` at this.pos (this.pos is AT the '&'). Returns string.
    parseEntityRef(inAttrValue) {
      this.pos++; // consume '&'
      const semi = this.text.indexOf(';', this.pos);
      if (semi < 0) this.fail("expected ';' after entity reference");
      const name = this.text.slice(this.pos, semi);
      if (name.length === 0) this.fail('empty entity reference');
      this.pos = semi + 1;
      if (name.startsWith('#')) return this.charRefValue(name);
      return this.expandEntityRef(name, inAttrValue, 0);
    }

    // ---- misc prolog content ----

    parseComment() {
      const start = this.pos;
      this.pos += 4;
      const end = this.text.indexOf('-->', this.pos);
      if (end < 0) this.fail('unterminated comment', start);
      const content = this.text.slice(this.pos, end);
      if (content.includes('--')) this.fail('illegal "--" inside comment');
      this.pos = end + 3;
      this.attachNode(this.makeNode('comment', '', content, start));
    }

    parsePI() {
      const start = this.pos;
      this.pos += 2;
      const target = this.readQName(true);
      if (target === 'xml') {
        if (start !== 0) this.fail("processing instruction target 'xml' is reserved");
        // XML declaration (text decl) - only valid at document start
      } else if (target.toLowerCase() === 'xml') {
        this.fail("processing instruction target matching 'xml' (any case) is reserved");
      }
      const endIdx = this.text.indexOf('?>', this.pos);
      if (endIdx < 0) this.fail('unterminated processing instruction', start);
      const data = this.text.slice(this.pos, endIdx).replace(/[\r\n\t]/g, ' ');
      this.pos = endIdx + 2;
      this.attachNode(this.makeNode('pi', target, data, start));
    }

    parseDoctype() {
      const start = this.pos;
      this.pos += 9; // <!DOCTYPE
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
      if (this.text[this.pos] !== '>') {
        this.fail("expected '>' at end of DOCTYPE declaration", start);
      }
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
      this.pos++;
      const end = this.text.indexOf(q, this.pos);
      if (end < 0) this.fail('unterminated literal');
      this.pos = end + 1;
    }

    /** Scans the internal subset: entity declarations parsed, rest skipped. */
    parseInternalSubset() {
      this.pos++; // consume '['
      for (;;) {
        this.skipWhitespace();
        if (this.pos >= this.len) this.fail('unterminated DOCTYPE internal subset');
        const c = this.text[this.pos];
        if (c === ']') {
          this.pos++;
          return;
        }
        if (c === '<') {
          if (this.startsWith('<!--')) this.parseComment();
          else if (this.startsWith('<?')) this.parsePI();
          else if (this.startsWithIgnoreCase('<!ENTITY')) this.parseEntityDecl();
          else this.skipDeclaration();
        } else if (c === '%') {
          // parameter entity reference in subset - skip it
          this.pos++;
          const semi = this.text.indexOf(';', this.pos);
          if (semi < 0) this.fail("expected ';' after parameter entity reference");
          this.pos = semi + 1;
        } else {
          this.fail(`unexpected '${c}' in DOCTYPE internal subset`);
        }
      }
    }

    parseEntityDecl() {
      this.pos += 8; // <!ENTITY
      this.skipWhitespace();
      if (this.text[this.pos] === '%') {
        // parameter entity - skip
        this.pos++;
        this.skipWhitespace();
        this.readQName(true);
        this.skipWhitespace();
        if (this.startsWithIgnoreCase('SYSTEM') || this.startsWithIgnoreCase('PUBLIC')) {
          this.skipExternalId();
        } else {
          this.skipQuotedLiteral();
        }
        this.skipWhitespace();
        this.expectGT();
        return;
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
        this.declareEntity(name, null, true);
        return;
      }
      // literal entity value
      const q = this.text[this.pos];
      if (q !== '"' && q !== "'") this.fail('expected entity value literal');
      this.pos++;
      const end = this.text.indexOf(q, this.pos);
      if (end < 0) this.fail('unterminated entity value');
      const raw = this.text.slice(this.pos, end);
      this.pos = end + 1;
      // Keep internal references symbolic (resolved at expansion time so that
      // forward references work); expand char refs eagerly.
      let value = '';
      let i = 0;
      while (i < raw.length) {
        if (raw[i] === '&') {
          const semi = raw.indexOf(';', i);
          if (semi > i) {
            const ref = raw.slice(i + 1, semi);
            if (ref.startsWith('#')) {
              try {
                value += this.charRefValue(ref);
                i = semi + 1;
                continue;
              } catch (e) {
                // fall through
              }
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

    /** Skips a <!NAME ...> declaration respecting quoted strings and [ ]. */
    skipDeclaration() {
      const start = this.pos;
      this.pos++; // '<'
      while (this.pos < this.len) {
        const c = this.text[this.pos];
        if (c === '"' || c === "'") {
          const end = this.text.indexOf(c, this.pos + 1);
          if (end < 0) this.fail('unterminated literal', start);
          this.pos = end + 1;
        } else if (c === '>') {
          this.pos++;
          return;
        } else if (c === '[') {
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
        } else {
          this.pos++;
        }
      }
      this.fail('unterminated declaration', start);
    }

    expectGT() {
      if (this.text[this.pos] !== '>') this.fail("expected '>'");
      this.pos++;
    }

    // ---- node construction ----

    makeNode(kind, name, value, offset) {
      const node = {
        kind,
        name,
        prefix: null,
        local: name || null,
        ns: null,
        value,
        children: kind === 'root' || kind === 'element' ? [] : null,
        parent: null,
        owner: null,
        nsScope: null,
        offset,
      };
      node.index = this.counter++;
      const li = this.lineIndex.lookup(offset);
      node.line = li.line;
      node.column = li.column;
      return node;
    }

    attachNode(node) {
      const parent = this.stack.length ? this.stack[this.stack.length - 1] : this.rootNode;
      node.parent = parent;
      if (parent && parent.children) parent.children.push(node);
      return node;
    }

    // ---- document ----

    parse() {
      // Root node created up-front so prolog comments/PIs can attach.
      this.rootNode = this.makeNode('root', '', null, 0);
      const root = this.rootNode;

      // XML declaration (only at the very start)
      if (this.startsWith('<?xml')) this.parsePI();

      // Prolog misc
      for (;;) {
        this.skipWhitespace();
        if (this.startsWith('<!--')) this.parseComment();
        else if (this.startsWith('<?')) this.parsePI();
        else if (this.startsWithIgnoreCase('<!DOCTYPE')) this.parseDoctype();
        else break;
      }

      // Document element
      this.skipWhitespace();
      if (!this.startsWith('<') || this.startsWith('</') || this.startsWith('<!--') || this.startsWith('<?')) {
        this.fail('expected document element');
      }
      const docElem = this.parseElement();

      // Trailing misc
      for (;;) {
        this.skipWhitespace();
        if (this.pos >= this.len) break;
        if (this.startsWith('<!--')) this.parseComment();
        else if (this.startsWith('<?')) this.parsePI();
        else {
          this.fail(`content after document element: '${this.text.substr(this.pos, 12)}'`);
        }
      }
      if (this.stack.length > 0) {
        this.fail(`unclosed element <${this.stack[this.stack.length - 1]}>`);
      }
      return { root, documentElement: docElem };
    }

    // ---- elements ----

    newScope(parentScope) {
      const scope = Object.assign(Object.create(null), parentScope);
      if (!scope.xml) scope.xml = XML_NS;
      if (!scope.xmlns) scope.xmlns = XMLNS_NS;
      return scope;
    }

    parseElement() {
      const start = this.pos;
      this.pos++; // '<'
      const name = this.readQName(false);
      const { prefix, local } = U.splitQName(name);

      // Namespace scope
      let scope;
      if (this.stack.length && this.stack[this.stack.length - 1].kind === 'element') {
        scope = this.newScope(this.stack[this.stack.length - 1].nsScope);
      } else {
        scope = this.newScope(null);
      }

      const pendingAttrs = [];
      const nsDecls = [];

      // Attributes
      for (;;) {
        const hadWs = this.skipWhitespace();
        if (this.startsWith('/>') || this.text[this.pos] === '>') break;
        if (!hadWs) {
          this.fail(
            `expected whitespace before attribute '${this.text.substr(this.pos, 10)}'`,
            start
          );
        }
        const attrStart = this.pos;
        const attrName = this.readQName(false);
        this.skipWhitespace();
        if (this.text[this.pos] !== '=') {
          this.fail(`expected '=' after attribute name '${attrName}'`, attrStart);
        }
        this.pos++;
        this.skipWhitespace();
        const q = this.text[this.pos];
        if (q !== '"' && q !== "'") {
          this.fail(`expected quoted value for attribute '${attrName}'`, attrStart);
        }
        this.pos++;
        const endQ = this.text.indexOf(q, this.pos);
        if (endQ < 0) this.fail(`unterminated attribute value for '${attrName}'`, attrStart);
        const rawValue = this.text.slice(this.pos, endQ);
        this.pos = endQ + 1;

        if (attrName === 'xmlns') {
          scope[''] = rawValue;
          nsDecls.push({ name: 'xmlns', value: rawValue });
          continue;
        }
        const aSplit = U.splitQName(attrName);
        if (aSplit.prefix === 'xmlns') {
          if (aSplit.local === 'xmlns') this.fail('cannot bind prefix "xmlns"');
          if (!U.isValidNcName(aSplit.local)) this.fail(`invalid namespace prefix '${aSplit.local}'`);
          scope[aSplit.local] = rawValue;
          nsDecls.push({ name: attrName, value: rawValue });
          continue;
        }
        pendingAttrs.push({
          name: attrName,
          prefix: aSplit.prefix,
          local: aSplit.local,
          rawValue,
          offset: attrStart,
        });
      }

      const selfClosing = this.startsWith('/>');
      if (selfClosing) this.pos += 2;
      else {
        if (this.text[this.pos] !== '>') this.fail("expected '>' or '/>'");
        this.pos++;
      }

      // Resolve element namespace
      let ns;
      if (prefix === null) {
        const def = U.hasOwn(scope, '') ? scope[''] : undefined;
        ns = def || null;
      } else if (U.hasOwn(scope, prefix)) {
        ns = scope[prefix] || null;
      } else if (this.opts.ignoreUndeclaredPrefix) {
        ns = 'urn:undeclared:' + prefix;
      } else {
        this.fail(`undeclared namespace prefix '${prefix}' for element <${name}>`, start);
      }

      const elem = this.makeNode('element', name, null, start);
      elem.prefix = prefix;
      elem.local = local;
      elem.ns = ns;
      elem.nsScope = scope;
      elem.nsDecls = nsDecls;
      this.attachNode(elem);

      // Resolve attribute namespaces + duplicate detection (expanded name)
      const seen = Object.create(null);
      for (const a of pendingAttrs) {
        let attrNs;
        if (a.prefix) {
          if (U.hasOwn(scope, a.prefix)) attrNs = scope[a.prefix] || null;
          else if (this.opts.ignoreUndeclaredPrefix) attrNs = 'urn:undeclared:' + a.prefix;
          else {
            this.fail(
              `undeclared namespace prefix '${a.prefix}' for attribute '${a.name}'`,
              a.offset
            );
          }
        } else {
          attrNs = null; // attributes without prefix have NO namespace
        }
        const expanded = (attrNs || '') + '#' + a.local;
        if (U.hasOwn(seen, expanded)) {
          this.fail(`duplicate attribute '${a.name}' (same expanded name)`, a.offset);
        }
        seen[expanded] = true;
        const attrNode = this.makeNode('attr', a.name, this.expandAttrValue(a.rawValue), a.offset);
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
      let out = '';
      let i = 0;
      while (i < raw.length) {
        const c = raw[i];
        if (c === '&') {
          const semi = raw.indexOf(';', i);
          if (semi < 0) this.fail("expected ';' in entity reference in attribute value");
          const ref = raw.slice(i + 1, semi);
          if (ref.startsWith('#')) out += this.charRefValue(ref);
          else out += this.expandEntityRef(ref, true, 0);
          i = semi + 1;
        } else if (c === '<') {
          this.fail("'<' not allowed in attribute value");
        } else if (U.isXmlWhitespace(c)) {
          out += ' ';
          i++;
        } else {
          out += c;
          i++;
        }
      }
      return out;
    }

    parseContent(elem, elemName) {
      let lastTextNode = null;
      for (;;) {
        if (this.pos >= this.len) {
          this.fail(`unexpected end of input inside <${elemName}>`);
        }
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
          if (this.startsWith('<!--')) {
            this.parseComment();
            lastTextNode = null;
          } else if (this.startsWith('<![CDATA[')) {
            const start = this.pos;
            this.pos += 9;
            const end = this.text.indexOf(']]>', this.pos);
            if (end < 0) this.fail('unterminated CDATA section', start);
            const value = this.text.slice(this.pos, end);
            if (lastTextNode) lastTextNode.value += value;
            else {
              lastTextNode = this.makeNode('text', '', value, start);
              elem.children.push(lastTextNode);
            }
            this.pos = end + 3;
          } else if (this.startsWith('<?')) {
            this.parsePI();
            lastTextNode = null;
          } else {
            this.parseElement();
            lastTextNode = null;
          }
        } else if (c === '&') {
          const start = this.pos;
          const v = this.parseEntityRef(false);
          if (lastTextNode) lastTextNode.value += v;
          else {
            lastTextNode = this.makeNode('text', '', v, start);
            elem.children.push(lastTextNode);
          }
        } else {
          const start = this.pos;
          const run = this.readTextRun();
          if (run.length === 0) {
            this.fail(`unexpected character '${c}' in content of <${elemName}>`);
          }
          if (run.includes(']]>')) this.fail("']]>' not allowed in element content");
          if (lastTextNode) lastTextNode.value += run;
          else {
            lastTextNode = this.makeNode('text', '', run, start);
            elem.children.push(lastTextNode);
          }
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

    // ------------------------------------------------------------------
    // Public API
    // ------------------------------------------------------------------

    /**
     * Parse an XML document.
     * @param {string|Uint8Array|ArrayBuffer} input
     * @param {object} [options] {allowUnknownEntities, ignoreUndeclaredPrefix}
     * @returns {{root, documentElement, text, lineIndex}}
     */
    static parse(input, options) {
      const text = U.decodeInput(input);
      // Normalize line endings per XML spec (\r\n and \r -> \n)
      const normalized = text.replace(/\r\n?/g, '\n');
      const parser = new XmlParser(normalized, options);
      const result = parser.parse();
      result.text = normalized;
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
          return {
            ok: false,
            doc: null,
            errors: [{ message: e.message, line: e.line, column: e.column, offset: e.offset }],
          };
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
    writeNode(node);
    return s;

    function writeNode(n) {
      switch (n.kind) {
        case 'root':
          for (const c of n.children) writeNode(c);
          break;
        case 'element': {
          s += `<${n.name}`;
          if (n.nsDecls) {
            for (const d of n.nsDecls) {
              s += ` ${d.name}="${escAttr(d.value)}"`;
            }
          }
          for (const c of n.children) {
            if (c.kind === 'attr') s += ` ${c.name}="${escAttr(c.value)}"`;
          }
          const hasContent = n.children.some(
            (c) => c.kind === 'element' || c.kind === 'text'
          );
          if (hasContent) {
            s += '>';
            for (const c of n.children) {
              if (c.kind === 'attr') continue;
              writeNode(c);
            }
            s += `</${n.name}>`;
          } else {
            s += '/>';
          }
          break;
        }
        case 'text':
          s += escText(n.value);
          break;
        case 'comment':
          s += `<!--${n.value}-->`;
          break;
        case 'pi':
          s += `<?${n.name}${n.value ? ' ' + n.value : ''}?>`;
          break;
        case 'attr':
          break;
      }
    }
  }

  function escText(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function escAttr(s) {
    return escText(s).replace(/"/g, '&quot;');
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
