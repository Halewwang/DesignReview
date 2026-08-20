import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app, drainAiReviewJobsForTest } from "../server/index";
import { createEmptyDb, mutateDb, readDb } from "../server/db";
import { executeWorkflowAction, ReviewLifecycleRequestError } from "../server/services/reviewLifecycle";
import { startTestApiServer } from "./helpers/testApiServer";

let testApi: Awaited<ReturnType<typeof startTestApiServer>>;

function testRequest() {
  return testApi.request;
}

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
        finalReviewShareId: "share-current",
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
  return testRequest().post("/api/reviews/lifecycle-task/workflow-actions").set(headersValue);
}

function captureLifecycleError(run: () => unknown) {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ReviewLifecycleRequestError);
    return error as ReviewLifecycleRequestError;
  }
  throw new Error("Expected lifecycle action to fail");
}

beforeAll(async () => {
  testApi = await startTestApiServer(app);
});

afterAll(async () => {
  await testApi.close();
});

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
  vi.useRealTimers();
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
      finalReviewShareId: "share-final",
      status: "open"
    });
    expect(db.finalReviewShares[0]).toMatchObject({ publicId: "stable-public-id", status: "paused" });
  });

  it("rejects a final-review operations supplement unless the current round has exactly one active share", () => {
    const share = (id: string, status: "active" | "paused") => ({
      id,
      taskId: "lifecycle-task",
      submissionRound: 2,
      publicId: `public-${id}`,
      status,
      createdAt: "2026-08-11T00:00:00.000Z",
      expiresAt: "2026-08-18T00:00:00.000Z"
    } as const);
    const cases = [
      { name: "missing", shares: [] },
      { name: "paused only", shares: [share("paused", "paused")] },
      { name: "multiple active", shares: [share("active-1", "active"), share("active-2", "active")] },
      { name: "active plus paused", shares: [share("active", "active"), share("paused", "paused")] }
    ];

    for (const testCase of cases) {
      const db = createEmptyDb();
      db.tasks.push(task("final_review"));
      db.finalReviewShares.push(...testCase.shares);
      const before = structuredClone(db);

      const error = captureLifecycleError(() => executeWorkflowAction(db, "lifecycle-task", {
        action: "request_review_supplement",
        submissionRound: 2,
        reason: "请运营补充判断"
      }, { actorName: "Final Reviewer", actorRole: "终审人员" }));
      expect(error.status, testCase.name).toBe(409);
      expect(db, testCase.name).toEqual(before);
    }
  });

  it("submits department review only when the current effective issue set has no must-fix item", async () => {
    const submitted = await actionHeaders(departmentHeaders).send({ action: "submit_department", submissionRound: 2 });

    expect(submitted.status).toBe(200);
    expect(submitted.body.task.status).toBe("operation_review");

    await seed("department_review", { mustFix: true });
    const blockedBefore = structuredClone(await readDb());
    const blocked = await actionHeaders(departmentHeaders).send({ action: "submit_department", submissionRound: 2 });

    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toContain("必须修改");
    expect(await readDb()).toEqual(blockedBefore);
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

    const first = await testRequest()
      .post("/api/reviews/lifecycle-task/operation-review")
      .set(operationsHeaders)
      .send({ submissionRound: 2, focus: "渠道", comment: "检查渠道文案。" });
    const second = await testRequest()
      .post("/api/reviews/lifecycle-task/operation-review")
      .set(operationsHeaders)
      .send({ submissionRound: 2, comment: "补充时间信息。" });
    const submitted = await actionHeaders(operationsHeaders).send({ action: "submit_operations", submissionRound: 2 });
    const rejectedAfterSubmit = await testRequest()
      .post("/api/reviews/lifecycle-task/operation-review")
      .set(operationsHeaders)
      .send({ submissionRound: 2, comment: "不应写入。" });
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

  it("rejects a delayed V2 operations review after the task advances to V3 without any write", async () => {
    await seed("operation_review");
    await mutateDb((db) => {
      db.tasks[0].submissionRound = 3;
      db.submissions.push({
        id: "submission-v3",
        taskId: "lifecycle-task",
        submissionRound: 3,
        createdAt: "2026-08-11T01:00:00.000Z"
      });
    });
    const before = structuredClone(await readDb());

    const response = await testRequest()
      .post("/api/reviews/lifecycle-task/operation-review")
      .set(operationsHeaders)
      .send({ submissionRound: 2, comment: "来自旧页面的延迟请求" });

    expect(response.status).toBe(409);
    expect(response.body.error).toContain("版本");
    expect(await readDb()).toEqual(before);
  });

  it("requires an exact positive integer round and rejects unknown operations-review fields without any write", async () => {
    const invalidBodies = [
      { comment: "缺少版本" },
      { submissionRound: 0, comment: "零版本" },
      { submissionRound: 1.5, comment: "小数版本" },
      { submissionRound: "2", comment: "文字版本" },
      { submissionRound: 2, comment: "多余字段", targetStatus: "final_review" }
    ];

    for (const body of invalidBodies) {
      await seed("operation_review");
      const before = structuredClone(await readDb());
      const response = await testRequest()
        .post("/api/reviews/lifecycle-task/operation-review")
        .set(operationsHeaders)
        .send(body);

      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(await readDb(), JSON.stringify(body)).toEqual(before);
    }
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
      db.frames.push({
        id: "frame-v1-history",
        taskId: "lifecycle-task",
        submissionRound: 1,
        figmaNodeId: "upload_history",
        pageName: "上传图片",
        frameName: "v1-history.png",
        width: 100,
        height: 100,
        selected: true,
        sortOrder: 0
      });
      db.results.push({
        id: "result-v1-history",
        taskId: "lifecycle-task",
        submissionRound: 1,
        totalScore: 70,
        conclusion: "Historical result",
        dimensionScores: {} as any,
        rawAiResponse: { historical: true },
        createdAt: "2026-08-10T00:00:00.000Z"
      });
      db.issues.push({ ...issue(false), id: "issue-v1-history", submissionRound: 1, reviewResultId: "result-v1-history" });
      db.operationReviews.push({
        id: "operation-review-history",
        taskId: "lifecycle-task",
        submissionRound: 1,
        reviewerName: "Owen",
        comment: "Historical operations review",
        focus: "History",
        createdAt: "2026-08-10T01:00:00.000Z"
      });
      db.finalReviewShares.push({
        id: "share-v1-history",
        taskId: "lifecycle-task",
        submissionRound: 1,
        publicId: "public-v1-history",
        status: "revoked",
        createdAt: "2026-08-10T00:00:00.000Z",
        expiresAt: "2026-08-17T00:00:00.000Z"
      });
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
    const historicalBefore = structuredClone(await readDb()) as any;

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

    const resubmitted = await testRequest()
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
    for (const collection of ["frames", "results", "issues", "operationReviews"] as const) {
      const historicalRecords = historicalBefore[collection].filter((record: any) => record.submissionRound <= 2);
      expect(afterResubmit[collection]).toEqual(expect.arrayContaining(historicalRecords));
    }
    expect(afterResubmit.finalReviewShares.map((share: any) => share.id)).toEqual(expect.arrayContaining([
      "share-v1-history",
      "share-to-revoke"
    ]));
    expect(afterResubmit.finalReviewShares.find((share: any) => share.id === "share-v1-history"))
      .toEqual(historicalBefore.finalReviewShares.find((share: any) => share.id === "share-v1-history"));
    expect(afterResubmit.finalReviewShares.find((share: any) => share.id === "share-to-revoke"))
      .toMatchObject({ publicId: "public-id", submissionRound: 2, status: "revoked" });
  });

  it("reserves the final-review share's revision-requested terminal state for a final reviewer design return", () => {
    const db = createEmptyDb();
    db.tasks.push(task("final_review"));
    db.finalReviewShares.push({
      id: "share-terminal-return",
      taskId: "lifecycle-task",
      submissionRound: 2,
      publicId: "public-terminal-return",
      status: "active",
      createdAt: "2026-08-11T00:00:00.000Z",
      expiresAt: "2026-08-18T00:00:00.000Z"
    });

    executeWorkflowAction(db, "lifecycle-task", {
      action: "request_design_revision",
      submissionRound: 2,
      reason: "终审确认必须返修"
    }, { actorName: "Final Reviewer", actorRole: "终审人员" });

    expect(db.finalReviewShares[0]).toMatchObject({
      id: "share-terminal-return",
      publicId: "public-terminal-return",
      status: "revision_requested",
      outcome: "revision_requested"
    });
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

  it("normalizes a persisted legacy director stage before real department workflow actions", async () => {
    const writeLegacyDatabase = () => {
      const legacy = createEmptyDb();
      legacy.tasks.push(task("director_review"));
      fs.writeFileSync(process.env.REVIEWS_DB_PATH!, JSON.stringify(legacy, null, 2));
    };

    writeLegacyDatabase();
    expect((await readDb()).tasks[0].status).toBe("department_review");
    const submitted = await actionHeaders(departmentHeaders).send({ action: "submit_department", submissionRound: 2 });
    expect(submitted.status).toBe(200);
    expect(submitted.body.task.status).toBe("operation_review");

    writeLegacyDatabase();
    const returned = await actionHeaders(departmentHeaders).send({
      action: "request_design_revision",
      submissionRound: 2,
      reason: "旧任务需要返修"
    });
    expect(returned.status).toBe(200);
    expect(returned.body.reviewReturn).toMatchObject({
      fromStage: "department_review",
      targetStage: "designer",
      actorRole: "部门负责人"
    });
    expect((await readDb()).tasks[0].status).toBe("needs_revision");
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
    const beforeForbiddenAppend = structuredClone(await readDb());
    const forbiddenAppend = await testRequest()
      .post("/api/reviews/lifecycle-task/operation-review")
      .set(operationsHeaders)
      .send({ submissionRound: 2, comment: "部门补充期间不应追加" });
    const afterForbiddenAppend = await readDb();
    const completed = await actionHeaders(departmentHeaders).send({
      action: "complete_review_supplement",
      submissionRound: 2
    });
    const db = await readDb() as any;

    expect(requested.status).toBe(200);
    expect(requested.body.task.status).toBe("department_review");
    expect(duplicate.status).toBe(409);
    expect(forbiddenAppend.status).toBe(409);
    expect(afterForbiddenAppend).toEqual(beforeForbiddenAppend);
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

  it("rejects every workflow action under the wrong role or stage without side effects", () => {
    const departmentSupplement = () => ({
      id: "department-supplement",
      taskId: "lifecycle-task",
      submissionRound: 2,
      kind: "review_supplement" as const,
      fromStage: "operation_review" as const,
      targetStage: "department_review" as const,
      resumeStage: "operation_review" as const,
      reason: "补充部门判断",
      status: "open" as const,
      actorName: "Owen",
      actorRole: "运营" as const,
      createdAt: "2026-08-11T00:00:00.000Z"
    });
    const cases = [
      { name: "submit department wrong role", status: "department_review", actorRole: "运营", action: "submit_department", expectedStatus: 403 },
      { name: "submit department wrong stage", status: "operation_review", actorRole: "部门负责人", action: "submit_department", expectedStatus: 409 },
      { name: "submit operations wrong role", status: "operation_review", actorRole: "部门负责人", action: "submit_operations", expectedStatus: 403 },
      { name: "submit operations wrong stage", status: "department_review", actorRole: "运营", action: "submit_operations", expectedStatus: 409 },
      { name: "design return wrong role", status: "department_review", actorRole: "设计师", action: "request_design_revision", reason: "返修", expectedStatus: 403 },
      { name: "department design return wrong stage", status: "operation_review", actorRole: "部门负责人", action: "request_design_revision", reason: "返修", expectedStatus: 409 },
      { name: "operations design return wrong stage", status: "department_review", actorRole: "运营", action: "request_design_revision", reason: "返修", expectedStatus: 409 },
      { name: "final design return wrong stage", status: "operation_review", actorRole: "终审人员", action: "request_design_revision", reason: "返修", expectedStatus: 409 },
      { name: "review supplement wrong role", status: "operation_review", actorRole: "部门负责人", action: "request_review_supplement", reason: "补充", expectedStatus: 403 },
      { name: "operations supplement wrong stage", status: "department_review", actorRole: "运营", action: "request_review_supplement", reason: "补充", expectedStatus: 409 },
      { name: "final supplement wrong stage", status: "operation_review", actorRole: "终审人员", action: "request_review_supplement", reason: "补充", expectedStatus: 409 },
      { name: "complete supplement wrong role", status: "department_review", actorRole: "运营", action: "complete_review_supplement", reviewReturn: departmentSupplement(), expectedStatus: 403 },
      { name: "complete supplement wrong stage", status: "operation_review", actorRole: "部门负责人", action: "complete_review_supplement", reviewReturn: departmentSupplement(), expectedStatus: 409 }
    ] as const;

    for (const testCase of cases) {
      const db = createEmptyDb();
      db.tasks.push(task(testCase.status));
      if ("reviewReturn" in testCase) db.reviewReturns.push(testCase.reviewReturn);
      const before = structuredClone(db);
      let caught: unknown;
      try {
        executeWorkflowAction(db, "lifecycle-task", {
          action: testCase.action,
          submissionRound: 2,
          ...("reason" in testCase ? { reason: testCase.reason } : {})
        } as any, { actorName: "Reviewer", actorRole: testCase.actorRole });
      } catch (error) {
        caught = error;
      }
      expect((caught as any)?.status, testCase.name).toBe(testCase.expectedStatus);
      expect(db, testCase.name).toEqual(before);
    }
  });

  it("allows operations to append and complete a final-review supplement, reusing the paused share without a new version or AI run", async () => {
    await seed("operation_review", { operationSupplement: true });
    const before = await readDb() as any;
    const completedAt = "2026-08-11T03:04:05.000Z";
    vi.useFakeTimers();
    vi.setSystemTime(new Date(completedAt));

    const review = await testRequest()
      .post("/api/reviews/lifecycle-task/operation-review")
      .set(operationsHeaders)
      .send({ submissionRound: 2, comment: "已补充渠道审核依据。" });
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
    expect(db.finalReviewShares[0]).toMatchObject({ id: "share-current", publicId: "stable-public-id", status: "active" });
    expect(db.finalReviewShares[0].expiresAt).toBe("2026-08-18T03:04:05.000Z");
    expect(db.tasks[0].submissionRound).toBe(2);
    expect(db.results).toEqual(before.results);
    expect(db.jobs).toEqual(before.jobs);
  });

  it("keeps a final-review operations supplement paused until active must-fix issues are excluded", async () => {
    await seed("operation_review", { operationSupplement: true, mustFix: true });

    const blocked = await actionHeaders(operationsHeaders).send({
      action: "complete_review_supplement",
      submissionRound: 2
    });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toContain("必须修改");
    expect((await readDb() as any).reviewReturns[0].status).toBe("open");
    expect((await readDb() as any).finalReviewShares[0].status).toBe("paused");

    const excluded = await testRequest()
      .post("/api/reviews/lifecycle-task/issues/current-issue/moderations")
      .set(operationsHeaders)
      .send({ submissionRound: 2, action: "exclude", reason: "运营确认该必改项不适用于本渠道" });
    expect(excluded.status).toBe(201);

    const completed = await actionHeaders(operationsHeaders).send({
      action: "complete_review_supplement",
      submissionRound: 2
    });
    expect(completed.status).toBe(200);
    expect(completed.body.task.status).toBe("final_review");
    expect((await readDb() as any).reviewReturns[0].status).toBe("resolved");
    expect((await readDb() as any).finalReviewShares[0].status).toBe("active");
  });

  it("allows a final-review operations supplement to finish after a moderation removes must-fix", async () => {
    await seed("operation_review", { operationSupplement: true, mustFix: true });

    const blocked = await actionHeaders(operationsHeaders).send({
      action: "complete_review_supplement",
      submissionRound: 2
    });
    expect(blocked.status).toBe(409);

    const updated = await testRequest()
      .post("/api/reviews/lifecycle-task/issues/current-issue/moderations")
      .set(operationsHeaders)
      .send({
        submissionRound: 2,
        action: "update",
        reason: "运营确认此项为优化建议，不要求阻断终审",
        changes: { mustFix: false }
      });
    expect(updated.status).toBe(201);
    expect(updated.body.effectiveIssue).toMatchObject({ id: "current-issue", excluded: false, mustFix: false });

    const completed = await actionHeaders(operationsHeaders).send({
      action: "complete_review_supplement",
      submissionRound: 2
    });
    expect(completed.status).toBe(200);
    expect(completed.body.task.status).toBe("final_review");
    expect((await readDb() as any).reviewReturns[0].status).toBe("resolved");
    expect((await readDb() as any).finalReviewShares[0].status).toBe("active");
  });

  it("refuses to complete a final-review supplement unless the linked original share is the only paused current-round share", () => {
    const share = (id: string, status: "active" | "paused") => ({
      id,
      taskId: "lifecycle-task",
      submissionRound: 2,
      publicId: `public-${id}`,
      status,
      createdAt: "2026-08-11T00:00:00.000Z",
      expiresAt: "2026-08-18T00:00:00.000Z"
    } as const);
    const cases = [
      { name: "missing", shares: [] },
      { name: "wrong paused share", shares: [share("other", "paused")] },
      { name: "duplicate paused", shares: [share("linked", "paused"), share("other", "paused")] },
      { name: "active plus paused", shares: [share("linked", "paused"), share("other", "active")] }
    ];

    for (const testCase of cases) {
      const db = createEmptyDb();
      db.tasks.push(task("operation_review"));
      db.reviewReturns.push({
        id: "return-final-supplement",
        taskId: "lifecycle-task",
        submissionRound: 2,
        kind: "review_supplement",
        fromStage: "final_review",
        targetStage: "operation_review",
        resumeStage: "final_review",
        reason: "请补充运营判断",
        status: "open",
        actorName: "Final Reviewer",
        actorRole: "终审人员",
        finalReviewShareId: "linked",
        createdAt: "2026-08-11T00:05:00.000Z"
      } as any);
      db.finalReviewShares.push(...testCase.shares);
      const before = structuredClone(db);

      const error = captureLifecycleError(() => executeWorkflowAction(db, "lifecycle-task", {
        action: "complete_review_supplement",
        submissionRound: 2
      }, { actorName: "Owen", actorRole: "运营" }));
      expect(error.status, testCase.name).toBe(409);
      expect(db, testCase.name).toEqual(before);
    }
  });

  it("keeps both retired mutation endpoints at 410 without changing data", async () => {
    const before = structuredClone(await readDb());
    const director = await testRequest().post("/api/reviews/lifecycle-task/director-decision").set(departmentHeaders).send({ decision: "通过" });
    const administrator = await testRequest().post("/api/reviews/lifecycle-task/admin-approve").set(adminHeaders).send({ reason: "approve" });

    expect(director.status).toBe(410);
    expect(administrator.status).toBe(410);
    expect(await readDb()).toEqual(before);
  });
});
