import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReviewTask } from "../server/types.js";

const postgresMock = vi.hoisted(() => ({ factory: vi.fn() }));
vi.mock("postgres", () => ({ default: postgresMock.factory }));

type Failure = { failCertificateWrite: boolean; lockGroups: string[][]; queries: string[] };

function queryText(strings: unknown) {
  return Array.isArray(strings) ? strings.join("?").replace(/\s+/g, " ").trim() : String(strings);
}

function cloneRecords(records: Map<string, unknown>) {
  return new Map([...records].map(([key, value]) => [key, structuredClone(value)]));
}

function postgresFixture(records: Map<string, unknown>, failure: Failure, locks: string[] = []): any {
  const sql: any = vi.fn(async (strings: unknown, ...values: unknown[]) => {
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
    if (text.startsWith("select key from emke_design_review_store")) {
      const prefix = String(values[0]);
      return [...records.keys()].filter((key) => key.startsWith(prefix)).sort().map((key) => ({ key }));
    }
    if (text.startsWith("insert into emke_design_review_store")) {
      if (failure.failCertificateWrite && values[0] === "deletion-certificate:task_purge_pg") throw new Error("simulated certificate write failure");
      if (values[0] === "reviews") {
        const tasks = (values[1] as { tasks?: Array<{ id?: unknown }> })?.tasks ?? [];
        if (tasks.some((task) => typeof task.id === "string" && records.has(`deletion-certificate:${task.id}`))) {
          const error = new Error("RECYCLED_PROJECT");
          Object.assign(error, { code: "P0001" });
          throw error;
        }
      }
      records.set(String(values[0]), structuredClone(values[1]));
      return [];
    }
    if (text.startsWith("delete from emke_design_review_store")) {
      const previous = records.get(String(values[0]));
      records.delete(String(values[0]));
      return previous === undefined ? [] : [{ value: structuredClone(previous) }];
    }
    throw new Error(`unexpected PostgreSQL fixture query: ${text}`);
  });
  sql.json = (value: unknown) => value;
  sql.end = vi.fn(async () => undefined);
  sql.begin = vi.fn(async (callback: (transactionSql: any) => unknown) => {
    const transactionRecords = cloneRecords(records);
    const transactionLocks: string[] = [];
    try {
      const result = await callback(postgresFixture(transactionRecords, failure, transactionLocks));
      records.clear();
      for (const [key, value] of transactionRecords) records.set(key, value);
      return result;
    } finally {
      failure.lockGroups.push(transactionLocks);
    }
  });
  return sql;
}

function recycledTask(): ReviewTask {
  return {
    id: "task_purge_pg", title: "Postgres private title", contentType: "官网 Banner", description: "Postgres private content", source: "upload", status: "recycled", priority: "普通",
    submitterName: "Hale", submitterId: "designer.hale", ownerMigrationState: "mapped", submitterRole: "设计师", createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-13T00:00:00.000Z", submissionRound: 1, writeGeneration: 2,
    deletion: { deletedAt: "2026-08-13T00:00:00.000Z", purgeAfter: "2026-08-20T00:00:00.000Z", deletedById: "designer.hale", deletedByName: "Hale", deletedByRole: "设计师", deleteReason: "Postgres private reason", deletedFromStatus: "department_review" }
  };
}

async function loadPostgresFixture(failure: Failure) {
  vi.resetModules();
  process.env.DATABASE_URL = "postgresql://fixture.invalid/reviews";
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  const records = new Map<string, unknown>();
  postgresMock.factory.mockReset();
  postgresMock.factory.mockImplementation(() => postgresFixture(records, failure));
  const db = await import("../server/db.js");
  const media = await import("../server/services/reviewMedia.js");
  const purge = await import("../server/services/projectPurge.js");
  await db.mutateDb((database) => {
    Object.assign(database, db.createEmptyDb());
    database.tasks.push(recycledTask());
    database.frames.push({ id: "frame-pg", taskId: "task_purge_pg", submissionRound: 1, figmaNodeId: "upload:pg", pageName: "Upload", frameName: "pg.png", width: 1, height: 1, selected: true, sortOrder: 0 });
    database.results.push({ id: "result-pg", taskId: "task_purge_pg", submissionRound: 1, totalScore: 1, conclusion: "private", dimensionScores: {} as any, rawAiResponse: { private: true }, createdAt: "2026-08-12T00:00:00.000Z" });
  });
  const receipt = await media.putReviewMedia({ taskId: "task_purge_pg", frameId: "frame-pg", variant: "exported", dataUrl: `data:image/png;base64,${Buffer.from("postgres-purge-media").toString("base64")}`, width: 1, height: 1 });
  await media.setTaskMediaAccess("task_purge_pg", "recycled");
  failure.lockGroups.length = 0;
  return { db, media, purge, receipt, records };
}

afterEach(() => {
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  vi.restoreAllMocks();
});

describe("project purge PostgreSQL atomicity", () => {
  it("removes core and direct media in one transaction while activating the narrow purge fence", async () => {
    const failure: Failure = { failCertificateWrite: false, lockGroups: [], queries: [] };
    const { db, media, purge, receipt } = await loadPostgresFixture(failure);

    const result = await purge.purgeProject({ taskId: "task_purge_pg", expectedUpdatedAt: "2026-08-13T00:00:00.000Z", purgeType: "scheduled", now: "2026-08-20T00:00:00.000Z" });

    expect(result.purged).toBe(true);
    expect((await db.readDb()).tasks).toEqual([]);
    expect(await db.readStoreValue(receipt.recordKey)).toBeUndefined();
    expect(await db.readStoreValue("media-access:task_purge_pg")).toBeUndefined();
    expect(await db.readStoreValue("deletion-certificate:task_purge_pg")).toEqual(result.certificate);
    expect(failure.lockGroups.some((locks) => locks[0] === "reviews" && locks.includes("deletion-certificate:task_purge_pg") && locks.includes(receipt.recordKey))).toBe(true);
    expect(failure.queries.some((query) => query.includes("emke.recycle_purge_task"))).toBe(true);
    expect(failure.queries.some((query) => (
      query.includes("jsonb_array_elements(coalesce(NEW.value->'tasks'") &&
      query.includes("join emke_design_review_store as certificate")
    ))).toBe(true);
    expect(failure.queries.some((query) => query.includes("for next_task in select"))).toBe(false);
    expect(failure.queries.some((query) => query.includes("before insert or update on emke_design_review_store"))).toBe(true);
    await expect(media.putReviewMedia({
      taskId: "task_purge_pg",
      frameId: "frame-pg-late-upload",
      variant: "exported",
      dataUrl: `data:image/png;base64,${Buffer.from("pg-late-upload").toString("base64")}`,
      width: 1,
      height: 1
    })).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect(await db.readStoreValue("media:task_purge_pg:frame-pg-late-upload:exported")).toBeUndefined();
  });

  it("rolls back core, media, and certificate together when the final certificate write fails", async () => {
    const failure: Failure = { failCertificateWrite: false, lockGroups: [], queries: [] };
    const { db, purge, receipt } = await loadPostgresFixture(failure);
    failure.failCertificateWrite = true;

    await expect(purge.purgeProject({ taskId: "task_purge_pg", expectedUpdatedAt: "2026-08-13T00:00:00.000Z", purgeType: "scheduled", now: "2026-08-20T00:00:00.000Z" })).rejects.toThrow("simulated certificate write failure");

    expect((await db.readDb()).tasks.find((task) => task.id === "task_purge_pg")).toMatchObject({ status: "recycled" });
    expect(await db.readStoreValue(receipt.recordKey)).toBeDefined();
    expect(await db.readStoreValue("media-access:task_purge_pg")).toMatchObject({ state: "recycled" });
    expect(await db.readStoreValue("deletion-certificate:task_purge_pg")).toBeUndefined();
  });

  it("rejects an ordinary PostgreSQL writer that removes only the recycled task and leaves project-owned rows", async () => {
    const failure: Failure = { failCertificateWrite: false, lockGroups: [], queries: [] };
    const { db } = await loadPostgresFixture(failure);
    const before = structuredClone(await db.readDb());

    await expect(db.mutateDb((database) => {
      database.tasks = database.tasks.filter((task) => task.id !== "task_purge_pg");
    })).rejects.toMatchObject({ code: "RECYCLED_PROJECT" });

    const after = await db.readDb();
    expect(after).toEqual(before);
    expect(after.frames.find((frame) => frame.id === "frame-pg")).toBeDefined();
    expect(after.results.find((result) => result.id === "result-pg")).toBeDefined();
  });

  it("rejects a stale PostgreSQL review snapshot after the certificate is committed", async () => {
    const failure: Failure = { failCertificateWrite: false, lockGroups: [], queries: [] };
    const { db, purge } = await loadPostgresFixture(failure);
    const oldSnapshot = structuredClone(await db.readDb());
    await purge.purgeProject({ taskId: "task_purge_pg", expectedUpdatedAt: "2026-08-13T00:00:00.000Z", purgeType: "scheduled", now: "2026-08-20T00:00:00.000Z" });

    await expect(db.writeDb(oldSnapshot)).rejects.toThrow("RECYCLED_PROJECT");
    expect((await db.readDb()).tasks.find((task) => task.id === "task_purge_pg")).toBeUndefined();
    expect(await db.readStoreValue("deletion-certificate:task_purge_pg")).toEqual(expect.objectContaining({ projectId: "task_purge_pg" }));
  });
});
