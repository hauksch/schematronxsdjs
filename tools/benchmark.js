#!/usr/bin/env node
'use strict';
/**
 * Performance benchmark for schematronxsdjs.
 *
 * Metrics (each measured over N iterations with warmup, reporting median):
 *
 *   parse-ms      XML parse of a representative document (per document)
 *   xsd-compile   XSD schema-set compilation (per tree)
 *   sch-compile   Schematron compilation (per schematron)
 *   xsd-validate  XSD validation throughput (per document, warm compiled set)
 *   sch-validate  Schematron validation throughput (per document, warm compiled)
 *   combined      XSD + schematron pipeline (per document)
 *
 * The document sizes are: small (1 line), medium (30 lines), large (500 lines).
 * Uses tests/fixtures + cached schematron (no network needed).
 */
const fs = require('fs');
const path = require('path');

const api = require('../dist/schematron-xsd-validator.js')();

const DATA = path.join(__dirname, '..', 'tests', 'data');
const CACHE = path.join(__dirname, '..', 'examples', 'xrechnung-3.0', 'xrechnung-3.0.2.cache.json');

// ------------------------------------------------------------------
// benchmark harness: median of R repeated measurements
// ------------------------------------------------------------------

function bench(label, iterations, warmup, fn) {
  // warmup
  for (let i = 0; i < warmup; i++) fn();
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = process.hrtime.bigint();
    fn();
    const t1 = process.hrtime.bigint();
    samples.push(Number(t1 - t0) / 1e6); // ms
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)];
  const p95 = samples[Math.floor(samples.length * 0.95)];
  return { label, median: +median.toFixed(3), p95: +p95.toFixed(3), iterations };
}

function rate(label, seconds, iterations) {
  return { label, median: +(seconds / iterations * 1000).toFixed(3), iterations, opsPerSec: Math.round(iterations / seconds) };
}

function benchOps(label, seconds, warmup, fn) {
  // warmup
  const w0 = process.hrtime.bigint();
  let count = 0;
  while (Number(process.hrtime.bigint() - w0) / 1e9 < 1) { fn(); count++; }
  // measure
  const t0 = process.hrtime.bigint();
  let ops = 0;
  while (Number(process.hrtime.bigint() - t0) / 1e9 < seconds) { fn(); ops++; }
  const elapsed = Number(process.hrtime.bigint() - t0) / 1e9;
  return { label, opsPerSec: Math.round(ops / elapsed), totalMs: +(elapsed * 1000).toFixed(1), ops };
}

// ------------------------------------------------------------------
// document generators
// ------------------------------------------------------------------

function generateInvoice(nLines) {
  const lines = [];
  let total = 0;
  for (let i = 1; i <= nLines; i++) {
    const qty = 1 + (i % 5);
    const price = ((i * 7.3) % 100).toFixed(2);
    const amount = (qty * parseFloat(price)).toFixed(2);
    total += parseFloat(amount);
    lines.push(`  <cac:InvoiceLine>
    <cbc:ID>${i}</cbc:ID>
    <cbc:InvoicedQuantity unitCode="HUR">${qty}</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="EUR">${amount}</cbc:LineExtensionAmount>
    <cac:Item>
      <cbc:name>Service ${i}</cbc:name>
      <cac:ClassifiedTaxCategory>
        <cbc:ID>S</cbc:ID>
        <cbc:Percent>19.00</cbc:Percent>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:ClassifiedTaxCategory>
    </cac:Item>
    <cac:Price>
      <cbc:PriceAmount currencyID="EUR">${price}</cbc:PriceAmount>
    </cac:Price>
  </cac:InvoiceLine>`);
  }
  const tax = (total * 0.19).toFixed(2);
  const gross = (total + parseFloat(tax)).toFixed(2);
  return `<?xml version="1.0" encoding="UTF-8"?>
<ubl:Invoice xmlns:ubl="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
             xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
             xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</cbc:CustomizationID>
  <cbc:ProfileID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</cbc:ProfileID>
  <cbc:ID>BENCH-${nLines}</cbc:ID>
  <cbc:IssueDate>2024-06-15</cbc:IssueDate>
  <cbc:DueDate>2024-07-15</cbc:DueDate>
  <cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>
  <cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
  <cbc:BuyerReference>04011000-12345-66</cbc:BuyerReference>
  <cac:AccountingSupplierParty>
    <cac:Party>
      <cbc:EndpointID schemeID="EM">seller@example.example</cbc:EndpointID>
      <cac:PostalAddress>
        <cbc:StreetName>Musterstraße 1</cbc:StreetName>
        <cbc:CityName>Musterstadt</cbc:CityName>
        <cbc:PostalZone>12345</cbc:PostalZone>
        <cac:Country><cbc:IdentificationCode>DE</cbc:IdentificationCode></cac:Country>
      </cac:PostalAddress>
      <cac:PartyTaxScheme>
        <cbc:CompanyID>DE123456789</cbc:CompanyID>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:PartyTaxScheme>
      <cac:PartyLegalEntity>
        <cbc:RegistrationName>Musterhandel GmbH</cbc:RegistrationName>
      </cac:PartyLegalEntity>
      <cac:Contact>
        <cbc:Name>Max Mustermann</cbc:Name>
        <cbc:Telephone>+4930123456</cbc:Telephone>
        <cbc:ElectronicMail>seller@example.example</cbc:ElectronicMail>
      </cac:Contact>
    </cac:Party>
  </cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty>
    <cac:Party>
      <cbc:EndpointID schemeID="EM">buyer@example.example</cbc:EndpointID>
      <cac:PostalAddress>
        <cbc:StreetName>Käuferstraße 2</cbc:StreetName>
        <cbc:CityName>Andersdorf</cbc:CityName>
        <cbc:PostalZone>54321</cbc:PostalZone>
        <cac:Country><cbc:IdentificationCode>DE</cbc:IdentificationCode></cac:Country>
      </cac:PostalAddress>
      <cac:PartyTaxScheme>
        <cbc:CompanyID>DE987654321</cbc:CompanyID>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:PartyTaxScheme>
      <cac:PartyLegalEntity>
        <cbc:RegistrationName>Abnehmer AG</cbc:RegistrationName>
      </cac:PartyLegalEntity>
      <cac:Contact>
        <cbc:Name>Erika Kaufmann</cbc:Name>
        <cbc:ElectronicMail>buyer@example.example</cbc:ElectronicMail>
      </cac:Contact>
    </cac:Party>
  </cac:AccountingCustomerParty>
  <cac:PaymentMeans>
    <cbc:PaymentMeansCode>58</cbc:PaymentMeansCode>
    <cac:PayeeFinancialAccount>
      <cbc:ID>DE02120300000000202051</cbc:ID>
    </cac:PayeeFinancialAccount>
  </cac:PaymentMeans>
  <cac:Delivery><cbc:ActualDeliveryDate>2024-06-15</cbc:ActualDeliveryDate></cac:Delivery>
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="EUR">${tax}</cbc:TaxAmount>
    <cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="EUR">${total.toFixed(2)}</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="EUR">${tax}</cbc:TaxAmount>
      <cac:TaxCategory>
        <cbc:ID>S</cbc:ID>
        <cbc:Percent>19.00</cbc:Percent>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:TaxCategory>
    </cac:TaxSubtotal>
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="EUR">${total.toFixed(2)}</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="EUR">${total.toFixed(2)}</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="EUR">${gross}</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="EUR">${gross}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
${lines.join('\n')}
</ubl:Invoice>`;
}

// ------------------------------------------------------------------
// main
// ------------------------------------------------------------------

function main() {
  const cache = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
  const sizes = [1, 30, 500];
  const docs = {};
  for (const n of sizes) docs[n] = generateInvoice(n);

  // pre-compile XSD + schematron (not timed per-iteration)
  const xsd = api.compileXsd({ files: cache.xsd.files, entry: cache.xsd.entry });
  if (!xsd.ok) { console.error('XSD compile failed'); process.exit(1); }
  const sch = api.compileSchematron(cache.schematron.main, {
    files: cache.schematron.files,
    baseUri: cache.schematron.baseUri,
    injectLets: cache.schematron.injectLets,
  });
  if (!sch.ok) { console.error('schematron compile failed'); process.exit(1); }

  const results = [];

  console.log('=== compilation (single-shot, median of 5) ===\n');
  results.push(bench('  xsd-compile (14 schemas)', 5, 2, () =>
    api.compileXsd({ files: cache.xsd.files, entry: cache.xsd.entry })));
  results.push(bench('  sch-compile (BR-DE rules)', 5, 2, () =>
    api.compileSchematron(cache.schematron.main, {
      files: cache.schematron.files, baseUri: cache.schematron.baseUri, injectLets: cache.schematron.injectLets,
    })));
  for (const r of results.slice(-2)) {
    console.log(`${r.label}: ${r.median} ms (p95: ${r.p95} ms)`);
  }

  console.log('\n=== XML parse (ops/sec, 3s window) ===\n');
  for (const n of sizes) {
    const xmlText = docs[n];
    const r = benchOps(`  parse ${n}-line`, 3, 50, () => api.parseDocument(xmlText));
    console.log(`${r.label}: ${r.opsPerSec} ops/sec`);
    results.push(r);
  }

  console.log('\n=== XSD validation (ops/sec, 3s window, warm compiled) ===\n');
  for (const n of sizes) {
    const doc = api.parseDocument(docs[n]);
    const r = benchOps(`  xsd-validate ${n}-line`, 3, 20, () => api.validateXsd(doc, xsd));
    console.log(`${r.label}: ${r.opsPerSec} ops/sec`);
    results.push(r);
  }

  console.log('\n=== schematron validation (ops/sec, 3s window, warm compiled) ===\n');
  for (const n of sizes) {
    const doc = api.parseDocument(docs[n]);
    const r = benchOps(`  sch-validate ${n}-line`, 3, 20, () => api.validateSchematron(doc, sch));
    console.log(`${r.label}: ${r.opsPerSec} ops/sec`);
    results.push(r);
  }

  console.log('\n=== combined pipeline (parse + xsd + schematron, ops/sec) ===\n');
  for (const n of sizes) {
    const xmlText = docs[n];
    const r = benchOps(`  combined ${n}-line`, 3, 10, () => {
      const d = api.parseDocument(xmlText);
      api.validateXsd(d, xsd);
      api.validateSchematron(d, sch);
    });
    console.log(`${r.label}: ${r.opsPerSec} ops/sec`);
    results.push(r);
  }

  // summary JSON for comparison
  const out = path.join(__dirname, '..', 'tests', 'data', 'bench-results.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ timestamp: new Date().toISOString(), node: process.version, results }, null, 2));
  console.log(`\nresults written to ${path.relative(process.cwd(), out)}`);
}

main();
