import { describe, expect, it } from "vitest";
import { assertRole, assertTaskPermission, canViewTask, normalizeAiOnlyStatus } from "../server/services/workflow.js";
import { CLIENT_ROLES, REVIEW_STATUSES } from "../src/shared/reviewContracts.js";
import { dashboardCommandCenter, normalizeStoredReviewNavigation, reviewTimeline } from "../src/shared/reviewFlow.js";

const currentDesigner = { currentUserId: "designer-1", currentUserName: "Hale" };
const tasks = [
  { id: "designer-frame", status: "frame_selection", submitterId: "designer-1", submitterName: "Hale" },
  { id: "other-frame", status: "frame_selection", submitterId: "designer-2", submitterName: "Other" },
  { id: "designer-revision", status: "needs_revision", submitterId: "designer-1", submitterName: "Hale" },
  { id: "department", status: "department_review", submitterId: "designer-2", submitterName: "Other" },
  { id: "operations", status: "operation_review", submitterId: "designer-2", submitterName: "Other" },
  { id: "final", status: "final_review", submitterId: "designer-2", submitterName: "Other" },
  { id: "archived", status: "archived", submitterId: "designer-2", submitterName: "Other" }
];

describe("shared review contracts", () => {
  it("defines exactly the four supported internal roles and all staged review statuses", () => {
    expect(CLIENT_ROLES).toEqual(["设计师", "部门负责人", "运营", "管理员"]);
    expect(REVIEW_STATUSES).toEqual(expect.arrayContaining(["department_review", "operation_review", "final_review"]));
  });

  it("normalizes only the retired director status and preserves staged and historical statuses", () => {
    expect(normalizeAiOnlyStatus("director_review" as never, 90)).toBe("department_review");
    expect(normalizeAiOnlyStatus("operation_review", 90)).toBe("operation_review");
    expect(normalizeAiOnlyStatus("approved", 72)).toBe("approved");
  });
});

describe("strict role permissions", () => {
  it("does not grant administrators an implicit business-permission bypass", () => {
    expect(() => assertRole("设计师", ["设计师"], "开始 AI 初审")).not.toThrow();
    expect(() => assertRole("管理员", ["设计师"], "开始 AI 初审")).toThrow("当前身份无权开始 AI 初审");
    expect(() => assertTaskPermission("管理员", tasks[0], "Admin", "编辑")).toThrow("当前身份无权编辑任务");
  });

  it("keeps administrator-only settings explicitly available to administrators", () => {
    expect(() => assertRole("管理员", ["管理员"], "更新 AI 配置")).not.toThrow();
    expect(() => assertRole("设计师", ["管理员"], "更新 AI 配置")).toThrow("当前身份无权更新 AI 配置");
  });

  it.each(["部门负责人", "运营", "管理员"] as const)("allows %s to read every task", (role) => {
    expect(canViewTask(role, tasks[0], "reader")).toBe(true);
  });

});

describe("six-stage workflow presentation", () => {
  it("renders the six product stages in order", () => {
    expect(reviewTimeline("draft").map((stage) => stage.key)).toEqual([
      "design_submission",
      "ai_review",
      "department_review",
      "operation_review",
      "final_review",
      "archived"
    ]);
  });

  it.each([
    ["frame_selection", "design_submission"],
    ["ai_reviewing", "ai_review"],
    ["department_review", "department_review"],
    ["operation_review", "operation_review"],
    ["final_review", "final_review"],
    ["archived", "archived"]
  ] as const)("marks %s at the %s stage", (status, activeStage) => {
    const timeline = reviewTimeline(status);
    expect(timeline.find((stage) => stage.state === "active")?.key).toBe(activeStage);
  });

  it("keeps the current-round AI result complete while a designer is waiting to resubmit", () => {
    const timeline = reviewTimeline("needs_revision", { hasCurrentResult: true });

    expect(timeline.find((stage) => stage.key === "design_submission")).toEqual({
      key: "design_submission",
      state: "active",
      stateLabelKey: "Waiting for resubmission"
    });
    expect(timeline.find((stage) => stage.key === "ai_review")).toEqual({
      key: "ai_review",
      state: "complete"
    });
  });

  it("distinguishes an AI job waiting in the queue from one already running", () => {
    expect(reviewTimeline("ai_reviewing", { jobStatus: "queued", jobStage: "queued" }).find((stage) => stage.key === "ai_review")).toEqual({
      key: "ai_review",
      state: "active",
      stateLabelKey: "Queued"
    });
    expect(reviewTimeline("ai_reviewing", { jobStatus: "running", jobStage: "analyzing" }).find((stage) => stage.key === "ai_review")).toEqual({
      key: "ai_review",
      state: "active",
      stateLabelKey: "In progress"
    });
  });
});

describe("role navigation and dashboard queues", () => {
  it.each(["部门负责人", "运营", "管理员"] as const)("keeps %s out of task creation and redirects retired Frame-selection bookmarks to detail", (role) => {
    expect(normalizeStoredReviewNavigation({ view: "new", activeTaskId: null }, role)).toEqual({ view: "dashboard", activeTaskId: null });
    expect(normalizeStoredReviewNavigation({ view: "frames", activeTaskId: "task-1" }, role)).toEqual({ view: "detail", activeTaskId: "task-1" });
  });

  it("keeps upload task creation available to designers and redirects retired Frame-selection bookmarks to detail", () => {
    expect(normalizeStoredReviewNavigation({ view: "new", activeTaskId: null }, "设计师")).toEqual({ view: "new", activeTaskId: null });
    expect(normalizeStoredReviewNavigation({ view: "frames", activeTaskId: "task-1" }, "设计师")).toEqual({ view: "detail", activeTaskId: "task-1" });
  });

  it("gives each internal role only its default business-action queue", () => {
    expect(dashboardCommandCenter(tasks, currentDesigner, "设计师").primaryAction.map((task) => task.id)).toEqual([
      "designer-frame",
      "designer-revision"
    ]);
    expect(dashboardCommandCenter(tasks, { currentUserId: "department" }, "部门负责人").primaryAction.map((task) => task.id)).toEqual(["department"]);
    expect(dashboardCommandCenter(tasks, { currentUserId: "operations" }, "运营").primaryAction.map((task) => task.id)).toEqual(["operations"]);
    expect(dashboardCommandCenter(tasks, { currentUserId: "admin" }, "管理员").primaryAction).toEqual([]);
  });

  it("excludes recycled projects from every normal dashboard queue and count", () => {
    const withRecycled = [...tasks, { id: "recycled", status: "recycled", submitterId: "designer-1", submitterName: "Hale", aiTotalScore: 99 }];
    const dashboard = dashboardCommandCenter(withRecycled, currentDesigner, "设计师");

    expect(dashboard.metrics.total).toBe(tasks.length);
    expect(dashboard.metrics.averageScore).not.toBe(99);
    expect(dashboard.primaryAction.map((task) => task.id)).not.toContain("recycled");
    expect(dashboard.reference.map((task) => task.id)).not.toContain("recycled");
  });
});
