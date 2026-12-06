import { useId, useState, type ReactNode } from 'react';

/** A light-dismiss panel on the native Popover API, anchored below its trigger. */
export function Popover({ trigger, label, children }: {
  trigger: (p: { popoverTarget: string; 'aria-expanded': boolean }) => ReactNode; label: string; children: ReactNode;
}) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  return (
    <span className="inline-block">
      {trigger({ popoverTarget: id, 'aria-expanded': expanded })}
      <div
        id={id}
        popover="auto"
        role="dialog"
        aria-label={label}
        onBeforeToggle={(e) => {
          const open = (e as unknown as ToggleEvent).newState === 'open';
          setExpanded(open);
          // shortcut: the panel does not follow scroll or resize while open; light-dismiss makes that rare.
          // The top layer ignores the wrapper's position, so place the panel below the trigger by hand.
          const t = open && document.querySelector(`[popovertarget="${id}"]`);
          if (t) { const r = t.getBoundingClientRect(); e.currentTarget.style.inset = `${r.bottom + 4}px auto auto ${r.left}px`; }
        }}
        className="fixed m-0 min-w-48 rounded-[var(--radius)] border border-border bg-popover p-3 text-130 text-popover-foreground shadow-float"
      >
        {children}
      </div>
    </span>
  );
}
