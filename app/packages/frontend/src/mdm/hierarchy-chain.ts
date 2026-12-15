import type { CatalogDto, HierarchyDefinition } from '@rayfin-app/shared';

export const findEntity = (catalog: CatalogDto, modelCode: string, entityCode: string) =>
  catalog.models.find((m) => m.code === modelCode)?.entities.find((e) => e.code === entityCode);

/**
 * The entity at each level, bottom up (undefined where the catalog does not show it), and the preview line
 * such as "Product → Category → Category (recursive)".
 */
export function chain(catalog: CatalogDto, d: HierarchyDefinition) {
  let cur = findEntity(catalog, d.leaf.modelCode, d.leaf.entityCode);
  let ref = d.leaf;
  const entities = [cur];
  const names = [cur?.name ?? d.leaf.entityCode];
  let recursive = false;
  for (const s of d.steps) {
    const to = cur?.attributes.find((a) => a.code === s.attributeCode)?.reference ?? null;
    recursive = !!to && to.modelCode === ref.modelCode && to.entityCode === ref.entityCode;
    cur = to ? findEntity(catalog, to.modelCode, to.entityCode) : undefined;
    if (to) ref = to;
    entities.push(cur);
    names.push(`${cur?.name ?? to?.entityCode ?? s.attributeCode}${recursive ? ' (recursive)' : ''}`);
  }
  return { entities, preview: names.join(' → '), recursive };
}
