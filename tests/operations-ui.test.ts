import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { reviewUiPermissions, runAiReviewJobIfAllowed, submitOperationReviewDraft } from "../src/shared/reviewFlow";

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

  it.each(["部门负责人", "运营", "管理员"] as const)("does not run an active AI review job when %s opens the task", async (role) => {
    const requests: string[] = [];

    const started = await runAiReviewJobIfAllowed({
      role,
      aiReviewing: true,
      job: { status: "queued" },
      run: async () => { requests.push("/run-ai-review"); }
    });

    expect(started).toBe(false);
    expect(requests).toEqual([]);
  });

  it("preserves automatic AI job execution for designers", async () => {
    const requests: string[] = [];

    const started = await runAiReviewJobIfAllowed({
      role: "设计师",
      aiReviewing: true,
      job: { status: "queued" },
      run: async () => { requests.push("/run-ai-review"); }
    });

    expect(started).toBe(true);
    expect(requests).toEqual(["/run-ai-review"]);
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
