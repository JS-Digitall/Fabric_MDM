import { describe, expect, it } from 'vitest';
import { formatDate, formatDecimal } from './format';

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
    expect(formatDate('2020-05-17', 'en-US')).toBe('5/17/20');
  });
});
