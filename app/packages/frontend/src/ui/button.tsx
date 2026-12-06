import type { ComponentProps } from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({ variant = 'primary', size = 'md', busy, disabled, className, children, onClick, ...rest }:
  ComponentProps<'button'> & { variant?: ButtonVariant; size?: 'md' | 'sm'; busy?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      // Busy stays focusable (aria-disabled, clicks ignored) so keyboard focus is not dropped to <body>.
      disabled={disabled}
      aria-busy={busy || undefined}
      aria-disabled={busy || undefined}
      onClick={busy ? undefined : onClick}
      className={cn(
        'inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--radius)] font-semibold',
        'transition-[color,background-color,border-color,transform] duration-[120ms] ease-out',
        'enabled:not-aria-busy:active:scale-[0.98] enabled:active:duration-100 aria-busy:cursor-wait disabled:cursor-not-allowed disabled:opacity-50',
        size === 'md' ? 'h-8 px-3 text-130' : 'h-7 px-2.5 text-200',
        variant === 'primary' && 'bg-primary text-primary-foreground enabled:hover:bg-primary/90',
        variant === 'secondary' && 'border border-input bg-card text-foreground enabled:hover:bg-hover',
        variant === 'ghost' && 'text-foreground enabled:hover:bg-hover',
        variant === 'danger' && 'border border-destructive/70 bg-card text-destructive enabled:hover:bg-destructive/5',
        className,
      )}
    >
      {busy && <Loader2 aria-hidden className="size-3.5 animate-spin" />}
      {children}
    </button>
  );
}
