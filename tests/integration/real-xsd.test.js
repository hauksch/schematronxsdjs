'use strict';
/**
 * XSD validation against the REAL UBL 2.1 and CII D16B schemas shipped with
 * the KoSIT XRechnung validator configuration, plus the real schematrons.
 *
 * NOTE: needs the downloaded fixtures (npm run fetch-fixtures).
 */
const fs = require('fs');
const path = require('path');
const H = require('./helpers');

const EXAMPLES_UBL = path.join(H.DATA, 'en16931', 'ubl', 'examples');
const EXAMPLES_CII = path.join(H.DATA, 'en16931', 'cii', 'examples');

function listXml(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.xml')).sort();
}

module.exports = function (t) {
  if (!fs.existsSync(path.join(H.DATA, 'xrechnung'))) {
    console.log('SKIP real-xsd tests (fixtures missing - run npm run fetch-fixtures)');
    return;
  }

  const api = H.loadApi();

  t.test('compiles the complete UBL 2.1 schema tree', () => {
    const t0 = Date.now();
    const compiled = H.compileUblXsd(api);
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    t.okResult(compiled, `UBL XSD tree must compile (${secs}s)`);
  });

  t.test('compiles the complete CII D16B schema tree', () => {
    const compiled = H.compileCiiXsd(api);
    t.okResult(compiled, 'CII XSD tree must compile');
  });

  t.test('EN16931 example invoices validate against UBL 2.1 XSD', () => {
    const compiled = H.compileUblXsd(api);
    t.okResult(compiled);
    const problems = [];
    const count = { valid: 0, invalid: 0 };
    for (const f of listXml(EXAMPLES_UBL)) {
      const doc = api.parseDocument(fs.readFileSync(path.join(EXAMPLES_UBL, f), 'utf8'));
      if (!doc.ok) {
        problems.push(`${f}: parse error ${doc.errors[0].message}`);
        continue;
      }
      const r = api.validateXsd(doc, compiled);
      if (r.valid) count.valid++;
      else {
        count.invalid++;
        problems.push(`${f}: ${r.errors[0].message} at ${r.errors[0].path}`);
      }
    }
    t.ok(count.valid >= 5, `expected several valid UBL examples, got ${JSON.stringify(count)}`);
    t.eq(problems.length, 0, `UBL XSD validation problems:\n  ${problems.join('\n  ')}`);
  });

  t.test('EN16931 CII examples validate against CII D16B XSD', () => {
    const compiled = H.compileCiiXsd(api);
    t.okResult(compiled);
    const problems = [];
    const count = { valid: 0, invalid: 0 };
    for (const f of listXml(EXAMPLES_CII)) {
      const doc = api.parseDocument(fs.readFileSync(path.join(EXAMPLES_CII, f), 'utf8'));
      if (!doc.ok) {
        problems.push(`${f}: parse error ${doc.errors[0].message}`);
        continue;
      }
      const r = api.validateXsd(doc, compiled);
      if (r.valid) count.valid++;
      else {
        count.invalid++;
        problems.push(`${f}: ${r.errors[0].message} at ${r.errors[0].path}`);
      }
    }
    t.ok(count.valid >= 5, `expected several valid CII examples, got ${JSON.stringify(count)}`);
    t.eq(problems.length, 0, `CII XSD validation problems:\n  ${problems.join('\n  ')}`);
  });

  t.test('XSD catches mutations in UBL invoices', () => {
    const compiled = H.compileUblXsd(api);
    t.okResult(compiled);
    const base = path.join(EXAMPLES_UBL, 'ubl-tc434-example1.xml');
    const doc0 = api.parseDocument(fs.readFileSync(base, 'utf8'));
    const r0 = api.validateXsd(doc0, compiled);
    t.eq(r0.valid, true, 'base example must be valid, errors: ' + JSON.stringify(r0.errors.slice(0, 3)));

    const mutators = [
      {
        name: 'remove mandatory cbc:ID',
        fn: (doc) => {
          const id = doc.children.find((c) => c.kind === 'element' && c.local === 'ID');
          if (id) doc.children.splice(doc.children.indexOf(id), 1);
        },
      },
      {
        name: 'invalid date',
        fn: (doc) => {
          const d = doc.children.find((c) => c.kind === 'element' && c.local === 'IssueDate');
          if (d) {
            const t = d.children.find((c) => c.kind === 'text');
            if (t) t.value = '2024-13-45';
          }
        },
      },
      {
        name: 'text where amount expected',
        fn: (doc) => {
          const find = (el) => {
            for (const c of el.children) {
              if (c.kind === 'element') {
                if (c.local === 'PayableAmount') return c;
                const r = find(c);
                if (r) return r;
              }
            }
            return null;
          };
          const payable = find(doc);
          if (payable) {
            const tt = payable.children.find((c) => c.kind === 'text');
            if (tt) tt.value = 'not-a-number';
          }
        },
      },
    ];
    for (const { name, fn } of mutators) {
      const doc = api.parseDocument(fs.readFileSync(base, 'utf8'));
      fn(doc.doc.documentElement);
      const r = api.validateXsd(doc, compiled);
      t.eq(r.valid, false, `mutation '${name}' must fail XSD validation`);
    }
  });

  t.test('performance: full pipeline under a few seconds per document', () => {
    const xsd = H.compileUblXsd(api);
    const sch = H.compileEn16931(api, 'ubl');
    const file = path.join(EXAMPLES_UBL, 'ubl-tc434-example1.xml');
    const text = fs.readFileSync(file, 'utf8');
    const t0 = Date.now();
    for (let i = 0; i < 5; i++) {
      const doc = api.parseDocument(text);
      api.validateXsd(doc, xsd);
      api.validateSchematron(doc, sch);
    }
    const perDoc = (Date.now() - t0) / 5;
    t.ok(perDoc < 5000, `full validation took ${perDoc.toFixed(0)}ms per document (limit 5000ms)`);
  });
};
