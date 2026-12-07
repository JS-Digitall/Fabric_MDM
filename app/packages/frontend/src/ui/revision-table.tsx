import { Fragment, type ReactNode } from 'react';
import { MaskedValue } from './masked-value';

export interface RevisionRow {
  version: number; status: ReactNode; changedAt: string; changedBy: string; channel: string; fields: string[];
  /** Fields the caller may not read in this version: listed as hidden, never as changed. */
  masked?: string[];
  /** Shown under the fields, e.g. which version a rollback restored. */
  note?: string;
  /** An action on this version, shown under who changed it and when. */
  action?: ReactNode;
  /** Shown in place under the row, across the table (e.g. a confirmation). */
  detail?: ReactNode;
}

const th = 'px-2 py-1.5 text-left text-110 font-semibold uppercase tracking-[0.06em] text-muted-foreground';

/**
 * Versions of a member, newest first as given: who changed what, when, through which channel.
 * Fixed layout so it fits the 560px detail pane: who sits under when (the date never wraps, long emails
 * truncate with the full text in the title), the row's action sits under them, and its note under the fields.
 */
export function RevisionTable({ rows, caption }: { rows: RevisionRow[]; caption?: string }) {
  return (
    <table className="tabular w-full table-fixed border-collapse text-200">
      {caption && <caption className="sr-only">{caption}</caption>}
      <colgroup>
        <col className="w-9" /><col className="w-20" /><col className="w-[9rem]" /><col className="w-16" /><col />
      </colgroup>
      <thead className="border-b border-border">
        <tr><th scope="col" className={`${th} text-right`}>Ver.</th><th scope="col" className={th}>Status</th><th scope="col" className={th}>Changed</th>
          <th scope="col" className={th}>Channel</th><th scope="col" className={th}>Fields</th></tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <Fragment key={r.version}><tr className="border-b border-border/70 align-top last:border-0">
            <td className="px-2 py-1.5 text-right">{r.version}</td>
            <td className="px-2 py-1.5">{r.status}</td>
            <td className="px-2 py-1.5">
              <span className="block whitespace-nowrap">{r.changedAt}</span>
              <span className="block truncate text-muted-foreground" title={r.changedBy}>{r.changedBy}</span>
              {r.action && <div className="-ml-2 mt-0.5">{r.action}</div>}
            </td>
            <td className="truncate px-2 py-1.5 text-muted-foreground" title={r.channel}>{r.channel}</td>
            <td className="px-2 py-1.5">
              {[...r.fields, ...(r.masked ?? []).map((m) => <span key={m}>{m} <MaskedValue /></span>)].map((f, i) => <Fragment key={i}>{i > 0 && ', '}{f}</Fragment>)}
              {r.note && <span className="block text-muted-foreground">{r.note}</span>}
            </td>
          </tr>
          {r.detail && <tr className="border-b border-border/70 last:border-0"><td colSpan={5} className="px-2 py-2">{r.detail}</td></tr>}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}
