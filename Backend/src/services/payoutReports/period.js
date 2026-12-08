'use strict';

// Calendar periods in the store's own time zone. A payout belongs to the
// month of its issue date as the merchant's Shopify admin shows it, which is
// the store's IANA time zone, not UTC.

const PERIOD = /^(\d{4})-(0[1-9]|1[0-2])$/;

function assertPeriod(period) {
  const match = PERIOD.exec(String(period || ''));
  if (!match) throw Object.assign(new Error('Period must look like 2026-11.'), { statusCode: 400, code: 'PAYOUT_REPORT_PERIOD_INVALID' });
  const year = Number(match[1]);
  if (year < 2015 || year > 2100) throw Object.assign(new Error('Period year is out of range.'), { statusCode: 400, code: 'PAYOUT_REPORT_PERIOD_INVALID' });
  return { year, month: Number(match[2]) };
}

function assertTimeZone(timeZone) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(0);
    return timeZone;
  } catch {
    throw Object.assign(new Error(`Unknown time zone ${timeZone}`), { code: 'PAYOUT_REPORT_TIMEZONE_INVALID' });
  }
}

const partsFormatters = new Map();
function wallParts(instant, timeZone) {
  let formatter = partsFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    partsFormatters.set(timeZone, formatter);
  }
  const parts = {};
  for (const part of formatter.formatToParts(new Date(instant))) parts[part.type] = part.value;
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second),
  };
}

/** 'YYYY-MM-DD' of an instant in the time zone. */
function localDate(instant, timeZone) {
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) throw Object.assign(new Error('Invalid date'), { code: 'PAYOUT_REPORT_DATE_INVALID' });
  const p = wallParts(date, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

function localPeriod(instant, timeZone) {
  return localDate(instant, timeZone).slice(0, 7);
}

function offsetMs(instantMs, timeZone) {
  const p = wallParts(instantMs, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instantMs / 1000) * 1000;
}

/** The UTC instant of local midnight at the start of y-m-d in the time zone. */
function localMidnightUtc(year, month, day, timeZone) {
  const guess = Date.UTC(year, month - 1, day);
  let instant = guess - offsetMs(guess, timeZone);
  instant = guess - offsetMs(instant, timeZone);
  // A zone that skips midnight (DST at 00:00) has no local 00:00; the first
  // instant of the day is then the transition itself, which is still correct
  // for a [start, end) window because nothing exists in the skipped hour.
  return new Date(instant);
}

function nextPeriod(period) {
  const { year, month } = assertPeriod(period);
  return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
}

function previousPeriod(period) {
  const { year, month } = assertPeriod(period);
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
}

/** [start, end) of the calendar month in the time zone, as UTC instants. */
function periodBounds(period, timeZone) {
  const { year, month } = assertPeriod(period);
  const next = assertPeriod(nextPeriod(period));
  return {
    start: localMidnightUtc(year, month, 1, timeZone),
    end: localMidnightUtc(next.year, next.month, 1, timeZone),
    firstDay: `${period}-01`,
    lastDay: localDate(localMidnightUtc(next.year, next.month, 1, timeZone).getTime() - 1, timeZone),
  };
}

/** True when the month is over in the store's time zone. */
function periodClosed(period, now, timeZone) {
  return new Date(now).getTime() >= periodBounds(period, timeZone).end.getTime();
}

function monthOf(period) {
  return assertPeriod(period).month;
}

module.exports = {
  assertPeriod, assertTimeZone, localDate, localPeriod, localMidnightUtc,
  nextPeriod, previousPeriod, periodBounds, periodClosed, monthOf,
};
