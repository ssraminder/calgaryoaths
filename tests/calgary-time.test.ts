import { describe, it, expect } from 'vitest';
import { addDays, calgaryDateStr, calgaryLocalToUtc, calgaryTimeStr, dayOfWeek } from '@/lib/calgary-time';

describe('calgary-time', () => {
  it('converts Calgary wall time to UTC at a fixed UTC-6 all year (no winter MST)', () => {
    expect(calgaryLocalToUtc('2026-10-26', '11:00').toISOString()).toBe('2026-10-26T17:00:00.000Z');
    expect(calgaryLocalToUtc('2026-11-02', '11:00').toISOString()).toBe('2026-11-02T17:00:00.000Z');
    expect(calgaryLocalToUtc('2026-12-17', '09:30').toISOString()).toBe('2026-12-17T15:30:00.000Z');
    expect(calgaryLocalToUtc('2027-01-15', '16:00').toISOString()).toBe('2027-01-15T22:00:00.000Z');
  });

  it('does not shift on the old DST-end day (Nov 1 2026) and handles 24:00', () => {
    expect(calgaryLocalToUtc('2026-11-01', '00:00').toISOString()).toBe('2026-11-01T06:00:00.000Z');
    expect(calgaryLocalToUtc('2026-11-01', '12:00').toISOString()).toBe('2026-11-01T18:00:00.000Z');
    expect(calgaryLocalToUtc('2026-10-26', '24:00').toISOString()).toBe('2026-10-27T06:00:00.000Z');
  });

  it('accepts HH:MM:SS as stored in co_availability_rules', () => {
    expect(calgaryLocalToUtc('2026-10-26', '11:00:00').toISOString()).toBe('2026-10-26T17:00:00.000Z');
  });

  it('formats instants as Calgary date/time', () => {
    const d = new Date('2026-10-27T05:30:00Z'); // 23:30 Calgary on the 26th
    expect(calgaryDateStr(d)).toBe('2026-10-26');
    expect(calgaryTimeStr(d)).toBe('23:30');
    expect(calgaryTimeStr(new Date('2026-10-26T06:00:00Z'))).toBe('00:00'); // never "24:00"
    // Winter: still UTC-6
    expect(calgaryTimeStr(new Date('2026-12-17T15:30:00Z'))).toBe('09:30');
    expect(calgaryDateStr(new Date('2026-12-18T05:30:00Z'))).toBe('2026-12-17');
  });

  it('does date arithmetic without the server timezone', () => {
    const before = process.env.TZ;
    process.env.TZ = 'Pacific/Auckland';
    try {
      expect(addDays('2026-10-31', 2)).toBe('2026-11-02');
      expect(dayOfWeek('2026-10-26')).toBe(1); // Monday
      expect(calgaryLocalToUtc('2026-10-26', '11:00').toISOString()).toBe('2026-10-26T17:00:00.000Z');
    } finally {
      process.env.TZ = before;
    }
  });
});
