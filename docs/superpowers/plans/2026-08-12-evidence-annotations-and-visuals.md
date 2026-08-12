# Evidence, Annotations, and Review-Detail Visuals Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merge issue moderation and creation into “Evidence and issues,” let department and operations reviewers annotate the design directly, suppress untrusted AI markers, remove visible issue text from the image, and correct light-theme and workflow-button styling.

**Architecture:** Keep immutable AI issues as source records and express every human change as an auditable moderation. Replace the standalone department form with one role-aware evidence panel. Extract the proven final-review drawing behavior into a shared annotation layer whose percentages are calculated from the actual rendered image content box. Keep `ReviewCanvas` presentation-only: numbered pins and area outlines on the image, issue content in the adjacent list/drawer.

**Tech Stack:** React 19, TypeScript 5.8, Express 5, Vitest 4, happy-dom, CSS custom properties.

## Global Constraints

- The six-stage order is unchanged.
- AI source issues and prior moderation records are immutable.
- Department leads may update, exclude, restore, and add issues only during the current department-review stage.
- Operations reviewers may add and edit their own operations issues only during the current operations-review stage; they may not rewrite or exclude AI issues.
- Every human mutation requires a reason and records actor, time, before value, and after value.
- An active operations must-fix issue blocks submission to final review.
- Annotation coordinates are percentages of the displayed image content, not the stage, toolbar, or letterbox.
- Invalid or incomplete AI coordinates produce no marker. Do not substitute center coordinates or default sizes.
- The image contains only numbered pins and optional area outlines. Issue title and suggestion text remain in the issue list or drawer.
- Information-bearing light-theme text must meet a contrast ratio of at least 4.5:1.
- Workflow buttons share a 10 px radius and at least 36 px height on desktop and mobile.
- Follow TDD for every task: observe the focused test fail for the intended reason, implement the smallest complete behavior, then run the focused and affected suites.
- Do not deploy, migrate Production data, or modify unrelated files.

---

### Task 1: Generalize auditable issue mutations for department and operations roles

**Files:**
- Modify: `server/types.ts`
- Modify: `server/services/reviewIssues.ts`
- Modify: `server/services/reviewLifecycle.ts`
- Modify: `server/index.ts`
- Modify: `src/review/internalReviewApi.ts`
- Create: `tests/operations-issues-api.test.ts`
- Test: `tests/department-review-api.test.ts`
- Test: `tests/staged-review-api.test.ts`

**Interfaces:**

```ts
type ReviewIssueOrigin = "ai" | "department" | "operations" | "final";

type IssueMutationCommand =
  | { action: "create"; issue: HumanIssueInput; reason: string; expectedUpdatedAt: string }
  | { action: "update"; issueId: string; changes: HumanIssueChanges; reason: string; expectedUpdatedAt: string }
  | { action: "exclude"; issueId: string; reason: string; expectedUpdatedAt: string }
  | { action: "restore"; issueId: string; reason: string; expectedUpdatedAt: string };
```

- `POST /api/reviews/:id/issue-mutations` consumes `IssueMutationCommand` and derives actor ID, actor name, and actor role from the trusted session.
- A successful response returns `{ issue, effectiveIssues, issueModerations, updatedAt }`.
- A stale `expectedUpdatedAt` returns `409` without mutation.

- [ ] Add failing API cases for department create/update/exclude/restore; operations create/edit-own; operations edit-foreign denial; operations AI update/exclude denial; wrong stage; historical round; missing reason; stale `updatedAt`; and server-owned actor metadata.
- [ ] Run `npx vitest run tests/department-review-api.test.ts tests/operations-issues-api.test.ts tests/staged-review-api.test.ts --reporter=dot` and confirm the new operations contract and stale-write checks fail.
- [ ] Extend `ReviewIssue.origin` and `IssueModeration.actorRole` with `operations`/`运营`, while keeping all existing serialized values readable.
- [ ] Add `assertIssueMutationPermission(command, issue, task, session)` so routes never infer permission from a hidden button. For operations, require `task.status === "operation_review"`, current round, `issue.origin === "operations"`, and `issue.createdById === session.userId` for updates.
- [ ] Store the complete `before` and `after` issue snapshots on update, and explicit action metadata on create/exclude/restore. Keep the AI source issue unchanged.
- [ ] Require a non-blank reason of 1–500 characters for every action. Require an additional reason when an operations issue changes from must-fix to suggestion.
- [ ] In the `submit_operations` transition, reject an active operations must-fix issue with `409` and return its issue IDs; keep the existing department must-fix gate for submission to operations.
- [ ] Keep the old department endpoints as thin compatibility adapters that call the same service; mark them for removal only after all current clients use `issue-mutations`.
- [ ] Update `internalReviewApi.ts` to expose `mutateIssue(taskId, command)` and remove role data from the request body.
- [ ] Rerun the focused tests and `npx vitest run tests/final-review-api.test.ts tests/api-storage.test.ts --reporter=dot`.
- [ ] Commit as `feat: unify auditable review issue mutations`.

---

### Task 2: Replace the standalone department panel with a unified evidence panel

**Files:**
- Create: `src/review/EvidenceIssuesPanel.tsx`
- Create: `src/review/IssueHistoryDisclosure.tsx`
- Modify: `src/review/ReviewCanvas.tsx`
- Modify: `src/main.tsx`
- Modify: `src/styles.css`
- Remove after all imports are gone: `src/review/DepartmentReviewPanel.tsx`
- Rewrite: `tests/internal-review-panels.test.tsx`
- Modify: `tests/review-detail-presentation.test.tsx`

**Produces:**

```ts
type EvidenceIssuesPanelProps = {
  role: ClientRole;
  status: ReviewStatus;
  currentRound: number;
  selectedRound: number;
  frames: ReviewFrame[];
  baseIssues: ReviewIssue[];
  effectiveIssues: EffectiveReviewIssue[];
  moderations: IssueModeration[];
  selectedIssueId?: string;
  onSelectIssue(issue: EffectiveReviewIssue): void;
  onBeginCreate(): void;
  onBeginEdit(issue: EffectiveReviewIssue): void;
  onExclude(issue: EffectiveReviewIssue): void;
  onRestore(issue: EffectiveReviewIssue): void;
};
```

- [ ] Write failing real-render tests that prove there is no `department-review-panel`, the evidence list contains an Add issue button at its bottom, excluded items can be revealed, department actions appear only in the live department stage, operations actions appear only on eligible operations issues, and historical rounds are read-only.
- [ ] Run `npx vitest run tests/internal-review-panels.test.tsx tests/review-detail-presentation.test.tsx --reporter=dot` and verify the standalone panel assertions fail.
- [ ] Build `EvidenceIssuesPanel` around the existing round/frame/type/severity filters plus new resolution and must-fix filters. Active counts exclude excluded issues; the Excluded filter deliberately reveals them.
- [ ] Move update, exclude, restore, and add entry points onto each effective issue card/list footer. Do not duplicate raw AI evidence as a second editable list.
- [ ] Render `IssueHistoryDisclosure` inside each card. Show immutable source issue plus chronological moderation entries with actor, time, reason, and changed fields; default the disclosure closed.
- [ ] In `main.tsx`, pass `baseIssues`, `effectiveIssues`, and `issueModerations` directly from the detail response. Remove the `DepartmentReviewPanel` import and render site.
- [ ] Delete the now-unused standalone component only after `rg -n "DepartmentReviewPanel" src tests` reports no production import and tests have been rewritten against the unified panel.
- [ ] Preserve card-to-frame selection: selecting a card selects its frame before focusing its marker; selecting a marker reveals and scrolls the matching card.
- [ ] Rerun the focused tests plus `npx vitest run tests/workflow-and-filters.test.ts tests/operations-ui.test.ts --reporter=dot`.
- [ ] Commit as `feat: integrate issue review into evidence list`.

---

### Task 3: Add a shared direct-annotation layer and right-side issue drawer

**Files:**
- Create: `src/review/annotationGeometry.ts`
- Create: `src/review/AnnotationDrawingLayer.tsx`
- Create: `src/review/IssueEditorDrawer.tsx`
- Modify: `src/review/ReviewCanvas.tsx`
- Modify: `src/final-review/FinalReviewPresentation.tsx`
- Modify: `src/main.tsx`
- Modify: `src/styles.css`
- Create: `tests/annotation-geometry.test.ts`
- Create: `tests/annotation-drawing-layer.test.tsx`
- Create: `tests/issue-editor-drawer.test.tsx`

**Interfaces:**

```ts
export type PercentPoint = { xPercent: number; yPercent: number };
export type AnnotationDraft = PercentPoint & {
  type: "point" | "rect";
  widthPercent?: number;
  heightPercent?: number;
};

export function renderedImageContentRect(input: {
  box: DOMRectReadOnly;
  naturalWidth: number;
  naturalHeight: number;
}): { left: number; top: number; width: number; height: number };

export function pointerToImagePercent(
  clientX: number,
  clientY: number,
  contentRect: { left: number; top: number; width: number; height: number }
): PercentPoint | undefined;
```

- [ ] Add failing geometry tests for wide, square, and tall images; letterboxing on both axes; outside-image clicks; 50%, 100%, and 220% zoom; drag direction reversal; and boundary clamping. Expected stored coordinates must be identical across zoom levels.
- [ ] Add failing component tests for click-to-point, drag-to-rectangle, Enter/Space placement, arrow-key movement, Shift+arrow 5% movement, cancel discarding the annotation, and pointer actions outside the rendered image doing nothing.
- [ ] Run `npx vitest run tests/annotation-geometry.test.ts tests/annotation-drawing-layer.test.tsx tests/issue-editor-drawer.test.tsx --reporter=dot` and confirm missing modules are the only failures.
- [ ] Implement `renderedImageContentRect` using the image natural aspect ratio and the measured image element box. Return `undefined` from `pointerToImagePercent` when the pointer is outside content; do not coerce it to 50/50.
- [ ] Extract the final-review `DrawingLayer` behavior into `AnnotationDrawingLayer`; have internal review and public final review consume the same geometry and keyboard implementation.
- [ ] When Add issue starts, lock the selected current-round frame, enter annotation mode, and open `IssueEditorDrawer` only after a point or area is placed. Cancelling clears both draft and drawer state.
- [ ] The drawer fields are title, type, severity, must-fix, judgment, revision suggestion, and reason. Do not render editable raw X/Y inputs. Submit the verified frame ID and draft annotation through `issue-mutations`.
- [ ] Close the drawer and reload read-only state when the server reports a role, stage, round, or `updatedAt` conflict.
- [ ] Rerun the focused tests and `npx vitest run tests/final-review-page.test.tsx tests/final-review-api.test.ts --reporter=dot`.
- [ ] Commit as `feat: add direct issue annotation tools`.

---

### Task 4: Reject incomplete AI annotation geometry without invented defaults

**Files:**
- Modify: `server/services/aiReview.ts`
- Modify: `server/index.ts`
- Create: `src/shared/annotationIntegrity.ts`
- Test: `tests/workflow-and-filters.test.ts`
- Test: `tests/ai-review-background-api.test.ts`
- Test: `tests/annotation-integrity-api.test.ts`

**Produces:**

```ts
function normalizeAiAnnotation(value: unknown): Annotation | undefined {
  // returns a value only when type, confidence, x, y, and the dimensions
  // required by that type are explicitly finite and valid
}
```

- [ ] Add table-driven failing cases for missing confidence, x, y, rect width, rect height, frame identity, unknown frame, ambiguous multi-frame issue, NaN, Infinity, negative sizes, out-of-range coordinates, and known generic placeholder rectangles. Keep a complete confidence-0.8 annotation as the positive boundary.
- [ ] Add response tests proving an invalid AI annotation remains a text issue but has no `annotationSuggestion`; a department-corrected manual annotation on that issue remains visible.
- [ ] Run `npx vitest run tests/workflow-and-filters.test.ts tests/ai-review-background-api.test.ts tests/annotation-integrity-api.test.ts --reporter=dot` and confirm current center/default-size fallback cases fail.
- [ ] Replace the current `?? 50`, `?? 30`, `?? 20`, `?? 12`, and implicit confidence defaults in `server/services/aiReview.ts` with explicit field validation. A rect requires x/y/width/height; a point requires x/y. Confidence must be explicitly at least 0.8.
- [ ] Bind the annotation to an exact selected current-round `frameId` before persistence. Single-frame fallback is allowed only when there is exactly one candidate frame; multi-frame absence or ambiguity removes the annotation.
- [ ] Keep boundary clamping only after completeness and finite-number checks. Do not let clamping create a marker from invalid input.
- [ ] At the response boundary, suppress legacy unbound AI annotations and generic placeholders; preserve `source: "manual"` corrections and final-review annotations.
- [ ] Rerun the focused tests and `npx vitest run tests/review-canvas.test.tsx tests/review-detail-presentation.test.tsx --reporter=dot`.
- [ ] Commit as `fix: require trustworthy annotation geometry`.

---

### Task 5: Remove visible issue text from internal and public canvases

**Files:**
- Modify: `src/review/ReviewCanvas.tsx`
- Modify: `src/final-review/FinalReviewPresentation.tsx`
- Modify: `src/styles.css`
- Modify: `tests/review-canvas.test.tsx`
- Modify: `tests/final-review-page.test.tsx`
- Modify: `tests/review-detail-presentation.test.tsx`

- [ ] Replace the existing `.annotation-note` test with failing assertions that no visible title or suggestion is a descendant of `.image-frame`, while issue cards still contain the full content.
- [ ] Add accessibility tests proving every marker is a focusable button with `aria-label="Issue annotation N"`, and point/area marker activation calls `onIssueFocus`.
- [ ] Run `npx vitest run tests/review-canvas.test.tsx tests/final-review-page.test.tsx tests/review-detail-presentation.test.tsx --reporter=dot` and observe current note-card rendering fail.
- [ ] Remove `getIssueTitle` and `getIssueSuggestion` from the canvas API. Render only `.annotation-region` and `.annotation-pin`; use a short generic marker tooltip, never the issue title or suggestion.
- [ ] Remove `.annotation-note` styles and any responsive overrides. Keep the selected and keyboard-focus states of pins and regions obvious in light and dark themes.
- [ ] Verify the same canvas component is used by the internal detail and no-login final-review presentation, so the text-card rule cannot drift between surfaces.
- [ ] Rerun the focused tests plus `npx vitest run tests/light-theme-readability.test.ts --reporter=dot`.
- [ ] Commit as `fix: keep issue text outside review images`.

---

### Task 6: Correct light-theme progress contrast and workflow-button geometry

**Files:**
- Modify: `src/styles.css`
- Modify: `tests/light-theme-readability.test.ts`
- Modify: `tests/review-workflow-utilities.test.tsx`
- Create: `tests/workflow-action-geometry.test.ts`

**Observable CSS contract:**

```css
:root {
  --ai-progress-active-text: #1f5f8f;
}

.ai-progress-steps span.active,
.ai-progress-steps span.active b {
  color: var(--ai-progress-active-text);
}

.workflow-action-buttons button {
  min-height: 36px;
  border-radius: 10px;
}
```

- [ ] Add failing contrast calculations using the actual active text/background variables and assert at least 4.5:1 in light and dark themes. Do not pass by checking for token names only.
- [ ] Add failing source/style tests that all direct workflow-action button variants resolve to 10 px radius and at least 36 px height at desktop and mobile widths; explicitly cover Submit to operations review and Return to designer.
- [ ] Run `npx vitest run tests/light-theme-readability.test.ts tests/review-workflow-utilities.test.tsx tests/workflow-action-geometry.test.ts --reporter=dot` and confirm the pale accent and 999 px primary radius fail.
- [ ] Introduce dedicated semantic text tokens for progress labels. Keep pale blue only for decoration and borders; verify dark mode independently.
- [ ] Apply the shared workflow button geometry after variant styles so primary, secondary, and destructive colors cannot change shape.
- [ ] Rerun focused tests and `npx vitest run tests/ui-refresh.test.ts tests/operations-ui.test.ts --reporter=dot`.
- [ ] Commit as `fix: improve review-detail visual consistency`.

---

### Task 7: Full verification and browser acceptance matrix

**Files:**
- Create: `docs/qa/2026-08-12-evidence-annotations-and-visuals.md`
- Update only if behavior changed: `README.md`

- [ ] Run `npx vitest run tests/department-review-api.test.ts tests/operations-issues-api.test.ts tests/staged-review-api.test.ts tests/internal-review-panels.test.tsx tests/review-detail-presentation.test.tsx tests/annotation-geometry.test.ts tests/annotation-drawing-layer.test.tsx tests/issue-editor-drawer.test.tsx tests/workflow-and-filters.test.ts tests/ai-review-background-api.test.ts tests/annotation-integrity-api.test.ts tests/review-canvas.test.tsx tests/final-review-page.test.tsx tests/light-theme-readability.test.ts tests/review-workflow-utilities.test.tsx tests/workflow-action-geometry.test.ts --reporter=dot`.
- [ ] Run `npx tsc --noEmit`, `npm test`, `npm run build`, and `git diff --check`.
- [ ] Run the repository `react-doctor` skill against the changed React surface and record the score; fix every new warning and do not accept a score regression.
- [ ] In a local browser, verify department and operations accounts at desktop and mobile widths in light and dark themes. Capture: integrated issue list, excluded filter, point placement, area placement, drawer, zoom 50/100/220, wide/square/tall Frames, card-to-pin focus, pin-to-card focus, AI progress, and both workflow buttons.
- [ ] Confirm there is no visible issue title/suggestion inside internal or public images, no ordinary raw X/Y field, no invalid AI marker, and no department panel below the evidence area.
- [ ] Record pass/fail, screenshot paths, contrast ratios, browser size, tested role/stage, and the exact commit SHA in `docs/qa/2026-08-12-evidence-annotations-and-visuals.md`.
- [ ] Commit as `test: verify unified evidence and annotations`.

## Plan Self-Review Checklist

- [ ] Every browser comment about evidence, annotation placement, canvas text, department consolidation, manual issue creation, light-theme readability, and button geometry maps to at least one failing test and one browser acceptance check.
- [ ] All user-controlled mutations have a server-side role, stage, round, ownership, reason, and stale-version check.
- [ ] The same coordinate functions are used by internal and final-review drawing layers.
- [ ] AI invalid-data suppression and manual-correction preservation are both covered.
- [ ] `rg -n 'TO''DO|T''BD|FILL''_ME|[.]{3}' docs/superpowers/plans/2026-08-12-evidence-annotations-and-visuals.md` reports no unresolved implementation marker.
- [ ] Type names and endpoint shapes match the confirmed design and the other three implementation plans.
