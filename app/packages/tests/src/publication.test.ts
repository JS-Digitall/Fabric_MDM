import { describe, expect, test } from 'vitest';
import type { AttributeDto } from '@rayfin-app/shared';
import { publicationColumns, publicationTableName } from '../../functions/src/mdm/publication.js';

const attr = (x: Partial<AttributeDto> & Pick<AttributeDto, 'code' | 'dataType'>): AttributeDto => ({
  name: x.code, mandatory: false, defaultValue: null, displayOrder: 0, displayWidth: null, description: null, reference: null,
  isSensitive: false, access: 'write', filterable: true, ...x,
});

describe('publicationTableName', () => {
  test('is model_entity in the pub schema', () => {
    expect(publicationTableName('CRM', 'Customer')).toBe('[pub].[CRM_Customer]');
  });
  test('throws when the name is longer than 128 characters', () => {
    expect(() => publicationTableName('M'.repeat(64), 'E'.repeat(64))).toThrow(/too long/);
  });
  test('rejects codes that are not identifiers', () => {
    expect(() => publicationTableName('CRM', 'Cust]omer')).toThrow(/Invalid identifier/);
  });
});

describe('publicationColumns', () => {
  test('non-sensitive attributes in display order with their column types', () => {
    const cols = publicationColumns([
      attr({ code: 'credit', dataType: 'decimal', precision: 38, scale: 10, displayOrder: 3 }),
      attr({ code: 'vat', dataType: 'text', length: 20, isSensitive: true, displayOrder: 1 }),
      attr({ code: 'city', dataType: 'text', length: 50, displayOrder: 2 }),
      attr({ code: 'region', dataType: 'reference', reference: { modelCode: 'CRM', entityCode: 'Region' }, displayOrder: 1 }),
    ]);
    expect(cols).toEqual([
      { code: 'region', type: 'nvarchar(100)' },
      { code: 'city', type: 'nvarchar(50)' },
      { code: 'credit', type: 'decimal(38,10)' },
    ]);
  });
});
