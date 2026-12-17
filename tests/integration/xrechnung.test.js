'use strict';
/**
 * XRechnung integration tests: the official KoSIT schematron (BR-DE rules)
 * plus the UBL 2.1 schema, applied to a hand-crafted valid XRechnung invoice
 * and systematic mutations with expected rule IDs.
 *
 * NOTE: needs the downloaded fixtures (npm run fetch-fixtures).
 */
const fs = require('fs');
const path = require('path');
const H = require('./helpers');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'xrechnung', 'xrechnung-ubl-valid.xml');

module.exports = function (t) {
  if (!fs.existsSync(path.join(H.DATA, 'xrechnung-schematron')) || !fs.existsSync(FIXTURE)) {
    console.log('SKIP xrechnung tests (fixtures missing - run npm run fetch-fixtures)');
    return;
  }

  const api = H.loadApi();

  const compileAll = () => {
    const xsd = H.compileUblXsd(api);
    const sch = H.compileXRechnung(api, 'ubl');
    return { xsd, sch };
  };

  /** Mutate the fixture: fn receives the documentElement node. */
  function mutate(fn) {
    const xml = fs.readFileSync(FIXTURE, 'utf8');
    const doc = api.parseDocument(xml);
    fn(doc.doc.documentElement, doc);
    return doc;
  }

  function find(el, local, ns) {
    for (const c of el.children) {
      if (c.kind === 'element' && c.local === local && (ns === undefined || c.ns === ns)) return c;
    }
    return null;
  }

  function deepFind(el, local) {
    for (const c of el.children) {
      if (c.kind === 'element') {
        if (c.local === local) return c;
        const r = deepFind(c, local);
        if (r) return r;
      }
    }
    return null;
  }

  function remove(el, child) {
    const i = el.children.indexOf(child);
    if (i >= 0) el.children.splice(i, 1);
  }

  function setText(el, value) {
    const t = el.children.find((c) => c.kind === 'text');
    if (t) t.value = value;
    else el.children.push({ kind: 'text', value, name: '', ns: null, local: null, parent: el, children: null, index: 999999, line: el.line, column: el.column });
  }

  // ---- positive case -------------------------------------------------
  t.test('valid XRechnung invoice passes XSD + BR-DE schematron', () => {
    const { xsd, sch } = compileAll();
    const doc = api.parseDocument(fs.readFileSync(FIXTURE, 'utf8'));
    t.ok(doc.ok, 'fixture parses');
    const rXsd = api.validateXsd(doc, xsd);
    t.eq(rXsd.valid, true, 'XSD valid, errors: ' + JSON.stringify(rXsd.errors.slice(0, 3)));
    const rSch = api.validateSchematron(doc, sch);
    t.eq(rSch.valid, true, 'schematron valid, failed: ' + rSch.failedAsserts.map((f) => f.id).join(','));
    t.eq(rSch.failedAsserts.length, 0);
  });

  // ---- mutations with expected rule ids -------------------------------
  const cases = [
    {
      id: 'BR-DE-1',
      desc: 'PAYMENT INSTRUCTIONS (BG-16) removed',
      fn: (el) => remove(el, find(el, 'PaymentMeans')),
    },
    {
      id: 'BR-DE-2',
      desc: 'SELLER CONTACT removed',
      fn: (el) => {
        const party = deepFind(el, 'AccountingSupplierParty').children.find(
          (c) => c.kind === 'element' && c.local === 'Party'
        );
        remove(party, find(party, 'Contact'));
      },
    },
    {
      id: 'BR-DE-3',
      desc: 'Seller city removed',
      fn: (el) => {
        const addr = deepFind(el.children.find((c) => c.kind === 'element' && c.local === 'AccountingSupplierParty'), 'PostalAddress');
        remove(addr, find(addr, 'CityName'));
      },
    },
    {
      id: 'BR-DE-4',
      desc: 'Seller post code removed',
      fn: (el) => {
        const addr = deepFind(el.children.find((c) => c.kind === 'element' && c.local === 'AccountingSupplierParty'), 'PostalAddress');
        remove(addr, find(addr, 'PostalZone'));
      },
    },
    {
      id: 'BR-DE-5',
      desc: 'Seller contact point (BT-41) removed',
      fn: (el) => {
        const contact = deepFind(el.children.find((c) => c.kind === 'element' && c.local === 'AccountingSupplierParty'), 'Contact');
        remove(contact, find(contact, 'Name'));
      },
    },
    {
      id: 'BR-DE-6',
      desc: 'Seller telephone removed',
      fn: (el) => {
        const contact = deepFind(el.children.find((c) => c.kind === 'element' && c.local === 'AccountingSupplierParty'), 'Contact');
        remove(contact, find(contact, 'Telephone'));
      },
    },
    {
      id: 'BR-DE-7',
      desc: 'Seller email removed',
      fn: (el) => {
        const contact = deepFind(el.children.find((c) => c.kind === 'element' && c.local === 'AccountingSupplierParty'), 'Contact');
        remove(contact, find(contact, 'ElectronicMail'));
      },
    },
    {
      id: 'BR-DE-8',
      desc: 'Buyer city removed',
      fn: (el) => {
        const addr = deepFind(el.children.find((c) => c.kind === 'element' && c.local === 'AccountingCustomerParty'), 'PostalAddress');
        remove(addr, find(addr, 'CityName'));
      },
    },
    {
      id: 'BR-DE-9',
      desc: 'Buyer post code removed',
      fn: (el) => {
        const addr = deepFind(el.children.find((c) => c.kind === 'element' && c.local === 'AccountingCustomerParty'), 'PostalAddress');
        remove(addr, find(addr, 'PostalZone'));
      },
    },
    {
      id: 'BR-DE-14',
      desc: 'VAT category rate (BT-119) removed from tax subtotal',
      fn: (el) => {
        const subtotal = el.children.find((c) => c.kind === 'element' && c.local === 'TaxTotal')
          .children.find((c) => c.kind === 'element' && c.local === 'TaxSubtotal');
        const tax = find(subtotal, 'TaxCategory');
        remove(tax, find(tax, 'Percent'));
      },
    },
    {
      id: 'BR-DE-15',
      desc: 'Leitweg-ID (BuyerReference) removed',
      fn: (el) => remove(el, find(el, 'BuyerReference')),
    },
    {
      id: 'BR-DE-17',
      desc: 'invalid invoice type code',
      fn: (el) => setText(find(el, 'InvoiceTypeCode'), '999'),
    },
    {
      id: 'BR-DE-19',
      desc: 'SEPA payment with invalid IBAN',
      fn: (el) => {
        const acc = deepFind(el, 'PayeeFinancialAccount');
        setText(acc.children.find((c) => c.kind === 'element' && c.local === 'ID'), 'not-an-iban-123');
      },
    },
    {
      id: 'BR-DE-21',
      desc: 'wrong CustomizationID (specification identifier)',
      fn: (el) => setText(find(el, 'CustomizationID'), 'urn:cen.eu:en16931:2017'),
    },
    {
      id: 'BR-DE-27',
      desc: 'telephone with fewer than three digits',
      fn: (el) => {
        const contact = deepFind(el.children.find((c) => c.kind === 'element' && c.local === 'AccountingSupplierParty'), 'Contact');
        setText(find(contact, 'Telephone'), 'abc');
      },
    },
    {
      id: 'BR-DE-28',
      desc: 'email with two @ characters',
      fn: (el) => {
        const contact = deepFind(el.children.find((c) => c.kind === 'element' && c.local === 'AccountingSupplierParty'), 'Contact');
        setText(find(contact, 'ElectronicMail'), 'a@b@example.example');
      },
    },
  ];

  for (const { id, desc, fn } of cases) {
    t.test(`mutation fires ${id}: ${desc}`, () => {
      const { sch } = compileAll();
      const doc = mutate(fn);
      const r = api.validateSchematron(doc, sch);
      if (!r.ok) {
        t.fail('engine errors: ' + JSON.stringify(r.errors.slice(0, 2)));
        return;
      }
      const fired = r.failedAsserts.map((f) => f.id);
      t.ok(
        fired.includes(id),
        `expected ${id} to fire; fired: ${JSON.stringify(fired.slice(0, 12))}`
      );
    });
  }

  t.test('PEPPOL profile violation fires PEPPOL-EN16931-R001', () => {
    const { sch } = compileAll();
    const doc = mutate((el) => remove(el, find(el, 'ProfileID')));
    const r = api.validateSchematron(doc, sch);
    const fired = r.failedAsserts.map((f) => f.id);
    t.ok(fired.includes('PEPPOL-EN16931-R001'), 'R001 fired, got ' + JSON.stringify(fired.slice(0, 8)));
  });

  t.test('combined XSD+schematron API (api.validate)', () => {
    const { xsd, sch } = compileAll();
    const doc = api.parseDocument(fs.readFileSync(FIXTURE, 'utf8'));
    const combined = api.validate(doc, { xsd, schematron: sch });
    t.eq(combined.valid, true, 'combined valid');
    // break it
    const doc2 = mutate((el) => remove(el, find(el, 'PaymentMeans')));
    const combined2 = api.validate(doc2, { xsd, schematron: sch });
    t.eq(combined2.valid, false);
    t.eq(combined2.xsd.valid, true);
    t.eq(combined2.schematron.valid, false);
    t.ok(combined2.schematron.failedAsserts.some((f) => f.id === 'BR-DE-1'));
  });
};
