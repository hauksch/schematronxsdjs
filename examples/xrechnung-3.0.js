'use strict';
/**
 * XRechnung 3.0 validation — self-contained example.
 *
 * Validates one specific guideline version, pinned by its
 * cbc:CustomizationID:
 *
 *   urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0
 *
 * The official KoSIT schematron (BR-DE-* rules) is cached in advance in
 * ./xrechnung-3.0/schematron-xrechnung-3.0.2.json — no network access and
 * no `npm run fetch-fixtures` required. The cache holds the schematron
 * sources, the <sch:include> it pulls in, and the XR-* build-time variables
 * extracted from the compiled XSLT that KoSIT ships next to the .sch.
 *
 * Usage:
 *   node examples/xrechnung-3.0.js [invoice.xml]
 *
 * Without an argument the bundled sample invoice is validated. Regenerate
 * the cache for future KoSIT versions with: node tools/cache-xrechnung-schematron.js
 *
 * Scope: business rules (Schematron) only. Schema (XSD) validation needs the
 * UBL 2.1 schema files — see tests/integration/real-xsd.test.js for that.
 */
const fs = require('fs');
const path = require('path');

const api = require('../dist/schematron-xsd-validator.js')();

const here = path.join(__dirname, 'xrechnung-3.0');
const cache = JSON.parse(
  fs.readFileSync(path.join(here, 'schematron-xrechnung-3.0.2.json'), 'utf8')
);
const invoiceFile = process.argv[2] || path.join(here, 'sample-invoice.xml');

// --- 1. parse ---------------------------------------------------------------
const parsed = api.parseDocument(fs.readFileSync(invoiceFile, 'utf8'));
if (!parsed.ok) {
  console.error('NOT WELL-FORMED:', parsed.errors[0].message);
  process.exit(1);
}

// --- 2. pin the guideline version ------------------------------------------
// A schematron is only meaningful for the XRechnung version it was written
// for. KoSIT's validator therefore routes documents by CustomizationID
// ("scenario matching"); this example does the same against its pinned ID.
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

// --- 3. compile the cached schematron ---------------------------------------
const sch = api.compileSchematron(cache.schematron, {
  files: cache.files,        // <sch:include href="../common.sch"/>
  baseUri: cache.baseUri,
  injectLets: cache.injectLets, // XR-* build-time variables from the KoSIT build
});
if (!sch.ok) {
  console.error('SCHEMATRON COMPILE FAILED:', sch.errors.map((e) => e.message));
  process.exit(1);
}

// --- 4. validate -------------------------------------------------------------
const r = api.validateSchematron(parsed, sch);

console.log('XRechnung 3.0 —', cache.target.standard, `(${path.basename(invoiceFile)})`);
if (r.failedAsserts.length === 0) {
  console.log('VALID — no business rule violations');
} else {
  console.log(`INVALID — ${r.failedAsserts.length} business rule violation(s):`);
  for (const a of r.failedAsserts) {
    const role = a.role ? ` [${a.role}]` : '';
    console.log(`  ${a.id}${role} ${a.location}`);
    console.log(`    ${a.text.replace(/\s+/g, ' ').trim()}`);
  }
}
process.exit(r.failedAsserts.length === 0 ? 0 : 1);
