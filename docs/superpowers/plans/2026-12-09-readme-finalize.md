# README for a finished project: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rewrite `README.md` for an organisation deciding whether to adopt Fabric MDM, add `CHANGELOG.md` and move the repository layout table to `CONTRIBUTING.md`.

**Architecture:** Documentation only. Reorder and trim the existing README following the section order in the spec. Content that leaves the README goes to `CHANGELOG.md` (the phase table) and `CONTRIBUTING.md` (the repository layout). Everything else that leaves is already covered by `docs/dev-setup.md`.

**Tech Stack:** GitHub-flavoured Markdown.

**Spec:** `docs/superpowers/specs/2026-12-09-readme-finalize-design.md`

## Global Constraints

- The section order is exactly as listed in the spec's "Design (A)", sections 1 to 11.
- No phase wording anywhere in the README: no "phase", no "(4a, done)", no "Status" section.
- The badges are licence MIT, node ≥ 22.13, and runs on Rayfin / Fabric Apps (preview).
- The limit reads "so far run on a Fabric dev workspace, not yet in production".
- Keep all five existing screenshots, the glossary and the footer trademark line.
- Use plain, direct wording that matches the current README's voice.

## Review Focus

1. **Broken relative links or anchors** after the reorder, especially `#…` anchors into `new-client.md`, `dev-setup.md` and `operations.md`. Expected: every link resolves. This is checked in Task 1, step 3.
2. **README anchors that no longer exist**, such as the nav row pointing to `#quick-start`. Expected: the nav row only lists sections that exist. Checked in Task 1, step 3.
3. **Content that disappears in the move.** Expected: every troubleshooting row and limit is either still in the README or reachable through a link. Checked in Task 1, step 4.

---

### Task 1: Restructure the README, CHANGELOG and CONTRIBUTING

**Files:**
- Modify: `README.md` (whole file)
- Create: `CHANGELOG.md`
- Modify: `CONTRIBUTING.md` (add a "Repository layout" section before "Licence")

- [ ] **Step 1: Write `CHANGELOG.md`.** Add a `## 1.0.0 (2026-12-09)` entry with one line per phase, 0 to 6, taken from the current README's phase table, each linking to its PR at `https://github.com/<owner>/<repo>/pull/N` (owner and repo from `git remote get-url origin`). The PR numbers are: design framework #3, 1 #2, 2 #4, 3a #5, 3b #6, 3c #7, 4a #8, 4b/4c #9, 5 #10, 6 #11. Phase 0 has no PR.
- [ ] **Step 2: Rewrite `README.md`** in the spec's order. Get Started links to `docs/new-client.md#1-prerequisites` … `#7-verify`. Move the repository layout table into `CONTRIBUTING.md`.
- [ ] **Step 3: Check the links.** Run a script that extracts every relative `](path#anchor)` from `README.md`, `CHANGELOG.md` and `CONTRIBUTING.md`, checks that each file exists, and checks that each anchor matches a GitHub-slugged heading in its target file. Expected: 0 broken links.
- [ ] **Step 4: Check that nothing was dropped.** Run `git diff README.md` and confirm that each removed troubleshooting row and each removed limit is still in the README or in `docs/dev-setup.md`. Run `grep -in "phase" README.md` and expect no matches.
- [ ] **Step 5: Commit.** Create the branch `docs/readme-finalize`, commit with the message `docs: README for adopters, CHANGELOG 1.0.0`, and include the spec and this plan.
