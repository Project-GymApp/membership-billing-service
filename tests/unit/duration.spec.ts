import { addDuration, membershipEnd } from '../../src/pricing/duration';

const BOGOTA = 'America/Bogota'; // UTC-5, no DST

describe('membership end (research R-408)', () => {
  it('ends at midnight of the same day one month on: last day is the day before', () => {
    // Jan 15 10:00 in Bogota
    const end = membershipEnd(new Date('2027-01-15T15:00:00Z'), 1, 'MONTH', BOGOTA);
    expect(end.toISOString()).toBe('2027-02-15T05:00:00.000Z');
  });

  it('January 31 + 1 month ends on March 1: the last day is February 28', () => {
    expect(membershipEnd(new Date('2027-01-31T15:00:00Z'), 1, 'MONTH', BOGOTA).toISOString()).toBe('2027-03-01T05:00:00.000Z');
  });

  it('in a leap year, January 31 + 1 month: last day February 29', () => {
    expect(addDuration({ y: 2028, m: 1, d: 31 }, 1, 'MONTH')).toEqual({ y: 2028, m: 3, d: 1 });
    expect(addDuration({ y: 2028, m: 1, d: 29 }, 1, 'MONTH')).toEqual({ y: 2028, m: 2, d: 29 });
  });

  it('February 29 + 1 year ends March 1', () => {
    expect(addDuration({ y: 2028, m: 2, d: 29 }, 1, 'YEAR')).toEqual({ y: 2029, m: 3, d: 1 });
  });

  it('counts days and weeks across months and years', () => {
    expect(addDuration({ y: 2027, m: 12, d: 30 }, 3, 'DAY')).toEqual({ y: 2028, m: 1, d: 2 });
    expect(addDuration({ y: 2027, m: 2, d: 25 }, 1, 'WEEK')).toEqual({ y: 2027, m: 3, d: 4 });
    expect(addDuration({ y: 2027, m: 11, d: 30 }, 3, 'MONTH')).toEqual({ y: 2028, m: 3, d: 1 });
  });

  it('uses the local date, not the UTC one', () => {
    // 23:30 on Jan 15 in Bogota is already Jan 16 in UTC.
    expect(membershipEnd(new Date('2027-01-16T04:30:00Z'), 1, 'DAY', BOGOTA).toISOString()).toBe('2027-01-16T05:00:00.000Z');
  });

  it('lands on local midnight across a daylight-saving change', () => {
    // Madrid moves to UTC+2 on 2027-03-28.
    const end = membershipEnd(new Date('2027-03-20T10:00:00Z'), 2, 'WEEK', 'Europe/Madrid');
    expect(end.toISOString()).toBe('2027-04-02T22:00:00.000Z');
  });
});
