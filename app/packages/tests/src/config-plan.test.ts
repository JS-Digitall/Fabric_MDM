import { describe, expect, test } from 'vitest';
import type { BusinessRuleDto, CatalogDto, EntityDto, FieldRule, Role } from '@rayfin-app/shared';
import { buildPackage, planConfig, referenceToImport, validatePackage, type ConfigPackage, type TargetState } from '../../ops/src/config.js';

const pkg = (): ConfigPackage => ({
  format: 'fabric-mdm-config', version: 1, exportedAt: '2026-12-09T12:00:00.000Z',
  models: [
    {
      code: 'GEO', name: 'Geography', description: null,
      entities: [{
        code: 'Country', name: 'Country', description: null, isReference: true, editMode: 'direct', scopeAttrs: [null, null, null],
        attributes: [{ code: 'iso2', name: 'ISO code', dataType: 'text', length: 2, precision: null, scale: null, mandatory: true, defaultValue: null,
          displayOrder: 1, displayWidth: null, description: null, reference: null, isSensitive: false }],
        fieldAccess: [], duplicateRules: [],
      }],
    },
    {
      code: 'CRM', name: 'Customers', description: 'All customers',
      entities: [{
        code: 'Customer', name: 'Customer', description: null, isReference: false, editMode: 'approval', scopeAttrs: ['country', null, null],
        attributes: [
          { code: 'country', name: 'Country', dataType: 'reference', length: null, precision: null, scale: null, mandatory: true, defaultValue: null,
            displayOrder: 1, displayWidth: null, description: null, reference: { modelCode: 'GEO', entityCode: 'Country' }, isSensitive: false },
          { code: 'creditLimit', name: 'Credit limit', dataType: 'decimal', length: null, precision: 18, scale: 2, mandatory: false, defaultValue: null,
            displayOrder: 2, displayWidth: 120, description: null, reference: null, isSensitive: true },
        ],
        fieldAccess: [{ attributeCode: 'creditLimit', role: 'requestor', access: 'none' }],
        duplicateRules: [{ name: 'Same name', fields: [{ field: 'name', method: 'normalized' }] }],
      }],
    },
  ],
});

const empty = (): TargetState => ({ catalog: { caller: { email: 'a@x', canCreateModels: true, assignments: [] }, models: [] }, rules: {} });

/** The target an earlier import of `p` would leave, as getCatalog and getFieldAccess report it. */
function targetOf(p: ConfigPackage): TargetState {
  const rules: Record<string, FieldRule[]> = {};
  const catalog: CatalogDto = {
    caller: { email: 'a@x', canCreateModels: true, assignments: [] },
    models: p.models.map((m) => ({
      code: m.code, name: m.name, description: m.description, canAdmin: true, owners: [], hierarchies: [], lock: null,
      entities: m.entities.map((e): EntityDto => {
        rules[`${m.code}.${e.code}`] = [
          ...e.fieldAccess.map((r) => ({ ...r, isDefault: false })),
          { attributeCode: e.attributes[0].code, role: 'readonly' as Role, access: 'read', isDefault: true },
        ];
        return {
          code: e.code, name: e.name, description: e.description, isReference: e.isReference, editMode: e.editMode, scopeAttrs: e.scopeAttrs,
          attributes: e.attributes.map((a) => ({ ...a, access: 'write', filterable: true })),
          canAdmin: true, canWrite: true, canSubmit: true, canApprove: true, owners: [],
          duplicateRules: e.duplicateRules.map((r, i) => ({ id: `rule-${i}`, ...r })),
        };
      }),
    })),
  };
  return { catalog, rules };
}

const fns = (p: { steps: { fn: string }[] }) => p.steps.map((s) => s.fn);

describe('planConfig (B-31)', () => {
  test('an empty target gets models, then every entity, then attributes', () => {
    const plan = planConfig(pkg(), empty());
    expect(plan.conflicts).toEqual([]);
    const f = fns(plan);
    expect(f.slice(0, 4)).toEqual(['createModel', 'createModel', 'createEntity', 'createEntity']);
    expect(f.lastIndexOf('createEntity')).toBeLessThan(f.indexOf('addAttribute'));
    expect(plan.steps.filter((s) => s.fn === 'addAttribute').map((s) => (s.input as { attribute: { code: string } }).attribute.code))
      .toEqual(['iso2', 'country', 'creditLimit']);
    expect(f.indexOf('setScopeAttrs')).toBeGreaterThan(f.lastIndexOf('addAttribute'));
    expect(f).toContain('setEditMode');
    expect(plan.steps.find((s) => s.fn === 'setFieldAccess')?.input).toEqual({ modelCode: 'CRM', entityCode: 'Customer', attributeCode: 'creditLimit', role: 'requestor', access: 'none' });
    expect(plan.steps.find((s) => s.fn === 'saveDuplicateRule')?.input).toEqual({ modelCode: 'CRM', entityCode: 'Customer', name: 'Same name', fields: [{ field: 'name', method: 'normalized' }] });
    expect(plan.steps.every((s) => s.why.length > 0)).toBe(true);
  });

  test('a target equal to the package needs nothing', () => {
    expect(planConfig(pkg(), targetOf(pkg()))).toEqual({ steps: [], conflicts: [], notes: [] });
  });

  test('buildPackage round-trips a target', () => {
    const t = targetOf(pkg());
    const built = buildPackage(t.catalog, t.rules, undefined, new Date('2026-12-09T12:00:00.000Z'));
    expect(built).toEqual(pkg());
    expect(planConfig(built, t).steps).toEqual([]);
  });

  test('a different length is a conflict, never a step', () => {
    const t = targetOf(pkg());
    t.catalog.models[0].entities[0].attributes[0].length = 3;
    const plan = planConfig(pkg(), t);
    expect(plan.steps).toEqual([]);
    expect(plan.conflicts).toEqual([expect.stringContaining('GEO.Country.iso2')]);
  });

  test('a different display name is updated', () => {
    const t = targetOf(pkg());
    t.catalog.models[0].entities[0].attributes[0].name = 'Old name';
    expect(planConfig(pkg(), t).steps).toEqual([
      { fn: 'updateAttribute', input: { modelCode: 'GEO', entityCode: 'Country', code: 'iso2', name: 'ISO code' }, why: expect.any(String) },
    ]);
  });

  test('marking an attribute sensitive says that published values are removed; unmarking does not', () => {
    const warning = /isSensitive differ; its values in published releases are removed for good$/;
    const on = targetOf(pkg());
    on.catalog.models[1].entities[0].attributes[1].isSensitive = false; // creditLimit is sensitive in the package
    expect(planConfig(pkg(), on).steps.map((s) => s.why)).toEqual([expect.stringMatching(warning)]);
    const off = targetOf(pkg());
    off.catalog.models[0].entities[0].attributes[0].isSensitive = true;
    expect(planConfig(pkg(), off).steps.map((s) => s.why)).toEqual(['GEO.Country.iso2: isSensitive differ']);
  });

  test('a target field rule missing from the package goes back to the default', () => {
    const t = targetOf(pkg());
    t.rules['GEO.Country'].push({ attributeCode: 'iso2', role: 'steward', access: 'read', isDefault: false });
    expect(planConfig(pkg(), t).steps).toEqual([
      { fn: 'setFieldAccess', input: { modelCode: 'GEO', entityCode: 'Country', attributeCode: 'iso2', role: 'steward', access: null }, why: expect.any(String) },
    ]);
  });

  test('a same-named duplicate rule with other fields is replaced by id; extra target rules are kept', () => {
    const t = targetOf(pkg());
    const e = t.catalog.models[1].entities[0];
    e.duplicateRules = [{ id: 'r1', name: 'Same name', fields: [{ field: 'name', method: 'exact' }] }, { id: 'r2', name: 'Local', fields: [{ field: 'name', method: 'fuzzy', threshold: 0.8 }] }];
    const plan = planConfig(pkg(), t);
    expect(plan.steps).toEqual([{ fn: 'saveDuplicateRule', input: { modelCode: 'CRM', entityCode: 'Customer', id: 'r1', name: 'Same name', fields: [{ field: 'name', method: 'normalized' }] }, why: expect.any(String) }]);
    expect(plan.notes).toEqual([expect.stringContaining('Local')]);
  });

  test('edit mode and scope dimensions are made equal', () => {
    const t = targetOf(pkg());
    const e = t.catalog.models[1].entities[0];
    e.editMode = 'direct';
    e.scopeAttrs = [null, null, null];
    expect(fns(planConfig(pkg(), t))).toEqual(['setScopeAttrs', 'setEditMode']);
  });

  test('extra models, entities and attributes in the target are kept and noted', () => {
    const t = targetOf(pkg());
    t.catalog.models[0].entities[0].attributes.push({ ...t.catalog.models[0].entities[0].attributes[0], code: 'iso3' });
    t.catalog.models.push({ ...t.catalog.models[0], code: 'LOCAL' });
    const plan = planConfig(pkg(), t);
    expect(plan.steps).toEqual([]);
    expect(plan.notes.join('\n')).toMatch(/LOCAL[\s\S]*GEO\.Country\.iso3|GEO\.Country\.iso3[\s\S]*LOCAL/);
  });
});

describe('validatePackage', () => {
  test('an attribute retired in the target is a conflict, not an add', () => {
    const t = targetOf(pkg());
    const customer = t.catalog.models[1].entities[0];
    const [credit] = customer.attributes.filter((a) => a.code === 'creditLimit');
    customer.attributes = customer.attributes.filter((a) => a !== credit);
    customer.retired = [{ code: credit.code, name: credit.name }];
    const plan = planConfig(pkg(), t);
    expect(fns(plan)).not.toContain('addAttribute');
    expect(plan.conflicts).toContain('CRM.Customer.creditLimit: retired in the target (restore it there first)');
  });

  test('steps that need an attribute retired in the target are conflicts, so --allow-conflicts applies the rest cleanly', () => {
    const t = targetOf(pkg());
    const customer = t.catalog.models[1].entities[0];
    customer.attributes = customer.attributes.filter((a) => a.code === 'country');
    customer.retired = [{ code: 'creditLimit', name: 'Credit limit' }];
    customer.duplicateRules = [];
    customer.scopeAttrs = [null, null, null];
    t.rules['CRM.Customer'] = [{ attributeCode: 'creditLimit', role: 'approver', access: 'read', isDefault: false }];
    const p = pkg();
    p.models[1].entities[0].duplicateRules.push({ name: 'Same limit', fields: [{ field: 'creditLimit', method: 'exact' }] });
    const plan = planConfig(p, t);
    expect(plan.steps.filter((s) => JSON.stringify(s.input).includes('creditLimit'))).toEqual([]);
    expect(plan.conflicts).toEqual(expect.arrayContaining([
      'CRM.Customer.creditLimit: field access for requestor not set (retired in the target)',
      'CRM.Customer: duplicate rule "Same limit" uses an attribute retired in the target (not saved)',
    ]));
    expect(fns(plan)).toContain('setScopeAttrs');
    expect(fns(plan)).toContain('saveDuplicateRule');
  });

  test('scope dimensions and reference rows that name a retired attribute are conflicts', () => {
    const p = pkg();
    p.models[0].entities[0].members = [{ code: 'DE', name: 'Germany', values: { iso2: 'DE' } }];
    const t = targetOf(p);
    const [country, customer] = [t.catalog.models[0].entities[0], t.catalog.models[1].entities[0]];
    country.attributes = []; country.retired = [{ code: 'iso2', name: 'ISO code' }];
    customer.attributes = customer.attributes.filter((a) => a.code !== 'country'); customer.retired = [{ code: 'country', name: 'Country' }];
    customer.scopeAttrs = [null, null, null];
    const plan = planConfig(p, t);
    expect(fns(plan)).not.toContain('setScopeAttrs');
    expect(plan.conflicts).toEqual(expect.arrayContaining([
      'CRM.Customer: scope dimensions name an attribute retired in the target (kept as is)',
      'GEO.Country: reference rows carry an attribute retired in the target (not imported)',
    ]));
    expect(referenceToImport(p, t)).toEqual([]);
    expect(referenceToImport(p, targetOf(p)).map((x) => x.e.code)).toEqual(['Country']);
  });

  test('refuses another format or version', () => {
    expect(() => validatePackage({ format: 'x' })).toThrow(/format/);
    expect(() => validatePackage({ ...pkg(), version: 2 })).toThrow(/version/);
    expect(validatePackage(JSON.parse(JSON.stringify(pkg())))).toEqual(pkg());
  });
  describe('business rules', () => {
    const rule = (over: Partial<NonNullable<ConfigPackage['models'][1]['entities'][0]['businessRules']>[0]> = {}) => ({
      name: 'Credit needs country', description: null, enabled: true, priority: 10,
      definition: { when: { field: 'country', op: 'notBlank' as const }, then: [{ kind: 'required' as const, field: 'creditLimit' }], else: [], severity: 'error' as const }, ...over,
    });
    const withRule = (r = rule()) => { const p = pkg(); p.models[1].entities[0].businessRules = [r]; return p; };
    const tgt = (p: ConfigPackage, rules: Partial<BusinessRuleDto>[] = []): TargetState => ({
      ...targetOf(p),
      businessRules: { 'CRM.Customer': rules.map((r, i) => ({ id: `br-${i}`, ...rule(), updatedBy: 'a@x', updatedAt: '2026-12-09T12:00:00.000Z', ...r })) },
    });

    test('a missing rule is added; an equal one needs nothing', () => {
      const p = withRule();
      expect(planConfig(p, tgt(p)).steps).toEqual([{ fn: 'saveBusinessRule', input: { modelCode: 'CRM', entityCode: 'Customer', ...rule() }, why: expect.any(String) }]);
      expect(planConfig(p, tgt(p, [rule()])).steps).toEqual([]);
    });

    test('a changed rule is replaced by id; a target-only rule is noted and kept', () => {
      const p = withRule();
      const plan = planConfig(p, tgt(p, [{ priority: 99 }, { name: 'Local' }]));
      expect(plan.steps).toEqual([{ fn: 'saveBusinessRule', input: { modelCode: 'CRM', entityCode: 'Customer', id: 'br-0', ...rule() }, why: expect.any(String) }]);
      expect(plan.notes).toEqual([expect.stringContaining('Local')]);
    });

    test('rule names match ignoring case, as the database compares them', () => {
      const p = withRule();
      const plan = planConfig(p, tgt(p, [{ name: 'credit needs COUNTRY' }]));
      expect(plan.steps).toEqual([{ fn: 'saveBusinessRule', input: { modelCode: 'CRM', entityCode: 'Customer', id: 'br-0', ...rule() }, why: expect.any(String) }]);
      expect(plan.notes).toEqual([]);
    });

    test('a rule naming an attribute retired in the target is a conflict', () => {
      const p = withRule();
      const t = tgt(p);
      const customer = t.catalog.models[1].entities[0];
      customer.attributes = customer.attributes.filter((a) => a.code !== 'creditLimit');
      customer.retired = [{ code: 'creditLimit', name: 'Credit limit' }];
      const plan = planConfig(p, t);
      expect(fns(plan)).not.toContain('saveBusinessRule');
      expect(plan.conflicts).toEqual(expect.arrayContaining([expect.stringContaining('business rule "Credit needs country"')]));
    });

    test('buildPackage exports rules without ids; a package without them plans as before', () => {
      const p = withRule();
      const t = tgt(p, [rule()]);
      const built = buildPackage(t.catalog, t.rules, undefined, new Date('2026-12-09T12:00:00.000Z'), t.businessRules);
      expect(built).toEqual(p);
      expect(planConfig(pkg(), tgt(pkg(), [])).steps).toEqual([]);
    });
  });
  describe('hierarchies', () => {
    const geo = (over: Partial<NonNullable<ConfigPackage['models'][1]['hierarchies']>[0]> = {}) => ({
      code: 'Geo', name: 'By country', description: null, leaf: { modelCode: 'CRM', entityCode: 'Customer' }, steps: [{ attributeCode: 'country' }], ...over,
    });
    const withGeo = (h = geo()) => { const p = pkg(); p.models[1].hierarchies = [h]; return p; };
    const tgt = (p: ConfigPackage, hs: ReturnType<typeof geo>[] = []): TargetState => {
      const t = targetOf(p);
      t.catalog.models[1].hierarchies = hs.map((h) => ({ ...h, updatedBy: 'a@x', updatedAt: '2026-12-15T12:00:00.000Z' }));
      return t;
    };

    test('a missing hierarchy is saved after every attribute; an equal one needs nothing', () => {
      const plan = planConfig(withGeo(), empty());
      expect(plan.conflicts).toEqual([]);
      expect(plan.steps.at(-1)).toEqual({ fn: 'saveHierarchy', input: { modelCode: 'CRM', ...geo() }, why: expect.any(String) });
      expect(fns(plan).lastIndexOf('addAttribute')).toBeLessThan(fns(plan).indexOf('saveHierarchy'));
      expect(planConfig(withGeo(), tgt(withGeo(), [geo()]))).toEqual({ steps: [], conflicts: [], notes: [] });
    });

    test('a changed hierarchy is replaced; a target-only one is noted and kept', () => {
      const p = withGeo();
      const plan = planConfig(p, tgt(p, [geo({ name: 'Old' }), geo({ code: 'Local' })]));
      expect(plan.steps).toEqual([{ fn: 'saveHierarchy', input: { modelCode: 'CRM', ...geo() }, why: expect.any(String) }]);
      expect(plan.notes).toEqual([expect.stringContaining('"Local"')]);
    });

    test('a level whose model or attribute exists in neither the package nor the target is a conflict', () => {
      const noAttr = withGeo(geo({ steps: [{ attributeCode: 'country' }, { attributeCode: 'continent' }] }));
      const a = planConfig(noAttr, empty());
      expect(fns(a)).not.toContain('saveHierarchy');
      expect(a.conflicts).toEqual([expect.stringContaining('hierarchy "Geo"')]);
      const noModel = withGeo();
      noModel.models.splice(0, 1);
      const b = planConfig(noModel, empty());
      expect(fns(b)).not.toContain('saveHierarchy');
      expect(b.conflicts).toEqual([expect.stringContaining('GEO.Country')]);
      // The target supplies what the package leaves out.
      const geoOnly = pkg();
      expect(fns(planConfig(noModel, targetOf(geoOnly)))).toContain('saveHierarchy');
    });

    test('buildPackage exports hierarchies; a package without them plans as before', () => {
      const p = withGeo();
      const t = tgt(p, [geo()]);
      expect(buildPackage(t.catalog, t.rules, undefined, new Date('2026-12-09T12:00:00.000Z'))).toEqual(p);
      const plain = planConfig(pkg(), tgt(pkg(), [geo()]));
      expect(plain.steps).toEqual([]);
      expect(plain.notes).toEqual([expect.stringContaining('"Geo"')]);
    });
  });
});
