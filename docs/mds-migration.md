# Migrating an MDS model

`npm run ops -- mds migrate` moves a Microsoft Master Data Services (MDS) model into Fabric MDM: the model design, its business rules and the leaf members. Everything goes through the normal Functions, so every member gets the usual checks, history and audit. Whatever it does not migrate is listed, never dropped silently.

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

Running the same package again changes nothing: the configuration plan is empty and every member is unchanged (a member that its own rules rewrite on import may be written again). A member changed in Fabric MDM since the first run is overwritten by the package value, like any import. If a run stops (an invalid member, for example), entities already imported stay. The preview of an entity runs first, so an invalid member stops it before anything is written; but if a commit fails in a later 500-row part, the earlier parts of that entity may already be written. Re-running is safe: fix the cause and run again.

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
| Domain-based attribute | `reference` to the domain entity. One pointing at its own entity (such as Manager or Parent) becomes a reference to that entity; its members are loaded first without it, then it is set, so a member may point at one later in the package. Other cycles between entities are a conversion error |
| Derived hierarchy | Hierarchy of the model (code from the name, as for entities; never an entity's code). The bottom visible level is the leaf, each domain-based level above it a step on that attribute, a recursive level a recursive step (top only). See below for what is not converted |
| `DisplayWidth`, `SortOrder` | `displayWidth`, `displayOrder` |
| Mandatory | Always `false`: MDS expresses it as a business rule, which migrates as one |
| Business rules | Rules of the entity, see [Business rules](#business-rules) |
| Leaf members | Members, `active`, with their values; a domain value becomes the referenced member's code; empty values are left out |

Codes: model, entity and attribute codes take the MDS name with characters outside `[A-Za-z0-9_]` replaced by `_`, a leading digit prefixed with `x`, cut to 64; a clash gets `_2`, `_3` and so on. Every changed code is in the report. **Member codes are never changed**; one is refused (conversion error) only when it is longer than 100 characters, has control or invisible characters, or has leading or trailing whitespace.

Derived hierarchies that do not convert are listed in the report with the reason, and the rest of the model still migrates:

- A many-to-many level or a level over an explicit hierarchy: the hierarchy is skipped.
- A hidden level (`IsVisible` false) is left out and reported. The hierarchy still converts if the remaining levels chain (each level's attribute is on the entity of the level below); otherwise it is skipped.
- More than 9 levels above the leaf, or a recursive level that is not the top level: skipped.
- `AnchorNullRecursions` false is reported, and the hierarchy converts: Fabric MDM always shows members without a parent at the top.

Member names are limited to 200 characters (MDS allows 250): a longer name stops the run at that entity, naming the member.

## Business rules

Rules arrive before the members, so every member is validated as it loads. A migrated check is always a **warning**: a member that breaks it is saved and flagged, and the flag blocks a commit, as in MDS. Make a rule an error in the Designer when it should refuse the save.

A rule converts whole or not at all.

| MDS condition | Rule condition |
|---|---|
| is equal to, is not equal to | equals, differs; against Blank: is blank, is not blank |
| is greater than, is less than (or equal to) | the same comparison |
| is between, is not between | between, not between |
| contains, starts with, ends with, and "does not" | the same comparison, or its opposite |
| contains the pattern, does not contain the pattern | matches, not matches |

| MDS action | Rule action |
|---|---|
| defaults to | default |
| defaults to a concatenated value | derived value, only while the field is blank |
| equals, equals a concatenated value | derived value |
| is required | required |
| is not valid | not valid |
| must be equal to, greater than, less than (or equal to), between | compare |
| must have a minimum or maximum length of | length |
| must contain the pattern | pattern |
| must have one of the following values | not valid, when filled with anything else |

- **And, Or, Not and Else** convert, nested too. A domain attribute's `Code` becomes the domain attribute itself.
- **Order:** MDS runs all defaults, then all changes, then all checks. The rules get new priorities (10, 20, 30…) that keep this order, and a rule that mixes them is split into `<name> (defaults)`, `(changes)` and `(checks)`.
- **Description:** the MDS text of the rule.
- **Disabled on arrival:** check these in the Designer, enable them, and run *Validate all*.
  - A rule that is not *Active* in MDS.
  - A rule that sets a value using an attribute that points at its own entity (such as Manager), because members load first without that attribute.
  - A rule whose pattern uses `\w`, `\W`, `\b` or `\B`: here they know only the letters A to Z, so `^\w+$` would flag *Müller*. Replace `\w` with a list such as `[A-Za-z0-9_À-ÿ]`.
- **Re-running** sets migrated rules back to the package: a severity you raised or a rule you enabled is reset. After re-running a model that was migrated with 2.0, run *Validate all* on each entity: its members were already there, so the new rules have not checked them.
- **Rules you re-created by hand after a 2.0 migration:** a rule with the same name as an MDS rule (ignoring case) is **replaced** by the migrated one, including its severity; one with another name stays, so the check exists twice. Look at the dry run first ("business rule … differs" means it will be replaced), and rename the rules you want to keep or delete the duplicates.

The report lists every rule that was split, disabled or skipped, with the reason; a skipped rule comes with its MDS text.

**Skipped, to be re-created in the Designer where possible:**
- the operators *must be unique*, *defaults to a generated value*, *has changed*, *has not changed*, *contains the subset*, *start workflow* and user-defined scripts;
- a condition on another entity's attribute other than `Code`, or on an attribute that did not migrate;
- a rule on consolidated members, a rule MDS marks as corrupted, or one that sets `Code`;
- a value that does not fit its attribute, such as a number with too many decimals or a date with a time;
- a pattern over 200 characters, or one with .NET syntax that works differently here (`\A`, `\Z`, `\p{Lu}`, `[a-z-[aeiou]]`, `[]a]`, `(?i:…)`, back-references);
- a rule with several actions that changes an attribute its own condition reads and then does more: the later actions would see the changed value;
- *must have one of the following values* when the list is stored as one text with separators.

**Differences from MDS:**
- A comparison, length or pattern check passes when the checked attribute is blank. Add a *required* rule where blanks are wrong. When the attribute it is compared *with* is blank, the check fails.
- The opposite conditions (*is not between*, *does not contain* and so on) are true for a blank value.
- Patterns and text comparisons ignore case.
- MDS cuts off a set value that is longer than its attribute; here it refuses the save. During the migration that stops the run and names the member.
- If a member in the package does not match its own default or change rules, the import applies them. Joined numbers and dates use this app's format (`5.50`, `2020-01-31`), so a joined value can differ from the one MDS built.

## Not migrated

Reported with the count and the epic that covers it.

| MDS object | Covered by |
|---|---|
| Explicit hierarchies, collections, consolidated members, attribute groups | E10b (unscheduled) |
| File attributes | Not scheduled |
| Subscription views | Not scheduled |
| Security (users, permissions) | None: set roles on the Security screen |
| Versions other than the one in the package, transaction history | None |
