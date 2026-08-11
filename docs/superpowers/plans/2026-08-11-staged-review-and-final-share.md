# Staged Review and Final Share Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the AI-only outcome with a persisted six-stage review, auditable returns and issue moderation, and a secure no-login final-review link while fixing the six reported review-detail UI defects.

**Architecture:** Keep the current React, Express, JSON/Postgres-document architecture. Move workflow, issue-resolution, and share-signing rules into focused pure/server services; keep route handlers thin and build reusable React review components instead of expanding the existing monolithic page further.

**Tech Stack:** React 19, TypeScript 5.8, Vite 8, Express 5, Vitest 4, Supertest, Postgres/JSON document storage, Node crypto.

## Global Constraints

- Workflow is exactly: design submission -> AI pre-review -> department review -> operations review -> final review -> archived.
- AI always hands a successful review to `department_review`; score and vetoes are evidence, not task status.
- Internal roles are exactly `设计师 | 部门负责人 | 运营 | 管理员`; administrators manage settings and have no business-action bypass.
- External final reviewers use only a signed project/version link; no internal account and no email notification.
- Design returns increment the submission version and rerun AI; review supplements do neither.
- Raw AI issues, excluded issues, prior Frames, prior versions, operations reviews, and audit history are never physically deleted.
- Final links expire after seven days, are revocable/regenerable, and archive the task atomically on approval.
- Brand in copied share text is exactly `EMKE`; version is exactly `V${submissionRound}`.
- Production requires `FINAL_REVIEW_LINK_SECRET` and rejects the documented local development value.
- Do not deploy, push, or modify unrelated existing untracked directories.
- Follow TDD: add a failing behavior test, run it and observe the expected failure, implement minimally, then rerun focused and affected tests.

---

### Task 1: Limit Vitest to the active checkout

**Files:**
- Modify: `vite.config.ts`
- Create: `tests/test-scope.test.ts`

**Produces:** Vitest `test.exclude` contains `...configDefaults.exclude` and `**/.worktrees/**`.

- [ ] Write a test that imports the config and asserts both the default exclusions and `**/.worktrees/**` are present.
- [ ] Run `npx vitest run tests/test-scope.test.ts --exclude '.worktrees/**'` and confirm the missing exclusion fails.
- [ ] Import `configDefaults` from `vitest/config`, retain defaults, and add `**/.worktrees/**`.
- [ ] Run the focused test and `npm test`; the root suite must not discover a test under any nested `.worktrees` directory.
- [ ] Commit as `test: limit vitest to the active checkout` and write the task report.

### Task 2: Unify roles, statuses, and strict permissions

**Files:**
- Create: `src/shared/reviewContracts.ts`
- Modify: `src/shared/session.ts`, `src/shared/reviewFlow.ts`, `server/types.ts`, `server/services/workflow.ts`, `server/index.ts`, `src/main.tsx`
- Test: `tests/session.test.ts`, `tests/review-workflow.test.ts`, affected existing role tests

**Produces:**
- `ClientRole = "设计师" | "部门负责人" | "运营" | "管理员"`
- Review statuses include `department_review`, `operation_review`, and `final_review`.
- `assertRole` is strict and `canViewTask` allows department, operations, and administrators to read all tasks.

- [ ] Write failing tests for department login/session normalization, strict administrator denial on designer operations, six-stage timeline, role navigation, and dashboard queues.
- [ ] Run `npx vitest run tests/session.test.ts tests/review-workflow.test.ts` and record the expected failures.
- [ ] Add shared contracts and consume them from the server and client instead of duplicating role/status unions.
- [ ] Remove the administrator bypass from `assertRole` and task mutations; keep settings routes explicitly administrator-only.
- [ ] Add department login with the ordinary access code; only designers may create, edit, select Frames, resubmit, or actively run their AI job.
- [ ] Update navigation and dashboard helpers so only designers enter creation/Frame flows; department and operations get their stage queues; administrators get no business-action queue.
- [ ] Run focused tests plus `tests/workflow-and-filters.test.ts` and `tests/operations-ui.test.ts`.
- [ ] Commit as `feat: add staged review roles and permissions` and write the task report.

### Task 3: Preserve submission versions and hand AI to department review

**Files:**
- Modify: `server/types.ts`, `server/db.ts`, `server/index.ts`, upload/Figma handling
- Create: `tests/review-versioning-api.test.ts`

**Produces:**
- `ReviewSubmission` records and `Database.submissions`.
- `ReviewFrame.submissionRound` and round-aware Frame queries.
- AI success always sets `department_review`.

- [ ] Write failing API tests for V1 submission time, low/high/veto AI handoff, V2 Frame preservation, and reading both versions.
- [ ] Run the new file and confirm current direct decision and Frame replacement behavior fail.
- [ ] Record a submission at upload creation, initial Figma AI start, and every resubmission.
- [ ] Add `submissionRound` to Frames; scope select/export/AI/detail queries by task and round.
- [ ] Preserve old Frames on resubmit and replace only duplicate data for the same new round.
- [ ] Set AI completion to `department_review` while retaining score/raw conclusion.
- [ ] Normalize legacy Frames/submissions deterministically from task/result timestamps without discarding data.
- [ ] Run the new file and all existing upload, Figma, queue, and resubmit tests.
- [ ] Commit as `feat: preserve review versions through AI handoff` and write the task report.

### Task 4: Add auditable department issue moderation

**Files:**
- Create: `server/services/reviewIssues.ts`, `tests/department-review-api.test.ts`
- Modify: `server/types.ts`, `server/db.ts`, `server/index.ts`

**Produces:**
- `IssueModeration`, `Database.issueModerations`, and `resolveEffectiveIssues(baseIssues, moderations)`.
- Internal endpoints `POST /api/reviews/:id/department-issues` and `POST /api/reviews/:id/issues/:issueId/moderations`.

- [ ] Write failing tests for department issue creation, exclusion, restoration, allowed updates, history, counts, immutable AI evidence, and forbidden roles/stages.
- [ ] Require moderation reason length 1-500; title max 120; description/suggestion max 2000; valid severity/must-fix; finite clamped annotation coordinates.
- [ ] Implement chronological effective-issue resolution without mutating base issues.
- [ ] Return base issues, effective issues, and moderation history; list counts use effective non-excluded issues.
- [ ] Prevent department submission while an effective must-fix item exists.
- [ ] Run new tests plus filters/sorting/detail tests.
- [ ] Commit as `feat: add auditable department issue moderation` and write the task report.

### Task 5: Add staged transitions and dual return loops

**Files:**
- Create: `server/services/reviewLifecycle.ts`, `tests/staged-review-api.test.ts`
- Modify: `server/types.ts`, `server/db.ts`, `server/index.ts`

**Produces:**
- `ReviewReturn`, `Database.reviewReturns`, and server-owned `WorkflowAction` commands.
- `POST /api/reviews/:id/workflow-actions` with `submit_department | submit_operations | request_design_revision | request_review_supplement | complete_review_supplement`.

- [ ] Write failing tests for department->operations, multiple operations reviews, operations->final, design return, department supplement, operations supplement, unchanged version, and no AI rerun.
- [ ] Validate action against exact role, current status/round, effective must-fix state, and at most one open return.
- [ ] Restrict operations review appends to operations stage or an operations supplement; submitted reviews remain immutable.
- [ ] Save design-return record, `needs_revision`, share revocation, and audit together; resubmit resolves the return and creates a new version.
- [ ] Save supplement return and stage together; completing it resolves the record and restores `resumeStage` without version/AI changes.
- [ ] Entering final review ensures one active share record exists for the current round.
- [ ] Keep `/director-decision` and `/admin-approve` as 410 compatibility responses with no mutation.
- [ ] Run new tests and existing operations/withdraw/void/resubmit tests.
- [ ] Commit as `feat: add staged transitions and return loops` and write the task report.

### Task 6: Add secure final-review shares and public APIs

**Files:**
- Create: `server/services/finalReviewShare.ts`, `tests/final-review-api.test.ts`
- Modify: `server/types.ts`, `server/db.ts`, `server/index.ts`, `.env.example`, `README.md`

**Produces:**
- `FinalReviewShare`, `FinalReviewAnnotation`, their database arrays, HMAC signing/resolution functions.
- Internal share get/regenerate/revoke endpoints and all `/api/final-review/:publicId` public endpoints specified in the approved plan; the signature is supplied only through `X-Final-Review-Signature`.

- [ ] Write failing tests for signing, non-persistence of signature, production secret guard, seven-day expiry, regenerate/revoke, claim locking, paused/reactivated link, draft annotations, safe payload, feedback return, approval, and concurrency.
- [ ] Exempt only the exact public final-review route family from internal session middleware; every public handler reads the signature only from `X-Final-Review-Signature` and verifies signature, share state, task state, and round.
- [ ] Sign `publicId:taskId:round` with HMAC-SHA-256 and timing-safe comparison; never log credential/signature.
- [ ] Implement status-specific 404/409/410/423 responses and safe terminal summaries.
- [ ] Persist annotation drafts; require a reason for must-fix to supplemental reclassification.
- [ ] Submit supplemental-only feedback without leaving final; submit any must-fix feedback atomically with design return, task change, share completion, and audit.
- [ ] Pause on operations supplement only when no drafts exist; reactivate same public ID with a new seven-day expiry after completion.
- [ ] Approve only with no effective/draft/submitted must-fix; finalize supplemental drafts, decision, archive, share, and audit in one mutation. First completion wins.
- [ ] Run new tests including concurrent approve/return attempts and existing API storage tests.
- [ ] Commit as `feat: add secure final review shares` and write the task report.

### Task 7: Fix review evidence presentation and annotations

**Files:**
- Create: `src/review/ReviewCanvas.tsx`, `src/review/issuePresentation.ts`, `tests/review-canvas.test.tsx`, `tests/review-detail-presentation.test.tsx`
- Modify: `src/main.tsx`, `src/styles.css`, affected UI tests

**Produces:** Reusable review canvas and pure title/location/marker presentation functions.

- [ ] Write failing render/style tests for hidden unnamed titles, `标注 1` location copy, exactly one image number, toolbar content height, light list surface, and disclosure defaults.
- [ ] Resolve title by meaningful localized title then reliable first sentence, otherwise render no title; accessible fallback is `问题标注 N`/`Issue annotation N`.
- [ ] Render annotation rectangle without a number and one numbered pin at its top-left/point; notes do not repeat the badge.
- [ ] Set evidence grid to explicit content rows and `align-content: start`; keep right issue scrolling independent.
- [ ] Set light list panel to `var(--surface)`, ordinary cards to a very light neutral, selected cards to light accent plus accent border; preserve dark contrast.
- [ ] Open dimension evidence and operations reviews by default; keep audit history closed.
- [ ] Replace brittle source-text assertions with behavior/render assertions where the touched component permits it.
- [ ] Run new tests and existing UI/light-theme tests.
- [ ] Commit as `fix: refine review evidence and annotations` and write the task report.

### Task 8: Add internal staged-review controls

**Files:**
- Create: `src/review/DepartmentReviewPanel.tsx`, `src/review/WorkflowActionPanel.tsx`, `src/review/FinalSharePanel.tsx`, `tests/internal-review-panels.test.tsx`
- Modify: `src/main.tsx`, shared workflow helpers, localized copy

**Produces:** Role-scoped internal actions, six-stage rail, historical-round read-only state, and share copy panel.

- [ ] Write failing tests for four login roles, queues, permitted/forbidden buttons, department moderation UI, operations actions, and share-copy output.
- [ ] Only designers see creation and resubmission; department/operations see their current stage actions; administrators have read-only business detail.
- [ ] Implement department add/edit/exclude/restore, raw evidence view, submit operations, and design return.
- [ ] Implement multiple operations reviews, submit final, department supplement, design return, and operations supplement completion.
- [ ] Implement share status, copy full message/link, expiry/opened/name/last action, revoke, and regenerate. Clipboard failure exposes selectable text.
- [ ] Copy exactly brand EMKE, task title as SKU, designer, current submission time, V-round, and current active URL.
- [ ] Show six workflow stages; selected historical rounds are read-only.
- [ ] Add complete Chinese/English text.
- [ ] Run new component tests plus session/operations/navigation/i18n tests.
- [ ] Commit as `feat: add internal staged review controls` and write the task report.

### Task 9: Add the no-login final-review page

**Files:**
- Create: `src/final-review/FinalReviewPage.tsx`, `src/final-review/finalReviewApi.ts`, `tests/final-review-page.test.tsx`
- Modify: application entry, shared canvas, styles, localized copy

**Produces:** `/final-review/<publicId>#<signature>` app route that renders before internal session/login and exposes only final-review content/actions. The page removes the fragment with `replaceState`; API paths contain only `publicId` and send the signature in `X-Final-Review-Signature`.

- [ ] Write failing tests for no-login load, claim, persisted drafts, supplemental feedback, must-fix return, operations supplement pause, approval confirmation, and read-only terminal states.
- [ ] Detect the final route before internal session rendering, read the signature from the fragment, remove it with `replaceState`, and mount no dashboard/menu/settings.
- [ ] Show only approved current-version project summary, images, AI evidence, effective issues, necessary moderation history, operations reviews, prior outcomes, and current final records.
- [ ] Support click and drag annotations with pointer/touch/keyboard-accessible alternatives; save drafts server-side for reload continuity.
- [ ] Block approval on any must-fix; require reason to reclassify; require all drafts resolved before operations supplement.
- [ ] Submit feedback according to draft types and allow approval to finalize pending supplemental drafts.
- [ ] Render approved/revision/revoked/expired/version-mismatch as read-only completion; paused as waiting for operations.
- [ ] Default to Chinese and retain language switching.
- [ ] Run new page/canvas tests, typecheck, and build.
- [ ] Commit as `feat: add no-login final review page` and write the task report.

### Task 10: Complete compatibility, verification, and handoff

**Files:**
- Modify: `README.md` and only files required by verification fixes
- Test: full project and real browser acceptance

- [ ] Document four internal roles, six stages, dual returns, share link, secret, and legacy behavior.
- [ ] Run `npm test`, `./node_modules/.bin/tsc --noEmit`, and `npm run build` with zero failures.
- [ ] Run `npx -y react-doctor@latest . --verbose --diff`; fix every new serious finding and do not regress the score.
- [ ] Browser-verify desktop/mobile and light/dark for normal approval, final design return/V2, and operations supplement/resume.
- [ ] Verify all six reported UI defects on the actual rendered detail.
- [ ] Verify legacy `approved`, `needs_revision`, operations reviews, and missing round fields read successfully.
- [ ] Run `git diff --check`; exclude all unrelated untracked directories and do not deploy or push.
- [ ] Commit as `test: verify staged review and final share flow` and write the task report.
