# Requirements

The business requirements this app is built against, restated in neutral form. IDs (B-01..B-32) are used throughout the design, plan and code. Priority: **M** = must have, **G** = good to have.

| ID | Area | Requirement | Priority |
|----|------|-------------|----------|
| B-01 | Business | Admins create and maintain models (a business area, country or similar grouping) | M |
| B-02 | Business | Each model holds entities, like tables inside a database schema | M |
| B-03 | Business | Each entity has configurable attributes: data type, length, precision and display properties | M |
| B-04 | Business | Attributes can be mandatory, have defaults, or allow empty values | M |
| B-05 | Business | Controlled lookup lists (currency, language, country, …) are maintained as reference data | M |
| B-06 | Business | Members move through draft, active, inactive, blocked and retired states; nothing is physically deleted | M |
| B-07 | Business | Members can be searched, filtered, sorted and paged | M |
| B-08 | Business | Authorised users can edit many members at once in a spreadsheet-like grid | M |
| B-09 | Business | Bulk import from Excel and CSV with column mapping, preview and validation | G |
| B-10 | Business | Export of filtered members and hierarchies to Excel or CSV | G |
| B-11 | Business | Possible duplicates are flagged using configurable matching rules | G |
| B-12 | Versioning | Work-in-progress and approved/published versions of the data | G |
| B-13 | Versioning | Earlier values and versions are retained | G |
| B-14 | Versioning | Authorised users can roll back to a valid earlier state | M |
| B-15 | Governance | Each entity records its business owner, data steward and technical owner | G |
| B-16 | Governance | Every change records who, what, when, through which channel, and old and new values | G |
| B-17 | Governance | Change requests can carry comments and optional supporting files | G |
| B-18 | Governance | Configurable retention for audit records, versions, imports and attachments | G |
| B-19 | Security | Users sign in with their organisation's Microsoft Entra ID (single sign-on) | M |
| B-20 | Security | Roles: administrator, steward, requestor, approver, read-only | M |
| B-21 | Security | View and edit rights can be limited per entity | M |
| B-22 | Security | Sensitive attributes can be hidden by role | M |
| B-23 | Security | Members can be limited by scope, such as region, legal entity or business unit | M |
| B-24 | Integration | Secured read APIs for entities, members, reference data and hierarchies | G |
| B-25 | Integration | Secured write APIs for create, update, deactivate and change requests | G |
| B-26 | Integration | Approved data is published to Lakehouse/Warehouse tables | G |
| B-27 | Non-functional | Defined availability, backup, restore, recovery point and recovery time | G |
| B-28 | Non-functional | Logs, metrics, alerts and correlation across UI, API, workflow and publication | G |
| B-29 | Non-functional | Accessible, responsive screens with keyboard support and clear error messages | M |
| B-30 | Operations | Separate environments (e.g. development and production) | M |
| B-31 | Operations | Configuration (and optionally reference data) can be synchronised between environments | M |
| B-32 | Operations | Downstream systems can write changes back into the master data | M |
