import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime, formatNumber, formatTime } from '@/lib/format-time';

// 2026-12-23T13:30:00Z
const T = Date.UTC(2026, 11, 23, 13, 30);

describe('format-time', () => {
  it('formats in UTC with a label, whatever the machine time zone or locale', () => {
    expect(formatDateTime(T)).toBe('Wed, Dec 23, 1:30 PM UTC');
    expect(formatDate(T)).toBe('Dec 23, 2026');
    expect(formatTime(T)).toBe('1:30 PM UTC');
  });

  it('accepts seconds, ISO strings and Date objects the same way', () => {
    expect(formatDateTime(new Date(T))).toBe(formatDateTime(T));
    expect(formatDateTime('2026-12-23T13:30:00.000Z')).toBe(formatDateTime(T));
  });

  it('returns a dash for missing or invalid input', () => {
    expect(formatDateTime(null)).toBe('—');
    expect(formatDate('not a date')).toBe('—');
  });

  it('groups numbers the same way on every machine', () => {
    expect(formatNumber(1234567.891, { maximumFractionDigits: 2 })).toBe('1,234,567.89');
  });
});
