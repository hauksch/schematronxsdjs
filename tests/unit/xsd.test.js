'use strict';
const api = require('../../dist/schematron-xsd-validator.js')();

const XSD = 'http://www.w3.org/2001/XMLSchema';
const XSI = 'http://www.w3.org/2001/XMLSchema-instance';

function compile(schemaText) {
  return api.compileXsd(schemaText);
}

function validateDoc(schemaText, xmlText) {
  const s = compile(schemaText);
  if (!s.ok) return { schema: s };
  const doc = api.parseDocument(xmlText);
  if (!doc.ok) return { parse: doc };
  return { r: api.validateXsd(doc, s), schema: s, doc };
}

const ORDER_SCHEMA = `<?xml version="1.0" encoding="UTF-8"?>
<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:o="urn:order"
  targetNamespace="urn:order" elementFormDefault="qualified">

  <xs:simpleType name="EANType">
    <xs:restriction base="xs:string">
      <xs:pattern value="[0-9]{13}"/>
    </xs:restriction>
  </xs:simpleType>

  <xs:simpleType name="CurrencyCode">
    <xs:restriction base="xs:string">
      <xs:enumeration value="EUR"/>
      <xs:enumeration value="USD"/>
      <xs:enumeration value="GBP"/>
    </xs:restriction>
  </xs:simpleType>

  <xs:simpleType name="AmountType">
    <xs:restriction base="xs:decimal">
      <xs:totalDigits value="10"/>
      <xs:fractionDigits value="2"/>
    </xs:restriction>
  </xs:simpleType>

  <xs:complexType name="AddressType">
    <xs:sequence>
      <xs:element name="Street" type="xs:string"/>
      <xs:element name="City" type="xs:string"/>
      <xs:element name="Zip" type="xs:string" minOccurs="0"/>
    </xs:sequence>
  </xs:complexType>

  <xs:complexType name="LineType">
    <xs:sequence>
      <xs:element name="EAN" type="o:EANType"/>
      <xs:element name="Qty" type="xs:int"/>
      <xs:element name="Price" type="o:AmountType"/>
    </xs:sequence>
    <xs:attribute name="id" type="xs:ID" use="required"/>
  </xs:complexType>

  <xs:complexType name="OrderType">
    <xs:sequence>
      <xs:element name="Number" type="xs:string"/>
      <xs:element name="Date" type="xs:date"/>
      <xs:element name="Customer" type="o:AddressType"/>
      <xs:element name="Line" type="o:LineType" maxOccurs="unbounded"/>
      <xs:element name="Currency" type="o:CurrencyCode"/>
      <xs:element name="Total" type="o:AmountType" default="0.00"/>
    </xs:sequence>
    <xs:attribute name="urgent" type="xs:boolean"/>
  </xs:complexType>

  <xs:element name="Order" type="o:OrderType"/>
</xs:schema>`;


module.exports = function (t) {
  // ------------------------------------------------------------------
  // Schema compilation
  // ------------------------------------------------------------------
  t.test('compiles a schema with global elements and types', () => {
    const s = compile(ORDER_SCHEMA);
    t.okResult(s);
    const el = s.schemaSet.findElement('urn:order', 'Order');
    t.ok(el, 'Order found');
    const ct = s.schemaSet.findType('urn:order', 'OrderType');
    t.ok(ct, 'OrderType found');
    t.eq(ct.kind, 'complex');
  });

  t.test('detects non-schema documents', () => {
    const s = api.compileXsd('<html><body/></html>');
    t.failResult(s);
    t.hasError(s, /not an XML Schema/);
  });

  // ------------------------------------------------------------------
  // Basic instance validation
  // ------------------------------------------------------------------
  t.test('valid order passes', () => {
    const xml = `<?xml version="1.0"?>
<o:Order xmlns:o="urn:order" urgent="true">
  <o:Number>ORD-1</o:Number>
  <o:Date>2024-01-15</o:Date>
  <o:Customer>
    <o:Street>Main St 1</o:Street>
    <o:City>Somewhere</o:City>
  </o:Customer>
  <o:Line id="L1">
    <o:EAN>1234567890123</o:EAN>
    <o:Qty>2</o:Qty>
    <o:Price>10.50</o:Price>
  </o:Line>
  <o:Currency>EUR</o:Currency>
  <o:Total>21.00</o:Total>
</o:Order>`;
    const { r } = validateDoc(ORDER_SCHEMA, xml);
    t.eq(r.valid, true, JSON.stringify(r.errors));
  });

  t.test('wrong order of children fails', () => {
    const xml = `<o:Order xmlns:o="urn:order">
  <o:Number>ORD-1</o:Number>
  <o:Currency>EUR</o:Currency>
  <o:Date>2024-01-15</o:Date>
  <o:Customer><o:Street>s</o:Street><o:City>c</o:City></o:Customer>
  <o:Total>1.00</o:Total>
</o:Order>`;
    const { r } = validateDoc(ORDER_SCHEMA, xml);
    t.eq(r.valid, false);
    t.matches(r.errors[0].message, /content model violation/);
  });

  t.test('missing required child fails', () => {
    const xml = `<o:Order xmlns:o="urn:order">
  <o:Number>ORD-1</o:Number>
</o:Order>`;
    const { r } = validateDoc(ORDER_SCHEMA, xml);
    t.eq(r.valid, false);
    t.matches(r.errors[0].message, /content model violation/);
  });

  t.test('unknown element fails', () => {
    const xml = `<o:Order xmlns:o="urn:order">
  <o:Number>ORD-1</o:Number>
  <o:Date>2024-01-15</o:Date>
  <o:Customer><o:Street>s</o:Street><o:City>c</o:City></o:Customer>
  <o:Bonus>free</o:Bonus>
  <o:Currency>EUR</o:Currency>
  <o:Total>1.00</o:Total>
</o:Order>`;
    const { r } = validateDoc(ORDER_SCHEMA, xml);
    t.eq(r.valid, false);
    t.hasError(r, /unexpected element 'o:Bonus'|unexpected 'o:Bonus'|unexpected element/);
  });

  t.test('maxOccurs=unbounded allows many lines; missing required attr fails', () => {
    const xml = `<o:Order xmlns:o="urn:order">
  <o:Number>x</o:Number>
  <o:Date>2024-01-15</o:Date>
  <o:Customer><o:Street>s</o:Street><o:City>c</o:City></o:Customer>
  <o:Line>
    <o:EAN>1234567890123</o:EAN>
    <o:Qty>1</o:Qty>
    <o:Price>1</o:Price>
  </o:Line>
  <o:Line>
    <o:EAN>9234567890123</o:EAN>
    <o:Qty>1</o:Qty>
    <o:Price>1</o:Price>
  </o:Line>
  <o:Currency>EUR</o:Currency>
  <o:Total>1.00</o:Total>
</o:Order>`;
    const { r } = validateDoc(ORDER_SCHEMA, xml);
    t.eq(r.valid, false);
    t.hasError(r, /required attribute 'id' is missing/);
  });

  // ------------------------------------------------------------------
  // Simple types and facets
  // ------------------------------------------------------------------
  t.test('pattern facet', () => {
    const xml = (ean) => `<o:Order xmlns:o="urn:order">
  <o:Number>x</o:Number><o:Date>2024-01-15</o:Date>
  <o:Customer><o:Street>s</o:Street><o:City>c</o:City></o:Customer>
  <o:Line id="a"><o:EAN>${ean}</o:EAN><o:Qty>1</o:Qty><o:Price>1</o:Price></o:Line>
  <o:Currency>EUR</o:Currency><o:Total>1.00</o:Total>
</o:Order>`;
    t.eq(validateDoc(ORDER_SCHEMA, xml('1234567890123')).r.valid, true);
    const bad = validateDoc(ORDER_SCHEMA, xml('12345'));
    t.eq(bad.r.valid, false);
    t.hasError(bad.r, /does not match pattern/);
  });

  t.test('enumeration facet', () => {
    const xml = (cur) => `<o:Order xmlns:o="urn:order">
  <o:Number>x</o:Number><o:Date>2024-01-15</o:Date>
  <o:Customer><o:Street>s</o:Street><o:City>c</o:City></o:Customer>
  <o:Line id="a"><o:EAN>1234567890123</o:EAN><o:Qty>1</o:Qty><o:Price>1</o:Price></o:Line>
  <o:Currency>${cur}</o:Currency><o:Total>1.00</o:Total>
</o:Order>`;
    t.eq(validateDoc(ORDER_SCHEMA, xml('USD')).r.valid, true);
    const bad = validateDoc(ORDER_SCHEMA, xml('CHF'));
    t.eq(bad.r.valid, false);
    t.hasError(bad.r, /enumerated values/);
  });

  t.test('decimal facets: totalDigits and fractionDigits', () => {
    const xml = (total) => `<o:Order xmlns:o="urn:order">
  <o:Number>x</o:Number><o:Date>2024-01-15</o:Date>
  <o:Customer><o:Street>s</o:Street><o:City>c</o:City></o:Customer>
  <o:Line id="a"><o:EAN>1234567890123</o:EAN><o:Qty>1</o:Qty><o:Price>${total}</o:Price></o:Line>
  <o:Currency>EUR</o:Currency><o:Total>1.00</o:Total>
</o:Order>`;
    t.eq(validateDoc(ORDER_SCHEMA, xml('12345678.91')).r.valid, true);
    const tooManyFractions = validateDoc(ORDER_SCHEMA, xml('1.234'));
    t.eq(tooManyFractions.r.valid, false);
    t.hasError(tooManyFractions.r, /fraction digits/);
    const tooManyDigits = validateDoc(ORDER_SCHEMA, xml('12345678901.00'));
    t.eq(tooManyDigits.r.valid, false);
    t.hasError(tooManyDigits.r, /total digits/);
  });

  t.test('built-in lexical validation: date, int, boolean, decimal', () => {
    const cases = [
      ['o:Date', '2024-13-01', false],
      ['o:Date', '2024-02-30', false],
      ['o:Date', '2024-02-29', true],
      ['o:Date', 'not-a-date', false],
    ];
    for (const [el, value, ok] of cases) {
      const xml = `<o:Order xmlns:o="urn:order">
        <o:Number>x</o:Number><${el}>${value}</${el}>
        <o:Customer><o:Street>s</o:Street><o:City>c</o:City></o:Customer>
        <o:Line id="a"><o:EAN>1234567890123</o:EAN><o:Qty>1</o:Qty><o:Price>1</o:Price></o:Line>
        <o:Currency>EUR</o:Currency><o:Total>1.00</o:Total>
      </o:Order>`;
      const { r } = validateDoc(ORDER_SCHEMA, xml);
      t.eq(r.valid, ok, `${el}=${value} expected ${ok}, errors: ${JSON.stringify(r.errors)}`);
    }
  });

  t.test('default value applies for empty element', () => {
    const xml = `<o:Order xmlns:o="urn:order">
  <o:Number>x</o:Number><o:Date>2024-01-15</o:Date>
  <o:Customer><o:Street>s</o:Street><o:City>c</o:City></o:Customer>
  <o:Line id="a"><o:EAN>1234567890123</o:EAN><o:Qty>1</o:Qty><o:Price>1</o:Price></o:Line>
  <o:Currency>EUR</o:Currency>
  <o:Total></o:Total>
</o:Order>`;
    const { r } = validateDoc(ORDER_SCHEMA, xml);
    t.eq(r.valid, true, JSON.stringify(r.errors));
  });

  // ------------------------------------------------------------------
  // Attributes
  // ------------------------------------------------------------------
  t.test('unknown attribute fails', () => {
    const xml = `<o:Order xmlns:o="urn:order" bogus="1">
  <o:Number>x</o:Number><o:Date>2024-01-15</o:Date>
  <o:Customer><o:Street>s</o:Street><o:City>c</o:City></o:Customer>
  <o:Currency>EUR</o:Currency><o:Total>1.00</o:Total>
</o:Order>`;
    const { r } = validateDoc(ORDER_SCHEMA, xml);
    t.eq(r.valid, false);
    t.hasError(r, /attribute 'bogus' is not allowed/);
  });

  t.test('xsi attributes are ignored', () => {
    const xml = `<o:Order xmlns:o="urn:order" xmlns:xsi="${XSI}" xsi:schemaLocation="urn:order nope.xsd">
  <o:Number>x</o:Number><o:Date>2024-01-15</o:Date>
  <o:Customer><o:Street>s</o:Street><o:City>c</o:City></o:Customer>
  <o:Line id="a"><o:EAN>1234567890123</o:EAN><o:Qty>1</o:Qty><o:Price>1</o:Price></o:Line>
  <o:Currency>EUR</o:Currency><o:Total>1.00</o:Total>
</o:Order>`;
    const { r } = validateDoc(ORDER_SCHEMA, xml);
    t.eq(r.valid, true, JSON.stringify(r.errors));
  });

  t.test('boolean attribute accepts only true/false/1/0', () => {
    for (const [v, ok] of [['true', true], ['1', true], ['false', true], ['0', true], ['yes', false]]) {
      const xml = `<o:Order xmlns:o="urn:order" urgent="${v}">
  <o:Number>x</o:Number><o:Date>2024-01-15</o:Date>
  <o:Customer><o:Street>s</o:Street><o:City>c</o:City></o:Customer>
  <o:Line id="a"><o:EAN>1234567890123</o:EAN><o:Qty>1</o:Qty><o:Price>1</o:Price></o:Line>
  <o:Currency>EUR</o:Currency><o:Total>1.00</o:Total>
</o:Order>`;
      const { r } = validateDoc(ORDER_SCHEMA, xml);
      t.eq(r.valid, ok, `urgent="${v}"`);
    }
  });

  // ------------------------------------------------------------------
  // Includes and imports
  // ------------------------------------------------------------------
  t.test('include and import resolution', () => {
    const main = `<?xml version="1.0"?>
<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:t="urn:types"
  targetNamespace="urn:main" elementFormDefault="qualified">
  <xs:import namespace="urn:types" schemaLocation="types.xsd"/>
  <xs:include schemaLocation="common.xsd"/>
  <xs:element name="Main" type="t:CodeType"/>
</xs:schema>`;
    const types = `<?xml version="1.0"?>
<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"
  targetNamespace="urn:types" elementFormDefault="qualified">
  <xs:simpleType name="CodeType">
    <xs:restriction base="xs:string"><xs:pattern value="[A-Z]{3}"/></xs:restriction>
  </xs:simpleType>
</xs:schema>`;
    const common = `<?xml version="1.0"?>
<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:m="urn:main"
  targetNamespace="urn:main" elementFormDefault="qualified">
  <xs:complexType name="Extra">
    <xs:sequence><xs:element ref="m:Main"/></xs:sequence>
  </xs:complexType>
</xs:schema>`;
    const s = api.compileXsd({ files: { 'main.xsd': main, 'types.xsd': types, 'common.xsd': common }, entry: 'main.xsd' });
    t.okResult(s);
    t.ok(s.schemaSet.findType('urn:types', 'CodeType'), 'imported type');
    t.ok(s.schemaSet.findType('urn:main', 'Extra'), 'included type');

    const xml = `<Main xmlns="urn:main">ABC</Main>`;
    const doc = api.parseDocument(xml);
    const r = api.validateXsd(doc, s);
    t.eq(r.valid, true, JSON.stringify(r.errors));
    const bad = api.parseDocument(`<Main xmlns="urn:main">abc</Main>`);
    const rb = api.validateXsd(bad, s);
    t.eq(rb.valid, false);
    t.hasError(rb, /pattern/);
  });

  t.test('chameleon include adopts target namespace', () => {
    const main = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:m="urn:main"
      targetNamespace="urn:main" elementFormDefault="qualified">
      <xs:include schemaLocation="cham.xsd"/>
      <xs:element name="M" type="xs:string"/>
    </xs:schema>`;
    const cham = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
      <xs:complexType name="Cham"><xs:sequence><xs:element name="x" type="xs:int"/></xs:sequence></xs:complexType>
    </xs:schema>`;
    const s = api.compileXsd({ files: { 'main.xsd': main, 'cham.xsd': cham }, entry: 'main.xsd' });
    t.okResult(s);
    t.ok(s.schemaSet.findType('urn:main', 'Cham'), 'chameleon type in target ns');
  });

  t.test('missing schemaLocation produces error', () => {
    const main = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:m">
      <xs:import namespace="urn:x" schemaLocation="ghost.xsd"/>
    </xs:schema>`;
    const s = api.compileXsd(main);
    t.failResult(s);
    t.hasError(s, /cannot resolve schemaLocation/);
  });

  t.test('custom load function', () => {
    const main = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:m">
      <xs:include schemaLocation="part.xsd"/>
    </xs:schema>`;
    const s = api.compileXsd(main, { load: (p) => (p === 'part.xsd' ? '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"/>' : null) });
    t.okResult(s);
  });

  // ------------------------------------------------------------------
  // xsi:type and xsi:nil
  // ------------------------------------------------------------------
  t.test('xsi:nil on nillable element', () => {
    const schema = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:n" xmlns:n="urn:n" elementFormDefault="qualified">
      <xs:element name="E" nillable="true" type="xs:date"/>
    </xs:schema>`;
    const doc = api.parseDocument(`<n:E xmlns:n="urn:n" xmlns:xsi="${XSI}" xsi:nil="true"/>`);
    const { r } = { r: api.validateXsd(doc, compile(schema)) };
    t.eq(r.valid, true, JSON.stringify(r.errors));
    const bad = api.parseDocument(`<n:E xmlns:n="urn:n" xmlns:xsi="${XSI}" xsi:nil="true"><x/></n:E>`);
    const rb = api.validateXsd(bad, compile(schema));
    t.eq(rb.valid, false);
  });

  t.test('xsi:type override', () => {
    const schema = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:n" xmlns:n="urn:n" elementFormDefault="qualified">
      <xs:complexType name="Base"><xs:sequence><xs:element name="a" type="xs:string"/></xs:sequence></xs:complexType>
      <xs:complexType name="Derived"><xs:complexContent>
        <xs:extension base="n:Base"><xs:sequence><xs:element name="b" type="xs:int"/></xs:sequence></xs:extension>
      </xs:complexContent></xs:complexType>
      <xs:element name="E" type="n:Base"/>
    </xs:schema>`;
    const s = compile(schema);
    const doc = api.parseDocument(
      `<n:E xmlns:n="urn:n" xmlns:xsi="${XSI}" xsi:type="n:Derived"><n:a>x</n:a><n:b>5</n:b></n:E>`
    );
    const r = api.validateXsd(doc, s);
    t.eq(r.valid, true, JSON.stringify(r.errors));
    // unrelated type rejected
    const schema2 = schema.replace(
      '<xs:element name="E" type="n:Base"/>',
      `<xs:element name="E" type="n:Base"/><xs:complexType name="Other"><xs:sequence><xs:element name="z" type="xs:date"/></xs:sequence></xs:complexType>`
    );
    const s2 = compile(schema2);
    const doc2 = api.parseDocument(
      `<n:E xmlns:n="urn:n" xmlns:xsi="${XSI}" xsi:type="n:Other"><n:a>x</n:a></n:E>`
    );
    const r2 = api.validateXsd(doc2, s2);
    t.eq(r2.valid, false);
    t.hasError(r2, /not derived/);
  });

  // ------------------------------------------------------------------
  // ID / IDREF
  // ------------------------------------------------------------------
  t.test('ID uniqueness and IDREF resolution', () => {
    const schema = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:i" xmlns:i="urn:i" elementFormDefault="qualified">
      <xs:element name="Root">
        <xs:complexType><xs:sequence>
          <xs:element name="A" maxOccurs="unbounded"><xs:complexType><xs:attribute name="id" type="xs:ID" use="required"/></xs:complexType></xs:element>
          <xs:element name="B" maxOccurs="unbounded"><xs:complexType><xs:attribute name="ref" type="xs:IDREF"/></xs:complexType></xs:element>
        </xs:sequence></xs:complexType>
      </xs:element>
    </xs:schema>`;
    const s = compile(schema);
    const good = api.parseDocument(`<i:Root xmlns:i="urn:i"><i:A id="x"/><i:B ref="x"/></i:Root>`);
    t.eq(api.validateXsd(good, s).valid, true);
    const dup = api.parseDocument(`<i:Root xmlns:i="urn:i"><i:A id="x"/><i:A id="x"/><i:B ref="x"/></i:Root>`);
    const rd = api.validateXsd(dup, s);
    t.eq(rd.valid, false);
    t.hasError(rd, /duplicate ID/);
    const missing = api.parseDocument(`<i:Root xmlns:i="urn:i"><i:A id="x"/><i:B ref="y"/></i:Root>`);
    const rm = api.validateXsd(missing, s);
    t.eq(rm.valid, false);
    t.hasError(rm, /does not match any ID/);
  });

  // ------------------------------------------------------------------
  // Lists, unions, wildcards
  // ------------------------------------------------------------------
  t.test('list type', () => {
    const schema = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:l" xmlns:l="urn:l" elementFormDefault="qualified">
      <xs:simpleType name="IntList">
        <xs:list itemType="xs:int"/>
      </xs:simpleType>
      <xs:element name="L" type="l:IntList"/>
    </xs:schema>`;
    const s = compile(schema);
    t.eq(api.validateXsd(api.parseDocument('<l:L xmlns:l="urn:l">1 2 3</l:L>'), s).valid, true);
    const bad = api.validateXsd(api.parseDocument('<l:L xmlns:l="urn:l">1 x 3</l:L>'), s);
    t.eq(bad.valid, false);
    t.hasError(bad, /list item/);
  });

  t.test('union type', () => {
    const schema = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:u" xmlns:u="urn:u" elementFormDefault="qualified">
      <xs:simpleType name="CodeOrNum">
        <xs:union>
          <xs:simpleType><xs:restriction base="xs:string"><xs:pattern value="[A-Z]{2}"/></xs:restriction></xs:simpleType>
          <xs:simpleType><xs:restriction base="xs:positiveInteger"/></xs:simpleType>
        </xs:union>
      </xs:simpleType>
      <xs:element name="U" type="u:CodeOrNum"/>
    </xs:schema>`;
    const s = compile(schema);
    t.eq(api.validateXsd(api.parseDocument('<u:U xmlns:u="urn:u">AB</u:U>'), s).valid, true);
    t.eq(api.validateXsd(api.parseDocument('<u:U xmlns:u="urn:u">42</u:U>'), s).valid, true);
    const bad = api.validateXsd(api.parseDocument('<u:U xmlns:u="urn:u">abc</u:U>'), s);
    t.eq(bad.valid, false);
    t.hasError(bad, /union/);
  });

  t.test('xs:any wildcard with lax processing', () => {
    const schema = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:w" xmlns:w="urn:w" elementFormDefault="qualified">
      <xs:element name="W">
        <xs:complexType><xs:sequence>
          <xs:element name="a" type="xs:string"/>
          <xs:any namespace="##any" processContents="lax" minOccurs="0" maxOccurs="unbounded"/>
        </xs:sequence></xs:complexType>
      </xs:element>
      <xs:element name="declared" type="xs:int"/>
    </xs:schema>`;
    const s = compile(schema);
    const good = api.parseDocument('<w:W xmlns:w="urn:w"><w:a>x</w:a><w:declared>5</w:declared></w:W>');
    t.eq(api.validateXsd(good, s).valid, true, 'declared lax element validated');
    // invalid content of a lax-matched element still fails
    const bad = api.validateXsd(api.parseDocument('<w:W xmlns:w="urn:w"><w:a>x</w:a><w:declared>nope</w:declared></w:W>'), s);
    t.eq(bad.valid, false, 'lax validates when declaration exists');
    // unknown element is allowed under lax
    const unk = api.validateXsd(api.parseDocument('<w:W xmlns:w="urn:w"><w:a>x</w:a><w:whatever/></w:W>'), s);
    t.eq(unk.valid, true, 'unknown element under lax is skipped');
  });

  t.test('xs:any ##other rejects target namespace elements', () => {
    const schema = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:w" xmlns:w="urn:w" elementFormDefault="qualified">
      <xs:element name="W">
        <xs:complexType><xs:sequence>
          <xs:element name="a" type="xs:string"/>
          <xs:any namespace="##other" processContents="skip"/>
        </xs:sequence></xs:complexType>
      </xs:element>
    </xs:schema>`;
    const s = compile(schema);
    t.eq(api.validateXsd(api.parseDocument('<w:W xmlns:w="urn:w"><w:a>x</w:a><e xmlns="urn:else"/></w:W>'), s).valid, true);
    const bad = api.validateXsd(api.parseDocument('<w:W xmlns:w="urn:w"><w:a>x</w:a><w:e/></w:W>'), s);
    t.eq(bad.valid, false);
  });

  // ------------------------------------------------------------------
  // Substitution groups
  // ------------------------------------------------------------------
  t.test('substitution groups', () => {
    const schema = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:s" xmlns:s="urn:s" elementFormDefault="qualified">
      <xs:element name="Payment" type="xs:string"/>
      <xs:element name="CardPayment" type="xs:string" substitutionGroup="s:Payment"/>
      <xs:complexType name="T"><xs:sequence><xs:element ref="s:Payment"/></xs:sequence></xs:complexType>
      <xs:element name="Order"><xs:complexType><xs:sequence><xs:element ref="s:Payment"/></xs:sequence></xs:complexType></xs:element>
    </xs:schema>`;
    const s = compile(schema);
    const doc = api.parseDocument('<s:Order xmlns:s="urn:s"><s:CardPayment>x</s:CardPayment></s:Order>');
    const r = api.validateXsd(doc, s);
    t.eq(r.valid, true, JSON.stringify(r.errors));
    const bad = api.validateXsd(api.parseDocument('<s:Order xmlns:s="urn:s"><s:Other>x</s:Other></s:Order>'), s);
    t.eq(bad.valid, false);
  });

  // ------------------------------------------------------------------
  // Extension / simpleContent
  // ------------------------------------------------------------------
  t.test('simpleContent extension with attributes', () => {
    const schema = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:c" xmlns:c="urn:c" elementFormDefault="qualified">
      <xs:complexType name="AmountType">
        <xs:simpleContent>
          <xs:extension base="xs:decimal">
            <xs:attribute name="currencyID" type="xs:string" use="required"/>
          </xs:extension>
        </xs:simpleContent>
      </xs:complexType>
      <xs:element name="A" type="c:AmountType"/>
    </xs:schema>`;
    const s = compile(schema);
    const good = api.parseDocument('<c:A xmlns:c="urn:c" currencyID="EUR">12.50</c:A>');
    t.eq(api.validateXsd(good, s).valid, true);
    const badDecimal = api.validateXsd(api.parseDocument('<c:A xmlns:c="urn:c" currencyID="EUR">abc</c:A>'), s);
    t.eq(badDecimal.valid, false);
    t.hasError(badDecimal, /decimal/);
    const missingAttr = api.validateXsd(api.parseDocument('<c:A xmlns:c="urn:c">12.50</c:A>'), s);
    t.eq(missingAttr.valid, false);
    t.hasError(missingAttr, /required attribute/);
  });

  t.test('complexContent extension appends model', () => {
    const schema = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:x" xmlns:x="urn:x" elementFormDefault="qualified">
      <xs:complexType name="Base"><xs:sequence>
        <xs:element name="a" type="xs:string"/>
      </xs:sequence></xs:complexType>
      <xs:complexType name="Ext"><xs:complexContent>
        <xs:extension base="x:Base"><xs:sequence>
          <xs:element name="b" type="xs:string"/>
        </xs:sequence></xs:extension>
      </xs:complexContent></xs:complexType>
      <xs:element name="E" type="x:Ext"/>
    </xs:schema>`;
    const s = compile(schema);
    t.eq(
      api.validateXsd(api.parseDocument('<x:E xmlns:x="urn:x"><x:a>1</x:a><x:b>2</x:b></x:E>'), s).valid,
      true
    );
    const r = api.validateXsd(api.parseDocument('<x:E xmlns:x="urn:x"><x:b>2</x:b><x:a>1</x:a></x:E>'), s);
    t.eq(r.valid, false); // base model comes first
  });

  // ------------------------------------------------------------------
  // Root element selection
  // ------------------------------------------------------------------
  t.test('unknown root element gives helpful error', () => {
    const doc = api.parseDocument('<Order><Number>x</Number></Order>');
    const s = compile(ORDER_SCHEMA);
    const r = api.validateXsd(doc, s);
    t.eq(r.valid, false);
    t.matches(r.errors[0].message, /no global element declaration/);
    // 'Order' is declared qualified in urn:order -> no-namespace Order does not match
  });

  t.test('explicit root option', () => {
    const schema = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:r" xmlns:r="urn:r" elementFormDefault="qualified">
      <xs:element name="A" type="xs:string"/>
      <xs:element name="B" type="xs:int"/>
    </xs:schema>`;
    const s = compile(schema);
    const doc = api.parseDocument('<r:A xmlns:r="urn:r">hello</r:A>');
    const r = api.validateXsd(doc, s, { root: { ns: 'urn:r', local: 'B' } });
    t.eq(r.valid, false);
    t.hasError(r, /not a valid xs:int/);
  });
};
