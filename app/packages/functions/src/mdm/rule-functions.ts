// Business rule Functions (E9): administrators keep the rules of an entity; every save and delete marks
// mdm.Entity.rulesChangedAt so "validate all" can tell its stored issues are out of date.
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type { BusinessRuleDto, FieldError, MdmFunctionsSchema, Result } from '@rayfin-app/shared';
import { getPool, type SqlContext } from '../db.js';
import { rowToRule } from './catalog.js';
import { context, fail, fe, inTx, memberFields, ok, table, toMember } from './member-core.js';
import { BUDGET_MS } from './retention.js';
import { checkDefinition, evaluateRules, issuesJson, statusOf } from './rules.js';
import { selectList } from '../query.js';
import { writeLog } from './security-log.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];
type Out<K extends keyof MdmFunctionsSchema> = Extract<MdmFunctionsSchema[K]['output'], { ok: true }>['value'];

const udf = new UserDataFunctions();
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unknownRule = () => fail<never>([fe(null, 'invalid', 'Unknown rule')]);
const dup = (e: unknown) => [2627, 2601].includes((e as { number?: number }).number ?? 0);

function inputErrors(input: In<'saveBusinessRule'>): FieldError[] {
  const e: FieldError[] = [];
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 200) e.push(fe('name', 'invalid', 'Name is required (at most 200 characters)'));
  if (input.description != null && (typeof input.description !== 'string' || input.description.length > 1000)) {
    e.push(fe('description', 'invalid', 'Description is at most 1000 characters'));
  }
  if (typeof input.enabled !== 'boolean') e.push(fe('enabled', 'invalid', 'Enabled must be true or false'));
  if (!Number.isInteger(input.priority)) e.push(fe('priority', 'invalid', 'Priority must be a whole number'));
  return e;
}

udf.func('listBusinessRules', async (input: In<'listBusinessRules'>, ctx: SqlContext): Promise<Result<BusinessRuleDto[]>> => {
  const c = await context(ctx, input.modelCode, input.entityCode, 'admin');
  return ok(c.meta.rules);
});

udf.func('saveBusinessRule', async (input: In<'saveBusinessRule'>, ctx: SqlContext): Promise<Result<BusinessRuleDto>> => {
  const c = await context(ctx, input.modelCode, input.entityCode, 'admin');
  const id = input.id;
  const before = id ? c.meta.rules.find((r) => r.id.toLowerCase() === String(id).toLowerCase()) : undefined;
  if (id && !before) return unknownRule();
  const errors = [...inputErrors(input), ...checkDefinition(input.definition, c.meta.attributes)];
  if (errors.length) return fail(errors);
  const name = input.name.trim();
  try {
    return await inTx(c.db, async (tx) => {
      const rq = () => tx.request().input('e', sql.UniqueIdentifier, c.meta.id).input('n', sql.NVarChar(200), name)
        .input('d', sql.NVarChar(1000), input.description ?? null).input('en', sql.Bit, input.enabled).input('p', sql.Int, input.priority)
        .input('def', sql.NVarChar(sql.MAX), JSON.stringify(input.definition)).input('by', sql.NVarChar(254), c.caller.email);
      const r = before
        ? await rq().input('id', sql.UniqueIdentifier, before.id).query(`UPDATE mdm.BusinessRule SET name = @n, description = @d, enabled = @en, priority = @p,
            definition = @def, updatedBy = @by, updatedAt = SYSUTCDATETIME() OUTPUT inserted.id, inserted.name, inserted.description, inserted.enabled,
            inserted.priority, inserted.definition, inserted.updatedBy, inserted.updatedAt WHERE id = @id AND entityId = @e`)
        : await rq().query(`INSERT INTO mdm.BusinessRule (entityId, name, description, enabled, priority, definition, updatedBy)
            OUTPUT inserted.id, inserted.name, inserted.description, inserted.enabled, inserted.priority, inserted.definition, inserted.updatedBy, inserted.updatedAt
            VALUES (@e, @n, @d, @en, @p, @def, @by)`);
      const dto = rowToRule(r.recordset[0]);
      await touch(tx, c.meta.id);
      await writeLog(tx, { byEmail: c.caller.email, action: 'businessRule', modelCode: c.meta.modelCode, entityCode: c.meta.code, before: before ?? null, after: dto });
      return ok(dto);
    });
  } catch (e) {
    // The name is taken (UQ_BusinessRule_entity_name).
    if (dup(e)) return fail([fe('name', 'duplicate', 'A rule with this name already exists')]);
    throw e;
  }
});

udf.func('deleteBusinessRule', async (input: In<'deleteBusinessRule'>, ctx: SqlContext): Promise<Result<null>> => {
  const c = await context(ctx, input.modelCode, input.entityCode, 'admin');
  const before = typeof input.id === 'string' && GUID.test(input.id) ? c.meta.rules.find((r) => r.id.toLowerCase() === input.id.toLowerCase()) : undefined;
  if (!before) return unknownRule();
  return inTx(c.db, async (tx) => {
    await tx.request().input('id', sql.UniqueIdentifier, before.id).input('e', sql.UniqueIdentifier, c.meta.id)
      .query('DELETE FROM mdm.BusinessRule WHERE id = @id AND entityId = @e');
    await touch(tx, c.meta.id);
    await writeLog(tx, { byEmail: c.caller.email, action: 'businessRule', modelCode: c.meta.modelCode, entityCode: c.meta.code, before, after: null });
    return ok(null);
  });
});

const touch = (tx: sql.Transaction, entityId: string) =>
  tx.request().input('e', sql.UniqueIdentifier, entityId).query('UPDATE mdm.Entity SET rulesChangedAt = SYSUTCDATETIME() WHERE id = @e');

const BATCH = 500;

/**
 * Re-evaluates the rules over every member in code order and stores status and issues only: no values, history or outbox.
 * Error-rule failures are stored as issues too (nothing is being saved). Stops starting batches at the Function budget and returns the cursor.
 * shortcut: runs over the whole entity whatever the admin's row scope; status columns only, so nothing is exposed.
 */
udf.func('validateMembers', async (input: In<'validateMembers'>, ctx: SqlContext): Promise<Result<Out<'validateMembers'>>> => {
  const deadline = Date.now() + BUDGET_MS;
  // Before context() loads the rules: a rule saved in between then counts as changed after this run.
  const now = (await (await getPool(ctx)).request().query<{ t: Date }>('SELECT CAST(SYSUTCDATETIME() AS datetime2(3)) AS t')).recordset[0].t;
  const c = await context(ctx, input.modelCode, input.entityCode, 'admin');
  const { db, meta } = c;
  let after: string | null = typeof input.after === 'string' ? input.after : null;
  let startedAt: Date;
  if (after === null) {
    startedAt = now;
    const logged = await inTx(db, async (tx) => {
      await writeLog(tx, { byEmail: c.caller.email, action: 'validate', modelCode: meta.modelCode, entityCode: meta.code, before: null, after: { startedAt: startedAt.toISOString() } });
      return ok(null);
    });
    if (!logged.ok) return logged;
  } else {
    startedAt = new Date(String(input.startedAt));
    if (Number.isNaN(startedAt.getTime()) || startedAt > now) return fail([fe('startedAt', 'invalid', 'Continue with the startedAt of the first call')]);
  }
  const out = { checked: 0, warnings: 0, errors: 0 };
  let done = false;
  while (!done && Date.now() < deadline) {
    const rows = (await db.request().input('a', sql.NVarChar(100), after)
      .query(`SELECT TOP (${BATCH}) ${selectList(memberFields(meta))} FROM ${table(meta)} WHERE @a IS NULL OR [code] > @a ORDER BY [code]`)).recordset as Record<string, unknown>[];
    const upd = rows.map((raw) => {
      const m = toMember(meta, raw);
      const r = evaluateRules(meta.rules, { code: m.code, name: m.name, values: m.values }, meta.attributes, 'audit');
      if (r.errors.length) out.errors++;
      if (r.warnings.length) out.warnings++;
      const all = [...r.errors, ...r.warnings];
      return { c: m.code, v: m.version, s: statusOf(all), i: issuesJson(all) };
    });
    if (upd.length) {
      const stored = await inTx(db, async (tx) => {
        // The version guard leaves a member saved meanwhile alone: its own save stored a fresher outcome.
        await tx.request().input('j', sql.NVarChar(sql.MAX), JSON.stringify(upd)).query(`UPDATE t SET validationStatus = j.s, validationIssues = j.i
          FROM ${table(meta)} t JOIN OPENJSON(@j) WITH (c nvarchar(100) '$.c', v int '$.v', s nvarchar(20) '$.s', i nvarchar(4000) '$.i') j
          ON t.[code] = j.c AND t.[version] = j.v`);
        return ok(null);
      });
      if (!stored.ok) return stored; // these members are not validated, so the run must not count as finished
      after = upd[upd.length - 1].c;
      out.checked += upd.length;
    }
    done = upd.length < BATCH;
  }
  if (done) {
    await db.request().input('e', sql.UniqueIdentifier, meta.id).input('t', sql.DateTime2(3), startedAt)
      .query('UPDATE mdm.Entity SET rulesValidatedAt = @t WHERE id = @e');
  }
  return ok({ ...out, nextCursor: done ? null : after, startedAt: startedAt.toISOString() });
});
