export const MAX_REPEAT_ENTRIES = 120;
export const MAX_MONTHLY_ENTRIES = MAX_REPEAT_ENTRIES;

const repeatIntervals = {
  weekly: { label: 'Weekly', days: 7 },
  every_2_weeks: { label: 'Every 2 weeks', days: 14 },
  monthly: { label: 'Monthly', months: 1 },
  every_2_months: { label: 'Every 2 months', months: 2 },
  quarterly: { label: 'Quarterly', months: 3 },
  every_6_months: { label: 'Every 6 months', months: 6 },
  yearly: { label: 'Yearly', months: 12 },
};

export const REPEAT_FREQUENCIES = Object.entries(repeatIntervals).map(([id, { label }]) => ({ id, label }));

export function isValidCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0001-01-01') return false;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function anchoredMonth(startDate, offset) {
  const [startYear, startMonth, startDay] = startDate.split('-').map(Number);
  const monthIndex = startYear * 12 + startMonth - 1 + offset;
  const year = Math.floor(monthIndex / 12);
  const month = monthIndex % 12 + 1;
  if (year > 9999) return null;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(Math.min(startDay, daysInMonth)).padStart(2, '0')}`;
}

function dateAfterDays(startDate, offset) {
  const date = new Date(`${startDate}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.getUTCFullYear() <= 9999 ? date.toISOString().slice(0, 10) : null;
}

function buildDates(startDate, repeat, legacyFrequency) {
  if (!isValidCalendarDate(startDate)) throw new Error('Choose a valid first payment date.');
  if (repeat === null || repeat === undefined) return [startDate];
  if (typeof repeat !== 'object' || Array.isArray(repeat)) throw new Error('Choose a valid repeat option.');
  const frequency = legacyFrequency ?? repeat.frequency;
  if (typeof frequency !== 'string' || !Object.hasOwn(repeatIntervals, frequency)) {
    throw new Error('Choose a valid repeat frequency.');
  }
  const { days, months } = repeatIntervals[frequency];
  // Calculate each date from the start so shorter months do not change the original day.
  const dateAt = days
    ? (index) => dateAfterDays(startDate, index * days)
    : (index) => anchoredMonth(startDate, index * months);
  const keys = Object.keys(repeat);
  const keyCount = legacyFrequency ? 2 : 3;

  if (repeat.end_type === 'count') {
    if (keys.length !== keyCount || !keys.includes('count') || !Number.isInteger(repeat.count) || repeat.count < 1 || repeat.count > MAX_REPEAT_ENTRIES) {
      throw new Error(`Enter a number of occurrences from 1 to ${MAX_REPEAT_ENTRIES}.`);
    }
    const dates = Array.from({ length: repeat.count }, (_, index) => dateAt(index));
    if (dates.includes(null)) throw new Error('The schedule goes beyond the supported date range.');
    return dates;
  }
  if (repeat.end_type === 'date') {
    if (keys.length !== keyCount || !keys.includes('end_date') || !isValidCalendarDate(repeat.end_date) || repeat.end_date < startDate) {
      throw new Error('Choose an end date on or after the first payment date.');
    }
    const dates = [];
    for (let index = 0; index <= MAX_REPEAT_ENTRIES; index++) {
      const date = dateAt(index);
      if (!date || date > repeat.end_date) return dates;
      dates.push(date);
    }
    throw new Error(`A schedule can contain at most ${MAX_REPEAT_ENTRIES} occurrences.`);
  }
  throw new Error('Choose a number of occurrences or an end date.');
}

export function buildRepeatDates(startDate, repeat) {
  return buildDates(startDate, repeat);
}

// Older clients send monthly_repeat without a frequency field.
export function buildMonthlyDates(startDate, monthlyRepeat) {
  return buildDates(startDate, monthlyRepeat, 'monthly');
}
