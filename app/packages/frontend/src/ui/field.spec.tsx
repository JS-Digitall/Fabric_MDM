import { render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { describe, expect, it } from 'vitest';
import { controlClass } from './control';
import { Field } from './field';

const text = (props: Partial<Parameters<typeof Field>[0]> = {}) => render(
  <Field label="Segment" {...props}>{(p) => <input {...p} className={controlClass} />}</Field>,
);

describe('Field', () => {
  it('turns an error into the control description', async () => {
    const { container } = text({ error: 'Too long' });
    const input = screen.getByLabelText('Segment');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Too long');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows the capacity only near or over the limit', () => {
    const { rerender } = text({ capacity: { used: 12, max: 20 } });
    expect(screen.queryByText('12 / 20')).toBeNull();
    rerender(<Field label="Segment" capacity={{ used: 16, max: 20 }}>{(p) => <input {...p} />}</Field>);
    expect(screen.getByText('16 / 20')).toBeVisible();
    rerender(<Field label="Segment" capacity={{ used: 21, max: 20 }}>{(p) => <input {...p} />}</Field>);
    expect(screen.getByText('21 / 20 — too long')).toBeVisible();
  });

  it('says when a field is required, to screen readers too', async () => {
    const { container } = text({ required: true });
    expect(screen.getByText('Required')).toBeVisible();
    expect(screen.getByLabelText('Segment')).toHaveAttribute('aria-required', 'true');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('does not announce each field error on its own, and keeps the hint and capacity described', () => {
    text({ error: 'Too long', hint: 'Short code', capacity: { used: 21, max: 20 } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('Segment')).toHaveAccessibleDescription('Too long Short code 21 / 20 — too long');
  });
});
