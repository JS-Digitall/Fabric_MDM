# Changelog

## 1.0.0 (2026-12-09)

First complete release. Built in seven phases, each with a design spec in [docs/superpowers/specs](docs/superpowers/specs/) and a plan in [docs/superpowers/plans](docs/superpowers/plans/).

- **Foundations:** rayfin-local and local SQL Server, scaffold, test harness, feasibility spikes.
- **Metadata and members:** designer for models, entities and attributes; members with lifecycle, search and history ([#2](https://github.com/JS-Digitall/Fabric_MDM/pull/2)).
- **Design framework:** Title Block design system, own UI kit and split-view workspace ([#3](https://github.com/JS-Digitall/Fabric_MDM/pull/3)).
- **Security:** roles, entity, attribute and row scope, sensitive fields, delegated roles, audit log, least privilege ([#4](https://github.com/JS-Digitall/Fabric_MDM/pull/4)).
- **Stewardship:** grid bulk edit with Save all and Excel paste ([#5](https://github.com/JS-Digitall/Fabric_MDM/pull/5)); change requests with approval and comments ([#6](https://github.com/JS-Digitall/Fabric_MDM/pull/6)); member rollback ([#7](https://github.com/JS-Digitall/Fabric_MDM/pull/7)).
- **Data in and out:** import and export of members in CSV and Excel ([#8](https://github.com/JS-Digitall/Fabric_MDM/pull/8)); duplicate rules and the documented API ([#9](https://github.com/JS-Digitall/Fabric_MDM/pull/9)).
- **Fabric:** deploy, separate environments and publication to the Lakehouse ([#10](https://github.com/JS-Digitall/Fabric_MDM/pull/10)).
- **Operations and open-source readiness:** clear refusals on Fabric; retention, backup and monitoring docs; configuration promotion with the ops CLI and a sample model; licence, contributing, security policy and new-client guide ([#11](https://github.com/JS-Digitall/Fabric_MDM/pull/11)).
