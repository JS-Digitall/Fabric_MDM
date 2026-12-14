import { useId, useState, type ChangeEvent } from 'react';
import type { ChangeRequestAttachment, FieldError } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { Button, FormErrors } from '@/ui';
import { useAction } from '../form';
import { Age } from './RequestInbox';

const MAX = 2 * 1024 * 1024;
const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

async function base64(f: File): Promise<string> {
  const bytes = new Uint8Array(await f.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** E8: files on a change request. Anyone who sees an open request may attach; only the uploader removes. */
export function Attachments({ requestId, files, open, me, onChanged }: {
  requestId: string; files: ChangeRequestAttachment[]; open: boolean; me: string; onChanged: () => void;
}) {
  const inputId = useId();
  const act = useAction();
  const [tooBig, setTooBig] = useState<FieldError[]>([]);

  async function attach(ev: ChangeEvent<HTMLInputElement>) {
    const f = ev.target.files?.[0];
    ev.target.value = '';
    if (!f) return;
    if (f.size > MAX) { setTooBig([{ field: null, code: 'tooLong', message: 'At most 2 MB per file' }]); return; }
    setTooBig([]);
    const content = await base64(f);
    void act.run(() => mdm('addChangeRequestAttachment', { id: requestId, fileName: f.name, contentType: f.type || 'application/octet-stream', content }), onChanged);
  }

  async function download(a: ChangeRequestAttachment) {
    const f = await mdm('getChangeRequestAttachment', { id: requestId, attachmentId: a.id });
    if (!f) return;
    const bin = atob(f.content);
    const url = URL.createObjectURL(new Blob([Uint8Array.from(bin, (c) => c.charCodeAt(0))], { type: f.contentType }));
    const link = document.createElement('a');
    link.href = url;
    link.download = f.fileName; // always a download, never shown inline: the type comes from the uploader
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-110 font-semibold uppercase tracking-[0.06em] text-muted-foreground">Attachments</h3>
      {files.length === 0 && <p className="text-130 text-muted-foreground">No files</p>}
      {files.length > 0 && (
        <ul className="flex flex-col divide-y divide-border/70 border-y border-border">
          {files.map((a) => (
            <li key={a.id} className="flex items-center gap-2 px-3 py-1.5 text-130">
              <button type="button" className="underline underline-offset-2" onClick={() => void download(a)}>{a.fileName}</button>
              <span className="text-200 text-muted-foreground">{kb(a.size)} · {a.uploadedBy} · <Age iso={a.uploadedAt} /></span>
              {open && a.uploadedBy.toLowerCase() === me.toLowerCase() && (
                <Button variant="secondary" size="sm" className="ml-auto" aria-label={`Remove ${a.fileName}`} busy={act.busy}
                  onClick={() => void act.run(() => mdm('deleteChangeRequestAttachment', { id: requestId, attachmentId: a.id }), onChanged)}>Remove</Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {open && (
        <div className="flex items-center gap-2 text-130">
          <label htmlFor={inputId}>Attach a file</label>
          <input id={inputId} type="file" disabled={act.busy} onChange={(e) => void attach(e)} />
          <span className="text-200 text-muted-foreground">Up to 2 MB, 5 files</span>
        </div>
      )}
      <FormErrors errors={[...tooBig, ...act.errors]} />
    </section>
  );
}
