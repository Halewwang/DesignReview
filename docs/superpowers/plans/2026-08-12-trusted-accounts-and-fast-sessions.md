# Trusted Accounts and Fast Sessions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace browser-declared names and roles with individual server-owned accounts, bind project ownership to stable IDs, and make login, logout, and account switching use direct session records without blocking the interface.

**Architecture:** Store each trusted account and each session under its own key in the existing durable store. Access-code verification uses salted scrypt hashes. Successful login copies the server-owned account identity into a short-lived session record; normal authentication performs one direct session lookup. Account changes invalidate that account’s sessions. A bootstrap administrator exists only until the first trusted administrator is created. Existing task owners are mapped through explicit account aliases, with ambiguous records quarantined for administrator resolution.

**Tech Stack:** TypeScript 5.8, Express 5, Node crypto, Postgres.js, local JSON storage, React 19, Vitest 4, Supertest.

## Global Constraints

- The browser never chooses or submits an authoritative role, display name, or user ID.
- Account ID, display name, role, active state, and legacy aliases are server-owned.
- Plain access codes may enter the login/reset request over HTTPS but are never persisted, returned, or logged.
- Production access codes use salted scrypt hashes with versioned parameters and timing-safe verification.
- Bootstrap account ID is exactly `admin`; bootstrap works only while no active trusted administrator exists.
- Creating the first trusted administrator permanently disables bootstrap normal login.
- Legacy self-declared sessions are invalid as soon as trusted accounts are enabled.
- Normal authentication performs one direct session lookup. Logout validates and deletes that session in one storage operation.
- Deactivation, role change, display-name change, and access-code reset invalidate every session for the affected account.
- Ownership migration uses explicit aliases only. Zero or multiple matches remain unresolved; names are never guessed.
- Designer ownership checks use stable account ID only after migration. Department leads, operations, and administrators retain their existing view scopes.
- Login failures do not reveal whether an account exists, is disabled, or has a wrong code.
- The trusted-account plan provides generic direct-key storage functions consumed by the media-performance and recycle-bin plans.
- Follow TDD for every task. Do not create Production accounts, apply Production ownership migration, deploy, or modify unrelated files without separate authorization.

---

### Task 1: Add generic direct-key storage and trusted-account contracts

**Files:**
- Modify: `server/types.ts`
- Modify: `server/db.ts`
- Create: `server/services/trustedAccounts.ts`
- Create: `tests/store-key-api.test.ts`
- Create: `tests/trusted-accounts-store.test.ts`
- Test: `tests/postgres-resilience.test.ts`

**Interfaces:**

```ts
export type TrustedAccount = {
  id: string;
  displayName: string;
  role: Role;
  active: boolean;
  accessCodeHash: string;
  legacyAliases: string[];
  createdAt: string;
  updatedAt: string;
  createdById: string;
};

export type PublicTrustedAccount = Omit<TrustedAccount, "accessCodeHash">;

export async function readStoreValue<T>(key: string): Promise<T | undefined>;
export async function writeStoreValue<T>(key: string, value: T): Promise<void>;
export async function deleteStoreValue<T>(key: string): Promise<T | undefined>;
export async function listStoreKeys(prefix: string): Promise<string[]>;
```

Account keys are `account:<accountId>`. Account IDs match `^[a-z0-9][a-z0-9._-]{2,63}$`; the reserved ID `admin` is bootstrap-only and cannot be assigned to a trusted account.

- [ ] Add failing parity tests for direct read/write/delete/list-prefix in local and Postgres modes, key validation, compare-and-set conflict, concurrent writes, and deletion returning the prior value.
- [ ] Add failing account tests for normalization, reserved ID, duplicate ID, public serialization, inactive account, invalid role, alias normalization, duplicate alias within an account, and hidden hash.
- [ ] Run `npx vitest run tests/store-key-api.test.ts tests/trusted-accounts-store.test.ts tests/postgres-resilience.test.ts --reporter=dot` and confirm direct-key account storage is absent.
- [ ] Generalize the existing key/value Postgres helper without changing the `reviews` record contract. For local mode, keep account/session records under `data/store/` with traversal-safe encoded filenames and atomic replace.
- [ ] Implement account create/read/list/update primitives. Sort account listings by normalized display name and then stable ID. All writes use `updatedAt` compare-and-set semantics.
- [ ] Strip `accessCodeHash` in one `publicTrustedAccount` function used by every response and test.
- [ ] Rerun focused tests plus `npx vitest run tests/api-storage.test.ts tests/postgres-client-lifecycle.test.ts --reporter=dot`.
- [ ] Commit as `feat: add trusted account storage`.

---

### Task 2: Hash access codes and implement one-time bootstrap administration

**Files:**
- Create: `server/services/accessCodeHash.ts`
- Modify: `server/services/trustedAccounts.ts`
- Modify: `server/index.ts`
- Modify: `.env.example`
- Create: `tests/trusted-access-api.test.ts`
- Test: `tests/api-storage.test.ts`

**Interfaces:**

```ts
export async function hashAccessCode(code: string): Promise<string>;
export async function verifyAccessCode(code: string, encodedHash: string): Promise<boolean>;

// Encoded value:
// scrypt$v1$N=16384,r=8,p=1$<base64url-salt>$<base64url-derived-key>
```

`POST /api/access` accepts only `{ accountId, accessCode }`. It returns `{ session: { token, accountId, name, role, expiresAt } }` on success.

- [ ] Add failing hash tests for unique salts, correct/wrong verification, malformed encoded values, empty/oversized code rejection, and absence of plaintext in serialized records.
- [ ] Add failing API tests for trusted login, browser-supplied role/name ignored or rejected, unknown account, disabled account, wrong code, missing Production bootstrap credential, bootstrap before an administrator exists, first trusted administrator creation, and permanent bootstrap denial afterward.
- [ ] Run `npx vitest run tests/trusted-access-api.test.ts tests/api-storage.test.ts --reporter=dot` and confirm current self-declared role/name login fails the new contract.
- [ ] Implement scrypt with random 16-byte salt, 32-byte derived key, encoded parameters, and timing-safe comparison. Validate code length from 10 to 256 Unicode code points before hashing.
- [ ] Replace `expectedAccessCode(role)` login selection with direct `account:<normalizedId>` lookup and hash verification. Return one generic `401` message for unknown, disabled, and wrong-code cases.
- [ ] Permit bootstrap only when `accountId === "admin"`, no active trusted administrator exists, and `REVIEW_ADMIN_ACCESS_CODE` matches. A bootstrap session may create exactly the first trusted administrator; it cannot list accounts, create a non-administrator, or access projects/settings.
- [ ] Creating the first active trusted administrator under a non-reserved stable ID sets durable `trusted-accounts:initialized` and invalidates bootstrap sessions in the same auth-store transaction. Never clear that marker when administrators are later disabled.
- [ ] Keep `REVIEW_ACCESS_CODE` and legacy role selection unavailable when `trusted-accounts:initialized` exists. Document only rollback inspection, not a Production bypass.
- [ ] Rerun focused tests and `npx vitest run tests/session.test.ts tests/access-screen.test.tsx --reporter=dot`.
- [ ] Commit as `feat: authenticate individual trusted accounts`.

---

### Task 3: Store sessions per token and make logout one operation

**Files:**
- Create: `server/services/sessionStore.ts`
- Modify: `server/types.ts`
- Modify: `server/db.ts`
- Modify: `server/index.ts`
- Create: `tests/session-store.test.ts`
- Modify: `tests/api-storage.test.ts`
- Modify: `tests/session.test.ts`

**Interfaces:**

```ts
export type TrustedReviewSession = {
  id: string;
  tokenHash: string;
  accountId: string;
  role: Role;
  name: string;
  bootstrap: boolean;
  createdAt: string;
  expiresAt: string;
};

export function sessionKey(token: string): string; // session:<full sha256 hex>
export async function readSession(token: string): Promise<TrustedReviewSession | undefined>;
export async function consumeSession(token: string): Promise<TrustedReviewSession | undefined>;
export async function invalidateAccountSessions(accountId: string): Promise<number>;
```

Each session also creates an index marker `session-account:<accountId>:<tokenHash>` so account invalidation does not scan or load session values.

- [ ] Add failing tests for direct token lookup, full-hash keying, expiry, bootstrap scope, consume-once logout, repeated logout, account index cleanup, account-wide invalidation, legacy `sessions` row rejection, and no collection-wide session reads/writes.
- [ ] Add a storage spy around login/auth/logout and assert login uses one account read plus direct writes, normal auth uses exactly one session read, and logout uses one delete-returning operation.
- [ ] Run `npx vitest run tests/session-store.test.ts tests/api-storage.test.ts tests/session.test.ts --reporter=dot` and confirm current `readSessions()`/`mutateSessions()` collection behavior fails.
- [ ] Write sessions under `session:<tokenHash>` and account index markers. Authentication reads one record, checks expiry locally, and attaches only the session’s server-owned actor fields.
- [ ] Exempt only `DELETE /api/session` from the ordinary authentication middleware and call `consumeSession` with its bearer token. Return `{ ok: true }` for a missing/already-consumed session without exposing its prior state.
- [ ] On account deactivation, role/name change, or access-code reset, list that account’s index markers and delete both session and marker records. Keep the operation idempotent.
- [ ] Stop reading the legacy `sessions` key. Add an idempotent maintenance action that deletes the legacy key only after trusted-account initialization; ignored legacy sessions must fail immediately even before deletion.
- [ ] Rerun focused tests plus `npx vitest run tests/postgres-resilience.test.ts tests/request-control.test.ts --reporter=dot`.
- [ ] Commit as `perf: use direct trusted session records`.

---

### Task 4: Add account administration and login rate limiting

**Files:**
- Create: `server/services/loginRateLimit.ts`
- Modify: `server/services/trustedAccounts.ts`
- Modify: `server/index.ts`
- Create: `tests/account-admin-api.test.ts`
- Modify: `tests/trusted-access-api.test.ts`

**Endpoints:**

- `GET /api/accounts` — active trusted administrator only.
- `POST /api/accounts` — `{ id, displayName, role, accessCode, legacyAliases }`.
- `PATCH /api/accounts/:id` — `{ displayName?, role?, active?, legacyAliases?, expectedUpdatedAt }`.
- `POST /api/accounts/:id/reset-access-code` — `{ accessCode, expectedUpdatedAt }`.

- [ ] Add failing tests for administrator-only list/create/update/reset, bootstrap limited to creating one first administrator, reserved `admin` trusted-account denial, no administrator self-deactivation when it is the final active administrator, stale update conflict, duplicate aliases, session invalidation after every identity/security change, and zero plaintext/hash leakage.
- [ ] Add fake-clock login tests for five failures per account-and-network fingerprint in 15 minutes, `429` with `Retry-After`, successful-login reset, bounded record expiry, and indistinguishable unknown-account behavior.
- [ ] Run `npx vitest run tests/account-admin-api.test.ts tests/trusted-access-api.test.ts --reporter=dot` and confirm endpoints/rate limits are missing.
- [ ] Implement normalized, hashed limiter keys `login-rate:<sha256(accountId|networkPrefix)>`; store only count/window timestamps. Do not retain raw IP or attempted access code.
- [ ] Ensure list/create/update/reset responses pass through `publicTrustedAccount`. Log only account ID, acting account ID, action type, and timestamp.
- [ ] Use `expectedUpdatedAt` for account changes. Return `409` for stale writes, `404` for administrator lookups, and the generic `401` only on login.
- [ ] Invalidate affected sessions after the account change commits. If invalidation partially fails, keep the account disabled/changed and retry session cleanup; never roll the security change back.
- [ ] Rerun focused tests and `npx vitest run tests/api-storage.test.ts --reporter=dot`.
- [ ] Commit as `feat: manage trusted review accounts`.

---

### Task 5: Migrate project ownership through explicit aliases

**Files:**
- Create: `server/services/accountOwnershipMigration.ts`
- Modify: `server/types.ts`
- Modify: `server/services/workflow.ts`
- Modify: `server/index.ts`
- Create: `scripts/migrate-review-owners.mjs`
- Create: `tests/account-ownership-migration.test.ts`
- Modify: `tests/workflow-and-filters.test.ts`

**Produces:**

```ts
export type OwnershipMigrationReport = {
  scannedTasks: number;
  mappedTasks: number;
  alreadyMappedTasks: number;
  unresolvedTasks: Array<{ taskId: string; legacyOwner: string; reason: "no_match" | "ambiguous" }>;
};
```

- [ ] Add failing cases for exact stable-ID ownership, one explicit alias, normalized whitespace/case alias, no match, two-account ambiguity, idempotent rerun, stale task change, and designer inability to claim an unresolved or another designer’s task.
- [ ] Run `npx vitest run tests/account-ownership-migration.test.ts tests/workflow-and-filters.test.ts --reporter=dot` and confirm current name-based fallback violates stable ownership.
- [ ] Map a legacy owner only when exactly one active designer account contains the normalized legacy `submitterId` or `submitterName` in `legacyAliases`. Never map to department, operations, or administrator roles.
- [ ] Persist the stable account ID in `task.submitterId` and retain `submitterName` as historical display text. Add `ownerMigrationState: "mapped" | "unresolved"` only when needed for compatibility reporting.
- [ ] Remove name equality from designer authorization once trusted accounts are initialized. Department/operations/administrator view rules remain unchanged.
- [ ] Add administrator dry-run/apply maintenance endpoints and a CLI script requiring exactly one of `--dry-run` or `--apply`. The report includes task ID and legacy owner only for authenticated administrator output; server logs retain counts only.
- [ ] Refuse an applied migration when the same task changed after the scan. Re-running after alias correction must map only the remaining unresolved tasks.
- [ ] Rerun focused tests plus `npx vitest run tests/review-versioning-api.test.ts tests/staged-review-api.test.ts --reporter=dot`.
- [ ] Commit as `feat: migrate review ownership to account IDs`.

---

### Task 6: Replace role selection with account login and instant account switching

**Files:**
- Modify: `src/shared/session.ts`
- Modify: `src/main.tsx`
- Modify: `src/AppShell.tsx`
- Modify: `src/AccountSettingsPanel.tsx`
- Modify: `src/shared/i18n.ts`
- Modify: `src/styles.css`
- Rewrite: `tests/access-screen.test.tsx`
- Modify: `tests/account-settings-panel.test.tsx`
- Modify: `tests/account-settings-overlay.test.tsx`
- Modify: `tests/session.test.ts`

**Client session contract:**

```ts
export type StoredSession = {
  token: string;
  accountId: string;
  role: ClientRole;
  name: string;
  expiresAt: string;
};
```

- [ ] Add failing UI tests proving the access screen has only account ID and access code fields, contains no role or free-form name control, renders the server-returned identity, and rejects legacy local-session shapes.
- [ ] Add fake-fetch tests proving Switch account clears storage/state and shows the access screen before the logout promise resolves, uses `keepalive: true`, ignores cleanup failure, and does not reuse a response from the previous account identity.
- [ ] Run `npx vitest run tests/access-screen.test.tsx tests/account-settings-panel.test.tsx tests/account-settings-overlay.test.tsx tests/session.test.ts tests/request-control.test.ts --reporter=dot` and confirm current Switch role flow waits for logout.
- [ ] Make `normalizeStoredSession` require token, account ID, server-returned role/name, and expiry. Remove `accessCodeForRoleSelection` and every legacy `accessCode` fallback.
- [ ] Submit `{ accountId, accessCode }` to `/api/access`; never store the access code. Render the exact session identity returned by the server.
- [ ] Rename Switch role to Switch account in Chinese and English. Capture the current token, clear local state synchronously, navigate to access, then send `fetch("/api/session", { method: "DELETE", headers: { Authorization: `Bearer ${token}` }, keepalive: true })` without awaiting it.
- [ ] Keep explicit Log out behavior visually identical and also non-blocking; both paths rely on server expiry if cleanup fails.
- [ ] Key request single-flight/cancellation by `accountId` so a late response from the prior account cannot populate the new account’s view.
- [ ] Rerun focused tests plus `npx vitest run tests/app-shell.test.tsx tests/operations-ui.test.ts --reporter=dot`.
- [ ] Commit as `feat: switch between trusted accounts instantly`.

---

### Task 7: Add the administrator account-management panel

**Files:**
- Create: `src/settings/AccountManagementPanel.tsx`
- Create: `src/settings/accountAdminApi.ts`
- Modify: `src/main.tsx`
- Modify: `src/styles.css`
- Modify: `src/shared/i18n.ts`
- Create: `tests/account-management-panel.test.tsx`
- Modify: `tests/operations-ui.test.ts`

- [ ] Add failing render/interaction tests for account list, create, edit display name/role/aliases, deactivate/reactivate, reset code, stale conflict refresh, final-administrator protection, hidden hash/code, and non-administrator absence.
- [ ] Run `npx vitest run tests/account-management-panel.test.tsx tests/operations-ui.test.ts --reporter=dot` and confirm the settings page has no account manager.
- [ ] Add an Accounts section to the existing administrator Settings view. Use a drawer/modal for create/edit and require a second confirmation for deactivation and access-code reset.
- [ ] Treat access-code fields as write-only password inputs with autocomplete disabled for reset. Clear them after submit and never repopulate them from responses.
- [ ] Show owner-migration counts and unresolved records in a separate disclosure. Applying mappings requires an explicit confirmation and refreshes the report.
- [ ] If an administrator changes or resets their own account, clear the current session immediately after success and show the access screen.
- [ ] Rerun focused tests plus `npx vitest run tests/app-shell.test.tsx tests/account-settings-panel.test.tsx --reporter=dot`.
- [ ] Commit as `feat: add trusted account administration`.

---

### Task 8: Full security, migration, and performance verification

**Files:**
- Create: `docs/qa/2026-08-12-trusted-accounts-and-sessions.md`
- Modify: `README.md`

- [ ] Run `npx vitest run tests/store-key-api.test.ts tests/trusted-accounts-store.test.ts tests/trusted-access-api.test.ts tests/session-store.test.ts tests/account-admin-api.test.ts tests/account-ownership-migration.test.ts tests/access-screen.test.tsx tests/account-settings-panel.test.tsx tests/account-settings-overlay.test.tsx tests/session.test.ts tests/account-management-panel.test.tsx tests/workflow-and-filters.test.ts --reporter=dot`.
- [ ] Run `npx tsc --noEmit`, `npm test`, `npm run build`, and `git diff --check`.
- [ ] Run the repository `react-doctor` skill against the changed React surface. Fix every new warning and accept no score regression.
- [ ] Inspect generated logs and API bodies for a canary access code, hash, and bearer token; all three searches must return zero matches outside the isolated test fixture.
- [ ] Measure 20 warm login, auth, logout, and client-switch samples locally. Record storage operation counts and verify visible Switch account p95 below 200 ms and warm session lookup p95 below 500 ms.
- [ ] In a local browser, verify designer, department, operations, administrator, disabled account, wrong code, bootstrap-before-first-admin, and bootstrap-after-first-admin flows in Chinese and English at desktop and mobile widths.
- [ ] Record exact test counts, timings, operation counts, screenshots, and commit SHA in `docs/qa/2026-08-12-trusted-accounts-and-sessions.md`.
- [ ] Commit as `test: verify trusted accounts and sessions`.

## Plan Self-Review Checklist

- [ ] No route accepts an authoritative role, name, or user ID from the browser.
- [ ] Account and session values are directly addressed; no request loads all accounts or all sessions.
- [ ] Every account security change invalidates that account’s sessions.
- [ ] Bootstrap becomes permanently unavailable after the first trusted administrator.
- [ ] Ownership migration never guesses and designer authorization has no name fallback after initialization.
- [ ] No API, log, browser storage, or account list contains a plaintext access code or stored hash.
- [ ] `rg -n 'TO''DO|T''BD|FILL''_ME|[.]{3}' docs/superpowers/plans/2026-08-12-trusted-accounts-and-fast-sessions.md` reports no unresolved implementation marker.
- [ ] Shared store and session interfaces match the performance and recycle-bin plans exactly.
