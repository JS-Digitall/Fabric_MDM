import sql from 'mssql';
import { beforeAll, describe, expect, test } from 'vitest';
import type { FieldError, Result, RuleDefinition } from '@rayfin-app/shared';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

let m: string;
let admin: TestClient;
let steward: TestClient;

const attr = (code: string, length = 50) =>
  ({ code, name: code, dataType: 'text', length, mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null }) as never;
const errorsOf = <T>(r: Result<T>) => (r.ok ? [] : r.errors.map((e: FieldError) => `${e.field}:${e.code}`));
const value = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(errorsOf(r).join());
  return r.value;
};
const ref = (entityCode: string) => ({ modelCode: m, entityCode });
const rule = (entityCode: string, name: string, definition: RuleDefinition, enabled = true) =>
  admin.functions.saveBusinessRule.invoke({ input: { ...ref(entityCode), name, priority: 10, enabled, definition } });
const required = (field: string, severity: 'error' | 'warning'): RuleDefinition => ({ when: null, then: [{ kind: 'required', field }], else: [], severity });
const q = async (text: string) => (await (await sqlAdmin()).request().query(text)).recordset;
const entityTimes = async (entity: string) => (await q(
  `SELECT e.rulesChangedAt AS c, e.rulesValidatedAt AS v FROM mdm.Entity e JOIN mdm.Model m ON m.id = e.modelId WHERE m.code = '${m}' AND e.code = '${entity}'`))[0] as { c: Date | null; v: Date | null };
const validate = (entity: string, x: { after?: string; startedAt?: string } = {}) => admin.functions.validateMembers.invoke({ input: { ...ref(entity), ...x } });
const runAll = async (entity: string) => {
  const tot = { checked: 0, warnings: 0, errors: 0, calls: 0 };
  let next: { after?: string; startedAt?: string } = {};
  for (;;) {
    const r = value(await validate(entity, next));
    tot.checked += r.checked; tot.warnings += r.warnings; tot.errors += r.errors; tot.calls++;
    if (r.nextCursor === null) return tot;
    next = { after: r.nextCursor, startedAt: r.startedAt };
  }
};
const counts = async () => (await q(
  `SELECT (SELECT COUNT(*) FROM mdm.MemberHistory WHERE modelCode = '${m}') AS h, (SELECT COUNT(*) FROM mdm.Outbox WHERE modelCode = '${m}') AS o,
          (SELECT COUNT(*) FROM mdm.SecurityLog WHERE modelCode = '${m}' AND action = 'validate') AS l`))[0] as { h: number; o: number; l: number };

/** Set-based fixture: `n` members M0001.. with city blank for every third. */
const bulk = (entity: string, n: number) => q(`INSERT INTO [${m}].[${entity}] (code, name, status, city, validationStatus)
  SELECT 'M' + RIGHT('0000' + CAST(n AS varchar(5)), 4), 'n' + CAST(n AS varchar(5)), 'active', CASE WHEN n % 3 = 0 THEN NULL ELSE 'x' END, 'notValidated'
  FROM (SELECT TOP (${n}) ROW_NUMBER() OVER (ORDER BY (SELECT 1)) AS n FROM sys.all_objects a CROSS JOIN sys.all_objects b) t`);

beforeAll(async () => {
  m = uniqueCode('rvl');
  await grant('admin@example.com', 'administrator');
  await grant('steward@example.com', 'steward', { model: m });
  admin = await signInAs('admin@example.com');
  steward = await signInAs('steward@example.com');
  value(await admin.functions.createModel.invoke({ input: { code: m, name: 'CRM' } }));
  for (const e of ['Big', 'Mix', 'Bare']) {
    value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: e, name: e, isReference: false } }));
    for (const a of ['city', 'vat', 'first', 'full']) value(await admin.functions.addAttribute.invoke({ input: { ...ref(e), attribute: attr(a) } }));
  }
  value(await rule('Big', 'City wanted', required('city', 'warning')));
  value(await rule('Mix', 'VAT needed', required('vat', 'error')));
  value(await rule('Mix', 'Full name', { when: null, then: [{ kind: 'derive', field: 'full', parts: [{ field: 'first' }, { value: '!' }] }], else: [], severity: 'warning' }));
  value(await rule('Mix', 'City wanted', required('city', 'error'), false));
  await bulk('Big', 1200);
  await bulk('Bare', 5);
  await q(`INSERT INTO [${m}].[Mix] (code, status, vat, first, [full], city) VALUES ('A', 'active', NULL, 'Ann', 'Ann!', NULL), ('B', 'active', 'v', 'Bob', 'Bobby', NULL)`);
});

describe('validate all', () => {
  test('is for administrators only', async () => {
    await expect(steward.functions.validateMembers.invoke({ input: ref('Big') })).rejects.toThrow(/Forbidden/);
  });

  test('1,200 members over several batches: totals, stored statuses, no history or outbox, one log entry', async () => {
    const before = await counts();
    const t = await runAll('Big');
    expect(t).toMatchObject({ checked: 1200, warnings: 400, errors: 0 });
    const st = await q(`SELECT validationStatus AS s, COUNT(*) AS n FROM [${m}].[Big] GROUP BY validationStatus ORDER BY validationStatus`);
    expect(st.map((r) => [r.s, r.n])).toEqual([['valid', 800], ['warnings', 400]]);
    const w = (await q(`SELECT validationIssues AS i FROM [${m}].[Big] WHERE code = 'M0003'`))[0].i;
    expect(JSON.parse(w)[0]).toMatchObject({ ruleName: 'City wanted', field: 'city' });
    expect(await counts()).toEqual({ ...before, l: before.l + 1 });
    const t2 = await entityTimes('Big');
    expect(t2.v).not.toBeNull();
    expect(t2.v!.getTime()).toBeGreaterThanOrEqual(t2.c!.getTime());
  });

  test('error rules become issues with status warnings; a differing derive is "would change"; disabled rules are ignored; values stay', async () => {
    const t = await runAll('Mix');
    expect(t).toMatchObject({ checked: 2, errors: 1, warnings: 1 });
    const r = await q(`SELECT code, validationStatus AS s, validationIssues AS i, [full] FROM [${m}].[Mix] ORDER BY code`);
    const a = JSON.parse(r[0].i);
    expect(r[0].s).toBe('warnings');
    expect(a.map((x: { ruleName: string }) => x.ruleName)).toEqual(['VAT needed']); // City wanted is disabled; A's derive matches
    expect(r[1].s).toBe('warnings');
    expect(JSON.parse(r[1].i).map((x: { ruleName: string; template: string }) => [x.ruleName, x.template])).toEqual([['Full name', "{field} would change to the rule's value"]]);
    expect(r[1].full).toBe('Bobby');
  });

  test('an entity without rules: every member becomes valid', async () => {
    const t = await runAll('Bare');
    expect(t).toMatchObject({ checked: 5, warnings: 0, errors: 0 });
    expect((await q(`SELECT DISTINCT validationStatus AS s FROM [${m}].[Bare]`)).map((x) => x.s)).toEqual(['valid']);
  });

  test('a rule saved during a run keeps "rules changed" after it finishes', async () => {
    const first = value(await validate('Bare'));
    value(await rule('Bare', 'Late rule', required('city', 'warning')));
    // the run that started before the save finishes with its old startedAt
    const rest = value(await validate('Bare', { after: 'M0002', startedAt: first.startedAt }));
    expect(rest.nextCursor).toBeNull();
    const t = await entityTimes('Bare');
    expect(t.c!.getTime()).toBeGreaterThan(t.v!.getTime());
  });

  test('a continuation with a startedAt in the future is refused', async () => {
    const r = await validate('Bare', { after: 'M0002', startedAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(errorsOf(r)).toEqual(['startedAt:invalid']);
  });

  test('the catalog shows both times to administrators only', async () => {
    const cat = value({ ok: true, value: await admin.functions.getCatalog.invoke({ input: {} }) } as Result<{ models: { code: string; entities: { code: string; rulesChangedAt?: string | null; rulesValidatedAt?: string | null }[] }[] }>);
    const e = cat.models.find((x) => x.code === m)!.entities.find((x) => x.code === 'Big')!;
    expect(e.rulesChangedAt).toBeTruthy();
    expect(e.rulesValidatedAt).toBeTruthy();
    const s = await steward.functions.getCatalog.invoke({ input: {} });
    expect(s.models.find((x) => x.code === m)!.entities[0]).not.toHaveProperty('rulesChangedAt');
  });
});

test('a batch that loses a deadlock is refused, and the entity does not count as validated', async () => {
  value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Dead', name: 'Dead', isReference: false } }));
  value(await admin.functions.createMember.invoke({ input: { ...ref('Dead'), code: 'D1', name: 'D1', values: {} } }));
  await q(`UPDATE [${m}].[Dead] SET validationStatus = 'warnings'`); // no rules, so the batch writes another status
  // The trigger fixes the order of the locks: the batch holds the member, then waits for the gate.
  await q(`CREATE TABLE [${m}].[Gate] (x int); INSERT INTO [${m}].[Gate] VALUES (0)`);
  await (await sqlAdmin()).request().batch(`CREATE TRIGGER [${m}].[DeadGate] ON [${m}].[Dead] AFTER UPDATE AS UPDATE [${m}].[Gate] SET x = 1`);
  const tx = new sql.Transaction(await sqlAdmin());
  await tx.begin();
  let call: ReturnType<typeof validate>;
  try {
    await tx.request().batch('SET DEADLOCK_PRIORITY HIGH');
    await tx.request().query(`UPDATE [${m}].[Gate] SET x = 2`);
    call = validate('Dead');
    call.catch(() => undefined); // checked below
    // The new, still uncommitted status means that the batch holds the member.
    const status = `SELECT validationStatus AS s FROM [${m}].[Dead] WITH (NOLOCK)`;
    for (const end = Date.now() + 10_000; (await q(status))[0].s === 'warnings'; await new Promise((r) => setTimeout(r, 50))) {
      if (Date.now() > end) throw new Error('validateMembers never reached the member');
    }
    await tx.request().query(`UPDATE [${m}].[Dead] SET name = name`);
  } finally {
    await tx.request().batch('SET DEADLOCK_PRIORITY NORMAL').catch(() => undefined);
    await tx.rollback();
  }
  expect(await call).toMatchObject({ ok: false, errors: [{ field: null, code: 'invalid', message: 'Could not be saved, try again' }] });
  expect((await entityTimes('Dead')).v).toBeNull();
});
