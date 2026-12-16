# E13a: MDS migration, model and members (design)

Date: 2026-12-15. First epic of 2.0 "MDS parity" ([roadmap](2026-12-14-roadmap-design.md), section 5). Decisions marked **(PO)** were made by the human product owner; everything else is a call open to correction.

## 1. Intent

An MDS team moves a model to Fabric MDM with one command: structure and members arrive, every member goes through the same checks, history and audit as any other import, and anything that did not come across is listed, never dropped silently. It is the first thing a migrating team touches, so if it fails nothing after it gets a chance.

## 2. Goals, non-goals, anti-goals

**Goals**
- Read an MDS **model deployment package** (`.pkg`, as written by `MDSModelDeploy createpackage -includedata`).
- Create the model, entities and attributes, then import the members of every entity, in one command.
- A report of everything in the package that was not migrated, and why.
- Re-running on the same package changes nothing the second time.

**Non-goals (this epic)**
- Business rules (E9, E13b), derived hierarchies (E10), explicit hierarchies, collections, consolidated members, attribute groups, subscription views, MDS security and users, versions other than the one in the package, transaction history. They are reported.
- Reading a live MDS database. Stays possible later if a client cannot export a package.
- Renaming member codes.

**Anti-goals**
- Writing to the database directly, past the Functions (no validation, history or audit).
- Changing or inventing data silently: a truncated value, a renamed code or a dropped member nobody is told about.

## 3. Decisions

**(PO), 2026-12-15**
1. Input is the `.pkg` file, not a live MDS database. MDS is removed in SQL Server 2025, so no dev machine can run one; a package works offline and in CI.
2. Reference model: the Microsoft sample packages are not published anywhere reachable, so **Northwind** from [zinykov/NorthwindBI](https://github.com/zinykov/NorthwindBI) (MIT) is used instead. The four packages are committed in `samples/mds/northwind/` with the licence.
3. Approach **B**: convert, plus `--apply` through the existing configuration import and member import.
4. **Member codes keep their MDS form.** The member-code rule is relaxed for every member, not only migration: any printable characters, 1 to 100, no leading or trailing whitespace. The old rule (letter or digit first, then `_ . -`) dates from phase 1 and protects nothing specific; codes in URLs are encoded. It refused the `-1` and `N/A` "unknown" placeholders in three of the four Northwind packages.
5. **Migrated members arrive active.** Import rows take an optional `status`, applied on create only; the migration sends `active`. Without it members land as `draft` and publication serves nothing until someone activates them by hand.

## 4. Approaches

| | How | Trade-off |
|---|---|---|
| A | `mds convert` writes a config package and one CSV per entity; the user imports by hand | Smallest; the hand steps and their order are the workaround 2.0 must remove |
| **B (chosen, PO)** | Same pure converter, plus `--apply`: existing config import, then members through `previewImport`/`importMembers`, referenced entities first | One command, normal checks and audit; a little runner code |
| C | Write straight to the database | Fast; skips validation, history and audit. Ruled out by the anti-goals |

## 5. Design

### Command

```
npm run ops -- mds migrate --pkg <file> [--apply] [--model-code <code>] [--report <file>]
```

- Without `--apply`: converts, prints the plan (the config import plan the runner already prints, plus member counts per entity) and the report. Changes nothing, like every other ops command.
- With `--apply`: refuses if the conversion has errors (section "Errors"); otherwise applies the configuration through the existing `importConfig` runner, then imports each entity's members.
- `--model-code` overrides the derived model code (e.g. when the MDS name is a reserved schema).
- `--report` also writes the report as JSON. Printed always.
- Takes `--deployment` like every ops command and needs a global administrator.

### Parts

- `ops/src/mds.ts`: **pure** converter, no I/O: `convertPackage(xml: string) → { config: ConfigPackage; members: Record<entityCode, ConfigMember[]>; order: entityCode[]; report: Report }`. XML parsing with `fast-xml-parser`, a new dependency of `ops` only (nothing in the tree parses XML; the package is DataContract XML, too irregular for regexes).
- `ops/src/runner.ts`: `importReferenceData` already does preview + commit in chunks for any entity; rename it `importRows` and reuse it for every entity, in `order`.
- `ops/src/cli.ts`: the `mds migrate` command.
- Functions: `MEMBER_CODE` in `member-core.ts` relaxed (decision 4); `ImportRow` and `ImportCommitRow` get optional `status`, used only when the row creates a member and checked like any status; the import preview shows it. The Designer, grid and API docs that state the old code rule are updated.

The config package format does not change: members stay on the side, so `config import` keeps its meaning.

### Mapping

| MDS | Fabric MDM |
|---|---|
| Model | Model. Code from the name (see codes), name as is |
| Entity | Entity, `editMode: direct`. `isReference: true` when another entity's domain attribute points at it |
| `Code`, `Name` system attributes | Member code and name |
| Free-form Text(n) | `text`, length n (over 4000: no length, i.e. unlimited) |
| Free-form Number(d) | `decimal`, precision 38, scale d |
| Free-form DateTime | `date`. MDS writes no time zone and our date type needs one, so a value at midnight becomes `YYYY-MM-DD`; a value with a time of day is a conversion error naming the member |
| Free-form Link | `text`, length from the package |
| Domain-based attribute | `reference` to the domain entity |
| File attribute | Not migrated, reported |
| `DisplayWidth`, `SortOrder` | `displayWidth`, `displayOrder` |
| Mandatory | Always `false`: MDS expresses it as a rule, which E13b migrates |
| Leaf members | Members, status `active`, with their values; a domain value becomes the referenced member's code; empty values are left out (the import refuses blanks) |
| Consolidated members, explicit hierarchies, collections, attribute groups, business rules, derived hierarchies, subscription views, security | Not migrated, reported with the epic that covers them |

### Codes

- Model, entity and attribute codes come from MDS names: characters outside `[A-Za-z0-9_]` become `_`, a leading digit gets an `x` prefix, cut to 64. A clash (with another code or a reserved system field such as `status`) gets a `_2` suffix. Every changed code is in the report with its MDS name; the display name stays the MDS name.
- **Member codes are never changed.** With decision 4, a code is only refused when it is longer than 100 characters, has control characters or leading or trailing whitespace; that is a conversion error naming entity and member.

### Order and re-runs

- Entities are imported so that a referenced entity comes before the entities that point at it (topological order over domain attributes). A cycle is a conversion error.
- Re-running: the config plan is empty, and the preview marks every member unchanged, so nothing is written. A member changed in Fabric MDM since the first run is overwritten by the package value, like any import; the plan shows the update count first.

### Errors and the report

- **Errors** (block `--apply`): unreadable or non-package XML, member code not allowed, a DateTime with a time of day, reference cycle, model code reserved without `--model-code`, a value the target type cannot hold (checked by `previewImport` before any member is written; an entity with invalid rows stops the run, entities already imported stay, re-run is safe).
- **Report** (never blocks): every non-migrated object with its count and the covering epic, every renamed code, the MDS version name read.

### Tests

- Unit (`ops`, no database): `convertPackage` against all four Northwind packages: entity and attribute counts, the Product → Category reference, member counts (87 / 92 / 10 / 349), report lists the 8 business rules and the derived hierarchy. Plus small inline XML cases for code clashes, a bad member code, a cycle and Number scale.
- Unit/integration for the Functions changes: codes `-1`, `N/A` and `A B` accepted, a code with a leading space or a tab refused; an import row with `status: active` creates an active member, the same row on an existing member leaves its status alone.
- Integration (local suite, rayfin-local): `mds migrate --apply` on `ProductNW.pkg`, members active and queryable afterwards with the right references, including Products pointing at Category `-1`; a second run writes nothing.
- Dev workspace: all four Northwind packages migrate, as part of the 2.0 exit.

## 6. Left to the builder

- Exact report wording and JSON shape.
- Chunk size: reuse the runner's `CHUNK`.
- Where in the Designer and docs the old member-code rule is stated (grep).

## 7. Calls made after the builder check (open to correction)

- Midnight DateTime values become plain dates; any other time is an error, not a guess at a time zone.
- `status` on import rows applies on create only, so a re-run or a later import never reactivates a member a steward retired.
