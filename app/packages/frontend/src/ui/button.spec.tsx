import { render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { describe, expect, it } from 'vitest';
import { Button } from './button';

describe('Button', () => {
  it('marks a busy button and blocks it, keeping its label', async () => {
    const { container } = render(<Button busy>Save</Button>);
    const b = screen.getByRole('button', { name: 'Save' });
    expect(b).toHaveAttribute('aria-busy', 'true');
    expect(b).toBeDisabled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('renders every variant as a plain button', async () => {
    const { container } = render(<>{(['primary', 'secondary', 'ghost', 'danger'] as const).map((v) => <Button key={v} variant={v}>{v}</Button>)}<Button size="sm">small</Button></>);
    expect(screen.getAllByRole('button')).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'danger' })).toHaveAttribute('type', 'button');
    expect(await axe(container)).toHaveNoViolations();
  });
});
