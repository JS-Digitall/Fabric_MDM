// Business rule Functions (E9): administrators keep the rules of an entity; every save and delete marks
// mdm.Entity.rulesChangedAt so "validate all" can tell its stored issues are out of date.
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type { BusinessRuleDto, FieldError, MdmFunctionsSchema, Result } from '@rayfin-app/shared';
import type { SqlContext } from '../db.js';
import { rowToRule } from './catalog.js';
import { context, fail, fe, inTx, ok } from './member-core.js';
import { checkDefinition } from './rules.js';
import { writeLog } from './security-log.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];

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
