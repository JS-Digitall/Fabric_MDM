# Design Framework ("Title Block") Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the improvised phase 1 look with the approved "Title Block" design system:
- tokens;
- a component kit in `src/ui/`;
- a master–detail split;
- `DESIGN.md`;
- all phase 1 screens restyled with the kit.

**Architecture:**
- Tokens live in `global.css` and are checked by a contrast test.
- Presentational components live in `src/ui/` and know nothing about MDM data.
- `src/mdm/` screens compose those components.
- The split view is an `EntityWorkspace` that keeps `MemberList` mounted beside `MemberDetail`.
- A navigation guard in `route.ts` stops hash navigation while the detail has unsaved edits.

**Tech Stack:** React 19, Tailwind v4 `@theme`, AG Grid Community 34, lucide-react, vitest + Testing Library + vitest-axe.

**Spec:** `docs/superpowers/specs/2026-12-06-design-framework-design.md` (read it; it is binding). Product context: `PRODUCT.md`. Reference sketch (local, untracked): `.impeccable/mocks/decision/assigned.html`.

## Global Constraints

- **Commands:**
  - Frontend tests: `cd app/packages/frontend && npx vitest run <path>`.
  - Full validation, from `app/`: `npm run typecheck`, `npm run build`, `npm run lint`, `npm test`.
- **Never run** `npx rayfin up`, `npx rayfin dev`, `rayfin dev functions apply` or `npm run dev`.
- **Never print** `app/packages/tests/.env.local`.
- **No external requests at runtime:** no CDN fonts, icons or CSS.
- **Contrast (WCAG 2.2 AA):**
  - Text at least 4.5:1, and 3:1 for large text.
  - Control borders and focus indicator at least 3:1.
  - Targets at least 24×24 px.
  - Status is never shown by colour alone.
- **Accent use:** the accent (`--color-primary`, `--color-brand`, `--color-ring`, the `--color-accent` tint) is used only for:
  - the current selection;
  - the primary action;
  - focus;
  - links.
- **Weights:** font weights 400 and 600 only.
- **Shape:** radius 4 px on controls and panels; 0 on table cells and the title block. No shadows on surfaces.
- **Motion:**
  - 120 ms ease-out colour transitions on interactive controls only.
  - Button press `scale(0.98)` for 100 ms, not when disabled.
  - Everything off under `prefers-reduced-motion`.
- **Token names:** existing token names keep their meaning. New sizes get new names.
- **Formatting:** dates and numbers go through `Intl`. Decimal strings are never rounded.
- **Commits:** every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never push.

## Review Focus

1. **Navigation guard.** A steward with unsaved edits uses the browser Back button or types a new hash. The edits must survive and the notice must show. (Task 6 pins Back via a `hashchange` test.)
2. **Row update after save.** A save changes a value that the active search or filter excludes. The row is replaced in place and may stay visible until the next query. That is acceptable but must not crash or duplicate the row. (Task 6 test: "updated row replaces by id".)
3. **Decimal display.** A 38-digit decimal shown in the grid and the title block must keep every digit; grouping must not go through `Number`. (Task 3 test on `formatDecimal`.)
4. **Dark mode contrast.** Every promised token pair must also pass in `.dark`. (Task 1 test covers both blocks.)
5. **Retired member.** All actions are hidden, the stage strip shows Retired as current, and the inline confirm can never appear. (Task 7 test.)

---

### Task 1: Tokens, fonts, brand

**Files:**
- Modify: `app/packages/frontend/src/global.css`
- Modify: `app/packages/frontend/index.html`
- Create: `app/packages/frontend/public/brand-mark.svg`
- Delete: `app/packages/frontend/public/fabric-app.svg`
- Create: `app/packages/frontend/src/brand.ts`
- Create: `app/packages/frontend/src/brand-mark.svg`
- Create: `app/packages/frontend/src/ui/tokens.spec.ts`
- Modify: `app/packages/frontend/src/main.tsx` (set `document.title`)

**Interfaces:**
- Produces:
  - Tokens:
    - `--color-status-{draft|active|inactive|blocked|retired}`
    - `--text-110` (11px), `--text-130` (13px), with leading `--leading-110` (16px) and `--leading-130` (20px)
    - the system font stack in `--font-base`, `--font-heading` and `--font-numeric`
    - `--font-monospace`: Cascadia Mono, Consolas, ui-monospace, monospace
  - A `/* BRAND */` block.
  - `src/brand.ts`: `export const appName: string`, `export const logo: string` (an SVG URL).

- [ ] **Step 1: Write the failing contrast test** `src/ui/tokens.spec.ts`.
  - Import `css from '../global.css?raw'`.
  - Parse `--color-*: #hex` from the `@theme` block (light) and from the `.dark` block. Missing dark keys fall back to light.
  - Compute the WCAG relative-luminance contrast.
  - Assert per theme:
    - `foreground`/`background` ≥ 4.5
    - `foreground`/`card` ≥ 4.5
    - `muted-foreground`/`card` ≥ 4.5
    - `muted-foreground`/`background` ≥ 4.5
    - `primary-foreground`/`primary` ≥ 4.5
    - `brand-foreground`/`card` ≥ 4.5 (links)
    - `input`/`card` ≥ 3
    - `ring`/`card` ≥ 3
    - `destructive`/`card` ≥ 4.5
    - each `status-*`/`card` ≥ 4.5
  - Also assert that `index.html` (read with `?raw`) contains no `fonts.googleapis.com`.
- [ ] **Step 2: Run it.** `npx vitest run src/ui/tokens.spec.ts`. Expected: FAIL. The status tokens are missing and the Google Fonts link is present.
- [ ] **Step 3: Implement the tokens.**
  - Light values: exactly the spec's colour table, plus:
    - status text: draft `#8a5a00`, active `#1a7f37`, inactive `#5f6670`, blocked `#b42318`, retired `#6b7178`
    - `--color-hover` `#f0f0ee`
    - `--color-muted` `#f4f4f3`
    - `--color-secondary` `#f0f0ee`
    - `--color-accent-foreground` `#0b4a46`
  - Dark: ground `#17191c`, card `#1f2226`, text `#e6e8eb`, accent `#4fb3a9` with `primary-foreground` `#0d1f1d`. Tune the rest until the test passes.
  - Fonts per spec. `--radius` and `--radius-lg`/`--radius-md` become 4px.
  - Correct the `@theme static` comment: AG Grid reads `--color-*` at runtime.
  - Add base rules:
    - `:focus-visible { outline: 2px solid var(--color-ring); outline-offset: 1px }`
    - `.tabular { font-variant-numeric: tabular-nums }`
    - a `prefers-reduced-motion` block setting `transition: none !important` and `animation: none !important`
  - Remove the three Google Fonts lines from `index.html` and point the favicon at `/brand-mark.svg`.
  - Both SVGs: a 16×16 rounded square, `#11706a`.
  - `main.tsx`: `document.title = appName`.
- [ ] **Step 4: Run it.** Same command. Expected: PASS. Then run `npx vitest run`. Expected: all existing specs pass.
- [ ] **Step 5: Commit.** `feat(ui): Title Block tokens, system fonts, brand slot`.

### Task 2: Base controls (Button, Field, controls, notices)

**Files:**
- Create: `src/ui/button.tsx`
- Create: `src/ui/field.tsx`
- Create: `src/ui/control.ts`
- Create: `src/ui/notice.tsx`
- Create: `src/ui/index.ts` (barrel)
- Create: `src/ui/button.spec.tsx`
- Create: `src/ui/field.spec.tsx`
- Delete: `src/mdm/ui.tsx`
- Modify: `src/mdm/form.ts` (remove `controlClass`; `useAction` stays)
- Modify: every importer of `./ui` and `controlClass` in `src/mdm/`

**Interfaces:**
- Produces:
  - `Button(props: ButtonHTMLAttributes & { variant?: 'primary'|'secondary'|'ghost'|'danger'; size?: 'md'|'sm'; busy?: boolean })`
    - md is 32 px tall, sm is 28 px.
    - `busy` sets `aria-busy`, disables the button and shows a 14 px lucide `Loader2` spinning, while keeping the label so the width holds.
  - `Field({ label, error?, hint?, required?, inline?, capacity?: { used: number; max: number }, className?, children: (p: ControlProps) => ReactNode })`
    - Label in 11px caps style, muted.
    - "required" is shown as text in the label row, right side.
    - The capacity text `used / max` shows when `used >= 0.8 * max`. Over the limit it turns destructive and reads `used / max — too long`.
  - `controlClass: string`: 32 px, `border-input`, radius 4, card ground, hover border darker, `aria-invalid` destructive border, disabled and read-only styles.
  - `FormErrors({ errors })`: unchanged API.
  - `Notice({ tone: 'info'|'warning'|'danger', children, actions?: ReactNode })`: inline bar; `role="alert"` for danger and warning, `role="status"` for info.
  - `ControlProps`: moved here.

- [ ] **Step 1: Write the failing tests.**
  - Button:
    - `busy` sets `aria-busy="true"` and `disabled`.
    - The `danger` variant renders.
    - axe reports no violations.
  - Field:
    - The error becomes `aria-describedby` with `aria-invalid`.
    - Capacity `12/20` is hidden; `16/20` shows "16 / 20"; `21/20` shows "too long".
    - "required" text appears when `required`.
    - axe reports no violations.
- [ ] **Step 2: Run them.** `npx vitest run src/ui`. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement.** Move the code from `mdm/ui.tsx` and `form.ts`, then update the imports in `CatalogDesigner`, `AttributeForm`, `MemberList`, `MemberDetail`, `AppShell` and `valueInput`. Behaviour is unchanged except the new props.
- [ ] **Step 4: Run.** `npx vitest run`. Expected: all pass.
- [ ] **Step 5: Commit.** `feat(ui): base controls in the kit`.

### Task 3: Title Block components and formatting

**Files:**
- Create: `src/ui/format.ts`
- Create: `src/ui/status-badge.tsx`
- Create: `src/ui/title-block.tsx`
- Create: `src/ui/stage-strip.tsx`
- Create: `src/ui/revision-table.tsx`
- Create: `src/ui/data-table.tsx`
- Create: `src/ui/inline-confirm.tsx`
- Create: `src/ui/states.tsx`
- Create: `src/ui/title-block.spec.tsx`
- Create: `src/ui/stage-strip.spec.tsx`
- Create: `src/ui/revision-table.spec.tsx`
- Create: `src/ui/inline-confirm.spec.tsx`
- Create: `src/ui/format.spec.ts`
- Delete: `StatusBadge` from `MemberDetail.tsx`

**Interfaces:**
- Consumes: `TRANSITIONS` and `STATUS_LABEL` from `src/mdm/lifecycle.ts`. Pass them in as props so `src/ui` stays data-agnostic.
- Produces:
  - `formatDateTime(iso: string): string`: `Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' })`.
  - `formatDate(isoDate: string): string`: date-only, parsed as a local date with no timezone shift.
  - `formatDecimal(s: string): string`: groups the integer part with the locale's group separator and uses the locale's decimal separator, by string manipulation (never `Number`). The sign is kept.
  - `formatInt(n: number): string`.
  - `StatusBadge({ status: MemberStatus })`: dot plus word, with `text-[var(--color-status-*)]`.
  - `TitleBlock({ cells: { label: string; value: ReactNode; span?: 1|2|3 }[] })`:
    - a 3-column CSS grid;
    - hairline rules between cells;
    - a `<dl>` with `dt` (11px caps) and `dd` (14px, 600, tabular).
  - `StageStrip({ stages: { id: string; label: string }[]; current: string; reachable: string[]; done: string[] })`:
    - an `<ol aria-label="Lifecycle">`;
    - the current stage has `aria-current="step"`;
    - stage states use a 3 px top rule plus text weight;
    - a visually hidden `Can move to: …` follows the list.
  - `RevisionTable({ rows: { version: number; status: ReactNode; changedAt: string; changedBy: string; channel: string; fields: string[] }[] })`.
  - `changedFields(history: HistoryEntry[]): Map<number, string[]>`, also in `src/ui/revision-table.tsx`:
    - version 1 → `['created']`;
    - otherwise the keys whose JSON value differs from the previous version, plus `name` when the name changed, plus `status` when the status changed.
  - `DataTable({ columns: { key: string; header: string; align?: 'right' }[]; rows: Record<string, ReactNode>[]; caption?: string })`.
  - `InlineConfirm({ label: string; confirmLabel: string; question: string; onConfirm: () => void; disabled?: boolean })`:
    - Shows a danger Button.
    - Clicking it shows `question` with a Confirm (danger) and a Cancel button.
    - Focus moves to Cancel.
    - Escape cancels. It also cancels itself after 10 000 ms.
  - `LoadingState({ label })`, `EmptyState({ title, children? })`, `ErrorState({ title, message, onRetry? })`.
  - `PageHeader({ title: string; meta?: ReactNode; actions?: ReactNode })`: 16 px/600 title, muted meta, actions at the right. Also in `states.tsx`.

- [ ] **Step 1: Write the failing tests.**
  - `formatDecimal('1234567890123456789012345678901234.5678')` in `en-US` equals `'1,234,567,890,123,456,789,012,345,678,901,234.5678'`.
  - `formatDecimal('-0.50')` equals `'-0.50'`.
  - `changedFields`: v1 is `['created']`; v2 changing segment gives `['segment']`; v3 status-only gives `['status']`.
  - StageStrip: current has `aria-current="step"`; the hidden text lists the reachable stages; axe passes.
  - TitleBlock renders `dt`/`dd` pairs and passes axe.
  - InlineConfirm:
    - After the click, focus is on Cancel.
    - Escape restores the button.
    - Confirm calls `onConfirm` once.
    - With fake timers, 10 s restores the button.
- [ ] **Step 2: Run.** `npx vitest run src/ui`. Expected: FAIL.
- [ ] **Step 3: Implement** to the interfaces above, with styles per the spec and the sketch.
- [ ] **Step 4: Run.** `npx vitest run`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(ui): title block, stage strip, revision table, inline confirm`.

### Task 4: Shell and rail

**Files:**
- Modify: `src/mdm/AppShell.tsx`
- Modify: `src/mdm/AppShell.spec.tsx`

**Interfaces:**
- Consumes: `appName` and `logo` from `src/brand.ts`; `Button` from the kit.
- Produces: the shell layout.
  - **Top bar** (44 px, card ground, bottom hairline): logo (20 px), `appName` (14 px, 600), breadcrumb `Model / Entity` (`nav aria-label="Breadcrumb"`; the last item has `aria-current="page"`), caller email, theme toggle.
  - **Rail** (232 px, shell ground):
    - a "Models" caps label, then all models;
    - when the route has a model, an "<Model> entities" caps label with that model's entities;
    - the current item gets the card ground plus a 2 px accent inset edge and weight 600.
  - **Work area:** no padding when the route is `entity`, `member` or `newMember` (the workspace manages its own); 24 px padding otherwise.
  - Loading and error use `LoadingState` and `ErrorState`.

- [ ] **Step 1: Update the spec first.**
  - Assert the breadcrumb shows `CRM / Customer` on an entity route.
  - Assert the rail's entity link has `aria-current="page"`.
  - Assert `document.title` is not changed by the shell (main sets it).
  - Keep the existing assertions. Run axe.
- [ ] **Step 2: Run.** `npx vitest run src/mdm/AppShell.spec.tsx`. Expected: FAIL (no breadcrumb).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** `npx vitest run`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(ui): Title Block shell, rail and breadcrumb`.

### Task 5: Grid theme and member list

**Files:**
- Create: `src/ui/grid-theme.ts`
- Modify: `src/mdm/MemberList.tsx`
- Modify: `src/mdm/MemberList.spec.tsx`

**Interfaces:**
- Produces:
  - `gridTheme`: `themeQuartz.withParams`, with:
    - card background; foreground; `--color-border` rules;
    - header background `--color-muted`;
    - header font size 11, weight 600, caps through `headerTextTransform`, or CSS on `.ag-header-cell-text` in `global.css` if the param is absent;
    - row height 32; header height 32; font size 13; `fontFamily: 'inherit'`;
    - row hover `--color-hover`; selected row `--color-accent`;
    - `wrapperBorderRadius: 0`; `borderRadius: 4`;
    - no wrapper border; the surrounding panel draws it.
  - `MemberList` props gain:
    - `selectedCode?: string`
    - `updated?: MemberRow` (replace by `id` when its `version` is newer)
    - `reloadToken?: number` (refetch when it changes)
    - `onOpen?: (code: string) => void`, defaulting to setting the hash.
  - Row class rules: `is-retired` greys the whole row's text to `--color-status-retired`; `is-selected` gets the accent tint plus a 2 px accent left edge on the first cell.
  - Number columns: right-aligned with `.tabular`; decimals through `formatDecimal`, ints through `formatInt`, dates through `formatDate`.
  - Status column renders `StatusBadge`.
  - **Toolbar:** entity name (16 px, 600), search input, status select, then on the right "Model design" as a ghost link and "New member" (primary).
  - Below: "N shown" and "Load more".

- [ ] **Step 1: Extend the spec.**
  - The status cell shows dot plus word.
  - A retired row carries `is-retired`.
  - `selectedCode` marks the row with `is-selected`.
  - Rendering with `updated` (same id, higher version, new name) shows the new name once.
  - A changed `reloadToken` refetches (mock `mdm` call count goes from 1 to 2).
- [ ] **Step 2: Run.** `npx vitest run src/mdm/MemberList.spec.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** `npx vitest run`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(ui): grid theme and Title Block member list`.

### Task 6: Master–detail split and navigation guard

**Files:**
- Modify: `src/mdm/route.ts`
- Modify: `src/mdm/route.spec.ts`
- Create: `src/mdm/EntityWorkspace.tsx`
- Create: `src/mdm/EntityWorkspace.spec.tsx`
- Create: `src/ui/use-media-query.ts`
- Modify: `src/mdm/AppShell.tsx` (`Page` renders `EntityWorkspace` for the `entity`, `member` and `newMember` routes, keyed by `model/entity` only)
- Modify: `src/test/setup.ts` (the `matchMedia` stub must honour a settable width)

**Interfaces:**
- Produces:
  - `route.ts`:
    - `setNavigationGuard(guard: ((pendingHash: string) => void) | null): void`.
    - While a guard is set, `useRoute`'s `hashchange` handler does three things when the new hash differs from the current route: it restores the previous hash with `history.replaceState` (no new history entry), it does not change the route, and it calls the guard with the new hash.
    - A `beforeunload` listener calls `preventDefault()` while a guard is set.
  - `useMediaQuery(query: string): boolean`.
  - `EntityWorkspace({ catalog, modelCode, entityCode, code?: string; isNew: boolean })`:
    - **Wide** (`(min-width: 1280px)`) with a member or new route: a row with `MemberList` (flex-1, left) and `MemberDetail` (560 px, right, left hairline, own scroll).
    - **Wide** with the entity route: the list only, full width.
    - **Narrow:** the detail replaces the list, with a "Back to list" link.
    - `MemberList` stays mounted across member changes in the wide layout (same React key).
    - It passes `selectedCode`, `updated` and `reloadToken` to the list.
  - `MemberDetail` gains:
    - `onSaved?: (m: MemberRow) => void`, called after update or status change with the reloaded member;
    - `onCreated?: () => void`;
    - `onDirtyChange?: (dirty: boolean) => void`.
  - The workspace sets the navigation guard while the detail is dirty. The guard shows a `Notice tone="warning"` at the top of the detail: "Save or discard your changes first", with "Save" (submits the form) and "Discard" (resets the form, clears the guard and then navigates to the attempted hash, which the guard receives as `pendingHash`).

- [ ] **Step 1: Write the failing tests.**
  - route.spec:
    - With a guard set, dispatching a `hashchange` to a new hash keeps the route, restores the old hash and calls the guard with the new hash.
    - Without a guard, the route changes as before.
  - EntityWorkspace.spec:
    - At width 1440, the member route shows the grid and detail together.
    - Opening a second member does not remount the list (the `queryMembers` mock is called once).
    - At width 1024, only the detail shows, with "Back to list".
    - Editing a field and then changing the hash shows the notice, and the field keeps its value.
    - Discard navigates.
- [ ] **Step 2: Run.** `npx vitest run src/mdm/route.spec.ts src/mdm/EntityWorkspace.spec.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** `npx vitest run`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(mdm): master–detail split with unsaved-edits guard`.

### Task 7: Member detail in Title Block form

**Files:**
- Modify: `src/mdm/MemberDetail.tsx`
- Modify: `src/mdm/MemberDetail.spec.tsx`
- Modify: `src/mdm/valueInput.tsx` (use the kit `controlClass`; `.tabular` and right alignment for int and decimal)

**Interfaces:**
- Consumes: everything from Tasks 2 and 3.
- Produces the layout, top to bottom (spec section "Detail pane layout"):
  1. `TitleBlock`: Name (span 2), Code, Status (`StatusBadge`), Version, Modified (`formatDateTime(modifiedAt)` plus `modifiedBy` as the value's second line, 12 px muted). A new member shows the heading "New <entity>" instead.
  2. `StageStrip`, with `done` computed from the history's statuses.
  3. The form: a 2-column grid when the container is ≥ 520 px (use a container query `@container`, not the viewport). Text attributes with a `length` pass `capacity={{ used, max: length }}`. Mandatory attributes pass `required`.
  4. The action row:
     - left: Save (primary, `busy`) and Undo changes (ghost, only when dirty);
     - right: moves other than retire, as secondary buttons;
     - then, after a 16 px gap, `InlineConfirm` for Retire ("Retire permanently?").
     - Moves stay disabled while dirty, with the existing hint text.
  5. The conflict `Notice tone="danger"` with Reload; then `FormErrors`.
  6. `RevisionTable` under a "Revisions" caps heading, newest first, with `fields` from `changedFields`.
- Read-only and retired: no action row; a one-line `Notice tone="info"` with the existing copy.

- [ ] **Step 1: Update the spec.** Keep every behaviour assertion; update selectors. Add:
  - The title block shows the version.
  - The stage strip marks the current status.
  - Retire needs a confirm click (`setMemberStatus` is not called after the first click, and is called after Confirm).
  - A retired member shows no action buttons and no "Retire" text button.
  - The revision table lists `segment` for v2.
  - axe passes.
- [ ] **Step 2: Run.** `npx vitest run src/mdm/MemberDetail.spec.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** `npx vitest run`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(mdm): Title Block member detail`.

### Task 8: Catalog designer restyle

**Files:**
- Modify: `src/mdm/CatalogDesigner.tsx`
- Modify: `src/mdm/AttributeForm.tsx`
- Modify: `src/mdm/CatalogDesigner.spec.tsx`
- Modify: `src/mdm/AttributeForm.spec.tsx`

**Interfaces:**
- Consumes: the kit.
- Produces:
  - **Model list:** a `DataTable` (Name, Code, Entities, Description) instead of cards; the name links to the model.
  - **Model view:** `PageHeader`-style title row; each entity is a section with a hairline top rule, its name (16 px, 600), code in mono muted, a Reference tag, and the attribute `DataTable` (Name, Code, Type, Length/Precision right-aligned, Required, Default).
  - Admin forms use `Field` and `Button`.
  - Every heading uses `font-base`: no serif, no `font-heading` serif look.

- [ ] **Step 1: Update the specs.** Keep the behaviour assertions; the model list is now a table (`getByRole('table')`, a row per model); axe passes.
- [ ] **Step 2: Run.** `npx vitest run src/mdm/CatalogDesigner.spec.tsx src/mdm/AttributeForm.spec.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** `npx vitest run`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(mdm): Title Block catalog designer`.

### Task 9: DESIGN.md, full validation, rendered check, reviews

**Files:**
- Create: `DESIGN.md` (repo root)
- Modify: `app/AGENTS.md` (one line: UI work uses `src/ui` and `DESIGN.md`)

- [ ] **Step 1: Write `DESIGN.md`.** Use the impeccable DESIGN.md form (see the `impeccable document` reference) with these sections:
  - World
  - Principles: the accent rule and the ruling rule
  - Tokens (table)
  - Type scale
  - Components and when to use each
  - States and copy (loading, empty, error, conflict, busy, read-only, retired)
  - Final actions (inline confirm)
  - Layout and split view
  - Rebranding (CSS block, `brand.ts`, `brand-mark.svg`, the contrast rule the token test enforces)
  - Do / Don't
- [ ] **Step 2: Validate.** From `app/`: `npm run typecheck && npm run build && npm run lint && npm test`. Expected: all pass, and the build output contains no `googleapis`.
- [ ] **Step 3: Rendered check.**
  - Start the local stack the same way as phase 1: rayfin-local serve plus a Vite preview build. Never `rayfin up`/`dev`.
  - Use the phase 1 fixture model.
  - Capture with impeccable `shot` at 1440 and 1024 wide, light and dark:
    - model list;
    - model view;
    - entity list;
    - member split (draft and retired);
    - new member;
    - the unsaved-edits notice.
  - Compare against `.impeccable/mocks/decision/assigned.html`. Fix the differences one look shows, then look again.
- [ ] **Step 4: Reviews.**
  - Run the impeccable critique and audit on the shipped screens.
  - Then dispatch two reviewers in parallel, read-only, each given the spec, `DESIGN.md` and the screenshots:
    - ui-ux-pro-max (accessibility, interaction, layout);
    - emil-design-eng (polish, states, motion).
  - Sort the findings:
    - **Material:** fix each with a test where it is behaviour.
    - **Minor:** list them for the PR.
- [ ] **Step 5: Re-validate and commit.** Run the same command as Step 2. Then commit `docs: DESIGN.md for the Title Block system` together with the review fixes in their own commits.
