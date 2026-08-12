import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { assertCanDeleteTask, assertRole, assertTaskPermission, assertTaskViewPermission, assertTransition, canDeleteTaskStatus, canViewTask, canWithdrawTaskStatus, getAiDecisionStatus, getPreviousIssueRound, normalizeAiOnlyStatus } from "../server/services/workflow";
import { aiImageDetail, aiProviderTimeoutMs, aiReviewBaseUrl, aiReviewCompletionTuning, aiReviewExecutionTimeoutMs, normalizeAiReview, reviewRubric, runAiReview, runWithAiProviderTimeout, runWithDeadline, toReviewIssue } from "../server/services/aiReview";
import { defaultTaskFilters, filterIssues, filterTasks } from "../src/shared/filters";
import { canManageReviewTask, dashboardCommandCenter, locateReviewIssue, mobileBackTarget, normalizeStoredReviewNavigation, resolveIssueFrameId, reviewTimeline, selectReviewRoundData, sortIssuesByPriority } from "../src/shared/reviewFlow";
import { clearUploadDraftState, validateFigmaReviewUrl } from "../src/shared/newTaskForm";
import * as uploadHelpers from "../src/shared/uploads";
import { partitionImageFiles, validateImageFiles } from "../src/shared/uploads";

const mainSource = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
const filtersSource = readFileSync(new URL("../src/shared/filters.ts", import.meta.url), "utf8");
const stylesSource = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
const workflowActionPanelSource = readFileSync(new URL("../src/review/WorkflowActionPanel.tsx", import.meta.url), "utf8");
const internalReviewApiSource = readFileSync(new URL("../src/review/internalReviewApi.ts", import.meta.url), "utf8");
const serverSource = readFileSync(new URL("../server/index.ts", import.meta.url), "utf8");

const baseTask = {
  id: "task_1",
  title: "Homepage banner",
  contentType: "官网 Banner",
  figmaFileName: "EMKE Website",
  submitterName: "Hale",
  submitterId: "EMKE-Hale",
  status: "needs_revision",
  aiTotalScore: 76
};

const validFiveDimensionScores = {
  brand_consistency: { score: 22, max_score: 25, comment: "ok" },
  layout_standard: { score: 21, max_score: 25, comment: "ok" },
  ecommerce_expression: { score: 20, max_score: 25, comment: "ok" },
  delivery_standard: { score: 14, max_score: 15, comment: "ok" },
  design_system_discipline: { score: 9, max_score: 10, comment: "ok" }
};

function restoreEnv(key: string, value: string | undefined) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function reviewWithAnnotation(confidence: number | undefined) {
  return {
    total_score: 86,
    dimension_scores: validFiveDimensionScores,
    issues: [
      {
        title: "CTA 不够明确",
        type: "电商表达",
        severity: "中等",
        description: "CTA 与普通文字区分不足",
        suggestion: "增强 CTA 层级",
        annotation_suggestion: {
          type: "rect",
          x_percent: 10,
          y_percent: 20,
          width_percent: 30,
          height_percent: 12,
          ...(confidence === undefined ? {} : { confidence })
        }
      }
    ]
  };
}

describe("workflow guards", () => {
  it("allows valid status transitions and rejects skipped steps", () => {
    expect(() => assertTransition("needs_revision", ["needs_revision"], "重新提交")).not.toThrow();
    expect(() => assertTransition("draft", ["needs_revision"], "重新提交")).toThrow("当前状态不允许重新提交");
  });

  it("keeps designer-owned flow strict without an administrator override", () => {
    expect(() => assertRole("设计师", ["设计师"], "开始 AI 初审")).not.toThrow();
    expect(() => assertRole("管理员", ["设计师"], "开始 AI 初审")).toThrow("当前身份无权开始 AI 初审");
    expect(() => assertRole("部门负责人", ["设计师"], "开始 AI 初审")).toThrow("当前身份无权开始 AI 初审");
    expect(() => assertRole("运营", ["设计师"], "开始 AI 初审")).toThrow("当前身份无权开始 AI 初审");
  });

  it("decides final status directly from AI score and veto issues", () => {
    expect(getAiDecisionStatus(92, [])).toBe("approved");
    expect(getAiDecisionStatus(84, [])).toBe("needs_revision");
    expect(getAiDecisionStatus(96, [{ title: "Logo 变形" }])).toBe("needs_revision");
  });

  it("uses only the latest previous round for issue comparison", () => {
    expect(getPreviousIssueRound(3, [1, 2, 2])).toBe(2);
    expect(getPreviousIssueRound(1, [1])).toBeUndefined();
  });

  it("allows submitted tasks to be withdrawn or deleted outside active AI review", () => {
    expect(canWithdrawTaskStatus("frame_selection")).toBe(true);
    expect(canWithdrawTaskStatus("needs_revision")).toBe(true);
    expect(canWithdrawTaskStatus("ai_reviewing")).toBe(false);
    expect(canWithdrawTaskStatus("draft")).toBe(false);

    expect(canDeleteTaskStatus("draft")).toBe(true);
    expect(canDeleteTaskStatus("frame_selection")).toBe(true);
    expect(canDeleteTaskStatus("needs_revision")).toBe(true);
    expect(canDeleteTaskStatus("ai_reviewing")).toBe(true);
  });

  it("maps only the retired director status into the staged review model", () => {
    expect(normalizeAiOnlyStatus("operation_review", 90)).toBe("operation_review");
    expect(normalizeAiOnlyStatus("director_review", 76)).toBe("department_review");
    expect(normalizeAiOnlyStatus("approved", 72)).toBe("approved");
  });

  it("allows designers to delete their own tasks without an administrator bypass", () => {
    expect(() => assertCanDeleteTask("设计师", { submitterId: "EMKE-Hale", submitterName: "Hale" }, "EMKE-Hale")).not.toThrow();
    expect(() => assertCanDeleteTask("设计师", { submitterId: "Other", submitterName: "Other" }, "EMKE-Hale")).toThrow("当前身份无权删除他人任务");
    expect(() => assertCanDeleteTask("管理员", { submitterId: "Other", submitterName: "Other" }, "Admin")).toThrow("当前身份无权删除任务");
  });

  it("uses the same ownership rule for every task mutation", () => {
    const task = { submitterId: "EMKE-Hale", submitterName: "Hale" };
    expect(() => assertTaskPermission("设计师", task, "EMKE-Hale", "编辑")).not.toThrow();
    expect(() => assertTaskPermission("设计师", task, "Other", "编辑")).toThrow("当前身份无权编辑他人任务");
    expect(() => assertTaskPermission("管理员", task, "Admin", "编辑")).toThrow("当前身份无权编辑任务");
  });

  it("limits designers to their own tasks while privileged readers see all", () => {
    const task = { submitterId: "EMKE-Hale", submitterName: "Hale" };

    expect(canViewTask("设计师", task, "EMKE-Hale")).toBe(true);
    expect(canViewTask("设计师", task, "Other")).toBe(false);
    expect(canViewTask("运营", task, "Ops")).toBe(true);
    expect(canViewTask("管理员", task, "Admin")).toBe(true);
    expect(() => assertTaskViewPermission("设计师", task, "Other")).toThrow("当前身份无权查看他人任务");
  });

  it("does not treat a display name as the owner when a canonical submitter ID exists", () => {
    const task = { submitterId: "EMKE-Hale", submitterName: "Shared Name" };

    expect(canViewTask("设计师", task, "Shared Name")).toBe(false);
  });

  it("falls back to the submitter name when the canonical submitter ID is absent", () => {
    const task = { submitterName: "Legacy Hale" };

    expect(canViewTask("设计师", task, "Legacy Hale")).toBe(true);
  });

  it("falls back to the submitter name when the canonical submitter ID is blank", () => {
    const task = { submitterId: "   ", submitterName: "Legacy Hale" };

    expect(canViewTask("设计师", task, "Legacy Hale")).toBe(true);
  });

  it("requires stable ownership for trusted designer sessions without falling back to display names", () => {
    expect(canViewTask("设计师", { submitterName: "Hale" }, "Hale", true)).toBe(false);
    expect(canViewTask("设计师", { submitterId: "designer.hale", submitterName: "Someone Else" }, "designer.hale", true)).toBe(true);
    expect(canViewTask("设计师", { submitterId: "designer.hale", submitterName: "Hale", ownerMigrationState: "unresolved" }, "designer.hale", true)).toBe(false);
    expect(canViewTask("设计师", { submitterId: "designer.hale", submitterName: "Someone Else", ownerMigrationState: "mapped" }, "designer.hale", true)).toBe(true);
    expect(() => assertTaskPermission("设计师", { submitterName: "designer.hale" }, "designer.hale", "编辑", true)).toThrow("当前身份无权编辑他人任务");
    expect(() => assertTaskPermission("设计师", { submitterId: "designer.hale" }, "designer.hale", "编辑", true)).not.toThrow();
    expect(() => assertTaskPermission("设计师", { submitterId: "designer.hale", ownerMigrationState: "mapped" }, "designer.hale", "编辑", true)).not.toThrow();
    expect(canViewTask("部门负责人", { ownerMigrationState: "unresolved" }, "department.lead", true)).toBe(true);
  });
});

describe("AI schema validation", () => {
  it("routes long Derouter AI reviews through the official direct endpoint", () => {
    expect(aiReviewBaseUrl("https://api.derouter.ai/openai/v1")).toBe("https://api-direct.derouter.ai/openai/v1");
    expect(aiReviewBaseUrl("https://api.apikey.cloud/openai/v1")).toBe("https://api-direct.apikey.cloud/openai/v1");
    expect(aiReviewBaseUrl("https://api-direct.derouter.ai/openai/v1/")).toBe("https://api-direct.derouter.ai/openai/v1/");
    expect(aiReviewBaseUrl("https://EXAMPLE.com:443/a/../v1/")).toBe("https://EXAMPLE.com:443/a/../v1/");
  });

  it("keeps provider and whole-review time limits inside the function runtime", () => {
    const previousProvider = process.env.AI_REVIEW_PROVIDER_TIMEOUT_MS;
    const previousExecution = process.env.AI_REVIEW_EXECUTION_TIMEOUT_MS;
    try {
      delete process.env.AI_REVIEW_PROVIDER_TIMEOUT_MS;
      delete process.env.AI_REVIEW_EXECUTION_TIMEOUT_MS;
      expect(aiProviderTimeoutMs()).toBe(90_000);
      expect(aiReviewExecutionTimeoutMs()).toBe(240_000);

      process.env.AI_REVIEW_PROVIDER_TIMEOUT_MS = "not-a-number";
      process.env.AI_REVIEW_EXECUTION_TIMEOUT_MS = "-1";
      expect(aiProviderTimeoutMs()).toBe(90_000);
      expect(aiReviewExecutionTimeoutMs()).toBe(240_000);

      process.env.AI_REVIEW_PROVIDER_TIMEOUT_MS = "1";
      process.env.AI_REVIEW_EXECUTION_TIMEOUT_MS = "999999";
      expect(aiProviderTimeoutMs()).toBe(10_000);
      expect(aiReviewExecutionTimeoutMs()).toBe(240_000);

      process.env.AI_REVIEW_PROVIDER_TIMEOUT_MS = "999999";
      process.env.AI_REVIEW_EXECUTION_TIMEOUT_MS = "120000";
      expect(aiProviderTimeoutMs()).toBe(180_000);
      expect(aiReviewExecutionTimeoutMs()).toBe(120_000);
    } finally {
      restoreEnv("AI_REVIEW_PROVIDER_TIMEOUT_MS", previousProvider);
      restoreEnv("AI_REVIEW_EXECUTION_TIMEOUT_MS", previousExecution);
    }
  });

  it("bounds reasoning only for GPT-5 review models", () => {
    expect(aiReviewCompletionTuning("gpt-5.5")).toEqual({ reasoning_effort: "low", max_completion_tokens: 6_000 });
    expect(aiReviewCompletionTuning("GPT-5.4-mini")).toEqual({ reasoning_effort: "low", max_completion_tokens: 6_000 });
    expect(aiReviewCompletionTuning("claude-sonnet-4-6")).toEqual({});
    expect(aiReviewCompletionTuning("gpt-4o-mini")).toEqual({});
  });

  it("settles a provider timeout even when the client ignores abort", async () => {
    vi.useFakeTimers();
    try {
      const request = runWithAiProviderTimeout(() => new Promise<never>(() => undefined), 50);
      const outcome = expect(request).rejects.toThrow("AI provider request timed out");
      await vi.advanceTimersByTimeAsync(50);
      await outcome;
    } finally {
      vi.useRealTimers();
    }
  });

  it("settles the whole AI review even when an earlier step never responds", async () => {
    vi.useFakeTimers();
    try {
      const review = runWithDeadline(() => new Promise<never>(() => undefined), 50, "AI review execution timed out");
      const outcome = expect(review).rejects.toThrow("AI review execution timed out");
      await vi.advanceTimersByTimeAsync(50);
      await outcome;
    } finally {
      vi.useRealTimers();
    }
  });

  it("wraps the complete AI review, including image export, in the whole-review deadline", () => {
    expect(serverSource).toContain("runWithDeadline(() => completeAiReview(");
    expect(serverSource).toContain("aiReviewExecutionTimeoutMs()");
  });

  it("defaults vision image detail to high for precise annotations", () => {
    const previous = process.env.AI_IMAGE_DETAIL;
    delete process.env.AI_IMAGE_DETAIL;
    try {
      expect(aiImageDetail()).toBe("high");
      process.env.AI_IMAGE_DETAIL = "low";
      expect(aiImageDetail()).toBe("low");
    } finally {
      restoreEnv("AI_IMAGE_DETAIL", previous);
    }
  });

  it("keeps local fallback review content free of audit-only canvas annotations", async () => {
    const previousEnv = {
      aiConfigPath: process.env.AI_CONFIG_PATH,
      aiProviderApiKey: process.env.AI_PROVIDER_API_KEY,
      openaiApiKey: process.env.OPENAI_API_KEY,
      databaseUrl: process.env.DATABASE_URL,
      postgresUrl: process.env.POSTGRES_URL,
      postgresPrismaUrl: process.env.POSTGRES_PRISMA_URL
    };
    process.env.AI_CONFIG_PATH = `/tmp/emke-missing-ai-config-${Date.now()}.json`;
    delete process.env.AI_PROVIDER_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.DATABASE_URL;
    delete process.env.POSTGRES_URL;
    delete process.env.POSTGRES_PRISMA_URL;

    try {
      const review = await runAiReview({
        task: {
          id: "task_fallback_annotation",
          title: "Fallback annotation",
          contentType: "Amazon A+ 页面",
          description: "",
          source: "upload",
          status: "ai_reviewing",
          priority: "普通",
          submitterName: "Hale",
          submitterRole: "设计师",
          createdAt: "2026-06-16T00:00:00.000Z",
          updatedAt: "2026-06-16T00:00:00.000Z",
          submissionRound: 1
        },
        frames: [
          {
            id: "frame_fallback_annotation",
            taskId: "task_fallback_annotation",
            submissionRound: 1,
            figmaNodeId: "upload_1",
            pageName: "上传图片",
            frameName: "hero.jpg",
            width: 1471,
            height: 3595,
            selected: true,
            sortOrder: 0,
            exportedImageUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
          }
        ],
        sections: [],
        previousIssues: []
      });

      expect(review.issues[0]).not.toHaveProperty("annotation_suggestion");
    } finally {
      restoreEnv("AI_CONFIG_PATH", previousEnv.aiConfigPath);
      restoreEnv("AI_PROVIDER_API_KEY", previousEnv.aiProviderApiKey);
      restoreEnv("OPENAI_API_KEY", previousEnv.openaiApiKey);
      restoreEnv("DATABASE_URL", previousEnv.databaseUrl);
      restoreEnv("POSTGRES_URL", previousEnv.postgresUrl);
      restoreEnv("POSTGRES_PRISMA_URL", previousEnv.postgresPrismaUrl);
    }
  });

  it("returns a dashboard target only when mobile back navigation is meaningful", () => {
    expect(mobileBackTarget("dashboard")).toBeNull();
    expect(mobileBackTarget("new")).toBe("dashboard");
    expect(mobileBackTarget("detail")).toBe("dashboard");
    expect(mobileBackTarget("vis")).toBe("dashboard");
  });

  it("validates a recoverable Figma URL without discarding the entered value", () => {
    expect(validateFigmaReviewUrl("figma dot com")).toEqual({
      input: "figma dot com",
      normalizedUrl: "",
      error: "invalid"
    });
    expect(validateFigmaReviewUrl("  https://www.figma.com/design/file-key/EMKE  ")).toEqual({
      input: "  https://www.figma.com/design/file-key/EMKE  ",
      normalizedUrl: "https://www.figma.com/design/file-key/EMKE",
      error: null
    });
  });

  it("clears accepted uploads and their recoverable errors together", () => {
    expect(clearUploadDraftState()).toEqual({ images: [], uploadErrors: {} });
  });

  it("accepts valid AI output with high-confidence annotations", () => {
    const review = normalizeAiReview({
      total_score: 86,
      conclusion: "建议小幅修改",
      dimension_scores: validFiveDimensionScores,
      issues: [
        {
          title: "CTA 不够明确",
          type: "电商表达",
          severity: "中等",
          description: "CTA 与普通文字区分不足",
          suggestion: "增强 CTA 层级",
          must_fix: true,
          annotation_suggestion: { type: "rect", x_percent: 10, y_percent: 20, width_percent: 30, height_percent: 12, confidence: 0.8 }
        }
      ]
    });

    expect(review.issues[0].annotation_suggestion.confidence).toBe(0.8);
  });

  it("drops annotation suggestions without reliable confidence", () => {
    const missingConfidenceIssue = normalizeAiReview(reviewWithAnnotation(undefined)).issues[0];
    const lowConfidenceIssue = normalizeAiReview(reviewWithAnnotation(0.79)).issues[0];

    expect(missingConfidenceIssue.annotation_suggestion).toBeUndefined();
    expect(lowConfidenceIssue.annotation_suggestion).toBeUndefined();
    expect(missingConfidenceIssue).toMatchObject({
      title: "CTA 不够明确",
      description: "CTA 与普通文字区分不足",
      suggestion: "增强 CTA 层级"
    });
    expect(lowConfidenceIssue).toMatchObject({
      title: "CTA 不够明确",
      description: "CTA 与普通文字区分不足",
      suggestion: "增强 CTA 层级"
    });
    expect(normalizeAiReview(reviewWithAnnotation(0.8)).issues[0].annotation_suggestion).toEqual(expect.objectContaining({ confidence: 0.8 }));
  });

  it("normalizes alternate AI issue title fields instead of falling back to unnamed issues", () => {
    const issue = toReviewIssue(
      {
        issue_title: "Hero copy readability issue",
        type: "品牌一致性",
        severity: "严重",
        issue_description: "Hero copy has low contrast",
        revision_suggestion: "Increase contrast"
      },
      "task_1",
      "result_1"
    );

    expect(issue.title).toBe("Hero copy readability issue");
    expect(issue.description).toBe("Hero copy has low contrast");
    expect(issue.suggestion).toBe("Increase contrast");
  });

  it("preserves bilingual AI result fields for language-specific rendering", () => {
    const review = normalizeAiReview({
      total_score: 86,
      conclusion: "建议小幅修改",
      dimension_scores: {
        brand_consistency: {
          score: 22,
          max_score: 25,
          comment: "中文点评",
          comment_i18n: { zh: "中文点评", en: "English comment" },
          deduction_items: ["中文扣分"],
          deduction_items_i18n: [{ zh: "中文扣分", en: "English deduction" }]
        },
        layout_standard: validFiveDimensionScores.layout_standard,
        ecommerce_expression: validFiveDimensionScores.ecommerce_expression,
        delivery_standard: validFiveDimensionScores.delivery_standard,
        design_system_discipline: validFiveDimensionScores.design_system_discipline
      },
      issues: [
        {
          title: "中文标题",
          title_i18n: { zh: "中文标题", en: "English title" },
          description: "中文描述",
          description_i18n: { zh: "中文描述", en: "English description" },
          type: "品牌一致性",
          severity: "中等"
        }
      ]
    });
    const issue = toReviewIssue(review.issues[0], "task_1", "result_1");

    expect(review.dimension_scores.brand_consistency.comment_i18n.en).toBe("English comment");
    expect(review.dimension_scores.brand_consistency.deduction_items_i18n[0].en).toBe("English deduction");
    expect(issue.i18n?.title?.en).toBe("English title");
    expect(issue.i18n?.description?.zh).toBe("中文描述");
  });

  it("derives an issue title from description when AI omits all title fields", () => {
    const issue = toReviewIssue(
      {
        type: "品牌一致性",
        severity: "中等",
        description: "右侧上方右卡副copy存在德语语法错误。需要修正。"
      },
      "task_1",
      "result_1"
    );

    expect(issue.title).toBe("右侧上方右卡副copy存在德语语法错误");
  });

  it("normalizes annotation aliases and center-origin coordinates", () => {
    const issue = toReviewIssue(
      {
        type: "品牌一致性",
        severity: "中等",
        description: "Hero copy has low contrast",
        annotation_suggestion: { type: "rect", cx: 0.5, cy: 0.4, width: 0.2, height: 0.1, coordinate_origin: "center", confidence: 0.9 }
      },
      "task_1",
      "result_1"
    );

    expect(issue.annotationSuggestion?.xPercent).toBe(40);
    expect(issue.annotationSuggestion?.yPercent).toBe(35);
    expect(issue.annotationSuggestion?.widthPercent).toBe(20);
    expect(issue.annotationSuggestion?.heightPercent).toBe(10);
  });

  it("rejects invalid AI score and annotation coordinates", () => {
    expect(() =>
      normalizeAiReview({
        total_score: 130,
        dimension_scores: {
          brand_consistency: { score: 40, max_score: 30, comment: "bad" }
        },
        issues: [
          {
            title: "bad",
            type: "未知",
            severity: "中等",
            annotation_suggestion: { type: "rect", x_percent: 130, y_percent: 20, width_percent: 10, height_percent: 10, confidence: 0.9 }
          }
        ]
      })
    ).toThrow(/AI 输出结构不合规/);
  });

  it("rejects missing dimensions and totals that do not equal the dimension sum", () => {
    expect(() =>
      normalizeAiReview({
        total_score: 88,
        dimension_scores: {
          brand_consistency: { score: 22, max_score: 25, comment: "ok" },
          layout_standard: { score: 21, max_score: 25, comment: "ok" },
          ecommerce_expression: { score: 20, max_score: 25, comment: "ok" },
          delivery_standard: { score: 14, max_score: 15, comment: "ok" }
        },
        issues: []
      })
    ).toThrow(/缺少 design_system_discipline/);

    expect(() =>
      normalizeAiReview({
        total_score: 90,
        dimension_scores: {
          brand_consistency: { score: 22, max_score: 25, comment: "ok" },
          layout_standard: { score: 21, max_score: 25, comment: "ok" },
          ecommerce_expression: { score: 20, max_score: 25, comment: "ok" },
          delivery_standard: { score: 14, max_score: 15, comment: "ok" },
          design_system_discipline: { score: 8, max_score: 10, comment: "ok" }
        },
        issues: []
      })
    ).toThrow(/total_score 必须等于五维得分之和 85/);
  });

  it("exposes rubric definitions and maps serious must-fix issues to revision", () => {
    expect(reviewRubric.passScore).toBe(85);
    expect(reviewRubric.dimensions.map((dimension) => [dimension.key, dimension.maxScore])).toEqual([
      ["brand_consistency", 25],
      ["layout_standard", 25],
      ["ecommerce_expression", 25],
      ["delivery_standard", 15],
      ["design_system_discipline", 10]
    ]);
    expect(reviewRubric.dimensions.find((dimension) => dimension.key === "design_system_discipline")?.definition).toMatch(/VIS/);

    const review = normalizeAiReview({
      total_score: 86,
      dimension_scores: {
        brand_consistency: { score: 22, max_score: 25, comment: "ok" },
        layout_standard: { score: 21, max_score: 25, comment: "ok" },
        ecommerce_expression: { score: 20, max_score: 25, comment: "ok" },
        delivery_standard: { score: 14, max_score: 15, comment: "ok" },
        design_system_discipline: { score: 9, max_score: 10, comment: "ok" }
      },
      veto_issues: [{ title: "Logo 变形", reason: "品牌资产被拉伸" }],
      issues: [
        {
          title: "Logo 变形",
          type: "品牌一致性",
          severity: "严重",
          description: "Logo 被拉伸",
          suggestion: "使用正确比例",
          must_fix: true,
          related_standard_section: "Logo"
        }
      ]
    });

    expect(getAiDecisionStatus(review.total_score, review.veto_issues)).toBe("needs_revision");
  });

  it("accepts design-system discipline issues as a first-class VIS-based review type", () => {
    const review = normalizeAiReview({
      total_score: 86,
      dimension_scores: validFiveDimensionScores,
      issues: [
        {
          title: "跨 Frame 模块节奏不一致",
          type: "设计系统纪律",
          severity: "中等",
          description: "相同内容模块在多个 Frame 中网格、留白和标题层级不一致。",
          suggestion: "按 VIS 中的模块节奏和字体层级统一。",
          must_fix: true
        }
      ]
    });

    expect(review.issues[0].type).toBe("设计系统纪律");
  });
});

describe("front-end filters", () => {
  it("keeps role queues in one shared command-center policy", () => {
    expect(filtersSource).not.toContain("dashboardLanes");
  });

  it("defaults designers to their own tasks while privileged readers see the whole queue", () => {
    expect(defaultTaskFilters("设计师")).toMatchObject({ onlyMine: true });
    expect(defaultTaskFilters("运营")).toMatchObject({ onlyMine: false });
    expect(defaultTaskFilters("管理员")).toMatchObject({ onlyMine: false });
  });

  it("filters dashboard tasks by status, content type, submitter id, keyword, and mine", () => {
    const tasks = [
      baseTask,
      { ...baseTask, id: "task_2", title: "Amazon A+", contentType: "Amazon A+ 页面", submitterId: "Other", status: "approved" }
    ] as any[];

    const result = filterTasks(tasks, {
      contentType: "官网 Banner",
      status: "needs_revision",
      submitterId: "hale",
      keyword: "website",
      onlyMine: true,
      currentUserId: "EMKE-Hale",
      currentUserName: "Hale"
    });

    expect(result.map((task) => task.id)).toEqual(["task_1"]);
  });

  it("prioritizes the dashboard command center around next actions and live review state", () => {
    const tasks = [
      { ...baseTask, id: "task_frame", status: "frame_selection", submitterId: "EMKE-Hale", aiTotalScore: undefined },
      { ...baseTask, id: "task_failed", status: "ai_review_failed", submitterId: "Other", submitterName: "Other", aiTotalScore: undefined },
      { ...baseTask, id: "task_mine_revision", status: "needs_revision", submitterId: "EMKE-Hale", aiTotalScore: 76 },
      { ...baseTask, id: "task_other_revision", status: "needs_revision", submitterId: "Other", submitterName: "Other", aiTotalScore: 68 },
      { ...baseTask, id: "task_reviewing", status: "ai_reviewing", submitterId: "Other", submitterName: "Other", aiTotalScore: undefined },
      { ...baseTask, id: "task_approved", status: "approved", submitterId: "Other", submitterName: "Other", aiTotalScore: 94 },
      { ...baseTask, id: "task_archived", status: "archived", submitterId: "Other", submitterName: "Other", aiTotalScore: 88 }
    ] as any[];

    const commandCenter = dashboardCommandCenter(tasks, { currentUserId: "EMKE-Hale", currentUserName: "Hale" });

    expect(commandCenter.primaryAction.map((task) => task.id)).toEqual(["task_frame", "task_mine_revision"]);
    expect(commandCenter.liveReview.map((task) => task.id)).toEqual(["task_reviewing"]);
    expect(commandCenter.revisionRisk.map((task) => task.id)).toEqual(["task_other_revision"]);
    expect(commandCenter.reference.map((task) => task.id)).toEqual(["task_approved", "task_archived"]);
    expect(commandCenter.metrics).toMatchObject({
      total: 7,
      primaryAction: 2,
      liveReview: 1,
      revisionRisk: 1,
      approved: 1,
      exceptions: 1,
      averageScore: 82
    });
  });

  it("puts only operation-review tasks into the operations primary queue", () => {
    const tasks = [
      { ...baseTask, id: "mine", status: "needs_revision", submitterId: "EMKE-Hale" },
      { ...baseTask, id: "other", status: "operation_review", submitterId: "Other" }
    ] as any[];
    const result = dashboardCommandCenter(tasks, { currentUserId: "Ops", currentUserName: "Ops" }, "运营");
    expect(result.primaryAction.map((task) => task.id)).toEqual(["other"]);
    expect(result.revisionRisk).toEqual([]);
  });

  it("builds a review timeline that highlights the active workflow state", () => {
    expect(reviewTimeline("frame_selection").map((stage) => [stage.key, stage.state])).toEqual([
      ["design_submission", "active"],
      ["ai_review", "idle"],
      ["department_review", "idle"],
      ["operation_review", "idle"],
      ["final_review", "idle"],
      ["archived", "idle"]
    ]);

    expect(reviewTimeline("ai_reviewing").map((stage) => [stage.key, stage.state])).toEqual([
      ["design_submission", "complete"],
      ["ai_review", "active"],
      ["department_review", "idle"],
      ["operation_review", "idle"],
      ["final_review", "idle"],
      ["archived", "idle"]
    ]);

    expect(reviewTimeline("needs_revision").map((stage) => [stage.key, stage.state])).toEqual([
      ["design_submission", "active"],
      ["ai_review", "idle"],
      ["department_review", "idle"],
      ["operation_review", "idle"],
      ["final_review", "idle"],
      ["archived", "idle"]
    ]);
  });

  it("restores task detail or Frame selection navigation only when an active task id exists", () => {
    expect(normalizeStoredReviewNavigation({ view: "detail", activeTaskId: "task_123" })).toEqual({
      view: "detail",
      activeTaskId: "task_123"
    });
    expect(normalizeStoredReviewNavigation({ view: "frames", activeTaskId: "task_123" })).toEqual({
      view: "frames",
      activeTaskId: "task_123"
    });
    expect(normalizeStoredReviewNavigation({ view: "detail" })).toEqual({
      view: "dashboard",
      activeTaskId: null
    });
    expect(normalizeStoredReviewNavigation({ view: "settings", activeTaskId: "task_123" })).toEqual({
      view: "settings",
      activeTaskId: null
    });
  });

  it.each(["部门负责人", "运营", "管理员"] as const)("resolves %s navigation away from task creation and Frame selection before render", (role) => {
    expect(normalizeStoredReviewNavigation({ view: "new", activeTaskId: null }, role)).toEqual({
      view: "dashboard",
      activeTaskId: null
    });
    expect(normalizeStoredReviewNavigation({ view: "frames", activeTaskId: "task_123" }, role)).toEqual({
      view: "dashboard",
      activeTaskId: null
    });
    expect(normalizeStoredReviewNavigation({ view: "detail", activeTaskId: "task_123" }, role)).toEqual({
      view: "detail",
      activeTaskId: "task_123"
    });
    expect(normalizeStoredReviewNavigation({ view: "vis" }, role)).toEqual({ view: "vis", activeTaskId: null });
    expect(normalizeStoredReviewNavigation({ view: "settings" }, role)).toEqual({ view: "settings", activeTaskId: null });
  });

  it("preserves task creation and Frame navigation for designers", () => {
    expect(normalizeStoredReviewNavigation({ view: "new" }, "设计师")).toEqual({ view: "new", activeTaskId: null });
    expect(normalizeStoredReviewNavigation({ view: "frames", activeTaskId: "task_123" }, "设计师")).toEqual({
      view: "frames",
      activeTaskId: "task_123"
    });
  });

  it("does not fall back to an older review result when the current submission round is still reviewing", () => {
    const selected = selectReviewRoundData({
      selectedRound: "latest",
      taskSubmissionRound: 2,
      results: [{ id: "result_round_1", submissionRound: 1, totalScore: 76 }],
      issues: [{ id: "issue_round_1", submissionRound: 1, title: "Old issue" }]
    });

    expect(selected.currentRound).toBe(2);
    expect(selected.result).toBeUndefined();
    expect(selected.issues).toEqual([]);
  });

  it("validates upload batches with the same helper for create and resubmit flows", () => {
    expect(() => validateImageFiles([{ name: "hero.png", type: "image/png", size: 1024 }], { currentCount: 1, maxCount: 1 })).toThrow("单个项目最多上传 1 张图片");
    expect(() => validateImageFiles([{ name: "hero.gif", type: "image/gif", size: 1024 }], { currentCount: 0, maxCount: 9 })).toThrow("仅支持 PNG、JPG、WebP 图片");
    expect(() => validateImageFiles([{ name: "hero.png", type: "image/png", size: 21 * 1024 * 1024 }], { currentCount: 0, maxCount: 9 })).toThrow("单张图片不能超过 20MB");
  });

  it("optimizes an 11.7MB image into a request-safe batch before upload", async () => {
    const prepareUploadImageDrafts = (uploadHelpers as Record<string, unknown>).prepareUploadImageDrafts;
    if (typeof prepareUploadImageDrafts !== "function") {
      expect(typeof prepareUploadImageDrafts).toBe("function");
      return;
    }
    const oversizedDataUrl = `data:image/jpeg;base64,${"A".repeat(Math.ceil(11.7 * 1024 * 1024 * 4 / 3))}`;
    const drafts = [{
      id: "large",
      fileName: "large.jpg",
      mimeType: "image/jpeg",
      dataUrl: oversizedDataUrl,
      size: 11.7 * 1024 * 1024
    }];
    const optimize = vi.fn(async (_dataUrl: string, maxCharacters: number) => ({
      dataUrl: `data:image/webp;base64,${"B".repeat(maxCharacters - 23)}`,
      mimeType: "image/webp"
    }));

    const result = await (prepareUploadImageDrafts as any)(drafts, {
      maxDataUrlCharacters: 3_600_000,
      optimize
    });

    expect(optimize).toHaveBeenCalledWith(oversizedDataUrl, 3_600_000);
    expect(result[0]).toMatchObject({ fileName: "large.webp", mimeType: "image/webp" });
    expect(result[0].dataUrl.length).toBeLessThanOrEqual(3_600_000);
  });

  it("budgets nine upload images below one production request instead of only checking each file", async () => {
    const prepareUploadImageDrafts = (uploadHelpers as Record<string, unknown>).prepareUploadImageDrafts;
    if (typeof prepareUploadImageDrafts !== "function") {
      expect(typeof prepareUploadImageDrafts).toBe("function");
      return;
    }
    const drafts = Array.from({ length: 9 }, (_, index) => ({
      id: `image-${index}`,
      fileName: `image-${index}.png`,
      mimeType: "image/png",
      dataUrl: `data:image/png;base64,${"A".repeat(140)}`,
      size: 1024
    }));
    const optimize = vi.fn(async (_dataUrl: string, maxCharacters: number) => ({
      dataUrl: `data:image/webp;base64,${"B".repeat(maxCharacters - 23)}`,
      mimeType: "image/webp"
    }));

    const result = await (prepareUploadImageDrafts as any)(drafts, {
      maxDataUrlCharacters: 900,
      optimize
    });

    expect(result.reduce((total: number, image: { dataUrl: string }) => total + image.dataUrl.length, 0)).toBeLessThanOrEqual(900);
    expect(optimize).toHaveBeenCalledTimes(9);
    expect(optimize.mock.calls.every((call) => call[1] === 100)).toBe(true);
  });

  it("optimizes oversized upload images sequentially to avoid concurrent canvas memory spikes", async () => {
    const prepareUploadImageDrafts = (uploadHelpers as Record<string, unknown>).prepareUploadImageDrafts;
    if (typeof prepareUploadImageDrafts !== "function") {
      expect(typeof prepareUploadImageDrafts).toBe("function");
      return;
    }
    const drafts = Array.from({ length: 3 }, (_, index) => ({
      id: `large-${index}`,
      fileName: `large-${index}.jpg`,
      mimeType: "image/jpeg",
      dataUrl: `data:image/jpeg;base64,${"A".repeat(140)}`,
      size: 1024
    }));
    let active = 0;
    let maxActive = 0;
    const optimize = vi.fn(async (_dataUrl: string, maxCharacters: number) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 5));
      active -= 1;
      return { dataUrl: `data:image/webp;base64,${"B".repeat(maxCharacters - 23)}`, mimeType: "image/webp" };
    });

    await (prepareUploadImageDrafts as any)(drafts, { maxDataUrlCharacters: 300, optimize });

    expect(optimize).toHaveBeenCalledTimes(3);
    expect(maxActive).toBe(1);
  });

  it("turns a platform 413 without JSON into a safe actionable upload message", () => {
    const uploadRequestErrorMessage = (uploadHelpers as Record<string, unknown>).uploadRequestErrorMessage;
    if (typeof uploadRequestErrorMessage !== "function") {
      expect(typeof uploadRequestErrorMessage).toBe("function");
      return;
    }

    expect((uploadRequestErrorMessage as any)(413, undefined, "Request failed", "The images exceed the online submission limit. Reduce the image count and try again.")).toBe("The images exceed the online submission limit. Reduce the image count and try again.");
    expect((uploadRequestErrorMessage as any)(413, "Request Entity Too Large", "Request failed", "The images exceed the online submission limit. Reduce the image count and try again.")).toBe("The images exceed the online submission limit. Reduce the image count and try again.");
    expect((uploadRequestErrorMessage as any)(413, undefined, "请求失败", "图片总量超过在线提交限制，请减少图片数量后重试")).toBe("图片总量超过在线提交限制，请减少图片数量后重试");
    expect((uploadRequestErrorMessage as any)(400, "任务名称不能为空", "请求失败")).toBe("任务名称不能为空");
  });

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

  it("uses zero as the current upload count when it is omitted", () => {
    const result = partitionImageFiles(
      [
        { name: "hero.png", type: "image/png", size: 1024 },
        { name: "detail.png", type: "image/png", size: 1024 }
      ],
      { maxCount: 1 }
    );

    expect(result.accepted.map((file) => file.name)).toEqual(["hero.png"]);
    expect(result.rejected).toEqual([{ file: expect.objectContaining({ name: "detail.png" }), reason: "单个项目最多上传 1 张图片" }]);
  });

  it("filters issues by frame, type, severity, must-fix, and resolution status", () => {
    const issues = [
      { id: "i1", frameName: "Hero", type: "电商表达", severity: "中等", mustFix: true, resolutionStatus: "待解决" },
      { id: "i2", frameName: "Footer", type: "排版规范", severity: "轻微", mustFix: false, resolutionStatus: "新增问题" }
    ] as any[];

    const result = filterIssues(issues, {
      frameName: "Hero",
      type: "电商表达",
      severity: "中等",
      mustFixOnly: true,
      resolutionStatus: "待解决"
    });

    expect(result.map((issue) => issue.id)).toEqual(["i1"]);
  });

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

  it("switches cross-frame issues before next-frame annotation focus and scroll", () => {
    const events: string[] = [];
    let nextFrame: (() => void) | undefined;

    locateReviewIssue({
      issue: { id: "issue-footer", frameName: "Footer" },
      frames: [
        { id: "frame-hero", frameName: "Hero" },
        { id: "frame-footer", frameName: "Footer" }
      ],
      activeFrameId: "frame-hero",
      onIssueChange: (id) => events.push(`issue:${id}`),
      onFrameChange: (id) => events.push(`frame:${id}`),
      requestFrame: (callback) => {
        events.push("schedule");
        nextFrame = callback;
      },
      findAnnotation: (id) => {
        events.push(`find:${id}`);
        return {
          focus: () => events.push("focus"),
          scrollIntoView: () => events.push("scroll")
        };
      }
    });

    expect(events).toEqual(["issue:issue-footer", "frame:frame-footer", "schedule"]);
    nextFrame?.();
    expect(events).toEqual(["issue:issue-footer", "frame:frame-footer", "schedule", "find:issue-footer", "focus", "scroll"]);
  });
});

describe("operations UI contracts", () => {
  it("labels the full staged pipeline as live review and describes each role's primary queue", () => {
    expect(mainSource).not.toContain('"Live AI review"');
    expect(mainSource).toContain('"Live review": "进行中审核"');
    expect(mainSource).toContain('"Designer maintenance queue": "设计维护：选择 Frame、重试、撤回、作废或重新提交本人任务。"');
    expect(mainSource).toContain('"Department review queue": "部门待审：处理部门审核阶段的任务。"');
    expect(mainSource).toContain('"Operations review queue": "运营待审：处理运营审核阶段的任务。"');
    expect(mainSource).toContain('"No administrator business tasks": "管理员无业务待办；可查看全部任务并管理系统设置。"');
    expect(mainSource).toContain("description={t(primaryQueueDescription[session.role])}");
  });

  it("accepts account credentials without a browser-controlled role at login", () => {
    expect(mainSource).toContain('name="accountId"');
    expect(mainSource).toContain('name="accessCode"');
    expect(mainSource).not.toContain('<option value="设计师">');
  });

  it("shows task creation only to designers", () => {
    expect(mainSource).toMatch(/session\.role === "设计师" && \([\s\S]*?New review task[\s\S]*?\)}/);
  });

  it("never grants task management to non-designers through an owner name match", () => {
    expect(canManageReviewTask({ role: "设计师", ownsTask: true, selectedRound: 2, submissionRound: 2 })).toBe(true);
    expect(canManageReviewTask({ role: "部门负责人", ownsTask: true, selectedRound: 2, submissionRound: 2 })).toBe(false);
    expect(canManageReviewTask({ role: "运营", ownsTask: true, selectedRound: 2, submissionRound: 2 })).toBe(false);
    expect(canManageReviewTask({ role: "管理员", ownsTask: true, selectedRound: 2, submissionRound: 2 })).toBe(false);
    expect(canManageReviewTask({ role: "设计师", ownsTask: true, selectedRound: 1, submissionRound: 2 })).toBe(false);
    expect(mainSource).toMatch(/const canDelete = canManageTask && \[/);
    expect(mainSource).toContain('String(detailData.task.submitterId ?? "").trim().toLowerCase() === session.accountId.trim().toLowerCase()');
    expect(mainSource).not.toContain("[detailData.task.submitterId, detailData.task.submitterName]");
  });

  it("shows supplemental review history to every reader but the form only to operations", () => {
    expect(mainSource).toContain("roundOperationReviews.map((review)");
    expect(mainSource).toContain("<WorkflowActionPanel");
    expect(workflowActionPanelSource).toContain('role === "运营" && status === "operation_review"');
    expect(workflowActionPanelSource).toContain("actions.appendOperationReview(payload)");
    expect(internalReviewApiSource).toContain('request(`${taskPath}/operation-review`');
    expect(internalReviewApiSource).toContain("body: { submissionRound, focus: input.focus, comment: input.comment }");
  });

  it("includes the exact localized operations review copy", () => {
    expect(mainSource).toContain('"Enter an operations supplemental review": "请输入运营补充评价"');
    expect(mainSource).toContain('"Operations review failed": "运营补充评价提交失败"');
    expect(mainSource).toContain('"Append-only context that does not change the AI decision or workflow status.": "仅补充业务背景，不改变 AI 结论或流程状态。"');
  });

  it("stacks the operations review form at the required responsive breakpoint", () => {
    expect(stylesSource).toMatch(/\.operation-review-form\s*{[^}]*grid-template-columns:\s*minmax\(180px,\s*0\.4fr\)\s*minmax\(280px,\s*1fr\)\s*auto;/s);
    expect(stylesSource).toMatch(/@media\s*\(max-width:\s*900px\)\s*{\s*\.operation-review-form\s*{\s*grid-template-columns:\s*1fr;/s);
  });
});
