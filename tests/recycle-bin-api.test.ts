import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app, processAiReviewQueueMessage } from "../server/index.js";
import { createEmptyDb, mutateDb, RecycledProjectMutationError, readDb } from "../server/db.js";
import { hashAccessCode } from "../server/services/accessCodeHash.js";
import { createTrustedAccount } from "../server/services/trustedAccounts.js";
import { getTaskMediaAccess, setTaskMediaAccess } from "../server/services/reviewMedia.js";
import { startTestApiServer } from "./helpers/testApiServer.js";

let testApi: Awaited<ReturnType<typeof startTestApiServer>>;
let accountSequence = 0;

async function trustedHeaders(role: "设计师" | "部门负责人" | "运营" | "管理员", name: string, id = `recycle-${++accountSequence}`) {
  await createTrustedAccount({
    id,
    displayName: name,
    role,
    active: true,
    accessCodeHash: await hashAccessCode("test-only-access-code"),
    legacyAliases: [],
    createdById: "test-bootstrap"
  });
  const access = await testApi.request.post("/api/access").send({ accountId: id, accessCode: "test-only-access-code" });
  expect(access.status).toBe(200);
  return { Authorization: `Bearer ${access.body.session.token}` };
}

async function seedTask(status = "final_review") {
  await mutateDb((db) => {
    Object.assign(db, createEmptyDb());
    db.tasks.push({
      id: "task_recycle",
      title: "Recycle fixture",
      contentType: "官网 Banner",
      description: "A complete fixture",
      source: "upload",
      status: status as any,
      priority: "普通",
      submitterName: "Hale",
      submitterId: "designer.hale",
      ownerMigrationState: "mapped",
      submitterRole: "设计师",
      createdAt: "2026-08-12T00:00:00.000Z",
      updatedAt: "2026-08-12T01:00:00.000Z",
      submissionRound: 2,
      writeGeneration: 1
    });
    db.jobs.push({
      id: "job_recycle",
      taskId: "task_recycle",
      submissionRound: 2,
      taskWriteGeneration: 1,
      status: "running",
      stage: "analyzing",
      publicationStatus: "published",
      attempt: 1,
      actorName: "Hale",
      actorRole: "设计师",
      createdAt: "2026-08-12T01:00:00.000Z",
      updatedAt: "2026-08-12T01:00:00.000Z",
      leaseToken: "lease-token",
      leaseExpiresAt: "2026-08-12T02:00:00.000Z"
    });
    db.jobs.push({
      id: "job_recycle_previous_round",
      taskId: "task_recycle",
      submissionRound: 1,
      taskWriteGeneration: 1,
      status: "queued",
      stage: "queued",
      publicationStatus: "published",
      attempt: 1,
      actorName: "Hale",
      actorRole: "设计师",
      createdAt: "2026-08-12T00:30:00.000Z",
      updatedAt: "2026-08-12T00:30:00.000Z"
    });
    db.finalReviewShares.push({
      id: "share_active",
      taskId: "task_recycle",
      submissionRound: 2,
      publicId: "public-recycle-share",
      status: "active",
      createdAt: "2026-08-12T01:00:00.000Z",
      expiresAt: "2026-08-19T01:00:00.000Z"
    });
    db.finalReviewShares.push({
      id: "share_paused_previous_round",
      taskId: "task_recycle",
      submissionRound: 1,
      publicId: "public-recycle-paused-share",
      status: "paused",
      createdAt: "2026-08-12T00:00:00.000Z",
      expiresAt: "2026-08-19T00:00:00.000Z"
    });
  });
}

beforeAll(async () => {
  testApi = await startTestApiServer(app);
});

afterAll(async () => {
  await testApi.close();
});

beforeEach(async () => {
  accountSequence = 0;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "emke-recycle-api-"));
  process.env.REVIEWS_DB_PATH = path.join(tempDir, "reviews.json");
  process.env.AI_CONFIG_PATH = path.join(tempDir, "ai-config.json");
  process.env.BRAND_STANDARD_UPLOAD_PATH = path.join(tempDir, "brand-standard.md");
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  await mutateDb((db) => Object.assign(db, createEmptyDb()));
});

describe("POST /api/reviews/:id/recycle", () => {
  it("moves every project round to recycled atomically, cancels work, revokes shares, and is idempotent", async () => {
    await seedTask();
    await setTaskMediaAccess("task_recycle", "active");
    const headers = await trustedHeaders("设计师", "Hale", "designer.hale");

    const first = await testApi.request
      .post("/api/reviews/task_recycle/recycle")
      .set(headers)
      .send({ reason: "No longer required", expectedUpdatedAt: "2026-08-12T01:00:00.000Z" });

    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ projectId: "task_recycle", alreadyRecycled: false });
    const recycled = (await readDb()).tasks.find((task) => task.id === "task_recycle")!;
    expect(recycled.status).toBe("recycled");
    expect(recycled.deletion).toMatchObject({ deletedById: "designer.hale", deletedByRole: "设计师", deleteReason: "No longer required", deletedFromStatus: "final_review" });
    expect((await readDb()).jobs.filter((job) => job.taskId === "task_recycle").every((job) => job.status === "cancelled")).toBe(true);
    expect((await readDb()).finalReviewShares.filter((share) => share.taskId === "task_recycle").every((share) => share.status === "revoked")).toBe(true);
    expect(await getTaskMediaAccess("task_recycle")).toMatchObject({ state: "recycled", version: 2 });

    const repeated = await testApi.request
      .post("/api/reviews/task_recycle/recycle")
      .set(headers)
      .send({ reason: "Ignored stale reason", expectedUpdatedAt: "stale" });
    expect(repeated.status).toBe(200);
    expect(repeated.body).toMatchObject({ projectId: "task_recycle", alreadyRecycled: true });
    expect(repeated.body.deletedAt).toBe(first.body.deletedAt);
  });

  it("enforces the trusted role matrix and rejects stale recycle versions without changing the project", async () => {
    await seedTask("department_review");
    const owner = await trustedHeaders("设计师", "Hale", "designer.hale");
    const otherDesigner = await trustedHeaders("设计师", "Other", "designer.other");
    const operations = await trustedHeaders("运营", "Ops", "operations.user");
    const department = await trustedHeaders("部门负责人", "Lead", "department.lead");

    expect((await testApi.request.post("/api/reviews/task_recycle/recycle").set(otherDesigner).send({ reason: "foreign", expectedUpdatedAt: "2026-08-12T01:00:00.000Z" })).status).toBe(403);
    expect((await testApi.request.post("/api/reviews/task_recycle/recycle").set(operations).send({ reason: "denied", expectedUpdatedAt: "2026-08-12T01:00:00.000Z" })).status).toBe(403);
    expect((await testApi.request.post("/api/reviews/task_recycle/recycle").set(owner).send({ reason: "stale", expectedUpdatedAt: "2026-08-12T00:00:00.000Z" })).status).toBe(409);
    expect((await readDb()).tasks.find((task) => task.id === "task_recycle")?.status).toBe("department_review");
    expect((await testApi.request.post("/api/reviews/task_recycle/recycle").set(department).send({ reason: "department scope", expectedUpdatedAt: "2026-08-12T01:00:00.000Z" })).status).toBe(200);
  });

  it.each(["draft", "figma_reading", "frame_selection", "ai_reviewing", "needs_revision", "resubmitted", "approved", "figma_read_failed", "ai_review_failed", "department_review", "operation_review", "final_review", "archived", "withdrawn"] as const)("uses a stable recycled state for old delete, normal lists, detail reads, and %s", async (status) => {
    const headers = await trustedHeaders("设计师", "Hale", "designer.hale");
    await seedTask(status);
    const response = await testApi.request.post("/api/reviews/task_recycle/recycle").set(headers).send({ reason: "all active states", expectedUpdatedAt: "2026-08-12T01:00:00.000Z" });
    expect(response.status).toBe(200);

    expect((await testApi.request.delete("/api/reviews/task_recycle").set(headers)).status).toBe(410);
    expect((await testApi.request.get("/api/reviews").set(headers)).body).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: "task_recycle" })]));
    expect((await testApi.request.get("/api/reviews/task_recycle").set(headers)).status).toBe(410);
  });

  it("rejects late workflow and queued AI writes after recycle without altering project content", async () => {
    await seedTask("department_review");
    const designer = await trustedHeaders("设计师", "Hale", "designer.hale");
    const department = await trustedHeaders("部门负责人", "Lead", "department.lead");
    const recycled = await testApi.request.post("/api/reviews/task_recycle/recycle").set(designer).send({ reason: "freeze writes", expectedUpdatedAt: "2026-08-12T01:00:00.000Z" });
    expect(recycled.status).toBe(200);

    const workflow = await testApi.request.post("/api/reviews/task_recycle/workflow-actions").set(department).send({ action: "submit_department", submissionRound: 2 });
    expect(workflow.status).toBe(410);
    const lateQueue = await processAiReviewQueueMessage({ jobId: "job_recycle", taskId: "task_recycle", submissionRound: 2 });
    expect(lateQueue).toMatchObject({ claimed: false });
    const db = await readDb();
    expect(db.tasks.find((task) => task.id === "task_recycle")).toMatchObject({ status: "recycled" });
    expect(db.results.filter((result) => result.taskId === "task_recycle")).toHaveLength(0);
    expect(db.logs.filter((log) => log.taskId === "task_recycle" && log.action === "AI 正在分析图片并生成报告")).toHaveLength(0);
  });

  it("returns a typed 410 without changing recycled final-share records", async () => {
    await seedTask("final_review");
    const designer = await trustedHeaders("设计师", "Hale", "designer.hale");
    expect((await testApi.request.post("/api/reviews/task_recycle/recycle").set(designer).send({ reason: "final share fence", expectedUpdatedAt: "2026-08-12T01:00:00.000Z" })).status).toBe(200);
    const before = await readDb();

    const regenerated = await testApi.request.post("/api/reviews/task_recycle/final-share/regenerate").set(designer).send({ submissionRound: 2 });
    const revoked = await testApi.request.post("/api/reviews/task_recycle/final-share/revoke").set(designer).send({ submissionRound: 2, reason: "late write" });
    const renewed = await testApi.request.post("/api/reviews/task_recycle/final-share/renew").set(designer).send({ submissionRound: 2, reason: "late write" });

    expect(regenerated).toMatchObject({ status: 410, body: { state: "unavailable" } });
    expect(revoked).toMatchObject({ status: 410, body: { state: "unavailable" } });
    expect(renewed).toMatchObject({ status: 410, body: { state: "unavailable" } });
    expect(await readDb()).toEqual(before);
  });

  it("rejects a legacy worker that tries to revive a recycled project and write an old Frame or log", async () => {
    await seedTask("figma_reading");
    const designer = await trustedHeaders("设计师", "Hale", "designer.hale");
    expect((await testApi.request.post("/api/reviews/task_recycle/recycle").set(designer).send({ reason: "callback fence", expectedUpdatedAt: "2026-08-12T01:00:00.000Z" })).status).toBe(200);
    const before = await readDb();

    await expect(mutateDb((db) => {
      const task = db.tasks.find((item) => item.id === "task_recycle")!;
      task.status = "frame_selection";
      db.frames.push({ id: "late-frame", taskId: task.id, submissionRound: 1, figmaNodeId: "legacy:1", pageName: "Legacy", frameName: "late.png", width: 1, height: 1, selected: true, sortOrder: 1 });
      db.logs.unshift({ id: "late-log", taskId: task.id, actorName: "Legacy callback", actorRole: "管理员", action: "旧回调完成", createdAt: "2026-08-12T02:00:00.000Z" });
    })).rejects.toBeInstanceOf(RecycledProjectMutationError);

    expect(await readDb()).toEqual(before);
  });
});
