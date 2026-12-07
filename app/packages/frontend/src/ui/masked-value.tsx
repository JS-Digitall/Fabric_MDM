/** A value the caller may not read. role="img" gives the dots one spoken name instead of six bullets. */
export function MaskedValue() {
  return <span role="img" aria-label="hidden — no access" className="tracking-[0.1em] text-muted-foreground select-none">••••••</span>;
}
