import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const runAiReviewMock = vi.hoisted(() => vi.fn());

vi.mock("../server/services/aiReview", async () => {
  const actual = await vi.importActual<typeof import("../server/services/aiReview")>("../server/services/aiReview");
  return { ...actual, runAiReview: runAiReviewMock };
});

import { app, drainAiReviewJobsForTest } from "../server/index";
import { createEmptyDb, mutateDb, readDb } from "../server/db";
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

function reviewResponse(totalScore: number, vetoIssues: unknown[] = [], conclusion = "AI evidence") {
  return {
    total_score: totalScore,
    conclusion,
    veto_issues: vetoIssues,
    dimension_scores: {
      brand_consistency: { score: totalScore, max_score: 100, comment: conclusion },
      layout_standard: { score: 0, max_score: 0, comment: "" },
      ecommerce_expression: { score: 0, max_score: 0, comment: "" },
      delivery_standard: { score: 0, max_score: 0, comment: "" },
      design_system_discipline: { score: 0, max_score: 0, comment: "" }
    },
    issues: [
      {
        title: `Round evidence ${totalScore}`,
        type: "品牌一致性",
        severity: "中等",
        frame_name: totalScore === 72 ? "round-1.png" : "round-2.jpg",
        description: conclusion,
        suggestion: "Keep the evidence",
        related_standard_section: "Brand",
        must_fix: vetoIssues.length > 0
      }
    ]
  };
}

async function createUpload(title = "Versioned upload", fileName = "round-1.png") {
  return testRequest()
    .post("/api/reviews/upload-images")
    .set(designerHeaders)
    .send({
      title,
      contentType: "官网 Banner",
      images: [{ fileName, mimeType: "image/png", dataUrl: "data:image/png;base64,iVBORw0KGgo=" }]
    });
}

async function seedRoundQueryTask(currentRound = 2, readableRounds = [1, 2]) {
  await mutateDb((db) => {
    Object.assign(db, createEmptyDb());
    db.tasks.push({
      id: "round-query-task",
      title: "Round query validation",
      contentType: "官网 Banner",
      description: "",
      source: "upload",
      status: "ai_reviewing",
      priority: "普通",
      submitterName: "Hale",
      submitterId: "Hale",
      submitterRole: "设计师",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
      submissionRound: currentRound
    });
    for (const submissionRound of readableRounds) {
      db.submissions.push({
        id: `submission-round-query-${submissionRound}`,
        taskId: "round-query-task",
        submissionRound,
        createdAt: `2026-01-0${submissionRound}T00:00:00.000Z`
      });
      db.frames.push({
        id: `frame-round-query-${submissionRound}`,
        taskId: "round-query-task",
        submissionRound,
        figmaNodeId: `upload_${submissionRound}`,
        pageName: "上传图片",
        frameName: `round-${submissionRound}.png`,
        width: 0,
        height: 0,
        thumbnailUrl: `data:image/png;base64,ROUND${submissionRound}`,
        exportedImageUrl: `data:image/png;base64,ROUND${submissionRound}`,
        selected: true,
        sortOrder: 0
      });
    }
    db.results.push({
      id: "result-round-query-1",
      taskId: "round-query-task",
      submissionRound: 1,
      totalScore: 72,
      conclusion: "V1 evidence must not leak into an error response",
      dimensionScores: {} as any,
      rawAiResponse: { round: 1 },
      createdAt: "2026-01-01T01:00:00.000Z"
    });
    db.issues.push({
      id: "issue-round-query-1",
      taskId: "round-query-task",
      frameId: "frame-round-query-1",
      reviewResultId: "result-round-query-1",
      submissionRound: 1,
      title: "V1 issue must not leak into an error response",
      type: "品牌一致性",
      severity: "中等",
      frameName: "round-1.png",
      description: "Historical issue evidence",
      suggestion: "Keep isolated",
      relatedStandardSource: "VIS",
      relatedStandardSection: "Brand",
      mustFix: false,
      resolutionStatus: "待解决",
      createdAt: "2026-01-01T01:30:00.000Z"
    });
    db.operationReviews.push({
      id: "operation-round-query-1",
      taskId: "round-query-task",
      submissionRound: 1,
      reviewerName: "Ops",
      comment: "V1 review must not leak into an error response",
      focus: "",
      createdAt: "2026-01-01T02:00:00.000Z"
    });
  });
}

beforeAll(async () => {
  testApi = await startTestApiServer(app);
});

afterAll(async () => {
  await testApi.close();
});

beforeEach(() => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "emke-review-versioning-"));
  process.env.REVIEWS_DB_PATH = path.join(tempDir, "reviews.json");
  process.env.AI_CONFIG_PATH = path.join(tempDir, "ai-config.json");
  process.env.BRAND_STANDARD_UPLOAD_PATH = path.join(tempDir, "brand-standard.md");
  process.env.AI_REVIEW_DISABLE_BACKGROUND = "1";
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  delete process.env.AI_PROVIDER_API_KEY;
  delete process.env.OPENAI_API_KEY;
  runAiReviewMock.mockReset();
  runAiReviewMock.mockImplementation(({ task }: any) => {
    if (task.title === "High score") return reviewResponse(96, [], "High-score evidence");
    if (task.title === "Veto score") return reviewResponse(96, [{ title: "Logo distortion" }], "Veto evidence");
    if (task.submissionRound === 2) return reviewResponse(91, [], "Round-two evidence");
    return reviewResponse(72, [], "Low-score evidence");
  });
});

afterEach(async () => {
  await drainAiReviewJobsForTest();
  delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
  delete process.env.BRAND_STANDARD_UPLOAD_PATH;
  delete process.env.FIGMA_TOKEN;
  vi.unstubAllGlobals();
});

describe("review submission versioning", () => {
  it("records upload V1 once and assigns every created Frame to that submission round", async () => {
    const earliest = Date.now();
    const created = await createUpload();
    const latest = Date.now();
    const taskId = created.body.task.id;
    const db = await readDb();

    expect(created.status).toBe(202);
    expect(db.submissions).toEqual([
      expect.objectContaining({ taskId, submissionRound: 1, createdAt: expect.any(String) })
    ]);
    expect(Date.parse(db.submissions[0].createdAt)).toBeGreaterThanOrEqual(earliest);
    expect(Date.parse(db.submissions[0].createdAt)).toBeLessThanOrEqual(latest);
    expect(db.frames.filter((frame) => frame.taskId === taskId)).toEqual([
      expect.objectContaining({ frameName: "round-1.png", submissionRound: 1 })
    ]);

    await testRequest().post(`/api/reviews/${taskId}/run-ai-review`).set(designerHeaders).send({});
    await testRequest().post(`/api/reviews/${taskId}/run-ai-review`).set(designerHeaders).send({});

    expect((await readDb()).submissions.filter((submission) => submission.taskId === taskId)).toHaveLength(1);
  });

  it("records initial Figma AI start and its retry exactly once", async () => {
    await mutateDb((db) => {
      db.tasks.push({
        id: "figma-initial",
        title: "Initial Figma submission",
        contentType: "官网 Banner",
        description: "",
        figmaUrl: "https://www.figma.com/design/file-key/name",
        figmaFileKey: "file-key",
        source: "figma",
        status: "frame_selection",
        priority: "普通",
        submitterName: "Hale",
        submitterId: "Hale",
        submitterRole: "设计师",
        createdAt: "2026-08-11T01:00:00.000Z",
        updatedAt: "2026-08-11T01:05:00.000Z",
        submissionRound: 1
      });
      db.frames.push({
        id: "figma-initial-frame",
        taskId: "figma-initial",
        submissionRound: 1,
        figmaNodeId: "1:1",
        pageName: "Page",
        frameName: "Hero",
        width: 1440,
        height: 900,
        thumbnailUrl: "https://example.com/thumbnail.png",
        selected: true,
        sortOrder: 0
      });
    });
    expect((await readDb()).submissions).toHaveLength(0);

    const started = await testRequest().post("/api/reviews/figma-initial/start-ai-review").set(designerHeaders).send({});
    expect(started.status).toBe(202);
    expect((await readDb()).submissions).toEqual([
      expect.objectContaining({ taskId: "figma-initial", submissionRound: 1 })
    ]);

    await mutateDb((db) => {
      db.tasks[0].status = "ai_review_failed";
      db.jobs.forEach((job) => {
        job.status = "failed";
        job.stage = "failed";
      });
    });
    const retried = await testRequest().post("/api/reviews/figma-initial/start-ai-review").set(designerHeaders).send({});
    expect(retried.status).toBe(202);
    expect((await readDb()).submissions).toHaveLength(1);
  });

  it("records Figma resubmission immediately and does not duplicate it when AI starts", async () => {
    process.env.FIGMA_TOKEN = "test-token";
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/files/")) {
        return new Response(JSON.stringify({
          name: "Versioned file",
          document: {
            children: [{
              name: "Page",
              children: [{ id: "2:1", name: "Round 2 Hero", type: "FRAME", absoluteBoundingBox: { width: 1440, height: 900 } }]
            }]
          }
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ images: { "2:1": "https://example.com/round-2.png" } }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }));
    await mutateDb((db) => {
      db.tasks.push({
        id: "figma-resubmit",
        title: "Figma resubmit",
        contentType: "官网 Banner",
        description: "",
        figmaUrl: "https://www.figma.com/design/file-key/name",
        figmaFileKey: "file-key",
        source: "figma",
        status: "needs_revision",
        priority: "普通",
        submitterName: "Hale",
        submitterId: "Hale",
        submitterRole: "设计师",
        createdAt: "2026-08-11T01:00:00.000Z",
        updatedAt: "2026-08-11T02:00:00.000Z",
        submissionRound: 1
      });
      db.frames.push({
        id: "figma-v1-frame",
        taskId: "figma-resubmit",
        submissionRound: 1,
        figmaNodeId: "1:1",
        pageName: "Page",
        frameName: "Round 1 Hero",
        width: 1440,
        height: 900,
        thumbnailUrl: "https://example.com/round-1.png",
        selected: true,
        sortOrder: 0
      });
    });

    const resubmitted = await testRequest()
      .post("/api/reviews/figma-resubmit/resubmit")
      .set(designerHeaders)
      .send({});
    expect(resubmitted.status).toBe(200);
    expect((await readDb()).submissions.map((submission) => submission.submissionRound)).toEqual([1, 2]);
    expect((await readDb()).frames.map((frame) => [frame.frameName, frame.submissionRound])).toEqual([
      ["Round 1 Hero", 1],
      ["Round 2 Hero", 2]
    ]);

    const selected = await testRequest()
      .post("/api/reviews/figma-resubmit/select-frames")
      .set(designerHeaders)
      .send({ frameIds: [resubmitted.body.frames[0].id] });
    expect(selected.status).toBe(200);
    const started = await testRequest().post("/api/reviews/figma-resubmit/start-ai-review").set(designerHeaders).send({});
    expect(started.status).toBe(202);
    expect((await readDb()).submissions.map((submission) => submission.submissionRound)).toEqual([1, 2]);
  });

  it.each([
    ["Low score", 72, [], "Low-score evidence"],
    ["High score", 96, [], "High-score evidence"],
    ["Veto score", 96, [{ title: "Logo distortion" }], "Veto evidence"]
  ])("hands %s AI success to department review without rewriting evidence", async (title, score, vetoIssues, conclusion) => {
    const created = await createUpload(title);
    const taskId = created.body.task.id;

    const run = await testRequest().post(`/api/reviews/${taskId}/run-ai-review`).set(designerHeaders).send({});
    const db = await readDb();
    const task = db.tasks.find((item) => item.id === taskId);
    const result = db.results.find((item) => item.taskId === taskId);

    expect(run.status).toBe(200);
    expect(task).toMatchObject({ status: "department_review", aiTotalScore: score });
    expect(result).toMatchObject({ totalScore: score, conclusion });
    expect((result?.rawAiResponse as any).veto_issues).toEqual(vetoIssues);
  });

  it("preserves V1 evidence when upload V2 is submitted and reads Frames by requested round", async () => {
    const created = await createUpload();
    const taskId = created.body.task.id;
    await testRequest().post(`/api/reviews/${taskId}/run-ai-review`).set(designerHeaders).send({});

    const beforeResubmit = await readDb();
    const v1Frame = structuredClone(beforeResubmit.frames.find((frame) => frame.taskId === taskId));
    const v1Result = structuredClone(beforeResubmit.results.find((result) => result.taskId === taskId));
    const v1Issue = structuredClone(beforeResubmit.issues.find((issue) => issue.taskId === taskId));
    await mutateDb((db) => {
      const task = db.tasks.find((item) => item.id === taskId)!;
      task.status = "needs_revision";
      task.updatedAt = "2026-08-11T10:00:00.000Z";
    });

    const resubmitted = await testRequest()
      .post(`/api/reviews/${taskId}/resubmit`)
      .set(designerHeaders)
      .send({
        images: [{ fileName: "round-2.jpg", mimeType: "image/jpeg", dataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg==" }]
      });
    const afterResubmit = await readDb();

    expect(resubmitted.status).toBe(202);
    expect(afterResubmit.submissions.filter((submission) => submission.taskId === taskId).map((submission) => submission.submissionRound)).toEqual([1, 2]);
    expect(afterResubmit.frames.filter((frame) => frame.taskId === taskId)).toEqual(expect.arrayContaining([
      v1Frame,
      expect.objectContaining({ frameName: "round-2.jpg", submissionRound: 2 })
    ]));
    expect(afterResubmit.results.find((result) => result.taskId === taskId && result.submissionRound === 1)).toEqual(v1Result);
    expect(afterResubmit.issues.find((issue) => issue.taskId === taskId && issue.submissionRound === 1)).toEqual(v1Issue);

    const currentDetail = await testRequest().get(`/api/reviews/${taskId}`).set(designerHeaders);
    const v1Detail = await testRequest().get(`/api/reviews/${taskId}?round=1`).set(designerHeaders);
    const v2Detail = await testRequest().get(`/api/reviews/${taskId}?round=2`).set(designerHeaders);
    expect(currentDetail.body.frames.map((frame: any) => [frame.frameName, frame.submissionRound])).toEqual([["round-2.jpg", 2]]);
    expect(v1Detail.body.frames.map((frame: any) => [frame.frameName, frame.submissionRound])).toEqual([["round-1.png", 1]]);
    expect(v2Detail.body.frames.map((frame: any) => [frame.frameName, frame.submissionRound])).toEqual([["round-2.jpg", 2]]);
    expect(v2Detail.body.submissions.map((submission: any) => submission.submissionRound)).toEqual([1, 2]);

    await testRequest().post(`/api/reviews/${taskId}/run-ai-review`).set(designerHeaders).send({});
    const completed = await readDb();
    expect(completed.tasks.find((task) => task.id === taskId)?.status).toBe("department_review");
    expect(completed.frames.filter((frame) => frame.taskId === taskId)).toHaveLength(2);
    expect(completed.results.filter((result) => result.taskId === taskId).map((result) => result.submissionRound)).toEqual([1, 2]);
    expect(completed.issues.find((issue) => issue.id === v1Issue?.id)).toEqual(v1Issue);
  });

  it("normalizes legacy Frame rounds and derives missing submission times deterministically", async () => {
    const legacy = createEmptyDb() as any;
    legacy.tasks.push({
      id: "legacy-task",
      title: "Legacy task",
      contentType: "官网 Banner",
      description: "",
      source: "upload",
      status: "department_review",
      priority: "普通",
      submitterName: "Hale",
      submitterRole: "设计师",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-03T00:00:00.000Z",
      submissionRound: 2
    });
    legacy.frames.push({
      id: "legacy-current-frame",
      taskId: "legacy-task",
      figmaNodeId: "upload_1",
      pageName: "上传图片",
      frameName: "legacy.png",
      width: 0,
      height: 0,
      selected: true,
      sortOrder: 0
    });
    legacy.results.push({
      id: "legacy-result-v1",
      taskId: "legacy-task",
      submissionRound: 1,
      totalScore: 70,
      conclusion: "Legacy V1",
      dimensionScores: {},
      rawAiResponse: {},
      createdAt: "2026-05-02T00:00:00.000Z"
    });
    fs.writeFileSync(process.env.REVIEWS_DB_PATH!, JSON.stringify(legacy, null, 2));

    const normalized = await readDb();

    expect(normalized.frames[0].submissionRound).toBe(2);
    expect(normalized.submissions).toEqual([
      expect.objectContaining({ taskId: "legacy-task", submissionRound: 1, createdAt: "2026-05-02T00:00:00.000Z" }),
      expect.objectContaining({ taskId: "legacy-task", submissionRound: 2, createdAt: "2026-05-03T00:00:00.000Z" })
    ]);
  });

  it.each([
    ["text", "?round=abc"],
    ["decimal", "?round=1.5"],
    ["zero", "?round=0"],
    ["negative", "?round=-1"],
    ["empty", "?round="],
    ["duplicate", "?round=1&round=2"],
    ["unsafe integer", "?round=9007199254740992"]
  ])("rejects a malformed %s round without reading version data or changing storage", async (_label, query) => {
    await seedRoundQueryTask();
    const before = structuredClone(await readDb());

    const response = await testRequest()
      .get(`/api/reviews/round-query-task${query}`)
      .set(designerHeaders);

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "round 必须是十进制正的安全整数，且只能提供一次" });
    expect(response.body).not.toHaveProperty("frames");
    expect(response.body).not.toHaveProperty("results");
    expect(response.body).not.toHaveProperty("issues");
    expect(response.body).not.toHaveProperty("operationReviews");
    expect(await readDb()).toEqual(before);
  });

  it.each([
    ["future", 2, [1, 2], "?round=3"],
    ["missing historical", 3, [1, 3], "?round=2"]
  ])("returns 404 for a %s round without leaking another version or changing storage", async (_label, currentRound, readableRounds, query) => {
    await seedRoundQueryTask(currentRound, readableRounds);
    const before = structuredClone(await readDb());

    const response = await testRequest()
      .get(`/api/reviews/round-query-task${query}`)
      .set(designerHeaders);

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "审核版本不存在" });
    expect(response.body).not.toHaveProperty("frames");
    expect(response.body).not.toHaveProperty("results");
    expect(response.body).not.toHaveProperty("issues");
    expect(response.body).not.toHaveProperty("operationReviews");
    expect(await readDb()).toEqual(before);
  });
});
