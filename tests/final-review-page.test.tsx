/** @vitest-environment happy-dom */

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearFinalReviewSignature,
  createFinalReviewApi,
  resolveFinalReviewRouteAccess,
  type FinalReviewApi,
  type FinalReviewPayload
} from "../src/final-review/finalReviewApi";
import { FinalReviewPage } from "../src/final-review/FinalReviewPage";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

const payload: FinalReviewPayload = {
  state: "active",
  share: {
    status: "active",
    expiresAt: "2026-08-18T10:00:00.000Z"
  },
  project: {
    brand: "EMKE",
    sku: "OLM13",
    contentType: "Amazon A+ 页面",
    designer: "Hale",
    submittedAt: "2026-08-11T09:00:00.000Z",
    submissionRound: 2,
    version: "V2"
  },
  frames: [{
    id: "frame-current",
    frameName: "Hero",
    width: 1200,
    height: 800,
    exportedImageUrl: "https://images.example/hero.png",
    sortOrder: 0
  }],
  aiEvidence: {
    totalScore: 91,
    conclusion: "Current AI evidence",
    dimensionScores: {
      brand_consistency: { score: 23, max_score: 25, comment: "Brand evidence" }
    },
    createdAt: "2026-08-11T09:10:00.000Z"
  },
  effectiveIssues: [{
    id: "issue-current",
    frameId: "frame-current",
    submissionRound: 2,
    title: "Logo contrast",
    type: "品牌一致性",
    severity: "中等",
    frameName: "Hero",
    locationDescription: "Top left",
    description: "Logo contrast is too low",
    suggestion: "Increase contrast",
    relatedStandardSection: "Brand marks",
    mustFix: false,
    resolutionStatus: "待解决",
    annotationSuggestion: { type: "point", xPercent: 25, yPercent: 30 },
    origin: "ai",
    excluded: false
  }],
  issueModerations: [{
    id: "moderation-current",
    issueId: "issue-current",
    submissionRound: 2,
    action: "update",
    reason: "Clarified scope",
    actorName: "Mina",
    actorRole: "部门负责人",
    createdAt: "2026-08-11T09:20:00.000Z"
  }],
  operationReviews: [{
    id: "operation-current",
    submissionRound: 2,
    reviewerName: "Owen",
    comment: "Keep the channel claim concise.",
    focus: "Amazon copy",
    createdAt: "2026-08-11T09:30:00.000Z"
  }],
  history: [{
    submissionRound: 1,
    version: "V1",
    submittedAt: "2026-08-01T09:00:00.000Z",
    totalScore: 80,
    conclusion: "Prior AI evidence",
    outcome: "revision_requested",
    outcomeReason: "Clarify the main claim.",
    completedAt: "2026-08-02T09:00:00.000Z"
  }],
  finalAnnotations: [],
  finalDecisions: []
};

function api(overrides: Partial<FinalReviewApi> = {}): FinalReviewApi {
  return {
    load: vi.fn(async () => structuredClone(payload)),
    claim: vi.fn(async (reviewerName) => ({ share: { ...payload.share, reviewerName, claimedAt: "2026-08-11T10:00:00.000Z" } })),
    createAnnotation: vi.fn(async (input) => ({ annotation: {
      id: "annotation-new",
      frameId: input.frameId,
      submissionRound: 2,
      kind: input.kind,
      annotation: input.annotation,
      comment: input.comment,
      suggestion: input.suggestion,
      reviewerName: input.reviewerName,
      status: "active",
      draft: true,
      createdAt: "2026-08-11T10:00:00.000Z"
    } })),
    updateAnnotation: vi.fn(async (_annotationId, input) => ({ annotation: {
      id: "annotation-draft",
      frameId: "frame-current",
      submissionRound: 2,
      kind: input.kind ?? "supplemental",
      annotation: input.annotation ?? { type: "point", xPercent: 20, yPercent: 30 },
      comment: input.comment ?? "Draft feedback",
      suggestion: input.suggestion,
      reviewerName: input.reviewerName,
      status: input.kind === "supplemental" ? "reclassified" : "active",
      draft: true,
      originalKind: input.kind === "supplemental" ? "must_fix" : undefined,
      reclassificationReason: input.reclassificationReason,
      createdAt: "2026-08-11T10:00:00.000Z"
    } })),
    submitFeedback: vi.fn(async () => ({ outcome: "supplemental_submitted", annotations: [] })),
    requestOperationsSupplement: vi.fn(async (_reviewerName, reason) => ({ state: "paused", request: { reason, status: "open", createdAt: "2026-08-11T10:00:00.000Z" } })),
    approve: vi.fn(async () => ({ state: "approved", outcome: "approved", completedAt: "2026-08-11T10:00:00.000Z" })),
    clearAccess: vi.fn(),
    ...overrides
  };
}

async function renderPage(finalApi: FinalReviewApi, credentialAvailable = true) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<FinalReviewPage publicId="stable-public-id" api={finalApi} credentialAvailable={credentialAvailable} />));
  await act(async () => undefined);
  return host;
}

function setValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value");
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

function button(host: HTMLElement, text: string) {
  return [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.includes(text));
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  const runtime = globalThis as typeof globalThis & { __emkeReviewRoot?: { unmount: () => void } };
  if (runtime.__emkeReviewRoot) await act(async () => runtime.__emkeReviewRoot!.unmount());
  delete runtime.__emkeReviewRoot;
  document.body.replaceChildren();
  sessionStorage.clear();
  localStorage.clear();
  history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("final-review route credential isolation", () => {
  it("moves the fragment signature into isolated session storage and immediately clears path query and fragment", () => {
    history.replaceState(null, "", "/final-review/stable-public-id?signature=must-not-be-used#safe_signature_1234567890123456789012345678");
    const replaceState = vi.spyOn(history, "replaceState");

    const access = resolveFinalReviewRouteAccess(location, history, sessionStorage);

    expect(access).toMatchObject({ isFinalReviewRoute: true, publicId: "stable-public-id", credentialAvailable: true });
    expect(location.pathname).toBe("/final-review/stable-public-id");
    expect(location.search).toBe("");
    expect(location.hash).toBe("");
    expect(replaceState).toHaveBeenCalledWith(null, "", "/final-review/stable-public-id");
    expect(sessionStorage.getItem("emke-final-review-signature:stable-public-id")).toBe("safe_signature_1234567890123456789012345678");
    expect(JSON.stringify(access)).not.toContain("safe_signature");
  });

  it("restores only the matching public ID on hard refresh and clears terminal access", () => {
    sessionStorage.setItem("emke-final-review-signature:stable-public-id", "safe_signature_1234567890123456789012345678");
    sessionStorage.setItem("emke-final-review-signature:other-public-id", "other_signature_123456789012345678901234567");
    history.replaceState(null, "", "/final-review/stable-public-id");

    const access = resolveFinalReviewRouteAccess(location, history, sessionStorage);
    expect(access).toMatchObject({ publicId: "stable-public-id", credentialAvailable: true });
    clearFinalReviewSignature("stable-public-id", sessionStorage);
    expect(sessionStorage.getItem("emke-final-review-signature:stable-public-id")).toBeNull();
    expect(sessionStorage.getItem("emke-final-review-signature:other-public-id")).not.toBeNull();
  });

  it("clears the previous tab-scoped signature when the tab switches to a different public ID", () => {
    sessionStorage.setItem("emke-final-review-current-public-id", "previous-public-id");
    sessionStorage.setItem("emke-final-review-signature:previous-public-id", "previous_signature_1234567890123456789012345");
    history.replaceState(null, "", "/final-review/stable-public-id#safe_signature_1234567890123456789012345678");

    resolveFinalReviewRouteAccess(location, history, sessionStorage);

    expect(sessionStorage.getItem("emke-final-review-signature:previous-public-id")).toBeNull();
    expect(sessionStorage.getItem("emke-final-review-current-public-id")).toBe("stable-public-id");
    expect(sessionStorage.getItem("emke-final-review-signature:stable-public-id")).not.toBeNull();
  });

  it("treats a malformed fragment as invalid instead of falling back to a cached signature", () => {
    sessionStorage.setItem("emke-final-review-signature:stable-public-id", "safe_signature_1234567890123456789012345678");
    history.replaceState(null, "", "/final-review/stable-public-id#not.valid");

    const access = resolveFinalReviewRouteAccess(location, history, sessionStorage);

    expect(access).toMatchObject({ isFinalReviewRoute: true, credentialAvailable: false });
    expect(sessionStorage.getItem("emke-final-review-signature:stable-public-id")).toBeNull();
    expect(location.hash).toBe("");
  });
});

describe("final-review public API client", () => {
  it("keeps the signature in the private header and sends only the public ID in paths", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const finalApi = createFinalReviewApi("stable-public-id", "safe_signature_1234567890123456789012345678", () => undefined);

    await finalApi.load();
    await finalApi.claim("Fiona");

    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/final-review/stable-public-id", expect.objectContaining({
      headers: { "X-Final-Review-Signature": "safe_signature_1234567890123456789012345678" },
      credentials: "omit",
      referrerPolicy: "no-referrer"
    }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/final-review/stable-public-id/claim", expect.objectContaining({
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Final-Review-Signature": "safe_signature_1234567890123456789012345678"
      },
      body: JSON.stringify({ reviewerName: "Fiona" })
    }));
    for (const call of fetchMock.mock.calls) {
      expect(String(call[0])).not.toContain("safe_signature");
      expect(String(call[0])).not.toContain("?");
    }
  });

  it("uses JSON bodies and header-only authentication for every public mutation", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const finalApi = createFinalReviewApi("stable-public-id", "safe_signature_1234567890123456789012345678", () => undefined);

    await finalApi.createAnnotation({ reviewerName: "Fiona", frameId: "frame-current", kind: "supplemental", annotation: { type: "point", xPercent: 10, yPercent: 20 }, comment: "Feedback" });
    await finalApi.updateAnnotation("annotation/id", { reviewerName: "Fiona", comment: "Updated" });
    await finalApi.submitFeedback("Fiona");
    await finalApi.requestOperationsSupplement("Fiona", "Need context");
    await finalApi.approve("Fiona");

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "/api/final-review/stable-public-id/annotations",
      "/api/final-review/stable-public-id/annotations/annotation%2Fid",
      "/api/final-review/stable-public-id/submit-feedback",
      "/api/final-review/stable-public-id/request-operations-supplement",
      "/api/final-review/stable-public-id/approve"
    ]);
    for (const [url, options] of fetchMock.mock.calls) {
      expect(String(url)).not.toContain("safe_signature");
      expect(options?.headers).toEqual({
        "Content-Type": "application/json",
        "X-Final-Review-Signature": "safe_signature_1234567890123456789012345678"
      });
      expect(options?.body).toEqual(expect.any(String));
    }
  });
});

describe("no-login final-review page", () => {
  it("mounts the final route before reading or rendering an existing internal session", async () => {
    localStorage.setItem("emke-session", JSON.stringify({ role: "管理员", name: "Admin", accessCode: "private", userId: "admin" }));
    history.replaceState(null, "", "/final-review/stable-public-id#safe_signature_1234567890123456789012345678");
    document.body.innerHTML = '<div id="root"></div>';
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => { await import("../src/main"); });
    await act(async () => undefined);

    expect(document.body.textContent).toContain("OLM13");
    expect(document.querySelector(".access-card")).toBeNull();
    expect(document.querySelector(".app-sidebar")).toBeNull();
    expect(document.body.textContent).not.toContain("Admin");
    expect(location.hash).toBe("");
    expect(fetchMock).toHaveBeenCalledWith("/api/final-review/stable-public-id", expect.any(Object));
  });

  it("mounts the final route after a hard refresh by recovering only its tab-scoped session signature", async () => {
    sessionStorage.setItem("emke-final-review-current-public-id", "stable-public-id");
    sessionStorage.setItem("emke-final-review-signature:stable-public-id", "safe_signature_1234567890123456789012345678");
    localStorage.setItem("emke-session", "corrupt-internal-session-that-must-not-be-read");
    history.replaceState(null, "", "/final-review/stable-public-id");
    document.body.innerHTML = '<div id="root"></div>';
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => { await import("../src/main"); });
    await act(async () => undefined);

    expect(document.body.textContent).toContain("OLM13");
    expect(document.querySelector(".access-card")).toBeNull();
    expect(document.querySelector(".app-sidebar")).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith("/api/final-review/stable-public-id", expect.objectContaining({
      headers: { "X-Final-Review-Signature": "safe_signature_1234567890123456789012345678" }
    }));
  });

  it("renders only the public project evidence without internal navigation or login", async () => {
    const host = await renderPage(api());

    expect(host.textContent).toContain("OLM13");
    expect(host.textContent).toContain("Hale");
    expect(host.textContent).toContain("Current AI evidence");
    expect(host.textContent).toContain("Keep the channel claim concise.");
    expect(host.textContent).toContain("Clarified scope");
    expect(host.textContent).toContain("V1");
    expect(host.querySelector(".app-sidebar")).toBeNull();
    expect(host.textContent).not.toContain("进入工作台");
    expect(host.textContent).not.toContain("系统设置");
  });

  it("shows a safe local invalid state without making a request when no signature can be recovered", async () => {
    const finalApi = api();
    const host = await renderPage(finalApi, false);

    expect(host.textContent).toContain("终审链接无法继续使用");
    expect(host.textContent).not.toContain("stable-public-id");
    expect(finalApi.load).not.toHaveBeenCalled();
  });

  it("never renders a server error message or bearer value into the page", async () => {
    const error = Object.assign(new Error("proxy echoed safe_signature_1234567890123456789012345678"), { status: 503 });
    const host = await renderPage(api({ load: vi.fn(async () => { throw error; }) }));

    expect(host.textContent).toContain("终审内容暂时无法读取");
    expect(host.textContent).not.toContain("proxy echoed");
    expect(host.innerHTML).not.toContain("safe_signature");
  });

  it("claims and locks the reviewer name before exposing annotation actions", async () => {
    const finalApi = api();
    const host = await renderPage(finalApi);

    expect(host.querySelector(".final-review-annotation-form")).toBeNull();
    await act(async () => setValue(host.querySelector<HTMLInputElement>('[name="reviewer-name"]')!, "Fiona"));
    await act(async () => button(host, "开始终审")!.click());
    await act(async () => undefined);

    expect(finalApi.claim).toHaveBeenCalledWith("Fiona");
    expect(host.querySelector<HTMLInputElement>('[name="reviewer-name"]')?.value).toBe("Fiona");
    expect(host.querySelector(".final-review-annotation-form")).not.toBeNull();
    expect(host.querySelector<HTMLInputElement>('[name="reviewer-name"]')?.readOnly).toBe(true);
  });

  it("restores server-side drafts and keeps must-fix approval blocked", async () => {
    const restored = structuredClone(payload);
    restored.share.reviewerName = "Fiona";
    restored.finalAnnotations = [{
      id: "annotation-draft",
      frameId: "frame-current",
      submissionRound: 2,
      kind: "must_fix",
      annotation: { type: "rect", xPercent: 10, yPercent: 20, widthPercent: 30, heightPercent: 15 },
      comment: "Restored blocking draft",
      reviewerName: "Fiona",
      status: "active",
      draft: true,
      createdAt: "2026-08-11T10:00:00.000Z"
    }];
    const host = await renderPage(api({ load: vi.fn(async () => restored) }));

    expect(host.textContent).toContain("Restored blocking draft");
    expect(button(host, "通过并归档")?.disabled).toBe(true);
    expect(button(host, "请求运营补充")?.disabled).toBe(true);
  });

  it("creates a point by click and an area by pointer drag, including touch pointer events", async () => {
    const finalApi = api();
    const claimed = structuredClone(payload);
    claimed.share.reviewerName = "Fiona";
    finalApi.load = vi.fn(async () => claimed);
    const host = await renderPage(finalApi);
    const target = host.querySelector<HTMLElement>(".final-review-draw-layer")!;
    target.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, toJSON: () => ({}) });

    await act(async () => target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 250, clientY: 100, pointerId: 1, pointerType: "mouse" })));
    await act(async () => target.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: 250, clientY: 100, pointerId: 1, pointerType: "mouse" })));
    expect(host.querySelector<HTMLInputElement>('[name="annotation-x"]')?.value).toBe("25");
    expect(host.querySelector<HTMLInputElement>('[name="annotation-y"]')?.value).toBe("20");
    expect(host.querySelector<HTMLSelectElement>('[name="annotation-type"]')?.value).toBe("point");

    await act(async () => target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 100, clientY: 100, pointerId: 2, pointerType: "touch" })));
    await act(async () => target.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 400, clientY: 300, pointerId: 2, pointerType: "touch" })));
    await act(async () => target.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: 400, clientY: 300, pointerId: 2, pointerType: "touch" })));
    expect(host.querySelector<HTMLSelectElement>('[name="annotation-type"]')?.value).toBe("rect");
    expect(host.querySelector<HTMLInputElement>('[name="annotation-width"]')?.value).toBe("30");
    expect(host.querySelector<HTMLInputElement>('[name="annotation-height"]')?.value).toBe("40");
  });

  it("offers exact coordinate and keyboard annotation alternatives that can submit a draft", async () => {
    const finalApi = api();
    const claimed = structuredClone(payload);
    claimed.share.reviewerName = "Fiona";
    finalApi.load = vi.fn(async () => claimed);
    const host = await renderPage(finalApi);

    const keyboardTarget = host.querySelector<HTMLElement>(".final-review-draw-layer")!;
    await act(async () => keyboardTarget.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" })));
    await act(async () => keyboardTarget.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })));
    setValue(host.querySelector<HTMLInputElement>('[name="annotation-x"]')!, "35");
    setValue(host.querySelector<HTMLInputElement>('[name="annotation-y"]')!, "45");
    setValue(host.querySelector<HTMLTextAreaElement>('[name="annotation-comment"]')!, "Exact-position feedback");
    await act(async () => host.querySelector<HTMLFormElement>(".final-review-annotation-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await act(async () => undefined);

    expect(finalApi.createAnnotation).toHaveBeenCalledWith(expect.objectContaining({
      reviewerName: "Fiona",
      frameId: "frame-current",
      annotation: { type: "point", xPercent: 35, yPercent: 45 },
      comment: "Exact-position feedback"
    }));
  });

  it("requires a reason before changing a must-fix draft into supplemental feedback", async () => {
    const restored = structuredClone(payload);
    restored.share.reviewerName = "Fiona";
    restored.finalAnnotations = [{
      id: "annotation-draft",
      frameId: "frame-current",
      submissionRound: 2,
      kind: "must_fix",
      annotation: { type: "point", xPercent: 20, yPercent: 30 },
      comment: "Blocking draft",
      reviewerName: "Fiona",
      status: "active",
      draft: true,
      createdAt: "2026-08-11T10:00:00.000Z"
    }];
    const finalApi = api({ load: vi.fn(async () => restored) });
    const host = await renderPage(finalApi);

    await act(async () => button(host, "改为补充意见")!.click());
    expect(host.textContent).toContain("请填写重新分类原因");
    expect(finalApi.updateAnnotation).not.toHaveBeenCalled();

    setValue(host.querySelector<HTMLTextAreaElement>('[name="reclassification-reason"]')!, "Evidence already covers the mandatory requirement.");
    await act(async () => button(host, "改为补充意见")!.click());
    await act(async () => undefined);
    expect(finalApi.updateAnnotation).toHaveBeenCalledWith("annotation-draft", expect.objectContaining({
      reviewerName: "Fiona",
      kind: "supplemental",
      reclassificationReason: "Evidence already covers the mandatory requirement."
    }));
  });

  it("submits supplemental feedback in place and sends must-fix feedback through the design-return path", async () => {
    const supplemental = structuredClone(payload);
    supplemental.share.reviewerName = "Fiona";
    supplemental.finalAnnotations = [{
      id: "annotation-draft",
      frameId: "frame-current",
      submissionRound: 2,
      kind: "supplemental",
      annotation: { type: "point", xPercent: 20, yPercent: 30 },
      comment: "Supplemental draft",
      reviewerName: "Fiona",
      status: "active",
      draft: true,
      createdAt: "2026-08-11T10:00:00.000Z"
    }];
    const supplementalApi = api({ load: vi.fn(async () => supplemental) });
    let host = await renderPage(supplementalApi);
    await act(async () => button(host, "提交评价")!.click());
    await act(async () => undefined);
    expect(supplementalApi.submitFeedback).toHaveBeenCalledWith("Fiona", undefined);

    await act(async () => root!.unmount());
    root = null;
    document.body.replaceChildren();
    const mustFix = structuredClone(supplemental);
    mustFix.finalAnnotations[0].kind = "must_fix";
    mustFix.finalAnnotations[0].comment = "Must-fix draft";
    const mustFixApi = api({
      load: vi.fn(async () => mustFix),
      submitFeedback: vi.fn(async () => ({ state: "revision_requested", outcome: "revision_requested", completedAt: "2026-08-11T10:00:00.000Z", annotations: [] }))
    });
    host = await renderPage(mustFixApi);
    setValue(host.querySelector<HTMLTextAreaElement>('[name="design-return-reason"]')!, "Correct the unsupported claim before publication.");
    await act(async () => button(host, "退回设计修改")!.click());
    await act(async () => undefined);
    expect(mustFixApi.submitFeedback).toHaveBeenCalledWith("Fiona", "Correct the unsupported claim before publication.");
    expect(mustFixApi.clearAccess).toHaveBeenCalled();
    expect(host.textContent).toContain("已退回设计修改");
  });

  it("requests operations supplement only after drafts are resolved", async () => {
    const claimed = structuredClone(payload);
    claimed.share.reviewerName = "Fiona";
    const finalApi = api({ load: vi.fn(async () => claimed) });
    const host = await renderPage(finalApi);
    setValue(host.querySelector<HTMLTextAreaElement>('[name="operations-supplement-reason"]')!, "Please add channel evidence.");
    await act(async () => button(host, "请求运营补充")!.click());
    await act(async () => undefined);

    expect(finalApi.requestOperationsSupplement).toHaveBeenCalledWith("Fiona", "Please add channel evidence.");
    expect(host.textContent).toContain("等待运营补充");
    expect(finalApi.clearAccess).not.toHaveBeenCalled();
  });

  it("confirms approval, finalizes pending supplemental drafts, and clears terminal access", async () => {
    const claimed = structuredClone(payload);
    claimed.share.reviewerName = "Fiona";
    claimed.finalAnnotations = [{
      id: "annotation-draft",
      frameId: "frame-current",
      submissionRound: 2,
      kind: "supplemental",
      annotation: { type: "point", xPercent: 20, yPercent: 30 },
      comment: "Pending supplemental draft",
      reviewerName: "Fiona",
      status: "active",
      draft: true,
      createdAt: "2026-08-11T10:00:00.000Z"
    }];
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    const finalApi = api({ load: vi.fn(async () => claimed) });
    const host = await renderPage(finalApi);
    await act(async () => button(host, "通过并归档")!.click());
    await act(async () => undefined);

    expect(confirm).toHaveBeenCalled();
    expect(finalApi.approve).toHaveBeenCalledWith("Fiona");
    expect(finalApi.clearAccess).toHaveBeenCalled();
    expect(host.textContent).toContain("已通过并自动归档");
  });

  it.each([
    [410, "approved", "已通过并自动归档"],
    [410, "revision_requested", "已退回设计修改"],
    [410, "revoked", "链接已停用"],
    [410, "expired", "链接已过期"],
    [410, undefined, "本次终审已结束"],
    [409, undefined, "审核版本或阶段已变化"],
    [423, "paused", "等待运营补充"]
  ] as const)("maps HTTP %s state %s to a read-only page", async (status, state, expected) => {
    const error = Object.assign(new Error("Safe public error"), { status, state });
    const finalApi = api({ load: vi.fn(async () => { throw error; }) });
    const host = await renderPage(finalApi);

    expect(host.textContent).toContain(expected);
    expect(host.querySelector(".final-review-annotation-form")).toBeNull();
    if (status === 423) expect(finalApi.clearAccess).not.toHaveBeenCalled();
    else expect(finalApi.clearAccess).toHaveBeenCalled();
  });

  it("defaults to Chinese and can switch the standalone page to English", async () => {
    const host = await renderPage(api());
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(host.textContent).toContain("终审");
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="English"]')!.click());
    expect(document.documentElement.lang).toBe("en");
    expect(host.textContent).toContain("Final review");
  });
});
