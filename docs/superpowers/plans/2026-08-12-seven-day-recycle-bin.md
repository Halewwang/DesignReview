# Seven-Day Project Recycle Bin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the current designer-only “void” action with a role-safe recycle bin that hides deleted projects, permits authorized restoration, and permanently removes all project content exactly seven days after deletion.

**Architecture:** Add an explicit `recycled` lifecycle state and deletion metadata to the project record. Perform delete/restore through compare-and-set mutations that cancel jobs, revoke final links, and rotate media access. Use one idempotent purge service for hourly scheduled cleanup, asynchronous catch-up, and administrator immediate purge. Purge removes every project reference and media record, then retains only a separate content-free deletion certificate.

**Tech Stack:** TypeScript 5.8, Express 5, React 19, Vitest 4, Postgres/local key-value storage, Vercel Cron.

## Global Constraints

- The retention period is exactly `7 * 24 * 60 * 60 * 1000` milliseconds from UTC `deletedAt`.
- Delete affects the complete project and every round, not only the viewed round.
- Designers may delete/restore their own projects only; department leads may delete/restore projects in their normal view scope; administrators may delete/restore any project and purge immediately; operations and external final reviewers may do neither.
- Permission is enforced by the server using trusted account IDs from the account plan.
- Every delete and restore request includes the last observed `updatedAt`. Stale actions return `409` and make no change.
- Delete/delete is idempotent. Delete/restore, restore/purge, workflow/delete, and background-write/delete have deterministic single-winner behavior.
- Recycled projects are absent from normal lists, queues, search, counts, scores, and status polling.
- Delete cancels active AI work and any late callback from a retired Figma-import worker still running during a rolling deployment, revokes active/paused final-review shares, rotates media access, and blocks every late project write.
- Restore never resumes a cancelled job or re-enables an old final-review link.
- Automatic and manual purge use the same idempotent service.
- Purge removes task, rounds, frames, media, results, issues, moderation, operations reviews, returns, shares, final annotations, decisions, logs, and jobs. It never removes accounts or sessions.
- The retained certificate contains only project ID, deleting actor ID/role, deletion time, purge time, prior status, and purge type. It contains no title, deletion reason, image, issue/review text, AI output, or person display name.
- Existing legacy `voided` projects are not silently enrolled in seven-day deletion. They remain on a `legacy_hold` compatibility path until an administrator explicitly converts them.
- Follow TDD for every task. Do not enable Production cron, convert legacy voided data, apply Production purge, or deploy without separate authorization.

---

### Task 1: Add recycle lifecycle contracts and strict permissions

**Files:**
- Modify: `src/shared/reviewContracts.ts`
- Modify: `server/types.ts`
- Create: `server/services/recycleBin.ts`
- Modify: `server/services/workflow.ts`
- Create: `tests/recycle-bin-domain.test.ts`
- Modify: `tests/review-workflow.test.ts`
- Modify: `tests/workflow-and-filters.test.ts`

**Interfaces:**

```ts
export type ProjectDeletion = {
  deletedAt: string;
  purgeAfter: string;
  deletedById: string;
  deletedByName: string;
  deletedByRole: "设计师" | "部门负责人" | "管理员";
  deleteReason: string;
  deletedFromStatus: Exclude<ReviewStatus, "recycled">;
};

export type DeletionCertificate = {
  projectId: string;
  deletedById: string;
  deletedByRole: "设计师" | "部门负责人" | "管理员";
  deletedAt: string;
  purgedAt: string;
  priorStatus: Exclude<ReviewStatus, "recycled">;
  purgeType: "scheduled" | "catch_up" | "administrator";
};
```

- [ ] Add failing domain tests for the permission matrix, stable designer ownership, department visibility, operations/final denial, deletion metadata, exact seven-day calculation, reason length 1–500, and legacy `voided` exclusion from automatic purge.
- [ ] Add failing workflow tests proving `recycled` is never a normal transition source/target and normal visibility/count helpers exclude it.
- [ ] Run `npx vitest run tests/recycle-bin-domain.test.ts tests/review-workflow.test.ts tests/workflow-and-filters.test.ts --reporter=dot` and confirm the lifecycle/permission contract is missing.
- [ ] Add `recycled` to the shared status union, and add optional `deletion?: ProjectDeletion` to `ReviewTask`. A valid recycled task must contain deletion metadata; an active task must not.
- [ ] Implement `assertCanRecycleTask`, `assertCanRestoreTask`, `purgeAfterFor`, `restoredStatusFor`, and `isRecycledTask` as pure functions.
- [ ] `restoredStatusFor` maps `figma_reading` to `figma_read_failed`, `ai_reviewing` to `ai_review_failed`, and otherwise restores department/operations/final/archived and other stable stages exactly. It never restores `voided` or `recycled` as an active status.
- [ ] Remove the current delete permission’s dependency on `assertTaskPermission`; use the dedicated role matrix and stable account ownership.
- [ ] Rerun focused tests plus `npx vitest run tests/staged-review-api.test.ts tests/final-review-api.test.ts --reporter=dot`.
- [ ] Commit as `feat: define recoverable project deletion`.

---

### Task 2: Implement transactional move-to-recycle and late-write freezing

**Files:**
- Modify: `server/index.ts`
- Modify: `server/services/recycleBin.ts`
- Modify: `server/services/reviewLifecycle.ts`
- Modify: `server/services/finalReviewShare.ts`
- Modify: `server/services/reviewMedia.ts`
- Create: `tests/recycle-bin-api.test.ts`
- Modify: `tests/ai-review-background-api.test.ts`
- Modify: `tests/api-storage.test.ts`

**Endpoint:**

`POST /api/reviews/:id/recycle` accepts `{ reason, expectedUpdatedAt }` and returns `{ projectId, deletedAt, purgeAfter, updatedAt, alreadyRecycled }`.

- [ ] Add failing API cases for designer own/foreign, department visible, administrator any, operations denial, stale `updatedAt`, all active workflow stages, all rounds affected, missing/oversized reason, repeated delete, and deleted project detail returning a stable `410` recycle state.
- [ ] Add concurrency cases for delete/delete, delete/workflow transition, delete/a late callback from a retired Figma-import worker, delete/AI result, and delete/late log. Exactly one incompatible mutation may win; no project content may change after recycled state wins.
- [ ] Run `npx vitest run tests/recycle-bin-api.test.ts tests/ai-review-background-api.test.ts tests/api-storage.test.ts --reporter=dot` and confirm current `DELETE` merely changes status to `voided` and permits late-write windows.
- [ ] Replace the current destructive-looking `DELETE /api/reviews/:id` behavior with `POST /recycle`. Keep the old endpoint as a `410` compatibility response explaining that clients must refresh; do not silently apply new semantics to stale clients without a reason/version.
- [ ] In one compare-and-set review mutation: authorize, compare `expectedUpdatedAt`, set status/deletion metadata, cancel all queued/running jobs for the task, revoke active/paused final shares, and append a safe deletion audit event.
- [ ] In the same storage transaction when Postgres is used, set `media-access:<taskId>` to `recycled` and increment its version. In local mode, write a recovery journal before the two atomic file replacements and complete/replay it idempotently after interruption.
- [ ] Add `assertProjectWritable(task, expectedRound?)` immediately before every project frame write, AI result/issue write, job progress write, log append, moderation, workflow transition, and share mutation. Keep explicit coverage for retired Figma-worker callbacks during rolling deployment. A recycled task returns a typed no-op/cancel result to queue workers and `410` to interactive clients.
- [ ] Make repeated authorized recycle return the existing deletion metadata even if the original `expectedUpdatedAt` is old. An unauthorized caller still receives `403` and learns no additional deletion detail.
- [ ] Rerun focused tests plus `npx vitest run tests/staged-review-api.test.ts tests/final-review-api.test.ts tests/department-review-api.test.ts --reporter=dot`.
- [ ] Commit as `feat: move deleted projects to recycle bin`.

---

### Task 3: Add recycle-bin list and safe restore APIs

**Files:**
- Modify: `server/services/recycleBin.ts`
- Modify: `server/index.ts`
- Create: `tests/recycle-bin-restore.test.ts`
- Modify: `tests/recycle-bin-api.test.ts`
- Modify: `tests/final-review-api.test.ts`

**Endpoints:**

- `GET /api/recycle-bin` returns only authorized recycled-project summaries.
- `POST /api/recycle-bin/:id/restore` accepts `{ expectedUpdatedAt }`.

**Summary response:**

```ts
export type RecycleBinItem = {
  id: string;
  title: string;
  deletedAt: string;
  purgeAfter: string;
  deletedByName: string;
  deletedByRole: "设计师" | "部门负责人" | "管理员";
  previousStatus: ReviewStatus;
  updatedAt: string;
};
```

- [ ] Add failing list tests for designer own-only, department view scope, administrator all, operations denial, normal list/count exclusion, and sorting by newest deletion.
- [ ] Add failing restore tests for every prior-stage mapping, designer/department/admin permission, operations denial, stale version, repeated restore, restore/purge race, cancelled jobs remaining cancelled, and archived restore.
- [ ] Add final-review restore tests proving every old link remains revoked and a new link must be generated explicitly; restore must not reactivate or extend any share.
- [ ] Run `npx vitest run tests/recycle-bin-api.test.ts tests/recycle-bin-restore.test.ts tests/final-review-api.test.ts --reporter=dot` and confirm endpoints are absent.
- [ ] Project only the minimum recycle-list fields after applying the same normal view scope plus recycle permission. Return `403` to operations and `404` for inaccessible IDs.
- [ ] In one compare-and-set mutation, derive the safe status from `deletedFromStatus`, remove active deletion metadata, set a new `updatedAt`, keep jobs cancelled, append restore audit, and preserve all evidence/history.
- [ ] Set task media access back to `active` with another version increment only after the project restore commits. Replay the local recovery journal if one side is interrupted.
- [ ] When restoring final review, keep zero active share records and return `requiresNewFinalShare: true`; the existing Regenerate action must create a fresh public ID/signature.
- [ ] Rerun focused tests plus `npx vitest run tests/review-versioning-api.test.ts tests/staged-review-api.test.ts --reporter=dot`.
- [ ] Commit as `feat: restore projects from recycle bin`.

---

### Task 4: Permanently purge every project reference and keep only a safe certificate

**Files:**
- Create: `server/services/projectPurge.ts`
- Modify: `server/db.ts`
- Modify: `server/services/reviewMedia.ts`
- Create: `tests/project-purge.test.ts`
- Create: `tests/project-purge-concurrency.test.ts`
- Test: `tests/api-storage.test.ts`

**Interfaces:**

```ts
export async function purgeProject(input: {
  taskId: string;
  expectedUpdatedAt?: string;
  purgeType: "scheduled" | "catch_up" | "administrator";
  now: string;
}): Promise<{ purged: boolean; certificate: DeletionCertificate }>;
```

Certificate key is `deletion-certificate:<taskId>`; local/transaction recovery journal key is `purge-journal:<taskId>`.

- [ ] Build a complete fixture containing a task plus submissions, frames, media variants, results/raw AI, issues, issue moderations, operations reviews, returns, final shares, final annotations, decisions, logs, jobs, account records, and sessions.
- [ ] Add failing assertions that purge removes every task-related value and all `media:<taskId>:` records while preserving unrelated projects, accounts, and sessions.
- [ ] Assert the certificate exact-key whitelist and serialized text do not contain title, reason, actor name, frame/image data, issue/reviewer content, AI output, or media reference.
- [ ] Add restart/race cases for interruption after quarantine, after core review removal, during media deletion, repeated purge, restore while purging, and two purge workers. All reruns converge to one certificate and no project content.
- [ ] Run `npx vitest run tests/project-purge.test.ts tests/project-purge-concurrency.test.ts tests/api-storage.test.ts --reporter=dot` and confirm there is no complete purge service.
- [ ] First set `media-access` to `purged` and increment version, then write a purge journal/certificate intent. Remove all task-linked arrays in one review mutation, delete direct media keys by validated prefix, write the final certificate, and remove the journal. Postgres performs these steps in one transaction; local mode replays the journal until complete.
- [ ] Treat a missing task with an existing certificate as successful idempotent purge. Treat a missing task without a certificate as `404` for manual calls and a counted skip for maintenance.
- [ ] Validate every array predicate by task ID and, for records linked through share/frame IDs, by a captured set of task-owned IDs so malformed legacy references cannot survive.
- [ ] Rerun focused tests plus `npx vitest run tests/final-review-api.test.ts tests/review-media-store.test.ts --reporter=dot`.
- [ ] Commit as `feat: permanently purge recycled project content`.

---

### Task 5: Add hourly purge, throttled catch-up, and administrator immediate purge

**Files:**
- Create: `server/services/recycleMaintenance.ts`
- Modify: `server/index.ts`
- Modify: `vercel.json`
- Modify: `.env.example`
- Create: `tests/recycle-maintenance.test.ts`
- Create: `tests/recycle-cron-api.test.ts`
- Modify: `tests/project-purge-concurrency.test.ts`

**Endpoints:**

- `GET /api/maintenance/recycle-bin-purge` — Vercel Cron with `Authorization: Bearer ${CRON_SECRET}`.
- `DELETE /api/recycle-bin/:id` — administrator only; body `{ expectedUpdatedAt, confirmationProjectId }`.

- [ ] Add fake-clock boundary tests for one millisecond before expiry, exact `purgeAfter`, one millisecond after, multiple due projects, future project skip, failed-project quarantine/retry, and no duplicate certificate.
- [ ] Add cron authentication tests for GET with missing/wrong/correct secret, non-GET method denial, Production missing-secret refusal, hourly configuration, safe count-only response, and no project content in errors/logs.
- [ ] Add catch-up tests proving ordinary requests schedule at most one asynchronous maintenance run per hour, never await it, and retry after failure once the throttle expires.
- [ ] Add immediate-purge tests for administrator only, exact project-ID confirmation, stale version, double submit, and non-recycled project denial.
- [ ] Run `npx vitest run tests/recycle-maintenance.test.ts tests/recycle-cron-api.test.ts tests/project-purge-concurrency.test.ts --reporter=dot` and confirm scheduler/routes are absent.
- [ ] Confirm the current Vercel project plan supports an hourly schedule. Configure `{ "path": "/api/maintenance/recycle-bin-purge", "schedule": "0 * * * *" }` only on a plan that permits hourly Cron; block release if the project is on a once-daily Hobby limit. Reject Production startup/cron requests when `CRON_SECRET` is missing.
- [ ] Select due tasks using `Date.parse(purgeAfter) <= now`. Process bounded batches sequentially through `purgeProject`; return counts for purged/skipped/failed only.
- [ ] After ordinary authenticated server activity, call a single-flight throttled `scheduleRecycleCatchUp()` with `void` and error capture. It uses the same purge service with `purgeType: "catch_up"`.
- [ ] Require the administrator UI to echo the exact project ID in `confirmationProjectId`; the server compares it exactly before `purgeType: "administrator"`.
- [ ] Rerun focused tests plus `npx vitest run tests/api-storage.test.ts tests/postgres-resilience.test.ts --reporter=dot`.
- [ ] Commit as `feat: purge recycled projects after seven days`.

---

### Task 6: Build the Recycle Bin navigation and project actions

**Files:**
- Create: `src/recycle-bin/recycleBinApi.ts`
- Create: `src/recycle-bin/RecycleBinPage.tsx`
- Create: `src/recycle-bin/DeleteProjectDialog.tsx`
- Create: `src/recycle-bin/PurgeProjectDialog.tsx`
- Modify: `src/shared/reviewFlow.ts`
- Modify: `src/AppShell.tsx`
- Modify: `src/review/WorkflowUtilityActions.tsx`
- Modify: `src/main.tsx`
- Modify: `src/shared/i18n.ts`
- Modify: `src/styles.css`
- Create: `tests/recycle-bin-page.test.tsx`
- Modify: `tests/review-workflow-utilities.test.tsx`
- Modify: `tests/app-shell.test.tsx`

- [ ] Add failing UI tests for Recycle Bin nav visibility (designer/department/admin only), role-scoped rows, deletion actor/time/prior stage, live countdown, restore, administrator-only permanent purge, and empty/error/loading states.
- [ ] Add failing detail tests for Delete project in the existing workflow utility area, latest-round only, designer own/department/admin visibility, operations denial, reason required, all-round warning, stale-conflict Refresh, and post-delete navigation.
- [ ] Run `npx vitest run tests/recycle-bin-page.test.tsx tests/review-workflow-utilities.test.tsx tests/app-shell.test.tsx --reporter=dot` and confirm current “作废” UI fails the new behavior.
- [ ] Add `recycle-bin` to `ReviewAppView`; add navigation only for permitted roles. Recycle Bin never contributes to dashboard cards or counts.
- [ ] Replace “作废” with “删除项目”. The dialog states that all rounds are affected, requires a reason, captures the visible `updatedAt`, and posts to `/recycle`.
- [ ] Display the countdown from server `purgeAfter` using a one-second presentation timer only; permission/expiry decisions remain server-owned. Show an Expired, awaiting cleanup state at or below zero.
- [ ] Restore sends the row’s `updatedAt`. On `409`, retain the row, close destructive confirmation, and expose Refresh.
- [ ] The administrator permanent-purge dialog uses a separate destructive label, explains irreversibility, requires entering the project ID, and sends both the ID and current `updatedAt`.
- [ ] Rerun focused tests plus `npx vitest run tests/account-settings-overlay.test.tsx tests/operations-ui.test.ts --reporter=dot`.
- [ ] Commit as `feat: add the seven-day recycle bin interface`.

---

### Task 7: Legacy-void compatibility, full verification, and release gates

**Files:**
- Create: `server/services/legacyVoidMigration.ts`
- Create: `tests/legacy-void-migration.test.ts`
- Create: `scripts/convert-legacy-voided-projects.mjs`
- Create: `docs/qa/2026-08-12-seven-day-recycle-bin.md`
- Modify: `README.md`

- [ ] Add failing tests that legacy `voided` records remain readable as historical reference, do not appear in the new recycle bin, and are never auto-purged without explicit administrator conversion.
- [ ] Implement a dry-run/apply conversion tool requiring exactly one of `--dry-run` or `--apply`. Each selected legacy task receives a new current `deletedAt`; do not backdate it to the old `updatedAt`, which could cause immediate purge.
- [ ] Require explicit task IDs for applied conversion. Print counts only in server logs; authenticated CLI/report output may list the selected IDs but never content.
- [ ] Run `npx vitest run tests/recycle-bin-domain.test.ts tests/recycle-bin-api.test.ts tests/recycle-bin-restore.test.ts tests/project-purge.test.ts tests/project-purge-concurrency.test.ts tests/recycle-maintenance.test.ts tests/recycle-cron-api.test.ts tests/recycle-bin-page.test.tsx tests/legacy-void-migration.test.ts --reporter=dot`.
- [ ] Run `npx tsc --noEmit`, `npm test`, `npm run build`, and `git diff --check`.
- [ ] Run the repository `react-doctor` skill against the new page/dialog surface; fix every new warning and accept no score regression.
- [ ] In a local browser, verify designer own delete/restore, department delete/restore, operations denial, administrator delete/restore/immediate purge, exact seven-day countdown boundary, normal-list hiding, final-review-link revocation, and mobile/desktop dialogs in Chinese and English.
- [ ] Inspect the store after purge with the complete fixture. Record zero remaining task/media references and the exact certificate key whitelist in `docs/qa/2026-08-12-seven-day-recycle-bin.md`.
- [ ] Confirm Production cron remains disabled and no Production conversion/migration has run. Enabling either requires a separate deployment authorization and a current backup/rollback record.
- [ ] Commit as `test: verify seven-day recycle lifecycle`.

## Plan Self-Review Checklist

- [ ] Permission tests cover designer, department lead, operations, administrator, and external reviewer at both API and UI boundaries.
- [ ] Delete, restore, workflow, background completion, and purge races have deterministic tests.
- [ ] Every project-owned array and media key is removed; accounts/sessions and unrelated projects remain.
- [ ] The certificate’s field whitelist is exact and contains no content or display name.
- [ ] Old final-review links remain revoked after delete and restore.
- [ ] The automatic boundary is exactly seven 24-hour periods and catch-up uses the same purge function.
- [ ] Legacy `voided` records cannot be silently purged.
- [ ] `rg -n 'TO''DO|T''BD|FILL''_ME|[.]{3}' docs/superpowers/plans/2026-08-12-seven-day-recycle-bin.md` reports no unresolved implementation marker.
- [ ] Trusted-account ownership and performance-plan media-access field names match exactly.
