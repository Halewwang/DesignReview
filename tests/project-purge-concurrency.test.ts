import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReviewTask } from "../server/types.js";

const temporaryDirectories: string[] = [];
const pngDataUrl = `data:image/png;base64,${Buffer.from("purge-race").toString("base64")}`;

function recycledTask(): ReviewTask {
  return {
    id: "task_purge_race", title: "Purge race title", contentType: "官网 Banner", description: "Purge race", source: "upload", status: "recycled", priority: "普通",
    submitterName: "Hale", submitterId: "designer.hale", ownerMigrationState: "mapped", submitterRole: "设计师", createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-13T00:00:00.000Z", submissionRound: 1, writeGeneration: 2,
    deletion: { deletedAt: "2026-08-13T00:00:00.000Z", purgeAfter: "2026-08-20T00:00:00.000Z", deletedById: "designer.hale", deletedByName: "Hale", deletedByRole: "设计师", deleteReason: "retention test", deletedFromStatus: "department_review" }
  };
}

async function loadFixture() {
  vi.resetModules();
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "emke-project-purge-race-"));
  temporaryDirectories.push(directory);
  process.env.REVIEWS_DB_PATH = path.join(directory, "reviews.json");
  const db = await import("../server/db.js");
  const media = await import("../server/services/reviewMedia.js");
  const purge = await import("../server/services/projectPurge.js");
  await db.mutateDb((database) => {
    Object.assign(database, db.createEmptyDb());
    database.tasks.push(recycledTask());
    database.frames.push({ id: "frame-race", taskId: "task_purge_race", submissionRound: 1, figmaNodeId: "upload:race", pageName: "Upload", frameName: "race.png", width: 1, height: 1, selected: true, sortOrder: 0 });
  });
  const receipt = await media.putReviewMedia({ taskId: "task_purge_race", frameId: "frame-race", variant: "exported", dataUrl: pngDataUrl, width: 1, height: 1 });
  // The fixture starts recycled, so attach no core media reference after recycle.
  await media.setTaskMediaAccess("task_purge_race", "recycled");
  return { db, media, purge, receipt };
}

afterEach(() => {
  delete process.env.REVIEWS_DB_PATH;
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("project purge concurrency", () => {
  it("lets two purge workers converge on one certificate and no residual task media", async () => {
    const { db, purge, receipt } = await loadFixture();
    const input = { taskId: "task_purge_race", expectedUpdatedAt: "2026-08-13T00:00:00.000Z", purgeType: "scheduled" as const, now: "2026-08-20T00:00:00.000Z" };

    const results = await Promise.all([purge.purgeProject(input), purge.purgeProject(input)]);

    expect(results.filter((result) => result.purged)).toHaveLength(1);
    expect(results.filter((result) => !result.purged)).toHaveLength(1);
    expect(results[0].certificate).toEqual(results[1].certificate);
    expect((await db.readDb()).tasks).toEqual([]);
    expect(await db.readStoreValue(receipt.recordKey)).toBeUndefined();
    expect(await db.readStoreValue("media-access:task_purge_race")).toBeUndefined();
    expect(await db.readStoreValue("deletion-certificate:task_purge_race")).toEqual(results[0].certificate);
  });

  it("gives restore and purge one core-record winner without reviving a project after its certificate exists", async () => {
    const { db, purge } = await loadFixture();
    const purgeInput = { taskId: "task_purge_race", expectedUpdatedAt: "2026-08-13T00:00:00.000Z", purgeType: "administrator" as const, now: "2026-08-20T00:00:00.000Z" };
    const restoreInput = {
      taskId: "task_purge_race",
      expectedUpdatedAt: "2026-08-13T00:00:00.000Z",
      restoredAt: "2026-08-20T00:00:00.000Z",
      mediaAccessKey: "media-access:task_purge_race",
      actor: { actorName: "Hale", actorRole: "设计师" as const }
    };

    const outcomes = await Promise.allSettled([
      purge.purgeProject(purgeInput),
      db.restoreRecycledProjectWithStore(restoreInput)
    ]);

    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    const database = await db.readDb();
    const certificate = await db.readStoreValue("deletion-certificate:task_purge_race");
    if (certificate) {
      expect(database.tasks.find((task) => task.id === "task_purge_race")).toBeUndefined();
      await expect(purge.purgeProject(purgeInput)).resolves.toMatchObject({ purged: false, certificate });
    } else {
      expect(database.tasks.find((task) => task.id === "task_purge_race")).toMatchObject({ status: "department_review" });
    }
  });

  it("does not let a delayed upload recreate media after purge, and makes a media write that wins the lock block purge", async () => {
    const purgeWins = await loadFixture();
    const input = { taskId: "task_purge_race", expectedUpdatedAt: "2026-08-13T00:00:00.000Z", purgeType: "scheduled" as const, now: "2026-08-20T00:00:00.000Z" };
    await purgeWins.purge.purgeProject(input);

    await expect(purgeWins.media.putReviewMedia({
      taskId: "task_purge_race",
      frameId: "frame-late-upload",
      variant: "exported",
      dataUrl: `data:image/png;base64,${Buffer.from("late-upload").toString("base64")}`,
      width: 1,
      height: 1
    })).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect(await purgeWins.db.readStoreValue("media:task_purge_race:frame-late-upload:exported")).toBeUndefined();
    expect(await purgeWins.db.readStoreValue("media-access:task_purge_race")).toBeUndefined();

    const uploadWins = await loadFixture();
    await uploadWins.media.setTaskMediaAccess("task_purge_race", "active");
    const uploaded = await uploadWins.media.putReviewMedia({
      taskId: "task_purge_race",
      frameId: "frame-upload-wins",
      variant: "exported",
      dataUrl: `data:image/png;base64,${Buffer.from("upload-wins").toString("base64")}`,
      width: 1,
      height: 1
    });

    await expect(uploadWins.purge.purgeProject(input)).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect((await uploadWins.db.readDb()).tasks.find((task) => task.id === "task_purge_race")).toMatchObject({ status: "recycled" });
    expect(await uploadWins.db.readStoreValue(uploaded.recordKey)).toBeDefined();
    expect(await uploadWins.db.readStoreValue("deletion-certificate:task_purge_race")).toBeUndefined();
  });
});
