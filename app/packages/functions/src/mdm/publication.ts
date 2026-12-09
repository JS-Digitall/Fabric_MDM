// Publication (phase 5b, B-26): pure helpers for the release snapshot tables in the pub schema.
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
