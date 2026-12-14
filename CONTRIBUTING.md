# Contributing

Thanks for helping. This is a Microsoft Fabric app built on the Rayfin SDK: a React frontend and TypeScript Functions over a Fabric SQL database.

## Set up

- Local development: [docs/dev-setup.md](docs/dev-setup.md). It runs on **rayfin-local** and SQL Server; never run `npm run dev` or `npx rayfin dev`, which provision in Fabric.
- Deploying to Fabric: [docs/deploy.md](docs/deploy.md).
- Product and design context: [PRODUCT.md](PRODUCT.md), [DESIGN.md](DESIGN.md) and the [master design](docs/superpowers/specs/2026-12-06-fabric-mdm-design.md).

## Before you open a pull request

From `app/`:

```powershell
npm run typecheck
npm run lint
npm test                                        # frontend, with axe checks
npm run -w @rayfin-app/tests test -- --project unit
npm run test:int                                # needs rayfin-local serve and SQL Server; wipes mdm_dev
```

CI (`.github/workflows/ci.yml`) runs the typecheck, lint, the frontend tests and the unit project of the tests package, with no database or Fabric access. Integration tests stay local: run `npm run test:int` before a release.

If you touched Fabric-specific behaviour and have a dev workspace, also run `npm run test:fabric` ([deploy.md](docs/deploy.md#verify-a-deployment)).

## Rules that keep the project healthy

- **Test first.** Write the failing test, then the code. Integration tests go in `app/packages/tests` and run against a real SQL Server.
- **Security lives in the Functions.** Every Function checks the caller's role. A refusal throws `UserThrownError` with a message starting `Forbidden: `; fixable input errors are returned as `{ ok: false, errors }`, never thrown.
- **Migrations are append-only.** Add a new entry with the next version to `app/packages/functions/src/migrations/`; never edit one that has shipped. Each migration runs once in a transaction and is recorded in `mdm.SchemaVersion`. On Fabric the app migrates itself on the first call after a deploy.
- **The API is a contract.** Adding or renaming a Function means updating `MDM_FUNCTION_NAMES` in `app/packages/tests/src/contract.test.ts` and documenting it in [docs/api.md](docs/api.md). The contract test fails if a Function or field error code is missing there.
- **No external CDNs** and no hard-coded client brand ([PRODUCT.md](PRODUCT.md)).
- **Keep each file's existing line endings**; new files use LF.

## Larger changes

Bigger features follow a spec-then-plan workflow:
1. A design spec in `docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md`: intent, goals and non-goals, approaches considered, assumptions.
2. An implementation plan in `docs/superpowers/plans/YYYY-MM-DD-<topic>.md`: small tasks, each with its tests.
3. Implementation task by task, then the README, [CHANGELOG.md](CHANGELOG.md) and PRODUCT.md are updated.

Open an issue first to agree on the direction.

## Repository layout

| Path | What it holds |
|---|---|
| `app/packages/frontend` | React 19, Vite, Tailwind v4 and AG Grid: every screen |
| `app/packages/functions` | The Functions: the only code that reaches SQL Server, plus migrations |
| `app/packages/shared` | Types shared by frontend, Functions and tests |
| `app/packages/tests` | Unit, integration and Fabric verification tests |
| `app/packages/ops` | The ops CLI: configuration export and import, retention |
| `samples/` | A sample model in configuration package format |
| `docs/` | Requirements, dev setup, deploy, operations, new-client guide, API, design specs and implementation plans |

## Commits

Short imperative subject with a conventional prefix and the phase, for example `feat(6b): ops CLI` or `fix(5b): publication retry`. Use `docs`, `test`, `chore` and `refactor` as needed.

## Licence

By contributing you agree that your contribution is licensed under the [MIT licence](LICENSE).
