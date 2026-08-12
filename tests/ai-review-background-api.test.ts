import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuplicateMessageError } from "@vercel/queue";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app, processAiReviewQueueMessage, recoverPersistedAiReviewJobs, startLocalAiReviewWorker } from "../server/index";
import { mutateDb, readDb } from "../server/db";
import { startTestApiServer } from "./helpers/testApiServer";

const { sendQueueMessage } = vi.hoisted(() => ({
  sendQueueMessage: vi.fn(async () => ({ messageId: "queue-message" }))
}));

vi.mock("@vercel/queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/queue")>()),
  send: sendQueueMessage
}));

let testApi: Awaited<ReturnType<typeof startTestApiServer>>;
let testTempDir = "";
const managedEnvironmentNames = [
  "REVIEWS_DB_PATH",
  "AI_CONFIG_PATH",
  "BRAND_STANDARD_UPLOAD_PATH",
  "AI_REVIEW_DISABLE_BACKGROUND",
  "DATABASE_URL",
  "POSTGRES_URL",
  "POSTGRES_PRISMA_URL",
  "VERCEL",
  "AI_REVIEW_QUEUE_MODE",
  "AI_PROVIDER_API_KEY",
  "OPENAI_API_KEY",
  "AI_PROVIDER_BASE_URL",
  "AI_REVIEW_PROVIDER_TIMEOUT_MS"
] as const;
const originalEnvironment = Object.fromEntries(managedEnvironmentNames.map((name) => [name, process.env[name]]));

const designerHeaders = {
  "x-access-code": "emke.de",
  "x-actor-name": encodeURIComponent("Hale"),
  "x-actor-role": encodeURIComponent("设计师")
};

async function createUpload(title: string) {
  return testApi.request
    .post("/api/reviews/upload-images")
    .set(designerHeaders)
    .send({
      title,
      contentType: "官网 Banner",
      images: [{ fileName: "hero.png", mimeType: "image/png", dataUrl: "data:image/png;base64,iVBORw0KGgo=" }]
    });
}

async function waitForStatus(taskId: string, expected: string) {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const task = (await readDb()).tasks.find((item) => item.id === taskId);
    if (task?.status === expected) return task;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`task ${taskId} did not reach ${expected}`);
}

beforeAll(async () => {
  testApi = await startTestApiServer(app);
});

afterAll(async () => {
  await testApi.close();
});

beforeEach(() => {
  testTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "emke-ai-background-"));
  process.env.REVIEWS_DB_PATH = path.join(testTempDir, "reviews.json");
  process.env.AI_CONFIG_PATH = path.join(testTempDir, "ai-config.json");
  process.env.BRAND_STANDARD_UPLOAD_PATH = path.join(testTempDir, "brand-standard.md");
  process.env.AI_REVIEW_DISABLE_BACKGROUND = "1";
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  delete process.env.AI_REVIEW_QUEUE_MODE;
  delete process.env.AI_PROVIDER_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.AI_PROVIDER_BASE_URL;
  delete process.env.AI_REVIEW_PROVIDER_TIMEOUT_MS;
  sendQueueMessage.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const name of managedEnvironmentNames) {
    const originalValue = originalEnvironment[name];
    if (originalValue === undefined) delete process.env[name];
    else process.env[name] = originalValue;
  }
  if (testTempDir) fs.rmSync(testTempDir, { recursive: true, force: true });
  testTempDir = "";
});

function providerCompletion(content: object) {
  return new Response(JSON.stringify({
    id: "chatcmpl-test",
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: "test-model",
    choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(content) }, finish_reason: "stop" }]
  }), { status: 200, headers: { "content-type": "application/json" } });
}

function validProviderReview() {
  return {
    total_score: 86,
    conclusion: "Provider review",
    veto_issues: [],
    dimension_scores: {
      brand_consistency: { score: 22, max_score: 25, comment: "Brand" },
      layout_standard: { score: 22, max_score: 25, comment: "Layout" },
      ecommerce_expression: { score: 22, max_score: 25, comment: "Commerce" },
      delivery_standard: { score: 12, max_score: 15, comment: "Delivery" },
      design_system_discipline: { score: 8, max_score: 10, comment: "System" }
    },
    issues: []
  };
}

describe("automatic AI review worker", () => {
  it("finishes a submitted review without opening its detail page", async () => {
    delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
    const worker = startLocalAiReviewWorker({ intervalMs: 5 });
    try {
      const response = await createUpload("Automatic review");
      expect(response.status).toBe(202);
      await waitForStatus(response.body.task.id, "department_review");
      const db = await readDb();
      expect(db.results.filter((result) => result.taskId === response.body.task.id)).toHaveLength(1);
      expect(db.jobs.find((job) => job.taskId === response.body.task.id)).toMatchObject({ status: "succeeded", attempt: 1 });
    } finally {
      worker.stop();
    }
  });

  it("moves an AI provider failure to retryable failed state and retries the same version", async () => {
    process.env.AI_PROVIDER_API_KEY = "test-key";
    process.env.AI_PROVIDER_BASE_URL = "http://127.0.0.1:1/v1";
    process.env.AI_REVIEW_PROVIDER_TIMEOUT_MS = "100";
    const created = await createUpload("Retry review");
    const taskId = created.body.task.id;

    const firstWorker = startLocalAiReviewWorker({ intervalMs: 5, force: true });
    try {
      await waitForStatus(taskId, "ai_review_failed");
    } finally {
      firstWorker.stop();
    }

    delete process.env.AI_PROVIDER_API_KEY;
    delete process.env.AI_PROVIDER_BASE_URL;
    delete process.env.AI_REVIEW_PROVIDER_TIMEOUT_MS;
    delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
    const retryWorker = startLocalAiReviewWorker({ intervalMs: 5 });
    try {
      const retry = await testApi.request.post(`/api/reviews/${taskId}/start-ai-review`).set(designerHeaders).send({});
      expect(retry.status).toBe(202);
      await waitForStatus(taskId, "department_review");
      const db = await readDb();
      expect(db.tasks.find((task) => task.id === taskId)?.submissionRound).toBe(1);
      expect(db.results.filter((result) => result.taskId === taskId && result.submissionRound === 1)).toHaveLength(1);
    } finally {
      retryWorker.stop();
    }
  });

  it("claims a duplicated durable message only once", async () => {
    const created = await createUpload("Duplicate delivery");
    const db = await readDb();
    const job = db.jobs.find((item) => item.taskId === created.body.task.id)!;
    const message = { jobId: job.id, taskId: job.taskId, submissionRound: job.submissionRound };

    await Promise.all([processAiReviewQueueMessage(message), processAiReviewQueueMessage(message)]);

    const completed = await readDb();
    expect(completed.results.filter((result) => result.taskId === job.taskId)).toHaveLength(1);
    expect(completed.jobs.find((item) => item.id === job.id)).toMatchObject({ status: "succeeded", attempt: 1 });
  });

  it("ignores an expired delivery after a newer job owns the same review round", async () => {
    const created = await createUpload("Stale delivery");
    const taskId = created.body.task.id;
    const staleJob = (await readDb()).jobs.find((item) => item.taskId === taskId)!;
    await mutateDb((db) => {
      const job = db.jobs.find((item) => item.id === staleJob.id)!;
      job.status = "running";
      job.stage = "analyzing";
      job.leaseExpiresAt = new Date(Date.now() - 1_000).toISOString();
      db.jobs.push({
        ...job,
        id: `${job.id}_newer`,
        status: "queued",
        stage: "queued",
        attempt: 0,
        createdAt: new Date(Date.parse(job.createdAt) + 1_000).toISOString(),
        updatedAt: new Date(Date.parse(job.updatedAt) + 1_000).toISOString(),
        startedAt: undefined,
        finishedAt: undefined,
        leaseExpiresAt: undefined
      });
    });

    const result = await processAiReviewQueueMessage({
      jobId: staleJob.id,
      taskId,
      submissionRound: 1
    });

    expect(result).toMatchObject({ claimed: false, reason: "inactive" });
    const db = await readDb();
    expect(db.tasks.find((task) => task.id === taskId)?.status).toBe("ai_reviewing");
    expect(db.results.filter((reviewResult) => reviewResult.taskId === taskId)).toHaveLength(0);
    expect(db.jobs.find((job) => job.id === `${staleJob.id}_newer`)).toMatchObject({ status: "queued", attempt: 0 });
  });

  it("prevents an expired attempt from overwriting the reclaimed attempt", async () => {
    process.env.AI_PROVIDER_API_KEY = "test-key";
    process.env.AI_PROVIDER_BASE_URL = "http://provider.test/v1";
    process.env.AI_REVIEW_PROVIDER_TIMEOUT_MS = "5000";
    const created = await createUpload("Attempt fencing");
    const db = await readDb();
    const job = db.jobs.find((item) => item.taskId === created.body.task.id)!;
    let releaseFirst: (response: Response) => void = () => {};
    const firstResponse = new Promise<Response>((resolve) => { releaseFirst = resolve; });
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => firstResponse)
      .mockResolvedValueOnce(providerCompletion(validProviderReview()));
    vi.stubGlobal("fetch", fetchMock);

    const message = { jobId: job.id, taskId: job.taskId, submissionRound: job.submissionRound };
    const firstAttempt = processAiReviewQueueMessage(message);
    while (fetchMock.mock.calls.length < 1) await new Promise((resolve) => setTimeout(resolve, 1));
    await mutateDb((currentDb) => {
      const runningJob = currentDb.jobs.find((item) => item.id === job.id)!;
      runningJob.leaseExpiresAt = new Date(Date.now() - 1_000).toISOString();
    });
    const secondAttempt = processAiReviewQueueMessage(message);
    while (fetchMock.mock.calls.length < 2) await new Promise((resolve) => setTimeout(resolve, 1));
    await secondAttempt;
    releaseFirst(providerCompletion({}));
    await firstAttempt;

    const completed = await readDb();
    expect(completed.tasks.find((task) => task.id === job.taskId)).toMatchObject({ status: "department_review", aiTotalScore: 86 });
    expect(completed.jobs.find((item) => item.id === job.id)).toMatchObject({ status: "succeeded", stage: "succeeded", attempt: 2 });
    expect(completed.results.filter((result) => result.taskId === job.taskId)).toHaveLength(1);
  });

  it("publishes a durable production message with a job idempotency key", async () => {
    process.env.AI_REVIEW_QUEUE_MODE = "vercel";
    delete process.env.AI_REVIEW_DISABLE_BACKGROUND;

    const response = await createUpload("Durable queue publish");
    const job = (await readDb()).jobs.find((item) => item.taskId === response.body.task.id)!;

    expect(response.status).toBe(202);
    expect(sendQueueMessage).toHaveBeenCalledWith("emke-ai-review", {
      jobId: job.id,
      taskId: job.taskId,
      submissionRound: 1
    }, expect.objectContaining({ idempotencyKey: job.id }));
    expect((await readDb()).jobs.find((item) => item.id === job.id)?.publishedAt).toEqual(expect.any(String));
  });

  it("republishes a persisted pre-deployment job once with its original idempotency key", async () => {
    const created = await createUpload("Pre-deployment job");
    const job = (await readDb()).jobs.find((item) => item.taskId === created.body.task.id)!;
    process.env.AI_REVIEW_QUEUE_MODE = "vercel";
    delete process.env.AI_REVIEW_DISABLE_BACKGROUND;

    const recovery = await recoverPersistedAiReviewJobs();
    const repeatedRecovery = await recoverPersistedAiReviewJobs();

    expect(recovery).toEqual({ attempted: 1, published: 1, failed: 0 });
    expect(repeatedRecovery).toEqual({ attempted: 0, published: 0, failed: 0 });
    expect(sendQueueMessage).toHaveBeenCalledTimes(1);
    expect(sendQueueMessage).toHaveBeenCalledWith("emke-ai-review", {
      jobId: job.id,
      taskId: job.taskId,
      submissionRound: 1
    }, expect.objectContaining({ idempotencyKey: job.id }));
    expect((await readDb()).tasks.find((task) => task.id === job.taskId)?.status).toBe("ai_reviewing");
  });

  it("treats an idempotency duplicate as an already published recovery", async () => {
    const created = await createUpload("Duplicate recovery");
    const job = (await readDb()).jobs.find((item) => item.taskId === created.body.task.id)!;
    process.env.AI_REVIEW_QUEUE_MODE = "vercel";
    delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
    sendQueueMessage.mockRejectedValueOnce(new DuplicateMessageError("already sent", job.id));

    const recovery = await recoverPersistedAiReviewJobs();

    expect(recovery).toEqual({ attempted: 1, published: 1, failed: 0 });
    const db = await readDb();
    expect(db.tasks.find((task) => task.id === job.taskId)?.status).toBe("ai_reviewing");
    expect(db.jobs.find((item) => item.id === job.id)).toMatchObject({ status: "queued", publishedAt: expect.any(String) });
  });

  it("recovers unpublished legacy jobs on an authenticated workspace read, not public health", async () => {
    const created = await createUpload("Authenticated recovery");
    const job = (await readDb()).jobs.find((item) => item.taskId === created.body.task.id)!;
    process.env.AI_REVIEW_QUEUE_MODE = "vercel";
    delete process.env.AI_REVIEW_DISABLE_BACKGROUND;

    const health = await testApi.request.get("/api/health");
    expect(health.status).toBe(200);
    expect(sendQueueMessage).not.toHaveBeenCalled();

    const list = await testApi.request.get("/api/reviews").set(designerHeaders);
    expect(list.status).toBe(200);
    expect(sendQueueMessage).toHaveBeenCalledTimes(1);
    expect((await readDb()).jobs.find((item) => item.id === job.id)?.publishedAt).toEqual(expect.any(String));
  });

  it("does not race recovery against a fresh publication that is still in flight", async () => {
    process.env.AI_REVIEW_QUEUE_MODE = "vercel";
    delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
    let finishPublish: (result: { messageId: string }) => void = () => {};
    const pendingPublish = new Promise<{ messageId: string }>((resolve) => { finishPublish = resolve; });
    sendQueueMessage.mockImplementationOnce(() => pendingPublish);

    const uploadPromise = createUpload("In-flight publication");
    while (sendQueueMessage.mock.calls.length < 1) await new Promise((resolve) => setTimeout(resolve, 1));
    const list = await testApi.request.get("/api/reviews").set(designerHeaders);
    expect(list.status).toBe(200);
    expect(sendQueueMessage).toHaveBeenCalledTimes(1);

    finishPublish({ messageId: "fresh-message" });
    const upload = await uploadPromise;
    expect(upload.status).toBe(202);
    const db = await readDb();
    expect(db.tasks.find((task) => task.id === upload.body.task.id)?.status).toBe("ai_reviewing");
    expect(db.jobs.find((job) => job.taskId === upload.body.task.id)).toMatchObject({ publicationStatus: "published", publishedAt: expect.any(String) });
  });

  it("lets only one recovery claim an unpublished legacy job", async () => {
    const created = await createUpload("Concurrent legacy recovery");
    const job = (await readDb()).jobs.find((item) => item.taskId === created.body.task.id)!;
    process.env.AI_REVIEW_QUEUE_MODE = "vercel";
    delete process.env.AI_REVIEW_DISABLE_BACKGROUND;

    const recoveries = await Promise.all([recoverPersistedAiReviewJobs(), recoverPersistedAiReviewJobs()]);

    expect(recoveries).toContainEqual({ attempted: 1, published: 1, failed: 0 });
    expect(recoveries).toContainEqual({ attempted: 0, published: 0, failed: 0 });
    expect(sendQueueMessage).toHaveBeenCalledTimes(1);
    expect((await readDb()).jobs.find((item) => item.id === job.id)).toMatchObject({ publicationStatus: "published" });
  });

  it("does not rewrite storage when there is no unpublished legacy job", async () => {
    process.env.AI_REVIEW_QUEUE_MODE = "vercel";
    delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
    const created = await createUpload("No recovery write");
    expect(created.status).toBe(202);
    const databasePath = process.env.REVIEWS_DB_PATH!;
    const before = fs.statSync(databasePath).mtimeMs;
    await new Promise((resolve) => setTimeout(resolve, 10));

    const recovery = await recoverPersistedAiReviewJobs();

    expect(recovery).toEqual({ attempted: 0, published: 0, failed: 0 });
    expect(fs.statSync(databasePath).mtimeMs).toBe(before);
  });

  it("marks the job failed when production queue publication is rejected", async () => {
    process.env.AI_REVIEW_QUEUE_MODE = "vercel";
    delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
    sendQueueMessage.mockRejectedValueOnce(new Error("queue unavailable"));

    const response = await createUpload("Queue publish failure");
    expect(response.status).toBe(503);
    const db = await readDb();
    expect(db.tasks[0]).toMatchObject({ status: "ai_review_failed", submissionRound: 1 });
    expect(db.jobs[0]).toMatchObject({ status: "failed", stage: "failed", error: expect.stringContaining("queue unavailable") });
  });

  it("accepts only one concurrent retry for the same failed review round", async () => {
    const created = await createUpload("Concurrent retry");
    const taskId = created.body.task.id;
    await mutateDb((db) => {
      const task = db.tasks.find((item) => item.id === taskId)!;
      task.status = "ai_review_failed";
      const job = db.jobs.find((item) => item.taskId === taskId)!;
      job.status = "failed";
      job.stage = "failed";
      job.finishedAt = new Date().toISOString();
    });

    let releaseMutation: () => void = () => {};
    let mutationStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => { mutationStarted = resolve; });
    const gate = new Promise<void>((resolve) => { releaseMutation = resolve; });
    const blocker = mutateDb(async () => {
      mutationStarted();
      await gate;
    });
    await started;
    const responsesPromise = Promise.all([
      testApi.request.post(`/api/reviews/${taskId}/start-ai-review`).set(designerHeaders).send({}),
      testApi.request.post(`/api/reviews/${taskId}/start-ai-review`).set(designerHeaders).send({})
    ]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseMutation();
    await blocker;
    const responses = await responsesPromise;

    expect(responses.map((response) => response.status).sort()).toEqual([202, 400]);
    const db = await readDb();
    expect(db.jobs.filter((job) => job.taskId === taskId && job.submissionRound === 1)).toHaveLength(2);
    expect(db.jobs.filter((job) => job.taskId === taskId && ["queued", "running"].includes(job.status))).toHaveLength(1);
  });
});
