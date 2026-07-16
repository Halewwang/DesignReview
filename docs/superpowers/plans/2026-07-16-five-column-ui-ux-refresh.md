# Five-Column UI/UX Refresh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the shared sidebar, dashboard, and review detail around one five-column desktop grid, complete the visible Chinese copy, and verify the local UI without changing workflow behavior or deploying.

**Architecture:** Keep the existing React 19/Vite SPA and centralized `src/main.tsx`/`src/styles.css` structure. Add one reusable five-column layout class and scoped dashboard/detail placement rules, while preserving the existing request, permission, navigation, and state helpers. Use source-contract Vitest tests for the current monolithic UI, workflow unit tests for the new reference metric, then close with rendered browser geometry checks.

**Tech Stack:** React 19, TypeScript 5.8, Vite 8, Vitest 4, CSS Grid, lucide-react, React Doctor, Codex in-app Browser.

## Global Constraints

- Work locally only; do not deploy or push production changes.
- Preserve all API paths, task states, role guards, `emke-navigation:v1`, and `normalizeStoredReviewNavigation()` behavior.
- Reuse the installed `lucide-react` package; add no UI or icon dependency.
- Desktop main content uses five equal columns with a 12px gap; every primary module starts and ends on those column lines.
- The sidebar is outside the five-column count.
- The Chinese UI must render `Reference archive` as `参考归档`.
- Icons supplement text and accessible names; they never replace them.
- At widths below 980px, the detail page becomes a single-column reading flow with no horizontal overflow.
- Preserve unrelated untracked directories: `.agents/`, `.claude/`, `.kiro/`, `.trae/`, and `.windsurf/`.

## File Map

- `src/shared/reviewFlow.ts`: expose the existing reference collection count as `metrics.reference`.
- `src/main.tsx`: visible copy, Lucide imports, sidebar structure, dashboard markup, detail placement, and score/action composition.
- `src/styles.css`: scoped five-column grid, compact dashboard density, sidebar control system, detail placement, and responsive fallbacks.
- `tests/workflow-and-filters.test.ts`: unit coverage for the new reference metric while preserving existing lane semantics.
- `tests/ui-layout.test.ts`: focused source contracts for sidebar icons, visible translations, five-column markup, workflow action placement, and responsive CSS.

---

### Task 1: Lock The Reference Metric And Visible Copy

**Files:**
- Modify: `src/shared/reviewFlow.ts:63-86`
- Modify: `src/main.tsx:140-340`
- Modify: `tests/workflow-and-filters.test.ts:456-490`
- Create: `tests/ui-layout.test.ts`

**Interfaces:**
- Consumes: `dashboardCommandCenter<T>(tasks, currentUser)` and the existing `uiCopy` record.
- Produces: `commandCenter.metrics.reference: number` and Chinese entries for `Reference archive`, `Language`, and `Menu`.

- [ ] **Step 1: Write the failing workflow and copy tests**

Add `reference: 2` to the existing `commandCenter.metrics` assertion in `tests/workflow-and-filters.test.ts`:

```ts
expect(commandCenter.metrics).toMatchObject({
  total: 7,
  primaryAction: 3,
  liveReview: 1,
  revisionRisk: 1,
  reference: 2,
  approved: 1,
  exceptions: 1,
  averageScore: 82
});
```

Create `tests/ui-layout.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const mainSource = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
const stylesSource = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

describe("five-column UI copy", () => {
  it("provides complete Chinese labels for the refreshed surfaces", () => {
    expect(mainSource).toContain('"Reference archive": "参考归档"');
    expect(mainSource).toContain('"Language": "语言"');
    expect(mainSource).toContain('"Menu": "菜单"');
  });
});

export { mainSource, stylesSource };
```

- [ ] **Step 2: Run the focused tests and verify RED**

Run:

```bash
npx vitest run tests/workflow-and-filters.test.ts tests/ui-layout.test.ts --pool=forks --maxWorkers=1 --fileParallelism=false
```

Expected: FAIL because `metrics.reference` and the three exact Chinese copy entries do not exist.

- [ ] **Step 3: Add the reference metric and translations**

In `dashboardCommandCenter()`, add the reference metric next to the other lane counts:

```ts
metrics: {
  total: tasks.length,
  primaryAction: primaryAction.length,
  liveReview: liveReview.length,
  revisionRisk: revisionRisk.length,
  reference: reference.length,
  approved: tasks.filter((task) => task.status === "approved").length,
  exceptions: tasks.filter((task) => task.status === "figma_read_failed" || task.status === "ai_review_failed").length,
  averageScore: Number.isFinite(averageScore) ? averageScore : 0
}
```

In `uiCopy.zh`, set these exact values:

```ts
"Menu": "菜单",
"Language": "语言",
"Reference archive": "参考归档",
```

- [ ] **Step 4: Re-run the focused tests and verify GREEN**

Run the command from Step 2.

Expected: PASS with no changed workflow expectations beyond `metrics.reference`.

- [ ] **Step 5: Commit the metric and copy contract**

```bash
git add src/shared/reviewFlow.ts src/main.tsx tests/workflow-and-filters.test.ts tests/ui-layout.test.ts
git commit -m "Add reference metric and UI copy"
```

---

### Task 2: Unify The Sidebar Account Controls

**Files:**
- Modify: `src/main.tsx:1-18,608-647`
- Modify: `src/styles.css:333-390,1467-1515`
- Modify: `tests/ui-layout.test.ts`

**Interfaces:**
- Consumes: `Shell`, `LanguageSwitcher`, `useI18n()`, `onView`, `onSwitchRole`, and `onLogout`.
- Produces: `.sidebar-account-block`, `.sidebar-utility-row`, `.sidebar-settings-row`, `.sidebar-session-actions`, and `.sidebar-logout` markup with visible text and Lucide icons.

- [ ] **Step 1: Add failing sidebar source contracts**

Append to `tests/ui-layout.test.ts`:

```ts
describe("sidebar account controls", () => {
  it("uses labeled Lucide icons for every account action", () => {
    expect(mainSource).toContain('import Languages from "lucide-react/dist/esm/icons/languages.mjs";');
    expect(mainSource).toContain('import LogOut from "lucide-react/dist/esm/icons/log-out.mjs";');
    expect(mainSource).toContain('import UserRoundCog from "lucide-react/dist/esm/icons/user-round-cog.mjs";');
    expect(mainSource).toMatch(/sidebar-utility-row[\s\S]*?<Languages[\s\S]*?Language/);
    expect(mainSource).toMatch(/sidebar-settings-row[\s\S]*?<Settings[\s\S]*?Settings[\s\S]*?<ChevronRight/);
    expect(mainSource).toMatch(/<UserRoundCog[\s\S]*?Switch role/);
    expect(mainSource).toMatch(/sidebar-logout[\s\S]*?<LogOut[\s\S]*?Log out/);
  });

  it("localizes the language switcher accessible name", () => {
    expect(mainSource).toContain('<div className="language-switcher" aria-label={t("Language")}>');
  });
});
```

- [ ] **Step 2: Run the sidebar contract and verify RED**

Run:

```bash
npx vitest run tests/ui-layout.test.ts --pool=forks --maxWorkers=1 --fileParallelism=false
```

Expected: FAIL on the three missing icon imports and missing refreshed class names.

- [ ] **Step 3: Implement the sidebar structure**

Add these imports beside the existing Lucide imports:

```ts
import Languages from "lucide-react/dist/esm/icons/languages.mjs";
import LogOut from "lucide-react/dist/esm/icons/log-out.mjs";
import UserRoundCog from "lucide-react/dist/esm/icons/user-round-cog.mjs";
```

Replace the current `.sidebar-footer` contents with:

```tsx
<div className="sidebar-footer sidebar-account-block">
  <div className="sidebar-user">
    <div className="avatar" title={`${label(session.role)} ${session.name}`}>{avatarText(session.name)}</div>
    <span><strong>{session.name}</strong><small>{label(session.role)}</small></span>
  </div>
  <div className="sidebar-utility-row">
    <Languages size={15} />
    <span>{t("Language")}</span>
    <LanguageSwitcher />
  </div>
  <button className={`sidebar-utility-row sidebar-settings-row ${view === "settings" ? "active" : ""}`} type="button" onClick={() => onView("settings")}>
    <Settings size={15} />
    <span>{t("Settings")}</span>
    <ChevronRight size={15} />
  </button>
  <div className="sidebar-session-actions">
    <button type="button" onClick={onSwitchRole}><UserRoundCog size={15} />{t("Switch role")}</button>
    <button className="sidebar-logout" type="button" onClick={onLogout}><LogOut size={15} />{t("Log out")}</button>
  </div>
</div>
```

Update `LanguageSwitcher()` so it reads `t` and localizes its accessible name:

```tsx
function LanguageSwitcher() {
  const { language, setLanguage, t } = useI18n();
  return (
    <div className="language-switcher" aria-label={t("Language")}>
      <button className={language === "zh" ? "active" : ""} type="button" aria-pressed={language === "zh"} onClick={() => setLanguage("zh")}>中文</button>
      <button className={language === "en" ? "active" : ""} type="button" aria-pressed={language === "en"} onClick={() => setLanguage("en")}>EN</button>
    </div>
  );
}
```

- [ ] **Step 4: Add scoped sidebar styles**

Replace the latest sidebar footer overrides with:

```css
.sidebar-account-block {
  gap: 6px;
  padding-top: 12px;
  border-top: 1px solid var(--separator);
}

.sidebar-account-block .sidebar-user {
  grid-template-columns: 34px minmax(0, 1fr);
  min-height: 48px;
  padding: 5px 8px;
  background: transparent;
  border: 0;
}

.sidebar-utility-row {
  width: 100%;
  min-height: 38px;
  display: grid;
  grid-template-columns: 15px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 0 10px;
  color: var(--muted);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  font-size: 12px;
  text-align: left;
}

.sidebar-utility-row .language-switcher {
  width: 92px;
  padding: 2px;
  border: 0;
  border-radius: 6px;
}

.sidebar-utility-row .language-switcher button {
  min-height: 26px;
  border-radius: 5px;
  font-size: 10px;
}

.sidebar-settings-row.active,
.sidebar-settings-row:hover {
  color: var(--foreground);
  background: var(--default);
}

.sidebar-session-actions {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.sidebar-session-actions button {
  min-height: 38px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 0 8px;
  border-radius: 8px;
}

.sidebar-session-actions .sidebar-logout {
  color: color-mix(in oklch, var(--danger) 78%, white);
}
```

- [ ] **Step 5: Re-run the sidebar contract and full operations UI tests**

Run:

```bash
npx vitest run tests/ui-layout.test.ts tests/operations-ui.test.ts --pool=forks --maxWorkers=1 --fileParallelism=false
```

Expected: PASS. Existing Settings permission source contracts remain intact.

- [ ] **Step 6: Commit the sidebar refresh**

```bash
git add src/main.tsx src/styles.css tests/ui-layout.test.ts
git commit -m "Unify sidebar account controls"
```

---

### Task 3: Build The Five-Column Dashboard

**Files:**
- Modify: `src/main.tsx:649-782`
- Modify: `src/styles.css:3952-4175,4361-4545`
- Modify: `tests/ui-layout.test.ts`

**Interfaces:**
- Consumes: `commandCenter.metrics.reference`, existing task lanes, `TaskFilterBar`, and the unchanged role guard `session.role !== "运营"`.
- Produces: `.five-column-grid`, `.dashboard-command-head`, `.dashboard-command-title`, `.dashboard-command-actions`, a five-cell `.command-metrics`, and grid-aligned task lanes.

- [ ] **Step 1: Add failing dashboard structure and CSS contracts**

Append:

```ts
describe("five-column dashboard", () => {
  it("uses one page heading and five compact metrics", () => {
    expect(mainSource).not.toContain("<h1>Hi,{session.name}</h1>");
    expect(mainSource).toContain('className="dashboard-command-head five-column-grid"');
    expect(mainSource).toContain('label={t("Reference archive")} value={commandCenter.metrics.reference}');
    expect(mainSource).toContain('className="command-main-grid five-column-grid"');
  });

  it("aligns dashboard modules to five equal columns", () => {
    expect(stylesSource).toMatch(/\.five-column-grid\s*{[^}]*grid-template-columns:\s*repeat\(5,\s*minmax\(0,\s*1fr\)\)/s);
    expect(stylesSource).toMatch(/\.priority-panel\s*{[^}]*grid-column:\s*1\s*\/\s*4/s);
    expect(stylesSource).toMatch(/\.pipeline-panel\s*{[^}]*grid-column:\s*4\s*\/\s*5/s);
    expect(stylesSource).toMatch(/\.secondary-workflow-stack\s*{[^}]*grid-column:\s*5\s*\/\s*6/s);
  });
});
```

- [ ] **Step 2: Run the dashboard contract and verify RED**

Run:

```bash
npx vitest run tests/ui-layout.test.ts --pool=forks --maxWorkers=1 --fileParallelism=false
```

Expected: FAIL because the greeting, four-metric layout, and independent fractional grids still exist.

- [ ] **Step 3: Merge the dashboard headers and add the fifth metric**

Replace the greeting section and `.command-topline` with:

```tsx
<section className="dashboard-command-head five-column-grid">
  <div className="dashboard-command-title">
    <h1>{t("Command center")}</h1>
    <p>{t("Track review queues, AI pre-review results, revision risks, and VIS sources.")}</p>
  </div>
  <div className="dashboard-command-actions">
    <button className="hero-button subtle" type="button" onClick={reload}><RefreshCw size={15} />{t("Refresh")}</button>
    {session.role !== "运营" && (
      <button className="hero-button primary" type="button" onClick={onNew}><UploadCloud size={16} />{t("New review task")}</button>
    )}
  </div>
</section>
```

Use this five-cell metrics block:

```tsx
<div className="command-metrics">
  <CommandMetric label={t("Decision required")} value={commandCenter.metrics.primaryAction} accent={t("Next action")} tone="action" />
  <CommandMetric label={t("Live AI review")} value={commandCenter.metrics.liveReview} accent={t("Watching")} tone="live" />
  <CommandMetric label={t("Revision risk")} value={commandCenter.metrics.revisionRisk} accent={t("Primary workflow")} tone="revision" />
  <CommandMetric label={t("Reference archive")} value={commandCenter.metrics.reference} accent={t("Reference")} tone="reference" />
  <CommandMetric label={t("Average AI score")} value={commandCenter.metrics.averageScore} accent="/100" tone="score" />
</div>
```

Add `reference` to `CommandMetric`'s tone union:

```ts
tone: "action" | "live" | "revision" | "reference" | "score";
```

Set the task grid class exactly:

```tsx
<div className="command-main-grid five-column-grid">
```

- [ ] **Step 4: Implement the dashboard five-column CSS**

Add one scoped layout block after the existing dashboard rules, replacing conflicting latest declarations for these selectors:

```css
.five-column-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 12px;
}

.dashboard-command-head {
  align-items: end;
  margin-bottom: 12px;
}

.dashboard-command-title { grid-column: 1 / 5; }
.dashboard-command-title h1 { margin: 0; font-size: clamp(26px, 2.4vw, 34px); line-height: 1.05; }
.dashboard-command-title p { margin: 6px 0 0; color: var(--muted); font-size: 12.5px; }

.dashboard-command-actions {
  grid-column: 5 / 6;
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}

.command-dashboard { gap: 12px; }
.command-metrics { grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 12px; }
.command-metric { min-height: 76px; padding: 12px; gap: 8px; border-radius: 8px; }
.command-metric strong { font-size: clamp(26px, 2.6vw, 36px); }
.command-metric--reference em { color: var(--foreground); background: color-mix(in oklch, var(--accent) 28%, transparent); }

.command-main-grid { grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 12px; align-items: start; }
.priority-panel { grid-column: 1 / 4; min-height: 0; }
.pipeline-panel { grid-column: 4 / 5; min-height: 0; }
.secondary-workflow-stack { grid-column: 5 / 6; min-height: 0; grid-template-rows: auto auto; }
.reference-panel { min-height: 0; }
.task-lane-panel .lane-empty { min-height: 44px; }
```

- [ ] **Step 5: Re-run UI and workflow tests**

Run:

```bash
npx vitest run tests/ui-layout.test.ts tests/workflow-and-filters.test.ts --pool=forks --maxWorkers=1 --fileParallelism=false
```

Expected: PASS, including the operations role guard around the new-task action.

- [ ] **Step 6: Commit the dashboard grid**

```bash
git add src/main.tsx src/styles.css tests/ui-layout.test.ts
git commit -m "Align dashboard to five-column grid"
```

---

### Task 4: Align Review Detail And Move Workflow Actions Into The Decision Card

**Files:**
- Modify: `src/main.tsx:1307-1450,1558-1612`
- Modify: `src/styles.css:4177-4335,4640-4781,4855-4935`
- Modify: `tests/ui-layout.test.ts`

**Interfaces:**
- Consumes: existing `workflowActions`, permission booleans, `ScorePanel`, `ReviewFlowRail`, `IssueFilterBar`, operation review data, and activity logs.
- Produces: `ScorePanel.footer?: React.ReactNode`, `.detail-head.five-column-grid`, `.review-layout.five-column-grid`, `.decision-actions-panel`, and fixed desktop column spans.

- [ ] **Step 1: Add failing detail composition tests**

Append to `tests/ui-layout.test.ts`:

```ts
describe("five-column review detail", () => {
  it("places every primary detail module on the shared grid", () => {
    expect(mainSource).toContain('className="detail-head five-column-grid"');
    expect(mainSource).toContain('className="review-layout five-column-grid"');
    expect(mainSource).toContain('<ScorePanel result={result} status={detailData.task.status} issues={issues} footer={workflowActions} />');
    expect(mainSource).not.toMatch(/<div className="preview-panel">[\s\S]*?{workflowActions}[\s\S]*?<\/div>/);
  });

  it("uses the exact four-plus-one desktop spans", () => {
    expect(stylesSource).toMatch(/\.workspace\.detail \.preview-panel\s*{[^}]*grid-column:\s*1\s*\/\s*5/s);
    expect(stylesSource).toMatch(/\.workspace\.detail \.review-sidebar\s*{[^}]*grid-column:\s*5\s*\/\s*6/s);
    expect(stylesSource).toMatch(/\.operation-review-panel\s*{[^}]*grid-column:\s*1\s*\/\s*5/s);
    expect(stylesSource).toMatch(/\.review-log-panel\s*{[^}]*grid-column:\s*5\s*\/\s*6/s);
  });
});
```

Keep the existing supplemental review source contract unchanged; the production class string remains exactly `panel operation-review-panel`, so it continues to verify that history is visible to every reader and the form is operations-only.

- [ ] **Step 2: Run focused detail tests and verify RED**

Run:

```bash
npx vitest run tests/ui-layout.test.ts tests/operations-ui.test.ts --pool=forks --maxWorkers=1 --fileParallelism=false
```

Expected: FAIL because detail markup has no shared grid classes and `workflowActions` still renders below the preview.

- [ ] **Step 3: Convert workflow actions from a standalone panel to a score footer**

Change the outer `workflowActions` element from a section to a div and remove the standalone panel classes:

```tsx
const workflowActions = (
  <div className="decision-actions-panel">
    <div className="decision-actions-head">
      <div><h3>{t("Workflow actions")}</h3><p>{label(detailData.task.status)}</p></div>
    </div>
    <div className="decision-actions">
      {canAdminApprove && <button className="primary admin-approve-action" type="button" onClick={adminApproveTask} disabled={adminApproveBusy}><CheckCircle2 size={15} /> {adminApproveBusy ? t("Submitting...") : t("Admin approve")}</button>}
      {canManageTask && detailData.task.status === "needs_revision" && detailData.task.source === "upload" ? (
        <>
          <button className="primary" type="button" onClick={() => uploadResubmitInputRef.current?.click()} disabled={resubmitBusy}><UploadCloud size={15} /> {resubmitBusy ? t("Submitting...") : t("Upload images and resubmit")}</button>
          <input ref={uploadResubmitInputRef} aria-label={t("Upload images and resubmit")} className="hidden-file-input" type="file" accept="image/png,image/jpeg,image/webp" multiple onChange={(event) => resubmitUploadedImages(event.target.files)} />
        </>
      ) : canManageTask && detailData.task.status === "needs_revision" && <button className="primary" type="button" onClick={resubmit}><RefreshCw size={15} /> {t("Resubmit")}</button>}
      {canManageTask && detailData.task.status === "figma_read_failed" && <button className="primary" type="button" onClick={retryReadFigma}><RefreshCw size={15} /> {t("Reload Figma")}</button>}
      {canManageTask && detailData.task.status === "ai_review_failed" && <button className="primary" type="button" onClick={retryAiReview}><Sparkles size={15} /> {t("Retry AI review")}</button>}
      <div className="decision-secondary-actions" aria-label={t("Workflow actions")}>
        {canWithdraw && <button className="action-button" type="button" onClick={withdrawTask}><Undo2 size={15} /> {t("Withdraw")}</button>}
        {canDelete && <button className="danger compact" type="button" onClick={deleteTask}><Trash2 size={15} /> {t("Void")}</button>}
        <button className="action-button icon-only" type="button" onClick={reload} aria-label={t("Refresh")} title={t("Refresh")}><RefreshCw size={15} /></button>
      </div>
      {!canAdminApprove && !canWithdraw && !canDelete && detailData.task.status !== "needs_revision" && detailData.task.status !== "figma_read_failed" && detailData.task.status !== "ai_review_failed" && <span className="meta">{t("No workflow action needed")}</span>}
    </div>
  </div>
);
```

- [ ] **Step 4: Add the `ScorePanel.footer` interface and render it in both score states**

Change the signature and the no-result branch:

```tsx
function ScorePanel({ result, status, issues = [], footer }: { result: any; status?: ReviewStatus; issues?: Issue[]; footer?: React.ReactNode }) {
  const { t, label, dynamic, language } = useI18n();
  if (!result) return (
    <section className="score-panel score-panel--empty">
      <div className="score-empty-state"><div><h3>{t("AI pre-review")}</h3><p className="meta">{t("No AI result yet.")}</p></div>{status ? <span className={`status ${status}`}>{label(status)}</span> : null}</div>
      {footer}
    </section>
  );
```

Insert `{footer}` immediately after the `.dimension-details` section in the result branch, before the closing score-panel tag:

```tsx
      </section>
      {footer}
    </section>
```

- [ ] **Step 5: Apply the five-column detail classes and placement**

Use these exact class changes:

```tsx
<section className="detail-head five-column-grid">
```

```tsx
<section className="review-layout five-column-grid">
```

Remove `{workflowActions}` from `.preview-panel` and pass it to the score component:

```tsx
<ScorePanel result={result} status={detailData.task.status} issues={issues} footer={workflowActions} />
```

- [ ] **Step 6: Implement the detail column CSS and compact action footer**

Replace conflicting latest detail grid declarations with:

```css
.detail-head {
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 12px;
  align-items: start;
}
.detail-title-block { grid-column: 1 / 5; }
.detail-tag-block { grid-column: 5 / 6; justify-content: flex-end; }
.review-flow-rail { grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 12px; margin: 0 0 12px; }

.workspace.detail .review-layout { grid-template-columns: repeat(5, minmax(0, 1fr)) !important; gap: 12px !important; align-items: start !important; }
.workspace.detail .preview-panel { grid-column: 1 / 5; min-width: 0; }
.workspace.detail .review-sidebar { grid-column: 5 / 6; position: sticky; top: 18px; min-width: 0; max-height: none; overflow: visible; }
.operation-review-panel { grid-column: 1 / 5; min-width: 0; }
.review-log-panel { grid-column: 5 / 6 !important; min-width: 0; }
.review-log-panel .log-grid { grid-template-columns: 1fr; }

.score-panel--empty { display: grid; gap: 10px; padding: 12px !important; }
.score-empty-state { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.score-empty-state h3,.decision-actions-head h3 { margin: 0; font-size: 13px; }
.score-empty-state p,.decision-actions-head p { margin: 3px 0 0; }
.decision-actions-panel { margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--separator); }
.decision-actions { margin-top: 8px; }
.decision-actions .meta { min-height: 30px; display: flex; align-items: center; }
```

- [ ] **Step 7: Run detail, operations, and workflow tests**

Run:

```bash
npx vitest run tests/ui-layout.test.ts tests/operations-ui.test.ts tests/workflow-and-filters.test.ts --pool=forks --maxWorkers=1 --fileParallelism=false
```

Expected: PASS. The operations form remains operations-only, while all existing action condition strings stay unchanged.

- [ ] **Step 8: Commit the detail grid**

```bash
git add src/main.tsx src/styles.css tests/ui-layout.test.ts
git commit -m "Align review detail to five-column grid"
```

---

### Task 5: Add Responsive Reflow Without Breaking The Grid Contract

**Files:**
- Modify: `src/styles.css:4783-4935`
- Modify: `tests/ui-layout.test.ts`

**Interfaces:**
- Consumes: the five-column class and module placement from Tasks 3 and 4.
- Produces: a two-region 980–1279px layout and a single-column layout below 980px, with explicit module ordering and no horizontal overflow.

- [ ] **Step 1: Add failing responsive CSS contracts**

Append:

```ts
describe("five-column responsive reflow", () => {
  it("keeps column-line alignment at medium widths and becomes one column below 980px", () => {
    expect(stylesSource).toMatch(/@media\s*\(min-width:\s*980px\)\s*and\s*\(max-width:\s*1279px\)[\s\S]*?\.workspace\.detail \.preview-panel\s*{[^}]*grid-column:\s*1\s*\/\s*4/s);
    expect(stylesSource).toMatch(/@media\s*\(max-width:\s*979px\)[\s\S]*?\.five-column-grid\s*{[^}]*grid-template-columns:\s*1fr/s);
    expect(stylesSource).toMatch(/@media\s*\(max-width:\s*979px\)[\s\S]*?\.workspace\.detail \.review-sidebar\s*{[^}]*display:\s*contents/s);
    expect(stylesSource).toMatch(/@media\s*\(max-width:\s*979px\)[\s\S]*?\.workspace\.detail \.score-panel\s*{[^}]*order:\s*1/s);
    expect(stylesSource).toMatch(/@media\s*\(max-width:\s*979px\)[\s\S]*?\.workspace\.detail \.preview-panel\s*{[^}]*order:\s*2/s);
    expect(stylesSource).toMatch(/@media\s*\(max-width:\s*979px\)[\s\S]*?\.workspace\.detail \.review-list-panel\s*{[^}]*order:\s*3/s);
  });
});
```

- [ ] **Step 2: Run the responsive contract and verify RED**

Run:

```bash
npx vitest run tests/ui-layout.test.ts --pool=forks --maxWorkers=1 --fileParallelism=false
```

Expected: FAIL because the exact medium and single-column rules do not exist.

- [ ] **Step 3: Implement medium and narrow reflow**

Add:

```css
@media (min-width: 980px) and (max-width: 1279px) {
  .workspace.detail .preview-panel { grid-column: 1 / 4; }
  .workspace.detail .review-sidebar { grid-column: 4 / 6; }
  .operation-review-panel { grid-column: 1 / 4; }
  .review-log-panel { grid-column: 4 / 6 !important; }
  .preview-toolbar { grid-template-columns: minmax(0, 1fr) auto; }
  .preview-action-row { grid-column: 1 / -1; justify-self: start; }
}

@media (max-width: 979px) {
  .five-column-grid,
  .command-metrics,
  .command-main-grid,
  .detail-head,
  .workspace.detail .review-layout {
    grid-template-columns: 1fr !important;
  }

  .dashboard-command-title,
  .dashboard-command-actions,
  .priority-panel,
  .pipeline-panel,
  .secondary-workflow-stack,
  .detail-title-block,
  .detail-tag-block,
  .workspace.detail .preview-panel,
  .workspace.detail .review-sidebar,
  .operation-review-panel,
  .review-log-panel {
    grid-column: 1 !important;
  }

  .dashboard-command-actions,.detail-tag-block { justify-content: flex-start; }
  .workspace.detail .review-sidebar { display: contents !important; position: static; }
  .workspace.detail .score-panel { order: 1; }
  .workspace.detail .preview-panel { order: 2; }
  .workspace.detail .review-list-panel { order: 3; }
  .operation-review-panel { order: 4; }
  .review-log-panel { order: 5; }
  .review-flow-rail { grid-template-columns: 1fr; }
}

@media (max-width: 760px) {
  .sidebar-session-actions { grid-template-columns: 1fr; }
  .sidebar-utility-row { grid-template-columns: 15px minmax(0, 1fr) auto; }
  .hero-filter-bar > .filter-bar-grid { grid-template-columns: 1fr; }
}
```

- [ ] **Step 4: Run all UI and workflow tests**

Run:

```bash
npx vitest run tests/ui-layout.test.ts tests/operations-ui.test.ts tests/workflow-and-filters.test.ts --pool=forks --maxWorkers=1 --fileParallelism=false
```

Expected: PASS.

- [ ] **Step 5: Commit the responsive layout**

```bash
git add src/styles.css tests/ui-layout.test.ts
git commit -m "Add responsive five-column reflow"
```

---

### Task 6: Verify The Local UI And Five-Column Geometry

**Files:**
- Modify only if verification exposes a scoped regression: `src/main.tsx`, `src/styles.css`, or `tests/ui-layout.test.ts`

**Interfaces:**
- Consumes: the local Vite app, local API or browser-intercepted fixture responses, and the final dashboard/detail DOM.
- Produces: passing automated checks and measured browser evidence at the required viewports.

- [ ] **Step 1: Run the full test suite**

```bash
npm test
```

Expected: all Vitest files pass. If the default pool exits with 137, rerun with:

```bash
npx vitest run --pool=forks --maxWorkers=1 --fileParallelism=false
```

- [ ] **Step 2: Run the production build**

```bash
npm run build
```

Expected: Vite completes and writes `dist/` with no TypeScript or bundling error.

- [ ] **Step 3: Run React Doctor on the changed React surface**

```bash
npx -y react-doctor@latest . --verbose --diff
```

Expected: no new error and no health-score regression. Pre-existing warnings outside changed lines are reported, not expanded into unrelated cleanup.

- [ ] **Step 4: Start the local app**

```bash
npm run dev
```

Expected: the web app is available on the Vite URL printed by the command and the API health request succeeds. If the local database is empty, use browser request interception for `/api/login`, `/api/reviews`, and `/api/reviews/:id` with one administrator session and one voided review fixture; do not edit production or tracked database data for visual QA.

- [ ] **Step 5: Verify the Chinese dashboard at 1349×988**

In the in-app Browser, confirm:

- The page has one `审核指挥台` heading and no `Hi,` heading.
- Five metric cells align to the five workflow columns.
- `.priority-panel` spans columns 1–3, `.pipeline-panel` column 4, and `.secondary-workflow-stack` column 5.
- The reference heading reads `参考归档`.
- Language, Settings, Switch role, and Log out each show a Lucide icon and text.
- No module has a forced empty height comparable to the original 350px priority lane.

- [ ] **Step 6: Verify detail geometry with measured edges**

At 1349×988, collect `getBoundingClientRect()` for:

```js
const selectors = [
  ".review-flow-step:nth-child(1)",
  ".review-flow-step:nth-child(4)",
  ".review-flow-step:nth-child(5)",
  ".workspace.detail .preview-panel",
  ".workspace.detail .review-sidebar",
  ".operation-review-panel",
  ".review-log-panel"
];
Object.fromEntries(selectors.map((selector) => {
  const rect = document.querySelector(selector).getBoundingClientRect();
  return [selector, { left: rect.left, right: rect.right, width: rect.width }];
}));
```

Expected geometry, within 1px:

- Preview left equals operation review left.
- Preview right equals the fourth flow step right.
- Review sidebar left equals the fifth flow step left and review log left.
- Review sidebar right equals the fifth flow step right and review log right.
- No `document.documentElement.scrollWidth > document.documentElement.clientWidth`.

- [ ] **Step 7: Verify responsive widths**

Repeat rendered checks at 1280px, 980px, and 760px widths.

Expected:

- 1280px: shared column edges remain visible; controls do not overlap.
- 980px: medium 3/2 detail split remains aligned.
- 760px: one-column detail order is decision, preview, issues, operations review, history; sidebar actions retain icons and text.
- All widths: no clipped buttons, horizontal overflow, or hidden status labels.

- [ ] **Step 8: Re-run automated checks after any QA correction**

```bash
npm test && npm run build && npx -y react-doctor@latest . --verbose --diff
```

Expected: all checks pass after the final local correction.

- [ ] **Step 9: Commit only QA corrections, if any**

```bash
git add src/main.tsx src/styles.css tests/ui-layout.test.ts
git commit -m "Polish five-column browser layout"
```

Skip this commit when browser QA required no source correction.
