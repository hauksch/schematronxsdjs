'use strict';
/**
 * Example: validate an invoice file against XSD + Schematron.
 *
 *   node examples/validate-xrechnung.js <invoice.xml>
 *
 * Without arguments it validates the bundled XRechnung sample fixture.
 */
const fs = require('fs');
const path = require('path');

const api = require('../dist/schematron-xsd-validator.js')();

const file = process.argv[2] || path.join(__dirname, '..', 'tests', 'fixtures', 'xrechnung', 'xrechnung-ubl-valid.xml');
const xml = fs.readFileSync(file, 'utf8');

// --- 1. parse -------------------------------------------------------------
const parsed = api.parseDocument(xml);
if (!parsed.ok) {
  console.error('NOT WELL-FORMED:', parsed.errors[0].message);
  process.exit(1);
}

// --- 2. XSD (requires fixtures: npm run fetch-fixtures) --------------------
const dataDir = path.join(__dirname, '..', 'tests', 'data');
let xsd = null;
if (fs.existsSync(dataDir)) {
  const files = {};
  const walk = (dir, prefix) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, prefix + e.name + '/');
      else if (e.name.endsWith('.xsd')) files[prefix + e.name] = fs.readFileSync(p, 'utf8');
    }
  };
  walk(path.join(dataDir, 'xrechnung', 'resources', 'ubl', '2.1', 'xsd'), 'xsd/');
  xsd = api.compileXsd({ files, entry: 'xsd/maindoc/UBL-Invoice-2.1.xsd' });
}

// --- 3. schematron ---------------------------------------------------------
let sch = null;
const schFile = path.join(dataDir, 'xrechnung-schematron', 'schematron', 'ubl', 'XRechnung-UBL-validation.sch');
const xslFile = path.join(dataDir, 'xrechnung-schematron', 'schematron', 'ubl', 'XRechnung-UBL-validation.xsl');
if (fs.existsSync(schFile)) {
  const files = {
    'schematron/ubl/XRechnung-UBL-validation.sch': fs.readFileSync(schFile, 'utf8'),
    'schematron/cii/XRechnung-CII-validation.sch': fs.readFileSync(
      path.join(dataDir, 'xrechnung-schematron', 'schematron', 'cii', 'XRechnung-CII-validation.sch'), 'utf8'),
    'schematron/common.sch': fs.readFileSync(
      path.join(dataDir, 'xrechnung-schematron', 'schematron', 'common.sch'), 'utf8'),
  };
  // extract build-time variables from the compiled XSLT
  const xsl = fs.readFileSync(xslFile, 'utf8');
  const injectLets = {};
  const tagRe = /<(\/?)(xsl:[a-z-]+)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let depth = 0;
  let m;
  while ((m = tagRe.exec(xsl))) {
    const [full, closing, name, rawAttrs] = m;
    const selfClosing = /\/>$/.test(full);
    if (closing) {
      depth--;
    } else {
      if (depth === 1 && name === 'xsl:variable') {
        const nameM = /name="([^"]+)"/.exec(rawAttrs);
        const selM = /select="([^"]+)"/.exec(rawAttrs);
        if (nameM && selM) {
          injectLets[nameM[1]] = selM[1].replace(/[\t\n ]+/g, ' ')
            .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
        }
      }
      if (!selfClosing) depth++;
    }
  }
  sch = api.compileSchematron(files['schematron/ubl/XRechnung-UBL-validation.sch'], {
    files,
    baseUri: 'schematron/ubl/XRechnung-UBL-validation.sch',
    injectLets,
  });
}

// --- 4. validate ------------------------------------------------------------
let ok = true;
if (xsd && xsd.ok) {
  const r = api.validateXsd(parsed, xsd);
  console.log('XSD:        ', r.valid ? 'VALID' : 'INVALID');
  for (const e of r.errors.slice(0, 10)) console.log(`  ${e.path || '?'}: ${e.message}`);
  ok = ok && r.valid;
}
if (sch && sch.ok) {
  const r = api.validateSchematron(parsed, sch);
  console.log('Schematron: ', r.valid ? 'VALID' : `INVALID (${r.failedAsserts.length} failed asserts)`);
  for (const a of r.failedAsserts.slice(0, 20)) {
    console.log(`  [${a.id || '-'}]${a.role ? ' (' + a.role + ')' : ''} ${a.location}: ${a.text.replace(/\s+/g, ' ').slice(0, 140)}`);
  }
  ok = ok && r.valid;
}
if (!xsd && !sch) {
  console.error('No schemas found - run: npm run fetch-fixtures');
  process.exit(2);
}
console.log('RESULT:     ', ok ? 'VALID' : 'INVALID');
process.exit(ok ? 0 : 1);
