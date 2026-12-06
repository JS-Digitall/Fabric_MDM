import { Fragment, type ReactNode } from 'react';
import { MaskedValue } from './masked-value';

export interface RevisionRow {
  version: number; status: ReactNode; changedAt: string; changedBy: string; channel: string; fields: string[];
  /** Fields the caller may not read in this version: listed as hidden, never as changed. */
  masked?: string[];
}

const th = 'px-2 py-1.5 text-left text-110 font-semibold uppercase tracking-[0.06em] text-muted-foreground';

/** Versions of a member, newest first as given: who changed what, when, through which channel. */
export function RevisionTable({ rows, caption }: { rows: RevisionRow[]; caption?: string }) {
  return (
    <table className="tabular w-full border-collapse text-200">
      {caption && <caption className="sr-only">{caption}</caption>}
      <thead className="border-b border-border">
        <tr><th scope="col" className={`${th} text-right`}>Ver.</th><th scope="col" className={th}>Status</th><th scope="col" className={th}>Changed</th>
          <th scope="col" className={th}>By</th><th scope="col" className={th}>Channel</th><th scope="col" className={th}>Fields</th></tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.version} className="border-b border-border/70 last:border-0">
            <td className="px-2 py-1.5 text-right">{r.version}</td>
            <td className="px-2 py-1.5">{r.status}</td>
            <td className="whitespace-nowrap px-2 py-1.5">{r.changedAt}</td>
            <td className="max-w-40 truncate px-2 py-1.5" title={r.changedBy}>{r.changedBy}</td>
            <td className="px-2 py-1.5 text-muted-foreground">{r.channel}</td>
            <td className="px-2 py-1.5">{[...r.fields, ...(r.masked ?? []).map((m) => <span key={m}>{m} <MaskedValue /></span>)].map((f, i) => <Fragment key={i}>{i > 0 && ', '}{f}</Fragment>)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
