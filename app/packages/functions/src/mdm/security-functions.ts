// Security Functions: role assignments, field rules, scope lookup and the change log.
// Every Function checks admin reach (authz.canManage) on its target before anything else; every
// write logs before/after in the same transaction.
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type {
  AccessGrant, FieldAccess, FieldError, FieldRule, GrantInput, MdmFunctionsSchema, Result, Role, SecurityLogEntry,
} from '@rayfin-app/shared';
import { getPool, loadCaller, type SqlContext } from '../db.js';
import { ident, schemaIdent } from '../query.js';
import { adminReach, callerIdentity, canManage, defaultAccess, type AdminReach } from './authz.js';
import { loadEntity, loadRules, type EntityMeta } from './catalog.js';
import { writeLog } from './security-log.js';
import { refuse } from './refuse.js';
import { fe } from './errors.js';
import { isDeadlock, RETRY, rollbackQuietly } from './member-core.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];

const udf = new UserDataFunctions();
const EMAIL = /^[^@\s]+@[^@\s]+$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLES: Role[] = ['administrator', 'steward', 'requestor', 'approver', 'readonly'];
const ACCESS = new Set<FieldAccess>(['none', 'read', 'write']);
const LOG_PAGE = 50;
const MAX_SCOPE_VALUES = 1000;

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = <T>(errors: FieldError[]): Result<T> => ({ ok: false, errors });

/** Thrown inside a transaction to roll back and return field errors. */
class Refusal extends Error {
  constructor(readonly errors: FieldError[]) { super('refused'); }
}

async function inTx<T>(db: sql.ConnectionPool, fn: (tx: sql.Transaction) => Promise<Result<T>>): Promise<Result<T>> {
  const tx = new sql.Transaction(db);
  await tx.begin();
  try {
    const r = await fn(tx);
    await tx.commit();
    return r;
  } catch (e) {
    await rollbackQuietly(tx);
    if (e instanceof Refusal) return fail(e.errors);
    if (isDeadlock(e)) return fail(RETRY());
    throw e;
  }
}

const codeOrNull = (x: unknown): string | null => (x === null || x === undefined ? null : String(x));

/** Pool, caller email and admin reach; each Function then checks reach on its target with requireManage. */
async function begin(ctx: SqlContext) {
  const db = await getPool(ctx);
  const caller = await loadCaller(db, callerIdentity(ctx));
  return { db, email: caller.email, reach: adminReach(caller) };
}

function requireManage(reach: AdminReach, model: string | null, entity: string | null): void {
  if (!canManage(reach, model, entity)) throw refuse(`Forbidden: admin on ${model === null ? 'everything' : model}${entity === null ? '' : `.${entity}`}`);
}

interface Row {
  id: string; userEmail: string; role: Role; modelCode: string | null; entityCode: string | null;
  scope1: string | null; scope2: string | null; scope3: string | null; grantedBy: string | null; grantedAt: Date | null;
}
const ROW = 'id, userEmail, role, modelCode, entityCode, scope1, scope2, scope3, grantedBy, grantedAt';
const INSERTED = ROW.split(', ').map((c) => `inserted.${c}`).join(', ');

const toGrant = (r: Row, inherited = false): AccessGrant => ({
  id: r.id, userEmail: r.userEmail, role: r.role, modelCode: r.modelCode, entityCode: r.entityCode,
  scopes: [r.scope1, r.scope2, r.scope3], grantedBy: r.grantedBy, grantedAt: r.grantedAt?.toISOString() ?? null, inherited,
});
/** Log snapshot of an assignment (JSON.stringify drops the undefined flag). */
const snapshot = (r: Row) => ({ ...toGrant(r), inherited: undefined });

/** Validated, canonical grant (stored codes, normalized email), or field errors. */
async function checkGrant(tx: sql.Transaction, input: GrantInput, excludeId: string | null): Promise<Omit<Row, 'id' | 'grantedBy' | 'grantedAt'>> {
  const errors: FieldError[] = [];
  const email = typeof input.userEmail === 'string' ? input.userEmail.trim().toLowerCase() : '';
  if (!EMAIL.test(email) || email.length > 254) errors.push(fe('userEmail', 'invalid', 'Enter an email address'));
  if (!ROLES.includes(input.role)) errors.push(fe('role', 'invalid', 'Unknown role'));
  const modelIn = codeOrNull(input.modelCode), entityIn = codeOrNull(input.entityCode);
  let modelCode: string | null = null;
  let meta: EntityMeta | null = null;
  if (entityIn !== null && modelIn === null) errors.push(fe('entityCode', 'invalid', 'An entity needs its model'));
  else if (entityIn !== null) {
    meta = await loadEntity(tx, modelIn!, entityIn);
    if (!meta) errors.push(fe('entityCode', 'invalid', 'Entity {modelIn}.{entityIn} does not exist', { modelIn, entityIn }));
    modelCode = meta?.modelCode ?? null;
  } else if (modelIn !== null) {
    modelCode = (await tx.request().input('m', sql.NVarChar(64), modelIn).query<{ code: string }>('SELECT code FROM mdm.Model WHERE code = @m')).recordset[0]?.code ?? null;
    if (!modelCode) errors.push(fe('modelCode', 'invalid', 'Model {modelIn} does not exist', { modelIn }));
  }
  const raw: unknown[] = Array.isArray(input.scopes) && input.scopes.length === 3 ? input.scopes : [undefined, undefined, undefined];
  const scopes: (string | null)[] = [null, null, null];
  for (const [i, v] of raw.entries()) {
    const field = `scope${i + 1}`;
    if (v === null || (typeof v === 'string' && !v.trim())) continue;
    if (typeof v !== 'string') { errors.push(fe(field, 'invalid', 'Scope values are codes')); continue; }
    if (v.trim().length > 100) { errors.push(fe(field, 'tooLong', 'At most 100 characters')); continue; }
    scopes[i] = v.trim();
    if (modelIn === null && entityIn === null) { errors.push(fe(field, 'invalid', 'A global grant has no scope')); continue; }
    if (entityIn === null) continue; // model-wide: dimensions differ per entity, so accepted as typed
    if (!meta) continue;
    const ref = meta.attributes.find((a) => meta.scopeAttrs[i] !== null && a.code.toLowerCase() === meta.scopeAttrs[i]!.toLowerCase())?.reference;
    if (!ref) { errors.push(fe(field, 'invalid', '{code} has no scope dimension {p}', { code: meta.code, p: i + 1 })); continue; }
    const hit = await tx.request().input('c', sql.NVarChar(100), scopes[i])
      .query<{ code: string }>(`SELECT code FROM ${schemaIdent(ref.modelCode)}.${ident(ref.entityCode)} WHERE code = @c AND status <> 'retired'`);
    if (hit.recordset[0]) scopes[i] = hit.recordset[0].code;
    else errors.push(fe(field, 'reference', 'No active {entityCode} with code {p}', { entityCode: ref.entityCode, p: scopes[i] }));
  }
  if (errors.length) throw new Refusal(errors);
  const row = { userEmail: email, role: input.role, modelCode, entityCode: meta?.code ?? null, scope1: scopes[0], scope2: scopes[1], scope3: scopes[2] };
  // NULLs compare equal here, as in the CLI's --grant.
  const dup = await tx.request().input('e', sql.NVarChar(254), row.userEmail).input('r', sql.NVarChar(20), row.role)
    .input('m', sql.NVarChar(64), row.modelCode).input('n', sql.NVarChar(64), row.entityCode)
    .input('s1', sql.NVarChar(100), row.scope1).input('s2', sql.NVarChar(100), row.scope2).input('s3', sql.NVarChar(100), row.scope3)
    .input('x', sql.UniqueIdentifier, excludeId)
    .query(`SELECT TOP (1) 1 AS x FROM mdm.RoleAssignment WITH (UPDLOCK, HOLDLOCK)
            WHERE userEmail = @e AND role = @r AND ISNULL(modelCode, '') = ISNULL(@m, '') AND ISNULL(entityCode, '') = ISNULL(@n, '')
              AND ISNULL(scope1, '') = ISNULL(@s1, '') AND ISNULL(scope2, '') = ISNULL(@s2, '') AND ISNULL(scope3, '') = ISNULL(@s3, '')
              AND (@x IS NULL OR id <> @x)`);
  if (dup.recordset.length) throw new Refusal([fe(null, 'duplicate', 'This person already has exactly this access')]);
  return row;
}

/** The assignment `id`, locked, after checking the caller may manage it. */
async function lockRow(tx: sql.Transaction, reach: AdminReach, id: unknown): Promise<Row> {
  if (!reach.global && !reach.models.size && !reach.entities.size) throw refuse('Forbidden: not an administrator');
  if (typeof id !== 'string' || !GUID.test(id)) throw new Refusal([fe('id', 'invalid', 'Assignment does not exist')]);
  const r = await tx.request().input('id', sql.UniqueIdentifier, id)
    .query<Row>(`SELECT ${ROW} FROM mdm.RoleAssignment WITH (UPDLOCK, HOLDLOCK) WHERE id = @id`);
  const row = r.recordset[0];
  // Out of reach answers like unknown: no existence oracle.
  if (!row || !canManage(reach, row.modelCode, row.entityCode)) throw new Refusal([fe('id', 'invalid', 'Assignment does not exist')]);
  return row;
}

/** Last-admin guard for removing `row`'s administrator rights (revoke, or an update that moves them). */
async function guardLastAdmin(tx: sql.Transaction, reach: AdminReach, row: Row): Promise<void> {
  if (row.role !== 'administrator' || row.entityCode !== null) return;
  if (row.modelCode !== null && reach.global) return; // a global admin may remove a model's last admin deliberately
  const n = (await tx.request().input('id', sql.UniqueIdentifier, row.id).input('m', sql.NVarChar(64), row.modelCode)
    .query<{ n: number }>(`SELECT COUNT(*) AS n FROM mdm.RoleAssignment WITH (UPDLOCK, HOLDLOCK)
      WHERE role = 'administrator' AND entityCode IS NULL AND id <> @id
        AND ((@m IS NULL AND modelCode IS NULL) OR modelCode = @m)`)).recordset[0].n;
  if (n > 0) return;
  const which = row.modelCode === null ? 'The app needs at least one global administrator' : `Model ${row.modelCode} needs at least one administrator`;
  throw new Refusal([fe(null, 'lastAdmin', '{which} — grant another administrator first', { which })]);
}

const sameCode = (a: string | null, b: string | null) => (a ?? '').toLowerCase() === (b ?? '').toLowerCase();

udf.func('listAccess', async (input: In<'listAccess'>, ctx: SqlContext): Promise<AccessGrant[]> => {
  const model = codeOrNull(input.modelCode), entity = model === null ? null : codeOrNull(input.entityCode);
  const { db, reach } = await begin(ctx);
  requireManage(reach, model, entity);
  const r = await db.request().input('m', sql.NVarChar(64), model).input('e', sql.NVarChar(64), entity)
    .query<Row>(`SELECT ${ROW} FROM mdm.RoleAssignment
      WHERE (modelCode IS NULL AND entityCode IS NULL)
         OR (@m IS NOT NULL AND modelCode = @m AND entityCode IS NULL)
         OR (@e IS NOT NULL AND modelCode = @m AND entityCode = @e)
      ORDER BY CASE WHEN modelCode IS NULL THEN 0 WHEN entityCode IS NULL THEN 1 ELSE 2 END, userEmail, role`);
  return r.recordset.map((x) => toGrant(x, !(sameCode(x.modelCode, model) && sameCode(x.entityCode, entity))));
}, []);

udf.func('grantAccess', async (input: In<'grantAccess'>, ctx: SqlContext): Promise<Result<AccessGrant>> => {
  const { db, email, reach } = await begin(ctx);
  requireManage(reach, codeOrNull(input.modelCode), input.modelCode == null ? null : codeOrNull(input.entityCode));
  return inTx(db, async (tx) => {
    const g = await checkGrant(tx, input, null);
    const r = await tx.request().input('e', sql.NVarChar(254), g.userEmail).input('r', sql.NVarChar(20), g.role)
      .input('m', sql.NVarChar(64), g.modelCode).input('n', sql.NVarChar(64), g.entityCode)
      .input('s1', sql.NVarChar(100), g.scope1).input('s2', sql.NVarChar(100), g.scope2).input('s3', sql.NVarChar(100), g.scope3)
      .input('by', sql.NVarChar(254), email)
      .query<Row>(`INSERT INTO mdm.RoleAssignment (userEmail, role, modelCode, entityCode, scope1, scope2, scope3, grantedBy, grantedAt)
        OUTPUT ${INSERTED}
        VALUES (@e, @r, @m, @n, @s1, @s2, @s3, @by, SYSUTCDATETIME())`);
    const row = r.recordset[0];
    await writeLog(tx, { byEmail: email, action: 'grant', modelCode: row.modelCode, entityCode: row.entityCode, before: null, after: snapshot(row) });
    return ok(toGrant(row));
  });
}, []);

udf.func('updateAccess', async (input: In<'updateAccess'>, ctx: SqlContext): Promise<Result<AccessGrant>> => {
  const { db, email, reach } = await begin(ctx);
  requireManage(reach, codeOrNull(input.modelCode), input.modelCode == null ? null : codeOrNull(input.entityCode));
  return inTx(db, async (tx) => {
    const old = await lockRow(tx, reach, input.id);
    const g = await checkGrant(tx, input, old.id);
    if (g.role !== old.role || !sameCode(g.modelCode, old.modelCode) || !sameCode(g.entityCode, old.entityCode)) await guardLastAdmin(tx, reach, old);
    const r = await tx.request().input('id', sql.UniqueIdentifier, old.id)
      .input('e', sql.NVarChar(254), g.userEmail).input('r', sql.NVarChar(20), g.role)
      .input('m', sql.NVarChar(64), g.modelCode).input('n', sql.NVarChar(64), g.entityCode)
      .input('s1', sql.NVarChar(100), g.scope1).input('s2', sql.NVarChar(100), g.scope2).input('s3', sql.NVarChar(100), g.scope3)
      .input('by', sql.NVarChar(254), email)
      .query<Row>(`UPDATE mdm.RoleAssignment SET userId = CASE WHEN userEmail = @e THEN userId END, userEmail = @e, role = @r, modelCode = @m, entityCode = @n,
          scope1 = @s1, scope2 = @s2, scope3 = @s3, grantedBy = @by, grantedAt = SYSUTCDATETIME()
        OUTPUT ${INSERTED}
        WHERE id = @id`);
    const row = r.recordset[0];
    await writeLog(tx, { byEmail: email, action: 'update', modelCode: row.modelCode, entityCode: row.entityCode, before: snapshot(old), after: snapshot(row) });
    // A move out of a model is that model's history too.
    if (!sameCode(old.modelCode, row.modelCode)) {
      await writeLog(tx, { byEmail: email, action: 'update', modelCode: old.modelCode, entityCode: old.entityCode, before: snapshot(old), after: snapshot(row) });
    }
    return ok(toGrant(row));
  });
}, []);

udf.func('revokeAccess', async (input: In<'revokeAccess'>, ctx: SqlContext): Promise<Result<null>> => {
  const { db, email, reach } = await begin(ctx);
  return inTx(db, async (tx) => {
    const old = await lockRow(tx, reach, input.id);
    await guardLastAdmin(tx, reach, old);
    await tx.request().input('id', sql.UniqueIdentifier, old.id).query('DELETE FROM mdm.RoleAssignment WHERE id = @id');
    await writeLog(tx, { byEmail: email, action: 'revoke', modelCode: old.modelCode, entityCode: old.entityCode, before: snapshot(old), after: null });
    return ok(null);
  });
}, []);

/** The entity, after checking the caller may manage it; throws when it doesn't exist. */
async function managedEntity(ctx: SqlContext, model: unknown, entity: unknown) {
  const { db, email, reach } = await begin(ctx);
  requireManage(reach, String(model), String(entity));
  const meta = await loadEntity(db, String(model), String(entity));
  if (!meta) throw refuse(`Unknown entity ${model}.${entity}`);
  return { db, email, meta };
}

udf.func('listScopeValues', async (input: In<'listScopeValues'>, ctx: SqlContext): Promise<{ code: string; name: string | null }[]> => {
  const { db, meta } = await managedEntity(ctx, input.modelCode, input.entityCode);
  if (![1, 2, 3].includes(input.dimension)) throw refuse('dimension must be 1, 2 or 3');
  const scopeAttr = meta.scopeAttrs[input.dimension - 1];
  const ref = meta.attributes.find((a) => scopeAttr !== null && a.code.toLowerCase() === scopeAttr.toLowerCase())?.reference;
  if (!ref) return [];
  // Codes and names only: the dimension entity may sit in a model the caller can't read.
  const r = await db.request().query<{ code: string; name: string | null }>(
    `SELECT TOP (${MAX_SCOPE_VALUES}) code, name FROM ${schemaIdent(ref.modelCode)}.${ident(ref.entityCode)} WHERE status <> 'retired' ORDER BY code`);
  return r.recordset;
}, []);

const isScopeAttr = (meta: EntityMeta, code: string) => meta.scopeAttrs.some((s) => s !== null && s.toLowerCase() === code.toLowerCase());

udf.func('getFieldAccess', async (input: In<'getFieldAccess'>, ctx: SqlContext): Promise<FieldRule[]> => {
  const { db, meta } = await managedEntity(ctx, input.modelCode, input.entityCode);
  const rules = await loadRules(db, meta.modelCode, meta.code);
  return meta.attributes.filter((a) => !isScopeAttr(meta, a.code)).flatMap((a) => ROLES.map((role): FieldRule => {
    const rule = rules.find((r) => r.role === role && r.attributeCode.toLowerCase() === a.code.toLowerCase());
    return { attributeCode: a.code, role, access: rule?.access ?? defaultAccess(role, a.isSensitive), isDefault: !rule };
  }));
}, []);

udf.func('setFieldAccess', async (input: In<'setFieldAccess'>, ctx: SqlContext): Promise<Result<FieldRule>> => {
  const { db, email, meta } = await managedEntity(ctx, input.modelCode, input.entityCode);
  const attr = meta.attributes.find((a) => a.code.toLowerCase() === String(input.attributeCode).toLowerCase());
  const errors: FieldError[] = [];
  if (!attr) errors.push(fe('attributeCode', 'invalid', 'Attribute does not exist'));
  // Scope dimensions stay readable: a hidden scope value would still leak through scope errors.
  else if (isScopeAttr(meta, attr.code)) errors.push(fe('attributeCode', 'invalid', 'A scope dimension has no field rules'));
  if (!ROLES.includes(input.role)) errors.push(fe('role', 'invalid', 'Unknown role'));
  const access = input.access ?? null;
  if (access !== null && !ACCESS.has(access)) errors.push(fe('access', 'invalid', 'Access is none, read or write'));
  else if (access === 'write' && ROLES.includes(input.role) && defaultAccess(input.role, false) !== 'write') {
    errors.push(fe('access', 'invalid', `A {role} can't write`, { role: input.role }));
  }
  if (errors.length || !attr) return fail(errors);
  return inTx(db, async (tx) => {
    const id = (await tx.request().input('e', sql.UniqueIdentifier, meta.id).input('c', sql.NVarChar(64), attr.code)
      .query<{ id: string }>('SELECT id FROM mdm.Attribute WHERE entityId = @e AND code = @c')).recordset[0].id;
    const rq = () => tx.request().input('a', sql.UniqueIdentifier, id).input('r', sql.NVarChar(20), input.role);
    const before = (await rq().query<{ access: FieldAccess }>(
      'SELECT access FROM mdm.AttributePermission WITH (UPDLOCK, HOLDLOCK) WHERE attributeId = @a AND role = @r')).recordset[0]?.access ?? null;
    await rq().query('DELETE FROM mdm.AttributePermission WHERE attributeId = @a AND role = @r');
    if (access !== null) await rq().input('x', sql.NVarChar(5), access).query('INSERT INTO mdm.AttributePermission (attributeId, role, access) VALUES (@a, @r, @x)');
    await writeLog(tx, { byEmail: email, action: 'fieldAccess', modelCode: meta.modelCode, entityCode: meta.code,
      before: { attributeCode: attr.code, role: input.role, access: before }, after: { attributeCode: attr.code, role: input.role, access } });
    return ok({ attributeCode: attr.code, role: input.role, access: access ?? defaultAccess(input.role, attr.isSensitive), isDefault: access === null });
  });
}, []);

udf.func('getSecurityLog', async (input: In<'getSecurityLog'>, ctx: SqlContext): Promise<{ entries: SecurityLogEntry[]; next: number | null }> => {
  const model = codeOrNull(input.modelCode);
  const { db, reach } = await begin(ctx);
  requireManage(reach, model, null);
  const after = Number.isSafeInteger(input.after) ? input.after! : null;
  const r = await db.request().input('m', sql.NVarChar(64), model).input('after', sql.BigInt, after)
    .query<{ id: string | number; at: Date; byEmail: string; action: SecurityLogEntry['action']; modelCode: string | null; entityCode: string | null; before: string | null; after: string | null }>(
      `SELECT TOP (${LOG_PAGE + 1}) id, at, byEmail, action, modelCode, entityCode, [before], [after] FROM mdm.SecurityLog
       WHERE (@m IS NULL OR modelCode = @m) AND (@after IS NULL OR id < @after) ORDER BY id DESC`);
  const entries = r.recordset.slice(0, LOG_PAGE).map((x) => ({
    ...x, id: Number(x.id), at: x.at.toISOString(),
    before: x.before === null ? null : JSON.parse(x.before), after: x.after === null ? null : JSON.parse(x.after),
  }));
  return { entries, next: r.recordset.length > LOG_PAGE ? entries[entries.length - 1].id : null };
}, []);
