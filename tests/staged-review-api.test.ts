import { afterEach, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app, drainAiReviewJobsForTest } from "../server/index";
import { createEmptyDb, mutateDb, readDb } from "../server/db";
import { executeWorkflowAction } from "../server/services/reviewLifecycle";

const designerHeaders = headers("设计师", "Hale");
const departmentHeaders = headers("部门负责人", "Mina");
const operationsHeaders = headers("运营", "Owen");
const adminHeaders = headers("管理员", "Admin");

function headers(role: "设计师" | "部门负责人" | "运营" | "管理员", name: string) {
  return {
    "x-access-code": "emke.de",
    "x-actor-name": encodeURIComponent(name),
    "x-actor-role": encodeURIComponent(role)
  };
}

function task(status: string, submissionRound = 2) {
  return {
    id: "lifecycle-task",
    title: "Lifecycle review",
    contentType: "官网 Banner" as const,
    description: "",
    source: "upload" as const,
    status: status as any,
    priority: "普通" as const,
    submitterName: "Hale",
    submitterId: "Hale",
    submitterRole: "设计师" as const,
    aiTotalScore: 82,
    createdAt: "2026-08-10T00:00:00.000Z",
    updatedAt: "2026-08-11T00:00:00.000Z",
    submissionRound
  };
}

function issue(mustFix: boolean) {
  return {
    id: "current-issue",
    taskId: "lifecycle-task",
    reviewResultId: "result-v2",
    submissionRound: 2,
    title: "Current issue",
    type: "品牌一致性" as const,
    severity: "严重" as const,
    description: "Issue",
    suggestion: "Fix it",
    relatedStandardSource: "VIS",
    relatedStandardSection: "Brand",
    mustFix,
    resolutionStatus: "待解决" as const,
    origin: "ai" as const,
    createdAt: "2026-08-11T00:00:00.000Z"
  };
}

async function seed(status: string, options: { mustFix?: boolean; operationSupplement?: boolean } = {}) {
  await mutateDb((db) => {
    Object.assign(db, createEmptyDb());
    db.tasks.push(task(status));
    db.submissions.push(
      { id: "submission-v1", taskId: "lifecycle-task", submissionRound: 1, createdAt: "2026-08-10T00:00:00.000Z" },
      { id: "submission-v2", taskId: "lifecycle-task", submissionRound: 2, createdAt: "2026-08-11T00:00:00.000Z" }
    );
    db.frames.push({
      id: "frame-v2",
      taskId: "lifecycle-task",
      submissionRound: 2,
      figmaNodeId: "upload_1",
      pageName: "上传图片",
      frameName: "v2.png",
      width: 100,
      height: 100,
      thumbnailUrl: "data:image/png;base64,AA==",
      exportedImageUrl: "data:image/png;base64,AA==",
      selected: true,
      sortOrder: 0
    });
    db.results.push({
      id: "result-v2",
      taskId: "lifecycle-task",
      submissionRound: 2,
      totalScore: 82,
      conclusion: "AI evidence",
      dimensionScores: {} as any,
      rawAiResponse: { stable: true },
      createdAt: "2026-08-11T00:00:00.000Z"
    });
    db.issues.push(issue(Boolean(options.mustFix)));
    if (options.operationSupplement) {
      (db as any).reviewReturns.push({
        id: "return-operations",
        taskId: "lifecycle-task",
        submissionRound: 2,
        kind: "review_supplement",
        fromStage: "final_review",
        targetStage: "operation_review",
        resumeStage: "final_review",
        reason: "补充渠道审核依据",
        status: "open",
        actorName: "Final Reviewer",
        actorRole: "终审人员",
        createdAt: "2026-08-11T00:05:00.000Z"
      });
      (db as any).finalReviewShares.push({
        id: "share-current",
        taskId: "lifecycle-task",
        submissionRound: 2,
        publicId: "stable-public-id",
        status: "paused",
        createdAt: "2026-08-11T00:00:00.000Z",
        expiresAt: "2026-08-18T00:00:00.000Z"
      });
    }
  });
}

function actionHeaders(headersValue: Record<string, string>) {
  return request(app).post("/api/reviews/lifecycle-task/workflow-actions").set(headersValue);
}

beforeEach(async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "emke-staged-review-"));
  process.env.REVIEWS_DB_PATH = path.join(tempDir, "reviews.json");
  process.env.AI_CONFIG_PATH = path.join(tempDir, "ai-config.json");
  process.env.BRAND_STANDARD_UPLOAD_PATH = path.join(tempDir, "brand-standard.md");
  process.env.AI_REVIEW_DISABLE_BACKGROUND = "1";
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  delete process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH;
  await seed("department_review");
});

afterEach(async () => {
  await drainAiReviewJobsForTest();
  delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
  delete process.env.BRAND_STANDARD_UPLOAD_PATH;
});

describe("server-owned staged workflow actions", () => {
  it("provides the signed-share boundary for a final reviewer to pause final review and request an operations supplement", () => {
    const db = createEmptyDb();
    db.tasks.push(task("final_review"));
    db.finalReviewShares.push({
      id: "share-final",
      taskId: "lifecycle-task",
      submissionRound: 2,
      publicId: "stable-public-id",
      status: "active",
      createdAt: "2026-08-11T00:00:00.000Z",
      expiresAt: "2026-08-18T00:00:00.000Z"
    });

    const result = executeWorkflowAction(db, "lifecycle-task", {
      action: "request_review_supplement",
      submissionRound: 2,
      reason: "请运营补充渠道判断"
    }, { actorName: "Final Reviewer", actorRole: "终审人员" });

    expect(result.task.status).toBe("operation_review");
    expect(result.reviewReturn).toMatchObject({
      fromStage: "final_review",
      targetStage: "operation_review",
      resumeStage: "final_review",
      status: "open"
    });
    expect(db.finalReviewShares[0]).toMatchObject({ publicId: "stable-public-id", status: "paused" });
  });

  it("submits department review only when the current effective issue set has no must-fix item", async () => {
    const submitted = await actionHeaders(departmentHeaders).send({ action: "submit_department", submissionRound: 2 });

    expect(submitted.status).toBe(200);
    expect(submitted.body.task.status).toBe("operation_review");

    await seed("department_review", { mustFix: true });
    const blocked = await actionHeaders(departmentHeaders).send({ action: "submit_department", submissionRound: 2 });

    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toContain("必须修改");
    expect((await readDb()).tasks[0].status).toBe("department_review");
  });

  it("derives the next state on the server and rejects stale, role-mismatched, or client-selected destinations", async () => {
    const before = structuredClone(await readDb());
    const clientSelected = await actionHeaders(departmentHeaders).send({
      action: "submit_department",
      submissionRound: 2,
      targetStatus: "archived"
    });
    const wrongRole = await actionHeaders(adminHeaders).send({ action: "submit_department", submissionRound: 2 });
    const staleRound = await actionHeaders(departmentHeaders).send({ action: "submit_department", submissionRound: 1 });

    expect(clientSelected.status).toBe(400);
    expect(wrongRole.status).toBe(403);
    expect(staleRound.status).toBe(409);
    expect(await readDb()).toEqual(before);
  });

  it("allows multiple immutable operations reviews only in operations review and submits separately to final review", async () => {
    await seed("operation_review");

    const first = await request(app)
      .post("/api/reviews/lifecycle-task/operation-review")
      .set(operationsHeaders)
      .send({ focus: "渠道", comment: "检查渠道文案。" });
    const second = await request(app)
      .post("/api/reviews/lifecycle-task/operation-review")
      .set(operationsHeaders)
      .send({ comment: "补充时间信息。" });
    const submitted = await actionHeaders(operationsHeaders).send({ action: "submit_operations", submissionRound: 2 });
    const rejectedAfterSubmit = await request(app)
      .post("/api/reviews/lifecycle-task/operation-review")
      .set(operationsHeaders)
      .send({ comment: "不应写入。" });
    const db = await readDb() as any;

    expect([first.status, second.status]).toEqual([201, 201]);
    expect(submitted.status).toBe(200);
    expect(submitted.body.task.status).toBe("final_review");
    expect(rejectedAfterSubmit.status).toBe(409);
    expect(db.operationReviews).toHaveLength(2);
    expect(db.operationReviews.map((review: any) => review.comment)).toEqual(["检查渠道文案。", "补充时间信息。"]);
    expect(db.finalReviewShares).toHaveLength(1);
    expect(db.finalReviewShares[0]).toMatchObject({ taskId: "lifecycle-task", submissionRound: 2, status: "active" });
    expect(db.finalReviewShares[0]).not.toHaveProperty("credential");
    expect(db.finalReviewShares[0]).not.toHaveProperty("signature");
  });

  it("lets only the first concurrent transition succeed and creates one final share", async () => {
    await seed("operation_review");

    const responses = await Promise.all([
      actionHeaders(operationsHeaders).send({ action: "submit_operations", submissionRound: 2 }),
      actionHeaders(operationsHeaders).send({ action: "submit_operations", submissionRound: 2 })
    ]);
    const db = await readDb() as any;

    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(db.finalReviewShares.filter((share: any) => share.status === "active")).toHaveLength(1);
  });

  it("records a design return, revokes the current share, then resolves it when the designer resubmits a new round", async () => {
    await seed("operation_review");
    await mutateDb((db) => {
      (db as any).finalReviewShares.push({
        id: "share-to-revoke",
        taskId: "lifecycle-task",
        submissionRound: 2,
        publicId: "public-id",
        status: "active",
        createdAt: "2026-08-11T00:00:00.000Z",
        expiresAt: "2026-08-18T00:00:00.000Z"
      });
    });

    const returned = await actionHeaders(operationsHeaders).send({
      action: "request_design_revision",
      submissionRound: 2,
      reason: "主视觉必须修正"
    });
    const afterReturn = await readDb() as any;

    expect(returned.status).toBe(200);
    expect(returned.body.task.status).toBe("needs_revision");
    expect(afterReturn.reviewReturns).toHaveLength(1);
    expect(afterReturn.reviewReturns[0]).toMatchObject({
      kind: "design_revision",
      fromStage: "operation_review",
      targetStage: "designer",
      status: "open",
      reason: "主视觉必须修正"
    });
    expect(afterReturn.finalReviewShares[0].status).toBe("revoked");

    const resubmitted = await request(app)
      .post("/api/reviews/lifecycle-task/resubmit")
      .set(designerHeaders)
      .send({ images: [{ fileName: "v3.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" }] });
    const afterResubmit = await readDb() as any;

    expect(resubmitted.status).toBe(202);
    expect(resubmitted.body.task).toMatchObject({ submissionRound: 3, status: "ai_reviewing" });
    expect(afterResubmit.reviewReturns[0].status).toBe("resolved");
    expect(afterResubmit.reviewReturns[0].resolvedAt).toEqual(expect.any(String));
    expect(afterResubmit.submissions.map((submission: any) => submission.submissionRound)).toEqual([1, 2, 3]);
    expect(afterResubmit.jobs.filter((job: any) => job.submissionRound === 3)).toHaveLength(1);
  });

  it("allows a department reviewer to return only the department-stage design", async () => {
    const returned = await actionHeaders(departmentHeaders).send({
      action: "request_design_revision",
      submissionRound: 2,
      reason: "部门确认必须调整版式"
    });

    expect(returned.status).toBe(200);
    expect(returned.body.task.status).toBe("needs_revision");
    expect(returned.body.reviewReturn).toMatchObject({
      fromStage: "department_review",
      targetStage: "designer",
      actorRole: "部门负责人"
    });
  });

  it("returns operations to department for one supplement, then resumes operations without changing version or rerunning AI", async () => {
    await seed("operation_review");
    const before = await readDb();

    const requested = await actionHeaders(operationsHeaders).send({
      action: "request_review_supplement",
      submissionRound: 2,
      reason: "请补充部门判断依据"
    });
    const duplicate = await actionHeaders(operationsHeaders).send({
      action: "request_review_supplement",
      submissionRound: 2,
      reason: "重复请求"
    });
    const completed = await actionHeaders(departmentHeaders).send({
      action: "complete_review_supplement",
      submissionRound: 2
    });
    const db = await readDb() as any;

    expect(requested.status).toBe(200);
    expect(requested.body.task.status).toBe("department_review");
    expect(duplicate.status).toBe(409);
    expect(completed.status).toBe(200);
    expect(completed.body.task.status).toBe("operation_review");
    expect(db.reviewReturns).toHaveLength(1);
    expect(db.reviewReturns[0]).toMatchObject({
      kind: "review_supplement",
      fromStage: "operation_review",
      targetStage: "department_review",
      resumeStage: "operation_review",
      status: "resolved"
    });
    expect(db.tasks[0].submissionRound).toBe(2);
    expect(db.results).toEqual(before.results);
    expect(db.jobs).toEqual(before.jobs);
  });

  it("allows operations to append and complete a final-review supplement, reusing the paused share without a new version or AI run", async () => {
    await seed("operation_review", { operationSupplement: true });
    const before = await readDb() as any;

    const review = await request(app)
      .post("/api/reviews/lifecycle-task/operation-review")
      .set(operationsHeaders)
      .send({ comment: "已补充渠道审核依据。" });
    const completed = await actionHeaders(operationsHeaders).send({
      action: "complete_review_supplement",
      submissionRound: 2
    });
    const db = await readDb() as any;

    expect(review.status).toBe(201);
    expect(completed.status).toBe(200);
    expect(completed.body.task.status).toBe("final_review");
    expect(db.reviewReturns[0].status).toBe("resolved");
    expect(db.finalReviewShares).toHaveLength(1);
    expect(db.finalReviewShares[0]).toMatchObject({ publicId: "stable-public-id", status: "active" });
    expect(Date.parse(db.finalReviewShares[0].expiresAt)).toBeGreaterThan(Date.parse(before.finalReviewShares[0].expiresAt));
    expect(db.tasks[0].submissionRound).toBe(2);
    expect(db.results).toEqual(before.results);
    expect(db.jobs).toEqual(before.jobs);
  });

  it("keeps both retired mutation endpoints at 410 without changing data", async () => {
    const before = structuredClone(await readDb());
    const director = await request(app).post("/api/reviews/lifecycle-task/director-decision").set(departmentHeaders).send({ decision: "通过" });
    const administrator = await request(app).post("/api/reviews/lifecycle-task/admin-approve").set(adminHeaders).send({ reason: "approve" });

    expect(director.status).toBe(410);
    expect(administrator.status).toBe(410);
    expect(await readDb()).toEqual(before);
  });
});
