// Runs configuration exports and imports through ordinary Function calls, so every change is authorised and logged as usual.
import type { ImportCommitRow, ImportRow, MdmFunctionsSchema } from '@rayfin-app/shared';
import { buildPackage, planConfig, validatePackage, type ConfigMember, type ConfigPackage, type Plan, type TargetState } from './config.js';

export type Fns = { [K in keyof MdmFunctionsSchema]: { invoke(a: MdmFunctionsSchema[K]['input']): Promise<MdmFunctionsSchema[K]['output']> } };
type Log = (line: string) => void;

const CHUNK = 500;

/** Calls `fn` with `input`, untyped: plan steps are data. */
function call(fns: Fns, fn: keyof MdmFunctionsSchema, input: unknown): Promise<unknown> {
  return (fns[fn] as { invoke(a: { input: unknown }): Promise<unknown> }).invoke({ input });
}
const failed = (r: unknown): r is { ok: false; errors: unknown[] } => typeof r === 'object' && r !== null && (r as { ok?: unknown }).ok === false;

export async function readTarget(fns: Fns): Promise<TargetState> {
  const catalog = await fns.getCatalog.invoke({ input: {} });
  const rules: TargetState['rules'] = {};
  for (const m of catalog.models) {
    for (const e of m.entities) {
      if (e.canAdmin) rules[`${m.code}.${e.code}`] = await fns.getFieldAccess.invoke({ input: { modelCode: m.code, entityCode: e.code } });
    }
  }
  return { catalog, rules };
}

async function members(fns: Fns, modelCode: string, entityCode: string): Promise<ConfigMember[]> {
  const out: ConfigMember[] = [];
  let after: string | undefined;
  do {
    const page = await fns.queryMembers.invoke({ input: { modelCode, entityCode, filters: [], orderBy: [{ field: 'code', dir: 'asc' }], pageSize: CHUNK, ...(after ? { after } : {}) } });
    for (const r of page.rows) out.push({ code: r.code, name: r.name, values: Object.fromEntries(Object.entries(r.values).filter(([, v]) => v !== null)) });
    after = page.nextCursor ?? undefined;
  } while (after);
  return out;
}

/** The whole model design; needs a global administrator so nothing is left out. */
export async function exportConfig(fns: Fns, o: { withReferenceData: boolean }): Promise<ConfigPackage> {
  const { catalog, rules } = await readTarget(fns);
  if (!catalog.caller.assignments.some((a) => a.role === 'administrator' && a.modelCode === null)) {
    throw new Error('Forbidden: exporting the configuration needs a global administrator');
  }
  let data: Record<string, ConfigMember[]> | undefined;
  if (o.withReferenceData) {
    data = {};
    for (const m of catalog.models) for (const e of m.entities) if (e.isReference) data[`${m.code}.${e.code}`] = await members(fns, m.code, e.code);
  }
  return buildPackage(catalog, rules, data);
}

/** Preview, then commit only new or changed rows, versions taken from the preview. Returns the rows written. */
async function importReferenceData(fns: Fns, modelCode: string, entityCode: string, rows: ConfigMember[], log: Log): Promise<number> {
  let written = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk: ImportRow[] = rows.slice(i, i + CHUNK).map((r) => ({ code: r.code, ...(r.name !== null ? { name: r.name } : {}), values: r.values }));
    const preview = await fns.previewImport.invoke({ input: { modelCode, entityCode, rows: chunk } });
    if (!preview.ok) throw new Error(`Reference data ${modelCode}.${entityCode} preview failed: ${JSON.stringify(preview.errors)}`);
    const bad = preview.value.filter((r) => r.action === 'error');
    if (bad.length) throw new Error(`Reference data ${modelCode}.${entityCode} has invalid rows: ${JSON.stringify(bad)}`);
    const commit: ImportCommitRow[] = [];
    for (const p of preview.value) {
      if (p.action !== 'create' && p.action !== 'update') continue;
      commit.push({ ...chunk.find((r) => r.code === p.code)!, expectedVersion: p.baseVersion });
    }
    if (!commit.length) continue;
    const r = await fns.importMembers.invoke({ input: { modelCode, entityCode, rows: commit } });
    if (!r.ok) throw new Error(`Reference data ${modelCode}.${entityCode} import failed: ${JSON.stringify(r.errors)}`);
    const rowErrors = r.value.rows.filter((x) => !x.ok);
    if (rowErrors.length) throw new Error(`Reference data ${modelCode}.${entityCode}: ${JSON.stringify(rowErrors)}`);
    written += commit.length;
    log(`  ${modelCode}.${entityCode}: ${commit.length} reference rows written`);
  }
  return written;
}

export interface ImportOptions { apply: boolean; allowConflicts: boolean; withReferenceData: boolean; log: Log }

/** Plans against the target's current state; with `apply`, runs the steps in order and stops at the first failure. */
export async function importConfig(fns: Fns, raw: unknown, o: ImportOptions): Promise<{ plan: Plan; applied: number; referenceRows: number }> {
  const pkg = validatePackage(raw);
  const plan = planConfig(pkg, await readTarget(fns));
  o.log(`${plan.steps.length} step(s), ${plan.conflicts.length} conflict(s), ${plan.notes.length} note(s)`);
  plan.steps.forEach((s, i) => o.log(`  ${i + 1}. ${s.fn}: ${s.why}`));
  for (const c of plan.conflicts) o.log(`  conflict: ${c}`);
  for (const n of plan.notes) o.log(`  note: ${n}`);
  if (!o.apply) {
    o.log('Dry run: nothing changed. Pass --apply to apply.');
    return { plan, applied: 0, referenceRows: 0 };
  }
  if (plan.conflicts.length && !o.allowConflicts) {
    throw new Error(`${plan.conflicts.length} conflict(s); resolve them in the target or pass --allow-conflicts to apply the rest`);
  }
  let applied = 0;
  for (const [i, s] of plan.steps.entries()) {
    const r = await call(fns, s.fn, s.input);
    if (failed(r)) throw new Error(`Step ${i + 1} ${s.fn} failed (${s.why}): ${JSON.stringify(r.errors)}`);
    applied++;
  }
  let referenceRows = 0;
  if (o.withReferenceData) {
    for (const m of pkg.models) {
      for (const e of m.entities) if (e.isReference && e.members?.length) referenceRows += await importReferenceData(fns, m.code, e.code, e.members, o.log);
    }
  }
  o.log(`Applied ${applied} step(s) and ${referenceRows} reference row(s).`);
  return { plan, applied, referenceRows };
}
