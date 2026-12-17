#!/usr/bin/env node
'use strict';
/**
 * Embedding-contract check, runnable outside the test suite (CI job `embed`).
 * Evaluates the built bundle in an EMPTY V8 sandbox (no Node globals beyond
 * the ones this check itself provides), verifies the single-global contract,
 * and runs a small validation end-to-end inside that sandbox.
 */
const vm = require('vm');
const fs = require('fs');
const path = require('path');

const bundle = fs.readFileSync(
  path.join(__dirname, '..', 'dist', 'schematron-xsd-validator.js'),
  'utf8'
);

const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(bundle, sandbox, { filename: 'schematron-xsd-validator.js' });

const globals = Object.keys(sandbox);
if (JSON.stringify(globals) !== JSON.stringify(['SchematronXsdValidator'])) {
  console.error('FAIL: unexpected globals:', globals);
  process.exit(1);
}
if (typeof sandbox.SchematronXsdValidator !== 'function') {
  console.error('FAIL: global is not a function');
  process.exit(1);
}

// called once -> API object; call twice -> same object (memoized)
const api = sandbox.SchematronXsdValidator();
if (api !== sandbox.SchematronXsdValidator()) {
  console.error('FAIL: factory is not memoized');
  process.exit(1);
}

const schText =
  "<sch:schema xmlns:sch='http://purl.oclc.org/dsdl/schematron'>" +
  "<sch:pattern><sch:rule context='/r'>" +
  "<sch:assert test='a' id='R1'>needs a</sch:assert>" +
  '</sch:rule></sch:pattern></sch:schema>';
const sch = api.compileSchematron(schText);
if (!sch.ok) {
  console.error('FAIL: schematron did not compile:', sch.errors);
  process.exit(1);
}
const r = api.validateSchematron(api.parseDocument('<r/>'), sch);
if (r.valid !== false || !r.failedAsserts.some((a) => a.id === 'R1')) {
  console.error('FAIL: R1 not detected in sandbox');
  process.exit(1);
}

console.log('sandbox embedding contract OK');
