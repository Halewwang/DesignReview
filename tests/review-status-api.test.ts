import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../server/index.js";
import { createEmptyDb, mutateDb, setReviewStoreReadObserverForTest } from "../server/db.js";
import type { ReviewTask, Role } from "../server/types.js";
import { startTestApiServer } from "./helpers/testApiServer.js";

let testApi: Awaited<ReturnType<typeof startTestApiServer>>;
let testDirectory = "";
let reviewReads = 0;

const taskUpdatedAt = "2099-08-12T10:00:00.000Z";
const jobUpdatedAt = "2099-08-12T10:00:05.000Z";

function requestHeaders(role: Role, actorName: string, actorId = actorName) {
  return {
    "x-access-code": "emke.de",
    "x-actor-name": encodeURIComponent(actorName),
    "x-actor-id": encodeURIComponent(actorId),
    "x-actor-role": encodeURIComponent(role)
  };
}

function task(overrides: Partial<ReviewTask> & Pick<ReviewTask, "id" | "submitterId" | "submitterName">): ReviewTask {
  return {
    title: `Sensitive title for ${overrides.id}`,
    contentType: "官网 Banner",
    description: "Sensitive review description",
    source: "upload",
    status: "ai_reviewing",
    priority: "普通",
    ownerMigrationState: "mapped",
    submitterRole: "设计师",
    createdAt: taskUpdatedAt,
    updatedAt: taskUpdatedAt,
    submissionRound: 2,
    ...overrides
  };
}

beforeAll(async () => {
  testApi = await startTestApiServer(app);
});

afterAll(async () => {
  await testApi.close();
});

beforeEach(async () => {
  testDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "emke-review-status-"));
  process.env.NODE_ENV = "test";
  process.env.REVIEWS_DB_PATH = path.join(testDirectory, "reviews.json");
  process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "1";
  process.env.AI_REVIEW_DISABLE_BACKGROUND = "1";
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  await mutateDb((database) => {
    Object.assign(database, createEmptyDb());
    database.tasks.push(
      task({ id: "task_own", submitterId: "designer.one", submitterName: "Designer One" }),
      task({ id: "task_foreign", submitterId: "designer.two", submitterName: "Designer Two", status: "department_review", updatedAt: "2026-08-12T09:00:00.000Z" }),
      task({
        id: "task_recycled",
        submitterId: "designer.one",
        submitterName: "Designer One",
        status: "recycled",
        deletion: {
          deletedAt: "2026-08-12T08:00:00.000Z",
          purgeAfter: "2026-08-19T08:00:00.000Z",
          deletedById: "designer.one",
          deletedByName: "Designer One",
          deletedByRole: "设计师",
          deleteReason: "Obsolete project",
          deletedFromStatus: "ai_reviewing"
        }
      })
    );
    database.jobs.push({
      id: "job_status",
      taskId: "task_own",
      submissionRound: 2,
      status: "running",
      stage: "analyzing",
      attempt: 1,
      actorName: "Designer One",
      actorRole: "设计师",
      actorId: "designer.one",
      createdAt: taskUpdatedAt,
      updatedAt: jobUpdatedAt
    });
    database.frames.push({
      id: "frame_status",
      taskId: "task_own",
      submissionRound: 2,
      figmaNodeId: "upload_1",
      pageName: "Uploaded",
      frameName: "secret-frame.png",
      width: 1200,
      height: 800,
      thumbnailUrl: "data:image/png;base64,PRIVATE_IMAGE_BYTES",
      selected: true,
      sortOrder: 0
    });
  });
  reviewReads = 0;
  setReviewStoreReadObserverForTest(() => { reviewReads += 1; });
});

afterEach(() => {
  setReviewStoreReadObserverForTest(undefined);
  delete process.env.REVIEWS_DB_PATH;
  delete process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH;
  delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
  if (testDirectory) fs.rmSync(testDirectory, { recursive: true, force: true });
  testDirectory = "";
});

describe("compact review status API", () => {
  it("returns only compact task and current-job status from one review snapshot", async () => {
    const response = await testApi.request
      .get("/api/reviews/task_own/status")
      .set(requestHeaders("设计师", "Designer One", "designer.one"));

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: "task_own",
      status: "ai_reviewing",
      submissionRound: 2,
      job: { stage: "analyzing", progress: 60 },
      updatedAt: jobUpdatedAt,
      changed: true
    });
    expect(Object.keys(response.body).sort()).toEqual(["changed", "id", "job", "status", "submissionRound", "updatedAt"]);
    expect(JSON.stringify(response.body)).not.toMatch(/Sensitive|PRIVATE_IMAGE_BYTES|data:image|thumbnail|media|title|description/);
    expect(Buffer.byteLength(JSON.stringify(response.body))).toBeLessThan(2_048);
    expect(reviewReads).toBe(1);
  });

  it("returns 204 with no body when the known status timestamp is current", async () => {
    const response = await testApi.request
      .get("/api/reviews/task_own/status")
      .query({ knownUpdatedAt: jobUpdatedAt })
      .set(requestHeaders("设计师", "Designer One", "designer.one"));

    expect(response.status).toBe(204);
    expect(response.text).toBe("");
    expect(reviewReads).toBe(1);
  });

  it.each(["部门负责人", "运营", "管理员"] as const)("allows %s to read a visible compact project status", async (role) => {
    const response = await testApi.request
      .get("/api/reviews/task_foreign/status")
      .set(requestHeaders(role, role));

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: "task_foreign",
      status: "department_review",
      submissionRound: 2,
      updatedAt: "2026-08-12T09:00:00.000Z",
      changed: true
    });
    expect(reviewReads).toBe(1);
  });

  it("denies another designer without exposing compact project state", async () => {
    const response = await testApi.request
      .get("/api/reviews/task_foreign/status")
      .set(requestHeaders("设计师", "Designer One", "designer.one"));

    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: "当前身份无权查看他人任务" });
    expect(response.body).not.toHaveProperty("status");
    expect(reviewReads).toBe(1);
  });

  it("returns 410 for a recycled project and keeps the full detail route on the same safe contract", async () => {
    const response = await testApi.request
      .get("/api/reviews/task_recycled/status")
      .set(requestHeaders("管理员", "Administrator", "admin.one"));
    const detail = await testApi.request
      .get("/api/reviews/task_recycled")
      .set(requestHeaders("管理员", "Administrator", "admin.one"));

    expect(response.status).toBe(410);
    expect(response.body).toEqual({ error: "项目已不可用", state: "unavailable" });
    expect(detail.status).toBe(410);
    expect(detail.body).toEqual({ error: "项目已不可用", state: "unavailable" });
    expect(reviewReads).toBe(2);
  });

  it("does not reveal a foreign recycled project through either status or full detail", async () => {
    const status = await testApi.request
      .get("/api/reviews/task_recycled/status")
      .set(requestHeaders("设计师", "Designer Two", "designer.two"));
    const detail = await testApi.request
      .get("/api/reviews/task_recycled")
      .set(requestHeaders("设计师", "Designer Two", "designer.two"));

    expect(status.status).toBe(403);
    expect(status.body).toEqual({ error: "当前身份无权查看他人任务" });
    expect(detail.status).toBe(403);
    expect(detail.body).toEqual({ error: "当前身份无权查看他人任务" });
    expect(reviewReads).toBe(2);
  });

  it("returns 404 for an arbitrary missing status without folding it into recycled or purged", async () => {
    const response = await testApi.request
      .get("/api/reviews/task_missing/status")
      .set(requestHeaders("管理员", "Administrator", "admin.one"));

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "任务不存在" });
    expect(reviewReads).toBe(1);
  });

  it("returns changed visible dashboard items only and reads one shared snapshot", async () => {
    const response = await testApi.request
      .post("/api/reviews/status")
      .set(requestHeaders("设计师", "Designer One", "designer.one"))
      .send({
        items: [
          { id: "task_own", knownUpdatedAt: taskUpdatedAt },
          { id: "task_foreign", knownUpdatedAt: "2020-01-01T00:00:00.000Z" },
          { id: "task_recycled", knownUpdatedAt: "2020-01-01T00:00:00.000Z" },
          { id: "task_missing", knownUpdatedAt: "2020-01-01T00:00:00.000Z" }
        ]
      });

    expect(response.status).toBe(200);
    expect(response.body).toEqual([
      {
        id: "task_own",
        status: "ai_reviewing",
        submissionRound: 2,
        job: { stage: "analyzing", progress: 60 },
        updatedAt: jobUpdatedAt,
        changed: true
      },
      { id: "task_recycled", state: "unavailable", changed: true },
      { id: "task_missing", state: "missing", changed: true }
    ]);
    expect(JSON.stringify(response.body)).not.toMatch(/task_foreign|PRIVATE_IMAGE_BYTES|data:image/);
    expect(reviewReads).toBe(1);
  });

  it("returns an empty batch when every visible project timestamp is unchanged", async () => {
    const response = await testApi.request
      .post("/api/reviews/status")
      .set(requestHeaders("管理员", "Administrator", "admin.one"))
      .send({ items: [
        { id: "task_own", knownUpdatedAt: jobUpdatedAt },
        { id: "task_foreign", knownUpdatedAt: "2026-08-12T09:00:00.000Z" }
      ] });

    expect(response.status).toBe(200);
    expect(response.body).toEqual([]);
    expect(reviewReads).toBe(1);
  });

  it.each([
    ["invalid single timestamp", "get", undefined],
    ["invalid batch shape", "post", { items: [{ id: "task_own", knownUpdatedAt: "not-a-date" }] }]
  ] as const)("rejects %s without rereading review data", async (_name, method, body) => {
    const response = method === "get"
      ? await testApi.request.get("/api/reviews/task_own/status").query({ knownUpdatedAt: "not-a-date" }).set(requestHeaders("管理员", "Administrator", "admin.one"))
      : await testApi.request.post("/api/reviews/status").set(requestHeaders("管理员", "Administrator", "admin.one")).send(body);

    expect(response.status).toBe(400);
    expect(response.body).toHaveProperty("error");
    expect(reviewReads).toBeLessThanOrEqual(1);
  });

  it("requires an ISO timestamp instead of accepting a browser-dependent date shorthand", async () => {
    const response = await testApi.request
      .get("/api/reviews/task_own/status")
      .query({ knownUpdatedAt: "1" })
      .set(requestHeaders("管理员", "Administrator", "admin.one"));

    expect(response.status).toBe(400);
    expect(reviewReads).toBe(0);
  });
});
