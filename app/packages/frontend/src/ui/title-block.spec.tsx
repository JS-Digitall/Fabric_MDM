import { render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { describe, expect, it } from 'vitest';
import { TitleBlock } from './title-block';

describe('TitleBlock', () => {
  it('renders label and value pairs', async () => {
    const { container } = render(<TitleBlock label="Member" cells={[{ label: 'Name', value: 'Acme', span: 2 }, { label: 'Version', value: 3 }]} />);
    const terms = [...container.querySelectorAll('dt')].map((d) => d.textContent);
    expect(terms).toEqual(['Name', 'Version']);
    expect(screen.getByText('Acme').tagName).toBe('DD');
    expect(screen.getByText('Acme')).not.toHaveClass('truncate'); // long values wrap, never cut off
    expect(await axe(container)).toHaveNoViolations();
  });
});
