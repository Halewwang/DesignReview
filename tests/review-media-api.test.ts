import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app, drainAiReviewJobsForTest } from "../server/index.js";
import { mutateDb, readDb, readStoreValue, setDirectStoreReadObserverForTest, setReviewStoreReadObserverForTest, writeStoreValue } from "../server/db.js";
import { createFinalReviewShareRecord, finalReviewCredential } from "../server/services/finalReviewShare.js";
import { hashAccessCode } from "../server/services/accessCodeHash.js";
import { getReviewMediaLocator, getTaskMediaAccess, rotateTaskMediaAccess, setReviewMediaAccessRevalidationObserverForTest, setTaskMediaAccess } from "../server/services/reviewMedia.js";
import { createTrustedAccount } from "../server/services/trustedAccounts.js";
import { startTestApiServer } from "./helpers/testApiServer.js";

let testApi: Awaited<ReturnType<typeof startTestApiServer>>;
let temporaryDirectory = "";

const designerHeaders = {
  "x-access-code": "emke.de",
  "x-actor-name": encodeURIComponent("Hale"),
  "x-actor-role": encodeURIComponent("设计师")
};
const operationsHeaders = {
  "x-access-code": "emke.de",
  "x-actor-name": encodeURIComponent("Operations"),
  "x-actor-role": encodeURIComponent("运营")
};
const mediaBytes = Buffer.from("signed-review-media");

function testRequest() {
  return testApi.request;
}

async function createMediaTask(payloads = [mediaBytes]) {
  const response = await testRequest()
    .post("/api/reviews/upload-images")
    .set(designerHeaders)
    .send({
      title: "Signed media task",
      contentType: "官网 Banner",
      images: payloads.map((bytes, index) => ({ fileName: `hero-${index + 1}.png`, mimeType: "image/png", dataUrl: `data:image/png;base64,${bytes.toString("base64")}` }))
    });
  expect(response.status).toBe(202);
  return response.body.task.id as string;
}

beforeAll(async () => {
  testApi = await startTestApiServer(app);
});

afterAll(async () => {
  await testApi.close();
});

beforeEach(() => {
  temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "emke-review-media-api-"));
  process.env.NODE_ENV = "test";
  process.env.REVIEWS_DB_PATH = path.join(temporaryDirectory, "reviews.json");
  process.env.REVIEW_MEDIA_LINK_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  process.env.FINAL_REVIEW_LINK_SECRET = "test-final-review-link-secret-with-more-than-32-characters";
  process.env.AI_REVIEW_DISABLE_BACKGROUND = "1";
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  delete process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH;
});

afterEach(async () => {
  setDirectStoreReadObserverForTest(undefined);
  setReviewStoreReadObserverForTest(undefined);
  setReviewMediaAccessRevalidationObserverForTest(undefined);
  delete process.env.VERCEL;
  delete process.env.FINAL_REVIEW_LINK_SECRET;
  delete process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH;
  process.env.NODE_ENV = "test";
  await drainAiReviewJobsForTest();
  delete process.env.REVIEW_MEDIA_LINK_SECRET;
  delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
  vi.useRealTimers();
  fs.rmSync(temporaryDirectory, { recursive: true, force: true });
});

describe("signed review media", () => {
  async function createPublicMediaShare() {
    const taskId = await createMediaTask();
    let credential = "";
    await mutateDb((db) => {
      const task = db.tasks.find((item) => item.id === taskId)!;
      task.status = "final_review";
      const share = createFinalReviewShareRecord(taskId, task.submissionRound);
      db.finalReviewShares.push(share);
      credential = finalReviewCredential(share);
    });
    const [publicId, signature] = credential.split(".");
    return { taskId, credential, publicId, signature };
  }

  async function openPublicMediaUrl(share: Awaited<ReturnType<typeof createPublicMediaShare>>) {
    const response = await testRequest().get(`/api/final-review/${share.publicId}`).set("X-Final-Review-Signature", share.signature);
    expect(response.status).toBe(200);
    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toMatch(/thumbnailMedia|exportedMedia|sha256|data:image|media-access/);
    expect(serialized).not.toContain(share.taskId);
    expect(response.body.frames[0].exportedImageUrl).toMatch(/^\/api\/review-media\//);
    const mediaUrl = response.body.frames[0].exportedImageUrl as string;
    const expiresAt = Number(new URL(mediaUrl, "https://review.invalid").searchParams.get("expires"));
    const storedShare = (await readDb()).finalReviewShares.find((item) => item.publicId === share.publicId)!;
    expect(expiresAt).toBeLessThanOrEqual(Math.floor(Date.parse(storedShare.expiresAt) / 1000));
    expect(expiresAt).toBeLessThanOrEqual(Math.floor((Date.now() + 300_000) / 1000));
    return mediaUrl;
  }

  function publicPost(share: Awaited<ReturnType<typeof createPublicMediaShare>>, suffix: string) {
    return testRequest().post(`/api/final-review/${share.publicId}${suffix}`).set("X-Final-Review-Signature", share.signature);
  }

  async function claimPublicShare(share: Awaited<ReturnType<typeof createPublicMediaShare>>) {
    const response = await publicPost(share, "/claim").send({ reviewerName: "Fiona" });
    expect(response.status).toBe(200);
  }

  async function trustedRecycleHeaders(taskId: string) {
    await mutateDb((db) => {
      const task = db.tasks.find((item) => item.id === taskId)!;
      task.submitterId = "designer.media";
      task.ownerMigrationState = "mapped";
    });
    await createTrustedAccount({
      id: "designer.media",
      displayName: "Hale",
      role: "设计师",
      active: true,
      accessCodeHash: await hashAccessCode("test-only-access-code"),
      legacyAliases: [],
      createdById: "test-bootstrap"
    });
    const access = await testRequest().post("/api/access").send({ accountId: "designer.media", accessCode: "test-only-access-code" });
    expect(access.status).toBe(200);
    return { Authorization: `Bearer ${access.body.session.token}` };
  }

  it("projects one short-lived opaque URL into an authorized detail without exposing raw refs", async () => {
    const taskId = await createMediaTask();
    const directReads: string[] = [];
    setDirectStoreReadObserverForTest((key) => directReads.push(key));

    const response = await testRequest().get(`/api/reviews/${taskId}`).set(designerHeaders);
    const serialized = JSON.stringify(response.body);
    const frame = response.body.frames[0];
    const mediaUrl = new URL(frame.exportedImageUrl, "https://review.invalid");

    expect(response.status).toBe(200);
    expect(mediaUrl.pathname).toMatch(/^\/api\/review-media\/media_[A-Za-z0-9_-]+$/);
    expect([...mediaUrl.searchParams.keys()].sort()).toEqual(["expires", "grant"]);
    expect(Number(mediaUrl.searchParams.get("expires"))).toBeGreaterThan(Math.floor(Date.now() / 1000));
    expect(Number(mediaUrl.searchParams.get("expires"))).toBeLessThanOrEqual(Math.floor((Date.now() + 300_000) / 1000));
    expect(mediaUrl.searchParams.get("grant")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(serialized).not.toMatch(/thumbnailMedia|exportedMedia|sha256|blobKey|data:image/);
    expect(mediaUrl.href).not.toContain(taskId);
    expect(mediaUrl.href).not.toContain("Hale");
    expect(directReads.filter((key) => key === `media-access:${taskId}`)).toHaveLength(1);
  });

  it("checks detail ownership before media access and signs the same task for authorized review roles", async () => {
    const taskId = await createMediaTask();
    const directReads: string[] = [];
    setDirectStoreReadObserverForTest((key) => directReads.push(key));
    const foreign = await testRequest().get(`/api/reviews/${taskId}`).set({ ...designerHeaders, "x-actor-name": encodeURIComponent("Other designer") });

    expect(foreign.status).toBe(403);
    expect(directReads).not.toContain(`media-access:${taskId}`);

    for (const [role, name] of [["部门负责人", "Department"], ["运营", "Operations"], ["管理员", "Administrator"]] as const) {
      directReads.length = 0;
      const response = await testRequest().get(`/api/reviews/${taskId}`).set({
        "x-access-code": "emke.de",
        "x-actor-name": encodeURIComponent(name),
        "x-actor-role": encodeURIComponent(role)
      });
      expect(response.status).toBe(200);
      expect(response.body.frames[0].exportedImageUrl).toMatch(/^\/api\/review-media\//);
      expect(directReads.filter((key) => key === `media-access:${taskId}`)).toHaveLength(1);
    }
  });

  it("serves exact bytes without a session and honors a private ETag only after grant verification", async () => {
    const taskId = await createMediaTask();
    const detail = await testRequest().get(`/api/reviews/${taskId}`).set(designerHeaders);
    const mediaUrl = detail.body.frames[0].exportedImageUrl as string;
    let reviewReads = 0;
    setReviewStoreReadObserverForTest(() => { reviewReads += 1; });

    const first = await testRequest().get(mediaUrl);
    const head = await testRequest().head(mediaUrl);
    const cached = await testRequest().get(mediaUrl).set("If-None-Match", first.headers.etag);
    const weakCached = await testRequest().get(mediaUrl).set("If-None-Match", `"not-current", W/${first.headers.etag}`);
    const wildcardCached = await testRequest().get(mediaUrl).set("If-None-Match", "*");
    const ranged = await testRequest().get(mediaUrl).set("Range", "bytes=0-2");

    expect(first.status).toBe(200);
    expect(first.headers["content-type"]).toMatch(/^image\/png/);
    expect(first.headers["cache-control"]).toMatch(/^private, max-age=\d+, immutable$/);
    expect(first.headers["x-content-type-options"]).toBe("nosniff");
    expect(first.body).toEqual(mediaBytes);
    expect(head.status).toBe(200);
    expect(head.headers["content-type"]).toMatch(/^image\/png/);
    expect(head.headers["content-length"]).toBe(String(mediaBytes.byteLength));
    expect(head.headers.etag).toBe(first.headers.etag);
    expect(head.body).toEqual({});
    expect(cached.status).toBe(304);
    expect(cached.body).toEqual(Buffer.alloc(0));
    expect(weakCached.status).toBe(304);
    expect(wildcardCached.status).toBe(304);
    expect(ranged.status).toBe(200);
    expect(ranged.headers["accept-ranges"]).toBeUndefined();
    expect(ranged.body).toEqual(mediaBytes);
    expect(reviewReads).toBe(0);
  });

  it.each(["recycled", "purged"] as const)("rejects media in the %s lifecycle state", async (state) => {
    const taskId = await createMediaTask();
    const detail = await testRequest().get(`/api/reviews/${taskId}`).set(designerHeaders);
    const mediaUrl = detail.body.frames[0].exportedImageUrl as string;
    await setTaskMediaAccess(taskId, state);

    const response = await testRequest().get(mediaUrl);

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "媒体不可用", code: "REVIEW_MEDIA_UNAVAILABLE" });
    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("uses the same generic unavailable response for tampering, unknown query fields, and access rotation", async () => {
    const taskId = await createMediaTask();
    const detail = await testRequest().get(`/api/reviews/${taskId}`).set(designerHeaders);
    const mediaUrl = new URL(detail.body.frames[0].exportedImageUrl, "https://review.invalid");
    const originalGrant = mediaUrl.searchParams.get("grant")!;
    mediaUrl.searchParams.set("grant", `${originalGrant.slice(0, -1)}${originalGrant.endsWith("A") ? "B" : "A"}`);
    const tampered = await testRequest().get(`${mediaUrl.pathname}${mediaUrl.search}`);
    mediaUrl.searchParams.set("grant", originalGrant);
    mediaUrl.searchParams.set("token", "forbidden");
    const unknownQuery = await testRequest().get(`${mediaUrl.pathname}${mediaUrl.search}`);
    mediaUrl.searchParams.delete("token");
    await rotateTaskMediaAccess(taskId);
    const rotated = await testRequest().get(`${mediaUrl.pathname}${mediaUrl.search}`);

    for (const response of [tampered, unknownQuery, rotated]) {
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "媒体不可用", code: "REVIEW_MEDIA_UNAVAILABLE" });
      expect(response.headers["cache-control"]).toBe("no-store");
    }
  });

  it("rejects duplicate, missing, malformed, and overly distant grants without revealing which check failed", async () => {
    const taskId = await createMediaTask();
    const detail = await testRequest().get(`/api/reviews/${taskId}`).set(designerHeaders);
    const mediaUrl = new URL(detail.body.frames[0].exportedImageUrl, "https://review.invalid");
    const expires = mediaUrl.searchParams.get("expires")!;
    const grant = mediaUrl.searchParams.get("grant")!;
    const valid = await testRequest().get(`${mediaUrl.pathname}${mediaUrl.search}`);
    const requests = [
      `${mediaUrl.pathname}?expires=${expires}&expires=${expires}&grant=${grant}`,
      `${mediaUrl.pathname}?expires=${expires}`,
      `${mediaUrl.pathname}?expires=not-a-time&grant=${grant}`,
      `${mediaUrl.pathname}?expires=${Math.floor(Date.now() / 1000) + 3_600}&grant=${grant}`,
      `/api/review-media/media_${"missing".repeat(5)}?expires=${expires}&grant=${grant}`
    ];

    for (const request of requests) {
      const response = await testRequest().get(request).set("If-None-Match", `"${"a".repeat(64)}"`);
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "媒体不可用", code: "REVIEW_MEDIA_UNAVAILABLE" });
      expect(response.headers.etag).not.toBe(valid.headers.etag);
      expect(response.headers["cache-control"]).toBe("no-store");
    }
  });

  it("accepts a separate strong Production media secret", async () => {
    const taskId = await createMediaTask();
    process.env.NODE_ENV = "production";
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "1";
    process.env.REVIEW_MEDIA_LINK_SECRET = "0123456789abcdeffedcba9876543210a1b2c3d4e5f607182736455463728190";

    const detail = await testRequest().get(`/api/reviews/${taskId}`).set(designerHeaders);
    const media = await testRequest().get(detail.body.frames[0].exportedImageUrl);
    const head = await testRequest().head(detail.body.frames[0].exportedImageUrl);

    expect(detail.status).toBe(200);
    expect(media.status).toBe(200);
    expect(media.body).toEqual(mediaBytes);
    expect(head.status).toBe(200);
    expect(head.body).toEqual({});
  });

  it("fails closed for every unsafe Production media secret and never falls back to raw refs", async () => {
    const taskId = await createMediaTask();
    process.env.NODE_ENV = "production";
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "1";
    const strongSecret = "0123456789abcdeffedcba9876543210a1b2c3d4e5f607182736455463728190";
    const invalidSecrets = [undefined, "development-only-review-media-secret-change-me", "a".repeat(64), "not-hex", strongSecret] as const;

    for (const secret of invalidSecrets) {
      if (secret === undefined) delete process.env.REVIEW_MEDIA_LINK_SECRET;
      else process.env.REVIEW_MEDIA_LINK_SECRET = secret;
      if (secret === strongSecret) process.env.FINAL_REVIEW_LINK_SECRET = strongSecret;
      else delete process.env.FINAL_REVIEW_LINK_SECRET;
      const response = await testRequest().get(`/api/reviews/${taskId}`).set(designerHeaders);

      expect(response.status).toBe(503);
      expect(JSON.stringify(response.body)).not.toMatch(/media_|sha256|data:image|exportedMedia/);
    }
  });

  it("invalidates an already signed Production URL when its media secret is removed or rotated", async () => {
    const taskId = await createMediaTask();
    process.env.NODE_ENV = "production";
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "1";
    process.env.REVIEW_MEDIA_LINK_SECRET = "0123456789abcdeffedcba9876543210a1b2c3d4e5f607182736455463728190";
    const detail = await testRequest().get(`/api/reviews/${taskId}`).set(designerHeaders);
    const mediaUrl = detail.body.frames[0].exportedImageUrl as string;

    delete process.env.REVIEW_MEDIA_LINK_SECRET;
    const missing = await testRequest().get(mediaUrl);
    process.env.REVIEW_MEDIA_LINK_SECRET = "1234567890abcdeffedcba0987654321b2c3d4e5f607182736455463728190a1";
    const rotated = await testRequest().get(mediaUrl);

    expect(missing.status).toBe(503);
    expect(missing.body).toEqual({ error: "媒体不可用", code: "REVIEW_MEDIA_UNAVAILABLE" });
    expect(missing.headers["cache-control"]).toBe("no-store");
    expect(missing.headers["content-type"]).toMatch(/^application\/json/);
    expect(rotated.status).toBe(404);
    expect(rotated.body).toEqual(missing.body);
  });

  it("rejects a valid URL after its real expiry boundary", async () => {
    const taskId = await createMediaTask();
    const detail = await testRequest().get(`/api/reviews/${taskId}`).set(designerHeaders);
    const mediaUrl = new URL(detail.body.frames[0].exportedImageUrl, "https://review.invalid");
    vi.useFakeTimers();
    vi.setSystemTime((Number(mediaUrl.searchParams.get("expires")) + 1) * 1000);

    const expired = await testRequest().get(`${mediaUrl.pathname}${mediaUrl.search}`);

    expect(expired.status).toBe(404);
    expect(expired.body).toEqual({ error: "媒体不可用", code: "REVIEW_MEDIA_UNAVAILABLE" });
  });

  it.each(["locator", "record", "blob", "access"] as const)("revalidates a concurrently changed %s before returning any bytes", async (changedPart) => {
    const taskId = await createMediaTask([mediaBytes, Buffer.from("second-review-media")]);
    const detail = await testRequest().get(`/api/reviews/${taskId}`).set(designerHeaders);
    const firstUrl = new URL(detail.body.frames[0].exportedImageUrl, "https://review.invalid");
    const secondUrl = new URL(detail.body.frames[1].exportedImageUrl, "https://review.invalid");
    const firstId = firstUrl.pathname.split("/").at(-1)!;
    const secondId = secondUrl.pathname.split("/").at(-1)!;
    const firstLocator = (await getReviewMediaLocator(firstId))!;
    const secondLocator = (await getReviewMediaLocator(secondId))!;
    const firstRecord = await readStoreValue<any>(firstLocator.recordKey);
    const secondRecord = await readStoreValue<any>(secondLocator.recordKey);
    const firstBlob = await readStoreValue<any>(firstRecord.blobKey);
    const secondBlob = await readStoreValue<any>(secondRecord.blobKey);
    let release!: () => void;
    let entered!: () => void;
    const enteredPromise = new Promise<void>((resolve) => { entered = resolve; });
    const releasePromise = new Promise<void>((resolve) => { release = resolve; });
    setReviewMediaAccessRevalidationObserverForTest(async () => {
      entered();
      await releasePromise;
    });
    const responsePromise = testRequest().get(`${firstUrl.pathname}${firstUrl.search}`).then((response) => response);
    await enteredPromise;
    if (changedPart === "locator") await writeStoreValue(`media-id:${firstId}`, secondLocator);
    if (changedPart === "record") await writeStoreValue(firstLocator.recordKey, secondRecord);
    if (changedPart === "blob") await writeStoreValue(firstRecord.blobKey, secondBlob);
    if (changedPart === "access") await rotateTaskMediaAccess(taskId);
    release();
    const response = await responsePromise;
    setReviewMediaAccessRevalidationObserverForTest(undefined);
    if (changedPart === "locator") await writeStoreValue(`media-id:${firstId}`, firstLocator);
    if (changedPart === "record") await writeStoreValue(firstLocator.recordKey, firstRecord);
    if (changedPart === "blob") await writeStoreValue(firstRecord.blobKey, firstBlob);

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "媒体不可用", code: "REVIEW_MEDIA_UNAVAILABLE" });
  });

  it("serves signed media to an active public final-review share", async () => {
    const share = await createPublicMediaShare();
    const mediaUrl = await openPublicMediaUrl(share);

    const response = await testRequest().get(mediaUrl);

    expect(response.status).toBe(200);
    expect(response.body).toEqual(mediaBytes);
  });

  it("keeps one public media URL valid through claim, draft annotation changes, and supplemental-only submission", async () => {
    const share = await createPublicMediaShare();
    const mediaUrl = await openPublicMediaUrl(share);
    const initialAccess = (await getTaskMediaAccess(share.taskId))!;
    const opened = await testRequest().get(`/api/final-review/${share.publicId}`).set("X-Final-Review-Signature", share.signature);
    const frameId = opened.body.frames[0].id as string;

    await claimPublicShare(share);
    expect((await getTaskMediaAccess(share.taskId))?.version).toBe(initialAccess.version);
    expect((await testRequest().get(mediaUrl)).status).toBe(200);

    const created = await publicPost(share, "/annotations").send({
      reviewerName: "Fiona",
      frameId,
      kind: "supplemental",
      annotation: { type: "point", xPercent: 20, yPercent: 30 },
      comment: "Optional refinement"
    });
    expect(created.status).toBe(201);
    expect((await getTaskMediaAccess(share.taskId))?.version).toBe(initialAccess.version);
    expect((await testRequest().get(mediaUrl)).status).toBe(200);

    const updated = await testRequest()
      .patch(`/api/final-review/${share.publicId}/annotations/${created.body.annotation.id}`)
      .set("X-Final-Review-Signature", share.signature)
      .send({ reviewerName: "Fiona", comment: "Optional refinement updated" });
    expect(updated.status).toBe(200);
    expect((await getTaskMediaAccess(share.taskId))?.version).toBe(initialAccess.version);
    expect((await testRequest().get(mediaUrl)).status).toBe(200);

    const submitted = await publicPost(share, "/submit-feedback").send({ reviewerName: "Fiona" });
    expect(submitted.status).toBe(200);
    expect(submitted.body).toMatchObject({ outcome: "supplemental_submitted" });
    expect((await getTaskMediaAccess(share.taskId))?.version).toBe(initialAccess.version);
    expect((await testRequest().get(mediaUrl)).status).toBe(200);
  });

  it.each(["public", "internal"] as const)("expires a share through the real %s read and invalidates its existing media URL atomically", async (entrypoint) => {
    const share = await createPublicMediaShare();
    const mediaUrl = await openPublicMediaUrl(share);
    const initialVersion = (await getTaskMediaAccess(share.taskId))!.version;
    await mutateDb((db) => {
      db.finalReviewShares.find((item) => item.publicId === share.publicId)!.expiresAt = "2020-01-01T00:00:00.000Z";
    });

    const expired = entrypoint === "public"
      ? await testRequest().get(`/api/final-review/${share.publicId}`).set("X-Final-Review-Signature", share.signature)
      : await testRequest().get(`/api/reviews/${share.taskId}/final-share`).set(designerHeaders).query({ submissionRound: 1 });

    expect(expired.status).toBe(410);
    expect(expired.body).toMatchObject({ state: "expired" });
    expect((await readDb()).finalReviewShares.find((item) => item.publicId === share.publicId)?.status).toBe("expired");
    expect((await getTaskMediaAccess(share.taskId))?.version).toBe(initialVersion + 1);
    expect((await testRequest().get(mediaUrl)).status).toBe(404);
  });

  it("renews one expired share with a new media grant while the pre-expiry URL remains invalid", async () => {
    const share = await createPublicMediaShare();
    const oldMediaUrl = await openPublicMediaUrl(share);
    const initialVersion = (await getTaskMediaAccess(share.taskId))!.version;
    await mutateDb((db) => {
      db.finalReviewShares.find((item) => item.publicId === share.publicId)!.expiresAt = "2020-01-01T00:00:00.000Z";
    });
    const expired = await testRequest().get(`/api/final-review/${share.publicId}`).set("X-Final-Review-Signature", share.signature);
    expect(expired.status).toBe(410);

    const renewed = await testRequest()
      .post(`/api/reviews/${share.taskId}/final-share/renew`)
      .set(designerHeaders)
      .send({ submissionRound: 1, reason: "Final reviewer needs another review window." });
    const newMediaUrl = await openPublicMediaUrl(share);

    expect(renewed.status).toBe(200);
    expect((await getTaskMediaAccess(share.taskId))?.version).toBe(initialVersion + 2);
    expect(newMediaUrl).not.toBe(oldMediaUrl);
    expect((await testRequest().get(newMediaUrl)).status).toBe(200);
    expect((await testRequest().get(oldMediaUrl)).status).toBe(404);
  });

  it("invalidates public media when the workflow returns final review to design", async () => {
    const share = await createPublicMediaShare();
    const mediaUrl = await openPublicMediaUrl(share);
    const initialVersion = (await getTaskMediaAccess(share.taskId))!.version;
    await mutateDb((db) => { db.tasks.find((item) => item.id === share.taskId)!.status = "operation_review"; });

    const returned = await testRequest()
      .post(`/api/reviews/${share.taskId}/workflow-actions`)
      .set(operationsHeaders)
      .send({ action: "request_design_revision", submissionRound: 1, reason: "Correct the unsupported product claim." });

    expect(returned.status).toBe(200);
    expect(returned.body.task).toMatchObject({ status: "needs_revision" });
    expect((await readDb()).finalReviewShares.find((item) => item.publicId === share.publicId)).toMatchObject({ status: "revoked" });
    expect((await getTaskMediaAccess(share.taskId))?.version).toBe(initialVersion + 1);
    expect((await testRequest().get(mediaUrl)).status).toBe(404);
  });

  it("creates a public-media-capable final share through the normal operations workflow", async () => {
    const taskId = await createMediaTask();
    const initialVersion = (await getTaskMediaAccess(taskId))!.version;
    await mutateDb((db) => { db.tasks.find((item) => item.id === taskId)!.status = "operation_review"; });

    const submitted = await testRequest()
      .post(`/api/reviews/${taskId}/workflow-actions`)
      .set(operationsHeaders)
      .send({ action: "submit_operations", submissionRound: 1 });
    const internal = await testRequest().get(`/api/reviews/${taskId}/final-share`).set(designerHeaders).query({ submissionRound: 1 });
    const publicResponse = await testRequest()
      .get(`/api/final-review/${internal.body.share.publicId}`)
      .set("X-Final-Review-Signature", internal.body.signature);
    const serialized = JSON.stringify(publicResponse.body);

    expect(submitted.status).toBe(200);
    expect(internal.status).toBe(200);
    expect(publicResponse.status).toBe(200);
    expect(serialized).not.toContain(taskId);
    expect(serialized).not.toMatch(/thumbnailMedia|exportedMedia|sha256|data:image|media-access/);
    expect(publicResponse.body.frames[0].exportedImageUrl).toMatch(/^\/api\/review-media\//);
    expect((await testRequest().get(publicResponse.body.frames[0].exportedImageUrl)).status).toBe(200);
    expect((await getTaskMediaAccess(taskId))?.version).toBe(initialVersion + 1);
  });

  it.each(["revoke", "regenerate", "withdraw", "recycle"] as const)("invalidates an existing media URL through the real %s route", async (operation) => {
    const share = await createPublicMediaShare();
    const mediaUrl = await openPublicMediaUrl(share);
    if (operation === "withdraw" || operation === "recycle") {
      await mutateDb((db) => { db.tasks.find((item) => item.id === share.taskId)!.status = "needs_revision"; });
    }
    let lifecycleResponse;
    if (operation === "revoke") lifecycleResponse = await testRequest().post(`/api/reviews/${share.taskId}/final-share/revoke`).set(designerHeaders).send({ submissionRound: 1 });
    else if (operation === "regenerate") lifecycleResponse = await testRequest().post(`/api/reviews/${share.taskId}/final-share/regenerate`).set(designerHeaders).send({ submissionRound: 1 });
    else if (operation === "withdraw") lifecycleResponse = await testRequest().post(`/api/reviews/${share.taskId}/withdraw`).set(designerHeaders).send({});
    else {
      const recycleHeaders = await trustedRecycleHeaders(share.taskId);
      const task = (await readDb()).tasks.find((item) => item.id === share.taskId)!;
      lifecycleResponse = await testRequest()
        .post(`/api/reviews/${share.taskId}/recycle`)
        .set(recycleHeaders)
        .send({ reason: "Invalidate media access", expectedUpdatedAt: task.updatedAt });
    }

    const oldMedia = await testRequest().get(mediaUrl);

    expect(lifecycleResponse.status).toBe(200);
    expect(oldMedia.status).toBe(404);
    expect(oldMedia.body).toEqual({ error: "媒体不可用", code: "REVIEW_MEDIA_UNAVAILABLE" });
  });

  it("rotates media access when a public review is paused and again when the same share resumes", async () => {
    const share = await createPublicMediaShare();
    const oldMediaUrl = await openPublicMediaUrl(share);
    await claimPublicShare(share);

    const paused = await publicPost(share, "/request-operations-supplement").send({ reviewerName: "Fiona", reason: "Please add channel evidence." });
    const oldWhilePaused = await testRequest().get(oldMediaUrl);
    const blockedOpen = await testRequest().get(`/api/final-review/${share.publicId}`).set("X-Final-Review-Signature", share.signature);

    expect(paused.status).toBe(200);
    expect(oldWhilePaused.status).toBe(404);
    expect(blockedOpen.status).toBe(423);

    const resumed = await testRequest().post(`/api/reviews/${share.taskId}/workflow-actions`).set(operationsHeaders).send({ action: "complete_review_supplement", submissionRound: 1 });
    const newMediaUrl = await openPublicMediaUrl(share);
    const newMedia = await testRequest().get(newMediaUrl);
    const oldAfterResume = await testRequest().get(oldMediaUrl);

    expect(resumed.status).toBe(200);
    expect(newMedia.status).toBe(200);
    expect(oldAfterResume.status).toBe(404);
    expect(newMediaUrl).not.toBe(oldMediaUrl);
  });

  it.each(["approve", "must-fix"] as const)("invalidates public media when final review ends through %s", async (operation) => {
    const share = await createPublicMediaShare();
    const open = await testRequest().get(`/api/final-review/${share.publicId}`).set("X-Final-Review-Signature", share.signature);
    const mediaUrl = open.body.frames[0].exportedImageUrl as string;
    const frameId = open.body.frames[0].id as string;
    await claimPublicShare(share);
    let completed;
    if (operation === "approve") completed = await publicPost(share, "/approve").send({ reviewerName: "Fiona" });
    else {
      const annotation = await publicPost(share, "/annotations").send({
        reviewerName: "Fiona",
        frameId,
        kind: "must_fix",
        annotation: { type: "point", xPercent: 50, yPercent: 50 },
        comment: "Must change"
      });
      expect(annotation.status).toBe(201);
      completed = await publicPost(share, "/submit-feedback").send({ reviewerName: "Fiona", reason: "Please revise." });
    }

    const oldMedia = await testRequest().get(mediaUrl);

    expect(completed.status).toBe(200);
    expect(oldMedia.status).toBe(404);
  });

  it.each(["recycled", "purged"] as const)("rolls back share regeneration when media access is %s", async (state) => {
    const share = await createPublicMediaShare();
    await setTaskMediaAccess(share.taskId, state);
    const before = structuredClone(await readDb());
    const accessBefore = structuredClone(await getTaskMediaAccess(share.taskId));

    const response = await testRequest().post(`/api/reviews/${share.taskId}/final-share/regenerate`).set(designerHeaders).send({ submissionRound: 1 });
    const after = await readDb();

    expect(response.status).toBe(409);
    expect(after).toEqual(before);
    expect(await getTaskMediaAccess(share.taskId)).toEqual(accessBefore);
  });

  it.each(["recycled", "purged"] as const)("rolls back a public pause when media access is %s", async (state) => {
    const share = await createPublicMediaShare();
    await claimPublicShare(share);
    await setTaskMediaAccess(share.taskId, state);
    const before = structuredClone(await readDb());
    const accessBefore = structuredClone(await getTaskMediaAccess(share.taskId));

    const response = await publicPost(share, "/request-operations-supplement").send({ reviewerName: "Fiona", reason: "Need operations evidence." });

    expect(response.status).toBe(500);
    expect(await readDb()).toEqual(before);
    expect(await getTaskMediaAccess(share.taskId)).toEqual(accessBefore);
  });

  it.each(["recycled", "purged"] as const)("rolls back workflow design return when media access is %s", async (state) => {
    const share = await createPublicMediaShare();
    await mutateDb((db) => { db.tasks.find((item) => item.id === share.taskId)!.status = "operation_review"; });
    await setTaskMediaAccess(share.taskId, state);
    const before = structuredClone(await readDb());
    const accessBefore = structuredClone(await getTaskMediaAccess(share.taskId));

    const response = await testRequest()
      .post(`/api/reviews/${share.taskId}/workflow-actions`)
      .set(operationsHeaders)
      .send({ action: "request_design_revision", submissionRound: 1, reason: "Return without partial writes." });

    expect(response.status).toBe(409);
    expect(await readDb()).toEqual(before);
    expect(await getTaskMediaAccess(share.taskId)).toEqual(accessBefore);
  });

  it.each(["recycled", "purged"] as const)("rolls back forced withdrawal when media access is %s", async (state) => {
    const share = await createPublicMediaShare();
    await mutateDb((db) => { db.tasks.find((item) => item.id === share.taskId)!.status = "needs_revision"; });
    await setTaskMediaAccess(share.taskId, state);
    const before = structuredClone(await readDb());
    const accessBefore = structuredClone(await getTaskMediaAccess(share.taskId));

    const response = await testRequest().post(`/api/reviews/${share.taskId}/withdraw`).set(designerHeaders).send({});

    expect(response.status).toBe(409);
    expect(await readDb()).toEqual(before);
    expect(await getTaskMediaAccess(share.taskId)).toEqual(accessBefore);
  });
});
