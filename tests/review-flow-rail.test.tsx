import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { aiReviewProgressStep, ReviewFlowRail } from "../src/review/ReviewFlowRail";

const zh: Record<string, string> = {
  "Primary workflow": "主流程",
  "Design submission": "设计提交",
  "AI pre-review": "AI 初审",
  "Department review": "部门审核",
  "Operations review": "运营审核",
  "Final review": "终审",
  Archived: "已归档",
  Complete: "完成",
  Current: "当前",
  Pending: "待定",
  Blocked: "阻断",
  Queued: "排队中",
  "In progress": "进行中",
  "Waiting for resubmission": "等待重新提交"
};

describe("review flow rail", () => {
  it("does not present image preparation as complete while a review is only queued", () => {
    expect(aiReviewProgressStep("queued")).toBe(0);
    expect(aiReviewProgressStep("preparing")).toBe(1);
    expect(aiReviewProgressStep("exporting")).toBe(1);
    expect(aiReviewProgressStep("analyzing")).toBe(2);
    expect(aiReviewProgressStep("reporting")).toBe(3);
  });

  it("shows a completed AI review and a resubmission wait in Chinese", () => {
    const html = renderToStaticMarkup(
      <ReviewFlowRail status="needs_revision" hasCurrentResult t={(key) => zh[key] ?? key} />
    );

    expect(html).toContain("设计提交");
    expect(html).toContain("等待重新提交");
    expect(html).toMatch(/AI 初审<\/strong><em>完成<\/em>/);
    expect(html).not.toMatch(/AI 初审<\/strong><em>待定<\/em>/);
  });

  it.each([
    ["queued", "queued", "Queued"],
    ["running", "analyzing", "In progress"]
  ] as const)("shows %s AI work as %s in English", (status, stage, label) => {
    const html = renderToStaticMarkup(
      <ReviewFlowRail status="ai_reviewing" hasCurrentResult={false} job={{ status, stage }} t={(key) => key} />
    );

    expect(html).toMatch(new RegExp(`AI pre-review</strong><em>${label}</em>`));
  });
});
