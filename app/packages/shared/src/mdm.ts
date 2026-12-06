/**
 * MDM Function contracts, shared by Functions, frontend and tests. Types only:
 * nothing here exists at runtime, so Functions can `import type` it without bundling.
 * Every Function takes one parameter named `input`; callers use `.invoke({ input })`.
 */

export type DataType = 'text' | 'int' | 'decimal' | 'date' | 'bool' | 'reference';
export type MemberStatus = 'draft' | 'active' | 'inactive' | 'blocked' | 'retired';
export type Role = 'administrator' | 'steward' | 'requestor' | 'approver' | 'readonly';
export type Channel = 'ui' | 'grid' | 'import' | 'api' | 'rollback';
export type ScopeAttrs = [string | null, string | null, string | null];

export interface FieldError {
  field: string | null;
  code: 'required' | 'type' | 'tooLong' | 'precision' | 'range' | 'reference' | 'conflict'
    | 'transition' | 'duplicate' | 'invalid' | 'notSupported';
  message: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; errors: FieldError[] };

export interface EntityRef { modelCode: string; entityCode: string }

export interface AttributeDto {
  code: string;
  name: string;
  dataType: DataType;
  length?: number | null;
  precision?: number | null;
  scale?: number | null;
  mandatory: boolean;
  defaultValue: string | null;
  displayOrder: number;
  displayWidth: number | null;
  description: string | null;
  reference: EntityRef | null;
}

export interface EntityDto {
  code: string;
  name: string;
  description: string | null;
  isReference: boolean;
  editMode: 'direct' | 'approval';
  scopeAttrs: ScopeAttrs;
  attributes: AttributeDto[];
  canAdmin: boolean;
  canWrite: boolean;
}

export interface ModelDto {
  code: string;
  name: string;
  description: string | null;
  entities: EntityDto[];
  canAdmin: boolean;
}

export interface CatalogDto {
  caller: { email: string; canCreateModels: boolean };
  models: ModelDto[];
}

/** Decimals and dates travel as strings so no precision is lost in JSON. */
export type MemberValue = string | number | boolean | null;

export interface MemberRow {
  id: string;
  code: string;
  name: string | null;
  status: MemberStatus;
  version: number;
  modifiedBy: string | null;
  modifiedAt: string;
  values: Record<string, MemberValue>;
}

export type FilterOp = 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge' | 'contains' | 'startsWith' | 'in' | 'isNull';
export interface Filter { field: string; op: FilterOp; value?: unknown }
export interface OrderBy { field: string; dir: 'asc' | 'desc' }

export interface MemberQuery extends EntityRef {
  search?: string;
  filters: Filter[];
  orderBy: OrderBy[];
  pageSize: number;
  after?: string;
}

export interface HistoryEntry {
  version: number;
  status: MemberStatus;
  values: Record<string, MemberValue>;
  name: string | null;
  changedBy: string;
  changedAt: string;
  channel: Channel;
}

export interface MemberKey extends EntityRef { code: string }

export type MdmFunctionsSchema = {
  getCatalog: { input: { input: Record<string, never> }; output: CatalogDto };
  createModel: { input: { input: { code: string; name: string; description?: string } }; output: Result<ModelDto> };
  createEntity: {
    input: { input: { modelCode: string; code: string; name: string; description?: string; isReference: boolean; scopeAttrs?: ScopeAttrs } };
    output: Result<EntityDto>;
  };
  addAttribute: {
    input: { input: EntityRef & { attribute: Omit<AttributeDto, 'displayOrder'> & { displayOrder?: number } } };
    output: Result<AttributeDto>;
  };
  updateAttribute: {
    input: { input: EntityRef & { code: string; name?: string; description?: string; displayOrder?: number; displayWidth?: number | null } };
    output: Result<AttributeDto>;
  };
  setScopeAttrs: { input: { input: EntityRef & { scopeAttrs: ScopeAttrs } }; output: Result<EntityDto> };
  queryMembers: { input: { input: MemberQuery }; output: { rows: MemberRow[]; nextCursor: string | null } };
  getMember: { input: { input: MemberKey }; output: MemberRow | null };
  createMember: {
    input: { input: MemberKey & { name?: string | null; values: Record<string, MemberValue>; channel?: 'ui' | 'api' } };
    output: Result<MemberRow>;
  };
  updateMember: {
    input: { input: MemberKey & { expectedVersion: number; name?: string | null; values: Record<string, MemberValue>; channel?: 'ui' | 'api' } };
    output: Result<MemberRow>;
  };
  setMemberStatus: {
    input: { input: MemberKey & { expectedVersion: number; status: MemberStatus; channel?: 'ui' | 'api' } };
    output: Result<MemberRow>;
  };
  getMemberHistory: { input: { input: MemberKey }; output: HistoryEntry[] };
};
