'use strict';
/**
 * Shared helpers for the real-world integration tests.
 */
const fs = require('fs');
const path = require('path');

const DATA = path.join(__dirname, '..', 'data');
const distPath = path.join(__dirname, '..', '..', 'dist', 'schematron-xsd-validator.js');

function loadApi() {
  // fresh copy per test file to keep caches separate
  delete require.cache[require.resolve(distPath)];
  return require(distPath)();
}

const VEFA_NS = 'http://difi.no/xsd/vefa/validator/1.0';

function loadFilesRecursive(dir, prefix) {
  prefix = prefix || '';
  const out = {};
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      Object.assign(out, loadFilesRecursive(p, prefix + entry.name + '/'));
    } else if (entry.name.endsWith('.xsd') || entry.name.endsWith('.sch')) {
      out[prefix + entry.name] = fs.readFileSync(p, 'utf8');
    }
  }
  return out;
}

/** Compile one of the EN16931 schematrons from the cloned repo. */
function compileEn16931(api, flavor) {
  const base = path.join(DATA, 'en16931', flavor, 'schematron');
  const files = loadFilesRecursive(base, flavor + '/schematron/');
  const entry = flavor + '/schematron/EN16931-' + (flavor === 'ubl' ? 'UBL' : 'CII') + '-validation.sch';
  return api.compileSchematron(files[entry], { files, baseUri: entry });
}

/** Compile the KoSIT XRechnung schematrons (with build-time variables
 * extracted from the shipped compiled XSLT). */
function compileXRechnung(api, flavor) {
  const root = path.join(DATA, 'xrechnung-schematron', 'schematron');
  const files = {};
  for (const f of ['common.sch', 'ubl/XRechnung-UBL-validation.sch', 'cii/XRechnung-CII-validation.sch']) {
    if (fs.existsSync(path.join(root, f))) {
      files['schematron/' + f] = fs.readFileSync(path.join(root, f), 'utf8');
    }
  }
  const xslRel = flavor === 'ubl' ? 'schematron/ubl/XRechnung-UBL-validation.xsl' : 'schematron/cii/XRechnung-CII-validation.xsl';
  const schRel = flavor === 'ubl' ? 'schematron/ubl/XRechnung-UBL-validation.sch' : 'schematron/cii/XRechnung-CII-validation.sch';
  const xsl = fs.readFileSync(path.join(root, flavor === 'ubl' ? 'ubl/XRechnung-UBL-validation.xsl' : 'cii/XRechnung-CII-validation.xsl'), 'utf8');
  const injectLets = {};
  // walk xsl tags tracking nesting depth; only depth-1 (stylesheet-level)
  // xsl:variable elements with a select attribute are injected as lets
  const tagRe = /<(\/?)(xsl:[a-z-]+)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  const unescape = (s) =>
    s.replace(/[\t\n ]+/g, ' ')
      .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
  let depth = 0;
  let tm;
  while ((tm = tagRe.exec(xsl))) {
    const [, closing, name, rawAttrs] = tm;
    const selfClosing = /\/>$/.test(tm[0]);
    if (closing) {
      depth--;
      continue;
    }
    if (depth === 1 && name === 'xsl:variable') {
      const attrs = rawAttrs;
      const nameM = /name="([^"]+)"/.exec(attrs);
      const selM = /select="([^"]+)"/.exec(attrs);
      if (nameM && selM) injectLets[nameM[1]] = unescape(selM[1]);
    }
    if (!selfClosing) depth++;
  }
  return api.compileSchematron(files[schRel], {
    files,
    baseUri: schRel,
    injectLets,
  });
}

/** KoSIT config ships the full UBL 2.1 and CII D16B XSD trees. */
function xsdFiles(flavor) {
  const dir =
    flavor === 'ubl'
      ? path.join(DATA, 'xrechnung', 'resources', 'ubl', '2.1', 'xsd')
      : path.join(DATA, 'xrechnung', 'resources', 'cii', '16b', 'xsd');
  return loadFilesRecursive(dir, flavor === 'ubl' ? 'xsd/' : 'xsd/');
}

function compileUblXsd(api) {
  const files = xsdFiles('ubl');
  return api.compileXsd({
    files,
    entry: ['xsd/maindoc/UBL-Invoice-2.1.xsd', 'xsd/maindoc/UBL-CreditNote-2.1.xsd'],
  });
}

function compileCiiXsd(api) {
  const files = xsdFiles('cii');
  return api.compileXsd({
    files,
    entry: 'xsd/CrossIndustryInvoice_100pD16B.xsd',
  });
}

/**
 * Extract the individual tests from a VEFA-style testSet document.
 * Returns [{document, expectSuccess, expectError, scopes, name}]
 */
function extractVefaTests(xmlText, fileName) {
  const api = loadApi();
  const parsed = api.parseDocument(xmlText);
  if (!parsed.ok) throw new Error(`${fileName}: cannot parse testSet: ${parsed.errors[0].message}`);
  const root = parsed.doc.documentElement;
  if (root.ns !== VEFA_NS || root.local !== 'testSet') return [];

  const kids = (el, local) =>
    el.children.filter((c) => c.kind === 'element' && c.ns === VEFA_NS && c.local === local);

  const scopes = [];
  for (const assertEl of kids(root, 'assert')) {
    for (const s of kids(assertEl, 'scope')) {
      scopes.push(api.Xml.nodeStringValue(s).trim());
    }
  }

  const tests = [];
  let idx = 0;
  for (const testEl of kids(root, 'test')) {
    idx++;
    const expectSuccess = [];
    const expectError = [];
    for (const assertEl of kids(testEl, 'assert')) {
      for (const s of kids(assertEl, 'success')) expectSuccess.push(api.Xml.nodeStringValue(s).trim());
      for (const e of kids(assertEl, 'error')) expectError.push(api.Xml.nodeStringValue(e).trim());
    }
    const docEl = testEl.children.find((c) => c.kind === 'element' && c.ns !== VEFA_NS);
    if (!docEl) continue;
    tests.push({
      name: `${fileName}#${idx}`,
      document: api.Xml.serialize(docEl),
      expectSuccess,
      expectError,
      scopes,
    });
  }
  return tests;
}

/** Run one VEFA test against a compiled schematron, comparing scoped ids. */
function runVefaTest(api, compiled, test) {
  const doc = api.parseDocument(test.document);
  if (!doc.ok) {
    return { parseError: doc.errors[0].message, failures: [], problems: [] };
  }
  const result = api.validateSchematron(doc, compiled);
  if (!result.ok) {
    return { engineErrors: result.errors, failures: [], problems: [] };
  }
  const scoped = result.failedAsserts.filter((f) => {
    if (!f.id) return false;
    return test.scopes.some((s) => f.id === s || f.id.startsWith(s + '-') || s === f.id);
  });
  const fired = new Set(scoped.map((f) => f.id));
  const problems = [];
  for (const want of test.expectError) {
    let matched = fired.has(want);
    if (!matched && want.endsWith('*')) {
      const prefix = want.slice(0, -1);
      matched = Array.from(fired).some((id) => id.startsWith(prefix));
    }
    if (!matched) problems.push(`expected error '${want}' did not fire`);
  }
  for (const want of test.expectSuccess) {
    if (fired.has(want)) problems.push(`expected success '${want}' fired as failure`);
  }
  return { problems, fired: Array.from(fired), engineErrors: result.errors };
}

module.exports = {
  DATA,
  VEFA_NS,
  loadApi,
  compileEn16931,
  compileXRechnung,
  compileUblXsd,
  compileCiiXsd,
  xsdFiles,
  extractVefaTests,
  runVefaTest,
  loadFilesRecursive,
};
