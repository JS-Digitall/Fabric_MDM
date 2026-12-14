// Job Functions (E5): run, list, enable and disable jobs, and retry dead outbox deliveries. Global administrators only.
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type { JobName, JobOutcome, JobStatus, MdmFunctionsSchema, OutboxCounts, Result } from '@rayfin-app/shared';
import { getPool, loadCaller, setting, type SqlContext } from '../db.js';
import { callerIdentity, canCreateModels } from './authz.js';
import { handlers, JOBS, retryDead, runJobs } from './jobs.js';
import { eventstreamSender, notifyHandler, type NotifyMessage } from './notify.js';
import { fail, fe, inTx, ok } from './member-core.js';
import { refuse } from './refuse.js';
import { writeLog } from './security-log.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];

const udf = new UserDataFunctions();

async function begin(ctx: SqlContext) {
  const db = await getPool(ctx);
  const caller = await loadCaller(db, callerIdentity(ctx));
  if (!canCreateModels(caller)) throw refuse('Forbidden: only a global administrator can run jobs');
  return { db, email: caller.email };
}

interface StatusRow {
  name: JobName; everyMinutes: number; enabled: boolean; running: boolean; dueAt: Date;
  lastStartedAt: Date | null; lastFinishedAt: Date | null; lastOutcome: JobStatus['lastOutcome']; lastResult: string | null; lastRunBy: string | null;
}
const STATUS = `SELECT name, everyMinutes, enabled, CAST(CASE WHEN leaseUntil > SYSUTCDATETIME() THEN 1 ELSE 0 END AS bit) AS running,
  ISNULL(DATEADD(minute, everyMinutes, lastStartedAt), SYSUTCDATETIME()) AS dueAt,
  lastStartedAt, lastFinishedAt, lastOutcome, lastResult, lastRunBy FROM mdm.Job`;
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const toStatus = (r: StatusRow): JobStatus => ({
  name: r.name, everyMinutes: r.everyMinutes, enabled: r.enabled, running: r.running, dueAt: r.dueAt.toISOString(),
  lastStartedAt: iso(r.lastStartedAt), lastFinishedAt: iso(r.lastFinishedAt), lastOutcome: r.lastOutcome,
  lastResult: r.lastResult === null ? null : JSON.parse(r.lastResult) as unknown, lastRunBy: r.lastRunBy,
});

/** E7: without MDM_NOTIFY_EVENTSTREAM nothing is sent; a malformed one fails every send, so it shows as failing deliveries in listJobs. */
function notify(ctx: SqlContext, db: sql.ConnectionPool) {
  const cs = setting(ctx, 'MDM_NOTIFY_EVENTSTREAM');
  let send: ((ms: NotifyMessage[]) => Promise<void>) | undefined;
  try {
    send = cs ? eventstreamSender(cs) : undefined;
  } catch (e) {
    send = () => Promise.reject(e instanceof Error ? e : new Error(String(e)));
  }
  return notifyHandler(db, { send, appUrl: setting(ctx, 'MDM_APP_URL') ?? '' });
}

udf.func('runJobs', async (input: In<'runJobs'>, ctx: SqlContext): Promise<JobOutcome[]> => {
  const started = Date.now();
  const { db, email } = await begin(ctx);
  const jobs = input.jobs;
  if (jobs !== undefined && (!Array.isArray(jobs) || jobs.some((j) => !JOBS.includes(j)))) throw refuse(`Unknown job; jobs are ${JOBS.join(', ')}`);
  const out = await runJobs(db, { jobs, force: input.force === true, by: email, started, handlers: [...handlers, notify(ctx, db)] });
  const failed = out.filter((o) => o.outcome === 'failed').map((o) => o.name);
  // A rejected call makes a scheduler or pipeline mark the run failed; the outcomes are in listJobs.
  if (failed.length) throw new Error(`Jobs failed: ${failed.join(', ')}`);
  return out;
});

udf.func('listJobs', async (input: In<'listJobs'>, ctx: SqlContext): Promise<{ jobs: JobStatus[]; outbox: OutboxCounts }> => {
  void input;
  const { db } = await begin(ctx);
  const jobs = (await db.request().query<StatusRow>(STATUS)).recordset.map(toStatus).sort((a, b) => JOBS.indexOf(a.name) - JOBS.indexOf(b.name));
  const c = (await db.request().query<OutboxCounts>(`SELECT
    SUM(CASE WHEN state = 'pending' THEN 1 ELSE 0 END) AS pending, SUM(CASE WHEN state = 'done' THEN 1 ELSE 0 END) AS done,
    SUM(CASE WHEN state = 'dead' THEN 1 ELSE 0 END) AS dead FROM mdm.Outbox`)).recordset[0];
  return { jobs, outbox: { pending: c.pending ?? 0, done: c.done ?? 0, dead: c.dead ?? 0 } };
});

udf.func('setJobEnabled', async (input: In<'setJobEnabled'>, ctx: SqlContext): Promise<Result<JobStatus>> => {
  const { db, email } = await begin(ctx);
  if (!JOBS.includes(input.name)) return fail([fe('name', 'invalid', 'Jobs are {p}', { p: JOBS.join(', ') })]);
  if (typeof input.enabled !== 'boolean') return fail([fe('enabled', 'invalid', 'Enabled is true or false')]);
  return inTx(db, async (tx) => {
    await tx.request().input('n', sql.NVarChar(30), input.name).input('e', sql.Bit, input.enabled).query('UPDATE mdm.Job SET enabled = @e WHERE name = @n');
    await writeLog(tx, { byEmail: email, action: 'jobs', modelCode: null, entityCode: null, before: null, after: { name: input.name, enabled: input.enabled } });
    const r = await tx.request().input('n', sql.NVarChar(30), input.name).query<StatusRow>(`${STATUS} WHERE name = @n`);
    return ok(toStatus(r.recordset[0]));
  });
});

udf.func('retryOutbox', async (input: In<'retryOutbox'>, ctx: SqlContext): Promise<Result<{ retried: number }>> => {
  const { db, email } = await begin(ctx);
  const byId = input.id !== undefined;
  const all = input.dead === true;
  if (byId === all) return fail([fe(null, 'invalid', 'Give either an event id or dead')]);
  if (byId && !(Number.isSafeInteger(input.id) && (input.id as number) > 0)) return fail([fe('id', 'invalid', 'The event id is a positive whole number')]);
  const retried = await retryDead(db, byId ? { id: input.id as number } : { all: true });
  await inTx(db, async (tx) => {
    await writeLog(tx, { byEmail: email, action: 'jobs', modelCode: null, entityCode: null, before: null, after: { retryOutbox: byId ? input.id : 'dead', retried } });
    return ok(null);
  });
  return ok({ retried });
});
