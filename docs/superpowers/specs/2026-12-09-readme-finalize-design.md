# README for a finished project: design

**Size:** small change (one README rewrite and one new `CHANGELOG.md`).

## Intent

All six phases are done. The README still reads like a project being built, with a phase badge, a phase table and a local-dev quick start. The main reader is now an **organisation deciding whether to adopt** Fabric MDM. After reading, they should know what it does, whether it fits them, and how to get it running in their own Fabric tenant.

- **Goals:** adopter-first order, no phase language, one clear path from "interested" to "deployed", an honest list of limits.
- **Non-goals:** no changes to the docs it links to, apart from what the README hands over to them. No new screenshots.
- **Anti-goals:** losing feature detail that an organisation weighs against MDS, or hiding limits to make the project look more polished.

## Approaches

- **A. Restructure in place, adopter-first (chosen).** Keep the content, reorder it, cut what was only there for development, and link out to the docs.
- **B. Short landing page with a separate `docs/features.md`.** Rejected: the feature detail is what sells the app to adopters, and moving it away makes the project harder to evaluate.

## Design (A)

New order of `README.md`:

1. **Header:** the banner, the one-line pitch, badges (licence MIT, Node ≥ 22.13, runs on Fabric Apps (preview)) in place of "phase 6 of 6", nav links, and the member grid screenshot.
2. **Why Fabric MDM:** a short paragraph on replacing MDS, followed by the existing "Who it is for" table and the glossary.
3. **What you get:** the existing feature sections with the phase wording removed. The "Security" subsection becomes part of the one Security section below.
4. **Requirements:** a Fabric capacity larger than F2, one workspace per environment, an owner account per environment, the first administrator, and a workstation with Node 22.13+, PowerShell 7 and git. Source: `docs/new-client.md` §1.
5. **Get started:** the 7 steps of `new-client.md`, one line each, each linking to that step, with the guide linked as the full instructions.
6. **Run it:** one line each for operations (backup, monitoring), retention, configuration promotion between environments, the API, and Lakehouse publication.
7. **Security:** the two current sections merged into one list, plus the link to SECURITY.md.
8. **Known limits:** the current list, reworded for adopters. "Deployed to a dev workspace only" becomes "so far run on a Fabric dev workspace, not yet in production".
9. **Troubleshooting:** adopter-facing rows first. The local-dev-only rows (Defender and rayfin-local, `MDM_SQL_ADMIN_CONNECTION`) move behind a link to `dev-setup.md`.
10. **Contributing:** 3 or 4 lines linking to `docs/dev-setup.md`, `CONTRIBUTING.md`, the design spec, DESIGN.md and PRODUCT.md, plus the warning not to run `npm run dev` locally.
11. **Licence:** unchanged.

**Removed from the README:**
- The local quick start, the developer command list and the repository layout. `dev-setup.md` and `CONTRIBUTING.md` already cover the quick start and the commands; the repository layout table moves to `CONTRIBUTING.md`.
- The Status section and the phase table. The phase table moves to a new `CHANGELOG.md` as release 1.0 with one line per phase and a link to each PR.

## Left to the builder

The exact wording, and trimming feature bullets that repeat each other.
