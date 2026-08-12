import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuplicateMessageError } from "@vercel/queue";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app, processAiReviewQueueMessage, recoverPersistedAiReviewJobs, startLocalAiReviewWorker } from "../server/index";
import { createEmptyDb, mutateDb, readDb } from "../server/db";
import { buildVisionContent } from "../server/services/aiReview";
import { hashAccessCode } from "../server/services/accessCodeHash";
import { createTrustedAccount } from "../server/services/trustedAccounts";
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
  "AI_MODEL",
  "AI_PROVIDER_BASE_URL",
  "AI_REVIEW_PROVIDER_TIMEOUT_MS",
  "AI_REVIEW_EXECUTION_TIMEOUT_MS"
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

async function createUploadFrames(title: string, fileNames: string[]) {
  return testApi.request
    .post("/api/reviews/upload-images")
    .set(designerHeaders)
    .send({
      title,
      contentType: "官网 Banner",
      images: fileNames.map((fileName) => ({ fileName, mimeType: "image/png", dataUrl: "data:image/png;base64,iVBORw0KGgo=" }))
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

beforeEach(async () => {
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
  delete process.env.AI_MODEL;
  delete process.env.AI_PROVIDER_BASE_URL;
  delete process.env.AI_REVIEW_PROVIDER_TIMEOUT_MS;
  delete process.env.AI_REVIEW_EXECUTION_TIMEOUT_MS;
  sendQueueMessage.mockReset();
  sendQueueMessage.mockResolvedValue({ messageId: "queue-message" });
  await mutateDb((db) => Object.assign(db, createEmptyDb()));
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
  it("does not let a queued AI callback write after the project is recycled", async () => {
    const created = await createUpload("Recycle late AI callback");
    expect(created.status).toBe(202);
    const task = created.body.task as { id: string; updatedAt: string };
    const job = (await readDb()).jobs.find((item) => item.taskId === task.id)!;
    await mutateDb((db) => {
      const current = db.tasks.find((item) => item.id === task.id)!;
      current.submitterId = "designer.recycle";
      current.ownerMigrationState = "mapped";
    });
    await createTrustedAccount({
      id: "designer.recycle",
      displayName: "Recycle Designer",
      role: "设计师",
      active: true,
      accessCodeHash: await hashAccessCode("test-only-access-code"),
      legacyAliases: [],
      createdById: "test-bootstrap"
    });
    const access = await testApi.request.post("/api/access").send({ accountId: "designer.recycle", accessCode: "test-only-access-code" });
    expect(access.status).toBe(200);
    const current = (await readDb()).tasks.find((item) => item.id === task.id)!;
    const recycled = await testApi.request
      .post(`/api/reviews/${task.id}/recycle`)
      .set({ Authorization: `Bearer ${access.body.session.token}` })
      .send({ reason: "Cancel queued AI", expectedUpdatedAt: current.updatedAt });
    expect(recycled.status).toBe(200);

    const late = await processAiReviewQueueMessage({ jobId: job.id, taskId: job.taskId, submissionRound: job.submissionRound });
    const db = await readDb();
    expect(late).toMatchObject({ claimed: false });
    expect(db.tasks.find((item) => item.id === task.id)).toMatchObject({ status: "recycled" });
    expect(db.results.filter((item) => item.taskId === task.id)).toHaveLength(0);
    expect(db.issues.filter((item) => item.taskId === task.id)).toHaveLength(0);
  });

  it("labels each review image with its durable Frame identity", () => {
    const heroFrame = {
      id: "frame-hero",
      taskId: "task-1",
      submissionRound: 1,
      figmaNodeId: "1:2",
      pageName: "Homepage",
      frameName: "hero.png",
      width: 1440,
      height: 720,
      exportedImageUrl: "https://images.example/hero.png",
      selected: true,
      sortOrder: 1
    };
    const detailFrame = {
      id: "frame-detail",
      taskId: "task-1",
      submissionRound: 1,
      figmaNodeId: "1:3",
      pageName: "Homepage",
      frameName: "detail.png",
      width: 1440,
      height: 720,
      exportedImageUrl: "https://images.example/detail.png",
      selected: true,
      sortOrder: 2
    };

    const content = buildVisionContent("audit", [heroFrame, detailFrame]);

    expect(content.map((part) => part.type)).toEqual(["text", "text", "image_url", "text", "image_url"]);
    expect(content[1]).toEqual({ type: "text", text: "FRAME 1 | id=frame-hero | name=hero.png" });
    expect(content[3]).toEqual({ type: "text", text: "FRAME 2 | id=frame-detail | name=detail.png" });
    expect(content[2]).toEqual({ type: "image_url", image_url: { url: "https://images.example/hero.png", detail: "high" } });
    expect(content[4]).toEqual({ type: "image_url", image_url: { url: "https://images.example/detail.png", detail: "high" } });
  });

  it.each([
    {
      name: "binds an omitted Frame name to the sole selected Frame",
      fileNames: ["only.png"],
      frameName: undefined,
      expectedBinding: { frameName: "only.png" },
      keepsAnnotation: true
    },
    {
      name: "keeps text but removes an unbound annotation when multiple Frames omit the Frame name",
      fileNames: ["hero.png", "detail.png"],
      frameName: undefined,
      expectedBinding: undefined,
      keepsAnnotation: false
    },
    {
      name: "keeps text but removes an annotation whose Frame name is unknown",
      fileNames: ["hero.png", "detail.png"],
      frameName: "missing.png",
      expectedBinding: undefined,
      keepsAnnotation: false
    },
    {
      name: "keeps text but removes an annotation when the exact Frame name is duplicated",
      fileNames: ["repeated.png", "repeated.png"],
      frameName: "repeated.png",
      expectedBinding: undefined,
      keepsAnnotation: false
    },
    {
      name: "binds an exact Frame name when multiple Frames are selected",
      fileNames: ["hero.png", "detail.png"],
      frameName: "detail.png",
      expectedBinding: { frameName: "detail.png" },
      keepsAnnotation: true
    }
  ])("$name", async ({ fileNames, frameName, expectedBinding, keepsAnnotation }) => {
    process.env.AI_PROVIDER_API_KEY = "test-key";
    process.env.AI_PROVIDER_BASE_URL = "http://provider.test/v1";
    const providerReview = {
      ...validProviderReview(),
      issues: [{
        title: "Frame binding evidence",
        type: "品牌一致性",
        severity: "中等",
        description: "Keep this review text",
        suggestion: "Keep this review suggestion",
        ...(frameName === undefined ? {} : { frame_name: frameName }),
        annotation_suggestion: {
          type: "rect",
          x_percent: 33,
          y_percent: 66,
          width_percent: 26,
          height_percent: 8,
          confidence: 0.8
        }
      }]
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(providerCompletion(providerReview)));
    const created = await createUploadFrames(`Frame binding ${fileNames.join("-")}`, fileNames);
    expect(created.status).toBe(202);
    const job = (await readDb()).jobs.find((item) => item.taskId === created.body.task.id)!;

    await processAiReviewQueueMessage({ jobId: job.id, taskId: job.taskId, submissionRound: job.submissionRound });

    const db = await readDb();
    const savedIssue = db.issues.find((issue) => issue.taskId === job.taskId)!;
    expect(savedIssue.description).toBe("Keep this review text");
    if (expectedBinding) {
      const expectedFrame = db.frames.find((item) => item.taskId === job.taskId && item.frameName === expectedBinding.frameName)!;
      expect(savedIssue).toMatchObject({ frameId: expectedFrame.id, frameName: expectedFrame.frameName });
    } else {
      expect(savedIssue.frameId).toBeUndefined();
      expect(savedIssue.frameName).toBeUndefined();
    }
    if (keepsAnnotation) expect(savedIssue.annotationSuggestion).toBeDefined();
    else expect(savedIssue.annotationSuggestion).toBeUndefined();
  });

  it("suppresses only unsafe historical AI annotations in the internal detail response", async () => {
    const created = await createUpload("Historical annotation response");
    const taskId = created.body.task.id;
    const frame = (await readDb()).frames.find((item) => item.taskId === taskId)!;
    await mutateDb((db) => {
      const common = {
        taskId,
        reviewResultId: "historical-result",
        submissionRound: 1,
        title: "Historical issue",
        type: "品牌一致性" as const,
        severity: "中等" as const,
        frameName: frame.frameName,
        description: "Historical issue text remains visible",
        suggestion: "Historical suggestion remains visible",
        relatedStandardSource: "EMKE VIS",
        relatedStandardSection: "Brand",
        mustFix: false,
        resolutionStatus: "待解决" as const,
        createdAt: "2026-08-12T00:00:00.000Z"
      };
      db.issues.push(
        { ...common, id: "ai-unbound", origin: "ai", annotationSuggestion: { type: "point", xPercent: 10, yPercent: 20, confidence: 0.95, source: "ai" } },
        { ...common, id: "ai-unbound-manual-source", origin: "ai", annotationSuggestion: { type: "point", xPercent: 15, yPercent: 25, source: "manual" } },
        { ...common, id: "ai-no-confidence", origin: "ai", frameId: frame.id, annotationSuggestion: { type: "point", xPercent: 20, yPercent: 30, source: "ai" } },
        { ...common, id: "ai-trusted", origin: "ai", frameId: frame.id, annotationSuggestion: { type: "point", xPercent: 30, yPercent: 40, confidence: 0.8, source: "ai" } },
        { ...common, id: "ai-manual-source-no-confidence", origin: "ai", frameId: frame.id, annotationSuggestion: { type: "point", xPercent: 40, yPercent: 50, source: "manual" } },
        { ...common, id: "ai-manual-source-low-confidence", origin: "ai", frameId: frame.id, annotationSuggestion: { type: "point", xPercent: 45, yPercent: 55, confidence: 0.79, source: "manual" } },
        { ...common, id: "ai-manual-source-trusted", origin: "ai", frameId: frame.id, annotationSuggestion: { type: "point", xPercent: 50, yPercent: 60, confidence: 0.8, source: "manual" } },
        { ...common, id: "department-manual", origin: "department", frameId: frame.id, annotationSuggestion: { type: "point", xPercent: 55, yPercent: 65, source: "manual" } }
      );
    });

    const response = await testApi.request.get(`/api/reviews/${taskId}`).set(designerHeaders);

    expect(response.status).toBe(200);
    for (const collectionName of ["baseIssues", "effectiveIssues", "issues"] as const) {
      const issues = response.body[collectionName];
      expect(issues.find((issue: any) => issue.id === "ai-unbound")).toMatchObject({ description: "Historical issue text remains visible" });
      expect(issues.find((issue: any) => issue.id === "ai-unbound")).not.toHaveProperty("annotationSuggestion");
      expect(issues.find((issue: any) => issue.id === "ai-unbound-manual-source")).not.toHaveProperty("annotationSuggestion");
      expect(issues.find((issue: any) => issue.id === "ai-no-confidence")).not.toHaveProperty("annotationSuggestion");
      expect(issues.find((issue: any) => issue.id === "ai-trusted").annotationSuggestion).toMatchObject({ confidence: 0.8 });
      expect(issues.find((issue: any) => issue.id === "ai-manual-source-no-confidence")).not.toHaveProperty("annotationSuggestion");
      expect(issues.find((issue: any) => issue.id === "ai-manual-source-low-confidence")).not.toHaveProperty("annotationSuggestion");
      expect(issues.find((issue: any) => issue.id === "ai-manual-source-trusted").annotationSuggestion).toMatchObject({ confidence: 0.8, source: "manual" });
      expect(issues.find((issue: any) => issue.id === "department-manual").annotationSuggestion).toEqual({
        type: "point",
        xPercent: 55,
        yPercent: 65,
        source: "manual"
      });
    }
  });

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

  it("fails the current job once when the whole review deadline expires before the provider settles", async () => {
    process.env.AI_PROVIDER_API_KEY = "test-key";
    process.env.AI_PROVIDER_BASE_URL = "http://provider.test/v1";
    process.env.AI_REVIEW_PROVIDER_TIMEOUT_MS = "180000";
    process.env.AI_REVIEW_EXECUTION_TIMEOUT_MS = "60000";
    const fetchMock = vi.fn(() => new Promise<Response>(() => undefined));
    vi.stubGlobal("fetch", fetchMock);
    const created = await createUpload("Whole review timeout");
    const job = (await readDb()).jobs.find((item) => item.taskId === created.body.task.id)!;
    const message = { jobId: job.id, taskId: job.taskId, submissionRound: job.submissionRound };

    vi.useFakeTimers();
    try {
      const processing = processAiReviewQueueMessage(message);
      for (let attempt = 0; attempt < 100 && fetchMock.mock.calls.length === 0; attempt += 1) {
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000);
      await processing;
    } finally {
      vi.useRealTimers();
    }

    const db = await readDb();
    expect(db.tasks.find((task) => task.id === job.taskId)?.status).toBe("ai_review_failed");
    expect(db.jobs.find((item) => item.id === job.id)).toMatchObject({
      status: "failed",
      stage: "failed",
      error: "AI 初审执行超时，请重新发起"
    });
    expect(db.results.filter((result) => result.taskId === job.taskId)).toHaveLength(0);
    expect(db.logs.filter((log) => log.taskId === job.taskId && log.action.includes("AI 初审失败"))).toHaveLength(1);
  });

  it("keeps visual review reasoning and output bounded for the production runtime", async () => {
    process.env.AI_PROVIDER_API_KEY = "test-key";
    process.env.AI_PROVIDER_BASE_URL = "http://provider.test/v1";
    process.env.AI_MODEL = "gpt-5.5";
    const fetchMock = vi.fn().mockResolvedValue(providerCompletion(validProviderReview()));
    vi.stubGlobal("fetch", fetchMock);
    const created = await createUpload("Bounded provider request");
    const job = (await readDb()).jobs.find((item) => item.taskId === created.body.task.id)!;

    await processAiReviewQueueMessage({ jobId: job.id, taskId: job.taskId, submissionRound: job.submissionRound });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requestBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(requestBody).toMatchObject({
      model: "gpt-5.5",
      reasoning_effort: "low",
      max_completion_tokens: 6_000,
      response_format: { type: "json_object" }
    });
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

  it("does not publish a second queue message when the same upload request is replayed in flight", async () => {
    process.env.AI_REVIEW_QUEUE_MODE = "vercel";
    delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
    let finishPublish: (result: { messageId: string }) => void = () => {};
    const pendingPublish = new Promise<{ messageId: string }>((resolve) => { finishPublish = resolve; });
    sendQueueMessage
      .mockImplementationOnce(() => pendingPublish)
      .mockResolvedValue({ messageId: "unexpected-second-message" });
    const requestKey = "inflight-upload-replay-0001";
    const request = async () => testApi.request
      .post("/api/reviews/upload-images")
      .set(designerHeaders)
      .set("Idempotency-Key", requestKey)
      .send({
        title: "In-flight upload replay",
        contentType: "官网 Banner",
        images: [{ fileName: "hero.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" }]
      });

    const firstPromise = request();
    while (sendQueueMessage.mock.calls.length < 1) await new Promise((resolve) => setTimeout(resolve, 1));
    const replayPromise = request();
    await new Promise((resolve) => setTimeout(resolve, 25));
    const callsWhileFirstPublishPending = sendQueueMessage.mock.calls.length;
    finishPublish({ messageId: "first-message" });
    const [first, replay] = await Promise.all([firstPromise, replayPromise]);

    expect(replay.status).toBe(202);
    expect(first.status).toBe(202);
    expect(first.body.task.id).toBe(replay.body.task.id);
    expect(callsWhileFirstPublishPending).toBe(1);
    expect(sendQueueMessage).toHaveBeenCalledTimes(1);
    expect((await readDb()).jobs[0]).toMatchObject({ publicationStatus: "published", publishedAt: expect.any(String) });
  }, 10_000);

  it("reclaims and republishes an interrupted publication after its claim expires", async () => {
    const created = await createUpload("Expired publication claim");
    const job = (await readDb()).jobs.find((item) => item.taskId === created.body.task.id)!;
    const interruptedToken = "interrupted-publication";
    await mutateDb((db) => {
      const persistedJob = db.jobs.find((item) => item.id === job.id)!;
      persistedJob.publicationStatus = "publishing";
      persistedJob.publicationToken = interruptedToken;
      persistedJob.updatedAt = new Date(Date.now() - 120_000).toISOString();
    });
    process.env.AI_REVIEW_QUEUE_MODE = "vercel";
    delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
    let reclaimedToken = "";
    sendQueueMessage.mockImplementationOnce(async () => {
      reclaimedToken = (await readDb()).jobs.find((item) => item.id === job.id)?.publicationToken || "";
      return { messageId: "recovered-publication" };
    });

    const recovery = await recoverPersistedAiReviewJobs();

    expect(recovery).toEqual({ attempted: 1, published: 1, failed: 0 });
    expect(reclaimedToken).not.toBe(interruptedToken);
    expect(reclaimedToken).not.toBe("");
    expect(sendQueueMessage).toHaveBeenCalledWith("emke-ai-review", {
      jobId: job.id,
      taskId: job.taskId,
      submissionRound: 1
    }, expect.objectContaining({ idempotencyKey: job.id }));
    expect((await readDb()).jobs.find((item) => item.id === job.id)).toMatchObject({
      publicationStatus: "published",
      publishedAt: expect.any(String)
    });
  });

  it("does not reclaim or rewrite a publication whose claim is still fresh", async () => {
    const created = await createUpload("Fresh publication claim");
    const job = (await readDb()).jobs.find((item) => item.taskId === created.body.task.id)!;
    await mutateDb((db) => {
      const persistedJob = db.jobs.find((item) => item.id === job.id)!;
      persistedJob.publicationStatus = "publishing";
      persistedJob.publicationToken = "fresh-publication";
      persistedJob.updatedAt = new Date().toISOString();
    });
    process.env.AI_REVIEW_QUEUE_MODE = "vercel";
    delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
    const databasePath = process.env.REVIEWS_DB_PATH!;
    const before = fs.statSync(databasePath).mtimeMs;
    await new Promise((resolve) => setTimeout(resolve, 10));

    const recovery = await recoverPersistedAiReviewJobs();

    expect(recovery).toEqual({ attempted: 0, published: 0, failed: 0 });
    expect(sendQueueMessage).not.toHaveBeenCalled();
    expect(fs.statSync(databasePath).mtimeMs).toBe(before);
    expect((await readDb()).jobs.find((item) => item.id === job.id)).toMatchObject({
      publicationStatus: "publishing",
      publicationToken: "fresh-publication"
    });
  });

  it.each(["success", "failure"] as const)("ignores an old publication attempt's %s after recovery", async (outcome) => {
    process.env.AI_REVIEW_QUEUE_MODE = "vercel";
    delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
    let resolveOldPublish: (result: { messageId: string }) => void = () => {};
    let rejectOldPublish: (error: Error) => void = () => {};
    const oldPublish = new Promise<{ messageId: string }>((resolve, reject) => {
      resolveOldPublish = resolve;
      rejectOldPublish = reject;
    });
    sendQueueMessage
      .mockImplementationOnce(() => oldPublish)
      .mockResolvedValueOnce({ messageId: "recovered-publication" });

    const uploadPromise = createUpload(`Old publication ${outcome}`);
    while (sendQueueMessage.mock.calls.length < 1) await new Promise((resolve) => setTimeout(resolve, 1));
    const inFlightJob = (await readDb()).jobs[0];
    const oldToken = inFlightJob.publicationToken;
    await mutateDb((db) => {
      db.jobs[0].updatedAt = new Date(Date.now() - 120_000).toISOString();
    });

    const recovery = await recoverPersistedAiReviewJobs();
    const recoveredJob = (await readDb()).jobs[0];
    if (outcome === "success") resolveOldPublish({ messageId: "late-old-publication" });
    else rejectOldPublish(new Error("late old publication failed"));
    const upload = await uploadPromise;

    expect(recovery).toEqual({ attempted: 1, published: 1, failed: 0 });
    expect(recoveredJob.publicationStatus).toBe("published");
    expect(recoveredJob.publishedAt).toEqual(expect.any(String));
    expect(upload.status).toBe(202);
    const finalJob = (await readDb()).jobs[0];
    expect(oldToken).toEqual(expect.any(String));
    expect(finalJob).toMatchObject({
      status: "queued",
      publicationStatus: "published",
      publishedAt: recoveredJob.publishedAt
    });
    expect(finalJob.error).toBeUndefined();
    expect(finalJob).toEqual(recoveredJob);
  });

  it("lets only one recovery reclaim an expired publication", async () => {
    const created = await createUpload("Concurrent expired publication recovery");
    const job = (await readDb()).jobs.find((item) => item.taskId === created.body.task.id)!;
    await mutateDb((db) => {
      const persistedJob = db.jobs.find((item) => item.id === job.id)!;
      persistedJob.publicationStatus = "publishing";
      persistedJob.publicationToken = "expired-publication";
      persistedJob.updatedAt = new Date(Date.now() - 120_000).toISOString();
    });
    process.env.AI_REVIEW_QUEUE_MODE = "vercel";
    delete process.env.AI_REVIEW_DISABLE_BACKGROUND;

    const recoveries = await Promise.all([recoverPersistedAiReviewJobs(), recoverPersistedAiReviewJobs()]);

    expect(recoveries).toContainEqual({ attempted: 1, published: 1, failed: 0 });
    expect(recoveries).toContainEqual({ attempted: 0, published: 0, failed: 0 });
    expect(sendQueueMessage).toHaveBeenCalledTimes(1);
    expect((await readDb()).jobs.find((item) => item.id === job.id)).toMatchObject({ publicationStatus: "published" });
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

  it("retries the same persisted upload request after a queue publication failure", async () => {
    process.env.AI_REVIEW_QUEUE_MODE = "vercel";
    delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
    sendQueueMessage
      .mockRejectedValueOnce(new Error("queue unavailable"))
      .mockResolvedValueOnce({ messageId: "retry-message" });
    const requestKey = "queue-publication-retry-0001";
    const payload = {
      title: "Queue retry with same request",
      contentType: "官网 Banner",
      images: [{ fileName: "hero.png", mimeType: "image/png", dataUrl: "data:image/png;base64,iVBORw0KGgo=" }]
    };

    const first = await testApi.request
      .post("/api/reviews/upload-images")
      .set(designerHeaders)
      .set("Idempotency-Key", requestKey)
      .send(payload);
    const retry = await testApi.request
      .post("/api/reviews/upload-images")
      .set(designerHeaders)
      .set("Idempotency-Key", requestKey)
      .send(payload);

    expect(first.status).toBe(503);
    expect(retry.status).toBe(202);
    expect(retry.body.task.id).toBe((await readDb()).tasks[0].id);
    expect(sendQueueMessage).toHaveBeenCalledTimes(2);
    const db = await readDb();
    expect(db.tasks).toHaveLength(1);
    expect(db.tasks[0].status).toBe("ai_reviewing");
    expect(db.jobs).toHaveLength(1);
    expect(db.jobs[0]).toMatchObject({
      requestKey,
      status: "queued",
      stage: "queued",
      publicationStatus: "published",
      publishedAt: expect.any(String)
    });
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
