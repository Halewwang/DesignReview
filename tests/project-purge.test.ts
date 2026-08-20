import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDeletion, ReviewTask } from "../server/types.js";

const temporaryDirectories: string[] = [];
const pngDataUrl = `data:image/png;base64,${Buffer.from("project-purge-shared-image").toString("base64")}`;

function deletion(deletedAt = "2026-08-13T00:00:00.000Z"): ProjectDeletion {
  return {
    deletedAt,
    purgeAfter: "2026-08-20T00:00:00.000Z",
    deletedById: "designer.delete",
    deletedByName: "Deleted Actor Name Must Not Persist",
    deletedByRole: "设计师",
    deleteReason: "Sensitive deletion reason that must never reach the certificate",
    deletedFromStatus: "final_review"
  };
}

function recycledTask(id = "task_purge"): ReviewTask {
  return {
    id,
    title: "Highly confidential project title",
    contentType: "官网 Banner",
    description: "Confidential source description",
    source: "upload",
    status: "recycled",
    priority: "普通",
    submitterName: "Original designer",
    submitterId: "designer.owner",
    ownerMigrationState: "mapped",
    submitterRole: "设计师",
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-13T00:00:00.000Z",
    submissionRound: 3,
    writeGeneration: 4,
    deletion: deletion()
  };
}

async function loadLocalPurge() {
  vi.resetModules();
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "emke-project-purge-"));
  temporaryDirectories.push(directory);
  process.env.REVIEWS_DB_PATH = path.join(directory, "reviews.json");
  const db = await import("../server/db.js");
  const media = await import("../server/services/reviewMedia.js");
  const purge = await import("../server/services/projectPurge.js");
  return { directory, db, media, purge };
}

async function seedCompleteProject() {
  const context = await loadLocalPurge();
  const { db, media } = context;
  await db.mutateDb((database) => {
    Object.assign(database, db.createEmptyDb());
    database.tasks.push({ ...recycledTask(), status: "final_review", deletion: undefined }, {
      ...recycledTask("task_keep"),
      title: "Unrelated project",
      status: "department_review",
      updatedAt: "2026-08-14T00:00:00.000Z",
      deletion: undefined
    });
    database.submissions.push(
      { id: "submission-target", taskId: "task_purge", submissionRound: 3, createdAt: "2026-08-12T00:00:00.000Z" },
      { id: "submission-keep", taskId: "task_keep", submissionRound: 1, createdAt: "2026-08-12T00:00:00.000Z" }
    );
    database.frames.push(
      { id: "frame-target", taskId: "task_purge", submissionRound: 3, figmaNodeId: "upload:target", pageName: "Secret", frameName: "secret.png", width: 640, height: 480, selected: true, sortOrder: 0 },
      { id: "frame-keep", taskId: "task_keep", submissionRound: 1, figmaNodeId: "upload:keep", pageName: "Keep", frameName: "keep.png", width: 640, height: 480, selected: true, sortOrder: 0 }
    );
    database.results.push(
      { id: "result-target", taskId: "task_purge", submissionRound: 3, totalScore: 22, conclusion: "secret AI conclusion", dimensionScores: {} as any, rawAiResponse: { secret: "raw AI output" }, createdAt: "2026-08-12T00:00:00.000Z" },
      { id: "result-keep", taskId: "task_keep", submissionRound: 1, totalScore: 88, conclusion: "keep", dimensionScores: {} as any, rawAiResponse: {}, createdAt: "2026-08-12T00:00:00.000Z" }
    );
    database.issues.push(
      { id: "issue-target", taskId: "task_purge", frameId: "frame-target", reviewResultId: "result-target", submissionRound: 3, title: "secret issue", type: "排版规范", severity: "严重", description: "private reviewer content", suggestion: "private suggestion", relatedStandardSource: "private", relatedStandardSection: "private", mustFix: true, resolutionStatus: "待解决", createdAt: "2026-08-12T00:00:00.000Z" },
      { id: "issue-keep", taskId: "task_keep", frameId: "frame-keep", reviewResultId: "result-keep", submissionRound: 1, title: "keep", type: "排版规范", severity: "建议", description: "keep", suggestion: "keep", relatedStandardSource: "keep", relatedStandardSection: "keep", mustFix: false, resolutionStatus: "待解决", createdAt: "2026-08-12T00:00:00.000Z" }
    );
    database.issueModerations.push(
      { id: "moderation-target", taskId: "task_purge", issueId: "issue-target", submissionRound: 3, action: "exclude", reason: "private moderation", before: {}, after: {}, actorName: "Lead", actorRole: "部门负责人", createdAt: "2026-08-12T00:00:00.000Z" },
      { id: "moderation-indirect", taskId: "malformed-legacy-task" as any, issueId: "issue-target", submissionRound: 3, action: "update", reason: "private malformed moderation", before: {}, after: {}, actorName: "Lead", actorRole: "部门负责人", createdAt: "2026-08-12T00:00:00.000Z" }
    );
    database.operationReviews.push({ id: "operation-target", taskId: "task_purge", submissionRound: 3, reviewerName: "Operations", comment: "private operations comment", focus: "private", createdAt: "2026-08-12T00:00:00.000Z" });
    database.reviewReturns.push({ id: "return-target", taskId: "task_purge", submissionRound: 3, kind: "design_revision", fromStage: "final_review", targetStage: "designer", reason: "private return", status: "cancelled", actorName: "Lead", actorRole: "部门负责人", finalReviewShareId: "share-target", createdAt: "2026-08-12T00:00:00.000Z" });
    database.finalReviewShares.push({ id: "share-target", taskId: "task_purge", submissionRound: 3, publicId: "public-private", status: "revoked", createdAt: "2026-08-12T00:00:00.000Z", expiresAt: "2026-08-19T00:00:00.000Z" });
    database.finalReviewAnnotations.push(
      { id: "annotation-target", taskId: "task_purge", shareId: "share-target", frameId: "frame-target", submissionRound: 3, kind: "must_fix", annotation: { type: "point", xPercent: 50, yPercent: 50 }, comment: "private final annotation", reviewerName: "Final", status: "cancelled", draft: false, createdAt: "2026-08-12T00:00:00.000Z" },
      { id: "annotation-indirect", taskId: "malformed-legacy-task" as any, shareId: "share-target", frameId: "frame-target", submissionRound: 3, kind: "supplemental", annotation: { type: "point", xPercent: 50, yPercent: 50 }, comment: "private indirect annotation", reviewerName: "Final", status: "cancelled", draft: false, createdAt: "2026-08-12T00:00:00.000Z" }
    );
    database.directorDecisions.push({ id: "decision-target", taskId: "task_purge", submissionRound: 3, reviewerName: "Director", decision: "退回", reason: "private decision", createdAt: "2026-08-12T00:00:00.000Z" });
    database.logs.push({ id: "log-target", taskId: "task_purge", actorName: "Lead", actorRole: "部门负责人", action: "private audit event", createdAt: "2026-08-12T00:00:00.000Z" });
    database.jobs.push({ id: "job-target", taskId: "task_purge", submissionRound: 3, status: "cancelled", stage: "cancelled", attempt: 1, actorName: "Designer", actorRole: "设计师", createdAt: "2026-08-12T00:00:00.000Z", updatedAt: "2026-08-12T00:00:00.000Z" });
    database.sessions.push({ id: "session-keep", tokenHash: "hash", role: "设计师", name: "Keep account", userId: "account-keep", createdAt: "2026-08-12T00:00:00.000Z", expiresAt: "2026-08-19T00:00:00.000Z" });
  });
  const targetMedia = await media.putReviewMedia({ taskId: "task_purge", frameId: "frame-target", variant: "exported", dataUrl: pngDataUrl, width: 640, height: 480 });
  const keepMedia = await media.putReviewMedia({ taskId: "task_keep", frameId: "frame-keep", variant: "exported", dataUrl: pngDataUrl, width: 640, height: 480 });
  await db.mutateDb((database) => {
    database.frames.find((frame) => frame.id === "frame-target")!.exportedMedia = targetMedia.ref;
    database.frames.find((frame) => frame.id === "frame-keep")!.exportedMedia = keepMedia.ref;
    const task = database.tasks.find((item) => item.id === "task_purge")!;
    task.status = "recycled";
    task.deletion = deletion();
    task.updatedAt = "2026-08-13T00:00:00.000Z";
  });
  await media.setTaskMediaAccess("task_purge", "recycled");
  await db.writeStoreValue("account:keep", { id: "account-keep", displayName: "Keep account" });
  return { ...context, targetMedia, keepMedia };
}

afterEach(() => {
  delete process.env.REVIEWS_DB_PATH;
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("project purge", () => {
  it("removes every project record and direct media reference, keeps shared bytes and unrelated accounts or sessions, and leaves a content-free certificate", async () => {
    const { db, media, purge, targetMedia, keepMedia } = await seedCompleteProject();

    const result = await purge.purgeProject({ taskId: "task_purge", expectedUpdatedAt: "2026-08-13T00:00:00.000Z", purgeType: "administrator", now: "2026-08-20T00:00:00.000Z" });

    expect(result).toEqual({
      purged: true,
      certificate: {
        projectId: "task_purge",
        deletedById: "designer.delete",
        deletedByRole: "设计师",
        deletedAt: "2026-08-13T00:00:00.000Z",
        purgedAt: "2026-08-20T00:00:00.000Z",
        priorStatus: "final_review",
        purgeType: "administrator"
      }
    });
    const database = await db.readDb();
    expect(database.tasks.map((task) => task.id)).toEqual(["task_keep"]);
    expect(database.sessions).toEqual([expect.objectContaining({ id: "session-keep", userId: "account-keep" })]);
    for (const rows of [database.submissions, database.frames, database.results, database.issues, database.issueModerations, database.operationReviews, database.reviewReturns, database.finalReviewShares, database.finalReviewAnnotations, database.directorDecisions, database.logs, database.jobs]) {
      expect(rows).not.toEqual(expect.arrayContaining([expect.objectContaining({ taskId: "task_purge" })]));
    }
    expect(database.issueModerations.find((item) => item.id === "moderation-indirect")).toBeUndefined();
    expect(database.finalReviewAnnotations.find((item) => item.id === "annotation-indirect")).toBeUndefined();
    expect(await db.readStoreValue(targetMedia.recordKey)).toBeUndefined();
    expect(await db.readStoreValue(`media-id:${targetMedia.ref.id}`)).toBeUndefined();
    expect(await db.readStoreValue("media-index:task_purge")).toBeUndefined();
    expect(await db.readStoreValue("media-access:task_purge")).toBeUndefined();
    expect(await db.readStoreValue("purge-journal:task_purge")).toBeUndefined();
    expect(await db.readStoreValue(keepMedia.recordKey)).toBeDefined();
    expect(await media.verifyReviewMedia(keepMedia)).toBe(true);
    expect(await db.readStoreValue("account:keep")).toEqual({ id: "account-keep", displayName: "Keep account" });
    const certificate = await db.readStoreValue("deletion-certificate:task_purge");
    expect(Object.keys(certificate as object).sort()).toEqual(["deletedAt", "deletedById", "deletedByRole", "priorStatus", "projectId", "purgeType", "purgedAt"]);
    expect(JSON.stringify(certificate)).not.toMatch(/Highly confidential|Sensitive deletion|Deleted Actor Name|secret AI|private reviewer|project-purge-shared-image/);
  });

  it("is idempotent only after a safe certificate exists, while missing, active, and stale projects remain unchanged", async () => {
    const { db, purge } = await seedCompleteProject();
    const first = await purge.purgeProject({ taskId: "task_purge", expectedUpdatedAt: "2026-08-13T00:00:00.000Z", purgeType: "scheduled", now: "2026-08-20T00:00:00.000Z" });
    const repeated = await purge.purgeProject({ taskId: "task_purge", expectedUpdatedAt: "2026-08-01T00:00:00.000Z", purgeType: "catch_up", now: "2026-08-20T01:00:00.000Z" });
    expect(repeated).toEqual({ purged: false, certificate: first.certificate });
    await expect(purge.purgeProject({ taskId: "missing_task", purgeType: "scheduled", now: "2026-08-20T00:00:00.000Z" })).rejects.toMatchObject({ code: "PROJECT_PURGE_NOT_FOUND" });

    const before = structuredClone(await db.readDb());
    await expect(purge.purgeProject({ taskId: "task_keep", expectedUpdatedAt: "2026-08-14T00:00:00.000Z", purgeType: "administrator", now: "2026-08-20T00:00:00.000Z" })).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    await expect(purge.purgeProject({ taskId: "task_keep", expectedUpdatedAt: "stale", purgeType: "administrator", now: "2026-08-20T00:00:00.000Z" })).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect(await db.readDb()).toEqual(before);
  });

  it("refuses a certificate that coexists with a current project instead of skipping its version and content checks", async () => {
    const { db, purge } = await seedCompleteProject();
    await db.writeStoreValue("deletion-certificate:task_purge", {
      projectId: "task_purge",
      deletedById: "designer.delete",
      deletedByRole: "设计师",
      deletedAt: "2026-08-13T00:00:00.000Z",
      purgedAt: "2026-08-20T00:00:00.000Z",
      priorStatus: "final_review",
      purgeType: "scheduled"
    });
    const before = structuredClone(await db.readDb());

    await expect(purge.purgeProject({ taskId: "task_purge", expectedUpdatedAt: "2026-08-13T00:00:00.000Z", purgeType: "scheduled", now: "2026-08-20T00:00:00.000Z" })).rejects.toMatchObject({ code: "STORE_CONFLICT" });

    expect(await db.readDb()).toEqual(before);
  });

  it("does not allow an ordinary writer to remove only the recycled task while retaining its issue, share, or audit records", async () => {
    const { db } = await seedCompleteProject();
    const before = structuredClone(await db.readDb());

    await expect(db.mutateDb((database) => {
      database.tasks = database.tasks.filter((task) => task.id !== "task_purge");
    })).rejects.toMatchObject({ code: "RECYCLED_PROJECT" });

    const after = await db.readDb();
    expect(after).toEqual(before);
    expect(after.issues.find((issue) => issue.id === "issue-target")).toBeDefined();
    expect(after.finalReviewShares.find((share) => share.id === "share-target")).toBeDefined();
    expect(after.logs.find((log) => log.id === "log-target")).toBeDefined();
  });

  it("fails closed on a present inconsistent task index or blob index, without touching target or foreign media", async () => {
    const { db, purge, targetMedia, keepMedia } = await seedCompleteProject();
    await db.writeStoreValue("media-index:task_purge", {
      taskId: "task_purge",
      entries: [{
        recordKey: targetMedia.recordKey,
        locatorKey: `media-id:${keepMedia.ref.id}`,
        opaqueId: targetMedia.opaqueId,
        generation: targetMedia.generation,
        blobKey: targetMedia.blobKey
      }]
    });
    const input = { taskId: "task_purge", expectedUpdatedAt: "2026-08-13T00:00:00.000Z", purgeType: "scheduled" as const, now: "2026-08-20T00:00:00.000Z" };
    await expect(purge.purgeProject(input)).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect(await db.readStoreValue(targetMedia.recordKey)).toBeDefined();
    expect(await db.readStoreValue(keepMedia.recordKey)).toBeDefined();
    expect(await db.readStoreValue(`media-id:${targetMedia.ref.id}`)).toBeDefined();
    expect(await db.readStoreValue(`media-id:${keepMedia.ref.id}`)).toBeDefined();

    await db.writeStoreValue("media-index:task_purge", {
      taskId: "task_purge",
      entries: [{ recordKey: targetMedia.recordKey, locatorKey: `media-id:${targetMedia.ref.id}`, opaqueId: targetMedia.opaqueId, generation: targetMedia.generation, blobKey: targetMedia.blobKey }]
    });
    await db.writeStoreValue(`media-blob-index:${targetMedia.blobKey.slice("media-blob:".length)}`, { blobKey: "media-blob:image_png:bad", entries: [] });
    await expect(purge.purgeProject(input)).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect(await db.readStoreValue(targetMedia.recordKey)).toBeDefined();
    expect(await db.readStoreValue(keepMedia.recordKey)).toBeDefined();
  });

  it("requires an exact blob-index entry for every target record, yet ignores malformed indices proven unrelated to the target", async () => {
    const missing = await seedCompleteProject();
    const missingInput = { taskId: "task_purge", expectedUpdatedAt: "2026-08-13T00:00:00.000Z", purgeType: "scheduled" as const, now: "2026-08-20T00:00:00.000Z" };
    const targetBlobIndexKey = `media-blob-index:${missing.targetMedia.blobKey.slice("media-blob:".length)}`;
    await missing.db.deleteStoreValue(targetBlobIndexKey);

    await expect(missing.purge.purgeProject(missingInput)).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect(await missing.db.readStoreValue(missing.targetMedia.recordKey)).toBeDefined();
    expect(await missing.db.readStoreValue(missing.keepMedia.recordKey)).toBeDefined();
    expect(await missing.db.readStoreValue(missing.targetMedia.blobKey)).toBeDefined();
    expect((await missing.db.readDb()).tasks.find((task) => task.id === "task_purge")).toMatchObject({ status: "recycled" });

    const absentEntry = await seedCompleteProject();
    const absentEntryBlobIndexKey = `media-blob-index:${absentEntry.targetMedia.blobKey.slice("media-blob:".length)}`;
    await absentEntry.db.writeStoreValue(absentEntryBlobIndexKey, {
      blobKey: absentEntry.targetMedia.blobKey,
      entries: [{
        recordKey: absentEntry.keepMedia.recordKey,
        locatorKey: `media-id:${absentEntry.keepMedia.opaqueId}`,
        opaqueId: absentEntry.keepMedia.opaqueId,
        generation: absentEntry.keepMedia.generation,
        blobKey: absentEntry.keepMedia.blobKey
      }]
    });

    await expect(absentEntry.purge.purgeProject(missingInput)).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect(await absentEntry.db.readStoreValue(absentEntry.targetMedia.recordKey)).toBeDefined();
    expect(await absentEntry.db.readStoreValue(absentEntry.targetMedia.blobKey)).toBeDefined();

    const foreignDamage = await seedCompleteProject();
    await foreignDamage.db.writeStoreValue("media-blob-index:foreign-damaged-index", { blobKey: 42, entries: [{ recordKey: "media:task_other:frame:exported" }] });
    await expect(foreignDamage.purge.purgeProject(missingInput)).resolves.toMatchObject({ purged: true });
    expect(await foreignDamage.media.verifyReviewMedia(foreignDamage.keepMedia)).toBe(true);
  });

  it("rejects a target record falsely inserted into a foreign blob index before it can delete foreign bytes", async () => {
    const { db, media, purge, targetMedia } = await seedCompleteProject();
    const foreign = await media.putReviewMedia({
      taskId: "task_foreign",
      frameId: "frame-foreign",
      variant: "exported",
      dataUrl: `data:image/png;base64,${Buffer.from("foreign-blob-bytes").toString("base64")}`,
      width: 1,
      height: 1
    });
    const foreignBlobIndexKey = `media-blob-index:${foreign.blobKey.slice("media-blob:".length)}`;
    await db.writeStoreValue(foreignBlobIndexKey, {
      blobKey: foreign.blobKey,
      entries: [{
        recordKey: targetMedia.recordKey,
        locatorKey: `media-id:${targetMedia.opaqueId}`,
        opaqueId: targetMedia.opaqueId,
        generation: targetMedia.generation,
        blobKey: targetMedia.blobKey
      }]
    });

    await expect(purge.purgeProject({ taskId: "task_purge", expectedUpdatedAt: "2026-08-13T00:00:00.000Z", purgeType: "scheduled", now: "2026-08-20T00:00:00.000Z" })).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect(await db.readStoreValue(targetMedia.recordKey)).toBeDefined();
    expect(await db.readStoreValue(foreign.recordKey)).toBeDefined();
    expect(await db.readStoreValue(foreign.blobKey)).toBeDefined();
  });

  it("fails closed when a malformed locator still identifies the target project, leaving all data untouched", async () => {
    const { db, purge, targetMedia } = await seedCompleteProject();
    const malformedLocatorKey = "media-id:media_123456789012345678901234";
    await db.writeStoreValue(malformedLocatorKey, {
      taskId: "task_purge",
      recordKey: targetMedia.recordKey,
      opaqueId: "media_123456789012345678901234"
    });

    await expect(purge.purgeProject({ taskId: "task_purge", expectedUpdatedAt: "2026-08-13T00:00:00.000Z", purgeType: "scheduled", now: "2026-08-20T00:00:00.000Z" })).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect((await db.readDb()).tasks.find((task) => task.id === "task_purge")).toMatchObject({ status: "recycled" });
    expect(await db.readStoreValue(targetMedia.recordKey)).toBeDefined();
    expect(await db.readStoreValue(malformedLocatorKey)).toEqual(expect.objectContaining({ taskId: "task_purge" }));
    expect(await db.readStoreValue("deletion-certificate:task_purge")).toBeUndefined();
  });

  it("rejects an old local review snapshot after purge instead of recreating the certified project", async () => {
    const { db, purge } = await seedCompleteProject();
    const oldSnapshot = structuredClone(await db.readDb());
    await purge.purgeProject({ taskId: "task_purge", expectedUpdatedAt: "2026-08-13T00:00:00.000Z", purgeType: "scheduled", now: "2026-08-20T00:00:00.000Z" });

    await expect(db.writeDb(oldSnapshot)).rejects.toMatchObject({ code: "RECYCLED_PROJECT" });
    expect((await db.readDb()).tasks.find((task) => task.id === "task_purge")).toBeUndefined();
    expect(await db.readStoreValue("deletion-certificate:task_purge")).toEqual(expect.objectContaining({ projectId: "task_purge" }));
  });

  it("recovers a local interrupted transaction without leaving a half-purged project or certificate", async () => {
    const { db, purge, targetMedia } = await seedCompleteProject();
    const originalRename = fs.renameSync;
    let dataRenames = 0;
    let failed = false;
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation(((source: fs.PathLike, target: fs.PathLike) => {
      const targetPath = String(target);
      if (!failed && targetPath.endsWith(".json") && !targetPath.endsWith("direct-store-transaction.json")) {
        dataRenames += 1;
        if (dataRenames >= 2) {
          failed = true;
          throw new Error("simulated purge interruption");
        }
      }
      return originalRename(source, target);
    }) as typeof fs.renameSync);

    await expect(purge.purgeProject({ taskId: "task_purge", expectedUpdatedAt: "2026-08-13T00:00:00.000Z", purgeType: "scheduled", now: "2026-08-20T00:00:00.000Z" })).rejects.toThrow("simulated purge interruption");
    renameSpy.mockRestore();

    expect((await db.readDb()).tasks.find((task) => task.id === "task_purge")).toMatchObject({ status: "recycled" });
    expect(await db.readStoreValue(targetMedia.recordKey)).toBeDefined();
    expect(await db.readStoreValue("deletion-certificate:task_purge")).toBeUndefined();
    expect(await db.readStoreValue("purge-journal:task_purge")).toBeUndefined();
  });
});
