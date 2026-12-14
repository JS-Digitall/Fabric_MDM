import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime, formatDecimal } from './format';

describe('formatDecimal', () => {
  it('groups a 38-digit decimal without losing digits', () => {
    expect(formatDecimal('1234567890123456789012345678901234.5678', 'en-US')).toBe('1,234,567,890,123,456,789,012,345,678,901,234.5678');
  });
  it('keeps sign, scale and small values as given', () => {
    expect(formatDecimal('-0.50', 'en-US')).toBe('-0.50');
    expect(formatDecimal('-1234.5', 'en-US')).toBe('-1,234.5');
  });
  it('uses the locale separators', () => {
    expect(formatDecimal('1234567.25', 'de-DE')).toBe('1.234.567,25');
  });
});

describe('formatDate', () => {
  it('shows a date-only value on the same calendar day', () => {
    expect(formatDate('2020-05-17', 'en-US')).toBe('05/17/2020');
  });
  it('always writes the year in full, so master data dates are never ambiguous', () => {
    expect(formatDate('2010-01-15', 'de-DE')).toBe('15.01.2010');
    expect(formatDateTime('2010-01-15T08:30:00Z', 'de-DE')).toMatch(/^15\.01\.2010/);
  });
});
