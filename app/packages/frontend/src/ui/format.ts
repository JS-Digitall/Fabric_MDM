// Dates and numbers follow the browser locale. Decimals arrive as exact strings and are only
// regrouped as text, never through Number, so no digit is lost or rounded.

/** The locale's group and decimal separators, as Intl.NumberFormat writes them. */
export const parts = (locale?: string) => {
  const p = new Intl.NumberFormat(locale).formatToParts(1234567.5);
  return { group: p.find((x) => x.type === 'group')?.value ?? ',', decimal: p.find((x) => x.type === 'decimal')?.value ?? '.' };
};

export function formatDecimal(s: string, locale?: string): string {
  const m = /^(-?)(\d*)(?:\.(\d+))?$/.exec(s.trim());
  if (!m) return s;
  const { group, decimal } = parts(locale);
  const int = (m[2] || '0').replace(/\B(?=(\d{3})+(?!\d))/g, group);
  return `${m[1]}${int}${m[3] !== undefined ? decimal + m[3] : ''}`;
}

export const formatInt = (n: number, locale?: string) => new Intl.NumberFormat(locale).format(n);

// Numeric dates with the year in full: a two-digit year is ambiguous in master data.
const DAY: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit' };

export const formatDateTime = (iso: string, locale?: string) =>
  new Intl.DateTimeFormat(locale, { ...DAY, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

/** A date-only value (YYYY-MM-DD...) shown on its own calendar day, whatever the time zone. */
export function formatDate(isoDate: string, locale?: string): string {
  const [y, mo, d] = isoDate.slice(0, 10).split('-').map(Number);
  if (!y || !mo || !d) return isoDate;
  return new Intl.DateTimeFormat(locale, DAY).format(new Date(y, mo - 1, d));
}
