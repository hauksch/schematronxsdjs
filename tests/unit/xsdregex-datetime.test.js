'use strict';
const api = require('../../dist/schematron-xsd-validator.js')();

module.exports = function (t) {
  // ------------------------------------------------------------------
  // XSD pattern anchoring (implicit full match)
  // ------------------------------------------------------------------
  t.test('patterns are implicitly anchored', () => {
    const re = api.XsdRegex.compile('[0-9]{8}', {});
    t.eq(re.test('20240115'), true);
    t.eq(re.test('x20240115x'), false);
    t.eq(re.test('2024'), false);
    t.eq(re.test('202401151'), false);
  });

  t.test('alternation is fully anchored', () => {
    const re = api.XsdRegex.compile('[0-9]{4}-[0-9]{2}|[0-9]{4}', {});
    t.eq(re.test('2024-01'), true);
    t.eq(re.test('2024'), true);
    t.eq(re.test('2024-1'), false);
  });

  t.test('literal braces and dots', () => {
    const re = api.XsdRegex.compile('[^.]+\\.{2}', {});
    t.eq(re.test('a..b'), false);
    t.eq(re.test('a..'), true);
    const re2 = api.XsdRegex.compile('a{1}', {});
    t.eq(re2.test('a'), true); // {1} is a quantifier
    t.eq(re2.test('a{1}'), false);
  });

  t.test('\\i \\c name classes', () => {
    // \i = NameStartChar (no digits), \c = NameChar
    const re = api.XsdRegex.compile('[\\i]+', {});
    t.eq(re.test('abc_X'), true);
    t.eq(re.test('abc_1'), false); // digits are not NameStartChar
    t.eq(re.test('a b'), false);
    t.eq(re.test('x:y'), true);
    const rec = api.XsdRegex.compile('_[\\c]+', {});
    t.eq(rec.test('_a-b.1'), true);
    t.eq(rec.test('_a b'), false);
  });

  t.test('unicode categories and blocks', () => {
    const re = api.XsdRegex.compile('\\p{L}+', {});
    t.eq(re.test('äöü'), true);
    t.eq(re.test('123'), false);
    const reBlock = api.XsdRegex.compile('[\\p{IsBasicLatin}\\p{IsLatin-1Supplement}]+', {});
    t.eq(reBlock.test('abcä'), true);
    t.eq(reBlock.test('ж'), false);
    const script = api.XsdRegex.compile('\\p{IsCyrillic}', {});
    t.eq(script.test('ж'), true);
  });

  t.test('fn:matches is unanchored vs pattern anchored', () => {
    const reM = api.XsdRegex.compile('abc', { anchored: false });
    t.eq(reM.test('xxabcxx'), true);
    const reP = api.XsdRegex.compile('abc', { anchored: true });
    t.eq(reP.test('xxabcxx'), false);
  });

  t.test('flags i, s, x, q', () => {
    t.eq(api.XsdRegex.compile('abc', { anchored: false, flags: 'i' }).test('ABC'), true);
    t.eq(
      api.XsdRegex.compile('a.b', { anchored: false, flags: 's' }).test('a\nb'),
      true
    );
    t.eq(
      api.XsdRegex.compile('a b c', { anchored: true, flags: 'x' }).test('abc'),
      true
    );
    const q = api.XsdRegex.compile('a(b)', { anchored: false, flags: 'q' });
    t.eq(q.test('a(b)'), true);
    t.eq(q.test('ab'), false);
  });

  t.test('invalid patterns throw', () => {
    t.throws(() => api.XsdRegex.compile('[a', {}), /pattern/i);
    t.throws(() => api.XsdRegex.compile('a(b', {}), /pattern/i);
  });

  // ------------------------------------------------------------------
  // Dates & times
  // ------------------------------------------------------------------
  const D = api.DateTime;

  t.test('valid dates', () => {
    t.ok(D.isValid('date', '2024-01-31'));
    t.ok(D.isValid('date', '2024-02-29')); // leap year
    t.ok(D.isValid('date', '2023-02-28'));
    t.ok(D.isValid('date', '2000-02-29'));
    t.ok(D.isValid('date', '-0500-01-01'));
    t.ok(D.isValid('date', '2024-01-15Z'));
    t.ok(D.isValid('date', '2024-01-15+05:30'));
  });

  t.test('invalid dates', () => {
    t.notOk(D.isValid('date', '2023-02-29'));
    t.notOk(D.isValid('date', '1900-02-29'));
    t.notOk(D.isValid('date', '2024-13-01'));
    t.notOk(D.isValid('date', '2024-00-01'));
    t.notOk(D.isValid('date', '2024-01-00'));
    t.notOk(D.isValid('date', '2024-01-32'));
    t.notOk(D.isValid('date', '2024-4-5'));
    t.notOk(D.isValid('date', '20240115'));
    t.notOk(D.isValid('date', '2024-01-15+24:00'));
    t.notOk(D.isValid('date', '2024-01-15+05:60'));
  });

  t.test('dateTime validation', () => {
    t.ok(D.isValid('dateTime', '2024-01-15T10:30:00'));
    t.ok(D.isValid('dateTime', '2024-01-15T10:30:00.123Z'));
    t.ok(D.isValid('dateTime', '2024-01-15T24:00:00')); // end of day
    t.ok(D.isValid('dateTime', '-2024-01-15T00:00:00-11:00'));
    t.notOk(D.isValid('dateTime', '2024-01-15T24:00:01'));
    t.notOk(D.isValid('dateTime', '2024-01-15T10:60:00'));
    t.notOk(D.isValid('dateTime', '2024-01-15T10:30:60'));
    t.notOk(D.isValid('dateTime', '2024-01-15 10:30:00'));
    t.notOk(D.isValid('dateTime', '2024-02-30T00:00:00'));
  });

  t.test('time validation', () => {
    t.ok(D.isValid('time', '00:00:00'));
    t.ok(D.isValid('time', '23:59:59.999'));
    t.ok(D.isValid('time', '24:00:00'));
    t.ok(D.isValid('time', '12:00:00+01:00'));
    t.notOk(D.isValid('time', '24:00:01'));
    t.notOk(D.isValid('time', '12:60:00'));
    t.notOk(D.isValid('time', '12:00'));
  });

  t.test('duration validation', () => {
    t.ok(D.isValid('duration', 'P1Y2M3DT4H5M6S'));
    t.ok(D.isValid('duration', 'P1Y'));
    t.ok(D.isValid('duration', 'PT0S'));
    t.ok(D.isValid('duration', '-P1D'));
    t.ok(D.isValid('duration', 'PT0.5S'));
    t.notOk(D.isValid('duration', 'P'));
    t.notOk(D.isValid('duration', 'PT'));
    t.notOk(D.isValid('duration', 'P1S'));
    t.notOk(D.isValid('duration', '1Y'));
  });

  t.test('gYear / gYearMonth / gMonth / gMonthDay / gDay', () => {
    t.ok(D.isValid('gYear', '2024'));
    t.ok(D.isValid('gYear', '2024Z'));
    t.ok(D.isValid('gYearMonth', '2024-01'));
    t.notOk(D.isValid('gYearMonth', '2024-13'));
    t.notOk(D.isValid('gYearMonth', '2024-1'));
    t.ok(D.isValid('gMonth', '--05'));
    t.notOk(D.isValid('gMonth', '05'));
    t.notOk(D.isValid('gMonth', '--13'));
    t.ok(D.isValid('gMonthDay', '--02-29'));
    t.notOk(D.isValid('gMonthDay', '--02-30'));
    t.ok(D.isValid('gDay', '---31'));
    t.notOk(D.isValid('gDay', '---32'));
    t.notOk(D.isValid('gDay', '--31'));
  });

  t.test('date comparisons via typed values', () => {
    const a = D.parse('dateTime', '2024-01-15T12:00:00+01:00');
    const b = D.parse('dateTime', '2024-01-15T11:00:00Z');
    t.eq(a.__xs, 'dateTime');
    // same instant
    const E = api._internal.XPathEval;
    t.eq(E.isDateValue(a), true);
    const ctxDoc = api.parseDocument('<r/>').doc.root;
    const ctx = new api.XPath.Context(ctxDoc, 1, 1, null, ctxDoc);
    t.eq(
      api.XPath.evaluate(api.XPath.parse('$a = $b'), new api.XPath.Context(ctxDoc, 1, 1, { a, b }, ctxDoc)),
      true
    );
    t.eq(
      api.XPath.evaluate(api.XPath.parse('$a < $b'), new api.XPath.Context(ctxDoc, 1, 1, { a, b: D.parse('dateTime', '2024-01-16T00:00:00Z') }, ctxDoc)),
      true
    );
  });
};
