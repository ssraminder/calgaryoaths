/**
 * Date formatting for orders, invoices and signed terms. Always shown in
 * Calgary time, whether it runs in a staff browser or on the server (Netlify
 * runs in UTC).
 *
 * Date-only values such as `order_date` ("2026-12-01") are calendar dates, not
 * instants: `new Date("2026-12-01")` is midnight UTC, which is the previous
 * evening in Calgary, so they must never go through a timezone conversion.
 */
import { CALGARY_TZ, calgaryDateStr } from '@/lib/calgary-time';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const dateFmt = new Intl.DateTimeFormat('en-US', { timeZone: CALGARY_TZ, year: 'numeric', month: 'numeric', day: 'numeric' });
const dateOnlyFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' });
const dateTimeFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: CALGARY_TZ,
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
});

/** e.g. "12/1/2026". Accepts a YYYY-MM-DD calendar date or a timestamp (shown as its Calgary date). */
export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  if (DATE_ONLY.test(value)) {
    const [y, m, d] = value.split('-').map(Number);
    return dateOnlyFmt.format(new Date(Date.UTC(y, m - 1, d)));
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : dateFmt.format(date);
}

/** e.g. "12/1/2026, 3:53:40 PM" in Calgary time. */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : dateTimeFmt.format(date);
}

/** Today's calendar date in Calgary, YYYY-MM-DD (for stamping new orders). */
export function calgaryToday(now: Date = new Date()): string {
  return calgaryDateStr(now);
}
