import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';
import { validatePackage, type ConfigPackage } from '../../ops/src/config.js';
import { exportConfig, importConfig } from '../../ops/src/runner.js';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';

const ADMIN = 'config-admin@example.com';
const SAMPLE = new URL('../../../../samples/customer-model.json', import.meta.url);

/** The sample with its model renamed, references included, so every run starts on an empty target. */
function sample(code: string): ConfigPackage {
  const p = validatePackage(JSON.parse(readFileSync(SAMPLE, 'utf8')));
  const from = p.models[0].code;
  for (const m of p.models) {
    if (m.code === from) m.code = code;
    for (const e of m.entities) for (const a of e.attributes) if (a.reference?.modelCode === from) a.reference = { ...a.reference, modelCode: code };
  }
  return p;
}
const only = (p: ConfigPackage, code: string) => p.models.find((m) => m.code === code);
const quiet = () => {};

let admin: TestClient;
beforeAll(async () => {
  await grant(ADMIN, 'administrator');
  await grant('config-steward@example.com', 'steward');
  admin = await signInAs(ADMIN);
});

describe('configuration promotion (B-31)', () => {
  test('importing the sample and exporting it again gives the sample back; a second import changes nothing', async () => {
    const code = uniqueCode('cfg');
    const pkg = sample(code);
    const first = await importConfig(admin.functions, pkg, { apply: true, allowConflicts: false, withReferenceData: true, log: quiet });
    expect(first.plan.conflicts).toEqual([]);
    expect(first.applied).toBe(first.plan.steps.length);
    expect(first.referenceRows).toBe(5);

    const exported = only(await exportConfig(admin.functions, { withReferenceData: true }), code)!;
    const sortMembers = (m: ConfigPackage['models'][number]) =>
      ({ ...m, entities: m.entities.map((e) => (e.members ? { ...e, members: [...e.members].sort((a, b) => a.code.localeCompare(b.code)) } : e)) });
    const want = sortMembers(only(pkg, code)!);
    const got = sortMembers(exported);
    expect(got).toEqual(want);

    const second = await importConfig(admin.functions, pkg, { apply: true, allowConflicts: false, withReferenceData: true, log: quiet });
    expect(second.plan.steps).toEqual([]);
    expect(second.referenceRows).toBe(0);
  });

  test('business rules travel with the package and import is idempotent', async () => {
    const code = uniqueCode('cfg');
    const pkg = sample(code);
    const entity = pkg.models[0].entities[0];
    const attr = entity.attributes[0].code;
    entity.businessRules = [{ name: 'Needs value', description: 'x', enabled: false, priority: 5, definition: { when: null, then: [{ kind: 'required', field: attr }], else: [], severity: 'warning' } }];
    await importConfig(admin.functions, pkg, { apply: true, allowConflicts: false, withReferenceData: false, log: quiet });
    const exported = only(await exportConfig(admin.functions, { withReferenceData: false }), code)!;
    expect(exported.entities[0].businessRules).toEqual(entity.businessRules);
    const again = await importConfig(admin.functions, pkg, { apply: true, allowConflicts: false, withReferenceData: false, log: quiet });
    expect(again.plan.steps).toEqual([]);
  });

  test('hierarchies travel with the package and import is idempotent', async () => {
    const code = uniqueCode('cfg');
    const pkg = sample(code);
    pkg.models[0].hierarchies = [{ code: 'ByCountry', name: 'By country', description: 'x', leaf: { modelCode: code, entityCode: 'Customer' }, steps: [{ attributeCode: 'country' }] }];
    const first = await importConfig(admin.functions, pkg, { apply: true, allowConflicts: false, withReferenceData: false, log: quiet });
    expect(first.plan.steps.at(-1)?.fn).toBe('saveHierarchy');
    const exported = only(await exportConfig(admin.functions, { withReferenceData: false }), code)!;
    expect(exported.hierarchies).toEqual(pkg.models[0].hierarchies);
    const again = await importConfig(admin.functions, pkg, { apply: true, allowConflicts: false, withReferenceData: false, log: quiet });
    expect(again.plan.steps).toEqual([]);
  });

  test('without apply nothing is created', async () => {
    const code = uniqueCode('cfg');
    const r = await importConfig(admin.functions, sample(code), { apply: false, allowConflicts: false, withReferenceData: true, log: quiet });
    expect(r.plan.steps.length).toBeGreaterThan(0);
    expect(r.applied).toBe(0);
    const cat = await admin.functions.getCatalog.invoke({ input: {} });
    expect(cat.models.some((m) => m.code === code)).toBe(false);
  });

  test('a conflict stops the import unless allowed', async () => {
    const code = uniqueCode('cfg');
    const pkg = sample(code);
    await importConfig(admin.functions, pkg, { apply: true, allowConflicts: false, withReferenceData: false, log: quiet });
    const changed = sample(code);
    const iso = changed.models[0].entities[0].attributes[0];
    iso.length = 3;
    iso.name = 'ISO alpha code';
    await expect(importConfig(admin.functions, changed, { apply: true, allowConflicts: false, withReferenceData: false, log: quiet })).rejects.toThrow(/conflict/i);
    const r = await importConfig(admin.functions, changed, { apply: true, allowConflicts: true, withReferenceData: false, log: quiet });
    expect(r.plan.conflicts).toHaveLength(1);
    expect(r.applied).toBe(0);
  });

  test('only a global administrator can export', async () => {
    const steward = await signInAs('config-steward@example.com');
    await expect(exportConfig(steward.functions, { withReferenceData: false })).rejects.toThrow(/Forbidden/);
  });
});
