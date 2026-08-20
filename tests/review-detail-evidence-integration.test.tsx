/** @vitest-environment happy-dom */

import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Runtime = typeof globalThis & { __emkeReviewRoot?: { unmount: () => void } };

const issueV1 = {
  id: "issue-v1",
  taskId: "task-1",
  frameId: "frame-v1",
  reviewResultId: "result-v1",
  submissionRound: 1,
  title: "Historical issue",
  type: "排版规范",
  severity: "轻微",
  frameName: "Historical",
  description: "Historical judgment",
  suggestion: "Historical suggestion",
  relatedStandardSection: "Historical standard",
  mustFix: false,
  resolutionStatus: "待解决",
  origin: "ai",
  excluded: false,
  createdAt: "2026-08-12T00:00:00.000Z"
};

const issueV2 = {
  id: "issue-v2",
  taskId: "task-1",
  frameId: "frame-v2",
  reviewResultId: "result-v2",
  submissionRound: 2,
  title: "Current issue",
  type: "品牌一致性",
  severity: "中等",
  frameName: "Hero",
  description: "Current judgment",
  suggestion: "Current suggestion",
  relatedStandardSection: "Current standard",
  mustFix: false,
  resolutionStatus: "待解决",
  origin: "ai",
  excluded: false,
  annotationSuggestion: { type: "point", xPercent: 25, yPercent: 30, confidence: 0.9, source: "ai" },
  createdAt: "2026-08-13T00:00:00.000Z"
};

function detail(excluded = false, round = 2) {
  const current = { ...issueV2, excluded };
  return {
    task: {
      id: "task-1",
      title: "Unified evidence detail",
      contentType: "官网 Banner",
      description: "",
      source: "upload",
      status: "operation_review",
      priority: "普通",
      submitterName: "Hale",
      submitterId: "designer.hale",
      ownerMigrationState: "mapped",
      aiTotalScore: 88,
      createdAt: "2026-08-12T00:00:00.000Z",
      updatedAt: excluded ? "2026-08-13T00:01:00.000Z" : "2026-08-13T00:00:00.000Z",
      submissionRound: 2
    },
    submissions: [
      { id: "submission-v1", taskId: "task-1", submissionRound: 1, createdAt: "2026-08-12T00:00:00.000Z" },
      { id: "submission-v2", taskId: "task-1", submissionRound: 2, createdAt: "2026-08-13T00:00:00.000Z" }
    ],
    frames: round === 1
      ? [{ id: "frame-v1", submissionRound: 1, pageName: "Upload", frameName: "Historical", width: 800, height: 400, selected: true, exportedImageUrl: "https://example.test/v1.png" }]
      : [{ id: "frame-v2", submissionRound: 2, pageName: "Upload", frameName: "Hero", width: 800, height: 400, selected: true, exportedImageUrl: "https://example.test/v2.png" }],
    results: [
      { id: "result-v1", taskId: "task-1", submissionRound: 1, totalScore: 82, conclusion: "V1", dimensionScores: {}, rawAiResponse: {}, createdAt: "2026-08-12T00:00:00.000Z" },
      { id: "result-v2", taskId: "task-1", submissionRound: 2, totalScore: 88, conclusion: "V2", dimensionScores: {}, rawAiResponse: {}, createdAt: "2026-08-13T00:00:00.000Z" }
    ],
    baseIssues: [issueV1, issueV2],
    effectiveIssues: [issueV1, current],
    issues: excluded ? [issueV1] : [issueV1, current],
    issueModerations: excluded ? [{
      id: "moderation-1",
      taskId: "task-1",
      issueId: "issue-v2",
      submissionRound: 2,
      action: "exclude",
      reason: "Not relevant to this channel",
      before: { excluded: false },
      after: { excluded: true },
      actorName: "Owen",
      actorRole: "运营",
      createdAt: "2026-08-13T00:01:00.000Z"
    }] : [],
    operationReviews: [],
    reviewReturns: [],
    finalReviewShares: [],
    rounds: [1, 2],
    logs: []
  };
}

function setSelect(element: HTMLSelectElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}

afterEach(async () => {
  const runtime = globalThis as Runtime;
  if (runtime.__emkeReviewRoot) await act(async () => runtime.__emkeReviewRoot!.unmount());
  delete runtime.__emkeReviewRoot;
  localStorage.clear();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("real review-detail evidence integration", () => {
  it("renders one issue workspace, preserves filter/frame/focus after mutation reload, and makes historical rounds read-only", async () => {
    localStorage.setItem("emke-session", JSON.stringify({
      token: "operations-token",
      accountId: "operations.owen",
      role: "运营",
      name: "Owen",
      expiresAt: "2027-08-13T00:00:00.000Z"
    }));
    localStorage.setItem("emke-navigation:v1", JSON.stringify({ view: "detail", activeTaskId: "task-1" }));
    localStorage.setItem("emke-language", "en");
    document.body.innerHTML = '<div id="root"></div>';
    let excluded = false;
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url === "/api/health") return Response.json({ maxUploadImagesPerTask: 9 });
      if (url.startsWith("/api/reviews/task-1/status")) return new Response(null, { status: 204 });
      if (url === "/api/reviews/task-1/issues/issue-v2/moderations" && init?.method === "POST") {
        excluded = true;
        return Response.json({ moderation: detail(true).issueModerations[0], effectiveIssue: { ...issueV2, excluded: true } }, { status: 201 });
      }
      if (url.startsWith("/api/reviews/task-1")) {
        return Response.json(detail(excluded, url.includes("round=1") ? 1 : 2));
      }
      return Response.json({});
    });
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => { await import("../src/main"); });
    await settle();

    expect(document.querySelectorAll(".review-list-scroll .issue")).toHaveLength(1);
    expect(document.querySelector(".department-review-panel")).toBeNull();
    expect(document.querySelector(".department-add-issue-form")).toBeNull();
    expect(document.querySelectorAll(".evidence-issue-add-row")).toHaveLength(1);
    const filters = document.querySelectorAll<HTMLSelectElement>(".issue-filter-bar select");
    await act(async () => {
      setSelect(filters.item(1), "Hero");
      setSelect(filters.item(2), "品牌一致性");
    });
    const issueButton = document.querySelector<HTMLButtonElement>(".issue-select")!;
    await act(async () => issueButton.click());
    expect(issueButton.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector<HTMLButtonElement>('.frame-tabs button.active')?.textContent).toBe("Hero");

    const excludeTrigger = [...document.querySelectorAll<HTMLButtonElement>(".evidence-issue-controls button")].find((button) => button.textContent === "Exclude issue")!;
    await act(async () => excludeTrigger.click());
    const reasonDialog = document.querySelector<HTMLDialogElement>("dialog")!;
    const reason = reasonDialog.querySelector<HTMLTextAreaElement>('textarea[name="issue-moderation-reason"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(reason, "Not relevant to this channel");
      reason.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const confirm = [...reasonDialog.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Exclude issue")!;
    await act(async () => confirm.click());
    await settle();

    const filtersAfterReload = document.querySelectorAll<HTMLSelectElement>(".issue-filter-bar select");
    expect(filtersAfterReload.item(1).value).toBe("Hero");
    expect(filtersAfterReload.item(2).value).toBe("品牌一致性");
    expect(document.querySelector<HTMLButtonElement>('.frame-tabs button.active')?.textContent).toBe("Hero");
    expect(document.querySelector<HTMLButtonElement>(".issue-select")?.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".review-list-scroll .issue.excluded")?.textContent).toContain("Excluded");
    expect(document.body.textContent).toContain("Not relevant to this channel");
    const excludedMarker = document.querySelector<HTMLButtonElement>('.annotation-pin[data-issue-id="issue-v2"]')!;
    expect(excludedMarker).toBeTruthy();
    expect(excludedMarker.classList.contains("excluded")).toBe(true);
    expect(excludedMarker.getAttribute("aria-label")).toContain("Excluded");
    const scrollIntoView = vi.fn();
    excludedMarker.scrollIntoView = scrollIntoView;
    const locateExcluded = document.querySelector<HTMLButtonElement>(".review-list-scroll .issue.excluded .issue-locate")!;
    await act(async () => locateExcluded.click());
    await settle();
    expect(document.activeElement).toBe(excludedMarker);
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "center", inline: "center" });
    expect(document.querySelector<HTMLButtonElement>('.frame-tabs button.active')?.textContent).toBe("Hero");
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/reviews/task-1/issues/issue-v2/moderations")).toHaveLength(1);

    await act(async () => setSelect(filtersAfterReload.item(0), "1"));
    await settle();
    const historicalFilters = document.querySelectorAll<HTMLSelectElement>(".issue-filter-bar select");
    await act(async () => {
      setSelect(historicalFilters.item(1), "");
      setSelect(historicalFilters.item(2), "");
    });
    expect(document.querySelector(".review-list-scroll .issue")?.textContent).toContain("Historical issue");
    expect(document.querySelector(".evidence-issue-add-row")).toBeNull();
    expect(document.querySelector(".evidence-issue-controls")).toBeNull();
    expect(document.querySelector(".department-review-panel")).toBeNull();
  });
});
