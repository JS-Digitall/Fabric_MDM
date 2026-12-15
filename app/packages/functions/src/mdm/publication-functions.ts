// Publication Functions (phase 5b, B-26): an administrator publishes an entity's active members as a numbered
// release, appended to pub.<model>_<entity>. Fabric mirrors the table to OneLake; a Lakehouse shortcut exposes it.
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type { MdmFunctionsSchema, ReleaseDto, Result } from '@rayfin-app/shared';
import type { SqlContext } from '../db.js';
import { ident } from '../query.js';
import { context, fail, fe, inTx, ok, table } from './member-core.js';
import { emit } from './outbox.js';
import { publicationColumns, publicationTableName } from './publication.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];

const udf = new UserDataFunctions();
const MAX_NOTE = 500;
const FIXED = ['releaseNumber', 'publishedAt', 'code', 'name', 'version', 'modifiedAt', 'validationStatus'];

interface ReleaseRow { number: number; publishedBy: string; publishedAt: Date; memberCount: number; note: string | null }
const toDto = (r: ReleaseRow, model: string, entity: string): ReleaseDto => ({
  number: r.number, publishedBy: r.publishedBy, publishedAt: r.publishedAt.toISOString(), memberCount: r.memberCount, note: r.note,
  table: `pub.${model}_${entity}`,
});

udf.func('publishEntity', async (input: In<'publishEntity'>, ctx: SqlContext): Promise<Result<ReleaseDto>> => {
  const c = await context(ctx, input.modelCode, input.entityCode, 'admin');
  const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim() : null;
  if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') return fail([fe('note', 'invalid', 'Note must be text')]);
  if (note && note.length > MAX_NOTE) return fail([fe('note', 'invalid', 'Note is at most {MAX_NOTE} characters', { MAX_NOTE })]);
  const { modelCode: model, code: entity } = c.meta;
  const target = publicationTableName(model, entity);
  const cols = publicationColumns(c.meta.attributes);
  return inTx(c.db, async (tx) => {
    const rq = () => tx.request().input('m', sql.NVarChar(64), model).input('e', sql.NVarChar(64), entity);
    // Serialises publishes of one entity: the range lock covers "no release yet" too.
    const head = await rq().query<{ n: number; at: Date }>(`SELECT ISNULL(MAX(number), 0) + 1 AS n, CAST(SYSUTCDATETIME() AS datetime2(3)) AS at
      FROM mdm.Release WITH (UPDLOCK, HOLDLOCK) WHERE modelCode = @m AND entityCode = @e`);
    // Codes may contain '_', so another model/entity pair can map to the same table; the scan's range lock
    // also serialises two such pairs publishing for the first time.
    const clash = await rq().input('t', sql.NVarChar(200), `${model}_${entity}`).query<{ modelCode: string; entityCode: string }>(
      `SELECT TOP 1 modelCode, entityCode FROM mdm.Release WITH (UPDLOCK, HOLDLOCK)
       WHERE modelCode + '_' + entityCode = @t AND NOT (modelCode = @m AND entityCode = @e)`);
    if (clash.recordset.length) {
      const o = clash.recordset[0];
      return fail<ReleaseDto>([fe('entityCode', 'conflict', 'Table pub.{model}_{entity} already holds releases of {modelCode}.{entityCode}', { model, entity, modelCode: o.modelCode, entityCode: o.entityCode })]);
    }
    const { n: number, at } = head.recordset[0];
    const exists = await tx.request().input('t', sql.NVarChar(300), target).query<{ name: string }>('SELECT name FROM sys.columns WHERE object_id = OBJECT_ID(@t)');
    if (!exists.recordset.length) {
      await tx.request().query(`CREATE TABLE ${target} (
        [releaseNumber] int NOT NULL, [publishedAt] datetime2(3) NOT NULL, [code] nvarchar(100) NOT NULL, [name] nvarchar(200) NULL,
        [version] int NOT NULL, [modifiedAt] datetime2(3) NOT NULL, [validationStatus] nvarchar(20) NULL${cols.map((col) => `, ${ident(col.code)} ${col.type} NULL`).join('')},
        PRIMARY KEY ([releaseNumber], [code]))`);
    } else {
      const have = new Set(exists.recordset.map((r) => r.name.toLowerCase()));
      const missing = [{ code: 'validationStatus', type: 'nvarchar(20)' }, ...cols].filter((col) => !have.has(col.code.toLowerCase()));
      if (missing.length) await tx.request().query(`ALTER TABLE ${target} ADD ${missing.map((col) => `${ident(col.code)} ${col.type} NULL`).join(', ')}`);
    }
    const names = [...FIXED, ...cols.map((col) => col.code)].map(ident).join(', ');
    const ins = await tx.request().input('n', sql.Int, number).input('at', sql.DateTime2(3), at)
      .query(`INSERT INTO ${target} (${names}) SELECT @n, @at, [code], [name], [version], [modifiedAt], [validationStatus]${cols.map((col) => `, ${ident(col.code)}`).join('')}
              FROM ${table(c.meta)} WHERE [status] = 'active'`);
    const row: ReleaseRow = { number, publishedBy: c.caller.email, publishedAt: at, memberCount: ins.rowsAffected[0] ?? 0, note };
    await rq().input('n', sql.Int, number).input('by', sql.NVarChar(254), row.publishedBy).input('at', sql.DateTime2(3), at)
      .input('cnt', sql.Int, row.memberCount).input('note', sql.NVarChar(MAX_NOTE), note)
      .query('INSERT INTO mdm.Release (modelCode, entityCode, number, publishedBy, publishedAt, memberCount, note) VALUES (@m, @e, @n, @by, @at, @cnt, @note)');
    await emit(tx, { kind: 'release.published', modelCode: model, entityCode: entity, version: number, actorEmail: row.publishedBy });
    return ok(toDto(row, model, entity));
  });
});

udf.func('listReleases', async (input: In<'listReleases'>, ctx: SqlContext): Promise<ReleaseDto[]> => {
  const c = await context(ctx, input.modelCode, input.entityCode, 'read');
  const r = await c.db.request().input('m', sql.NVarChar(64), c.meta.modelCode).input('e', sql.NVarChar(64), c.meta.code)
    .query<ReleaseRow>(`SELECT number, publishedBy, publishedAt, memberCount, note FROM mdm.Release
            WHERE modelCode = @m AND entityCode = @e ORDER BY number DESC`);
  return r.recordset.map((x) => toDto(x, c.meta.modelCode, c.meta.code));
});
