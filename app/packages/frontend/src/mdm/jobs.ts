import type { JobStatus } from '@rayfin-app/shared';

/** An enabled job that has not started for three of its intervals (at least 15 minutes): the scheduled task has stopped. */
export function isOverdue(job: JobStatus, now: number): boolean {
  if (!job.enabled) return false;
  if (job.lastStartedAt === null) return true;
  return now - Date.parse(job.lastStartedAt) > Math.max(3 * job.everyMinutes, 15) * 60_000;
}
