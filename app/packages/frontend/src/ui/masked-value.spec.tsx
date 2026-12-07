import { render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { describe, expect, it } from 'vitest';
import { MaskedValue } from './masked-value';

describe('MaskedValue', () => {
  it('shows dots named for screen readers', async () => {
    const { container } = render(<MaskedValue />);
    expect(screen.getByLabelText('hidden — no access')).toHaveTextContent('••••••');
    expect(await axe(container)).toHaveNoViolations();
  });
});
