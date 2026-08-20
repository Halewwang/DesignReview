import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../server/index.js";
import { createEmptyDb, mutateDb, mutateDbWithStore, RecycledProjectMutationError, setReviewStoreReadObserverForTest } from "../server/db.js";
import { hashAccessCode } from "../server/services/accessCodeHash.js";
import { createTrustedAccount } from "../server/services/trustedAccounts.js";
import { getTaskMediaAccess, setTaskMediaAccess, taskMediaAccessKey } from "../server/services/reviewMedia.js";
import type { ProjectDeletion, ReviewStatus, ReviewTask, Role } from "../server/types.js";
import { startTestApiServer } from "./helpers/testApiServer.js";

let testApi: Awaited<ReturnType<typeof startTestApiServer>>;
let accountSequence = 0;
let reviewReads = 0;

const accessCode = "test-only-access-code";
const restorableStatuses = [
  "draft", "figma_reading", "frame_selection", "ai_reviewing", "department_review", "operation_review", "final_review", "needs_revision", "resubmitted", "approved", "archived", "withdrawn", "figma_read_failed", "ai_review_failed"
] as const;

function deletion(deletedAt: string, deletedFromStatus: Exclude<ReviewStatus, "recycled">, deletedById = "designer.owner"): ProjectDeletion {
  return {
    deletedAt,
    purgeAfter: new Date(Date.parse(deletedAt) + 7 * 24 * 60 * 60 * 1000).toISOString(),
    deletedById,
    deletedByName: deletedById === "designer.owner" ? "Owner" : "Administrator",
    deletedByRole: deletedById === "designer.owner" ? "设计师" : "管理员",
    deleteReason: "Recycle-bin list fixture",
    deletedFromStatus
  };
}

function recycledTask(input: { id: string; title: string; submitterId: string; deletedAt: string; deletedFromStatus?: Exclude<ReviewStatus, "recycled"> }): ReviewTask {
  return {
    id: input.id,
    title: input.title,
    contentType: "官网 Banner",
    description: "Recycle-bin fixture",
    source: "upload",
    status: "recycled",
    priority: "普通",
    submitterName: input.submitterId === "designer.owner" ? "Owner" : "Foreign designer",
    submitterId: input.submitterId,
    ownerMigrationState: "mapped",
    submitterRole: "设计师",
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: input.deletedAt,
    submissionRound: 2,
    writeGeneration: 2,
    deletion: deletion(input.deletedAt, input.deletedFromStatus ?? "department_review")
  };
}

async function trustedHeaders(role: Role, id: string, displayName = id) {
  await createTrustedAccount({
    id,
    displayName,
    role,
    active: true,
    accessCodeHash: await hashAccessCode(accessCode),
    legacyAliases: [],
    createdById: "test-bootstrap"
  });
  const access = await testApi.request.post("/api/access").send({ accountId: id, accessCode });
  expect(access.status).toBe(200);
  return { Authorization: `Bearer ${access.body.session.token}` };
}

beforeAll(async () => {
  testApi = await startTestApiServer(app);
});

afterAll(async () => {
  await testApi.close();
});

beforeEach(async () => {
  accountSequence += 1;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "emke-recycle-restore-"));
  process.env.REVIEWS_DB_PATH = path.join(directory, "reviews.json");
  process.env.AI_CONFIG_PATH = path.join(directory, "ai-config.json");
  process.env.BRAND_STANDARD_UPLOAD_PATH = path.join(directory, "brand-standard.md");
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  await mutateDb((database) => {
    Object.assign(database, createEmptyDb());
    database.tasks.push(
      recycledTask({ id: "task-own-new", title: "Owner newest", submitterId: "designer.owner", deletedAt: "2026-08-12T04:00:00.000Z" }),
      recycledTask({ id: "task-own-old", title: "Owner oldest", submitterId: "designer.owner", deletedAt: "2026-08-12T01:00:00.000Z", deletedFromStatus: "archived" }),
      recycledTask({ id: "task-foreign", title: "Foreign project", submitterId: "designer.foreign", deletedAt: "2026-08-12T03:00:00.000Z" }),
      ...restorableStatuses.map((deletedFromStatus, index) => recycledTask({
        id: `task-map-${deletedFromStatus}`,
        title: `Mapping ${deletedFromStatus}`,
        submitterId: "designer.owner",
        deletedAt: `2026-08-11T${String(index).padStart(2, "0")}:00:00.000Z`,
        deletedFromStatus
      }))
    );
    database.jobs.push({
      id: "cancelled-restore-job",
      taskId: "task-own-new",
      submissionRound: 2,
      status: "cancelled",
      stage: "cancelled",
      attempt: 1,
      actorName: "Owner",
      actorRole: "设计师",
      createdAt: "2026-08-12T03:00:00.000Z",
      updatedAt: "2026-08-12T04:00:00.000Z",
      finishedAt: "2026-08-12T04:00:00.000Z"
    });
    database.finalReviewShares.push({
      id: "revoked-restore-share",
      taskId: "task-own-new",
      submissionRound: 2,
      publicId: "revoked-restore-public-id",
      status: "revoked",
      createdAt: "2026-08-12T03:00:00.000Z",
      expiresAt: "2026-08-19T03:00:00.000Z"
    });
  });
  await setTaskMediaAccess("task-own-new", "active");
  await setTaskMediaAccess("task-own-new", "recycled");
  reviewReads = 0;
  setReviewStoreReadObserverForTest(() => { reviewReads += 1; });
});

describe("recycle-bin list API", () => {
  it("returns one sorted, minimum-field snapshot for each authorized role without exposing foreign projects", async () => {
    const owner = await trustedHeaders("设计师", "designer.owner");
    const department = await trustedHeaders("部门负责人", "department.lead");
    const administrator = await trustedHeaders("管理员", "administrator");
    const operations = await trustedHeaders("运营", "operations.user");

    const ownerList = await testApi.request.get("/api/recycle-bin").set(owner);
    expect(ownerList.status).toBe(200);
    expect(ownerList.body.map((item: { id: string }) => item.id)).toEqual([
      "task-own-new", "task-own-old", ...[...restorableStatuses].reverse().map((status) => `task-map-${status}`)
    ]);
    expect(ownerList.body[0]).toEqual({
      id: "task-own-new",
      title: "Owner newest",
      deletedAt: "2026-08-12T04:00:00.000Z",
      purgeAfter: "2026-08-19T04:00:00.000Z",
      deletedByName: "Owner",
      deletedByRole: "设计师",
      previousStatus: "department_review",
      updatedAt: "2026-08-12T04:00:00.000Z"
    });
    expect(reviewReads).toBe(1);

    const departmentList = await testApi.request.get("/api/recycle-bin").set(department);
    const administratorList = await testApi.request.get("/api/recycle-bin").set(administrator);
    const operationsList = await testApi.request.get("/api/recycle-bin").set(operations);
    expect(departmentList.status).toBe(200);
    expect(administratorList.status).toBe(200);
    expect(departmentList.body.map((item: { id: string }) => item.id).slice(0, 3)).toEqual(["task-own-new", "task-foreign", "task-own-old"]);
    expect(administratorList.body.map((item: { id: string }) => item.id).slice(0, 3)).toEqual(["task-own-new", "task-foreign", "task-own-old"]);
    expect(operationsList.status).toBe(403);
  });
});

describe("recycle-bin restore API", () => {
  it("restores once with a current version, rotates media access, retains cancelled jobs and revoked shares, and rejects replay after a restore", async () => {
    const owner = await trustedHeaders("设计师", "designer.owner");

    const first = await testApi.request
      .post("/api/recycle-bin/task-own-new/restore")
      .set(owner)
      .send({ expectedUpdatedAt: "2026-08-12T04:00:00.000Z" });

    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ id: "task-own-new", status: "department_review", requiresNewFinalShare: true });
    expect(await getTaskMediaAccess("task-own-new")).toMatchObject({ state: "active", version: 3 });

    const restored = await testApi.request
      .post("/api/recycle-bin/task-own-new/restore")
      .set(owner)
      .send({ expectedUpdatedAt: first.body.updatedAt });
    expect(restored.status).toBe(409);

    const beforeReplay = await (await import("../server/db.js")).readDb();
    await mutateDb((database) => {
      const task = database.tasks.find((item) => item.id === "task-own-new")!;
      task.status = "operation_review";
      task.updatedAt = "2026-08-12T05:00:00.000Z";
    });
    const afterNormalMutation = await (await import("../server/db.js")).readDb();
    const replayAfterNormalMutation = await testApi.request
      .post("/api/recycle-bin/task-own-new/restore")
      .set(owner)
      .send({ expectedUpdatedAt: "2026-08-12T05:00:00.000Z" });
    expect(replayAfterNormalMutation.status).toBe(409);
    expect(afterNormalMutation).not.toEqual(beforeReplay);
    expect(await (await import("../server/db.js")).readDb()).toEqual(afterNormalMutation);

    const database = await (await import("../server/db.js")).readDb();
    expect(database.jobs.find((job) => job.id === "cancelled-restore-job")).toMatchObject({ status: "cancelled" });
    expect(database.finalReviewShares.find((share) => share.id === "revoked-restore-share")).toMatchObject({ status: "revoked" });
  });

  it("rejects an initially active project even when old audit history contains a restore action", async () => {
    await mutateDb((database) => {
      database.tasks.push({
        ...recycledTask({ id: "task-active-history", title: "Active historic restore", submitterId: "designer.owner", deletedAt: "2026-08-12T07:00:00.000Z" }),
        status: "department_review",
        deletion: undefined
      });
      database.logs.unshift({
        id: "historic-restore-log",
        taskId: "task-active-history",
        actorName: "Owner",
        actorRole: "设计师",
        action: "从回收站恢复项目",
        createdAt: "2026-08-12T06:00:00.000Z"
      });
    });
    const owner = await trustedHeaders("设计师", "designer.owner");
    const before = await (await import("../server/db.js")).readDb();

    const response = await testApi.request
      .post("/api/recycle-bin/task-active-history/restore")
      .set(owner)
      .send({ expectedUpdatedAt: "2026-08-12T07:00:00.000Z" });

    expect(response.status).toBe(409);
    expect(await (await import("../server/db.js")).readDb()).toEqual(before);
  });

  it.each([
    ["draft", "draft"],
    ["figma_reading", "figma_read_failed"],
    ["frame_selection", "frame_selection"],
    ["ai_reviewing", "ai_review_failed"],
    ["department_review", "department_review"],
    ["operation_review", "operation_review"],
    ["final_review", "final_review"],
    ["needs_revision", "needs_revision"],
    ["resubmitted", "resubmitted"],
    ["approved", "approved"],
    ["archived", "archived"],
    ["withdrawn", "withdrawn"],
    ["figma_read_failed", "figma_read_failed"],
    ["ai_review_failed", "ai_review_failed"]
  ] as const)("maps %s to the safe restored stage %s", async (priorStatus, expectedStatus) => {
    const taskId = `task-map-${priorStatus}`;
    const expectedUpdatedAt = `2026-08-11T${String(restorableStatuses.indexOf(priorStatus)).padStart(2, "0")}:00:00.000Z`;
    await setTaskMediaAccess(taskId, "active");
    await setTaskMediaAccess(taskId, "recycled");
    const owner = await trustedHeaders("设计师", "designer.owner");
    const response = await testApi.request
      .post(`/api/recycle-bin/${taskId}/restore`)
      .set(owner)
      .send({ expectedUpdatedAt });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe(expectedStatus);
  });

  it("keeps restore unauthorized or stale without leaking a foreign project, and rolls back when its direct media access is no longer recycled", async () => {
    const owner = await trustedHeaders("设计师", "designer.owner");
    const foreignDesigner = await trustedHeaders("设计师", "designer.foreign");
    const department = await trustedHeaders("部门负责人", "department.lead");
    const operations = await trustedHeaders("运营", "operations.user");
    const before = await (await import("../server/db.js")).readDb();

    expect((await testApi.request.post("/api/recycle-bin/task-foreign/restore").set(owner).send({ expectedUpdatedAt: "2026-08-12T03:00:00.000Z" })).status).toBe(404);
    expect((await testApi.request.post("/api/recycle-bin/task-own-new/restore").set(operations).send({ expectedUpdatedAt: "2026-08-12T04:00:00.000Z" })).status).toBe(403);
    expect((await testApi.request.post("/api/recycle-bin/task-own-new/restore").set(foreignDesigner).send({ expectedUpdatedAt: "2026-08-12T04:00:00.000Z" })).status).toBe(404);
    expect((await testApi.request.post("/api/recycle-bin/task-own-new/restore").set(department).send({ expectedUpdatedAt: "stale" })).status).toBe(409);
    expect(await (await import("../server/db.js")).readDb()).toEqual(before);

    await setTaskMediaAccess("task-own-new", "active");
    const conflict = await testApi.request.post("/api/recycle-bin/task-own-new/restore").set(owner).send({ expectedUpdatedAt: "2026-08-12T04:00:00.000Z" });
    expect(conflict.status).toBe(409);
    expect((await (await import("../server/db.js")).readDb()).tasks.find((task) => task.id === "task-own-new")).toMatchObject({ status: "recycled" });
  });

  it("allows department scope and administrators to restore a foreign recycled project", async () => {
    await setTaskMediaAccess("task-foreign", "active");
    await setTaskMediaAccess("task-foreign", "recycled");
    const department = await trustedHeaders("部门负责人", "department.lead");
    const administrator = await trustedHeaders("管理员", "administrator");

    const restored = await testApi.request.post("/api/recycle-bin/task-foreign/restore").set(department).send({ expectedUpdatedAt: "2026-08-12T03:00:00.000Z" });
    expect(restored.status).toBe(200);
    expect(restored.body).toMatchObject({ id: "task-foreign", status: "department_review" });
    const repeated = await testApi.request.post("/api/recycle-bin/task-foreign/restore").set(administrator).send({ expectedUpdatedAt: restored.body.updatedAt });
    expect(repeated.status).toBe(409);
  });

  it("does not give generic database writers the restore bypass, even if they imitate the expected task fields", async () => {
    await expect(mutateDbWithStore([taskMediaAccessKey("task-own-new")], ({ database, store }) => {
      const task = database.tasks.find((item) => item.id === "task-own-new")!;
      task.status = "department_review";
      task.updatedAt = "2026-08-13T00:00:00.000Z";
      task.writeGeneration = 3;
      delete task.deletion;
      store.write(taskMediaAccessKey(task.id), { taskId: task.id, state: "active", version: 3, updatedAt: "2026-08-13T00:00:00.000Z" });
    })).rejects.toBeInstanceOf(RecycledProjectMutationError);
  });

  it.each(["unknown_status", "voided", "recycled"] as const)("rejects malformed recycle metadata with prior status %s without changing core or media access", async (deletedFromStatus) => {
    await mutateDb((database) => {
      database.tasks.push({
        ...recycledTask({ id: "task-malformed", title: "Malformed restore", submitterId: "designer.owner", deletedAt: "2026-08-12T05:00:00.000Z" }),
        status: "draft",
        deletion: undefined
      });
    });
    await mutateDb((database) => {
      const task = database.tasks.find((item) => item.id === "task-malformed")!;
      task.status = "recycled";
      task.deletion = { ...deletion("2026-08-12T05:00:00.000Z", deletedFromStatus as Exclude<ReviewStatus, "recycled">) };
    });
    await setTaskMediaAccess("task-malformed", "active");
    await setTaskMediaAccess("task-malformed", "recycled");
    const owner = await trustedHeaders("设计师", "designer.owner");
    const before = await (await import("../server/db.js")).readDb();
    const beforeAccess = await getTaskMediaAccess("task-malformed");

    const response = await testApi.request.post("/api/recycle-bin/task-malformed/restore").set(owner).send({ expectedUpdatedAt: "2026-08-12T05:00:00.000Z" });
    expect(response.status).toBe(409);
    expect(await (await import("../server/db.js")).readDb()).toEqual(before);
    expect(await getTaskMediaAccess("task-malformed")).toEqual(beforeAccess);
  });

  it("rejects a recycled record whose deletion metadata is absent without rotating media access", async () => {
    await mutateDb((database) => {
      database.tasks.push({
        ...recycledTask({ id: "task-missing-deletion", title: "Missing deletion", submitterId: "designer.owner", deletedAt: "2026-08-12T06:00:00.000Z" }),
        status: "draft",
        deletion: undefined
      });
    });
    await mutateDb((database) => {
      const task = database.tasks.find((item) => item.id === "task-missing-deletion")!;
      task.status = "recycled";
      task.updatedAt = "2026-08-12T06:00:00.000Z";
    });
    await setTaskMediaAccess("task-missing-deletion", "active");
    await setTaskMediaAccess("task-missing-deletion", "recycled");
    const owner = await trustedHeaders("设计师", "designer.owner");
    const before = await (await import("../server/db.js")).readDb();
    const beforeAccess = await getTaskMediaAccess("task-missing-deletion");

    const response = await testApi.request.post("/api/recycle-bin/task-missing-deletion/restore").set(owner).send({ expectedUpdatedAt: "2026-08-12T06:00:00.000Z" });
    expect(response.status).toBe(409);
    expect(await (await import("../server/db.js")).readDb()).toEqual(before);
    expect(await getTaskMediaAccess("task-missing-deletion")).toEqual(beforeAccess);
  });

  it.each([
    ["an invalid purge deadline", (task: ReviewTask) => { task.deletion!.purgeAfter = "2026-08-19T06:00:00.001Z"; }],
    ["a blank deleting account", (task: ReviewTask) => { task.deletion!.deletedById = " "; }],
    ["a blank deleting name", (task: ReviewTask) => { task.deletion!.deletedByName = " "; }],
    ["a blank delete reason", (task: ReviewTask) => { task.deletion!.deleteReason = " "; }]
  ])("rejects a recycled record with %s without rotating core or media access", async (_label, corrupt) => {
    await mutateDb((database) => {
      database.tasks.push({
        ...recycledTask({ id: "task-partial-deletion", title: "Partial deletion", submitterId: "designer.owner", deletedAt: "2026-08-12T07:00:00.000Z" }),
        status: "draft",
        deletion: undefined
      });
    });
    await mutateDb((database) => {
      const task = database.tasks.find((item) => item.id === "task-partial-deletion")!;
      task.status = "recycled";
      task.updatedAt = "2026-08-12T07:00:00.000Z";
      task.deletion = deletion(task.updatedAt, "department_review");
      corrupt(task);
    });
    await setTaskMediaAccess("task-partial-deletion", "active");
    await setTaskMediaAccess("task-partial-deletion", "recycled");
    const owner = await trustedHeaders("设计师", "designer.owner");
    const before = await (await import("../server/db.js")).readDb();
    const beforeAccess = await getTaskMediaAccess("task-partial-deletion");

    const response = await testApi.request.post("/api/recycle-bin/task-partial-deletion/restore").set(owner).send({ expectedUpdatedAt: "2026-08-12T07:00:00.000Z" });

    expect(response.status).toBe(409);
    expect(await (await import("../server/db.js")).readDb()).toEqual(before);
    expect(await getTaskMediaAccess("task-partial-deletion")).toEqual(beforeAccess);
  });

  it("rejects a recycled record whose current version no longer matches the deletion timestamp", async () => {
    await mutateDb((database) => {
      database.tasks.push({
        ...recycledTask({ id: "task-mismatched-deletion-time", title: "Mismatched deletion time", submitterId: "designer.owner", deletedAt: "2026-08-12T08:00:00.000Z" }),
        status: "draft",
        deletion: undefined
      });
    });
    await mutateDb((database) => {
      const task = database.tasks.find((item) => item.id === "task-mismatched-deletion-time")!;
      task.status = "recycled";
      task.updatedAt = "2026-08-12T08:00:01.000Z";
      task.deletion = deletion("2026-08-12T08:00:00.000Z", "department_review");
    });
    await setTaskMediaAccess("task-mismatched-deletion-time", "active");
    await setTaskMediaAccess("task-mismatched-deletion-time", "recycled");
    const owner = await trustedHeaders("设计师", "designer.owner");
    const before = await (await import("../server/db.js")).readDb();
    const beforeAccess = await getTaskMediaAccess("task-mismatched-deletion-time");

    const response = await testApi.request.post("/api/recycle-bin/task-mismatched-deletion-time/restore").set(owner).send({ expectedUpdatedAt: "2026-08-12T08:00:01.000Z" });

    expect(response.status).toBe(409);
    expect(await (await import("../server/db.js")).readDb()).toEqual(before);
    expect(await getTaskMediaAccess("task-mismatched-deletion-time")).toEqual(beforeAccess);
  });

  it("gives a concurrent restore and recycle request one durable outcome without reviving jobs or shares", async () => {
    const owner = await trustedHeaders("设计师", "designer.owner");
    const [restore, recycle] = await Promise.all([
      testApi.request.post("/api/recycle-bin/task-own-new/restore").set(owner).send({ expectedUpdatedAt: "2026-08-12T04:00:00.000Z" }),
      testApi.request.post("/api/reviews/task-own-new/recycle").set(owner).send({ reason: "concurrent delete", expectedUpdatedAt: "2026-08-12T04:00:00.000Z" })
    ]);
    expect(restore.status).toBe(200);
    expect([200, 409]).toContain(recycle.status);
    const database = await (await import("../server/db.js")).readDb();
    expect(database.tasks.find((task) => task.id === "task-own-new")).toMatchObject({ status: "department_review" });
    expect(database.jobs.find((job) => job.id === "cancelled-restore-job")).toMatchObject({ status: "cancelled" });
    expect(database.finalReviewShares.find((share) => share.id === "revoked-restore-share")).toMatchObject({ status: "revoked" });
  });

});
