#!/usr/bin/env node
/**
 * Build script (zero dependencies, Node builtins only).
 *
 * Concatenates all files in src/ (alphabetical by filename, numeric prefixes
 * control order) into ONE self-contained JavaScript file:
 *
 *   dist/schematron-xsd-validator.js
 *
 * The output file defines exactly ONE global binding: a factory function
 * `SchematronXsdValidator`. Embedding hosts (browser, d8, embedded V8, CEF,
 * Node) evaluate the file once and then call the factory function exactly
 * once to obtain the API object. Repeated calls return the same instance.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const srcDir = path.join(root, 'src');
const distDir = path.join(root, 'dist');

const files = fs.readdirSync(srcDir).filter((f) => f.endsWith('.js')).sort();
if (files.length === 0) {
  console.error('build: no source files found in src/');
  process.exit(1);
}

const parts = [];
for (const f of files) {
  const text = fs.readFileSync(path.join(srcDir, f), 'utf8');
  parts.push(`// ==================== ${f} ====================\n${text}\n`);
}
const body = parts.join('\n');

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const banner = `/*!
 * schematronxsdjs v${pkg.version}
 * Pure JavaScript ISO Schematron + XSD validator with zero external dependencies.
 * Runs in any V8 environment (Node, d8, browsers, embedded V8).
 *
 * Usage: evaluate this file, then call the single global function
 * \`SchematronXsdValidator()\` exactly once; it returns the API object.
 *
 * Deterministic build: the output depends only on the sources (no
 * timestamps), so the sha256 attached to a release is reproducible.
 */
`;

const output = `${banner}var SchematronXsdValidator = (function () {
'use strict';
var NS = {};

${body}
var NS__api = NS.createApi();
var NS__factory = function SchematronXsdValidator() {
  // Intended to be called exactly once; memoized so repeated calls are safe.
  return NS__api;
};
return NS__factory;
})();
if (typeof module !== 'undefined' && module.exports) { module.exports = SchematronXsdValidator; }
`;

fs.mkdirSync(distDir, { recursive: true });
const outFile = path.join(distDir, 'schematron-xsd-validator.js');
fs.writeFileSync(outFile, output);

// Quick sanity check: load it in the current process and call the factory.
// eslint-disable-next-line no-eval
const loaded = require(outFile);
if (typeof loaded !== 'function') {
  console.error('build: output did not evaluate to a function');
  process.exit(1);
}
const api = loaded();
if (!api || typeof api.compileXsd !== 'function') {
  console.error('build: factory did not return an API object');
  process.exit(1);
}

const kb = (fs.statSync(outFile).size / 1024).toFixed(1);
console.log(`build: wrote ${outFile} (${kb} KiB) from ${files.length} source files`);
