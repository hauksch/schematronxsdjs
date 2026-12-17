'use strict';
const api = require('../../dist/schematron-xsd-validator.js')();

const DOC = `<?xml version="1.0"?>
<invoice xmlns="urn:inv" xmlns:inv="urn:inv" xmlns:q="urn:q" total="120.50" currency="EUR">
  <!-- header comment -->
  <id>A-001</id>
  <buyer id="B1">Meyer GmbH</buyer>
  <buyer id="B2">Schmidt KG</buyer>
  <lines>
    <line qty="2" price="10.00"/>
    <line qty="1" price="100.50"/>
  </lines>
  <dates>
    <date>2024-01-15</date>
    <due>2024-02-15</due>
  </dates>
  <mixed>text <b>bold</b> tail</mixed>
  <q:meta code="X" xml:lang="de">meta-text</q:meta>
</invoice>`;

function setup() {
  const r = api.parseDocument(DOC);
  if (!r.ok) throw new Error('test doc failed to parse: ' + r.errors[0].message);
  const root = r.doc.root;
  return { root, ctx: new api.XPath.Context(root, 1, 1, null, root) };
}

function evalX(ctx, expr) {
  const v = api.XPath.evaluate(api.XPath.parse(expr), ctx);
  return v;
}

function sv(ctx, expr) {
  // string value of first node, or atomic
  const v = evalX(ctx, expr);
  if (Array.isArray(v)) {
    if (v.length === 0) return '';
    return api._internal.XPathEval.toString(v);
  }
  return api._internal.XPathEval.toString(v);
}

function nodes(ctx, expr) {
  return evalX(ctx, expr);
}

module.exports = function (t) {
  // ------------------------------------------------------------------
  // Location paths
  // ------------------------------------------------------------------
  t.test('child axis with name test', () => {
    const { ctx } = setup();
    t.eq(nodes(ctx, '/inv:invoice/inv:id').length, 1);
    t.eq(nodes(ctx, '/inv:invoice/inv:buyer').length, 2);
    t.eq(sv(ctx, '/inv:invoice/inv:id'), 'A-001');
  });

  t.test('unprefixed names match no-namespace elements', () => {
    const { ctx } = setup();
    t.eq(nodes(ctx, '/inv:invoice/inv:lines/inv:line').length, 2);
    t.eq(nodes(ctx, '//inv:line').length, 2);
  });

  t.test('wildcard and prefix wildcard', () => {
    const { ctx } = setup();
    t.eq(nodes(ctx, '/inv:invoice/*').length >= 6, true);
    t.eq(nodes(ctx, '/inv:invoice/q:*').length, 1);
    t.eq(nodes(ctx, '/inv:invoice/@*').length, 2);
  });

  t.test('attribute axis', () => {
    const { ctx } = setup();
    t.eq(sv(ctx, '/inv:invoice/@total'), '120.50');
    t.eq(nodes(ctx, '//inv:line/@price').length, 2);
  });

  t.test('predicates by position and value', () => {
    const { ctx } = setup();
    t.eq(sv(ctx, '/inv:invoice/inv:buyer[1]'), 'Meyer GmbH');
    t.eq(sv(ctx, '/inv:invoice/inv:buyer[2]'), 'Schmidt KG');
    t.eq(sv(ctx, '/inv:invoice/inv:buyer[@id="B2"]'), 'Schmidt KG');
    t.eq(sv(ctx, '/inv:invoice/inv:buyer[last()]'), 'Schmidt KG');
    t.eq(sv(ctx, '/inv:invoice/inv:buyer[position()=last()-1]'), 'Meyer GmbH');
  });

  t.test('descendant and descendant-or-self', () => {
    const { ctx } = setup();
    t.eq(nodes(ctx, '//inv:date').length, 1);
    t.eq(nodes(ctx, '/inv:invoice//inv:line').length, 2);
    t.eq(nodes(ctx, '//inv:buyer/..').length, 1); // both share parent (deduped)
  });

  t.test('abbreviations . and ..', () => {
    const { ctx } = setup();
    const buyer = nodes(ctx, '/inv:invoice/inv:buyer')[0];
    const bctx = new api.XPath.Context(buyer, 1, 2, null, ctx.rootNode());
    t.eq(nodes(bctx, '.').length, 1);
    t.eq(sv(bctx, '../@currency'), 'EUR');
  });

  t.test('following-sibling / preceding-sibling', () => {
    const { ctx } = setup();
    const first = nodes(ctx, '/inv:invoice/inv:buyer[1]')[0];
    const bctx = new api.XPath.Context(first, 1, 2, null, ctx.rootNode());
    t.eq(nodes(bctx, 'following-sibling::inv:buyer').length, 1);
    t.eq(nodes(bctx, 'preceding-sibling::*').length, 1); // inv:id
  });

  t.test('following / preceding axes', () => {
    const { ctx } = setup();
    const id = nodes(ctx, '/inv:invoice/inv:id')[0];
    const ictx = new api.XPath.Context(id, 1, 1, null, ctx.rootNode());
    t.ok(nodes(ictx, 'following::*').length > 5);
    t.eq(nodes(ictx, 'preceding::*').length, 0);
    const meta = nodes(ctx, '/inv:invoice/q:meta')[0];
    const mctx = new api.XPath.Context(meta, 1, 1, null, ctx.rootNode());
    t.eq(nodes(mctx, 'preceding::inv:line').length, 2);
  });

  t.test('ancestors', () => {
    const { ctx } = setup();
    const line = nodes(ctx, '//inv:line[1]')[0];
    const lctx = new api.XPath.Context(line, 1, 2, null, ctx.rootNode());
    t.eq(nodes(lctx, 'ancestor::inv:invoice').length, 1);
    t.eq(nodes(lctx, 'ancestor-or-self::*').length, 3); // invoice, lines, line
  });

  t.test('text() and node() tests', () => {
    const { ctx } = setup();
    t.eq(nodes(ctx, '//inv:mixed/text()').length, 2); // 'text ' and ' tail'
    t.eq(nodes(ctx, '//inv:mixed/node()').length, 3);
    t.eq(nodes(ctx, '/inv:invoice/text()').length > 5, true); // whitespace
  });

  t.test('comment() test', () => {
    const { ctx } = setup();
    t.eq(nodes(ctx, '/inv:invoice/comment()').length, 1);
  });

  t.test('union operator', () => {
    const { ctx } = setup();
    const u = nodes(ctx, '/inv:invoice/inv:id | //inv:line');
    t.eq(u.length, 3);
    // document order
    t.ok(u[0].name === 'id');
    t.ok(u[1].name === 'line');
  });

  t.test('namespace-uri and local-name', () => {
    const { ctx } = setup();
    t.eq(sv(ctx, 'namespace-uri(//q:meta)'), 'urn:q');
    t.eq(sv(ctx, 'local-name(//q:meta)'), 'meta');
    t.eq(sv(ctx, 'name(//q:meta)'), 'q:meta');
  });

  // ------------------------------------------------------------------
  // Operators & conversions
  // ------------------------------------------------------------------
  t.test('arithmetic', () => {
    const { ctx } = setup();
    t.eq(evalX(ctx, '1 + 2 * 3 - 4'), 3);
    t.eq(evalX(ctx, '(1 + 2) * 3'), 9);
    t.eq(evalX(ctx, '-2 + 5'), 3);
    t.eq(evalX(ctx, '7 div 2'), 3.5);
    t.eq(evalX(ctx, '7 mod 3'), 1);
    t.eq(evalX(ctx, '-7 mod 3'), -1);
    t.ok(Number.isNaN(evalX(ctx, '1 div 0 - 1 div 0')));
    t.eq(evalX(ctx, '1 div 0'), Infinity);
    t.eq(evalX(ctx, '-1 div 0'), -Infinity);
    t.eq(evalX(ctx, 'sum(//inv:line/@qty)'), 3);
    t.eq(evalX(ctx, 'sum(//inv:line/@qty) * 10.00'), 30);
  });

  t.test('numeric comparisons and NaN semantics', () => {
    const { ctx } = setup();
    t.eq(evalX(ctx, '1 < 2'), true);
    t.eq(evalX(ctx, '1 >= 1'), true);
    t.eq(evalX(ctx, '"10" > "9"'), true); // numeric conversion for strings
    t.eq(evalX(ctx, 'number("abc") = number("abc")'), false); // NaN != NaN
    t.eq(evalX(ctx, 'number("abc") != 5'), true);
    t.eq(evalX(ctx, '1 < number("junk")'), false);
  });

  t.test('string comparisons', () => {
    const { ctx } = setup();
    t.eq(evalX(ctx, '"a" = "a"'), true);
    t.eq(evalX(ctx, '"a" = "b"'), false);
    t.eq(evalX(ctx, '"a" != "b"'), true);
    t.eq(evalX(ctx, '"10" = 10'), true); // string-to-number
    t.eq(evalX(ctx, 'true() = 1'), true);
    t.eq(evalX(ctx, 'false() = 0'), true);
  });

  t.test('node-set comparisons are existential', () => {
    const { ctx } = setup();
    t.eq(evalX(ctx, '//inv:line/@qty = 2'), true);
    t.eq(evalX(ctx, '//inv:line/@qty = 3'), false);
    t.eq(evalX(ctx, '//inv:line/@qty != 2'), true); // some node != 2
    t.eq(evalX(ctx, '//inv:line/@qty > 1'), true);
    t.eq(evalX(ctx, '//inv:id = "A-001"'), true);
  });

  t.test('boolean logic', () => {
    const { ctx } = setup();
    t.eq(evalX(ctx, 'true() and not(false())'), true);
    t.eq(evalX(ctx, 'false() or true()'), true);
    t.eq(evalX(ctx, 'not(/inv:invoice/inv:nope)'), true);
    t.eq(evalX(ctx, 'boolean(/inv:invoice/inv:id)'), true); // EBV of non-empty nodeset
    t.eq(evalX(ctx, 'not(/inv:invoice/inv:id)'), false);
  });

  t.test('EBV rules', () => {
    const { ctx } = setup();
    t.eq(evalX(ctx, 'boolean(0)'), false);
    t.eq(evalX(ctx, 'boolean(0.0)'), false);
    t.eq(evalX(ctx, 'boolean(NaN)'), false);
    t.eq(evalX(ctx, 'boolean("")'), false);
    t.eq(evalX(ctx, 'boolean("false")'), true); // non-empty string!
    t.eq(evalX(ctx, 'boolean(//inv:nope)'), false);
    t.eq(evalX(ctx, 'not(0)'), true);
  });

  t.test('unary minus and precedence', () => {
    const { ctx } = setup();
    t.eq(evalX(ctx, '-1 + 2'), 1);
    t.eq(evalX(ctx, '2 + -1'), 1);
    t.eq(evalX(ctx, '2 - -1'), 3);
    t.eq(evalX(ctx, '1 + 2 * 3'), 7);
    t.eq(evalX(ctx, '1 + 2 = 3'), true);
    t.eq(evalX(ctx, 'true() or false() and false()'), true); // and binds tighter
  });

  // ------------------------------------------------------------------
  // String functions
  // ------------------------------------------------------------------
  t.test('string functions', () => {
    const { ctx } = setup();
    t.eq(sv(ctx, 'concat("a", "b", 1)'), 'ab1');
    t.eq(sv(ctx, 'starts-with("abc", "ab")'), 'true');
    t.eq(sv(ctx, 'contains("abc", "b")'), 'true');
    t.eq(sv(ctx, 'substring("12345", 2, 3)'), '234');
    t.eq(sv(ctx, 'substring("12345", 1.5, 2.5)'), '234'); // XPath spec example
    t.eq(sv(ctx, 'substring("12345", 0, 3)'), '12');
    t.eq(sv(ctx, 'substring("12345", 5)'), '5');
    t.eq(sv(ctx, 'substring("12345", 0 div 0, 3)'), '');
    t.eq(sv(ctx, 'substring-before("a/b/c", "/")'), 'a');
    t.eq(sv(ctx, 'substring-after("a/b/c", "/")'), 'b/c');
    t.eq(sv(ctx, 'string-length("abc")'), '3');
    t.eq(sv(ctx, 'normalize-space("  a  b ")'), 'a b');
    t.eq(sv(ctx, 'translate("bar", "abc", "ABC")'), 'BAr');
    t.eq(sv(ctx, 'translate("--aaa--", "abc-", "ABC")'), 'AAA');
    t.eq(sv(ctx, 'upper-case("aBc")'), 'ABC');
    t.eq(sv(ctx, 'lower-case("ÄÖ")'), 'äö');
    t.eq(sv(ctx, 'string(//@total)'), '120.50');
    t.eq(sv(ctx, 'number(//@total)'), '120.5');
    t.eq(sv(ctx, 'number("  42 ")'), '42');
    t.eq(sv(ctx, 'number("12x")'), 'NaN');
    t.eq(sv(ctx, 'string(1)'), '1');
    t.eq(sv(ctx, 'string(true())'), 'true');
    t.eq(sv(ctx, 'string(0.5)'), '0.5');
    t.eq(sv(ctx, 'string(10000000000000000000)'), '10000000000000000000');
  });

  t.test('format-number basics', () => {
    const { ctx } = setup();
    t.eq(sv(ctx, 'format-number(1234.5, "#,##0.00")'), '1,234.50');
    t.eq(sv(ctx, 'format-number(42, "0000")'), '0042');
    t.eq(sv(ctx, 'format-number(0.5, "#.###")'), '0.5');
    t.eq(sv(ctx, 'format-number(-5, "#,##0.00")'), '-5.00');
    t.eq(sv(ctx, 'format-number(0.85, "##0%")'), '85%');
    t.eq(sv(ctx, 'format-number(1 div 0, "0.00")'), 'Infinity');
    t.eq(sv(ctx, 'format-number(0 div 0, "0.00")'), 'NaN');
  });

  t.test('matches / tokenize / replace with XSD regex', () => {
    const { ctx } = setup();
    t.eq(evalX(ctx, 'matches("abc123", "[a-z]+[0-9]+")'), true);
    t.eq(evalX(ctx, 'matches("ABC", "abc")'), false);
    t.eq(evalX(ctx, 'matches("ABC", "abc", "i")'), true);
    // XPath string literals contain literal backslash-n (not newline); use
    // codepoints-to-string to build an expression with a real newline.
    const nl = evalX(ctx, 'codepoints-to-string((97, 10, 98))'); // "a\nb" (real newline)
    t.eq(evalX(ctx, 'matches("' + nl + '", "^b$")'), false);
    t.eq(evalX(ctx, 'matches("' + nl + '", "^b$", "m")'), true);
    t.eq(evalX(ctx, 'matches("abc", "abc|def")'), true);
    t.eq(evalX(ctx, 'matches("2024-01-02", "\\d{4}-\\d{2}-\\d{2}")'), true);
    // matches() is NOT implicitly anchored:
    t.eq(evalX(ctx, 'matches("xxabcxx", "abc")'), true);
    const tok = evalX(ctx, 'tokenize("a, b,c", ",\\s*")');
    t.eq(JSON.stringify(tok), JSON.stringify(['a', 'b', 'c']));
    t.eq(JSON.stringify(evalX(ctx, 'tokenize("", ",")')), JSON.stringify([]));
    t.eq(sv(ctx, 'replace("2024-01-15", "(\\d+)-(\\d+)-(\\d+)", "$3.$2.$1")'), '15.01.2024');
    t.eq(sv(ctx, 'string-join(tokenize("a b c", " "), "+")'), 'a+b+c');
  });

  // ------------------------------------------------------------------
  // Node set functions
  // ------------------------------------------------------------------
  t.test('count/sum/min/max/avg', () => {
    const { ctx } = setup();
    t.eq(evalX(ctx, 'count(//inv:buyer)'), 2);
    t.eq(evalX(ctx, 'sum(//inv:line/@qty)'), 3);
    t.eq(evalX(ctx, 'min(//inv:line/@qty)'), 1);
    t.eq(evalX(ctx, 'max(//inv:line/@qty)'), 2);
    t.eq(evalX(ctx, 'avg(//inv:line/@qty)'), 1.5);
    t.eq(evalX(ctx, 'sum(//inv:nope)'), 0);
    const empty = evalX(ctx, 'min(//inv:nope)');
    t.ok(Array.isArray(empty) && empty.length === 0); // empty sequence
  });

  t.test('id()', () => {
    const { ctx } = setup();
    t.eq(sv(ctx, 'id("B2")'), 'Schmidt KG');
    t.eq(nodes(ctx, 'id("B1") | id("B2")').length, 2);
  });

  t.test('last() and position() in predicates', () => {
    const { ctx } = setup();
    t.eq(evalX(ctx, 'count(//inv:buyer[position() = last()])'), 1);
    t.eq(evalX(ctx, 'count(//inv:line[position() mod 2 = 1])'), 1);
    t.eq(evalX(ctx, 'count(//inv:buyer[position() > 1])'), 1);
  });

  t.test('generate-id stability', () => {
    const { ctx } = setup();
    t.eq(evalX(ctx, 'generate-id(//inv:id) = generate-id(//inv:id)'), true);
  });

  t.test('lang()', () => {
    const { ctx } = setup();
    const meta = nodes(ctx, '//q:meta')[0];
    const mctx = new api.XPath.Context(meta, 1, 1, null, ctx.rootNode());
    t.eq(evalX(mctx, 'lang("de")'), true);
    t.eq(evalX(mctx, 'lang("en")'), false);
  });

  // ------------------------------------------------------------------
  // XPath 2.0 subset
  // ------------------------------------------------------------------
  t.test('if/then/else', () => {
    const { ctx } = setup();
    t.eq(sv(ctx, 'if (count(//inv:buyer) > 1) then "many" else "few"'), 'many');
    t.eq(sv(ctx, 'if (1 > 2) then "a" else if (2 > 1) then "b" else "c"'), 'b');
  });

  t.test('some/every', () => {
    const { ctx } = setup();
    t.eq(evalX(ctx, 'some $l in //inv:line satisfies number($l/@qty) = 2'), true);
    t.eq(evalX(ctx, 'every $l in //inv:line satisfies number($l/@qty) > 0'), true);
    t.eq(evalX(ctx, 'every $l in //inv:line satisfies number($l/@qty) > 1'), false);
    t.eq(evalX(ctx, 'some $a in //inv:buyer, $b in //inv:buyer satisfies $a/@id != $b/@id'), true);
  });

  t.test('for expressions', () => {
    const { ctx } = setup();
    t.eq(evalX(ctx, 'sum(for $l in //inv:line return number($l/@qty) * number($l/@price))'), 120.5);
    const ids = evalX(ctx, 'for $b in //inv:buyer return $b/@id').map((n) => n.value);
    t.eq(JSON.stringify(ids), JSON.stringify(['B1', 'B2']));
  });

  t.test('xs:date comparisons (EN 16931 style)', () => {
    const { ctx } = setup();
    t.eq(
      evalX(ctx, 'xs:date(//inv:date) <= xs:date(//inv:due)'),
      true
    );
    t.eq(
      evalX(ctx, 'xs:date("2024-03-01") > xs:date(//inv:due)'),
      true
    );
    t.eq(evalX(ctx, 'year-from-date(xs:date(//inv:date))'), 2024);
    t.eq(evalX(ctx, 'month-from-date(xs:date(//inv:date))'), 1);
    t.eq(evalX(ctx, 'day-from-date(xs:date(//inv:date))'), 15);
    t.eq(evalX(ctx, 'days-from-duration(xs:duration("P5D"))'), 5);
    t.eq(evalX(ctx, 'months-from-duration(xs:duration("P1Y2M"))'), 2);
    t.eq(evalX(ctx, 'xs:dateTime("2024-01-01T10:00:00") < xs:dateTime("2024-01-01T10:00:01")'), true);
    t.eq(evalX(ctx, 'xs:time("10:00:00") = xs:time("10:00:00Z")'), true);
    t.eq(evalX(ctx, 'xs:time("12:00:00+01:00") = xs:time("11:00:00Z")'), true);
  });

  t.test('exists/empty/string-join/distinct-values', () => {
    const { ctx } = setup();
    t.eq(evalX(ctx, 'exists(//inv:buyer)'), true);
    t.eq(evalX(ctx, 'empty(//inv:nope)'), true);
    t.eq(sv(ctx, 'string-join(//inv:buyer, ", ")'), 'Meyer GmbH, Schmidt KG');
    t.eq(evalX(ctx, 'count(distinct-values(//inv:buyer/@id))'), 2);
    t.eq(evalX(ctx, 'count(distinct-values((1, 1, 2)))'), 2);
  });

  t.test('sequence expressions', () => {
    const { ctx } = setup();
    t.eq(evalX(ctx, 'count((1, 2, 3))'), 3);
    t.eq(evalX(ctx, 'count(())'), 0);
    t.eq(sv(ctx, 'string-join(("a", "b"), "-")'), 'a-b');
    t.eq(evalX(ctx, 'count((//inv:buyer)[1])'), 1);
    t.eq(sv(ctx, 'string((//inv:buyer)[2])'), 'Schmidt KG');
  });

  t.test('exsl:node-set identity', () => {
    const { ctx } = setup();
    t.eq(evalX(ctx, 'count(exsl:node-set(//inv:buyer))'), 2);
  });

  // ------------------------------------------------------------------
  // Error handling
  // ------------------------------------------------------------------
  t.test('syntax errors are reported with position', () => {
    t.throws(() => api.XPath.parse('count('), /end of expression/);
    t.throws(() => api.XPath.parse('a b c'), /unexpected trailing/);
    t.throws(() => api.XPath.parse('foo[1'), /expected '\]'/);
    t.throws(() => api.XPath.parse('"unterminated'), /unterminated string/);
  });

  t.test('unknown function error', () => {
    const { ctx } = setup();
    t.throws(() => evalX(ctx, 'nope-function(1)'), /unknown function/);
  });

  t.test('undefined variable error', () => {
    const { ctx } = setup();
    t.throws(() => evalX(ctx, '$nope'), /undefined variable/);
  });

  t.test('undeclared prefix error at eval time', () => {
    const { ctx } = setup();
    t.throws(() => evalX(ctx, '//zz:nope'), /undeclared namespace prefix/);
  });

  t.test('variables work in expressions', () => {
    const { ctx } = setup();
    const vars = Object.create(null);
    vars.x = 42;
    vars.list = nodes(ctx, '//inv:buyer');
    const vctx = new api.XPath.Context(ctx.node, 1, 1, vars, ctx.rootNode());
    t.eq(evalX(vctx, '$x + 1'), 43);
    t.eq(evalX(vctx, 'count($list)'), 2);
    t.eq(sv(vctx, 'string($list[1])'), 'Meyer GmbH');
  });

  t.test('predicate on filter expression', () => {
    const { ctx } = setup();
    t.eq(sv(ctx, 'string((//inv:buyer)[@id="B2"])'), 'Schmidt KG');
    t.eq(evalX(ctx, 'count((//inv:buyer)[position() = 1])'), 1);
  });

  t.test('simple map path from filter', () => {
    const { ctx } = setup();
    t.eq(evalX(ctx, 'count((//inv:lines)/inv:line)'), 2);
    t.eq(sv(ctx, 'string((//inv:lines)//inv:line/@price)'), '10.00');
  });
};
