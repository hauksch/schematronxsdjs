'use strict';
/**
 * XRechnung 3.0 validation — self-contained example (XSD + Schematron).
 *
 * Validates one specific guideline version, pinned by its
 * cbc:CustomizationID:
 *
 *   urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0
 *
 * The official KoSIT schematron (BR-DE-* rules) and the OASIS UBL 2.1 XSD
 * tree (14 files, transitive imports from UBL-Invoice-2.1.xsd) are cached
 * in advance in ./xrechnung-3.0/xrechnung-3.0.2.cache.json — no network
 * access and no `npm run fetch-fixtures` required.
 *
 * Usage:
 *   node examples/xrechnung-3.0.js [invoice.xml]
 *
 * Without an argument the bundled sample invoice is validated. Regenerate
 * the cache for future KoSIT versions with: node tools/cache-xrechnung-schematron.js
 */
const fs = require('fs');
const path = require('path');

const api = require('../dist/schematron-xsd-validator.js')();

const here = path.join(__dirname, 'xrechnung-3.0');
const cache = JSON.parse(
  fs.readFileSync(path.join(here, 'xrechnung-3.0.2.cache.json'), 'utf8')
);
const invoiceFile = process.argv[2] || path.join(here, 'sample-invoice.xml');

// --- 1. parse ---------------------------------------------------------------
const parsed = api.parseDocument(fs.readFileSync(invoiceFile, 'utf8'));
if (!parsed.ok) {
  console.error('NOT WELL-FORMED:', parsed.errors[0].message);
  process.exit(1);
}

// --- 2. pin the guideline version ------------------------------------------
const invoice = parsed.doc.documentElement;
const customization = invoice.children.find(
  (c) => c.kind === 'element' && c.local === 'CustomizationID'
);
const actual = customization ? api.Xml.nodeStringValue(customization).trim() : '(missing)';
const expected = cache.target.customizationId;
if (actual !== expected) {
  console.error('WRONG XRECHNUNG VERSION for this example:');
  console.error('  document declares:', actual);
  console.error('  example validates: ', expected);
  console.error('  (validate the document against the schematron of its own version)');
  process.exit(1);
}

let ok = true;

// --- 3. XSD validation -------------------------------------------------------
const xsd = api.compileXsd({
  files: cache.xsd.files,
  entry: cache.xsd.entry,
});
if (!xsd.ok) {
  console.error('XSD COMPILE FAILED:', xsd.errors.map((e) => e.message));
  process.exit(1);
}
const xsdResult = api.validateXsd(parsed, xsd);
if (xsdResult.valid) {
  console.log('XSD:         VALID (OASIS UBL 2.1, ' + Object.keys(cache.xsd.files).length + ' schemas)');
} else {
  ok = false;
  console.log('XSD:         INVALID');
  for (const e of xsdResult.errors.slice(0, 10)) {
    console.log(`  ${e.path || '?'}: ${e.message}`);
  }
}

// --- 4. schematron validation ------------------------------------------------
const sch = api.compileSchematron(cache.schematron.main, {
  files: cache.schematron.files,
  baseUri: cache.schematron.baseUri,
  injectLets: cache.schematron.injectLets,
});
if (!sch.ok) {
  console.error('SCHEMATRON COMPILE FAILED:', sch.errors.map((e) => e.message));
  process.exit(1);
}
const r = api.validateSchematron(parsed, sch);

if (r.failedAsserts.length === 0) {
  console.log('Schematron:  VALID — no business rule violations');
} else {
  ok = false;
  console.log(`Schematron:  INVALID — ${r.failedAsserts.length} business rule violation(s):`);
  for (const a of r.failedAsserts) {
    const role = a.role ? ` [${a.role}]` : '';
    console.log(`  ${a.id}${role} ${a.location}`);
    console.log(`    ${a.text.replace(/\s+/g, ' ').trim()}`);
  }
}

console.log('RESULT:     ', ok ? 'VALID' : 'INVALID');
process.exit(ok ? 0 : 1);
