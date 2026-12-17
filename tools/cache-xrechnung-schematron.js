#!/usr/bin/env node
'use strict';
/**
 * Regenerates examples/xrechnung-3.0/schematron-xrechnung-3.0.2.json —
 * the self-contained schematron cache used by examples/xrechnung-3.0.js.
 *
 * The cache contains everything needed to validate XRechnung 3.0 documents
 * against the official KoSIT BR-DE rules WITHOUT downloading anything:
 *   - the schematron sources (main file + the common.sch it includes)
 *   - the build-time variables (XR-*) extracted from the compiled XSLT that
 *     ships alongside the .sch in the KoSIT schematron package
 *
 * Prerequisite: `npm run fetch-fixtures` (reads tests/data/xrechnung-schematron).
 * Usage: node tools/cache-xrechnung-schematron.js
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const schRoot = path.join(root, 'tests', 'data', 'xrechnung-schematron', 'schematron');
const outFile = path.join(root, 'examples', 'xrechnung-3.0', 'schematron-xrechnung-3.0.2.json');

const TARGET = 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0';

// depth-tracked scan for stylesheet-level xsl:variable elements (depth 1)
// with a select attribute — function-body variables must NOT be picked up
function topLevelVariables(xsl) {
  const tagRe = /<(\/?)(xsl:[a-z-]+)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  const unescape = (s) =>
    s.replace(/[\t\n ]+/g, ' ')
      .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
  const out = {};
  let depth = 0;
  let m;
  while ((m = tagRe.exec(xsl))) {
    const [, closing, name, rawAttrs] = m;
    const selfClosing = /\/>$/.test(m[0]);
    if (closing) {
      depth--;
      continue;
    }
    if (depth === 1 && name === 'xsl:variable') {
      const nameM = /name="([^"]+)"/.exec(rawAttrs);
      const selM = /select="([^"]+)"/.exec(rawAttrs);
      if (nameM && selM) out[nameM[1]] = unescape(selM[1]);
    }
    if (!selfClosing) depth++;
  }
  return out;
}

function main() {
  const mainSch = path.join(schRoot, 'ubl', 'XRechnung-UBL-validation.sch');
  const commonSch = path.join(schRoot, 'common.sch');
  const xsl = path.join(schRoot, 'ubl', 'XRechnung-UBL-validation.xsl');
  const license = path.join(root, 'tests', 'data', 'xrechnung-schematron', 'LICENSE');
  for (const f of [mainSch, commonSch, xsl]) {
    if (!fs.existsSync(f)) {
      console.error(`missing ${f} - run: npm run fetch-fixtures`);
      process.exit(1);
    }
  }

  const cache = {
    $comment:
      'Pre-baked schematron cache for XRechnung 3.0 (UBL syntax). Generated ' +
      'by tools/cache-xrechnung-schematron.js from the KoSIT ' +
      'xrechnung-3.0.2-schematron-2.6.0 package. Validated documents must ' +
      'declare exactly this guideline in cbc:CustomizationID: ' + TARGET,
    target: {
      standard: 'XRechnung 3.0.2',
      syntax: 'UBL 2.1 (Invoice / CreditNote)',
      customizationId: TARGET,
    },
    source: {
      artifact: 'de/xeinkauf/xrechnung-3.0.2-schematron version 2.6.0 (KoSIT)',
      license: 'Apache-2.0 (see tests/data/xrechnung-schematron/LICENSE after npm run fetch-fixtures)',
      ruleIds: 'BR-DE-*, PEPPOL-EN16931-*, EN16931-*',
    },
    baseUri: 'schematron/ubl/XRechnung-UBL-validation.sch',
    files: {
      // resolved from <sch:include href="../common.sch"/> in the main file
      'schematron/common.sch': fs.readFileSync(commonSch, 'utf8'),
    },
    schematron: fs.readFileSync(mainSch, 'utf8'),
    injectLets: topLevelVariables(fs.readFileSync(xsl, 'utf8')),
  };
  if (license && fs.existsSync(license)) {
    cache.source.licenseText = fs.readFileSync(license, 'utf8');
  }

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(cache, null, 2) + '\n');
  const kb = (fs.statSync(outFile).size / 1024).toFixed(1);
  console.log(`wrote ${path.relative(root, outFile)} (${kb} KiB), ` +
    `${Object.keys(cache.injectLets).length} injected variables`);
}

main();
