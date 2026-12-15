#!/usr/bin/env node
// Operations CLI for a deployed Fabric MDM app: configuration promotion (B-31), retention (B-18) and jobs (E5).
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { JobName, RetentionCategory } from '@rayfin-app/shared';
import { queryFailures } from './alerts.js';
import { convertPackage } from './mds.js';
import { exportConfig, importConfig, migrateMds, type Fns } from './runner.js';
import { signInDeployment } from './target.js';

const USAGE = `Usage (from app/): npm run ops -- <command>

  config export --out <file> [--with-reference-data]
  config import --file <file> [--apply] [--allow-conflicts] [--with-reference-data]
  mds migrate --pkg <file> [--apply] [--model-code <code>] [--report <file>]
  retention show
  retention set <history|changeRequests|securityLog|releases|outbox|attachments> <days|off>
  retention run [--apply]
  jobs show
  jobs run [--job <outbox|retention>] [--force]
  jobs enable|disable <outbox|retention>
  outbox retry <event id> | --dead
  alerts check [--timespan PT1H]

Every command takes --deployment <name> (an entry in rayfin/.deployments.json; default: the active one,
or MDM_FABRIC_API_URL and MDM_FABRIC_PUBLISHABLE_KEY). Sign-in uses the Rayfin CLI's cached Entra token,
or MDM_ENTRA_TOKEN when set. Without --apply, import and run change nothing.`;

const CATEGORIES: RetentionCategory[] = ['history', 'changeRequests', 'securityLog', 'releases', 'outbox', 'attachments'];
const JOBS: JobName[] = ['outbox', 'retention'];
// npm run changes into app/; paths are relative to where the user typed the command.
const path = (p: string) => resolve(process.env.INIT_CWD ?? process.cwd(), p);

async function main(argv: string[]): Promise<void> {
  const { values: o, positionals: [area, cmd, ...rest] } = parseArgs({
    args: argv, allowPositionals: true,
    options: {
      out: { type: 'string' }, pkg: { type: 'string' }, 'model-code': { type: 'string' }, report: { type: 'string' }, file: { type: 'string' }, deployment: { type: 'string' },
      apply: { type: 'boolean', default: false }, 'allow-conflicts': { type: 'boolean', default: false },
      'with-reference-data': { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false },
      job: { type: 'string' }, timespan: { type: 'string', default: 'PT1H' }, force: { type: 'boolean', default: false }, dead: { type: 'boolean', default: false },
    },
  });
  if (o.help || !area) { console.log(USAGE); return; }
  const connect = async (): Promise<Fns> => (await signInDeployment(o.deployment)).functions as unknown as Fns;
  const withReferenceData = o['with-reference-data'];

  if (area === 'config' && cmd === 'export') {
    if (!o.out) throw new Error('config export needs --out <file>');
    const pkg = await exportConfig(await connect(), { withReferenceData });
    writeFileSync(path(o.out), JSON.stringify(pkg, null, 2) + '\n');
    console.log(`Exported ${pkg.models.length} model(s) to ${path(o.out)}`);
    return;
  }
  if (area === 'config' && cmd === 'import') {
    if (!o.file) throw new Error('config import needs --file <file>');
    const raw: unknown = JSON.parse(readFileSync(path(o.file), 'utf8'));
    await importConfig(await connect(), raw, { apply: o.apply, allowConflicts: o['allow-conflicts'], withReferenceData, log: console.log });
    return;
  }
  if (area === 'mds' && cmd === 'migrate') {
    if (!o.pkg) throw new Error('mds migrate needs --pkg <file>');
    const conv = convertPackage(readFileSync(path(o.pkg), 'utf8'), { ...(o['model-code'] ? { modelCode: o['model-code'] } : {}) });
    if (o.report) writeFileSync(path(o.report), JSON.stringify({ report: conv.report, errors: conv.errors, versionName: conv.versionName }, null, 2) + '\n');
    await migrateMds(await connect(), conv, { apply: o.apply, log: console.log });
    return;
  }
  if (area === 'retention' && cmd === 'show') {
    const policies = await (await connect()).getRetention.invoke({ input: {} });
    for (const c of CATEGORIES) {
      const p = policies.find((x) => x.category === c);
      console.log(`${c.padEnd(15)} ${p ? `keep ${p.keepDays} days (set by ${p.updatedBy}, ${p.updatedAt})` : 'kept forever'}`);
    }
    return;
  }
  if (area === 'retention' && cmd === 'set') {
    const [category, days] = rest;
    if (!CATEGORIES.includes(category as RetentionCategory) || !days) throw new Error(`retention set <${CATEGORIES.join('|')}> <days|off>`);
    if (days !== 'off' && !/^\d+$/.test(days)) throw new Error(`Days must be a whole number or 'off', not '${days}'`);
    const keepDays = days === 'off' ? null : Number(days);
    const r = await (await connect()).setRetention.invoke({ input: { category: category as RetentionCategory, keepDays } });
    if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('; '));
    console.log(r.value ? `${category}: keep ${r.value.keepDays} days` : `${category}: kept forever`);
    return;
  }
  if (area === 'retention' && cmd === 'run') {
    const r = await (await connect()).applyRetention.invoke({ input: { dryRun: !o.apply } });
    if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('; '));
    const run = r.value;
    if (!run.categories.length) console.log('No retention policy is set; nothing to do.');
    for (const c of run.categories) console.log(`${c.category.padEnd(15)} older than ${c.cutoff}: ${c.count} ${run.dryRun ? 'would be deleted' : 'deleted'}`);
    if (run.dryRun) console.log('Dry run: nothing deleted. Pass --apply to delete.');
    else if (!run.complete) console.log('Stopped at the time budget; run again to continue.');
    return;
  }
  if (area === 'jobs' && cmd === 'show') {
    const { jobs, outbox } = await (await connect()).listJobs.invoke({ input: {} });
    for (const j of jobs) {
      const last = j.lastOutcome ? `last ${j.lastOutcome} at ${j.lastFinishedAt ?? j.lastStartedAt} by ${j.lastRunBy}` : 'never run';
      console.log(`${j.name.padEnd(10)} ${j.enabled ? 'enabled ' : 'disabled'} ${j.running ? 'running' : `due ${j.dueAt}`}  ${last}`);
      if (j.lastOutcome === 'failed') console.log(`           ${JSON.stringify(j.lastResult)}`);
    }
    console.log(`outbox: ${outbox.pending} pending, ${outbox.done} done, ${outbox.dead} dead`);
    return;
  }
  if (area === 'jobs' && cmd === 'run') {
    if (o.job && !JOBS.includes(o.job as JobName)) throw new Error(`--job is one of ${JOBS.join(', ')}`);
    const out = await (await connect()).runJobs.invoke({ input: { ...(o.job ? { jobs: [o.job as JobName] } : {}), force: o.force } });
    if (!out.length) console.log('No job was due. Pass --force to run anyway.');
    for (const j of out) console.log(`${j.name.padEnd(10)} ${j.outcome} ${JSON.stringify(j.result)}`);
    return;
  }
  if (area === 'jobs' && (cmd === 'enable' || cmd === 'disable')) {
    const [name] = rest;
    if (!JOBS.includes(name as JobName)) throw new Error(`jobs ${cmd} <${JOBS.join('|')}>`);
    const r = await (await connect()).setJobEnabled.invoke({ input: { name: name as JobName, enabled: cmd === 'enable' } });
    if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('; '));
    console.log(`${name}: ${r.value.enabled ? 'enabled' : 'disabled'}`);
    return;
  }
  if (area === 'outbox' && cmd === 'retry') {
    const [id] = rest;
    if (!o.dead && !(id && /^\d+$/.test(id))) throw new Error('outbox retry <event id> | --dead');
    const r = await (await connect()).retryOutbox.invoke({ input: o.dead ? { dead: true } : { id: Number(id) } });
    if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('; '));
    console.log(`${r.value.retried} dead deliveries moved back to pending`);
    return;
  }
  if (area === 'alerts' && cmd === 'check') {
    // Telemetry comes from the active deployment of the Rayfin CLI, whatever --deployment says.
    const failures = await queryFailures(o.timespan);
    const r = await (await connect()).raiseAlerts.invoke({ input: { failures } });
    if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('; '));
    console.log(`${r.value.received} failed calls in ${o.timespan}, ${r.value.new} new, ${r.value.notified} messages sent`);
    return;
  }
  throw new Error(`Unknown command '${[area, cmd].filter(Boolean).join(' ')}'\n\n${USAGE}`);
}

// The signed-in client keeps sockets open, so exit explicitly; exiting at once trips a libuv assertion on Windows.
const exit = (code: number) => setTimeout(() => process.exit(code), 200);
main(process.argv.slice(2)).then(() => exit(0), (e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  exit(1);
});
