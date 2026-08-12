# Review Read and Media Performance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make dashboard, detail, health, and live-status reads small and predictable by performing one review snapshot read per request, moving image bytes out of the hot review record, and replacing full-payload polling with lightweight status checks.

**Architecture:** Keep the current Express and key/value Postgres deployment, but separate core review state, image media, and per-task media-access state into directly addressable records. Route handlers read one review snapshot and pass it through pure reconciliation/projection functions. Authorized detail responses mint short-lived media URLs instead of embedding base64. The client polls compact status records and reloads the full model only after a change.

**Tech Stack:** TypeScript 5.8, Express 5, Postgres.js, local JSON/file storage, React 19, Vitest 4, Node crypto, Vercel Functions.

## Global Constraints

- A normal dashboard request reads review data at most once.
- A normal detail request reads review data at most once.
- Dashboard and detail JSON contain no base64 image payload.
- Media remains private and directly addressable by opaque ID; user session tokens never appear in media URLs.
- Recycled, purged, unauthorized, and revoked-share contexts cannot mint usable media URLs.
- Historical identical thumbnail/export data is stored once.
- Migration is idempotent, restart-safe, verifies new media before removing source data, and never logs images or review content.
- Polling pauses in hidden tabs, never overlaps for the same account/project, and reloads full data only after `updatedAt` changes or explicit Refresh.
- Production region and database region must be confirmed from current configuration before release. Historical hostnames are evidence to investigate, not configuration truth.
- Performance logs contain request IDs, durations, query counts, and byte counts only; they never contain tokens, access codes, titles, issue text, AI output, or image data.
- Follow TDD for each task and keep cold-start measurements separate from warm p95 measurements.
- The trusted-account plan owns individual account/session records. This plan consumes its `readStoreValue`, `writeStoreValue`, `deleteStoreValue`, and `listStoreKeys` interfaces and must not reintroduce collection-wide sessions.
- Do not run a Production migration or deploy without a separate explicit instruction.

---

### Task 1: Add request measurements and enforce one review snapshot

**Files:**
- Create: `server/services/requestMetrics.ts`
- Create: `server/services/reviewSnapshot.ts`
- Modify: `server/index.ts`
- Modify: `server/db.ts`
- Create: `tests/review-read-budget.test.ts`
- Test: `tests/ai-review-background-api.test.ts`
- Test: `tests/api-storage.test.ts`

**Interfaces:**

```ts
export type RequestMetrics = {
  requestId: string;
  mark(name: "auth" | "reviewRead" | "reconcile" | "serialize", milliseconds: number): void;
  increment(name: "sessionReads" | "reviewReads"): void;
  setResponseBytes(bytes: number): void;
  serverTiming(): string;
};

export type ReviewSnapshot = Readonly<{
  database: Database;
  readAt: string;
  sourceUpdatedAt?: string;
}>;

export function projectDashboard(snapshot: ReviewSnapshot, session: ReviewSession): ReviewListItem[];
export function projectDetail(snapshot: ReviewSnapshot, session: ReviewSession, taskId: string, round?: number): ReviewDetailCore;
```

- [ ] Add failing route tests with instrumented storage that count reads and assert exactly one `reviews` read for `GET /api/reviews` and `GET /api/reviews/:id`, including normal AI-background recovery state.
- [ ] Add failing response-header tests for `X-Request-Id` and `Server-Timing` entries `auth`, `reviewRead`, `reconcile`, `serialize`, and `total`; assert logs and headers contain no bearer token or review text.
- [ ] Run `npx vitest run tests/review-read-budget.test.ts tests/ai-review-background-api.test.ts tests/api-storage.test.ts --reporter=dot` and confirm the current list/detail routes exceed the one-read budget.
- [ ] Wrap `readDb()` once at the top of each list/detail handler and create `ReviewSnapshot`. Pass the snapshot into authorization, round resolution, stale-job inspection, and response projection.
- [ ] Change `recoverPersistedAiReviewJobs()` and `reconcileStaleAiReviews()` to accept a snapshot. Make stale detection pure; if repair is needed, enqueue one compare-and-set background mutation after the response snapshot is projected rather than rereading synchronously.
- [ ] Return `409` only when a requested mutation sees a stale `updatedAt`; read routes must never silently combine data from two snapshots.
- [ ] Instrument the storage adapter, not individual SQL calls, so local and Postgres tests enforce the same query budget.
- [ ] Set `Server-Timing` on success and handled error responses. Log one structured safe line only when total time exceeds 1 second.
- [ ] Rerun the focused tests and `npx vitest run tests/postgres-resilience.test.ts tests/postgres-client-lifecycle.test.ts --reporter=dot`.
- [ ] Commit as `perf: use one review snapshot per request`.

---

### Task 2: Introduce media records and task media-access state

**Files:**
- Modify: `server/types.ts`
- Modify: `server/db.ts`
- Create: `server/services/reviewMedia.ts`
- Create: `tests/review-media-store.test.ts`
- Test: `tests/api-storage.test.ts`

**Interfaces:**

```ts
export type ReviewMediaRef = {
  id: string;
  mimeType: string;
  sha256: string;
  width?: number;
  height?: number;
};

export type ReviewMediaRecord = ReviewMediaRef & {
  taskId: string;
  frameId: string;
  variant: "thumbnail" | "exported";
  base64: string;
};

export type TaskMediaAccess = {
  taskId: string;
  state: "active" | "recycled" | "purged";
  version: number;
  updatedAt: string;
};
```

Storage keys are `media:<taskId>:<frameId>:<variant>` and `media-access:<taskId>`. Local media files live under `data/media/<taskId>/<frameId>/<variant>.json` with the same serialized contract.

- [ ] Add failing storage-contract tests for direct media read/write/delete, prefix listing, SHA-256 deduplication, local/Postgres parity, traversal-safe IDs, and media-access version changes.
- [ ] Add failing serialization tests proving `ReviewFrame` exposes media references but no data URL after conversion.
- [ ] Run `npx vitest run tests/review-media-store.test.ts tests/api-storage.test.ts --reporter=dot` and confirm the generic keyed storage/media contract is absent.
- [ ] Add `readStoreValue<T>(key)`, `writeStoreValue<T>(key, value)`, `deleteStoreValue(key)`, and `listStoreKeys(prefix)` implementations for local and Postgres modes. Validate key segments before any local path is resolved.
- [ ] Implement `parseDataUrl`, `sha256Media`, `putReviewMedia`, `getReviewMedia`, `deleteTaskMedia`, and `setTaskMediaAccess`. Reject unsupported MIME types and malformed/oversized base64 at the existing aggregate upload limits.
- [ ] If thumbnail and exported variants have the same MIME type and SHA-256, store one record and point both frame fields at the same opaque media ID. Never compare base64 by logging it.
- [ ] Initialize `media-access:<taskId>` to `{ state: "active", version: 1 }` when the first frame media record is created.
- [ ] Rerun the focused tests and `npx vitest run tests/postgres-resilience.test.ts tests/final-review-api.test.ts --reporter=dot`.
- [ ] Commit as `feat: store review media outside core records`.

---

### Task 3: Write new uploads to media storage and migrate historical frames safely

**Files:**
- Create: `server/services/reviewMediaMigration.ts`
- Modify: `server/index.ts`
- Modify: `server/db.ts`
- Create: `scripts/migrate-review-media.mjs`
- Create: `tests/review-media-migration.test.ts`
- Test: `tests/ai-review-background-api.test.ts`
- Test: `tests/review-versioning-api.test.ts`

**Produces:**

```ts
export type MediaMigrationReport = {
  scannedFrames: number;
  migratedFrames: number;
  deduplicatedVariants: number;
  skippedFrames: number;
  remainingInlineCharacters: number;
  complete: boolean;
};

export async function migrateReviewMediaStorage(options: {
  dryRun: boolean;
  batchSize: number;
}): Promise<MediaMigrationReport>;
```

- [ ] Add failing cases for new upload, historical Figma records without any remote fetch, identical thumbnail/export, distinct variants, external HTTPS URLs, malformed legacy data, migration interruption, rerun after interruption, and verification failure preserving original inline data.
- [ ] Run `npx vitest run tests/review-media-migration.test.ts tests/ai-review-background-api.test.ts tests/review-versioning-api.test.ts --reporter=dot` and confirm new writes still embed image data.
- [ ] Change image upload paths to write media first, read the stored record back, verify its MIME/SHA-256/length, then save only `ReviewMediaRef` in the frame. Figma completion is retired; historical Figma records remain readable but never trigger a Figma or CDN request. A failed frame mutation removes only the newly unreferenced media record.
- [ ] Implement one bounded batch per maintenance request. For each frame: write/deduplicate media, verify direct reads, lease-fence and compare-and-set the current frame in one core/direct transaction, then remove inline data from the review record. Keep external HTTPS URLs as external references.
- [ ] Make the migration script require an explicit `--dry-run` or `--apply` flag; default to refusal. In apply mode, call bounded batches until the remaining inline count reaches zero. Print counts and byte totals only. Do not print IDs, titles, URLs, or content.
- [ ] Add an administrator-only maintenance endpoint that reports migration counts and requires the same explicit apply flag. It is disabled unless `REVIEW_MEDIA_MIGRATION_ENABLED=1`.
- [ ] Assert `remainingInlineCharacters === 0` before the CLI reports a completed apply; each endpoint response includes `complete`, and repeated runs must return zero migrated frames without error.
- [ ] Rerun focused tests and `npx vitest run tests/api-storage.test.ts tests/ai-review-background-api.test.ts --reporter=dot` to cover uploads plus historical Figma records that must be restored through image upload without remote access.
- [ ] Commit as `feat: migrate review images to media records`.

---

### Task 4: Serve authorized frames through short-lived signed media URLs

**Files:**
- Create: `server/services/reviewMediaSigning.ts`
- Modify: `server/index.ts`
- Modify: `server/services/finalReviewShare.ts`
- Modify: `.env.example`
- Create: `tests/review-media-api.test.ts`
- Test: `tests/final-review-api.test.ts`
- Test: `tests/recycle-bin-api.test.ts`

**Interfaces:**

```ts
export type MediaScope =
  | { kind: "internal"; userId: string }
  | { kind: "final-share"; publicId: string };

export function signMediaUrl(input: {
  mediaId: string;
  taskId: string;
  accessVersion: number;
  scope: MediaScope;
  expiresAt: number;
}): string;
```

`GET /api/review-media/:mediaId?task=<id>&version=<n>&scope=<opaque>&expires=<unix>&signature=<hex>` performs direct media and media-access lookups. It never accepts an internal bearer token from the URL.

- [ ] Add failing tests for authorized designer/department/operations/admin detail, unauthorized designer, expired signature, signature tampering, wrong media/task pair, access-version mismatch, recycled state, purged state, revoked final share, regenerated final share, MIME header, private ETag handling, and query-token absence.
- [ ] Run `npx vitest run tests/review-media-api.test.ts tests/final-review-api.test.ts tests/recycle-bin-api.test.ts --reporter=dot` and confirm current inline media/public payload behavior fails.
- [ ] Sign canonical fields with HMAC-SHA-256 and compare signatures with `timingSafeEqual`. Require a Production-only secret distinct from the final-share signature secret and reject the documented development value in Production.
- [ ] Mint internal URLs only after normal detail authorization. Mint public URLs only after final-share verification. Set a five-minute expiry and include the current `TaskMediaAccess.version`.
- [ ] On media read, verify signature, expiry, scope, direct media ownership, access state/version, and active final-share state when applicable. Use `Cache-Control: private, max-age=300, immutable`, ETag equal to the media fingerprint, and `X-Content-Type-Options: nosniff`.
- [ ] Deletion, restore, share revoke/regeneration, and purge increment media-access version. Recycle and purge set state before any content cleanup so old URLs stop working immediately.
- [ ] Return a stable frame media error shape to clients; never echo the signed URL or the signature.
- [ ] Rerun focused tests plus `npx vitest run tests/review-detail-presentation.test.tsx --reporter=dot`.
- [ ] Commit as `feat: serve private signed review media`.

---

### Task 5: Replace full-payload polling with compact status polling

**Files:**
- Create: `server/services/reviewStatus.ts`
- Modify: `server/index.ts`
- Create: `src/shared/reviewStatusPolling.ts`
- Modify: `src/shared/requestControl.ts`
- Modify: `src/main.tsx`
- Create: `tests/review-status-api.test.ts`
- Modify: `tests/request-control.test.ts`
- Modify: `tests/operations-ui.test.ts`

**Interfaces:**

```ts
export type ReviewStatusPayload = {
  id: string;
  status: ReviewStatus;
  submissionRound: number;
  job?: { stage: string; progress: number };
  updatedAt: string;
  changed: boolean;
};
```

- `GET /api/reviews/:id/status?knownUpdatedAt=<iso>` returns `204` when unchanged, otherwise the compact payload.
- `POST /api/reviews/status` accepts visible dashboard IDs plus their known timestamps and returns changed items only.

- [ ] Add failing API tests for compact fields, unchanged 204, normal visibility rules, recycled/purged denial, no media/base64, and response-size ceiling of 2 KB per project.
- [ ] Add fake-timer client tests for hidden-tab pause, immediate visible-tab resume, no overlapping account/project request, identity switch isolation, abort on unmount, unchanged no reload, changed one reload, and explicit Refresh always reloading.
- [ ] Run `npx vitest run tests/review-status-api.test.ts tests/request-control.test.ts tests/operations-ui.test.ts --reporter=dot` and confirm the current 10-second full reload behavior fails.
- [ ] Build status projections from compact task/job fields. Use the already-read snapshot for dashboard batches and one snapshot for a detail status request.
- [ ] Replace both `window.setInterval(() => reload(), 10000)` paths with `startReviewStatusPolling`. Subscribe to `visibilitychange`; abort/skip while hidden and poll immediately after returning visible.
- [ ] Preserve `createSingleFlightByKey` identity scoping and ensure the key includes account ID plus task ID or dashboard batch identity.
- [ ] Reload full detail only when `updatedAt` differs. Keep the existing Refresh button as an explicit full reload.
- [ ] Rerun focused tests and `npx vitest run tests/review-detail-presentation.test.tsx tests/operations-ui.test.ts tests/ui-refresh.test.ts --reporter=dot` to cover detail, dashboard polling source, and refresh presentation.
- [ ] Commit as `perf: poll compact review status`.

---

### Task 6: Remove database connection churn and cache non-secret health facts

**Files:**
- Modify: `server/db.ts`
- Create: `server/services/healthSnapshot.ts`
- Modify: `server/index.ts`
- Modify: `vercel.json`
- Modify: `.env.example`
- Create: `tests/health-cache.test.ts`
- Modify: `tests/postgres-client-lifecycle.test.ts`
- Modify: `tests/postgres-resilience.test.ts`

- [ ] Add failing fake-clock tests proving an idle client remains reusable beyond the ten-second polling interval and health provider facts are cached for 30 seconds without caching secrets or failure forever.
- [ ] Run `npx vitest run tests/health-cache.test.ts tests/postgres-client-lifecycle.test.ts tests/postgres-resilience.test.ts --reporter=dot` and confirm current five-second idle expiry and per-request provider lookup fail.
- [ ] Before implementation, review the current Supabase changelog for connection-pooler breaking changes and record only relevant entries. From the live redacted connection metadata, confirm the Vercel runtime uses a serverless-appropriate transaction pooler (currently documented as port 6543), `prepare: false`, SSL, and an application client maximum of one; stop and reassess if the current connection mode differs.
- [ ] Set Postgres `idle_timeout` to at least 30 seconds through a bounded environment setting, with a documented default of 30 and a test rejecting a value below the polling interval. Keep connect/statement/lock timeouts independent.
- [ ] Cache only storage mode, durable-storage readiness, session readiness, and provider capability flags for 30 seconds. Exclude keys, connection strings, hostnames, and account content.
- [ ] Before changing `vercel.json` region, verify the current Vercel Function region and current Supabase project/database region from authoritative live configuration. Configure the nearest supported Vercel region only after that evidence is recorded; if the regions cannot be verified, stop this release task rather than guessing.
- [ ] In Supabase, verify the store table is not publicly exposed through the Data API, the application connection is not a superuser, and grants are limited to the required key/value operations. Run read-only `pg_stat_activity` and `pg_stat_statements` checks to compare connection establishment, session-key lookups, review-key reads, call counts, mean time, and maximum time without selecting stored values.
- [ ] Rerun focused tests and `npx vitest run tests/api-storage.test.ts --reporter=dot`.
- [ ] Commit as `perf: keep warm storage paths reusable`.

---

### Task 7: Measure budgets and produce a safe performance report

**Files:**
- Create: `scripts/measure-review-performance.mjs`
- Create: `tests/performance-script.test.ts`
- Create: `docs/qa/2026-08-12-review-performance.md`
- Modify: `README.md`

**Measurement cases:** static home, health, invalid-session isolation, login, seven-project list, uploaded-image detail core, external-image detail core, status unchanged, status changed, logout, and immediate local account switch.

- [ ] Add failing tests for command arguments, exactly 20 warm samples by default, separate cold/warm output, p50/p95/maximum/bytes/status/`x-vercel-id`, token redaction, cleanup in `finally`, and refusal to target Production without `--allow-production`.
- [ ] Run `npx vitest run tests/performance-script.test.ts --reporter=dot` and verify the script is absent.
- [ ] Implement the script with `--base-url`, `--account-id`, `--samples`, `--cold-samples`, and `--allow-production`. Read the access code from stdin or an environment variable without printing it; delete the created session in `finally`.
- [ ] Add local fixture instrumentation that asserts one review read for list/detail, zero base64 response characters, zero duplicate inline media characters, and compact status size before any network timing is accepted.
- [ ] Run `node scripts/measure-review-performance.mjs --base-url http://127.0.0.1:3000 --account-id designer-fixture --samples 20` with `PERF_ACCESS_CODE` supplied by the isolated test fixture environment, then record the command without the secret in the QA report.
- [ ] After explicit deployment authorization, measure at least 20 warm requests from the deployment region. Pass criteria: session p95 below 500 ms, list p95 below 1 second, detail core p95 below 1.5 seconds, and account-switch UI below 200 ms. Record cold samples separately.
- [ ] Run `npx tsc --noEmit`, `npm test`, `npm run build`, and `git diff --check`.
- [ ] Commit as `test: verify review read performance budgets`.

## Plan Self-Review Checklist

- [ ] Query-count tests cover list, detail, background recovery, and status paths.
- [ ] No dashboard/detail/media URL contains base64 data or a session token.
- [ ] Media deletion and access-version changes agree with the recycle-bin plan.
- [ ] The migration preserves source data until direct read verification succeeds and is safe to rerun.
- [ ] Current Production regions are verified rather than inferred.
- [ ] Warm/cold measurements, payload bytes, and one-read counts are retained as evidence.
- [ ] `rg -n 'TO''DO|T''BD|FILL''_ME|[.]{3}' docs/superpowers/plans/2026-08-12-review-read-and-media-performance.md` reports no unresolved implementation marker.
- [ ] All interfaces consumed from the trusted-account and recycle-bin plans use the same field names and semantics.
