import { useEffect, useRef, useState } from 'react';
import { Button } from './button';

/**
 * A final action that asks in place before it runs (no dialogs yet). Focus lands on Cancel,
 * Escape cancels, and the question withdraws when focus leaves it. No timer (WCAG 2.2.1).
 */
export function InlineConfirm({ label, question, confirmLabel, onConfirm, disabled }: {
  label: string; question: string; confirmLabel: string; onConfirm: () => void; disabled?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);

  useEffect(() => {
    if (asking) {
      cancel.current?.focus();
      return undefined;
    }
    if (restore.current) { restore.current = false; trigger.current?.focus(); }
    return undefined;
  }, [asking]);

  const stop = () => { restore.current = true; setAsking(false); };

  if (!asking) return <Button ref={trigger} variant="danger" disabled={disabled} onClick={() => setAsking(true)}>{label}</Button>;
  return (
    <div role="group" aria-label={question} className="flex items-center gap-2" onKeyDown={(e) => { if (e.key === 'Escape') stop(); }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setAsking(false); }}>
      <span className="text-130 font-semibold text-destructive">{question}</span>
      <Button variant="danger" disabled={disabled} onClick={() => { stop(); onConfirm(); }}>{confirmLabel}</Button>
      <Button ref={cancel} variant="ghost" onClick={stop}>Cancel</Button>
    </div>
  );
}
