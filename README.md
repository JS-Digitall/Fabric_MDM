# Fabric MDM

A reusable master data management app that runs as a Microsoft Fabric App (Rayfin SDK). Admins configure models, entities and attributes at runtime. Stewards maintain records with lifecycle, approvals, history and fine-grained security. Approved data is published to Fabric Lakehouse tables.

**Status:** phase 1 done (local only). Admins design models, entities and attributes in the UI; stewards create, search, sort and retire members, with full history. Runs on rayfin-local and SQL Server; not yet deployed to Fabric.

- Requirements: [docs/requirements.md](docs/requirements.md)
- Design: [docs/superpowers/specs/2026-12-06-fabric-mdm-design.md](docs/superpowers/specs/2026-12-06-fabric-mdm-design.md)
- Developer setup: [docs/dev-setup.md](docs/dev-setup.md)
- App source: [app/](app/)
