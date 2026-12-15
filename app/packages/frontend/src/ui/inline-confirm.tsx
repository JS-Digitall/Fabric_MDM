import { useEffect, useRef, useState } from 'react';
import { Button } from './button';

/**
 * A final action that asks in place before it runs. Focus lands on Cancel,
 * Escape cancels, and the question withdraws when focus leaves it. No timer (WCAG 2.2.1).
 */
export function InlineConfirm({ label, question, confirmLabel, onConfirm, disabled, busy }: {
  label: string; question: string; confirmLabel: string; onConfirm: () => void; disabled?: boolean;
  /** The action is running: the trigger stays focusable (focus comes back to it) but ignores clicks. */
  busy?: boolean;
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

  if (!asking) return <Button ref={trigger} variant="danger" disabled={disabled} busy={busy} onClick={() => setAsking(true)}>{label}</Button>;
  return (
    <div role="group" aria-label={question} className="flex items-center gap-2" onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); stop(); } }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setAsking(false); }}
      // Safari and macOS Firefox do not focus a clicked button; keep focus put so the press does not blur the question away.
      onMouseDown={(e) => e.preventDefault()}>
      <span className="text-130 font-semibold text-destructive">{question}</span>
      <Button variant="danger" disabled={disabled} onClick={() => { stop(); onConfirm(); }}>{confirmLabel}</Button>
      <Button ref={cancel} variant="ghost" onClick={stop}>Cancel</Button>
    </div>
  );
}
