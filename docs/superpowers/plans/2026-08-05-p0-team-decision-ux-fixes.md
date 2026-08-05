# P0 Team Decision UX Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复角色主队列、单列审核顺序、基础设施错误提示、键盘焦点、中英文残留和 Vitest 工作树重复扫描，同时保持现有权限、状态机、数据库和生产配置不变。

**Architecture:** 将角色队列和错误映射继续放在 `src/shared` 的纯函数中，由 `src/main.tsx` 负责展示；响应式顺序和焦点保留在现有 CSS 体系中，以最小覆盖完成。测试先覆盖领域行为，再覆盖必要的 UI/CSS 契约；本轮不拆大型文件。

**Tech Stack:** React 19、TypeScript 5.8、Vite 8、Vitest 4、CSS、Express 5。

## Global Constraints

- 不新增角色，不改变运营、设计师或管理员权限。
- 不改变审核状态机、API 契约、Postgres 数据或 Supabase 配置。
- 不修改当前已有未提交改动：`server/db.ts`、`server/index.ts`、`tests/api-storage.test.ts`。
- 不部署、不推送生产环境。
- 每个行为改动必须先运行对应失败测试，再写最小实现。
- 每次提交只包含本任务列出的文件，不包含 `audit/`、工具目录或用户已有改动。
- 延续现有暗色视觉、组件和 Lucide 图标，不引入新依赖。

---

## File Map

- `src/shared/reviewFlow.ts`：角色感知的工作台任务分类。
- `src/shared/requestError.ts`：新增，负责将基础设施/网络错误映射为中英文用户提示。
- `src/main.tsx`：传入角色、显示角色化标题、统一错误组件和异步可访问状态。
- `src/styles.css`：单列详情顺序与全局 `:focus-visible`。
- `vite.config.ts`：排除 `.worktrees/**`，保留 Vitest 默认排除项。
- `tests/workflow-and-filters.test.ts`：角色主队列领域行为。
- `tests/request-error.test.ts`：新增，错误映射行为。
- `tests/operations-ui.test.ts`：响应式顺序、错误组件和焦点样式契约。
- `tests/i18n.test.ts`：本轮新增文案的中英文契约。
- `tests/vite-config.test.ts`：新增，Vitest 工作树排除规则。

---

### Task 1: Role-aware dashboard queues

**Files:**
- Modify: `tests/workflow-and-filters.test.ts:453-480`
- Modify: `src/shared/reviewFlow.ts:52-90`
- Modify: `src/main.tsx:649-760`

**Interfaces:**
- Consumes: `ClientRole` from `src/shared/session.ts`.
- Produces: `dashboardCommandCenter(tasks, currentUser, role)` returning `primaryAction`, `liveReview`, `revisionRisk`, `reference`, and `metrics` with no duplicate revision task between `primaryAction` and `revisionRisk` for privileged roles.

- [ ] **Step 1: Write failing role-queue tests**

Extend the existing command-center test block with separate operations and administrator expectations:

```ts
it("puts every revision task in operations business attention without duplicating outcome watch", () => {
  const tasks = [
    { ...baseTask, id: "mine", status: "needs_revision", submitterId: "EMKE-Hale" },
    { ...baseTask, id: "other", status: "needs_revision", submitterId: "Other", submitterName: "Other" },
    { ...baseTask, id: "reviewing", status: "ai_reviewing" },
    { ...baseTask, id: "approved", status: "approved" }
  ] as any[];

  const result = dashboardCommandCenter(tasks, { currentUserId: "ops", currentUserName: "Ops" }, "运营");

  expect(result.primaryAction.map((task) => task.id)).toEqual(["mine", "other"]);
  expect(result.revisionRisk).toEqual([]);
  expect(result.metrics.revisionRisk).toBe(2);
});

it("puts failures and every revision task in administrator exceptions", () => {
  const tasks = [
    { ...baseTask, id: "frame", status: "frame_selection" },
    { ...baseTask, id: "failed", status: "ai_review_failed" },
    { ...baseTask, id: "revision", status: "needs_revision" },
    { ...baseTask, id: "approved", status: "approved" }
  ] as any[];

  const result = dashboardCommandCenter(tasks, { currentUserId: "admin", currentUserName: "Admin" }, "管理员");

  expect(result.primaryAction.map((task) => task.id)).toEqual(["frame", "failed", "revision"]);
  expect(result.revisionRisk).toEqual([]);
});
```

Update the existing designer test call to pass `"设计师"` explicitly and keep its current expectations.

- [ ] **Step 2: Run the focused test and verify RED**

Run:

```bash
npx vitest run tests/workflow-and-filters.test.ts --reporter=verbose
```

Expected: FAIL because `dashboardCommandCenter` accepts only two arguments and retains the owner-based grouping for operations/admin.

- [ ] **Step 3: Implement role-aware grouping**

In `src/shared/reviewFlow.ts`, change the signature and grouping:

```ts
export function dashboardCommandCenter<T extends ReviewFlowTask>(
  tasks: T[],
  currentUser: ReviewFlowUser,
  role: ClientRole = "设计师"
) {
  const needsRevision = tasks.filter((task) => task.status === "needs_revision");
  const isPrivilegedQueue = role === "运营" || role === "管理员";
  const primaryAction = tasks.filter((task) => {
    if (task.status === "needs_revision") {
      return isPrivilegedQueue || isCurrentUserTask(task, currentUser);
    }
    if (role === "运营") return false;
    return actionStatuses.has(task.status ?? "");
  });
  const revisionRisk = isPrivilegedQueue
    ? []
    : needsRevision.filter((task) => !isCurrentUserTask(task, currentUser));
```

Keep `metrics.revisionRisk` based on `needsRevision.length`, not `revisionRisk.length`.

In `src/main.tsx`, pass `session.role` and derive the primary panel copy:

```tsx
const commandCenter = useMemo(
  () => dashboardCommandCenter(
    tasks,
    { currentUserId: session.userId, currentUserName: session.name },
    session.role
  ),
  [tasks, session.userId, session.name, session.role]
);

const primaryLaneCopy = session.role === "运营"
  ? { title: t("Business attention"), description: t("Tasks that need business context or revision follow-up.") }
  : session.role === "管理员"
    ? { title: t("Exceptions and overrides"), description: t("Failures and revision tasks that may need administrator handling.") }
    : { title: t("Priority work"), description: t("Tasks that need Frame selection, retry, withdrawal, deletion, or resubmission.") };
```

Use `primaryLaneCopy.title` and `.description` in the primary `TaskLanePanel`.

- [ ] **Step 4: Run the focused test and verify GREEN**

Run:

```bash
npx vitest run tests/workflow-and-filters.test.ts --reporter=verbose
```

Expected: all tests in the file PASS.

- [ ] **Step 5: Commit the role queue change**

```bash
git add src/shared/reviewFlow.ts src/main.tsx tests/workflow-and-filters.test.ts
git commit -m "Fix role-aware review queues"
```

---

### Task 2: Localized dashboard copy

**Files:**
- Modify: `tests/operations-ui.test.ts`
- Modify: `src/main.tsx:120-190`

**Interfaces:**
- Consumes: `t(key)` from the existing `I18nContext`.
- Produces: Chinese translations for `Reference archive`, `Business attention`, `Tasks that need business context or revision follow-up.`, `Exceptions and overrides`, and `Failures and revision tasks that may need administrator handling.`

- [ ] **Step 1: Write failing copy-contract tests**

Add to `tests/operations-ui.test.ts`:

```ts
it("defines localized role-aware dashboard copy without leaving Reference archive in Chinese", () => {
  expect(mainSource).toContain('"Reference archive": "参考归档"');
  expect(mainSource).toContain('"Business attention": "业务关注"');
  expect(mainSource).toContain('"Tasks that need business context or revision follow-up.": "需要补充业务背景或关注返修进展的任务。"');
  expect(mainSource).toContain('"Exceptions and overrides": "异常与例外"');
  expect(mainSource).toContain('"Failures and revision tasks that may need administrator handling.": "需要管理员处理的失败和返修任务。"');
});
```

- [ ] **Step 2: Run and verify RED**

Run:

```bash
npx vitest run tests/operations-ui.test.ts --reporter=verbose
```

Expected: FAIL because the new translation entries do not exist.

- [ ] **Step 3: Add the exact Chinese mappings**

Add the five key/value pairs to the Chinese `uiCopy` object in `src/main.tsx`. English continues to fall back to the English key, matching the current i18n strategy.

- [ ] **Step 4: Run and verify GREEN**

Run:

```bash
npx vitest run tests/operations-ui.test.ts --reporter=verbose
```

Expected: all tests in the file PASS.

- [ ] **Step 5: Commit localized copy**

```bash
git add src/main.tsx tests/operations-ui.test.ts
git commit -m "Localize role-aware dashboard copy"
```

---

### Task 3: Recoverable request errors

**Files:**
- Create: `src/shared/requestError.ts`
- Create: `tests/request-error.test.ts`
- Modify: `src/main.tsx:562-585,1898-1940`

**Interfaces:**
- Produces: `requestErrorMessage(error: unknown, language: Language, fallback?: string): string`.
- Consumes: `Language` from `src/shared/i18n.ts`.

- [ ] **Step 1: Write failing request-error tests**

Create `tests/request-error.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { requestErrorMessage } from "../src/shared/requestError";

describe("request error messages", () => {
  it.each([
    "数据库连接超时，请检查 Supabase DATABASE_URL 或连接池状态",
    "(ENOTFOUND) tenant/user postgres.example not found",
    "Postgres connection terminated",
    "Failed to fetch",
    "NetworkError when attempting to fetch resource"
  ])("hides infrastructure details from Chinese users: %s", (message) => {
    expect(requestErrorMessage(new Error(message), "zh")).toBe("审核服务暂时不可用，请稍后重试。持续失败请联系管理员。");
  });

  it("returns the localized unavailable message for English users", () => {
    expect(requestErrorMessage(new Error("Failed to fetch"), "en")).toBe(
      "The review service is temporarily unavailable. Try again shortly, or contact an administrator if the issue continues."
    );
  });

  it("preserves actionable business errors", () => {
    expect(requestErrorMessage(new Error("当前状态不允许重新提交"), "zh")).toBe("当前状态不允许重新提交");
    expect(requestErrorMessage(new Error("访问口令错误"), "zh")).toBe("访问口令错误");
  });

  it("uses the provided fallback for an empty or unknown rejection", () => {
    expect(requestErrorMessage(undefined, "en", "Request failed")).toBe("Request failed");
  });
});
```

- [ ] **Step 2: Run and verify RED**

Run:

```bash
npx vitest run tests/request-error.test.ts --reporter=verbose
```

Expected: FAIL because `src/shared/requestError.ts` does not exist.

- [ ] **Step 3: Implement the pure mapping helper**

Create `src/shared/requestError.ts`:

```ts
import type { Language } from "./i18n";

const infrastructurePatterns = [
  /database_url/i,
  /supabase/i,
  /postgres/i,
  /tenant\/user/i,
  /enotfound/i,
  /database.*timeout/i,
  /数据库连接超时/i,
  /failed to fetch/i,
  /networkerror/i,
  /load failed/i
];

const unavailableCopy: Record<Language, string> = {
  zh: "审核服务暂时不可用，请稍后重试。持续失败请联系管理员。",
  en: "The review service is temporarily unavailable. Try again shortly, or contact an administrator if the issue continues."
};

export function requestErrorMessage(error: unknown, language: Language, fallback = language === "zh" ? "请求失败" : "Request failed") {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const message = raw.trim();
  if (!message) return fallback;
  if (infrastructurePatterns.some((pattern) => pattern.test(message))) return unavailableCopy[language];
  return message;
}
```

- [ ] **Step 4: Integrate the helper at both request boundaries**

In `src/main.tsx`:

1. Import `requestErrorMessage`.
2. Destructure `language` in `AccessScreen`.
3. Map `result.error` and caught fetch errors before `setError`.
4. In `api()`, catch fetch failures and map them using the active document language.
5. Map non-OK `json.error` before throwing.

Use this language helper next to `api()`:

```ts
function currentLanguage(): Language {
  return document.documentElement.lang === "en" ? "en" : "zh";
}
```

Do not modify server error responses or logging in this task.

- [ ] **Step 5: Run focused tests and verify GREEN**

Run:

```bash
npx vitest run tests/request-error.test.ts tests/session.test.ts tests/operations-ui.test.ts --reporter=verbose
```

Expected: all selected tests PASS.

- [ ] **Step 6: Commit recoverable request errors**

```bash
git add src/shared/requestError.ts src/main.tsx tests/request-error.test.ts
git commit -m "Hide infrastructure details in request errors"
```

---

### Task 4: Decision-first single-column detail

**Files:**
- Modify: `tests/operations-ui.test.ts`
- Modify: `src/styles.css:4322-4346`

**Interfaces:**
- Produces: single-column CSS contract where `.workspace.detail .review-sidebar` has `order: -1` only inside `@media (max-width: 1280px)`.

- [ ] **Step 1: Write the failing responsive-order test**

At the top of `tests/operations-ui.test.ts`, load `styles.css`, then add:

```ts
const stylesSource = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

it("places decision summary and issues before the preview in single-column detail", () => {
  expect(stylesSource).toMatch(
    /@media \(max-width: 1280px\)[\s\S]*?\.workspace\.detail \.review-sidebar \{[\s\S]*?order:\s*-1;/
  );
});
```

- [ ] **Step 2: Run and verify RED**

Run:

```bash
npx vitest run tests/operations-ui.test.ts --reporter=verbose
```

Expected: FAIL because the single-column sidebar has no `order` declaration.

- [ ] **Step 3: Add the minimal responsive rule**

Inside the final `@media (max-width: 1280px)` detail block in `src/styles.css`, add:

```css
.workspace.detail .review-sidebar {
  order: -1;
  position: static;
  max-height: none;
  overflow: visible;
}
```

Do not set `order` outside the media query. Preserve the existing wide-screen sticky sidebar.

- [ ] **Step 4: Run and verify GREEN**

Run:

```bash
npx vitest run tests/operations-ui.test.ts --reporter=verbose
```

Expected: all tests PASS.

- [ ] **Step 5: Commit responsive ordering**

```bash
git add src/styles.css tests/operations-ui.test.ts
git commit -m "Prioritize review decisions on narrow screens"
```

---

### Task 5: Global keyboard focus and accessible errors

**Files:**
- Modify: `tests/operations-ui.test.ts`
- Modify: `src/main.tsx`
- Modify: `src/styles.css`

**Interfaces:**
- Produces: `InlineError({ message }: { message: string })` rendering `role="alert"`.
- Produces: a global `:focus-visible` rule for interactive elements.

- [ ] **Step 1: Write failing accessibility-contract tests**

Add to `tests/operations-ui.test.ts`:

```ts
it("renders shared errors as assertive alerts", () => {
  expect(mainSource).toContain('function InlineError({ message }: { message: string })');
  expect(mainSource).toContain('<div className="error" role="alert">{message}</div>');
  expect(mainSource).not.toContain('<div className="error">{error}</div>');
});

it("provides a visible keyboard focus ring for primary interactive elements", () => {
  expect(stylesSource).toMatch(/:where\([\s\S]*?button[\s\S]*?input[\s\S]*?select[\s\S]*?textarea[\s\S]*?\):focus-visible/);
  expect(stylesSource).toMatch(/outline:\s*2px solid var\(--focus\)/);
  expect(stylesSource).toMatch(/outline-offset:\s*2px/);
});
```

- [ ] **Step 2: Run and verify RED**

Run:

```bash
npx vitest run tests/operations-ui.test.ts --reporter=verbose
```

Expected: FAIL because the shared error component and global focus rule do not exist.

- [ ] **Step 3: Implement `InlineError` and replace key error containers**

Add near shared presentational helpers in `src/main.tsx`:

```tsx
function InlineError({ message }: { message: string }) {
  return <div className="error" role="alert">{message}</div>;
}
```

Replace error containers in `AccessScreen`, `Dashboard`, `NewTask`, `FrameSelection`, `ReviewDetail`, `VisPage`, and `SettingsPage` with `<InlineError message={...} />`. Preserve conditional rendering and exact error text.

Add `aria-live="polite"` and `aria-busy="true"` to the root of `AiReviewProgressPanel`; do not add assertive live regions around continuously changing timers.

- [ ] **Step 4: Add the global focus-visible rule**

Near the final control tokens in `src/styles.css`, add:

```css
:where(
  button,
  a[href],
  input,
  select,
  textarea,
  [tabindex]:not([tabindex="-1"])
):focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
```

Keep specialized annotation/issue focus styles; the global rule is their fallback.

- [ ] **Step 5: Run focused tests and verify GREEN**

Run:

```bash
npx vitest run tests/operations-ui.test.ts tests/i18n.test.ts --reporter=verbose
```

Expected: all selected tests PASS.

- [ ] **Step 6: Commit accessibility fixes**

```bash
git add src/main.tsx src/styles.css tests/operations-ui.test.ts
git commit -m "Improve focus and error accessibility"
```

---

### Task 6: Isolate Vitest from local worktrees

**Files:**
- Create: `tests/vite-config.test.ts`
- Modify: `vite.config.ts`

**Interfaces:**
- Produces: `test.exclude` containing Vitest defaults plus `**/.worktrees/**`.

- [ ] **Step 1: Write the failing config test**

Create `tests/vite-config.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import config from "../vite.config";

describe("Vitest workspace isolation", () => {
  it("excludes nested local worktrees without dropping default exclusions", () => {
    expect(config).not.toBeTypeOf("function");
    const exclude = typeof config === "function" ? [] : config.test?.exclude ?? [];
    expect(exclude).toContain("**/.worktrees/**");
    expect(exclude.some((pattern) => pattern.includes("node_modules"))).toBe(true);
  });
});
```

- [ ] **Step 2: Run and verify RED**

Run:

```bash
npx vitest run tests/vite-config.test.ts --reporter=verbose
```

Expected: FAIL because `test.exclude` is undefined.

- [ ] **Step 3: Preserve defaults and add the worktree exclusion**

Modify `vite.config.ts`:

```ts
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    pool: "threads",
    maxWorkers: 1,
    fileParallelism: false,
    exclude: [...configDefaults.exclude, "**/.worktrees/**"]
  },
```

- [ ] **Step 4: Run the config test and verify GREEN**

Run:

```bash
npx vitest run tests/vite-config.test.ts --reporter=verbose
```

Expected: PASS.

- [ ] **Step 5: Run the full suite and verify only the main workspace is collected**

Run:

```bash
npm test -- --reporter=dot
```

Expected: 9 main-workspace test files pass after adding the two new test files; output contains no `.worktrees/` test path.

- [ ] **Step 6: Commit test isolation**

```bash
git add vite.config.ts tests/vite-config.test.ts
git commit -m "Exclude local worktrees from Vitest"
```

---

### Task 7: Full verification and browser regression

**Files:**
- Verify only; modify earlier task files only if a regression is found and reproduced with a failing test.

**Interfaces:**
- Consumes all previous task outputs.
- Produces fresh automated and visual evidence for handoff.

- [ ] **Step 1: Run all automated tests**

```bash
npm test -- --reporter=dot
```

Expected: all main-workspace tests PASS, no `.worktrees/` collection.

- [ ] **Step 2: Run the production build**

```bash
npm run build
```

Expected: exit code 0 with a generated Vite production bundle.

- [ ] **Step 3: Run React Doctor**

```bash
npx -y react-doctor@latest . --verbose --diff
```

Expected: no new error and no score regression caused by changed React code.

- [ ] **Step 4: Start the local app without changing `.env`**

```bash
npm run dev
```

Use the existing environment as-is. Do not print, replace, regenerate, or commit `.env` values.

- [ ] **Step 5: Verify the designer flow in Chrome**

At the existing Chrome viewport:

- Log in as designer using the already available ordinary access flow.
- Confirm the designer primary queue remains owner/action based.
- Open a revision detail at 768px width and confirm summary/issues precede preview.
- Tab through login, sidebar, filters, and detail controls; confirm visible focus.

- [ ] **Step 6: Verify the operations flow in Chrome**

- Switch to operations using the ordinary role flow.
- Confirm all `needs_revision` tasks are in “业务关注”.
- Confirm “结果观察” does not repeat those tasks.
- Open a task and confirm no management/approval controls were added.

- [ ] **Step 7: Verify localized and recoverable errors**

- Confirm Chinese UI shows “参考归档”, “业务关注”, and localized descriptions.
- Exercise the error mapping through its automated tests; do not intentionally break production or change Supabase credentials.
- Confirm no ordinary UI path displays `DATABASE_URL`, Supabase tenant names, or Postgres host details.

- [ ] **Step 8: Compare before/after screenshots**

Capture the same 768×1162 operations dashboard and review detail states used in the audit. Inspect every saved screenshot with `view_image`; compare queue placement, module order, spacing, crop, borders and focus treatment against the baseline images in `audit/2026-08-05-team-decision-flow/`.

- [ ] **Step 9: Review the final diff without touching user changes**

```bash
git diff --check
git status --short
git diff -- src/main.tsx src/styles.css src/shared/reviewFlow.ts src/shared/requestError.ts vite.config.ts tests/workflow-and-filters.test.ts tests/request-error.test.ts tests/operations-ui.test.ts tests/vite-config.test.ts
```

Confirm `server/db.ts`, `server/index.ts`, and `tests/api-storage.test.ts` remain outside implementation commits.

- [ ] **Step 10: Final implementation commit if verification required fixes**

Stage only files changed to fix a verified regression. If no fix was needed, do not create an empty commit.

---

## Plan Self-Review

- Spec coverage: role queues, single-column order, error mapping, global focus, alert semantics, copy localization, worktree exclusion, tests/build/React Doctor/browser checks are each assigned to a task.
- Scope: the plan does not add roles, permissions, workflow states, database fields, worker infrastructure or deployment.
- Type consistency: `dashboardCommandCenter(tasks, currentUser, role)` uses existing `ClientRole`; `requestErrorMessage(error, language, fallback?)` uses existing `Language`.
- Existing changes: no task modifies the three currently dirty server/test files.
- Placeholder scan: all implementation steps include exact files, commands, expected failure/pass behavior and concrete code.
