# Migrating an MDS model

`npm run ops -- mds migrate` moves a Microsoft Master Data Services (MDS) model into Fabric MDM: the model design and the leaf members. Everything goes through the normal Functions, so every member gets the usual checks, history and audit. Whatever it does not migrate is listed, never dropped silently.

## 1. Export a package from MDS

On the MDS server, with the model version you want:

```
MDSModelDeploy createpackage -package <file> -model <name> -version <name> -service <svc> -includedata
```

`-includedata` is needed for the members. The command reads the `.pkg` file; it never talks to MDS. Sample packages (Northwind, MIT) are in [samples/mds/northwind](../samples/mds/northwind).

## 2. Run it

From `app/`, signed in as a global administrator (see [operations.md](operations.md)):

```
npm run ops -- mds migrate --pkg <file> [--apply] [--model-code <code>] [--report <file>] [--deployment <name>]
```

- Without `--apply` it converts, prints the configuration plan, the member counts per entity and the report, and changes nothing.
- With `--apply` it refuses when the conversion has errors; otherwise it applies the configuration, then imports the members of each entity (referenced entities first), as `active`.
- `--model-code` sets the model code instead of deriving it from the MDS name (needed when the name is a reserved schema such as `dbo`). The code must be letters, digits and `_`, starting with a letter, up to 64 characters.
- `--report` also writes the report as JSON.

## 3. Re-running

Running the same package again changes nothing: the configuration plan is empty and every member is unchanged. A member changed in Fabric MDM since the first run is overwritten by the package value, like any import. If a run stops (an invalid member, for example), entities already imported stay. The preview of an entity runs first, so an invalid member stops it before anything is written; but if a commit fails in a later 500-row part, the earlier parts of that entity may already be written. Re-running is safe: fix the cause and run again.

## What becomes what

| MDS | Fabric MDM |
|---|---|
| Model | Model; code from the name, name as is |
| Entity | Entity, `editMode: direct`; reference data (`isReference`) when another entity's domain attribute points at it |
| `Code`, `Name` | Member code and name |
| Free-form Text(n) | `text`, length n (over 4000: no length limit) |
| Free-form Number(d) | `decimal`, precision 38, scale d. A value with more decimals than d is refused, never rounded |
| Free-form DateTime | `date`. A value at midnight becomes `YYYY-MM-DD`; a value with a time of day is a conversion error naming the member |
| Free-form Link | `text`, length from the package |
| Domain-based attribute | `reference` to the domain entity. A domain attribute pointing at its own entity (a recursive hierarchy such as Parent) is a conversion error; derived and recursive hierarchies come with E10 |
| `DisplayWidth`, `SortOrder` | `displayWidth`, `displayOrder` |
| Mandatory | Always `false` (MDS expresses it as a rule, which E13b migrates) |
| Leaf members | Members, `active`, with their values; a domain value becomes the referenced member's code; empty values are left out |

Codes: model, entity and attribute codes take the MDS name with characters outside `[A-Za-z0-9_]` replaced by `_`, a leading digit prefixed with `x`, cut to 64; a clash gets `_2`, `_3` and so on. Every changed code is in the report. **Member codes are never changed**; one is refused (conversion error) only when it is longer than 100 characters, has control or invisible characters, or has leading or trailing whitespace.

Member names are limited to 200 characters (MDS allows 250): a longer name stops the run at that entity, naming the member.

## Not migrated

Reported with the count and the epic that covers it.

| MDS object | Covered by |
|---|---|
| Business rules | E13b |
| Derived hierarchies | E10 |
| Explicit hierarchies, collections, consolidated members, attribute groups | E10b (unscheduled) |
| File attributes | Not scheduled |
| Subscription views | Not scheduled |
| Security (users, permissions) | None: set roles on the Security screen |
| Versions other than the one in the package, transaction history | None |
