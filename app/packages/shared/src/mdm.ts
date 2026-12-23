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
    | 'transition' | 'duplicate' | 'invalid' | 'notSupported' | 'forbiddenField' | 'lastAdmin' | 'approvalRequired' | 'pending' | 'rule' | 'locked';
  message: string;
  /** The English message with {placeholders}, and their values: the key for a translated UI (1.2). Absent on errors made in the browser. */
  template?: string;
  params?: Record<string, string | number | null>;
}

export type Operand = { field: string } | { value: string | number | boolean | null };
export type Condition =
  | { all: Condition[] } | { any: Condition[] } | { not: Condition }
  | { field: string; op: 'eq' | 'ne' | 'gt' | 'ge' | 'lt' | 'le'; to: Operand }
  | { field: string; op: 'between'; from: Operand; to: Operand }
  | { field: string; op: 'blank' | 'notBlank' }
  | { field: string; op: 'contains' | 'startsWith' | 'endsWith'; to: Operand }
  | { field: string; op: 'matches'; pattern: string };
export type RuleAction =
  | { kind: 'required'; field: string }
  | { kind: 'invalid'; field: string }
  | { kind: 'compare'; field: string; op: 'eq' | 'ne' | 'gt' | 'ge' | 'lt' | 'le'; to: Operand }
  | { kind: 'length'; field: string; min?: number; max?: number }
  | { kind: 'pattern'; field: string; pattern: string }
  | { kind: 'default'; field: string; to: Operand }
  | { kind: 'derive'; field: string; parts: Operand[] };
export interface RuleDefinition {
  when: Condition | null;
  then: RuleAction[];
  else: RuleAction[];
  severity: 'error' | 'warning';
  message?: string;
}
export interface BusinessRuleDto {
  id: string; name: string; description: string | null; enabled: boolean; priority: number;
  definition: RuleDefinition; updatedBy: string; updatedAt: string;
}
export type ValidationStatus = 'valid' | 'warnings' | 'notValidated';
export interface ValidationIssue {
  ruleId: string | null; ruleName: string | null; field: string | null; template: string; params: Record<string, string>;
}

export type Result<T> = { ok: true; value: T } | { ok: false; errors: FieldError[] };

export interface EntityRef { modelCode: string; entityCode: string }

/** A derived hierarchy: the leaf entity and reference attributes followed bottom up. */
export interface HierarchyDefinition {
  leaf: { modelCode: string; entityCode: string };
  steps: { attributeCode: string }[];
}
export interface HierarchyDto extends HierarchyDefinition {
  code: string; name: string; description: string | null; updatedBy: string; updatedAt: string;
}
/** `null` = the top nodes, `'none'` = the (none) node. */
export type HierarchyParent = { level: number; code: string } | 'none' | null;
export interface HierarchyNode {
  level: number; modelCode: string; entityCode: string; code: string; name: string | null; hasChildren: boolean;
}
export interface HierarchyRow {
  level: number; modelCode: string; entityCode: string; code: string; name: string | null;
  parentLevel: number | null; parentCode: string | null;
}

export interface AccessGrant {
  id: string; userEmail: string; role: Role; modelCode: string | null; entityCode: string | null;
  scopes: [string | null, string | null, string | null]; grantedBy: string | null; grantedAt: string | null;
  inherited: boolean; // true when listed under an entity but granted on its model or globally
}
export interface FieldRule { attributeCode: string; role: Role; access: FieldAccess; isDefault: boolean }
export interface SecurityLogEntry {
  id: number; at: string; byEmail: string; action: 'grant' | 'update' | 'revoke' | 'fieldAccess' | 'owners' | 'retention' | 'jobs' | 'notifications' | 'attribute' | 'businessRule' | 'validate' | 'hierarchy' | 'lock' | 'unlock' | 'commit' | 'entity';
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
  canSubmit: boolean;
  canApprove: boolean;
  owners: string[];
  /** Possible-duplicate rules (B-11): a member matching any rule is flagged, never blocked. */
  duplicateRules: DuplicateRuleDto[];
  /** Retired attributes, for administrators of the entity only. */
  retired?: { code: string; name: string }[];
  /** Administrators only: when a rule last changed, and the start of the last finished validate all (ISO). Rules changed = changed is later than validated. */
  rulesChangedAt?: string | null;
  rulesValidatedAt?: string | null;
}

/** exact: same value (text ignoring case and outer spaces); normalized: also ignoring accents, punctuation and spacing; fuzzy: similar text. */
export type MatchMethod = 'exact' | 'normalized' | 'fuzzy';
/** `field` is `name` or an attribute code; `threshold` (fuzzy only) is the minimum similarity, 0.5..1. */
export interface DuplicateRuleField { field: string; method: MatchMethod; threshold?: number }
/** All fields must match for the rule to match. */
export interface DuplicateRuleDto { id: string; name: string; fields: DuplicateRuleField[] }
/** `score`: 1 for exact/normalized, the similarity for fuzzy (the weakest field of the best rule). `rules`: names of every matching rule. */
export interface DuplicateMatch { code: string; name: string | null; status: MemberStatus; score: number; rules: string[] }
/** `truncated`: the entity was larger than the scan cap and only part of it was checked. */
export interface DuplicateResult { matches: DuplicateMatch[]; truncated: boolean }

export interface ModelDto {
  code: string;
  name: string;
  description: string | null;
  entities: EntityDto[];
  canAdmin: boolean;
  owners: string[];
  /** Derived hierarchies whose every level the caller can read. */
  hierarchies: HierarchyDto[];
  /** Set while the model is locked (E12); every reader sees it. */
  lock: ModelLock | null;
}
/** `at` is ISO. */
export interface ModelLock { by: string; at: string; note: string | null }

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
  /** Only on approval entities with an open request; requestId is null when the viewer can't see it. */
  pending?: { requestId: string | null; mine: boolean };
  /** Outcome of the business rules at the last save or validate all; issues on fields the viewer can't read are masked. */
  validationStatus: ValidationStatus;
  validationIssues: ValidationIssue[];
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
  changeRequestId: string | null;
  approvedBy: string | null;
  restoredFrom: number | null;                     // set on a rollback: the version it restored
}

export interface MemberKey extends EntityRef { code: string }

export interface BatchRowInput { code: string; expectedVersion: number; name?: string | null; values?: Record<string, MemberValue> }
/** One per input row, in input order. */
export type BatchRowResult = { code: string; ok: true; member: MemberRow } | { code: string; ok: false; errors: FieldError[] };

export type ChangeKind = 'create' | 'update' | 'status';
export type ChangeState = 'pending' | 'approved' | 'rejected' | 'withdrawn';
export interface ProposedChange { name?: string | null; values?: Record<string, MemberValue>; status?: MemberStatus }
export interface ChangeRequestSummary extends MemberKey {
  id: string; kind: ChangeKind; state: ChangeState; revision: number;
  requestedBy: string; requestedAt: string; updatedAt: string;
  decidedBy: string | null; decidedAt: string | null;
  channel: 'ui' | 'grid' | 'import' | 'api' | 'rollback'; batchId: string | null; stale: boolean; restoredFrom: number | null;
}
export interface ChangeRequestComment { id: string; author: string; createdAt: string; body: string }
/** A file on a change request (E8). The content comes from `getChangeRequestAttachment`. */
export interface ChangeRequestAttachment { id: string; fileName: string; contentType: string; size: number; uploadedBy: string; uploadedAt: string }

export interface ChangeRequestDetail extends ChangeRequestSummary {
  current: MemberRow | null;                       // masked for the viewer; null for create
  proposed: { name: string | null; status: MemberStatus; values: Record<string, MemberValue>; masked: string[] };
  changedFields: string[];                         // 'name' | 'status' | attribute codes; masked ones included
  comments: ChangeRequestComment[];
  attachments: ChangeRequestAttachment[];
  canDecide: boolean; canEdit: boolean;            // canEdit = requester and pending
}
export type BatchSubmitResult = { code: string; ok: true; request: ChangeRequestSummary } | { code: string; ok: false; errors: FieldError[] };
export type BatchDecideResult = { id: string; ok: true; request: ChangeRequestSummary } | { id: string; ok: false; errors: FieldError[] };

/** A rollback applies directly on a direct entity and becomes a change request on an approval entity. */
export type RollbackResult = { applied: MemberRow } | { request: ChangeRequestSummary };

/** One file row. `name`, value keys and `version` are present only for mapped, non-blank cells. */
export interface ImportRow { code: string; name?: string; version?: number; values: Record<string, MemberValue>; status?: 'draft' | 'active' }
/** `field` is `'name'` or an attribute code; `from` is null for creates and for values the caller can't read. */
export interface ImportChange { field: string; from: MemberValue; to: MemberValue }
export type ImportPreviewRow =
  | {
    code: string; action: 'create' | 'update' | 'unchanged'; baseVersion: number | null; changes: ImportChange[]; duplicates?: string[]; duplicatesUnchecked?: true;
    /** Business-rule warnings the save would store (direct entities). */
    warnings?: ValidationIssue[];
  }
  | { code: string; action: 'error'; errors: FieldError[] };
/** `expectedVersion` null means create. */
export type ImportCommitRow = ImportRow & { expectedVersion: number | null };
export type ImportResultRow = { code: string; ok: true; action: 'created' | 'updated' | 'requested' } | { code: string; ok: false; errors: FieldError[] };
export interface ImportResult { batchId: string | null; rows: ImportResultRow[] }

/** The change request Functions; part of MdmFunctionsSchema. */
export type ChangeRequestFunctionsSchema = {
  submitChangeRequest: { input: { input: MemberKey & { kind: ChangeKind; baseVersion?: number; name?: string | null; values?: Record<string, MemberValue>; status?: MemberStatus; channel?: 'ui' | 'api' } }; output: Result<ChangeRequestSummary> };
  submitChangeRequests: { input: { input: EntityRef & { rows: BatchRowInput[]; channel?: 'grid' | 'api' } }; output: Result<BatchSubmitResult[]> };
  updateChangeRequest: { input: { input: { id: string; expectedRevision: number } & ProposedChange }; output: Result<ChangeRequestSummary> };
  withdrawChangeRequest: { input: { input: { id: string; expectedRevision: number } }; output: Result<ChangeRequestSummary> };
  decideChangeRequest: { input: { input: { id: string; expectedRevision: number; decision: 'approve' | 'reject'; comment?: string } }; output: Result<ChangeRequestSummary> };
  decideChangeRequests: { input: { input: { items: { id: string; expectedRevision: number }[]; decision: 'approve' | 'reject'; comment?: string } }; output: Result<BatchDecideResult[]> };
  listChangeRequests: {
    input: { input: { view: 'toDecide' | 'mine'; state?: ChangeState; modelCode?: string; entityCode?: string; batchId?: string; after?: string; pageSize?: number } };
    output: { rows: ChangeRequestSummary[]; nextCursor: string | null; total: number };
  };
  getChangeRequest: { input: { input: { id: string } }; output: ChangeRequestDetail | null };
  addChangeRequestComment: { input: { input: { id: string; body: string } }; output: Result<ChangeRequestComment> };
  /** Anyone who sees the request, while it is pending. `content` is base64; at most 2 MB and 5 files per request. */
  addChangeRequestAttachment: { input: { input: { id: string; fileName: string; contentType: string; content: string } }; output: Result<ChangeRequestAttachment> };
  /** null when the request or file is not visible. */
  getChangeRequestAttachment: { input: { input: { id: string; attachmentId: string } }; output: { fileName: string; contentType: string; content: string } | null };
  /** The uploader, while the request is pending. */
  deleteChangeRequestAttachment: { input: { input: { id: string; attachmentId: string } }; output: Result<null> };
  rollbackMember: { input: { input: MemberKey & { toVersion: number; expectedVersion: number } }; output: Result<RollbackResult> };
};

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
    input: { input: EntityRef & { code: string; name?: string; description?: string; displayOrder?: number; displayWidth?: number | null; isSensitive?: boolean; retired?: boolean;
      mandatory?: boolean; length?: number | null; precision?: number; scale?: number; defaultValue?: string | null } };
    output: Result<AttributeDto>;
  };
  setScopeAttrs: { input: { input: EntityRef & { scopeAttrs: ScopeAttrs } }; output: Result<EntityDto> };
  setEditMode: { input: { input: EntityRef & { editMode: 'direct' | 'approval' } }; output: Result<EntityDto> };
  queryMembers: { input: { input: MemberQuery }; output: { rows: MemberRow[]; nextCursor: string | null; total?: number } };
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
  /** Batch save: at most 500 rows, each saved on its own; history channel `grid` when the caller says so, else `api`. */
  updateMembers: { input: { input: EntityRef & { rows: BatchRowInput[]; channel?: 'grid' | 'api' } }; output: Result<BatchRowResult[]> };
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
  /** Dry run of up to 500 import rows through the normal save checks; nothing is written. */
  previewImport: { input: { input: EntityRef & { rows: ImportRow[] } }; output: Result<ImportPreviewRow[]> };
  importMembers: { input: { input: EntityRef & { rows: ImportCommitRow[]; batchId?: string } }; output: Result<ImportResult> };
  /** Administrators; creates when `id` is absent, else replaces the rule. At most 10 rules per entity. */
  saveDuplicateRule: { input: { input: EntityRef & { id?: string; name: string; fields: DuplicateRuleField[] } }; output: Result<DuplicateRuleDto> };
  deleteDuplicateRule: { input: { input: EntityRef & { id: string } }; output: Result<null> };
  /** Administrators of the entity: its business rules, enabled and disabled. */
  listBusinessRules: { input: { input: EntityRef }; output: Result<BusinessRuleDto[]> };
  /** Administrators; creates when `id` is absent, else replaces the rule. */
  saveBusinessRule: { input: { input: EntityRef & { id?: string; name: string; description?: string | null; enabled: boolean; priority: number; definition: RuleDefinition } }; output: Result<BusinessRuleDto> };
  deleteBusinessRule: { input: { input: EntityRef & { id: string } }; output: Result<null> };
  /** Administrators of the model, who must read every level's entity; creates or replaces by code. Logged as `hierarchy`. */
  saveHierarchy: { input: { input: HierarchyDefinition & { modelCode: string; code: string; name: string; description?: string | null } }; output: Result<HierarchyDto> };
  /** Administrators of the model. Logged as `hierarchy`. */
  deleteHierarchy: { input: { input: { modelCode: string; code: string } }; output: Result<null> };
  /** Readers of every level: one page of a node's children (`parent: null` = top nodes, `'none'` = the (none) node), level descending then code. `hasNone`: the (none) node has members (show it after the top nodes). */
  getHierarchyChildren: {
    input: { input: { modelCode: string; hierarchyCode: string; parent: HierarchyParent; pageSize: number; after?: string } };
    output: { nodes: HierarchyNode[]; nextCursor: string | null; hasNone: boolean };
  };
  /** Readers of every level: every node once with its parent, level descending then code. */
  readHierarchy: { input: { input: { modelCode: string; hierarchyCode: string; pageSize: number; after?: string } }; output: { rows: HierarchyRow[]; nextCursor: string | null } };
  /** Administrators of the model; appends the active members (no caller scope) to pub.<model>_<hierarchy> as the next release. Refused while a step's attribute is sensitive. */
  publishHierarchy: { input: { input: { modelCode: string; hierarchyCode: string; note?: string } }; output: Result<HierarchyReleaseDto> };
  /** Administrators of the model; newest first. */
  listHierarchyReleases: { input: { input: { modelCode: string; hierarchyCode: string } }; output: HierarchyReleaseDto[] };
  /** Administrators of the model; refused while locked. Optional `note` (at most 500 characters). Logged as `lock`. */
  lockModel: { input: { input: { modelCode: string; note?: string } }; output: Result<ModelLock> };
  /** Administrators of the model; refused while open. Logged as `unlock`. */
  unlockModel: { input: { input: { modelCode: string } }; output: Result<null> };
  /** Administrators of the model, on a locked model: publishes every entity and hierarchy as one model version, then unlocks. Optional `label` (at most 200 characters). Logged as `commit`. */
  commitModel: { input: { input: { modelCode: string; label?: string } }; output: Result<ModelVersionDto> };
  /** Readers of the model; newest first. */
  listModelVersions: { input: { input: { modelCode: string } }; output: ModelVersionDto[] };
  /** Administrators of the entity: re-runs the rules over every member (code order, 500 per batch) and stores status and issues only. Call again with `after: nextCursor` and `startedAt` until `nextCursor` is null. */
  validateMembers: { input: { input: EntityRef & { after?: string; startedAt?: string } }; output: Result<{ checked: number; warnings: number; errors: number; nextCursor: string | null; startedAt: string }> };
  /** Possible duplicates of a new or edited member among those the caller can read (best 20). `code`: the member itself, excluded. */
  findDuplicates: { input: { input: EntityRef & { code?: string; name?: string | null; values: Record<string, MemberValue> } }; output: DuplicateResult };
  /** Model or entity administrators; appends a snapshot of the active members to the entity's publication table. */
  publishEntity: { input: { input: EntityRef & { note?: string } }; output: Result<ReleaseDto> };
  /** Anyone with a role on the entity; newest first. */
  listReleases: { input: { input: EntityRef }; output: ReleaseDto[] };
  /** Global administrators. Categories without a policy are kept forever. */
  getRetention: { input: { input: Record<string, never> }; output: RetentionPolicy[] };
  /** Global administrators; `keepDays` 30..36500, or null to keep forever. Logged as `retention`. */
  setRetention: { input: { input: { category: RetentionCategory; keepDays: number | null } }; output: Result<RetentionPolicy | null> };
  /** Global administrators. Counts (dry run) or deletes what the policies expire; `complete: false` means run it again. */
  applyRetention: { input: { input: { dryRun: boolean } }; output: Result<RetentionRun> };
  /** Global administrators. Runs the named jobs, or every enabled due job; rejects when a job failed. */
  runJobs: { input: { input: { jobs?: JobName[]; force?: boolean } }; output: JobOutcome[] };
  /** Global administrators. */
  listJobs: { input: { input: Record<string, never> }; output: { jobs: JobStatus[]; outbox: OutboxCounts } };
  /** Global administrators. Logged as `jobs`. */
  setJobEnabled: { input: { input: { name: JobName; enabled: boolean } }; output: Result<JobStatus> };
  /** Global administrators; exactly one of `id` or `dead: true`. Moves dead deliveries back to pending. Logged as `jobs`. */
  retryOutbox: { input: { input: { id?: number; dead?: boolean } }; output: Result<{ retried: number }> };
  /** Administrators of the model. Whether change requests in the model notify by email and Teams. */
  /** Global administrators; the ops CLI's `alerts check`. Notifies global administrators of failed calls not reported before. At most 500. */
  raiseAlerts: { input: { input: { failures: AlertFailure[] } }; output: Result<{ received: number; new: number; notified: number }> };
  getNotifications: { input: { input: { modelCode: string } }; output: Result<NotificationSetting> };
  /** Administrators of the model. Logged as `notifications`. */
  setNotifications: { input: { input: { modelCode: string; enabled: boolean } }; output: Result<NotificationSetting> };
} & ChangeRequestFunctionsSchema;

/** E7. `changedBy` and `changedAt` are null while the model was never switched on or off (off by default). */
/** A failed call from telemetry: its operation_Id, Function and time. */
export interface AlertFailure { ref: string; functionName: string; at: string }

export interface NotificationSetting { modelCode: string; enabled: boolean; changedBy: string | null; changedAt: string | null }

export type OutboxKind = 'member.changed' | 'request.submitted' | 'request.updated' | 'request.withdrawn'
  | 'request.decided' | 'request.commented' | 'release.published' | 'hierarchy.published' | 'model.locked' | 'model.unlocked' | 'model.committed';
export type JobName = 'outbox' | 'retention';
export type JobOutcomeKind = 'ok' | 'partial' | 'failed';
export interface JobStatus {
  name: JobName; everyMinutes: number; enabled: boolean; running: boolean; dueAt: string;
  lastStartedAt: string | null; lastFinishedAt: string | null; lastOutcome: JobOutcomeKind | null; lastResult: unknown; lastRunBy: string | null;
}
export interface JobOutcome { name: JobName; outcome: JobOutcomeKind | 'skipped'; result: unknown }
export interface OutboxCounts { pending: number; done: number; dead: number }

export type RetentionCategory = 'history' | 'changeRequests' | 'securityLog' | 'releases' | 'outbox' | 'attachments';
export interface RetentionPolicy { category: RetentionCategory; keepDays: number; updatedBy: string; updatedAt: string }
/** `count` is what would be deleted (dry run) or what was deleted. */
export interface RetentionRun {
  dryRun: boolean; complete: boolean;
  categories: { category: RetentionCategory; keepDays: number; cutoff: string; count: number }[];
}

/** One published release of an entity. `table` is the publication table, e.g. `pub.CRM_Customer`. */
/** `modelVersion`: the model version the release belongs to (E12), null when published on its own. */
export interface ReleaseDto { number: number; publishedBy: string; publishedAt: string; memberCount: number; note: string | null; table: string; modelVersion: number | null }
export interface HierarchyReleaseDto { modelCode: string; hierarchyCode: string; number: number; publishedBy: string; publishedAt: string; nodeCount: number; note: string | null; modelVersion: number | null }
/** One committed model version (E12): a release of every entity and hierarchy of the model. */
export interface ModelVersionDto {
  number: number; label: string | null; committedBy: string; committedAt: string;
  releases: { kind: 'entity' | 'hierarchy'; code: string; releaseNumber: number }[];
}

// Names that must never become a model (SQL schema) or an attribute column; lower case.
export const RESERVED_SCHEMAS: readonly string[] = ['mdm', 'dbo', 'sys', 'guest', 'information_schema', 'pub'];
// System columns of every entity table, plus the publication table's own columns.
export const RESERVED_ATTRIBUTE_CODES: readonly string[] = [
  'id', 'code', 'name', 'status', 'scope1', 'scope2', 'scope3', 'version', 'modifiedby', 'modifiedat', 'releasenumber', 'publishedat', 'validationstatus', 'validationissues',
];
