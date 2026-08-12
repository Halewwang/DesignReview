import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { sendQueueMessage } = vi.hoisted(() => ({
  sendQueueMessage: vi.fn(async () => ({ messageId: "review-read-budget-message" }))
}));

vi.mock("@vercel/queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/queue")>()),
  send: sendQueueMessage
}));

import { app } from "../server/index";
import { createEmptyDb, mutateDb, readDb, setReviewStoreReadObserverForTest } from "../server/db";
import { createSession } from "../server/services/sessionStore";
import { startTestApiServer } from "./helpers/testApiServer";

let testApi: Awaited<ReturnType<typeof startTestApiServer>>;
let testDirectory = "";
const bearerToken = "review-read-budget-secret-bearer-token";
const reviewTitle = "SECRET review title must never enter request metrics";
let reviewStoreReads = 0;

function request() {
  return testApi.request;
}

function authorization() {
  return { Authorization: `Bearer ${bearerToken}` };
}

beforeAll(async () => {
  testApi = await startTestApiServer(app);
});

afterAll(async () => {
  await testApi.close();
});

beforeEach(async () => {
  testDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "emke-review-read-budget-"));
  process.env.REVIEWS_DB_PATH = path.join(testDirectory, "reviews.json");
  process.env.AI_REVIEW_QUEUE_MODE = "vercel";
  delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "0";
  await mutateDb((db) => {
    Object.assign(db, createEmptyDb());
    db.tasks.push({
      id: "task_read_budget",
      title: reviewTitle,
      contentType: "官网 Banner",
      description: "Sensitive review description",
      source: "upload",
      status: "department_review",
      priority: "普通",
      submitterName: "Hale",
      submitterId: "hale.user",
      submitterRole: "设计师",
      createdAt: "2026-08-12T00:00:00.000Z",
      updatedAt: "2026-08-12T00:00:00.000Z",
      submissionRound: 1
    });
  });
  await createSession(bearerToken, {
    id: "session_read_budget",
    accountId: "hale.user",
    role: "设计师",
    name: "Hale",
    bootstrap: false,
    createdAt: "2026-08-12T00:00:00.000Z",
    expiresAt: "2099-08-12T12:00:00.000Z"
  });
  sendQueueMessage.mockReset();
  sendQueueMessage.mockResolvedValue({ messageId: "review-read-budget-message" });
  reviewStoreReads = 0;
  setReviewStoreReadObserverForTest(() => { reviewStoreReads += 1; });
});

afterEach(() => {
  delete process.env.REVIEWS_DB_PATH;
  delete process.env.AI_REVIEW_QUEUE_MODE;
  delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
  delete process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH;
  delete process.env.REQUEST_METRICS_SLOW_THRESHOLD_MS;
  delete process.env.AI_REVIEW_RUNNING_STALE_MINUTES;
  setReviewStoreReadObserverForTest(undefined);
  vi.restoreAllMocks();
  if (testDirectory) fs.rmSync(testDirectory, { recursive: true, force: true });
  testDirectory = "";
});

describe("review read budgets", () => {
  it("uses one review-store snapshot for an authenticated dashboard request with recovery enabled", async () => {
    const response = await request().get("/api/reviews").set(authorization());

    expect(response.status).toBe(200);
    expect(response.body).toEqual([expect.objectContaining({ id: "task_read_budget" })]);
    expect(reviewStoreReads).toBe(1);
  });

  it("uses the same single review-store snapshot for authorization and detail projection", async () => {
    const response = await request().get("/api/reviews/task_read_budget").set(authorization());

    expect(response.status).toBe(200);
    expect(response.body.task).toEqual(expect.objectContaining({ id: "task_read_budget" }));
    expect(reviewStoreReads).toBe(1);
  });

  it("recovers a queued AI publication after responding without rereading the review store", async () => {
    await mutateDb((db) => {
      const task = db.tasks.find((item) => item.id === "task_read_budget")!;
      task.status = "ai_reviewing";
      db.jobs.push({
        id: "job_read_budget_recovery",
        taskId: task.id,
        submissionRound: 1,
        status: "queued",
        stage: "queued",
        attempt: 0,
        actorName: "Hale",
        actorRole: "设计师",
        actorId: "hale.user",
        createdAt: task.updatedAt,
        updatedAt: task.updatedAt
      });
    });
    reviewStoreReads = 0;

    const response = await request().get("/api/reviews").set(authorization());
    for (let attempt = 0; attempt < 50 && sendQueueMessage.mock.calls.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }

    expect(response.status).toBe(200);
    expect(reviewStoreReads).toBe(1);
    expect(sendQueueMessage).toHaveBeenCalledTimes(1);
    expect(sendQueueMessage).toHaveBeenCalledWith("emke-ai-review", expect.objectContaining({
      jobId: "job_read_budget_recovery",
      taskId: "task_read_budget"
    }), expect.objectContaining({ idempotencyKey: "job_read_budget_recovery" }));
  });

  it("does not let delayed stale-review maintenance overwrite a newer task state", async () => {
    process.env.AI_REVIEW_RUNNING_STALE_MINUTES = "1";
    let releasePublication!: (value: { messageId: string }) => void;
    const pendingPublication = new Promise<{ messageId: string }>((resolve) => { releasePublication = resolve; });
    sendQueueMessage.mockImplementationOnce(() => pendingPublication);
    await mutateDb((db) => {
      const staleTask = db.tasks.find((item) => item.id === "task_read_budget")!;
      staleTask.status = "ai_reviewing";
      staleTask.updatedAt = "2020-01-01T00:00:00.000Z";
      db.jobs.push({
        id: "job_read_budget_stale",
        taskId: staleTask.id,
        submissionRound: 1,
        status: "running",
        stage: "analyzing",
        attempt: 1,
        actorName: "Hale",
        actorRole: "设计师",
        actorId: "hale.user",
        createdAt: staleTask.updatedAt,
        updatedAt: staleTask.updatedAt,
        leaseExpiresAt: staleTask.updatedAt
      });
      db.tasks.push({
        ...staleTask,
        id: "task_recovery_barrier",
        title: "Recovery barrier",
        updatedAt: "2026-08-12T00:00:00.000Z"
      });
      db.jobs.push({
        id: "job_recovery_barrier",
        taskId: "task_recovery_barrier",
        submissionRound: 1,
        status: "queued",
        stage: "queued",
        attempt: 0,
        actorName: "Hale",
        actorRole: "设计师",
        actorId: "hale.user",
        createdAt: "2026-08-12T00:00:00.000Z",
        updatedAt: "2026-08-12T00:00:00.000Z"
      });
    });
    reviewStoreReads = 0;

    const response = await request().get("/api/reviews/task_read_budget").set(authorization());
    for (let attempt = 0; attempt < 50 && sendQueueMessage.mock.calls.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(response.body.task.status).toBe("ai_review_failed");
    expect(reviewStoreReads).toBe(1);
    expect(sendQueueMessage).toHaveBeenCalledTimes(1);

    await mutateDb((db) => {
      const task = db.tasks.find((item) => item.id === "task_read_budget")!;
      task.status = "department_review";
      task.updatedAt = "2026-08-12T00:05:00.000Z";
      const job = db.jobs.find((item) => item.id === "job_read_budget_stale")!;
      job.status = "succeeded";
      job.stage = "succeeded";
      job.updatedAt = task.updatedAt;
      job.finishedAt = task.updatedAt;
    });
    releasePublication({ messageId: "released-review-read-budget-message" });
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const snapshot = await readDb();
      if (snapshot.jobs.find((item) => item.id === "job_recovery_barrier")?.publishedAt) break;
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    const database = await readDb();
    expect(database.tasks.find((item) => item.id === "task_read_budget")).toMatchObject({
      status: "department_review",
      updatedAt: "2026-08-12T00:05:00.000Z"
    });
    expect(database.jobs.find((item) => item.id === "job_read_budget_stale")).toMatchObject({ status: "succeeded", stage: "succeeded" });
    expect(database.logs.filter((item) => item.taskId === "task_read_budget" && item.action.includes("AI 初审超时"))).toHaveLength(0);
  });
});

describe("review request measurements", () => {
  it("adds request and timing headers to an empty CORS preflight response", async () => {
    const response = await request()
      .options("/api/reviews")
      .set("Origin", "https://review.example")
      .set("Access-Control-Request-Method", "GET");

    expect(response.status).toBe(204);
    expect(response.headers["x-request-id"]).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(response.headers["server-timing"]).toMatch(/auth;dur=[0-9.]+/);
    expect(response.headers["server-timing"]).toMatch(/total;dur=[0-9.]+/);
  });

  it.each([
    ["success", "/api/reviews/task_read_budget", 200],
    ["handled error", "/api/reviews/task_read_budget?round=invalid", 400]
  ])("adds safe request and timing headers to a %s response", async (_caseName, url, status) => {
    const response = await request().get(url).set(authorization());

    expect(response.status).toBe(status);
    expect(response.headers["x-request-id"]).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(response.headers["server-timing"]).toMatch(/auth;dur=[0-9.]+/);
    expect(response.headers["server-timing"]).toMatch(/reviewRead;dur=[0-9.]+/);
    expect(response.headers["server-timing"]).toMatch(/reconcile;dur=[0-9.]+/);
    expect(response.headers["server-timing"]).toMatch(/serialize;dur=[0-9.]+/);
    expect(response.headers["server-timing"]).toMatch(/total;dur=[0-9.]+/);
    expect(JSON.stringify(response.headers)).not.toContain(bearerToken);
    expect(JSON.stringify(response.headers)).not.toContain(reviewTitle);
  });

  it("serializes a large detail payload once and records the actual response byte length", async () => {
    const inlineImage = `data:image/png;base64,${"A".repeat(100_000)}`;
    await mutateDb((db) => {
      db.frames.push({
        id: "frame_read_budget_large",
        taskId: "task_read_budget",
        submissionRound: 1,
        figmaNodeId: "upload:1",
        pageName: "Uploaded images",
        frameName: "large.png",
        width: 100,
        height: 100,
        exportedImageUrl: inlineImage,
        selected: true,
        sortOrder: 1
      });
    });
    process.env.REQUEST_METRICS_SLOW_THRESHOLD_MS = "0";
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const stringify = vi.spyOn(JSON, "stringify");

    const response = await request().get("/api/reviews/task_read_budget").set(authorization());
    const detailSerializations = stringify.mock.calls.filter(([value]) => (
      typeof value === "object" && value !== null && (value as { task?: { id?: string } }).task?.id === "task_read_budget"
    ));
    stringify.mockRestore();

    expect(response.status).toBe(200);
    expect(detailSerializations).toHaveLength(1);
    expect(response.headers["server-timing"]).toMatch(/serialize;dur=[0-9.]+/);
    const slowLog = info.mock.calls.map(([line]) => String(line)).find((line) => line.includes('"event":"api_request_slow"'))!;
    expect(JSON.parse(slowLog).responseBytes).toBe(Buffer.byteLength(JSON.stringify(response.body)));
  });

  it("logs only safe structured measurements for a slow review request", async () => {
    process.env.REQUEST_METRICS_SLOW_THRESHOLD_MS = "0";
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const sensitiveRouteValue = "SECRET_route_value_must_not_enter_metrics";

    const response = await request().get(`/api/reviews/${sensitiveRouteValue}`).set(authorization());

    expect(response.status).toBe(404);
    const slowLogs = info.mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.includes('"event":"api_request_slow"'));
    expect(slowLogs).toHaveLength(1);
    expect(slowLogs[0]).not.toContain(bearerToken);
    expect(slowLogs[0]).not.toContain(reviewTitle);
    expect(slowLogs[0]).not.toContain("Sensitive review description");
    expect(slowLogs[0]).not.toContain(sensitiveRouteValue);
    const parsed = JSON.parse(slowLogs[0]);
    expect(Object.keys(parsed).sort()).toEqual([
      "authMs",
      "event",
      "reconcileMs",
      "requestId",
      "responseBytes",
      "reviewReadMs",
      "reviewReads",
      "serializeMs",
      "sessionReads",
      "totalMs"
    ]);
    expect(parsed).toEqual(expect.objectContaining({
      event: "api_request_slow",
      requestId: response.headers["x-request-id"],
      reviewReads: 1,
      sessionReads: 1,
      responseBytes: expect.any(Number)
    }));
  });
});
