# EMKE Design Review UI Structure and Interaction Refresh

**Date:** 2026-08-05  
**Status:** Approved visual direction; awaiting written-spec review  
**Scope:** Frontend information hierarchy, layout density, typography, interaction feedback, accessibility, and responsive behavior  
**Out of scope:** API contracts, permissions, review state machine, database schema, AI provider behavior, and production deployment

## 1. Objective

Improve the current dark EMKE Design Review application without replacing its brand identity. The refresh must reduce duplicated modules and unused space, strengthen decision-first hierarchy, raise text legibility, clarify primary actions, and make desktop and mobile workflows feel like one coherent system.

The product remains an internal review tool rather than a marketing surface. Existing task data, roles, workflow states, bilingual behavior, uploaded artwork, VIS references, and server behavior remain authoritative.

## 2. Approved Direction

Use a structural refresh rather than a cosmetic-only pass or a full product information-architecture rewrite.

- Preserve the black and charcoal visual identity and restrained purple-blue brand accent.
- Recompose the dashboard, review detail, new-task flow, VIS source, and navigation shell.
- Keep existing product capabilities and data contracts.
- Avoid a new routing model, new roles, new metrics, or backend work in this iteration.
- Extract focused frontend primitives where that reduces repeated markup or conflicting CSS, but do not perform unrelated refactors.

## 3. Accepted Visual Concepts

The concepts are production references for layout, density, visual hierarchy, palette, typography, and interaction placement. Generated text is not authoritative; existing application copy and translations must remain code-native and exact.

- Dashboard desktop: `/Users/murcus/.codex/generated_images/019fd231-01d8-7ef3-89ae-9be966b86859/exec-2d810720-4238-4efc-a42f-01717084fc86.png`
- Review detail desktop: `/Users/murcus/.codex/generated_images/019fd231-01d8-7ef3-89ae-9be966b86859/exec-0c06f3fe-3457-43a0-a1c3-fe8b138bece7.png`
- New task desktop: `/Users/murcus/.codex/generated_images/019fd231-01d8-7ef3-89ae-9be966b86859/exec-221bd227-cfb6-4165-a66f-93eba2605f0f.png`
- Review detail mobile: `/Users/murcus/.codex/generated_images/019fd231-01d8-7ef3-89ae-9be966b86859/exec-2367bbea-10db-4e53-a009-0e332fd27eee.png`

### Concept interpretation rules

- Preserve current exact Chinese and English labels when a generated label is malformed or differs from the repository.
- Preserve current task titles, task metadata, workflow state names, counts, scores, and VIS references from live data.
- Use Lucide icons already installed in the repository when they match the concept.
- Do not add gradients, glows, glass effects, decorative badges, marketing copy, fake analytics, or generated raster UI.
- All visible controls, text, tables, forms, statuses, and annotations must be React and CSS, not screenshots.

## 4. Design System

### 4.1 Color

- Page background: true black or the current near-black token; do not shift to cream, blue-gray, or tinted black.
- Primary surfaces: charcoal, separated by thin neutral borders.
- Elevated interactive surfaces: one step lighter than primary surfaces, without heavy shadows.
- Primary action: bright blue.
- Brand accent: purple-blue, used sparingly for brand identity and selected/focus states.
- Semantic colors: green for complete/success, amber for attention, red for required revision or destructive states.
- Text: high-contrast white for primary content, neutral light gray for body, and readable muted gray for metadata.

### 4.2 Typography

Use the existing modern sans-serif stack, with explicit sizes and line heights across application chrome and content.

| Role | Size / line height | Typical use |
| --- | --- | --- |
| Page title | 24 / 32px | Dashboard, review detail, new task |
| Section title | 18 / 26px | Primary modules and major form sections |
| Card or row title | 15 / 22px | Tasks, issues, uploaded files |
| Body | 14 / 22px | Explanations, evidence, form guidance |
| UI label | 13 / 18px | Fields, filters, status labels, buttons |
| Metadata | 12 / 18px minimum | IDs, timestamps, secondary facts |

Do not use 10–11px text for meaningful Chinese content. Buttons, inputs, tabs, sidebars, filters, tables, and toolbars must all receive deliberate typography rather than browser defaults.

### 4.3 Spacing and geometry

- Base spacing scale: 4, 8, 12, 16, 24, and 32px.
- Use larger gaps between sections and tighter gaps within a section: visually open outside, efficient inside.
- Desktop content uses stable gutters and a practical maximum width to avoid empty ultra-wide layouts.
- Interactive surfaces may use approximately 10–12px radii; avoid wrapping every section in a large rounded card.
- Inputs and common buttons use 36–40px heights on desktop and at least 40–44px touch targets on mobile.
- Icons use consistent 16–18px optical sizes unless a larger empty-state icon is required.

### 4.4 Motion and states

- Hover, press, disclosure, and selection transitions use approximately 160–200ms.
- Respect `prefers-reduced-motion`.
- Provide visible hover, active, selected, disabled, loading, success, error, and `:focus-visible` states.
- Disabled actions must have an adjacent reason or associated help text when the missing requirement is not obvious.

## 5. Application Shell

### Desktop

- Keep a compact fixed sidebar at approximately 208px.
- Retain brand, Workspace, and VIS source navigation.
- Hide system settings from designer and operations roles; administrators retain the settings entry.
- Group language, user identity, role switching, and logout in one lower account area.
- Reduce decorative separators and vertical gaps that do not communicate hierarchy.

### Mobile

- Replace the persistent sidebar with a compact top bar.
- Expose back navigation, brand, language, and account controls without duplicating desktop navigation.
- Ensure page content has safe gutters and no horizontal overflow.

## 6. Dashboard

### Structure

1. Compact greeting and command header with one primary `New review task` action and a secondary refresh action.
2. One compact horizontal status summary replacing four oversized metric cards.
3. `My next step` as the dominant action region, with dense task rows and one clear primary action per row.
4. `In review` and observation/reference groups rendered as compact collapsible rows when empty; they must not reserve large empty panels.
5. `All reviews` below as the complete browse surface with compact filters and a table-like ledger on desktop.

### Behavior

- A task must not appear twice in the primary viewport unless the second occurrence is intentionally the complete browse ledger.
- Task rows are clickable and keyboard accessible.
- Selected filter, task focus, row hover, and row action states are visually distinct.
- Empty, loading, filtered-empty, and request-error states use distinct messaging and geometry.
- Mobile transforms the ledger to readable stacked rows without creating a generic card grid.

## 7. Review Detail

### Desktop structure

1. Compact task identity and workflow stage header.
2. Full-width decision strip with conclusion, score, required-fix count, current round, one primary workflow action, and an overflow menu.
3. Main 7:5 split:
   - left: frame tabs, zoom controls, artwork, and annotations;
   - right: required-fix checklist sorted by severity.
4. Collapsed audit sections for five-dimension scoring, operations context, workflow actions that are not currently primary, and activity history.

### Issue-to-evidence interaction

- Selecting an issue changes the selected issue style.
- If the issue belongs to another frame, select that frame.
- Bring the matching annotation into view when coordinates exist.
- Emphasize the selected annotation and maintain a clear issue-to-marker number relationship.
- `Locate on canvas` remains an explicit action for users who do not infer row selection behavior.

### Action hierarchy

- Show only the current primary workflow action prominently.
- Move withdraw, void/delete, and other destructive or low-frequency actions into `More`.
- Destructive actions require confirmation and must remain visually separated from the primary action.

### Mobile order

1. Task identity and compact workflow progress.
2. Decision summary.
3. Required-fix checklist.
4. Image evidence.
5. Collapsed scoring, operations context, and activity history.
6. Sticky bottom primary action when a workflow action is available.

## 8. New Task

Keep a single-page form rather than adding a multi-step wizard.

### Structure

1. `Basic information`: task name, content type, and priority.
2. `Review assets`: upload/Figma source selector, source-specific fields, guidance, validation, and preview.
3. `Submission summary`: submitter, content type, material count, and what happens next.
4. Anchored action area with one primary create/start-review action.

### Upload behavior

- Preserve current accepted formats, file-size limits, and item-count limits from application configuration.
- Show progress and validation close to each file.
- A recoverable file failure must not discard valid files.
- Explain why submission is disabled when requirements are missing.
- Keep remove-file and clear-all actions distinct from the primary submission action.

### Figma behavior

- Preserve the existing Figma link and frame-selection flow.
- Clarify expected link/access requirements next to the field.
- Show server validation errors as recoverable field-level feedback without exposing infrastructure details.

## 9. VIS Source and Settings

### VIS source

- Prefer a search- and table-of-contents-driven reading layout.
- Avoid displaying a full Markdown document and a duplicated wall of rule cards at the same hierarchy.
- Default to a scannable rule list or section navigation; allow the full source to expand on demand.
- Preserve existing source content, upload permissions, parsing, and AI-source semantics.

### Settings

- Designer and operations navigation hides the system settings entry.
- Administrator settings remain available and are grouped by system concern using existing capabilities.
- This iteration does not add new administration features or change configuration persistence.

## 10. Component Boundaries

Implementation should favor focused components while avoiding a broad application rewrite.

- `AppShell`: role-aware navigation and account controls.
- `PageHeader`: title, supporting text, primary and secondary actions.
- `StatusSummary`: compact metrics with semantic tone variants.
- `TaskActionList` and `TaskLedger`: primary queue and complete browse views.
- `CollapsibleStatusRow`: compact empty or secondary workflow groups.
- `DecisionStrip`: conclusion, score, counts, round, and action hierarchy.
- `IssueChecklist`: selection, severity ordering, VIS evidence, and locate action.
- `EvidenceCanvas`: frame selection, zoom, annotations, and selected marker.
- `FormSection`, `UploadQueue`, and `SubmissionSummary`: new-task structure.
- Shared button, input, status, empty-state, disclosure, and feedback primitives where existing markup is repeated.

Data ownership and API request behavior remain in the current feature components unless extracting a pure helper improves testability. Do not create new global state.

## 11. Error Handling and Accessibility

- Preserve the existing recoverable request-error mapping.
- Use `role="alert"` or `aria-live` for asynchronous submission and request failures where appropriate.
- Associate field errors and disabled-action explanations with the relevant control.
- Use semantic buttons for disclosure and actions, with `aria-expanded` and `aria-controls` for collapsible regions.
- Maintain logical DOM order matching the mobile reading order.
- Provide global `:focus-visible` treatment across navigation, rows, forms, issue cards, toolbar controls, and menu actions.
- Do not rely on color alone for status or severity.
- Images and thumbnails retain meaningful alt text.

## 12. Verification

### Automated

- Run the existing Vitest suite and preserve current behavioral contracts.
- Add focused tests for role-aware settings visibility, collapsed empty dashboard groups, issue-to-frame selection, disclosure state, disabled-reason rendering, and responsive ordering contracts where practical.
- Run the production Vite build.

### Browser and visual QA

- Use Browser/IAB first; use Playwright only if Browser/IAB is unavailable or unreliable.
- Verify dashboard, new task, review detail, VIS source, and role-aware navigation.
- Verify at a desktop viewport matching the 1440x960 concepts when practical.
- Verify review detail and key navigation at approximately 390x844.
- Exercise filtering, task opening, source switching, upload feedback, issue selection/locate, zoom, audit disclosures, overflow actions, and keyboard focus.
- Capture current implementation screenshots and compare them with the accepted concepts using `view_image`.
- Record a fidelity ledger covering copy, layout, typography, palette, spacing/container model, icons, responsive order, and interactions.

## 13. Acceptance Criteria

- No large empty dashboard panel remains when its task group is empty.
- The dashboard first viewport has one dominant next-action region and no confusing duplicated module hierarchy.
- Review decisions and required fixes are visible before the artwork on mobile and before audit details on all viewports.
- Issue selection visibly connects checklist evidence to the correct frame and annotation.
- New-task requirements, upload validation, and disabled submission reasons are understandable without trial and error.
- Meaningful Chinese text is at least 12px, with normal body copy at 14px/22px.
- Interactive control typography, focus, hover, loading, disabled, selected, and error states are intentional and consistent.
- Ordinary roles do not see an unusable system settings entry.
- No API, permission, workflow, database, or AI behavior changes are introduced.
- Existing tests and production build pass.
- Desktop and mobile screenshots faithfully match the accepted design system and information hierarchy, with no unresolved material mismatch.

## 14. Existing Worktree Protection

At design time, the worktree contains unrelated or pre-existing changes in `server/db.ts`, `server/index.ts`, and `tests/api-storage.test.ts`, plus untracked tool and audit directories. Implementation must not overwrite, revert, stage, or commit those changes unless the user explicitly expands scope.
