import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEmptyDb, mutateDb, readDb, readStoreValue, writeStoreValue } from "../server/db.js";
import { getReviewMedia, getReviewMediaByOpaqueId, mediaRecordKey, putReviewMedia, taskMediaAccessKey } from "../server/services/reviewMedia.js";
import { migrateReviewMediaStorage, prepareInlineFrameMedia, setMediaMigrationBeforeCoreCommitForTest } from "../server/services/reviewMediaMigration.js";

const directories: string[] = [];
const image = `data:image/png;base64,${Buffer.from("migration-payload").toString("base64")}`;

afterEach(() => {
  setMediaMigrationBeforeCoreCommitForTest(undefined);
  delete process.env.REVIEWS_DB_PATH;
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function useLocalStore() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "emke-media-migration-"));
  directories.push(directory);
  process.env.REVIEWS_DB_PATH = path.join(directory, "reviews.json");
}

function inlineFrame(overrides: Record<string, unknown> = {}) {
  return {
    id: "frame_migration",
    taskId: "task_migration",
    submissionRound: 1,
    figmaNodeId: "upload_1",
    pageName: "Uploaded",
    frameName: "hero.png",
    width: 640,
    height: 480,
    thumbnailUrl: image,
    exportedImageUrl: image,
    selected: true,
    sortOrder: 0,
    ...overrides
  };
}

describe("review media migration", () => {
  it("writes and verifies inline frame bytes before returning a reference-only frame", async () => {
    useLocalStore();

    const prepared = await prepareInlineFrameMedia(inlineFrame());

    expect(prepared.frame).toMatchObject({ thumbnailMedia: expect.any(Object), exportedMedia: expect.any(Object) });
    expect(prepared.frame.thumbnailUrl).toBeUndefined();
    expect(prepared.frame.exportedImageUrl).toBeUndefined();
    expect(prepared.frame.thumbnailMedia).toEqual(prepared.frame.exportedMedia);
    expect(await getReviewMedia(prepared.receipts[0]!)).toMatchObject({ taskId: "task_migration", frameId: "frame_migration" });
  });

  it("dry-runs without changing historical inline data and applies only after verified conversion", async () => {
    useLocalStore();
    await mutateDb((db) => {
      Object.assign(db, createEmptyDb());
      db.tasks.push({ id: "task_migration", title: "Migration", contentType: "官网 Banner", description: "", source: "upload", status: "draft", priority: "普通", submitterName: "Hale", submitterRole: "设计师", createdAt: "2026-08-12T00:00:00.000Z", updatedAt: "2026-08-12T00:00:00.000Z", submissionRound: 1 });
      db.frames.push(inlineFrame());
    });

    expect(await migrateReviewMediaStorage({ dryRun: true, batchSize: 1 })).toMatchObject({ scannedFrames: 1, migratedFrames: 0, remainingInlineCharacters: image.length * 2 });
    expect((await readDb()).frames[0]?.exportedImageUrl).toBe(image);

    expect(await migrateReviewMediaStorage({ dryRun: false, batchSize: 1 })).toMatchObject({ scannedFrames: 1, migratedFrames: 1, remainingInlineCharacters: 0 });
    expect((await readDb()).frames[0]).toMatchObject({ exportedMedia: expect.any(Object), thumbnailMedia: expect.any(Object) });
    expect((await readDb()).frames[0]?.exportedImageUrl).toBeUndefined();
  });

  it("preserves external HTTPS URLs and malformed historical values", async () => {
    useLocalStore();
    const frame = inlineFrame({ thumbnailUrl: "https://images.example/thumbnail.png", exportedImageUrl: "not-a-data-url" });

    const prepared = await prepareInlineFrameMedia(frame);

    expect(prepared.frame.thumbnailUrl).toBe("https://images.example/thumbnail.png");
    expect(prepared.frame.exportedImageUrl).toBe("not-a-data-url");
    expect(prepared.receipts).toEqual([]);
  });

  it("refuses an applied migration with malformed inline data and preserves the readable core frame", async () => {
    useLocalStore();
    const malformed = inlineFrame({ exportedImageUrl: "data:image/png;base64,not-valid" });
    await mutateDb((db) => {
      Object.assign(db, createEmptyDb());
      db.tasks.push({ id: "task_migration", title: "Migration", contentType: "官网 Banner", description: "", source: "upload", status: "draft", priority: "普通", submitterName: "Hale", submitterRole: "设计师", createdAt: "2026-08-12T00:00:00.000Z", updatedAt: "2026-08-12T00:00:00.000Z", submissionRound: 1 });
      db.frames.push(malformed);
    });

    await expect(migrateReviewMediaStorage({ dryRun: false, batchSize: 1 })).rejects.toMatchObject({ code: "MEDIA_MIGRATION_INCOMPLETE" });
    expect((await readDb()).frames[0]?.exportedImageUrl).toBe("data:image/png;base64,not-valid");
  });

  it("advances through bounded batches until a fresh read has no inline data and then reruns idempotently", async () => {
    useLocalStore();
    await mutateDb((db) => {
      Object.assign(db, createEmptyDb());
      db.tasks.push({ id: "task_migration", title: "Migration", contentType: "官网 Banner", description: "", source: "upload", status: "draft", priority: "普通", submitterName: "Hale", submitterRole: "设计师", createdAt: "2026-08-12T00:00:00.000Z", updatedAt: "2026-08-12T00:00:00.000Z", submissionRound: 1 });
      db.frames.push(inlineFrame(), inlineFrame({ id: "frame_second", figmaNodeId: "upload_2", frameName: "second.png" }));
    });

    expect(await migrateReviewMediaStorage({ dryRun: false, batchSize: 1 })).toMatchObject({ scannedFrames: 1, migratedFrames: 1, remainingInlineCharacters: image.length * 2, complete: false });
    expect(await migrateReviewMediaStorage({ dryRun: false, batchSize: 1 })).toMatchObject({ scannedFrames: 1, migratedFrames: 1, remainingInlineCharacters: 0, complete: true });
    expect(await migrateReviewMediaStorage({ dryRun: false, batchSize: 1 })).toMatchObject({ scannedFrames: 0, migratedFrames: 0, remainingInlineCharacters: 0 });
  });

  it("preserves concurrent non-media frame edits while replacing only inline media fields", async () => {
    useLocalStore();
    await mutateDb((db) => {
      Object.assign(db, createEmptyDb());
      db.tasks.push({ id: "task_migration", title: "Migration", contentType: "官网 Banner", description: "", source: "upload", status: "draft", priority: "普通", submitterName: "Hale", submitterRole: "设计师", createdAt: "2026-08-12T00:00:00.000Z", updatedAt: "2026-08-12T00:00:00.000Z", submissionRound: 1 });
      db.frames.push(inlineFrame());
    });
    setMediaMigrationBeforeCoreCommitForTest(async () => {
      await mutateDb((db) => {
        const frame = db.frames[0]!;
        frame.frameName = "renamed-during-migration.png";
        frame.selected = false;
        frame.sortOrder = 9;
      });
    });

    await expect(migrateReviewMediaStorage({ dryRun: false, batchSize: 1 })).resolves.toMatchObject({ migratedFrames: 1, complete: true });
    expect((await readDb()).frames[0]).toMatchObject({ frameName: "renamed-during-migration.png", selected: false, sortOrder: 9, thumbnailMedia: expect.any(Object), exportedMedia: expect.any(Object) });
  });

  it("fences a worker that loses its lease before core commit and retains the new owner lease", async () => {
    useLocalStore();
    await mutateDb((db) => {
      Object.assign(db, createEmptyDb());
      db.tasks.push({ id: "task_migration", title: "Migration", contentType: "官网 Banner", description: "", source: "upload", status: "draft", priority: "普通", submitterName: "Hale", submitterRole: "设计师", createdAt: "2026-08-12T00:00:00.000Z", updatedAt: "2026-08-12T00:00:00.000Z", submissionRound: 1 });
      db.frames.push(inlineFrame());
    });
    setMediaMigrationBeforeCoreCommitForTest(async () => {
      setMediaMigrationBeforeCoreCommitForTest(undefined);
      await writeStoreValue("media-migration:lease", { token: "replacement-owner", expiresAt: new Date(Date.now() + 60_000).toISOString() });
    });

    await expect(migrateReviewMediaStorage({ dryRun: false, batchSize: 1 })).rejects.toMatchObject({ code: "MEDIA_MIGRATION_BUSY" });
    expect((await readDb()).frames[0]).toMatchObject({ thumbnailUrl: image, exportedImageUrl: image });
    expect(await readStoreValue("media-migration:lease")).toMatchObject({ token: "replacement-owner" });
    expect(await readStoreValue(mediaRecordKey("task_migration", "frame_migration", "thumbnail"))).toBeUndefined();
  });

  it("does not apply prepared media after recycle wins the write-generation race", async () => {
    useLocalStore();
    await mutateDb((db) => {
      Object.assign(db, createEmptyDb());
      db.tasks.push({ id: "task_migration", title: "Migration", contentType: "官网 Banner", description: "", source: "upload", status: "draft", priority: "普通", submitterName: "Hale", submitterRole: "设计师", createdAt: "2026-08-12T00:00:00.000Z", updatedAt: "2026-08-12T00:00:00.000Z", submissionRound: 1, writeGeneration: 1 });
      db.frames.push(inlineFrame());
    });
    setMediaMigrationBeforeCoreCommitForTest(async () => {
      await mutateDb((db) => {
        const task = db.tasks[0]!;
        task.status = "recycled";
        task.writeGeneration = 2;
      });
    });

    await expect(migrateReviewMediaStorage({ dryRun: false, batchSize: 1 })).rejects.toMatchObject({ code: "MEDIA_MIGRATION_INCOMPLETE" });
    expect((await readDb()).tasks[0]).toMatchObject({ status: "recycled", writeGeneration: 2 });
    expect((await readDb()).frames[0]).toMatchObject({ thumbnailUrl: image, exportedImageUrl: image });
    expect(await readStoreValue(mediaRecordKey("task_migration", "frame_migration", "thumbnail"))).toBeUndefined();
  });

  it("recovers an unreferenced media record left before core commit when the inline image changes", async () => {
    useLocalStore();
    const oldReceipt = await putReviewMedia({ taskId: "task_migration", frameId: "frame_migration", variant: "thumbnail", dataUrl: image, width: 640, height: 480 });
    const replacement = `data:image/png;base64,${Buffer.from("replacement-payload").toString("base64")}`;
    await mutateDb((db) => {
      Object.assign(db, createEmptyDb());
      db.tasks.push({ id: "task_migration", title: "Migration", contentType: "官网 Banner", description: "", source: "upload", status: "draft", priority: "普通", submitterName: "Hale", submitterRole: "设计师", createdAt: "2026-08-12T00:00:00.000Z", updatedAt: "2026-08-12T00:00:00.000Z", submissionRound: 1 });
      db.frames.push(inlineFrame({ thumbnailUrl: replacement, exportedImageUrl: undefined }));
    });

    await expect(migrateReviewMediaStorage({ dryRun: false, batchSize: 1 })).resolves.toMatchObject({ migratedFrames: 1, complete: true });
    expect(await getReviewMediaByOpaqueId(oldReceipt.opaqueId)).toBeUndefined();
    expect((await readDb()).frames[0]).toMatchObject({ thumbnailMedia: expect.objectContaining({ id: expect.not.stringMatching(oldReceipt.opaqueId) }) });
  });

  it("cleans the first prepared variant when the second inline variant is malformed", async () => {
    useLocalStore();
    const malformed = inlineFrame({ exportedImageUrl: "data:image/png;base64,not-valid" });
    await expect(prepareInlineFrameMedia(malformed)).rejects.toThrow();

    expect(await readStoreValue(mediaRecordKey("task_migration", "frame_migration", "thumbnail"))).toBeUndefined();
    expect(await readStoreValue(taskMediaAccessKey("task_migration"))).toBeUndefined();
  });
});
