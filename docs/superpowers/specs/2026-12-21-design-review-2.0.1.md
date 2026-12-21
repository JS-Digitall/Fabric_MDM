# Design review 2.0.1

Checked against [DESIGN.md](../../../DESIGN.md) ("Title Block") with the impeccable audit (bundled detector plus code review) and the ui-ux-pro-max checklist (accessibility, interaction, typography and colour, forms, navigation). Date: 2026-12-21.

**Coverage.** Rendered on rayfin-local in the dark theme at about 1024 px (work area about 860 px): home, model Designer, Customer member grid. The member detail, change requests, hierarchy tree, lock banner and Security screen were reviewed from source and their component specs (each runs axe). Light theme and widths at 1280 px and above were not rendered.

## Score (impeccable audit)

| # | Dimension | Score | Key finding |
|---|---|---|---|
| 1 | Accessibility | 3 | Labels, focus, tree keyboard model and axe specs in place; jsdom axe has no colour-contrast check (tokens.spec covers the token pairs instead) |
| 2 | Performance | 3 | Grid capped at 5,000 rows; hierarchy reads build the whole tree in memory (known `shortcut:`) |
| 3 | Theming | 4 | No hard-coded colours in components; every colour comes from `global.css` tokens, light and dark |
| 4 | Responsive | 3 | Entity toolbar wraps below about 900 px; detail goes full-width below 1280 px as designed |
| 5 | Implementation integrity | 4 | One system throughout; the detector's two hits are sanctioned by DESIGN.md |
| **Total** | | **17/20** | Good |

## Findings

| Sev | Screen | Finding | Fix | Size | Status |
|---|---|---|---|---|---|
| P2 | Security, field access | A changed cell snapped back until reload; errors did not name the cell and one save cleared another cell's error | Pending value with `aria-busy`, per-cell errors named "Field, Role: …" | small | fixed in 2.0.1 |
| P2 | Member detail, create | Fields the caller cannot read showed as blank read-only inputs | Left off the create form | small | fixed in 2.0.1 |
| P2 | Member detail, revisions | Never-readable fields were listed with the hidden marker on every version row | Listed once above the table | small | fixed in 2.0.1 |
| P2 | Security, change log | A failed "Load more" replaced the loaded entries with an error page | Inline danger notice under the table; entries stay | small | fixed in 2.0.1 |
| P3 | Designer | A default the administrator may not read showed as "—", like no default | Hidden marker (`MaskedValue`) | small | fixed in 2.0.1 |
| P3 | Designer, add attribute | Disabled Sensitive box on a scope attribute gave no reason | Hint says "A scope dimension cannot be sensitive." | tiny | fixed in 2.0.1 |
| P3 | Member grid toolbar | Below about 900 px of work area, Import wraps to a line of its own | Acceptable wrap; revisit if users work at that width | small | not in 2.0.1 |
| — | Grid (`global.css` 262, 270) | Detector "side-tab": 2 px inset edge on the changed cell and the selected row | None: DESIGN.md (Shapes) prescribes a square 2 px leading edge | — | false positive |

## Positive findings

- The accent stays on the primary action, selection, focus and links; "Show more" in the tree is a link-styled item, which the accent rule allows.
- Every control sits in `Field` with a real label; errors become the control's description.
- Status is always a dot plus a word; the stage strip and revision table carry the "Title Block" signature consistently.
- Motion is limited to 120 ms colour transitions and is switched off under `prefers-reduced-motion`.
- The hierarchy tree implements the tree pattern (roving tabindex, arrow keys, focus kept after "Show more").
