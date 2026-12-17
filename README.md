# schematronxsdjs

[![ci](https://github.com/hauksch/schematronxsdjs/actions/workflows/ci.yml/badge.svg)](https://github.com/hauksch/schematronxsdjs/actions/workflows/ci.yml)
[![audit](https://github.com/hauksch/schematronxsdjs/actions/workflows/audit.yml/badge.svg)](https://github.com/hauksch/schematronxsdjs/actions/workflows/audit.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node 22](https://img.shields.io/badge/tested-node%2022-green.svg)](https://nodejs.org)
[![Bundle](https://img.shields.io/badge/single%20file-~250%20KiB-blue.svg)](#embedding-contract-single-file-one-function)

Pure JavaScript ISO Schematron + XSD validator with **zero external
dependencies**. Validates XRechnung, ZUGFeRD / Factur-X, Austrian eRechnung
(ebInterface) and arbitrary other XML standards against their XML Schemas and
Schematron rules — in **any V8 environment** (Node.js, `d8`, browsers, embedded
V8 in C++/mobile hosts).

Everything — XML parsing, XPath evaluation, Schematron and XSD processing — is
implemented from scratch in plain JavaScript. The whole library compiles to a
**single self-contained file** (~250 KiB) that exposes exactly **one global
function**, intended to be called once by the embedding host. Verified against
the official conformance suites: EN 16931 (1,100+ cases), the KoSIT
XRechnung rule sets (BR-DE-*), ZUGFeRD 2.x samples and ebInterface 6p0.

German Fachbegriffe (Leitweg-ID, Rechnung, …) appear throughout — the domain
is German/Austrian e-invoicing; the engine itself is fully generic and works
for any standard whose artifacts are XSD + Schematron (e.g. XÖV standards from
the xRepository).

## Embedding contract (single file, one function)

`npm run build` produces `dist/schematron-xsd-validator.js`:

* fully self-contained — **no `require`, no `process`, no DOM, no fetch**, no
  host APIs at all (verified by tests);
* defines exactly **one global binding**: the factory function
  `SchematronXsdValidator`;
* is intended to be evaluated once and the factory **called once**; repeated
  calls return the same memoized API object.

```cpp
// C++ / V8 host sketch
std::string source = readFile("dist/schematron-xsd-validator.js");
auto script = v8::Script::Compile(context, v8Str(source)).ToLocalChecked();
script->Run(context);                                     // defines the global
auto factory = context->Global()->Get(context, v8Str("SchematronXsdValidator"));
auto api = factory.As<Function>()->Call(context, context->Global(), 0, nullptr);
// api is the validator API object; keep it for the lifetime of the process
```

The same works in browsers (`<script src="...">`), `d8`, worker threads, or any
host that can `eval` a script in a fresh V8 context. As a convenience the file
also guards `module.exports`, so `require()` works in Node.

## Layout

| Path                     | Purpose                                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `src/`                   | Library sources, concatenated by filename order into the single-file bundle                                                          |
| `src/02-xml.js`          | Namespace-aware XML parser (entities, internal DTD subset, UTF-8 bytes, line/column tracking)                                        |
| `src/10..13-xpath-*`     | XPath lexer/parser/evaluator: full XPath 1.0 + pragmatic XPath 2.0/3.0 subset + function library incl. schematron-embedded functions |
| `src/20-xsdregex.js`     | XSD regex → JS RegExp translation (Unicode blocks `\p{Is…}`, `\i`/`\c`, anchoring, `i/s/m/x/q` flags)                                |
| `src/21-xsddatetime.js`  | `xs:date`/`dateTime`/`time`/`duration`/`g*` lexical space and validation                                                             |
| `src/30-xsdschema.js`    | Schema-set assembly (include/import/chameleon), complete built-in datatype library, facets                                            |
| `src/31-xsdvalidate.js`  | Instance validation: iterative NFA content models, attributes, `xsi:type`/`xsi:nil`, ID/IDREF, substitution groups                   |
| `src/40-schematron.js`   | ISO Schematron compiler + validator (includes, `is-a`/`extends`, params, `let` scopes, phases, diagnostics, embedded XSLT functions) |
| `src/90-api.js`          | Public API facade                                                                                                                    |
| `tools/build.js`         | Zero-dependency bundler producing `dist/schematron-xsd-validator.js`                                                                 |
| `tools/fetch-fixtures.js`| Downloads the real standards for the test suite (KoSIT, EN 16931, ZUGFeRD, ebInterface)                                              |
| `tests/`                 | Zero-dependency test runner; unit suites + real-world integration suites                                                             |
| `examples/xrechnung-3.0/`| Cached XRechnung 3.0 schematron + UBL 2.1 XSD tree + sample invoice — self-contained, no downloads                                   |

## Running

```bash
npm run build           # build dist/schematron-xsd-validator.js
npm test                # unit + integration (skips cleanly if fixtures absent)
npm run fetch-fixtures  # download real standards (~50 MB into tests/data/)
QUICK=1 npm test        # skip the large conformance suites
npm run example         # XRechnung 3.0 example (schematron cached - no downloads)
```

## API overview

All functions return result objects (`{ok, ...}`) instead of throwing; only
programmer misuse (wrong argument types) throws.

| Function | Purpose |
|---|---|
| `parseDocument(input, opts?)` | Parse XML (string, `Uint8Array`, `ArrayBuffer`). → `{ok, doc:{root, documentElement}, errors}` |
| `compileXsd(inputs, opts?)` | Compile XSD files into a schema set; `include`/`import` resolved via `files` map and/or `load(path, baseUri)` callback. → `{ok, schemaSet, errors}` |
| `validateXsd(doc, schemaSet, opts?)` | → `{valid, errors:[{message, path, line, column}]}` |
| `compileSchematron(text, opts?)` | → `{ok, compiled, errors}`; `opts`: `files`, `load`, `baseUri`, `phase`, `injectLets` |
| `validateSchematron(doc, compiled, opts?)` | → `{valid, failedAsserts:[{id, text, role, flag, location, line, diagnostics, ruleId, patternId, test, context}], successfulReports, errors}` |
| `validate(doc, {xsd, schematron})` | Combined convenience validation |
| `api.XsdRegex.compile()` | Standalone XSD-flavoured regex (used by `pattern` facets and `fn:matches`) |

Undocumented but useful: `api.Xml.*` (node helpers, `nodePath`, `serialize`),
`api.XPath.*` (standalone XPath evaluation), `api.DateTime` (XSD date/time
validation), `api._internal` (engine internals for tests).

### Validating XRechnung 3.0 (pinned example)

The example validates documents against one specific guideline version,
`urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0`.
The official KoSIT schematron is cached in
`examples/xrechnung-3.0/xrechnung-3.0.2.cache.json` — no downloads:

```bash
npm run build
npm run example                                   # bundled sample invoice
npm run example path/to/invoice.xml               # your own document
```

The example reads the document's `cbc:CustomizationID` and refuses to run
against a different XRechnung version (scenario matching, as KoSIT's own
validator does). It prints each violated rule with id, location and text:

```text
XRechnung 3.0 — XRechnung 3.0.2 (sample-invoice.xml)
INVALID — 1 business rule violation(s):
  BR-DE-1 /ubl:Invoice
    [BR-DE-1] Eine Rechnung (INVOICE) muss Angaben zu "PAYMENT INSTRUCTIONS" (BG-16) enthalten.
```

Doing it manually instead of using the cache: compile the schematron with
`injectLets` carrying the build-time variables (XR-*) that KoSIT injects when
compiling the rules — extract them from the compiled XSLT that ships next to
the `.sch` (see `tools/cache-xrechnung-schematron.js` for the extraction and
`tests/integration/helpers.js` for the same logic used by the test suites).
Regenerate the cache for future KoSIT versions with
`npm run cache-xrechnung-schematron`. The cached artifacts carry their own
licenses (KoSIT schematron: Apache-2.0, UBL 2.1 XSDs: OASIS Open) — see
`examples/xrechnung-3.0/NOTICE.md` for attribution.

## What is supported

### XML parsing
Namespaces (incl. undeclaration), predefined/numeric/internal entities,
CDATA, comments, PIs, DOCTYPE with internal subset, external-DTD tolerance,
UTF-8 byte input with BOM, line/column tracking, attribute-value
normalization, well-formedness enforcement (duplicate attributes, tag
matching, entity errors).

### XPath
Full **XPath 1.0** (axes, predicates, all core functions, exact
`substring`/number/string semantics) plus the pragmatic **XPath 2.0 subset**
that real-world schematrons use: `if/then/else`,
`some/every ... satisfies`, `for ... return`, sequence expressions, range
`to`, `castable as` / `cast as`, `matches`/`tokenize`/`replace`,
`string-join`, `ends-with`, `exists`/`empty`, `min`/`max`/`avg`,
`upper/lower-case`, `distinct-values`, `xs:date` and other `xs:*` casts with
typed comparisons, EXSLT `exsl:node-set`, and XPath-3-style function-call
path steps (`cbc:Note/tokenize(. ,'#')[last()]`). Custom functions embedded
in schematrons (`<xsl:function>` / `<function xmlns="...XSL/Transform">`) are
compiled and callable, including recursion (used by the KoSIT/PEPPOL rule
sets).

### ISO Schematron
`include`, abstract patterns (`is-a`) and abstract rules (`extends`) with
`$param` substitution (including space-suffixed parameter names as shipped by
EN 16931), `let` at schema/pattern/rule scope, phases (`#ALL`, `#DEFAULT`,
named), diagnostics, `role`/`flag`/`see`, rich messages (`value-of`, `name`,
`emph`), `assert` and `report`, first-match-per-node rule semantics, and
document-order processing.

### XSD
Schema sets with `include`/`import` (chameleon includes, target-namespace
merging), global/local element & attribute declarations (refs, form,
nillable, abstract, fixed/default, substitution groups), named groups and
attribute groups, complex types with `complexContent`/`simpleContent`
extension & restriction, all compositors with occurrence + wildcards
(`processContents` strict/lax/skip), the complete built-in datatype library
with facets (`pattern`, `enumeration`, length, min/max inclusive/exclusive,
`totalDigits`/`fractionDigits`, `whiteSpace`, list & union types), `xsi:type`
with derivation checking, `xsi:nil`, ID uniqueness and IDREF resolution.
Matching runs as an **iterative NFA simulation** — stack-safe for documents
of any size.

## Verification

The test suite (zero-dependency runner, `npm test`) includes:

* ~145 unit tests for every engine component;
* the **complete official EN 16931 conformance suite** (1,100+ test cases
  from ConnectingEurope/eInvoicing-EN16931) run against the real schematrons,
  with per-rule expected outcomes;
* real XSD validation of EN 16931 example invoices against the **actual
  UBL 2.1 and CII D16B schemas** from the KoSIT validator configuration;
* **XRechnung** end-to-end: official KoSIT schematron with injected build
  variables, a hand-crafted valid XRechnung 3.0 invoice, and 16 targeted
  mutations that must fire specific `BR-DE-*` rules;
* **ZUGFeRD 2.x** official example files against the D16B schema and the
  EN 16931 CII schematron (including a broken-total mutation that must trip
  `BR-CO-xx`);
* **ebInterface 6p0** official schema, valid samples, and the officially
  invalid sample;
* bundle-contract tests: the dist file evaluated in a bare V8 sandbox
  (`vm.createContext`) with exactly one global, no forbidden host references,
  and end-to-end validation working inside that sandbox.

`ci.yml` runs the full pipeline (fixtures + build + complete suites) on every
push to `main`; `release.yml` attaches the freshly built single file to GitHub
releases.

## Limitations (by design, kept honest)

* XSD 1.0 core; not supported: `redefine`, XSD 1.1 assertions, `xs:all`
  with more than 6 particles, `notation`-dependent validation.
* XPath: `instance of`, `intersect/except`, `current-date*`,
  `document-uri`/`doc` (no external document access).
* Schematron: the `namespace` axis, `sch:properties` (parsed but inert),
  and schema queries beyond the supported XPath subset.
* No XSLT — Schematron is evaluated natively, not via the skeleton XSLT.

Anything outside the supported set produces explicit errors (collected in
the `errors` arrays) instead of silent misresults.

## License

[MIT](LICENSE) — © 2026 Hauke and the schematronxsdjs authors. The test suite
downloads and validates against artifacts published by KoSIT,
ConnectingEurope (EUPL-licensed test data), ZUGFeRD/mustangproject and
austriapro; those artifacts remain under their respective licenses and are
not part of this repository.
