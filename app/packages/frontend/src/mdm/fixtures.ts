import type { AttributeDto, CatalogDto, EntityDto } from '@rayfin-app/shared';

const attr = (x: Partial<AttributeDto> & Pick<AttributeDto, 'code' | 'dataType'>): AttributeDto => ({
  name: x.code, length: null, precision: null, scale: null, mandatory: false, defaultValue: null, displayOrder: 0,
  displayWidth: null, description: null, reference: null, ...x,
});

const entity = (x: Partial<EntityDto> & Pick<EntityDto, 'code'>): EntityDto => ({
  name: x.code, description: null, isReference: false, editMode: 'direct', scopeAttrs: [null, null, null],
  attributes: [], canAdmin: true, canWrite: true, ...x,
});

/** Test catalog: model crm with Region (reference) and Customer. */
export function catalogFixture(admin = true): CatalogDto {
  return {
    caller: { email: admin ? 'admin@example.com' : 'reader@example.com', canCreateModels: admin },
    models: [{
      code: 'crm', name: 'CRM', description: null, canAdmin: admin,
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
