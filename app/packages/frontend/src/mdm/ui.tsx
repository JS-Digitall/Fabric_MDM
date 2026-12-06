// Small form primitives: every control gets a real label, and a field error becomes the
// control's accessible description with aria-invalid, so screen readers hear what to fix.
import { useId, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { FieldError } from '@rayfin-app/shared';
import { cn } from '@/lib/utils';

export interface ControlProps {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
}

export function Field({ label, error, hint, inline, className, children }: {
  label: string; error?: string; hint?: string; inline?: boolean; className?: string;
  children: (p: ControlProps) => ReactNode;
}) {
  const id = useId();
  const describedBy = error ? `${id}-err` : hint ? `${id}-hint` : undefined;
  const control = children({ id, 'aria-describedby': describedBy, ...(error ? { 'aria-invalid': true as const } : {}) });
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      {inline ? (
        <div className="flex items-center gap-2">{control}<label htmlFor={id} className="text-sm">{label}</label></div>
      ) : (
        <><label htmlFor={id} className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</label>{control}</>
      )}
      {error ? <p id={`${id}-err`} role="alert" className="text-xs text-destructive">{error}</p>
        : hint ? <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function Button({ variant = 'primary', className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' }) {
  return (
    <button
      type="button"
      {...rest}
      className={cn(
        'inline-flex h-9 items-center justify-center gap-1.5 rounded-[var(--radius)] px-3 text-sm font-medium transition-colors',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:opacity-50',
        variant === 'primary' && 'bg-primary text-primary-foreground hover:bg-primary/90',
        variant === 'secondary' && 'border border-input bg-card hover:bg-hover',
        variant === 'ghost' && 'hover:bg-hover',
        className,
      )}
    />
  );
}

/** Messages that no field on the form owns (or thrown errors), shown once at the form's foot. */
export function FormErrors({ errors }: { errors: FieldError[] }) {
  if (!errors.length) return null;
  return (
    <div role="alert" className="rounded-[var(--radius)] border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
      {errors.map((e, i) => <p key={i}>{e.message}</p>)}
    </div>
  );
}
