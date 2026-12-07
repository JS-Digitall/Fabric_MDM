/**
 * MDM Function contracts, shared by Functions, frontend and tests. Types only:
 * nothing here exists at runtime, so Functions can `import type` it without bundling.
 * Every Function takes one parameter named `input`; callers use `.invoke({ input })`.
 */

export type DataType = 'text' | 'int' | 'decimal' | 'date' | 'bool' | 'reference';
export type MemberStatus = 'draft' | 'active' | 'inactive' | 'blocked' | 'retired';
export type Role = 'administrator' | 'steward' | 'requestor' | 'approver' | 'readonly';
export type Channel = 'ui' | 'grid' | 'import' | 'api' | 'rollback';
export type FieldAccess = 'none' | 'read' | 'write';
export type ScopeAttrs = [string | null, string | null, string | null];

export interface FieldError {
  field: string | null;
  code: 'required' | 'type' | 'tooLong' | 'precision' | 'range' | 'reference' | 'conflict'
    | 'transition' | 'duplicate' | 'invalid' | 'notSupported' | 'forbiddenField' | 'lastAdmin';
  message: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; errors: FieldError[] };

export interface EntityRef { modelCode: string; entityCode: string }

export interface AccessGrant {
  id: string; userEmail: string; role: Role; modelCode: string | null; entityCode: string | null;
  scopes: [string | null, string | null, string | null]; grantedBy: string | null; grantedAt: string | null;
  inherited: boolean; // true when listed under an entity but granted on its model or globally
}
export interface FieldRule { attributeCode: string; role: Role; access: FieldAccess; isDefault: boolean }
export interface SecurityLogEntry {
  id: number; at: string; byEmail: string; action: 'grant' | 'update' | 'revoke' | 'fieldAccess' | 'owners';
  modelCode: string | null; entityCode: string | null; before: unknown; after: unknown;
}
export interface GrantInput { userEmail: string; role: Role; modelCode: string | null; entityCode: string | null; scopes: [string | null, string | null, string | null] }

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
  isSensitive: boolean;
  /** Best case for the caller; a UI hint only. */
  access: FieldAccess;
  /** Readable in every group the caller sees the entity through. */
  filterable: boolean;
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
  owners: string[];
}

export interface ModelDto {
  code: string;
  name: string;
  description: string | null;
  entities: EntityDto[];
  canAdmin: boolean;
  owners: string[];
}

export interface CatalogDto {
  caller: { email: string; canCreateModels: boolean; assignments: AccessGrant[] };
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
  /** Attribute codes left out of `values`. */
  masked: string[];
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
  masked: string[];
}

export interface MemberKey extends EntityRef { code: string }

export interface BatchRowInput { code: string; expectedVersion: number; name?: string | null; values?: Record<string, MemberValue> }
/** One per input row, in input order. */
export type BatchRowResult = { code: string; ok: true; member: MemberRow } | { code: string; ok: false; errors: FieldError[] };

export type MdmFunctionsSchema = {
  getCatalog: { input: { input: Record<string, never> }; output: CatalogDto };
  createModel: { input: { input: { code: string; name: string; description?: string } }; output: Result<ModelDto> };
  createEntity: {
    input: { input: { modelCode: string; code: string; name: string; description?: string; isReference: boolean; scopeAttrs?: ScopeAttrs } };
    output: Result<EntityDto>;
  };
  addAttribute: {
    input: { input: EntityRef & { attribute: Omit<AttributeDto, 'displayOrder' | 'isSensitive' | 'access' | 'filterable'> & { displayOrder?: number; isSensitive?: boolean } } };
    output: Result<AttributeDto>;
  };
  updateAttribute: {
    input: { input: EntityRef & { code: string; name?: string; description?: string; displayOrder?: number; displayWidth?: number | null; isSensitive?: boolean } };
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
  /** Grid save: at most 500 rows, each saved on its own; history channel is always `grid`. */
  updateMembers: { input: { input: EntityRef & { rows: BatchRowInput[] } }; output: Result<BatchRowResult[]> };
  getMemberHistory: { input: { input: MemberKey }; output: HistoryEntry[] };
  listAccess: { input: { input: { modelCode: string | null; entityCode: string | null } }; output: AccessGrant[] };
  grantAccess: { input: { input: GrantInput }; output: Result<AccessGrant> };
  updateAccess: { input: { input: GrantInput & { id: string } }; output: Result<AccessGrant> };
  revokeAccess: { input: { input: { id: string } }; output: Result<null> };
  listScopeValues: { input: { input: EntityRef & { dimension: 1 | 2 | 3 } }; output: { code: string; name: string | null }[] };
  getFieldAccess: { input: { input: EntityRef }; output: FieldRule[] };
  setFieldAccess: { input: { input: EntityRef & { attributeCode: string; role: Role; access: FieldAccess | null } }; output: Result<FieldRule> };
  getSecurityLog: { input: { input: { modelCode: string | null; after?: number } }; output: { entries: SecurityLogEntry[]; next: number | null } };
  setOwners: { input: { input: { modelCode: string; entityCode: string | null; owners: string[] } }; output: Result<string[]> };
};
