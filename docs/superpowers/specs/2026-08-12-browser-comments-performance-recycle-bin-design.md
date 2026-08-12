# EMKE Review performance, evidence editing, and recycle-bin design

**Date:** 2026-08-12

**Status:** Approved by the user on 2026-08-12; ready for implementation planning

**Baseline:** `origin/main` at `0fd6c5e`

## 1. Purpose

This change addresses the nine browser comments supplied on 2026-08-12 as one coherent review-detail update:

1. reduce workspace, account-switch, dashboard, and review-detail waiting time;
2. let designers, department leads, and administrators delete a project through a recoverable recycle bin;
3. purge recycled projects automatically after seven days;
4. improve light-theme AI-progress readability;
5. render only trustworthy annotations at the correct image position;
6. remove visible issue text cards from the image;
7. merge issue adjustment, exclusion, restoration, and creation into “Evidence and issues”;
8. make workflow buttons visually consistent; and
9. let department leads and operations reviewers add point or area annotations directly on the image.

The change must preserve the six-stage review order, immutable AI source evidence, complete moderation history, historical submission rounds, final-review security, and role-specific business actions.

## 2. Confirmed product decisions

### 2.1 Project deletion

- “Delete project” means moving the complete project to a recoverable recycle bin.
- The retention period is exactly seven 24-hour periods from `deletedAt`.
- Recycled projects are hidden from the normal dashboard, review queues, search results, and normal project counts.
- The project remains restorable until `purgeAfter`.
- Once `purgeAfter` has passed, automatic purge permanently removes the project and all project content.
- An administrator may permanently purge a recycled project before the deadline through a separately named action with a second confirmation.
- Archive and recycle-bin deletion remain different concepts. Archive continues to mean a successful terminal review result.

### 2.2 Trusted accounts

- Each internal user has an individual account.
- A user’s stable ID, display name, and role are assigned by the server, not chosen by the browser.
- The access screen no longer accepts a self-declared role or free-form identity.
- A bootstrap administrator uses the existing administrator credential to provision and deactivate accounts, assign roles, and reset individual access codes.
- Bootstrap uses the reserved account ID `admin` only while no trusted administrator exists. Creating the first trusted administrator permanently disables bootstrap login for normal use.
- Access codes are stored as salted hashes. Plain access codes are never returned by APIs, logs, or account listings.
- Trusted accounts use separate durable records keyed by stable account ID. Login performs one account lookup and returns the server-owned ID, name, and role.
- Existing sessions are invalidated when trusted accounts are enabled so that no self-declared legacy role remains active.
- Existing project ownership is migrated to stable user IDs through explicit legacy aliases. Ambiguous legacy names are left unassigned for administrator resolution; they are never guessed.

### 2.3 Deletion permissions

| Role | Move to recycle bin | Restore | Purge immediately |
| --- | --- | --- | --- |
| Designer | Own projects only | Own projects only | No |
| Department lead | Any project the role can view | Any project the role can view | No |
| Operations | No | No | No |
| Administrator | Any project | Any project | Yes |
| External final reviewer | No | No | No |

Permission is enforced by the server. Hiding a button is not an authorization boundary.

## 3. Performance design

### 3.1 Current verified bottlenecks

The production measurement taken during design showed approximately:

| Request | Observed result |
| --- | --- |
| Health | 2.9 seconds |
| Login | 3.6–4.0 seconds |
| Seven-project dashboard list | 15.2–15.5 seconds |
| Review detail | did not finish within the 30-second measurement window |
| Logout | 4.7 seconds |

The list response was only about 3 KB. The delay is therefore not caused by downloading the list itself. The latest server currently performs a session read plus at least two complete review-store reads for a dashboard request, and a session read plus at least three complete review-store reads for a detail request. The current review store is about 2.5 MB and is dominated by image data.

### 3.2 One snapshot per request

- `reconcileStaleAiReviews` and background-job recovery receive an already-read review snapshot instead of reading the store again.
- A dashboard request performs at most one review-data read.
- A detail request performs at most one review-data read.
- Authorization, round validation, reconciliation, and response projection use the same snapshot.
- The health endpoint does not perform a database-backed provider read on every request. Non-secret health facts use a short-lived in-process cache and report cache age.
- Every request receives a correlation ID and `Server-Timing` measurements for session read, review read, reconciliation, serialization, and total server time. Tokens, access codes, review text, and images are never logged.

### 3.3 Remove media from the hot review record

- Uploaded and exported image payloads are removed from the main review record.
- Production media uses a separate durable record in the existing store with key `media:<taskId>:<frameId>:<variant>` and a value containing MIME type, content fingerprint, and encoded bytes. A direct key lookup retrieves one requested image without loading the review record.
- Local JSON mode stores the same media record as a file under a task-specific media directory.
- The review record stores only media MIME type, fingerprint, dimensions, and opaque media reference.
- Historical frames where `thumbnailUrl` and `exportedImageUrl` contain the same data are deduplicated during migration.
- A short-lived, frame-scoped signed media URL is returned for an authorized detail request. It does not contain the user session token.
- Media responses use private caching and content fingerprints so repeat viewing does not reload unchanged images.
- Revoked final-review shares, recycled projects, purged projects, and unauthorized users cannot obtain valid media URLs.
- Both storage paths share the same authorization and migration tests.

This change keeps the core review payload small without making review images public.

### 3.4 Session and account switching

- Each new session is stored in its own durable record keyed by the complete hash of its random token. Session authentication performs one direct key lookup rather than loading the complete session collection.
- Logout deletes the authenticated session in the same operation that validates it; it does not read the session store and then write it in a second round trip.
- “Switch account” clears local identity and renders the access screen immediately. Remote session cleanup is sent as a background keep-alive request.
- A failed cleanup does not block the user interface. The old session still expires normally and is removed by session maintenance.
- Login returns only after the individual account and hashed access code have been verified.
- Database and server regions must be confirmed and aligned before release. No region is assumed from an old hostname or historical error message.
- Database connection idle settings must not intentionally expire a warm connection before the application’s polling interval.

### 3.5 Lightweight review-status refresh

- The dashboard and detail page stop reloading the complete payload every ten seconds.
- A lightweight status endpoint returns only project ID, status, current round, job stage, progress, and `updatedAt`.
- If the client already has the current `updatedAt`, the endpoint returns “not changed” without rebuilding detail data.
- Polling pauses while the browser tab is hidden and resumes immediately when it becomes visible.
- At most one status request per project and account may be in flight.
- Full detail reload happens only when the status endpoint reports a change or the user explicitly selects Refresh.

### 3.6 Performance acceptance criteria

The release candidate is measured with at least 20 warm requests and separately recorded cold requests in the deployment region.

- Switching to the access screen: visible within 200 ms; it never waits for remote logout.
- Warm authenticated session lookup: p95 below 500 ms.
- Warm dashboard list: p95 below 1 second for the current production-sized fixture.
- Warm detail core payload, excluding image transfer: p95 below 1.5 seconds.
- Normal dashboard request: no more than one review-store read.
- Normal detail request: no more than one review-store read.
- Dashboard response contains no base64 image content.
- Detail core response contains no base64 image content.
- Identical historical thumbnail/export image duplicates after migration: zero.
- Polling never produces overlapping requests for the same account and project.
- Server-side measurements and browser measurements are both retained in the QA report.

Cold-start results are reported separately and must not be hidden inside warm averages.

## 4. Recycle-bin lifecycle

### 4.1 Delete action

“Delete project” appears in the existing workflow-utility area and only while viewing the current project round. The confirmation dialog shows that all rounds will be affected and requires a short reason.

The request includes the project’s last observed `updatedAt`. In one transaction the server:

1. authenticates and authorizes the actor;
2. verifies that the project has not changed since confirmation;
3. records `deletedAt`, `purgeAfter`, `deletedBy`, `deleteReason`, and `deletedFromStatus`;
4. moves the project to the recycled state;
5. cancels queued or running AI jobs;
6. revokes active and paused final-review shares;
7. prevents late Figma exports, AI results, or background logs from writing to the recycled project; and
8. appends a deletion audit event.

If the project changed, the server returns a conflict and the user must refresh and confirm again. Repeating the same authorized delete is idempotent and returns the existing recycle-bin state.

### 4.2 Recycle-bin view

- A Recycle Bin navigation item is available to designers, department leads, and administrators.
- Designers see their own recycled projects.
- Department leads see recycled projects within their normal view scope.
- Administrators see all recycled projects.
- Each row shows deletion time, deletion actor, previous stage, and a live “permanently deleted in” countdown.
- The recycle bin is not included in normal workflow counts or average-score calculations.

### 4.3 Restore

Restore also includes the last observed deletion version so two actors cannot restore and purge concurrently.

- Existing evidence, versions, issues, moderation history, operations reviews, and logs are restored.
- Cancelled background jobs remain cancelled.
- A project deleted during Figma reading or AI review restores to the corresponding recoverable failure state with an explicit Retry action.
- A project deleted during department or operations review restores to that review stage.
- A project deleted during final review restores to final review, but every old final-review link remains revoked and a new link must be generated.
- Archived projects restore as archived.
- The restore event records actor, time, prior deletion reason, and restored status.

### 4.4 Seven-day automatic purge

- `purgeAfter` is calculated as `deletedAt + 7 * 24 hours` in UTC.
- A scheduled purge runs at least hourly.
- A throttled catch-up check also runs asynchronously after ordinary server activity so an interrupted schedule cannot leave expired content indefinitely.
- Scheduled and catch-up cleanup use the same idempotent purge function.
- Purge removes the task, submissions, frames, media, results, issues, issue moderations, operations reviews, returns, final-review shares, final-review annotations, decisions, logs, and jobs for the project.
- Sessions and user accounts are never treated as project data.
- After purge, only a content-free deletion certificate remains: project ID, deleting actor ID and role, deletion time, purge time, previous status, and whether purge was scheduled or manually requested. Project title, reason, images, issue text, reviewer text, and AI output are not retained.
- A purge failure records only safe operational metadata and retries. The project remains inaccessible while retrying.

## 5. Unified “Evidence and issues” design

### 5.1 Information architecture

The standalone editable “Department issue review” panel is removed. Its actions move into the issue list at the top of the detail page.

The resulting area contains:

- round, frame, type, severity, resolution, and must-fix filters;
- effective issue cards;
- per-card actions appropriate to the current role and stage;
- an “Add issue” button below the list;
- a compact immutable source/history disclosure inside each card; and
- an optional “Excluded” filter so removed AI findings remain reviewable without appearing in the active issue count.

Raw AI output remains immutable supporting evidence in the auxiliary-history area. It is not repeated as another editable issue list.

### 5.2 Issue-card actions

During the current department-review stage, a department lead can:

- update the issue title, severity, must-fix flag, judgment, revision suggestion, and annotation;
- exclude an active issue;
- restore an excluded issue; and
- add a new department issue.

Every update, exclusion, restoration, or addition requires a reason and preserves actor, time, before value, and after value.

During the current operations-review stage, an operations reviewer can:

- add one or more operations issues with a point or area annotation;
- edit an operations issue that reviewer created while it remains in the current operations stage; and
- mark a new operations issue as must-fix.

Operations cannot rewrite or exclude immutable AI findings. If any active operations issue is must-fix, submission to final review is blocked until the workflow requests design revision or the issue is resolved through an auditable operations action.
Changing an operations issue from must-fix to suggestion is allowed only while the same operations stage is active and requires a recorded reason.

Designers, administrators, historical rounds, and users outside the active stage see the same effective list and history as read-only.

### 5.3 Direct image annotation

- “Add issue” enters annotation mode on the current frame.
- Clicking the image creates a point annotation.
- Dragging creates an area annotation.
- Keyboard users can place a point at the focused image position and adjust it with arrow keys.
- A right-side issue drawer opens after placement with title, type, severity, must-fix, judgment, revision suggestion, and reason.
- Coordinates are captured from the rendered image content box, not the surrounding stage or page.
- Zoom, letterboxing, responsive resizing, and high-density screens do not change the stored percentage coordinates.
- The interface does not expose raw X/Y inputs for ordinary use.
- Cancelling the drawer discards the unsaved annotation.

### 5.4 Annotation trust and placement

- Manual annotations are bound to a verified current-round frame ID.
- AI annotations render only when type, frame identity, all required coordinates, and confidence are present and valid.
- Missing AI coordinates never receive default center coordinates.
- Known generic placeholder rectangles are removed from the response.
- Coordinates are clamped only to protect the image boundary; clamping must not turn invalid or incomplete AI data into a visible annotation.
- Department-corrected manual coordinates remain visible even if the original AI coordinates were untrusted.
- Tests verify stored and rendered positions at 50%, 100%, and 220% zoom and across wide, square, and tall images.

### 5.5 Image presentation

- The image displays only the numbered pin and, for area annotations, the region outline.
- Visible title/suggestion text cards are removed from the image in internal and public final-review presentations.
- Full issue text remains in the issue list or annotation drawer.
- Pins retain an accessible name such as “Issue annotation 2,” keyboard focus, and a tooltip without placing visible text over the design.
- Selecting a card changes to its frame if necessary and centers/focuses the corresponding pin.
- Selecting a pin selects and reveals its issue card.

## 6. Visual corrections

### 6.1 Light-theme AI progress

- Active step text uses a dedicated light-theme foreground token rather than the decorative light-blue accent.
- Normal text and active-step labels meet WCAG AA contrast of at least 4.5:1 against their actual background.
- Status decoration may remain pale blue, but information-bearing text does not inherit that color.
- Dark-theme colors remain independently verified.

### 6.2 Workflow buttons

- Buttons within one workflow action group share the same height, border radius, font size, icon size, and focus ring.
- “Submit to operations review” and “Return to designer” use the same 10 px radius and minimum 36 px height.
- Primary, secondary, and destructive meaning is expressed through color and border, not through inconsistent shape.
- The rule applies at desktop and mobile widths.

## 7. Error and concurrency behavior

- Stale delete, restore, issue update, exclusion, and purge actions return a conflict state with a Refresh action.
- Role or stage changes close any open mutation drawer and reload read-only state.
- Account deactivation invalidates future authentication and all existing sessions for that account.
- Media authorization failure shows the frame shell and a retry message without exposing the signed URL.
- Failed automatic purge remains quarantined and retries; it is never restored to the normal dashboard automatically.
- A recycled or purged project returns a stable state instead of a generic rendering failure.
- Simultaneous delete/delete, delete/restore, delete/workflow transition, delete/AI completion, and restore/purge cases have deterministic outcomes.

## 8. Migration and compatibility

1. Add the trusted-user store and bootstrap administrator path.
2. Require administrator mapping for ambiguous legacy project owners.
3. Invalidate legacy self-declared sessions.
4. Add recycle-bin metadata while retaining `voided` compatibility during migration.
5. Separate and deduplicate frame media from the hot review record.
6. Keep old final-review links revoked across delete and restore.
7. Preserve historical rounds and moderation records exactly.
8. Run migration idempotently and record counts only; never log image or review contents.

The migration must be restart-safe. A partial failure must leave the original record readable and must not purge source media until the new media reference has been verified.

## 9. Verification plan

Implementation follows test-first development. The regression suite must cover:

### Accounts and permissions

- individual login, wrong code, disabled account, rate limiting, and server-assigned role;
- designer own-project boundary;
- department-lead and administrator delete/restore rules;
- operations and external-review denial;
- legacy session invalidation and legacy-owner mapping.

### Recycle bin

- delete, hidden normal list, recycle-bin visibility, restore, expiry countdown, scheduled purge, catch-up purge, and immediate administrator purge;
- exact seven-day boundary;
- complete project-reference cleanup;
- content-free deletion certificate;
- revoked final-review links after delete and after restore;
- cancellation and late-write prevention for Figma and AI jobs;
- idempotency and all relevant concurrent action pairs.

### Performance

- one review read for list and detail;
- one session operation for logout;
- no base64 content in list/detail payloads;
- media deduplication and authorization;
- lightweight polling and hidden-tab pause;
- query-count, response-size, and local latency budgets;
- production-region warm/cold measurements with safe timing logs.

### Evidence and annotations

- integrated card actions and immutable AI source history;
- department update/exclude/restore/add permissions;
- operations add/edit permissions and must-fix gate;
- direct click, drag, keyboard placement, cancel, and save;
- exact position under zoom/aspect-ratio/responsive changes;
- invalid AI annotation suppression;
- numbered pin/region only, with no visible text card;
- accessible card-to-pin and pin-to-card navigation.

### Visual verification

- desktop and mobile;
- light and dark themes;
- AI progress contrast measurement;
- matched workflow button geometry;
- issue drawer overflow, zoom behavior, and long translated content.

Final local verification includes the complete automated suite, TypeScript checking, production build, React Doctor with no score regression, diff whitespace checks, and browser screenshots for the acceptance matrix. Production deployment and Production data migration require a separate explicit deployment instruction.

## 10. Out of scope

- Changing the six-stage review order.
- Letting administrators bypass department, operations, or final-review business decisions.
- Re-enabling an old final-review link after restore.
- Public or permanently reusable image URLs.
- Automatic permanent deletion sooner than seven days.
- Production deployment, production account creation, or destructive migration without explicit deployment authorization.

## 11. Approved implementation plans

The approved design is split into four executable plans so storage/security, performance, deletion lifecycle, and review-detail presentation can be tested without mixing responsibilities:

1. [Trusted accounts and fast sessions](../plans/2026-08-12-trusted-accounts-and-fast-sessions.md) establishes direct-key storage, stable ownership, and trusted sessions.
2. [Review read and media performance](../plans/2026-08-12-review-read-and-media-performance.md) consumes that storage foundation and removes image bytes/repeated reads from normal requests.
3. [Seven-day recycle bin](../plans/2026-08-12-seven-day-recycle-bin.md) consumes trusted ownership plus media-access state for delete, restore, and purge.
4. [Evidence, annotations, and visuals](../plans/2026-08-12-evidence-annotations-and-visuals.md) can begin alongside the storage work, then integrates against the final trusted-session and recycle-aware APIs.

Recommended implementation order is 1 -> 2 -> 3, with 4 running in parallel until final integration. Production deployment, Production account provisioning, region changes, Cron enablement, and Production data migration remain separate authorization gates after all four plans pass local verification.
