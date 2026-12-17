#!/usr/bin/env node
'use strict';
/**
 * Zero-dependency test runner.
 *
 * Usage: node tests/runner.js [dir ...]
 * Default: runs tests/unit and tests/integration.
 *
 * Test files export a function taking the harness: module.exports = (t) => {...}
 * Files may also export `module.exports.slow = true` to be skipped when
 * QUICK=1 is set in the environment.
 */
const fs = require('fs');
const path = require('path');
const { Harness } = require('./harness');

const args = process.argv.slice(2);
const roots = args.length ? args : ['tests/unit', 'tests/integration'];
const quick = !!process.env.QUICK;
const filter = process.env.FILTER;

const rootDir = path.resolve(__dirname, '..');

function findTestFiles(dir, acc) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'data' || entry.name === 'fixtures') continue;
      findTestFiles(p, acc);
    } else if (entry.name.endsWith('.test.js')) {
      acc.push(p);
    }
  }
  return acc;
}

let files = [];
for (const r of roots) {
  const abs = path.isAbsolute(r) ? r : path.join(rootDir, r);
  if (fs.statSync(abs).isFile()) files.push(abs);
  else files.push(...findTestFiles(abs, []));
}
files.sort();

let totalPassed = 0;
let totalFailed = 0;
const failedNames = [];
const t0 = Date.now();

for (const file of files) {
  let mod;
  try {
    mod = require(file);
  } catch (e) {
    console.error(`LOAD ERROR ${file}\n  ${e.stack || e}`);
    totalFailed++;
    failedNames.push(file + ' (load error)');
    continue;
  }
  if (mod.slow && quick) {
    console.log(`SKIP  ${path.relative(rootDir, file)} (QUICK=1)`);
    continue;
  }
  const t = new Harness(path.relative(rootDir, file));
  const fn = typeof mod === 'function' ? mod : mod.main;
  fn(t);
  for (const test of t.tests) {
    if (filter && !test.name.includes(filter)) continue;
    try {
      test.fn(t);
      totalPassed++;
    } catch (e) {
      totalFailed++;
      const label = `${t.fileName} › ${test.name}`;
      failedNames.push(label);
      console.error(`FAIL  ${label}\n  ${e.isAssertion ? e.message : (e.stack || e)}\n`);
    }
  }
  if (!process.env.QUIET) {
    process.stdout.write(`done  ${t.fileName} (${t.tests.length} tests)\n`);
  }
}

const secs = ((Date.now() - t0) / 1000).toFixed(2);
console.log(`\n${totalPassed} passed, ${totalFailed} failed  (${secs}s)`);
if (totalFailed > 0) {
  console.log('Failed tests:');
  for (const n of failedNames) console.log('  - ' + n);
  process.exit(1);
}
