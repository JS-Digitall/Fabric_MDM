#!/usr/bin/env node
// Operations CLI for a deployed Fabric MDM app: configuration promotion (B-31) and retention (B-18).
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { RetentionCategory } from '@rayfin-app/shared';
import { exportConfig, importConfig, type Fns } from './runner.js';
import { signInDeployment } from './target.js';

const USAGE = `Usage (from app/): npm run ops -- <command>

  config export --out <file> [--with-reference-data]
  config import --file <file> [--apply] [--allow-conflicts] [--with-reference-data]
  retention show
  retention set <history|changeRequests|securityLog> <days|off>
  retention run [--apply]

Every command takes --deployment <name> (an entry in rayfin/.deployments.json; default: the active one,
or MDM_FABRIC_API_URL and MDM_FABRIC_PUBLISHABLE_KEY). Sign-in uses the Rayfin CLI's cached Entra token,
or MDM_ENTRA_TOKEN when set. Without --apply, import and run change nothing.`;

const CATEGORIES: RetentionCategory[] = ['history', 'changeRequests', 'securityLog'];
// npm run changes into app/; paths are relative to where the user typed the command.
const path = (p: string) => resolve(process.env.INIT_CWD ?? process.cwd(), p);

async function main(argv: string[]): Promise<void> {
  const { values: o, positionals: [area, cmd, ...rest] } = parseArgs({
    args: argv, allowPositionals: true,
    options: {
      out: { type: 'string' }, file: { type: 'string' }, deployment: { type: 'string' },
      apply: { type: 'boolean', default: false }, 'allow-conflicts': { type: 'boolean', default: false },
      'with-reference-data': { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false },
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
  throw new Error(`Unknown command '${[area, cmd].filter(Boolean).join(' ')}'\n\n${USAGE}`);
}

// The signed-in client keeps sockets open, so exit explicitly; exiting at once trips a libuv assertion on Windows.
const exit = (code: number) => setTimeout(() => process.exit(code), 200);
main(process.argv.slice(2)).then(() => exit(0), (e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  exit(1);
});
