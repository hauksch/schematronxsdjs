'use strict';
/**
 * Security regression tests: each test reproduces a known attack vector
 * and asserts the library rejects or bounds it gracefully (no crash,
 * no OOM, no unbounded resource consumption).
 */
const api = require('../../dist/schematron-xsd-validator.js')();

module.exports = function (t) {
  // ------------------------------------------------------------------
  // XXE / entity expansion
  // ------------------------------------------------------------------

  t.test('external entities are not fetched', () => {
    const doc = api.parseDocument(
      `<!DOCTYPE r SYSTEM 'http://evil.example/malicious.dtd'><r>content</r>`
    );
    t.okResult(doc);
    t.eq(api.Xml.nodeStringValue(doc.doc.documentElement), 'content');
  });

  t.test('internal entity referencing external entity is ignored', () => {
    const doc = api.parseDocument(
      `<!DOCTYPE r [<!ENTITY x SYSTEM 'file:///etc/passwd'>]><r>&x;</r>`
    );
    t.okResult(doc);
    t.eq(api.Xml.nodeStringValue(doc.doc.documentElement), '');
  });

  t.test('billion laughs is bounded by expansion budget', () => {
    // 10 levels x 10 expansion = 10^10 chars; budget catches it early
    const bomb = `<?xml version='1.0'?>
<!DOCTYPE r [
<!ENTITY a '${'a'.repeat(64)}'>
<!ENTITY b '&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;'>
<!ENTITY c '&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;'>
<!ENTITY d '&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;'>
<!ENTITY e '&d;&d;&d;&d;&d;&d;&d;&d;&d;&d;'>
<!ENTITY f '&e;&e;&e;&e;&e;&e;&e;&e;&e;&e;'>
<!ENTITY g '&f;&f;&f;&f;&f;&f;&f;&f;&f;&f;'>
<!ENTITY h '&g;&g;&g;&g;&g;&g;&g;&g;&g;&g;'>
]>
<r>&h;</r>`;
    const t0 = Date.now();
    const r = api.tryParse(bomb);
    t.notOk(r.ok, 'billion laughs should be rejected');
    t.matches(r.errors[0].message, /entity expansion budget/, 'clear error message');
    // must reject within 5 seconds (not OOM)
    const elapsed = Date.now() - t0;
    t.ok(elapsed < 5000, `rejected in ${elapsed}ms (must be < 5000ms)`);
  });

  t.test('moderate entity expansion within budget works', () => {
    const doc = api.parseDocument(
      `<!DOCTYPE r [<!ENTITY a 'hello'><!ENTITY b '&a; world'>]><r>&b;</r>`
    );
    t.okResult(doc);
    t.eq(api.Xml.nodeStringValue(doc.doc.documentElement), 'hello world');
  });

  // ------------------------------------------------------------------
  // nesting depth
  // ------------------------------------------------------------------

  t.test('XML element nesting > 2048 is rejected gracefully', () => {
    let xml = '';
    for (let i = 0; i < 3000; i++) xml += '<a>';
    xml += 'x';
    for (let i = 0; i < 3000; i++) xml += '</a>';
    const r = api.tryParse(xml);
    t.notOk(r.ok, 'deeply nested XML must be rejected');
    t.matches(r.errors[0].message, /nesting depth|too deeply/);
  });

  t.test('XML nesting at 1000 levels is accepted', () => {
    let xml = '';
    for (let i = 0; i < 1000; i++) xml += '<a>';
    xml += 'x';
    for (let i = 0; i < 1000; i++) xml += '</a>';
    const r = api.tryParse(xml);
    t.ok(r.ok, '1000 levels should be fine');
  });

  t.test('XPath expression nesting > 512 is rejected gracefully', () => {
    let expr = '1';
    for (let i = 0; i < 1000; i++) expr = '(' + expr + ' + 1)';
    t.throws(() => api.XPath.parse(expr), /nesting exceeds|too deeply/);
  });

  t.test('XPath expression nesting at 100 levels works', () => {
    let expr = '1';
    for (let i = 0; i < 100; i++) expr = '(' + expr + ' + 1)';
    const ast = api.XPath.parse(expr);
    t.ok(ast, '100 levels should be fine');
  });

  // ------------------------------------------------------------------
  // prototype pollution
  // ------------------------------------------------------------------

  t.test('schematron let named __proto__ does not pollute Object prototype', () => {
    const sch = `<sch:schema xmlns:sch='http://purl.oclc.org/dsdl/schematron'>
      <sch:let name='__proto__' value='"polluted"'/>
      <sch:let name='constructor' value='"polluted"'/>
      <sch:pattern><sch:rule context='/'>
        <sch:assert test='true()' id='T'>test</sch:assert>
      </sch:rule></sch:pattern>
    </sch:schema>`;
    const c = api.compileSchematron(sch);
    t.okResult(c);
    const doc = api.parseDocument('<r/>');
    const r = api.validateSchematron(doc, c);
    t.eq(({}).polluted, undefined, 'Object.prototype not polluted');
    t.eq(r.valid, true, 'validation still works');
  });

  t.test('XPath variable named __proto__ does not escape scope', () => {
    const doc = api.parseDocument('<r><a>x</a></r>');
    const ctx = new api.XPath.Context(doc.doc.root, 1, 1, null, doc.doc.root);
    const vars = Object.create(null);
    vars['__proto__'] = 'safe-value';
    vars['constructor'] = 'safe-value';
    const vctx = new api.XPath.Context(doc.doc.root, 1, 1, vars, doc.doc.root);
    // $-ref to __proto__ on a null-proto object returns the set value
    const v = api.XPath.evaluate(api.XPath.parse('$__proto__'), vctx);
    t.eq(v, 'safe-value');
    // global Object.prototype is untouched
    t.eq(({}).polluted, undefined);
  });

  t.test('XML namespace prefix __proto__ does not pollute', () => {
    const r = api.parseDocument(
      `<r xmlns:__proto__='urn:x' xmlns:constructor='urn:y'><__proto__:a>text</__proto__:a></r>`
    );
    t.eq(({}).polluted, undefined, 'Object.prototype not polluted');
    // the prefix resolution should work correctly for the element
    t.okResult(r);
  });

  // ------------------------------------------------------------------
  // ReDoS
  // ------------------------------------------------------------------

  t.test('xs:pattern with catastrophic backtracking on long input is capped', () => {
    const schema = `<xs:schema xmlns:xs='http://www.w3.org/2001/XMLSchema' targetNamespace='urn:t' xmlns:t='urn:t' elementFormDefault='qualified'>
      <xs:simpleType name='V'>
        <xs:restriction base='xs:string'>
          <xs:pattern value='(a+)+$'/>
        </xs:restriction>
      </xs:simpleType>
      <xs:element name='E' type='t:V'/>
    </xs:schema>`;
    const s = api.compileXsd(schema);
    t.okResult(s);
    // 70000 chars exceeds the 65536 cap -> rejected without regex match
    const doc = api.parseDocument('<E xmlns="urn:t">' + 'a'.repeat(70000) + '</E>');
    const t0 = Date.now();
    const r = api.validateXsd(doc, s);
    t.notOk(r.valid, 'over-long value rejected');
    t.ok(Date.now() - t0 < 2000, `rejected in ${Date.now() - t0}ms (not hanging)`);
  });

  t.test('fn:matches with long input is capped', () => {
    const doc = api.parseDocument('<r><a>' + 'a'.repeat(70000) + '</a></r>');
    const ctx = new api.XPath.Context(doc.doc.root, 1, 1, null, doc.doc.root);
    t.throws(
      () => api.XPath.evaluate(api.XPath.parse(`matches(//a, '(a+)+$')`), ctx),
      /too long for regex/
    );
  });

  // ------------------------------------------------------------------
  // content model budget
  // ------------------------------------------------------------------

  t.test('content model complexity budget prevents infinite loops', () => {
    // a model with many unbounded choices that could cause backtracking
    const schema = `<xs:schema xmlns:xs='http://www.w3.org/2001/XMLSchema' targetNamespace='urn:t' xmlns:t='urn:t' elementFormDefault='qualified'>
      <xs:element name='R'><xs:complexType><xs:sequence>
        <xs:choice minOccurs='0' maxOccurs='200'>
          <xs:element name='a' type='xs:string'/>
          <xs:element name='b' type='xs:string'/>
          <xs:element name='c' type='xs:string'/>
        </xs:choice>
      </xs:sequence></xs:complexType></xs:element>
    </xs:schema>`;
    const s = api.compileXsd(schema);
    t.okResult(s);
    // generate many elements that partially match then fail
    const children = [];
    for (let i = 0; i < 300; i++) children.push(`<a xmlns='urn:t'>x</a>`);
    children.push(`<wrong xmlns='urn:t'>x</wrong>`);
    const doc = api.parseDocument(`<R xmlns='urn:t'>${children.join('')}</R>`);
    const t0 = Date.now();
    const r = api.validateXsd(doc, s);
    const elapsed = Date.now() - t0;
    t.notOk(r.valid, 'content model violation detected');
    t.ok(elapsed < 5000, `completed in ${elapsed}ms (must be < 5000ms)`);
  });

  // ------------------------------------------------------------------
  // input validation on public API
  // ------------------------------------------------------------------

  t.test('parseDocument rejects null/undefined/number', () => {
    t.throws(() => api.parseDocument(null), /must be a string/);
    t.throws(() => api.parseDocument(undefined), /must be a string/);
    t.throws(() => api.parseDocument(42), /must be a string/);
    t.throws(() => api.parseDocument({}), /must be a string/);
  });

  t.test('compileXsd with non-string entry throws TypeError', () => {
    t.throws(() => api.compileXsd({ files: {}, entry: 123 }), /cannot resolve|must be/);
  });

  t.test('compileSchematron rejects null', () => {
    t.throws(() => api.compileSchematron(null), /must be|Cannot read/);
  });

  t.test('validateXsd rejects non-doc objects', () => {
    const schema = api.compileXsd('<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:t"><xs:element name="E" type="xs:string"/></xs:schema>');
    t.throws(() => api.validateXsd(null, schema), /pass the result/);
    t.throws(() => api.validateXsd('string', schema), /pass the result/);
    t.throws(() => api.validateXsd({ ok: true }, schema), /pass the result/);
  });

  // ------------------------------------------------------------------
  // bundle contract (no host API leakage)
  // ------------------------------------------------------------------

  t.test('bundle does not leak require/process/fetch into sandbox', () => {
    const vm = require('vm');
    const fs = require('fs');
    const path = require('path');
    const code = fs.readFileSync(
      path.join(__dirname, '..', '..', 'dist', 'schematron-xsd-validator.js'), 'utf8'
    );
    const sandbox = {};
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);
    const api = sandbox.SchematronXsdValidator();
    const doc = api.parseDocument('<r/>');
    // after parsing, no Node.js globals should have leaked into the sandbox
    t.eq(sandbox.require, undefined);
    t.eq(sandbox.process, undefined);
    t.eq(sandbox.fetch, undefined);
    t.eq(sandbox.__dirname, undefined);
    // and no prototype pollution occurred
    t.eq(Object.prototype.polluted, undefined);
    t.eq(Array.prototype.polluted, undefined);
  });
};
