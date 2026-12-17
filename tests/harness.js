'use strict';
/**
 * Minimal zero-dependency test harness.
 *
 * A test file exports:  module.exports = function (t) { ... }
 * and uses the `t` API below. Failures are collected; runner reports at end.
 */

const path = require('path');
const fs = require('fs');

class Harness {
  constructor(fileName) {
    this.fileName = fileName;
    this.tests = [];
    this.failures = [];
    this.passed = 0;
    this.onlyQueue = null;
  }

  test(name, fn) {
    this.tests.push({ name, fn });
  }

  // ---- assertions ----

  fail(msg) {
    const err = new Error(msg);
    err.isAssertion = true;
    throw err;
  }

  ok(value, msg) {
    if (!value) this.fail(msg || 'expected truthy value, got: ' + repr(value));
  }

  notOk(value, msg) {
    if (value) this.fail(msg || 'expected falsy value, got: ' + repr(value));
  }

  eq(actual, expected, msg) {
    if (actual !== expected) {
      this.fail(
        (msg || 'eq') + '\n  actual:   ' + repr(actual) + '\n  expected: ' + repr(expected)
      );
    }
  }

  notEq(a, b, msg) {
    if (a === b) this.fail((msg || 'notEq') + ' (both: ' + repr(a) + ')');
  }

  deepEq(actual, expected, msg) {
    const a = JSON.stringify(normalize(actual));
    const b = JSON.stringify(normalize(expected));
    if (a !== b) {
      this.fail((msg || 'deepEq') + '\n  actual:   ' + a + '\n  expected: ' + b);
    }
  }

  approx(actual, expected, epsilon, msg) {
    if (!(Math.abs(actual - expected) <= (epsilon || 1e-9))) {
      this.fail((msg || 'approx') + ` actual=${actual} expected=${expected}`);
    }
  }

  throws(fn, match, msg) {
    let threw = null;
    try {
      fn();
    } catch (e) {
      threw = e;
    }
    if (!threw) this.fail((msg || 'throws') + ': did not throw');
    if (match) {
      const s = String(threw.message || threw);
      if (!s.match(match)) {
        this.fail(
          (msg || 'throws') + `: message ${JSON.stringify(s)} does not match ${match}`
        );
      }
    }
    return threw;
  }

  matches(value, pattern, msg) {
    if (!String(value).match(pattern)) {
      this.fail((msg || 'matches') + `: ${JSON.stringify(String(value))} !~ ${pattern}`);
    }
  }

  // Domain helpers ---------------------------------------------------------

  okResult(result, msg) {
    if (!result || result.ok !== true) {
      const errs = result && result.errors
        ? result.errors.map((e) => e.message || String(e)).join('\n    ')
        : String(result);
      this.fail((msg || 'expected ok result') + '\n    errors:\n    ' + errs);
    }
  }

  failResult(result, msg) {
    if (!result || result.ok !== false) {
      this.fail(msg || 'expected non-ok result: ' + JSON.stringify(result).slice(0, 400));
    }
  }

  hasError(result, pattern, msg) {
    const errs = (result && result.errors) || [];
    const found = errs.find((e) => String(e.message || e).match(pattern));
    if (!found) {
      this.fail(
        (msg || 'expected error matching ' + pattern) +
          '\n    actual errors:\n    ' +
          errs.map((e) => String(e.message || e)).join('\n    ')
      );
    }
    return found;
  }
}

function repr(v) {
  if (typeof v === 'string') return JSON.stringify(v);
  try {
    return JSON.stringify(v);
  } catch (e) {
    return String(v);
  }
}

function normalize(v) {
  // Recursively convert Map/Set for JSON comparison; sort arrays of strings.
  if (v instanceof Map) {
    const o = {};
    for (const [k, val] of v) o[String(k)] = normalize(val);
    return o;
  }
  if (v instanceof Set) return Array.from(v).map(normalize).sort();
  if (Array.isArray(v)) return v.map(normalize);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) o[k] = normalize(v[k]);
    return o;
  }
  return v;
}

module.exports = { Harness };
