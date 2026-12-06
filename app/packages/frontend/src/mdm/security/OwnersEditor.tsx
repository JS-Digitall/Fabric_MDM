import { useState, type FormEvent } from 'react';
import { mdm } from '@/lib/mdm';
import { Button, controlClass, Field, FormErrors } from '@/ui';
import { useAction } from '../form';

/** Who answers for a model or entity: emails separated by commas or new lines. */
export function OwnersEditor({ modelCode, entityCode, owners, onSaved }: {
  modelCode: string; entityCode: string | null; owners: string[]; onSaved: () => void;
}) {
  const [text, setText] = useState(owners.join('\n'));
  const { busy, run, fieldError, otherErrors } = useAction();
  const list = text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  const changed = list.join('\n') !== owners.join('\n');
  function submit(ev: FormEvent) {
    ev.preventDefault();
    void run(() => mdm('setOwners', { modelCode, entityCode, owners: list }), onSaved);
  }
  return (
    <form onSubmit={submit} noValidate className="flex max-w-xl flex-col gap-2">
      <Field label="Owners" error={fieldError('owners')} hint="Emails, separated by commas or new lines.">
        {(p) => <textarea {...p} rows={2} className={`${controlClass} h-auto py-1.5`} value={text} onChange={(e) => setText(e.target.value)} />}
      </Field>
      <FormErrors errors={otherErrors(['owners'])} />
      <div><Button type="submit" variant="secondary" size="sm" busy={busy} disabled={!changed}>Save owners</Button></div>
    </form>
  );
}
