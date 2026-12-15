import { useEffect, useState } from 'react';
import type { JobStatus } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { DataTable, formatDateTime, Notice } from '@/ui';
import { isOverdue } from './jobs';

/** For global administrators: when the jobs last ran, and a warning when they stopped. Shows nothing if the list can't load. */
export function JobStatusPanel() {
  const [loaded, setLoaded] = useState<{ jobs: JobStatus[]; at: number } | null>(null);
  useEffect(() => {
    let live = true;
    mdm('listJobs', {}).then((r) => { if (live) setLoaded({ jobs: r.jobs, at: Date.now() }); }, () => { if (live) setLoaded(null); });
    return () => { live = false; };
  }, []);
  if (!loaded) return null;
  const { jobs, at } = loaded;
  const overdue = jobs.filter((j) => isOverdue(j, at)).map((j) => j.name);
  return (
    <section aria-labelledby="jobs-h" className="flex max-w-5xl flex-col gap-3">
      <h2 id="jobs-h" className="text-400 font-semibold">Background jobs</h2>
      {overdue.length > 0 && (
        <Notice tone="warning">
          Jobs are not running: {overdue.join(', ')}. Notifications, alerts and retention are waiting. Check the scheduled task.
        </Notice>
      )}
      <div className="overflow-x-auto rounded-[var(--radius)] border border-border bg-card">
        <DataTable caption="Background jobs" columns={[
          { key: 'name', header: 'Job' }, { key: 'enabled', header: 'Enabled' }, { key: 'started', header: 'Last started' }, { key: 'outcome', header: 'Last outcome' },
        ]} rows={jobs.map((j) => ({
          name: <span className="font-monospace text-200">{j.name}</span>, enabled: j.enabled ? 'Yes' : 'No',
          started: j.lastStartedAt ? formatDateTime(j.lastStartedAt) : 'Never', outcome: j.lastOutcome ?? '—',
        }))} />
      </div>
    </section>
  );
}
