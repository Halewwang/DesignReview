import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app, drainAiReviewJobsForTest } from "../server/index.js";
import { readStoreValue, setDirectStoreReadObserverForTest, setReviewStoreReadObserverForTest, writeStoreValue } from "../server/db.js";
import { getReviewMediaLocator, rotateTaskMediaAccess, setReviewMediaAccessRevalidationObserverForTest, setTaskMediaAccess } from "../server/services/reviewMedia.js";
import { startTestApiServer } from "./helpers/testApiServer.js";

let testApi: Awaited<ReturnType<typeof startTestApiServer>>;
let temporaryDirectory = "";

const designerHeaders = {
  "x-access-code": "emke.de",
  "x-actor-name": encodeURIComponent("Hale"),
  "x-actor-role": encodeURIComponent("设计师")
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
});
