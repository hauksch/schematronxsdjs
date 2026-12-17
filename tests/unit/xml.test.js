'use strict';
const api = require('../../dist/schematron-xsd-validator.js')();

module.exports = function (t) {
  // ---- basic parsing ----
  t.test('parses simple document', () => {
    const r = api.parseDocument('<root><a>1</a><b>2</b></root>');
    t.okResult(r);
    t.eq(r.doc.documentElement.name, 'root');
    const kids = api.Xml.childElements(r.doc.documentElement);
    t.eq(kids.length, 2);
    t.eq(kids[0].name, 'a');
    t.eq(api.Xml.nodeStringValue(kids[0]), '1');
  });

  t.test('parses self-closing elements', () => {
    const r = api.parseDocument('<root><a/><b></b></root>');
    t.okResult(r);
    t.eq(api.Xml.childElements(r.doc.documentElement).length, 2);
  });

  t.test('text nodes are merged across CDATA boundaries', () => {
    const r = api.parseDocument('<root><a>x<![CDATA[y]]>z</a></root>');
    const a = api.Xml.childElements(r.doc.documentElement)[0];
    const texts = a.children.filter((c) => c.kind === 'text');
    t.eq(texts.length, 1);
    t.eq(texts[0].value, 'xyz');
  });

  t.test('comments and PIs are nodes', () => {
    const r = api.parseDocument('<root><!-- note --><a/><?pi data?></root>');
    const kinds = r.doc.documentElement.children.map((c) => c.kind);
    t.eq(JSON.stringify(kinds), JSON.stringify(['comment', 'element', 'pi']));
  });

  t.test('xml declaration and prolog', () => {
    const r = api.parseDocument('<?xml version="1.0" encoding="UTF-8"?><root/>');
    t.okResult(r);
    t.eq(r.doc.documentElement.name, 'root');
  });

  t.test('UTF-8 byte input and BOM', () => {
    const text = '<?xml version="1.0"?><root><a>äöü</a></root>';
    const bytes = Buffer.from(text, 'utf8');
    const r = api.parseDocument(new Uint8Array(bytes));
    t.okResult(r);
    t.eq(api.Xml.nodeStringValue(r.doc.documentElement), 'äöü');
    const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]);
    const r2 = api.parseDocument(new Uint8Array(withBom));
    t.okResult(r2);
  });

  t.test('CRLF line endings are normalized', () => {
    const r = api.parseDocument('<root>\r\n  <a>line1\r\nline2</a>\r\n</root>');
    t.okResult(r);
    const a = api.Xml.childElements(r.doc.documentElement)[0];
    t.eq(api.Xml.nodeStringValue(a), 'line1\nline2');
  });

  // ---- entities ----
  t.test('predefined entities', () => {
    const r = api.parseDocument('<root><a>&lt;&amp;&gt;&quot;&apos;</a></root>');
    const a = api.Xml.childElements(r.doc.documentElement)[0];
    t.eq(api.Xml.nodeStringValue(a), '<&>"\'');
  });

  t.test('numeric character references', () => {
    const r = api.parseDocument('<root><a>&#65;&#x42;&#X43;</a></root>');
    const a = api.Xml.childElements(r.doc.documentElement)[0];
    t.eq(api.Xml.nodeStringValue(a), 'ABC');
  });

  t.test('internal DTD entities', () => {
    const doc =
      '<!DOCTYPE root [<!ENTITY foo "bar"><!ENTITY composed "&foo;-baz">]>' +
      '<root><a>&composed;</a></root>';
    const r = api.parseDocument(doc);
    const a = api.Xml.childElements(r.doc.documentElement)[0];
    t.eq(api.Xml.nodeStringValue(a), 'bar-baz');
  });

  t.test('external DTD subset is skipped gracefully', () => {
    const doc = '<!DOCTYPE root SYSTEM "http://example.com/nope.dtd"><root><a>x</a></root>';
    const r = api.parseDocument(doc);
    t.okResult(r);
    t.eq(api.Xml.nodeStringValue(r.doc.documentElement), 'x');
  });

  t.test('undefined entity is a well-formedness error', () => {
    const r = api.parseDocument('<root><a>&nope;</a></root>');
    t.failResult(r);
    t.hasError(r, /undefined entity/);
  });

  t.test('attribute values are whitespace-normalized', () => {
    // literal whitespace -> space; character references stay literal (XML spec)
    const r = api.parseDocument('<root a="x&#10;y&#32;z  w"/>');
    const attr = api.Xml.attrNodes(r.doc.documentElement)[0];
    t.eq(attr.value, 'x\ny z  w');
    const r2 = api.parseDocument('<root a="x\ny\tz"/>');
    t.eq(api.Xml.attrNodes(r2.doc.documentElement)[0].value, 'x y z');
  });

  // ---- well-formedness errors ----
  t.test('unclosed element', () => {
    t.failResult(api.parseDocument('<root><a></root>'));
  });

  t.test('mismatched end tag', () => {
    const r = api.parseDocument('<root><a></b></root>');
    t.failResult(r);
    t.hasError(r, /mismatched end tag/);
  });

  t.test('duplicate attribute', () => {
    t.failResult(api.parseDocument('<root a="1" a="2"/>'));
  });

  t.test('duplicate attribute with same namespace', () => {
    const doc = '<root xmlns:p="urn:x" xmlns:q="urn:x" p:a="1" q:a="2"/>';
    t.failResult(api.parseDocument(doc));
  });

  t.test('< in attribute value', () => {
    t.failResult(api.parseDocument('<root a="x<y"/>'));
  });

  t.test('content after root', () => {
    t.failResult(api.parseDocument('<root/><extra/>'));
  });

  t.test('error carries line/column', () => {
    const r = api.parseDocument('<root>\n  <a>\n  </b>\n</root>');
    t.failResult(r);
    t.eq(r.errors[0].line, 3);
  });

  // ---- namespaces ----
  t.test('default namespace', () => {
    const r = api.parseDocument('<root xmlns="urn:default"><a/></root>');
    const rootEl = r.doc.documentElement;
    t.eq(rootEl.ns, 'urn:default');
    t.eq(api.Xml.childElements(rootEl)[0].ns, 'urn:default');
  });

  t.test('prefix namespaces and attributes', () => {
    const r = api.parseDocument('<root xmlns:p="urn:p"><p:a p:attr="v" plain="w"/></root>');
    const a = api.Xml.childElements(r.doc.documentElement)[0];
    t.eq(a.ns, 'urn:p');
    const attrs = api.Xml.attrNodes(a);
    t.eq(attrs[0].ns, 'urn:p');
    t.eq(attrs[1].ns, null);
  });

  t.test('namespace redefinition in nested scope', () => {
    const r = api.parseDocument(
      '<root xmlns:p="urn:outer"><p:a xmlns:p="urn:inner"><p:b/></p:a><p:c/></root>'
    );
    const a = api.Xml.childElements(r.doc.documentElement)[0];
    const c = api.Xml.childElements(r.doc.documentElement)[1];
    t.eq(a.ns, 'urn:inner');
    t.eq(api.Xml.childElements(a)[0].ns, 'urn:inner');
    t.eq(c.ns, 'urn:outer');
  });

  t.test('default namespace undeclaration', () => {
    const r = api.parseDocument('<root xmlns="urn:x"><a xmlns=""><b/></a><c/></root>');
    const el = api.Xml.childElements(r.doc.documentElement);
    // xmlns="" applies to the declaring element itself
    t.eq(el[0].ns, null);
    t.eq(api.Xml.childElements(el[0])[0].ns, null);
    t.eq(el[1].ns, 'urn:x');
  });

  t.test('undeclared prefix is an error', () => {
    t.failResult(api.parseDocument('<root><p:a/></root>'));
    t.okResult(api.parseDocument('<root><p:a/></root>', { ignoreUndeclaredPrefix: true }));
  });

  t.test('xmlns attributes are not attribute nodes', () => {
    const r = api.parseDocument('<root xmlns="urn:x" xmlns:p="urn:p"><p:a/></root>');
    t.eq(api.Xml.attrNodes(r.doc.documentElement).length, 0);
    t.eq(api.Xml.attrNodes(api.Xml.childElements(r.doc.documentElement)[0]).length, 0);
  });

  // ---- document order / paths ----
  t.test('document order indexes are assigned in pre-order', () => {
    const r = api.parseDocument('<root><a><b/></a><c/></root>');
    const el = r.doc.documentElement;
    t.ok(el.index < api.Xml.childElements(el)[0].index);
    t.ok(api.Xml.childElements(el)[0].index < api.Xml.childElements(api.Xml.childElements(el)[0])[0].index);
  });

  t.test('nodePath produces XSLT-ish paths', () => {
    const r = api.parseDocument('<root><a><b x="1"/></a><a><b/></a></root>');
    const el = r.doc.documentElement;
    const bs = el.children[0].children;
    t.eq(api.Xml.nodePath(bs[0]), '/root/a[1]/b');
    t.eq(api.Xml.nodePath(bs[0].children[0]), '/root/a[1]/b/@x');
    t.eq(api.Xml.nodePath(el.children[1].children[0]), '/root/a[2]/b');
  });

  t.test('serialize round-trip', () => {
    const doc = '<root xmlns:p="urn:p"><p:a attr="1">text &amp; more</p:a><!-- c --></root>';
    const r = api.parseDocument(doc);
    const out = api.Xml.serialize(r.doc.root);
    const r2 = api.parseDocument(out);
    t.okResult(r2);
    t.eq(api.Xml.serialize(r2.doc.root), out);
  });
};
