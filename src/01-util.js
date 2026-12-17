// ==================== util ====================
// General helpers shared by all modules. No external dependencies; only
// ECMAScript built-ins are used so the code runs in any V8 environment.

(function (NS) {
  'use strict';

  const VERSION = '1.0.0';

  /** Base error for all library-reported problems. */
  class XsdSchematronError extends Error {
    constructor(message) {
      super(message);
      this.name = 'XsdSchematronError';
    }
  }

  class ValidationError extends XsdSchematronError {
    constructor(message, info) {
      super(message);
      this.name = 'ValidationError';
      if (info) Object.assign(this, info);
    }
  }

  // ------------------------------------------------------------------
  // String / character helpers (XML character classes)
  // ------------------------------------------------------------------

  function isXmlWhitespace(ch) {
    return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
  }

  // XML 1.0 (4th edition) NameStartChar production
  function isNameStartChar(ch) {
    const c = ch.codePointAt(0);
    return (
      c === 0x3a || // ':'
      (c >= 0x41 && c <= 0x5a) ||
      c === 0x5f ||
      (c >= 0x61 && c <= 0x7a) ||
      (c >= 0xc0 && c <= 0xd6) ||
      (c >= 0xd8 && c <= 0xf6) ||
      (c >= 0xf8 && c <= 0x2ff) ||
      (c >= 0x370 && c <= 0x37d) ||
      (c >= 0x37f && c <= 0x1fff) ||
      (c >= 0x200c && c <= 0x200d) ||
      (c >= 0x2070 && c <= 0x218f) ||
      (c >= 0x2c00 && c <= 0x2fef) ||
      (c >= 0x3001 && c <= 0xd7ff) ||
      (c >= 0xf900 && c <= 0xfdcf) ||
      (c >= 0xfdf0 && c <= 0xfffd) ||
      (c >= 0x10000 && c <= 0xeffff)
    );
  }

  function isNameChar(ch) {
    if (isNameStartChar(ch)) return true;
    const c = ch.codePointAt(0);
    return (
      (c >= 0x30 && c <= 0x39) ||
      c === 0x2d ||
      c === 0x2e ||
      c === 0xb7 ||
      (c >= 0x300 && c <= 0x36f) ||
      (c >= 0x203f && c <= 0x2040)
    );
  }

  function isNcNameStartChar(ch) {
    return isNameStartChar(ch) && ch !== ':';
  }

  function isNcNameChar(ch) {
    return isNameChar(ch) && ch !== ':';
  }

  function isValidNcName(s) {
    if (!s || s.length === 0) return false;
    if (!isNcNameStartChar(s[0])) return false;
    for (let i = 1; i < s.length; i++) {
      if (!isNcNameChar(s[i])) return false;
    }
    return true;
  }

  /** Split "prefix:local" (first colon only). Returns {prefix, local}. */
  function splitQName(qname) {
    const i = qname.indexOf(':');
    if (i < 0) return { prefix: null, local: qname };
    return { prefix: qname.slice(0, i), local: qname.slice(i + 1) };
  }

  // ------------------------------------------------------------------
  // Text helpers
  // ------------------------------------------------------------------

  function collapseWhitespace(s) {
    return s.replace(/[ \t\r\n]+/g, ' ').replace(/^ | $/g, '');
  }

  function replaceWhitespace(s) {
    return s.replace(/[ \t\r\n]/g, ' ');
  }

  function repeatString(s, n) {
    let out = '';
    for (let i = 0; i < n; i++) out += s;
    return out;
  }

  // ------------------------------------------------------------------
  // Line/column computation
  // ------------------------------------------------------------------

  /** Builds a line-start index over a string for offset -> {line, column}. */
  function makeLineIndex(text) {
    const starts = [0];
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c === 10 /* \n */) starts.push(i + 1);
      else if (c === 13 /* \r */) {
        // treat \r\n as one line break
        if (i + 1 < text.length && text.charCodeAt(i + 1) === 10) continue;
        starts.push(i + 1);
      }
    }
    return {
      lookup(offset) {
        // binary search for greatest start <= offset
        let lo = 0;
        let hi = starts.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (starts[mid] <= offset) lo = mid;
          else hi = mid - 1;
        }
        return { line: lo + 1, column: offset - starts[lo] + 1 };
      },
    };
  }

  // ------------------------------------------------------------------
  // UTF-8 decoding (so hosts without TextDecoder can pass byte arrays)
  // ------------------------------------------------------------------

  function decodeInput(input) {
    if (typeof input === 'string') return stripBom(input);
    if (input instanceof ArrayBuffer) return decodeUtf8(new Uint8Array(input));
    if (input && typeof input === 'object' && typeof input.length === 'number') {
      // Uint8Array or similar array-like of bytes
      return decodeUtf8(input);
    }
    throw new TypeError('input must be a string, Uint8Array or ArrayBuffer');
  }

  function stripBom(s) {
    if (s.length > 0 && s.charCodeAt(0) === 0xfeff) return s.slice(1);
    return s;
  }

  function decodeUtf8(bytes) {
    let i = 0;
    // BOM
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3;
    let out = '';
    let cp = 0;
    let remaining = 0;
    while (i < bytes.length) {
      const b = bytes[i];
      if (remaining > 0) {
        if ((b & 0xc0) !== 0x80) throw new ValidationError('invalid UTF-8 continuation byte at offset ' + i);
        cp = (cp << 6) | (b & 0x3f);
        remaining--;
        if (remaining === 0) {
          out += String.fromCodePoint(cp);
          cp = 0;
        }
        i++;
      } else if (b < 0x80) {
        out += String.fromCharCode(b);
        i++;
      } else if ((b & 0xe0) === 0xc0) {
        cp = b & 0x1f;
        remaining = 1;
        i++;
      } else if ((b & 0xf0) === 0xe0) {
        cp = b & 0x0f;
        remaining = 2;
        i++;
      } else if ((b & 0xf8) === 0xf0) {
        cp = b & 0x07;
        remaining = 3;
        i++;
      } else {
        throw new ValidationError('invalid UTF-8 byte 0x' + b.toString(16) + ' at offset ' + i);
      }
    }
    if (remaining > 0) throw new ValidationError('truncated UTF-8 sequence at end of input');
    return out;
  }

  // ------------------------------------------------------------------
  // Relative URI / path resolution (posix-style, schemaLocation etc.)
  // ------------------------------------------------------------------

  function isAbsoluteish(p) {
    return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(p) || p.startsWith('/');
  }

  function resolveRelative(baseUri, rel) {
    if (!rel) return baseUri;
    if (isAbsoluteish(rel)) return rel;
    const base = baseUri || '';
    const lastSlash = base.lastIndexOf('/');
    const dir = lastSlash >= 0 ? base.slice(0, lastSlash + 1) : '';
    return normalizePath(dir + rel);
  }

  function normalizePath(p) {
    // collapse ./ and ../ segments (posix style)
    if (isAbsoluteish(p) && p.startsWith('/')) return collapseDots(p, true);
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(p)) {
      const m = p.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*\/)(.*)$/);
      if (m) return m[1] + collapseDots(m[2], false);
    }
    return collapseDots(p, false);
  }

  function collapseDots(p, absolute) {
    const out = [];
    const segs = p.split('/');
    for (const seg of segs) {
      if (seg === '' || seg === '.') {
        continue;
      }
      if (seg === '..') {
        if (out.length > 0 && out[out.length - 1] !== '..') out.pop();
        else if (!absolute) out.push('..');
        continue;
      }
      out.push(seg);
    }
    let s = out.join('/');
    if (absolute) s = '/' + s;
    if (p.endsWith('/') && s !== '' && !s.endsWith('/')) s += '/';
    return s;
  }

  function posixJoin(base, rel) {
    return resolveRelative(base, rel);
  }

  // ------------------------------------------------------------------
  // Misc
  // ------------------------------------------------------------------

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function cloneDeepSimple(v) {
    return JSON.parse(JSON.stringify(v));
  }

  NS.Util = {
    VERSION,
    XsdSchematronError,
    ValidationError,
    isXmlWhitespace,
    isNameStartChar,
    isNameChar,
    isNcNameStartChar,
    isNcNameChar,
    isValidNcName,
    splitQName,
    collapseWhitespace,
    replaceWhitespace,
    repeatString,
    makeLineIndex,
    decodeInput,
    decodeUtf8,
    resolveRelative,
    normalizePath,
    posixJoin,
    hasOwn,
    cloneDeepSimple,
  };
})(NS);
