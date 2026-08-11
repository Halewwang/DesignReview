import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../server/index";
import { createEmptyDb, mutateDb, readDb } from "../server/db";
import { approveFinalReview } from "../server/services/finalReviewShare";
import { executeWorkflowAction } from "../server/services/reviewLifecycle";

const DEV_FINAL_REVIEW_LINK_SECRET = "development-only-final-review-secret-change-me";
const TEST_SECRET = "test-final-review-secret-with-at-least-32-bytes";
const TEST_ENV_KEYS = [
  "REVIEWS_DB_PATH",
  "REVIEWS_SESSIONS_PATH",
  "DATABASE_URL",
  "POSTGRES_URL",
  "POSTGRES_PRISMA_URL",
  "FINAL_REVIEW_LINK_SECRET",
  "VERCEL",
  "NODE_ENV",
  "REVIEW_ALLOW_LEGACY_HEADER_AUTH"
] as const;
const ORIGINAL_TEST_ENV = Object.fromEntries(TEST_ENV_KEYS.map((key) => [key, process.env[key]]));
const NOW = "2026-08-11T10:00:00.000Z";
const EXPIRES_AT = "2026-08-18T10:00:00.000Z";
let testTempDir: string | undefined;

const designerHeaders = headers("设计师", "Hale");
const otherDesignerHeaders = headers("设计师", "Other Designer");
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

function expectedCredential(publicId = "stable-public-id", secret = TEST_SECRET) {
  const signature = crypto
    .createHmac("sha256", secret)
    .update(`${publicId}:final-task:2`)
    .digest("base64url");
  return `${publicId}.${signature}`;
}

function currentTask(status = "final_review", submissionRound = 2) {
  return {
    id: "final-task",
    title: "OLM13",
    contentType: "Amazon A+ 页面" as const,
    description: "internal-description-must-not-leak",
    figmaUrl: "https://figma.example/private-file",
    figmaFileKey: "private-figma-key",
    source: "upload" as const,
    status: status as any,
    priority: "加急" as const,
    submitterName: "Hale",
    submitterId: "Hale",
    submitterRole: "设计师" as const,
    aiTotalScore: 91,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: NOW,
    submissionRound
  };
}

function currentIssue(overrides: Record<string, unknown> = {}) {
  return {
    id: "issue-current",
    taskId: "final-task",
    frameId: "frame-current",
    reviewResultId: "result-current",
    submissionRound: 2,
    title: "Current evidence",
    type: "品牌一致性" as const,
    severity: "中等" as const,
    frameName: "current.png",
    description: "Current issue evidence",
    suggestion: "Keep visual hierarchy clear",
    relatedStandardSource: "EMKE VIS",
    relatedStandardSection: "Brand",
    mustFix: false,
    resolutionStatus: "待解决" as const,
    annotationSuggestion: { type: "point" as const, xPercent: 40, yPercent: 50 },
    origin: "ai" as const,
    createdAt: "2026-08-11T08:00:00.000Z",
    ...overrides
  };
}

async function seedFinalReview(options: {
  status?: string;
  shareStatus?: "active" | "paused" | "approved" | "revision_requested" | "revoked" | "expired";
  expiresAt?: string;
  reviewerName?: string;
  mustFix?: boolean;
  duplicateLiveShare?: boolean;
  submissionRound?: number;
} = {}) {
  await mutateDb((db) => {
    Object.assign(db, createEmptyDb());
    const submissionRound = options.submissionRound ?? 2;
    db.tasks.push(currentTask(options.status ?? "final_review", submissionRound));
    db.tasks.push({
      ...currentTask("final_review", 1),
      id: "unrelated-task",
      title: "secret-unrelated-task",
      submitterName: "Someone Else",
      submitterId: "Someone Else"
    });
    db.submissions.push(
      { id: "submission-v1", taskId: "final-task", submissionRound: 1, createdAt: "2026-08-01T09:00:00.000Z" },
      { id: "submission-v2", taskId: "final-task", submissionRound: 2, createdAt: "2026-08-11T09:00:00.000Z" },
      { id: "unrelated-submission", taskId: "unrelated-task", submissionRound: 1, createdAt: "2026-08-01T09:00:00.000Z" }
    );
    db.frames.push(
      {
        id: "frame-current",
        taskId: "final-task",
        submissionRound: 2,
        figmaNodeId: "private-node-id",
        pageName: "private-page-name",
        frameName: "current.png",
        width: 1200,
        height: 800,
        thumbnailUrl: "data:image/png;base64,Q1VSUkVOVA==",
        exportedImageUrl: "https://images.example/current.png",
        selected: true,
        sortOrder: 0
      },
      {
        id: "frame-history",
        taskId: "final-task",
        submissionRound: 1,
        figmaNodeId: "history-node",
        pageName: "history-page",
        frameName: "history.png",
        width: 1000,
        height: 600,
        thumbnailUrl: "data:image/png;base64,SElTVE9SWQ==",
        selected: true,
        sortOrder: 0
      },
      {
        id: "frame-unrelated",
        taskId: "unrelated-task",
        submissionRound: 1,
        figmaNodeId: "secret-unrelated-node",
        pageName: "secret-unrelated-page",
        frameName: "secret-unrelated-frame.png",
        width: 100,
        height: 100,
        selected: true,
        sortOrder: 0
      }
    );
    db.results.push(
      {
        id: "result-current",
        taskId: "final-task",
        submissionRound: 2,
        totalScore: 91,
        conclusion: "Current AI evidence",
        dimensionScores: {
          brand_consistency: { score: 23, max_score: 25, comment: "Evidence" }
        } as any,
        rawAiResponse: { providerPrompt: "private-provider-prompt", apiKey: "private-ai-key" },
        createdAt: "2026-08-11T09:10:00.000Z"
      },
      {
        id: "result-history",
        taskId: "final-task",
        submissionRound: 1,
        totalScore: 80,
        conclusion: "Prior result",
        dimensionScores: {} as any,
        rawAiResponse: { historical: true },
        createdAt: "2026-08-01T10:00:00.000Z"
      },
      {
        id: "result-unrelated",
        taskId: "unrelated-task",
        submissionRound: 1,
        totalScore: 1,
        conclusion: "secret-unrelated-result",
        dimensionScores: {} as any,
        rawAiResponse: { secret: "secret-unrelated-ai" },
        createdAt: "2026-08-01T10:00:00.000Z"
      }
    );
    db.issues.push(
      currentIssue({ mustFix: Boolean(options.mustFix) }),
      currentIssue({ id: "issue-history", submissionRound: 1, reviewResultId: "result-history", title: "Prior issue" }),
      currentIssue({ id: "issue-unrelated", taskId: "unrelated-task", submissionRound: 1, title: "secret-unrelated-issue" })
    );
    db.issueModerations.push({
      id: "moderation-current",
      taskId: "final-task",
      issueId: "issue-current",
      submissionRound: 2,
      action: "update",
      reason: "Department confirmed wording",
      before: { severity: "轻微" },
      after: { severity: "中等" },
      actorName: "Mina",
      actorRole: "部门负责人",
      createdAt: "2026-08-11T09:15:00.000Z"
    });
    db.operationReviews.push(
      {
        id: "operation-current",
        taskId: "final-task",
        submissionRound: 2,
        reviewerName: "Owen",
        comment: "Current operations evidence",
        focus: "渠道",
        createdAt: "2026-08-11T09:20:00.000Z"
      },
      {
        id: "operation-unrelated",
        taskId: "unrelated-task",
        submissionRound: 1,
        reviewerName: "Secret Reviewer",
        comment: "secret-unrelated-operation",
        focus: "secret",
        createdAt: "2026-08-01T09:20:00.000Z"
      }
    );
    db.directorDecisions.push({
      id: "decision-v1",
      taskId: "final-task",
      submissionRound: 1,
      reviewerName: "Prior Reviewer",
      decision: "退回",
      reason: "Prior outcome",
      createdAt: "2026-08-01T11:00:00.000Z"
    });
    db.logs.push(
      { id: "private-log", taskId: "final-task", actorName: "Admin", actorRole: "管理员", action: "private-access-code-emke.de", createdAt: NOW },
      { id: "unrelated-log", taskId: "unrelated-task", actorName: "Admin", actorRole: "管理员", action: "secret-unrelated-log", createdAt: NOW }
    );
    db.sessions.push({
      id: "private-session",
      tokenHash: "private-session-token-hash",
      role: "管理员",
      name: "Admin",
      userId: "admin-id",
      createdAt: NOW,
      expiresAt: EXPIRES_AT
    });
    db.finalReviewShares.push({
      id: "share-current",
      taskId: "final-task",
      submissionRound: 2,
      publicId: "stable-public-id",
      status: options.shareStatus ?? "active",
      reviewerName: options.reviewerName,
      claimedAt: options.reviewerName ? "2026-08-11T09:30:00.000Z" : undefined,
      createdAt: "2026-08-11T09:25:00.000Z",
      expiresAt: options.expiresAt ?? EXPIRES_AT
    });
    if (options.duplicateLiveShare) {
      db.finalReviewShares.push({
        id: "share-duplicate",
        taskId: "final-task",
        submissionRound: 2,
        publicId: "duplicate-public-id",
        status: "active",
        createdAt: "2026-08-11T09:26:00.000Z",
        expiresAt: EXPIRES_AT
      });
    }
    (db as any).finalReviewAnnotations = [];
  });
}

async function internalShare(headersValue = designerHeaders) {
  return request(app)
    .get("/api/reviews/final-task/final-share")
    .query({ submissionRound: 2 })
    .set(headersValue);
}

async function credential() {
  const response = await internalShare();
  expect(response.status).toBe(200);
  return response.body.credential as string;
}

async function claim(linkCredential: string, reviewerName = "Fiona") {
  return request(app)
    .post(`/api/final-review/${linkCredential}/claim`)
    .send({ reviewerName });
}

async function addAnnotation(
  linkCredential: string,
  overrides: Record<string, unknown> = {}
) {
  return request(app)
    .post(`/api/final-review/${linkCredential}/annotations`)
    .send({
      reviewerName: "Fiona",
      frameId: "frame-current",
      kind: "supplemental",
      annotation: { type: "point", xPercent: 42, yPercent: 56 },
      comment: "Please retain the current hierarchy.",
      ...overrides
    });
}

beforeEach(async () => {
  testTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "emke-final-review-"));
  process.env.REVIEWS_DB_PATH = path.join(testTempDir, "reviews.json");
  process.env.REVIEWS_SESSIONS_PATH = path.join(testTempDir, "sessions.json");
  process.env.FINAL_REVIEW_LINK_SECRET = TEST_SECRET;
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  delete process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH;
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
  await seedFinalReview();
});

afterEach(() => {
  vi.useRealTimers();
  for (const key of TEST_ENV_KEYS) {
    const original = ORIGINAL_TEST_ENV[key];
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  }
  if (testTempDir) fs.rmSync(testTempDir, { recursive: true, force: true });
  testTempDir = undefined;
});

describe("secure final-review share credentials", () => {
  it("normalizes missing or invalid legacy final-review annotation storage without discarding existing data", async () => {
    const legacy = createEmptyDb() as any;
    legacy.tasks.push(currentTask());
    legacy.finalReviewShares.push({
      id: "legacy-share",
      taskId: "final-task",
      submissionRound: 2,
      publicId: "legacy-public-id",
      status: "active",
      createdAt: NOW,
      expiresAt: EXPIRES_AT,
      credential: "legacy-credential-must-not-survive",
      signature: "legacy-signature-must-not-survive"
    });
    legacy.finalReviewAnnotations = { credential: "must-not-survive-normalization" };
    fs.writeFileSync(process.env.REVIEWS_DB_PATH!, JSON.stringify(legacy, null, 2));

    const normalized = await readDb();

    expect(normalized.tasks.map((item) => item.id)).toEqual(["final-task"]);
    expect(normalized.finalReviewAnnotations).toEqual([]);
    expect(normalized.finalReviewShares[0]).not.toHaveProperty("credential");
    expect(normalized.finalReviewShares[0]).not.toHaveProperty("signature");
  });

  it("reproduces an HMAC-SHA-256 credential and never persists the signature, credential, or secret", async () => {
    const first = await internalShare();
    const second = await internalShare();
    const dbText = fs.readFileSync(process.env.REVIEWS_DB_PATH!, "utf8");

    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      credential: expectedCredential(),
      relativeUrl: `/final-review/${expectedCredential()}`,
      share: { publicId: "stable-public-id", status: "active", submissionRound: 2 }
    });
    expect(second.body.credential).toBe(first.body.credential);
    expect(dbText).not.toContain(first.body.credential);
    expect(dbText).not.toContain(first.body.credential.split(".")[1]);
    expect(dbText).not.toContain(TEST_SECRET);
    expect((await readDb()).finalReviewShares[0]).not.toHaveProperty("signature");
    expect((await readDb()).finalReviewShares[0]).not.toHaveProperty("credential");
  });

  it("requires an explicit safe secret and rejects the documented development value in production", async () => {
    process.env.VERCEL = "1";
    const before = structuredClone(await readDb());

    delete process.env.FINAL_REVIEW_LINK_SECRET;
    const missing = await internalShare();
    process.env.FINAL_REVIEW_LINK_SECRET = DEV_FINAL_REVIEW_LINK_SECRET;
    const documentedDevelopmentValue = await internalShare();
    process.env.FINAL_REVIEW_LINK_SECRET = "too-short";
    const weakValue = await internalShare();

    expect(missing.status).toBe(503);
    expect(documentedDevelopmentValue.status).toBe(503);
    expect(weakValue.status).toBe(503);
    expect(missing.body.error).not.toContain("FINAL_REVIEW_LINK_SECRET");
    expect(await readDb()).toEqual(before);

    delete process.env.VERCEL;
    const local = await internalShare();
    expect(local.status).toBe(200);
  });

  it("refuses the operations-to-final share creation atomically when the production secret is unavailable", async () => {
    await seedFinalReview({ status: "operation_review" });
    await mutateDb((db) => {
      db.finalReviewShares = [];
    });
    const before = structuredClone(await readDb());
    process.env.NODE_ENV = "production";
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "1";
    delete process.env.FINAL_REVIEW_LINK_SECRET;

    const response = await request(app)
      .post("/api/reviews/final-task/workflow-actions")
      .set(operationsHeaders)
      .send({ action: "submit_operations", submissionRound: 2 });

    expect(response.status).toBe(503);
    expect(response.body.error).toBe("终审链接服务未配置");
    expect(await readDb()).toEqual(before);
  });

  it("exempts only the exact known public route family from internal session access", async () => {
    const linkCredential = expectedCredential();
    const publicRead = await request(app).get(`/api/final-review/${linkCredential}`);
    const lookalike = await request(app).get(`/api/final-reviewx/${linkCredential}`);
    const unknownNested = await request(app).post(`/api/final-review/${linkCredential}/settings`).send({});

    expect(publicRead.status).toBe(200);
    expect(lookalike.status).toBe(401);
    expect(unknownNested.status).toBe(401);
  });

  it("uses a uniform 404 for an unknown public ID or invalid signature without leaking share metadata", async () => {
    const invalid = await request(app).get(`/api/final-review/stable-public-id.${"a".repeat(43)}`);
    const unknown = await request(app).get(`/api/final-review/unknown-public-id.${"a".repeat(43)}`);

    expect(invalid.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(invalid.body).toEqual(unknown.body);
    expect(JSON.stringify(invalid.body)).not.toContain("final-task");
    expect(JSON.stringify(invalid.body)).not.toContain("stable-public-id");
  });
});

describe("internal final-share lifecycle", () => {
  it("allows exact internal roles to read a current unique share while enforcing ownership, round, stage, and uniqueness", async () => {
    for (const roleHeaders of [designerHeaders, departmentHeaders, operationsHeaders, adminHeaders]) {
      expect((await internalShare(roleHeaders)).status).toBe(200);
    }
    expect((await internalShare(otherDesignerHeaders)).status).toBe(403);

    const staleRound = await request(app)
      .get("/api/reviews/final-task/final-share")
      .query({ submissionRound: 1 })
      .set(designerHeaders);
    expect(staleRound.status).toBe(409);

    await seedFinalReview({ status: "operation_review" });
    expect((await internalShare()).status).toBe(409);

    await seedFinalReview({ duplicateLiveShare: true });
    const before = structuredClone(await readDb());
    expect((await internalShare()).status).toBe(409);
    expect(await readDb()).toEqual(before);
  });

  it("reconstructs the identical relative URL for the uniquely linked paused operations supplement", async () => {
    await seedFinalReview({ status: "operation_review", shareStatus: "paused", reviewerName: "Fiona" });
    await mutateDb((db) => {
      db.reviewReturns.push({
        id: "return-operations-supplement",
        taskId: "final-task",
        submissionRound: 2,
        kind: "review_supplement",
        fromStage: "final_review",
        targetStage: "operation_review",
        resumeStage: "final_review",
        reason: "Please add operations context.",
        status: "open",
        actorName: "Fiona",
        actorRole: "终审人员",
        finalReviewShareId: "share-current",
        createdAt: NOW
      });
    });

    const response = await internalShare();

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      credential: expectedCredential(),
      relativeUrl: `/final-review/${expectedCredential()}`,
      share: { id: "share-current", publicId: "stable-public-id", status: "paused" }
    });
  });

  it("regenerates a random seven-day share, revokes the old link, and can revoke the replacement", async () => {
    const oldCredential = await credential();
    const regenerated = await request(app)
      .post("/api/reviews/final-task/final-share/regenerate")
      .set(designerHeaders)
      .send({ submissionRound: 2 });

    expect(regenerated.status).toBe(200);
    expect(regenerated.body.share.publicId).not.toBe("stable-public-id");
    expect(regenerated.body.share.expiresAt).toBe(EXPIRES_AT);
    expect(regenerated.body.credential).not.toBe(oldCredential);
    expect(await request(app).get(`/api/final-review/${oldCredential}`)).toMatchObject({ status: 410 });
    expect(await request(app).get(`/api/final-review/${regenerated.body.credential}`)).toMatchObject({ status: 200 });

    const revoked = await request(app)
      .post("/api/reviews/final-task/final-share/revoke")
      .set(designerHeaders)
      .send({ submissionRound: 2 });
    expect(revoked.status).toBe(200);
    expect(revoked.body.share).toMatchObject({ status: "revoked", publicId: regenerated.body.share.publicId });
    expect(await request(app).get(`/api/final-review/${regenerated.body.credential}`)).toMatchObject({ status: 410 });

    const db = await readDb();
    expect(db.finalReviewShares).toHaveLength(2);
    expect(db.finalReviewShares.map((share) => share.status)).toEqual(["revoked", "revoked"]);
  });

  it("refuses regeneration while the current link has annotation drafts so must-fix work cannot be bypassed", async () => {
    const linkCredential = await credential();
    await claim(linkCredential);
    await addAnnotation(linkCredential, { kind: "must_fix", comment: "This must be resolved." });
    const before = structuredClone(await readDb());

    const response = await request(app)
      .post("/api/reviews/final-task/final-share/regenerate")
      .set(designerHeaders)
      .send({ submissionRound: 2 });

    expect(response.status).toBe(409);
    expect(await readDb()).toEqual(before);
  });

  it("keeps submitted current-round feedback visible after a safe link regeneration", async () => {
    const oldCredential = await credential();
    await claim(oldCredential);
    await addAnnotation(oldCredential, { comment: "Formal supplemental history" });
    await request(app)
      .post(`/api/final-review/${oldCredential}/submit-feedback`)
      .send({ reviewerName: "Fiona" });

    const regenerated = await request(app)
      .post("/api/reviews/final-task/final-share/regenerate")
      .set(designerHeaders)
      .send({ submissionRound: 2 });
    const refreshed = await request(app).get(`/api/final-review/${regenerated.body.credential}`);

    expect(regenerated.status).toBe(200);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.finalAnnotations).toEqual([
      expect.objectContaining({ comment: "Formal supplemental history", draft: false })
    ]);
    expect(refreshed.body.finalAnnotations[0]).not.toHaveProperty("shareId");
  });
});

describe("public share state and payload", () => {
  it("rejects every public read and write when the current version has multiple live shares", async () => {
    await seedFinalReview({ duplicateLiveShare: true });
    const duplicateCredential = expectedCredential("duplicate-public-id");
    const before = structuredClone(await readDb());

    const primaryRead = await request(app).get(`/api/final-review/${expectedCredential()}`);
    const duplicateClaim = await request(app)
      .post(`/api/final-review/${duplicateCredential}/claim`)
      .send({ reviewerName: "Fiona" });

    expect(primaryRead.status).toBe(409);
    expect(duplicateClaim.status).toBe(409);
    expect(await readDb()).toEqual(before);
  });

  it("expires every elapsed active share before uniqueness checks and can recover by regeneration", async () => {
    await seedFinalReview({ duplicateLiveShare: true, expiresAt: "2026-08-11T09:59:59.000Z" });
    const duplicateCredential = expectedCredential("duplicate-public-id");

    const expiredPrimary = await request(app).get(`/api/final-review/${expectedCredential()}`);
    expect(expiredPrimary.status).toBe(410);
    expect((await readDb()).finalReviewShares.map((share) => share.status)).toEqual(["expired", "active"]);
    expect((await request(app).get(`/api/final-review/${duplicateCredential}`)).status).toBe(200);
    expect((await internalShare()).body.credential).toBe(duplicateCredential);

    await seedFinalReview({ duplicateLiveShare: true, expiresAt: "2026-08-11T09:59:59.000Z" });
    await mutateDb((db) => {
      db.finalReviewShares[1].expiresAt = "2026-08-11T09:59:58.000Z";
    });
    const allExpired = await internalShare();
    expect(allExpired.status).toBe(410);
    expect(allExpired.body).toMatchObject({ state: "expired" });
    expect((await readDb()).finalReviewShares.map((share) => share.status)).toEqual(["expired", "expired"]);

    const regenerated = await request(app)
      .post("/api/reviews/final-task/final-share/regenerate")
      .set(designerHeaders)
      .send({ submissionRound: 2 });
    expect(regenerated.status).toBe(200);
    expect((await readDb()).finalReviewShares.map((share) => share.status)).toEqual(["expired", "expired", "active"]);
  });

  it("marks an expired link and returns safe 410, uses 423 while paused, and uses 409 for stale task state or round", async () => {
    await seedFinalReview({ expiresAt: "2026-08-11T09:59:59.000Z" });
    const expiredWrite = await request(app)
      .post(`/api/final-review/${expectedCredential()}/claim`)
      .send({ reviewerName: "Fiona" });
    expect(expiredWrite.status).toBe(410);
    expect(expiredWrite.body).toMatchObject({ state: "expired" });
    expect((await readDb()).finalReviewShares[0].status).toBe("expired");

    await seedFinalReview({ expiresAt: "2026-08-11T09:59:59.000Z" });
    const expiredInternalRead = await internalShare();
    expect(expiredInternalRead.status).toBe(410);
    expect(expiredInternalRead.body).toMatchObject({ state: "expired" });
    expect((await readDb()).finalReviewShares[0].status).toBe("expired");

    await seedFinalReview({ expiresAt: "2026-08-11T09:59:59.000Z" });
    const expired = await request(app).get(`/api/final-review/${expectedCredential()}`);
    expect(expired.status).toBe(410);
    expect(expired.body).toMatchObject({ state: "expired" });
    expect((await readDb()).finalReviewShares[0].status).toBe("expired");
    expect(expired.body).not.toHaveProperty("task");

    await seedFinalReview({ status: "operation_review", shareStatus: "paused" });
    await mutateDb((db) => {
      db.reviewReturns.push({
        id: "valid-paused-return",
        taskId: "final-task",
        submissionRound: 2,
        kind: "review_supplement",
        fromStage: "final_review",
        targetStage: "operation_review",
        resumeStage: "final_review",
        reason: "Please add operations context.",
        status: "open",
        actorName: "Fiona",
        actorRole: "终审人员",
        finalReviewShareId: "share-current",
        createdAt: NOW
      });
    });
    const paused = await request(app).get(`/api/final-review/${expectedCredential()}`);
    expect(paused.status).toBe(423);
    expect(paused.body).toMatchObject({ state: "paused" });
    expect(paused.body).not.toHaveProperty("project");

    await seedFinalReview({ status: "department_review" });
    expect(await request(app).get(`/api/final-review/${expectedCredential()}`)).toMatchObject({ status: 409 });

    await seedFinalReview({ submissionRound: 3 });
    expect(await request(app).get(`/api/final-review/${expectedCredential()}`)).toMatchObject({ status: 409 });
  });

  it("rejects a corrupted paused state unless task, round, and open supplement are linked to the same share", async () => {
    await seedFinalReview({ status: "operation_review", shareStatus: "paused" });
    const missingReturn = await request(app).get(`/api/final-review/${expectedCredential()}`);
    expect(missingReturn.status).toBe(409);

    await seedFinalReview({ status: "operation_review", shareStatus: "paused", submissionRound: 3 });
    const staleRound = await request(app).get(`/api/final-review/${expectedCredential()}`);
    expect(staleRound.status).toBe(409);

    await seedFinalReview({ status: "archived", shareStatus: "paused" });
    const completedTask = await request(app).get(`/api/final-review/${expectedCredential()}`);
    expect(completedTask.status).toBe(410);
  });

  it("keeps a completed write conflict distinct from expiry even after the former expiry time", async () => {
    await seedFinalReview({
      shareStatus: "approved",
      reviewerName: "Fiona",
      expiresAt: "2026-08-11T09:59:59.000Z"
    });

    const response = await request(app)
      .post(`/api/final-review/${expectedCredential()}/approve`)
      .send({ reviewerName: "Fiona" });

    expect(response.status).toBe(409);
    expect(response.body.state).toBe("approved");
  });

  it("returns only current-version share-safe project evidence and never privileged or unrelated fields", async () => {
    const response = await request(app).get(`/api/final-review/${expectedCredential()}`);
    const serialized = JSON.stringify(response.body);

    expect(response.status).toBe(200);
    expect(Object.keys(response.body).sort()).toEqual([
      "aiEvidence",
      "effectiveIssues",
      "finalAnnotations",
      "finalDecisions",
      "frames",
      "history",
      "issueModerations",
      "operationReviews",
      "project",
      "share",
      "state"
    ]);
    expect(response.body.project).toEqual({
      brand: "EMKE",
      sku: "OLM13",
      contentType: "Amazon A+ 页面",
      designer: "Hale",
      submittedAt: "2026-08-11T09:00:00.000Z",
      submissionRound: 2,
      version: "V2"
    });
    expect(response.body.frames).toEqual([{
      id: "frame-current",
      frameName: "current.png",
      width: 1200,
      height: 800,
      thumbnailUrl: "data:image/png;base64,Q1VSUkVOVA==",
      exportedImageUrl: "https://images.example/current.png",
      sortOrder: 0
    }]);
    expect(response.body.aiEvidence).toMatchObject({ totalScore: 91, conclusion: "Current AI evidence" });
    expect(response.body.effectiveIssues.map((item: any) => item.id)).toEqual(["issue-current"]);
    expect(response.body.issueModerations.map((item: any) => item.id)).toEqual(["moderation-current"]);
    expect(response.body.operationReviews.map((item: any) => item.comment)).toEqual(["Current operations evidence"]);
    expect(response.body.history).toEqual([expect.objectContaining({ submissionRound: 1, version: "V1", totalScore: 80 })]);
    for (const forbidden of [
      TEST_SECRET,
      expectedCredential(),
      "emke.de",
      "private-session-token-hash",
      "private-ai-key",
      "private-provider-prompt",
      "private-figma-key",
      "private-node-id",
      "private-page-name",
      "internal-description-must-not-leak",
      "secret-unrelated"
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("records first-open only after a valid active read", async () => {
    await request(app).get(`/api/final-review/stable-public-id.${"a".repeat(43)}`);
    expect((await readDb()).finalReviewShares[0].firstOpenedAt).toBeUndefined();

    await request(app).get(`/api/final-review/${expectedCredential()}`);
    const firstOpenedAt = (await readDb()).finalReviewShares[0].firstOpenedAt;
    await request(app).get(`/api/final-review/${expectedCredential()}`);

    expect(firstOpenedAt).toBe(NOW);
    expect((await readDb()).finalReviewShares[0].firstOpenedAt).toBe(firstOpenedAt);
  });

  it("summarizes a prior final-review design return without exposing the internal return record", async () => {
    await mutateDb((db) => {
      db.directorDecisions = [];
      db.reviewReturns.push({
        id: "private-return-id",
        taskId: "final-task",
        submissionRound: 1,
        kind: "design_revision",
        fromStage: "final_review",
        targetStage: "designer",
        reason: "Prior final reviewer requested a clearer product claim.",
        status: "resolved",
        actorName: "Prior Reviewer",
        actorRole: "终审人员",
        createdAt: "2026-08-01T11:00:00.000Z",
        resolvedAt: "2026-08-02T09:00:00.000Z"
      });
    });

    const response = await request(app).get(`/api/final-review/${expectedCredential()}`);

    expect(response.status).toBe(200);
    expect(response.body.history).toEqual([expect.objectContaining({
      submissionRound: 1,
      outcome: "revision_requested",
      outcomeReason: "Prior final reviewer requested a clearer product claim.",
      completedAt: "2026-08-01T11:00:00.000Z"
    })]);
    expect(JSON.stringify(response.body)).not.toContain("private-return-id");
  });
});

describe("claim and annotation drafts", () => {
  it("locks the first non-empty reviewer name and permits only the same claimed name", async () => {
    const linkCredential = await credential();
    const empty = await claim(linkCredential, "   ");
    const first = await claim(linkCredential, " Fiona ");
    const same = await claim(linkCredential, "Fiona");
    const different = await claim(linkCredential, "Frank");

    expect(empty.status).toBe(400);
    expect(first.status).toBe(200);
    expect(first.body.share).toMatchObject({ reviewerName: "Fiona", claimedAt: NOW });
    expect(same.status).toBe(200);
    expect(different.status).toBe(409);
    expect((await readDb()).finalReviewShares[0].reviewerName).toBe("Fiona");
  });

  it("saves only strict, current-frame drafts with normalized coordinates and no caller-owned identity fields", async () => {
    const linkCredential = await credential();
    await claim(linkCredential);

    const valid = await addAnnotation(linkCredential, {
      kind: "must_fix",
      annotation: { type: "rect", xPercent: 95, yPercent: 98, widthPercent: 20, heightPercent: 10 },
      comment: "The legal text is too small.",
      suggestion: "Increase it to a readable size."
    });
    expect(valid.status).toBe(201);
    expect(valid.body.annotation).toMatchObject({
      submissionRound: 2,
      frameId: "frame-current",
      reviewerName: "Fiona",
      kind: "must_fix",
      draft: true,
      status: "active",
      annotation: { type: "rect", xPercent: 95, yPercent: 98, widthPercent: 5, heightPercent: 2 }
    });
    expect(valid.body.annotation).not.toHaveProperty("shareId");
    expect(valid.body.annotation).not.toHaveProperty("taskId");

    const wrongReviewer = await addAnnotation(linkCredential, { reviewerName: "Frank" });
    const wrongFrame = await addAnnotation(linkCredential, { frameId: "frame-history" });
    const wrongKind = await addAnnotation(linkCredential, { kind: "note" });
    const invalidPoint = await addAnnotation(linkCredential, { annotation: { type: "point", xPercent: null, yPercent: 10 } });
    const extraField = await addAnnotation(linkCredential, { taskId: "unrelated-task" });
    const emptyComment = await addAnnotation(linkCredential, { comment: " " });

    expect(wrongReviewer.status).toBe(409);
    for (const response of [wrongFrame, wrongKind, invalidPoint, extraField, emptyComment]) {
      expect(response.status).toBe(400);
    }
    expect((await readDb() as any).finalReviewAnnotations).toHaveLength(1);
  });

  it("keeps drafts visible only to the current public link until they are formally submitted", async () => {
    const linkCredential = await credential();
    await claim(linkCredential);
    await addAnnotation(linkCredential, { comment: "Private draft until submit" });

    const publicDraft = await request(app).get(`/api/final-review/${linkCredential}`);
    const internalBeforeSubmit = await request(app)
      .get("/api/reviews/final-task?round=2")
      .set(designerHeaders);
    expect(publicDraft.body.finalAnnotations).toEqual([
      expect.objectContaining({ comment: "Private draft until submit", draft: true })
    ]);
    expect(internalBeforeSubmit.body.finalReviewAnnotations).toEqual([]);

    await request(app)
      .post(`/api/final-review/${linkCredential}/submit-feedback`)
      .send({ reviewerName: "Fiona" });
    const internalAfterSubmit = await request(app)
      .get("/api/reviews/final-task?round=2")
      .set(designerHeaders);
    expect(internalAfterSubmit.body.finalReviewAnnotations).toEqual([
      expect.objectContaining({ comment: "Private draft until submit", draft: false, submittedAt: NOW })
    ]);
  });

  it("keeps every public mutation response free of internal task, share, return, and signing identifiers", async () => {
    let linkCredential = await credential();
    await claim(linkCredential);
    const annotation = await addAnnotation(linkCredential);
    const feedback = await request(app)
      .post(`/api/final-review/${linkCredential}/submit-feedback`)
      .send({ reviewerName: "Fiona" });

    await seedFinalReview();
    linkCredential = await credential();
    await claim(linkCredential);
    const supplement = await request(app)
      .post(`/api/final-review/${linkCredential}/request-operations-supplement`)
      .send({ reviewerName: "Fiona", reason: "Please add channel context." });

    await seedFinalReview();
    linkCredential = await credential();
    await claim(linkCredential);
    const approval = await request(app)
      .post(`/api/final-review/${linkCredential}/approve`)
      .send({ reviewerName: "Fiona" });

    for (const response of [annotation, feedback, supplement, approval]) {
      expect(response.status).toBeLessThan(300);
      const serialized = JSON.stringify(response.body);
      for (const forbidden of [
        "final-task",
        "share-current",
        "stable-public-id",
        "finalReviewShareId",
        "private-figma-key",
        expectedCredential()
      ]) {
        expect(serialized).not.toContain(forbidden);
      }
    }
  });

  it("patches only the current share's unsubmitted draft and requires an audited reason for must-fix reclassification", async () => {
    const linkCredential = await credential();
    await claim(linkCredential);
    const created = await addAnnotation(linkCredential, {
      kind: "must_fix",
      comment: "The headline must be corrected."
    });
    const annotationId = created.body.annotation.id;

    const missingReason = await request(app)
      .patch(`/api/final-review/${linkCredential}/annotations/${annotationId}`)
      .send({ reviewerName: "Fiona", kind: "supplemental" });
    const reclassified = await request(app)
      .patch(`/api/final-review/${linkCredential}/annotations/${annotationId}`)
      .send({
        reviewerName: "Fiona",
        kind: "supplemental",
        comment: "This is useful guidance but is not blocking.",
        reclassificationReason: "Department evidence already covers the mandatory requirement."
      });

    expect(missingReason.status).toBe(400);
    expect(reclassified.status).toBe(200);
    expect(reclassified.body.annotation).toMatchObject({
      kind: "supplemental",
      originalKind: "must_fix",
      status: "reclassified",
      reclassificationReason: "Department evidence already covers the mandatory requirement.",
      reclassifiedAt: NOW,
      draft: true
    });
    expect((await readDb()).logs[0]).toMatchObject({ actorRole: "终审人员" });
    expect((await readDb()).logs[0].action).toContain("重新分类");

    await request(app)
      .post(`/api/final-review/${linkCredential}/submit-feedback`)
      .send({ reviewerName: "Fiona" });
    const afterSubmit = await request(app)
      .patch(`/api/final-review/${linkCredential}/annotations/${annotationId}`)
      .send({ reviewerName: "Fiona", comment: "Late edit" });
    expect(afterSubmit.status).toBe(409);
  });

  it("keeps reverse draft classification and reclassification audit fields consistent", async () => {
    const linkCredential = await credential();
    await claim(linkCredential);
    const created = await addAnnotation(linkCredential, { kind: "must_fix", comment: "Blocking issue" });
    const annotationId = created.body.annotation.id;
    await request(app)
      .patch(`/api/final-review/${linkCredential}/annotations/${annotationId}`)
      .send({
        reviewerName: "Fiona",
        kind: "supplemental",
        reclassificationReason: "Evidence makes this non-blocking."
      });
    const beforeInvalidReason = structuredClone(await readDb());

    const invalidReason = await request(app)
      .patch(`/api/final-review/${linkCredential}/annotations/${annotationId}`)
      .send({ reviewerName: "Fiona", kind: "supplemental", reclassificationReason: "Duplicate reason" });
    expect(invalidReason.status).toBe(400);
    expect(await readDb()).toEqual(beforeInvalidReason);

    const restored = await request(app)
      .patch(`/api/final-review/${linkCredential}/annotations/${annotationId}`)
      .send({ reviewerName: "Fiona", kind: "must_fix" });
    expect(restored.status).toBe(200);
    expect(restored.body.annotation).toMatchObject({ kind: "must_fix", status: "active", draft: true });
    expect(restored.body.annotation).not.toHaveProperty("originalKind");
    expect(restored.body.annotation).not.toHaveProperty("reclassificationReason");
    expect(restored.body.annotation).not.toHaveProperty("reclassifiedAt");
    const db = await readDb();
    expect(db.logs[0].action).toContain("恢复为必须修改");
  });
});

describe("feedback, supplement, and approval mutations", () => {
  it("submits supplemental drafts without leaving final review and preserves them as formal history", async () => {
    const linkCredential = await credential();
    await claim(linkCredential);
    await addAnnotation(linkCredential);

    const submitted = await request(app)
      .post(`/api/final-review/${linkCredential}/submit-feedback`)
      .send({ reviewerName: "Fiona" });
    const db = await readDb() as any;

    expect(submitted.status).toBe(200);
    expect(submitted.body).toMatchObject({ outcome: "supplemental_submitted" });
    expect(db.tasks[0].status).toBe("final_review");
    expect(db.finalReviewShares[0].status).toBe("active");
    expect(db.finalReviewAnnotations[0]).toMatchObject({ kind: "supplemental", draft: false, submittedAt: NOW });
    expect(db.logs[0]).toMatchObject({ actorRole: "终审人员" });
  });

  it("requires a reason for must-fix feedback, then atomically records annotations, return, task, share, and audit", async () => {
    const linkCredential = await credential();
    await claim(linkCredential);
    await addAnnotation(linkCredential, { kind: "must_fix", comment: "The product claim is unsupported." });
    const beforeMissingReason = structuredClone(await readDb());

    const missingReason = await request(app)
      .post(`/api/final-review/${linkCredential}/submit-feedback`)
      .send({ reviewerName: "Fiona" });
    expect(missingReason.status).toBe(400);
    expect(await readDb()).toEqual(beforeMissingReason);

    const returned = await request(app)
      .post(`/api/final-review/${linkCredential}/submit-feedback`)
      .send({ reviewerName: "Fiona", reason: "The unsupported claim must be corrected before publication." });
    const db = await readDb() as any;

    expect(returned.status).toBe(200);
    expect(returned.body).toMatchObject({ outcome: "revision_requested" });
    expect(db.tasks[0]).toMatchObject({ status: "needs_revision", finalDecision: "退回" });
    expect(db.finalReviewShares[0]).toMatchObject({
      status: "revision_requested",
      outcome: "revision_requested",
      completedAt: NOW,
      lastActionAt: NOW
    });
    expect(db.finalReviewAnnotations[0]).toMatchObject({ draft: false, submittedAt: NOW });
    expect(db.reviewReturns).toEqual([expect.objectContaining({
      kind: "design_revision",
      fromStage: "final_review",
      targetStage: "designer",
      actorName: "Fiona",
      actorRole: "终审人员",
      status: "open"
    })]);
    expect(db.logs[0]).toMatchObject({ actorName: "Fiona", actorRole: "终审人员" });
    const internalDetail = await request(app)
      .get("/api/reviews/final-task?round=2")
      .set(designerHeaders);
    expect(internalDetail.status).toBe(200);
    expect(internalDetail.body.finalReviewAnnotations).toEqual([
      expect.objectContaining({
        kind: "must_fix",
        comment: "The product claim is unsupported.",
        reviewerName: "Fiona",
        draft: false,
        submittedAt: NOW
      })
    ]);
    expect(internalDetail.body.finalReviewAnnotations[0]).not.toHaveProperty("taskId");
    expect(internalDetail.body.finalReviewAnnotations[0]).not.toHaveProperty("shareId");
    expect(await request(app).get(`/api/final-review/${linkCredential}`)).toMatchObject({ status: 410 });
  });

  it("requests an operations supplement only with a reason and no drafts, then resumes the identical URL for seven new days", async () => {
    const linkCredential = await credential();
    await claim(linkCredential);
    await addAnnotation(linkCredential);
    const beforeDraftConflict = structuredClone(await readDb());

    const blocked = await request(app)
      .post(`/api/final-review/${linkCredential}/request-operations-supplement`)
      .send({ reviewerName: "Fiona", reason: "Please add channel evidence." });
    expect(blocked.status).toBe(409);
    expect(await readDb()).toEqual(beforeDraftConflict);

    await request(app)
      .post(`/api/final-review/${linkCredential}/submit-feedback`)
      .send({ reviewerName: "Fiona" });
    const requested = await request(app)
      .post(`/api/final-review/${linkCredential}/request-operations-supplement`)
      .send({ reviewerName: "Fiona", reason: "Please add channel evidence." });

    expect(requested.status).toBe(200);
    expect(requested.body).toMatchObject({
      state: "paused",
      task: { status: "operation_review" },
      request: { reason: "Please add channel evidence.", status: "open" },
      share: { status: "paused" }
    });
    expect(await request(app).get(`/api/final-review/${linkCredential}`)).toMatchObject({ status: 423 });

    vi.setSystemTime(new Date("2026-08-12T12:00:00.000Z"));
    const completed = await request(app)
      .post("/api/reviews/final-task/workflow-actions")
      .set(operationsHeaders)
      .send({ action: "complete_review_supplement", submissionRound: 2 });
    expect(completed.status).toBe(200);
    expect(completed.body.finalReviewShare).toMatchObject({
      id: "share-current",
      publicId: "stable-public-id",
      status: "active",
      expiresAt: "2026-08-19T12:00:00.000Z"
    });
    expect(await request(app).get(`/api/final-review/${linkCredential}`)).toMatchObject({ status: 200 });
  });

  it("blocks approval on effective internal or final must-fix records and approves with supplemental drafts atomically", async () => {
    await seedFinalReview({ mustFix: true });
    let linkCredential = await credential();
    await claim(linkCredential);
    const internalBlockedBefore = structuredClone(await readDb());
    const internalBlocked = await request(app)
      .post(`/api/final-review/${linkCredential}/approve`)
      .send({ reviewerName: "Fiona" });
    expect(internalBlocked.status).toBe(409);
    expect(await readDb()).toEqual(internalBlockedBefore);

    await seedFinalReview();
    linkCredential = await credential();
    await claim(linkCredential);
    await addAnnotation(linkCredential, { kind: "must_fix", comment: "Blocking final issue" });
    const finalBlocked = await request(app)
      .post(`/api/final-review/${linkCredential}/approve`)
      .send({ reviewerName: "Fiona" });
    expect(finalBlocked.status).toBe(409);

    await seedFinalReview();
    linkCredential = await credential();
    await claim(linkCredential);
    await addAnnotation(linkCredential, { kind: "supplemental" });
    const approved = await request(app)
      .post(`/api/final-review/${linkCredential}/approve`)
      .send({ reviewerName: "Fiona" });
    const db = await readDb() as any;

    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ outcome: "approved" });
    expect(db.tasks[0]).toMatchObject({ status: "archived", finalDecision: "通过" });
    expect(db.finalReviewShares[0]).toMatchObject({ status: "approved", outcome: "approved", completedAt: NOW });
    expect(db.finalReviewAnnotations[0]).toMatchObject({ kind: "supplemental", draft: false, submittedAt: NOW });
    expect(db.directorDecisions.filter((item: any) => item.submissionRound === 2)).toEqual([expect.objectContaining({
      reviewerName: "Fiona",
      decision: "通过"
    })]);
    expect(db.logs[0]).toMatchObject({ actorName: "Fiona", actorRole: "终审人员" });
    const terminal = await request(app).get(`/api/final-review/${linkCredential}`);
    expect(terminal.status).toBe(410);
    expect(terminal.body).toMatchObject({ state: "approved", outcome: "approved" });
    expect(terminal.body).not.toHaveProperty("project");
  });

  it("blocks approval on a still-active submitted must-fix from any share in the current round", async () => {
    const linkCredential = await credential();
    await claim(linkCredential);
    await mutateDb((db) => {
      db.finalReviewShares.push({
        id: "retired-share",
        taskId: "final-task",
        submissionRound: 2,
        publicId: "retired-public-id",
        status: "revoked",
        createdAt: "2026-08-11T08:00:00.000Z",
        expiresAt: EXPIRES_AT
      });
      db.finalReviewAnnotations.push({
        id: "submitted-must-fix",
        shareId: "retired-share",
        taskId: "final-task",
        frameId: "frame-current",
        submissionRound: 2,
        kind: "must_fix",
        annotation: { type: "point", xPercent: 40, yPercent: 40, source: "manual" },
        comment: "This submitted must-fix remains effective.",
        reviewerName: "Prior Reviewer",
        status: "active",
        draft: false,
        createdAt: "2026-08-11T08:10:00.000Z",
        submittedAt: "2026-08-11T08:20:00.000Z"
      });
    });
    const before = structuredClone(await readDb());

    const response = await request(app)
      .post(`/api/final-review/${linkCredential}/approve`)
      .send({ reviewerName: "Fiona" });

    expect(response.status).toBe(409);
    expect(await readDb()).toEqual(before);
  });

  it("serializes concurrent approvals and two initially valid approval-versus-return commands", async () => {
    let linkCredential = await credential();
    await claim(linkCredential);
    const approvals = await Promise.all([
      request(app).post(`/api/final-review/${linkCredential}/approve`).send({ reviewerName: "Fiona" }),
      request(app).post(`/api/final-review/${linkCredential}/approve`).send({ reviewerName: "Fiona" })
    ]);
    let db = await readDb() as any;
    expect(approvals.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(db.directorDecisions.filter((item: any) => item.submissionRound === 2)).toHaveLength(1);
    expect(db.logs.filter((item: any) => item.action.includes("终审通过"))).toHaveLength(1);

    const approveCommand = () => mutateDb((currentDb) => approveFinalReview(
      currentDb,
      linkCredential,
      { reviewerName: "Fiona" }
    ));
    const returnCommand = () => mutateDb((currentDb) => executeWorkflowAction(
      currentDb,
      "final-task",
      { action: "request_design_revision", submissionRound: 2, reason: "Return once" },
      { actorName: "Fiona", actorRole: "终审人员" }
    ));

    await seedFinalReview({ reviewerName: "Fiona" });
    linkCredential = await credential();
    const approveFirst = await Promise.allSettled([approveCommand(), returnCommand()]);
    expect(approveFirst.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((approveFirst.find((result) => result.status === "rejected") as PromiseRejectedResult).reason)
      .toMatchObject({ status: 409 });
    db = await readDb() as any;
    expect(db.directorDecisions.filter((item: any) => item.submissionRound === 2)).toHaveLength(1);
    expect(db.reviewReturns.filter((item: any) => item.submissionRound === 2)).toHaveLength(0);
    expect(db.logs.filter((item: any) => item.action.includes("终审通过"))).toHaveLength(1);

    await seedFinalReview({ reviewerName: "Fiona" });
    linkCredential = await credential();
    const returnFirst = await Promise.allSettled([returnCommand(), approveCommand()]);
    expect(returnFirst.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((returnFirst.find((result) => result.status === "rejected") as PromiseRejectedResult).reason)
      .toMatchObject({ status: 409 });
    db = await readDb() as any;
    expect(db.reviewReturns.filter((item: any) => item.submissionRound === 2)).toHaveLength(1);
    expect(db.directorDecisions.filter((item: any) => item.submissionRound === 2)).toHaveLength(0);
    expect(db.logs.filter((item: any) => item.action.includes("退回设计修改"))).toHaveLength(1);
  });
});
