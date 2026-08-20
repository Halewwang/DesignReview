import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { administratorAccountIds, app, departmentLeadAccountIds, designerAccountIds, drainAiReviewJobsForTest, operationsAccountIds } from "../server/index";
import { createEmptyDb, getStorageMode, isDurableStorage, mutateDb, readDb, readSessions } from "../server/db";
import { startTestApiServer } from "./helpers/testApiServer";

let testApi: Awaited<ReturnType<typeof startTestApiServer>>;

function testRequest() {
  return testApi.request;
}

const designerHeaders = {
  "x-access-code": "emke.de",
  "x-actor-name": encodeURIComponent("Hale"),
  "x-actor-role": encodeURIComponent("设计师")
};
const adminHeaders = {
  "x-access-code": "emke.de",
  "x-actor-name": encodeURIComponent("Admin"),
  "x-actor-role": encodeURIComponent("管理员")
};

async function issueSession(role: "设计师" | "部门负责人" | "运营" | "管理员", name: string) {
  const response = await testRequest()
    .post("/api/access")
    .send({ accessCode: "emke.de", role, name });

  expect(response.status).toBe(200);
  return response.body.session.token as string;
}

async function seedOperationReviewTask() {
  await mutateDb((db) => {
    const sessions = db.sessions;
    Object.assign(db, createEmptyDb());
    db.sessions = sessions;
    db.tasks.push({
      id: "task_ops_review",
      title: "Operations supplemental review",
      contentType: "官网 Banner",
      description: "Stable workflow state",
      source: "upload",
      status: "operation_review",
      priority: "加急",
      submitterName: "Hale",
      submitterId: "EMKE-Hale",
      submitterRole: "设计师",
      aiTotalScore: 72,
      finalDecision: "退回",
      finalReason: "等待补充评价",
      createdAt: "2026-07-16T00:00:00.000Z",
      updatedAt: "2026-07-16T01:00:00.000Z",
      submissionRound: 2
    });
  });
}

function fileSnapshot(filePath: string) {
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : null;
}

beforeAll(async () => {
  testApi = await startTestApiServer(app);
});

afterAll(async () => {
  await testApi.close();
});

beforeEach(async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "emke-api-storage-"));
  process.env.REVIEWS_DB_PATH = path.join(tempDir, "reviews.json");
  process.env.AI_CONFIG_PATH = path.join(tempDir, "ai-config.json");
  process.env.BRAND_STANDARD_UPLOAD_PATH = path.join(tempDir, "brand-standard.md");
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  delete process.env.AI_PROVIDER_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
  delete process.env.AI_REVIEW_BACKGROUND_DELAY_MS;
  delete process.env.REVIEW_ADMIN_ACCESS_CODE;
  delete process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH;
  process.env.REVIEW_ALLOW_UNPROVISIONED_LOGIN = "1";
  await mutateDb((db) => Object.assign(db, createEmptyDb()));
});

afterEach(async () => {
  await drainAiReviewJobsForTest();
  delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
  delete process.env.AI_REVIEW_BACKGROUND_DELAY_MS;
  delete process.env.BRAND_STANDARD_UPLOAD_PATH;
});

describe("API validation and health", () => {
  it("issues and revokes an opaque server-owned session", async () => {
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "0";
    const access = await testRequest()
      .post("/api/access")
      .send({ accessCode: "Designer", accountId: "Kelly" });

    expect(access.status).toBe(200);
    expect(access.body.session).toMatchObject({
      token: expect.any(String),
      role: "设计师",
      name: "Kelly",
      userId: "Kelly",
      expiresAt: expect.any(String)
    });
    expect(access.body.session).not.toHaveProperty("accessCode");

    const authorization = { Authorization: `Bearer ${access.body.session.token}` };
    expect((await testRequest().get("/api/reviews").set(authorization)).status).toBe(200);
    expect((await testRequest().delete("/api/session").set(authorization)).status).toBe(200);
    expect((await testRequest().get("/api/reviews").set(authorization)).status).toBe(401);
  });

  it("keeps session writes out of the review document", async () => {
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "0";
    fs.writeFileSync(process.env.REVIEWS_DB_PATH!, JSON.stringify(createEmptyDb(), null, 2));
    await mutateDb((db) => {
      db.logs.push({
        id: "log_review_payload",
        actorName: "Hale",
        actorRole: "设计师",
        action: "review payload must not be rewritten by login",
        createdAt: "2026-08-05T00:00:00.000Z"
      });
    });
    const reviewPath = process.env.REVIEWS_DB_PATH!;
    const beforeLogin = fileSnapshot(reviewPath);

    const access = await testRequest()
      .post("/api/access")
      .send({ accessCode: "Designer", accountId: "Kelly" });

    expect(access.status).toBe(200);
    expect(fileSnapshot(reviewPath)).toBe(beforeLogin);

    const authorization = { Authorization: `Bearer ${access.body.session.token}` };
    expect((await testRequest().delete("/api/session").set(authorization)).status).toBe(200);
    expect(fileSnapshot(reviewPath)).toBe(beforeLogin);
  });

  it("initializes session storage without reading the legacy review document", async () => {
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "0";
    const reviewPath = process.env.REVIEWS_DB_PATH!;
    const legacyPayload = "legacy review payload must not be read during login";
    fs.writeFileSync(reviewPath, legacyPayload);

    try {
      const access = await testRequest()
        .post("/api/access")
        .send({ accessCode: "emke.de", role: "运营", name: "Ops" });

      expect(access.status).toBe(200);
      expect(access.body.session).toMatchObject({ role: "运营", name: "Ops" });
      expect(fileSnapshot(reviewPath)).toBe(legacyPayload);
    } finally {
      fs.writeFileSync(reviewPath, JSON.stringify(createEmptyDb(), null, 2));
    }
  });

  it("issues an operations session with the standard access code", async () => {
    const response = await testRequest()
      .post("/api/access")
      .send({ accessCode: "emke.de", role: "运营", name: "Ops" });

    expect(response.status).toBe(200);
    expect(response.body.session).toMatchObject({ role: "运营", name: "Ops", userId: "Ops" });
    expect(response.body.session.token).toEqual(expect.any(String));
  });

  it("issues a department session with the standard access code and rejects unknown roles", async () => {
    const department = await testRequest()
      .post("/api/access")
      .send({ accessCode: "emke.de", role: "部门负责人", name: "Department Lead" });
    const unknown = await testRequest()
      .post("/api/access")
      .send({ accessCode: "emke.de", role: "设计总监", name: "Legacy Director" });

    expect(department.status).toBe(200);
    expect(department.body.session).toMatchObject({ role: "部门负责人", name: "Department Lead", userId: "Department Lead" });
    expect(unknown.status).toBe(401);
  });

  it("derives the role from each provisioned account and rejects unlisted accounts in production mode", async () => {
    process.env.REVIEW_ALLOW_UNPROVISIONED_LOGIN = "0";

    for (const accountId of designerAccountIds) {
      const response = await testRequest().post("/api/access").send({ accountId, accessCode: "Designer" });
      expect(response.status).toBe(200);
      expect(response.body.session).toMatchObject({ role: "设计师", name: accountId, userId: accountId });
    }
    for (const accountId of administratorAccountIds) {
      const response = await testRequest().post("/api/access").send({ accountId, accessCode: "admin" });
      expect(response.status).toBe(200);
      expect(response.body.session).toMatchObject({ role: "管理员", name: accountId, userId: accountId });
    }
    for (const accountId of operationsAccountIds) {
      const response = await testRequest().post("/api/access").send({ accountId, accessCode: "Operations" });
      expect(response.status).toBe(200);
      expect(response.body.session).toMatchObject({ role: "运营", name: accountId, userId: accountId });
    }
    for (const accountId of departmentLeadAccountIds) {
      const response = await testRequest().post("/api/access").send({ accountId, accessCode: "Manager" });
      expect(response.status).toBe(200);
      expect(response.body.session).toMatchObject({ role: "部门负责人", name: accountId, userId: accountId });
    }

    const unlisted = await testRequest().post("/api/access").send({ accountId: "Unlisted", accessCode: "Designer" });
    const wrongCode = await testRequest().post("/api/access").send({ accountId: "Mayson", accessCode: "Designer" });
    const haleAdministrator = await testRequest().post("/api/access").send({ accountId: "Hale", accessCode: "admin" });
    const haleDepartmentLead = await testRequest().post("/api/access").send({ accountId: "Hale", accessCode: "Manager" });
    expect(unlisted.status).toBe(401);
    expect(wrongCode.status).toBe(401);
    expect(haleAdministrator.body.session).toMatchObject({ role: "管理员", name: "Hale" });
    expect(haleDepartmentLead.body.session).toMatchObject({ role: "部门负责人", name: "Hale" });
  });

  it.each(["设计总监", "未知角色"])("rejects a persisted bearer session with the unsupported %s role", async (role) => {
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "0";
    const token = await issueSession("设计师", "Legacy User");
    const sessionsPath = path.join(path.dirname(process.env.REVIEWS_DB_PATH!), "sessions.json");
    const sessions = JSON.parse(fs.readFileSync(sessionsPath, "utf8"));
    sessions[0].role = role;
    fs.writeFileSync(sessionsPath, JSON.stringify(sessions, null, 2));

    const response = await testRequest()
      .get("/api/reviews")
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(401);
  });

  it("filters malformed legacy sessions while preserving a valid legacy session", async () => {
    const validSession = {
      id: "session-valid",
      tokenHash: "valid-token-hash",
      role: "部门负责人" as const,
      name: "Department Lead",
      userId: "department-lead",
      createdAt: "2026-08-11T00:00:00.000Z",
      expiresAt: "2026-08-12T00:00:00.000Z"
    };
    await mutateDb((db) => {
      db.sessions.push(
        validSession,
        { ...validSession, id: "session-retired", role: "设计总监" } as any,
        { ...validSession, id: "session-unknown", role: "未知角色" } as any,
        { ...validSession, id: "session-missing-token", tokenHash: "" }
      );
    });

    expect(await readSessions()).toEqual([validSession]);
  });

  it("requires the role-specific administrator code for legacy header access", async () => {
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "1";
    process.env.REVIEW_ADMIN_ACCESS_CODE = "admin-secret";
    const ordinaryCodeAdminHeaders = { ...adminHeaders, "x-access-code": "emke.de" };
    const dedicatedCodeAdminHeaders = { ...adminHeaders, "x-access-code": "admin-secret" };

    const rejectedRead = await testRequest().get("/api/settings").set(ordinaryCodeAdminHeaders);
    const rejectedWrite = await testRequest()
      .post("/api/settings/ai-config")
      .set(ordinaryCodeAdminHeaders)
      .send({ providerName: "Denied", baseURL: "https://example.com/v1", model: "denied", apiKey: "denied" });
    const acceptedRead = await testRequest().get("/api/settings").set(dedicatedCodeAdminHeaders);

    expect(rejectedRead.status).toBe(401);
    expect(rejectedWrite.status).toBe(401);
    expect(acceptedRead.status).toBe(200);
  });

  it.each(["设计总监", "未知角色"])("rejects legacy header access with the unsupported %s role", async (role) => {
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "1";
    const response = await testRequest()
      .get("/api/reviews")
      .set({ ...designerHeaders, "x-actor-role": encodeURIComponent(role) });

    expect(response.status).toBe(401);
  });

  it("limits task reads by the authenticated session role and identity", async () => {
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "0";
    const designerAccess = await testRequest()
      .post("/api/access")
      .send({ accessCode: "emke.de", role: "设计师", name: "EMKE-Hale" });
    const operationsAccess = await testRequest()
      .post("/api/access")
      .send({ accessCode: "emke.de", role: "运营", name: "Ops" });

    await mutateDb((db) => {
      const sessions = db.sessions;
      Object.assign(db, createEmptyDb());
      db.sessions = sessions;
      db.tasks.push(
        {
          id: "task_hale",
          title: "Hale task",
          contentType: "官网 Banner",
          description: "",
          source: "upload",
          status: "needs_revision",
          priority: "普通",
          submitterName: "Hale",
          submitterId: "EMKE-Hale",
          submitterRole: "设计师",
          createdAt: "2026-07-16T00:00:00.000Z",
          updatedAt: "2026-07-16T00:00:00.000Z",
          submissionRound: 1
        },
        {
          id: "task_other",
          title: "Other task",
          contentType: "官网 Banner",
          description: "",
          source: "upload",
          status: "needs_revision",
          priority: "普通",
          submitterName: "Other",
          submitterId: "Other",
          submitterRole: "设计师",
          createdAt: "2026-07-16T00:00:00.000Z",
          updatedAt: "2026-07-16T00:00:00.000Z",
          submissionRound: 1
        }
      );
    });

    const designerAuthorization = { Authorization: `Bearer ${designerAccess.body.session.token}` };
    const operationsAuthorization = { Authorization: `Bearer ${operationsAccess.body.session.token}` };
    const designerList = await testRequest().get("/api/reviews").set(designerAuthorization);
    const operationsList = await testRequest().get("/api/reviews").set(operationsAuthorization);
    const designerOtherDetail = await testRequest().get("/api/reviews/task_other").set(designerAuthorization);
    const operationsOtherDetail = await testRequest().get("/api/reviews/task_other").set(operationsAuthorization);

    expect(designerList.body.map((task: { id: string }) => task.id)).toEqual(["task_hale"]);
    expect(operationsList.body.map((task: { id: string }) => task.id).sort()).toEqual(["task_hale", "task_other"]);
    expect(designerOtherDetail.status).toBe(403);
    expect(operationsOtherDetail.status).toBe(200);
  });

  it("does not trust actor role headers when legacy test auth is disabled", async () => {
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "0";

    const response = await testRequest().get("/api/settings").set(adminHeaders);

    expect(response.status).toBe(401);
  });

  it("requires the separate administrator code when it is configured", async () => {
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "0";
    process.env.REVIEW_ADMIN_ACCESS_CODE = "admin-secret";

    const rejected = await testRequest()
      .post("/api/access")
      .send({ accessCode: "emke.de", role: "管理员", name: "Admin" });
    const accepted = await testRequest()
      .post("/api/access")
      .send({ accessCode: "admin-secret", role: "管理员", name: "Admin" });

    expect(rejected.status).toBe(401);
    expect(rejected.body.error).toBe("管理员访问口令错误");
    expect(accepted.status).toBe(200);
    expect(accepted.body.session).toMatchObject({ role: "管理员", name: "Admin" });
  });

  it("reports API health with storage and provider readiness", async () => {
    const response = await testRequest().get("/api/health");

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      ok: true,
      storageMode: getStorageMode(),
      durableStorage: true,
      figmaTokenConfigured: expect.any(Boolean),
      aiKeyConfigured: expect.any(Boolean)
    });
  });

  it("rejects invalid review creation input before mutating storage", async () => {
    const response = await testRequest()
      .post("/api/reviews")
      .set(designerHeaders)
      .send({ title: " ", contentType: "官网 Banner", figmaUrl: "not-a-url" });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ error: expect.stringMatching(/任务名称|Figma/) });
  });

  it("rejects selecting more than the configured maximum frame count", async () => {
    const previous = process.env.MAX_FRAMES_PER_TASK;
    process.env.MAX_FRAMES_PER_TASK = "1";
    const taskId = "task_validation";
    await mutateDb((db) => {
      Object.assign(db, createEmptyDb());
      db.tasks.push({
        id: taskId,
        title: "Validation",
        contentType: "官网 Banner",
        description: "",
        figmaUrl: "https://www.figma.com/design/abc/Test",
        figmaFileKey: "abc",
        status: "frame_selection",
        priority: "普通",
        submitterName: "Hale",
        submitterRole: "设计师",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        submissionRound: 1
      });
      db.frames.push(
        { id: "f1", taskId, submissionRound: 1, figmaNodeId: "1:1", pageName: "Page", frameName: "A", width: 100, height: 100, selected: false, sortOrder: 0 },
        { id: "f2", taskId, submissionRound: 1, figmaNodeId: "1:2", pageName: "Page", frameName: "B", width: 100, height: 100, selected: false, sortOrder: 1 }
      );
    });

    const response = await testRequest()
      .post(`/api/reviews/${taskId}/select-frames`)
      .set(designerHeaders)
      .send({ frameIds: ["f1", "f2"] });

    expect(response.status).toBe(400);
    expect(response.body.error).toContain("单次最多审核 1 个 Frame");
    if (previous) process.env.MAX_FRAMES_PER_TASK = previous;
    else delete process.env.MAX_FRAMES_PER_TASK;
  });

  it("creates an upload-based review as a durable in-progress task with selected image frames", async () => {
    process.env.AI_REVIEW_DISABLE_BACKGROUND = "1";

    const response = await testRequest()
      .post("/api/reviews/upload-images")
      .set(designerHeaders)
      .send({
        title: "Upload review",
        contentType: "官网 Banner",
        description: "Review uploaded screenshots",
        priority: "普通",
        submitterId: "EMKE-Hale",
        images: [
          {
            fileName: "hero.png",
            mimeType: "image/png",
            dataUrl: "data:image/png;base64,iVBORw0KGgo="
          },
          {
            fileName: "detail.jpg",
            mimeType: "image/jpeg",
            dataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
          }
        ]
      });

    expect(response.status).toBe(202);
    expect(response.body.accepted).toBe(true);
    expect(response.body.task).toMatchObject({
      title: "Upload review",
      source: "upload",
      status: "ai_reviewing"
    });
    expect(response.body.task).not.toHaveProperty("figmaUrl");
    expect(response.body.frames).toHaveLength(2);
    expect(response.body.frames).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          frameName: "hero.png",
          figmaNodeId: "upload_1",
          pageName: "上传图片",
          selected: true,
          exportedImageUrl: "data:image/png;base64,iVBORw0KGgo="
        })
      ])
    );
    expect(response.body.frames[0]).not.toHaveProperty("thumbnailUrl");
    expect(response.body).not.toHaveProperty("result");

    const db = await readDb();
    expect(db.tasks[0]).toMatchObject({ id: response.body.task.id, source: "upload" });
    expect(db.frames.filter((frame) => frame.taskId === response.body.task.id)).toHaveLength(2);
    expect(db.results.filter((result) => result.taskId === response.body.task.id)).toHaveLength(0);
    expect(db.jobs.find((job) => job.taskId === response.body.task.id)).toMatchObject({ status: "queued", stage: "queued", submissionRound: 1 });

    const detail = await testRequest().get(`/api/reviews/${response.body.task.id}`).set(designerHeaders);
    expect(detail.status).toBe(200);
    expect(detail.body.task.status).toBe("ai_reviewing");
    expect(detail.body.frames).toHaveLength(2);
    expect(detail.body.frames[0]).not.toHaveProperty("thumbnailUrl");
    expect(detail.body.results).toHaveLength(0);
    expect(detail.body.job).toMatchObject({ status: "queued", stage: "queued" });
  });

  it("rejects an aggregate upload payload that would exceed the production request budget without creating a task", async () => {
    const previousLimit = process.env.MAX_UPLOAD_DATA_URL_CHARACTERS;
    process.env.MAX_UPLOAD_DATA_URL_CHARACTERS = "80";
    const before = await readDb();
    try {
      const response = await testRequest()
        .post("/api/reviews/upload-images")
        .set(designerHeaders)
        .send({
          title: "Oversized aggregate upload",
          contentType: "官网 Banner",
          images: [
            { fileName: "one.png", mimeType: "image/png", dataUrl: `data:image/png;base64,${"A".repeat(30)}` },
            { fileName: "two.png", mimeType: "image/png", dataUrl: `data:image/png;base64,${"B".repeat(30)}` }
          ]
        });

      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: "图片总量超过在线提交限制，请减少图片数量后重试" });
      const after = await readDb();
      expect(after.tasks).toHaveLength(before.tasks.length);
      expect(after.frames).toHaveLength(before.frames.length);
      expect(after.jobs).toHaveLength(before.jobs.length);
    } finally {
      if (previousLimit === undefined) delete process.env.MAX_UPLOAD_DATA_URL_CHARACTERS;
      else process.env.MAX_UPLOAD_DATA_URL_CHARACTERS = previousLimit;
    }
  });

  it("starts selected Frame AI review as a durable in-progress task before the model finishes", async () => {
    process.env.AI_REVIEW_DISABLE_BACKGROUND = "1";

    await mutateDb((db) => {
      db.tasks.push({
        id: "task_async_frame",
        title: "Async frame review",
        contentType: "官网 Banner",
        description: "",
        source: "upload",
        status: "frame_selection",
        priority: "普通",
        submitterName: "Hale",
        submitterId: "Hale",
        submitterRole: "设计师",
        createdAt: "2026-06-18T00:00:00.000Z",
        updatedAt: "2026-06-18T00:00:00.000Z",
        submissionRound: 1
      });
      db.frames.push({
        id: "frame_async_review",
        taskId: "task_async_frame",
        submissionRound: 1,
        figmaNodeId: "upload_1",
        pageName: "上传图片",
        frameName: "hero.png",
        width: 0,
        height: 0,
        thumbnailUrl: "data:image/png;base64,iVBORw0KGgo=",
        exportedImageUrl: "data:image/png;base64,iVBORw0KGgo=",
        selected: true,
        sortOrder: 0
      });
    });

    const response = await testRequest()
      .post("/api/reviews/task_async_frame/start-ai-review")
      .set(designerHeaders)
      .send({});

    expect(response.status).toBe(202);
    expect(response.body.accepted).toBe(true);
    expect(response.body.task).toMatchObject({ id: "task_async_frame", status: "ai_reviewing" });
    expect(response.body).not.toHaveProperty("result");

    const detail = await testRequest().get("/api/reviews/task_async_frame").set(designerHeaders);
    expect(detail.status).toBe(200);
    expect(detail.body.task.status).toBe("ai_reviewing");
    expect(detail.body.results).toHaveLength(0);
    expect(detail.body.job).toMatchObject({ taskId: "task_async_frame", status: "queued" });
  });

  it("runs a persisted AI job once and keeps its final stage readable", async () => {
    process.env.AI_REVIEW_DISABLE_BACKGROUND = "1";
    const created = await testRequest()
      .post("/api/reviews/upload-images")
      .set(designerHeaders)
      .send({
        title: "Persisted job",
        contentType: "官网 Banner",
        images: [{ fileName: "hero.png", mimeType: "image/png", dataUrl: "data:image/png;base64,iVBORw0KGgo=" }]
      });
    const taskId = created.body.task.id;

    const firstRun = await testRequest().post(`/api/reviews/${taskId}/run-ai-review`).set(designerHeaders).send({});
    const secondRun = await testRequest().post(`/api/reviews/${taskId}/run-ai-review`).set(designerHeaders).send({});
    const detail = await testRequest().get(`/api/reviews/${taskId}`).set(designerHeaders);
    const db = await readDb();

    expect(firstRun.status).toBe(200);
    expect(firstRun.body.job).toMatchObject({ status: "succeeded", stage: "succeeded", attempt: 1 });
    expect(secondRun.status).toBe(202);
    expect(secondRun.body).toMatchObject({ claimed: false, job: { status: "succeeded" } });
    expect(detail.body.job).toMatchObject({ status: "succeeded", stage: "succeeded" });
    expect(db.results.filter((result) => result.taskId === taskId)).toHaveLength(1);
  });

  it("marks stale AI reviews as failed when the queue is read", async () => {
    await mutateDb((db) => {
      db.tasks.push({
        id: "task_stale",
        title: "Stale review",
        contentType: "官网 Banner",
        description: "",
        source: "upload",
        status: "ai_reviewing",
        priority: "普通",
        submitterName: "Hale",
        submitterId: "Hale",
        submitterRole: "设计师",
        createdAt: "2026-05-13T00:00:00.000Z",
        updatedAt: "2026-05-13T00:00:00.000Z",
        submissionRound: 1
      });
    });

    const response = await testRequest().get("/api/reviews").set(designerHeaders);
    const task = response.body.find((item: any) => item.id === "task_stale");
    const db = await readDb();

    expect(response.status).toBe(200);
    expect(task.status).toBe("ai_review_failed");
    expect(db.logs[0]).toMatchObject({ taskId: "task_stale", action: "AI 初审超时，请刷新后重新发起" });
  });

  it("fails an old queued AI review that can no longer be delivered", async () => {
    await mutateDb((db) => {
      db.tasks.push({
        id: "task_resumable",
        title: "Resumable review",
        contentType: "官网 Banner",
        description: "",
        source: "upload",
        status: "ai_reviewing",
        priority: "普通",
        submitterName: "Hale",
        submitterId: "Hale",
        submitterRole: "设计师",
        createdAt: "2026-05-13T00:00:00.000Z",
        updatedAt: "2026-05-13T00:00:00.000Z",
        submissionRound: 1
      });
      db.jobs.push({
        id: "job_resumable",
        taskId: "task_resumable",
        submissionRound: 1,
        status: "queued",
        stage: "queued",
        attempt: 0,
        actorName: "Hale",
        actorRole: "设计师",
        actorId: "Hale",
        createdAt: "2026-05-13T00:00:00.000Z",
        updatedAt: "2026-05-13T00:00:00.000Z"
      });
    });

    const response = await testRequest().get("/api/reviews").set(designerHeaders);

    expect(response.body.find((item: any) => item.id === "task_resumable")?.status).toBe("ai_review_failed");
    expect((await readDb()).jobs.find((job) => job.id === "job_resumable")).toMatchObject({
      status: "failed",
      stage: "failed",
      error: "AI 初审超时，请重新发起"
    });
  });

  it("replays the same upload creation request without creating a duplicate task or job", async () => {
    process.env.AI_REVIEW_DISABLE_BACKGROUND = "1";
    const payload = {
      title: "Idempotent upload review",
      contentType: "官网 Banner",
      images: [{
        fileName: "hero.png",
        mimeType: "image/png",
        dataUrl: "data:image/png;base64,iVBORw0KGgo="
      }]
    };
    const requestKey = "upload-create-request-0001";

    const first = await testRequest()
      .post("/api/reviews/upload-images")
      .set(designerHeaders)
      .set("Idempotency-Key", requestKey)
      .send(payload);
    const replay = await testRequest()
      .post("/api/reviews/upload-images")
      .set(designerHeaders)
      .set("Idempotency-Key", requestKey)
      .send(payload);

    expect(first.status).toBe(202);
    expect(replay.status).toBe(202);
    expect(replay.body.task.id).toBe(first.body.task.id);
    expect(replay.body.frames.map((frame: { id: string }) => frame.id)).toEqual(first.body.frames.map((frame: { id: string }) => frame.id));
    const db = await readDb();
    expect(db.tasks.filter((task) => task.title === payload.title)).toHaveLength(1);
    expect(db.jobs.filter((job) => job.requestKey === requestKey)).toHaveLength(1);
  });

  it("rejects reuse of an upload request key with different content", async () => {
    process.env.AI_REVIEW_DISABLE_BACKGROUND = "1";
    const requestKey = "upload-create-request-0002";
    const first = await testRequest()
      .post("/api/reviews/upload-images")
      .set(designerHeaders)
      .set("Idempotency-Key", requestKey)
      .send({
        title: "Original upload request",
        contentType: "官网 Banner",
        images: [{ fileName: "hero.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" }]
      });
    const conflict = await testRequest()
      .post("/api/reviews/upload-images")
      .set(designerHeaders)
      .set("Idempotency-Key", requestKey)
      .send({
        title: "Changed upload request",
        contentType: "官网 Banner",
        images: [{ fileName: "other.png", mimeType: "image/png", dataUrl: "data:image/png;base64,BB==" }]
      });

    expect(first.status).toBe(202);
    expect(conflict.status).toBe(409);
    expect(conflict.body).toEqual({ error: "提交内容已变化，请重新提交" });
    const db = await readDb();
    expect(db.jobs.filter((job) => job.requestKey === requestKey)).toHaveLength(1);
  });

  it("retries failed upload-based AI reviews without requiring Figma data", async () => {
    await mutateDb((db) => {
      db.tasks.push({
        id: "task_upload_retry",
        title: "Upload retry",
        contentType: "Amazon A+ 页面",
        description: "",
        source: "upload",
        status: "ai_review_failed",
        priority: "普通",
        submitterName: "Hale",
        submitterId: "Hale",
        submitterRole: "设计师",
        createdAt: "2026-05-13T00:00:00.000Z",
        updatedAt: "2026-05-13T00:00:00.000Z",
        submissionRound: 1
      });
      db.frames.push({
        id: "frame_upload_retry",
        taskId: "task_upload_retry",
        submissionRound: 1,
        figmaNodeId: "upload_1",
        pageName: "上传图片",
        frameName: "upload.png",
        width: 0,
        height: 0,
        thumbnailUrl: "data:image/png;base64,iVBORw0KGgo=",
        exportedImageUrl: "data:image/png;base64,iVBORw0KGgo=",
        selected: true,
        sortOrder: 0
      });
    });

    const response = await testRequest()
      .post("/api/reviews/task_upload_retry/start-ai-review")
      .set(designerHeaders)
      .send({});

    expect(response.status).toBe(202);
    expect(response.body.task.status).toBe("ai_reviewing");
    expect(response.body.accepted).toBe(true);

    await drainAiReviewJobsForTest();
    const detail = await testRequest().get("/api/reviews/task_upload_retry").set(designerHeaders);
    expect(detail.body.task.status).toBe("department_review");
    expect(detail.body.results.at(-1).totalScore).toEqual(expect.any(Number));
  });

  it("rejects upload-based reviews with more than nine images", async () => {
    const images = Array.from({ length: 10 }, (_, index) => ({
      fileName: `image-${index + 1}.png`,
      mimeType: "image/png",
      dataUrl: "data:image/png;base64,iVBORw0KGgo="
    }));

    const response = await testRequest()
      .post("/api/reviews/upload-images")
      .set(designerHeaders)
      .send({
        title: "Too many images",
        contentType: "官网 Banner",
        images
      });

    expect(response.status).toBe(400);
    expect(response.body.error).toContain("最多上传 9 张图片");
  });

  it("resubmits upload-based reviews with replacement images and a new AI result", async () => {
    const createResponse = await testRequest()
      .post("/api/reviews/upload-images")
      .set(designerHeaders)
      .send({
        title: "Upload resubmit",
        contentType: "官网 Banner",
        images: [
          {
            fileName: "round-1.png",
            mimeType: "image/png",
            dataUrl: "data:image/png;base64,iVBORw0KGgo="
          }
        ]
      });

    const taskId = createResponse.body.task.id;
    expect(createResponse.status).toBe(202);
    expect(createResponse.body.task.status).toBe("ai_reviewing");
    await drainAiReviewJobsForTest();
    const createdDetail = await testRequest().get(`/api/reviews/${taskId}`).set(designerHeaders);
    expect(createdDetail.body.task.status).toBe("department_review");
    await mutateDb((db) => {
      const task = db.tasks.find((item) => item.id === taskId)!;
      task.status = "needs_revision";
      task.updatedAt = new Date().toISOString();
    });

    const response = await testRequest()
      .post(`/api/reviews/${taskId}/resubmit`)
      .set(designerHeaders)
      .send({
        images: [
          {
            fileName: "round-2.jpg",
            mimeType: "image/jpeg",
            dataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
          }
        ]
      });

    expect(response.status).toBe(202);
    expect(response.body.task).toMatchObject({
      id: taskId,
      source: "upload",
      submissionRound: 2,
      status: "ai_reviewing"
    });
    expect(response.body.frames).toHaveLength(1);
    expect(response.body.frames[0]).toMatchObject({
      frameName: "round-2.jpg",
      figmaNodeId: "upload_1",
      selected: true,
      exportedImageUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
    });
    expect(response.body).not.toHaveProperty("result");

    await drainAiReviewJobsForTest();
    const db = await readDb();
    expect(db.results.filter((result) => result.taskId === taskId).map((result) => result.submissionRound)).toEqual([1, 2]);
    expect(db.frames.filter((frame) => frame.taskId === taskId).map((frame) => frame.frameName)).toEqual(["round-1.png", "round-2.jpg"]);
  });

  it("replays the same upload resubmission without advancing the round twice", async () => {
    process.env.AI_REVIEW_DISABLE_BACKGROUND = "1";
    await mutateDb((db) => {
      db.tasks.push({
        id: "task_idempotent_resubmit",
        title: "Idempotent resubmit",
        contentType: "官网 Banner",
        description: "",
        source: "upload",
        status: "needs_revision",
        priority: "普通",
        submitterName: "Hale",
        submitterId: "Hale",
        submitterRole: "设计师",
        createdAt: "2026-08-12T00:00:00.000Z",
        updatedAt: "2026-08-12T00:00:00.000Z",
        submissionRound: 1
      });
    });
    const requestKey = "upload-resubmit-request-0001";
    const payload = {
      images: [{ fileName: "round-2.png", mimeType: "image/png", dataUrl: "data:image/png;base64,CC==" }]
    };

    const first = await testRequest()
      .post("/api/reviews/task_idempotent_resubmit/resubmit")
      .set(designerHeaders)
      .set("Idempotency-Key", requestKey)
      .send(payload);
    const replay = await testRequest()
      .post("/api/reviews/task_idempotent_resubmit/resubmit")
      .set(designerHeaders)
      .set("Idempotency-Key", requestKey)
      .send(payload);

    expect(first.status).toBe(202);
    expect(replay.status).toBe(202);
    expect(replay.body.task).toMatchObject({ id: "task_idempotent_resubmit", submissionRound: 2 });
    expect(replay.body.frames.map((frame: { id: string }) => frame.id)).toEqual(first.body.frames.map((frame: { id: string }) => frame.id));
    const db = await readDb();
    expect(db.tasks.find((task) => task.id === "task_idempotent_resubmit")?.submissionRound).toBe(2);
    expect(db.frames.filter((frame) => frame.taskId === "task_idempotent_resubmit" && frame.submissionRound === 2)).toHaveLength(1);
    expect(db.jobs.filter((job) => job.requestKey === requestKey)).toHaveLength(1);
  });

  it("does not advance the round when upload resubmit validation fails", async () => {
    await mutateDb((db) => {
      db.tasks.push({
        id: "task_atomic_resubmit",
        title: "Atomic resubmit",
        contentType: "官网 Banner",
        description: "",
        source: "upload",
        status: "needs_revision",
        priority: "普通",
        submitterName: "Hale",
        submitterId: "Hale",
        submitterRole: "设计师",
        createdAt: "2026-06-18T00:00:00.000Z",
        updatedAt: "2026-06-18T00:00:00.000Z",
        submissionRound: 1
      });
    });

    const response = await testRequest().post("/api/reviews/task_atomic_resubmit/resubmit").set(designerHeaders).send({ images: [] });
    const task = (await readDb()).tasks.find((item) => item.id === "task_atomic_resubmit");

    expect(response.status).toBe(400);
    expect(task).toMatchObject({ status: "needs_revision", submissionRound: 1 });
  });

  it("rejects an aggregate resubmit payload before changing the current round or stored frames", async () => {
    const previousLimit = process.env.MAX_UPLOAD_DATA_URL_CHARACTERS;
    process.env.MAX_UPLOAD_DATA_URL_CHARACTERS = "80";
    await mutateDb((db) => {
      db.tasks.push({
        id: "task_aggregate_resubmit",
        title: "Aggregate resubmit",
        contentType: "官网 Banner",
        description: "",
        source: "upload",
        status: "needs_revision",
        priority: "普通",
        submitterName: "Hale",
        submitterId: "Hale",
        submitterRole: "设计师",
        createdAt: "2026-06-18T00:00:00.000Z",
        updatedAt: "2026-06-18T00:00:00.000Z",
        submissionRound: 1
      });
      db.frames.push({
        id: "frame_aggregate_resubmit_v1",
        taskId: "task_aggregate_resubmit",
        submissionRound: 1,
        figmaNodeId: "upload_1",
        pageName: "上传图片",
        frameName: "round-1.png",
        width: 0,
        height: 0,
        exportedImageUrl: "data:image/png;base64,AA==",
        selected: true,
        sortOrder: 0
      });
    });

    try {
      const response = await testRequest()
        .post("/api/reviews/task_aggregate_resubmit/resubmit")
        .set(designerHeaders)
        .send({
          images: [
            { fileName: "one.png", mimeType: "image/png", dataUrl: `data:image/png;base64,${"A".repeat(30)}` },
            { fileName: "two.png", mimeType: "image/png", dataUrl: `data:image/png;base64,${"B".repeat(30)}` }
          ]
        });

      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: "图片总量超过在线提交限制，请减少图片数量后重试" });
      const db = await readDb();
      expect(db.tasks.find((task) => task.id === "task_aggregate_resubmit")).toMatchObject({ status: "needs_revision", submissionRound: 1 });
      expect(db.frames.filter((frame) => frame.taskId === "task_aggregate_resubmit")).toEqual([
        expect.objectContaining({ id: "frame_aggregate_resubmit_v1", submissionRound: 1 })
      ]);
      expect(db.jobs.filter((job) => job.taskId === "task_aggregate_resubmit")).toHaveLength(0);
    } finally {
      if (previousLimit === undefined) delete process.env.MAX_UPLOAD_DATA_URL_CHARACTERS;
      else process.env.MAX_UPLOAD_DATA_URL_CHARACTERS = previousLimit;
    }
  });

  it("appends operations reviews without changing task workflow state", async () => {
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "0";
    const operationsToken = await issueSession("运营", "Ops");
    await seedOperationReviewTask();
    const before = structuredClone((await readDb()).tasks.find((task) => task.id === "task_ops_review"));

    const first = await testRequest()
      .post("/api/reviews/task_ops_review/operation-review")
      .set("Authorization", `Bearer ${operationsToken}`)
      .send({ submissionRound: 2, focus: "渠道表达", comment: "补充检查移动端首屏卖点。" });
    const second = await testRequest()
      .post("/api/reviews/task_ops_review/operation-review")
      .set("Authorization", `Bearer ${operationsToken}`)
      .send({ submissionRound: 2, comment: "同时核对活动时间。" });

    const db = await readDb();
    const after = db.tasks.find((task) => task.id === "task_ops_review");
    const reviews = db.operationReviews.filter((review) => review.taskId === "task_ops_review");
    const logs = db.logs.filter((entry) => entry.taskId === "task_ops_review");

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body).toMatchObject({
      taskId: "task_ops_review",
      submissionRound: 2,
      reviewerName: "Ops",
      focus: "渠道表达",
      comment: "补充检查移动端首屏卖点。"
    });
    expect(reviews).toHaveLength(2);
    expect(reviews[0]).toMatchObject({ submissionRound: 2, reviewerName: "Ops", focus: "渠道表达" });
    expect(reviews[1]).toMatchObject({ submissionRound: 2, reviewerName: "Ops", focus: "" });
    expect(logs).toHaveLength(2);
    expect(logs).toEqual(expect.arrayContaining([
      expect.objectContaining({ actorName: "Ops", actorRole: "运营", action: "提交运营补充评价" })
    ]));
    expect(after).toEqual(before);
  });

  it("rejects empty operations review comments", async () => {
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "0";
    const operationsToken = await issueSession("运营", "Ops");
    await seedOperationReviewTask();

    const response = await testRequest()
      .post("/api/reviews/task_ops_review/operation-review")
      .set("Authorization", `Bearer ${operationsToken}`)
      .send({ submissionRound: 2, comment: "   " });

    expect(response.status).toBe(400);
    expect((await readDb()).operationReviews).toHaveLength(0);
  });

  it("rejects designer and administrator operations reviews", async () => {
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "0";
    const designerToken = await issueSession("设计师", "Designer Test");
    const adminToken = await issueSession("管理员", "Admin");
    await seedOperationReviewTask();

    for (const token of [designerToken, adminToken]) {
      const response = await testRequest()
        .post("/api/reviews/task_ops_review/operation-review")
        .set("Authorization", `Bearer ${token}`)
        .send({ submissionRound: 2, comment: "不应写入" });
      expect(response.status).toBe(403);
    }

    expect((await readDb()).operationReviews).toHaveLength(0);
  });

  it("rejects operations reviews for missing tasks", async () => {
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "0";
    const operationsToken = await issueSession("运营", "Ops");

    const response = await testRequest()
      .post("/api/reviews/task_missing/operation-review")
      .set("Authorization", `Bearer ${operationsToken}`)
      .send({ submissionRound: 2, comment: "任务应存在" });

    expect(response.status).toBe(404);
    expect(response.body.error).toBe("任务不存在");
  });

  it("denies every operations mutation path without changing storage or runtime configuration", async () => {
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "0";
    const operationsToken = await issueSession("运营", "Ops");
    await seedOperationReviewTask();
    await mutateDb((db) => {
      db.frames.push({
        id: "frame_ops_guard",
        taskId: "task_ops_review",
        submissionRound: 2,
        figmaNodeId: "1:1",
        pageName: "Page",
        frameName: "Hero",
        width: 1440,
        height: 900,
        thumbnailUrl: "data:image/png;base64,AA==",
        exportedImageUrl: "data:image/png;base64,AA==",
        selected: true,
        sortOrder: 0
      });
    });

    const aiConfigPath = process.env.AI_CONFIG_PATH!;
    const visUploadPath = process.env.BRAND_STANDARD_UPLOAD_PATH!;
    const authorization = { Authorization: `Bearer ${operationsToken}` };
    const deniedRequests = [
      { name: "create task", method: "post", path: "/api/reviews", body: { title: "Denied", contentType: "官网 Banner", figmaUrl: "https://www.figma.com/design/file-key/name" } },
      { name: "create upload task", method: "post", path: "/api/reviews/upload-images", body: { title: "Denied", contentType: "官网 Banner", images: [{ fileName: "hero.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" }] } },
      { name: "edit task", method: "patch", path: "/api/reviews/task_ops_review", body: { title: "Denied edit" } },
      { name: "read Figma", method: "post", path: "/api/reviews/task_ops_review/read-figma", body: {} },
      { name: "select Frames", method: "post", path: "/api/reviews/task_ops_review/select-frames", body: { frameIds: ["frame_ops_guard"] } },
      { name: "start AI review", method: "post", path: "/api/reviews/task_ops_review/start-ai-review", body: {} },
      { name: "retry AI review", method: "post", path: "/api/reviews/task_ops_review/run-ai-review", body: {} },
      { name: "resubmit", method: "post", path: "/api/reviews/task_ops_review/resubmit", body: { images: [{ fileName: "hero.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" }] } },
      { name: "withdraw", method: "post", path: "/api/reviews/task_ops_review/withdraw", body: {} },
      { name: "delete or void", method: "delete", path: "/api/reviews/task_ops_review", body: undefined },
      { name: "administrator approval", method: "post", path: "/api/reviews/task_ops_review/admin-approve", body: { reason: "Denied" } },
      { name: "settings mutation", method: "post", path: "/api/settings/ai-config", body: { providerName: "Denied", baseURL: "https://example.com/v1", model: "denied", apiKey: "denied" } },
      { name: "VIS mutation", method: "post", path: "/api/vis/current", body: { fileName: "denied.md", content: "# Denied" } }
    ] as const;

    for (const denied of deniedRequests) {
      const beforeDb = structuredClone(await readDb());
      const beforeConfig = { ai: fileSnapshot(aiConfigPath), vis: fileSnapshot(visUploadPath) };
      const pending = denied.method === "delete"
        ? testRequest().delete(denied.path).set(authorization)
        : testRequest()[denied.method](denied.path).set(authorization).send(denied.body);
      const response = await pending;

      expect(response.status, denied.name).toBe(denied.name === "administrator approval" ? 410 : 403);
      expect(await readDb(), `${denied.name} database state`).toEqual(beforeDb);
      expect(
        { ai: fileSnapshot(aiConfigPath), vis: fileSnapshot(visUploadPath) },
        `${denied.name} runtime configuration`
      ).toEqual(beforeConfig);
    }
  });

  it("keeps the retired director review endpoint explicit for legacy clients", async () => {
    const directorResponse = await testRequest()
      .post("/api/reviews/task_legacy/director-decision")
      .set(designerHeaders)
      .send({});

    expect(directorResponse.status).toBe(410);
    expect(directorResponse.body.error).toContain("部门负责人");
  });

  it("retires administrator business approval with 410 without changing the task", async () => {
    await mutateDb((db) => {
      db.tasks.push({
        id: "task_admin_approve",
        title: "Admin approve",
        contentType: "Amazon A+ 页面",
        description: "",
        source: "upload",
        status: "needs_revision",
        priority: "普通",
        submitterName: "Hale",
        submitterId: "Hale",
        submitterRole: "设计师",
        aiTotalScore: 76,
        createdAt: "2026-06-18T00:00:00.000Z",
        updatedAt: "2026-06-18T00:00:00.000Z",
        submissionRound: 1
      });
    });

    const designerResponse = await testRequest()
      .post("/api/reviews/task_admin_approve/admin-approve")
      .set(designerHeaders)
      .send({ reason: "人工复核确认可发布" });
    const adminResponse = await testRequest()
      .post("/api/reviews/task_admin_approve/admin-approve")
      .set(adminHeaders)
      .send({ reason: "人工复核确认可发布" });

    expect(designerResponse.status).toBe(410);
    expect(designerResponse.body.error).toContain("已停用");
    expect(adminResponse.status).toBe(410);
    expect(adminResponse.body.error).toContain("已停用");

    const db = await readDb();
    const task = db.tasks.find((item) => item.id === "task_admin_approve");
    expect(task).toMatchObject({ status: "needs_revision" });
    expect(task).not.toHaveProperty("finalReason");
    expect(db.logs).toEqual([]);
  });

  it("soft-deletes owned tasks while preserving their audit history", async () => {
    await mutateDb((db) => {
      db.tasks.push(
        {
          id: "task_own_delete",
          title: "Own task",
          contentType: "官网 Banner",
          description: "",
          source: "upload",
          status: "needs_revision",
          priority: "普通",
          submitterName: "Hale",
          submitterId: "Hale",
          submitterRole: "设计师",
          createdAt: "2026-05-13T00:00:00.000Z",
          updatedAt: "2026-05-13T00:00:00.000Z",
          submissionRound: 1
        },
        {
          id: "task_other_delete",
          title: "Other task",
          contentType: "官网 Banner",
          description: "",
          source: "upload",
          status: "needs_revision",
          priority: "普通",
          submitterName: "Other",
          submitterId: "Other",
          submitterRole: "设计师",
          createdAt: "2026-05-13T00:00:00.000Z",
          updatedAt: "2026-05-13T00:00:00.000Z",
          submissionRound: 1
        }
      );
      db.logs.push({ id: "log_own_delete", taskId: "task_own_delete", actorName: "Hale", actorRole: "设计师", action: "历史记录", createdAt: "2026-05-13T00:00:00.000Z" });
    });

    const ownResponse = await testRequest().delete("/api/reviews/task_own_delete").set(designerHeaders);
    const otherResponse = await testRequest().delete("/api/reviews/task_other_delete").set(designerHeaders);
    const adminResponse = await testRequest().delete("/api/reviews/task_other_delete").set(adminHeaders);

    expect(ownResponse.status).toBe(200);
    expect(otherResponse.status).toBe(403);
    expect(otherResponse.body.error).toContain("无权删除他人任务");
    expect(adminResponse.status).toBe(403);
    const db = await readDb();
    expect(db.tasks.find((task) => task.id === "task_own_delete")?.status).toBe("voided");
    expect(db.tasks.find((task) => task.id === "task_other_delete")?.status).toBe("needs_revision");
    expect(db.logs.some((item) => item.id === "log_own_delete")).toBe(true);
  });

  it("blocks designers from editing or withdrawing another owner's task", async () => {
    await mutateDb((db) => {
      db.tasks.push({
        id: "task_other_mutation",
        title: "Other task",
        contentType: "官网 Banner",
        description: "",
        source: "upload",
        status: "needs_revision",
        priority: "普通",
        submitterName: "Other",
        submitterId: "Other",
        submitterRole: "设计师",
        createdAt: "2026-05-13T00:00:00.000Z",
        updatedAt: "2026-05-13T00:00:00.000Z",
        submissionRound: 1
      });
    });

    const edit = await testRequest().patch("/api/reviews/task_other_mutation").set(designerHeaders).send({ title: "Claimed" });
    const withdraw = await testRequest().post("/api/reviews/task_other_mutation/withdraw").set(designerHeaders).send({});

    expect(edit.status).toBe(403);
    expect(withdraw.status).toBe(403);
    expect((await readDb()).tasks.find((task) => task.id === "task_other_mutation")).toMatchObject({ title: "Other task", status: "needs_revision" });
  });

  it("filters generic placeholder annotations from review detail while preserving specific annotations", async () => {
    await mutateDb((db) => {
      db.tasks.push({
        id: "task_annotation_filter",
        title: "Annotation filter",
        contentType: "Amazon A+ 页面",
        description: "",
        source: "upload",
        status: "needs_revision",
        priority: "普通",
        submitterName: "Hale",
        submitterId: "Hale",
        submitterRole: "设计师",
        createdAt: "2026-06-16T00:00:00.000Z",
        updatedAt: "2026-06-16T00:00:00.000Z",
        submissionRound: 1
      });
      db.issues.push(
        {
          id: "issue_generic_annotation",
          taskId: "task_annotation_filter",
          frameId: "frame-hero",
          reviewResultId: "result_annotation_filter",
          submissionRound: 1,
          title: "Generic placeholder",
          type: "电商表达",
          severity: "中等",
          frameName: "hero.jpg",
          locationDescription: "主视觉右侧卖点区域",
          description: "Generic placeholder coordinates should not be rendered as precise.",
          suggestion: "Use text location instead.",
          relatedStandardSource: "品牌设计规范.md",
          relatedStandardSection: "Amazon PDP / A+ Content Rules",
          mustFix: true,
          resolutionStatus: "待解决",
          annotationSuggestion: { type: "rect", xPercent: 7, yPercent: 28, widthPercent: 36, heightPercent: 30, confidence: 0.8, source: "ai" },
          createdAt: "2026-06-16T00:00:00.000Z"
        },
        {
          id: "issue_known_om03_annotation",
          taskId: "task_annotation_filter",
          frameId: "frame-om03",
          reviewResultId: "result_annotation_filter",
          submissionRound: 1,
          title: "卖点层级与产品证明信息需要加强",
          type: "电商表达",
          severity: "中等",
          frameName: "iwEcAqNqcGcDAQTRM6wF0RStBrABj6hVj31bTgnPcqKdlGkAB9IP2gviCAAJomltCgAL0gBZbx8.jpg",
          locationDescription: "主视觉右侧卖点区域",
          description: "Known OM03 seed issue should use its verified visual target.",
          suggestion: "Use precise text-module coordinates.",
          relatedStandardSource: "品牌设计规范.md",
          relatedStandardSection: "Amazon PDP / A+ Content Rules",
          mustFix: true,
          resolutionStatus: "待解决",
          annotationSuggestion: { type: "rect", xPercent: 7, yPercent: 28, widthPercent: 36, heightPercent: 30, confidence: 0.8, source: "ai" },
          createdAt: "2026-06-16T00:00:00.000Z"
        },
        {
          id: "issue_specific_annotation",
          taskId: "task_annotation_filter",
          frameId: "frame-hero",
          reviewResultId: "result_annotation_filter",
          submissionRound: 1,
          title: "Specific annotation",
          type: "电商表达",
          severity: "中等",
          frameName: "hero.jpg",
          locationDescription: "模块标题区域",
          description: "Specific coordinates should remain renderable.",
          suggestion: "Keep this annotation.",
          relatedStandardSource: "品牌设计规范.md",
          relatedStandardSection: "Amazon PDP / A+ Content Rules",
          mustFix: true,
          resolutionStatus: "待解决",
          annotationSuggestion: { type: "rect", xPercent: 12, yPercent: 34, widthPercent: 18, heightPercent: 9, confidence: 0.82, source: "ai" },
          createdAt: "2026-06-16T00:00:00.000Z"
        }
      );
    });

    const response = await testRequest().get("/api/reviews/task_annotation_filter").set(designerHeaders);

    expect(response.status).toBe(200);
    expect(response.body.issues.find((issue: any) => issue.id === "issue_generic_annotation")).not.toHaveProperty("annotationSuggestion");
    expect(response.body.issues.find((issue: any) => issue.id === "issue_known_om03_annotation").annotationSuggestion).toMatchObject({
      xPercent: 7.14,
      yPercent: 21.97,
      widthPercent: 42.15,
      heightPercent: 10.85,
      source: "manual"
    });
    expect(response.body.issues.find((issue: any) => issue.id === "issue_specific_annotation").annotationSuggestion).toMatchObject({ xPercent: 12, yPercent: 34, widthPercent: 18, heightPercent: 9 });
  });
});

describe("storage adapter", () => {
  it("uses the generic Postgres adapter when DATABASE_URL is configured", () => {
    process.env.DATABASE_URL = "postgresql://postgres:postgres@example.supabase.co:5432/postgres";

    expect(getStorageMode()).toBe("postgres");
    delete process.env.DATABASE_URL;
  });

  it("persists mutations through the active storage adapter", async () => {
    await mutateDb((db) => {
      Object.assign(db, createEmptyDb());
      db.logs.push({ id: "log_1", actorName: "Hale", actorRole: "管理员", action: "storage smoke", createdAt: "2026-05-05T00:00:00.000Z" });
    });

    const db = await readDb();

    expect(db.logs.map((log) => log.id)).toEqual(["log_1"]);
  });

  it("serializes overlapping mutations so stale background writes cannot resurrect deleted tasks", async () => {
    await mutateDb((db) => {
      Object.assign(db, createEmptyDb());
      db.tasks.push({
        id: "task_race_delete",
        title: "Race delete",
        contentType: "官网 Banner",
        description: "",
        source: "upload",
        status: "ai_reviewing",
        priority: "普通",
        submitterName: "Hale",
        submitterId: "Hale",
        submitterRole: "设计师",
        createdAt: "2026-06-18T00:00:00.000Z",
        updatedAt: "2026-06-18T00:00:00.000Z",
        submissionRound: 1
      });
    });

    let releaseSlowWrite!: () => void;
    let slowWriteStarted!: () => void;
    const slowWriteEntered = new Promise<void>((resolve) => {
      slowWriteStarted = resolve;
    });
    const slowWriteCanFinish = new Promise<void>((resolve) => {
      releaseSlowWrite = resolve;
    });
    const slowWrite = mutateDb(async (db) => {
      slowWriteStarted();
      db.logs.push({ id: "log_background", taskId: "task_race_delete", actorName: "System", actorRole: "管理员", action: "background write", createdAt: "2026-06-18T00:00:01.000Z" });
      await slowWriteCanFinish;
    });

    await slowWriteEntered;
    const deleteWrite = mutateDb((db) => {
      db.tasks = db.tasks.filter((task) => task.id !== "task_race_delete");
      db.logs = db.logs.filter((log) => log.taskId !== "task_race_delete");
    });

    await Promise.race([deleteWrite, new Promise((resolve) => setTimeout(resolve, 20))]);
    releaseSlowWrite();
    await Promise.all([slowWrite, deleteWrite]);
    const db = await readDb();

    expect(db.tasks.some((task) => task.id === "task_race_delete")).toBe(false);
    expect(db.logs.some((log) => log.taskId === "task_race_delete")).toBe(false);
  });

  it("rejects Vercel mutations when Postgres is not configured", async () => {
    const tempCwd = fs.mkdtempSync(path.join(os.tmpdir(), "emke-vercel-cwd-"));
    const tempRuntimeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "emke-vercel-runtime-"));
    const originalTmpDir = process.env.TMPDIR;
    process.env.TMPDIR = tempRuntimeRoot;
    const runtimeDir = path.join(os.tmpdir(), "emke-design-review");
    const runtimePath = path.join(runtimeDir, "reviews.json");
    fs.mkdirSync(path.join(tempCwd, "data"), { recursive: true });
    fs.writeFileSync(path.join(tempCwd, "data", "reviews.json"), JSON.stringify(createEmptyDb(), null, 2));
    fs.rmSync(runtimeDir, { recursive: true, force: true });

    const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(tempCwd);
    delete process.env.REVIEWS_DB_PATH;
    process.env.VERCEL = "1";

    try {
      expect(isDurableStorage()).toBe(false);
      await expect(mutateDb((db) => {
        db.logs.push({ id: "log_vercel_tmp", actorName: "Hale", actorRole: "管理员", action: "vercel tmp smoke", createdAt: "2026-06-16T00:00:00.000Z" });
      })).rejects.toThrow("持久数据库");
      expect(fs.existsSync(runtimePath)).toBe(false);
    } finally {
      if (originalTmpDir === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = originalTmpDir;
      cwdSpy.mockRestore();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
      fs.rmSync(tempRuntimeRoot, { recursive: true, force: true });
      fs.rmSync(tempCwd, { recursive: true, force: true });
    }
  });
});
