# Changelog

## 1.0.0 — 2026-12-16

### Features

- XML parser: namespaces, entities + internal DTD subset, CDATA, UTF-8 byte
  input, well-formedness enforcement, line/column tracking
- XPath engine: full XPath 1.0 plus pragmatic XPath 2.0/3.0 subset
  (if/then/else, some/every/for, range `to`, `castable as`, matches/tokenize/
  replace, `xs:*` casts with typed date comparisons, function-call path
  steps), schematron-embedded XSLT functions incl. recursion
- ISO Schematron compiler/validator: includes, abstract patterns (`is-a`) and
  rules (`extends`) with `$param` substitution (space-suffixed names as
  shipped by EN 16931), `let` scopes, phases, diagnostics, rich messages
- XSD validator: include/import/chameleon schema sets, all compositors +
  wildcards + substitution groups, complete built-in datatype library with
  facets, `xsi:type`/`xsi:nil`, ID/IDREF; content models matched via an
  iterative NFA simulation (stack-safe)
- XSD-flavoured regex translation (Unicode blocks, `\i`/`\c`, anchoring,
  i/s/m/x/q flags) for `pattern` facets and `fn:matches`
- Single-file bundle: `dist/schematron-xsd-validator.js`, one global factory
  function, no host APIs (bare-V8-sandbox contract tests)
- Verification against the real thing: complete official EN 16931 conformance
  suite (1,100+ cases), real UBL 2.1 / CII D16B schemas from the KoSIT
  configuration, XRechnung BR-DE-* mutation tests against the official KoSIT
  schematron, ZUGFeRD 2.x samples, ebInterface 6p0 (valid + officially
  invalid samples)
- Zero-dependency tooling: bundler, fixture downloader, test runner, runnable
  XRechnung validation example

## 1.1.0 — 2026-12-17

### Changed

- ~15% bundle size reduction (253 → 217 KiB) via code trimming: consolidated
  the XPath precedence chain into a generic infix loop, merged duplicate
  quantifier/closure walkers, table-driven built-in datatype registry and
  facet checks, unified schema component dispatch and finder methods,
  collapsed the schematron let/assert evaluation into shared helpers,
  removed verbose docblocks
- Self-contained XRechnung 3.0 example with cached schematron (no downloads)

## 1.2.0 — 2026-12-17

### Security

- CRITICAL: entity expansion budget (10 MB) prevents billion-laughs OOM;
  budget tracked during expansion, not after
- HIGH: 64 KB value cap on regex matching in xs:pattern facets and
  fn:matches/fn:replace/fn:tokenize (ReDoS mitigation)
- MEDIUM: 2048 nesting depth limit in XML parser + RangeError catch
- MEDIUM: 512 nesting depth limit in XPath parser + RangeError catch
- MEDIUM: RangeError caught in schematron let/assert evaluation loops
- 19 security regression tests (tests/unit/security.test.js)

### Added

- Self-contained XRechnung 3.0 example (npm run example): caches both the
  KoSIT schematron rules and the UBL 2.1 XSD tree (14 files) so it runs
  fully offline; includes OASIS/KoSIT license attribution (NOTICE.md)
- Performance benchmark (npm run benchmark): parse/XSD/schematron/
  combined throughput for 1/30/500-line invoices

### Changed

- 15% bundle size reduction (253 -> 217 KiB) via code trimming
- 15-400% speedup: namespace scope copy-on-write (3-4x faster XML parse),
  XPath evaluatePath fast path, sorted-check fast path, cached hasOwn
- LICENSE: MIT (was Apache-2.0)
- CI: ci.yml (build + test + example), audit.yml (zero-dep gate +
  bundle host-API scan), release.yml (build + attach bundle on tags)
