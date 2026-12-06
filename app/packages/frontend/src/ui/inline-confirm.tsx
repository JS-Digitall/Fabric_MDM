import { useEffect, useRef, useState } from 'react';
import { Button } from './button';

const TIMEOUT_MS = 10_000;

/**
 * A final action that asks in place before it runs (no dialogs yet). Focus lands on Cancel,
 * Escape cancels, and the question withdraws itself after 10 s.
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
      const t = setTimeout(() => setAsking(false), TIMEOUT_MS);
      return () => clearTimeout(t);
    }
    if (restore.current) { restore.current = false; trigger.current?.focus(); }
    return undefined;
  }, [asking]);

  const stop = () => { restore.current = true; setAsking(false); };

  if (!asking) return <Button ref={trigger} variant="danger" disabled={disabled} onClick={() => setAsking(true)}>{label}</Button>;
  return (
    <div role="group" aria-label={question} className="flex items-center gap-2" onKeyDown={(e) => { if (e.key === 'Escape') stop(); }}>
      <span className="text-130 font-semibold text-destructive">{question}</span>
      <Button variant="danger" disabled={disabled} onClick={() => { setAsking(false); onConfirm(); }}>{confirmLabel}</Button>
      <Button ref={cancel} variant="ghost" onClick={stop}>Cancel</Button>
    </div>
  );
}
