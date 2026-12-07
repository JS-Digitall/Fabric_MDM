---
name: Master Data
description: Title Block, a dense, ruled working surface for data stewards, at home inside Microsoft Fabric.
colors:
  accent: "#11706a"
  accent-on: "#ffffff"
  selection: "#e6f2f0"
  selection-on: "#0b4a46"
  shell: "#f4f4f3"
  surface: "#ffffff"
  ink: "#1f2328"
  ink-muted: "#5f6670"
  rule: "#e3e3e0"
  control-border: "#8c8c87"
  hover: "#f0f0ee"
  danger: "#b42318"
  status-draft: "#8a5a00"
  status-active: "#17733a"
  status-inactive: "#5f6670"
  status-blocked: "#b42318"
  status-retired: "#5c6168"
typography:
  label:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, -apple-system, Helvetica Neue, Arial, sans-serif"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: "16px"
    letterSpacing: "0.06em"
  body:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, -apple-system, Helvetica Neue, Arial, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: "20px"
  value:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, -apple-system, Helvetica Neue, Arial, sans-serif"
    fontSize: "14px"
    fontWeight: 600
    lineHeight: "20px"
  title:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, -apple-system, Helvetica Neue, Arial, sans-serif"
    fontSize: "16px"
    fontWeight: 600
    lineHeight: "22px"
  code:
    fontFamily: "Cascadia Mono, Consolas, ui-monospace, monospace"
    fontSize: "12px"
    fontWeight: 400
rounded:
  control: "4px"
  cell: "0px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-on}"
    rounded: "{rounded.control}"
    height: "32px"
    padding: "0 12px"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "32px"
  button-danger:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.danger}"
    rounded: "{rounded.control}"
    height: "32px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "32px"
    padding: "0 10px"
  grid-row:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    height: "32px"
  grid-row-selected:
    backgroundColor: "{colors.selection}"
---

# Design

The source of truth for values is `app/packages/frontend/src/global.css`. Components live in `app/packages/frontend/src/ui/` and are imported from `@/ui`. Product context is in `PRODUCT.md`; the reasoning behind this system is in `docs/superpowers/specs/2026-12-06-design-framework-design.md`.

## Overview

**Creative North Star: "Title Block"**

A released engineering drawing carries a ruled title block: name, number, status, revision, who changed it and when, plus a revision table listing every change. Master data members are the same kind of controlled record, so every member is headed the same way. The app is a working tool for data stewards who spend their day in it. It is dense, quiet and exact. It sits beside Microsoft's own Fabric tools without copying their look.

Expression is limited to four things: type, palette, density, and the one signature move (the title block with its revision table). Navigation, controls and layout are the standard web patterns stewards already know.

**Key characteristics**
- Neutral grey shell, white work surface, one accent.
- Hairline rules instead of shadows; ruled cells for key facts.
- Small caps-style labels above values; numbers in tabular figures.
- Every state visible: status as dot plus word, lifecycle as a stage strip, every version in the revision table.

## Colors

One brand accent on a neutral, very slightly warm grey ground.

### Primary
- **Accent** (#11706a; dark mode #4fb3a9): marks only four things: the primary action, the current selection (row, rail item), focus, and links. Never decoration, never a background for large areas.
- **Selection tint** (#e6f2f0): the selected grid row and the current rail item.

### Neutral
- **Shell** (#f4f4f3): rail, page ground, table header ground.
- **Surface** (#ffffff): grid, detail pane, forms, panels.
- **Ink** (#1f2328) and **Ink muted** (#5f6670): text and labels. Muted text still meets 4.5:1 on both grounds; status text meets it on the selection tint and hover too.
- **Rule** (#e3e3e0): hairlines between cells, rows and areas.
- **Control border** (#8c8c87): input, select and secondary-button borders (≥ 3:1 on surface).

### Status
Member status colours are for text and dots only, always paired with the word: draft amber, active green, inactive grey, blocked red, retired grey. Retired rows grey their whole text.

### Named Rules
- **The accent rule.** If the accent appears somewhere that is not the primary action, the current selection, focus or a link, remove it.
- **The contrast rule.** `src/ui/tokens.spec.ts` checks every promised pair in light and dark. A client accent must pass it: `--color-primary-foreground` on `--color-primary` ≥ 4.5:1, and `--color-ring` on surface ≥ 3:1.
- **Rebranding.** Change the `BRAND` blocks in `global.css` (light and dark), `appName` and `logo` in `src/brand.ts`, and replace `public/brand-mark.svg` (the favicon). Nothing else carries the brand.

## Typography

One family, the system UI font (Segoe UI on Windows), loaded from nowhere: no CDN, no web font. Hierarchy comes from size and weight (400 and 600 only), never from a second family.

### Hierarchy
- **Label** 11 px / 600, upper case, +0.06em: field labels, table headers, title-block terms, section names such as "Revisions".
- **Body** 13 px / 400: UI text, table cells, controls.
- **Value** 14 px / 600: title-block values.
- **Title** 16 px / 600: screen and section titles.
- **Code** Cascadia Mono 12 px: model, entity and attribute codes in the designer only. Never as a "technical" costume.

### Named Rules
- **Tabular numbers.** Tables, the title block, the revision table and number inputs use `tabular-nums` (`.tabular`); numbers right-align in columns.
- **Exact decimals.** Decimals are shown with locale grouping by text manipulation (`formatDecimal`); they never pass through a JS number.

## Layout

- **Shell:** a 44 px top bar (logo, name, breadcrumb, user, theme), a 232 px rail (models, then the current model's entities), and the work area.
- **Entity workspace:** a toolbar (title, search, status filter, Model design, New member), then the grid.
  - From 1280 px wide, opening a member puts the detail (560 px) beside the grid. The grid stays mounted and keeps its search, filter, sort and loaded pages.
  - Narrower screens show the detail alone with "Back to list".
- **Detail pane order:** title block, stage strip, form (two columns when the pane is ≥ 520 px), action row, revisions.
- **Spacing:** 4 px grid. Controls and rows are 32 px. Areas are separated by a rule, not by gaps alone.

## Elevation & Depth

Flat. Surfaces are separated by a change of ground (shell vs surface) and 1 px rules. No shadows on surfaces. The one shadow, `--shadow-float`, is reserved for floating layers: `Dialog` and `Popover`.

## Shapes

- Controls, buttons, notices and panels: 4 px radius.
- Table cells, the title block and the stage strip: square.
- The selected row and the current rail item carry a 2 px accent edge on their leading side. They are square, never a rounded box with a side bar.

## Components

All components are exported from `@/ui`.

### Buttons
`Button` variants:
- `primary`: one per area, the main action.
- `secondary`: other actions, including status moves.
- `ghost`: low-emphasis actions such as Undo changes and the theme toggle.
- `danger`: final actions, always behind `InlineConfirm`.

Sizes are `md` (32 px) and `sm` (28 px). `busy` shows a spinner, keeps the width and blocks repeat clicks. On press a button scales to 0.98 for 100 ms; disabled buttons don't.

### Inputs / Fields
`Field` wraps every control. It provides:
- a real label;
- an error, which becomes the control's description and sets `aria-invalid`;
- an optional hint;
- "Required" shown as text;
- an optional capacity counter (`16 / 20`), shown from 80 % of the limit and marked when over it.

`controlClass` styles inputs and selects. `ValueInput` picks the control per data type.

### Title block, stage strip, revisions
- `TitleBlock` shows a member's key facts as ruled label/value cells: Name (2 columns), Code, Status, Version, Modified.
- `StageStrip` shows all five lifecycle stages in a fixed order, each marked done, current (accent), reachable (dashed) or out of reach. It is read-only; moves stay buttons. Screen readers hear "Can move to: …".
- `RevisionTable` lists every version (newest first) with status, time, user, channel and the fields it changed (`changedFields`).

### Grid
AG Grid uses `gridTheme` with 32 px rows and caps headers. The code column is pinned and links to the member. Status shows as `StatusBadge`. The selected row is tinted with an accent edge, and retired rows are greyed.

### Tables
`DataTable` is for small static lists (designer). Member data always uses the grid.

### Notices and states
- `Notice` tones:
  - `info`: read-only explanations.
  - `warning`: held navigation ("Save or discard your changes first").
  - `danger`: conflicts and errors.
- `FormErrors` shows errors no field owns.
- `LoadingState`, `EmptyState`, `ErrorState` (with Try again) and `PageHeader` keep screens consistent.

### Final actions
Final actions use `InlineConfirm`, not a dialog:
- The button becomes the question with Confirm (danger) and Cancel, in place.
- Focus moves to Cancel. Escape cancels, and it withdraws when focus leaves it. There is no timer (WCAG 2.2.1).

### Dialog and popover
Both use built-in browser features, with no extra dependency.
- `Dialog` (`open`, `onClose`, `title`, `footer`) is a native modal `<dialog>`: the title names it, focus is trapped and returns to the opener, the backdrop dims the page. Escape and a backdrop click call `onClose`; the owner decides. Put `Button`s in `footer`; the primary one goes last.
- `Popover` (`trigger`, `label`) is a light-dismiss panel (`popover="auto"`) below its trigger, which receives `popoverTarget` and `aria-expanded`. Use it for help and small pickers, not for final actions.
- Both use the 4 px radius and `--shadow-float`. Neither animates.

### Navigation guard
While a member has unsaved edits, `setNavigationGuard` holds every hash navigation (rail, grid, breadcrumb, browser Back). The detail then shows the warning notice with Save and Discard. Closing the tab asks the browser to confirm.

## Do's and Don'ts

- **Do** state status in words; colour only reinforces it.
- **Do** keep one primary button per area.
- **Do** show limits before they bite: capacity counters, disabled moves with the reason next to them.
- **Do** copy: name the action ("Create member", "Retire"), and give errors that say what is wrong and how to fix it.
- **Don't** use the accent for decoration, headings or icons.
- **Don't** add shadows, gradients or glass to surfaces.
- **Don't** box every field; rules belong to the title block, tables and area edges.
- **Don't** load fonts, icons or styles from a CDN.
- **Don't** animate layout. Motion is 120 ms colour transitions and the button press, and all of it is off under `prefers-reduced-motion`.
