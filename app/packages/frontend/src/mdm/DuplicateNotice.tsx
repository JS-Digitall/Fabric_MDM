import { useEffect, useState } from 'react';
import type { DuplicateResult, DuplicateRuleDto, MemberValue } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { Notice } from '@/ui';
import { formatRoute } from './route';

const SHOWN = 5;
const blank = (v: MemberValue | undefined) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

/**
 * Members that may duplicate this one, by the entity's duplicate rules. Checks 500 ms after the last change to a rule field.
 * A hint, not a gate: a failed check shows nothing.
 */
export function DuplicateNotice({ modelCode, entityCode, code, name, values, rules }: {
  modelCode: string; entityCode: string; code?: string; name: string; values: Record<string, MemberValue>; rules: DuplicateRuleDto[];
}) {
  const fields = [...new Set(rules.flatMap((r) => r.fields.map((f) => f.field)))];
  const watched = fields.map((f) => (f === 'name' ? name : values[f]));
  const key = JSON.stringify(watched);
  const empty = watched.every(blank);
  const [found, setFound] = useState<DuplicateResult | null>(null);

  useEffect(() => {
    if (empty) return undefined;
    let live = true;
    const timer = setTimeout(() => {
      mdm('findDuplicates', { modelCode, entityCode, ...(code === undefined ? {} : { code }), name, values }).then(
        (r) => { if (live) setFound(r ?? null); },
        () => { if (live) setFound(null); },
      );
    }, 500);
    return () => { live = false; clearTimeout(timer); };
    // Only a change to a rule field (captured by key) starts a new check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelCode, entityCode, code, key]);

  if (empty || !found?.matches?.length) return null;
  const more = found.matches.length - SHOWN;
  return (
    <Notice tone="warning">
      <p className="font-semibold">Possible duplicates</p>
      <ul className="flex flex-col gap-0.5">
        {found.matches.slice(0, SHOWN).map((m) => (
          <li key={m.code}>
            <a href={formatRoute({ view: 'member', model: modelCode, entity: entityCode, code: m.code })}
              className="font-semibold text-brand-foreground underline-offset-2 hover:underline">
              {`${m.code} · ${m.name ?? '—'} · ${Math.round(m.score * 100)}%`}
            </a>
          </li>
        ))}
      </ul>
      {more > 0 && <p>{`and ${more} more`}</p>}
      {found.truncated && <p className="text-muted-foreground">Only the first 50,000 members were checked.</p>}
    </Notice>
  );
}
