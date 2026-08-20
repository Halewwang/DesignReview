import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const temporaryDirectories: string[] = [];
const postgresMock = vi.hoisted(() => ({ factory: vi.fn() }));

vi.mock("postgres", () => ({ default: postgresMock.factory }));

type PostgresFailure = { upserts: number; failAt?: number; locks?: string[] };

function queryText(strings: unknown) {
  return Array.isArray(strings) ? strings.join("?").replace(/\s+/g, " ").trim() : String(strings);
}

function cloneRecords(records: Map<string, unknown>) {
  return new Map([...records].map(([key, value]) => [key, structuredClone(value)]));
}

function createPostgresFixture(records: Map<string, unknown>, failure: PostgresFailure) {
  const sql = vi.fn(async (strings: unknown, ...values: unknown[]) => {
    const text = queryText(strings);
    if (text.startsWith("create table") || text.startsWith("create or replace function") || text.startsWith("drop trigger") || text.startsWith("create trigger") || text.includes("set_config")) return [];
    if (text.includes("pg_advisory_xact_lock")) {
      failure.locks?.push(String(values[0]));
      return [];
    }
    if (text.startsWith("select value from emke_design_review_store")) {
      const value = records.get(String(values[0]));
      return value === undefined ? [] : [{ value: structuredClone(value) }];
    }
    if (text.startsWith("select key from emke_design_review_store")) {
      const prefix = String(values[0]);
      return [...records.keys()].filter((key) => key.startsWith(prefix)).sort().map((key) => ({ key }));
    }
    if (text.startsWith("insert into emke_design_review_store")) {
      failure.upserts += 1;
      if (failure.failAt === failure.upserts) throw new Error("fixture upsert failure");
      records.set(String(values[0]), structuredClone(values[1]));
      return [];
    }
    if (text.startsWith("delete from emke_design_review_store")) {
      const previous = records.get(String(values[0]));
      records.delete(String(values[0]));
      return previous === undefined ? [] : [{ value: structuredClone(previous) }];
    }
    throw new Error(`unexpected PostgreSQL fixture query: ${text}`);
  }) as ReturnType<typeof vi.fn> & {
    begin: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
    json: (value: unknown) => unknown;
  };
  sql.json = (value) => value;
  sql.end = vi.fn(async () => undefined);
  sql.begin = vi.fn(async (callback: (transactionSql: typeof sql) => unknown) => {
    const transactionRecords = cloneRecords(records);
    const transactionSql = createPostgresFixture(transactionRecords, failure);
    const result = await callback(transactionSql);
    records.clear();
    for (const [key, value] of transactionRecords) records.set(key, value);
    return result;
  });
  return sql;
}

async function loadLocalStore() {
  vi.resetModules();
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "emke-review-media-"));
  temporaryDirectories.push(directory);
  process.env.REVIEWS_DB_PATH = path.join(directory, "reviews.json");
  return import("../server/db.js");
}

async function loadLocalMedia() {
  const store = await loadLocalStore();
  const media = await import("../server/services/reviewMedia.js");
  return { store, media };
}

async function loadPostgresMedia(failure: PostgresFailure = { upserts: 0 }) {
  vi.resetModules();
  const records = new Map<string, unknown>();
  postgresMock.factory.mockReset();
  postgresMock.factory.mockImplementation(() => createPostgresFixture(records, failure));
  process.env.DATABASE_URL = "postgresql://fixture.invalid/reviews";
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  const media = await import("../server/services/reviewMedia.js");
  const store = await import("../server/db.js");
  return { media, store, records };
}

const pngDataUrl = `data:image/png;base64,${Buffer.from("review-media-payload").toString("base64")}`;
const jpegDataUrl = `data:image/jpeg;base64,${Buffer.from("different-review-media-payload").toString("base64")}`;

function mediaInput(overrides: Record<string, unknown> = {}) {
  return {
    taskId: "task_media",
    frameId: "frame_media",
    variant: "exported" as const,
    dataUrl: pngDataUrl,
    width: 640,
    height: 480,
    ...overrides
  };
}

afterEach(() => {
  delete process.env.REVIEWS_DB_PATH;
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.MAX_UPLOAD_DATA_URL_CHARACTERS;
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("review media storage", () => {
  it("stores a media direct key beneath the task-specific local media directory", async () => {
    const store = await loadLocalStore();
    const key = "media:task_media:frame_media:exported";

    await store.writeStoreValue(key, { id: "media_opaque", mimeType: "image/png", sha256: "a".repeat(64), base64: "AQ==" });

    const mediaPath = path.join(path.dirname(process.env.REVIEWS_DB_PATH!), "media", "task_media", "frame_media", "exported.json");
    expect(fs.existsSync(mediaPath)).toBe(true);
    expect(await store.listStoreKeys("media:task_media:")).toEqual([key]);
  });

  it("durably syncs every newly created local media directory level before exposing a record", async () => {
    const { media } = await loadLocalMedia();
    const originalOpen = fs.openSync;
    const originalFsync = fs.fsyncSync;
    const openedPaths = new Map<number, string>();
    const syncedPaths: string[] = [];
    const openSpy = vi.spyOn(fs, "openSync").mockImplementation(((target: fs.PathLike, flags: string | number, mode?: fs.Mode) => {
      const descriptor = mode === undefined ? originalOpen(target, flags) : originalOpen(target, flags, mode);
      openedPaths.set(descriptor, String(target));
      return descriptor;
    }) as typeof fs.openSync);
    const fsyncSpy = vi.spyOn(fs, "fsyncSync").mockImplementation(((descriptor: number) => {
      const target = openedPaths.get(descriptor);
      if (target) syncedPaths.push(target);
      return originalFsync(descriptor);
    }) as typeof fs.fsyncSync);

    await media.putReviewMedia(mediaInput());

    const mediaDirectory = path.join(path.dirname(process.env.REVIEWS_DB_PATH!), "media");
    expect(syncedPaths).toContain(mediaDirectory);
    expect(syncedPaths).toContain(path.join(mediaDirectory, "task_media"));
    expect(syncedPaths).toContain(path.join(mediaDirectory, "task_media", "frame_media"));
    openSpy.mockRestore();
    fsyncSpy.mockRestore();
  });

  it("creates a verified direct media record and its first active task access record together", async () => {
    const { media, store } = await loadLocalMedia();

    const receipt = await media.putReviewMedia(mediaInput());

    expect(receipt).toMatchObject({
      recordKey: "media:task_media:frame_media:exported",
      created: true,
      accessCreated: true,
      expectedSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      ref: { id: expect.stringMatching(/^media_[A-Za-z0-9_-]+$/), mimeType: "image/png", width: 640, height: 480 }
    });
    expect(await media.verifyReviewMedia(receipt)).toBe(true);
    expect(await media.getReviewMedia(receipt)).toMatchObject({
      ...receipt.ref,
      taskId: "task_media",
      frameId: "frame_media",
      variant: "exported"
    });
    expect(await store.readStoreValue("media-access:task_media")).toMatchObject({ taskId: "task_media", state: "active", version: 1 });
    expect(await store.readStoreValue("media-index:task_media")).toMatchObject({
      taskId: "task_media",
      entries: [{ recordKey: receipt.recordKey, locatorKey: `media-id:${receipt.ref.id}`, opaqueId: receipt.ref.id, generation: receipt.generation }]
    });
  });

  it("rejects malformed, oversized, unsupported, and traversal-shaped media without creating storage", async () => {
    const { media, store } = await loadLocalMedia();
    process.env.MAX_UPLOAD_DATA_URL_CHARACTERS = "40";

    await expect(media.putReviewMedia(mediaInput({ dataUrl: "data:image/gif;base64,AA==" }))).rejects.toThrow(/MIME|图片|image/i);
    await expect(media.putReviewMedia(mediaInput({ dataUrl: "data:image/png;base64,not base64" }))).rejects.toThrow(/base64|数据/i);
    await expect(media.putReviewMedia(mediaInput({ dataUrl: `data:image/png;base64,${"A".repeat(64)}` }))).rejects.toThrow(/限制|limit|图片/i);
    await expect(media.putReviewMedia(mediaInput({ taskId: "../task" }))).rejects.toThrow(/ID|键|媒体/i);

    expect(await store.listStoreKeys("media:")).toEqual([]);
    delete process.env.MAX_UPLOAD_DATA_URL_CHARACTERS;
  });

  it("reuses an identical record but rejects a same-key content conflict without overwriting it", async () => {
    const { media } = await loadLocalMedia();
    const first = await media.putReviewMedia(mediaInput());
    const reused = await media.putReviewMedia(mediaInput());

    expect(reused).toMatchObject({ recordKey: first.recordKey, created: false, accessCreated: false, ref: first.ref });
    await expect(media.putReviewMedia(mediaInput({ dataUrl: jpegDataUrl }))).rejects.toThrow(/冲突|conflict/i);
    expect(await media.getReviewMedia(first)).toMatchObject({ ...first.ref, base64: Buffer.from("review-media-payload").toString("base64") });
  });

  it("stores one record and one opaque reference when a frame thumbnail and export have identical bytes", async () => {
    const { media, store } = await loadLocalMedia();
    const thumbnail = await media.putReviewMedia(mediaInput({ variant: "thumbnail" }));
    const exported = await media.putReviewMedia(mediaInput({ variant: "exported" }));

    expect(exported).toMatchObject({ recordKey: thumbnail.recordKey, created: false, ref: thumbnail.ref });
    expect(await store.listStoreKeys("media:task_media:frame_media:")).toEqual([thumbnail.recordKey]);
  });

  it("removes only a newly created current record and retains task access until its final record is removed", async () => {
    const { media, store } = await loadLocalMedia();
    const first = await media.putReviewMedia(mediaInput());
    const reused = await media.putReviewMedia(mediaInput());
    const second = await media.putReviewMedia(mediaInput({ frameId: "frame_second", dataUrl: jpegDataUrl }));

    expect(await media.cleanupReviewMediaIfUnreferenced(reused)).toEqual({ deleted: false, accessDeleted: false });
    expect(await media.cleanupReviewMediaIfUnreferenced(first)).toEqual({ deleted: true, accessDeleted: false });
    expect(await media.getReviewMediaLocator(first.ref.id)).toBeUndefined();
    expect(await store.readStoreValue("media-access:task_media")).toMatchObject({ state: "active" });
    expect(await media.cleanupReviewMediaIfUnreferenced(second)).toEqual({ deleted: true, accessDeleted: true });
    expect(await store.readStoreValue("media-access:task_media")).toBeUndefined();
  });

  it("does not delete a record when its cleanup receipt no longer identifies the current bytes", async () => {
    const { media } = await loadLocalMedia();
    const receipt = await media.putReviewMedia(mediaInput());
    const staleReceipt = {
      ...receipt,
      ref: { ...receipt.ref, sha256: "b".repeat(64) },
      expectedSha256: "b".repeat(64)
    };

    await expect(media.cleanupReviewMediaIfUnreferenced(staleReceipt)).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect(await media.verifyReviewMedia(receipt)).toBe(true);
  });

  it("cleans every unreferenced indexed task record through receipt-bound cleanup", async () => {
    const { media, store } = await loadLocalMedia();
    const first = await media.putReviewMedia(mediaInput());
    const second = await media.putReviewMedia(mediaInput({ frameId: "frame_second", dataUrl: jpegDataUrl }));

    expect(await media.cleanupReviewMediaIfUnreferenced(first)).toEqual({ deleted: true, accessDeleted: false });
    expect(await media.cleanupReviewMediaIfUnreferenced(second)).toEqual({ deleted: true, accessDeleted: true });
    expect(await store.listStoreKeys("media:task_media:")).toEqual([]);
    expect(await store.readStoreValue("media-access:task_media")).toBeUndefined();
  });

  it("increments media-access versions without letting a media write revive a recycled task", async () => {
    const { media, store } = await loadLocalMedia();
    await media.putReviewMedia(mediaInput());

    expect(await media.setTaskMediaAccess("task_media", "recycled")).toMatchObject({ state: "recycled", version: 2 });
    await expect(media.putReviewMedia(mediaInput({ frameId: "frame_after_recycle", dataUrl: jpegDataUrl }))).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect(await store.listStoreKeys("media:task_media:")).toEqual(["media:task_media:frame_media:exported"]);
  });

  it("replaces a converted frame data URL with its media reference only", async () => {
    const { media } = await loadLocalMedia();
    const receipt = await media.putReviewMedia(mediaInput({ variant: "thumbnail" }));
    const exported = await media.putReviewMedia(mediaInput({ dataUrl: jpegDataUrl }));
    const frame = {
      id: "frame_media",
      taskId: "task_media",
      submissionRound: 1,
      figmaNodeId: "upload:1",
      pageName: "Uploaded images",
      frameName: "hero.png",
      width: 640,
      height: 480,
      selected: true,
      sortOrder: 1,
      thumbnailUrl: pngDataUrl,
      exportedImageUrl: jpegDataUrl
    };

    const thumbnailConverted = media.withReviewFrameMediaReference(frame, "thumbnail", receipt.ref);
    const converted = media.withReviewFrameMediaReference(thumbnailConverted, "exported", exported.ref);

    expect(converted.thumbnailMedia).toEqual(receipt.ref);
    expect(converted.thumbnailUrl).toBeUndefined();
    expect(converted.exportedMedia).toEqual(exported.ref);
    expect(converted.exportedImageUrl).toBeUndefined();
    expect(JSON.stringify(converted)).not.toContain("data:image/");
  });

  it("keeps PostgreSQL media, access, and index changes atomic across new, reuse, and conditional cleanup paths", async () => {
    const { media, store } = await loadPostgresMedia();
    const first = await media.putReviewMedia(mediaInput());
    const reused = await media.putReviewMedia(mediaInput());
    const second = await media.putReviewMedia(mediaInput({ frameId: "frame_second", dataUrl: jpegDataUrl }));

    expect(reused).toMatchObject({ created: false, recordKey: first.recordKey, ref: first.ref });
    expect(await media.cleanupReviewMediaIfUnreferenced(reused)).toEqual({ deleted: false, accessDeleted: false });
    expect(await media.cleanupReviewMediaIfUnreferenced(first)).toEqual({ deleted: true, accessDeleted: false });
    expect(await store.readStoreValue("media-access:task_media")).toMatchObject({ state: "active", version: 1 });
    expect(await media.cleanupReviewMediaIfUnreferenced(second)).toEqual({ deleted: true, accessDeleted: true });
    expect(await store.readStoreValue("media-access:task_media")).toBeUndefined();
    expect(await store.readStoreValue("media-index:task_media")).toBeUndefined();
  });

  it("rolls back PostgreSQL media creation when an access/index upsert fails", async () => {
    const failure = { upserts: 0, failAt: 2 };
    const { media, store } = await loadPostgresMedia(failure);

    await expect(media.putReviewMedia(mediaInput())).rejects.toThrow("fixture upsert failure");

    expect(await store.readStoreValue("media:task_media:frame_media:exported")).toBeUndefined();
    expect(await store.readStoreValue("media-access:task_media")).toBeUndefined();
    expect(await store.readStoreValue("media-index:task_media")).toBeUndefined();
  });

  it("uses a random opaque media ID and rejects forged receipt bindings across tasks, frames, and variants", async () => {
    const { media } = await loadLocalMedia();
    const first = await media.putReviewMedia(mediaInput());
    const otherTask = await media.putReviewMedia(mediaInput({ taskId: "task_other" }));
    const peer = await media.putReviewMedia(mediaInput({ variant: "thumbnail" }));
    const forgedReceipts = [
      { ...first, taskId: "task_other" },
      { ...first, frameId: "frame_other" },
      { ...first, variant: "thumbnail" as const }
    ];

    expect(first.ref.id).not.toBe(otherTask.ref.id);
    expect(peer.ref.id).toBe(first.ref.id);
    expect(await media.getReviewMediaLocator(first.ref.id)).toMatchObject({
      opaqueId: first.ref.id,
      taskId: "task_media",
      frameId: "frame_media",
      variant: "exported",
      recordKey: first.recordKey,
      generation: first.generation
    });
    for (const forged of forgedReceipts) {
      await expect(media.getReviewMedia(forged)).rejects.toMatchObject({ code: "STORE_CONFLICT" });
      await expect(media.cleanupReviewMediaIfUnreferenced(forged)).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    }
  });

  it("rejects current and peer reuse after access becomes recycled without changing media", async () => {
    const { media, store } = await loadLocalMedia();
    const current = await media.putReviewMedia(mediaInput());
    await media.setTaskMediaAccess("task_media", "recycled");

    await expect(media.putReviewMedia(mediaInput())).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    await expect(media.putReviewMedia(mediaInput({ variant: "thumbnail" }))).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect(await media.verifyReviewMedia(current)).toBe(true);
    expect(await store.listStoreKeys("media:task_media:")).toEqual([current.recordKey]);
  });

  it("treats dimensions as part of both same-key and peer-dedup identity", async () => {
    const { media, store } = await loadLocalMedia();
    const first = await media.putReviewMedia(mediaInput({ variant: "thumbnail", width: 640, height: 480 }));

    await expect(media.putReviewMedia(mediaInput({ variant: "thumbnail", width: 641, height: 480 }))).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    await expect(media.putReviewMedia(mediaInput({ variant: "exported", width: 641, height: 480 }))).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    await expect(media.putReviewMedia(mediaInput({ variant: "exported", width: undefined, height: undefined }))).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect(await store.listStoreKeys("media:task_media:frame_media:")).toEqual([first.recordKey]);
  });

  it("does not clean a receipt-created record while the core review frame still references it", async () => {
    const { media, store } = await loadLocalMedia();
    const receipt = await media.putReviewMedia(mediaInput());
    await store.mutateDb((db: any) => {
      db.frames.push({
        id: "frame_media",
        taskId: "task_media",
        submissionRound: 1,
        figmaNodeId: "upload:1",
        pageName: "Uploaded images",
        frameName: "hero.png",
        width: 640,
        height: 480,
        selected: true,
        sortOrder: 1,
        exportedMedia: receipt.ref
      });
    });

    expect(await media.cleanupReviewMediaIfUnreferenced(receipt)).toEqual({ deleted: false, accessDeleted: false });
    expect(await media.verifyReviewMedia(receipt)).toBe(true);
  });

  it("removes an unreferenced record but preserves a recycled access tombstone with a newer version", async () => {
    const { media, store } = await loadLocalMedia();
    const receipt = await media.putReviewMedia(mediaInput());
    await media.setTaskMediaAccess("task_media", "recycled");

    expect(await media.cleanupReviewMediaIfUnreferenced(receipt)).toEqual({ deleted: true, accessDeleted: false });
    expect(await store.readStoreValue("media-access:task_media")).toMatchObject({ state: "recycled", version: 2 });
  });

  it("rolls back the core review file and media direct key together when local atomic persistence is interrupted", async () => {
    const store = await loadLocalStore();
    const key = "media:task_atomic:frame_atomic:exported";
    const originalRename = fs.renameSync;
    let dataRenames = 0;
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation(((source: fs.PathLike, target: fs.PathLike) => {
      if (String(target).endsWith(".json") && ++dataRenames === 2) throw new Error("interrupted atomic media write");
      return originalRename(source, target);
    }) as typeof fs.renameSync);

    await expect(store.mutateDbWithStore([key], ({ database, store: direct }: any) => {
      database.frames.push({ id: "frame_atomic", taskId: "task_atomic", submissionRound: 1, figmaNodeId: "upload:1", pageName: "Uploaded", frameName: "atomic.png", width: 1, height: 1, selected: true, sortOrder: 1 });
      direct.write(key, { id: "media_atomic" });
    })).rejects.toThrow("interrupted atomic media write");
    renameSpy.mockRestore();

    expect((await store.readDb()).frames).toEqual([]);
    expect(await store.readStoreValue(key)).toBeUndefined();
  });

  it("replays committed media and review-core journal state, including a media deletion", async () => {
    const { media, store } = await loadLocalMedia();
    const receipt = await media.putReviewMedia(mediaInput());
    const directory = path.dirname(process.env.REVIEWS_DB_PATH!);
    const journalPath = path.join(directory, "store", "direct-store-transaction.json");
    const record = await media.getReviewMedia(receipt);
    const locator = await media.getReviewMediaLocator(receipt.ref.id);
    const access = await store.readStoreValue("media-access:task_media");
    const index = await store.readStoreValue("media-index:task_media");
    await store.mutateDb((db: any) => {
      db.frames.push({ id: "frame_media", taskId: "task_media", submissionRound: 1, figmaNodeId: "upload:1", pageName: "Uploaded", frameName: "hero.png", width: 640, height: 480, selected: true, sortOrder: 1, exportedMedia: receipt.ref });
    });
    const before = await store.readDb();
    const after = { ...before, frames: [] };
    const fileFor = (key: string) => key === "reviews"
      ? process.env.REVIEWS_DB_PATH!
      : key.startsWith("media:")
        ? path.join(directory, "media", "task_media", "frame_media", "exported.json")
        : path.join(directory, "store", `${Buffer.from(key).toString("base64url")}.json`);
    for (const key of [receipt.recordKey, `media-id:${receipt.ref.id}`, "media-access:task_media", "media-index:task_media"]) fs.rmSync(fileFor(key), { force: true });
    fs.writeFileSync(journalPath, JSON.stringify({
      version: 1,
      state: "committed",
      changes: [
        { key: "reviews", beforeExists: true, before, afterExists: true, after },
        { key: receipt.recordKey, beforeExists: true, before: record, afterExists: false },
        { key: `media-id:${receipt.ref.id}`, beforeExists: true, before: locator, afterExists: false },
        { key: "media-access:task_media", beforeExists: true, before: access, afterExists: false },
        { key: "media-index:task_media", beforeExists: true, before: index, afterExists: false }
      ]
    }));

    expect(await store.readStoreValue(receipt.recordKey)).toBeUndefined();
    expect(await store.readStoreValue(`media-id:${receipt.ref.id}`)).toBeUndefined();
    expect(await store.readStoreValue("media-access:task_media")).toBeUndefined();
    expect(await store.readStoreValue("media-index:task_media")).toBeUndefined();
    expect((await store.readDb()).frames).toEqual([]);
    expect(fs.existsSync(journalPath)).toBe(false);
  });

  it("rolls back prepared review-core and media creation journal state together", async () => {
    const { media, store } = await loadLocalMedia();
    const receipt = await media.putReviewMedia(mediaInput());
    const directory = path.dirname(process.env.REVIEWS_DB_PATH!);
    const journalPath = path.join(directory, "store", "direct-store-transaction.json");
    const record = await media.getReviewMedia(receipt);
    const locator = await media.getReviewMediaLocator(receipt.ref.id);
    const access = await store.readStoreValue("media-access:task_media");
    const index = await store.readStoreValue("media-index:task_media");
    const before = await store.readDb();
    const after = { ...before, frames: [{ id: "frame_media", taskId: "task_media", submissionRound: 1, figmaNodeId: "upload:1", pageName: "Uploaded", frameName: "hero.png", width: 640, height: 480, selected: true, sortOrder: 1, exportedMedia: receipt.ref }] };
    fs.writeFileSync(journalPath, JSON.stringify({
      version: 1,
      state: "prepared",
      changes: [
        { key: "reviews", beforeExists: true, before, afterExists: true, after },
        { key: receipt.recordKey, beforeExists: false, afterExists: true, after: record },
        { key: `media-id:${receipt.ref.id}`, beforeExists: false, afterExists: true, after: locator },
        { key: "media-access:task_media", beforeExists: false, afterExists: true, after: access },
        { key: "media-index:task_media", beforeExists: false, afterExists: true, after: index }
      ]
    }));

    expect(await store.readStoreValue(receipt.recordKey)).toBeUndefined();
    expect(await store.readStoreValue(`media-id:${receipt.ref.id}`)).toBeUndefined();
    expect((await store.readDb()).frames).toEqual([]);
    expect(fs.existsSync(journalPath)).toBe(false);
  });

  it.each(["recycled", "purged"] as const)("also denies current and peer reuse after %s access in the PostgreSQL fixture", async (state) => {
    const { media, store } = await loadPostgresMedia();
    const receipt = await media.putReviewMedia(mediaInput());
    await media.setTaskMediaAccess("task_media", state);

    await expect(media.putReviewMedia(mediaInput())).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    await expect(media.putReviewMedia(mediaInput({ variant: "thumbnail" }))).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect(await store.readStoreValue(receipt.recordKey)).toMatchObject({ id: receipt.ref.id });
  });

  it("commits core review and direct media changes together in the PostgreSQL transaction fixture", async () => {
    const { store } = await loadPostgresMedia();
    const key = "media:task_atomic:frame_atomic:exported";

    await store.mutateDbWithStore([key], ({ database, store: direct }: any) => {
      database.frames.push({ id: "frame_atomic", taskId: "task_atomic", submissionRound: 1, figmaNodeId: "upload:1", pageName: "Uploaded", frameName: "atomic.png", width: 1, height: 1, selected: true, sortOrder: 1 });
      direct.write(key, { id: "media_atomic" });
    });

    expect((await store.readDb()).frames).toHaveLength(1);
    expect(await store.readStoreValue(key)).toEqual({ id: "media_atomic" });
  });

  it("rolls back both core reviews and direct records when the direct PostgreSQL write fails", async () => {
    const failure = { upserts: 0, failAt: 2 };
    const { store } = await loadPostgresMedia(failure);
    const key = "media:task_rollback:frame_rollback:exported";

    await expect(store.mutateDbWithStore([key], ({ database, store: direct }: any) => {
      database.frames.push({ id: "frame_rollback", taskId: "task_rollback", submissionRound: 1, figmaNodeId: "upload:1", pageName: "Uploaded", frameName: "rollback.png", width: 1, height: 1, selected: true, sortOrder: 1 });
      direct.write(key, { id: "media_rollback" });
    })).rejects.toThrow("fixture upsert failure");

    expect((await store.readDb()).frames).toEqual([]);
    expect(await store.readStoreValue(key)).toBeUndefined();
  });

  it("locks mutateDbWithStore keys in deterministic reviews, a, z order", async () => {
    const failure = { upserts: 0, locks: [] as string[] };
    const { store } = await loadPostgresMedia(failure);

    await store.mutateDbWithStore(["z-key", "a-key"], () => undefined);

    expect(failure.locks.filter((key) => key !== "emke_recycled_review_fence_schema_v1")).toEqual(["reviews", "a-key", "z-key"]);
  });

  it("deduplicates only physical bytes globally while retaining independent task records and locators", async () => {
    const { media, store } = await loadLocalMedia();
    const first = await media.putReviewMedia(mediaInput());
    const second = await media.putReviewMedia(mediaInput({ taskId: "task_other", frameId: "frame_other", width: 1, height: 1 }));

    const firstRecord = await store.readStoreValue<any>(first.recordKey);
    const secondRecord = await store.readStoreValue<any>(second.recordKey);
    expect(first.ref.id).not.toBe(second.ref.id);
    expect(first.recordKey).not.toBe(second.recordKey);
    expect(firstRecord).not.toHaveProperty("base64");
    expect(secondRecord).not.toHaveProperty("base64");
    expect(firstRecord.blobKey).toBe(secondRecord.blobKey);
    expect(await store.readStoreValue(firstRecord.blobKey)).toMatchObject({ mimeType: "image/png", base64: Buffer.from("review-media-payload").toString("base64") });
    expect(await store.listStoreKeys("media-blob:")).toEqual([firstRecord.blobKey]);
  });

  it("retains a shared blob until its final logical record is safely cleaned", async () => {
    const { media, store } = await loadLocalMedia();
    const first = await media.putReviewMedia(mediaInput());
    const second = await media.putReviewMedia(mediaInput({ taskId: "task_other", frameId: "frame_other" }));
    const blobKey = (await media.getReviewMedia(first)).blobKey;

    expect(await media.cleanupReviewMediaIfUnreferenced(first)).toEqual({ deleted: true, accessDeleted: true });
    expect(await store.readStoreValue(blobKey)).toBeDefined();
    expect(await media.cleanupReviewMediaIfUnreferenced(second)).toEqual({ deleted: true, accessDeleted: true });
    expect(await store.readStoreValue(blobKey)).toBeUndefined();
    expect(await store.readStoreValue(`media-blob-index:${blobKey.slice("media-blob:".length)}`)).toBeUndefined();
  });

  it("exposes strict access transitions and a direct opaque read without review or prefix scans", async () => {
    const { media, store } = await loadLocalMedia();
    const receipt = await media.putReviewMedia(mediaInput());
    const blobKey = (await media.getReviewMedia(receipt)).blobKey;
    const reads: string[] = [];
    const originalRead = store.readStoreValue;
    const originalList = store.listStoreKeys;
    const readSpy = vi.spyOn(store, "readStoreValue").mockImplementation(async (key: string) => {
      reads.push(key);
      return originalRead(key);
    });
    const listSpy = vi.spyOn(store, "listStoreKeys");

    expect(await media.getTaskMediaAccess("task_media")).toMatchObject({ state: "active", version: 1 });
    expect(await store.mutateDirectStore(["media-access:task_media"], (direct: any) => media.transitionTaskMediaAccessInStore(direct, {
      taskId: "task_media", expectedState: "active", state: "recycled", now: "2026-08-12T00:00:00.000Z"
    }))).toMatchObject({ state: "recycled", version: 2 });
    await expect(store.mutateDirectStore(["media-access:task_media"], (direct: any) => media.transitionTaskMediaAccessInStore(direct, {
      taskId: "task_media", expectedState: "active", state: "purged", now: "2026-08-12T00:00:01.000Z"
    }))).rejects.toMatchObject({ code: "STORE_CONFLICT" });

    reads.length = 0;
    expect(await media.getReviewMediaByOpaqueId(receipt.ref.id)).toMatchObject({ id: receipt.ref.id, blobKey: expect.any(String) });
    expect(reads).toEqual([`media-id:${receipt.ref.id}`, receipt.recordKey, blobKey]);
    expect(reads).not.toContain("reviews");
    expect(listSpy).not.toHaveBeenCalled();
    readSpy.mockRestore();
    listSpy.mockRestore();
  });

  it("creates a strict task media store plan and purges its records, locators, blob refs, and index while retaining a purged tombstone", async () => {
    const { media, store } = await loadLocalMedia();
    const receipt = await media.putReviewMedia(mediaInput());
    const plan = await media.planTaskMediaStoreKeys("task_media");

    expect(plan).toEqual(expect.arrayContaining([receipt.recordKey, `media-id:${receipt.ref.id}`, "media-index:task_media", "media-access:task_media"]));
    await store.mutateDbWithStore(plan, ({ store: direct }: any) => media.deleteTaskMediaInStore(direct, "task_media"));
    expect(await store.readStoreValue(receipt.recordKey)).toBeUndefined();
    expect(await store.readStoreValue(`media-id:${receipt.ref.id}`)).toBeUndefined();
    expect(await store.readStoreValue("media-index:task_media")).toBeUndefined();
    expect(await store.readStoreValue("media-access:task_media")).toMatchObject({ state: "purged", version: 2 });
  });

  it("refuses public task-level media purge while a core frame still references the opaque media", async () => {
    const { media, store } = await loadLocalMedia();
    const receipt = await media.putReviewMedia(mediaInput());
    const plan = await media.planTaskMediaStoreKeys("task_media");
    await store.mutateDbWithStore(plan, ({ database }: any) => {
      database.frames.push({ id: "frame_media", taskId: "task_media", submissionRound: 1, figmaNodeId: "upload:1", pageName: "Uploaded", frameName: "safe.png", width: 640, height: 480, selected: true, sortOrder: 1, exportedMedia: receipt.ref });
    });

    await expect(media.deleteTaskMediaIfUnreferenced("task_media")).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect(await store.readStoreValue(receipt.recordKey)).toBeDefined();
    expect(await store.readStoreValue(`media-id:${receipt.ref.id}`)).toBeDefined();
  });

  it("removes empty local media frame and task directories after the final direct record deletion", async () => {
    const { media } = await loadLocalMedia();
    const receipt = await media.putReviewMedia(mediaInput());
    const frameDirectory = path.join(path.dirname(process.env.REVIEWS_DB_PATH!), "media", "task_media", "frame_media");
    const taskDirectory = path.dirname(frameDirectory);

    expect(fs.existsSync(frameDirectory)).toBe(true);
    await media.cleanupReviewMediaIfUnreferenced(receipt);
    expect(fs.existsSync(frameDirectory)).toBe(false);
    expect(fs.existsSync(taskDirectory)).toBe(false);
  });
});
