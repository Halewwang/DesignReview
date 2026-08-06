# Task 8 report: accessibility, motion, and visual verification

Status: **DONE_WITH_CONCERNS**

Commit: `6ca3f12 Verify responsive UI structure refresh`

## Delivered source and test work

- Added a global `:focus-visible` outline and a `prefers-reduced-motion: reduce` policy that removes smooth scrolling and collapses animation/transition duration.
- Added `aria-busy` to asynchronous new-task and review-detail regions.
- Added alert semantics to new-task upload/create errors and review-detail errors while retaining the existing polite disabled-reason live region.
- Repaired the empty ledger's ARIA rowgroup contents with an explicit row and spanning cell.
- Normalized the final new-task compact-choice and form spacing/color overrides onto the existing field, border, spacing, radius, and 44px target tokens.
- Added the two exact Task 8 accessibility/motion contracts plus narrow regression coverage for the ledger and new-task token fixes.
- No user-visible label or navigation copy changed in this task.

## TDD evidence

1. The initial Task 8 contracts failed as expected: reduced-motion CSS was absent, and `role="alert"`/`aria-busy` were absent.
2. The deferred-minor contracts then also failed as expected: the empty rowgroup used a non-row child, and the effective new-task overrides still used raw spacing/color values.
3. After the minimal source/CSS changes, `npx vitest run tests/ui-refresh.test.ts --reporter=verbose` passed 16/16 tests.

## Browser method and exact blocker

- Required method used: Browser plugin / Codex In-app Browser selected for `http://localhost:5173`, controlled through the Browser/IAB `tab.playwright` API.
- Local startup was not the final blocker. The first sandboxed `npm run dev` attempt failed with `EPERM` for the TSX IPC pipe and `0.0.0.0:5173`; the approved rerun succeeded with Vite at `http://localhost:5173` and the API at `http://localhost:8787`.
- Browser/IAB successfully opened the app, applied a native 1440x960 viewport, authenticated a designer session, inspected the DOM, and exercised dashboard controls.
- Exact blocking failure: Browser/IAB `waitForEvent("filechooser")` timed out after 3000ms when the hidden input was clicked and reset the browser-control kernel. After reconnecting to the same live tab, the documented visible-label chooser attempt hung until the turn was aborted after roughly 15 minutes.
- Per the resumed controller instruction, Browser/IAB was not retried again and standalone Playwright was not started. Upload-dependent detail/mobile/screenshot QA is intentionally left to a fresh verification agent.

## Native viewport and interaction results

### 1440x960 desktop — partially verified

- Designer shell: settings entry absent — verified from DOM (`settingsCount: 0`).
- Dashboard filters: keyword and content-type values updated — verified.
- My tasks toggle: changed to the reciprocal “all tasks” action — verified.
- Compact disclosure: first native `details` changed to open — verified.
- Create action: navigated to the new-task form — verified.
- Empty ledger: exposed a table rowgroup containing a row/cell empty state — verified.
- New-task initial disabled reason: visible and submit disabled — verified.
- New-task source switch: exercised before the chooser failure.
- Accepted/rejected upload feedback, populated summary, and submit/create flow — not verified because of the file-chooser blocker.
- Task row/open action — not verified because the local database was empty and task creation was upload-blocked.
- Administrator settings entry/editor permissions — not verified.
- Review issue/frame/annotation linkage — not verified.
- Audit disclosures and overflow keyboard operation — not verified.
- VIS search, selected section, complete-source disclosure, and administrator editor permission — not verified.

### Approximately 390x844 mobile — not run

The required mobile pass was not started after the repeated Browser/IAB upload failure and controller-directed stop.

## Screenshot and image-comparison status

The four accepted concepts were inspected with `view_image`:

- dashboard desktop concept
- review-detail desktop concept
- new-task desktop concept
- review-detail mobile concept

No implementation screenshot was persisted, so no accepted/render pair can be honestly marked as compared. These expected artifacts remain absent and must be captured by the fresh verifier:

- `audit/2026-08-05-ui-structure-refresh/dashboard-desktop.png`
- `audit/2026-08-05-ui-structure-refresh/review-detail-desktop.png`
- `audit/2026-08-05-ui-structure-refresh/new-task-desktop.png`
- `audit/2026-08-05-ui-structure-refresh/review-detail-mobile.png`
- `audit/2026-08-05-ui-structure-refresh/fidelity-ledger.md`

## Eight-point fidelity ledger

| Comparison point | Evidence obtained | Status / remaining work |
| --- | --- | --- |
| Copy and navigation | Designer DOM had Workbench and VIS only; Task 8 source diff changes no copy | Partial — verify administrator settings and screenshot copy |
| First-viewport hierarchy | Dashboard DOM and accepted concept inspected at desktop | Blocked — capture/render comparison still required |
| Typography | Token contracts remain 24/32, 18/26, 15/22, 14/22, 13/18, 12/18 | Blocked — computed-style and screenshot comparison still required |
| Palette and borders | New-task effective overrides now use field/border tokens | Blocked — computed colors and render comparison still required |
| Container and spacing | New-task raw final overrides normalized to spacing tokens | Blocked — all three desktop screenshot comparisons still required |
| Review action hierarchy | Preserved Tasks 1–7 source contracts and passing tests | Blocked — live detail screenshot and More interaction still required |
| Evidence linkage | Preserved shared issue/annotation state and passing tests | Blocked — live issue/frame/annotation interaction still required |
| Mobile order | Existing contract tests for decision/issues/evidence/audit/sticky action pass | Blocked — 390x844 live interaction and screenshot still required |

No row is reported as a visual `Match` because implementation screenshots were not captured.

## Copy diff

- Task 8 commit adds no visible label or navigation copy.
- Intentional copy differences introduced by Task 8: none.
- A screenshot-level above-the-fold copy comparison remains part of the fresh visual pass.

## Automated verification

- `npx vitest run tests/ui-refresh.test.ts --reporter=verbose` — 16/16 passed.
- `npm test` — 9 test files, 133/133 tests passed.
- `npm run build` — passed; Vite transformed 55 modules and emitted production assets.
- `git diff --check` — passed.
- `git diff --cached --check` — passed before commit.
- Staged/committed files were exactly `src/main.tsx`, `src/styles.css`, and `tests/ui-refresh.test.ts`.

## React Doctor

- Command: `npx -y react-doctor@latest . --verbose --diff`.
- Result: 58/100, 10 warnings (nine `no-multi-comp`, one existing responsive-ledger `prefer-tag-over-role`).
- This matches the score and diagnostics already documented by Tasks 6 and 7. No diagnostic points to a newly added Task 8 component or rule; the architectural warnings were left unchanged to avoid an unrelated single-file refactor.

## Concerns and handoff

- Fresh verification must complete the upload/create path, task-row interaction, review detail, administrator shell/VIS permissions, keyboard audit/overflow controls, native mobile viewport, all four screenshots, `view_image` accepted/render comparisons, and a final all-`Match` fidelity ledger.
- The pre-existing `package-lock.json` modification was not touched, staged, or committed.
- The temporary local dev server was stopped after the aborted browser pass.

## Focused visual correction: desktop density

Status: complete

Commit: `43a56b9 Tighten dashboard and task layout`

### Confirmed screenshot findings

1. The final dashboard cascade still forced `.priority-panel` to `min-height: 350px`, so a one-row priority queue rendered a large empty block.
2. The 1440x960 new-task page remained a single-column stack with 32px form padding; the measured page height was 1374px and the submission summary was fully below the first viewport.

### RED

- Added a contract requiring the final priority rule to size from its rows rather than reserve 350px.
- Added a desktop task-form contract requiring two columns for the first two sections, a full-width summary, four compact summary facts, and a 44px primary action while retaining the existing mobile single-column rule.
- `npx vitest run tests/ui-refresh.test.ts --reporter=verbose` failed with exactly those two missing layout behaviors (16 passed, 2 failed).

### GREEN

- Changed only the final `.priority-panel` override to `min-height: 0`; existing task rows retain their 64px minimum, separators, and content-driven multi-row growth.
- Added a desktop-only `@media (min-width: 961px)` layout:
  - basic information and review assets occupy the two first-row columns;
  - submission summary, inline error, and CTA span both columns;
  - panel and section padding use `--space-4` and `--space-3`;
  - four summary facts share one row and priority uses the compact second column;
  - disabled reason and the 44px CTA share the final row.
- The existing <=960px one-column layout and <=680px mobile summary/action rules remain unchanged.

### Verification

- Focused UI suite: 18/18 passed.
- Full suite: 9 files, 135/135 tests passed.
- Build: Vite passed, 55 modules transformed.
- `git diff --check` and cached diff check passed.
- React Doctor: unchanged 58/100 with the same nine multi-component and one existing role/tag warning; this CSS-only correction introduced no diagnostic.
- Committed files: `src/styles.css`, `tests/ui-refresh.test.ts` only.

### Preservation

- The existing `package-lock.json` modification and untracked `audit/` artifacts were not touched or staged.

## Final browser and fidelity verification

Status: complete. This section supersedes the earlier file-chooser-blocked visual status.

- Verification used the Codex in-app Browser at native `1440x960` and `390x844` viewports. The webpage file chooser was not used; a temporary review was created through the public local API and completed using the local AI fallback.
- Captured all required artifacts under `audit/2026-08-05-ui-structure-refresh/`: dashboard desktop, review detail desktop, new-task desktop, review detail mobile, and `fidelity-ledger.md`.
- Inspected accepted concept and implementation pairs with `view_image` for all four views.
- Verified designer task visibility/opening, the one-primary-action plus `More` hierarchy, More menu fit, issue-to-Frame/canvas activation, and audit disclosure behavior.
- Verified administrator approval visibility and editable VIS source controls. Verified designer VIS remains read-only.
- Mobile detail measured `scrollWidth=380` in a `390px` viewport, so there was no horizontal overflow. The opened More menu remained fully inside `390x844` (`right=359`, `bottom=783`).
- After commit `43a56b9`, the one-task dashboard priority panel measured about `211px` high and the complete dashboard fit in the `960px` viewport. The empty new-task form also measured `scrollHeight=960`, with no horizontal overflow and its submission summary/action visible in the first desktop viewport.
- The detailed comparison, above-the-fold copy differences, intentional deviations, and core-loop verdict are recorded in `audit/2026-08-05-ui-structure-refresh/fidelity-ledger.md`.
