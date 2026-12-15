# E10: Derived hierarchies (design)

Date: 2026-12-15. Third epic of 2.0 "MDS parity" ([roadmap](2026-12-14-roadmap-design.md), section 5). Closes B-10 (export) and B-24 (hierarchy read). Decisions marked **(PO)** were made by the human product owner; everything else is a call open to correction.

## 1. Intent

MDS teams look at their data as trees built from domain-based attributes (Category → Product, Region → Country → Customer, a manager tree on Employee). E10 gives Fabric MDM the same: a named **derived hierarchy** over reference attributes that already exist, a tree view for stewards, a read API and CSV export for consumers, and a published parent-child table for reports. E13a left self-referencing (recursive) domain attributes as a conversion error "until E10" (E13a ruling R4); E10 lifts that and migrates MDS derived hierarchies.

## 2. Goals, non-goals, anti-goals

**Goals**
- Model administrators define named derived hierarchies per model in the Designer: a leaf entity and a chain of reference attributes going up, optionally topped by one recursive (self-referencing) level.
- Stewards and readers browse a hierarchy as a tree that loads one level at a time, and open any node's member.
- API: hierarchies appear in `getCatalog`; a node's children and the whole tree (paged, parent-child rows) can be read.
- CSV export of a whole hierarchy, and of the member list with its current search and filters (B-10).
- Publishing a hierarchy writes a release into a `pub` table, like entity publication.
- Hierarchies travel in configuration packages.
- MDS migration converts derived hierarchies and self-referencing domain attributes.

**Non-goals (this epic)**
- Editing in the tree: no drag and drop, no moving nodes **(PO)**. A member moves by editing its reference attribute, as today.
- Explicit hierarchies and collections (E10b).
- A stored parent table or closure table (approach B, see 4).
- Excel (.xlsx) files: CSV opens in Excel.
- Refusing saves that would create a loop in a recursive attribute. Loops are handled when reading (see 5).
- Search inside the tree.

**Anti-goals**
- A tree, export, API read or error message that shows a member, value or parent code the caller cannot read through row scope or field access.
- Admin input that becomes SQL text other than through the existing identifier checks (`ident`, `schemaIdent`).
- A CSV cell that Excel runs as a formula.

## 3. Decisions

**(PO), 2026-12-15**
1. **Browse only:** the tree is for viewing; changes go through the normal member edit with its rules, approvals and security.
2. **Approach A:** store the definition, compute the tree when it is read.

**Calls (open to correction), stated to the PO before writing**
3. Members without a parent sit under a `(none)` node, as in MDS.
4. A member whose parent the caller cannot see (parent outside row scope, or the reference attribute hidden by field access) also sits under `(none)`; the hidden parent's code is never shown.
5. Export is CSV only, built from the same reads as the API; the member list gets a CSV export too.

## 4. Approaches

| | How | Trade-off |
|---|---|---|
| **A (chosen, PO)** | Definition stored; children and full trees computed on read with the existing scope and field-access checks; recursion by a recursive CTE with a depth cap | Nothing to keep in sync, all 1.x security applies; a full tree at 100k members is computed per read (as publication already is) |
| B | Definition stored plus a parent table maintained on every save | Fast reads; every save path (form, grid, import, approvals, rollback, status, MDS apply) must update it securely; speed not yet shown to be needed |
| C | No stored definitions, any reference chain on demand | Least code; nothing for MDS migration to map to and no stable publish target; works against parity |

## 5. Design

### Definition

A hierarchy belongs to a model, has a `code` (unique per model, same rules as entity codes), a `name`, an optional `description`, and an ordered list of **levels** from the bottom up:

```ts
interface HierarchyDto {
  code: string; name: string; description: string | null;
  leaf: { modelCode: string; entityCode: string };   // bottom level; the leaf entity belongs to the hierarchy's model
  steps: { attributeCode: string }[];                  // reference attributes, bottom up; 1 to 9 steps
}
```

- Step 1 is a reference attribute of the leaf entity; step *n+1* is a reference attribute of the entity step *n* points to. Levels may cross models, as references do.
- A step whose attribute references its own entity is **recursive**. At most one recursive step, and only as the last (topmost) step. Example: Product.Category → Category, then Category.Parent → Category (recursive) gives a category tree with products at the leaves.
- Levels are named after their entity; the API identifies a level by its index (0 = leaf).
- Stored in a new table (migration 17), like `mdm.BusinessRule`: id, modelId, code, name, description, definition JSON, updatedBy, updatedAt. Who may save or delete: model admins, as for business rules.
- Saving checks that every attribute exists, is not retired, is a reference attribute and chains as above, and that the caller can read every level's entity. Errors use the field-error format (`fe`).
- Retiring an attribute a hierarchy uses is refused naming the hierarchy (as E9's `rulesUsing` does for rules). Deleting an entity a hierarchy uses is refused the same way.

### Tree semantics

- The tree's top nodes are: the members of the top level's entity (for a recursive top level: those with no parent); then a `(none)` node holding every node of a lower level that has no visible parent (decision 3 and 4).
- The children of a node at level *k* (k > 0) are the members of level *k−1* whose step-*k* attribute holds that node's code; for a recursive top level, also members of the same entity whose recursive attribute holds it.
- Retired members are left out, as in reference pickers; their children go under `(none)`.
- **Loops and depth:** a member of a recursive top level that is not reachable from a root within depth 100 (it sits on a loop such as A → B → A, below one, or deeper than 100) appears directly under `(none)` with no parent, and is nobody's child. So every node appears exactly once, in the tree view, `readHierarchy`, export and publication alike. Neither case is an error. *(Builder check, my call.)*
- **Security:** each level's members are filtered by the caller's row scope for that entity, with the same checks as `queryMembers`. A reference value the caller may not read (field access) counts as empty. A hierarchy is listed and readable only if the caller has read permission on every level's entity (role permission, as `scopeFor(..., 'read')` returns non-null; zero visible rows still counts as readable); otherwise it is absent from `getCatalog` and reading it is refused as "not found".
- A node carries: level index, entity code, member code, member name, and `hasChildren` (computed with `EXISTS`, not a count).

### API (B-24)

- `getCatalog`: each `ModelDto` gains `hierarchies: HierarchyDto[]` (only readable ones, see Security).
- `saveHierarchy` / `deleteHierarchy`: admins of the hierarchy's model, who must also have read permission on every level's entity (as creating a reference attribute already requires read on its target). Save is create-or-replace by code. *(Builder check, my call.)*
- `getHierarchyChildren({ modelCode, hierarchyCode, parent: { level, code } | 'none' | null, pageSize, after? })` → `{ nodes, nextCursor }`. `null` = top nodes. Keyset paging by (level, code), since a recursive top's children mix two levels; `pageSize` clamped to 1–500 like `queryMembers`.
- `readHierarchy({ modelCode, hierarchyCode, pageSize, after? })` → `{ rows, nextCursor }`: every node once as `{ level, entityCode, code, name, parentLevel, parentCode }`, parent null for top nodes and `(none)` children. Order: level descending (top first), then code; paging is keyset on (level, code).
- Documented in `docs/api.md` (function reference plus a short "Reading a hierarchy" paragraph in section 5).

### UI

- **Designer:** a "Hierarchies" section per model: list, add, edit, delete. Editing picks the leaf entity, then each step from the reference attributes of the current top entity, and shows a preview line such as "Product → Category → Category (recursive)".
- **Tree view:** reached from the model in the navigation. Expanding a node loads its children (paged with a "Show more" row). Clicking a member opens it in the existing member detail. `(none)` shows only when it has children.
- **Export:** the tree view has "Export CSV" (whole hierarchy, from `readHierarchy`); the member list has "Export CSV" (current search and filters, all readable attributes, from `queryMembers`). Both page through the API in the browser and download one file. No row cap; the button shows progress and can be cancelled. *(Builder check, my call.)*

### CSV format

- UTF-8 with BOM, comma separator, header row, RFC 4180 quoting.
- Member list: `code, name, status, <attribute codes in display order>`. A masked value is written as `(hidden)`, not empty.
- Hierarchy: `level, entity, code, name, parentLevel, parentCode`.
- A cell starting with `=`, `+`, `-`, `@`, tab or carriage return gets a leading `'` (formula injection).

### Publication

- `publishHierarchy({ modelCode, hierarchyCode, note? })`: admins of the hierarchy's model. *(Builder check, my call.)*
- Appends release *n* to a `pub` table with the columns of `readHierarchy` plus `releaseNumber` and `publishedAt`, one row per node, computed for the whole hierarchy with no caller scope (publication sees everything, as for entities) but with the same tree rules as a read (retired members out, loops and depth to `(none)`). Releases are numbered per hierarchy in their own release table (migration 17); `listReleases` for entities is unchanged, and the builder adds a way to list hierarchy releases. *(Builder check, my call.)*
- The table name must not collide with an entity publication table; the builder picks the naming and refuses a collision as entity publication does today.
- Refused while any step's attribute is sensitive (publication leaves sensitive attributes out, and parent codes would reveal them).
- Emits an outbox event for the hierarchy release; the builder extends the outbox kind CHECK and payload as needed (migration 17) so notification subscribers can receive it.

### Configuration packages

`ConfigModel` gains optional `hierarchies` (the definitions above). `plan`/apply in `ops` treats them like business rules: added, replaced when different, target-only ones noted and kept. A hierarchy whose levels reach a model or attribute that exists neither in the package nor in the target is a plan conflict. *(Builder check, my call.)*

### MDS migration (E13a follow-up)

- Self-referencing domain attributes convert to reference attributes on their own entity; the entity-order loop ignores self-references, and apply loads such entities so a member can reference a member that comes later in the package.
- Each MDS `DerivedHierarchy` becomes a hierarchy: levels by `LevelNumber`; `ForeignType` `Entity` is the leaf, `DBA` a step on that attribute, a recursive level a recursive step. Code derived from the MDS name like other codes; the rename lands in the report.
- Not converted, listed in the report: many-to-many levels, levels over explicit hierarchies, hidden levels (`IsVisible` false; the hierarchy converts without them only if the chain stays intact, meaning each remaining step's attribute lives on the entity the step below points to; otherwise it is skipped), and `AnchorNullRecursions` false (reported; Fabric MDM always anchors).
- The "derived hierarchies: not migrated (E10)" report line goes away.
- `docs/mds-migration.md` updated.

## 6. Testing

- Unit: definition checks (chain, one recursive step on top, retired, non-reference), CSV writer (quoting, BOM, injection prefix, `(hidden)`), MDS conversion of ProductNW "by Categories" plus a small inline package with a recursive hierarchy and a self-reference loaded out of order.
- Integration: children and full read over a three-level and a recursive hierarchy; loop and depth cap land under `(none)`; row scope and field access (hidden parent → `(none)`, no hidden code in the response); unreadable level → hierarchy absent; retire refused; publish twice gives releases 1 and 2; sensitive step refused; config package round trip.
- Frontend: Designer section, tree expand and "Show more", both exports.

## 7. Left to the builder

Table and column names, the `pub` table naming, the shape of the outbox payload for hierarchy releases, where the tree view sits in navigation, and the exact CTE. Anything here that turns out to conflict with existing code is a ruling recorded in the plan.
