// ==================== util ====================
// Shared helpers. Only ECMAScript built-ins - runs in any V8 environment.

(function (NS) {
  'use strict';

  class ValidationError extends Error {
    constructor(message, info) {
      super(message);
      this.name = 'ValidationError';
      if (info) Object.assign(this, info);
    }
  }

  const hop = Object.prototype.hasOwnProperty;
  const hasOwn = (obj, key) => hop.call(obj, key);
  const isXmlWhitespace = (ch) => ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';

  // XML 1.0 NameStartChar / NameChar productions
  function isNameStartChar(ch) {
    const c = ch.codePointAt(0);
    return c === 0x3a || (c >= 0x41 && c <= 0x5a) || c === 0x5f || (c >= 0x61 && c <= 0x7a) ||
      (c >= 0xc0 && c <= 0xd6) || (c >= 0xd8 && c <= 0xf6) || (c >= 0xf8 && c <= 0x2ff) ||
      (c >= 0x370 && c <= 0x37d) || (c >= 0x37f && c <= 0x1fff) || (c >= 0x200c && c <= 0x200d) ||
      (c >= 0x2070 && c <= 0x218f) || (c >= 0x2c00 && c <= 0x2fef) || (c >= 0x3001 && c <= 0xd7ff) ||
      (c >= 0xf900 && c <= 0xfdcf) || (c >= 0xfdf0 && c <= 0xfffd) || (c >= 0x10000 && c <= 0xeffff);
  }

  function isNameChar(ch) {
    if (isNameStartChar(ch)) return true;
    const c = ch.codePointAt(0);
    return (c >= 0x30 && c <= 0x39) || c === 0x2d || c === 0x2e || c === 0xb7 ||
      (c >= 0x300 && c <= 0x36f) || (c >= 0x203f && c <= 0x2040);
  }

  const isNcNameChar = (ch) => ch !== ':' && isNameChar(ch);

  function isValidNcName(s) {
    if (!s || !isNameStartChar(s[0]) || s[0] === ':') return false;
    for (let i = 1; i < s.length; i++) if (!isNcNameChar(s[i])) return false;
    return true;
  }

  /** Split "prefix:local" (first colon only). */
  const splitQName = (qname) => {
    const i = qname.indexOf(':');
    return i < 0 ? { prefix: null, local: qname } : { prefix: qname.slice(0, i), local: qname.slice(i + 1) };
  };

  const collapseWhitespace = (s) => s.replace(/[ \t\r\n]+/g, ' ').replace(/^ | $/g, '');
  const replaceWhitespace = (s) => s.replace(/[ \t\r\n]/g, ' ');
  const repeatString = (s, n) => new Array(n + 1).join(s);

  /** Offset -> {line, column} over a line-start index. */
  function makeLineIndex(text) {
    const starts = [0];
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c === 10 || (c === 13 && text.charCodeAt(i + 1) !== 10)) starts.push(i + 1);
    }
    return {
      lookup(offset) {
        let lo = 0, hi = starts.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (starts[mid] <= offset) lo = mid;
          else hi = mid - 1;
        }
        return { line: lo + 1, column: offset - starts[lo] + 1 };
      },
    };
  }

  // UTF-8 decoding so hosts without TextDecoder can pass byte arrays.
  function decodeUtf8(bytes) {
    let i = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    let out = '', cp = 0, remaining = 0;
    const bad = (why) => { throw new ValidationError('invalid UTF-8: ' + why); };
    while (i < bytes.length) {
      const b = bytes[i];
      if (remaining > 0) {
        if ((b & 0xc0) !== 0x80) bad('continuation byte at offset ' + i);
        cp = (cp << 6) | (b & 0x3f);
        if (--remaining === 0) { out += String.fromCodePoint(cp); cp = 0; }
        i++;
      } else if (b < 0x80) { out += String.fromCharCode(b); i++; }
      else if ((b & 0xe0) === 0xc0) { cp = b & 0x1f; remaining = 1; i++; }
      else if ((b & 0xf0) === 0xe0) { cp = b & 0x0f; remaining = 2; i++; }
      else if ((b & 0xf8) === 0xf0) { cp = b & 0x07; remaining = 3; i++; }
      else bad('byte 0x' + b.toString(16) + ' at offset ' + i);
    }
    if (remaining > 0) bad('truncated sequence');
    return out;
  }

  /** string | Uint8Array | ArrayBuffer -> string (BOM stripped). */
  function decodeInput(input) {
    if (typeof input === 'string') return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
    if (input instanceof ArrayBuffer) input = new Uint8Array(input);
    if (input && typeof input === 'object' && typeof input.length === 'number') return decodeUtf8(input);
    throw new TypeError('input must be a string, Uint8Array or ArrayBuffer');
  }

  // posix-style relative URI resolution (schemaLocation, sch:include, ...)
  const isAbsoluteish = (p) => /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(p) || p.startsWith('/');

  function normalizePath(p) {
    const collapse = (seg) => {
      const out = [];
      for (const s of p.split('/')) {
        if (s === '' || s === '.') continue;
        if (s === '..') {
          if (out.length && out[out.length - 1] !== '..') out.pop();
          else if (!p.startsWith('/')) out.push('..');
        } else out.push(s);
      }
      let r = out.join('/');
      if (p.startsWith('/')) r = '/' + r;
      if (p.endsWith('/') && r !== '' && !r.endsWith('/')) r += '/';
      return r;
    };
    const m = p.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*\/)(.*)$/);
    return m ? m[1] + collapse(m[2]) : collapse(p);
  }

  const resolveRelative = (baseUri, rel) =>
    !rel ? baseUri : isAbsoluteish(rel) ? rel : normalizePath((baseUri || '').replace(/[^/]*$/, '') + rel);

  NS.Util = {
    VERSION: '1.0.0',
    ValidationError,
    hasOwn,
    isXmlWhitespace,
    isNameStartChar,
    isNameChar,
    isNcNameChar,
    isValidNcName,
    splitQName,
    collapseWhitespace,
    replaceWhitespace,
    repeatString,
    makeLineIndex,
    decodeInput,
    resolveRelative,
    normalizePath,
  };
})(NS);
