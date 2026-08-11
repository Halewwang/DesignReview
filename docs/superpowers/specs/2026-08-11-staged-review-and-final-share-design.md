# Staged Review and Final Share Design

**Date:** 2026-08-11

**Status:** Approved approach A

**Scope:** Six review-detail UI corrections, a real designer-to-final-review workflow, versioned returns and resubmissions, and a secure no-login final-review share link

## Goal

Replace the current AI-only decision flow with an auditable staged review:

```text
Designer submission -> AI pre-review -> Department review -> Operations review -> Final review -> Archived
```

AI findings become review evidence rather than the final business decision. Department reviewers can moderate AI findings, operations can append multiple reviews, and a final reviewer can inspect the current submission through a limited share link, annotate the image, and either request revision or approve and archive the task.

The same change also addresses the six review-detail issues reported against the production page:

1. Excess blank height in the preview toolbar.
2. An overly gray issue-list background in light mode.
3. Visible `未命名问题` / `Untitled issue` placeholder titles.
4. Verbose annotation-location text.
5. Duplicate annotation numbers on the same marked region.
6. Collapsed dimension evidence and operations reviews that should be open by default.

## Confirmed product decisions

- Use a real persisted stage flow rather than presentation-only stage labels.
- Department reviewer and final reviewer are distinct roles.
- A final reviewer does not need a permanent internal account; the active share link grants limited access to one task version.
- Separate design returns from review-supplement returns.
- Preserve every AI finding and department adjustment; “delete” means exclude from the effective issue set, not physical deletion.
- Final-review annotations have two kinds: `must_fix` and `supplemental`.
- Replace email notifications with a designer-copied final-review share message.
- A final-review link is valid for seven days by default and can be revoked or regenerated.
- Final approval archives the task in the same operation.
- Production deployment is not automatic; it requires a separate confirmation after local verification.

## Non-goals

- Email delivery, mailbox configuration, or stage notification emails.
- A general employee directory or task-by-task reviewer assignment system.
- Permanent accounts for external final reviewers.
- Re-scoring the AI result after department moderation.
- Allowing operations or administrators to edit department-confirmed issues.
- Physically deleting historical issues, comments, versions, returns, or audit records.
- Reopening an archived task through the final-review share link.
- Automatically migrating completed historical tasks back into the new human review flow.

## Chosen approach

Use the existing React application, Express API, and JSON/Postgres document store, but make the business stage explicit and server-authoritative.

The API owns all permission and transition checks. The UI derives visible actions from the authenticated role and current persisted stage. Existing task, result, issue, operations-review, and audit-log records remain, with focused records added for issue moderation, stage returns, final-review shares, and final-review annotations.

This approach is preferred over either presentation-only stages or a separate duplicated final-review project because it keeps one task identity, one version history, and one auditable sequence of decisions.

## Roles and access

### Internal roles

The signed-in application supports:

- `设计师`: creates and resubmits owned tasks, reads review history, and copies or regenerates a final-review share link.
- `部门负责人`: reads all tasks, moderates the current version's AI issues, adds department issues, returns a design to its owner, completes a requested review supplement, and submits the task to operations.
- `运营`: reads all tasks, appends one or more immutable operations reviews, returns for department supplement or design revision, completes a requested review supplement, and submits the task to final review.
- `管理员`: reads all tasks and manages system settings, but does not perform business-stage decisions.

The obsolete internal `设计总监` role is replaced by `部门负责人`. The external final reviewer is represented by a claimed final-review share, not an internal session role.

### Visibility

- Designers can list and open only their own tasks.
- Department reviewers, operations, and administrators can list and open all tasks.
- A final-review link can open only its task and submission version.
- A final-review page exposes no dashboard, other task, VIS editing, AI settings, account settings, or internal administrative action.

### Permission summary

| Capability | Designer | Department | Operations | Final link | Administrator |
| --- | --- | --- | --- | --- | --- |
| Create task | Yes | No | No | No | No |
| Resubmit owned task | Yes | No | No | No | No |
| Moderate AI issues | No | Yes | No | No | No |
| Add department issue | No | Yes | No | No | No |
| Append operations review | No | No | Yes | No | No |
| Add final annotation | No | No | No | Yes | No |
| Return for design revision | No | Yes | Yes | Yes | No |
| Return for review supplement | No | N/A | To department | To operations | No |
| Submit to the next stage | No | Yes | Yes | N/A | No |
| Approve and archive | No | No | No | Yes | No |
| View final-share status metadata | Yes | Yes | Yes | No | Yes |
| Copy active/expired final link | Yes | No | No | No | No |
| Regenerate/renew/revoke active or expired final link | Yes | No | No | No | No |
| Cancel paused operations supplement and retire its link | No | No | Yes | No | No |
| Change system settings | No | No | No | No | Yes |

The server enforces this matrix. Hidden buttons are usability only and are never the authorization boundary.

Active or expired final-review links are managed only by the designer who owns the task, including copy, regenerate, renew, and revoke. When a final-review link is paused by an open operations-supplement request, only Operations may cancel that linked supplement and retire the paused link; this narrow recovery action does not grant Operations general link-management permission. Department and Administrator remain read-only for these business actions.

## Workflow model

### Active stages

Add explicit active statuses:

- `department_review`
- `operation_review`
- `final_review`

Keep the existing intake, AI, recovery, and terminal statuses:

- `draft`
- `figma_reading`
- `frame_selection`
- `ai_reviewing`
- `ai_review_failed`
- `figma_read_failed`
- `needs_revision`
- `resubmitted`
- `archived`
- `withdrawn`
- `voided`

`approved` remains readable as a historical completed status for older tasks. New final approvals transition directly from `final_review` to `archived` and store the final decision in the same mutation.

The obsolete `director_review` status normalizes to `department_review` when legacy data is read. The existing AI-only normalization that collapses human-review statuses into `approved` or `needs_revision` must be removed.

### Normal path

1. The designer creates V1 from uploaded images or selected Figma Frames.
2. AI review runs and persists its score, evidence, issues, and annotations.
3. AI success always moves the task to `department_review`, regardless of score or veto findings.
4. The department reviewer moderates findings and submits to `operation_review`.
5. Operations appends any number of reviews and submits to `final_review`.
6. Entering `final_review` creates one active share for that task version if no reusable active share exists.
7. The designer copies the share message and sends it outside the application.
8. The final reviewer claims the share with a name and reviews the current version.
9. Approval atomically stores the final decision, archives the task, and completes the share.

### Design return

A department reviewer, operations reviewer, or final reviewer can request a design revision when the image itself must change.

- A non-empty reason is required.
- The task moves to `needs_revision`.
- The return record stores its source stage, target designer, task version, reason, actor, and time.
- Any active or paused final share is revoked immediately.
- The designer resubmits a replacement image set or refreshed Figma selection.
- Resubmission increments `submissionRound`; the UI displays rounds as V1, V2, and so on.
- The new version restarts at AI review and proceeds through every human stage.
- Previous versions remain immutable and independently viewable.

### Review-supplement return

A reviewer can request missing review context without asking the designer to change the artwork:

- Operations can return to department review.
- Final review can return to operations.
- A non-empty supplement request is required.
- `submissionRound` does not change.
- AI does not rerun.
- The return record stores `fromStage`, `targetStage`, and `resumeStage`.
- The target reviewer sees the requested supplement and a single completion action.
- Completing the supplement returns the task to `resumeStage`.
- A final share is paused during an operations supplement, then reactivated with the same URL and a refreshed seven-day expiry when the task returns to final review. The designer does not need to resend it.

Only one unresolved return can exist for a task version. A stage transition and its return record are saved together.

### Withdrawal and voiding

- Designer withdrawal remains available only in recoverable designer-owned stages.
- Voiding remains a recoverable historical terminal action and never deletes evidence.
- Any transition to `withdrawn` or `voided` revokes an active final share.

## AI and department issue model

### AI result is immutable evidence

AI scores and raw findings remain unchanged after generation. Department moderation changes the effective issue list, not the stored AI response or score.

Each issue identifies its origin:

- `ai`
- `department`
- `final`

### Effective issue moderation

Department reviewers can:

- Exclude an AI issue from active counts and revision requirements.
- Restore an excluded issue.
- Edit title, severity, `mustFix`, description, suggestion, and annotation bounds.
- Add a new department issue with its own annotation.

Each change requires a reason and appends an issue-moderation record containing:

- Task and submission round.
- Base issue ID.
- Action: `exclude`, `restore`, or `update`.
- Before and after values for changed fields.
- Actor name and role.
- Creation time.

The active UI resolves the base issue plus its latest moderation state. Excluded issues do not contribute to active issue counts, must-fix counts, return requirements, or default issue filters. They remain visible in an “excluded and adjusted” history view and can be restored during department review.

Department-created issues use the same visible structure as AI issues, with origin and author labels. Submitted department records are not editable by operations, final reviewers, or administrators.

Department review can be submitted to operations only when the effective current issue set has no active `mustFix` item. When a confirmed must-fix item remains, the department reviewer must request design revision instead. This prevents unresolved mandatory work from progressing as if the department review were complete.

### Missing title behavior

Issue title resolution follows this order:

1. Use a meaningful localized title if present.
2. Derive a short title from the first meaningful description sentence only when it is reliable in the active language.
3. Render no title element when no reliable title exists.

The strings `未命名问题` and `Untitled issue` are never shown in issue cards, annotation notes, score evidence, share pages, or accessible labels. A generic accessible label such as `问题标注 3` / `Issue annotation 3` is used when a visual control requires a name.

## Operations review

Operations reviews remain append-only and version-specific.

- The operations role can add one or many records in `operation_review` or while completing an operations supplement requested by final review.
- Submitted records cannot be edited or deleted.
- Empty comments are rejected.
- An optional focus label is retained.
- Adding a review does not change the AI score or effective issue state.
- Submitting to final review is a separate explicit action.

All internal roles can read prior operations reviews. The final-review share can read reviews for the current task that are necessary to understand the decision, without gaining access to other tasks.

## Final-review share

### Share creation

Entering `final_review` ensures that one active share exists for the current task and submission round. A share contains:

- Task ID and submission round.
- A random public share ID. The access signature is recreated with HMAC-SHA-256 from the share identity and a server-only secret whenever the owning designer copies the URL.
- Status: `active`, `paused`, `approved`, `revision_requested`, `revoked`, or `expired`.
- Created, expiry, first-opened, claimed, last-action, and completion times.
- Claimed reviewer name.
- Completion outcome.

The URL uses a random public ID in the request path and a 256-bit signature in the browser fragment: `/final-review/<public-id>#<signature>`. Browser fragments are not sent as HTTP request paths. The public page reads the fragment, removes it from visible browser history with `replaceState`, and sends the signature only through `X-Final-Review-Signature`; public API paths and queries contain only the public ID. The signature is derived from the share ID, task ID, and submission round with `FINAL_REVIEW_LINK_SECRET`. It is never stored or written to application or request-path logs, but the owning designer can reproduce the same active URL after refreshing the internal page. Department, Operations, and Administrator may read share status metadata but never receive the signature or relative URL. Signature comparison is timing-safe. Production refuses to create or validate shares when the secret is missing; local development uses an explicit documented development value.

The default expiry is seven days. Opening an expired share marks it expired and returns a stable read-only explanation.

### Share message

The internal detail page provides “Copy final review info” and “Copy link” actions. The full copied text is:

```text
品牌：EMKE
SKU：OLM13
设计师：Hale
时间：2026/5/13 09:20:13
提交版本：V1
审核链接：https://xxxxx
```

Values come from:

- Brand: fixed `EMKE`.
- SKU: task title.
- Designer: task submitter name.
- Time: the current version's submission time.
- Version: `V${submissionRound}`.
- URL: the active share URL.

The detail page also shows share status, expiry, whether it has been opened, claimed name, last action, and completion result. Regenerating a share revokes the old share before returning a new URL.

### Claiming the share

- No internal login is required.
- A non-empty reviewer name is required before any write action.
- The first successful claim locks the name for that share.
- A different person cannot overwrite the claimed name.
- Regeneration is required to change reviewer identity.
- The page warns that the link grants project-specific review access and must not be forwarded.

### Final page content

The final-review page contains only:

- Brand, SKU, designer, submission time, and version.
- Images for the linked submission round.
- AI score and original evidence.
- Effective department-confirmed issues.
- Department exclusions and adjustment history needed to understand the result.
- Operations reviews.
- Prior-version outcome summaries.
- Final annotations created through this share.

It does not expose internal navigation or system settings. Chinese is the initial language and the existing language switcher remains available.

### Final annotations

The reviewer can click or drag on an image to create:

- `must_fix`: requires a non-empty problem description, may include a suggestion, and blocks approval.
- `supplemental`: requires a non-empty comment and does not block approval.

Each record stores task, submission round, Frame, annotation bounds, type, comment, optional suggestion, reviewer name, and creation time.

Submitting a `must_fix` return atomically persists the final annotation, opens a design-return record, moves the task to `needs_revision`, and marks the share `revision_requested`. If any part fails, none of those changes are committed.

A supplemental annotation leaves the task in `final_review`. It can be followed by more annotations or approval.

A must-fix annotation can be reclassified as supplemental only by the same active final-review share, with a required reason and an audit entry. It is never silently deleted.

When the final reviewer needs operations to add missing review context without changing the design, a separate “Request operations supplement” action requires a reason. It pauses the current share, creates a review-supplement return to operations, and moves the task to `operation_review`. The final page becomes temporarily read-only. Completing the operations supplement returns the task to `final_review`, reactivates the same URL, and refreshes its seven-day expiry.

### Approval and concurrency

Approval is available only when the share is active, the task is still in `final_review` at the linked round, the reviewer name is claimed, the effective task issue set has no active must-fix item, and no active must-fix final annotation exists.

One atomic mutation:

1. Rechecks every precondition.
2. Creates the final decision record.
3. Sets `finalDecision` to `通过`.
4. Sets the task to `archived`.
5. Marks the share `approved`.
6. Writes the audit record.

The UI requires a confirmation explaining that approval archives the project and invalidates the link. The first valid completion wins. Concurrent or later writes receive a stable “this review is already complete” response and do not alter records.

## Review-detail user interface

### Workflow rail and decision strip

The workflow rail shows six product stages:

```text
Design submission -> AI pre-review -> Department review -> Operations review -> Final review -> Archived
```

The decision strip shows the persisted current stage, current version, effective issue count, effective must-fix count, and current role's primary action. Secondary refresh, history, withdrawal, and void actions remain in the overflow menu where permitted.

On narrow screens the rail scrolls horizontally rather than compressing labels into unreadable columns.

### Role-specific detail actions

- Designer: resubmit a design return, copy/regenerate/revoke a final share, and read history.
- Department: moderate and add issues, submit to operations, return for design revision, or complete a requested department supplement.
- Operations: append reviews, submit to final, return for department supplement, return for design revision, or complete a requested operations supplement.
- Administrator: read the record and manage settings, with no business approval button.
- Final share: annotate, request design revision with a must-fix comment, add supplemental comments, or approve and archive.

### Preview toolbar height

The preview evidence grid uses explicit content-sized rows and start alignment:

- Toolbar row: `auto`.
- Image row: content-sized, without inheriting the issue column's height.
- Evidence-region content alignment: start.
- Issue-list scrolling remains independent on desktop.

This removes the current grid stretching that expands `.preview-toolbar` to match the taller issue column. The image begins immediately after the standard section gap.

### Light-mode issue surfaces

Define review-list-specific surface values rather than mixing the general canvas background into the entire list:

- List panel: white/light surface.
- Ordinary issue card: a very light neutral surface.
- Selected issue: light accent fill plus accent border.
- Text, muted labels, pills, and controls retain accessible contrast.

Dark mode keeps its existing surface hierarchy with equivalent contrast.

### Annotation location text

Location text is concise:

- `标注 1` / `Annotation 1` when no reliable region description exists.
- `标注 1 · 主标题区域` when a meaningful region description exists.
- Frame name only when an issue has no visual annotation.

The UI no longer renders `见画面标注 #1 · 未指定区域` or its English equivalent.

### One visible annotation number

Each visual issue shows exactly one number on the image:

- The annotation rectangle supplies only the highlight border.
- A single numbered pin is anchored at the rectangle's top-left corner or the point location.
- The floating explanation note does not repeat the numeric badge.
- The issue list uses the same mapping but does not create an additional image marker.

### Disclosure defaults

- Dimension evidence: open by default.
- Operations supplemental reviews: open by default.
- Activity/audit history: closed by default.

The controls remain native, keyboard accessible disclosures and can be toggled by the user.

## Data records

Add focused, append-oriented records alongside the existing data:

### Submission version

Persist a submission timestamp for every task round so the share message uses the current version time rather than the original task creation time. Existing Frames, results, issues, reviews, and decisions continue to identify `submissionRound`.

### Issue moderation

```ts
type IssueModeration = {
  id: string;
  taskId: string;
  issueId: string;
  submissionRound: number;
  action: "exclude" | "restore" | "update";
  reason: string;
  before: Partial<ReviewIssue>;
  after: Partial<ReviewIssue>;
  actorName: string;
  actorRole: "部门负责人";
  createdAt: string;
};
```

### Review return

```ts
type ReviewReturn = {
  id: string;
  taskId: string;
  submissionRound: number;
  kind: "design_revision" | "review_supplement";
  fromStage: ReviewStatus;
  targetStage: ReviewStatus | "designer";
  resumeStage?: ReviewStatus;
  reason: string;
  status: "open" | "resolved" | "cancelled";
  actorName: string;
  actorRole: Role | "终审人员";
  createdAt: string;
  resolvedAt?: string;
};
```

### Final-review share

```ts
type FinalReviewShare = {
  id: string;
  taskId: string;
  submissionRound: number;
  publicId: string;
  status: "active" | "paused" | "approved" | "revision_requested" | "revoked" | "expired";
  reviewerName?: string;
  createdAt: string;
  expiresAt: string;
  firstOpenedAt?: string;
  claimedAt?: string;
  lastActionAt?: string;
  completedAt?: string;
  outcome?: "approved" | "revision_requested";
};
```

### Final-review annotation

```ts
type FinalReviewAnnotation = {
  id: string;
  shareId: string;
  taskId: string;
  frameId: string;
  submissionRound: number;
  kind: "must_fix" | "supplemental";
  annotation: Annotation;
  comment: string;
  suggestion?: string;
  reviewerName: string;
  status: "active" | "reclassified";
  originalKind?: "must_fix";
  reclassificationReason?: string;
  reclassifiedAt?: string;
  createdAt: string;
};
```

The database normalizer supplies empty arrays and compatible defaults for older JSON/Postgres documents, so no existing record is discarded.

## API boundaries

Use server-owned commands rather than generic client-side status updates.

Internal authenticated operations include:

- Moderate or add a department issue.
- Submit department review.
- Append operations review.
- Submit operations review.
- Request design revision.
- Request review supplement.
- Complete review supplement.
- Create, revoke, or regenerate the final share.

Signed-link-authorized final-review operations include:

- Read the share-safe task payload.
- Claim reviewer name.
- Add or reclassify a final annotation.
- Request design revision.
- Approve and archive.

Every command reloads the current task inside the storage mutation, verifies role or token, verifies stage and submission round, and writes the state change plus audit data together. Clients never send an arbitrary destination status.

Share-safe responses are separate from internal detail responses and explicitly select allowed fields. They never serialize session data, internal access credentials, AI provider settings, unrelated task data, or the server signing secret.

## Error handling

- AI failure remains retryable and never advances to department review.
- Empty moderation reasons, return reasons, reviewer names, comments, or required suggestions are rejected without mutation.
- An action against a stale stage or version returns a conflict response and prompts the UI to reload.
- Invalid, expired, revoked, paused, completed, or version-mismatched shares return distinct stable states.
- Annotation coordinates are normalized and clamped to the selected image.
- Storage failure leaves the prior task state and append-only records unchanged.
- Final approval and design-return completion are atomic.
- Only one unresolved return and one active share are allowed per task round.
- The first concurrent final completion wins; later requests cannot overwrite it.
- Copy-to-clipboard failure presents selectable share text as a fallback.

## Legacy behavior

- Historical `approved` tasks remain read-only completed projects.
- Existing `archived`, `withdrawn`, and `voided` tasks preserve their terminal state.
- Existing `needs_revision` tasks remain with the designer; their next resubmission enters the new AI-to-department flow.
- Active AI jobs finish into `department_review` after the deployment.
- Existing operations reviews remain readable and version-specific.
- Existing AI results and issues remain intact.
- Legacy `director_review` normalizes to `department_review`; no completed historical task is reopened.
- No final share is backfilled for an old version unless that task explicitly enters `final_review` under the new flow.

## Testing and verification

### Workflow and permission tests

- AI success advances to department review regardless of score.
- Every role can perform only its allowed action at its allowed stage.
- A client cannot force an arbitrary status.
- Department exclusion, restoration, edits, and additions produce correct effective issues without changing raw AI evidence.
- Department review cannot advance while an effective must-fix issue remains.
- Operations can append multiple reviews and submitted records remain immutable.
- Design returns require a reason, revoke the final share, and resubmission creates the next version before rerunning AI.
- Review supplements do not increment the version or rerun AI and resume the requesting stage.
- Only one open return exists per version.

### Final-share tests

- Entering final review creates one seven-day share.
- Only the public share ID is stored; the HMAC signature is reproducible only for the owning designer while the share is active and is never persisted or logged.
- Schema v1 active, paused, and expired shares are retired during the v2 migration because their old path URLs may already have exposed the signature; drafts and task-scoped audit history are preserved, and a new public ID must be generated.
- Claiming locks the reviewer name.
- Revocation and regeneration invalidate the old link.
- Expiry, new version, withdrawal, voiding, design return, approval, and archive invalidate the share as designed.
- A final-to-operations supplement pauses and later reactivates the same share with a refreshed expiry.
- Supplemental annotations do not block approval.
- Active must-fix annotations block approval.
- Any active effective task must-fix item blocks final approval as a defense-in-depth check.
- Must-fix revision request saves annotation, return, task transition, share completion, and audit data atomically.
- Approval archives the task and completes the share atomically.
- Concurrent approval/return attempts accept only the first completion.
- The share-safe payload contains no unrelated or privileged data.

### UI behavior tests

- Preview toolbar remains content height next to a taller issue list.
- Light-mode review list and issue cards resolve to the approved surface contrast.
- No rendered title contains `未命名问题` or `Untitled issue`.
- Annotation locations use concise numeric labels.
- Each issue produces exactly one visible image number.
- Dimension evidence and operations reviews are open by default; audit history is closed.
- Each role sees the correct primary and secondary actions.
- Copy share information includes brand, SKU, designer, current submission time, version, and active URL.
- Invalid or completed share pages are read-only and explain the reason.

### Browser acceptance paths

Verify desktop and mobile, light and dark themes:

1. Designer submits V1.
2. AI completes into department review.
3. Department excludes one AI issue, adjusts one annotation, and adds one issue.
4. Department submits to operations.
5. Operations adds multiple reviews and submits to final.
6. Designer copies the final-review message.
7. Final reviewer claims the link, adds a supplemental annotation, approves, and sees the archived completion state.
8. Internal users see the archived task and complete history.

Verify the revision loop separately:

1. Final reviewer adds a must-fix annotation and requests revision.
2. The task returns to the designer and the V1 share becomes invalid.
3. Designer submits V2.
4. V2 passes through every stage.
5. V1 remains independently readable.

Verify the supplement loop separately:

1. Final reviewer requests an operations supplement.
2. The share pauses.
3. Operations appends the requested review and completes the supplement.
4. The same share reactivates without resending and final review continues.

### Completion commands

Before claiming completion, run:

- Focused new tests in red/green cycles.
- Full `npm test`.
- `./node_modules/.bin/tsc --noEmit`.
- `npm run build`.
- React Doctor, comparing the result with the pre-change baseline and allowing no new serious finding.
- Real browser verification of the acceptance paths and the six reported UI corrections.

Do not deploy to production until the locally verified result has been reviewed and deployment is explicitly confirmed.
