// Publication (phase 5b, B-26): helpers for the release snapshot tables in the pub schema.
import sql from 'mssql';
import type { AttributeDto } from '@rayfin-app/shared';
import { columnType, ident, type FieldDef } from '../query.js';
import { toField, type EntityMeta } from './catalog.js';
import { refuse } from './refuse.js';

const MAX_NAME = 128;

/** `[pub].[<model>_<entity>]`; SQL Server names are at most 128 characters. */
export function publicationTableName(model: string, entity: string): string {
  ident(model);
  ident(entity);
  const name = `${model}_${entity}`;
  if (name.length > MAX_NAME) throw refuse(`Publication table name too long: ${name}`);
  return `[pub].[${name}]`;
}

/** Published attribute columns: non-sensitive, in display order (ties by code). */
export function publicationColumns(attrs: AttributeDto[]): { code: string; type: string }[] {
  return [...attrs]
    .filter((a) => !a.isSensitive)
    .sort((a, b) => a.displayOrder - b.displayOrder || a.code.localeCompare(b.code))
    .map((a) => ({ code: a.code, type: columnType(toField(a)) }));
}

/**
 * Who else already holds releases in pub.<model>_<code>, as `model.code` (entity) or `hierarchy model.code`; null = nobody.
 * Codes may contain '_', so another model/entity or model/hierarchy pair can map to the same table; the scans' range locks
 * also serialise two such pairs publishing for the first time.
 */
export async function tableHolder(tx: sql.Transaction, model: string, code: string, own: 'entity' | 'hierarchy'): Promise<string | null> {
  for (const [kind, from, col] of [['entity', 'mdm.Release', 'entityCode'], ['hierarchy', 'mdm.HierarchyRelease', 'hierarchyCode']] as const) {
    const r = await tx.request().input('m', sql.NVarChar(64), model).input('c', sql.NVarChar(64), code).input('t', sql.NVarChar(200), `${model}_${code}`)
      .query<{ m: string; c: string }>(`SELECT TOP 1 modelCode AS m, ${col} AS c FROM ${from} WITH (UPDLOCK, HOLDLOCK)
        WHERE modelCode + '_' + ${col} = @t${kind === own ? ` AND NOT (modelCode = @m AND ${col} = @c)` : ''}`);
    if (r.recordset.length) return `${kind === 'hierarchy' ? 'hierarchy ' : ''}${r.recordset[0].m}.${r.recordset[0].c}`;
  }
  return null;
}

/** Whether this entity's releases have a column for the attribute. Another model/entity pair can map to the same table name; only a table this entity published is ours. */
export async function hasPublishedColumn(tx: sql.Transaction, meta: EntityMeta, code: string): Promise<boolean> {
  const r = await tx.request().input('t', sql.NVarChar(300), publicationTableName(meta.modelCode, meta.code)).input('c', sql.NVarChar(64), code)
    .input('m', sql.NVarChar(64), meta.modelCode).input('e', sql.NVarChar(64), meta.code)
    .query(`SELECT 1 AS x FROM sys.columns WHERE object_id = OBJECT_ID(@t) AND name = @c
      AND EXISTS (SELECT 1 FROM mdm.Release WHERE modelCode = @m AND entityCode = @e)`);
  return r.recordset.length > 0;
}

/** Every publish locks mdm.Release before anything it publishes: this waits for the running ones and holds back new ones until the transaction ends. */
export async function lockReleases(tx: sql.Transaction): Promise<void> {
  await tx.request().query('SELECT TOP 1 1 AS x FROM mdm.Release WITH (TABLOCKX, HOLDLOCK)');
}

/** The entity's sensitive attributes (lower-case codes), read now: a publish asks after its release lock, because its metadata may be older. */
export async function sensitiveNow(tx: sql.Transaction, modelCode: string, entityCode: string): Promise<Set<string>> {
  const r = await tx.request().input('m', sql.NVarChar(64), modelCode).input('e', sql.NVarChar(64), entityCode)
    .query<{ code: string }>(`SELECT a.code FROM mdm.Attribute a JOIN mdm.Entity e ON e.id = a.entityId JOIN mdm.Model m ON m.id = e.modelId
      WHERE m.code = @m AND e.code = @e AND a.isSensitive = 1`);
  return new Set(r.recordset.map((x) => x.code.toLowerCase()));
}

/**
 * Removes an attribute's values from every release, for good: its column in the entity's table, and the parents of this entity's rows
 * in the published `hierarchies` that step over it. Needs `lockReleases` first. True when something was cleared.
 */
export async function blankPublished(tx: sql.Transaction, meta: EntityMeta, f: FieldDef, hierarchies: { modelCode: string; code: string }[]): Promise<boolean> {
  let cleared = await hasPublishedColumn(tx, meta, f.code);
  if (cleared) {
    // Dropping the column takes the same time for one release or fifty; an UPDATE would rewrite every row.
    const pub = publicationTableName(meta.modelCode, meta.code);
    await tx.request().batch(`ALTER TABLE ${pub} DROP COLUMN ${ident(f.code)};`);
    await tx.request().batch(`ALTER TABLE ${pub} ADD ${ident(f.code)} ${columnType(f)} NULL;`);
  }
  for (const h of hierarchies) {
    const published = await tx.request().input('m', sql.NVarChar(64), h.modelCode).input('h', sql.NVarChar(64), h.code)
      .query('SELECT TOP 1 1 AS x FROM mdm.HierarchyRelease WHERE modelCode = @m AND hierarchyCode = @h');
    if (!published.recordset.length) continue;
    const r = await tx.request().input('m', sql.NVarChar(64), meta.modelCode).input('e', sql.NVarChar(64), meta.code)
      .query(`UPDATE ${publicationTableName(h.modelCode, h.code)} SET parentLevel = NULL, parentCode = NULL
        WHERE modelCode = @m AND entityCode = @e AND parentCode IS NOT NULL`);
    if (r.rowsAffected[0]) cleared = true;
  }
  return cleared;
}
