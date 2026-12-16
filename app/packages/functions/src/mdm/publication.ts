// Publication (phase 5b, B-26): helpers for the release snapshot tables in the pub schema.
import sql from 'mssql';
import type { AttributeDto } from '@rayfin-app/shared';
import { columnType, ident } from '../query.js';
import { toField } from './catalog.js';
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
