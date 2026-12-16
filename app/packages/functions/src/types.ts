/**
 * Function schema types for RayfinClient.
 *
 * AUTO-GENERATED — do not edit manually.
 * Re-generated automatically when function source files change.
 *
 * If this file is not updating automatically, run:
 *   rayfin dev functions apply
 *
 * The schema is a closed object type: only the function names listed
 * below are accepted by RayfinClient.functions.<name>.invoke(...).
 * Adding, renaming, or changing the signature of a udf.func() call
 * regenerates this file and surfaces type errors at every consumer.
 *
 * IMPORTANT: This file must NOT import any Node.js packages — it is
 * resolved by the frontend app's TypeScript compiler.
 */

export type AppFunctionsSchema = {
  raiseAlerts: {
    input: { input: { failures: AlertFailure[] } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: { received: number; new: number; notified: number } };
  };
  getCatalog: {
    input: { input: { [k: string]: never } };
    output: CatalogDto;
  };
  createModel: {
    input: { input: { code: string; name: string; description?: undefined | string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: ModelDto };
  };
  createEntity: {
    input: { input: { modelCode: string; code: string; name: string; description?: undefined | string; isReference: boolean; scopeAttrs?: undefined | { [k: number]: null | string; "0": null | string; "1": null | string; "2": null | string; length: 3; toString: () => string; toLocaleString: { (): string; (locales: string | string[], options?: (NumberFormatOptions & DateTimeFormatOptions) | undefined): string; }; pop: () => string | null | undefined; push: (...items: (string | null)[]) => number; concat: { (...items: ConcatArray<string | null>[]): (string | null)[]; (...items: (string | ConcatArray<string | null> | null)[]): (string | null)[]; }; join: (separator?: string | undefined) => string; reverse: () => (string | null)[]; shift: () => string | null | undefined; slice: (start?: number | undefined, end?: number | undefined) => (string | null)[]; sort: (compareFn?: ((a: string | null, b: string | null) => number) | undefined) => ScopeAttrs; splice: { (start: number, deleteCount?: number | undefined): (string | null)[]; (start: number, deleteCount: number, ...items: (string | null)[]): (string | null)[]; }; unshift: (...items: (string | null)[]) => number; indexOf: (searchElement: string | null, fromIndex?: number | undefined) => number; lastIndexOf: (searchElement: string | null, fromIndex?: number | undefined) => number; every: { <S extends string | null>(predicate: (value: string | null, index: number, array: (string | null)[]) => value is S, thisArg?: any): this is S[]; (predicate: (value: string | null, index: number, array: (string | null)[]) => unknown, thisArg?: any): boolean; }; some: (predicate: (value: string | null, index: number, array: (string | null)[]) => unknown, thisArg?: any) => boolean; forEach: (callbackfn: (value: string | null, index: number, array: (string | null)[]) => void, thisArg?: any) => void; map: <U>(callbackfn: (value: string | null, index: number, array: (string | null)[]) => U, thisArg?: any) => U[]; filter: { <S extends string | null>(predicate: (value: string | null, index: number, array: (string | null)[]) => value is S, thisArg?: any): S[]; (predicate: (value: string | null, index: number, array: (string | null)[]) => unknown, thisArg?: any): (string | null)[]; }; reduce: { (callbackfn: (previousValue: string | null, currentValue: string | null, currentIndex: number, array: (string | null)[]) => string | null): string | null; (callbackfn: (previousValue: string | null, currentValue: string | null, currentIndex: number, array: (string | null)[]) => string | null, initialValue: string ...; reduceRight: { (callbackfn: (previousValue: string | null, currentValue: string | null, currentIndex: number, array: (string | null)[]) => string | null): string | null; (callbackfn: (previousValue: string | null, currentValue: string | null, currentIndex: number, array: (string | null)[]) => string | null, initialValue: string ...; find: { <S extends string | null>(predicate: (value: string | null, index: number, obj: (string | null)[]) => value is S, thisArg?: any): S | undefined; (predicate: (value: string | null, index: number, obj: (string | null)[]) => unknown, thisArg?: any): string | ... 1 more ... | undefined; }; findIndex: (predicate: (value: string | null, index: number, obj: (string | null)[]) => unknown, thisArg?: any) => number; fill: (value: string | null, start?: number | undefined, end?: number | undefined) => ScopeAttrs; copyWithin: (target: number, start: number, end?: number | undefined) => ScopeAttrs; entries: () => ArrayIterator<[number, string | null]>; keys: () => ArrayIterator<number>; values: () => ArrayIterator<string | null>; includes: (searchElement: string | null, fromIndex?: number | undefined) => boolean; flatMap: <U, This = undefined>(callback: (this: This, value: string | null, index: number, array: (string | null)[]) => U | readonly U[], thisArg?: This | undefined) => U[]; flat: <A, D extends number = 1>(this: A, depth?: D | undefined) => FlatArray<A, D>[]; at: (index: number) => string | null | undefined; "__@iterator@536": () => ArrayIterator<string | null>; "__@unscopables@538": { [k: number]: undefined | false | true; length?: undefined | false | true; toString?: undefined | false | true; toLocaleString?: undefined | false | true; pop?: undefined | false | true; push?: undefined | false | true; concat?: undefined | false | true; join?: undefined | false | true; reverse?: undefined | false | true; shift?: undefined | false | true; slice?: undefined | false | true; sort?: undefined | false | true; splice?: undefined | false | true; unshift?: undefined | false | true; indexOf?: undefined | false | true; lastIndexOf?: undefined | false | true; every?: undefined | false | true; some?: undefined | false | true; forEach?: undefined | false | true; map?: undefined | false | true; filter?: undefined | false | true; reduce?: undefined | false | true; reduceRight?: undefined | false | true; find?: undefined | false | true; findIndex?: undefined | false | true; fill?: undefined | false | true; copyWithin?: undefined | false | true; entries?: undefined | false | true; keys?: undefined | false | true; values?: undefined | false | true; includes?: undefined | false | true; flatMap?: undefined | false | true; flat?: undefined | false | true; at?: undefined | false | true; "__@iterator@536"?: undefined | false | true; "__@unscopables@538"?: undefined | false | true } } } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: EntityDto };
  };
  addAttribute: {
    input: { input: EntityRef & { attribute: { length?: undefined | null | number; code: string; name: string; dataType: 'reference' | 'text' | 'int' | 'decimal' | 'date' | 'bool'; precision?: undefined | null | number; scale?: undefined | null | number; mandatory: boolean; defaultValue: null | string; displayWidth: null | number; description: null | string; reference: null | EntityRef } & { displayOrder?: undefined | number; isSensitive?: undefined | false | true } } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: AttributeDto };
  };
  updateAttribute: {
    input: { input: EntityRef & { code: string; name?: undefined | string; description?: undefined | string; displayOrder?: undefined | number; displayWidth?: undefined | null | number; isSensitive?: undefined | false | true; retired?: undefined | false | true; mandatory?: undefined | false | true; length?: undefined | null | number; precision?: undefined | number; scale?: undefined | number; defaultValue?: undefined | null | string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: AttributeDto };
  };
  setScopeAttrs: {
    input: { input: EntityRef & { scopeAttrs: { [k: number]: null | string; "0": null | string; "1": null | string; "2": null | string; length: 3; toString: () => string; toLocaleString: { (): string; (locales: string | string[], options?: (NumberFormatOptions & DateTimeFormatOptions) | undefined): string; }; pop: () => string | null | undefined; push: (...items: (string | null)[]) => number; concat: { (...items: ConcatArray<string | null>[]): (string | null)[]; (...items: (string | ConcatArray<string | null> | null)[]): (string | null)[]; }; join: (separator?: string | undefined) => string; reverse: () => (string | null)[]; shift: () => string | null | undefined; slice: (start?: number | undefined, end?: number | undefined) => (string | null)[]; sort: (compareFn?: ((a: string | null, b: string | null) => number) | undefined) => ScopeAttrs; splice: { (start: number, deleteCount?: number | undefined): (string | null)[]; (start: number, deleteCount: number, ...items: (string | null)[]): (string | null)[]; }; unshift: (...items: (string | null)[]) => number; indexOf: (searchElement: string | null, fromIndex?: number | undefined) => number; lastIndexOf: (searchElement: string | null, fromIndex?: number | undefined) => number; every: { <S extends string | null>(predicate: (value: string | null, index: number, array: (string | null)[]) => value is S, thisArg?: any): this is S[]; (predicate: (value: string | null, index: number, array: (string | null)[]) => unknown, thisArg?: any): boolean; }; some: (predicate: (value: string | null, index: number, array: (string | null)[]) => unknown, thisArg?: any) => boolean; forEach: (callbackfn: (value: string | null, index: number, array: (string | null)[]) => void, thisArg?: any) => void; map: <U>(callbackfn: (value: string | null, index: number, array: (string | null)[]) => U, thisArg?: any) => U[]; filter: { <S extends string | null>(predicate: (value: string | null, index: number, array: (string | null)[]) => value is S, thisArg?: any): S[]; (predicate: (value: string | null, index: number, array: (string | null)[]) => unknown, thisArg?: any): (string | null)[]; }; reduce: { (callbackfn: (previousValue: string | null, currentValue: string | null, currentIndex: number, array: (string | null)[]) => string | null): string | null; (callbackfn: (previousValue: string | null, currentValue: string | null, currentIndex: number, array: (string | null)[]) => string | null, initialValue: string ...; reduceRight: { (callbackfn: (previousValue: string | null, currentValue: string | null, currentIndex: number, array: (string | null)[]) => string | null): string | null; (callbackfn: (previousValue: string | null, currentValue: string | null, currentIndex: number, array: (string | null)[]) => string | null, initialValue: string ...; find: { <S extends string | null>(predicate: (value: string | null, index: number, obj: (string | null)[]) => value is S, thisArg?: any): S | undefined; (predicate: (value: string | null, index: number, obj: (string | null)[]) => unknown, thisArg?: any): string | ... 1 more ... | undefined; }; findIndex: (predicate: (value: string | null, index: number, obj: (string | null)[]) => unknown, thisArg?: any) => number; fill: (value: string | null, start?: number | undefined, end?: number | undefined) => ScopeAttrs; copyWithin: (target: number, start: number, end?: number | undefined) => ScopeAttrs; entries: () => ArrayIterator<[number, string | null]>; keys: () => ArrayIterator<number>; values: () => ArrayIterator<string | null>; includes: (searchElement: string | null, fromIndex?: number | undefined) => boolean; flatMap: <U, This = undefined>(callback: (this: This, value: string | null, index: number, array: (string | null)[]) => U | readonly U[], thisArg?: This | undefined) => U[]; flat: <A, D extends number = 1>(this: A, depth?: D | undefined) => FlatArray<A, D>[]; at: (index: number) => string | null | undefined; "__@iterator@536": () => ArrayIterator<string | null>; "__@unscopables@538": { [k: number]: undefined | false | true; length?: undefined | false | true; toString?: undefined | false | true; toLocaleString?: undefined | false | true; pop?: undefined | false | true; push?: undefined | false | true; concat?: undefined | false | true; join?: undefined | false | true; reverse?: undefined | false | true; shift?: undefined | false | true; slice?: undefined | false | true; sort?: undefined | false | true; splice?: undefined | false | true; unshift?: undefined | false | true; indexOf?: undefined | false | true; lastIndexOf?: undefined | false | true; every?: undefined | false | true; some?: undefined | false | true; forEach?: undefined | false | true; map?: undefined | false | true; filter?: undefined | false | true; reduce?: undefined | false | true; reduceRight?: undefined | false | true; find?: undefined | false | true; findIndex?: undefined | false | true; fill?: undefined | false | true; copyWithin?: undefined | false | true; entries?: undefined | false | true; keys?: undefined | false | true; values?: undefined | false | true; includes?: undefined | false | true; flatMap?: undefined | false | true; flat?: undefined | false | true; at?: undefined | false | true; "__@iterator@536"?: undefined | false | true; "__@unscopables@538"?: undefined | false | true } } } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: EntityDto };
  };
  setEditMode: {
    input: { input: EntityRef & { editMode: 'direct' | 'approval' } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: EntityDto };
  };
  setOwners: {
    input: { input: { modelCode: string; entityCode: null | string; owners: string[] } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: string[] };
  };
  submitChangeRequest: {
    input: { input: MemberKey & { kind: 'create' | 'update' | 'status'; baseVersion?: undefined | number; name?: undefined | null | string; values?: undefined | { [k: string]: null | string | number | false | true }; status?: undefined | 'draft' | 'active' | 'inactive' | 'blocked' | 'retired'; channel?: undefined | 'ui' | 'api' } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: ChangeRequestSummary };
  };
  submitChangeRequests: {
    input: { input: EntityRef & { rows: BatchRowInput[]; channel?: undefined | 'api' | 'grid' } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: ({ code: string; ok: true; request: ChangeRequestSummary } | { code: string; ok: false; errors: FieldError[] })[] };
  };
  updateChangeRequest: {
    input: { input: { id: string; expectedRevision: number } & ProposedChange };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: ChangeRequestSummary };
  };
  withdrawChangeRequest: {
    input: { input: { id: string; expectedRevision: number } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: ChangeRequestSummary };
  };
  decideChangeRequest: {
    input: { input: { id: string; expectedRevision: number; decision: 'approve' | 'reject'; comment?: undefined | string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: ChangeRequestSummary };
  };
  decideChangeRequests: {
    input: { input: { items: { id: string; expectedRevision: number }[]; decision: 'approve' | 'reject'; comment?: undefined | string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: ({ id: string; ok: true; request: ChangeRequestSummary } | { id: string; ok: false; errors: FieldError[] })[] };
  };
  rollbackMember: {
    input: { input: MemberKey & { toVersion: number; expectedVersion: number } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: { applied: MemberRow } | { request: ChangeRequestSummary } };
  };
  listChangeRequests: {
    input: { input: { view: 'toDecide' | 'mine'; state?: undefined | 'pending' | 'approved' | 'rejected' | 'withdrawn'; modelCode?: undefined | string; entityCode?: undefined | string; batchId?: undefined | string; after?: undefined | string; pageSize?: undefined | number } };
    output: { rows: ChangeRequestSummary[]; nextCursor: null | string; total: number };
  };
  getChangeRequest: {
    input: { input: { id: string } };
    output: null | ChangeRequestDetail;
  };
  addChangeRequestComment: {
    input: { input: { id: string; body: string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: ChangeRequestComment };
  };
  addChangeRequestAttachment: {
    input: { input: { id: string; fileName: string; contentType: string; content: string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: ChangeRequestAttachment };
  };
  getChangeRequestAttachment: {
    input: { input: { id: string; attachmentId: string } };
    output: null | { fileName: string; contentType: string; content: string };
  };
  deleteChangeRequestAttachment: {
    input: { input: { id: string; attachmentId: string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: null };
  };
  findDuplicates: {
    input: { input: EntityRef & { code?: undefined | string; name?: undefined | null | string; values: { [k: string]: null | string | number | false | true } } };
    output: DuplicateResult;
  };
  saveDuplicateRule: {
    input: { input: EntityRef & { id?: undefined | string; name: string; fields: DuplicateRuleField[] } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: DuplicateRuleDto };
  };
  deleteDuplicateRule: {
    input: { input: EntityRef & { id: string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: null };
  };
  listBusinessRules: {
    input: { input: EntityRef };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: BusinessRuleDto[] };
  };
  saveBusinessRule: {
    input: { input: EntityRef & { id?: undefined | string; name: string; description?: undefined | null | string; enabled: boolean; priority: number; definition: RuleDefinition } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: BusinessRuleDto };
  };
  deleteBusinessRule: {
    input: { input: EntityRef & { id: string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: null };
  };
  saveHierarchy: {
    input: { input: HierarchyDefinition & { modelCode: string; code: string; name: string; description?: undefined | null | string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: HierarchyDto };
  };
  deleteHierarchy: {
    input: { input: { modelCode: string; code: string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: null };
  };
  getHierarchyChildren: {
    input: { input: { modelCode: string; hierarchyCode: string; parent: null | 'none' | { level: number; code: string }; pageSize: number; after?: undefined | string } };
    output: { nodes: HierarchyNode[]; nextCursor: null | string; hasNone: boolean };
  };
  readHierarchy: {
    input: { input: { modelCode: string; hierarchyCode: string; pageSize: number; after?: undefined | string } };
    output: { rows: HierarchyRow[]; nextCursor: null | string };
  };
  publishHierarchy: {
    input: { input: { modelCode: string; hierarchyCode: string; note?: undefined | string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: HierarchyReleaseDto };
  };
  listHierarchyReleases: {
    input: { input: { modelCode: string; hierarchyCode: string } };
    output: HierarchyReleaseDto[];
  };
  lockModel: {
    input: { input: { modelCode: string; note?: undefined | string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: ModelLock };
  };
  unlockModel: {
    input: { input: { modelCode: string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: null };
  };
  commitModel: {
    input: { input: { modelCode: string; label?: undefined | string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: ModelVersionDto };
  };
  listModelVersions: {
    input: { input: { modelCode: string } };
    output: ModelVersionDto[];
  };
  validateMembers: {
    input: { input: EntityRef & { after?: undefined | string; startedAt?: undefined | string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: { checked: number; warnings: number; errors: number; nextCursor: null | string; startedAt: string } };
  };
  previewImport: {
    input: { input: EntityRef & { rows: ImportRow[] } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: ({ code: string; action: 'create' | 'update' | 'unchanged'; baseVersion: null | number; changes: ImportChange[]; duplicates?: undefined | string[]; duplicatesUnchecked?: undefined | true } | { code: string; action: 'error'; errors: FieldError[] })[] };
  };
  importMembers: {
    input: { input: EntityRef & { rows: (ImportRow & { expectedVersion: null | number })[]; batchId?: undefined | string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: ImportResult };
  };
  runJobs: {
    input: { input: { jobs?: undefined | ('outbox' | 'retention')[]; force?: undefined | false | true } };
    output: JobOutcome[];
  };
  listJobs: {
    input: { input: { [k: string]: never } };
    output: { jobs: JobStatus[]; outbox: OutboxCounts };
  };
  setJobEnabled: {
    input: { input: { name: 'outbox' | 'retention'; enabled: boolean } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: JobStatus };
  };
  retryOutbox: {
    input: { input: { id?: undefined | number; dead?: undefined | false | true } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: { retried: number } };
  };
  queryMembers: {
    input: { input: MemberQuery };
    output: { rows: MemberRow[]; nextCursor: null | string; total?: undefined | number };
  };
  getMember: {
    input: { input: MemberKey };
    output: null | MemberRow;
  };
  getMemberHistory: {
    input: { input: MemberKey };
    output: HistoryEntry[];
  };
  createMember: {
    input: { input: MemberKey & { name?: undefined | null | string; values: { [k: string]: null | string | number | false | true }; channel?: undefined | 'ui' | 'api' } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: MemberRow };
  };
  updateMember: {
    input: { input: MemberKey & { expectedVersion: number; name?: undefined | null | string; values: { [k: string]: null | string | number | false | true }; channel?: undefined | 'ui' | 'api' } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: MemberRow };
  };
  updateMembers: {
    input: { input: EntityRef & { rows: BatchRowInput[]; channel?: undefined | 'api' | 'grid' } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: ({ code: string; ok: true; member: MemberRow } | { code: string; ok: false; errors: FieldError[] })[] };
  };
  setMemberStatus: {
    input: { input: MemberKey & { expectedVersion: number; status: 'draft' | 'active' | 'inactive' | 'blocked' | 'retired'; channel?: undefined | 'ui' | 'api' } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: MemberRow };
  };
  getNotifications: {
    input: { input: { modelCode: string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: NotificationSetting };
  };
  setNotifications: {
    input: { input: { modelCode: string; enabled: boolean } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: NotificationSetting };
  };
  publishEntity: {
    input: { input: EntityRef & { note?: undefined | string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: ReleaseDto };
  };
  listReleases: {
    input: { input: EntityRef };
    output: ReleaseDto[];
  };
  getRetention: {
    input: { input: { [k: string]: never } };
    output: RetentionPolicy[];
  };
  setRetention: {
    input: { input: { category: 'history' | 'changeRequests' | 'securityLog' | 'releases' | 'outbox' | 'attachments'; keepDays: null | number } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: null | RetentionPolicy };
  };
  applyRetention: {
    input: { input: { dryRun: boolean } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: RetentionRun };
  };
  listAccess: {
    input: { input: { modelCode: null | string; entityCode: null | string } };
    output: AccessGrant[];
  };
  grantAccess: {
    input: { input: GrantInput };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: AccessGrant };
  };
  updateAccess: {
    input: { input: GrantInput & { id: string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: AccessGrant };
  };
  revokeAccess: {
    input: { input: { id: string } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: null };
  };
  listScopeValues: {
    input: { input: EntityRef & { dimension: 3 | 2 | 1 } };
    output: { code: string; name: null | string }[];
  };
  getFieldAccess: {
    input: { input: EntityRef };
    output: FieldRule[];
  };
  setFieldAccess: {
    input: { input: EntityRef & { attributeCode: string; role: 'administrator' | 'steward' | 'requestor' | 'approver' | 'readonly'; access: null | 'none' | 'read' | 'write' } };
    output: { ok: false; errors: FieldError[] } | { ok: true; value: FieldRule };
  };
  getSecurityLog: {
    input: { input: { modelCode: null | string; after?: undefined | number } };
    output: { entries: SecurityLogEntry[]; next: null | number };
  };
};
