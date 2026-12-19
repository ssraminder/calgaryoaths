import { describe, it, expect } from 'vitest';
import { formatDate, formatDateTime, calgaryToday } from '@/lib/orders/dates';

// vitest runs with TZ=UTC, like Netlify — the same setup that caused the off-by-one.
describe('order date formatting', () => {
  it('shows a calendar date as that same day (no timezone shift)', () => {
    expect(formatDate('2026-12-01')).toBe('12/1/2026');
    expect(formatDate('2026-01-01')).toBe('1/1/2026');
  });

  it('shows timestamps as their Calgary date and time', () => {
    // 21:53 UTC on Dec 1 = 3:53 PM Calgary (UTC-6 all year), same day
    expect(formatDate('2026-12-01T21:53:40Z')).toBe('12/1/2026');
    expect(formatDateTime('2026-12-01T21:53:40Z')).toBe('12/1/2026, 3:53:40 PM');
    // 03:00 UTC on Dec 2 = 9 PM Calgary on Dec 1
    expect(formatDate('2026-12-02T03:00:00Z')).toBe('12/1/2026');
    // Summer is UTC-6 too
    expect(formatDateTime('2026-07-01T18:00:00Z')).toBe('7/1/2026, 12:00:00 PM');
  });

  it('handles empty values', () => {
    expect(formatDate(null)).toBe('—');
    expect(formatDateTime(undefined)).toBe('—');
  });

  it("stamps new orders with Calgary's date, not UTC's", () => {
    expect(calgaryToday(new Date('2026-12-02T03:00:00Z'))).toBe('2026-12-01'); // 9 PM Dec 1 in Calgary
    expect(calgaryToday(new Date('2026-12-02T08:00:00Z'))).toBe('2026-12-02'); // 2 AM Dec 2
  });
});
