// ==================== XSD instance validation ====================
// Validates parsed XML documents against a SchemaSet: content models
// (sequence/choice/all/any/group with occurrence and backtracking),
// attributes with type inheritance, simple types with the full facet set,
// xsi:type/xsi:nil, ID/IDREF checking and substitution groups.

(function (NS) {
  'use strict';

  const U = NS.Util;
  const Xml = NS.Xml;
  const DateTime = NS.DateTime;
  const Schema = NS.XsdSchema;

  class ValidationAbort extends Error {}

  function makeError(message, node) {
    const e = { message };
    if (node) {
      e.path = Xml.nodePath(node);
      e.line = node.line;
      e.column = node.column;
    }
    return e;
  }

  function createState(set) {
    return {
      set,
      errors: [],
      ids: new Map(),
      idrefs: [],
      steps: 0,
      currentTargetNs: null,
    };
  }

  function err(state, message, node) {
    state.errors.push(makeError(message, node));
  }

  // ------------------------------------------------------------------
  // Type resolution helpers
  // ------------------------------------------------------------------

  function resolveDecl(state, decl) {
    if (!decl) return null;
    if (decl.isRef) {
      return state.set.resolveElementRef(decl) || null;
    }
    return decl;
  }

  function declType(state, decl) {
    const concrete = resolveDecl(state, decl);
    if (!concrete) return null;
    if (concrete.type && concrete.type.kind) return concrete.type;
    if (concrete.typeQ) {
      return state.set.findType(concrete.typeQ.ns, concrete.typeQ.local) ||
        { kind: 'special', name: 'anyType', ns: Schema.XSD_NS };
    }
    return { kind: 'special', name: 'anyType', ns: Schema.XSD_NS };
  }

  function baseOfType(state, t, visiting) {
    if (t.kind !== 'complex' || !t.baseRef) return null;
    const base = state.set.findType(t.baseRef.ns, t.baseRef.local);
    if (!base) return null;
    if (visiting && visiting.has(base.src)) return null;
    return base;
  }

  function isDerivedFrom(state, type, ancestor) {
    let t = type;
    const seen = new Set();
    while (t) {
      if (t === ancestor || (t.src && ancestor.src && t.src === ancestor.src)) return true;
      if (t.kind === 'simple' && ancestor.kind === 'simple') {
        const r = state.set.resolveSimpleType(t);
        const ra = state.set.resolveSimpleType(ancestor);
        if (r.builtin && ra.builtin) {
          let b = r.builtin;
          while (b) {
            if (b.name === ra.builtin.name) return true;
            b = b.base ? Schema.BUILTINS[b.base] : null;
          }
        }
        return false;
      }
      if (seen.has(t.src)) break;
      seen.add(t.src);
      t = baseOfType(state, t, seen);
    }
    return false;
  }

  // ------------------------------------------------------------------
  // Simple type validation
  // ------------------------------------------------------------------

  function normalizeWs(value, ws) {
    if (ws === 'replace') return U.replaceWhitespace(value);
    if (ws === 'collapse') return U.collapseWhitespace(value);
    return value;
  }

  function validateSimpleValue(state, value, type, node, what) {
    if (!type || type.kind === 'special') return value;
    const resolved = type.resolved || state.set.resolveSimpleType(type);

    if (resolved.variety === 'union') {
      const members = resolved.members || [];
      for (const m of members) {
        const saved = state.errors.length;
        try {
          const v = validateSimpleValue(state, value, m, null, what);
          if (state.errors.length > saved) state.errors.length = saved; // member failed
          else return v;
        } catch (e) {
          if (e instanceof ValidationAbort) throw e;
          if (state.errors.length > saved) state.errors.length = saved;
        }
      }
      err(state, `${what}: value '${value}' does not match any member of the union type`, node);
      return value;
    }

    if (resolved.variety === 'list') {
      const normalized = normalizeWs(value, resolved.whiteSpace || 'collapse');
      const items = normalized.length === 0 ? [] : normalized.split(' ');
      const saved = state.errors.length;
      for (const item of items) {
        validateSimpleValue(state, item, resolved.itemType, null, what);
      }
      if (state.errors.length > saved) {
        state.errors.length = saved;
        err(state, `${what}: value '${value}' contains items that are not valid for the list item type`, node);
      }
      applyFacets(state, normalized, resolved.facets, node, what, items.length);
      return normalized;
    }

    // atomic
    const builtin = resolved.builtin;
    if (!builtin) {
      err(state, `${what}: unknown simple type`, node);
      return value;
    }
    const normalized = normalizeWs(value, resolved.whiteSpace || builtin.ws || 'preserve');
    if (builtin.lexical && !builtin.lexical(normalized)) {
      state.errors.push(
        Object.assign(
          makeError(`${what}: value '${normalized}' is not a valid xs:${builtin.name}`, node),
          { detail: normalized }
        )
      );
      return normalized;
    }
    if ((builtin.name === 'QName' || builtin.name === 'NOTATION') && node) {
      const colon = normalized.indexOf(':');
      if (colon > 0) {
        const prefix = normalized.slice(0, colon);
        const uri = NS.XPathEval.lookupNamespace(node, prefix);
        if (uri === undefined) {
          err(state, `${what}: QName prefix '${prefix}' is not declared`, node);
        }
      }
    }
    applyFacets(state, normalized, resolved.facets, node, what, null);
    return normalized;
  }

  function applyFacets(state, value, facets, node, what, itemCount) {
    if (!facets || facets.length === 0) return;
    let enumMismatch = false;
    for (const f of facets) {
      const v = f.value;
      if (v === undefined || v === null) continue;
      switch (f.name) {
        case 'pattern': {
          let re;
          try {
            re = NS.XsdRegex.compile(v, { anchored: true });
          } catch (e) {
            err(state, `${what}: invalid pattern facet '${v}'`, node);
            continue;
          }
          if (!re.test(value)) {
            err(state, `${what}: value '${value}' does not match pattern '${v}'`, node);
            return;
          }
          break;
        }
        case 'enumeration': {
          if (value === v) {
            return; // matched - stop checking (remaining facets rarely matter)
          }
          enumMismatch = true;
          break;
        }
        case 'length': {
          const n = parseInt(v, 10);
          const actual = itemCount !== null && itemCount !== undefined ? itemCount : value.length;
          if (actual !== n) {
            err(state, `${what}: length must be ${n}, got ${actual}`, node);
            return;
          }
          break;
        }
        case 'minLength': {
          const n = parseInt(v, 10);
          const actual = itemCount !== null && itemCount !== undefined ? itemCount : value.length;
          if (actual < n) {
            err(state, `${what}: length must be at least ${n}, got ${actual}`, node);
            return;
          }
          break;
        }
        case 'maxLength': {
          const n = parseInt(v, 10);
          const actual = itemCount !== null && itemCount !== undefined ? itemCount : value.length;
          if (actual > n) {
            err(state, `${what}: length must be at most ${n}, got ${actual}`, node);
            return;
          }
          break;
        }
        case 'minInclusive':
        case 'minExclusive':
        case 'maxInclusive':
        case 'maxExclusive': {
          if (!facetCompareOk(f.name, value, v)) {
            err(state, `${what}: value '${value}' violates ${f.name}='${v}'`, node);
            return;
          }
          break;
        }
        case 'totalDigits': {
          const n = parseInt(v, 10);
          const digits = value.replace(/^[+-]/, '').replace('.', '').replace(/^0+(?=\d)/, '').length;
          if (digits > n) {
            err(state, `${what}: value '${value}' has more than ${n} total digits`, node);
            return;
          }
          break;
        }
        case 'fractionDigits': {
          const n = parseInt(v, 10);
          const dot = value.indexOf('.');
          const frac = dot >= 0 ? value.length - dot - 1 : 0;
          if (frac > n) {
            err(state, `${what}: value '${value}' has more than ${n} fraction digits`, node);
            return;
          }
          break;
        }
        case 'whiteSpace': {
          if (v === 'replace' && /[\n\t\r]/.test(value)) {
            err(state, `${what}: value contains whitespace not allowed by whiteSpace=replace`, node);
            return;
          }
          if (v === 'collapse' && (/[\n\t\r]/.test(value) || / {2}/.test(value) || /^ | $/.test(value))) {
            err(state, `${what}: value is not collapsed (whiteSpace=collapse)`, node);
            return;
          }
          break;
        }
        default:
          break;
      }
    }
    if (enumMismatch) {
      const enums = facets.filter((f) => f.name === 'enumeration');
      const list = enums.map((f) => `'${f.value}'`).slice(0, 8).join(', ');
      err(
        state,
        `${what}: value '${value}' is not among the enumerated values (${list}${enums.length > 8 ? ', ...' : ''})`,
        node
      );
    }
  }

  function facetCompareOk(op, value, limit) {
    const limitDate =
      DateTime.parse('date', limit) || DateTime.parse('dateTime', limit) || DateTime.parse('time', limit);
    if (limitDate) {
      const valueDate = DateTime.parse(limitDate.__xs, value);
      if (!valueDate) return false;
      return cmp(op, NS.XPathEval.dateToNumber(valueDate), NS.XPathEval.dateToNumber(limitDate));
    }
    const a = Number(value);
    const b = Number(limit);
    if (Number.isNaN(a) || Number.isNaN(b)) return false;
    return cmp(op, a, b);
  }

  function cmp(op, a, b) {
    switch (op) {
      case 'minInclusive': return a >= b;
      case 'minExclusive': return a > b;
      case 'maxInclusive': return a <= b;
      case 'maxExclusive': return a < b;
      default: return false;
    }
  }

  // ------------------------------------------------------------------
  // Content model matching (iterative NFA simulation)
  //
  // The expanded particle tree is compiled into a Thompson NFA. Matching
  // runs as a forward state-set simulation (no recursion, so arbitrarily
  // large documents are safe), with backward suffix-acceptance sets used to
  // reconstruct one accepting path for child validation.
  // ------------------------------------------------------------------

  const NFA_MAX_DUPLICATES = 64;

  function compileModelNFA(model) {
    const states = [];
    const newState = () => {
      states.push({ eps: [], trans: [] });
      return states.length - 1;
    };

    function build(p) {
      if (p.kind === 'element' || p.kind === 'any') {
        return withOccurrence(p, () => {
          const s = newState();
          const e = newState();
          states[s].trans.push({
            kind: p.kind,
            decl: p.decl,
            nsConstraint: p.nsConstraint,
            processContents: p.processContents,
            to: e,
            particle: p,
          });
          return { start: s, end: e };
        }, p.min, p.max);
      }
      if (p.kind === 'group') {
        if (p.compositor === 'all') {
          if (p.particles.length > 6) {
            throw new Error('xs:all groups with more than 6 particles are not supported');
          }
          return withOccurrence(p, () => {
            const s = newState();
            const e = newState();
            for (const perm of permutationsOf(p.particles)) {
              const f = chainFragments(perm.map((c) => build(c)));
              states[s].eps.push(f.start);
              states[f.end].eps.push(e);
            }
            return { start: s, end: e };
          }, p.min, p.max);
        }
        if (p.compositor === 'choice') {
          return withOccurrence(p, () => {
            const s = newState();
            const e = newState();
            for (const c of p.particles) {
              const f = build(c);
              states[s].eps.push(f.start);
              states[f.end].eps.push(e);
            }
            return { start: s, end: e };
          }, p.min, p.max);
        }
        // sequence
        return withOccurrence(p, () => chainFragments(p.particles.map((c) => build(c))), p.min, p.max);
      }
      throw new Error('unsupported particle kind: ' + p.kind);
    }

    function chainFragments(frags) {
      if (frags.length === 0) {
        const s = newState();
        return { start: s, end: s };
      }
      for (let i = 0; i < frags.length - 1; i++) {
        states[frags[i].end].eps.push(frags[i + 1].start);
      }
      return { start: frags[0].start, end: frags[frags.length - 1].end };
    }

    function withOccurrence(p, buildFragment, min, max) {
      const start = newState();
      const end = newState();
      let cur = start;
      for (let k = 0; k < min; k++) {
        if (k > NFA_MAX_DUPLICATES) {
          throw new Error('minOccurs too large to compile');
        }
        const f = buildFragment();
        states[cur].eps.push(f.start);
        cur = f.end;
      }
      if (max === 'unbounded') {
        const f = buildFragment();
        states[cur].eps.push(f.start);
        states[cur].eps.push(end);
        states[f.end].eps.push(f.start); // loop for more repetitions
        states[f.end].eps.push(end); // exit after any number of repetitions
      } else {
        for (let k = min; k < max; k++) {
          if (k - min > NFA_MAX_DUPLICATES) {
            throw new Error('maxOccurs too large to compile');
          }
          const f = buildFragment();
          states[cur].eps.push(f.start);
          states[cur].eps.push(end); // skip the remaining optional repetitions
          cur = f.end;
        }
        states[cur].eps.push(end);
      }
      return { start, end };
    }

    const frag = build(model);
    return { states, start: frag.start, final: frag.end };
  }

  function permutationsOf(arr) {
    const out = [];
    const permute = (cur, rest) => {
      if (rest.length === 0) {
        out.push(cur);
        return;
      }
      for (let i = 0; i < rest.length; i++) {
        permute(cur.concat(rest[i]), rest.slice(0, i).concat(rest.slice(i + 1)));
      }
    };
    permute([], arr);
    return out;
  }

  function nfaTransitionMatches(state, t, elem, targetNs) {
    if (t.kind === 'any') return wildcardMatches(t, elem.ns, targetNs);
    return elementMatches(state, { decl: t.decl }, elem);
  }

  function epsClosureOf(nfa, seeds) {
    const n = nfa.states.length;
    const out = new Uint8Array(n);
    const stack = [];
    for (const s of seeds) {
      if (!out[s]) {
        out[s] = 1;
        stack.push(s);
      }
    }
    while (stack.length) {
      const s = stack.pop();
      for (const e of nfa.states[s].eps) {
        if (!out[e]) {
          out[e] = 1;
          stack.push(e);
        }
      }
    }
    return out;
  }

  function matchModel(state, model, childElems, targetNs, node) {
    let nfa;
    try {
      nfa = compileModelNFA(model);
    } catch (e) {
      err(state, `cannot process content model of '${node.name}': ${e.message}`, node);
      return { end: -2, pairs: [], farthest: -1 };
    }
    const nStates = nfa.states.length;
    const n = childElems.length;

    // budget for pathological models
    let work = 0;
    const budget = () => {
      if (++work > 2000000) {
        throw new ValidationAbort('content model too complex to validate (step limit exceeded)');
      }
    };

    // forward simulation: fwd[i] = states reachable after consuming elems[0..i)
    const fwd = new Array(n + 1);
    fwd[0] = epsClosureOf(nfa, [nfa.start]);
    for (let i = 0; i < n; i++) {
      const next = new Uint8Array(nStates);
      const cur = fwd[i];
      for (let s = 0; s < nStates; s++) {
        if (!cur[s]) continue;
        for (const t of nfa.states[s].trans) {
          budget();
          if (nfaTransitionMatches(state, t, childElems[i], targetNs)) {
            next[t.to] = 1;
          }
        }
      }
      fwd[i + 1] = epsClosureOf(nfa, indexSet(next));
    }
    function indexSet(set) {
      const out = [];
      for (let s = 0; s < nStates; s++) if (set[s]) out.push(s);
      return out;
    }

    if (!fwd[n][nfa.final]) {
      // find the farthest position that still had viable states
      let last = 0;
      for (let i = 0; i <= n; i++) {
        if (fwd[i] && fwd[i].some((x) => x)) last = i;
      }
      return { end: -1, pairs: [], farthest: last };
    }

    // backward suffix-acceptance sets: B[i] = states from which the suffix
    // elems[i..n-1] can be consumed and the final state reached
    const inTrans = new Array(nStates);
    const inEps = new Array(nStates);
    for (let s = 0; s < nStates; s++) {
      for (const t of nfa.states[s].trans) {
        (inTrans[t.to] || (inTrans[t.to] = [])).push({ from: s, t });
      }
      for (const e of nfa.states[s].eps) {
        (inEps[e] || (inEps[e] = [])).push(s);
      }
    }
    function revEpsClosure(seeds) {
      const out = new Uint8Array(nStates);
      const stack = [];
      for (const s of seeds) {
        if (!out[s]) {
          out[s] = 1;
          stack.push(s);
        }
      }
      while (stack.length) {
        const s = stack.pop();
        const ins = inEps[s];
        if (ins) {
          for (const p of ins) {
            if (!out[p]) {
              out[p] = 1;
              stack.push(p);
            }
          }
        }
      }
      return out;
    }

    const B = new Array(n + 1);
    B[n] = revEpsClosure([nfa.final]);
    for (let i = n - 1; i >= 0; i--) {
      const seeds = [];
      const nextB = B[i + 1];
      for (let d = 0; d < nStates; d++) {
        if (!nextB[d]) continue;
        const ins = inTrans[d];
        if (!ins) continue;
        for (const { from, t } of ins) {
          budget();
          if (nfaTransitionMatches(state, t, childElems[i], targetNs)) {
            seeds.push(from);
          }
        }
      }
      B[i] = revEpsClosure(seeds);
    }

    // reconstruct one accepting path (greedy, always safe because every
    // chosen step stays inside the viable state sets)
    const pairs = [];
    for (let i = 0; i < n; i++) {
      const viable = fwd[i];
      const bset = B[i];
      let chosen = -1;
      for (let s = 0; s < nStates; s++) {
        if (viable[s] && bset[s]) {
          chosen = s;
          break;
        }
      }
      if (chosen === -1) {
        // should not happen when fwd[n][final] holds; treat as failure
        return { end: -1, pairs: [], farthest: i };
      }
      // walk eps from chosen to a state with a matching transition into B[i+1]
      const visited = new Uint8Array(nStates);
      const stack = [chosen];
      visited[chosen] = 1;
      let done = false;
      while (stack.length && !done) {
        const s = stack.pop();
        for (const t of nfa.states[s].trans) {
          budget();
          if (B[i + 1][t.to] && nfaTransitionMatches(state, t, childElems[i], targetNs)) {
            pairs.push({ child: childElems[i], particle: t.particle });
            done = true;
            break;
          }
        }
        if (!done) {
          for (const e of nfa.states[s].eps) {
            if (!visited[e]) {
              visited[e] = 1;
              stack.push(e);
            }
          }
        }
      }
      if (!done) {
        return { end: -1, pairs: [], farthest: i };
      }
    }

    return { end: n, pairs, farthest: n };
  }

  function particleMatchesElement(state, p, child, targetNs) {
    if (p.kind === 'any') return wildcardMatches(p, child.ns, targetNs);
    if (p.kind !== 'element') return false;
    return elementMatches(state, p, child);
  }

  function wildcardMatches(p, ns, targetNs) {
    const c = p.nsConstraint || '##any';
    if (c === '##any') return true;
    if (c === '##other') {
      return ns !== null && ns !== undefined && ns !== targetNs;
    }
    const tokens = c.split(/\s+/).filter(Boolean);
    for (const t of tokens) {
      if (t === '##local' && (ns === null || ns === undefined)) return true;
      if (t === '##targetNamespace' && ns === targetNs) return true;
      if (t !== '##local' && t !== '##targetNamespace' && ns === t) return true;
    }
    return false;
  }

  function elementMatches(state, p, child) {
    const decl = resolveDecl(state, p.decl);
    if (!decl) {
      const key = p.decl && p.decl.refQ ? p.decl.refQ.ns + '#' + p.decl.refQ.local : '?';
      if (!state.set._unresolvable) state.set._unresolvable = new Set();
      if (!state.set._unresolvable.has(key)) {
        state.set._unresolvable.add(key);
        err(state, `unresolvable element reference '${key}'`, child);
      }
      return false;
    }
    if (child.ns === decl.ns && child.local === decl.name) return true;
    if (decl.ns !== undefined) {
      const members = state.set.membersOfHead(decl.ns, decl.name);
      for (const m of members) {
        if (m.ns === child.ns && m.name === child.local) return true;
      }
    }
    return false;
  }

  // ------------------------------------------------------------------
  // Element validation
  // ------------------------------------------------------------------

  function validateElement(state, elem, decl) {
    const concrete = resolveDecl(state, decl);
    if (!concrete) {
      err(state, `element '${elem.name}' has no declaration`, elem);
      return;
    }
    if (concrete.abstract) {
      err(state, `element '${concrete.name}' is abstract and cannot appear in the instance`, elem);
      return;
    }

    const xsiTypeQ = getXsi(elem, 'type');
    const xsiNil = getXsi(elem, 'nil');

    let type = declType(state, concrete);
    if (!type) {
      err(state, `cannot determine type of element '${concrete.name}'`, elem);
      return;
    }

    state.currentTargetNs = concrete.ns || state.currentTargetNs;

    if (xsiTypeQ !== undefined) {
      const resolved = resolveXsiType(state, elem, xsiTypeQ);
      if (resolved) {
        if (type.kind !== 'special' && !isDerivedFrom(state, resolved, type)) {
          err(
            state,
            `xsi:type '${xsiTypeQ}' is not derived from the declared type of element '${concrete.name}'`,
            elem
          );
        }
        type = resolved;
      }
    }

    const children = Xml.childElements(elem);
    const attrNodes = Xml.attrNodes(elem);

    if (xsiNil === 'true' || xsiNil === '1') {
      if (!concrete.nillable) {
        err(state, `element '${concrete.name}' is not nillable but has xsi:nil="true"`, elem);
      }
      const hasContent = children.length > 0 ||
        elem.children.some((c) => c.kind === 'text' && c.value.length > 0);
      if (hasContent) {
        err(state, `element '${concrete.name}' with xsi:nil must be empty`, elem);
      }
      validateAttributes(state, elem, attrNodes, type);
      return;
    }

    if (type.kind === 'special' && type.name === 'anyType') {
      validateAttributes(state, elem, attrNodes, type);
      return;
    }

    if (type.kind === 'simple') {
      if (children.length > 0) {
        err(state, `element '${elem.name}' has simple content but contains child elements`, elem);
      }
      const text = Xml.nodeStringValue(elem);
      const value = applyDefaultOrFixed(state, concrete, text, elem);
      validateSimpleValue(state, value, type, elem, `element '${elem.name}'`);
      validateAttributes(state, elem, attrNodes, type);
      return;
    }

    validateComplexElement(state, elem, type, concrete, children, attrNodes);
  }

  function applyDefaultOrFixed(state, concrete, text, elem) {
    if (text.length === 0) {
      if (concrete.fixed !== undefined) return concrete.fixed;
      if (concrete.default !== undefined) return concrete.default;
      return text;
    }
    if (concrete.fixed !== undefined && text !== concrete.fixed) {
      err(state, `element '${elem.name}' has fixed value '${concrete.fixed}' but content is '${text}'`, elem);
    }
    return text;
  }

  function typeChain(state, type) {
    const chain = [];
    const seen = new Set();
    let t = type;
    while (t && t.kind === 'complex') {
      if (seen.has(t.src)) break;
      seen.add(t.src);
      chain.push(t);
      t = baseOfType(state, t, seen);
    }
    return chain.reverse(); // [base, ..., leaf]
  }

  function contentModelOf(state, chain) {
    // extension appends its particles; restriction replaces the model
    let model = null;
    for (const t of chain) {
      if (t.derivation === 'restriction' && t.model) {
        model = t.model;
      } else if (t.model) {
        if (model) {
          model = {
            kind: 'group',
            compositor: 'sequence',
            min: 1,
            max: 1,
            particles: [model, t.model],
          };
        } else {
          model = t.model;
        }
      }
    }
    return model;
  }

  function textTypeOf(state, chain) {
    for (let i = chain.length - 1; i >= 0; i--) {
      const t = chain[i];
      if (t.simpleRestrictionType) return state.set.resolveSimpleType(t.simpleRestrictionType);
      if (t.baseRef) {
        const base = state.set.findType(t.baseRef.ns, t.baseRef.local);
        if (base && base.kind === 'simple') return state.set.resolveSimpleType(base);
        if (base && base.kind === 'complex') {
          const sub = textTypeOf(state, [base]);
          if (sub) return sub;
        }
      }
    }
    return null;
  }

  function validateComplexElement(state, elem, type, concrete, children, attrNodes) {
    const chain = typeChain(state, type);
    const leaf = chain[chain.length - 1];
    const mixed = chain.some((t) => t.mixed);

    if (leaf.contentType === 'empty') {
      if (children.length > 0) {
        err(state, `element '${elem.name}' must be empty but has child elements`, elem);
      }
      const text = Xml.nodeStringValue(elem);
      if (text.length > 0) {
        err(state, `element '${elem.name}' must be empty but has content`, elem);
      }
      validateAttributes(state, elem, attrNodes, type);
      return;
    }

    if (leaf.contentType === 'simple') {
      if (children.length > 0) {
        err(state, `element '${elem.name}' has simple content but contains child elements`, elem);
      }
      const textType = textTypeOf(state, chain);
      const text = Xml.nodeStringValue(elem);
      const value = applyDefaultOrFixed(state, concrete, text, elem);
      if (textType) {
        validateSimpleValue(state, value, textType, elem, `element '${elem.name}'`);
      }
      validateAttributes(state, elem, attrNodes, type);
      return;
    }

    // element-only or mixed content
    for (const c of elem.children) {
      if (c.kind === 'text' && !Xml.isWhitespaceTextNode(c) && !mixed) {
        err(
          state,
          `element '${elem.name}' has element-only content but contains text '${c.value.trim().slice(0, 40)}'`,
          elem
        );
        break;
      }
    }

    const model = contentModelOf(state, chain);
    if (model) {
      let expanded = null;
      try {
        expanded = state.set.expandParticle(model);
      } catch (e) {
        err(state, `cannot process content model of '${elem.name}': ${e.message}`, elem);
        return;
      }
      let result;
      try {
        result = matchModel(state, expanded, children, state.currentTargetNs, elem);
      } catch (e) {
        if (e instanceof ValidationAbort) {
          err(state, e.message, elem);
          return;
        }
        throw e;
      }
      if (result.end === children.length) {
        // validate matched children in document order
        for (const pair of result.pairs) {
          validateMatchedChild(state, pair.child, pair.particle);
        }
      } else {
        const pos = result.end >= 0 ? result.end : result.farthest;
        const unexpected = children[pos];
        const msg = unexpected
          ? `content model violation in element '${elem.name}': unexpected element '${unexpected.name}'${pos > 0 ? ` after ${pos} matched element(s)` : ''}`
          : `content model violation in element '${elem.name}': missing required content (matched ${result.end} of ${children.length} element(s))`;
        err(state, msg, unexpected || elem);
      }
    }

    validateAttributes(state, elem, attrNodes, type);
  }

  function validateMatchedChild(state, child, particle) {
    if (particle.kind === 'element') {
      validateElement(state, child, particle.decl);
      return;
    }
    if (particle.kind === 'any') {
      const pc = particle.processContents || 'strict';
      if (pc === 'skip') return;
      const g = state.set.findElement(child.ns, child.local);
      if (g) {
        validateElement(state, child, g);
      } else if (pc === 'strict') {
        err(state, `element '${child.name}' matched by xs:any but has no declaration (strict)`, child);
      }
    }
  }

  // ------------------------------------------------------------------
  // Attributes
  // ------------------------------------------------------------------

  function collectAttributes(state, type, visiting) {
    const out = [];
    const seen = visiting || new Set();
    let t = type;
    while (t && t.kind === 'complex') {
      if (seen.has(t.src)) break;
      seen.add(t.src);
      for (const a of t.attributes || []) out.push(a);
      t = baseOfType(state, t, seen);
    }
    return out;
  }

  function expandAttrDecls(state, attrDecls, out, depth) {
    if (depth > 16) return;
    for (const a of attrDecls) {
      if (a.attrGroupRef) {
        const ag = state.set.findAttrGroup(a.attrGroupRef.ns, a.attrGroupRef.local);
        if (ag) expandAttrDecls(state, ag.attributes, out, depth + 1);
        continue;
      }
      out.push(a);
    }
  }

  function validateAttributes(state, elem, attrNodes, type) {
    if (type && type.kind === 'special') return; // anyType allows anything

    const decls = [];
    if (type && type.kind === 'complex') {
      expandAttrDecls(state, collectAttributes(state, type), decls, 0);
    }

    const targetNs = state.currentTargetNs;
    let anyAttr = null;
    if (type && type.kind === 'complex') {
      for (const t of typeChain(state, type)) {
        if (t.anyAttribute) anyAttr = t.anyAttribute;
      }
    }

    const byKey = new Map();
    for (const d of decls) {
      if (d.isRef) {
        const g = d.refQ ? state.set.findAttribute(d.refQ.ns, d.refQ.local) : null;
        if (g) byKey.set((g.ns || '') + '#' + g.name, g);
        continue;
      }
      byKey.set((d.ns || '') + '#' + d.name, d);
    }

    for (const attr of attrNodes) {
      if (attr.name === 'xmlns' || attr.ns === 'http://www.w3.org/2000/xmlns/') continue;
      if (attr.ns === Schema.XSI_NS) {
        if (attr.local === 'type' || attr.local === 'nil' || attr.local === 'schemaLocation' || attr.local === 'noNamespaceSchemaLocation') {
          continue;
        }
      }
      const key = (attr.ns || '') + '#' + attr.local;
      const decl = byKey.get(key);
      if (!decl) {
        if (anyAttr && wildcardMatches(anyAttr, attr.ns, targetNs)) {
          if (anyAttr.processContents !== 'skip') {
            const g = state.set.findAttribute(attr.ns, attr.local);
            if (g) {
              validateAttrValue(state, attr, resolveAttrType(state, g), g);
            } else if (anyAttr.processContents === 'strict') {
              err(state, `attribute '${attr.name}' is not declared (strict wildcard)`, attr);
            }
          }
          continue;
        }
        err(state, `attribute '${attr.name}' is not allowed in element '${elem.name}'`, attr);
        continue;
      }
      if (decl.use === 'prohibited') {
        err(state, `attribute '${attr.name}' is prohibited here`, attr);
        continue;
      }
      validateAttrValue(state, attr, resolveAttrType(state, decl), decl);
      if (decl.fixed !== undefined && attr.value !== decl.fixed) {
        err(state, `attribute '${attr.name}' has fixed value '${decl.fixed}' but is '${attr.value}'`, attr);
      }
    }

    // required attributes missing
    for (const [key, d] of byKey) {
      const use = d.use || 'optional';
      if (use === 'required') {
        const present = attrNodes.some((a) => (a.ns || '') + '#' + a.local === key);
        if (!present) {
          err(state, `required attribute '${d.name}' is missing on element '${elem.name}'`, elem);
        }
      }
    }
  }

  function resolveAttrType(state, decl) {
    if (decl.isRef) {
      const g = decl.refQ ? state.set.findAttribute(decl.refQ.ns, decl.refQ.local) : null;
      if (!g) return null;
      return resolveAttrType(state, g);
    }
    if (decl.type && decl.type.kind) return decl.type;
    if (decl.typeRef) {
      return state.set.findType(decl.typeRef.ns, decl.typeRef.local);
    }
    const strType = state.set.builtinType('string');
    return strType;
  }

  function validateAttrValue(state, attr, type, decl) {
    if (!type) return;
    if (type.kind === 'special') return;
    const value = validateSimpleValue(state, attr.value, type, attr, `attribute '${attr.name}'`);
    const resolved = type.resolved || (type.kind === 'simple' ? state.set.resolveSimpleType(type) : null);
    const bname = resolved && resolved.builtin ? resolved.builtin.name : null;
    if (bname === 'ID') {
      if (state.ids.has(value)) {
        err(state, `duplicate ID value '${value}'`, attr);
      } else {
        state.ids.set(value, attr);
      }
    } else if (bname === 'IDREF') {
      state.idrefs.push({ value, attr });
    } else if (bname === 'IDREFS') {
      for (const v of value.split(' ').filter(Boolean)) {
        state.idrefs.push({ value: v, attr });
      }
    }
  }

  function getXsi(elem, local) {
    for (const c of elem.children) {
      if (c.kind === 'attr' && c.ns === Schema.XSI_NS && c.local === local) return c.value;
    }
    return undefined;
  }

  function resolveXsiType(state, elem, qname) {
    const { prefix, local } = U.splitQName(qname.trim());
    let ns = null;
    if (prefix) {
      const uri = NS.XPathEval.lookupNamespace(elem, prefix);
      if (uri === undefined) {
        err(state, `xsi:type '${qname}': undeclared prefix`, elem);
        return null;
      }
      ns = uri;
    }
    const t = state.set.findType(ns, local);
    if (!t) {
      err(state, `xsi:type '${qname}': type not found in schema`, elem);
      return null;
    }
    return t;
  }

  // ------------------------------------------------------------------
  // Top level
  // ------------------------------------------------------------------

  function validateDocument(docObj, schemaSet, opts) {
    opts = opts || {};
    const docElement = docObj.documentElement;
    const state = createState(schemaSet);

    let decl = null;
    if (opts.root) {
      if (typeof opts.root === 'string') {
        const parts = U.splitQName(opts.root);
        decl =
          schemaSet.findElement(docElement.ns, parts.local) ||
          schemaSet.findElement(null, parts.local);
      } else if (opts.root.ns !== undefined) {
        decl = schemaSet.findElement(opts.root.ns, opts.root.local);
      }
    }
    if (!decl) {
      decl = schemaSet.findElement(docElement.ns, docElement.local);
    }
    if (!decl) {
      return {
        ok: true,
        valid: false,
        errors: [
          makeError(
            `no global element declaration found for root element '${docElement.name}'` +
              (schemaSet.namespaces.size > 0
                ? ` (declared roots: ${listRoots(schemaSet)})`
                : ' (schema set is empty)'),
            docElement
          ),
        ],
      };
    }

    try {
      validateElement(state, docElement, decl);
    } catch (e) {
      if (e instanceof ValidationAbort) {
        err(state, e.message, docElement);
      } else {
        throw e;
      }
    }

    for (const ref of state.idrefs) {
      if (!state.ids.has(ref.value)) {
        err(state, `IDREF '${ref.value}' does not match any ID`, ref.attr);
      }
    }

    return { ok: true, valid: state.errors.length === 0, errors: state.errors };
  }

  function listRoots(schemaSet) {
    const names = [];
    let count = 0;
    for (const entry of schemaSet.namespaces.values()) {
      for (const name of entry.elements.keys()) {
        names.push(name);
        if (++count >= 6) return names.join(', ') + ', ...';
      }
    }
    return names.join(', ');
  }

  NS.XsdValidate = {
    validateDocument,
    // internals (testing/debugging)
    _internals: {
      matchModel,
      compileModelNFA,
      validateElement,
      wildcardMatches,
      elementMatches,
      validateSimpleValue,
      applyFacets,
      typeChain,
      contentModelOf,
    },
  };
})(NS);
