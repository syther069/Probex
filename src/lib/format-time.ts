/**
 * Dates and numbers that read the same on the server and in the browser. Pages render on the server first, so a
 * format that depends on the machine's locale or time zone makes React throw the page away and draw it again.
 * Times are shown in UTC with a label, the way market deadlines are written in their rules.
 */
type When = number | string | Date | null | undefined;

const DASH = '—';

function toDate(value: When): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isFinite(d.getTime()) ? d : null;
}

const dateTimeFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const shortDateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const timeFmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });

/** "Wed, Dec 23, 1:30 PM UTC". Takes milliseconds, an ISO string or a Date; on-chain seconds need `* 1000`. */
export function formatDateTime(value: When): string {
  const d = toDate(value);
  return d ? `${dateTimeFmt.format(d)} UTC` : DASH;
}

/** "Dec 23, 2026". */
export function formatDate(value: When): string {
  const d = toDate(value);
  return d ? dateFmt.format(d) : DASH;
}

/** "Dec 23". */
export function formatShortDate(value: When): string {
  const d = toDate(value);
  return d ? shortDateFmt.format(d) : DASH;
}

/** "1:30 PM UTC". */
export function formatTime(value: When): string {
  const d = toDate(value);
  return d ? `${timeFmt.format(d)} UTC` : DASH;
}

/** Number grouping fixed to en-US, so 1,234,567.89 everywhere. */
export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return value.toLocaleString('en-US', options);
}
