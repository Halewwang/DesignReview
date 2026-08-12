# Task 1 Report - Generic Direct-Key Storage and Trusted Accounts

## Implementation summary

- Added `TrustedAccount` and `PublicTrustedAccount` contracts in `server/types.ts`.
- Generalized direct-key local and Postgres storage: `readStoreValue`, `writeStoreValue`, `deleteStoreValue`, and `listStoreKeys`.
- Local direct records use URL-safe base64 filenames in the sibling `store/` directory (default `data/store/`) and atomic rename replacement. Key validation occurs before filename resolution.
- Postgres keeps the existing key/value table. Conditional writes lock the direct key and compare `updatedAt` before replacing it.
- Added trusted-account create/read/list/update primitives. IDs and aliases normalize; `admin` is bootstrap-reserved; lists sort by normalized display name then stable ID.
- Added `publicTrustedAccount` as the only tested public serializer; it removes `accessCodeHash`.

## Files

- `server/types.ts`
- `server/db.ts`
- `server/services/trustedAccounts.ts`
- `tests/store-key-api.test.ts`
- `tests/trusted-accounts-store.test.ts`

## TDD RED evidence

- Command: `npx vitest run tests/store-key-api.test.ts tests/trusted-accounts-store.test.ts tests/postgres-resilience.test.ts --reporter=dot`
- Output: `Test Files 2 failed | 1 passed (3)` and `Tests 11 failed | 11 passed (22)`.
- Expected causes: local direct reads returned `undefined`; invalid keys were accepted; compare-and-set did not conflict; list/delete exports were absent; and the trusted-accounts module did not exist.
- Additional direct-store Postgres CAS/concurrent-write test was added before implementation. Command: `npx vitest run tests/store-key-api.test.ts --reporter=dot`; output: `Test Files 1 failed (1)`, `Tests 6 failed (6)`.

## TDD GREEN evidence

- Focused command: `npx vitest run tests/store-key-api.test.ts tests/trusted-accounts-store.test.ts tests/postgres-resilience.test.ts --reporter=dot`
- Result: `Test Files 3 passed (3)` and `Tests 23 passed (23)`.
- Existing storage regression command: `npx vitest run tests/api-storage.test.ts tests/postgres-client-lifecycle.test.ts --reporter=dot`
- Result: `Test Files 2 passed (2)` and `Tests 51 passed (51)`.

## Full verification

- Full tests command: `npx vitest run --reporter=dot`
- Result: `Test Files 43 passed (43)` and `Tests 564 passed (564)`.
- Additional commands all exited successfully: `npx tsc --noEmit`; `npm run build`; `git diff --check`.
- Build result: Vite production build completed with 85 transformed modules.

## Self-review

- Existing `reviews` JSON and Postgres records retain their original key and payload contract.
- Direct local values are not caller-resolved pathnames: valid keys exclude slashes/traversal text, filenames are encoded, and replacement is atomic.
- Account create checks that the key is absent; updates compare `updatedAt` under the local mutation queue or the Postgres row lock.
- Delete returns the prior stored value in each mode.
- Tests cover normalization, reserved ID, duplicate ID, inactive accounts, invalid roles, alias normalization, duplicate aliases, list order, stale updates, and the public removal of the stored hash.
- No login API, session behavior, production resource, deployment, or unrelated user file changed.

## React Doctor and concerns

- `npx -y react-doctor@latest . --verbose --diff` reported repository score 62/100 with 27 diagnostics. This task does not change React view code. Its only changed-area diagnostic was a low-impact chained-iteration suggestion for local directory enumeration; it does not affect verified direct-key behavior and was not used to expand scope.
- Login and account-administration endpoints are intentionally deferred to subsequent tasks.
- Future direct-storage consumers must use namespaced safe ASCII keys accepted by the storage boundary.

## Independent review follow-up

### Findings fixed

- Replaced the Postgres direct-store test double with transaction-scoped, per-key advisory locking and a controlled two-transaction start barrier. The CAS regression now proves that two writers using the same key and the same `expectedUpdatedAt` produce exactly one successful write, one `StoreConflictError`, and a final value equal to the successful candidate. It also verifies both advisory-lock and `FOR UPDATE` queries occur for each contender.
- Added table-driven account-ID boundary coverage for two characters, 65 characters, a non-alphanumeric first character, slash, whitespace, and non-ASCII input. Added normalized reserved-ID coverage for ` ADMIN `.
- Added list boundary coverage for an empty trusted-account store, a direct-key prefix with no matches, and equal normalized display names ordered by stable account ID.
- Unified the trusted-account stale precheck with storage-level CAS failures by throwing the exported `StoreConflictError` in both paths.

### Follow-up RED evidence

- Real defect command: `npx vitest run tests/store-key-api.test.ts tests/trusted-accounts-store.test.ts --reporter=verbose`.
  - Result before the fix: `Test Files 1 failed | 1 passed (2)`, `Tests 1 failed | 21 passed (22)`.
  - Expected failure: the service-level stale precheck was a plain `Error` with a copied code, not an instance of `StoreConflictError`.
- Test-gap mutation command: `npx vitest run tests/store-key-api.test.ts -t "allows exactly one concurrent compare-and-set" --reporter=verbose` after temporarily removing the advisory lock.
  - Expected failure: both writers fulfilled; the test required exactly one success.
- Test-gap mutation command: the same focused Postgres CAS test after temporarily removing `FOR UPDATE`.
  - Expected failure: zero `FOR UPDATE` queries were observed; the test required two.
- Test-gap mutation command: `npx vitest run tests/trusted-accounts-store.test.ts -t "rejects an account ID with" --reporter=verbose` after temporarily widening the account-ID length pattern.
  - Expected failure: the two-character and 65-character cases were accepted.
- All temporary mutations were immediately restored before the production fix and are absent from the final diff.

### Follow-up GREEN and verification evidence

- Focused Task 1 command: `npx vitest run tests/store-key-api.test.ts tests/trusted-accounts-store.test.ts tests/postgres-resilience.test.ts --reporter=dot`.
  - Result: `Test Files 3 passed (3)`, `Tests 33 passed (33)`.
- Existing storage regression command: `npx vitest run tests/api-storage.test.ts tests/postgres-client-lifecycle.test.ts --reporter=dot`.
  - Result: `Test Files 2 passed (2)`, `Tests 51 passed (51)`.
- Full test command: `npx vitest run --reporter=dot`.
  - Result: `Test Files 43 passed (43)`, `Tests 574 passed (574)`.
- `npx tsc --noEmit`, `npm run build`, and `git diff --check` all exited successfully. The production build transformed 85 modules.
- No login endpoint, Production resource, deployment configuration, React view, public account serializer, stored account shape, `reviews` key, or legacy `sessions` behavior changed in this follow-up.
