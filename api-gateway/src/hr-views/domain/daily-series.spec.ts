import {
  DEFAULT_TIME_ZONE,
  isUnknownTimeZoneError,
  lastNDays,
  localDate,
  resolveTimeZone,
  zeroFill,
} from './daily-series';

describe('daily-series', () => {
  it('resolveTimeZone keeps valid IANA zones and falls back otherwise', () => {
    expect(resolveTimeZone('Europe/Paris')).toBe('Europe/Paris');
    expect(resolveTimeZone('UTC')).toBe('UTC');
    expect(resolveTimeZone('Bogus/Zone')).toBe(DEFAULT_TIME_ZONE);
    expect(resolveTimeZone("'; DROP TABLE x; --")).toBe(DEFAULT_TIME_ZONE);
    expect(resolveTimeZone('')).toBe(DEFAULT_TIME_ZONE);
    expect(resolveTimeZone(undefined)).toBe(DEFAULT_TIME_ZONE);
    expect(resolveTimeZone('A'.repeat(65))).toBe(DEFAULT_TIME_ZONE);
  });

  it('resolveTimeZone returns the input unchanged (no ICU renaming)', () => {
    expect(resolveTimeZone('Asia/Ho_Chi_Minh')).toBe('Asia/Ho_Chi_Minh');
    expect(resolveTimeZone('America/Argentina/Buenos_Aires')).toBe(
      'America/Argentina/Buenos_Aires',
    );
    expect(resolveTimeZone('Etc/GMT+7')).toBe('Etc/GMT+7');
  });

  it('resolveTimeZone refuses offsets (PostgreSQL reads their sign the other way)', () => {
    for (const tz of ['+07:00', '-05:00', '+0700', 'GMT+7', 'UTC+07:00']) {
      expect(resolveTimeZone(tz)).toBe(DEFAULT_TIME_ZONE);
    }
  });

  it('isUnknownTimeZoneError needs both the PG code and a time zone message', () => {
    const pg = (code: string, message: string) =>
      Object.assign(new Error(message), { code });
    expect(
      isUnknownTimeZoneError(pg('22023', 'time zone "X/Y" not recognized')),
    ).toBe(true);
    // Same SQLSTATE, other cause: must not be retried as a zone problem.
    expect(
      isUnknownTimeZoneError(pg('22023', 'invalid value for parameter')),
    ).toBe(false);
    expect(isUnknownTimeZoneError(pg('42P01', 'time zone table missing'))).toBe(
      false,
    );
    expect(isUnknownTimeZoneError(null)).toBe(false);
    expect(isUnknownTimeZoneError('time zone')).toBe(false);
  });

  it('localDate follows the zone, not UTC', () => {
    const late = new Date('2026-11-07T18:30:00Z'); // 01:30 on the 8th in +07
    expect(localDate(late, 'Asia/Ho_Chi_Minh')).toBe('2026-11-08');
    expect(localDate(late, 'UTC')).toBe('2026-11-07');
  });

  it('lastNDays: 14 days oldest first, ending today, across a month edge', () => {
    const days = lastNDays(
      new Date('2026-11-03T05:00:00Z'),
      'Asia/Ho_Chi_Minh',
      14,
    );
    expect(days).toHaveLength(14);
    expect(days[13]).toBe('2026-11-03');
    expect(days[0]).toBe('2026-10-21');
    expect(new Set(days).size).toBe(14);
  });

  it('zeroFill keeps order and fills gaps with 0', () => {
    const days = ['2026-11-01', '2026-11-02', '2026-11-03'];
    expect(
      zeroFill(
        [
          { date: '2026-11-03', completed: 2 },
          { date: '2026-10-01', completed: 9 },
        ],
        days,
      ),
    ).toEqual([
      { date: '2026-11-01', completed: 0 },
      { date: '2026-11-02', completed: 0 },
      { date: '2026-11-03', completed: 2 },
    ]);
    expect(zeroFill([], days).every((d) => d.completed === 0)).toBe(true);
  });
});
