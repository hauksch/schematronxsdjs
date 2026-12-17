'use strict';
/**
 * Runs the complete EN 16931 conformance test suites (VEFA format) from the
 * ConnectingEurope/eInvoicing-EN16931 repository against our Schematron
 * engine: UBL invoice + credit note unit tests and the CII test sets.
 * Several hundred test cases with per-rule expected outcomes.
 *
 * NOTE: this test needs the downloaded fixtures (npm run fetch-fixtures).
 */
const fs = require('fs');
const path = require('path');
const H = require('./helpers');

const TEST_DIRS = [
  { dir: path.join(H.DATA, 'en16931', 'test', 'Invoice-unit-UBL'), flavor: 'ubl' },
  { dir: path.join(H.DATA, 'en16931', 'test', 'CreditNote-unit-UBL'), flavor: 'ubl' },
  { dir: path.join(H.DATA, 'en16931', 'test', 'cii'), flavor: 'cii' },
];

module.exports = function (t) {
  if (!fs.existsSync(path.join(H.DATA, 'en16931'))) {
    console.log('SKIP en16931 conformance (fixtures missing - run npm run fetch-fixtures)');
    return;
  }

  const api = H.loadApi();

  for (const { dir, flavor } of TEST_DIRS) {
    if (!fs.existsSync(dir)) continue;
    const compiled = H.compileEn16931(api, flavor);
    if (!compiled.ok) {
      t.failResult(compiled, `EN16931 ${flavor} schematron must compile`);
      continue;
    }

    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.xml')).sort();
    let total = 0;
    const failures = [];

    t.test(`EN16931 ${flavor}: conformance suite (${files.length} testSets)`, () => {
      const t0 = Date.now();
      for (const f of files) {
        const xmlText = fs.readFileSync(path.join(dir, f), 'utf8');
        let tests;
        try {
          tests = H.extractVefaTests(xmlText, f);
        } catch (e) {
          failures.push(`${f}: ${e.message}`);
          continue;
        }
        for (const test of tests) {
          total++;
          const r = H.runVefaTest(api, compiled, test);
          if (r.parseError) {
            failures.push(`${test.name}: embedded document failed to parse: ${r.parseError}`);
          } else if (r.engineErrors && r.engineErrors.length > 0) {
            failures.push(`${test.name}: engine errors: ${r.engineErrors[0].message}`);
          } else if (r.problems && r.problems.length > 0) {
            failures.push(`${test.name}: ${r.problems.join('; ')}`);
          }
        }
      }
      const secs = ((Date.now() - t0) / 1000).toFixed(1);
      if (flavor === 'ubl') t.ok(total > 100, `expected a substantial number of test cases, got ${total}`);
      t.eq(failures.length, 0, `${total} conformance tests in ${secs}s, failures:\n  ${failures.slice(0, 200).join('\n  ')}`);
    });
  }
};
