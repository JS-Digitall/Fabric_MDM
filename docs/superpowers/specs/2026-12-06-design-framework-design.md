# Design framework: "Title Block"

Date: 2026-12-06. Branch: `design-framework`. Status: ready for approval.

## Intent

Give the app one visual and interaction system before phase 2 (security) adds screens, so that every new screen looks and behaves the same. The user's goal is **consistency for phase 2**. The look must be modern but functional: an app of its own that still feels at home inside the Microsoft Fabric portal.

The product facts behind this design are in `PRODUCT.md`. In short:
- Data stewards are the primary users and work in it all day.
- It replaces SQL Server MDS.
- It must be rebrandable, load nothing from external CDNs, and meet WCAG 2.2 AA.

## Decisions made with the user

1. **Direction B: its own look, fitted to Fabric.** Neutral greys, the system font stack, density close to Fabric, and one brand accent. The accent and logo can be swapped per client.
2. **Visual world: "Title Block"** (chosen on the decision page). The idea comes from the title blocks and revision tables on engineering drawings:
   - Each member gets a ruled header block with its key facts, and a table of its versions.
   - Small uppercase field labels sit above the values.
   - Hairline ruled cells; numbers use tabular figures.
   - Reference sketch: `.impeccable/mocks/decision/assigned.html` (not committed; the screenshots in this doc's PR replace it).
3. **Five details that come with the chosen direction:**
   1. Numbers use tabular figures and are right-aligned in columns. The accent is the only decorative colour.
   2. Retired members show greyed out across the whole grid row, not only in a badge.
   3. The lifecycle (draft, active, inactive, blocked, retired) shows as a strip of stages with the current one marked.
   4. Fields with a length limit show how much is used (`12 / 20`) once input passes 80 % of the limit.
   5. The accent marks only the current selection (row, navigation item) and the primary action. It is never decoration.
4. **Approach A: our own small component kit.** No new UI library; a headless library for dialogs and menus may be added in phase 2 when it is needed.

## Goals

- A token set in `app/packages/frontend/src/global.css` covering colour (light and dark), type, spacing, radius, elevation, focus and motion. It keeps the template's existing token names.
- A component kit in `app/packages/frontend/src/ui/` that every screen uses.
- `DESIGN.md` at the repo root describing the system, so phase 2 can build from it.
- All phase 1 screens restyled with the kit: shell, catalog designer, member list and member detail.
- Rebranding by changing one CSS block and one TypeScript file.

## Non-goals

- No new features, routes or functions. Exception: the master–detail split described below.
- No translations or German. English only for now.
- No dialogs, menus, toasts or command palette yet; phase 2 adds them using these tokens.
- No member counts in the navigation rail. The sketch shows them, but no function returns counts; they come back only if a later phase adds such a function.

## Anti-goals (fails even if it works)

- Looks like Microsoft's own Fluent UI. It should look like a sibling of Fabric, not a copy.
- Any font, icon or style loaded from a CDN.
- The accent colour used for decoration, so selection stops standing out.
- Every cell boxed in. Title Block uses rules sparingly: the title block and table headers carry them, and form fields do not get extra frames.
- Motion that slows down a steward's work.

## Constraints

- React 19, Tailwind v4 (`@theme` in `global.css`), AG Grid Community 34 (`themeQuartz.withParams`), lucide-react icons.
- Template convention (`app/AGENTS.md`): use the tokens from `global.css`; validate with typecheck, build, lint and test.
- WCAG 2.2 AA:
  - Text contrast at least 4.5:1, and 3:1 for large text, control borders and focus indicators.
  - Visible focus on every control.
  - Targets at least 24×24 px.
  - Colour is never the only signal.
- No external requests at runtime. Remove the Google Fonts `<link>` from `index.html`.
- Existing specs (vitest, vitest-axe) must stay green; update their selectors where markup changes, but not what they assert.

## The system

### Colour (light; dark mirrors each role)

| Role | Token (existing name) | Light | Note |
|---|---|---|---|
| Shell ground (rail, page) | `--color-background` | `#f4f4f3` | neutral, very slightly warm |
| Work surface | `--color-card` | `#ffffff` | grid, detail, forms |
| Text | `--color-foreground` | `#1f2328` | |
| Secondary text, labels | `--color-muted-foreground` | `#5f6670` | ≥ 4.5:1 on white and on shell |
| Hairline rules | `--color-border` | `#e3e3e0` | table and section rules |
| Control borders | `--color-input` | `#8c8c87` | ≥ 3:1 against white |
| **Brand accent** | `--color-primary` / `--color-brand` / `--color-ring` | `#11706a` | the only rebrand value; must give ≥ 4.5:1 with white text |
| Selection tint | `--color-accent` | `#e6f2f0` | selected row, active nav item |
| Destructive | `--color-destructive` | `#b42318` | |

Status colours are separate tokens (`--color-status-*`). Each status has a text colour (at least 4.5:1 on white) and a dot colour. Proposed text colours:

| Status | Text colour |
|---|---|
| draft | amber `#8a5a00` |
| active | green `#1a7f37` |
| inactive | grey `#5f6670` |
| blocked | red `#b42318` |
| retired | grey `#8b9097` (row text is greyed too) |

A status always shows as dot plus word, never colour alone.

**Dark mode:**
- Neutral graphite: ground `#17191c`, surface `#1f2226`, text `#e6e8eb`.
- The accent is lightened to keep contrast (default `#4fb3a9`).
- Selection tint is the accent at low alpha.

The builder sets exact dark values; they must pass the same contrast checks.

### Type

- Base: `"Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif` for everything, including headings. The serif goes.
- Mono, used only for codes in the catalog designer: `"Cascadia Mono", Consolas, ui-monospace, monospace`.
- Scale (px):

  | Size | Use |
  |---|---|
  | 11 | caps labels, letter-spacing .06em |
  | 12 | hints, meta |
  | 13 | base UI and table text |
  | 14 | title-block values, emphasised |
  | 16 | section and page titles |
  | 20 | rare page heading |

- `font-variant-numeric: tabular-nums` on tables, title block, revision table and number inputs.
- Weights: 400 and 600 only.

### Density, space, shape

- 4 px spacing grid (existing `--spacing-*` tokens).
- Controls 32 px tall; grid rows 32 px.
- Top bar 44 px; rail 232 px.
- Radius 4 px on controls and panels; 0 on table cells and the title block.
- No shadows on surfaces. A 1 px rule or a change of ground separates areas. Shadows are reserved for floating layers (phase 2).

### Focus and motion

- Focus: 2 px accent outline, offset 1 px, on `:focus-visible` only.
- Motion:
  - Colour and background transitions of 120 ms ease-out on interactive controls only.
  - Nothing animates layout, and nothing animates on keyboard-driven or repeated actions.
  - `prefers-reduced-motion` turns all transitions off.
  - Buttons show a subtle press state (`scale(0.98)`, 100 ms). Disabled buttons don't.

### Layout (shell)

- **Top bar:** logo, app name, breadcrumb (`Model / Entity`), user email, theme toggle.
- **Left rail:**
  - "Models" list, with the current model selected.
  - The current model's entities below it.
  - On the designer screens, the rail shows models only.
- **Work area:**
  - Entity view: toolbar (title, search, status filter, primary "New member"), then the grid.
  - **Master–detail split (approved by the user):**
  - On viewports ≥ 1280 px, opening a member (`#/m/…/e/…/c/<code>`) or a new member (`…/new`) shows the grid on the left and the detail on the right (≈ 560 px). The selected row is marked.
  - Below 1280 px the detail replaces the grid, as today, with a "Back to list" link. Routes stay as they are.
  - The list stays mounted while you move between members of the same entity. It keeps its search, status filter, sort and loaded pages.
  - After a save or a status change, the grid updates that row in place. After a create, it reloads.
  - **Unsaved edits are never lost.** Clicking another row, "New member" or a rail link while the detail has unsaved edits does not navigate. The detail instead shows an inline notice: "Save or discard your changes first", with Save and Discard buttons. The browser `beforeunload` prompt covers closing the tab.

### Detail pane layout (from the chosen sketch)

1. **TitleBlock:** Name (2 columns), Code; then Status, Version, Modified.
2. **StageStrip.**
3. **The form**, two columns at ≥ 1280 px and one below.
4. **Action row:**
   - Save (primary) and Undo changes on the left.
   - Status moves (Activate, Deactivate, Block) on the right.
   - Retire is a danger button set apart from the others.
5. **RevisionTable.**

### Confirming final actions

There are no dialogs in this phase. A final action such as Retire uses an **inline confirm**:
- The button turns into "Retire permanently?" with Confirm (danger) and Cancel, in place.
- Focus moves to Cancel. Escape cancels, and it cancels itself after 10 s.
- `DESIGN.md` records this as the pattern for final actions until phase 2 adds dialogs.

### Dates and numbers

Dates and numbers follow the browser locale through `Intl.DateTimeFormat` and `Intl.NumberFormat`; there is no fixed format. Dates use the short date plus hh:mm. Decimals keep the exact string the server returns: there is no rounding, and grouping applies to display only.

### Components (`src/ui/`)

Each component uses the tokens only and gets a spec covering its states plus an axe check.

| Component | Purpose / states |
|---|---|
| `Button` | primary, secondary, ghost, danger; sizes md (32) and sm (28); busy (spinner, keeps width), disabled |
| `Field` | label, optional "required", hint, error with `aria-describedby`, optional capacity counter (`12 / 20`, shown at ≥ 80 % and when over) |
| `Input`, `Select`, `Textarea`, `Checkbox` | shared control style: hover, focus, invalid, disabled, read-only |
| `StatusBadge` | dot plus word for each member status |
| `TitleBlock` | ruled grid of label/value cells (spans 1–3 columns) |
| `StageStrip` | all five stages in one row in the fixed order draft, active, inactive, blocked, retired. Each stage is marked done, current, reachable next (per `TRANSITIONS`) or unreachable. Marking is by text style and a top rule, not colour alone. Markup is an `<ol>` with `aria-current="step"` and a visually hidden "can move to" list. It is read-only; the actions stay buttons (builder's call; the lifecycle is not linear, so the strip shows what is possible, not a path) |
| `RevisionTable` | version, status, changed at, changed by, channel, changed fields (diffed client-side from consecutive history entries) |
| `DataTable` | static ruled table used by the catalog designer's attribute lists |
| `gridTheme` | one AG Grid theme built from the tokens; grid font, row height 32, header in caps style, selected row tint and accent edge, retired rows greyed through a row class rule |
| `Toolbar`, `PageHeader` | layout helpers |
| `EmptyState`, `ErrorState`, `LoadingState` | standard states, consistent copy |
| `AppShell` | top bar, rail, work area, split behaviour |

Phase 1's `mdm/ui.tsx` helpers (`Field`, `Button`, `FormErrors`) and `mdm/form.ts` `controlClass` move into the kit. Existing screens import from the kit.

### Token names

- Keep every existing token name.
- Add new sizes as new tokens (e.g. `--text-110: 11px`, `--text-130: 13px`) instead of changing what existing steps mean. Then move the current usages to the new scale on purpose.
- `--font-heading` and `--font-numeric` stay, but point to the system stack (`--font-numeric` adds tabular figures through a utility).
- The `@theme static` comment about `<VegaVisual>`/`useCssTheme()` refers to template kit components that are not in `src`. Keep the block (AG Grid reads `--color-*` at runtime) and correct the comment.

### Rebranding

- `global.css` gets one marked `/* BRAND */` block with `--color-brand`, `--color-primary`, `--color-primary-foreground`, `--color-accent` (tint), `--color-ring`, and dark-mode counterparts.
- `src/brand.ts` exports `appName` (default "Master Data") and `logo` (an imported SVG, default a simple mark in the accent colour).
- At startup the app sets `document.title` from `appName`.
- The favicon becomes `public/brand-mark.svg`, which `index.html` references and which a client replaces as a file. So rebranding is one CSS block, one TS file and one SVG.
- `DESIGN.md` documents both, including the contrast rule for a client accent.

### DESIGN.md

At the repo root, following impeccable's DESIGN.md form. It covers:
- the world (Title Block) and its rules;
- tokens and their roles;
- the component list with when to use each;
- states and copy patterns (empty, error, conflict, busy);
- do and don't, especially accent use and ruling;
- rebranding.

## Verification

- A unit test computes contrast for every token pair the system promises, in light and dark: text on its ground, control border on surface, accent with white text, each status text on white. It fails under AA. It also guards client accents later.
- Existing specs plus a spec per new component, all with vitest-axe.
- Template validation: typecheck, build, lint, test.
- Screens rendered against rayfin-local (never a real Fabric workspace, never `rayfin up`/`dev`), captured with impeccable `shot` in light and dark, at 1440 and 1024 px wide.
- Review passes on the built screens:
  1. impeccable critique and audit (leads; high-end-visual-design standards applied during build);
  2. ui-ux-pro-max review (accessibility, interaction, layout);
  3. emil-design-eng review (polish, states, motion).

  Material findings are fixed; the rest are listed in the PR.

## Open points for the builder (minor, decide and note)

- Exact dark-mode values and hover tints, within the contrast rules.
- Icon choice for the theme toggle and empty states (lucide only).
- How the capacity counter phrases being over the limit.

Calls I made after the builder check, for the user to check:

- The StageStrip shows all five stages with reachability marked, not branches.
- Final actions use an inline confirm.
- Dates and numbers follow the browser locale.
- New type sizes get new token names.
- The favicon becomes a replaceable SVG file.

## Approaches considered

- **A. Own kit plus tokens plus DESIGN.md (chosen).** No new dependencies and full control of the Title Block look. Dialogs and menus are deferred to phase 2.
- **B. shadcn/ui on Radix, restyled.** Gives phase 2 primitives now, but brings many dependencies and copied code, and we'd fight its default look.
- **C. Tokens and DESIGN.md only.** Cheapest, but phase 2 would rebuild the title block and status display by hand, which defeats the consistency goal.
