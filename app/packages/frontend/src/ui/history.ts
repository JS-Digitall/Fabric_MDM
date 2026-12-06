import type { HistoryEntry } from '@rayfin-app/shared';

/** What each version changed: 'created' for v1, else changed attribute codes, plus name and status. Masked fields are unknown, never "changed". */
export function changedFields(history: HistoryEntry[]): Map<number, string[]> {
  const byVersion = [...history].sort((a, b) => a.version - b.version);
  const out = new Map<number, string[]>();
  byVersion.forEach((h, i) => {
    const prev = byVersion[i - 1];
    if (!prev) { out.set(h.version, ['created']); return; }
    const keys = [...new Set([...Object.keys(prev.values), ...Object.keys(h.values)])]
      .filter((k) => !prev.masked.includes(k) && !h.masked.includes(k))
      .filter((k) => JSON.stringify(prev.values[k] ?? null) !== JSON.stringify(h.values[k] ?? null));
    if (prev.name !== h.name) keys.unshift('name');
    if (prev.status !== h.status) keys.push('status');
    out.set(h.version, keys);
  });
  return out;
}
