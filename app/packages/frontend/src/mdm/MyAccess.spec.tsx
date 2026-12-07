import { render, screen, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { describe, expect, it } from 'vitest';
import { catalogFixture } from './fixtures';
import { MyAccess } from './MyAccess';

describe('MyAccess', () => {
  it('lists role, where and scope of each assignment', async () => {
    const { container } = render(<MyAccess assignments={catalogFixture().caller.assignments} />);
    expect(screen.getByRole('button', { name: 'My access' })).toBeVisible();
    const items = within(container.querySelector<HTMLElement>('[popover][aria-label="My access"]')!).getAllByRole('listitem', { hidden: true });
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Steward');
    expect(items[0]).toHaveTextContent('crm.Customer');
    expect(items[0]).toHaveTextContent('EMEA, Retail');
    expect(items[1]).toHaveTextContent('Read-only');
    expect(items[1]).toHaveTextContent('All models');
    expect(items[1]).toHaveTextContent('all rows');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('says so when there are no assignments', () => {
    render(<MyAccess assignments={[]} />);
    expect(screen.getByText('No access assigned yet.')).toBeInTheDocument();
  });
});
