// ==================== ISO Schematron ====================
// Compiler and validator for ISO Schematron (http://purl.oclc.org/dsdl/schematron).
// Supports: includes, abstract patterns (is-a + params), abstract rules
// (extends + params), let variables at schema/pattern/rule scope, phases,
// diagnostics, rich assertion messages (value-of, name, emph, span, dir),
// and both sch:assert and sch:report.

(function (NS) {
  'use strict';

  const U = NS.Util;
  const Xml = NS.Xml;

  const SCH_NS = 'http://purl.oclc.org/dsdl/schematron';
  const XSLT_NS = 'http://www.w3.org/1999/XSL/Transform';

  class SchematronError extends U.ValidationError {
    constructor(message, info) {
      super(message);
      this.name = 'SchematronError';
      if (info) Object.assign(this, info);
    }
  }

  function isSch(node, local) {
    return node.kind === 'element' && node.ns === SCH_NS && node.local === local;
  }

  function attr(el, name) {
    for (const c of el.children) {
      if (c.kind === 'attr' && c.local === name && (c.ns === null || c.ns === undefined)) {
        return c.value;
      }
    }
    return undefined;
  }

  function childEls(el, local) {
    const out = [];
    for (const c of el.children) {
      if (c.kind === 'element' && c.ns === SCH_NS && (local === undefined || c.local === local)) {
        out.push(c);
      }
    }
    return out;
  }

  // ------------------------------------------------------------------
  // $param substitution (lexical, skips string literals)
  // ------------------------------------------------------------------

  /**
   * For relative path contexts (and unions of them), produce an AST variant
   * evaluated from the document root with an implicit descendant-or-self
   * step. Returns null when the expression is already absolute or not a
   * node-selecting pattern.
   */
  function buildDescendantVariant(ast) {
    if (!ast) return null;
    if (ast.t === 'path' && ast.start.kind === 'self') {
      return {
        t: 'path',
        start: { kind: 'root' },
        steps: [
          { axis: 'descendant-or-self', test: { kind: 'type', type: 'node' }, preds: [] },
        ].concat(ast.steps),
      };
    }
    if (ast.t === 'union') {
      const l = buildDescendantVariant(ast.l);
      const r = buildDescendantVariant(ast.r);
      if (l && r) return { t: 'union', l, r };
      if (l) return l;
      if (r) return r;
    }
    return null;
  }

  function substituteParams(text, params) {
    if (!params || Object.keys(params).length === 0 || !text) return text;
    let out = '';
    let i = 0;
    const len = text.length;
    let guard = 0;
    while (i < len) {
      if (++guard > 1000000) {
        throw new SchematronError(`param substitution did not terminate for '${text.slice(0, 80)}'`);
      }
      const c = text[i];
      if (c === '"' || c === "'") {
        // copy string literal verbatim
        const quote = c;
        out += c;
        i++;
        while (i < len) {
          out += text[i];
          if (text[i] === quote) {
            i++;
            break;
          }
          i++;
        }
        continue;
      }
      if (c === '$') {
        let j = i + 1;
        while (j < len && /[A-Za-z0-9_.\-]/.test(text[j])) j++;
        const name = text.slice(i + 1, j);
        // real-world schematrons (EN 16931) use param names with trailing
        // spaces, matched against equally-spaced references
        let spaces = '';
        while (j < len && text[j] === ' ') { spaces += ' '; j++; }
        if (name && spaces && U.hasOwn(params, name + spaces)) {
          out += params[name + spaces];
          i = j + spaces.length;
          continue;
        }
        if (name && U.hasOwn(params, name)) {
          out += params[name];
          i = j;
          continue;
        }
      }
      out += c;
      i++;
    }
    return out;
  }

  // ------------------------------------------------------------------
  // Compilation
  // ------------------------------------------------------------------

  class Compiler {
    constructor(options) {
      this.opts = options || {};
      this.errors = [];
      this.files = this.opts.files || {};
      this.loadFn = this.opts.load || null;
      this.includeDepth = 0;
    }

    error(message, info) {
      this.errors.push(Object.assign({ message }, info || {}));
    }

    resolveHref(href, baseUri) {
      const resolved = U.resolveRelative(baseUri, href);
      if (U.hasOwn(this.files, resolved)) return this.files[resolved];
      if (U.hasOwn(this.files, href)) return this.files[href];
      if (this.loadFn) {
        const content = this.loadFn(resolved, baseUri);
        if (content !== null && content !== undefined) return content;
      }
      return null;
    }

    /** Parse a schematron document (string) and resolve sch:include. */
    parseWithIncludes(input, baseUri, seen) {
      seen = seen || new Set();
      const normBase = U.normalizePath(baseUri || '');
      if (seen.has(normBase)) {
        throw new SchematronError(`include cycle detected at '${baseUri}'`);
      }
      seen.add(normBase);
      const parsed = Xml.parse(input, {});
      this.expandIncludes(parsed.documentElement, baseUri, seen, 0);
      return parsed;
    }

    expandIncludes(el, baseUri, seen, depth) {
      if (depth > 24) throw new SchematronError('include depth exceeded (possible cycle)');
      const children = el.children.slice();
      for (const c of children) {
        if (c.kind === 'element' && c.ns === SCH_NS && c.local === 'include') {
          const href = attr(c, 'href');
          if (!href) {
            this.error('sch:include without href attribute', { line: c.line });
            el.children.splice(el.children.indexOf(c), 1);
            continue;
          }
          const content = this.resolveHref(href, baseUri);
          if (content === null) {
            this.error(`cannot resolve schematron include '${href}'`, { line: c.line });
            el.children.splice(el.children.indexOf(c), 1);
            continue;
          }
          const inc = Xml.parse(content, {});
          const incRoot = inc.documentElement;
          const idx = el.children.indexOf(c);
          // Per ISO Schematron, the include element is replaced by the
          // included element itself (pattern/rule/phase/diagnostics/...);
          // a sch:schema root is flattened (its children are spliced in).
          const insert =
            isSch(incRoot, 'schema') ? incRoot.children.slice() : [incRoot];
          el.children.splice(idx, 1, ...insert);
          for (const node of insert) {
            if (node.kind === 'element') {
              this.expandIncludes(node, U.resolveRelative(baseUri, href), seen, depth + 1);
            }
          }
        } else if (c.kind === 'element') {
          this.expandIncludes(c, baseUri, seen, depth + 1);
        }
      }
    }

    compile(input, opts) {
      const baseUri = (opts && opts.baseUri) || '';
      let parsed;
      try {
        parsed = this.parseWithIncludes(input, baseUri);
      } catch (e) {
        if (e instanceof Xml.XmlParseError) {
          return { ok: false, compiled: null, errors: [{ message: e.message, line: e.line }] };
        }
        throw e;
      }
      if (this.errors.length > 0) {
        return { ok: false, compiled: null, errors: this.errors.slice() };
      }
      const schema = parsed.documentElement;
      if (!isSch(schema, 'schema')) {
        return {
          ok: false,
          compiled: null,
          errors: [{ message: 'root element is not schematron sch:schema' }],
        };
      }

      const compiled = {
        title: undefined,
        queryBinding: attr(schema, 'queryBinding') || 'xslt',
        schemaVersion: attr(schema, 'schemaVersion'),
        defaultPhase: attr(schema, 'defaultPhase'),
        nsBindings: Object.create(null),
        letVars: [],
        patterns: [], // all concrete patterns (post macro expansion)
        abstractPatterns: new Map(),
        phases: new Map(),
        diagnostics: new Map(),
        assertionsById: new Map(),
      };

      try {
        this.compileSchema(schema, compiled);
        this.compileFunctions(schema, compiled, opts);
      } catch (e) {
        if (e instanceof SchematronError) {
          this.errors.push({ message: e.message });
          return { ok: false, compiled: null, errors: this.errors.slice() };
        }
        throw e;
      }
      if (this.errors.length > 0) {
        return { ok: false, compiled: null, errors: this.errors.slice() };
      }
      return { ok: true, compiled, errors: [] };
    }

    compileSchema(schema, compiled) {
      // sch:ns declarations
      for (const ns of childEls(schema, 'ns')) {
        const prefix = attr(ns, 'prefix');
        const uri = attr(ns, 'uri');
        if (!prefix || uri === undefined) {
          this.error('sch:ns requires prefix and uri', { line: ns.line });
          continue;
        }
        compiled.nsBindings[prefix] = uri;
      }

      // title / p are informational
      const title = childEls(schema, 'title')[0];
      if (title) compiled.title = Xml.nodeStringValue(title);

      // schema-level lets
      for (const letEl of childEls(schema, 'let')) {
        const name = attr(letEl, 'name');
        const value = attr(letEl, 'value');
        if (!name || value === undefined) {
          this.error('sch:let requires name and value', { line: letEl.line });
          continue;
        }
        compiled.letVars.push({ name, ast: this.parseExpr(value, 'sch:let value', letEl) });
      }

      // injected lets (e.g. KoSIT build-time variables supplied by the host)
      if (this.opts.injectLets) {
        for (const [name, expr] of Object.entries(this.opts.injectLets)) {
          compiled.letVars.push({ name, ast: this.parseExpr(expr, `injected let ${name}`, null) });
        }
      }

      // phases
      for (const phase of childEls(schema, 'phase')) {
        const id = attr(phase, 'id');
        if (!id) {
          this.error('sch:phase requires id', { line: phase.line });
          continue;
        }
        const active = [];
        for (const a of childEls(phase, 'active')) {
          const patternId = attr(a, 'pattern');
          if (!patternId) {
            this.error('sch:active requires pattern attribute', { line: a.line });
            continue;
          }
          active.push(patternId);
        }
        compiled.phases.set(id, { id, active, docs: childEls(phase, 'p').map(Xml.nodeStringValue) });
      }

      // patterns
      for (const patternEl of childEls(schema, 'pattern')) {
        this.compilePattern(patternEl, compiled);
      }

      // diagnostics (inside sch:diagnostics wrapper or direct children)
      const diagContainers = [];
      for (const c of schema.children) {
        if (c.kind === 'element' && c.ns === SCH_NS) {
          if (c.local === 'diagnostic') diagContainers.push(c);
          else if (c.local === 'diagnostics') {
            for (const d of childEls(c, 'diagnostic')) diagContainers.push(d);
          }
        }
      }
      for (const diag of diagContainers) {
        const id = attr(diag, 'id');
        if (!id) {
          this.error('sch:diagnostic requires id', { line: diag.line });
          continue;
        }
        compiled.diagnostics.set(id, {
          id,
          role: attr(diag, 'role'),
          message: this.compileMessage(diag),
        });
      }
    }

    /**
     * Compile embedded function definitions. Real-world schematrons (KoSIT,
     * PEPPOL) carry XSLT functions either as <xsl:function> or as
     * <function xmlns="...XSL/Transform">. Supported body instructions:
     * param, variable (with @select or text content), sequence (the result).
     */
    compileFunctions(schema, compiled, opts) {
      compiled.functions = compiled.functions || Object.create(null);
      const fnEls = [];
      for (const c of schema.children) {
        if (c.kind === 'element' && c.ns === XSLT_NS && c.local === 'function') fnEls.push(c);
        else if (
          c.kind === 'element' &&
          c.ns === SCH_NS &&
          c.local === 'function'
        ) {
          fnEls.push(c);
        }
      }
      const self = this;
      for (const fn of fnEls) {
        const name = attr(fn, 'name');
        if (!name) {
          this.error('embedded function requires a name attribute', { line: fn.line });
          continue;
        }
        const params = [];
        const body = [];
        for (const c of fn.children) {
          if (c.kind !== 'element') continue;
          const isXslt = c.ns === XSLT_NS;
          if (isXslt && c.local === 'param') {
            params.push(attr(c, 'name'));
          } else if (isXslt && c.local === 'variable') {
            const vname = attr(c, 'name');
            const select = attr(c, 'select');
            if (!vname) {
              this.error('xsl:variable requires name', { line: c.line });
              continue;
            }
            body.push({
              kind: 'variable',
              name: vname,
              ast:
                select !== undefined
                  ? this.parseExpr(select, 'function variable', c)
                  : { t: 'lit', v: Xml.nodeStringValue(c) },
            });
          } else if (isXslt && c.local === 'sequence') {
            const select = attr(c, 'select');
            body.push({
              kind: 'sequence',
              ast: select !== undefined ? this.parseExpr(select, 'function sequence', c) : { t: 'lit', v: '' },
            });
          }
          // other XSLT instructions are ignored with a warning
        }
        compiled.functions[name] = {
          name,
          params,
          body,
          line: fn.line,
          execute(args, ctx, evaluate) {
            if (args.length !== params.length) {
              throw new NS.XPathEval.XPathRuntimeError(
                `function ${name}() expects ${params.length} argument(s), got ${args.length}`,
                ctx ? ctx.expression : null
              );
            }
            // function bodies see: schema-level lets, then params, then locals
            const vars = Object.create(ctx && ctx.globalVars ? ctx.globalVars : null);
            params.forEach((p, i) => {
              vars[p] = args[i];
            });
            let result = null;
            for (const instr of body) {
              if (instr.kind === 'variable') {
                vars[instr.name] = evaluate(instr.ast, ctx.withVars(vars));
              } else if (instr.kind === 'sequence') {
                result = evaluate(instr.ast, ctx.withVars(vars));
              }
            }
            if (result === null) {
              throw new NS.XPathEval.XPathRuntimeError(
                `function ${name}() has no xsl:sequence`,
                ctx ? ctx.expression : null
              );
            }
            return result;
          },
        };
      }
      void self;
    }

    compilePattern(patternEl, compiled) {
      const id = attr(patternEl, 'id');
      const isAbstract = attr(patternEl, 'abstract') === 'true';
      const isA = attr(patternEl, 'is-a');

      if (isAbstract) {
        if (!id) {
          this.error('abstract pattern requires id', { line: patternEl.line });
          return;
        }
        compiled.abstractPatterns.set(id, patternEl);
        return;
      }

      if (isA) {
        const abstract = compiled.abstractPatterns.get(isA);
        if (!abstract) {
          this.error(`pattern is-a '${isA}': no abstract pattern with this id`, {
            line: patternEl.line,
          });
          return;
        }
        const params = Object.create(null);
        for (const p of childEls(patternEl, 'param')) {
          const name = attr(p, 'name');
          const value = attr(p, 'value');
          if (!name || value === undefined) {
            this.error('sch:param requires name and value', { line: p.line });
            continue;
          }
          params[name] = value;
        }
        for (const p of childEls(abstract, 'param')) {
          // defaults from the abstract pattern
          const name = attr(p, 'name');
          const value = attr(p, 'value');
          if (name && value !== undefined && !U.hasOwn(params, name)) {
            params[name] = value;
          }
        }
        this.compileRulesInto(abstract, compiled, id || `(instance of ${isA})`, params, patternEl);
        return;
      }

      this.compileRulesInto(patternEl, compiled, id || null, null, patternEl);
    }

    compileRulesInto(patternEl, compiled, patternId, params, originEl) {
      const pattern = {
        id: patternId,
        rules: [],
        line: patternEl.line,
        // pattern-level let variables
        letVars: [],
      };
      for (const letEl of childEls(patternEl, 'let')) {
        const name = attr(letEl, 'name');
        const value = attr(letEl, 'value');
        if (!name || value === undefined) {
          this.error('sch:let requires name and value', { line: letEl.line });
          continue;
        }
        let v = value;
        if (params) v = substituteParams(v, params);
        pattern.letVars.push({ name, ast: this.parseExpr(v, 'sch:let value', letEl) });
      }

      // abstract rules of this pattern
      const abstractRules = new Map();
      for (const ruleEl of childEls(patternEl, 'rule')) {
        if (attr(ruleEl, 'abstract') === 'true') {
          const rid = attr(ruleEl, 'id');
          if (!rid) {
            this.error('abstract rule requires id', { line: ruleEl.line });
            continue;
          }
          abstractRules.set(rid, ruleEl);
        }
      }

      for (const ruleEl of childEls(patternEl, 'rule')) {
        if (attr(ruleEl, 'abstract') === 'true') continue;
        const rule = this.compileRule(ruleEl, compiled, patternId, abstractRules, params);
        if (rule) pattern.rules.push(rule);
      }
      compiled.patterns.push(pattern);
    }

    compileRule(ruleEl, compiled, patternId, abstractRules, patternParams) {
      let context = attr(ruleEl, 'context');
      if (context === undefined) {
        this.error('sch:rule requires context attribute', { line: ruleEl.line });
        return null;
      }
      const params = Object.create(null);
      if (patternParams) Object.assign(params, patternParams);

      // rule-level params (only meaningful on the abstract rule itself)
      for (const p of childEls(ruleEl, 'param')) {
        const name = attr(p, 'name');
        const value = attr(p, 'value');
        if (name && value !== undefined) params[name] = value;
      }

      // gather content: extends first
      const lets = [];
      const asserts = [];

      const collectContent = (sourceEl, applyParams, abstractExpansion) => {
        const localParams = Object.create(null);
        if (applyParams) Object.assign(localParams, applyParams);
        if (!abstractExpansion) {
          // param elements directly on this rule override inherited params;
          // on abstract rules they are only defaults and were already folded
          // into the merged param set by the extender.
          for (const p of childEls(sourceEl, 'param')) {
            const name = attr(p, 'name');
            const value = attr(p, 'value');
            if (name && value !== undefined) localParams[name] = value;
          }
        }
        const useParams = applyParams ? localParams : null;

        for (const child of sourceEl.children) {
          if (child.kind !== 'element' || child.ns !== SCH_NS) continue;
          if (child.local === 'extends') {
            const ref = attr(child, 'rule');
            if (!ref) {
              this.error('sch:extends requires rule attribute', { line: child.line });
              continue;
            }
            const abstract = abstractRules.get(ref);
            if (!abstract) {
              this.error(`sch:extends rule='${ref}': no abstract rule with this id`, {
                line: child.line,
              });
              continue;
            }
            // precedence: abstract rule defaults < enclosing rule params <
            // the extends element's own param children
            const merged = Object.create(null);
            for (const p of childEls(abstract, 'param')) {
              const name = attr(p, 'name');
              const value = attr(p, 'value');
              if (name && value !== undefined) merged[name] = value;
            }
            if (useParams) Object.assign(merged, useParams);
            for (const p of childEls(child, 'param')) {
              const name = attr(p, 'name');
              const value = attr(p, 'value');
              if (name && value !== undefined) merged[name] = value;
            }
            collectContent(abstract, merged, true);
          } else if (child.local === 'let') {
            const name = attr(child, 'name');
            let value = attr(child, 'value');
            if (!name || value === undefined) {
              this.error('sch:let requires name and value', { line: child.line });
              continue;
            }
            if (useParams) value = substituteParams(value, useParams);
            lets.push({ name, ast: this.parseExpr(value, 'sch:let value', child) });
          } else if (child.local === 'assert' || child.local === 'report') {
            asserts.push(this.compileAssert(child, useParams, compiled, patternId));
          }
          // p and others ignored
        }
      };

      if (NS.Schematron.debug) NS.Schematron.debug('rule', 'context', context);
      collectContent(ruleEl, Object.keys(params).length > 0 ? params : null);

      // the context expression sees pattern-level and rule-level params
      const contextStr = substituteParams(context, params);
      if (NS.Schematron.debug) NS.Schematron.debug('rule', 'contextDone', contextStr);
      const contextAst = this.parseExpr(contextStr, 'rule/@context', ruleEl);

      // Rule contexts are XSLT-style match patterns: a RELATIVE path selects
      // matching nodes anywhere in the document. Implement by prepending an
      // implicit descendant-or-self::node() step, as the schematron skeleton
      // effectively does via apply-templates. Unions get the treatment per
      // operand (e.g. context="cac:InvoiceLine | cac:CreditNoteLine").
      const contextAstDescendant = buildDescendantVariant(contextAst);

      return {
        contextStr,
        contextAst,
        contextAstDescendant,
        lets,
        asserts,
        role: attr(ruleEl, 'role'),
        flag: attr(ruleEl, 'flag'),
        id: attr(ruleEl, 'id'),
        line: ruleEl.line,
      };
    }

    compileAssert(assertEl, params, compiled, patternId) {
      let test = attr(assertEl, 'test');
      if (test === undefined) {
        this.error('sch:assert/sch:report requires test attribute', { line: assertEl.line });
        test = 'true()';
      }
      if (params) test = substituteParams(test, params);
      const a = {
        kind: assertEl.local,
        testStr: test,
        testAst: this.parseExpr(test, '@test', assertEl),
        id: attr(assertEl, 'id'),
        role: attr(assertEl, 'role'),
        flag: attr(assertEl, 'flag'),
        see: attr(assertEl, 'see'),
        icon: attr(assertEl, 'icon'),
        fpi: attr(assertEl, 'fpi'),
        diagnostics: (attr(assertEl, 'diagnostics') || '')
          .split(/\s+/)
          .filter((x) => x !== ''),
        properties: (attr(assertEl, 'properties') || '').split(/\s+/).filter((x) => x !== ''),
        message: this.compileMessage(assertEl, params),
        line: assertEl.line,
      };
      if (a.id) {
        if (compiled.assertionsById.has(a.id)) {
          this.error(`duplicate assertion id '${a.id}'`, { line: assertEl.line });
        }
        compiled.assertionsById.set(a.id, a);
      }
      return a;
    }

    compileMessage(el, params) {
      // Flatten children into message parts
      const parts = [];
      const walk = (node) => {
        for (const child of node.children || []) {
          if (child.kind === 'text') {
            let text = child.value;
            if (params) text = substituteParams(text, params);
            if (text.length > 0) parts.push({ t: 'text', value: text });
          } else if (child.kind === 'element') {
            if (child.ns === SCH_NS && child.local === 'value-of') {
              let select = attr(child, 'select');
              if (params) select = substituteParams(select, params);
              parts.push({
                t: 'value-of',
                select,
                ast: this.parseExpr(select, 'value-of/@select', child),
              });
            } else if (child.ns === SCH_NS && child.local === 'name') {
              let path = attr(child, 'path');
              if (params && path !== undefined) path = substituteParams(path, params);
              parts.push({
                t: 'name',
                path: path === undefined ? null : path,
                ast: path === undefined ? null : this.parseExpr(path, 'name/@path', child),
              });
            } else if (child.ns === SCH_NS && (child.local === 'emph' || child.local === 'dir' || child.local === 'span')) {
              walk(child);
            }
          }
        }
      };
      walk(el);
      return parts;
    }

    parseExpr(expr, what, el) {
      if (NS.Schematron.debug) NS.Schematron.debug('parse', what, expr);
      try {
        return NS.XPathParser.parse(expr);
      } catch (e) {
        const err = new SchematronError(
          `cannot parse XPath in ${what}${el ? ` (line ${el.line})` : ''}: ${e.message}`
        );
        err.xpath = expr;
        throw err;
      }
    }
  }

  // ------------------------------------------------------------------
  // Phase selection
  // ------------------------------------------------------------------

  function selectPatterns(compiled, phase) {
    if (!phase || phase === '#ALL') {
      return compiled.patterns;
    }
    if (phase === '#DEFAULT' || phase === undefined) {
      if (compiled.defaultPhase && compiled.phases.has(compiled.defaultPhase)) {
        return selectPatterns(compiled, compiled.defaultPhase);
      }
      return compiled.patterns;
    }
    const ph = compiled.phases.get(phase);
    if (!ph) {
      throw new SchematronError(`unknown phase '${phase}'`);
    }
    const byId = new Map();
    for (const p of compiled.patterns) {
      if (p.id) byId.set(p.id, p);
    }
    const out = [];
    for (const ref of ph.active) {
      const p = byId.get(ref);
      if (!p) {
        throw new SchematronError(`phase '${phase}' activates unknown pattern '${ref}'`);
      }
      out.push(p);
    }
    return out;
  }

  // ------------------------------------------------------------------
  // Validation
  // ------------------------------------------------------------------

  function validate(docObj, compiled, opts) {
    opts = opts || {};
    const errors = [];
    const failedAsserts = [];
    const successfulReports = [];
    const root = docObj.root || docObj.documentElement.parent || docObj;
    const docElement = docObj.documentElement;
    const nsBindings = compiled.nsBindings;

    let patterns;
    try {
      patterns = selectPatterns(compiled, opts.phase);
    } catch (e) {
      return { ok: false, valid: false, errors: [{ message: e.message }] };
    }

    const evalIn = (ast, ctxNode, vars, exprForError) => {
      const ctx = new NS.XPathEval.Context(
        ctxNode,
        1,
        1,
        vars || null,
        root,
        exprForError || null,
        nsBindings,
        compiled.functions,
        schemaVars
      );
      return NS.XPathEval.evaluate(ast, ctx);
    };

    // schema-level lets
    let schemaVars = null;
    if (compiled.letVars.length > 0) {
      schemaVars = Object.create(null);
      for (const v of compiled.letVars) {
        try {
          schemaVars[v.name] = evalIn(v.ast, root, schemaVars);
        } catch (e) {
          errors.push({ message: `schema let ${v.name}: ${e.message}` });
          schemaVars[v.name] = null;
        }
      }
    }

    for (const pattern of patterns) {
      // pattern-level lets
      let patternVars = schemaVars;
      if (pattern.letVars.length > 0) {
        patternVars = Object.create(schemaVars || null);
        for (const v of pattern.letVars) {
          try {
            patternVars[v.name] = evalIn(v.ast, root, patternVars);
          } catch (e) {
            errors.push({ message: `pattern ${pattern.id} let ${v.name}: ${e.message}` });
            patternVars[v.name] = null;
          }
        }
      }

      // determine which rule fires for each context node (document order,
      // first matching rule wins per ISO Schematron)
      const fired = new Map(); // node -> rule
      for (const rule of pattern.rules) {
        let nodes;
        try {
          const ast = rule.contextAstDescendant || rule.contextAst;
          const result = evalIn(ast, root, patternVars, rule.contextStr);
          nodes = Array.isArray(result) ? result : [result];
          for (const n of nodes) {
            if (!(n && typeof n === 'object' && n.kind)) {
              errors.push({
                message: `rule context '${rule.contextStr}' did not select nodes`,
                pattern: pattern.id,
              });
              nodes = [];
              break;
            }
          }
        } catch (e) {
          errors.push({
            message: `error evaluating rule context '${rule.contextStr}': ${e.message}`,
            pattern: pattern.id,
          });
          continue;
        }
        for (const node of nodes) {
          if (!fired.has(node.index)) {
            fired.set(node.index, { node, rule });
          }
        }
      }

      // evaluate fired rules in document order
      const firedList = Array.from(fired.values()).sort((a, b) => a.node.index - b.node.index);
      for (const { node, rule } of firedList) {
        let vars = patternVars;
        if (rule.lets.length > 0) {
          vars = Object.create(patternVars || null);
          for (const v of rule.lets) {
            try {
              vars[v.name] = evalIn(v.ast, node, vars, rule.contextStr);
            } catch (e) {
              errors.push({
                message: `rule let ${v.name}: ${e.message}`,
                pattern: pattern.id,
              });
              vars[v.name] = null;
            }
          }
        }
        for (const a of rule.asserts) {
          let result;
          try {
            result = evalIn(a.testAst, node, vars, a.testStr);
          } catch (e) {
            errors.push({
              message: `error evaluating test '${a.testStr}': ${e.message}`,
              pattern: pattern.id,
              ruleId: rule.id,
              assertId: a.id,
            });
            continue;
          }
          const ok = NS.XPathEval.toBoolean(result);
          if (a.kind === 'assert' && !ok) {
            failedAsserts.push(makeFinding(a, rule, pattern, node, vars, 'failed-assert'));
          } else if (a.kind === 'report' && ok) {
            successfulReports.push(makeFinding(a, rule, pattern, node, vars, 'successful-report'));
          }
        }
      }
    }

    function makeFinding(a, rule, pattern, node, vars, type) {
      const text = renderMessage(a.message, node, vars);
      const diagTexts = [];
      for (const diagId of a.diagnostics) {
        const diag = compiled.diagnostics.get(diagId);
        if (!diag) {
          errors.push({ message: `unknown diagnostic '${diagId}'`, pattern: pattern.id });
          continue;
        }
        diagTexts.push(renderMessage(diag.message, node, vars));
      }
      return {
        type,
        id: a.id || null,
        ruleId: rule.id || null,
        patternId: pattern.id || null,
        role: a.role || rule.role || null,
        flag: a.flag || rule.flag || null,
        see: a.see || null,
        test: a.testStr,
        context: rule.contextStr,
        text: text,
        diagnostics: diagTexts,
        location: Xml.nodePath(node),
        line: node.line,
        column: node.column,
      };
    }

    function renderMessage(parts, node, vars) {
      let out = '';
      for (const part of parts) {
        if (part.t === 'text') {
          out += part.value;
        } else if (part.t === 'value-of') {
          try {
            out += NS.XPathEval.toString(evalIn(part.ast, node, vars, part.select));
          } catch (e) {
            out += `[value-of error: ${e.message}]`;
          }
        } else if (part.t === 'name') {
          try {
            if (part.ast) {
              const v = evalIn(part.ast, node, vars, part.path);
              const first = Array.isArray(v) ? v[0] : v;
              out += first && first.kind ? first.name : NS.XPathEval.toString(v);
            } else {
              out += node.name || '';
            }
          } catch (e) {
            out += `[name error: ${e.message}]`;
          }
        }
      }
      return out;
    }

    return {
      ok: true,
      valid: failedAsserts.length === 0 && errors.length === 0,
      failedAsserts,
      successfulReports,
      errors,
    };
  }

  // ------------------------------------------------------------------
  // Public API
  // ------------------------------------------------------------------

  function compileSchematron(input, opts) {
    const compiler = new Compiler(opts);
    const result = compiler.compile(input, opts || {});
    return result;
  }

  NS.Schematron = {
    SCH_NS,
    XSLT_NS,
    compileSchematron,
    validate,
    substituteParams,
    SchematronError,
    debug: null, // set to a function(msg, what, expr) for tracing
  };
})(NS);
