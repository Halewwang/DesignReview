import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { app, drainAiReviewJobsForTest } from "../server/index";
import { createEmptyDb, mutateDb, readDb } from "../server/db";
import { ReviewCanvas } from "../src/review/ReviewCanvas";
import { visibleAnnotatedIssuesForFrame } from "../src/review/issuePresentation";
import { startTestApiServer } from "./helpers/testApiServer";

let testApi: Awaited<ReturnType<typeof startTestApiServer>>;

function testRequest() {
  return testApi.request;
}

const departmentHeaders = headers("部门负责人", "Mina");
const designerHeaders = headers("设计师", "Hale");
const operationHeaders = headers("运营", "Owen");
const adminHeaders = headers("管理员", "Admin");

function headers(role: "设计师" | "部门负责人" | "运营" | "管理员", name: string) {
  return {
    "x-access-code": "emke.de",
    "x-actor-name": encodeURIComponent(name),
    "x-actor-role": encodeURIComponent(role)
  };
}

function issue(overrides: Record<string, unknown> = {}) {
  return {
    id: "issue-ai-current",
    taskId: "department-task",
    frameId: "frame-v2",
    reviewResultId: "result-v2",
    submissionRound: 2,
    title: "AI original title",
    type: "品牌一致性",
    severity: "严重",
    frameName: "v2.png",
    locationDescription: "Hero",
    description: "AI original description",
    suggestion: "AI original suggestion",
    relatedStandardSource: "VIS",
    relatedStandardSection: "Brand",
    mustFix: true,
    resolutionStatus: "待解决",
    annotationSuggestion: {
      type: "rect",
      xPercent: 10,
      yPercent: 20,
      widthPercent: 30,
      heightPercent: 40,
      source: "ai"
    },
    createdAt: "2026-08-11T01:00:00.000Z",
    ...overrides
  };
}

async function seedDepartmentTask(status = "department_review") {
  await mutateDb((db) => {
    Object.assign(db, createEmptyDb());
    db.tasks.push({
      id: "department-task",
      title: "Department moderation",
      contentType: "官网 Banner",
      description: "",
      source: "upload",
      status: status as any,
      priority: "普通",
      submitterName: "Hale",
      submitterId: "Hale",
      submitterRole: "设计师",
      aiTotalScore: 70,
      createdAt: "2026-08-10T00:00:00.000Z",
      updatedAt: "2026-08-11T00:00:00.000Z",
      submissionRound: 2
    });
    db.submissions.push(
      { id: "submission-v1", taskId: "department-task", submissionRound: 1, createdAt: "2026-08-10T00:00:00.000Z" },
      { id: "submission-v2", taskId: "department-task", submissionRound: 2, createdAt: "2026-08-11T00:00:00.000Z" }
    );
    db.frames.push(
      { id: "frame-v1", taskId: "department-task", submissionRound: 1, figmaNodeId: "upload_1", pageName: "上传图片", frameName: "v1.png", width: 100, height: 100, selected: true, sortOrder: 0 },
      { id: "frame-v2", taskId: "department-task", submissionRound: 2, figmaNodeId: "upload_2", pageName: "上传图片", frameName: "v2.png", width: 100, height: 100, selected: true, sortOrder: 0 }
    );
    db.results.push({
      id: "result-v2",
      taskId: "department-task",
      submissionRound: 2,
      totalScore: 70,
      conclusion: "AI evidence",
      dimensionScores: {} as any,
      rawAiResponse: { immutable: true },
      createdAt: "2026-08-11T00:30:00.000Z"
    });
    db.issues.push(
      issue() as any,
      issue({ id: "issue-ai-secondary", severity: "轻微", mustFix: false, title: "Secondary AI issue" }) as any,
      issue({ id: "issue-ai-v1", submissionRound: 1, frameId: "frame-v1", frameName: "v1.png", title: "Historical AI issue" }) as any
    );
  });
}

beforeAll(async () => {
  testApi = await startTestApiServer(app);
});

afterAll(async () => {
  await testApi.close();
});

beforeEach(async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "emke-department-review-"));
  process.env.REVIEWS_DB_PATH = path.join(tempDir, "reviews.json");
  process.env.AI_CONFIG_PATH = path.join(tempDir, "ai-config.json");
  process.env.BRAND_STANDARD_UPLOAD_PATH = path.join(tempDir, "brand-standard.md");
  process.env.AI_REVIEW_DISABLE_BACKGROUND = "1";
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  delete process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH;
  await seedDepartmentTask();
});

afterEach(async () => {
  await drainAiReviewJobsForTest();
  delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
  delete process.env.BRAND_STANDARD_UPLOAD_PATH;
});

describe("department issue creation", () => {
  it("adds a distinguishable, auditable department issue and clamps its annotation to the canvas", async () => {
    const aiEvidenceBefore = structuredClone((await readDb()).issues.find((item) => item.id === "issue-ai-current"));

    const response = await testRequest()
      .post("/api/reviews/department-task/department-issues")
      .set(departmentHeaders)
      .send({
        submissionRound: 2,
        reason: "补充人工检查发现的问题",
        frameId: "frame-v2",
        title: "Department issue",
        type: "排版规范",
        severity: "中等",
        description: "人工复核说明",
        suggestion: "调整字号层级",
        mustFix: false,
        annotationSuggestion: {
          type: "rect",
          xPercent: 90,
          yPercent: 95,
          widthPercent: 30,
          heightPercent: 20
        }
      });

    expect(response.status).toBe(201);
    expect(response.body.issue).toMatchObject({
      taskId: "department-task",
      submissionRound: 2,
      origin: "department",
      authorName: "Mina",
      authorRole: "部门负责人",
      annotationSuggestion: {
        type: "rect",
        xPercent: 90,
        yPercent: 95,
        widthPercent: 10,
        heightPercent: 5,
        source: "manual"
      }
    });

    const db = await readDb();
    expect(db.issues.find((item) => item.id === "issue-ai-current")).toEqual(aiEvidenceBefore);
    expect(db.logs).toContainEqual(expect.objectContaining({
      taskId: "department-task",
      actorName: "Mina",
      actorRole: "部门负责人",
      action: expect.stringContaining("补充人工检查发现的问题")
    }));

    const detail = await testRequest().get("/api/reviews/department-task").set(departmentHeaders);
    expect(detail.body.baseIssues.find((item: any) => item.id === response.body.issue.id)).toMatchObject({ origin: "department" });
    expect(detail.body.baseIssues.find((item: any) => item.id === "issue-ai-current")).toMatchObject({ origin: "ai", title: "AI original title" });
    expect(detail.body.issues.find((item: any) => item.id === response.body.issue.id)).toMatchObject({ excluded: false });
    expect(detail.body.issueCount).toBe(3);
    expect(detail.body.mustFixCount).toBe(1);
  });
});

describe("department moderation history", () => {
  it("updates, excludes, and restores chronologically without changing raw AI evidence", async () => {
    const aiEvidenceBefore = structuredClone((await readDb()).issues.find((item) => item.id === "issue-ai-current"));
    const update = await moderate("issue-ai-current", {
      action: "update",
      reason: "确认问题内容与范围",
      changes: {
        title: "Confirmed title",
        severity: "中等",
        mustFix: false,
        description: "Confirmed description",
        suggestion: "Confirmed suggestion",
        annotationSuggestion: {
          type: "point",
          xPercent: -5,
          yPercent: 140
        }
      }
    });
    const excluded = await moderate("issue-ai-current", { action: "exclude", reason: "当前版本不再适用" });
    const restored = await moderate("issue-ai-current", { action: "restore", reason: "复核后恢复为有效问题" });

    expect([update.status, excluded.status, restored.status]).toEqual([201, 201, 201]);
    expect(update.body.moderation).toMatchObject({
      action: "update",
      before: { title: "AI original title", severity: "严重", mustFix: true },
      after: {
        title: "Confirmed title",
        severity: "中等",
        mustFix: false,
        annotationSuggestion: { type: "point", xPercent: 0, yPercent: 100, source: "manual" }
      },
      actorName: "Mina",
      actorRole: "部门负责人"
    });

    const db = await readDb();
    expect(db.issues.find((item) => item.id === "issue-ai-current")).toEqual(aiEvidenceBefore);
    expect(db.issueModerations.map((item) => item.action)).toEqual(["update", "exclude", "restore"]);

    const detail = await testRequest().get("/api/reviews/department-task").set(departmentHeaders);
    expect(detail.status).toBe(200);
    expect(detail.body.baseIssues.find((item: any) => item.id === "issue-ai-current")).toMatchObject({
      title: "AI original title",
      severity: "严重",
      mustFix: true
    });
    expect(detail.body.effectiveIssues.find((item: any) => item.id === "issue-ai-current")).toMatchObject({
      title: "Confirmed title",
      severity: "中等",
      mustFix: false,
      excluded: false,
      annotationSuggestion: { type: "point", xPercent: 0, yPercent: 100 }
    });
    expect(detail.body.issueModerations.map((item: any) => item.action)).toEqual(["update", "exclude", "restore"]);
    expect(detail.body.issues.some((item: any) => item.id === "issue-ai-current")).toBe(true);
  });

  it("uses active effective issues for list and detail counts", async () => {
    const response = await moderate("issue-ai-current", { action: "exclude", reason: "排除误报" });
    expect(response.status).toBe(201);

    const list = await testRequest().get("/api/reviews").set(departmentHeaders);
    expect(list.body.find((item: any) => item.id === "department-task")).toMatchObject({ issueCount: 1, mustFixCount: 0 });

    const detail = await testRequest().get("/api/reviews/department-task").set(departmentHeaders);
    expect(detail.body.issueCount).toBe(1);
    expect(detail.body.mustFixCount).toBe(0);
    expect(detail.body.issues.filter((item: any) => item.submissionRound === 2).map((item: any) => item.id)).toEqual(["issue-ai-secondary"]);
    expect(detail.body.effectiveIssues.find((item: any) => item.id === "issue-ai-current")).toMatchObject({ excluded: true });
    expect(detail.body.baseIssues.map((item: any) => item.id)).toContain("issue-ai-current");
  });

  it("preserves a department annotation when a legacy location repair also matches", async () => {
    await mutateDb((db) => {
      const baseIssue = db.issues.find((item) => item.id === "issue-ai-current")!;
      baseIssue.relatedStandardSection = "Design Principles";
      baseIssue.locationDescription = "主视觉右侧卖点区域";
    });
    expect((await moderate("issue-ai-current", {
      action: "update",
      reason: "人工重新标注",
      changes: { annotationSuggestion: { type: "point", xPercent: 44, yPercent: 55 } }
    })).status).toBe(201);

    const detail = await testRequest().get("/api/reviews/department-task").set(departmentHeaders);
    expect(detail.body.effectiveIssues.find((item: any) => item.id === "issue-ai-current").annotationSuggestion).toMatchObject({
      type: "point",
      xPercent: 44,
      yPercent: 55,
      source: "manual"
    });
  });

  it("does not remove a department annotation whose coordinates equal a legacy placeholder", async () => {
    expect((await moderate("issue-ai-current", {
      action: "update",
      reason: "人工确认此范围准确",
      changes: {
        annotationSuggestion: { type: "rect", xPercent: 7, yPercent: 28, widthPercent: 36, heightPercent: 30 }
      }
    })).status).toBe(201);

    const detail = await testRequest().get("/api/reviews/department-task").set(departmentHeaders);
    expect(detail.body.effectiveIssues.find((item: any) => item.id === "issue-ai-current").annotationSuggestion).toMatchObject({
      type: "rect",
      xPercent: 7,
      yPercent: 28,
      widthPercent: 36,
      heightPercent: 30,
      source: "manual"
    });
  });

  it("renders an AI issue after a real department moderation replaces its annotation, but not from a forged base marker", async () => {
    await mutateDb((db) => {
      const baseIssue = db.issues.find((item) => item.id === "issue-ai-current")! as any;
      baseIssue.annotationSuggestion = { type: "point", xPercent: 11, yPercent: 22, source: "manual" };
      baseIssue.annotationProvenance = "department_moderation";
    });

    const beforeModeration = await testRequest().get("/api/reviews/department-task").set(departmentHeaders);
    const beforeBaseIssue = beforeModeration.body.baseIssues.find((item: any) => item.id === "issue-ai-current");
    const beforeIssue = beforeModeration.body.effectiveIssues.find((item: any) => item.id === "issue-ai-current");
    const frame = beforeModeration.body.frames.find((item: any) => item.id === "frame-v2");

    expect(beforeBaseIssue).not.toHaveProperty("annotationProvenance");
    expect(beforeIssue).not.toHaveProperty("annotationProvenance");
    expect(visibleAnnotatedIssuesForFrame([beforeIssue], frame)).toEqual([]);

    expect((await moderate("issue-ai-current", {
      action: "update",
      reason: "部门负责人重新确认画面位置",
      changes: { annotationSuggestion: { type: "point", xPercent: 44, yPercent: 55 } }
    })).status).toBe(201);

    const detail = await testRequest().get("/api/reviews/department-task").set(departmentHeaders);
    const moderatedIssue = detail.body.effectiveIssues.find((item: any) => item.id === "issue-ai-current");
    const visibleIssues = visibleAnnotatedIssuesForFrame([moderatedIssue], frame);
    const canvas = renderToStaticMarkup(createElement(ReviewCanvas, {
      frame: { id: frame.id, frameName: frame.frameName, thumbnailUrl: "data:image/png;base64,AA==" },
      issues: visibleIssues,
      zoom: 100,
      getIssueNumber: () => 1,
      emptyImageLabel: "No image"
    }));

    expect(moderatedIssue).toMatchObject({
      origin: "ai",
      annotationProvenance: "department_moderation",
      annotationSuggestion: { type: "point", xPercent: 44, yPercent: 55, source: "manual" }
    });
    expect(visibleIssues).toEqual([moderatedIssue]);
    expect(canvas).toContain('data-issue-id="issue-ai-current"');
  });

  it("never applies an AI legacy display repair to a department-origin base issue", async () => {
    await mutateDb((db) => {
      db.issues.push(issue({
        id: "department-origin-special-location",
        origin: "department",
        authorName: "Mina",
        authorRole: "部门负责人",
        relatedStandardSection: "Design Principles",
        locationDescription: "主视觉右侧卖点区域",
        annotationSuggestion: { type: "point", xPercent: 61, yPercent: 37, source: "manual" }
      }) as any);
    });

    const detail = await testRequest().get("/api/reviews/department-task").set(departmentHeaders);
    expect(detail.body.effectiveIssues.find((item: any) => item.id === "department-origin-special-location")).toMatchObject({
      origin: "department",
      locationDescription: "主视觉右侧卖点区域",
      annotationSuggestion: { type: "point", xPercent: 61, yPercent: 37, source: "manual" }
    });
  });

  it("rejects invalid exclude/restore transitions and audits the excluded state change", async () => {
    expect((await moderate("issue-ai-current", { action: "restore", reason: "尚未排除" })).status).toBe(409);
    const excluded = await moderate("issue-ai-current", { action: "exclude", reason: "确认排除" });
    expect(excluded.status).toBe(201);
    expect(excluded.body.moderation).toMatchObject({ before: { excluded: false }, after: { excluded: true } });
    expect((await moderate("issue-ai-current", { action: "exclude", reason: "重复排除" })).status).toBe(409);

    const restored = await moderate("issue-ai-current", { action: "restore", reason: "确认恢复" });
    expect(restored.status).toBe(201);
    expect(restored.body.moderation).toMatchObject({ before: { excluded: true }, after: { excluded: false } });
    expect((await moderate("issue-ai-current", { action: "restore", reason: "重复恢复" })).status).toBe(409);
    expect((await readDb()).issueModerations).toHaveLength(2);
  });

  it("uses the previous effective value for consecutive updates and preserves the complete AI result", async () => {
    const before = await readDb();
    const scoreBefore = before.tasks.find((item) => item.id === "department-task")!.aiTotalScore;
    const resultBefore = structuredClone(before.results.find((item) => item.id === "result-v2"));

    expect((await moderate("issue-ai-current", {
      action: "update",
      reason: "第一次确认标题",
      changes: { title: "First effective title" }
    })).status).toBe(201);
    const second = await moderate("issue-ai-current", {
      action: "update",
      reason: "第二次确认标题",
      changes: { title: "Second effective title" }
    });

    expect(second.status).toBe(201);
    expect(second.body.moderation).toMatchObject({
      before: { title: "First effective title" },
      after: { title: "Second effective title" }
    });
    expect((await moderate("issue-ai-current", {
      action: "update",
      reason: "相同内容不应产生记录",
      changes: { title: "Second effective title" }
    })).status).toBe(409);

    const after = await readDb();
    expect(after.tasks.find((item) => item.id === "department-task")!.aiTotalScore).toBe(scoreBefore);
    expect(after.results.find((item) => item.id === "result-v2")).toEqual(resultBefore);
    expect(after.issueModerations).toHaveLength(2);
  });
});

describe("department moderation boundaries", () => {
  it("allows only the current stage owner to mutate during department review", async () => {
    for (const roleHeaders of [designerHeaders, adminHeaders]) {
      const add = await testRequest()
        .post("/api/reviews/department-task/department-issues")
        .set(roleHeaders)
        .send(validDepartmentIssue());
      const moderation = await testRequest()
        .post("/api/reviews/department-task/issues/issue-ai-current/moderations")
        .set(roleHeaders)
        .send({ submissionRound: 2, action: "exclude", reason: "not allowed" });
      expect(add.status).toBe(403);
      expect(moderation.status).toBe(403);
    }
    expect((await testRequest()
      .post("/api/reviews/department-task/department-issues")
      .set(operationHeaders)
      .send(validDepartmentIssue())).status).toBe(409);
    expect((await testRequest()
      .post("/api/reviews/department-task/issues/issue-ai-current/moderations")
      .set(operationHeaders)
      .send({ submissionRound: 2, action: "exclude", reason: "wrong stage" })).status).toBe(409);

    await seedDepartmentTask("operation_review");
    expect((await testRequest()
      .post("/api/reviews/department-task/department-issues")
      .set(departmentHeaders)
      .send(validDepartmentIssue())).status).toBe(409);
    expect((await moderate("issue-ai-current", { action: "exclude", reason: "stale stage" })).status).toBe(409);
  });

  it("rejects stale rounds, historical issues, other tasks, and foreign frames", async () => {
    expect((await testRequest()
      .post("/api/reviews/department-task/department-issues")
      .set(departmentHeaders)
      .send({ ...validDepartmentIssue(), submissionRound: 1 })).status).toBe(409);
    expect((await testRequest()
      .post("/api/reviews/department-task/department-issues")
      .set(departmentHeaders)
      .send({ ...validDepartmentIssue(), frameId: "frame-v1" })).status).toBe(400);
    expect((await moderate("issue-ai-v1", { action: "exclude", reason: "historical" })).status).toBe(404);

    await mutateDb((db) => {
      db.issues.push(issue({ id: "issue-other-task", taskId: "other-task" }) as any);
    });
    expect((await moderate("issue-other-task", { action: "exclude", reason: "cross task" })).status).toBe(404);
    expect((await readDb()).issueModerations).toHaveLength(0);
  });

  it("moderates a real legacy V1 issue through the endpoint and never counts it in V2", async () => {
    await mutateDb((db) => {
      const legacyIssue = issue({
        id: "legacy-v1-api",
        frameId: "frame-v1",
        frameName: "v1.png",
        title: "Legacy V1 API issue",
        mustFix: true
      }) as any;
      delete legacyIssue.submissionRound;
      db.issues.push(legacyIssue);
    });

    const v2List = await testRequest().get("/api/reviews").set(departmentHeaders);
    expect(v2List.body.find((item: any) => item.id === "department-task")).toMatchObject({ issueCount: 2, mustFixCount: 1 });

    await mutateDb((db) => {
      const task = db.tasks.find((item) => item.id === "department-task")!;
      task.submissionRound = 1;
    });
    const response = await moderate("legacy-v1-api", {
      submissionRound: 1,
      action: "update",
      reason: "旧资料按 V1 调整",
      changes: { title: "Legacy V1 effective title", mustFix: false }
    });
    expect(response.status).toBe(201);

    const detail = await testRequest().get("/api/reviews/department-task?round=1").set(departmentHeaders);
    expect(detail.body.baseIssues.find((item: any) => item.id === "legacy-v1-api")).toMatchObject({
      submissionRound: 1,
      title: "Legacy V1 API issue",
      mustFix: true
    });
    expect(detail.body.effectiveIssues.find((item: any) => item.id === "legacy-v1-api")).toMatchObject({
      submissionRound: 1,
      title: "Legacy V1 effective title",
      mustFix: false
    });
  });

  it("requires every annotation to bind to a selected Frame in the current task and round", async () => {
    await mutateDb((db) => {
      db.frames.push(
        { id: "frame-v2-unselected", taskId: "department-task", submissionRound: 2, figmaNodeId: "upload_3", pageName: "上传图片", frameName: "unselected.png", width: 100, height: 100, selected: false, sortOrder: 1 },
        { id: "frame-other-task", taskId: "other-task", submissionRound: 2, figmaNodeId: "upload_4", pageName: "上传图片", frameName: "other.png", width: 100, height: 100, selected: true, sortOrder: 0 }
      );
      db.issues.push(
        issue({ id: "issue-no-frame", frameId: undefined, frameName: undefined }) as any,
        issue({ id: "issue-unselected-frame", frameId: "frame-v2-unselected", frameName: "unselected.png" }) as any
      );
    });

    const invalidCreates = [
      { ...validDepartmentIssue(), frameId: undefined },
      { ...validDepartmentIssue(), frameId: "frame-v1" },
      { ...validDepartmentIssue(), frameId: "frame-other-task" },
      { ...validDepartmentIssue(), frameId: "frame-v2-unselected" },
      { ...validDepartmentIssue(), annotationSuggestion: { type: "rect", xPercent: 100, yPercent: 50, widthPercent: 10, heightPercent: 10 } },
      { ...validDepartmentIssue(), annotationSuggestion: { type: "rect", xPercent: 50, yPercent: 100, widthPercent: 10, heightPercent: 10 } },
      { ...validDepartmentIssue(), annotationSuggestion: { type: "rect", xPercent: 50, yPercent: 50, heightPercent: 10 } }
    ];
    for (const body of invalidCreates) {
      const response = await testRequest()
        .post("/api/reviews/department-task/department-issues")
        .set(departmentHeaders)
        .send(body);
      expect(response.status).toBe(400);
    }

    expect((await moderate("issue-no-frame", {
      action: "update",
      reason: "无 Frame 不可标注",
      changes: { annotationSuggestion: { type: "point", xPercent: 50, yPercent: 50 } }
    })).status).toBe(400);
    expect((await moderate("issue-unselected-frame", {
      action: "update",
      reason: "失效 Frame 不可标注",
      changes: { annotationSuggestion: { type: "point", xPercent: 50, yPercent: 50 } }
    })).status).toBe(400);
    expect((await readDb()).issueModerations).toHaveLength(0);
  });

  it("rejects unknown fields and invalid values without appending records", async () => {
    const invalidCreates = [
      { ...validDepartmentIssue(), reason: "" },
      { ...validDepartmentIssue(), reason: "x".repeat(501) },
      { ...validDepartmentIssue(), title: "x".repeat(121) },
      { ...validDepartmentIssue(), description: "x".repeat(2001) },
      { ...validDepartmentIssue(), suggestion: "x".repeat(2001) },
      { ...validDepartmentIssue(), severity: "高" },
      { ...validDepartmentIssue(), mustFix: "false" },
      { ...validDepartmentIssue(), annotationSuggestion: { type: "point", xPercent: null, yPercent: 50 } },
      { ...validDepartmentIssue(), id: "client-controlled" }
    ];
    for (const body of invalidCreates) {
      const response = await testRequest()
        .post("/api/reviews/department-task/department-issues")
        .set(departmentHeaders)
        .send(body);
      expect(response.status).toBe(400);
    }

    const invalidModerations = [
      { submissionRound: 2, action: "delete", reason: "unsupported" },
      { submissionRound: 2, action: "exclude", reason: "" },
      { submissionRound: 2, action: "restore", reason: "x".repeat(501) },
      { submissionRound: 2, action: "exclude", reason: "extra", changes: { title: "not allowed" } },
      { submissionRound: 2, action: "update", reason: "unknown", changes: { taskId: "other-task" } },
      { submissionRound: 2, action: "update", reason: "bad severity", changes: { severity: "高" } },
      { submissionRound: 2, action: "update", reason: "bad flag", changes: { mustFix: 1 } },
      { submissionRound: 2, action: "update", reason: "empty patch", changes: {} },
      { submissionRound: 2, action: "update", reason: "extra root", changes: { title: "ok" }, actorName: "forged" }
    ];
    for (const body of invalidModerations) {
      const response = await moderate("issue-ai-current", body);
      expect(response.status).toBe(400);
    }

    const db = await readDb();
    expect(db.issues.filter((item) => item.origin === "department")).toHaveLength(0);
    expect(db.issueModerations).toHaveLength(0);
  });

  it("rejects non-finite annotation coordinates before transport coercion", async () => {
    const reviewIssues = await import("../server/services/reviewIssues");
    for (const coordinate of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => reviewIssues.parseDepartmentIssueInput({
        ...validDepartmentIssue(),
        annotationSuggestion: { type: "point", xPercent: coordinate, yPercent: 50 }
      })).toThrow("有限数值");
    }
  });
});

describe("stage-owned evidence issue operations", () => {
  it("lets operations add a current-round evidence point during operations review with an auditable role", async () => {
    await seedDepartmentTask("operation_review");
    const updatedAtBefore = (await readDb()).tasks.find((item) => item.id === "department-task")!.updatedAt;

    const response = await testRequest()
      .post("/api/reviews/department-task/department-issues")
      .set(operationHeaders)
      .send({
        ...validDepartmentIssue(),
        reason: "运营补充渠道表达问题",
        title: "Operations evidence issue",
        annotationSuggestion: { type: "point", xPercent: 31.25, yPercent: 62.5 }
      });

    expect(response.status).toBe(201);
    expect(response.body.issue).toMatchObject({
      origin: "operation",
      authorName: "Owen",
      authorRole: "运营",
      relatedStandardSource: "运营审核",
      annotationSuggestion: {
        type: "point",
        xPercent: 31.25,
        yPercent: 62.5,
        source: "manual"
      }
    });
    expect((await readDb()).logs).toContainEqual(expect.objectContaining({
      actorName: "Owen",
      actorRole: "运营",
      action: expect.stringContaining("运营补充渠道表达问题")
    }));
    expect(Date.parse((await readDb()).tasks.find((item) => item.id === "department-task")!.updatedAt)).toBeGreaterThan(Date.parse(updatedAtBefore));
  });

  it("lets operations add evidence without a canvas annotation", async () => {
    await seedDepartmentTask("operation_review");

    const response = await testRequest()
      .post("/api/reviews/department-task/department-issues")
      .set(operationHeaders)
      .send({
        ...validDepartmentIssue(),
        frameId: undefined,
        annotationSuggestion: undefined,
        reason: "运营直接补充列表问题",
        title: "List-only operations issue"
      });

    expect(response.status).toBe(201);
    expect(response.body.issue).toMatchObject({
      origin: "operation",
      title: "List-only operations issue",
      authorRole: "运营"
    });
    expect(response.body.issue).not.toHaveProperty("frameId");
    expect(response.body.issue).not.toHaveProperty("annotationSuggestion");
  });

  it("lets operations update, exclude, and restore current-round issues while preserving every reason", async () => {
    await seedDepartmentTask("operation_review");
    const request = (body: Record<string, unknown>) => testRequest()
      .post("/api/reviews/department-task/issues/issue-ai-current/moderations")
      .set(operationHeaders)
      .send({ submissionRound: 2, ...body });

    expect((await request({
      action: "update",
      reason: "运营确认标题需要面向渠道",
      changes: { title: "Channel-facing title" }
    })).status).toBe(201);
    expect((await request({ action: "exclude", reason: "运营确认该问题不适用于本渠道" })).status).toBe(201);
    expect((await request({ action: "restore", reason: "运营复核后恢复该问题" })).status).toBe(201);

    const db = await readDb();
    expect(db.issueModerations).toEqual([
      expect.objectContaining({ action: "update", reason: "运营确认标题需要面向渠道", actorName: "Owen", actorRole: "运营" }),
      expect.objectContaining({ action: "exclude", reason: "运营确认该问题不适用于本渠道", actorName: "Owen", actorRole: "运营" }),
      expect.objectContaining({ action: "restore", reason: "运营复核后恢复该问题", actorName: "Owen", actorRole: "运营" })
    ]);
    const detail = await testRequest().get("/api/reviews/department-task").set(operationHeaders);
    expect(detail.body.issues.find((item: any) => item.id === "issue-ai-current")).toMatchObject({
      title: "Channel-facing title",
      excluded: false
    });
  });

  it("blocks operations from advancing while an active must-fix issue remains", async () => {
    await seedDepartmentTask("operation_review");
    const blocked = await testRequest()
      .post("/api/reviews/department-task/workflow-actions")
      .set(operationHeaders)
      .send({ submissionRound: 2, action: "submit_operations" });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toContain("必须修改");

    expect((await testRequest()
      .post("/api/reviews/department-task/issues/issue-ai-current/moderations")
      .set(operationHeaders)
      .send({ submissionRound: 2, action: "exclude", reason: "运营确认不适用于本渠道" })).status).toBe(201);
    const advanced = await testRequest()
      .post("/api/reviews/department-task/workflow-actions")
      .set(operationHeaders)
      .send({ submissionRound: 2, action: "submit_operations" });
    expect(advanced.status).toBe(200);
    expect(advanced.body.task.status).toBe("final_review");
  });

  it("requires the actor role to own the current review stage and keeps designers and administrators read-only", async () => {
    const operationDuringDepartment = await testRequest()
      .post("/api/reviews/department-task/department-issues")
      .set(operationHeaders)
      .send(validDepartmentIssue());
    expect(operationDuringDepartment.status).toBe(409);

    await seedDepartmentTask("operation_review");
    const departmentDuringOperations = await testRequest()
      .post("/api/reviews/department-task/department-issues")
      .set(departmentHeaders)
      .send(validDepartmentIssue());
    expect(departmentDuringOperations.status).toBe(409);

    for (const readOnlyHeaders of [designerHeaders, adminHeaders]) {
      expect((await testRequest()
        .post("/api/reviews/department-task/department-issues")
        .set(readOnlyHeaders)
        .send(validDepartmentIssue())).status).toBe(403);
      expect((await testRequest()
        .post("/api/reviews/department-task/issues/issue-ai-current/moderations")
        .set(readOnlyHeaders)
        .send({ submissionRound: 2, action: "exclude", reason: "not allowed" })).status).toBe(403);
    }
  });
});

describe("effective issue resolver", () => {
  it("applies only matching task, round, and issue adjustments in chronological order without mutation", async () => {
    const reviewIssues = await import("../server/services/reviewIssues").catch(() => ({} as any));
    expect(reviewIssues.resolveEffectiveIssues).toEqual(expect.any(Function));

    const baseIssues = [issue()] as any[];
    const moderations = [
      moderation({ id: "late", action: "restore", createdAt: "2026-08-11T03:00:00.000Z" }),
      moderation({ id: "cross-round", submissionRound: 1, action: "update", after: { title: "Wrong round" }, createdAt: "2026-08-11T01:30:00.000Z" }),
      moderation({ id: "early", action: "update", after: { title: "Chronological title", mustFix: false }, createdAt: "2026-08-11T01:00:00.000Z" }),
      moderation({ id: "middle", action: "exclude", createdAt: "2026-08-11T02:00:00.000Z" }),
      moderation({ id: "cross-task", taskId: "other-task", action: "update", after: { title: "Wrong task" }, createdAt: "2026-08-11T02:30:00.000Z" }),
      moderation({ id: "cross-issue", issueId: "other-issue", action: "update", after: { title: "Wrong issue" }, createdAt: "2026-08-11T02:45:00.000Z" })
    ] as any[];
    const baseSnapshot = structuredClone(baseIssues);
    const moderationSnapshot = structuredClone(moderations);

    expect(reviewIssues.resolveEffectiveIssues(baseIssues, moderations)).toEqual([
      expect.objectContaining({ id: "issue-ai-current", title: "Chronological title", mustFix: false, excluded: false })
    ]);
    expect(baseIssues).toEqual(baseSnapshot);
    expect(moderations).toEqual(moderationSnapshot);
  });

  it("provides a reusable must-fix gate for the next lifecycle task", async () => {
    const reviewIssues = await import("../server/services/reviewIssues").catch(() => ({} as any));
    expect(reviewIssues.assertCanSubmitDepartmentReview).toEqual(expect.any(Function));
    const baseIssues = [
      issue({ id: "v1-must-fix", submissionRound: 1, mustFix: true }),
      issue({ id: "v2-clear", submissionRound: 2, mustFix: false }),
      issue({ id: "other-task-must-fix", taskId: "other-task", submissionRound: 2, mustFix: true })
    ] as any[];
    expect(() => reviewIssues.assertCanSubmitDepartmentReview(baseIssues, [], "department-task", 2)).not.toThrow();
    expect(() => reviewIssues.assertCanSubmitDepartmentReview([
      ...baseIssues,
      issue({ id: "v2-must-fix", submissionRound: 2, mustFix: true })
    ] as any[], [], "department-task", 2)).toThrow("必须修改");
    expect(() => reviewIssues.assertCanSubmitDepartmentReview(baseIssues, [], "other-task", 2)).toThrow("必须修改");
  });

  it("treats a legacy issue with no stored round as V1 without discarding its evidence", async () => {
    const reviewIssues = await import("../server/services/reviewIssues");
    const legacyIssue = issue({ id: "legacy-issue" }) as any;
    delete legacyIssue.submissionRound;
    const resolved = reviewIssues.resolveEffectiveIssues([legacyIssue], [
      moderation({ issueId: "legacy-issue", submissionRound: 1, action: "update", after: { title: "Legacy V1 update" } }) as any
    ]);

    expect(resolved).toEqual([
      expect.objectContaining({ id: "legacy-issue", submissionRound: 1, title: "Legacy V1 update", excluded: false })
    ]);
    expect(legacyIssue).not.toHaveProperty("submissionRound");
  });
});

function validDepartmentIssue() {
  return {
    submissionRound: 2,
    reason: "人工复核新增",
    frameId: "frame-v2",
    title: "Department issue",
    type: "排版规范",
    severity: "中等",
    description: "人工复核说明",
    suggestion: "调整字号层级",
    mustFix: false,
    annotationSuggestion: { type: "point", xPercent: 50, yPercent: 50 }
  };
}

function moderate(issueId: string, body: Record<string, unknown>) {
  return testRequest()
    .post(`/api/reviews/department-task/issues/${issueId}/moderations`)
    .set(departmentHeaders)
    .send({ submissionRound: 2, ...body });
}

function moderation(overrides: Record<string, unknown> = {}) {
  return {
    id: "moderation",
    taskId: "department-task",
    issueId: "issue-ai-current",
    submissionRound: 2,
    action: "exclude",
    reason: "audit",
    before: {},
    after: {},
    actorName: "Mina",
    actorRole: "部门负责人",
    createdAt: "2026-08-11T02:00:00.000Z",
    ...overrides
  };
}
