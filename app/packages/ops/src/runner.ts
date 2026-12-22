// Runs configuration exports and imports through ordinary Function calls, so every change is authorised and logged as usual.
import type { ImportCommitRow, ImportRow, MdmFunctionsSchema } from '@rayfin-app/shared';
import type { MdsConversion } from './mds.js';
import { buildPackage, planConfig, referenceToImport, validatePackage, type ConfigMember, type ConfigPackage, type Plan, type TargetState } from './config.js';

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
  const businessRules: NonNullable<TargetState['businessRules']> = {};
  for (const m of catalog.models) {
    for (const e of m.entities) {
      if (e.canAdmin) {
        rules[`${m.code}.${e.code}`] = await fns.getFieldAccess.invoke({ input: { modelCode: m.code, entityCode: e.code } });
        const br = await fns.listBusinessRules.invoke({ input: { modelCode: m.code, entityCode: e.code } });
        if (!br.ok) throw new Error(`${m.code}.${e.code}: cannot read business rules: ${JSON.stringify(br.errors)}`);
        businessRules[`${m.code}.${e.code}`] = br.value;
      }
    }
  }
  return { catalog, rules, businessRules };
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
  const { catalog, rules, businessRules } = await readTarget(fns);
  if (!catalog.caller.assignments.some((a) => a.role === 'administrator' && a.modelCode === null)) {
    throw new Error('Forbidden: exporting the configuration needs a global administrator');
  }
  let data: Record<string, ConfigMember[]> | undefined;
  if (o.withReferenceData) {
    data = {};
    for (const m of catalog.models) for (const e of m.entities) if (e.isReference) data[`${m.code}.${e.code}`] = await members(fns, m.code, e.code);
  }
  return buildPackage(catalog, rules, data, new Date(), businessRules);
}

/** Previews every row first, so an invalid row stops the run before anything is written; then commits only new or changed rows, versions taken from the preview. Returns the rows written. */
async function importRows(fns: Fns, modelCode: string, entityCode: string, rows: ImportRow[], log: Log): Promise<number> {
  const where = `${modelCode}.${entityCode}`;
  const commit: ImportCommitRow[] = [];
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const preview = await fns.previewImport.invoke({ input: { modelCode, entityCode, rows: chunk } });
    if (!preview.ok) throw new Error(`${where} preview failed: ${JSON.stringify(preview.errors)}`);
    for (const p of preview.value) {
      if (p.action === 'error') throw new Error(`${where} member '${p.code}' is invalid: ${JSON.stringify(p.errors)}`);
      if (p.action === 'create' || p.action === 'update') commit.push({ ...chunk.find((r) => r.code === p.code)!, expectedVersion: p.baseVersion });
    }
  }
  for (let i = 0; i < commit.length; i += CHUNK) {
    const part = commit.slice(i, i + CHUNK);
    const r = await fns.importMembers.invoke({ input: { modelCode, entityCode, rows: part } });
    if (!r.ok) throw new Error(`${where} import failed: ${JSON.stringify(r.errors)}`);
    const rowErrors = r.value.rows.filter((x) => !x.ok);
    if (rowErrors.length) throw new Error(`${where}: ${JSON.stringify(rowErrors)}`);
    log(`  ${where}: ${part.length} rows written`);
  }
  return commit.length;
}

export interface ImportOptions { apply: boolean; allowConflicts: boolean; withReferenceData: boolean; log: Log }

/** Plans against the target's current state; with `apply`, runs the steps in order and stops at the first failure. */
export async function importConfig(fns: Fns, raw: unknown, o: ImportOptions): Promise<{ plan: Plan; applied: number; referenceRows: number }> {
  const pkg = validatePackage(raw);
  const target = await readTarget(fns);
  const plan = planConfig(pkg, target);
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
    for (const { m, e } of referenceToImport(pkg, target)) referenceRows += await importRows(fns, m.code, e.code, e.members!.map((r) => ({ code: r.code, ...(r.name !== null ? { name: r.name } : {}), values: r.values })), o.log);
  }
  o.log(`Applied ${applied} step(s) and ${referenceRows} reference row(s).`);
  return { plan, applied, referenceRows };
}

/** Applies a converted MDS package: the model design through the config import, then the members of each entity, active. */
export async function migrateMds(fns: Fns, conv: MdsConversion, o: { apply: boolean; log: Log }): Promise<{ members: number }> {
  const { log } = o;
  log(`MDS version: ${conv.versionName ?? '(none)'}`);
  for (const r of conv.report) log(`  ${r.kind === 'notMigrated' ? 'not migrated' : r.kind}: ${r.object}${r.count ? ` (${r.count})` : ''} - ${r.detail}`);
  for (const e of conv.errors) log(`  error: ${[e.entity, e.member].filter(Boolean).join('/')}${e.entity || e.member ? ': ' : ''}${e.message}`);
  if (conv.errors.length && o.apply) throw new Error('Conversion has errors');
  await importConfig(fns, conv.config, { apply: o.apply, allowConflicts: false, withReferenceData: false, log });
  const model = conv.config.models[0].code;
  if (!o.apply) {
    for (const e of conv.order) log(`  ${model}.${e}: ${conv.members[e]?.length ?? 0} members would be imported`);
    return { members: 0 };
  }
  let members = 0;
  for (const e of conv.order) {
    // A self-reference may point at a member later in the package: load without it, then set it.
    const self = new Set(conv.config.models[0].entities.find((x) => x.code === e)!.attributes
      .filter((a) => a.reference?.modelCode === model && a.reference.entityCode === e).map((a) => a.code));
    const split = (values: ConfigMember['values'], keep: boolean) => Object.fromEntries(Object.entries(values).filter(([k]) => self.has(k) === keep));
    const ms = conv.members[e] ?? [];
    const rows: ImportRow[] = ms.map((r) => ({ code: r.code, ...(r.name !== null ? { name: r.name } : {}), values: split(r.values, false), status: 'active' }));
    members += await importRows(fns, model, e, rows, log);
    if (self.size) await importRows(fns, model, e, ms.map((r) => ({ code: r.code, values: split(r.values, true) })).filter((r) => Object.keys(r.values).length), log);
  }
  log(`Migrated ${members} member(s).`);
  return { members };
}
