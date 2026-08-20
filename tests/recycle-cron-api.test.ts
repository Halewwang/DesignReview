import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../server/index.js";
import { createEmptyDb, mutateDb, readDb, setReviewStoreReadObserverForTest } from "../server/db.js";
import { hashAccessCode } from "../server/services/accessCodeHash.js";
import { resetRecycleMaintenanceForTest } from "../server/services/recycleMaintenance.js";
import { createTrustedAccount } from "../server/services/trustedAccounts.js";
import type { ProjectDeletion, ReviewTask, Role } from "../server/types.js";
import { startTestApiServer } from "./helpers/testApiServer.js";

const accessCode = "test-recycle-maintenance-access";
const directories: string[] = [];
let testApi: Awaited<ReturnType<typeof startTestApiServer>>;
let accountSequence = 0;

function deletion(purgeAfter: string): ProjectDeletion {
  const deletedAt = new Date(Date.parse(purgeAfter) - 7 * 24 * 60 * 60 * 1000).toISOString();
  return {
    deletedAt,
    purgeAfter,
    deletedById: "designer.owner",
    deletedByName: "Owner",
    deletedByRole: "设计师",
    deleteReason: "Sensitive reason",
    deletedFromStatus: "department_review"
  };
}

function recycledTask(id: string, purgeAfter: string, updatedAt = new Date(Date.parse(purgeAfter) - 7 * 24 * 60 * 60 * 1000).toISOString()): ReviewTask {
  return {
    id,
    title: `Confidential ${id}`,
    contentType: "官网 Banner",
    description: "Confidential description",
    source: "upload",
    status: "recycled",
    priority: "普通",
    submitterName: "Owner",
    submitterId: "designer.owner",
    ownerMigrationState: "mapped",
    submitterRole: "设计师",
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt,
    submissionRound: 1,
    writeGeneration: 2,
    deletion: deletion(purgeAfter)
  };
}

async function trustedHeaders(role: Role, id: string) {
  await createTrustedAccount({
    id: `${id}.${++accountSequence}`,
    displayName: id,
    role,
    active: true,
    accessCodeHash: await hashAccessCode(accessCode),
    legacyAliases: [],
    createdById: "test-bootstrap"
  });
  const access = await testApi.request.post("/api/access").send({ accountId: `${id}.${accountSequence}`, accessCode });
  expect(access.status).toBe(200);
  return { Authorization: `Bearer ${access.body.session.token}` };
}

async function waitFor(condition: () => Promise<boolean>) {
  for (let index = 0; index < 20; index += 1) {
    if (await condition()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for asynchronous recycle maintenance");
}

beforeAll(async () => {
  testApi = await startTestApiServer(app);
});

afterAll(async () => {
  await testApi.close();
});

beforeEach(async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "emke-recycle-cron-"));
  directories.push(directory);
  process.env.REVIEWS_DB_PATH = path.join(directory, "reviews.json");
  process.env.AI_CONFIG_PATH = path.join(directory, "ai-config.json");
  process.env.BRAND_STANDARD_UPLOAD_PATH = path.join(directory, "brand-standard.md");
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  delete process.env.CRON_SECRET;
  delete process.env.RECYCLE_CATCH_UP_TEST_ENABLED;
  process.env.NODE_ENV = "test";
  resetRecycleMaintenanceForTest();
  setReviewStoreReadObserverForTest(undefined);
  await mutateDb((database) => Object.assign(database, createEmptyDb()));
});

afterEach(() => {
  resetRecycleMaintenanceForTest();
  setReviewStoreReadObserverForTest(undefined);
  delete process.env.CRON_SECRET;
  delete process.env.VERCEL;
  delete process.env.RECYCLE_CATCH_UP_TEST_ENABLED;
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("recycle-bin purge cron", () => {
  it("requires the configured bearer secret, refuses a missing Production secret, permits only GET, and returns only counts", async () => {
    await mutateDb((database) => {
      database.tasks.push(recycledTask("task-cron-due", "2026-08-20T00:00:00.000Z"));
    });
    process.env.CRON_SECRET = "cron-secret-for-test";

    const missing = await testApi.request.get("/api/maintenance/recycle-bin-purge");
    const wrong = await testApi.request.get("/api/maintenance/recycle-bin-purge").set("Authorization", "Bearer wrong-secret");
    const method = await testApi.request.post("/api/maintenance/recycle-bin-purge").set("Authorization", "Bearer cron-secret-for-test");
    expect(missing.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(method.status).toBe(405);
    expect(JSON.stringify([missing.body, wrong.body, method.body])).not.toMatch(/Confidential|Sensitive|task-cron-due/);

    const result = await testApi.request
      .get("/api/maintenance/recycle-bin-purge")
      .set("Authorization", "Bearer cron-secret-for-test");
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ purged: 1, skipped: 0, failed: 0 });
    expect(JSON.stringify(result.body)).not.toMatch(/task-cron-due|Confidential|Sensitive/);

    delete process.env.CRON_SECRET;
    process.env.VERCEL = "1";
    const productionMissing = await testApi.request.get("/api/maintenance/recycle-bin-purge").set("Authorization", "Bearer anything");
    expect(productionMissing.status).toBe(503);
    expect(JSON.stringify(productionMissing.body)).not.toMatch(/task-cron-due|Confidential|Sensitive/);
  });

  it("schedules catch-up only after authenticated non-public requests and does not delay their response", async () => {
    await mutateDb((database) => {
      database.tasks.push(recycledTask("task-catch-up", "2026-08-20T00:00:00.000Z"));
    });
    const administrator = await trustedHeaders("管理员", "maintenance-admin");
    process.env.RECYCLE_CATCH_UP_TEST_ENABLED = "1";

    const health = await testApi.request.get("/api/health");
    expect(health.status).toBe(200);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect((await readDb()).tasks.some((task) => task.id === "task-catch-up")).toBe(true);

    let reviewReads = 0;
    setReviewStoreReadObserverForTest(() => { reviewReads += 1; });
    const response = await testApi.request.get("/api/recycle-bin").set(administrator);
    expect(response.status).toBe(200);
    expect(reviewReads).toBe(1);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(reviewReads).toBe(1);
    setReviewStoreReadObserverForTest(undefined);
    await waitFor(async () => !(await readDb()).tasks.some((task) => task.id === "task-catch-up"));
  });
});

describe("administrator immediate purge", () => {
  it("requires an administrator, exact project confirmation and a current version, while repeated submit is safe", async () => {
    await mutateDb((database) => {
      database.tasks.push(recycledTask("task-administrator-purge", "2026-08-27T00:00:00.000Z"));
      database.tasks.push({ ...recycledTask("task-not-recycled", "2026-08-27T00:00:00.000Z"), status: "department_review", deletion: undefined });
    });
    const department = await trustedHeaders("部门负责人", "maintenance-department");
    const administrator = await trustedHeaders("管理员", "maintenance-admin");
    const body = { expectedUpdatedAt: "2026-08-20T00:00:00.000Z", confirmationProjectId: "task-administrator-purge" };

    const forbidden = await testApi.request.delete("/api/recycle-bin/task-administrator-purge").set(department).send(body);
    const wrongConfirmation = await testApi.request.delete("/api/recycle-bin/task-administrator-purge").set(administrator).send({ ...body, confirmationProjectId: "task-other" });
    const stale = await testApi.request.delete("/api/recycle-bin/task-administrator-purge").set(administrator).send({ ...body, expectedUpdatedAt: "stale" });
    const active = await testApi.request.delete("/api/recycle-bin/task-not-recycled").set(administrator).send({ ...body, confirmationProjectId: "task-not-recycled" });
    expect(forbidden.status).toBe(403);
    expect(wrongConfirmation.status).toBe(400);
    expect(stale.status).toBe(409);
    expect(active.status).toBe(409);
    expect(JSON.stringify([forbidden.body, wrongConfirmation.body, stale.body, active.body])).not.toMatch(/Confidential|Sensitive/);

    const first = await testApi.request.delete("/api/recycle-bin/task-administrator-purge").set(administrator).send(body);
    const second = await testApi.request.delete("/api/recycle-bin/task-administrator-purge").set(administrator).send(body);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ purged: true });
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ purged: false });
    expect((await readDb()).tasks.some((task) => task.id === "task-administrator-purge")).toBe(false);
  });
});
