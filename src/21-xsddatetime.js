// ==================== XSD date/time/duration ====================
// Parsing and validation of xs:date, xs:dateTime, xs:time, xs:duration and
// the xs:g* types. Produces typed value objects used by the XPath engine
// for comparisons ({__xs:'date', year, month, day, ...}).

(function (NS) {
  'use strict';

  const U = NS.Util;

  const TZ_RE = /^(Z|[+-](\d{2}):(\d{2}))$/;

  function parseTimezone(tz) {
    if (tz === undefined || tz === '') return undefined;
    if (tz === 'Z' || tz === 'z') return 0;
    const m = tz.match(/^[+-]\d{2}:\d{2}$/);
    if (!m) return null;
    const sign = tz[0] === '-' ? -1 : 1;
    const hh = parseInt(tz.slice(1, 3), 10);
    const mm = parseInt(tz.slice(4, 6), 10);
    if (mm > 59 || hh > 14) return null;
    return sign * (hh * 60 + mm);
  }

  function isLeapYear(y) {
    if (y % 4 !== 0) return false;
    if (y % 100 !== 0) return true;
    return y % 400 === 0;
  }

  const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

  function daysInMonth(year, month) {
    if (month === 2 && isLeapYear(year)) return 29;
    return DAYS_IN_MONTH[month - 1];
  }

  function make(kind, fields, lexical) {
    const v = Object.assign({ __xs: kind, lexical: lexical || '' }, fields);
    return v;
  }

  /**
   * Parse a lexical value into a typed value.
   * @param {string} kind date|dateTime|time|duration|gYear|gYearMonth|gMonth|gMonthDay|gDay
   * @param {string} s
   * @returns {object|null} typed value or null if invalid
   */
  function parse(kind, s) {
    if (typeof s !== 'string') return null;
    s = s.trim();
    let m;
    switch (kind) {
      case 'date': {
        m = s.match(/^(-?)(\d{4,})-(\d{2})-(\d{2})(Z|[+-]\d{2}:\d{2})?$/);
        if (!m) return null;
        const year = parseInt(m[2], 10) * (m[1] === '-' ? -1 : 1);
        const month = parseInt(m[3], 10);
        const day = parseInt(m[4], 10);
        if (month < 1 || month > 12) return null;
        if (day < 1 || day > daysInMonth(year, month)) return null;
        const tz = parseTimezone(m[5]);
        if (tz === null) return null;
        return make('date', { year, month, day, tzMinutes: tz }, s);
      }
      case 'dateTime': {
        m = s.match(/^(-?)(\d{4,})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/);
        if (!m) return null;
        const year = parseInt(m[2], 10) * (m[1] === '-' ? -1 : 1);
        const month = parseInt(m[3], 10);
        const day = parseInt(m[4], 10);
        const hour = parseInt(m[5], 10);
        const minute = parseInt(m[6], 10);
        const second = parseFloat(m[7] + (m[8] || ''));
        if (month < 1 || month > 12) return null;
        if (day < 1 || day > daysInMonth(year, month)) return null;
        if (hour > 24 || minute > 59) return null;
        if (hour === 24 && (minute !== 0 || second !== 0)) return null;
        if (second >= 60) return null;
        const tz = parseTimezone(m[9]);
        if (tz === null) return null;
        return make('dateTime', { year, month, day, hour, minute, second, tzMinutes: tz }, s);
      }
      case 'time': {
        m = s.match(/^(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/);
        if (!m) return null;
        const hour = parseInt(m[1], 10);
        const minute = parseInt(m[2], 10);
        const second = parseFloat(m[3] + (m[4] || ''));
        if (hour > 24 || minute > 59) return null;
        if (hour === 24 && (minute !== 0 || second !== 0)) return null;
        if (second >= 60) return null;
        const tz = parseTimezone(m[5]);
        if (tz === null) return null;
        return make('time', { hour, minute, second, tzMinutes: tz }, s);
      }
      case 'duration':
      case 'yearMonthDuration':
      case 'dayTimeDuration': {
        m = s.match(/^(-)?P(?!$)(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)D)?(?:(T)(?!$)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d*)?)S)?)?$/);
        if (!m) return null;
        const hasDate = m[2] !== undefined || m[3] !== undefined || m[4] !== undefined;
        const hasTime = m[5] === 'T' && (m[6] !== undefined || m[7] !== undefined || m[8] !== undefined);
        if (!hasDate && !hasTime) return null;
        if (kind === 'yearMonthDuration' && (m[4] !== undefined || m[5] === 'T')) return null;
        if (kind === 'dayTimeDuration' && (m[2] !== undefined || m[3] !== undefined)) return null;
        const negative = m[1] === '-';
        const years = m[2] !== undefined ? parseInt(m[2], 10) : 0;
        const months = m[3] !== undefined ? parseInt(m[3], 10) : 0;
        const days = m[4] !== undefined ? parseInt(m[4], 10) : 0;
        const hours = m[6] !== undefined ? parseInt(m[6], 10) : 0;
        const minutes = m[7] !== undefined ? parseInt(m[7], 10) : 0;
        const seconds = m[8] !== undefined ? parseFloat(m[8]) : 0;
        const totalSeconds =
          (years * 365 + days) * 86400 + months * 30 * 86400 + hours * 3600 + minutes * 60 + seconds;
        return make('duration', {
          negative,
          years, months, days, hours, minutes, seconds,
          totalSeconds: negative ? -totalSeconds : totalSeconds,
        }, s);
      }
      case 'gYear': {
        m = s.match(/^(-?)(\d{4,})(Z|[+-]\d{2}:\d{2})?$/);
        if (!m) return null;
        const year = parseInt(m[2], 10) * (m[1] === '-' ? -1 : 1);
        const tz = parseTimezone(m[3]);
        if (tz === null) return null;
        return make('gYear', { year, tzMinutes: tz }, s);
      }
      case 'gYearMonth': {
        m = s.match(/^(-?)(\d{4,})-(\d{2})(Z|[+-]\d{2}:\d{2})?$/);
        if (!m) return null;
        const year = parseInt(m[2], 10) * (m[1] === '-' ? -1 : 1);
        const month = parseInt(m[3], 10);
        if (month < 1 || month > 12) return null;
        const tz = parseTimezone(m[4]);
        if (tz === null) return null;
        return make('gYearMonth', { year, month, tzMinutes: tz }, s);
      }
      case 'gMonth': {
        m = s.match(/^--(\d{2})(Z|[+-]\d{2}:\d{2})?$/);
        if (!m) return null;
        const month = parseInt(m[1], 10);
        if (month < 1 || month > 12) return null;
        const tz = parseTimezone(m[2]);
        if (tz === null) return null;
        return make('gMonth', { month, tzMinutes: tz }, s);
      }
      case 'gMonthDay': {
        m = s.match(/^--(\d{2})-(\d{2})(Z|[+-]\d{2}:\d{2})?$/);
        if (!m) return null;
        const month = parseInt(m[1], 10);
        const day = parseInt(m[2], 10);
        if (month < 1 || month > 12) return null;
        if (day < 1 || day > daysInMonth(2000, month)) return null;
        const tz = parseTimezone(m[3]);
        if (tz === null) return null;
        return make('gMonthDay', { month, day, tzMinutes: tz }, s);
      }
      case 'gDay': {
        m = s.match(/^---(\d{2})(Z|[+-]\d{2}:\d{2})?$/);
        if (!m) return null;
        const day = parseInt(m[1], 10);
        if (day < 1 || day > 31) return null;
        const tz = parseTimezone(m[2]);
        if (tz === null) return null;
        return make('gDay', { day, tzMinutes: tz }, s);
      }
      default:
        return null;
    }
  }

  /** Quick lexical validity check without building objects. */
  function isValid(kind, s) {
    return parse(kind, s) !== null;
  }

  NS.DateTime = {
    parse,
    isValid,
    isLeapYear,
    daysInMonth,
    parseTimezone,
  };
})(NS);
