// Duplicate matching (phase 4b, B-11): keys values per rule field and compares a candidate with a pool of members.
// Pure: findDuplicates and the import preview feed it rows they are allowed to read.
import type { AttributeDto, DataType, DuplicateMatch, DuplicateRuleDto, FieldError, MatchMethod, MemberStatus, MemberValue } from '@rayfin-app/shared';

export interface PoolRow { code: string; name: string | null; status: MemberStatus; values: Record<string, MemberValue> }
export interface Candidate { code?: string; name: string | null; values: Record<string, MemberValue> }

export const MAX_RULES = 10;
export const MAX_FIELDS = 5;
export const DEFAULT_THRESHOLD = 0.85;
const METHODS = new Set<MatchMethod>(['exact', 'normalized', 'fuzzy']);
// Edit distance is quadratic; longer texts compare normalized.
const MAX_FUZZY_LENGTH = 200;

/** Lower-case, accents removed, every run of non-letters/digits one space, trimmed. */
export function normalize(s: string): string {
  return s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// Reused rows of the distance table (the matcher is synchronous).
let rowA = new Int32Array(64);
let rowB = new Int32Array(64);

/** Edit distance, or `max + 1` as soon as it must exceed `max` (only cells within `max` of the diagonal are computed). */
function levenshtein(a: string, b: string, max = Infinity): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  if (!Number.isFinite(max)) max = Math.max(a.length, b.length);
  const big = max + 1;
  if (rowA.length <= b.length) { rowA = new Int32Array(b.length + 1); rowB = new Int32Array(b.length + 1); }
  let prev = rowA;
  let cur = rowB;
  for (let j = 0; j <= b.length; j++) prev[j] = j <= max ? j : big;
  for (let i = 1; i <= a.length; i++) {
    const lo = Math.max(1, i - max);
    const hi = Math.min(b.length, i + max);
    if (lo > 1) cur[lo - 1] = big;
    if (hi < b.length) cur[hi + 1] = big;
    cur[0] = i <= max ? i : big;
    let best = cur[0];
    for (let j = lo; j <= hi; j++) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1));
      cur[j] = v > big ? big : v;
      if (v < best) best = v;
    }
    if (best > max) return big;
    [prev, cur] = [cur, prev];
  }
  return Math.min(prev[b.length], big);
}

/** 1 − edit distance / longer length. */
export function similarity(a: string, b: string): number {
  const n = Math.max(a.length, b.length);
  return n === 0 ? 1 : 1 - levenshtein(a, b) / n;
}

/** Decimal text without sign of zero, leading or trailing zeros: '12.50' and '12.5' compare equal. */
export function decimalKey(s: string): string {
  const [int, frac = ''] = s.replace(/^-/, '').split('.');
  const mag = (int.replace(/^0+/, '') || '0') + (frac.replace(/0+$/, '') ? `.${frac.replace(/0+$/, '')}` : '');
  return s.startsWith('-') && mag !== '0' ? `-${mag}` : mag;
}

/** The comparable form of a value for one method, or null when blank (blank never matches). */
export function valueKey(type: DataType, method: MatchMethod, v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  if (type === 'text' && method !== 'exact') return normalize(s) || null;
  switch (type) {
    case 'decimal': return decimalKey(s);
    case 'date': {
      const t = Date.parse(s);
      const iso = Number.isNaN(t) ? s : new Date(t).toISOString();
      return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso;
    }
    default: return s.toLowerCase(); // the DB collation ignores case, so "exact" does too
  }
}

const fieldValue = (c: { name: string | null; values: Record<string, MemberValue> }, field: string) => (field === 'name' ? c.name : c.values[field]);

/** Field score 0..1 when the field matches, else null. */
function fieldScore(f: DuplicateRuleDto['fields'][number], a: string, b: string): number | null {
  if (f.method !== 'fuzzy') return a === b ? 1 : null;
  if (a === b) return 1;
  if (a.length > MAX_FUZZY_LENGTH || b.length > MAX_FUZZY_LENGTH) return null;
  const threshold = f.threshold ?? DEFAULT_THRESHOLD;
  const n = Math.max(a.length, b.length);
  // The most edits that can still reach the threshold; the small epsilon keeps 0.85 × 20 from rounding down.
  const max = Math.floor((1 - threshold) * n + 1e-9);
  const d = levenshtein(a, b, max);
  if (d > max) return null;
  const s = 1 - d / n;
  return s >= threshold ? s : null;
}

// Pool rows are keyed once per field and method, however many candidates the import preview matches against them.
const poolKeys = new WeakMap<PoolRow, Map<string, string | null>>();
function poolKey(row: PoolRow, type: DataType, f: DuplicateRuleDto['fields'][number]): string | null {
  let keys = poolKeys.get(row);
  if (!keys) poolKeys.set(row, (keys = new Map()));
  const id = `${f.field}\u0000${f.method}`;
  if (!keys.has(id)) keys.set(id, valueKey(type, f.method, fieldValue(row, f.field)));
  return keys.get(id)!;
}

/**
 * Members of `pool` matching `candidate` by any rule (all fields of a rule must match), best score first, then code.
 * `types` gives each rule field's data type (`name` is text). Retired members and the candidate's own code never match.
 */
export function matchDuplicates(rules: DuplicateRuleDto[], types: Record<string, DataType>, candidate: Candidate, pool: PoolRow[]): DuplicateMatch[] {
  const keyed = rules.map((r) => ({ r, keys: r.fields.map((f) => valueKey(types[f.field] ?? 'text', f.method, fieldValue(candidate, f.field))) }))
    .filter((k) => k.keys.every((x) => x !== null));
  if (!keyed.length) return [];
  const own = candidate.code?.toLowerCase();
  const out: DuplicateMatch[] = [];
  for (const row of pool) {
    if (row.status === 'retired' || row.code.toLowerCase() === own) continue;
    let score = 0;
    const names: string[] = [];
    for (const { r, keys } of keyed) {
      let ruleScore = 1;
      for (let i = 0; i < r.fields.length && ruleScore > 0; i++) {
        const f = r.fields[i];
        const k = poolKey(row, types[f.field] ?? 'text', f);
        const s = k === null ? null : fieldScore(f, keys[i]!, k);
        ruleScore = s === null ? 0 : Math.min(ruleScore, s);
      }
      if (ruleScore > 0) { names.push(r.name); score = Math.max(score, ruleScore); }
    }
    if (names.length) out.push({ code: row.code, name: row.name, status: row.status, score, rules: names });
  }
  return out.sort((a, b) => b.score - a.score || a.code.localeCompare(b.code));
}

/** The distinct fields used by `rules`. */
export const ruleFields = (rules: DuplicateRuleDto[]): string[] => [...new Set(rules.flatMap((r) => r.fields.map((f) => f.field)))];

const fe = (field: string | null, code: FieldError['code'], message: string): FieldError => ({ field, code, message });

/** Validation of a rule against the entity's attributes and its other rules (the per-entity cap is the caller's). */
export function ruleErrors(attrs: AttributeDto[], others: DuplicateRuleDto[], input: { name: unknown; fields: unknown }): FieldError[] {
  const errors: FieldError[] = [];
  const { name, fields } = input;
  if (typeof name !== 'string' || !name.trim() || name.length > 200) errors.push(fe('name', 'required', 'Name is required (max 200 characters)'));
  else if (others.some((r) => r.name.toLowerCase() === name.trim().toLowerCase())) errors.push(fe('name', 'duplicate', 'A rule with this name already exists'));
  if (!Array.isArray(fields) || fields.length < 1 || fields.length > MAX_FIELDS) return [...errors, fe('fields', 'invalid', 'Use 1 to 5 fields')];
  const types = new Map<string, DataType>([['name', 'text'], ...attrs.map((a) => [a.code.toLowerCase(), a.dataType] as [string, DataType])]);
  const seen = new Set<string>();
  fields.forEach((f: unknown, i) => {
    const at = `fields.${i}`;
    const { field, method, threshold } = (f ?? {}) as Record<string, unknown>;
    const type = typeof field === 'string' ? types.get(field.toLowerCase()) : undefined;
    if (!type) { errors.push(fe(at, 'invalid', `Unknown field ${String(field)}`)); return; }
    const key = (field as string).toLowerCase();
    if (seen.has(key)) { errors.push(fe(at, 'invalid', `${String(field)} is used twice`)); return; }
    seen.add(key);
    if (!METHODS.has(method as MatchMethod)) errors.push(fe(at, 'invalid', 'Unknown method'));
    else if (method === 'fuzzy' && type !== 'text') errors.push(fe(at, 'invalid', 'Similar matching only works on text'));
    else if (threshold !== undefined && (method !== 'fuzzy' || typeof threshold !== 'number' || !(threshold >= 0.5 && threshold <= 1))) {
      errors.push(fe(at, 'invalid', 'Similarity must be between 50% and 100%'));
    }
  });
  return errors;
}
