// Every control gets a real label; an error becomes the control's description with aria-invalid,
// so screen readers hear what to fix.
import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import type { ControlProps } from './control';

export function Field({ label, error, hint, required, inline, capacity, className, children }: {
  label: string; error?: string; hint?: string; required?: boolean; inline?: boolean;
  /** Characters used of a bounded text field; shown from 80 % of the limit. */
  capacity?: { used: number; max: number };
  className?: string;
  children: (p: ControlProps) => ReactNode;
}) {
  const id = useId();
  const over = !!capacity && capacity.used > capacity.max;
  const showCapacity = !!capacity && capacity.used >= 0.8 * capacity.max;
  const describedBy = [error && `${id}-err`, hint && `${id}-hint`, showCapacity && `${id}-cap`].filter(Boolean).join(' ') || undefined;
  const control = children({
    id, 'aria-describedby': describedBy,
    ...(error ? { 'aria-invalid': true as const } : {}), ...(required ? { 'aria-required': true as const } : {}),
  });
  return (
    <div className={cn('flex min-w-0 flex-col gap-1', className)}>
      {inline ? (
        <div className="flex min-h-8 items-center gap-2">{control}<label htmlFor={id} className="text-130">{label}</label></div>
      ) : (
        <>
          <div className="flex items-baseline justify-between gap-2">
            <label htmlFor={id} className="text-110 font-semibold uppercase tracking-[0.06em] text-muted-foreground">{label}</label>
            {(required || showCapacity) && (
              <span id={showCapacity ? `${id}-cap` : undefined} className={cn('tabular text-200 text-muted-foreground', over && 'text-destructive')}>
                {showCapacity ? `${capacity!.used} / ${capacity!.max}${over ? ' — too long' : ''}` : 'Required'}
              </span>
            )}
          </div>
          {control}
        </>
      )}
      {/* No role="alert": several at once talk over each other; the form announces one summary. */}
      {error && <p id={`${id}-err`} className="text-200 text-destructive">{error}</p>}
      {hint && <p id={`${id}-hint`} className="text-200 text-muted-foreground">{hint}</p>}
    </div>
  );
}
