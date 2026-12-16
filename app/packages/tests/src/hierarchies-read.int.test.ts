import { beforeAll, describe, expect, test } from 'vitest';
import sql from 'mssql';
import type { FieldAccess, HierarchyNode, HierarchyParent, HierarchyRow, Result, Role } from '@rayfin-app/shared';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

let m: string;
let admin: TestClient;
let steward: TestClient;
let reader: TestClient;
let outsider: TestClient;
let scopedReader: TestClient;

const attr = (code: string, entityCode: string | null = null) => ({
  code, name: code, dataType: entityCode ? 'reference' : 'text', mandatory: false, defaultValue: null, displayWidth: null, description: null,
  reference: entityCode ? { modelCode: m, entityCode } : null,
}) as never;
const value = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(r.errors.map((e) => e.field).join());
  return r.value;
};
const children = (c: TestClient, hierarchyCode: string, parent: HierarchyParent, pageSize = 500, after?: string) =>
  c.functions.getHierarchyChildren.invoke({ input: { modelCode: m, hierarchyCode, parent, pageSize, after } });
const codes = (nodes: HierarchyNode[]) => nodes.map((n) => `${n.level}:${n.code}${n.hasChildren ? '+' : ''}`);

/** Every page of a node's children. */
async function allChildren(c: TestClient, h: string, parent: HierarchyParent) {
  const pages = [];
  let after: string | undefined;
  do {
    const r = await children(c, h, parent, 500, after);
    pages.push(r);
    after = r.nextCursor ?? undefined;
  } while (after);
  return pages;
}

/** Every response for a hierarchy: each node's children (walked from the top and from (none)) and the full read. */
async function walk(c: TestClient, h: string) {
  const responses: unknown[] = [];
  const edges: string[] = [];
  const visit = async (parent: HierarchyParent) => {
    const pages = await allChildren(c, h, parent);
    responses.push(...pages);
    for (const n of pages.flatMap((p) => p.nodes)) {
      edges.push(`${n.level}:${n.code}<${parent === null || parent === 'none' ? '' : `${parent.level}:${parent.code}`}`);
      if (n.hasChildren) await visit({ level: n.level, code: n.code });
    }
    return pages[0];
  };
  const top = await visit(null);
  if (top.hasNone) await visit('none');
  const rows: HierarchyRow[] = [];
  let after: string | undefined;
  do {
    const r = await c.functions.readHierarchy.invoke({ input: { modelCode: m, hierarchyCode: h, pageSize: 500, after } });
    responses.push(r);
    rows.push(...r.rows);
    after = r.nextCursor ?? undefined;
  } while (after);
  const keys = rows.map((r) => `${r.level}:${r.code}<${r.parentCode === null ? '' : `${r.parentLevel}:${r.parentCode}`}`);
  // The full read equals the tree: same nodes, same parents, each once.
  expect(keys.slice().sort()).toEqual(edges.slice().sort());
  expect(new Set(keys).size).toBe(keys.length);
  return { json: JSON.stringify(responses), top, rows };
}

async function setRule(entityCode: string, attributeCode: string, role: Role, access: FieldAccess | null): Promise<void> {
  await (await sqlAdmin()).request()
    .input('m', sql.NVarChar(64), m).input('e', sql.NVarChar(64), entityCode).input('a', sql.NVarChar(64), attributeCode)
    .input('r', sql.NVarChar(20), role).input('x', sql.NVarChar(5), access)
    .query(`DECLARE @id uniqueidentifier = (SELECT a.id FROM mdm.Attribute a JOIN mdm.Entity e ON e.id = a.entityId
              JOIN mdm.Model mo ON mo.id = e.modelId WHERE mo.code = @m AND e.code = @e AND a.code = @a);
            DELETE FROM mdm.AttributePermission WHERE attributeId = @id AND role = @r;
            IF @x IS NOT NULL INSERT INTO mdm.AttributePermission (attributeId, role, access) VALUES (@id, @r, @x);`);
}

beforeAll(async () => {
  m = uniqueCode('hrd');
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  value(await admin.functions.createModel.invoke({ input: { code: m, name: m } }));
  for (const [e, isReference] of [['Region', true], ['Country', true], ['Customer', false], ['Category', true], ['Product', false], ['Employee', true]] as const) {
    value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: e, name: e, isReference } }));
  }
  for (const [e, a, ref] of [['Country', 'region', 'Region'], ['Customer', 'country', 'Country'], ['Category', 'parent', 'Category'], ['Product', 'category', 'Category'],
    ['Employee', 'dept', 'Region'], ['Employee', 'manager', 'Employee']]) {
    value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: e, attribute: attr(a, ref) } }));
  }
  // Countries and Employees are row-scoped by region; Region, Customer, Category and Product are not scoped.
  value(await admin.functions.setScopeAttrs.invoke({ input: { modelCode: m, entityCode: 'Country', scopeAttrs: ['region', null, null] } }));
  value(await admin.functions.setScopeAttrs.invoke({ input: { modelCode: m, entityCode: 'Employee', scopeAttrs: ['dept', null, null] } }));
  const db = await sqlAdmin();
  await db.request().query(`
    INSERT INTO [${m}].[Region] (code, name, status) VALUES ('EMEA', 'Europe', 'active'), ('APAC', 'Asia', 'active');
    INSERT INTO [${m}].[Country] (code, name, status, region, scope1) VALUES
      ('DE', 'Germany', 'active', 'EMEA', 'EMEA'), ('FR', 'France', 'draft', 'EMEA', 'EMEA'),
      ('ZZJP', 'Japan', 'active', 'APAC', 'APAC'), ('ZZNOREG', 'Nowhere', 'active', NULL, NULL);
    INSERT INTO [${m}].[Customer] (code, name, status, country) VALUES
      ('C1', 'One', 'active', 'DE'), ('C2', 'Two', 'blocked', 'DE'), ('C3', 'Three', 'active', 'FR'),
      ('C4', 'Four', 'active', 'ZZJP'), ('C5', 'Five', 'active', NULL), ('C6', 'Six', 'retired', 'DE');
    INSERT INTO [${m}].[Category] (code, name, status, parent) VALUES
      ('ROOT', 'Root', 'active', NULL), ('A', 'A', 'active', 'ROOT'), ('B', 'B', 'active', 'A'),
      ('BIG', 'Big', 'active', NULL), ('RET', 'Retired', 'retired', 'ROOT'),
      ('L1', 'Loop 1', 'active', 'L2'), ('L2', 'Loop 2', 'active', 'L1'), ('L3', 'Below loop', 'active', 'L1'),
      ('RC', 'Below retired', 'active', 'RET'), ('RC2', 'Two below retired', 'active', 'RC');
    INSERT INTO [${m}].[Product] (code, name, status, category) VALUES
      ('P1', 'P1', 'active', 'B'), ('P2', 'P2', 'active', 'ROOT'), ('PR', 'Under retired', 'active', 'RET'),
      ('PX', 'Retired', 'retired', 'A'), ('PL', 'In loop', 'active', 'L1'), ('PRC', 'Deep below retired', 'active', 'RC2');
    INSERT INTO [${m}].[Employee] (code, name, status, dept, manager, scope1) VALUES
      ('BOSS', 'Boss', 'active', 'APAC', NULL, 'APAC'), ('HEAD', 'Head', 'active', 'EMEA', 'BOSS', 'EMEA'),
      ('E1', 'One', 'active', 'EMEA', 'HEAD', 'EMEA'), ('E2', 'Two', 'active', 'EMEA', 'E1', 'EMEA'),
      ('E3', 'Three', 'active', 'EMEA', 'BOSS', 'EMEA');
    WITH n AS (SELECT TOP (1200) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS i FROM sys.all_objects a CROSS JOIN sys.all_objects b)
    INSERT INTO [${m}].[Product] (code, name, status, category)
      SELECT CONCAT('Q', RIGHT(CONCAT('0000', i), 4)), NULL, 'active', 'BIG' FROM n;`);
  const save = (code: string, leaf: string, steps: string[]) => admin.functions.saveHierarchy.invoke({
    input: { modelCode: m, code, name: code, leaf: { modelCode: m, entityCode: leaf }, steps: steps.map((attributeCode) => ({ attributeCode })) },
  });
  value(await save('Geo', 'Customer', ['country', 'region']));
  value(await save('Cats', 'Product', ['category', 'parent']));
  value(await save('Org', 'Employee', ['manager']));
  await grant('hrsteward@example.com', 'steward', { model: m, scope1: 'EMEA' });
  await grant('hrreader@example.com', 'readonly', { model: m });
  await grant('hrscoped@example.com', 'readonly', { model: m, scope1: 'EMEA' });
  await grant('hroutsider@example.com', 'readonly', { model: m, entity: 'Customer' });
  await grant('hroutsider@example.com', 'readonly', { model: m, entity: 'Country' });
  await setRule('Customer', 'country', 'readonly', 'none');
  await setRule('Employee', 'manager', 'readonly', 'none');
  steward = await signInAs('hrsteward@example.com');
  reader = await signInAs('hrreader@example.com');
  outsider = await signInAs('hroutsider@example.com');
  scopedReader = await signInAs('hrscoped@example.com');
});

describe('a three-level hierarchy', () => {
  test('top nodes, children and (none); the full read equals the tree', async () => {
    const { top } = await walk(admin, 'Geo');
    expect(codes(top.nodes)).toEqual(['2:APAC+', '2:EMEA+']);
    expect(top.hasNone).toBe(true);
    expect(top.nodes[1]).toEqual({ level: 2, modelCode: m, entityCode: 'Region', code: 'EMEA', name: 'Europe', hasChildren: true });
    expect(codes((await children(admin, 'Geo', { level: 2, code: 'EMEA' })).nodes)).toEqual(['1:DE+', '1:FR+']);
    // Retired C6 is left out; draft and blocked members appear.
    expect(codes((await children(admin, 'Geo', { level: 1, code: 'DE' })).nodes)).toEqual(['0:C1', '0:C2']);
    expect(codes((await children(admin, 'Geo', 'none')).nodes)).toEqual(['1:ZZNOREG', '0:C5']);
    const full = await admin.functions.readHierarchy.invoke({ input: { modelCode: m, hierarchyCode: 'geo', pageSize: 3 } });
    expect(full.rows.map((r) => r.code)).toEqual(['APAC', 'EMEA', 'DE']);
    expect(full.rows[2]).toEqual({ level: 1, modelCode: m, entityCode: 'Country', code: 'DE', name: 'Germany', parentLevel: 2, parentCode: 'EMEA' });
    const next = await admin.functions.readHierarchy.invoke({ input: { modelCode: m, hierarchyCode: 'Geo', pageSize: 3, after: full.nextCursor! } });
    expect(next.rows.map((r) => r.code)).toEqual(['FR', 'ZZJP', 'ZZNOREG']);
    expect(next.rows[2]).toMatchObject({ parentLevel: null, parentCode: null });
  });

  test('a parent outside the caller\'s row scope: its children sit under (none) and its code appears nowhere', async () => {
    const { json, top } = await walk(steward, 'Geo');
    expect(codes(top.nodes)).toEqual(['2:APAC', '2:EMEA+']);
    expect(codes((await children(steward, 'Geo', 'none')).nodes)).toEqual(['0:C4', '0:C5']);
    expect(json).not.toContain('ZZJP');
    expect(json).not.toContain('ZZNOREG');
    // Asking for a hidden node's children directly tells nothing either.
    expect((await children(steward, 'Geo', { level: 1, code: 'ZZJP' })).nodes).toEqual([]);
  });

  test('a reference hidden by field access counts as empty', async () => {
    const { rows } = await walk(reader, 'Geo');
    expect(codes((await children(reader, 'Geo', { level: 1, code: 'DE' })).nodes)).toEqual([]);
    expect(codes((await children(reader, 'Geo', 'none')).nodes)).toEqual(['1:ZZNOREG', '0:C1', '0:C2', '0:C3', '0:C4', '0:C5']);
    expect(rows.filter((r) => r.level === 0).every((r) => r.parentCode === null)).toBe(true);
  });
});

describe('a recursive hierarchy', () => {
  test('roots on top, both levels below a category, retired members out, loops under (none) once each', async () => {
    const { top, rows } = await walk(admin, 'Cats');
    expect(codes(top.nodes)).toEqual(['1:BIG+', '1:ROOT+']);
    expect(codes((await children(admin, 'Cats', { level: 1, code: 'ROOT' })).nodes)).toEqual(['1:A+', '0:P2']);
    expect(codes((await children(admin, 'Cats', { level: 1, code: 'A' })).nodes)).toEqual(['1:B+']);
    expect(codes((await children(admin, 'Cats', 'none')).nodes)).toEqual(['1:L1+', '1:L2', '1:L3', '1:RC+', '0:PR']);
    // RC's parent is retired: RC goes under (none) and keeps its subtree.
    expect(codes((await children(admin, 'Cats', { level: 1, code: 'RC' })).nodes)).toEqual(['1:RC2+']);
    expect(codes((await children(admin, 'Cats', { level: 1, code: 'RC2' })).nodes)).toEqual(['0:PRC']);
    expect(codes((await children(admin, 'Cats', { level: 1, code: 'L1' })).nodes)).toEqual(['0:PL']);
    expect(rows.filter((r) => ['L1', 'L2', 'L3'].includes(r.code))).toEqual(['L1', 'L2', 'L3'].map((code) => expect.objectContaining({ code, parentCode: null })));
    expect(rows.some((r) => ['RET', 'PX'].includes(r.code))).toBe(false);
  });

  test('1,200 children page by 500 without repeats or gaps', async () => {
    const seen: string[] = [];
    let after: string | undefined;
    let pages = 0;
    do {
      const r = await children(admin, 'Cats', { level: 1, code: 'BIG' }, 500, after);
      seen.push(...r.nodes.map((n) => n.code));
      after = r.nextCursor ?? undefined;
      pages++;
    } while (after);
    expect(pages).toBe(3);
    expect(seen).toHaveLength(1200);
    expect(new Set(seen).size).toBe(1200);
    expect(seen[0]).toBe('Q0001');
    expect(seen.at(-1)).toBe('Q1200');
    // pageSize is clamped to 1..500.
    expect((await children(admin, 'Cats', { level: 1, code: 'BIG' }, 9999)).nodes).toHaveLength(500);
  });
});

describe('a row-scoped recursive hierarchy', () => {
  test('a member whose manager is out of scope sits under (none) with its visible subtree below it', async () => {
    const { json, top, rows } = await walk(steward, 'Org');
    expect(top.nodes).toEqual([]);
    expect(codes((await children(steward, 'Org', 'none')).nodes)).toEqual(['0:E3', '0:HEAD+']);
    expect(codes((await children(steward, 'Org', { level: 0, code: 'HEAD' })).nodes)).toEqual(['0:E1+']);
    expect(codes((await children(steward, 'Org', { level: 0, code: 'E1' })).nodes)).toEqual(['0:E2']);
    expect(rows.find((r) => r.code === 'HEAD')).toMatchObject({ parentLevel: null, parentCode: null });
    expect(json).not.toContain('BOSS');
  });

  test('a recursive attribute hidden by field access puts every member under (none), not on top, and no manager code appears', async () => {
    const all = await walk(reader, 'Org');
    expect(all.top.nodes).toEqual([]);
    expect(codes((await children(reader, 'Org', 'none')).nodes)).toEqual(['0:BOSS', '0:E1', '0:E2', '0:E3', '0:HEAD']);
    expect(all.rows.every((r) => r.parentCode === null && r.parentLevel === null)).toBe(true);
    // Scoped to EMEA as well: BOSS (out of scope) is a manager code the reader must never see.
    const { json, top } = await walk(scopedReader, 'Org');
    expect(top.nodes).toEqual([]);
    expect(codes((await children(scopedReader, 'Org', 'none')).nodes)).toEqual(['0:E1', '0:E2', '0:E3', '0:HEAD']);
    expect(json).not.toContain('BOSS');
  });

  test('publication: a retired ancestor does not flatten the subtree below it', async () => {
    const rel = value(await admin.functions.publishHierarchy.invoke({ input: { modelCode: m, hierarchyCode: 'Cats' } }));
    const pub = (await (await sqlAdmin()).request().input('n', sql.Int, rel.number).query<Record<string, unknown>>(
      `SELECT level, code, parentLevel, parentCode FROM [pub].[${m}_Cats] WHERE releaseNumber = @n AND code IN ('RC', 'RC2', 'PRC', 'RET') ORDER BY level DESC, code`)).recordset;
    expect(pub).toEqual([
      { level: 1, code: 'RC', parentLevel: null, parentCode: null },
      { level: 1, code: 'RC2', parentLevel: 1, parentCode: 'RC' },
      { level: 0, code: 'PRC', parentLevel: 1, parentCode: 'RC2' },
    ]);
  });
});

describe('visibility', () => {
  test('a reader without read on one level gets "Hierarchy not found", as for an unknown code', async () => {
    for (const c of [outsider, admin]) {
      await expect(children(c, c === admin ? 'Nope' : 'Geo', null)).rejects.toThrow('Hierarchy not found');
      await expect(c.functions.readHierarchy.invoke({ input: { modelCode: m, hierarchyCode: c === admin ? 'Nope' : 'Geo', pageSize: 10 } }))
        .rejects.toThrow('Hierarchy not found');
    }
    await expect(admin.functions.readHierarchy.invoke({ input: { modelCode: 'nomodel', hierarchyCode: 'Geo', pageSize: 10 } })).rejects.toThrow('Hierarchy not found');
  });
});
