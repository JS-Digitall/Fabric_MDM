import { render, screen, waitFor } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobStatus } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { isOverdue } from './jobs';
import { JobStatusPanel } from './JobStatusPanel';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const job = (x: Partial<JobStatus>): JobStatus => ({
  name: 'outbox', everyMinutes: 5, enabled: true, running: false, dueAt: minutesAgo(0), lastStartedAt: minutesAgo(1),
  lastFinishedAt: minutesAgo(1), lastOutcome: 'ok', lastResult: null, lastRunBy: 'svc@example.com', ...x,
});

describe('isOverdue', () => {
  it.each([
    [{ lastStartedAt: null }, true],
    [{ lastStartedAt: minutesAgo(14) }, false],
    [{ lastStartedAt: minutesAgo(16) }, true],
    [{ enabled: false, lastStartedAt: null }, false],
    [{ everyMinutes: 1440, lastStartedAt: minutesAgo(2 * 1440) }, false],
    [{ everyMinutes: 1440, lastStartedAt: minutesAgo(3 * 1440 + 1) }, true],
  ])('%o → %s', (x, expected) => expect(isOverdue(job(x as Partial<JobStatus>), Date.now())).toBe(expected));
});

describe('JobStatusPanel', () => {
  beforeEach(() => { mdmMock.mockReset(); }); // a returned function would run as teardown

  it('lists each job with its last start and warns when one is overdue', async () => {
    mdmMock.mockResolvedValue({ jobs: [job({}), job({ name: 'retention', everyMinutes: 1440, lastStartedAt: null })], outbox: { pending: 0, done: 0, dead: 0 } });
    const { container } = render(<JobStatusPanel />);
    expect(await screen.findByRole('heading', { name: 'Background jobs' })).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('Jobs are not running: retention.');
    expect(screen.getByRole('cell', { name: 'Never' })).toBeVisible();
    expect(mdmMock).toHaveBeenCalledWith('listJobs', {});
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows no warning while jobs run', async () => {
    mdmMock.mockResolvedValue({ jobs: [job({})], outbox: { pending: 0, done: 0, dead: 0 } });
    render(<JobStatusPanel />);
    await screen.findByRole('heading', { name: 'Background jobs' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows nothing when listJobs fails', async () => {
    mdmMock.mockRejectedValue(new Error('Forbidden'));
    const { container } = render(<JobStatusPanel />);
    await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('listJobs', {}));
    expect(container).toBeEmptyDOMElement();
  });
});
