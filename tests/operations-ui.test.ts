import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { reviewUiPermissions, submitOperationReviewDraft } from "../src/shared/reviewFlow";

const mainSource = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
const visComponentSource = mainSource.slice(mainSource.indexOf("function VisPage"), mainSource.indexOf("function SettingsPage"));
const settingsComponentSource = mainSource.slice(mainSource.indexOf("function SettingsPage"), mainSource.indexOf("function Metric"));

describe("operations review UI behavior", () => {
  it.each([
    ["运营", { canMutateVis: false, canMutateSettings: false }],
    ["部门负责人", { canMutateVis: false, canMutateSettings: false }],
    ["设计师", { canMutateVis: false, canMutateSettings: false }],
    ["管理员", { canMutateVis: true, canMutateSettings: true }]
  ] as const)("defines executable VIS and Settings mutation permissions for %s", (role, expected) => {
    expect(reviewUiPermissions(role)).toEqual(expected);
  });

  it("connects App rendering and navigation updates to the role-aware navigation policy", () => {
    expect(mainSource).toContain("const resolvedNavigation = normalizeStoredReviewNavigation(navigation, session?.role);");
    expect(mainSource).toContain("const { view, activeTaskId } = resolvedNavigation;");
    expect(mainSource).toMatch(/setNavigation\(\(current\) => normalizeStoredReviewNavigation\([\s\S]*?session\?\.role\)\);/);
  });

  it("keeps VIS mutation controls inside the administrator-only branch while every role can search and disclose the source", () => {
    expect(visComponentSource).toContain("const permissions = reviewUiPermissions(session.role);");
    expect(visComponentSource).toMatch(/permissions\.canMutateVis && \([\s\S]*?Upload standard source[\s\S]*?\)/);
    expect(visComponentSource).toMatch(/permissions\.canMutateVis && \([\s\S]*?<textarea[\s\S]*?\)/);
    expect(visComponentSource).toContain('const [query, setQuery] = useState("");');
    expect(visComponentSource).toContain('className="vis-section-nav"');
    expect(visComponentSource).toContain('<details className="vis-full-source">');
    expect(visComponentSource).toContain('data?.content ?? t("VIS source is loading...")');
  });

  it("retains the guarded Settings fallback", () => {
    expect(settingsComponentSource).toContain("const permissions = reviewUiPermissions(session.role);");
    expect(settingsComponentSource).toMatch(/if \(!permissions\.canMutateSettings\) {[\s\S]*?Only admins can edit system settings[\s\S]*?return \([\s\S]*?ai-config-form/);
  });

  it("renders trusted account administration only inside the administrator settings branch", () => {
    expect(settingsComponentSource).toContain("<AccountManagementPanel");
    expect(settingsComponentSource.indexOf("<AccountManagementPanel")).toBeGreaterThan(settingsComponentSource.indexOf("if (!permissions.canMutateSettings)"));
  });

  it("polls compact status without invoking the AI worker or the old full-payload interval", () => {
    expect(mainSource).not.toContain("/run-ai-review");
    expect(mainSource).not.toContain("window.setInterval(() => reload(), 10000)");
    expect(mainSource).toContain("startReviewStatusPolling");
    expect(mainSource).toContain("reviewStatusTaskIds(");
    expect(mainSource).toContain("filteredTasks.slice(0, visibleTaskCount)");
    expect(mainSource).toContain("pollVisibleReviewStatuses({");
    expect(mainSource).toContain('api("/api/reviews/status"');
    expect(mainSource).toContain("pollReviewDetailStatus({");
    expect(mainSource).toContain("/status?knownUpdatedAt=");
  });

  it("keeps explicit dashboard and detail refresh actions on full reload", () => {
    const dashboardSource = mainSource.slice(mainSource.indexOf("function Dashboard"), mainSource.indexOf("function StatusSummary"));
    const detailSource = mainSource.slice(mainSource.indexOf("function ReviewDetail"), mainSource.indexOf("function DecisionStrip"));

    expect(dashboardSource).toContain('onClick={reload}><RefreshCw size={15} />{t("Refresh")}');
    expect(detailSource).toContain("<AiReviewProgressPanel minutes={reviewAgeMinutes} job={detailData.job} onRefresh={reload} />");
  });

  it("posts trimmed operations review fields, clears the draft, and reloads after success", async () => {
    const payloads: Array<{ submissionRound: number; focus: string; comment: string }> = [];
    let draft = { focus: "  Conversion  ", comment: "  Strengthen the CTA  " };
    let error = "stale error";
    let busy = false;
    let reloads = 0;

    await submitOperationReviewDraft({
      draft,
      submissionRound: 2,
      post: async (payload) => { payloads.push(payload); },
      reload: () => { reloads += 1; },
      onDraftChange: (nextDraft) => { draft = nextDraft; },
      onError: (message) => { error = message; },
      onBusyChange: (nextBusy) => { busy = nextBusy; },
      messages: { emptyComment: "请输入运营补充评价", failed: "运营补充评价提交失败" }
    });

    expect(payloads).toEqual([{ submissionRound: 2, focus: "Conversion", comment: "Strengthen the CTA" }]);
    expect(draft).toEqual({ focus: "", comment: "" });
    expect(error).toBe("");
    expect(busy).toBe(false);
    expect(reloads).toBe(1);
  });

  it("surfaces the empty-comment error without posting, clearing, or reloading", async () => {
    const originalDraft = { focus: "Conversion", comment: "   " };
    let draft = originalDraft;
    let error = "";
    let posts = 0;
    let reloads = 0;

    await submitOperationReviewDraft({
      draft,
      submissionRound: 2,
      post: async () => { posts += 1; },
      reload: () => { reloads += 1; },
      onDraftChange: (nextDraft) => { draft = nextDraft; },
      onError: (message) => { error = message; },
      onBusyChange: () => undefined,
      messages: { emptyComment: "请输入运营补充评价", failed: "运营补充评价提交失败" }
    });

    expect(error).toBe("请输入运营补充评价");
    expect(draft).toBe(originalDraft);
    expect(posts).toBe(0);
    expect(reloads).toBe(0);
  });

  it("preserves the draft and surfaces a request failure without reloading", async () => {
    const originalDraft = { focus: "Conversion", comment: "Strengthen the CTA" };
    let draft = originalDraft;
    let error = "";
    let busy = false;
    let reloads = 0;

    await submitOperationReviewDraft({
      draft,
      submissionRound: 2,
      post: async () => { throw new Error("Request denied"); },
      reload: () => { reloads += 1; },
      onDraftChange: (nextDraft) => { draft = nextDraft; },
      onError: (message) => { error = message; },
      onBusyChange: (nextBusy) => { busy = nextBusy; },
      messages: { emptyComment: "请输入运营补充评价", failed: "运营补充评价提交失败" }
    });

    expect(error).toBe("Request denied");
    expect(draft).toBe(originalDraft);
    expect(busy).toBe(false);
    expect(reloads).toBe(0);
  });

  it("uses the localized failure copy when a request rejects without an Error", async () => {
    let error = "";

    await submitOperationReviewDraft({
      draft: { focus: "", comment: "Context" },
      submissionRound: 2,
      post: async () => { throw "network unavailable"; },
      reload: () => undefined,
      onDraftChange: () => undefined,
      onError: (message) => { error = message; },
      onBusyChange: () => undefined,
      messages: { emptyComment: "请输入运营补充评价", failed: "运营补充评价提交失败" }
    });

    expect(error).toBe("运营补充评价提交失败");
  });
});
