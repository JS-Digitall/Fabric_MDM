# Security

## Reporting a vulnerability

Please do not open a public issue for a security problem. Report it privately through GitHub: **Security → Report a vulnerability** on this repository. Include what you found, how to reproduce it, and which version or commit you tested. We aim to answer within five working days.

## Security model in short

- **Sign-in** is Microsoft Entra ID, through Fabric. The app never handles passwords.
- **Authorization lives in the Functions.** Every read and write goes through a Function that checks the caller's MDM role assignments (administrator, steward, requestor, approver, read-only), scoped by model, entity and up to three scope dimensions. The frontend only hides what the server would refuse anyway.
- **Sensitive attributes** are hidden from every role unless a field rule grants access. Field rules can also hide or make read-only ordinary attributes per role.
- **Refusals** throw `Forbidden: …`, which reaches the caller with its message. Other server errors never leak details.
- **Every change** is recorded in member history; role and rule changes go to the security log.
- **Outside systems** use a delegated Entra token of an integration account and are subject to the same checks ([docs/api.md](docs/api.md)).

### What MDM security does not cover

- **OneLake.** Fabric mirrors every SQL table to OneLake, ignoring MDM roles and masking. Anyone with a workspace role or read access to the SQL database can read everything, including sensitive attributes. Give end users no workspace role; share the app item instead. See [docs/deploy.md](docs/deploy.md#data-visibility-in-onelake).
- **Published releases** leave out sensitive attributes but keep values that field rules hide from some roles. A release doesn't change, except that the values of an attribute marked sensitive later are removed from it. Lakehouse readers are governed by workspace and Lakehouse permissions. See [docs/operations.md](docs/operations.md#data-visibility).
- **The app's database identity** on Fabric is the owner of the app item ([docs/operations.md](docs/operations.md#identity)).
