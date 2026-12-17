// ==================== XSD regex translation ====================
// XML Schema regular expressions (used by xs:pattern facets and fn:matches)
// translated to JavaScript RegExp. Handles:
//  - implicit anchoring for patterns
//  - \i \I \c \C (XML NameStartChar/NameChar classes)
//  - \p{IsBlockName} Unicode block references (translated to ranges)
//  - \p{IsCat} category shorthand and script names
//  - flags: i, s, m, x, q (XPath fn:matches flags)

(function (NS) {
  'use strict';

  class XsdRegexError extends NS.Util.ValidationError {
    constructor(message, source) {
      super(`${message} (pattern: ${source})`);
      this.name = 'XsdRegexError';
      this.source = source;
    }
  }

  // Common Unicode blocks (name as used in \p{Is...} -> range)
  const BLOCKS = {
    BasicLatin: [0x0000, 0x007f],
    'Latin-1Supplement': [0x0080, 0x00ff],
    Latin1Supplement: [0x0080, 0x00ff],
    LatinExtendedA: [0x0100, 0x017f],
    'LatinExtended-A': [0x0100, 0x017f],
    LatinExtendedB: [0x0180, 0x024f],
    'LatinExtended-B': [0x0180, 0x024f],
    IPAExtensions: [0x0250, 0x02af],
    SpacingModifierLetters: [0x02b0, 0x02ff],
    CombiningDiacriticalMarks: [0x0300, 0x036f],
    Greek: [0x0370, 0x03ff],
    GreekandCoptic: [0x0370, 0x03ff],
    'GreekandCoptic': [0x0370, 0x03ff],
    Cyrillic: [0x0400, 0x04ff],
    CyrillicSupplement: [0x0500, 0x052f],
    Armenian: [0x0530, 0x058f],
    Hebrew: [0x0590, 0x05ff],
    Arabic: [0x0600, 0x06ff],
    Syriac: [0x0700, 0x074f],
    ArabicSupplement: [0x0750, 0x077f],
    Thaana: [0x0780, 0x07bf],
    NKo: [0x07c0, 0x07ff],
    Devanagari: [0x0900, 0x097f],
    Bengali: [0x0980, 0x09ff],
    Gurmukhi: [0x0a00, 0x0a7f],
    Gujarati: [0x0a80, 0x0aff],
    Oriya: [0x0b00, 0x0b7f],
    Tamil: [0x0b80, 0x0bff],
    Telugu: [0x0c00, 0x0c7f],
    Kannada: [0x0c80, 0x0cff],
    Malayalam: [0x0d00, 0x0d7f],
    Sinhala: [0x0d80, 0x0dff],
    Thai: [0x0e00, 0x0e7f],
    Lao: [0x0e80, 0x0eff],
    Tibetan: [0x0f00, 0x0fff],
    Myanmar: [0x1000, 0x109f],
    Georgian: [0x10a0, 0x10ff],
    HangulJamo: [0x1100, 0x11ff],
    Ethiopic: [0x1200, 0x137f],
    Cherokee: [0x13a0, 0x13ff],
    Ogham: [0x1680, 0x169f],
    Runic: [0x16a0, 0x16ff],
    Khmer: [0x1780, 0x17ff],
    Mongolian: [0x1800, 0x18af],
    LatinExtendedAdditional: [0x1e00, 0x1eff],
    GreekExtended: [0x1f00, 0x1fff],
    GeneralPunctuation: [0x2000, 0x206f],
    SuperscriptsandSubscripts: [0x2070, 0x209f],
    CurrencySymbols: [0x20a0, 0x20cf],
    LetterlikeSymbols: [0x2100, 0x214f],
    NumberForms: [0x2150, 0x218f],
    Arrows: [0x2190, 0x21ff],
    MathematicalOperators: [0x2200, 0x22ff],
    MiscellaneousTechnical: [0x2300, 0x23ff],
    ControlPictures: [0x2400, 0x243f],
    OpticalCharacterRecognition: [0x2440, 0x245f],
    EnclosedAlphanumerics: [0x2460, 0x24ff],
    BoxDrawing: [0x2500, 0x257f],
    BlockElements: [0x2580, 0x259f],
    GeometricShapes: [0x25a0, 0x25ff],
    MiscellaneousSymbols: [0x2600, 0x26ff],
    Dingbats: [0x2700, 0x27bf],
    CJKSymbolsandPunctuation: [0x3000, 0x303f],
    Hiragana: [0x3040, 0x309f],
    Katakana: [0x30a0, 0x30ff],
    Bopomofo: [0x3100, 0x312f],
    HangulCompatibilityJamo: [0x3130, 0x318f],
    Kanbun: [0x3190, 0x319f],
    EnclosedCJKLettersandMonths: [0x3200, 0x32ff],
    CJKCompatibility: [0x3300, 0x33ff],
    CJKUnifiedIdeographs: [0x4e00, 0x9fff],
    CJKUnifiedIdeographsExtensionA: [0x3400, 0x4dbf],
    HangulSyllables: [0xac00, 0xd7af],
    CJKCompatibilityIdeographs: [0xf900, 0xfaff],
    PrivateUseArea: [0xe000, 0xf8ff],
    HalfwidthandFullwidthForms: [0xff00, 0xffef],
    AlphabeticPresentationForms: [0xfb00, 0xfb4f],
    SupplementaryPrivateUseAreaA: [0xf0000, 0xfffff],
  };

  // XML NameStartChar / NameChar ranges (XML 1.0 4th edition productions)
  const NAME_START_INNER =
    ':A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF' +
    '\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD';
  const NAME_EXTRA_INNER =
    '\\-\\.0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040';

  const CATEGORIES = new Set([
    'L', 'Lu', 'Ll', 'Lt', 'Lm', 'Lo', 'M', 'Mn', 'Mc', 'Me', 'N', 'Nd', 'Nl',
    'No', 'P', 'Pc', 'Pd', 'Ps', 'Pe', 'Pi', 'Pf', 'Po', 'S', 'Sm', 'Sc', 'Sk',
    'So', 'Z', 'Zs', 'Zl', 'Zp', 'C', 'Cc', 'Cf', 'Co', 'Cn',
    'Letter', 'Lowercase', 'Uppercase', 'Number', 'Mark', 'Punctuation', 'Symbol', 'Separator', 'Other',
  ]);

  const SCRIPTS = new Set([
    'Latin', 'Greek', 'Cyrillic', 'Han', 'Hiragana', 'Katakana', 'Arabic',
    'Hebrew', 'Thai', 'Hangul', 'Common', 'Devanagari', 'Armenian', 'Georgian',
    'Bengali', 'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Sinhala', 'Lao',
    'Tibetan', 'Myanmar', 'Ethiopic', 'Cherokee', 'Mongolian', 'Khmer',
  ]);

  function escapeRangeChar(cp) {
    if (cp > 0xffff) return `\\u{${cp.toString(16)}}`;
    return `\\u${cp.toString(16).padStart(4, '0')}`;
  }

  function blockToRangeString(lo, hi) {
    return `${escapeRangeChar(lo)}-${escapeRangeChar(hi)}`;
  }

  /**
   * Translate an XSD pattern to a JS RegExp source body (without anchors).
   */
  function translate(source) {
    let out = '';
    let i = 0;
    const len = source.length;
    let inClass = false;

    const pending = () => source[i];

    while (i < len) {
      const c = pending();

      if (c === '\\') {
        const next = source[i + 1];
        if (next === undefined) throw new XsdRegexError('trailing backslash', source);
        if (next === 'i' || next === 'I' || next === 'c' || next === 'C') {
          const isStart = next === 'i' || next === 'I';
          const isNegated = next === 'I' || next === 'C';
          const inner = isStart ? NAME_START_INNER : NAME_START_INNER + NAME_EXTRA_INNER;
          if (isNegated) {
            if (inClass) {
              throw new XsdRegexError(`\\${next} inside a character class is not supported`, source);
            }
            out += `[^${inner}]`;
          } else if (inClass) {
            out += inner;
          } else {
            out += `[${inner}]`;
          }
          i += 2;
          continue;
        }
        if (next === 'p' || next === 'P') {
          if (source[i + 2] !== '{') {
            // not our syntax; pass through (JS will handle or error)
            out += source.slice(i, i + 2);
            i += 2;
            continue;
          }
          const close = source.indexOf('}', i + 3);
          if (close < 0) throw new XsdRegexError('unterminated \\p{...}', source);
          const name = source.slice(i + 3, close);
          out += translateUnicodeProperty(name, source, inClass);
          i = close + 1;
          continue;
        }
        // keep escape pair as-is
        out += source.slice(i, i + 2);
        i += 2;
        continue;
      }

      if (c === '[') {
        inClass = true;
        out += c;
        i++;
        // handle leading ^ and ]] subtraction syntax detection
        let j = i;
        if (source[j] === '^') j++;
        if (source[j] === '-' && source[j + 1] === '[') {
          throw new XsdRegexError('XSD 1.1 character-class subtraction is not supported', source);
        }
        continue;
      }
      if (c === ']') {
        inClass = false;
        out += c;
        i++;
        continue;
      }
      if (c === '{') {
        // quantifier {n}, {n,}, {n,m}?
        const m = source.slice(i).match(/^\{(\d+)(,(\d*))?\}/);
        if (m) {
          out += m[0];
          i += m[0].length;
          continue;
        }
        out += '\\{';
        i++;
        continue;
      }
      if (c === '}') {
        // literal brace (a valid quantifier's } was consumed with its {)
        out += '\\}';
        i++;
        continue;
      }
      if (c === '.' && !inClass) {
        // XSD '.' = any char except \n \r. Keep JS '.' (matches all except
        // line terminators incl. \u2028/\u2029, and honors the 's' flag).
        out += c;
        i++;
        continue;
      }
      out += c;
      i++;
    }
    return out;
  }

  function translateUnicodeProperty(name, source, inClass) {
    let negated = false;
    let nm = name;
    if (nm.startsWith('^')) {
      negated = true;
      nm = nm.slice(1);
    }
    if (nm.startsWith('Is') && nm.length > 2) {
      const base = nm.slice(2);
      if (CATEGORIES.has(base)) {
        return `${negated ? '\\P' : '\\p'}{${base}}`;
      }
      if (SCRIPTS.has(base)) {
        return `${negated ? '\\P' : '\\p'}{Script=${base}}`;
      }
      const block = BLOCKS[base] || BLOCKS[normalizeBlockName(base)];
      if (block) {
        const ranges = blockToRangeString(block[0], block[1]);
        if (inClass) {
          if (negated) {
            throw new XsdRegexError('negated Unicode block inside a character class is not supported', source);
          }
          return ranges;
        }
        return negated ? `[^${ranges}]` : `[${ranges}]`;
      }
      throw new XsdRegexError(`unsupported Unicode block '\\p{${name}}'`, source);
    }
    if (CATEGORIES.has(nm)) {
      return `${negated ? '\\P' : '\\p'}{${nm}}`;
    }
    if (SCRIPTS.has(nm)) {
      return `${negated ? '\\P' : '\\p'}{Script=${nm}}`;
    }
    if (nm.startsWith('Script=') || nm.startsWith('sc=')) {
      return `${negated ? '\\P' : '\\p'}{${nm}}`;
    }
    if (nm.startsWith('General_Category=') || nm.startsWith('gc=')) {
      return `${negated ? '\\P' : '\\p'}{${nm}}`;
    }
    throw new XsdRegexError(`unsupported Unicode property '\\p{${name}}'`, source);
  }

  function normalizeBlockName(base) {
    // "Latin Extended-A" style names -> LatinExtendedA
    return base.replace(/[- ]/g, '');
  }

  const cache = new Map();

  /**
   * Compile an XSD/XPath regular expression to a JS RegExp.
   * @param {string} source pattern text
   * @param {object} [opts] {anchored (default true), flags (i/s/m/x/q), global}
   */
  function compile(source, opts) {
    opts = opts || {};
    const anchored = opts.anchored !== false;
    const flagsStr = opts.flags || '';
    const global = !!opts.global;
    const cacheKey = `${source}\u0000${anchored ? 'A' : ''}\u0000${flagsStr}\u0000${global ? 'g' : ''}`;
    const cached = cache.get(cacheKey);
    if (cached) return cached;

    let jsFlags = '';
    let pattern = source;
    const seen = { i: false, s: false, m: false, x: false, q: false };
    for (const f of flagsStr) {
      if (!(f in seen)) {
        throw new XsdRegexError(`unsupported regular expression flag '${f}'`, source);
      }
      if (seen[f]) continue;
      seen[f] = true;
      if (f === 'q') continue; // handled below
      if (f === 'x') continue; // handled below
      jsFlags += f;
    }

    if (seen.q) {
      // literal mode: escape everything
      pattern = source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    } else {
      if (seen.x) {
        pattern = stripWhitespace(source);
      }
      pattern = translate(pattern);
    }

    let body = pattern;
    if (anchored) {
      body = `^(?:${pattern})$`;
    }

    jsFlags += 'u';
    if (global) jsFlags += 'g';

    let regex;
    try {
      regex = new RegExp(body, jsFlags);
    } catch (e) {
      // Some patterns valid in XSD (e.g. stray escapes) fail in u-mode; retry
      // without 'u' when the pattern does not need unicode escapes.
      if (body.includes('\\u{') || /\\p\{|\{[\d,]+\}/.test(body) === false) {
        try {
          regex = new RegExp(body, jsFlags.replace('u', ''));
          cache.set(cacheKey, regex);
          return regex;
        } catch (e2) {
          throw new XsdRegexError(`invalid pattern: ${e2.message}`, source);
        }
      }
      throw new XsdRegexError(`invalid pattern: ${e.message}`, source);
    }
    cache.set(cacheKey, regex);
    return regex;
  }

  function stripWhitespace(source) {
    // x flag: whitespace in the pattern is ignored (except within classes)
    let out = '';
    let inClass = false;
    for (let i = 0; i < source.length; i++) {
      const c = source[i];
      if (c === '\\') {
        out += c + (source[i + 1] || '');
        i++;
        continue;
      }
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      if (!inClass && (c === ' ' || c === '\t' || c === '\r' || c === '\n')) continue;
      if (c === '#') break; // comment to end of line
      out += c;
    }
    return out;
  }

  NS.XsdRegex = {
    compile,
    translate,
    XsdRegexError,
  };
})(NS);
