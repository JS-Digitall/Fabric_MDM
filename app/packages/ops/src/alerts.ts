// E4b: find failed calls in the app's telemetry with the Rayfin CLI (a Function cannot read telemetry).
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { AlertFailure } from '@rayfin-app/shared';

const CLI = fileURLToPath(new URL('../../../node_modules/@microsoft/rayfin-cli/scripts/main', import.meta.url));
const APP = fileURLToPath(new URL('../../../', import.meta.url));

// Internal errors only: refusals (permission, validation) are logged as UserThrown. Never the message text: it may hold values.
export const ALERT_QUERY = "traces | where severityLevel >= 3 | where message has 'Error during function invoke' | where message !has 'UserThrown'"
  + ' | project timestamp, operation_Name, operation_Id';

export function failuresFromTelemetry(json: string): AlertFailure[] {
  const r = JSON.parse(json) as { status: string; error?: { message: string }; rows?: Record<string, string>[] };
  if (r.status !== 'success') throw new Error(`Telemetry query failed: ${r.error?.message ?? json}`);
  return (r.rows ?? []).filter((x) => x.operation_Id && x.operation_Name)
    .map((x) => ({ ref: x.operation_Id, functionName: x.operation_Name, at: x.timestamp }));
}

/** Failed calls in the active deployment's telemetry within `timespan` (ISO-8601, e.g. PT1H). At most 500. */
export async function queryFailures(timespan: string): Promise<AlertFailure[]> {
  const { stdout } = await promisify(execFile)(process.execPath, [CLI, 'telemetry', 'query', ALERT_QUERY, '--timespan', timespan, '--max-rows', '500', '--json'],
    { cwd: APP, maxBuffer: 16 * 1024 * 1024 });
  return failuresFromTelemetry(stdout.slice(stdout.indexOf('{')));
}
