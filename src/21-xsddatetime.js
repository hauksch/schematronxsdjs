// ==================== XSD date/time/duration ====================
// Parsing/validation of xs:date, xs:dateTime, xs:time, xs:duration and the
// xs:g* types into typed value objects ({__xs:'date', year, ...}) used by
// the XPath engine for comparisons.

(function (NS) {
  'use strict';

  const TZ = '(Z|[+-]\\d{2}:\\d{2})';
  const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

  const isLeapYear = (y) => (y % 4 !== 0 ? false : y % 100 !== 0 ? true : y % 400 === 0);
  const daysInMonth = (y, m) => (m === 2 && isLeapYear(y) ? 29 : DAYS[m - 1]);

  function parseTimezone(tz) {
    if (tz === undefined || tz === '') return undefined;
    if (tz === 'Z' || tz === 'z') return 0;
    if (!/^[+-]\d{2}:\d{2}$/.test(tz)) return null;
    const hh = parseInt(tz.slice(1, 3), 10), mm = parseInt(tz.slice(4, 6), 10);
    if (mm > 59 || hh > 14) return null;
    return (tz[0] === '-' ? -1 : 1) * (hh * 60 + mm);
  }

  const make = (kind, fields, lexical) => Object.assign({ __xs: kind, lexical: lexical || '' }, fields);

  const FRACTION = '(\\.\\d+)?';
  const SECOND = '(\\d{2}):(\\d{2}):(\\d{2})' + FRACTION;

  /** Parse a lexical value into a typed value; null if invalid. */
  function parse(kind, s) {
    if (typeof s !== 'string') return null;
    s = s.trim();
    let m, y, mo, d, tz;

    const checkYMD = (year, month, day) => {
      if (month < 1 || month > 12) return false;
      return day >= 1 && day <= daysInMonth(year, month);
    };
    // time() reads the HH/MM/SS/fraction groups starting at regex group `base`
    const time = (base) => {
      const hour = parseInt(m[base], 10), minute = parseInt(m[base + 1], 10);
      const second = parseFloat(m[base + 2] + (m[base + 3] || ''));
      if (hour > 24 || minute > 59 || second >= 60) return null;
      if (hour === 24 && (minute !== 0 || second !== 0)) return null;
      return { hour, minute, second };
    };

    switch (kind) {
      case 'date': {
        m = s.match(new RegExp(`^(-?)(\\d{4,})-(\\d{2})-(\\d{2})${TZ}?$`));
        if (!m) return null;
        y = parseInt(m[2], 10) * (m[1] === '-' ? -1 : 1);
        mo = parseInt(m[3], 10);
        d = parseInt(m[4], 10);
        if (!checkYMD(y, mo, d)) return null;
        tz = parseTimezone(m[5]);
        return tz === null ? null : make('date', { year: y, month: mo, day: d, tzMinutes: tz }, s);
      }
      case 'dateTime': {
        m = s.match(new RegExp(`^(-?)(\\d{4,})-(\\d{2})-(\\d{2})T${SECOND}${TZ}?$`));
        if (!m) return null;
        y = parseInt(m[2], 10) * (m[1] === '-' ? -1 : 1);
        mo = parseInt(m[3], 10);
        d = parseInt(m[4], 10);
        if (!checkYMD(y, mo, d)) return null;
        const t = time(5);
        if (!t) return null;
        tz = parseTimezone(m[9]);
        return tz === null ? null : make('dateTime', Object.assign({ year: y, month: mo, day: d, tzMinutes: tz }, t), s);
      }
      case 'time': {
        m = s.match(new RegExp(`^${SECOND}${TZ}?$`));
        if (!m) return null;
        const t = time(1);
        if (!t) return null;
        tz = parseTimezone(m[5]);
        return tz === null ? null : make('time', Object.assign({ tzMinutes: tz }, t), s);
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
        const f = (i) => (m[i] !== undefined ? parseFloat(m[i]) : 0);
        const seconds = (f(2) * 365 + f(4)) * 86400 + f(3) * 30 * 86400 + f(6) * 3600 + f(7) * 60 + f(8);
        return make('duration', {
          negative: m[1] === '-',
          years: f(2), months: f(3), days: f(4), hours: f(6), minutes: f(7), seconds: f(8),
          totalSeconds: m[1] === '-' ? -seconds : seconds,
        }, s);
      }
      case 'gYear': {
        m = s.match(new RegExp(`^(-?)(\\d{4,})${TZ}?$`));
        if (!m) return null;
        tz = parseTimezone(m[3]);
        return tz === null ? null : make('gYear', { year: parseInt(m[2], 10) * (m[1] === '-' ? -1 : 1), tzMinutes: tz }, s);
      }
      case 'gYearMonth': {
        m = s.match(new RegExp(`^(-?)(\\d{4,})-(\\d{2})${TZ}?$`));
        if (!m) return null;
        y = parseInt(m[2], 10) * (m[1] === '-' ? -1 : 1);
        mo = parseInt(m[3], 10);
        if (mo < 1 || mo > 12) return null;
        tz = parseTimezone(m[4]);
        return tz === null ? null : make('gYearMonth', { year: y, month: mo, tzMinutes: tz }, s);
      }
      case 'gMonth': {
        m = s.match(new RegExp(`^--(\\d{2})${TZ}?$`));
        if (!m) return null;
        mo = parseInt(m[1], 10);
        if (mo < 1 || mo > 12) return null;
        tz = parseTimezone(m[2]);
        return tz === null ? null : make('gMonth', { month: mo, tzMinutes: tz }, s);
      }
      case 'gMonthDay': {
        m = s.match(new RegExp(`^--(\\d{2})-(\\d{2})${TZ}?$`));
        if (!m) return null;
        mo = parseInt(m[1], 10);
        d = parseInt(m[2], 10);
        if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(2000, mo)) return null;
        tz = parseTimezone(m[3]);
        return tz === null ? null : make('gMonthDay', { month: mo, day: d, tzMinutes: tz }, s);
      }
      case 'gDay': {
        m = s.match(new RegExp(`^---(\\d{2})${TZ}?$`));
        if (!m) return null;
        d = parseInt(m[1], 10);
        if (d < 1 || d > 31) return null;
        tz = parseTimezone(m[2]);
        return tz === null ? null : make('gDay', { day: d, tzMinutes: tz }, s);
      }
      default:
        return null;
    }
  }

  const isValid = (kind, s) => parse(kind, s) !== null;

  NS.DateTime = { parse, isValid, isLeapYear, daysInMonth, parseTimezone };
})(NS);
