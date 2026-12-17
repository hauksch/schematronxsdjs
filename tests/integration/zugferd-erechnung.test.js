'use strict';
/**
 * ZUGFeRD / Factur-X and Austrian eRechnung (ebInterface) integration tests.
 *
 * - ZUGFeRD 2.x = CII XML embedded in a PDF; here we validate the CII part
 *   against the real D16B schema and the EN 16931 CII schematron, using the
 *   official ZUGFeRD 2.5.2 example files.
 * - eRechnung (Austria) = ebInterface XML; validated against the official
 *   ebInterface 6p0 XML Schema including valid and invalid samples.
 *
 * NOTE: needs the downloaded fixtures (npm run fetch-fixtures).
 */
const fs = require('fs');
const path = require('path');
const H = require('./helpers');

const ZUGFERD = path.join(H.DATA, 'zugferd');
const EBI = path.join(H.DATA, 'ebinterface', '6p0');

module.exports = function (t) {
  const api = H.loadApi();

  // ------------------------------------------------------------------
  // ZUGFeRD / Factur-X (CII)
  // ------------------------------------------------------------------
  if (fs.existsSync(ZUGFERD)) {
    const ciiXsd = H.compileCiiXsd(api);
    const sch = H.compileEn16931(api, 'cii');

    t.test('compiles EN16931 CII schematron for ZUGFeRD', () => {
      t.okResult(sch, 'CII schematron must compile');
    });

    const samples = fs.existsSync(ZUGFERD)
      ? fs.readdirSync(ZUGFERD).filter((f) => f.startsWith('ZF2-'))
      : [];

    t.test(`official ZUGFeRD samples validate against CII D16B XSD (${samples.length} files)`, () => {
      t.okResult(ciiXsd);
      const problems = [];
      for (const f of samples) {
        const parsed = api.parseDocument(fs.readFileSync(path.join(ZUGFERD, f), 'utf8'));
        if (!parsed.ok) {
          problems.push(`${f}: parse: ${parsed.errors[0].message}`);
          continue;
        }
        const r = api.validateXsd(parsed, ciiXsd);
        if (!r.valid) {
          problems.push(`${f}: ${r.errors[0].message} @ ${r.errors[0].path}`);
        }
      }
      t.eq(problems.length, 0, `ZUGFeRD XSD problems:\n  ${problems.join('\n  ')}`);
    });

    t.test('ZUGFeRD EN16931-profile samples pass EN16931 CII schematron', () => {
      t.okResult(sch);
      const problems = [];
      const checked = [];
      for (const f of samples) {
        // MINIMUM and BASIC-WL profiles do not conform to the EN16931
        // calculation rules (they are reduced profiles); only the EN16931
        // profile samples must be fully valid.
        const isEnProfile = f.includes('E0');
        const parsed = api.parseDocument(fs.readFileSync(path.join(ZUGFERD, f), 'utf8'));
        if (!parsed.ok) continue;
        const r = api.validateSchematron(parsed, sch);
        if (isEnProfile) {
          checked.push(f);
          if (!r.valid) {
            problems.push(`${f}: ${r.failedAsserts.map((a) => a.id).join(', ')}`);
          }
        }
      }
      t.ok(checked.length >= 2, `expected at least 2 EN16931-profile samples, got ${checked.length}`);
      t.eq(problems.length, 0, `ZUGFeRD schematron problems:\n  ${problems.join('\n  ')}`);
    });

    t.test('broken ZUGFeRD calculation rule is detected (BR-CO-10 etc.)', () => {
      const text = fs.readFileSync(path.join(ZUGFERD, 'ZF2-E05.xml'), 'utf8');
      const doc = api.parseDocument(text);
      const el = doc.doc.documentElement;
      // corrupt the invoice total: find ram:DuePayableAmount and change it
      const findDeep = (e, local) => {
        for (const c of e.children) {
          if (c.kind === 'element') {
            if (c.local === local) return c;
            const r = findDeep(c, local);
            if (r) return r;
          }
        }
        return null;
      };
      const total = findDeep(el, 'DuePayableAmount');
      t.ok(total, 'DuePayableAmount found');
      const textNode = total.children.find((c) => c.kind === 'text');
      const orig = textNode.value;
      textNode.value = (parseFloat(orig) + 100) + '';
      const r = api.validateSchematron(doc, sch);
      t.eq(r.valid, false, 'broken total must fail schematron');
      t.ok(
        r.failedAsserts.some((a) => /BR-CO-(10|15|16)/.test(a.id || '')),
        'expected BR-CO-xx, fired: ' + r.failedAsserts.map((a) => a.id).join(',')
      );
    });
  }

  // ------------------------------------------------------------------
  // eRechnung (Austria) - ebInterface
  // ------------------------------------------------------------------
  if (fs.existsSync(EBI)) {
    const files = {};
    for (const f of fs.readdirSync(EBI)) {
      files[f] = fs.readFileSync(path.join(EBI, f), 'utf8');
    }

    let compiled = null;
    t.test('compiles ebInterface 6p0 schema', () => {
      compiled = api.compileXsd({ files, entry: 'Invoice.xsd' });
      t.okResult(compiled, 'ebInterface schema must compile, errors: ' +
        (compiled.errors ? compiled.errors.map((e) => e.message).join('; ') : ''));
    });

    t.test('ebInterface valid samples validate', () => {
      const valid = ['sample_dokumentation.xml', 'sample_more_consistent.xml'];
      const problems = [];
      for (const f of valid) {
        const parsed = api.parseDocument(files[f]);
        if (!parsed.ok) {
          problems.push(`${f}: parse: ${parsed.errors[0].message}`);
          continue;
        }
        const r = api.validateXsd(parsed, compiled);
        if (!r.valid) {
          problems.push(`${f}: ${r.errors[0].message} @ ${r.errors[0].path}`);
        }
      }
      t.eq(problems.length, 0, `ebInterface problems:\n  ${problems.join('\n  ')}`);
    });

    t.test('ebInterface invalid sample is rejected', () => {
      const parsed = api.parseDocument(files['sample_ecosio_invalid.xml']);
      const r = api.validateXsd(parsed, compiled);
      t.eq(r.valid, false, 'invalid sample must fail, errors: ' + JSON.stringify(r.errors.slice(0, 2)));
    });
  }
};
