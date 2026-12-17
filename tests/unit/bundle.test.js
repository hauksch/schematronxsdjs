'use strict';
/**
 * Bundle contract tests: the dist file must be a single self-contained file
 * that defines exactly one global factory function, works in a bare V8
 * sandbox (no Node globals), and must not reference forbidden host APIs.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const distPath = path.join(__dirname, '..', '..', 'dist', 'schematron-xsd-validator.js');
const code = fs.readFileSync(distPath, 'utf8');

module.exports = function (t) {
  t.test('dist file exists and is a single file', () => {
    t.ok(code.length > 10000, 'bundle has substance');
    t.notOk(code.includes('require('), 'no require() calls');
  });

  t.test('no forbidden host references', () => {
    // strip comments first so doc text like "XML document." doesn't match
    const stripped = code
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    const forbidden = [
      /\brequire\s*\(/,
      /\bprocess\./,
      /\bBuffer\./,
      /\bwindow\./,
      /\bdocument\./,
      /\bfetch\s*\(/,
      /\bimport\s*\(/,
      /\bfs\./,
      /\bTextDecoder\b/,
      /\bDOMParser\b/,
    ];
    for (const f of forbidden) {
      t.notOk(f.test(stripped), `forbidden pattern ${f} found in dist bundle`);
    }
  });

  t.test('defines exactly the expected globals in a bare V8 sandbox', () => {
    const sandbox = { console: { log() {}, error() {} } };
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, { filename: 'schematron-xsd-validator.js' });
    const globalNames = Object.keys(sandbox).filter((k) => !['console'].includes(k));
    t.eq(JSON.stringify(globalNames), JSON.stringify(['SchematronXsdValidator']));
    t.eq(typeof sandbox.SchematronXsdValidator, 'function');
  });

  t.test('factory works in a bare V8 sandbox (no Node globals)', () => {
    const sandbox = {};
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, { filename: 'bundle.js' });
    const api = sandbox.SchematronXsdValidator();
    t.eq(typeof api.compileXsd, 'function');
    t.eq(typeof api.compileSchematron, 'function');
    t.ok(api.version, 'version present');

    // round trip in the sandbox
    const c = api.compileSchematron(
      `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
        <sch:pattern><sch:rule context="/r">
          <sch:assert test="a" id="R1">needs a</sch:assert>
        </sch:rule></sch:pattern>
      </sch:schema>`
    );
    t.eq(c.ok, true);
    const doc = api.parseDocument('<r/>');
    const r = api.validateSchematron(doc, c);
    t.eq(r.valid, false);
    t.eq(r.failedAsserts[0].id, 'R1');
  });

  t.test('factory is memoized: repeated calls return the same API object', () => {
    const sandbox = {};
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, { filename: 'bundle.js' });
    const a1 = sandbox.SchematronXsdValidator();
    const a2 = sandbox.SchematronXsdValidator();
    t.ok(a1 === a2, 'same instance');
  });

  t.test('works as a CommonJS module too', () => {
    const factory = require(distPath);
    t.eq(typeof factory, 'function');
    const api = factory();
    t.ok(api.parseDocument('<x/>').ok);
  });

  t.test('validates XSD end-to-end from the bundle', () => {
    const sandbox = {};
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, { filename: 'bundle.js' });
    const api = sandbox.SchematronXsdValidator();
    const schema =
      '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:t" elementFormDefault="qualified">' +
      '<xs:element name="E" type="xs:int"/></xs:schema>';
    const c = api.compileXsd(schema);
    t.eq(c.ok, true);
    const good = api.validateXsd(api.parseDocument('<E xmlns="urn:t">5</E>'), c);
    t.eq(good.valid, true);
    const bad = api.validateXsd(api.parseDocument('<E xmlns="urn:t">nope</E>'), c);
    t.eq(bad.valid, false);
  });
};
