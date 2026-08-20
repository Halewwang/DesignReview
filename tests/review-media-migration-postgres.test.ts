import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReviewTask } from "../server/types.js";

const postgresMock = vi.hoisted(() => ({ factory: vi.fn() }));
vi.mock("postgres", () => ({ default: postgresMock.factory }));

type Failure = {
  failReviewUpsert?: boolean;
  failAfterCommit?: boolean;
  lockGroups: string[][];
  queries: string[];
};

function queryText(strings: unknown) {
  return Array.isArray(strings) ? strings.join("?").replace(/\s+/g, " ").trim() : String(strings);
}

function cloneRecords(records: Map<string, unknown>) {
  return new Map([...records].map(([key, value]) => [key, structuredClone(value)]));
}

function createPostgresFixture(records: Map<string, unknown>, failure: Failure, locks: string[] = []) {
  const sql = vi.fn(async (strings: unknown, ...values: unknown[]) => {
    const text = queryText(strings);
    failure.queries.push(text);
    if (text.startsWith("create table") || text.startsWith("create or replace function") || text.startsWith("drop trigger") || text.startsWith("create trigger") || text.includes("set_config")) return [];
    if (text.includes("pg_advisory_xact_lock")) {
      locks.push(String(values[0]));
      return [];
    }
    if (text.startsWith("select value from emke_design_review_store")) {
      const value = records.get(String(values[0]));
      return value === undefined ? [] : [{ value: structuredClone(value) }];
    }
    if (text.startsWith("insert into emke_design_review_store")) {
      const key = String(values[0]);
      if (failure.failReviewUpsert && key === "reviews") throw new Error("fixture review upsert failure");
      records.set(key, structuredClone(values[1]));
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
    const transactionLocks: string[] = [];
    const transactionSql = createPostgresFixture(transactionRecords, failure, transactionLocks);
    const result = await callback(transactionSql);
    records.clear();
    for (const [key, value] of transactionRecords) records.set(key, value);
    failure.lockGroups.push(transactionLocks);
    if (failure.failAfterCommit && transactionLocks.includes("reviews") && transactionLocks.includes("media-migration:lease")) {
      failure.failAfterCommit = false;
      throw new Error("fixture commit result unknown");
    }
    return result;
  });
  return sql;
}

async function loadPostgresMigration(failure: Failure) {
  vi.resetModules();
  const records = new Map<string, unknown>();
  postgresMock.factory.mockReset();
  postgresMock.factory.mockImplementation(() => createPostgresFixture(records, failure));
  process.env.DATABASE_URL = "postgresql://fixture.invalid/reviews";
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  const db = await import("../server/db.js");
  const migration = await import("../server/services/reviewMediaMigration.js");
  const media = await import("../server/services/reviewMedia.js");
  return { db, migration, media, records };
}

async function loadIsolatedPostgresDb(failure: Failure, records: Map<string, unknown>) {
  vi.resetModules();
  postgresMock.factory.mockImplementation(() => createPostgresFixture(records, failure));
  process.env.DATABASE_URL = "postgresql://fixture.invalid/reviews";
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  return import("../server/db.js");
}

const image = `data:image/png;base64,${Buffer.from("postgres-migration").toString("base64")}`;

function frame() {
  return {
    id: "frame_pg_migration",
    taskId: "task_pg_migration",
    submissionRound: 1,
    figmaNodeId: "upload_1",
    pageName: "Uploaded",
    frameName: "hero.png",
    width: 640,
    height: 480,
    exportedImageUrl: image,
    selected: true,
    sortOrder: 0
  };
}

async function seed(db: typeof import("../server/db.js")) {
  await db.mutateDb((database) => {
    Object.assign(database, db.createEmptyDb());
    database.tasks.push({ id: "task_pg_migration", title: "Migration", contentType: "官网 Banner", description: "", source: "upload", status: "draft", priority: "普通", submitterName: "Hale", submitterRole: "设计师", createdAt: "2026-08-12T00:00:00.000Z", updatedAt: "2026-08-12T00:00:00.000Z", submissionRound: 1 });
    database.frames.push(frame());
  });
}

afterEach(() => {
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  vi.restoreAllMocks();
});

describe("review media migration PostgreSQL parity", () => {
  it("fences the lease and review-core CAS in the same transaction", async () => {
    const failure: Failure = { lockGroups: [], queries: [] };
    const { db, migration } = await loadPostgresMigration(failure);
    await seed(db);
    failure.lockGroups.length = 0;

    await expect(migration.migrateReviewMediaStorage({ dryRun: false, batchSize: 1 })).resolves.toMatchObject({ migratedFrames: 1, complete: true });

    expect((await db.readDb()).frames[0]).toMatchObject({ exportedMedia: expect.any(Object) });
    expect(failure.lockGroups.some((group) => group.includes("reviews") && group.includes("media-migration:lease"))).toBe(true);
  });

  it("rolls back a failed core CAS and removes only the unreferenced prepared media", async () => {
    const failure: Failure = { lockGroups: [], queries: [] };
    const { db, migration, media } = await loadPostgresMigration(failure);
    await seed(db);
    failure.failReviewUpsert = true;

    await expect(migration.migrateReviewMediaStorage({ dryRun: false, batchSize: 1 })).rejects.toThrow("fixture review upsert failure");

    expect((await db.readDb()).frames[0]).toMatchObject({ exportedImageUrl: image });
    expect(await db.readStoreValue(media.mediaRecordKey("task_pg_migration", "frame_pg_migration", "exported"))).toBeUndefined();
  });

  it("does not delete referenced media when the commit succeeded but its result was unknown", async () => {
    const failure: Failure = { lockGroups: [], queries: [] };
    const { db, migration, media } = await loadPostgresMigration(failure);
    await seed(db);
    failure.failAfterCommit = true;

    await expect(migration.migrateReviewMediaStorage({ dryRun: false, batchSize: 1 })).rejects.toThrow("fixture commit result unknown");

    const storedFrame = (await db.readDb()).frames[0]!;
    expect(storedFrame).toMatchObject({ exportedMedia: expect.any(Object) });
    expect(await db.readStoreValue(media.mediaRecordKey("task_pg_migration", "frame_pg_migration", "exported"))).toBeDefined();
  });

  it("rejects a legacy PostgreSQL writer that revives a recycled project or appends its old Frame", async () => {
    const failure: Failure = { lockGroups: [], queries: [] };
    const { db } = await loadPostgresMigration(failure);
    await seed(db);
    await db.mutateDb((database) => {
      database.tasks[0]!.status = "recycled";
      database.tasks[0]!.deletion = {
        deletedAt: "2026-08-12T01:00:00.000Z",
        purgeAfter: "2026-08-19T01:00:00.000Z",
        deletedById: "designer.hale",
        deletedByName: "Hale",
        deletedByRole: "设计师",
        deleteReason: "race fence",
        deletedFromStatus: "draft"
      };
    });
    const before = await db.readDb();

    await expect(db.mutateDb((database) => {
      database.tasks[0]!.status = "frame_selection";
      database.frames.push({ ...frame(), id: "late-pg-frame", frameName: "late.png" });
    })).rejects.toMatchObject({ code: "RECYCLED_PROJECT" });

    expect(await db.readDb()).toEqual(before);
  });

  it("uses the dedicated restore permit for one atomic core and media-access transition", async () => {
    const failure: Failure = { lockGroups: [], queries: [] };
    const { db } = await loadPostgresMigration(failure);
    await seed(db);
    await db.mutateDb((database) => {
      const task = database.tasks[0]!;
      task.status = "recycled";
      task.updatedAt = "2026-08-12T01:00:00.000Z";
      task.writeGeneration = 2;
      task.deletion = {
        deletedAt: task.updatedAt,
        purgeAfter: "2026-08-19T01:00:00.000Z",
        deletedById: "designer.hale",
        deletedByName: "Hale",
        deletedByRole: "设计师",
        deleteReason: "restore fixture",
        deletedFromStatus: "draft"
      };
    });
    await db.writeStoreValue("media-access:task_pg_migration", { taskId: "task_pg_migration", state: "recycled", version: 2, updatedAt: "2026-08-12T01:00:00.000Z" });
    failure.lockGroups.length = 0;
    failure.queries.length = 0;

    await db.restoreRecycledProjectWithStore({
      taskId: "task_pg_migration",
      expectedUpdatedAt: "2026-08-12T01:00:00.000Z",
      restoredAt: "2026-08-13T00:00:00.000Z",
      mediaAccessKey: "media-access:task_pg_migration",
      actor: { actorName: "Hale", actorRole: "设计师" }
    });

    expect((await db.readDb()).tasks[0]).toMatchObject({ status: "draft", writeGeneration: 3 });
    expect((await db.readDb()).tasks[0]).not.toHaveProperty("deletion");
    expect(await db.readStoreValue("media-access:task_pg_migration")).toMatchObject({ state: "active", version: 3 });
    expect(failure.lockGroups).toContainEqual(["reviews", "media-access:task_pg_migration"]);
    expect(failure.queries.some((text) => text.includes("emke.recycle_restore_task"))).toBe(true);
  });

  it.each(["unknown_status", "voided", "recycled"] as const)("rejects PostgreSQL restore metadata with invalid prior status %s without rotating media", async (deletedFromStatus) => {
    const failure: Failure = { lockGroups: [], queries: [] };
    const { db } = await loadPostgresMigration(failure);
    await seed(db);
    await db.mutateDb((database) => {
      const task = database.tasks[0]!;
      task.status = "recycled";
      task.updatedAt = "2026-08-12T01:00:00.000Z";
      task.deletion = {
        deletedAt: task.updatedAt,
        purgeAfter: "2026-08-19T01:00:00.000Z",
        deletedById: "designer.hale",
        deletedByName: "Hale",
        deletedByRole: "设计师",
        deleteReason: "malformed restore fixture",
        deletedFromStatus: deletedFromStatus as any
      };
    });
    const mediaAccess = { taskId: "task_pg_migration", state: "recycled" as const, version: 2, updatedAt: "2026-08-12T01:00:00.000Z" };
    await db.writeStoreValue("media-access:task_pg_migration", mediaAccess);
    const before = await db.readDb();

    await expect(db.restoreRecycledProjectWithStore({
      taskId: "task_pg_migration",
      expectedUpdatedAt: "2026-08-12T01:00:00.000Z",
      restoredAt: "2026-08-13T00:00:00.000Z",
      mediaAccessKey: "media-access:task_pg_migration",
      actor: { actorName: "Hale", actorRole: "设计师" }
    })).rejects.toMatchObject({ code: "STORE_CONFLICT" });

    expect(await db.readDb()).toEqual(before);
    expect(await db.readStoreValue("media-access:task_pg_migration")).toEqual(mediaAccess);
  });

  it("rejects a PostgreSQL recycled record without complete deletion metadata without rotating media", async () => {
    const failure: Failure = { lockGroups: [], queries: [] };
    const { db } = await loadPostgresMigration(failure);
    await seed(db);
    await db.mutateDb((database) => {
      const task = database.tasks[0]!;
      task.status = "recycled";
      task.updatedAt = "2026-08-12T01:00:00.000Z";
      delete task.deletion;
    });
    const mediaAccess = { taskId: "task_pg_migration", state: "recycled" as const, version: 2, updatedAt: "2026-08-12T01:00:00.000Z" };
    await db.writeStoreValue("media-access:task_pg_migration", mediaAccess);
    const before = await db.readDb();

    await expect(db.restoreRecycledProjectWithStore({
      taskId: "task_pg_migration",
      expectedUpdatedAt: "2026-08-12T01:00:00.000Z",
      restoredAt: "2026-08-13T00:00:00.000Z",
      mediaAccessKey: "media-access:task_pg_migration",
      actor: { actorName: "Hale", actorRole: "设计师" }
    })).rejects.toMatchObject({ code: "STORE_CONFLICT" });

    expect(await db.readDb()).toEqual(before);
    expect(await db.readStoreValue("media-access:task_pg_migration")).toEqual(mediaAccess);
  });

  it.each([
    ["a blank deleting name", (task: ReviewTask) => { task.deletion!.deletedByName = " "; }],
    ["a mismatched current version", (task: ReviewTask) => { task.updatedAt = "2026-08-12T01:00:01.000Z"; }]
  ])("rejects a PostgreSQL recycled record with %s without rotating media", async (_label, corrupt) => {
    const failure: Failure = { lockGroups: [], queries: [] };
    const { db } = await loadPostgresMigration(failure);
    await seed(db);
    await db.mutateDb((database) => {
      const task = database.tasks[0]!;
      task.status = "recycled";
      task.updatedAt = "2026-08-12T01:00:00.000Z";
      task.deletion = {
        deletedAt: "2026-08-12T01:00:00.000Z",
        purgeAfter: "2026-08-19T01:00:00.000Z",
        deletedById: "designer.hale",
        deletedByName: "Hale",
        deletedByRole: "设计师",
        deleteReason: "malformed restore fixture",
        deletedFromStatus: "draft"
      };
      corrupt(task);
    });
    const mediaAccess = { taskId: "task_pg_migration", state: "recycled" as const, version: 2, updatedAt: "2026-08-12T01:00:00.000Z" };
    await db.writeStoreValue("media-access:task_pg_migration", mediaAccess);
    const before = await db.readDb();
    const expectedUpdatedAt = before.tasks[0]!.updatedAt;

    await expect(db.restoreRecycledProjectWithStore({
      taskId: "task_pg_migration",
      expectedUpdatedAt,
      restoredAt: "2026-08-13T00:00:00.000Z",
      mediaAccessKey: "media-access:task_pg_migration",
      actor: { actorName: "Hale", actorRole: "设计师" }
    })).rejects.toMatchObject({ code: "STORE_CONFLICT" });

    expect(await db.readDb()).toEqual(before);
    expect(await db.readStoreValue("media-access:task_pg_migration")).toEqual(mediaAccess);
  });

  it("installs the PostgreSQL fence idempotently under a transaction-scoped schema lock without a trigger gap", async () => {
    const failure: Failure = { lockGroups: [], queries: [] };
    const records = new Map<string, unknown>();
    const first = await loadIsolatedPostgresDb(failure, records);
    const second = await loadIsolatedPostgresDb(failure, records);

    await Promise.all([first.readDb(), second.readDb()]);

    expect(failure.lockGroups.filter((group) => group.includes("emke_recycled_review_fence_schema_v1"))).toHaveLength(2);
    expect(failure.queries.filter((text) => text.startsWith("create or replace function emke_reject_recycled_review_mutation"))).toHaveLength(2);
    expect(failure.queries.filter((text) => text.startsWith("drop trigger"))).toHaveLength(2);
    expect(failure.queries.filter((text) => text.startsWith("create trigger emke_reject_recycled_review_mutation_trigger"))).toHaveLength(2);
  });
});
