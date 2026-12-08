import { cn } from '@/lib/utils';

/**
 * Lifecycle stages in their fixed order. The lifecycle is not a line, so the strip shows what is
 * possible: done, current, reachable next, or out of reach. It is read-only; moves stay buttons.
 */
export function StageStrip({ stages, current, done, reachable, className, label = 'Lifecycle' }: {
  stages: { id: string; label: string }[]; current: string; done: string[]; reachable: string[]; className?: string;
  /** Names the list; steps of a wizard use the same strip. */
  label?: string;
}) {
  const names = stages.filter((s) => reachable.includes(s.id)).map((s) => s.label);
  return (
    <div className={className}>
      <ol aria-label={label} className="flex gap-1">
        {stages.map((s) => {
          const state = s.id === current ? 'current' : reachable.includes(s.id) ? 'reachable' : done.includes(s.id) ? 'done' : 'out';
          return (
            <li key={s.id} aria-current={state === 'current' ? 'step' : undefined}
              className={cn('flex-1 border-t-[3px] pt-1 text-center text-200',
                state === 'current' && 'border-primary font-semibold text-foreground',
                state === 'done' && 'border-input text-foreground',
                state === 'reachable' && 'border-dashed border-input text-foreground',
                state === 'out' && 'border-border text-muted-foreground')}>
              {s.label}
            </li>
          );
        })}
      </ol>
      <p className="sr-only">{names.length ? `Can move to: ${names.join(', ')}` : 'No further moves'}</p>
    </div>
  );
}
