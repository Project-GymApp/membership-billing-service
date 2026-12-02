/**
 * When a membership ends (FR-006, research R-408): midnight, in the gym's
 * timezone, of the local start date plus the duration - an exclusive end, so
 * the day before is the last day. When that day does not exist in the target
 * month (January 31 + 1 month), the end is the first day of the following
 * month, so the last day is that month's last. Computed once at the sale and
 * stored as an instant; a later timezone change rewrites nothing.
 */
export type DurationUnit = 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';

interface LocalDate {
  readonly y: number;
  readonly m: number; // 1-12
  readonly d: number;
}

export function membershipEnd(start: Date, value: number, unit: DurationUnit, timeZone: string): Date {
  return midnightIn(addDuration(localDate(start, timeZone), value, unit), timeZone);
}

export function addDuration(date: LocalDate, value: number, unit: DurationUnit): LocalDate {
  if (unit === 'DAY' || unit === 'WEEK') {
    const t = Date.UTC(date.y, date.m - 1, date.d) + value * (unit === 'WEEK' ? 7 : 1) * 86_400_000;
    const r = new Date(t);
    return { y: r.getUTCFullYear(), m: r.getUTCMonth() + 1, d: r.getUTCDate() };
  }
  const months = (date.y * 12 + date.m - 1) + value * (unit === 'YEAR' ? 12 : 1);
  const y = Math.floor(months / 12);
  const m = (months % 12) + 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (date.d <= last) return { y, m, d: date.d };
  // The day does not exist in that month: the first of the next one.
  return m === 12 ? { y: y + 1, m: 1, d: 1 } : { y, m: m + 1, d: 1 };
}

export function localDate(instant: Date, timeZone: string): LocalDate {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(instant);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return { y: get('year'), m: get('month'), d: get('day') };
}

/** The instant of 00:00 on `date` in `timeZone`; on a DST gap, the first instant after it. */
export function midnightIn(date: LocalDate, timeZone: string): Date {
  const wall = Date.UTC(date.y, date.m - 1, date.d);
  let guess = wall - offsetMs(new Date(wall), timeZone);
  // Twice: the offset at the guess may differ from the offset at wall time.
  guess = wall - offsetMs(new Date(guess), timeZone);
  return new Date(guess);
}

/** The zone's offset from UTC at `instant`, in milliseconds. */
function offsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(instant);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}
