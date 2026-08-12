# Trusted accounts and sessions QA — 2026-08-12

## Scope and boundary

- Local verification only. No Production account, database mutation, ownership migration, Vercel configuration, push, or deployment was performed.
- Verification base commit: `fb301ec6ae44902c96320a1a8f82bfa66fb2fe01` (`feat: add trusted account administration`).
- Browser base URL: `http://127.0.0.1:4174`; local API: `http://127.0.0.1:8787` with disposable stores under `/tmp`.
- Browser viewports: desktop `1440 × 1000`; mobile `390 × 844`.

## Automated verification

| Check | Result |
| --- | --- |
| Focused trusted-account/session suite | 12 files, 175 tests passed in 14.10 s |
| Full repository suite | 48 files, 641 tests passed in 29.53 s |
| TypeScript | `npx tsc --noEmit` passed |
| Production build | `npm run build` passed; 86 modules transformed |
| Whitespace/conflict check | `git diff --check` passed |
| React Doctor changed scope | 66/100, 36 diagnostics; score unchanged from the pre-QA 66/100 baseline |

React Doctor found no correctness warning in the login failure localization change. The reported `src/main.tsx` architecture warnings and the other branch-wide findings pre-date this QA fix or belong to the broader account/storage implementation; no score regression occurred.

The exact focused command was:

```bash
npx vitest run \
  tests/store-key-api.test.ts \
  tests/trusted-accounts-store.test.ts \
  tests/trusted-access-api.test.ts \
  tests/session-store.test.ts \
  tests/account-admin-api.test.ts \
  tests/account-ownership-migration.test.ts \
  tests/access-screen.test.tsx \
  tests/account-settings-panel.test.tsx \
  tests/account-settings-overlay.test.tsx \
  tests/session.test.ts \
  tests/account-management-panel.test.tsx \
  tests/workflow-and-filters.test.ts \
  --reporter=dot
```

## Credential and token leakage canary

`tests/account-admin-api.test.ts` creates an isolated canary account and checks a plaintext access code, its stored scrypt hash, and the issued bearer token.

| Surface inspected | Plain access code | Stored hash | Bearer token |
| --- | ---: | ---: | ---: |
| Account create/list/logout API bodies | 0 | 0 | 0 |
| Trusted-account audit logs | 0 | 0 | 0 |
| Login response, excluding its required session token field | 0 | 0 | N/A |

The issued token is returned only by the successful login response and stored only as the active browser session credential. Direct session storage contains its full SHA-256 hash, not the raw token. The canary values exist only inside the isolated test fixture and its disposable local store.

## Warm local timing — 20 samples

| Flow | Minimum | Median | p95 | Maximum |
| --- | ---: | ---: | ---: | ---: |
| Login | 114.019 ms | 122.896 ms | 130.587 ms | 138.724 ms |
| Direct session lookup | 7.556 ms | 8.989 ms | 11.993 ms | 15.073 ms |
| Logout | 32.978 ms | 43.191 ms | 49.163 ms | 49.288 ms |
| Visible Switch account → login form | 31 ms | 33 ms | 33 ms | 33 ms |

Storage operation counts observed for one normal flow:

- Successful login: 4 direct operations — rate reservation, account read, rate reset, atomic session plus account-index creation.
- Normal authenticated lookup: 1 direct session read.
- Logout: 1 atomic consume/delete operation.

Acceptance thresholds passed: visible account switch p95 `33 ms < 200 ms`; warm direct session lookup p95 `11.993 ms < 500 ms`.

## Browser matrix

| Flow | Chinese desktop | English desktop | Chinese mobile | English mobile |
| --- | :---: | :---: | :---: | :---: |
| Designer identity | Passed | Passed | Passed | Passed |
| Department lead identity | Passed | Passed | Passed | Passed |
| Operations identity | Passed | Passed | Passed | Passed |
| Administrator identity | Passed | Passed | Passed | Passed |
| Disabled account | Generic localized failure | Generic localized failure | Generic localized failure | Generic localized failure |
| Wrong access code | Generic localized failure | Generic localized failure | Generic localized failure | Generic localized failure |
| Bootstrap before first administrator | Passed | Passed | Passed | Passed |
| Bootstrap after first administrator | Permanently denied | Permanently denied | Permanently denied | Permanently denied |

Server-owned identities rendered as:

- `designer.browser` → Browser Designer / 设计师 / Designer
- `department.browser` → Browser Department / 部门负责人 / Department lead
- `operations.browser` → Browser Operations / 运营 / Operations
- `admin.browser` → Browser Administrator / 管理员 / Admin

The browser pass found one defect: English mode displayed the server's Chinese generic login error. A failing UI test reproduced it, the access screen was changed to translate `401` locally without exposing server detail, and the focused plus full suites passed afterward. Final failure messages are `账号或访问码错误` in Chinese and `Invalid account or access code` in English.

Browser console errors were limited to the expected `401` from invalidated sessions and `403` responses when the intentionally restricted bootstrap administrator attempted the normal reviews endpoint. No render exception or unexpected warning was observed.

## Screenshots

- [Chinese designer — desktop](../../output/playwright/accounts-designer-zh-desktop.png)
- [Chinese designer — mobile](../../output/playwright/accounts-designer-zh-mobile.png)
- [English administrator — mobile](../../output/playwright/accounts-admin-en-mobile.png)
- [Bootstrap before first administrator — Chinese desktop](../../output/playwright/accounts-bootstrap-before-zh-desktop.png)
- [Bootstrap before first administrator — English desktop](../../output/playwright/accounts-bootstrap-before-en-desktop.png)
- [Bootstrap before first administrator — Chinese mobile](../../output/playwright/accounts-bootstrap-before-zh-mobile.png)
- [Bootstrap before first administrator — English mobile](../../output/playwright/accounts-bootstrap-before-en-mobile.png)
- [Bootstrap after first administrator — denied](../../output/playwright/accounts-bootstrap-after-zh-desktop.png)

## Result

Passed locally. Individual server-owned identities, permanent bootstrap shutdown, account administration, direct sessions, immediate account switching, ownership migration safeguards, localized failures, and credential non-disclosure meet this plan's acceptance checks. Production provisioning, ownership migration, and deployment remain separately authorized activities.
