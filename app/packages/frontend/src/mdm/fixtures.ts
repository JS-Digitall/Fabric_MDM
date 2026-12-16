import type { AttributeDto, CatalogDto, ChangeRequestSummary, EntityDto, MemberRow, MemberValue } from '@rayfin-app/shared';

const attr = (x: Partial<AttributeDto> & Pick<AttributeDto, 'code' | 'dataType'>): AttributeDto => ({
  name: x.code, length: null, precision: null, scale: null, mandatory: false, defaultValue: null, displayOrder: 0,
  displayWidth: null, description: null, reference: null, isSensitive: false, access: 'write', filterable: true, ...x,
});

const entity = (x: Partial<EntityDto> & Pick<EntityDto, 'code'>): EntityDto => ({
  name: x.code, description: null, isReference: false, editMode: 'direct', scopeAttrs: [null, null, null],
  attributes: [], canAdmin: true, canWrite: true, canSubmit: false, canApprove: false, owners: [], duplicateRules: [], ...x,
});

/** Test catalog: model crm with Region (reference) and Customer. */
export function catalogFixture(admin = true): CatalogDto {
  return {
    caller: { email: admin ? 'admin@example.com' : 'reader@example.com', canCreateModels: admin, assignments: [
      { id: 'g1', userEmail: 'admin@example.com', role: 'steward', modelCode: 'crm', entityCode: 'Customer', scopes: ['EMEA', null, 'Retail'],
        grantedBy: 'owner@example.com', grantedAt: '2026-01-01T00:00:00.000Z', inherited: false },
      { id: 'g2', userEmail: 'admin@example.com', role: 'readonly', modelCode: null, entityCode: null, scopes: [null, null, null],
        grantedBy: null, grantedAt: null, inherited: false },
    ] },
    models: [{
      code: 'crm', name: 'CRM', description: null, canAdmin: admin, owners: [], hierarchies: [], lock: null,
      entities: [
        entity({ code: 'Region', isReference: true, canAdmin: admin, canWrite: admin }),
        entity({
          code: 'Customer', canAdmin: admin, canWrite: admin,
          attributes: [
            attr({ code: 'region', dataType: 'reference', mandatory: true, displayOrder: 1, reference: { modelCode: 'crm', entityCode: 'Region' } }),
            attr({ code: 'revenue', name: 'Revenue', dataType: 'decimal', precision: 38, scale: 4, displayOrder: 2 }),
            attr({ code: 'segment', name: 'Segment', dataType: 'text', length: 20, defaultValue: 'SMB', displayOrder: 3 }),
            attr({ code: 'founded', name: 'Founded', dataType: 'date', displayOrder: 4 }),
          ],
        }),
      ],
    }],
  };
}

/** A Customer member row; `values` overrides the defaults. */
export function memberFixture(code: string, x: Partial<MemberRow> = {}, values: Record<string, MemberValue> = {}): MemberRow {
  return {
    id: `id-${code}`, code, name: `Name ${code}`, status: 'active', version: 1, modifiedBy: 'admin@example.com',
    modifiedAt: '2026-01-02T03:04:05.000Z', masked: [], validationStatus: 'notValidated', validationIssues: [], ...x,
    values: { region: 'EMEA', revenue: '10.0000', segment: 'SMB', founded: null, ...values },
  };
}

/** A pending Customer update request by ann@. */
export const requestFixture = (id: string, x: Partial<ChangeRequestSummary> = {}): ChangeRequestSummary => ({
  id, modelCode: 'crm', entityCode: 'Customer', code: `C-${id}`, kind: 'update', state: 'pending', revision: 1,
  requestedBy: 'ann@example.com', requestedAt: '2026-01-02T03:04:05.000Z', updatedAt: '2026-01-02T03:04:05.000Z',
  decidedBy: null, decidedAt: null, channel: 'ui', batchId: null, stale: false, restoredFrom: null, ...x,
});

/** Test catalog for hierarchies: model pim with Product → Category (whose parent is a Category) and Brand in model crm. */
export function hierarchyCatalogFixture(admin = true): CatalogDto {
  const c = catalogFixture(admin);
  c.models.push({
    code: 'pim', name: 'PIM', description: null, canAdmin: admin, owners: [], lock: null,
    hierarchies: [{ code: 'ProductTree', name: 'Product tree', description: null, leaf: { modelCode: 'pim', entityCode: 'Product' },
      steps: [{ attributeCode: 'category' }, { attributeCode: 'parent' }], updatedBy: 'admin@example.com', updatedAt: '2026-12-15T00:00:00.000Z' }],
    entities: [
      entity({ code: 'Product', canAdmin: admin, attributes: [
        attr({ code: 'category', name: 'Category', dataType: 'reference', displayOrder: 1, reference: { modelCode: 'pim', entityCode: 'Category' } }),
        attr({ code: 'region', name: 'Region', dataType: 'reference', displayOrder: 2, reference: { modelCode: 'crm', entityCode: 'Region' } }),
        attr({ code: 'weight', name: 'Weight', dataType: 'decimal', displayOrder: 3 }),
      ] }),
      entity({ code: 'Category', canAdmin: admin, attributes: [
        attr({ code: 'parent', name: 'Parent', dataType: 'reference', displayOrder: 1, reference: { modelCode: 'pim', entityCode: 'Category' } }),
      ] }),
    ],
  });
  return c;
}

/** catalogFixture with model crm locked by boss@; with `canAdmin` false the caller still writes Customer but is held off by the lock. */
export function lockedCatalogFixture(canAdmin: boolean): CatalogDto {
  const c = catalogFixture();
  Object.assign(c.models[0], { canAdmin, lock: { by: 'boss@example.com', at: '2026-12-16T09:00:00.000Z', note: 'Month-end close' } });
  return c;
}
