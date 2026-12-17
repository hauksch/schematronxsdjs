'use strict';
const api = require('../../dist/schematron-xsd-validator.js')();

function compileAndValidate(sch, xml, opts) {
  const c = api.compileSchematron(sch, opts);
  if (!c.ok) return { compile: c };
  const doc = api.parseDocument(xml);
  if (!doc.ok) return { parse: doc };
  const r = api.validateSchematron(doc, c, opts);
  return { result: r, compiled: c.compiled };
}

function idsOf(result) {
  return result.failedAsserts.map((f) => f.id);
}

module.exports = function (t) {
  t.test('basic assert passes on valid doc', () => {
    const sch = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:pattern>
        <sch:rule context="/inv">
          <sch:assert test="count(item) > 0" id="R1">must have items</sch:assert>
        </sch:rule>
      </sch:pattern>
    </sch:schema>`;
    const r = compileAndValidate(sch, '<inv><item/></inv>');
    t.okResult(r.result);
    t.eq(r.result.valid, true);
    t.eq(r.result.failedAsserts.length, 0);
  });

  t.test('basic assert fails on invalid doc with message', () => {
    const sch = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:pattern>
        <sch:rule context="/inv">
          <sch:assert test="count(item) > 0" id="R1">must have items, found <sch:value-of select="count(item)"/></sch:assert>
        </sch:rule>
      </sch:pattern>
    </sch:schema>`;
    const r = compileAndValidate(sch, '<inv/>');
    t.eq(r.result.valid, false);
    t.eq(r.result.failedAsserts.length, 1);
    const f = r.result.failedAsserts[0];
    t.eq(f.id, 'R1');
    t.eq(f.text, 'must have items, found 0');
    t.eq(f.location, '/inv');
    t.eq(f.context, '/inv');
    t.eq(f.type, 'failed-assert');
  });

  t.test('multiple context nodes fire in document order', () => {
    const sch = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:pattern>
        <sch:rule context="item">
          <sch:assert test="@id" id="ITEM-ID">item needs id</sch:assert>
        </sch:rule>
      </sch:pattern>
    </sch:schema>`;
    const r = compileAndValidate(sch, '<inv><item/><item id="1"/><item/></inv>');
    t.eq(r.result.failedAsserts.length, 2);
    t.eq(r.result.failedAsserts[0].location, '/inv/item[1]');
    t.eq(r.result.failedAsserts[1].location, '/inv/item[3]');
  });

  t.test('first matching rule wins per node', () => {
    const sch = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:pattern>
        <sch:rule context="*" id="ANY">
          <sch:assert test="false()" id="ANY-FIRES">any rule fired</sch:assert>
        </sch:rule>
        <sch:rule context="special" id="SPECIAL">
          <sch:assert test="false()" id="SPECIAL-FIRES">special fired</sch:assert>
        </sch:rule>
      </sch:pattern>
    </sch:schema>`;
    const r = compileAndValidate(sch, '<root><special/></root>');
    // 'special' matches both rules -> the first (ANY) wins for it
    const ids = idsOf(r.result);
    t.eq(JSON.stringify(ids), JSON.stringify(['ANY-FIRES', 'ANY-FIRES']));
    t.notOk(ids.includes('SPECIAL-FIRES'));
  });

  t.test('report fires when test is true (reports are informational)', () => {
    const sch = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:pattern>
        <sch:rule context="item">
          <sch:report test="@deprecated" id="DEPRECATED">deprecated item</sch:report>
        </sch:rule>
      </sch:pattern>
    </sch:schema>`;
    const r = compileAndValidate(sch, '<root><item/><item deprecated="yes"/></root>');
    t.eq(r.result.failedAsserts.length, 0);
    t.eq(r.result.successfulReports.length, 1);
    t.eq(r.result.successfulReports[0].id, 'DEPRECATED');
    t.eq(r.result.successfulReports[0].type, 'successful-report');
    t.eq(r.result.valid, true); // reports do not invalidate the document
  });

  t.test('namespaces from sch:ns', () => {
    const sch = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:ns uri="urn:real" prefix="r"/>
      <sch:pattern>
        <sch:rule context="/r:doc">
          <sch:assert test="r:a" id="NS1">needs r:a</sch:assert>
        </sch:rule>
      </sch:pattern>
    </sch:schema>`;
    const r = compileAndValidate(sch, '<doc xmlns="urn:real"><a/></doc>');
    t.eq(r.result.valid, true);
    const r2 = compileAndValidate(sch, '<doc xmlns="urn:real"/>');
    t.eq(r2.result.failedAsserts.length, 1);
    t.eq(r2.result.failedAsserts[0].id, 'NS1');
  });

  t.test('phases: #ALL activates everything, named phase activates subset', () => {
    const sch = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:phase id="basic">
        <sch:active pattern="p1"/>
      </sch:phase>
      <sch:phase id="full">
        <sch:active pattern="p1"/>
        <sch:active pattern="p2"/>
      </sch:phase>
      <sch:pattern id="p1">
        <sch:rule context="/"><sch:assert test="false()" id="P1">p1</sch:assert></sch:rule>
      </sch:pattern>
      <sch:pattern id="p2">
        <sch:rule context="/"><sch:assert test="false()" id="P2">p2</sch:assert></sch:rule>
      </sch:pattern>
    </sch:schema>`;
    const r1 = compileAndValidate(sch, '<root/>', { phase: 'basic' });
    t.eq(JSON.stringify(idsOf(r1.result)), JSON.stringify(['P1']));
    const r2 = compileAndValidate(sch, '<root/>', { phase: 'full' });
    t.eq(r2.result.failedAsserts.length, 2);
    const r3 = compileAndValidate(sch, '<root/>', { phase: '#ALL' });
    t.eq(r3.result.failedAsserts.length, 2);
    const r4 = compileAndValidate(sch, '<root/>', { phase: 'nope' });
    t.eq(r4.result.ok, false);
    t.matches(r4.result.errors[0].message, /unknown phase/);
  });

  t.test('defaultPhase', () => {
    const sch = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron" defaultPhase="basic">
      <sch:phase id="basic"><sch:active pattern="p1"/></sch:phase>
      <sch:pattern id="p1"><sch:rule context="/"><sch:assert test="false()" id="P1">p1</sch:assert></sch:rule></sch:pattern>
      <sch:pattern id="p2"><sch:rule context="/"><sch:assert test="false()" id="P2">p2</sch:assert></sch:rule></sch:pattern>
    </sch:schema>`;
    const r = compileAndValidate(sch, '<root/>', { phase: '#DEFAULT' });
    t.eq(JSON.stringify(idsOf(r.result)), JSON.stringify(['P1']));
  });

  t.test('abstract pattern with is-a and params', () => {
    const sch = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:pattern abstract="true" id="hasCode">
        <sch:param name="codeElement" value="code"/>
        <sch:rule context="root">
          <sch:assert test="\$codeElement" id="HAS-CODE">element <sch:name/> missing \$codeElement</sch:assert>
        </sch:rule>
      </sch:pattern>
      <sch:pattern id="invoice-codes" is-a="hasCode">
        <sch:param name="codeElement" value="currency"/>
      </sch:pattern>
    </sch:schema>`;
    const r = compileAndValidate(sch, '<root><currency/></root>');
    t.eq(r.result.valid, true, JSON.stringify(r.result.failedAsserts));
    const r2 = compileAndValidate(sch, '<root/>');
    t.eq(r2.result.failedAsserts.length, 1);
    t.ok(r2.result.failedAsserts[0].text.includes('missing currency'), r2.result.failedAsserts[0].text);
  });

  t.test('abstract rule with extends and params', () => {
    const sch = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:pattern id="main">
        <sch:rule abstract="true" id="requires">
          <sch:param name="child" value="id"/>
          <sch:assert test="*[name() = \$child]" id="REQ">missing \$child in <sch:name/></sch:assert>
        </sch:rule>
        <sch:rule context="header" id="header-rule">
          <sch:extends rule="requires">
            <sch:param name="child" value="'title'"/>
          </sch:extends>
          <sch:assert test="count(*) > 0" id="NONEMPTY">header must not be empty</sch:assert>
        </sch:rule>
      </sch:pattern>
    </sch:schema>`;
    const r = compileAndValidate(sch, '<root><header><title>t</title></header></root>');
    t.eq(r.result.valid, true, JSON.stringify(r.result.failedAsserts.map((f) => f.text)));
    const r2 = compileAndValidate(sch, '<root><header/></root>');
    const ids = idsOf(r2.result);
    t.ok(ids.includes('REQ'), 'REQ fired, got: ' + JSON.stringify(ids));
    t.ok(ids.includes('NONEMPTY'), 'NONEMPTY fired, got: ' + JSON.stringify(ids));
  });

  t.test('let variables: schema, pattern and rule scope', () => {
    const sch = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:let name="maxItems" value="2"/>
      <sch:pattern>
        <sch:let name="itemsPath" value="/root/items"/>
        <sch:rule context="/">
          <sch:let name="actual" value="count(/root/items/item)"/>
          <sch:assert test="\$actual &lt;= \$maxItems" id="MAX">too many items: <sch:value-of select="\$actual"/></sch:assert>
          <sch:assert test="count(\$itemsPath/item) = \$actual" id="CONS">inconsistent</sch:assert>
        </sch:rule>
      </sch:pattern>
    </sch:schema>`;
    const r = compileAndValidate(sch, '<root><items><item/><item/></items></root>');
    t.eq(r.result.valid, true, JSON.stringify(r.result.failedAsserts.map((f) => f.id)));
    const r2 = compileAndValidate(sch, '<root><items><item/><item/><item/></items></root>');
    t.eq(JSON.stringify(idsOf(r2.result)), JSON.stringify(['MAX']));
    t.ok(r2.result.failedAsserts[0].text.includes('3'));
  });

  t.test('diagnostics are attached', () => {
    const sch = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:pattern>
        <sch:rule context="/root">
          <sch:assert test="a" id="A1" diagnostics="d1 d2">assertion text</sch:assert>
        </sch:rule>
      </sch:pattern>
      <sch:diagnostics>
        <sch:diagnostic id="d1">diagnostic one: <sch:value-of select="name()"/></sch:diagnostic>
        <sch:diagnostic id="d2">diagnostic two</sch:diagnostic>
      </sch:diagnostics>
    </sch:schema>`;
    const r = compileAndValidate(sch, '<root/>');
    t.eq(r.result.failedAsserts.length, 1);
    const f = r.result.failedAsserts[0];
    t.eq(f.text, 'assertion text');
    t.eq(JSON.stringify(f.diagnostics), JSON.stringify(['diagnostic one: root', 'diagnostic two']));
  });

  t.test('role and flag propagation', () => {
    const sch = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:pattern>
        <sch:rule context="/" role="business">
          <sch:assert test="a" id="A1" role="error" flag="fatal">msg</sch:assert>
          <sch:assert test="b" id="A2">msg2</sch:assert>
        </sch:rule>
      </sch:pattern>
    </sch:schema>`;
    const r = compileAndValidate(sch, '<root/>');
    t.eq(r.result.failedAsserts[0].role, 'error');
    t.eq(r.result.failedAsserts[0].flag, 'fatal');
    t.eq(r.result.failedAsserts[1].role, 'business');
  });

  t.test('sch:include resolution from files map', () => {
    const main = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:include href="parts/common.sch"/>
      <sch:pattern><sch:rule context="/"><sch:assert test="a" id="MAIN">main</sch:assert></sch:rule></sch:pattern>
    </sch:schema>`;
    const common = `<sch:pattern xmlns:sch="http://purl.oclc.org/dsdl/schematron" id="included">
      <sch:rule context="/"><sch:assert test="b" id="INC">included</sch:assert></sch:rule>
    </sch:pattern>`;
    const r = compileAndValidate(main, '<root/>', {
      files: { 'parts/common.sch': common },
    });
    t.eq(idsOf(r.result).sort().join(','), 'INC,MAIN');
  });

  t.test('sch:include with load callback', () => {
    const main = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:include href="a.sch"/>
      <sch:pattern><sch:rule context="/"><sch:assert test="a" id="MAIN">main</sch:assert></sch:rule></sch:pattern>
    </sch:schema>`;
    const r = compileAndValidate(main, '<root/>', {
      load: (href, base) =>
        href === 'a.sch'
          ? '<sch:pattern xmlns:sch="http://purl.oclc.org/dsdl/schematron" id="x"><sch:rule context="/"><sch:assert test="b" id="INC">inc</sch:assert></sch:rule></sch:pattern>'
          : null,
    });
    t.ok(r.result, 'compile+validate ran');
    t.eq(JSON.stringify(idsOf(r.result).sort()), JSON.stringify(['INC', 'MAIN']));
    // missing include -> compile error
    const r2 = compileAndValidate(main, '<root/>', { load: () => null });
    t.failResult(r2.compile);
    t.hasError(r2.compile, /cannot resolve/);
  });

  t.test('compile errors: bad XPath in test', () => {
    const sch = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:pattern><sch:rule context="/"><sch:assert test="a ===" id="BAD">x</sch:assert></sch:rule></sch:pattern>
    </sch:schema>`;
    const c = api.compileSchematron(sch);
    t.failResult(c);
    t.hasError(c, /cannot parse XPath/);
  });

  t.test('unknown phase at compile is ok, at validate errors', () => {
    const sch = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:pattern id="p"><sch:rule context="/"><sch:assert test="true()" id="OK">ok</sch:assert></sch:rule></sch:pattern>
    </sch:schema>`;
    const c = api.compileSchematron(sch);
    const doc = api.parseDocument('<r/>');
    const r = api.validateSchematron(doc, c, { phase: 'ghost' });
    t.eq(r.ok, false);
    t.matches(r.errors[0].message, /unknown phase/);
  });

  t.test('messages with name path', () => {
    const sch = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:pattern><sch:rule context="/*">
        <sch:assert test="count(x) = 3" id="COUNT3">found <sch:value-of select="count(x)"/>; first is <sch:name path="x[1]"/></sch:assert>
      </sch:rule></sch:pattern>
    </sch:schema>`;
    const r = compileAndValidate(sch, '<root><x/><x/></root>');
    t.eq(r.result.failedAsserts[0].text, 'found 2; first is x');
  });

  t.test('documents with whitespace text still match contexts', () => {
    const sch = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:pattern><sch:rule context="items/item">
        <sch:assert test="normalize-space(.) != ''" id="NONEMPTY">empty item</sch:assert>
      </sch:rule></sch:pattern>
    </sch:schema>`;
    const r = compileAndValidate(
      sch,
      `<root><items>
         <item>A</item>
         <item>   </item>
       </items></root>`
    );
    t.eq(JSON.stringify(idsOf(r.result)), JSON.stringify(['NONEMPTY']));
    t.eq(r.result.failedAsserts[0].location, '/root/items/item[2]');
  });

  t.test('xpath 2 functions inside schematron tests', () => {
    const sch = `<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron">
      <sch:pattern><sch:rule context="/root">
        <sch:assert test="if (code) then matches(code, '^[0-9]{5}$') else true()" id="CODE-5">code must be 5 digits</sch:assert>
        <sch:assert test="every \$i in items/item satisfies number(\$i/@qty) > 0" id="QTY-POS">quantities must be positive</sch:assert>
        <sch:assert test="xs:date(due) >= xs:date(issue)" id="DATE-ORD">due after issue</sch:assert>
      </sch:rule></sch:pattern>
    </sch:schema>`;
    const good = '<root><code>12345</code><items><item qty="1"/></items><issue>2024-01-01</issue><due>2024-02-01</due></root>';
    const r = compileAndValidate(sch, good);
    t.eq(r.result.valid, true, JSON.stringify(r.result.failedAsserts.map((f) => f.id)) + JSON.stringify(r.result.errors));
    const bad = '<root><code>abc</code><items><item qty="-1"/></items><issue>2024-05-01</issue><due>2024-02-01</due></root>';
    const r2 = compileAndValidate(sch, bad);
    t.eq(idsOf(r2.result).sort().join(','), 'CODE-5,DATE-ORD,QTY-POS');
  });
};
