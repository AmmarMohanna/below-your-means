import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMonthlyDates, buildRepeatDates, isValidCalendarDate, MAX_MONTHLY_ENTRIES, REPEAT_FREQUENCIES } from '../src/lib/monthly-series.js';

test('ordinary add and a one-month schedule include exactly the original date', () => {
  assert.deepEqual(buildMonthlyDates('2026-09-19'), ['2026-09-19']);
  assert.deepEqual(buildMonthlyDates('2026-09-19', null), ['2026-09-19']);
  assert.deepEqual(buildMonthlyDates('2026-09-19', { end_type: 'count', count: 1 }), ['2026-09-19']);
});

test('month-end schedules anchor the first day instead of drifting after February', () => {
  assert.deepEqual(buildMonthlyDates('2026-01-31', { end_type: 'count', count: 4 }), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  assert.deepEqual(buildMonthlyDates('2028-01-30', { end_type: 'count', count: 3 }), ['2028-01-30', '2028-02-29', '2028-03-30']);
});

test('leap years, December rollover, and Beirut DST dates use calendar months', () => {
  assert.deepEqual(buildMonthlyDates('2027-12-29', { end_type: 'count', count: 4 }), ['2027-12-29', '2028-01-29', '2028-02-29', '2028-03-29']);
  assert.deepEqual(buildMonthlyDates('2026-03-29', { end_type: 'count', count: 2 }), ['2026-03-29', '2026-04-29']);
  assert.deepEqual(buildMonthlyDates('2099-12-31', { end_type: 'count', count: 3 }), ['2099-12-31', '2100-01-31', '2100-02-28']);
});

test('end date is inclusive and does not force an entry on a nonmatching day', () => {
  assert.deepEqual(buildMonthlyDates('2026-01-31', { end_type: 'date', end_date: '2026-03-31' }), ['2026-01-31', '2026-02-28', '2026-03-31']);
  assert.deepEqual(buildMonthlyDates('2026-01-31', { end_type: 'date', end_date: '2026-03-30' }), ['2026-01-31', '2026-02-28']);
  assert.deepEqual(buildMonthlyDates('2026-01-31', { end_type: 'date', end_date: '2026-01-31' }), ['2026-01-31']);
});

test('both repeat modes enforce 120 entries, including the first', () => {
  assert.equal(MAX_MONTHLY_ENTRIES, 120);
  const maximum = buildMonthlyDates('2026-01-31', { end_type: 'count', count: 120 });
  assert.equal(maximum.length, 120);
  assert.equal(maximum.at(-1), '2035-12-31');
  assert.equal(buildMonthlyDates('2026-01-31', { end_type: 'date', end_date: '2036-01-30' }).length, 120);
  assert.throws(() => buildMonthlyDates('2026-01-31', { end_type: 'date', end_date: '2036-01-31' }), /120/);
  assert.throws(() => buildMonthlyDates('2026-01-31', { end_type: 'date', end_date: '9999-12-31' }), /120/);
});

test('invalid counts, missing configuration, extra keys and invalid dates are rejected', () => {
  const configurations = [
    false, true, 3, 'monthly', [], {},
    { end_type: 'count' }, { end_type: 'count', count: 0 }, { end_type: 'count', count: -1 },
    { end_type: 'count', count: 121 }, { end_type: 'count', count: 1.5 }, { end_type: 'count', count: '6' },
    { end_type: 'count', count: Infinity }, { end_type: 'count', count: NaN },
    { end_type: 'count', count: 6, end_date: '2026-12-31' },
    { end_type: 'date' }, { end_type: 'date', end_date: '2026-09-18' },
    { end_type: 'date', end_date: '2026-02-30' }, { end_type: 'date', end_date: '2026-10-01', count: 6 },
    { end_type: 'weekly', count: 6 },
  ];
  for (const repeat of configurations) assert.throws(() => buildMonthlyDates('2026-09-19', repeat));
  for (const date of ['', 'bad', '2026-02-30', '2026-2-03', '0000-01-01', null, 1]) {
    assert.equal(isValidCalendarDate(date), false);
    assert.throws(() => buildMonthlyDates(date, { end_type: 'count', count: 2 }));
  }
});

test('calendar bounds do not wrap four-digit years or map years 1-99 to 1900', () => {
  assert.deepEqual(buildMonthlyDates('0001-01-31', { end_type: 'count', count: 2 }), ['0001-01-31', '0001-02-28']);
  assert.deepEqual(buildMonthlyDates('9999-12-31', { end_type: 'date', end_date: '9999-12-31' }), ['9999-12-31']);
  assert.throws(() => buildMonthlyDates('9999-12-31', { end_type: 'count', count: 2 }), /date range/);
});

test('every repeat frequency uses the original weekday or day of month', () => {
  const schedules = {
    weekly: ['2026-03-25', '2026-04-01', '2026-04-08'],
    every_2_weeks: ['2026-03-25', '2026-04-08', '2026-04-22'],
    monthly: ['2026-01-31', '2026-02-28', '2026-03-31'],
    every_2_months: ['2026-07-31', '2026-09-30', '2026-11-30', '2027-01-31'],
    quarterly: ['2026-10-31', '2027-01-31', '2027-04-30', '2027-07-31'],
    every_6_months: ['2027-08-31', '2028-02-29', '2028-08-31'],
    yearly: ['2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29'],
  };
  assert.deepEqual(REPEAT_FREQUENCIES.map(({ id }) => id), Object.keys(schedules));
  for (const [frequency, dates] of Object.entries(schedules)) {
    const [start] = dates;
    assert.deepEqual(buildRepeatDates(start, { frequency, end_type: 'count', count: dates.length }), dates);
    assert.deepEqual(buildRepeatDates(start, { frequency, end_type: 'date', end_date: dates.at(-1) }), dates);
  }
});

test('weekly cutoff and yearly bounds exclude dates outside the schedule', () => {
  const weekly = { frequency: 'weekly', end_type: 'date' };
  assert.equal(buildRepeatDates('2026-01-01', { ...weekly, end_date: '2028-04-19' }).length, 120);
  assert.throws(() => buildRepeatDates('2026-01-01', { ...weekly, end_date: '2028-04-20' }), /120/);
  assert.deepEqual(buildRepeatDates('0001-01-01', { ...weekly, end_date: '0001-01-08' }), ['0001-01-01', '0001-01-08']);
  assert.deepEqual(buildRepeatDates('9999-12-30', { ...weekly, end_date: '9999-12-31' }), ['9999-12-30']);
  assert.throws(() => buildRepeatDates('9999-12-30', { frequency: 'yearly', end_type: 'count', count: 2 }), /date range/);
});

test('new repeat requests require a supported frequency and one end condition', () => {
  for (const repeat of [
    { end_type: 'count', count: 2 },
    { frequency: 'constructor', end_type: 'count', count: 2 },
    { frequency: 'weekly', end_type: 'date', end_date: '2026-02-30' },
    { frequency: 'weekly', end_type: 'count', count: 2, end_date: '2026-03-01' },
  ]) assert.throws(() => buildRepeatDates('2026-01-01', repeat));
  assert.throws(() => buildMonthlyDates('2026-01-01', { frequency: 'weekly', end_type: 'count', count: 2 }));
});
