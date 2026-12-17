// ==================== API facade ====================
// Public API surface returned by the factory function. All functions return
// result objects ({ok, ...}) for data problems; only programmer misuse
// (wrong argument types) throws.

(function (NS) {
  'use strict';

  function createApi() {
    const U = NS.Util;

    const api = {
      version: U.VERSION,
      Xml: NS.Xml,
      XPath: {
        parse: NS.XPathParser.parse,
        XPathSyntaxError: NS.XPathParser.XPathSyntaxError,
        XPathRuntimeError: NS.XPathEval.XPathRuntimeError,
        Context: NS.XPathEval.Context,
        evaluate: NS.XPathEval.evaluate,
      },
      XsdRegex: NS.XsdRegex,
      DateTime: NS.DateTime,
      // internals (testing / advanced usage; not a stable API)
      _internal: {
        XPathEval: NS.XPathEval,
        XPathFunctions: NS.XPathFunctions,
        XPathParser: NS.XPathParser,
        XmlParser: NS.Xml,
        Util: U,
      },
    };

    api.parseDocument = function (input, options) {
      const result = NS.Xml.tryParse(input, options);
      return result; // {ok, doc:{root,documentElement,...}, errors}
    };

    api.tryParse = api.parseDocument;

    /**
     * Compile an ISO Schematron file.
     * @param {string} schematronText
     * @param {object} [opts] {files: {path:text}, load: (href, baseUri)=>string|null,
     *                         baseUri, phase}
     * @returns {{ok, compiled, errors}}
     */
    api.compileSchematron = function (schematronText, opts) {
      return NS.Schematron.compileSchematron(schematronText, opts);
    };

    /**
     * Validate a parsed document against a compiled schematron.
     * @param {{ok, doc}} parsedDoc result of api.parseDocument (or the doc itself)
     * @param {object} compiled from api.compileSchematron
     * @param {object} [opts] {phase}
     * @returns {{ok, valid, failedAsserts, successfulReports, errors}}
     */
    api.validateSchematron = function (parsedDoc, compiled, opts) {
      const docObj = parsedDoc && parsedDoc.doc ? parsedDoc.doc : parsedDoc;
      if (!docObj || !docObj.documentElement) {
        throw new TypeError('validateSchematron: pass the result of api.parseDocument');
      }
      if (!compiled || !compiled.ok) {
        throw new TypeError('validateSchematron: pass a successful compileSchematron result');
      }
      return NS.Schematron.validate(docObj, compiled.compiled, opts);
    };

    /**
     * Compile a set of XSD schema documents into a SchemaSet.
     *
     * @param {string|string[]|{entry?:string, files?:object|Map}} inputs
     *   A schema text, an array of texts, or an object:
     *   - files: map of path -> schema text (all schemaLocation targets)
     *   - entry: path (key in files) or text of the root schema document
     * @param {object} [opts] {files: {path:text}, load: (path, baseUri)=>string|null}
     * @returns {{ok, schemaSet, errors}}
     */
    api.compileXsd = function (inputs, opts) {
      opts = opts || {};
      const set = new NS.XsdSchema.SchemaSet(opts);
      let files = opts.files || null;
      let entry = null;
      if (inputs && typeof inputs === 'object' && !Array.isArray(inputs)) {
        if (inputs.files) files = inputs.files;
        entry = inputs.entry || null;
      }
      if (files) {
        for (const key of Object.keys(files)) {
          set.files[key] = files[key];
        }
        if (typeof Map !== 'undefined' && files instanceof Map) {
          for (const [k, v] of files) set.files[k] = v;
        }
      }
      try {
        if (entry !== null) {
          const entries = Array.isArray(entry) ? entry : [entry];
          for (const e of entries) {
            if (set.files[e] !== undefined && e) {
              set.loadPath(e, '');
            } else {
              set.load(e, opts.baseUri || '');
            }
          }
        } else {
          const list = Array.isArray(inputs) || typeof inputs !== 'object' ? inputs : null;
          if (list === null) {
            // inputs = {files} without entry: load everything
            for (const key of Object.keys(set.files)) set.loadPath(key, '');
          } else {
            set.load(list, opts.baseUri || '');
          }
        }
      } catch (e) {
        if (e && e.name === 'XsdSchemaError') {
          set.errors.push({ message: e.message });
        } else {
          throw e;
        }
      }
      const errors = set.errors.slice();
      return { ok: errors.length === 0, schemaSet: set, errors };
    };

    /**
     * Validate a parsed document against a compiled schema set.
     * @param {{ok, doc}} parsedDoc result of api.parseDocument (or the doc)
     * @param {{ok, schemaSet}} compiledSchema result of api.compileXsd
     * @param {object} [opts] {root: string|{ns,local}}
     * @returns {{ok, valid, errors}}
     */
    api.validateXsd = function (parsedDoc, compiledSchema, opts) {
      const docObj = parsedDoc && parsedDoc.doc ? parsedDoc.doc : parsedDoc;
      if (!docObj || !docObj.documentElement) {
        throw new TypeError('validateXsd: pass the result of api.parseDocument');
      }
      if (!compiledSchema || !compiledSchema.schemaSet) {
        throw new TypeError('validateXsd: pass a successful compileXsd result');
      }
      return NS.XsdValidate.validateDocument(docObj, compiledSchema.schemaSet, opts);
    };

    api.Xsd = NS.XsdSchema;
    api.XsdValidate = NS.XsdValidate;

    api.validate = function (parsedDoc, options) {
      options = options || {};
      const out = { valid: true, xsd: null, schematron: null };
      if (options.xsd) {
        out.xsd = api.validateXsd(parsedDoc, options.xsd);
        if (!out.xsd.valid) out.valid = false;
      }
      if (options.schematron) {
        out.schematron = api.validateSchematron(parsedDoc, options.schematron, options.schematronOpts);
        if (!out.schematron.valid) out.valid = false;
      }
      return out;
    };

    api.Schematron = NS.Schematron;

    return api;
  }

  NS.createApi = createApi;
})(NS);
