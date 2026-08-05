# UI Structure and Interaction Refresh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Recompose the EMKE Design Review frontend into a compact, decision-first dark interface that matches the four approved concepts on desktop and mobile without changing server behavior.

**Architecture:** Keep the current React + Vite single-page application and existing request/state ownership. Add small pure display helpers in `src/shared`, introduce focused local React components in `src/main.tsx`, and consolidate the final visual rules in the existing stylesheet so the current cascade is not expanded into another override file. Each task starts with a focused Vitest contract or pure-function test and ends with a browser-visible, independently reviewable result.

**Tech Stack:** React 19, TypeScript 5.8, Vite 8, Vitest 4, CSS, Lucide React

## Global Constraints

- Preserve the true-black and charcoal visual identity and restrained purple-blue brand accent.
- Use bright blue only for primary actions and semantic green, amber, and red for status.
- Page title `24/32px`; section title `18/26px`; row title `15/22px`; body `14/22px`; UI label `13/18px`; metadata no smaller than `12/18px`.
- Use the `4, 8, 12, 16, 24, 32px` spacing scale and 36–40px desktop controls; mobile tap targets must be at least 40–44px.
- Do not add gradients, glows, glass effects, decorative badges, marketing copy, fake analytics, generated raster UI, or a new card grid.
- Do not change API contracts, permissions, the review state machine, database schema, AI provider behavior, or production configuration.
- Keep exact repository copy and translations; generated concept text is not authoritative.
- Do not modify, stage, revert, or commit the existing changes in `server/db.ts`, `server/index.ts`, or `tests/api-storage.test.ts`, or the untracked tool/audit directories.
- Do not add dependencies.
- Use the approved concepts recorded in `docs/superpowers/specs/2026-08-05-ui-structure-interaction-refresh-design.md` as the visual source of truth.

---

## File Map

- `src/main.tsx`: role-aware shell, dashboard composition, task ledger, new-task sections, review decision strip, issue-to-canvas interaction, disclosures, and VIS reading view.
- `src/styles.css`: shared tokens, typography, layout, component states, responsive rules, and reduced-motion behavior. Remove or replace conflicting rules in the touched selector groups instead of adding duplicate selectors at the end.
- `src/shared/reviewFlow.ts`: role-aware dashboard grouping, issue severity sorting, and issue-to-frame resolution helpers.
- `src/shared/uploads.ts`: per-file upload partitioning that retains valid files when another file is rejected.
- `src/shared/visDisplay.ts`: pure VIS section query and selection helpers.
- `tests/ui-refresh.test.ts`: source/CSS contracts for the approved structure, typography, accessibility, and responsive ordering.
- `tests/workflow-and-filters.test.ts`: role-aware queue, issue ordering/frame targeting, and upload partition behavior.
- `tests/vis-display.test.ts`: VIS search and selection behavior.

---

### Task 1: Design tokens and role-aware application shell

**Files:**
- Create: `tests/ui-refresh.test.ts`
- Modify: `src/main.tsx:608-647`
- Modify: `src/styles.css:1-420,1263-1530,4347-4390`

**Interfaces:**
- Consumes: `Session.role`, `ReviewAppView`, `LanguageSwitcher`, and existing `onView`, `onSwitchRole`, and `onLogout` callbacks.
- Produces: `Shell` with administrator-only settings navigation, `.mobile-app-bar`, and shared typography/spacing tokens used by later tasks.

- [ ] **Step 1: Write the failing shell and token contract tests**

Create `tests/ui-refresh.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const mainSource = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
const stylesSource = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

describe("approved UI refresh contracts", () => {
  it("hides system settings from ordinary roles and renders a mobile app bar", () => {
    const shell = mainSource.slice(mainSource.indexOf("function Shell"), mainSource.indexOf("function LanguageSwitcher"));
    expect(shell).toContain('session.role === "管理员"');
    expect(shell).toContain('className="mobile-app-bar"');
    expect(shell).toContain('aria-label={t("Account and language")}');
  });

  it("defines the approved type and spacing tokens", () => {
    expect(stylesSource).toContain("--type-page: 24px");
    expect(stylesSource).toContain("--type-body: 14px");
    expect(stylesSource).toContain("--type-meta: 12px");
    expect(stylesSource).toContain("--space-6: 24px");
    expect(stylesSource).toMatch(/\.mobile-app-bar\s*\{/);
  });
});
```

- [ ] **Step 2: Run the focused test and verify RED**

Run:

```bash
npx vitest run tests/ui-refresh.test.ts --reporter=verbose
```

Expected: FAIL because the mobile bar, role guard, and approved tokens do not exist.

- [ ] **Step 3: Implement the shell and foundational tokens**

In `Shell`, render settings only for administrators and add one mobile header before the desktop sidebar:

```tsx
<header className="mobile-app-bar">
  <button className="mobile-brand" type="button" onClick={() => onView("dashboard")}>
    <span className="brand-mark"><Gauge size={17} /></span>
    <strong>EMKE Review</strong>
  </button>
  <div className="mobile-account" aria-label={t("Account and language")}>
    <LanguageSwitcher />
    <button type="button" onClick={onSwitchRole} aria-label={t("Switch role")}>
      <span className="avatar">{avatarText(session.name)}</span>
    </button>
  </div>
</header>
```

Replace the unconditional settings button with:

```tsx
{session.role === "管理员" ? (
  <button className={`sidebar-link ${view === "settings" ? "active" : ""}`} type="button" onClick={() => onView("settings")}>
    <Settings size={16} /> {t("Settings")}
  </button>
) : null}
```

At the existing root token block, add exact scale tokens and apply them to headings, body text, metadata, controls, sidebar labels, and focus rings:

```css
--type-page: 24px;
--type-section: 18px;
--type-row: 15px;
--type-body: 14px;
--type-label: 13px;
--type-meta: 12px;
--line-page: 32px;
--line-section: 26px;
--line-row: 22px;
--line-body: 22px;
--line-ui: 18px;
--space-1: 4px;
--space-2: 8px;
--space-3: 12px;
--space-4: 16px;
--space-6: 24px;
--space-8: 32px;
```

Desktop keeps the 208px sidebar. Under `@media (max-width: 760px)`, hide `.sidebar`, show `.mobile-app-bar`, and set `.app-main { padding-top: 64px; }`.

- [ ] **Step 4: Run the test and existing UI contracts**

Run:

```bash
npx vitest run tests/ui-refresh.test.ts tests/operations-ui.test.ts --reporter=verbose
```

Expected: PASS. Update the old non-admin settings test to assert hidden navigation while retaining the guarded `SettingsPage` route as a defensive fallback.

- [ ] **Step 5: Commit the shell foundation**

```bash
git add src/main.tsx src/styles.css tests/ui-refresh.test.ts tests/operations-ui.test.ts
git commit --no-gpg-sign -m "Refresh application shell and typography"
```

---

### Task 2: Compact role-aware dashboard

**Files:**
- Modify: `src/shared/reviewFlow.ts:52-100`
- Modify: `src/main.tsx:649-889`
- Modify: `src/styles.css:3952-4175,4384-4560`
- Modify: `tests/workflow-and-filters.test.ts:450-505`
- Modify: `tests/ui-refresh.test.ts`

**Interfaces:**
- Consumes: `dashboardCommandCenter(tasks, currentUser, role)` and existing `Task`, `TaskFilters`, and `TaskCard` data.
- Produces: `StatusSummary`, `CompactTaskGroup`, and `TaskLedger`; `dashboardCommandCenter<T>(tasks, currentUser, role?: ClientRole)` returns role-correct primary, live, revision, and reference groups.

- [ ] **Step 1: Add failing queue and dashboard-structure tests**

Add to `tests/workflow-and-filters.test.ts`:

```ts
it("puts every revision task into the operations primary queue without duplicate revision-watch rows", () => {
  const tasks = [
    { ...baseTask, id: "mine", submitterId: "EMKE-Hale" },
    { ...baseTask, id: "other", submitterId: "Other" }
  ] as any[];
  const result = dashboardCommandCenter(tasks, { currentUserId: "Ops", currentUserName: "Ops" }, "运营");
  expect(result.primaryAction.map((task) => task.id)).toEqual(["mine", "other"]);
  expect(result.revisionRisk).toEqual([]);
});
```

Add to `tests/ui-refresh.test.ts`:

```ts
it("uses one dominant task queue, compact secondary groups, and a ledger", () => {
  expect(mainSource).toContain("function StatusSummary");
  expect(mainSource).toContain("function CompactTaskGroup");
  expect(mainSource).toContain("function TaskLedger");
  expect(mainSource).toContain('className="dashboard-primary-grid"');
  expect(mainSource).not.toContain('className="command-metrics"');
});
```

- [ ] **Step 2: Verify RED**

Run:

```bash
npx vitest run tests/workflow-and-filters.test.ts tests/ui-refresh.test.ts --reporter=verbose
```

Expected: FAIL because the helper has no role parameter and the new dashboard components are absent.

- [ ] **Step 3: Implement role-aware grouping and dashboard components**

Change the helper signature and grouping:

```ts
export function dashboardCommandCenter<T extends ReviewFlowTask>(
  tasks: T[],
  currentUser: ReviewFlowUser,
  role: ClientRole = "设计师"
) {
  const needsRevision = tasks.filter((task) => task.status === "needs_revision");
  const privileged = role === "运营" || role === "管理员";
  const primaryAction = tasks.filter((task) => {
    if (task.status === "needs_revision") return privileged || isCurrentUserTask(task, currentUser);
    if (role === "运营") return false;
    return actionStatuses.has(task.status ?? "");
  });
  const revisionRisk = privileged ? [] : needsRevision.filter((task) => !isCurrentUserTask(task, currentUser));
```

Pass `session.role` from `Dashboard`. Replace the four large cards with `StatusSummary`, place `TaskLanePanel` in `.dashboard-primary-grid`, render empty/secondary groups with native disclosure semantics, and render the complete browse surface through `TaskLedger`:

```tsx
function CompactTaskGroup({ title, tasks, onOpen }: { title: string; tasks: Task[]; onOpen: (id: string) => void }) {
  return (
    <details className="compact-task-group" open={tasks.length > 0}>
      <summary><span>{title}</span><strong>{tasks.length}</strong><ChevronDown size={16} /></summary>
      {tasks.length > 0 ? <div>{tasks.map((task) => <TaskCard key={task.id} task={task} onOpen={onOpen} compact />)}</div> : null}
    </details>
  );
}
```

`TaskLedger` must use `role="table"`, a desktop header row, and the existing task rows with title, type, submitter, score, status, time, and action. On mobile, hide the header and allow each row to wrap into labeled values without creating tile cards.

- [ ] **Step 4: Run focused and full tests**

Run:

```bash
npx vitest run tests/workflow-and-filters.test.ts tests/ui-refresh.test.ts --reporter=verbose
npm test
```

Expected: all tests PASS; `Dashboard` contains no large empty panel for zero-count secondary groups.

- [ ] **Step 5: Commit the dashboard refresh**

```bash
git add src/shared/reviewFlow.ts src/main.tsx src/styles.css tests/workflow-and-filters.test.ts tests/ui-refresh.test.ts
git commit --no-gpg-sign -m "Recompose the review dashboard"
```

---

### Task 3: Single-page new-task flow with recoverable upload validation

**Files:**
- Modify: `src/shared/uploads.ts`
- Modify: `src/main.tsx:890-1028`
- Modify: `src/styles.css:602-716,2376-2528,3858-3890`
- Modify: `tests/workflow-and-filters.test.ts:555-575`
- Modify: `tests/ui-refresh.test.ts`

**Interfaces:**
- Consumes: `UploadedImageDraft`, existing file constraints, `readImageDraft`, session identity, and current create endpoints.
- Produces: `partitionImageFiles<T>(files, options): { accepted: T[]; rejected: Array<{ file: T; reason: string }> }`, plus `FormSection`, upload feedback, submission summary, and disabled-reason UI.

- [ ] **Step 1: Write failing partition and form-structure tests**

Add to `tests/workflow-and-filters.test.ts`:

```ts
it("keeps valid upload files when another file is rejected", () => {
  const result = partitionImageFiles(
    [
      { name: "hero.png", type: "image/png", size: 1024 },
      { name: "motion.gif", type: "image/gif", size: 1024 }
    ],
    { currentCount: 0, maxCount: 9 }
  );
  expect(result.accepted.map((file) => file.name)).toEqual(["hero.png"]);
  expect(result.rejected).toEqual([{ file: expect.objectContaining({ name: "motion.gif" }), reason: "仅支持 PNG、JPG、WebP 图片" }]);
});
```

Import `partitionImageFiles` from `src/shared/uploads`. Add to `tests/ui-refresh.test.ts`:

```ts
it("renders the approved three-section task form and a disabled reason", () => {
  const task = mainSource.slice(mainSource.indexOf("function NewTask"), mainSource.indexOf("function FrameSelection"));
  expect(task).toContain('className="form-section basic-information"');
  expect(task).toContain('className="form-section review-assets"');
  expect(task).toContain('className="submission-summary"');
  expect(task).toContain('aria-describedby="new-task-submit-reason"');
});
```

- [ ] **Step 2: Verify RED**

Run:

```bash
npx vitest run tests/workflow-and-filters.test.ts tests/ui-refresh.test.ts --reporter=verbose
```

Expected: FAIL because partitioning and the approved form sections are absent.

- [ ] **Step 3: Implement partitioning and restructure the form**

In `uploads.ts`, retain `validateImageFiles` for existing callers and add:

```ts
export function partitionImageFiles<T extends ImageFileLike>(files: T[], options: ImageValidationOptions) {
  const accepted: T[] = [];
  const rejected: Array<{ file: T; reason: string }> = [];
  for (const file of files) {
    try {
      validateImageFiles([file], { ...options, currentCount: options.currentCount + accepted.length });
      accepted.push(file);
    } catch (error) {
      rejected.push({ file, reason: error instanceof Error ? error.message : "图片校验失败" });
    }
  }
  return { accepted, rejected };
}
```

In `NewTask`, keep `uploadErrors` state keyed by file name, read accepted files, and render rejected items without discarding accepted drafts. Recompose the form into three open sections and compute one exact submit reason:

```ts
const submitReason = !form.title.trim()
  ? t("Enter a task name to continue")
  : sourceMode === "upload" && images.length === 0
    ? t("Upload at least one valid image to continue")
    : sourceMode === "figma" && !form.figmaUrl.trim()
      ? t("Enter a Figma link to continue")
      : "";
```

Render the summary using existing values and connect the button with `aria-describedby="new-task-submit-reason"`. Preserve all current endpoints and request bodies.

- [ ] **Step 4: Run tests and build**

Run:

```bash
npx vitest run tests/workflow-and-filters.test.ts tests/ui-refresh.test.ts --reporter=verbose
npm run build
```

Expected: PASS. The build produces `dist` without TypeScript errors.

- [ ] **Step 5: Commit the new-task flow**

```bash
git add src/shared/uploads.ts src/main.tsx src/styles.css tests/workflow-and-filters.test.ts tests/ui-refresh.test.ts
git commit --no-gpg-sign -m "Clarify new review task creation"
```

---

### Task 4: Decision-first review header and action hierarchy

**Files:**
- Modify: `src/main.tsx:1285-1400`
- Modify: `src/styles.css:758-930,4177-4320,4622-4780`
- Modify: `tests/ui-refresh.test.ts`

**Interfaces:**
- Consumes: current `ReviewDetail` permissions, status, result, issues, upload ref, and workflow callbacks.
- Produces: `DecisionStrip` and `WorkflowOverflowMenu`; the main workflow action is visible in the decision strip, while withdraw, void, and refresh are grouped under `More`.

- [ ] **Step 1: Write failing decision hierarchy tests**

Add:

```ts
it("places the decision strip before evidence and isolates destructive actions", () => {
  const detail = mainSource.slice(mainSource.indexOf("function ReviewDetail"), mainSource.indexOf("function ReviewFlowRail"));
  expect(detail).toContain("function DecisionStrip");
  expect(detail.indexOf("<DecisionStrip")).toBeLessThan(detail.indexOf('className="review-layout"'));
  expect(detail).toContain('className="workflow-overflow"');
  expect(detail).toMatch(/workflow-overflow[\s\S]*?withdrawTask[\s\S]*?deleteTask/);
});
```

- [ ] **Step 2: Verify RED**

Run:

```bash
npx vitest run tests/ui-refresh.test.ts --reporter=verbose
```

Expected: FAIL because workflow actions still sit below the image and destructive actions are inline.

- [ ] **Step 3: Implement `DecisionStrip` and the overflow disclosure**

Extract the current primary action branches into a `primaryAction` React node and pass it to:

```tsx
<DecisionStrip
  status={detailData.task.status}
  score={result?.totalScore}
  mustFixCount={issues.filter((issue) => issue.mustFix).length}
  round={currentRound}
  primaryAction={primaryAction}
  overflow={(
    <details className="workflow-overflow">
      <summary>{t("More")}<MoreHorizontal size={16} /></summary>
      <div role="menu">
        <button type="button" onClick={reload}><RefreshCw size={16} />{t("Refresh")}</button>
        {canWithdraw ? <button type="button" onClick={withdrawTask}><Undo2 size={16} />{t("Withdraw")}</button> : null}
        {canDelete ? <button className="danger" type="button" onClick={deleteTask}><Trash2 size={16} />{t("Void")}</button> : null}
      </div>
    </details>
  )}
/>
```

Place it immediately after `ReviewFlowRail`. Remove `workflowActions` from `.preview-panel`. Keep the existing confirmation prompts and permission conditions unchanged.

- [ ] **Step 4: Run the focused test and build**

```bash
npx vitest run tests/ui-refresh.test.ts tests/operations-ui.test.ts --reporter=verbose
npm run build
```

Expected: PASS, with no duplicate primary or destructive action in the rendered source.

- [ ] **Step 5: Commit the decision hierarchy**

```bash
git add src/main.tsx src/styles.css tests/ui-refresh.test.ts
git commit --no-gpg-sign -m "Prioritize review decisions and actions"
```

---

### Task 5: Severity-first issue checklist linked to canvas evidence

**Files:**
- Modify: `src/shared/reviewFlow.ts`
- Modify: `src/main.tsx:1130-1430,1509-1675`
- Modify: `src/styles.css:1032-1130,3371-3535,4561-4620`
- Modify: `tests/workflow-and-filters.test.ts`
- Modify: `tests/ui-refresh.test.ts`

**Interfaces:**
- Consumes: `Issue`, `Frame`, current filters, `activeIssueId`, and `activeFrameId`.
- Produces: `sortIssuesByPriority<T>(issues: T[]): T[]`, `resolveIssueFrameId(issue, frames): string | undefined`, an explicit `Locate on canvas` action, and selected annotation focus.

- [ ] **Step 1: Write failing pure-helper and UI tests**

Add:

```ts
it("orders must-fix and severe issues first without mutating input", () => {
  const input = [
    { id: "minor", severity: "轻微", mustFix: false },
    { id: "severe", severity: "严重", mustFix: true },
    { id: "medium", severity: "中等", mustFix: true }
  ];
  expect(sortIssuesByPriority(input).map((issue) => issue.id)).toEqual(["severe", "medium", "minor"]);
  expect(input.map((issue) => issue.id)).toEqual(["minor", "severe", "medium"]);
});

it("resolves an issue frame by exact frame name", () => {
  expect(resolveIssueFrameId({ frameName: "Hero" }, [{ id: "frame-1", frameName: "Hero" }])).toBe("frame-1");
});
```

Add imports from `src/shared/reviewFlow`. In `tests/ui-refresh.test.ts`, assert `IssueCard` receives `onLocate`, renders `t("Locate on canvas")`, and `AnnotationBox` renders `data-issue-id={issue.id}`.

- [ ] **Step 2: Verify RED**

```bash
npx vitest run tests/workflow-and-filters.test.ts tests/ui-refresh.test.ts --reporter=verbose
```

Expected: FAIL because the helpers and locate action do not exist.

- [ ] **Step 3: Implement issue ordering and canvas targeting**

In `reviewFlow.ts`:

```ts
const issueSeverityRank: Record<string, number> = { 严重: 0, 中等: 1, 轻微: 2, 建议: 3 };

export function sortIssuesByPriority<T extends { severity?: string; mustFix?: boolean }>(issues: T[]): T[] {
  return issues
    .map((issue, index) => ({ issue, index }))
    .sort((a, b) => Number(Boolean(b.issue.mustFix)) - Number(Boolean(a.issue.mustFix))
      || (issueSeverityRank[a.issue.severity ?? ""] ?? 9) - (issueSeverityRank[b.issue.severity ?? ""] ?? 9)
      || a.index - b.index)
    .map(({ issue }) => issue);
}

export function resolveIssueFrameId(
  issue: { frameName?: string },
  frames: Array<{ id: string; frameName: string }>
) {
  return frames.find((frame) => frame.frameName === issue.frameName)?.id;
}
```

Sort after filtering. Implement one `locateIssue(issue)` callback that sets the active issue, switches the frame when needed, and on the next animation frame focuses and scrolls the matching `[data-issue-id]` annotation into view. Pass it to both row selection and a visible locate button. Add `data-issue-id={issue.id}` to annotation controls and keep annotation numbers derived from the visible frame.

- [ ] **Step 4: Run tests and verify build**

```bash
npx vitest run tests/workflow-and-filters.test.ts tests/ui-refresh.test.ts --reporter=verbose
npm run build
```

Expected: PASS. Selecting an issue from another frame changes the frame before focusing its annotation.

- [ ] **Step 5: Commit linked evidence interaction**

```bash
git add src/shared/reviewFlow.ts src/main.tsx src/styles.css tests/workflow-and-filters.test.ts tests/ui-refresh.test.ts
git commit --no-gpg-sign -m "Link review issues to canvas evidence"
```

---

### Task 6: Collapsible audit information and mobile reading order

**Files:**
- Modify: `src/main.tsx:1400-1507`
- Modify: `src/styles.css:4177-4320,4740-4860`
- Modify: `tests/ui-refresh.test.ts`

**Interfaces:**
- Consumes: `ScorePanel`, operations reviews/form, logs, and existing result data.
- Produces: `AuditDisclosure` with native disclosure semantics and DOM order `decision -> issue checklist -> evidence -> audit` at mobile widths.

- [ ] **Step 1: Write failing disclosure and responsive-order tests**

Add:

```ts
it("groups secondary review evidence into accessible audit disclosures", () => {
  const detail = mainSource.slice(mainSource.indexOf("function ReviewDetail"), mainSource.indexOf("function ReviewFlowRail"));
  expect(detail).toContain("function AuditDisclosure");
  expect(detail).toContain('className="review-issues-region"');
  expect(detail).toContain('className="review-evidence-region"');
  expect(detail).toContain('className="review-audit-region"');
  expect(stylesSource).toMatch(/@media \(max-width: 760px\)[\s\S]*?\.review-issues-region[\s\S]*?order:\s*2/);
  expect(stylesSource).toMatch(/@media \(max-width: 760px\)[\s\S]*?\.review-evidence-region[\s\S]*?order:\s*3/);
});
```

- [ ] **Step 2: Verify RED**

```bash
npx vitest run tests/ui-refresh.test.ts --reporter=verbose
```

Expected: FAIL because the audit sections are always expanded and mobile ordering is expressed through legacy selectors.

- [ ] **Step 3: Implement disclosures and explicit layout regions**

Use native details/summary:

```tsx
function AuditDisclosure({ title, count, children, defaultOpen = false }: { title: string; count?: number; children: React.ReactNode; defaultOpen?: boolean }) {
  return (
    <details className="audit-disclosure" open={defaultOpen}>
      <summary><span>{title}</span>{typeof count === "number" ? <strong>{count}</strong> : null}<ChevronDown size={16} /></summary>
      <div className="audit-disclosure-body">{children}</div>
    </details>
  );
}
```

Wrap dimension scoring, operations context, and history separately inside `.review-audit-region`. Use `.review-issues-region` and `.review-evidence-region` for the checklist and canvas. At desktop, use the approved 7:5 grid. At `max-width: 760px`, make the review surface one column and set explicit orders 2, 3, and 4 after the decision strip; add bottom padding for the sticky primary action.

- [ ] **Step 4: Run tests and build**

```bash
npx vitest run tests/ui-refresh.test.ts tests/operations-ui.test.ts --reporter=verbose
npm run build
```

Expected: PASS. Disclosures expose keyboard-operable summaries and the mobile DOM/visual order matches the accepted concept.

- [ ] **Step 5: Commit audit and responsive detail layout**

```bash
git add src/main.tsx src/styles.css tests/ui-refresh.test.ts
git commit --no-gpg-sign -m "Collapse review audit details responsively"
```

---

### Task 7: Searchable VIS source reader

**Files:**
- Create: `src/shared/visDisplay.ts`
- Create: `tests/vis-display.test.ts`
- Modify: `src/main.tsx:1678-1747`
- Modify: `src/styles.css:1133-1205,1983-2028,4860-4925`
- Modify: `tests/operations-ui.test.ts`

**Interfaces:**
- Consumes: `data.sections`, `data.content`, existing administrator upload permissions, and exact current VIS data.
- Produces: `filterVisSections<T>(sections, query): T[]`, searchable section navigation, selected rule detail, and an on-demand full Markdown disclosure.

- [ ] **Step 1: Write failing VIS helper and UI tests**

Create `tests/vis-display.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { filterVisSections } from "../src/shared/visDisplay";

const sections = [
  { id: "logo", title: "Logo 使用", ruleType: "品牌", content: "保持安全间距" },
  { id: "type", title: "字体规范", ruleType: "排版", content: "正文行高" }
];

describe("VIS display", () => {
  it("searches title, type, and content case-insensitively", () => {
    expect(filterVisSections(sections, "排版").map((section) => section.id)).toEqual(["type"]);
    expect(filterVisSections(sections, "安全间距").map((section) => section.id)).toEqual(["logo"]);
    expect(filterVisSections(sections, "")).toEqual(sections);
  });
});
```

Update `tests/operations-ui.test.ts` so read-only users are expected to receive searchable section navigation plus a closed full-source disclosure, while upload/edit controls remain administrator-only.

- [ ] **Step 2: Verify RED**

```bash
npx vitest run tests/vis-display.test.ts tests/operations-ui.test.ts --reporter=verbose
```

Expected: FAIL because `visDisplay.ts` and the reader layout are absent.

- [ ] **Step 3: Implement the helper and VIS reader**

```ts
export type VisDisplaySection = { id: string; title?: string; ruleType?: string; content?: string };

export function filterVisSections<T extends VisDisplaySection>(sections: T[], query: string): T[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return sections;
  return sections.filter((section) => [section.title, section.ruleType, section.content]
    .some((value) => String(value ?? "").toLocaleLowerCase().includes(needle)));
}
```

In `VisPage`, add `query` and `selectedSectionId` state, render a search input and section navigation in the left column, the selected section content in the main column, and:

```tsx
<details className="vis-full-source">
  <summary>{t("View complete source")}</summary>
  <pre>{data?.content ?? t("VIS source is loading...")}</pre>
</details>
```

Keep the administrator upload/editor in a separate disclosure above the reader. Do not duplicate every section as cards below the full Markdown.

- [ ] **Step 4: Run VIS tests and build**

```bash
npx vitest run tests/vis-display.test.ts tests/operations-ui.test.ts --reporter=verbose
npm run build
```

Expected: PASS. Search selects only matching sections and the complete Markdown is collapsed by default.

- [ ] **Step 5: Commit the VIS reader**

```bash
git add src/shared/visDisplay.ts src/main.tsx src/styles.css tests/vis-display.test.ts tests/operations-ui.test.ts
git commit --no-gpg-sign -m "Make the VIS source easier to scan"
```

---

### Task 8: Accessibility, motion, and visual verification

**Files:**
- Modify: `src/main.tsx` only for defects discovered during QA
- Modify: `src/styles.css` only for defects discovered during QA
- Modify: `tests/ui-refresh.test.ts`
- Create: `audit/2026-08-05-ui-structure-refresh/fidelity-ledger.md`
- Create: `audit/2026-08-05-ui-structure-refresh/dashboard-desktop.png`
- Create: `audit/2026-08-05-ui-structure-refresh/review-detail-desktop.png`
- Create: `audit/2026-08-05-ui-structure-refresh/new-task-desktop.png`
- Create: `audit/2026-08-05-ui-structure-refresh/review-detail-mobile.png`

**Interfaces:**
- Consumes: completed Tasks 1–7 and the four accepted concept images.
- Produces: passing full tests/build, browser-verified core interactions, desktop/mobile screenshots, and an eight-point fidelity ledger with no unresolved material mismatch.

- [ ] **Step 1: Add final accessibility and motion contract tests**

Add:

```ts
it("provides global focus and reduced-motion behavior", () => {
  expect(stylesSource).toMatch(/:focus-visible\s*\{/);
  expect(stylesSource).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
  expect(stylesSource).toMatch(/min-height:\s*44px/);
});

it("uses live feedback for asynchronous task creation and review errors", () => {
  expect(mainSource).toContain('role="alert"');
  expect(mainSource).toContain('aria-live="polite"');
  expect(mainSource).toContain("aria-busy");
});
```

- [ ] **Step 2: Run the complete automated verification**

```bash
npm test
npm run build
```

Expected: all Vitest files PASS and Vite builds successfully. Fix only regressions caused by this plan; preserve unrelated worktree changes.

- [ ] **Step 3: Run the app and verify core workflows in Browser/IAB**

Run:

```bash
npm run dev
```

Use Browser/IAB first at `http://localhost:5173`. Verify at 1440x960 and approximately 390x844:

1. Designer shell has no settings entry; administrator shell does.
2. Dashboard filter, compact disclosure, task row, and create action work.
3. New-task source switch, accepted/rejected upload feedback, summary, and disabled reason work.
4. Review issue selection changes the selected row, frame when needed, and canvas annotation.
5. Review audit disclosures and overflow actions are keyboard operable.
6. VIS search, selected section, full-source disclosure, and administrator editor permission work.

Use Playwright only if Browser/IAB is unavailable or unreliable, and record the reason in the ledger.

- [ ] **Step 4: Capture screenshots and write the fidelity ledger**

Capture the four named screenshots at the concept viewports. Use `view_image` on each accepted concept and each corresponding implementation screenshot in the same QA pass. Write `fidelity-ledger.md` with rows for:

```markdown
| Comparison point | Concept evidence | Render evidence | Resolution |
| --- | --- | --- | --- |
| Copy and navigation | Exact code-native labels; ordinary settings hidden | Screenshot and DOM check | Match |
| First-viewport hierarchy | Compact metrics and dominant next-action queue | Dashboard screenshot | Match |
| Typography | 24/32, 18/26, 15/22, 14/22, 13/18, 12/18 | Computed styles | Match |
| Palette and borders | True black, charcoal, blue primary, semantic states | Screenshot and computed colors | Match |
| Container and spacing | Open sections; no large empty panels | Desktop screenshots | Match |
| Review action hierarchy | Decision strip before evidence; destructive actions in More | Detail screenshot and interaction | Match |
| Evidence linkage | Selected issue and annotation share state | Interaction and screenshot | Match |
| Mobile order | Decision, issues, evidence, audit, sticky action | 390x844 screenshot | Match |
```

If any row is not `Match`, repair the implementation and recapture before continuing. Run an above-the-fold copy diff against the existing repository labels and list any intentional difference; the expected result is no unapproved copy difference.

- [ ] **Step 5: Run React Doctor and final verification**

Follow the repository `react-doctor` skill, apply only in-scope findings, then run:

```bash
npm test
npm run build
git diff --check
git status --short
```

Expected: tests and build PASS; no whitespace errors; only intended frontend, tests, plan, spec, and new audit artifacts are part of this work.

- [ ] **Step 6: Commit final verified UI**

```bash
git add src/main.tsx src/styles.css tests/ui-refresh.test.ts audit/2026-08-05-ui-structure-refresh
git commit --no-gpg-sign -m "Verify responsive UI structure refresh"
```

Do not stage the pre-existing backend, test, tool, or unrelated audit changes.
