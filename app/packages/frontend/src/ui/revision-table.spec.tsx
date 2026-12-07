import { render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { describe, expect, it } from 'vitest';
import type { HistoryEntry } from '@rayfin-app/shared';
import { changedFields } from './history';
import { RevisionTable } from './revision-table';

const h = (version: number, status: HistoryEntry['status'], values: HistoryEntry['values'], name = 'Acme'): HistoryEntry =>
  ({ version, status, values, name, changedBy: 'a@x', changedAt: '2026-12-06T10:00:00Z', channel: 'ui', masked: [], changeRequestId: null, approvedBy: null, restoredFrom: null });

describe('changedFields', () => {
  it('names what each version changed', () => {
    const m = changedFields([
      h(3, 'active', { segment: 'Mid', region: 'EMEA' }),
      h(1, 'draft', { segment: 'SMB', region: 'EMEA' }),
      h(2, 'draft', { segment: 'Mid', region: 'EMEA' }),
    ]);
    expect(m.get(1)).toEqual(['created']);
    expect(m.get(2)).toEqual(['segment']);
    expect(m.get(3)).toEqual(['status']);
  });

  it('does not count a field masked in either version as changed', () => {
    const m = changedFields([h(1, 'draft', { segment: 'SMB' }), { ...h(2, 'draft', {}), masked: ['segment'] }]);
    expect(m.get(2)).toEqual([]);
  });
});

describe('RevisionTable', () => {
  it('is a table with one row per version', async () => {
    const { container } = render(<RevisionTable rows={[{ version: 2, status: 'Draft', changedAt: 'x', changedBy: 'a@x', channel: 'ui', fields: ['segment'] }]} />);
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'segment' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });
});
