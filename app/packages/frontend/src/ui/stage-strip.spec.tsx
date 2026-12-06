import { render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { describe, expect, it } from 'vitest';
import { StageStrip } from './stage-strip';

const stages = ['Draft', 'Active', 'Inactive', 'Blocked', 'Retired'].map((l) => ({ id: l.toLowerCase(), label: l }));

describe('StageStrip', () => {
  it('marks the current stage and names where it can move', async () => {
    const { container } = render(<StageStrip stages={stages} current="active" done={['draft']} reachable={['inactive', 'blocked', 'retired']} />);
    expect(screen.getByText('Active').closest('li')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByText('Can move to: Inactive, Blocked, Retired')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('says when no move is possible', () => {
    render(<StageStrip stages={stages} current="retired" done={['draft', 'active']} reachable={[]} />);
    expect(screen.getByText('No further moves')).toBeInTheDocument();
  });
});
