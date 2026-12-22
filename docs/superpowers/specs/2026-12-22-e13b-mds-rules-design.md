# E13b: MDS rule migration (design), release 2.1 "MDS rules"

Date: 2026-12-22. Approach and severity approved by the product owner on 2026-12-22; everything else is a call open to correction.

## Intent

`mds migrate` moves an MDS model, its members and its hierarchies, but leaves the business rules to be rebuilt by hand. 2.1 converts them into the rules E9 already stores, and names every rule it cannot express, with the reason.

## Goals, non-goals, anti-goals

- **Goals:** all 8 Northwind rules convert; every operator E9 can express converts; everything else is reported with its MDS text; a second run changes nothing.
- **Non-goals:** no change to the rule engine, the database, the API or the UI. No unique, generated-value or has-changed rules. No rules for consolidated members.
- **Anti-goals:** a rule that silently behaves differently from MDS; a half-converted rule; a conversion that produces a rule the server then refuses (the run would stop half applied).

## Approaches

- **A. Converter only (chosen, PO).** Smallest change; meets the roadmap goal.
- B. Extend the rule engine with unique, generated values and has changed. Fewer skipped rules, but it touches every save path.

Severity: migrated validations are **warnings** (PO). The member saves and is flagged, and the flag blocks a commit, as in MDS; old bad data cannot stop the migration. The alternative, errors, would stop the run at the first invalid member.

## Conversion

**Conditions.** `And` → `all`, `Or` → `any`, `Not` → `not` over `all`; nested nodes recurse. No condition → `when: null`.

| MDS condition | Rule condition |
|---|---|
| IsEqual, IsNotEqual | `eq`, `ne`; against Blank: `blank`, `notBlank` |
| IsGreaterThan, IsGreaterThanOrEqual, IsLessThan, IsLessThanOrEqual | `gt`, `ge`, `lt`, `le` |
| IsBetween, IsNotBetween | `between`, `not between` |
| Contains, StartsWith, EndsWith and their Not forms | `contains`, `startsWith`, `endsWith`, wrapped in `not` |
| ContainsPattern, NotContainsPattern | `matches`, wrapped in `not` |

| MDS action | Phase | Rule action |
|---|---|---|
| DefaultsToValue | default | `default` |
| DefaultsToConcatenatedValue | default | own rule: condition and target `blank` → `derive` |
| EqualsValue, EqualsConcatenatedValue | change | `derive` |
| Mandatory | check | `required` |
| Invalid | check | `invalid` |
| MustBeEqual, MustBeGreaterThan(OrEqual), MustBeLessThan(OrEqual) | check | `compare` |
| MustBeBetween | check | two `compare` actions, `ge` and `le` |
| MinimumLength, MaximumLength | check | `length` |
| MustContainPattern | check | `pattern` |
| AllowableValues | check | own rule: condition, target `notBlank` and equal to none of the values → `invalid` |

**Values.** An attribute of the same entity → `field`; a domain attribute's `Code` → the domain attribute itself (a reference stores the code). A literal must fit the attribute: a number within its scale, a date at midnight in ISO form, text set by a rule within the attribute's length.

**Order.** MDS runs all defaults, then all changes, then all validations, each by priority; E9 runs by priority only. So per entity the converted rules are sorted by phase, then MDS priority, then name, and get priorities 10, 20, 30… A rule with actions of several phases becomes one rule per phase, named `<name> (defaults)`, `(changes)`, `(checks)`. A rule that stays whole keeps its name.

**Else.** Kept as `else`. When only the else side has actions in a phase, the rule is `not` the condition → those actions. Without a condition the else side can never run: it is left out and reported.

**Status.** Only `Active` rules are enabled; any other status arrives disabled and is reported.

**Description.** The MDS text: `MDS: If … then … else …`, at most 1000 characters.

**Skipped whole, reported with the reason:** any other operator (Unique, DefaultsToGeneratedValue, HasChanged, NotChanged, ContainsSubset, NotContainsSubset, StartSiteWorkflow, UserDefinedScript); a lookup of another entity's attribute other than Code; an attribute that did not migrate; a rule on consolidated members; `IsCorrupted`; setting `Code`; ordering or text comparison against Blank; a literal that does not fit; a text operator on a non-text attribute; a pattern over 200 characters, not a valid JavaScript expression, or using .NET syntax that JavaScript reads differently (`\A \Z \z \G \a \e \p \P`, back-references, `[a-z-[aeiou]]`, `[]a]`, inline options); a split rule whose earlier part changes an attribute its condition reads; a condition named in the MDS text but missing from the package; an allowed-values list stored as one text with separators.

**Rules that set a value from a self-reference** (such as Manager) arrive disabled and reported: members load first without that attribute, so the rule would act on an empty value.

**Patterns with `\w`, `\W`, `\b` or `\B`** arrive disabled and reported: JavaScript knows only A to Z there.

**Report.** New kind `changed` for split, disabled and else-dropped rules. `notMigrated` for skipped ones, with epic E10b for consolidated rules.

## Known differences from MDS (documented in mds-migration.md)

- A comparison, length or pattern check passes a blank value; add a `required` rule to refuse blanks.
- A set value longer than its attribute is truncated by MDS; here it refuses the save.
- Members load through the rules, so a member that MDS had not validated may get its derived value on import.

## Verification

Unit: every row of both tables, order, splitting, else, status, each skip reason; every converted definition also passes the server's own `checkDefinition`. Integration: the four Northwind packages migrate with their rules, members end `valid` with unchanged values, a second run plans no steps. Exit criterion on the dev workspace: ProductNW and EmployeeNW end to end; needs the product owner's sign-in.
