/** Shared look of text inputs, selects and textareas: 32 px, ruled border, accent focus. */
export const controlClass =
  'h-8 w-full rounded-[var(--radius)] border border-input bg-card px-2.5 text-130 text-foreground ' +
  'transition-colors duration-[120ms] ease-out hover:border-foreground/60 ' +
  'aria-[invalid=true]:border-destructive placeholder:text-muted-foreground ' +
  'disabled:cursor-not-allowed disabled:border-border disabled:bg-muted disabled:text-muted-foreground ' +
  '[&[readonly]]:bg-muted'; // attribute, not :read-only, which also matches every select

/** Props a Field hands its control: the label target, the description and the invalid flag. */
export interface ControlProps {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
  'aria-required'?: true;
}
