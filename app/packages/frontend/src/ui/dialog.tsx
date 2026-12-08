import { useEffect, useId, useRef, type ReactNode } from 'react';

/**
 * A modal on the native <dialog>: the browser traps focus, inerts the page and draws the backdrop.
 * The owner controls `open`; Escape and a backdrop click only ask to close (`onClose`).
 */
export function Dialog({ open, onClose, title, children, footer, wide }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; footer: ReactNode;
  /** For dialogs that hold a table (import wizard). */
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const el = ref.current;
    if (!el || !open) return undefined;
    const opener = document.activeElement as HTMLElement | null;
    el.showModal();
    // A detached opener leaves focus on <body>; callers that remove the opener should refocus themselves.
    return () => { el.close(); opener?.focus(); };
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      // Native close without React (Chrome allows preventing `cancel` once per user activation): sync state.
      onClose={() => { if (open) onClose(); }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      className={`m-auto ${wide ? 'w-[min(64rem,calc(100vw-2rem))]' : 'w-[min(32rem,calc(100vw-2rem))]'} rounded-[var(--radius)] border border-border bg-popover p-0 text-popover-foreground shadow-float backdrop:bg-foreground/40`}
    >
      <h2 id={titleId} className="border-b border-border px-4 py-3 text-130 font-semibold">{title}</h2>
      <div className="px-4 py-3 text-130">{children}</div>
      <div className="flex justify-end gap-2 border-t border-border px-4 py-3">{footer}</div>
    </dialog>
  );
}
