import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const firewallMocks = vi.hoisted(() => ({
  checkRateLimit: vi.fn<typeof import("@vercel/firewall").checkRateLimit>()
}));

vi.mock("@vercel/firewall", () => ({
  checkRateLimit: firewallMocks.checkRateLimit
}));

import {
  app,
  finalReviewRateLimitBucketCountsForTest,
  resetFinalReviewRateLimitsForTest
} from "../server/index";
import { createEmptyDb, mutateDb, readDb } from "../server/db";
import { hashAccessCode } from "../server/services/accessCodeHash";
import { createTrustedAccount } from "../server/services/trustedAccounts";
import { ReviewWorkspace } from "../src/final-review/FinalReviewPresentation";
import { emptyDraft } from "../src/final-review/finalReviewViewState";
import { startTestApiServer } from "./helpers/testApiServer";

let testApi: Awaited<ReturnType<typeof startTestApiServer>>;

function testRequest() {
  return testApi.request;
}

const DEV_FINAL_REVIEW_LINK_SECRET = "development-only-final-review-secret-change-me";
const TEST_SECRET = "e40894e5ad1b516c4f3ac71059aa695cdd59801e9414f4d2d6fec15a303347ee";
const TEST_ENV_KEYS = [
  "REVIEWS_DB_PATH",
  "REVIEWS_SESSIONS_PATH",
  "DATABASE_URL",
  "POSTGRES_URL",
  "POSTGRES_PRISMA_URL",
  "FINAL_REVIEW_LINK_SECRET",
  "VERCEL",
  "NODE_ENV",
  "REVIEW_ALLOW_LEGACY_HEADER_AUTH",
  "FINAL_REVIEW_RATE_LIMIT_MAX",
  "FINAL_REVIEW_RATE_LIMIT_WINDOW_MS",
  "FINAL_REVIEW_IP_RATE_LIMIT_MAX",
  "FINAL_REVIEW_RATE_LIMIT_BUCKET_CAP",
  "FINAL_REVIEW_SOURCE_RATE_LIMIT_ID",
  "FINAL_REVIEW_CREDENTIAL_RATE_LIMIT_ID"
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

function expectedSignature(publicId = "stable-public-id", secret = TEST_SECRET) {
  return expectedCredential(publicId, secret).split(".")[1];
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
    annotationSuggestion: { type: "point" as const, xPercent: 40, yPercent: 50, confidence: 0.9 },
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
  return testRequest()
    .get("/api/reviews/final-task/final-share")
    .query({ submissionRound: 2 })
    .set(headersValue);
}

async function credential() {
  const response = await internalShare();
  expect(response.status).toBe(200);
  return `${response.body.share.publicId}.${response.body.signature}`;
}

function publicLinkParts(linkCredential: string) {
  const separator = linkCredential.indexOf(".");
  return {
    publicId: separator === -1 ? linkCredential : linkCredential.slice(0, separator),
    signature: separator === -1 ? "" : linkCredential.slice(separator + 1)
  };
}

function publicGet(linkCredential: string, suffix = "") {
  const { publicId, signature } = publicLinkParts(linkCredential);
  return testRequest()
    .get(`/api/final-review/${publicId}${suffix}`)
    .set("X-Final-Review-Signature", signature);
}

function publicPost(linkCredential: string, suffix: string) {
  const { publicId, signature } = publicLinkParts(linkCredential);
  return testRequest()
    .post(`/api/final-review/${publicId}${suffix}`)
    .set("X-Final-Review-Signature", signature);
}

function publicPatch(linkCredential: string, suffix: string) {
  const { publicId, signature } = publicLinkParts(linkCredential);
  return testRequest()
    .patch(`/api/final-review/${publicId}${suffix}`)
    .set("X-Final-Review-Signature", signature);
}

function responseCredential(body: { share: { publicId: string }; signature: string }) {
  return `${body.share.publicId}.${body.signature}`;
}

async function claim(linkCredential: string, reviewerName = "Fiona") {
  return publicPost(linkCredential, "/claim")
    .send({ reviewerName });
}

async function addAnnotation(
  linkCredential: string,
  overrides: Record<string, unknown> = {}
) {
  return publicPost(linkCredential, "/annotations")
    .send({
      reviewerName: "Fiona",
      frameId: "frame-current",
      kind: "supplemental",
      annotation: { type: "point", xPercent: 42, yPercent: 56 },
      comment: "Please retain the current hierarchy.",
      ...overrides
  });
}

function collectNestedKeys(value: unknown, keys: string[] = []) {
  if (!value || typeof value !== "object") return keys;
  if (Array.isArray(value)) {
    for (const item of value) collectNestedKeys(item, keys);
    return keys;
  }
  for (const [key, nestedValue] of Object.entries(value)) {
    keys.push(key);
    collectNestedKeys(nestedValue, keys);
  }
  return keys;
}

beforeAll(async () => {
  testApi = await startTestApiServer(app);
});

afterAll(async () => {
  await testApi.close();
});

beforeEach(async () => {
  testTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "emke-final-review-"));
  process.env.NODE_ENV = "test";
  process.env.REVIEWS_DB_PATH = path.join(testTempDir, "reviews.json");
  process.env.REVIEWS_SESSIONS_PATH = path.join(testTempDir, "sessions.json");
  process.env.FINAL_REVIEW_LINK_SECRET = TEST_SECRET;
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  delete process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH;
  process.env.FINAL_REVIEW_RATE_LIMIT_MAX = "120";
  process.env.FINAL_REVIEW_IP_RATE_LIMIT_MAX = "600";
  process.env.FINAL_REVIEW_RATE_LIMIT_WINDOW_MS = "60000";
  process.env.FINAL_REVIEW_RATE_LIMIT_BUCKET_CAP = "10000";
  process.env.FINAL_REVIEW_SOURCE_RATE_LIMIT_ID = "final-review-source";
  process.env.FINAL_REVIEW_CREDENTIAL_RATE_LIMIT_ID = "final-review-source-credential";
  resetFinalReviewRateLimitsForTest();
  firewallMocks.checkRateLimit.mockReset();
  firewallMocks.checkRateLimit.mockResolvedValue({ rateLimited: false });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  await seedFinalReview();
});

afterEach(() => {
  vi.useRealTimers();
  resetFinalReviewRateLimitsForTest();
  for (const key of TEST_ENV_KEYS) {
    const original = ORIGINAL_TEST_ENV[key];
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  }
  if (testTempDir) fs.rmSync(testTempDir, { recursive: true, force: true });
  testTempDir = undefined;
});

describe("secure final-review share credentials", () => {
  it("keeps secret validation and public throttling deterministic under a polluted parent environment", async () => {
    process.env.FINAL_REVIEW_LINK_SECRET = DEV_FINAL_REVIEW_LINK_SECRET;
    const generated = await internalShare();
    const firstUnknown = await publicGet(`polluted-env-link-one.${"A".repeat(43)}`);
    const secondUnknown = await publicGet(`polluted-env-link-two.${"A".repeat(43)}`);

    expect(generated.status).toBe(200);
    expect([firstUnknown.status, secondUnknown.status]).toEqual([404, 404]);
  });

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

  it("transactionally migrates legacy review storage, whitelists root fields, and writes secret cleanup back to JSON", async () => {
    const legacy = createEmptyDb() as any;
    delete legacy.schemaVersion;
    legacy.tasks.push({
      ...currentTask(),
      legacyNested: {
        credential: "nested-credential-must-disappear",
        signature: "nested-signature-must-disappear"
      }
    });
    legacy.operationReviews.push({
      id: "legal-operation-history",
      taskId: "final-task",
      submissionRound: 2,
      reviewerName: "Owen",
      comment: `Keep this legal review history, but remove a bare legacy token ${expectedCredential()} and a fragment link https://example.com/final-review/stable-public-id#${expectedSignature()}.`,
      focus: "渠道",
      createdAt: NOW
    });
    legacy.logs.push({
      id: "legal-log-history",
      taskId: "final-task",
      actorName: "Admin",
      actorRole: "管理员",
      action: `Legacy share https://example.com/final-review/${expectedCredential()} must be scrubbed, while this history remains.`,
      createdAt: NOW
    });
    legacy.finalReviewShares.push({
      id: "legacy-share",
      taskId: "final-task",
      submissionRound: 2,
      publicId: "stable-public-id",
      status: "active",
      createdAt: NOW,
      expiresAt: EXPIRES_AT,
      credential: "stored-credential-must-disappear",
      signature: "stored-signature-must-disappear"
    });
    legacy.finalReviewAnnotations.push({
      id: "legacy-draft",
      shareId: "legacy-share",
      taskId: "final-task",
      frameId: "frame-current",
      submissionRound: 2,
      kind: "supplemental",
      annotation: { type: "point", xPercent: 25, yPercent: 75 },
      comment: "Preserve this draft as cancelled security history.",
      reviewerName: "Fiona",
      status: "active",
      draft: true,
      createdAt: NOW
    });
    legacy.credential = "root-credential-must-disappear";
    legacy.signature = "root-signature-must-disappear";
    legacy.unknownRoot = { keepMeBySpread: false };
    fs.writeFileSync(process.env.REVIEWS_DB_PATH!, JSON.stringify(legacy, null, 2));

    const normalized = await readDb() as any;
    const rawAfterMigration = fs.readFileSync(process.env.REVIEWS_DB_PATH!, "utf8");

    expect(normalized.schemaVersion).toEqual(expect.any(Number));
    expect(normalized).not.toHaveProperty("unknownRoot");
    expect(normalized.operationReviews).toEqual([expect.objectContaining({ id: "legal-operation-history" })]);
    expect(normalized.logs).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "legal-log-history", action: expect.stringContaining("while this history remains") }),
      expect.objectContaining({
        taskId: "final-task",
        action: expect.stringContaining("需要重新生成链接并轮换终审链接签名密钥")
      })
    ]));
    expect(normalized.finalReviewShares).toEqual([
      expect.objectContaining({ id: "legacy-share", status: "revoked" })
    ]);
    expect(normalized.finalReviewAnnotations).toEqual([
      expect.objectContaining({
        id: "legacy-draft",
        status: "cancelled",
        draft: false,
        comment: "Preserve this draft as cancelled security history.",
        cancelledByName: "系统",
        cancelledByRole: "管理员"
      })
    ]);
    for (const forbidden of [
      "root-credential-must-disappear",
      "root-signature-must-disappear",
      "nested-credential-must-disappear",
      "nested-signature-must-disappear",
      "stored-credential-must-disappear",
      "stored-signature-must-disappear",
      expectedCredential(),
      `https://example.com/final-review/${expectedCredential()}`,
      `https://example.com/final-review/stable-public-id#${expectedSignature()}`,
      "unknownRoot"
    ]) {
      expect(rawAfterMigration).not.toContain(forbidden);
    }
    expect(rawAfterMigration).toContain("legal-operation-history");
    expect(rawAfterMigration).toContain("while this history remains");
    expect((await publicGet(expectedCredential())).status).toBe(410);
  });

  it("retires every live final-review share when a legacy signature cannot be mapped safely", async () => {
    const legacy = await readDb() as any;
    legacy.finalReviewShares.push({
      id: "unmapped-signature-share",
      taskId: "unrelated-task",
      submissionRound: 1,
      publicId: "unmapped-signature-public-id",
      status: "paused",
      createdAt: NOW,
      expiresAt: EXPIRES_AT
    });
    legacy.tasks.find((task: { id: string }) => task.id === "unrelated-task").status = "operation_review";
    legacy.reviewReturns.push({
      id: "unmapped-signature-open-supplement",
      taskId: "unrelated-task",
      submissionRound: 1,
      kind: "review_supplement",
      fromStage: "final_review",
      targetStage: "operation_review",
      resumeStage: "final_review",
      reason: "Legacy paused supplement must not deadlock migration recovery.",
      status: "open",
      actorName: "Uma",
      actorRole: "终审人员",
      finalReviewShareId: "unmapped-signature-share",
      createdAt: NOW
    });
    legacy.finalReviewAnnotations.push(
      {
        id: "draft-current-before-unmapped-signature",
        shareId: "share-current",
        taskId: "final-task",
        frameId: "frame-current",
        submissionRound: 2,
        kind: "supplemental",
        annotation: { type: "point", xPercent: 10, yPercent: 20 },
        comment: "Current task draft history",
        reviewerName: "Fiona",
        status: "active",
        draft: true,
        createdAt: NOW
      },
      {
        id: "draft-unrelated-before-unmapped-signature",
        shareId: "unmapped-signature-share",
        taskId: "unrelated-task",
        frameId: "frame-unrelated",
        submissionRound: 1,
        kind: "must_fix",
        annotation: { type: "point", xPercent: 30, yPercent: 40 },
        comment: "Unrelated task draft history",
        reviewerName: "Uma",
        status: "active",
        draft: true,
        createdAt: NOW
      }
    );
    legacy.orphanSignature = "A".repeat(43);
    fs.writeFileSync(process.env.REVIEWS_DB_PATH!, JSON.stringify(legacy, null, 2));

    const migrated = await readDb();
    const rawAfterMigration = fs.readFileSync(process.env.REVIEWS_DB_PATH!, "utf8");

    expect(migrated.finalReviewShares.map((share) => share.status)).toEqual(["revoked", "revoked"]);
    expect(migrated.finalReviewAnnotations).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "draft-current-before-unmapped-signature", status: "cancelled", draft: false }),
      expect.objectContaining({ id: "draft-unrelated-before-unmapped-signature", status: "cancelled", draft: false })
    ]));
    expect(migrated.logs).toEqual(expect.arrayContaining([
      expect.objectContaining({ taskId: "final-task", action: expect.stringContaining("需要重新生成链接") }),
      expect.objectContaining({ taskId: "unrelated-task", action: expect.stringContaining("需要重新生成链接") })
    ]));
    expect(migrated.tasks.find((task) => task.id === "unrelated-task")?.status).toBe("final_review");
    expect(migrated.reviewReturns.find((item) => item.id === "unmapped-signature-open-supplement")).toMatchObject({
      status: "resolved",
      resolvedAt: NOW
    });
    expect(rawAfterMigration).not.toContain("orphanSignature");
    expect(rawAfterMigration).not.toContain("A".repeat(43));
  });

  it("conservatively retires every live share when upgrading a v1 store whose old URL may have been distributed", async () => {
    const legacy = await readDb() as any;
    legacy.schemaVersion = 1;
    legacy.finalReviewShares.push({
      id: "v1-expired-share",
      taskId: "final-task",
      submissionRound: 2,
      publicId: "v1-expired-public-id",
      status: "expired",
      createdAt: "2026-08-01T10:00:00.000Z",
      expiresAt: "2026-08-08T10:00:00.000Z",
      completedAt: "2026-08-08T10:00:00.000Z"
    });
    legacy.finalReviewAnnotations.push({
      id: "v1-scrubbed-draft",
      shareId: "share-current",
      taskId: "final-task",
      frameId: "frame-current",
      submissionRound: 2,
      kind: "supplemental",
      annotation: { type: "point", xPercent: 15, yPercent: 25 },
      comment: "The already-scrubbed v1 migration must preserve this draft as cancelled history.",
      reviewerName: "Fiona",
      status: "active",
      draft: true,
      createdAt: NOW
    });
    legacy.finalReviewAnnotations.push({
      id: "v1-expired-draft",
      shareId: "v1-expired-share",
      taskId: "final-task",
      frameId: "frame-current",
      submissionRound: 2,
      kind: "must_fix",
      annotation: { type: "point", xPercent: 35, yPercent: 45 },
      comment: "An expired v1 bearer must not become valid again through renew.",
      reviewerName: "Fiona",
      status: "active",
      draft: true,
      createdAt: NOW
    });
    fs.writeFileSync(process.env.REVIEWS_DB_PATH!, JSON.stringify(legacy, null, 2));

    const migrated = await readDb();

    expect(migrated.schemaVersion).toBe(2);
    expect(migrated.finalReviewShares.map((share) => share.status)).toEqual(["revoked", "revoked"]);
    expect(migrated.finalReviewAnnotations).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "v1-scrubbed-draft", status: "cancelled", draft: false }),
      expect.objectContaining({ id: "v1-expired-draft", status: "cancelled", draft: false })
    ]));
    expect(migrated.logs).toEqual(expect.arrayContaining([
      expect.objectContaining({
        taskId: "final-task",
        action: expect.stringContaining("需要重新生成链接并轮换终审链接签名密钥")
      })
    ]));
    expect((await publicGet(expectedCredential())).status).toBe(410);
    expect((await publicGet(expectedCredential("v1-expired-public-id"))).status).toBe(410);
    const renew = await testRequest()
      .post("/api/reviews/final-task/final-share/renew")
      .set(designerHeaders)
      .send({ submissionRound: 2, reason: "This old v1 bearer must never reactivate." });
    expect(renew.status).toBe(409);
    expect((await readDb()).finalReviewShares.map((share) => share.status)).toEqual(["revoked", "revoked"]);
  });

  it("uses the same secret-stripping migration service before transactional storage writes", async () => {
    const storage = await import("../server/db");
    const legacy = {
      ...createEmptyDb(),
      schemaVersion: 0,
      credential: "postgres-root-credential",
      tasks: [{ ...currentTask(), signature: "postgres-nested-signature" }]
    };

    const migration = (storage as any).migrateDatabaseForStorage(legacy);

    expect(migration.changed).toBe(true);
    expect(migration.sensitiveDetected).toBe(true);
    expect(migration.database.schemaVersion).toEqual(expect.any(Number));
    expect(JSON.stringify(migration.database)).not.toContain("postgres-root-credential");
    expect(JSON.stringify(migration.database)).not.toContain("postgres-nested-signature");

    const cleanWithPostgresKeyOrder = Object.fromEntries(Object.entries(createEmptyDb()).reverse());
    expect((storage as any).migrateDatabaseForStorage(cleanWithPostgresKeyOrder).changed).toBe(false);

    const persistedShareDb = createEmptyDb();
    persistedShareDb.finalReviewShares.push({
      id: "idempotent-share",
      taskId: "final-task",
      submissionRound: 2,
      publicId: "idempotent-public-id",
      status: "active",
      createdAt: NOW,
      expiresAt: EXPIRES_AT
    });
    const firstPass = (storage as any).migrateDatabaseForStorage(persistedShareDb).database;
    const storedJson = JSON.parse(JSON.stringify(firstPass));
    expect((storage as any).migrateDatabaseForStorage(storedJson).changed).toBe(false);
  });

  it("applies database-side timeouts inside the Postgres transaction before storage work", async () => {
    const storage = await import("../server/db");
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const events: string[] = [];
    const transactionSql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
      statements.push({ sql: strings.join("?"), values });
      return Promise.resolve([]);
    }) as any;
    const sql = {
      begin: async (operation: (transaction: unknown) => Promise<unknown>) => {
        events.push("begin");
        try {
          const result = await operation(transactionSql);
          events.push("commit");
          return result;
        } catch (error) {
          events.push("rollback");
          throw error;
        }
      }
    } as any;

    const result = await (storage as any).runPostgresStorageTransaction(sql, async () => {
      events.push("storage-work");
      return "saved";
    });

    expect(result).toBe("saved");
    expect(events).toEqual(["begin", "storage-work", "commit"]);
    expect(statements).toEqual([
      expect.objectContaining({ sql: expect.stringContaining("statement_timeout"), values: ["8000"] }),
      expect.objectContaining({ sql: expect.stringContaining("lock_timeout"), values: ["8000"] }),
      expect.objectContaining({ sql: expect.stringContaining("idle_in_transaction_session_timeout"), values: ["60000"] })
    ]);

    await expect((storage as any).runPostgresStorageTransaction(sql, async () => {
      throw new Error("simulated statement timeout");
    })).rejects.toThrow("simulated statement timeout");
    expect(events.slice(-2)).toEqual(["begin", "rollback"]);
  });

  it("keeps the HMAC signature in the page fragment and API header, never in a request path or query", async () => {
    const first = await internalShare();
    const second = await internalShare();
    const dbText = fs.readFileSync(process.env.REVIEWS_DB_PATH!, "utf8");
    const signature = expectedSignature();

    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      signature,
      relativeUrl: `/final-review/stable-public-id#${signature}`,
      share: { publicId: "stable-public-id", status: "active", submissionRound: 2 }
    });
    expect(first.body).not.toHaveProperty("credential");
    expect(second.body.signature).toBe(first.body.signature);
    expect(dbText).not.toContain(signature);
    expect(dbText).not.toContain(TEST_SECRET);
    expect((await readDb()).finalReviewShares[0]).not.toHaveProperty("signature");
    expect((await readDb()).finalReviewShares[0]).not.toHaveProperty("credential");

    const publicRequest = testRequest()
      .get("/api/final-review/stable-public-id")
      .set("X-Final-Review-Signature", signature);
    const publicResponse = await publicRequest;
    expect(publicResponse.status).toBe(200);
    expect(publicResponse.request.url).not.toContain(signature);
    expect(publicResponse.request.url).not.toContain("?");
    expect((await testRequest().get(`/api/final-review/${expectedCredential()}`)).status).toBe(404);
  });

  it("rejects every invalid production secret format at the share-creation entrance using local durable JSON", async () => {
    process.env.NODE_ENV = "production";
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "1";
    delete process.env.VERCEL;
    const invalidSecrets = [
      undefined,
      DEV_FINAL_REVIEW_LINK_SECRET,
      "too-short",
      "g".repeat(64),
      "a".repeat(64),
      "ab".repeat(32),
      "0123456789abcdef".repeat(4),
      `${"ab".repeat(31)}-x`
    ];

    for (const invalidSecret of invalidSecrets) {
      await seedFinalReview({ status: "operation_review" });
      await mutateDb((db) => { db.finalReviewShares = []; });
      const before = structuredClone(await readDb());
      if (invalidSecret === undefined) delete process.env.FINAL_REVIEW_LINK_SECRET;
      else process.env.FINAL_REVIEW_LINK_SECRET = invalidSecret;

      const response = await testRequest()
        .post("/api/reviews/final-task/workflow-actions")
        .set(operationsHeaders)
        .send({ action: "submit_operations", submissionRound: 2 });

      expect(response.status, `invalid secret case: ${invalidSecret ?? "missing"}`).toBe(503);
      expect(response.body).toEqual({ error: "终审链接服务未配置" });
      expect(await readDb()).toEqual(before);
    }

    process.env.FINAL_REVIEW_LINK_SECRET = TEST_SECRET;
    const valid = await testRequest()
      .post("/api/reviews/final-task/workflow-actions")
      .set(operationsHeaders)
      .send({ action: "submit_operations", submissionRound: 2 });
    expect(valid.status).toBe(200);
  });

  it("rejects every invalid production secret format at public verification without a Vercel storage false positive", async () => {
    process.env.NODE_ENV = "production";
    delete process.env.VERCEL;
    const invalidSecrets = [
      undefined,
      DEV_FINAL_REVIEW_LINK_SECRET,
      "too-short",
      "g".repeat(64),
      "a".repeat(64),
      "ab".repeat(32),
      "0123456789abcdef".repeat(4),
      `${"ab".repeat(31)}-x`
    ];

    for (const invalidSecret of invalidSecrets) {
      if (invalidSecret === undefined) delete process.env.FINAL_REVIEW_LINK_SECRET;
      else process.env.FINAL_REVIEW_LINK_SECRET = invalidSecret;
      const response = await publicGet(expectedCredential(), ``);
      expect(response.status).toBe(503);
      expect(response.body).toEqual({ error: "终审链接服务未配置" });
    }

    process.env.FINAL_REVIEW_LINK_SECRET = TEST_SECRET;
    expect((await publicGet(expectedCredential(), ``)).status).toBe(200);
  });

  it("reports missing Vercel durable storage separately from secret validation", async () => {
    process.env.VERCEL = "1";
    process.env.FINAL_REVIEW_LINK_SECRET = TEST_SECRET;
    const response = await internalShare();

    expect(response.status).toBe(503);
    expect(response.body.error).toContain("持久数据库");
    expect(response.body.error).not.toContain("终审链接服务未配置");
  });

  it("exempts only the exact known public route family from internal session access", async () => {
    const linkCredential = expectedCredential();
    const publicRead = await publicGet(linkCredential, ``);
    const lookalike = await testRequest().get(`/api/final-reviewx/${publicLinkParts(linkCredential).publicId}`);
    const unknownNested = await publicPost(linkCredential, `/settings`).send({});

    expect(publicRead.status).toBe(200);
    expect(lookalike.status).toBe(401);
    expect(unknownNested.status).toBe(401);
  });

  it("rejects unknown final-review routes before the global large-body parser", async () => {
    const linkCredential = expectedCredential();
    const before = structuredClone(await readDb());
    const malformedUnknown = await publicPost(linkCredential, `/settings`)
      .set("Content-Type", "application/json")
      .send('{"large":');
    const oversizedWrongMethod = await testRequest()
      .put(`/api/final-review/${publicLinkParts(linkCredential).publicId}/claim`)
      .set("X-Final-Review-Signature", publicLinkParts(linkCredential).signature)
      .send({ large: "x".repeat(40_000) });

    expect(malformedUnknown.status).toBe(401);
    expect(oversizedWrongMethod.status).toBe(401);
    expect(await readDb()).toEqual(before);
  });

  it("uses a uniform 404 for an unknown public ID or invalid signature without leaking share metadata", async () => {
    const invalid = await publicGet(`stable-public-id.${"A".repeat(43)}`);
    const unknown = await publicGet(`unknown-public-id.${"A".repeat(43)}`);

    expect(invalid.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(invalid.body).toEqual(unknown.body);
    expect(JSON.stringify(invalid.body)).not.toContain("final-task");
    expect(JSON.stringify(invalid.body)).not.toContain("stable-public-id");
  });

  it("rejects malformed credentials before storage reads and bad signatures before any durable mutation", async () => {
    const readSpy = vi.spyOn(fs, "readFileSync");
    const malformed = await testRequest().get("/api/final-review/not-a-credential");
    expect(malformed.status).toBe(404);
    expect(readSpy).not.toHaveBeenCalled();
    readSpy.mockRestore();

    process.env.VERCEL = "1";
    const invalidSignature = await publicGet(`stable-public-id.${"A".repeat(43)}`);
    expect(invalidSignature.status).toBe(404);
    expect(invalidSignature.body).toEqual({ error: "终审链接无效" });
  });

  it("applies source limits before parsing malformed public IDs without reading storage or request bodies", async () => {
    process.env.VERCEL = "1";
    delete process.env.FINAL_REVIEW_SOURCE_RATE_LIMIT_ID;
    const readSpy = vi.spyOn(fs, "readFileSync");

    const missingRule = await testRequest().get("/api/final-review/x");
    expect(missingRule.status).toBe(503);
    expect(readSpy).not.toHaveBeenCalled();
    expect(firewallMocks.checkRateLimit).not.toHaveBeenCalled();

    process.env.FINAL_REVIEW_SOURCE_RATE_LIMIT_ID = "final-review-source";
    delete process.env.FINAL_REVIEW_CREDENTIAL_RATE_LIMIT_ID;
    const missingCredentialRule = await testRequest().get("/api/final-review/x");
    expect(missingCredentialRule.status).toBe(503);
    expect(readSpy).not.toHaveBeenCalled();
    expect(firewallMocks.checkRateLimit).not.toHaveBeenCalled();

    process.env.FINAL_REVIEW_CREDENTIAL_RATE_LIMIT_ID = "final-review-source";
    const duplicateRuleIds = await testRequest().get("/api/final-review/x");
    expect(duplicateRuleIds.status).toBe(503);
    expect(readSpy).not.toHaveBeenCalled();
    expect(firewallMocks.checkRateLimit).not.toHaveBeenCalled();

    process.env.FINAL_REVIEW_CREDENTIAL_RATE_LIMIT_ID = "final-review-source-credential";
    firewallMocks.checkRateLimit.mockResolvedValueOnce({ rateLimited: true });
    const sourceLimited = await testRequest()
      .post("/api/final-review/not-valid/claim")
      .set("Content-Type", "application/json")
      .send(`{"large":"${"x".repeat(40_000)}`);
    expect(sourceLimited.status).toBe(429);
    expect(readSpy).not.toHaveBeenCalled();
    expect(firewallMocks.checkRateLimit).toHaveBeenCalledTimes(1);

    delete process.env.VERCEL;
    process.env.FINAL_REVIEW_IP_RATE_LIMIT_MAX = "1";
    resetFinalReviewRateLimitsForTest();
    const firstMalformed = await testRequest().get("/api/final-review/a");
    const repeatedMalformed = await testRequest().get("/api/final-review/b");
    expect([firstMalformed.status, repeatedMalformed.status]).toEqual([404, 429]);
    expect(readSpy).not.toHaveBeenCalled();
    readSpy.mockRestore();
  });

  it("rejects an oversized public JSON body at 32kb without touching review data", async () => {
    const before = structuredClone(await readDb());
    const response = await publicPost(expectedCredential(), `/claim`)
      .send({ reviewerName: "x".repeat(40_000) });

    expect(response.status).toBe(413);
    expect(response.body).toEqual({ error: "终审请求内容过大" });
    expect(await readDb()).toEqual(before);
  });

  it("returns a safe non-cached JSON error for malformed public JSON", async () => {
    const before = structuredClone(await readDb());

    const response = await publicPost(expectedCredential(), `/claim`)
      .set("Content-Type", "application/json")
      .send('{"reviewerName":');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "终审请求内容格式不合法" });
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    expect(await readDb()).toEqual(before);
  });

  it("rate-limits by IP and credential without blocking a different valid link", async () => {
    process.env.FINAL_REVIEW_RATE_LIMIT_MAX = "2";
    process.env.FINAL_REVIEW_IP_RATE_LIMIT_MAX = "20";
    process.env.FINAL_REVIEW_RATE_LIMIT_WINDOW_MS = "60000";
    const unknownCredential = `rate-limit-unknown.${"A".repeat(43)}`;

    const first = await publicGet(unknownCredential, ``).set("x-forwarded-for", "203.0.113.1");
    const second = await publicGet(unknownCredential, ``).set("x-forwarded-for", "203.0.113.2");
    const limited = await publicGet(unknownCredential, ``).set("x-forwarded-for", "203.0.113.3");
    const valid = await publicGet(expectedCredential(), ``).set("x-forwarded-for", "203.0.113.4");

    expect([first.status, second.status, limited.status]).toEqual([404, 404, 429]);
    expect(limited.body).toEqual({ error: "终审请求过于频繁，请稍后重试" });
    expect(valid.status).toBe(200);
  });

  it("rate-limits one source that rotates valid-format credentials and keeps bucket storage bounded", async () => {
    process.env.FINAL_REVIEW_RATE_LIMIT_MAX = "20";
    process.env.FINAL_REVIEW_IP_RATE_LIMIT_MAX = "2";
    process.env.FINAL_REVIEW_RATE_LIMIT_BUCKET_CAP = "3";
    process.env.FINAL_REVIEW_RATE_LIMIT_WINDOW_MS = "60000";
    const unknownCredential = (index: number) => `rotating-public-id-${index}.${"A".repeat(43)}`;

    const first = await publicGet(unknownCredential(1), ``);
    const second = await publicGet(unknownCredential(2), ``);
    const limited = await publicGet(unknownCredential(3), ``);

    expect([first.status, second.status, limited.status]).toEqual([404, 404, 429]);
    expect(limited.body).toEqual({ error: "终审请求过于频繁，请稍后重试" });
    expect(finalReviewRateLimitBucketCountsForTest()).toEqual({ credential: 2, ip: 1 });
  });

  it("uses Vercel's platform IP header only in Vercel mode", async () => {
    process.env.VERCEL = "1";
    process.env.FINAL_REVIEW_RATE_LIMIT_MAX = "20";
    process.env.FINAL_REVIEW_IP_RATE_LIMIT_MAX = "1";
    process.env.FINAL_REVIEW_RATE_LIMIT_WINDOW_MS = "60000";
    const unknownCredential = (index: number) => `vercel-public-id-${index}.${"A".repeat(43)}`;

    const first = await publicGet(unknownCredential(1), ``)
      .set("x-vercel-forwarded-for", "203.0.113.10");
    const sameIp = await publicGet(unknownCredential(2), ``)
      .set("x-vercel-forwarded-for", "203.0.113.10");
    const differentIp = await publicGet(unknownCredential(3), ``)
      .set("x-vercel-forwarded-for", "203.0.113.11");

    expect([first.status, sameIp.status, differentIp.status]).toEqual([404, 429, 404]);
  });

  it("fails closed through the shared Vercel Firewall limiter before reading review storage", async () => {
    process.env.VERCEL = "1";
    const readSpy = vi.spyOn(fs, "readFileSync");

    firewallMocks.checkRateLimit.mockResolvedValueOnce({ rateLimited: true });
    const limited = await publicGet(expectedCredential(), ``);
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ error: "终审请求过于频繁，请稍后重试" });
    expect(readSpy).not.toHaveBeenCalled();

    firewallMocks.checkRateLimit.mockResolvedValueOnce({ rateLimited: true, error: "blocked" });
    const blocked = await publicGet(expectedCredential(), ``);
    expect(blocked.status).toBe(429);
    expect(readSpy).not.toHaveBeenCalled();

    delete process.env.FINAL_REVIEW_SOURCE_RATE_LIMIT_ID;
    const missingSourceRule = await publicGet(expectedCredential(), ``);
    expect(missingSourceRule.status).toBe(503);
    expect(missingSourceRule.body).toEqual({ error: "终审限流服务未配置" });
    expect(readSpy).not.toHaveBeenCalled();
    expect(firewallMocks.checkRateLimit).toHaveBeenCalledTimes(2);

    process.env.FINAL_REVIEW_SOURCE_RATE_LIMIT_ID = "final-review-source";
    delete process.env.FINAL_REVIEW_CREDENTIAL_RATE_LIMIT_ID;
    const missingCredentialRule = await publicGet(expectedCredential(), ``);
    expect(missingCredentialRule.status).toBe(503);
    expect(missingCredentialRule.body).toEqual({ error: "终审限流服务未配置" });
    expect(readSpy).not.toHaveBeenCalled();
    expect(firewallMocks.checkRateLimit).toHaveBeenCalledTimes(2);

    process.env.FINAL_REVIEW_CREDENTIAL_RATE_LIMIT_ID = "final-review-source";
    const duplicateRuleIds = await publicGet(expectedCredential(), ``);
    expect(duplicateRuleIds.status).toBe(503);
    expect(duplicateRuleIds.body).toEqual({ error: "终审限流服务未配置" });
    expect(readSpy).not.toHaveBeenCalled();
    expect(firewallMocks.checkRateLimit).toHaveBeenCalledTimes(2);

    process.env.FINAL_REVIEW_CREDENTIAL_RATE_LIMIT_ID = "final-review-source-credential";
    firewallMocks.checkRateLimit.mockRejectedValueOnce(new Error("firewall unavailable"));
    const unavailable = await publicGet(expectedCredential(), ``);
    expect(unavailable.status).toBe(503);
    expect(unavailable.body).toEqual({ error: "终审限流服务暂时不可用" });
    expect(readSpy).not.toHaveBeenCalled();

    firewallMocks.checkRateLimit
      .mockResolvedValueOnce({ rateLimited: false })
      .mockResolvedValueOnce({ rateLimited: false, error: "not-found" });
    const unpublished = await publicGet(expectedCredential(), ``);
    expect(unpublished.status).toBe(503);
    expect(unpublished.body).toEqual({ error: "终审限流服务暂时不可用" });
    expect(readSpy).not.toHaveBeenCalled();

    firewallMocks.checkRateLimit
      .mockResolvedValueOnce({ rateLimited: false })
      .mockResolvedValueOnce({ rateLimited: false });
    const invalidCredential = `unknown-public-id.${"A".repeat(43)}`;
    const allowed = await publicGet(invalidCredential, ``)
      .set("x-vercel-forwarded-for", "203.0.113.80")
      .set("x-real-ip", "10.0.0.80")
      .set("Authorization", "Bearer must-not-reach-firewall")
      .set("Cookie", "private-session=must-not-reach-firewall")
      .set("Referer", `https://example.com/final-review/${expectedCredential()}`);
    expect(allowed.status).toBe(404);
    expect(readSpy).toHaveBeenCalled();
    const [sourceRuleId, sourceOptions] = firewallMocks.checkRateLimit.mock.calls.at(-2)!;
    const [credentialRuleId, credentialOptions] = firewallMocks.checkRateLimit.mock.calls.at(-1)!;
    expect(sourceRuleId).toBe("final-review-source");
    expect(sourceOptions?.rateLimitKey).toMatch(/^[a-f0-9]{64}$/);
    expect(credentialRuleId).toBe("final-review-source-credential");
    expect(credentialOptions?.rateLimitKey).toMatch(/^[a-f0-9]{64}:[a-f0-9]{64}$/);
    expect(credentialOptions?.rateLimitKey).not.toContain(invalidCredential);
    for (const options of [sourceOptions, credentialOptions]) {
      expect(options?.headers).toBeInstanceOf(Headers);
      expect([...(options?.headers as Headers).keys()]).toEqual([
        "host",
        "x-real-ip",
        "x-vercel-forwarded-for"
      ]);
      expect((options?.headers as Headers).has("authorization")).toBe(false);
      expect((options?.headers as Headers).has("cookie")).toBe(false);
      expect((options?.headers as Headers).has("referer")).toBe(false);
      expect((options?.headers as Headers).has("x-forwarded-for")).toBe(false);
    }
    readSpy.mockRestore();
  });

  it("does not invoke the Vercel Firewall SDK outside Vercel, including production mode", async () => {
    process.env.NODE_ENV = "production";
    delete process.env.VERCEL;
    const invalidCredential = `non-vercel-public-id.${"A".repeat(43)}`;

    const response = await publicGet(invalidCredential, ``);

    expect(response.status).toBe(404);
    expect(firewallMocks.checkRateLimit).not.toHaveBeenCalled();
  });

  it("never trusts ordinary forwarded-for when Vercel omits its platform IP header", async () => {
    process.env.VERCEL = "1";
    process.env.FINAL_REVIEW_RATE_LIMIT_MAX = "20";
    process.env.FINAL_REVIEW_IP_RATE_LIMIT_MAX = "1";
    process.env.FINAL_REVIEW_RATE_LIMIT_WINDOW_MS = "60000";
    const unknownCredential = (index: number) => `vercel-fallback-id-${index}.${"A".repeat(43)}`;

    const first = await publicGet(unknownCredential(1), ``)
      .set("x-forwarded-for", "203.0.113.51");
    const spoofed = await publicGet(unknownCredential(2), ``)
      .set("x-forwarded-for", "203.0.113.52");

    expect([first.status, spoofed.status]).toEqual([404, 429]);
  });

  it("accepts only UTF-8 application/json on every public write entry", async () => {
    const before = structuredClone(await readDb());
    const text = await publicPost(expectedCredential(), "/claim")
      .set("Content-Type", "text/plain")
      .send('{"reviewerName":"Fiona"}');
    const multipart = await publicPost(expectedCredential(), "/claim")
      .field("reviewerName", "Fiona");
    const badCharset = await publicPost(expectedCredential(), "/claim")
      .set("Content-Type", "application/json; charset=iso-8859-1")
      .send('{"reviewerName":"Fiona"}');
    const encoded = await publicPost(expectedCredential(), "/claim")
      .set("Content-Type", "application/json")
      .set("Content-Encoding", "br")
      .send('{"reviewerName":"Fiona"}');

    for (const response of [text, multipart, badCharset, encoded]) {
      expect(response.status).toBe(415);
      expect(response.body).toEqual({ error: "终审请求内容类型不支持" });
      expect(response.headers["cache-control"]).toContain("no-store");
      expect(response.headers["referrer-policy"]).toBe("no-referrer");
    }
    expect(await readDb()).toEqual(before);
  });

  it("rejects lookalike final-review prefixes before the global large-body parser", async () => {
    const before = structuredClone(await readDb());
    const paths = [
      "/api/final-reviewx/stable-public-id",
      "/api/FINAL-REVIEWX/stable-public-id",
      "/api/final%2Dreviewx/stable-public-id"
    ];

    for (const candidate of paths) {
      const response = await testRequest()
        .post(candidate)
        .set("Content-Type", "application/json")
        .send(`{"large":"${"x".repeat(40_000)}`);
      expect(response.status, candidate).toBe(401);
      expect(response.headers["referrer-policy"]).toBe("no-referrer");
    }
    expect(await readDb()).toEqual(before);
  });

  it("sets private no-store and no-referrer headers on public and internal credential responses", async () => {
    const publicResponse = await publicGet(expectedCredential(), ``);
    const internalResponse = await internalShare();

    for (const response of [publicResponse, internalResponse]) {
      expect(response.headers["cache-control"]).toContain("no-store");
      expect(response.headers["cache-control"]).toContain("no-cache");
      expect(response.headers["referrer-policy"]).toBe("no-referrer");
    }
  });
});

describe("final-review page privacy configuration", () => {
  it("places the no-referrer meta first in head and configures private non-indexed Vercel delivery", () => {
    const html = fs.readFileSync(path.join(process.cwd(), "index.html"), "utf8");
    const head = html.match(/<head>([\s\S]*?)<\/head>/i)?.[1].trim();
    expect(head).toMatch(/^<meta\s+name=["']referrer["']\s+content=["']no-referrer["']\s*\/>/i);

    const config = JSON.parse(fs.readFileSync(path.join(process.cwd(), "vercel.json"), "utf8"));
    const routeHeaders = config.headers?.find((item: { source?: string }) => item.source === "/final-review/(.*)")?.headers;
    expect(Object.fromEntries(routeHeaders.map((item: { key: string; value: string }) => [item.key, item.value]))).toEqual({
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "private,no-store,max-age=0",
      "X-Robots-Tag": "noindex,nofollow,noarchive"
    });

    const envExample = fs.readFileSync(path.join(process.cwd(), ".env.example"), "utf8");
    const readme = fs.readFileSync(path.join(process.cwd(), "README.md"), "utf8");
    expect(envExample).toContain("FINAL_REVIEW_SOURCE_RATE_LIMIT_ID=final-review-source");
    expect(envExample).toContain("FINAL_REVIEW_CREDENTIAL_RATE_LIMIT_ID=final-review-source-credential");
    expect(readme).toContain("@vercel/firewall");
    expect(readme).toContain("final-review-source");
    expect(readme).toContain("final-review-source-credential");
    expect(readme).toContain("600");
    expect(readme).toContain("120");
    expect(readme).toContain("Publish");
    expect(readme).toContain("Task 10");
  });
});

describe("internal final-share lifecycle", () => {
  it("allows exact internal roles to read a current unique share while enforcing ownership, round, stage, and uniqueness", async () => {
    for (const roleHeaders of [designerHeaders, departmentHeaders, operationsHeaders, adminHeaders]) {
      const response = await internalShare(roleHeaders);
      expect(response.status).toBe(200);
      if (roleHeaders === designerHeaders) {
        expect(response.body).toMatchObject({
          signature: expectedSignature(),
          relativeUrl: `/final-review/stable-public-id#${expectedSignature()}`
        });
      } else {
        expect(response.body).not.toHaveProperty("credential");
        expect(response.body).not.toHaveProperty("signature");
        expect(response.body).not.toHaveProperty("relativeUrl");
      }
    }
    expect((await internalShare(otherDesignerHeaders)).status).toBe(403);

    const staleRound = await testRequest()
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
    expect(response.body).toEqual({
      share: expect.objectContaining({ id: "share-current", publicId: "stable-public-id", status: "paused" })
    });
    expect(response.body).not.toHaveProperty("signature");
    expect(response.body).not.toHaveProperty("relativeUrl");
  });

  it("regenerates a random seven-day share, revokes the old link, and can revoke the replacement", async () => {
    const oldCredential = await credential();
    const regenerated = await testRequest()
      .post("/api/reviews/final-task/final-share/regenerate")
      .set(designerHeaders)
      .send({ submissionRound: 2 });

    expect(regenerated.status).toBe(200);
    expect(regenerated.body.share.publicId).not.toBe("stable-public-id");
    expect(regenerated.body.share.expiresAt).toBe(EXPIRES_AT);
    const regeneratedCredential = responseCredential(regenerated.body);
    expect(regeneratedCredential).not.toBe(oldCredential);
    expect(await publicGet(oldCredential, ``)).toMatchObject({ status: 410 });
    expect(await publicGet(regeneratedCredential, ``)).toMatchObject({ status: 200 });

    const revoked = await testRequest()
      .post("/api/reviews/final-task/final-share/revoke")
      .set(designerHeaders)
      .send({ submissionRound: 2 });
    expect(revoked.status).toBe(200);
    expect(revoked.body.share).toMatchObject({ status: "revoked", publicId: regenerated.body.share.publicId });
    expect(await publicGet(regeneratedCredential, ``)).toMatchObject({ status: 410 });

    const db = await readDb();
    expect(db.finalReviewShares).toHaveLength(2);
    expect(db.finalReviewShares.map((share) => share.status)).toEqual(["revoked", "revoked"]);
  });

  it("keeps a recycled project's old public credential revoked after restore until an authorized designer explicitly regenerates a new link", async () => {
    const oldCredential = expectedCredential();
    await createTrustedAccount({
      id: "Hale",
      displayName: "Hale",
      role: "设计师",
      active: true,
      accessCodeHash: await hashAccessCode("test-only-access-code"),
      legacyAliases: [],
      createdById: "test-bootstrap"
    });
    const access = await testRequest().post("/api/access").send({ accountId: "Hale", accessCode: "test-only-access-code" });
    expect(access.status).toBe(200);
    const trustedDesigner = { Authorization: `Bearer ${access.body.session.token}` };

    const recycled = await testRequest()
      .post("/api/reviews/final-task/recycle")
      .set(trustedDesigner)
      .send({ reason: "Remove stale final review", expectedUpdatedAt: NOW });
    expect(recycled.status).toBe(200);
    const restored = await testRequest()
      .post("/api/recycle-bin/final-task/restore")
      .set(trustedDesigner)
      .send({ expectedUpdatedAt: recycled.body.updatedAt });
    expect(restored).toMatchObject({ status: 200, body: { status: "final_review", requiresNewFinalShare: true } });

    expect((await publicGet(oldCredential, ``)).status).toBe(410);
    const regenerated = await testRequest()
      .post("/api/reviews/final-task/final-share/regenerate")
      .set(trustedDesigner)
      .send({ submissionRound: 2 });
    expect(regenerated.status).toBe(200);
    const newCredential = responseCredential(regenerated.body);
    expect(newCredential).not.toBe(oldCredential);
    expect((await publicGet(newCredential, ``)).status).toBe(200);
    expect((await readDb()).finalReviewShares).toEqual(expect.arrayContaining([
      expect.objectContaining({ publicId: "stable-public-id", status: "revoked" }),
      expect.objectContaining({ publicId: regenerated.body.share.publicId, status: "active" })
    ]));
  });

  it("refuses regeneration while the current link has annotation drafts so must-fix work cannot be bypassed", async () => {
    const linkCredential = await credential();
    await claim(linkCredential);
    await addAnnotation(linkCredential, { kind: "must_fix", comment: "This must be resolved." });
    const before = structuredClone(await readDb());

    const response = await testRequest()
      .post("/api/reviews/final-task/final-share/regenerate")
      .set(designerHeaders)
      .send({ submissionRound: 2 });

    expect(response.status).toBe(409);
    expect(await readDb()).toEqual(before);
  });

  it("persists only elapsed-link expiry when regeneration is rejected by an existing draft", async () => {
    const linkCredential = await credential();
    await claim(linkCredential);
    await addAnnotation(linkCredential, { kind: "must_fix", comment: "Keep the blocking draft." });
    vi.setSystemTime(new Date("2026-08-19T10:00:00.000Z"));

    const response = await testRequest()
      .post("/api/reviews/final-task/final-share/regenerate")
      .set(designerHeaders)
      .send({ submissionRound: 2 });
    const db = await readDb();

    expect(response.status).toBe(409);
    expect(db.finalReviewShares).toEqual([
      expect.objectContaining({ id: "share-current", status: "expired", completedAt: "2026-08-19T10:00:00.000Z" })
    ]);
    expect(db.finalReviewAnnotations).toEqual([
      expect.objectContaining({ kind: "must_fix", draft: true, status: "active" })
    ]);
    expect(db.logs.some((item) => item.action === "重新生成终审分享")).toBe(false);
  });

  it("allows only the owning designer to manage active or expired final-review shares", async () => {
    const roleCases = [
      { name: "owner designer", headers: designerHeaders, expected: 200 },
      { name: "department", headers: departmentHeaders, expected: 403 },
      { name: "operations", headers: operationsHeaders, expected: 403 },
      { name: "administrator", headers: adminHeaders, expected: 403 },
      { name: "other designer", headers: otherDesignerHeaders, expected: 403 },
      { name: "no session", headers: undefined, expected: 401 }
    ];
    const operations = [
      { action: "regenerate", seed: {} },
      { action: "renew", seed: { shareStatus: "expired" as const }, reason: "Resume the original expired review." },
      { action: "revoke", seed: {}, reason: "Retire the active review link." }
    ];

    for (const operation of operations) {
      for (const roleCase of roleCases) {
        await seedFinalReview(operation.seed);
        const before = structuredClone(await readDb());
        const response = await testRequest()
          .post(`/api/reviews/final-task/final-share/${operation.action}`)
          .set(roleCase.headers ?? {})
          .send({ submissionRound: 2, ...(operation.reason ? { reason: operation.reason } : {}) });

        expect(response.status, `${operation.action}: ${roleCase.name}`).toBe(roleCase.expected);
        if (roleCase.expected !== 200) expect(await readDb()).toEqual(before);
      }
    }
  });

  it("renews only an expired target and rejects every non-expired share state without data or audit changes", async () => {
    const rejectedStates = ["active", "approved", "revoked", "revision_requested"] as const;
    for (const shareStatus of rejectedStates) {
      await seedFinalReview({ shareStatus });
      const before = structuredClone(await readDb());
      const response = await testRequest()
        .post("/api/reviews/final-task/final-share/renew")
        .set(designerHeaders)
        .send({ submissionRound: 2, reason: `Do not renew ${shareStatus}.` });

      expect(response.status, shareStatus).toBe(409);
      expect(await readDb()).toEqual(before);
    }

    await seedFinalReview({ status: "operation_review", shareStatus: "paused" });
    await mutateDb((db) => {
      db.reviewReturns.push({
        id: "paused-renew-return",
        taskId: "final-task",
        submissionRound: 2,
        kind: "review_supplement",
        fromStage: "final_review",
        targetStage: "operation_review",
        resumeStage: "final_review",
        reason: "Waiting for operations.",
        status: "open",
        actorName: "Fiona",
        actorRole: "终审人员",
        finalReviewShareId: "share-current",
        createdAt: NOW
      });
    });
    const pausedBefore = structuredClone(await readDb());
    const paused = await testRequest()
      .post("/api/reviews/final-task/final-share/renew")
      .set(designerHeaders)
      .send({ submissionRound: 2, reason: "Paused links cannot be renewed." });
    expect(paused.status).toBe(409);
    expect(await readDb()).toEqual(pausedBefore);
  });

  it("requires a second renew request after reconciling an elapsed active share to expired", async () => {
    vi.setSystemTime(new Date("2026-08-19T10:15:00.000Z"));

    const first = await testRequest()
      .post("/api/reviews/final-task/final-share/renew")
      .set(designerHeaders)
      .send({ submissionRound: 2, reason: "Resume after the stored active link is reconciled." });
    let db = await readDb();

    expect(first.status).toBe(409);
    expect(db.finalReviewShares).toEqual([
      expect.objectContaining({
        id: "share-current",
        status: "expired",
        completedAt: "2026-08-19T10:15:00.000Z"
      })
    ]);
    expect(db.logs.some((item) => item.action.includes("续期同一终审分享"))).toBe(false);

    const second = await testRequest()
      .post("/api/reviews/final-task/final-share/renew")
      .set(designerHeaders)
      .send({ submissionRound: 2, reason: "Resume after the stored active link is reconciled." });
    db = await readDb();

    expect(second.status).toBe(200);
    expect(db.finalReviewShares).toEqual([
      expect.objectContaining({ id: "share-current", status: "active", expiresAt: "2026-08-26T10:15:00.000Z" })
    ]);
    expect(db.logs.filter((item) => item.action.includes("续期同一终审分享"))).toHaveLength(1);
  });

  it("keeps elapsed expiry but no renewal or audit when multiple expired targets conflict", async () => {
    await mutateDb((db) => {
      db.finalReviewShares.push({
        id: "older-expired-share",
        taskId: "final-task",
        submissionRound: 2,
        publicId: "older-expired-public-id",
        status: "expired",
        createdAt: "2026-08-01T10:00:00.000Z",
        expiresAt: "2026-08-08T10:00:00.000Z",
        completedAt: "2026-08-08T10:00:00.000Z"
      });
    });
    vi.setSystemTime(new Date("2026-08-19T10:30:00.000Z"));

    const response = await testRequest()
      .post("/api/reviews/final-task/final-share/renew")
      .set(designerHeaders)
      .send({ submissionRound: 2, reason: "This round is ambiguous." });
    const db = await readDb();

    expect(response.status).toBe(409);
    expect(db.finalReviewShares.map((share) => share.status)).toEqual(["expired", "expired"]);
    expect(db.finalReviewShares[0]).toMatchObject({ completedAt: "2026-08-19T10:30:00.000Z" });
    expect(db.logs.some((item) => item.action.includes("续期同一终审分享"))).toBe(false);
  });

  it("renews the same expired claimed link with a supplemental draft and lets the original reviewer submit it", async () => {
    const linkCredential = await credential();
    await claim(linkCredential);
    await addAnnotation(linkCredential, { comment: "Keep this supplemental draft across expiry." });
    vi.setSystemTime(new Date("2026-08-19T10:00:00.000Z"));
    expect((await publicGet(linkCredential, ``)).status).toBe(410);

    const renewed = await testRequest()
      .post("/api/reviews/final-task/final-share/renew")
      .set(designerHeaders)
      .send({ submissionRound: 2, reason: "The original final reviewer needs one more day to finish." });
    const renewedDb = await readDb();

    expect(renewed.status).toBe(200);
    expect(renewed.body).toMatchObject({
      signature: expectedSignature(),
      relativeUrl: `/final-review/stable-public-id#${expectedSignature()}`,
      share: {
        id: "share-current",
        publicId: "stable-public-id",
        status: "active",
        reviewerName: "Fiona",
        claimedAt: "2026-08-11T10:00:00.000Z",
        expiresAt: "2026-08-26T10:00:00.000Z"
      }
    });
    expect(renewedDb.finalReviewAnnotations[0]).toMatchObject({
      kind: "supplemental",
      draft: true,
      comment: "Keep this supplemental draft across expiry."
    });
    expect(renewedDb.logs[0].action).toContain("The original final reviewer needs one more day to finish.");
    expect((await publicGet(linkCredential, ``)).status).toBe(200);

    const submitted = await publicPost(linkCredential, `/submit-feedback`)
      .send({ reviewerName: "Fiona" });
    expect(submitted.status).toBe(200);
    expect(submitted.body).toMatchObject({ outcome: "supplemental_submitted" });
  });

  it("renews the same expired claimed link with a must-fix draft and preserves the design-return path", async () => {
    const linkCredential = await credential();
    await claim(linkCredential);
    await addAnnotation(linkCredential, { kind: "must_fix", comment: "This blocking draft must survive expiry." });
    vi.setSystemTime(new Date("2026-08-19T11:00:00.000Z"));
    expect((await publicGet(linkCredential, ``)).status).toBe(410);

    const renewed = await testRequest()
      .post("/api/reviews/final-task/final-share/renew")
      .set(designerHeaders)
      .send({ submissionRound: 2, reason: "Continue the same blocking review with the same reviewer." });
    expect(renewed.status).toBe(200);
    expect(responseCredential(renewed.body)).toBe(linkCredential);
    expect((await readDb()).finalReviewAnnotations[0]).toMatchObject({ kind: "must_fix", draft: true });

    const returned = await publicPost(linkCredential, `/submit-feedback`)
      .send({ reviewerName: "Fiona", reason: "The blocking draft is confirmed." });
    const db = await readDb();
    expect(returned.status).toBe(200);
    expect(returned.body).toMatchObject({ outcome: "revision_requested" });
    expect(db.tasks[0].status).toBe("needs_revision");
    expect(db.reviewReturns.filter((item) => item.submissionRound === 2)).toHaveLength(1);
  });

  it("renews the unique expired draft-owning link even when older expired history exists", async () => {
    const linkCredential = await credential();
    await claim(linkCredential);
    await addAnnotation(linkCredential, { comment: "The current draft owner must be selected." });
    await mutateDb((db) => {
      db.finalReviewShares.unshift({
        id: "older-expired-share",
        taskId: "final-task",
        submissionRound: 2,
        publicId: "older-expired-public-id",
        status: "expired",
        createdAt: "2026-08-01T10:00:00.000Z",
        expiresAt: "2026-08-08T10:00:00.000Z",
        completedAt: "2026-08-08T10:00:00.000Z"
      });
    });
    vi.setSystemTime(new Date("2026-08-19T11:30:00.000Z"));
    expect((await publicGet(linkCredential, ``)).status).toBe(410);

    const renewed = await testRequest()
      .post("/api/reviews/final-task/final-share/renew")
      .set(designerHeaders)
      .send({ submissionRound: 2, reason: "Resume the only link that owns a current draft." });
    const db = await readDb();

    expect(renewed.status).toBe(200);
    expect(responseCredential(renewed.body)).toBe(linkCredential);
    expect(db.finalReviewShares.map((share) => share.status)).toEqual(["expired", "active"]);
    expect(db.finalReviewAnnotations).toEqual([expect.objectContaining({ shareId: "share-current", draft: true })]);
  });

  it("allows an authorized emergency revoke with drafts, preserves them as cancelled history, and unblocks a new link", async () => {
    const linkCredential = await credential();
    await claim(linkCredential);
    await addAnnotation(linkCredential, { comment: "Supplemental abandoned draft" });
    await addAnnotation(linkCredential, { kind: "must_fix", comment: "Must-fix abandoned draft" });
    vi.setSystemTime(new Date("2026-08-19T12:00:00.000Z"));
    expect((await publicGet(linkCredential, ``)).status).toBe(410);

    const revoked = await testRequest()
      .post("/api/reviews/final-task/final-share/revoke")
      .set(designerHeaders)
      .send({ submissionRound: 2, reason: "The link was exposed and must be replaced immediately." });
    let db = await readDb();

    expect(revoked.status).toBe(200);
    expect(revoked.body).toMatchObject({ share: { status: "revoked" }, cancelledDraftCount: 2 });
    expect(db.finalReviewAnnotations).toHaveLength(2);
    for (const annotation of db.finalReviewAnnotations) {
      expect(annotation).toMatchObject({
        status: "cancelled",
        draft: false,
        cancelledAt: "2026-08-19T12:00:00.000Z",
        cancelledReason: "The link was exposed and must be replaced immediately.",
        cancelledByName: "Hale",
        cancelledByRole: "设计师"
      });
      expect(annotation.submittedAt).toBeUndefined();
    }
    expect(db.logs[0].action).toContain("The link was exposed and must be replaced immediately.");
    expect(db.logs[0].action).toContain("2");
    expect((await publicGet(linkCredential, ``)).status).toBe(410);

    const regenerated = await testRequest()
      .post("/api/reviews/final-task/final-share/regenerate")
      .set(designerHeaders)
      .send({ submissionRound: 2 });
    expect(regenerated.status).toBe(200);
    const newCredential = responseCredential(regenerated.body);
    const newPayload = await publicGet(newCredential, ``);
    expect(newPayload.body.finalAnnotations).toEqual([]);
    await claim(newCredential);
    const approved = await publicPost(newCredential, `/approve`)
      .send({ reviewerName: "Fiona" });
    db = await readDb();
    expect(approved.status).toBe(200);
    expect(db.tasks[0].status).toBe("archived");
    expect(db.finalReviewAnnotations).toHaveLength(2);
  });

  it("emergency-revokes every duplicated live share and preserves all drafts as cancelled history", async () => {
    await seedFinalReview({ duplicateLiveShare: true });
    await mutateDb((db) => {
      const liveShares = [...db.finalReviewShares];
      db.finalReviewShares.push({
        id: "expired-without-drafts",
        taskId: "final-task",
        submissionRound: 2,
        publicId: "expired-without-drafts-public-id",
        status: "expired",
        createdAt: "2026-08-01T10:00:00.000Z",
        expiresAt: "2026-08-08T10:00:00.000Z"
      });
      for (const [index, share] of liveShares.entries()) {
        db.finalReviewAnnotations.push({
          id: `duplicate-live-draft-${index}`,
          shareId: share.id,
          taskId: "final-task",
          frameId: "frame-current",
          submissionRound: 2,
          kind: index === 0 ? "supplemental" : "must_fix",
          annotation: { type: "point", xPercent: 20 + index, yPercent: 30, source: "manual" },
          comment: `Preserve duplicate live draft ${index}`,
          reviewerName: "Fiona",
          status: "active",
          draft: true,
          createdAt: NOW
        });
      }
    });

    const revoked = await testRequest()
      .post("/api/reviews/final-task/final-share/revoke")
      .set(designerHeaders)
      .send({ submissionRound: 2, reason: "Emergency recovery from duplicate live links." });
    const db = await readDb();

    expect(revoked.status).toBe(200);
    expect(revoked.body).toMatchObject({ cancelledDraftCount: 2, retiredShareCount: 3 });
    expect(db.finalReviewShares.map((share) => share.status)).toEqual(["revoked", "revoked", "revoked"]);
    expect(db.finalReviewAnnotations).toEqual([
      expect.objectContaining({ status: "cancelled", draft: false, cancelledReason: "Emergency recovery from duplicate live links." }),
      expect.objectContaining({ status: "cancelled", draft: false, cancelledReason: "Emergency recovery from duplicate live links." })
    ]);
    expect(db.logs[0].action).toContain("3 条终审分享");
    expect((await testRequest()
      .post("/api/reviews/final-task/final-share/regenerate")
      .set(designerHeaders)
      .send({ submissionRound: 2 })).status).toBe(200);
  });

  it("emergency-revokes every expired draft-owning share so abnormal history cannot deadlock the round", async () => {
    await mutateDb((db) => {
      db.finalReviewShares[0].status = "expired";
      db.finalReviewShares.push({
        id: "second-expired-draft-share",
        taskId: "final-task",
        submissionRound: 2,
        publicId: "second-expired-public-id",
        status: "expired",
        createdAt: "2026-08-10T09:00:00.000Z",
        expiresAt: "2026-08-10T09:30:00.000Z"
      });
      for (const [index, share] of db.finalReviewShares.entries()) {
        db.finalReviewAnnotations.push({
          id: `expired-draft-${index}`,
          shareId: share.id,
          taskId: "final-task",
          frameId: "frame-current",
          submissionRound: 2,
          kind: "must_fix",
          annotation: { type: "point", xPercent: 25 + index, yPercent: 35, source: "manual" },
          comment: `Preserve expired draft ${index}`,
          reviewerName: "Fiona",
          status: "active",
          draft: true,
          createdAt: NOW
        });
      }
    });

    const revoked = await testRequest()
      .post("/api/reviews/final-task/final-share/revoke")
      .set(designerHeaders)
      .send({ submissionRound: 2, reason: "Cancel every abandoned expired draft." });
    const db = await readDb();

    expect(revoked.status).toBe(200);
    expect(revoked.body).toMatchObject({ cancelledDraftCount: 2, retiredShareCount: 2 });
    expect(db.finalReviewShares.map((share) => share.status)).toEqual(["revoked", "revoked"]);
    expect(db.finalReviewAnnotations.every((annotation) => annotation.status === "cancelled" && !annotation.draft)).toBe(true);
    expect((await testRequest()
      .post("/api/reviews/final-task/final-share/regenerate")
      .set(designerHeaders)
      .send({ submissionRound: 2 })).status).toBe(200);
  });

  it("revokes a valid paused operations-supplement share and resolves the linked return", async () => {
    await seedFinalReview({ status: "operation_review", shareStatus: "paused", reviewerName: "Fiona" });
    await mutateDb((db) => {
      db.reviewReturns.push({
        id: "paused-return-to-cancel",
        taskId: "final-task",
        submissionRound: 2,
        kind: "review_supplement",
        fromStage: "final_review",
        targetStage: "operation_review",
        resumeStage: "final_review",
        reason: "Need operations evidence.",
        status: "open",
        actorName: "Fiona",
        actorRole: "终审人员",
        finalReviewShareId: "share-current",
        createdAt: NOW
      }, {
        id: "stale-unlinked-paused-return",
        taskId: "final-task",
        submissionRound: 2,
        kind: "review_supplement",
        fromStage: "final_review",
        targetStage: "operation_review",
        resumeStage: "final_review",
        reason: "Stale duplicate supplement.",
        status: "open",
        actorName: "Fiona",
        actorRole: "终审人员",
        finalReviewShareId: "missing-share",
        createdAt: NOW
      });
    });

    const revoked = await testRequest()
      .post("/api/reviews/final-task/final-share/revoke")
      .set(operationsHeaders)
      .send({ submissionRound: 2, reason: "The paused link was exposed; cancel the supplement request." });
    const db = await readDb();

    expect(revoked.status).toBe(200);
    expect(db.tasks[0]).toMatchObject({ status: "final_review", updatedAt: NOW });
    expect(db.finalReviewShares[0]).toMatchObject({ status: "revoked", completedAt: NOW });
    expect(db.reviewReturns).toEqual([
      expect.objectContaining({ status: "resolved", resolvedAt: NOW }),
      expect.objectContaining({ status: "resolved", resolvedAt: NOW })
    ]);
    expect(db.logs[0].action).toContain("结束 2 条运营补充");
    expect(db.logs[0].action).toContain("The paused link was exposed");
    expect((await testRequest()
      .post("/api/reviews/final-task/final-share/regenerate")
      .set(designerHeaders)
      .send({ submissionRound: 2 })).status).toBe(200);
  });

  it("allows only operations to cancel a paused linked supplement and leaves every rejected role unchanged", async () => {
    const roleCases = [
      { name: "operations", headers: operationsHeaders, expected: 200 },
      { name: "owner designer", headers: designerHeaders, expected: 403 },
      { name: "department", headers: departmentHeaders, expected: 403 },
      { name: "administrator", headers: adminHeaders, expected: 403 },
      { name: "other designer", headers: otherDesignerHeaders, expected: 403 },
      { name: "no session", headers: undefined, expected: 401 }
    ];

    for (const roleCase of roleCases) {
      await seedFinalReview({ status: "operation_review", shareStatus: "paused", reviewerName: "Fiona" });
      await mutateDb((db) => {
        db.reviewReturns.push({
          id: "paused-role-return",
          taskId: "final-task",
          submissionRound: 2,
          kind: "review_supplement",
          fromStage: "final_review",
          targetStage: "operation_review",
          resumeStage: "final_review",
          reason: "Need operations evidence.",
          status: "open",
          actorName: "Fiona",
          actorRole: "终审人员",
          finalReviewShareId: "share-current",
          createdAt: NOW
        });
      });
      const before = structuredClone(await readDb());
      const response = await testRequest()
        .post("/api/reviews/final-task/final-share/revoke")
        .set(roleCase.headers ?? {})
        .send({ submissionRound: 2, reason: "Cancel the paused supplement safely." });

      expect(response.status, roleCase.name).toBe(roleCase.expected);
      if (roleCase.expected !== 200) {
        expect(await readDb()).toEqual(before);
      } else {
        const db = await readDb();
        expect(db.tasks[0].status).toBe("final_review");
        expect(db.finalReviewShares[0].status).toBe("revoked");
        expect(db.reviewReturns[0].status).toBe("resolved");
      }
    }
  });

  it("persists only an unrelated elapsed expiry when anomalous paused cancellation is rejected", async () => {
    await seedFinalReview({ status: "operation_review", shareStatus: "paused", reviewerName: "Fiona" });
    await mutateDb((db) => {
      db.finalReviewShares.push({
        id: "elapsed-active-alongside-paused",
        taskId: "final-task",
        submissionRound: 2,
        publicId: "elapsed-active-public-id",
        status: "active",
        createdAt: "2026-08-01T10:00:00.000Z",
        expiresAt: "2026-08-08T10:00:00.000Z"
      });
      db.finalReviewAnnotations.push({
        id: "paused-draft-preserved-on-conflict",
        shareId: "share-current",
        taskId: "final-task",
        frameId: "frame-current",
        submissionRound: 2,
        kind: "supplemental",
        annotation: { type: "point", xPercent: 10, yPercent: 20, source: "manual" },
        comment: "Do not cancel this draft on an invalid paused state.",
        reviewerName: "Fiona",
        status: "active",
        draft: true,
        createdAt: NOW
      });
    });

    const response = await testRequest()
      .post("/api/reviews/final-task/final-share/revoke")
      .set(operationsHeaders)
      .send({ submissionRound: 2, reason: "Attempt anomalous paused recovery." });
    const db = await readDb();

    expect(response.status).toBe(409);
    expect(db.finalReviewShares).toEqual([
      expect.objectContaining({ id: "share-current", status: "paused" }),
      expect.objectContaining({ id: "elapsed-active-alongside-paused", status: "expired", completedAt: NOW })
    ]);
    expect(db.finalReviewAnnotations).toEqual([
      expect.objectContaining({ id: "paused-draft-preserved-on-conflict", draft: true, status: "active" })
    ]);
    expect(db.logs.some((item) => item.action.includes("停用"))).toBe(false);
  });

  it("keeps submitted current-round feedback visible after a safe link regeneration", async () => {
    const oldCredential = await credential();
    await claim(oldCredential);
    await addAnnotation(oldCredential, { comment: "Formal supplemental history" });
    await publicPost(oldCredential, `/submit-feedback`)
      .send({ reviewerName: "Fiona" });

    const regenerated = await testRequest()
      .post("/api/reviews/final-task/final-share/regenerate")
      .set(designerHeaders)
      .send({ submissionRound: 2 });
    const refreshed = await publicGet(responseCredential(regenerated.body), ``);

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

    const primaryRead = await publicGet(expectedCredential(), ``);
    const duplicateClaim = await publicPost(duplicateCredential, `/claim`)
      .send({ reviewerName: "Fiona" });

    expect(primaryRead.status).toBe(409);
    expect(duplicateClaim.status).toBe(409);
    expect(await readDb()).toEqual(before);
  });

  it("expires every elapsed active share before uniqueness checks and can recover by regeneration", async () => {
    await seedFinalReview({ duplicateLiveShare: true, expiresAt: "2026-08-11T09:59:59.000Z" });
    const duplicateCredential = expectedCredential("duplicate-public-id");

    const expiredPrimary = await publicGet(expectedCredential(), ``);
    expect(expiredPrimary.status).toBe(410);
    expect((await readDb()).finalReviewShares.map((share) => share.status)).toEqual(["expired", "active"]);
    expect((await publicGet(duplicateCredential, ``)).status).toBe(200);
    expect(responseCredential((await internalShare()).body)).toBe(duplicateCredential);

    await seedFinalReview({ duplicateLiveShare: true, expiresAt: "2026-08-11T09:59:59.000Z" });
    await mutateDb((db) => {
      db.finalReviewShares[1].expiresAt = "2026-08-11T09:59:58.000Z";
    });
    const allExpired = await internalShare();
    expect(allExpired.status).toBe(410);
    expect(allExpired.body).toMatchObject({ state: "expired" });
    expect((await readDb()).finalReviewShares.map((share) => share.status)).toEqual(["expired", "expired"]);

    const regenerated = await testRequest()
      .post("/api/reviews/final-task/final-share/regenerate")
      .set(designerHeaders)
      .send({ submissionRound: 2 });
    expect(regenerated.status).toBe(200);
    expect((await readDb()).finalReviewShares.map((share) => share.status)).toEqual(["expired", "expired", "active"]);
  });

  it("marks an expired link and returns safe 410, uses 423 while paused, and uses 409 for stale task state or round", async () => {
    await seedFinalReview({ expiresAt: "2026-08-11T09:59:59.000Z" });
    const expiredWrite = await publicPost(expectedCredential(), `/claim`)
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
    const expired = await publicGet(expectedCredential(), ``);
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
    const paused = await publicGet(expectedCredential(), ``);
    expect(paused.status).toBe(423);
    expect(paused.body).toMatchObject({ state: "paused" });
    expect(paused.body).not.toHaveProperty("project");

    await seedFinalReview({ status: "department_review" });
    expect(await publicGet(expectedCredential(), ``)).toMatchObject({ status: 409 });

    await seedFinalReview({ submissionRound: 3 });
    expect(await publicGet(expectedCredential(), ``)).toMatchObject({ status: 409 });
  });

  it("rejects a corrupted paused state unless task, round, and open supplement are linked to the same share", async () => {
    await seedFinalReview({ status: "operation_review", shareStatus: "paused" });
    const missingReturn = await publicGet(expectedCredential(), ``);
    expect(missingReturn.status).toBe(409);

    await seedFinalReview({ status: "operation_review", shareStatus: "paused", submissionRound: 3 });
    const staleRound = await publicGet(expectedCredential(), ``);
    expect(staleRound.status).toBe(409);

    await seedFinalReview({ status: "archived", shareStatus: "paused" });
    const completedTask = await publicGet(expectedCredential(), ``);
    expect(completedTask.status).toBe(410);
  });

  it("keeps a completed write conflict distinct from expiry even after the former expiry time", async () => {
    await seedFinalReview({
      shareStatus: "approved",
      reviewerName: "Fiona",
      expiresAt: "2026-08-11T09:59:59.000Z"
    });

    const response = await publicPost(expectedCredential(), `/approve`)
      .send({ reviewerName: "Fiona" });

    expect(response.status).toBe(409);
    expect(response.body.state).toBe("approved");
  });

  it("returns only current-version share-safe project evidence and never privileged or unrelated fields", async () => {
    const response = await publicGet(expectedCredential(), ``);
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

  it("keeps issue text while exposing only bound, explicitly reliable AI annotations", async () => {
    await mutateDb((db) => {
      db.issues = [
        currentIssue({ id: "ai-unbound", frameId: undefined, description: "Keep unbound AI text", annotationSuggestion: { type: "point", xPercent: 10, yPercent: 20, confidence: 0.95, source: "ai" } }),
        currentIssue({ id: "ai-no-confidence", description: "Keep no-confidence AI text", annotationSuggestion: { type: "point", xPercent: 20, yPercent: 30, source: "ai" } }),
        currentIssue({ id: "ai-trusted", description: "Keep trusted AI text", annotationSuggestion: { type: "point", xPercent: 30, yPercent: 40, confidence: 0.8, source: "ai" } }),
        currentIssue({ id: "ai-manual-source-no-confidence", origin: "ai", description: "Keep AI text without confidence", annotationSuggestion: { type: "point", xPercent: 40, yPercent: 50, source: "manual" } }),
        currentIssue({ id: "ai-manual-source-low-confidence", origin: "ai", description: "Keep low-confidence AI text", annotationSuggestion: { type: "point", xPercent: 45, yPercent: 55, confidence: 0.79, source: "manual" } }),
        currentIssue({ id: "ai-manual-source-trusted", origin: "ai", description: "Keep trusted manual-source AI text", annotationSuggestion: { type: "point", xPercent: 50, yPercent: 60, confidence: 0.8, source: "manual" } }),
        currentIssue({ id: "department-manual", origin: "department", description: "Keep manual department text", annotationSuggestion: { type: "point", xPercent: 55, yPercent: 65, source: "manual" } })
      ];
      db.finalReviewAnnotations.push({
        id: "final-manual",
        shareId: "share-current",
        taskId: "final-task",
        frameId: "frame-current",
        submissionRound: 2,
        kind: "supplemental",
        annotation: { type: "point", xPercent: 60, yPercent: 70, source: "manual" },
        comment: "Final annotation remains unchanged",
        reviewerName: "Fiona",
        status: "active",
        draft: true,
        createdAt: NOW
      });
    });

    const response = await publicGet(expectedCredential(), ``);
    const issues = response.body.effectiveIssues;

    expect(response.status).toBe(200);
    expect(issues.find((issue: any) => issue.id === "ai-unbound")).toMatchObject({ description: "Keep unbound AI text" });
    expect(issues.find((issue: any) => issue.id === "ai-unbound")).not.toHaveProperty("annotationSuggestion");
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
    expect(response.body.finalAnnotations).toEqual([
      expect.objectContaining({
        id: "final-manual",
        annotation: { type: "point", xPercent: 60, yPercent: 70, source: "manual" },
        comment: "Final annotation remains unchanged"
      })
    ]);
  });

  it("returns and renders a department-moderated AI annotation without trusting the same marker on an unmoderated base issue", async () => {
    await mutateDb((db) => {
      db.tasks.find((item) => item.id === "final-task")!.status = "department_review";
      db.issues = [
        currentIssue({
          id: "ai-department-corrected",
          title: "Department corrected position",
          annotationSuggestion: { type: "point", xPercent: 11, yPercent: 22, source: "manual" },
          annotationProvenance: "department_moderation"
        }) as any,
        currentIssue({
          id: "ai-unmoderated-forged",
          title: "Unmoderated historical position",
          annotationSuggestion: { type: "point", xPercent: 33, yPercent: 44, source: "manual" },
          annotationProvenance: "department_moderation"
        }) as any
      ];
      db.issueModerations = [];
    });
    const moderation = await testRequest()
      .post("/api/reviews/final-task/issues/ai-department-corrected/moderations")
      .set(departmentHeaders)
      .send({
        submissionRound: 2,
        action: "update",
        reason: "Department reviewer corrected the visual location",
        changes: { annotationSuggestion: { type: "point", xPercent: 61, yPercent: 72 } }
      });
    expect(moderation.status).toBe(201);
    await mutateDb((db) => {
      db.tasks.find((item) => item.id === "final-task")!.status = "final_review";
    });

    const response = await publicGet(expectedCredential(), ``);
    const moderatedIssue = response.body.effectiveIssues.find((item: any) => item.id === "ai-department-corrected");
    const unmoderatedIssue = response.body.effectiveIssues.find((item: any) => item.id === "ai-unmoderated-forged");
    const page = renderToStaticMarkup(createElement(ReviewWorkspace, {
      payload: response.body,
      selectedFrameId: "frame-current",
      setSelectedFrameId: () => undefined,
      draft: emptyDraft("frame-current"),
      setDraft: () => undefined,
      language: "zh",
      tr: (key: string) => key
    } as any));

    expect(response.status).toBe(200);
    expect(moderatedIssue).toMatchObject({
      origin: "ai",
      annotationProvenance: "department_moderation",
      annotationSuggestion: { type: "point", xPercent: 61, yPercent: 72, source: "manual" }
    });
    expect(unmoderatedIssue).not.toHaveProperty("annotationProvenance");
    expect(unmoderatedIssue).not.toHaveProperty("annotationSuggestion");
    expect(page).toContain('data-issue-id="ai-department-corrected"');
    expect(page).not.toContain('data-issue-id="ai-unmoderated-forged"');
  });

  it("deeply whitelists nested scores, issue annotations, moderation snapshots, and final annotations", async () => {
    await mutateDb((db) => {
      const task = db.tasks.find((item) => item.id === "final-task") as any;
      task.title = { credential: "project-title-secret" };
      task.contentType = { nested: { signature: "project-content-secret" } };
      task.submitterName = { rawAiResponse: "project-designer-secret" };
      const submission = db.submissions.find((item) => item.id === "submission-v2") as any;
      submission.createdAt = { taskId: "submission-time-secret" };
      const frame = db.frames.find((item) => item.id === "frame-current") as any;
      frame.frameName = { credential: "frame-name-secret" };
      frame.thumbnailUrl = { nested: { signature: "frame-image-secret" } };
      const result = db.results.find((item) => item.id === "result-current") as any;
      result.totalScore = { credential: "ai-score-secret" };
      result.conclusion = { rawAiResponse: "ai-conclusion-secret" };
      result.dimensionScores.brand_consistency = {
        score: 23,
        max_score: 25,
        comment: "Evidence",
        comment_i18n: { zh: "证据", en: "Evidence", credential: "score-i18n-secret" },
        deduction_items: ["Valid deduction", { credential: "score-array-secret" }],
        deduction_items_i18n: [{ zh: "有效扣分", en: "Valid deduction", signature: "score-localized-secret" }],
        credential: "score-secret",
        nested: { taskId: "score-task-secret" }
      };
      result.dimensionScores.credential = { score: 0, max_score: 0, comment: "unknown-dimension-secret" };
      const issue = db.issues.find((item) => item.id === "issue-current") as any;
      issue.annotationSuggestion.credential = "issue-annotation-secret";
      issue.annotationSuggestion.nested = { signature: "issue-nested-secret" };
      issue.i18n = {
        title: { zh: "标题", en: "Title", credential: "issue-i18n-secret" },
        credential: { rawAiResponse: "issue-i18n-raw-secret" }
      };
      const moderation = db.issueModerations.find((item) => item.id === "moderation-current") as any;
      moderation.before.annotationSuggestion = {
        type: "point",
        xPercent: 10,
        yPercent: 20,
        credential: "moderation-before-secret"
      };
      moderation.after.annotationSuggestion = {
        type: "rect",
        xPercent: 10,
        yPercent: 20,
        widthPercent: 30,
        heightPercent: 40,
        signature: "moderation-after-secret"
      };
      const operationReview = db.operationReviews.find((item) => item.id === "operation-current") as any;
      operationReview.comment = { credential: "operation-comment-secret" };
      const priorSubmission = db.submissions.find((item) => item.id === "submission-v1") as any;
      priorSubmission.createdAt = { shareId: "history-submitted-secret" };
      const priorResult = db.results.find((item) => item.id === "result-history") as any;
      priorResult.conclusion = { signature: "history-conclusion-secret" };
      const share = db.finalReviewShares.find((item) => item.id === "share-current") as any;
      share.firstOpenedAt = { credential: "share-opened-secret" };
      share.reviewerName = { signature: "share-reviewer-secret" };
      db.directorDecisions.push({
        id: "injected-decision",
        taskId: "final-task",
        submissionRound: 2,
        reviewerName: { credential: "decision-reviewer-secret" },
        decision: "通过",
        reason: { rawAiResponse: "decision-reason-secret" },
        createdAt: NOW
      } as any);
      db.finalReviewAnnotations.push({
        id: "injected-final-annotation",
        shareId: "share-current",
        taskId: "final-task",
        frameId: "frame-current",
        submissionRound: 2,
        kind: "supplemental",
        annotation: {
          type: "point",
          xPercent: 12,
          yPercent: 34,
          source: "manual",
          credential: "final-annotation-secret",
          nested: { shareId: "final-share-secret" }
        },
        comment: "Safe final comment",
        reviewerName: "Fiona",
        status: "active",
        draft: true,
        createdAt: NOW
      } as any);
    });

    const response = await publicGet(expectedCredential(), ``);
    const serialized = JSON.stringify(response.body);
    const nestedKeys = collectNestedKeys(response.body);

    expect(response.status).toBe(200);
    expect(response.body.aiEvidence.dimensionScores.brand_consistency).toEqual({
      score: 23,
      max_score: 25,
      comment: "Evidence",
      comment_i18n: { zh: "证据", en: "Evidence" },
      deduction_items: ["Valid deduction"],
      deduction_items_i18n: [{ zh: "有效扣分", en: "Valid deduction" }]
    });
    expect(response.body.finalAnnotations[0].annotation).toEqual({
      type: "point",
      xPercent: 12,
      yPercent: 34,
      source: "manual"
    });
    for (const forbiddenKey of ["credential", "signature", "taskId", "shareId", "rawAiResponse", "nested"]) {
      expect(nestedKeys).not.toContain(forbiddenKey);
    }
    for (const forbiddenValue of [
      "score-secret",
      "score-i18n-secret",
      "score-array-secret",
      "score-localized-secret",
      "score-task-secret",
      "unknown-dimension-secret",
      "issue-annotation-secret",
      "issue-nested-secret",
      "issue-i18n-secret",
      "issue-i18n-raw-secret",
      "moderation-before-secret",
      "moderation-after-secret",
      "final-annotation-secret",
      "final-share-secret",
      "project-title-secret",
      "project-content-secret",
      "project-designer-secret",
      "submission-time-secret",
      "frame-name-secret",
      "frame-image-secret",
      "ai-score-secret",
      "ai-conclusion-secret",
      "operation-comment-secret",
      "history-submitted-secret",
      "history-conclusion-secret",
      "share-opened-secret",
      "share-reviewer-secret",
      "decision-reviewer-secret",
      "decision-reason-secret"
    ]) {
      expect(serialized).not.toContain(forbiddenValue);
    }
  });

  it("deeply whitelists terminal public error summaries from anomalous stored share fields", async () => {
    await seedFinalReview({ shareStatus: "approved" });
    await mutateDb((db) => {
      const share = db.finalReviewShares[0] as any;
      share.outcome = { credential: "terminal-outcome-secret" };
      share.completedAt = { rawAiResponse: "terminal-completed-secret" };
    });

    const response = await publicGet(expectedCredential(), ``);
    const serialized = JSON.stringify(response.body);

    expect(response.status).toBe(410);
    expect(response.body).toEqual({ error: "本次终审已经完成", state: "approved" });
    expect(collectNestedKeys(response.body)).not.toContain("credential");
    expect(collectNestedKeys(response.body)).not.toContain("rawAiResponse");
    expect(serialized).not.toContain("terminal-outcome-secret");
    expect(serialized).not.toContain("terminal-completed-secret");
  });

  it("does not treat truthy non-timestamp submission fields as formal feedback", async () => {
    await mutateDb((db) => {
      db.finalReviewShares.push({
        id: "retired-malformed-share",
        taskId: "final-task",
        submissionRound: 2,
        publicId: "retired-malformed-public-id",
        status: "revoked",
        createdAt: NOW,
        expiresAt: EXPIRES_AT
      });
      const invalidSubmittedValues = [
        { credential: "malformed-object" },
        "0",
        "1",
        "2026",
        "08/11/2026",
        "2026-08-11junk"
      ];
      for (const [index, submittedAt] of invalidSubmittedValues.entries()) {
        db.finalReviewAnnotations.push({
          id: `malformed-submission-${index}`,
          shareId: index === 0 ? "share-current" : "retired-malformed-share",
          taskId: "final-task",
          frameId: "frame-current",
          submissionRound: 2,
          kind: "supplemental",
          annotation: { type: "point", xPercent: 20, yPercent: 30, source: "manual" },
          comment: `Malformed submission secret ${index}`,
          reviewerName: "Fiona",
          status: "active",
          draft: false,
          createdAt: NOW,
          submittedAt
        } as any);
      }
    });

    const payload = await publicGet(expectedCredential(), ``);
    expect(payload.status).toBe(200);
    expect(payload.body.finalAnnotations).toEqual([]);
    expect(JSON.stringify(payload.body)).not.toContain("Malformed submission secret");
    const internalDetail = await testRequest().get("/api/reviews/final-task").set(designerHeaders);
    expect(internalDetail.body.finalReviewAnnotations).toEqual([]);

    await claim(expectedCredential());
    const submit = await publicPost(expectedCredential(), `/submit-feedback`)
      .send({ reviewerName: "Fiona" });
    expect(submit.status).toBe(400);
    expect(submit.body).toEqual({ error: "没有待提交的终审反馈" });
  });

  it("records first-open only after a valid active read", async () => {
    await publicGet(`stable-public-id.${"a".repeat(43)}`);
    expect((await readDb()).finalReviewShares[0].firstOpenedAt).toBeUndefined();

    await publicGet(expectedCredential(), ``);
    const firstOpenedAt = (await readDb()).finalReviewShares[0].firstOpenedAt;
    await publicGet(expectedCredential(), ``);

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

    const response = await publicGet(expectedCredential(), ``);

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

    const publicDraft = await publicGet(linkCredential, ``);
    const internalBeforeSubmit = await testRequest()
      .get("/api/reviews/final-task?round=2")
      .set(designerHeaders);
    expect(publicDraft.body.finalAnnotations).toEqual([
      expect.objectContaining({ comment: "Private draft until submit", draft: true })
    ]);
    expect(internalBeforeSubmit.body.finalReviewAnnotations).toEqual([]);

    await publicPost(linkCredential, `/submit-feedback`)
      .send({ reviewerName: "Fiona" });
    const internalAfterSubmit = await testRequest()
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
    const feedback = await publicPost(linkCredential, `/submit-feedback`)
      .send({ reviewerName: "Fiona" });

    await seedFinalReview();
    linkCredential = await credential();
    await claim(linkCredential);
    const supplement = await publicPost(linkCredential, `/request-operations-supplement`)
      .send({ reviewerName: "Fiona", reason: "Please add channel context." });

    await seedFinalReview();
    linkCredential = await credential();
    await claim(linkCredential);
    const approval = await publicPost(linkCredential, `/approve`)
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

    const missingReason = await publicPatch(linkCredential, `/annotations/${annotationId}`)
      .send({ reviewerName: "Fiona", kind: "supplemental" });
    const reclassified = await publicPatch(linkCredential, `/annotations/${annotationId}`)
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

    await publicPost(linkCredential, `/submit-feedback`)
      .send({ reviewerName: "Fiona" });
    const afterSubmit = await publicPatch(linkCredential, `/annotations/${annotationId}`)
      .send({ reviewerName: "Fiona", comment: "Late edit" });
    expect(afterSubmit.status).toBe(409);
  });

  it("keeps reverse draft classification and reclassification audit fields consistent", async () => {
    const linkCredential = await credential();
    await claim(linkCredential);
    const created = await addAnnotation(linkCredential, { kind: "must_fix", comment: "Blocking issue" });
    const annotationId = created.body.annotation.id;
    await publicPatch(linkCredential, `/annotations/${annotationId}`)
      .send({
        reviewerName: "Fiona",
        kind: "supplemental",
        reclassificationReason: "Evidence makes this non-blocking."
      });
    const beforeInvalidReason = structuredClone(await readDb());

    const invalidReason = await publicPatch(linkCredential, `/annotations/${annotationId}`)
      .send({ reviewerName: "Fiona", kind: "supplemental", reclassificationReason: "Duplicate reason" });
    expect(invalidReason.status).toBe(400);
    expect(await readDb()).toEqual(beforeInvalidReason);

    const restored = await publicPatch(linkCredential, `/annotations/${annotationId}`)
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

    const submitted = await publicPost(linkCredential, `/submit-feedback`)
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

    const missingReason = await publicPost(linkCredential, `/submit-feedback`)
      .send({ reviewerName: "Fiona" });
    expect(missingReason.status).toBe(400);
    expect(await readDb()).toEqual(beforeMissingReason);

    const returned = await publicPost(linkCredential, `/submit-feedback`)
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
    const internalDetail = await testRequest()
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
    expect(await publicGet(linkCredential, ``)).toMatchObject({ status: 410 });
  });

  it("requests an operations supplement only with a reason and no drafts, then resumes the identical URL for seven new days", async () => {
    const linkCredential = await credential();
    await claim(linkCredential);
    await addAnnotation(linkCredential);
    const beforeDraftConflict = structuredClone(await readDb());

    const blocked = await publicPost(linkCredential, `/request-operations-supplement`)
      .send({ reviewerName: "Fiona", reason: "Please add channel evidence." });
    expect(blocked.status).toBe(409);
    expect(await readDb()).toEqual(beforeDraftConflict);

    await publicPost(linkCredential, `/submit-feedback`)
      .send({ reviewerName: "Fiona" });
    const requested = await publicPost(linkCredential, `/request-operations-supplement`)
      .send({ reviewerName: "Fiona", reason: "Please add channel evidence." });

    expect(requested.status).toBe(200);
    expect(requested.body).toMatchObject({
      state: "paused",
      task: { status: "operation_review" },
      request: { reason: "Please add channel evidence.", status: "open" },
      share: { status: "paused" }
    });
    expect(await publicGet(linkCredential, ``)).toMatchObject({ status: 423 });

    vi.setSystemTime(new Date("2026-08-12T12:00:00.000Z"));
    const completed = await testRequest()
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
    expect(await publicGet(linkCredential, ``)).toMatchObject({ status: 200 });
  });

  it("blocks approval on effective internal or final must-fix records and approves with supplemental drafts atomically", async () => {
    await seedFinalReview({ mustFix: true });
    let linkCredential = await credential();
    await claim(linkCredential);
    const internalBlockedBefore = structuredClone(await readDb());
    const internalBlocked = await publicPost(linkCredential, `/approve`)
      .send({ reviewerName: "Fiona" });
    expect(internalBlocked.status).toBe(409);
    expect(await readDb()).toEqual(internalBlockedBefore);

    await seedFinalReview();
    linkCredential = await credential();
    await claim(linkCredential);
    await addAnnotation(linkCredential, { kind: "must_fix", comment: "Blocking final issue" });
    const finalBlocked = await publicPost(linkCredential, `/approve`)
      .send({ reviewerName: "Fiona" });
    expect(finalBlocked.status).toBe(409);

    await seedFinalReview();
    linkCredential = await credential();
    await claim(linkCredential);
    await addAnnotation(linkCredential, { kind: "supplemental" });
    const approved = await publicPost(linkCredential, `/approve`)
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
    const terminal = await publicGet(linkCredential, ``);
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

    const response = await publicPost(linkCredential, `/approve`)
      .send({ reviewerName: "Fiona" });

    expect(response.status).toBe(409);
    expect(await readDb()).toEqual(before);
  });

  it("serializes two concurrent public supplemental submissions so only one becomes formal", async () => {
    const linkCredential = await credential();
    await claim(linkCredential);
    await addAnnotation(linkCredential, { comment: "Submit exactly once" });

    const submissions = await Promise.all([
      publicPost(linkCredential, `/submit-feedback`).send({ reviewerName: "Fiona" }),
      publicPost(linkCredential, `/submit-feedback`).send({ reviewerName: "Fiona" })
    ]);
    const db = await readDb() as any;

    expect(submissions.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(db.tasks[0].status).toBe("final_review");
    expect(db.finalReviewShares[0].status).toBe("active");
    expect(db.finalReviewAnnotations).toEqual([expect.objectContaining({ draft: false, submittedAt: NOW })]);
    expect(db.reviewReturns.filter((item: any) => item.submissionRound === 2)).toHaveLength(0);
    expect(db.directorDecisions.filter((item: any) => item.submissionRound === 2)).toHaveLength(0);
    expect(db.logs.filter((item: any) => item.action === "提交终审补充意见")).toHaveLength(1);
  });

  it("serializes public approve against operations supplement in both initially-valid orders", async () => {
    let linkCredential = await credential();
    await claim(linkCredential);
    const approveFirst = await Promise.all([
      publicPost(linkCredential, `/approve`).send({ reviewerName: "Fiona" }),
      publicPost(linkCredential, `/request-operations-supplement`)
        .send({ reviewerName: "Fiona", reason: "Need channel confirmation" })
    ]);
    let db = await readDb() as any;
    expect(approveFirst.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(db.tasks[0].status).toBe("archived");
    expect(db.finalReviewShares[0].status).toBe("approved");
    expect(db.finalReviewAnnotations).toHaveLength(0);
    expect(db.reviewReturns.filter((item: any) => item.submissionRound === 2)).toHaveLength(0);
    expect(db.directorDecisions.filter((item: any) => item.submissionRound === 2)).toHaveLength(1);
    expect(db.logs.filter((item: any) => item.action === "终审通过并归档")).toHaveLength(1);
    expect(db.logs.filter((item: any) => item.action.includes("请求运营审核补充"))).toHaveLength(0);

    await seedFinalReview({ reviewerName: "Fiona" });
    linkCredential = await credential();
    const supplementFirst = await Promise.all([
      publicPost(linkCredential, `/request-operations-supplement`)
        .send({ reviewerName: "Fiona", reason: "Need channel confirmation" }),
      publicPost(linkCredential, `/approve`).send({ reviewerName: "Fiona" })
    ]);
    db = await readDb() as any;
    expect(supplementFirst.map((response) => response.status).sort()).toEqual([200, 423]);
    expect(db.tasks[0].status).toBe("operation_review");
    expect(db.finalReviewShares[0].status).toBe("paused");
    expect(db.finalReviewAnnotations).toHaveLength(0);
    expect(db.reviewReturns.filter((item: any) => item.submissionRound === 2)).toHaveLength(1);
    expect(db.directorDecisions.filter((item: any) => item.submissionRound === 2)).toHaveLength(0);
    expect(db.logs.filter((item: any) => item.action.includes("请求运营审核补充"))).toHaveLength(1);
    expect(db.logs.filter((item: any) => item.action === "终审通过并归档")).toHaveLength(0);
  });

  it("serializes public approve against must-fix draft creation in both initially-valid orders", async () => {
    let linkCredential = await credential();
    await claim(linkCredential);
    const createMustFix = () => publicPost(linkCredential, `/annotations`)
      .send({
        reviewerName: "Fiona",
        frameId: "frame-current",
        kind: "must_fix",
        annotation: { type: "point", xPercent: 42, yPercent: 56 },
        comment: "Concurrent blocking issue"
      });
    const approveFirst = await Promise.all([
      publicPost(linkCredential, `/approve`).send({ reviewerName: "Fiona" }),
      createMustFix()
    ]);
    let db = await readDb() as any;
    expect(approveFirst.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(db.tasks[0].status).toBe("archived");
    expect(db.finalReviewShares[0].status).toBe("approved");
    expect(db.finalReviewAnnotations).toHaveLength(0);
    expect(db.reviewReturns.filter((item: any) => item.submissionRound === 2)).toHaveLength(0);
    expect(db.directorDecisions.filter((item: any) => item.submissionRound === 2)).toHaveLength(1);
    expect(db.logs.filter((item: any) => item.action === "终审通过并归档")).toHaveLength(1);

    await seedFinalReview({ reviewerName: "Fiona" });
    linkCredential = await credential();
    const annotationFirst = await Promise.all([
      createMustFix(),
      publicPost(linkCredential, `/approve`).send({ reviewerName: "Fiona" })
    ]);
    db = await readDb() as any;
    expect(annotationFirst.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(db.tasks[0].status).toBe("final_review");
    expect(db.finalReviewShares[0].status).toBe("active");
    expect(db.finalReviewAnnotations).toEqual([expect.objectContaining({ kind: "must_fix", draft: true })]);
    expect(db.reviewReturns.filter((item: any) => item.submissionRound === 2)).toHaveLength(0);
    expect(db.directorDecisions.filter((item: any) => item.submissionRound === 2)).toHaveLength(0);
    expect(db.logs.filter((item: any) => item.action === "终审通过并归档")).toHaveLength(0);
  });

  it("retires anomalous live final-review shares when withdrawing and keeps the retired delete endpoint non-mutating", async () => {
    await seedFinalReview({ status: "needs_revision", shareStatus: "active" });
    await mutateDb((db) => { db.finalReviewShares[0].outcome = "approved"; });

    const withdrawn = await testRequest()
      .post("/api/reviews/final-task/withdraw")
      .set(designerHeaders);
    let db = await readDb();

    expect(withdrawn.status).toBe(200);
    expect(db.tasks[0].status).toBe("withdrawn");
    expect(db.finalReviewShares[0]).toMatchObject({
      status: "revoked",
      lastActionAt: NOW,
      completedAt: NOW
    });
    expect(db.finalReviewShares[0].outcome).toBeUndefined();

    await seedFinalReview({ status: "archived", shareStatus: "paused" });
    await mutateDb((db) => { db.finalReviewShares[0].outcome = "revision_requested"; });
    const voided = await testRequest()
      .delete("/api/reviews/final-task")
      .set(designerHeaders);
    db = await readDb();

    expect(voided.status).toBe(410);
    expect(db.tasks[0].status).toBe("archived");
    expect(db.finalReviewShares[0]).toMatchObject({
      status: "paused"
    });
    expect(db.finalReviewShares[0].outcome).toBe("revision_requested");
  });

  it("clears stale outcomes from withdrawn or voided live, revoked, and expired shares while preserving true terminal history", async () => {
    const legacy = createEmptyDb();
    legacy.tasks.push(
      currentTask("withdrawn"),
      { ...currentTask("voided"), id: "voided-task", title: "Voided task" }
    );
    legacy.finalReviewShares.push(
      {
        id: "withdrawn-share",
        taskId: "final-task",
        submissionRound: 2,
        publicId: "withdrawn-public-id",
        status: "active",
        outcome: "approved",
        createdAt: "2026-08-10T10:00:00.000Z",
        expiresAt: EXPIRES_AT
      },
      {
        id: "voided-share",
        taskId: "voided-task",
        submissionRound: 2,
        publicId: "voided-public-id",
        status: "paused",
        outcome: "revision_requested",
        createdAt: "2026-08-10T10:00:00.000Z",
        expiresAt: EXPIRES_AT
      },
      {
        id: "withdrawn-revoked-share",
        taskId: "final-task",
        submissionRound: 2,
        publicId: "withdrawn-revoked-public-id",
        status: "revoked",
        outcome: "approved",
        createdAt: "2026-08-09T10:00:00.000Z",
        expiresAt: "2026-08-10T10:00:00.000Z",
        completedAt: "2026-08-10T10:00:00.000Z"
      },
      {
        id: "voided-expired-share",
        taskId: "voided-task",
        submissionRound: 2,
        publicId: "voided-expired-public-id",
        status: "expired",
        outcome: "revision_requested",
        createdAt: "2026-08-09T10:00:00.000Z",
        expiresAt: "2026-08-10T10:00:00.000Z",
        completedAt: "2026-08-10T10:00:00.000Z"
      },
      {
        id: "withdrawn-approved-history",
        taskId: "final-task",
        submissionRound: 2,
        publicId: "withdrawn-approved-public-id",
        status: "approved",
        outcome: "approved",
        createdAt: "2026-08-08T10:00:00.000Z",
        expiresAt: "2026-08-09T10:00:00.000Z",
        completedAt: "2026-08-09T10:00:00.000Z"
      },
      {
        id: "voided-revision-history",
        taskId: "voided-task",
        submissionRound: 2,
        publicId: "voided-revision-public-id",
        status: "revision_requested",
        outcome: "revision_requested",
        createdAt: "2026-08-08T10:00:00.000Z",
        expiresAt: "2026-08-09T10:00:00.000Z",
        completedAt: "2026-08-09T10:00:00.000Z"
      }
    );
    fs.writeFileSync(process.env.REVIEWS_DB_PATH!, JSON.stringify(legacy, null, 2));

    const normalized = await readDb();
    const retiredPublic = await publicGet(expectedCredential("withdrawn-revoked-public-id"), ``);

    expect(normalized.finalReviewShares.slice(0, 4)).toEqual([
      expect.objectContaining({ status: "revoked", lastActionAt: NOW, completedAt: NOW }),
      expect.objectContaining({ status: "revoked", lastActionAt: NOW, completedAt: NOW }),
      expect.objectContaining({ status: "revoked" }),
      expect.objectContaining({ status: "expired" })
    ]);
    for (const share of normalized.finalReviewShares.slice(0, 4)) expect(share).not.toHaveProperty("outcome");
    expect(normalized.finalReviewShares[4]).toMatchObject({ status: "approved", outcome: "approved" });
    expect(normalized.finalReviewShares[5]).toMatchObject({ status: "revision_requested", outcome: "revision_requested" });
    expect(retiredPublic.status).toBe(410);
    expect(retiredPublic.body).not.toHaveProperty("outcome");
    expect(JSON.stringify(retiredPublic.body)).not.toContain("approved");
  });
});
