// E13a: converts an MDS model deployment package (.pkg XML) into a configuration package plus leaf members.
// Pure: no I/O. The runner applies the result with the ordinary config import and member import.
import { XMLParser } from 'fast-xml-parser';
import { RESERVED_ATTRIBUTE_CODES, RESERVED_SCHEMAS, type MemberValue } from '@rayfin-app/shared';
import { FORMAT, VERSION, type ConfigAttribute, type ConfigEntity, type ConfigHierarchy, type ConfigMember, type ConfigPackage } from './config.js';

export interface MdsIssue { entity?: string; member?: string; message: string }
export interface MdsReportItem { kind: 'notMigrated' | 'renamed'; object: string; detail: string; count?: number; epic?: string }
export interface MdsConversion {
  config: ConfigPackage;                       // exactly one model
  members: Record<string, ConfigMember[]>;     // by entity code; values without empties
  order: string[];                             // entity codes, referenced first (self-references aside)
  hierarchies: ConfigHierarchy[];              // also in config.models[0].hierarchies
  report: MdsReportItem[];
  errors: MdsIssue[];                          // non-empty blocks --apply
  versionName: string | null;
}

const REPEATING = new Set(['Model', 'Entity', 'EntityMemberType', 'MetadataAttribute', 'AttributeGroup', 'EntityMembers', 'Member', 'Attribute',
  'BusinessRule', 'DerivedHierarchy', 'DerivedHierarchyLevel', 'ExplicitHierarchy', 'ExportView', 'Version']);
// trimValues off: member codes must reach the code check exactly as MDS stored them.
const parser = new XMLParser({ removeNSPrefix: true, ignoreAttributes: false, parseTagValue: false, trimValues: false, isArray: (n) => REPEATING.has(n) });

// The parsed DataContract XML is untyped; every read goes through list/text/int.
type X = any;
const list = (v: X): X[] => (Array.isArray(v) ? v : []);
const text = (v: X): string => (typeof v === 'string' ? v : typeof v?.['#text'] === 'string' ? v['#text'] : '');
const int = (v: X): number | null => (/^\d+$/.test(text(v).trim()) ? Number(text(v)) : null);

const MEMBER_CODE = /^\S(?:[^\p{Cc}]{0,98}\S)?$/u; // same rule as memberCodeError in functions (plus length and Cf checks at the call)
const MIDNIGHT = /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0*)?$/;

/** `[A-Za-z0-9_]`, starting with a letter, at most 64; `taken` holds lower-case codes in use and gets the result. */
function deriveCode(name: string, taken: Set<string>): string {
  let base = name.replace(/[^A-Za-z0-9_]/g, '_');
  if (!/^[A-Za-z]/.test(base)) base = `x${base}`;
  base = base.slice(0, 64);
  let code = base;
  for (let i = 2; taken.has(code.toLowerCase()); i++) code = `${base.slice(0, 64 - `_${i}`.length)}_${i}`;
  taken.add(code.toLowerCase());
  return code;
}

export function convertPackage(xml: string, o: { modelCode?: string; now?: Date } = {}): MdsConversion {
  let pkg: X;
  try { pkg = parser.parse(xml)?.Package; } catch (e) { throw new Error(`Not an MDS model package: ${(e as Error).message}`); }
  const models = list(pkg?.metadata?.Models?.Model);
  if (models.length !== 1) throw new Error('Not an MDS model package: expected Package/metadata/Models with exactly one Model');
  const model = models[0];

  const errors: MdsIssue[] = [];
  const report: MdsReportItem[] = [];
  const renamed = (object: string, name: string, code: string) => { if (code !== name) report.push({ kind: 'renamed', object, detail: `code ${code}` }); };
  const notMigrated = (object: string, count: number, epic?: string) => {
    if (count) report.push({ kind: 'notMigrated', object, detail: epic ? `not migrated, covered by ${epic}` : 'not migrated', count, ...(epic ? { epic } : {}) });
  };

  const modelName = text(model.Identifier?.Name);
  let modelCode = o.modelCode;
  if (!modelCode) {
    modelCode = deriveCode(modelName, new Set());
    if (RESERVED_SCHEMAS.includes(modelCode.toLowerCase())) errors.push({ message: `Model code ${modelCode} is reserved; choose another with --model-code` });
    renamed(`model ${modelName}`, modelName, modelCode);
  }

  // Entities and their leaf attributes.
  const entityTaken = new Set<string>();
  let attributeGroups = 0;
  const entities = list(model.Entities?.Entity).map((e: X) => {
    const name = text(e.Identifier?.Name);
    const code = deriveCode(name, entityTaken);
    renamed(`entity ${name}`, name, code);
    const types = list(e.MemberTypes?.EntityMemberType);
    const attrs = types.flatMap((t) => list(t.Attributes?.MetadataAttribute)).filter((a) => text(a.Identifier?.MemberType) === 'Leaf');
    for (const t of types) attributeGroups += list(t.AttributeGroups?.AttributeGroup).length;
    return { name, code, attrs };
  });
  const entityCode = new Map(entities.map((e) => [e.name, e.code]));

  const config: ConfigEntity[] = [];
  const attrCode = new Map<string, Map<string, ConfigAttribute>>(); // entity name -> MDS attribute name -> attribute
  const refs = new Map<string, Set<string>>(); // entity code -> codes it references
  for (const e of entities) {
    const taken = new Set(RESERVED_ATTRIBUTE_CODES);
    const byName = new Map<string, ConfigAttribute>();
    refs.set(e.code, new Set());
    for (const a of e.attrs) {
      if (text(a.IsCode) === 'true' || text(a.IsName) === 'true') continue; // they become member code and name
      const name = text(a.Identifier?.Name);
      const kind = text(a.AttributeType), dt = text(a.DataType), info = int(a.DataTypeInformation);
      if (kind === 'File') { report.push({ kind: 'notMigrated', object: `attribute ${e.name}.${name}`, detail: 'File attribute' }); continue; }
      let shape: Pick<ConfigAttribute, 'dataType' | 'length' | 'precision' | 'scale' | 'reference'>;
      if (kind === 'Domain') {
        const target = entityCode.get(text(a.DomainEntityId?.Name));
        if (!target) { errors.push({ entity: e.name, message: `Attribute ${name} points at an entity not in the package: ${text(a.DomainEntityId?.Name)}` }); continue; }
        shape = { dataType: 'reference', length: null, precision: null, scale: null, reference: { modelCode, entityCode: target } };
        refs.get(e.code)!.add(target);
      } else if (dt === 'Number') {
        shape = { dataType: 'decimal', length: null, precision: 38, scale: info ?? 0, reference: null };
      } else if (dt === 'DateTime') {
        shape = { dataType: 'date', length: null, precision: null, scale: null, reference: null };
      } else if (dt === 'Text' || dt === 'Link') {
        shape = { dataType: 'text', length: info !== null && info > 0 && info <= 4000 ? info : null, precision: null, scale: null, reference: null };
      } else {
        report.push({ kind: 'notMigrated', object: `attribute ${e.name}.${name}`, detail: `${kind} ${dt} attribute` });
        continue;
      }
      const code = deriveCode(name, taken);
      renamed(`attribute ${e.name}.${name}`, name, code);
      byName.set(name, {
        code, name, ...shape, mandatory: false, defaultValue: null, displayOrder: int(a.SortOrder) ?? byName.size + 1,
        displayWidth: int(a.DisplayWidth), description: null, isSensitive: false,
      });
    }
    attrCode.set(e.name, byName);
    config.push({
      code: e.code, name: e.name, description: null, isReference: false, editMode: 'direct', scopeAttrs: [null, null, null],
      attributes: [...byName.values()], fieldAccess: [], duplicateRules: [],
    });
  }
  for (const e of config) e.isReference = [...refs].some(([from, r]) => from !== e.code && r.has(e.code));

  // Referenced entities first; whatever is left over sits on a cycle. A self-reference is loaded in a second pass by the runner.
  const order: string[] = [];
  while (order.length < config.length) {
    const next = config.filter((e) => !order.includes(e.code) && [...refs.get(e.code)!].every((r) => r === e.code || order.includes(r)));
    if (!next.length) {
      const left = config.filter((e) => !order.includes(e.code)).map((e) => e.code);
      errors.push({ message: `Domain attributes form a cycle between entities: ${left.join(', ')}` });
      order.push(...left);
      break;
    }
    order.push(...next.map((e) => e.code));
  }

  // Leaf members; other member types are counted for the report.
  const members: Record<string, ConfigMember[]> = Object.fromEntries(config.map((e) => [e.code, []]));
  let consolidated = 0, collections = 0;
  for (const em of list(pkg.masterData?.EntityMembers)) {
    const ename = text(em.EntityId?.Name);
    const byName = attrCode.get(ename);
    for (const m of list(em.Members?.Member)) {
      const type = text(m.MemberId?.MemberType) || text(em.MemberType);
      if (type === 'Consolidated') consolidated++;
      if (type === 'Collection') collections++;
      if (type !== 'Leaf') continue;
      const code = text(m.MemberId?.Code);
      if (!byName) { errors.push({ entity: ename, member: code, message: `Member of an entity not in the package metadata: ${ename}` }); continue; }
      if (!MEMBER_CODE.test(code) || code.length > 100 || /[\p{Cc}\p{Cf}]/u.test(code)) {
        errors.push({ entity: ename, member: code, message: 'Member code not allowed: up to 100 characters, without control or invisible characters or spaces at either end' });
        continue;
      }
      const values: Record<string, MemberValue> = {};
      for (const v of list(m.Attributes?.Attribute)) {
        const a = byName.get(text(v.Identifier?.Name));
        if (!a) continue;
        let value = a.dataType === 'reference' ? text(v.Value?.Code) : text(v.Value);
        // Nil or empty means no value; anything else without a Code cannot be resolved.
        const given = typeof v.Value === 'string' ? v.Value !== '' : !!v.Value && Object.keys(v.Value).some((k) => !k.startsWith('@_'));
        if (value === '' && a.dataType === 'reference' && given) {
          errors.push({ entity: ename, member: code, message: `${a.name}: domain value has no member code` });
          continue;
        }
        if (value === '') continue;
        if (a.dataType === 'date') {
          const d = MIDNIGHT.exec(value);
          if (!d) { errors.push({ entity: ename, member: code, message: `${a.name}: ${value} has a time of day; only dates migrate` }); continue; }
          value = d[1];
        }
        values[a.code] = value;
      }
      members[entityCode.get(ename)!].push({ code, name: text(m.MemberId?.Name) || null, values });
    }
  }

  // Derived hierarchies: levels bottom up (highest LevelNumber first); the first visible level is the leaf.
  const hierarchies: ConfigHierarchy[] = [];
  const hierarchyTaken = new Set(config.map((e) => e.code.toLowerCase()));
  for (const h of list(model.DerivedHierarchies?.DerivedHierarchy)) {
    const name = text(h.Identifier?.Name);
    const object = `derived hierarchy ${name}`;
    const levels = list(h.Levels?.DerivedHierarchyLevel).sort((a, b) => (int(b.LevelNumber) ?? 0) - (int(a.LevelNumber) ?? 0));
    let leaf: string | null = null, at = ''; // MDS entity names: the leaf, and the entity the chain has reached
    const steps: { attributeCode: string }[] = [];
    let why: string | null = null, hidden = false, recursive = false;
    for (const l of levels) {
      const lname = text(l.DisplayName) || text(l.Identifier?.Name);
      if (text(l.IsVisible) === 'false') { hidden = true; report.push({ kind: 'notMigrated', object: `${object}, level ${lname}`, detail: 'hidden level' }); continue; }
      const type = text(l.ForeignType);
      if (leaf === null) {
        leaf = at = text(l.EntityId?.Name);
        if (!entityCode.has(at)) { why = `level ${lname} is on an entity not in the package`; break; }
        continue;
      }
      if (recursive) { why = 'a recursive level must be the top level'; break; }
      if (type !== 'DBA') { why = `level ${lname} is a ${type} level`; break; }
      if (text(l.ForeignEntityId?.Name) !== at) { why = `level ${lname} does not chain to the level below${hidden ? ' once hidden levels are left out' : ''}`; break; }
      const a = attrCode.get(at)?.get(text(l.ForeignId?.Name));
      if (!a?.reference) { why = `level ${lname}: attribute ${at}.${text(l.ForeignId?.Name)} is not a migrated domain attribute`; break; }
      recursive = a.reference.entityCode === entityCode.get(at);
      steps.push({ attributeCode: a.code });
      at = text(l.EntityId?.Name);
    }
    if (!why && (steps.length < 1 || steps.length > 9)) why = `${steps.length} levels above the leaf; 1 to 9 migrate`;
    if (why) { report.push({ kind: 'notMigrated', object, detail: why }); continue; }
    if (text(h.AnchorNullRecursions) === 'false') {
      report.push({ kind: 'notMigrated', object, detail: 'AnchorNullRecursions false: Fabric MDM always shows members without a parent at the top' });
    }
    const code = deriveCode(name, hierarchyTaken);
    renamed(object, name, code);
    hierarchies.push({ code, name, description: null, leaf: { modelCode, entityCode: entityCode.get(leaf!)! }, steps });
  }

  notMigrated('business rules', list(pkg.businessRuleSet?.BusinessRules?.BusinessRule).length, 'E13b');
  // Listed on the model and again on their entity: count each once.
  notMigrated('explicit hierarchies', new Set([model, ...list(model.Entities?.Entity)]
    .flatMap((x) => list(x.ExplicitHierarchies?.ExplicitHierarchy).map((h) => text(h.Identifier?.Id) || text(h.Identifier?.Name)))).size, 'E10b');
  notMigrated('attribute groups', attributeGroups, 'E10b');
  notMigrated('collections', collections, 'E10b');
  notMigrated('consolidated members', consolidated, 'E10b');
  notMigrated('subscription views', list(pkg.exportViews?.ExportView).length);

  return {
    config: { format: FORMAT, version: VERSION, exportedAt: (o.now ?? new Date()).toISOString(), models: [{ code: modelCode, name: modelName, description: null, entities: config, ...(hierarchies.length ? { hierarchies } : {}) }] },
    members, order, hierarchies, report, errors,
    versionName: text(list(model.Versions?.Version)[0]?.Identifier?.Name) || null,
  };
}
