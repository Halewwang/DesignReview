import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../server/index";
import { createEmptyDb, listStoreKeys, mutateDb, readDb, readStoreValue, writeStoreValue } from "../server/db";
import { hashAccessCode } from "../server/services/accessCodeHash";
import { applyOwnershipMigration, planOwnershipMigration } from "../server/services/accountOwnershipMigration";
import { createTrustedAccount } from "../server/services/trustedAccounts";
import type { ReviewTask, TrustedAccount } from "../server/types";
import { startTestApiServer } from "./helpers/testApiServer";

function account(id: string, aliases: string[], overrides: Partial<TrustedAccount> = {}): TrustedAccount {
  return {
    id,
    displayName: id,
    role: "设计师",
    active: true,
    accessCodeHash: "test-hash",
    legacyAliases: aliases,
    createdAt: "2026-08-12T00:00:00.000Z",
    updatedAt: "2026-08-12T00:00:00.000Z",
    createdById: "admin.one",
    ...overrides
  };
}

function task(id: string, submitterId: string | undefined, submitterName: string, overrides: Partial<ReviewTask> = {}): ReviewTask {
  return {
    id,
    title: id,
    contentType: "官网 Banner",
    description: "",
    status: "draft",
    priority: "普通",
    submitterId,
    submitterName,
    submitterRole: "设计师",
    createdAt: "2026-08-12T00:00:00.000Z",
    updatedAt: "2026-08-12T00:00:00.000Z",
    submissionRound: 1,
    ...overrides
  };
}

describe("review ownership migration", () => {
  it("maps exact stable IDs and one normalized explicit alias while retaining display names", () => {
    const tasks = [
      task("stable", "designer.hale", "Historical Hale"),
      task("alias", "  EMKE-Hale  ", "Hale Display"),
      task("name-alias", undefined, "  HALE   LEGACY ")
    ];
    const accounts = [account("designer.hale", ["emke-hale", "hale legacy"]), account("ops.user", ["emke-hale"], { role: "运营" })];
    const plan = planOwnershipMigration(tasks, accounts);

    expect(plan.report).toMatchObject({ scannedTasks: 3, mappedTasks: 3, alreadyMappedTasks: 0, unresolvedTasks: [] });
    applyOwnershipMigration(tasks, plan);
    expect(tasks.map((item) => ({ id: item.id, submitterId: item.submitterId, submitterName: item.submitterName, state: item.ownerMigrationState }))).toEqual([
      { id: "stable", submitterId: "designer.hale", submitterName: "Historical Hale", state: "mapped" },
      { id: "alias", submitterId: "designer.hale", submitterName: "Hale Display", state: "mapped" },
      { id: "name-alias", submitterId: "designer.hale", submitterName: "  HALE   LEGACY ", state: "mapped" }
    ]);
  });

  it("marks no-match and two-account matches unresolved without guessing", () => {
    const tasks = [task("none", "unknown-owner", "Unknown"), task("ambiguous", "shared", "Shared")];
    const accounts = [account("designer.left", ["shared"]), account("designer.right", ["SHARED"])];
    const plan = planOwnershipMigration(tasks, accounts);
    expect(plan.report.unresolvedTasks).toEqual([
      { taskId: "none", legacyOwner: "unknown-owner", reason: "no_match" },
      { taskId: "ambiguous", legacyOwner: "shared", reason: "ambiguous" }
    ]);
    applyOwnershipMigration(tasks, plan);
    expect(tasks.map((item) => item.ownerMigrationState)).toEqual(["unresolved", "unresolved"]);
    expect(tasks.map((item) => item.submitterId)).toEqual(["unknown-owner", "shared"]);
  });

  it("is idempotent and maps only a remaining unresolved task after alias correction", () => {
    const tasks = [task("mapped", "designer.hale", "Hale", { ownerMigrationState: "mapped" }), task("later", "legacy-mei", "Mei", { ownerMigrationState: "unresolved" })];
    const first = planOwnershipMigration(tasks, [account("designer.hale", [])]);
    expect(first.report).toMatchObject({ mappedTasks: 0, alreadyMappedTasks: 1 });
    applyOwnershipMigration(tasks, first);

    const second = planOwnershipMigration(tasks, [account("designer.hale", []), account("designer.mei", ["legacy-mei"])]);
    expect(second.report).toMatchObject({ mappedTasks: 1, alreadyMappedTasks: 1 });
    applyOwnershipMigration(tasks, second);
    expect(tasks.find((item) => item.id === "later")).toMatchObject({ submitterId: "designer.mei", ownerMigrationState: "mapped" });
  });

  it("refuses the whole apply when any scanned task changed", () => {
    const tasks = [task("stable", "designer.hale", "Hale", { ownerMigrationState: "mapped" }), task("alias", "legacy-mei", "Mei")];
    const plan = planOwnershipMigration(tasks, [account("designer.hale", []), account("designer.mei", ["legacy-mei"])]);
    tasks[0].updatedAt = "2026-08-12T00:01:00.000Z";
    expect(() => applyOwnershipMigration(tasks, plan)).toThrow(/changed|变化|刷新/i);
    expect(tasks[1].ownerMigrationState).toBeUndefined();
    expect(tasks[0].submitterId).toBe("designer.hale");
  });

  it("requires the maintenance CLI to choose exactly one mode", () => {
    const script = path.resolve(process.cwd(), "scripts/migrate-review-owners.mjs");
    const neither = spawnSync(process.execPath, [script], { encoding: "utf8", env: { ...process.env, EMKE_API_URL: "", EMKE_SESSION_TOKEN: "" } });
    const both = spawnSync(process.execPath, [script, "--dry-run", "--apply", "--scan-id", "00000000-0000-4000-8000-000000000000"], { encoding: "utf8", env: { ...process.env, EMKE_API_URL: "", EMKE_SESSION_TOKEN: "" } });
    expect(neither.status).toBe(2);
    expect(both.status).toBe(2);
    expect(neither.stderr).toMatch(/exactly one|二选一/i);
    expect(both.stderr).toMatch(/exactly one|二选一/i);
  });
});

describe("review ownership migration API", () => {
  let testApi: Awaited<ReturnType<typeof startTestApiServer>>;
  const tempDirectories: string[] = [];

  beforeAll(async () => {
    testApi = await startTestApiServer(app);
  });

  afterAll(async () => {
    await testApi.close();
  });

  beforeEach(async () => {
    const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "emke-owner-migration-"));
    tempDirectories.push(tempDirectory);
    process.env.REVIEWS_DB_PATH = path.join(tempDirectory, "reviews.json");
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "0";
    delete process.env.DATABASE_URL;
    delete process.env.POSTGRES_URL;
    delete process.env.POSTGRES_PRISMA_URL;
    delete process.env.VERCEL;
    await mutateDb((db) => Object.assign(db, createEmptyDb()));
  });

  afterEach(() => {
    delete process.env.REVIEWS_DB_PATH;
    delete process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH;
    for (const directory of tempDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
  });

  async function seedTrusted(id: string, role: TrustedAccount["role"], aliases: string[] = []) {
    return createTrustedAccount({
      id,
      displayName: id,
      role,
      active: true,
      accessCodeHash: await hashAccessCode("test-only-access-code"),
      legacyAliases: aliases,
      createdById: "test-seed"
    });
  }

  async function authorization(id: string) {
    const response = await testApi.request.post("/api/access").send({ accountId: id, accessCode: "test-only-access-code" });
    expect(response.status).toBe(200);
    return { Authorization: `Bearer ${response.body.session.token}` };
  }

  it("lets only a trusted administrator preview and apply an expiring scan", async () => {
    await seedTrusted("admin.one", "管理员");
    await seedTrusted("designer.hale", "设计师", ["legacy hale"]);
    await seedTrusted("ops.one", "运营");
    await mutateDb((db) => db.tasks.push(
      task("alias", "legacy hale", "Historical Hale"),
      task("unknown", "unknown owner", "Unknown")
    ));
    const admin = await authorization("admin.one");
    const operations = await authorization("ops.one");

    expect((await testApi.request.post("/api/accounts/ownership-migration/dry-run").set(operations)).status).toBe(403);
    const preview = await testApi.request.post("/api/accounts/ownership-migration/dry-run").set(admin).send({});
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({
      report: {
        scannedTasks: 2,
        mappedTasks: 1,
        unresolvedTasks: [{ taskId: "unknown", legacyOwner: "unknown owner", reason: "no_match" }]
      }
    });
    expect(preview.body.scanId).toMatch(/^[a-f0-9-]{36}$/);
    expect(await listStoreKeys("ownership-scan:")).toHaveLength(1);

    const applied = await testApi.request.post("/api/accounts/ownership-migration/apply").set(admin).send({ scanId: preview.body.scanId });
    expect(applied.status).toBe(200);
    expect(applied.body.report).toEqual(preview.body.report);
    expect(await listStoreKeys("ownership-scan:")).toEqual([]);
    const migrated = (await readDb()).tasks;
    expect(migrated.find((item) => item.id === "alias")).toMatchObject({ submitterId: "designer.hale", submitterName: "Historical Hale", ownerMigrationState: "mapped" });
    expect(migrated.find((item) => item.id === "unknown")).toMatchObject({ submitterId: "unknown owner", ownerMigrationState: "unresolved" });
  });

  it("rejects an expired, missing, or stale scan without partially applying it", async () => {
    await seedTrusted("admin.one", "管理员");
    await seedTrusted("designer.hale", "设计师", ["legacy hale"]);
    await mutateDb((db) => db.tasks.push(
      task("stable", "designer.hale", "Hale"),
      task("alias", "legacy hale", "Historical Hale")
    ));
    const admin = await authorization("admin.one");
    expect((await testApi.request.post("/api/accounts/ownership-migration/apply").set(admin).send({ scanId: "00000000-0000-4000-8000-000000000000" })).status).toBe(404);

    const expiredPreview = await testApi.request.post("/api/accounts/ownership-migration/dry-run").set(admin).send({});
    const expiredKey = `ownership-scan:${expiredPreview.body.scanId}`;
    const expiredScan = await readStoreValue<Record<string, unknown>>(expiredKey);
    await writeStoreValue(expiredKey, { ...expiredScan, expiresAt: "2000-01-01T00:00:00.000Z" });
    expect((await testApi.request.post("/api/accounts/ownership-migration/apply").set(admin).send({ scanId: expiredPreview.body.scanId })).status).toBe(404);
    expect(await readStoreValue(expiredKey)).toBeUndefined();

    const preview = await testApi.request.post("/api/accounts/ownership-migration/dry-run").set(admin).send({});
    await mutateDb((db) => {
      db.tasks.find((item) => item.id === "alias")!.updatedAt = "2026-08-12T00:10:00.000Z";
    });
    const stale = await testApi.request.post("/api/accounts/ownership-migration/apply").set(admin).send({ scanId: preview.body.scanId });
    expect(stale.status).toBe(409);
    const tasks = (await readDb()).tasks;
    expect(tasks.find((item) => item.id === "stable")!.ownerMigrationState).toBeUndefined();
    expect(tasks.find((item) => item.id === "alias")!.ownerMigrationState).toBeUndefined();
  });
});
