import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startTestApiServer } from "./helpers/testApiServer.js";

const postgresMock = vi.hoisted(() => ({
  factory: vi.fn(),
  values: new Map<string, unknown>(),
  lockGroups: [] as string[][]
}));

vi.mock("postgres", () => ({ default: postgresMock.factory }));

type SqlMock = ReturnType<typeof vi.fn> & {
  begin: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
  json: (value: unknown) => unknown;
};

function queryText(strings: unknown) {
  return Array.isArray(strings) ? strings.join("?").replace(/\s+/g, " ").trim() : String(strings);
}

function cloneRecords(records: Map<string, unknown>) {
  return new Map([...records].map(([key, value]) => [key, structuredClone(value)]));
}

function createPostgresFixture(records: Map<string, unknown>, locks: string[] = []): SqlMock {
  const sql = vi.fn(async (strings: unknown, ...values: unknown[]) => {
    const text = queryText(strings);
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
      records.set(String(values[0]), structuredClone(values[1]));
      return [];
    }
    if (text.startsWith("delete from emke_design_review_store")) {
      const previous = records.get(String(values[0]));
      records.delete(String(values[0]));
      return previous === undefined ? [] : [{ value: structuredClone(previous) }];
    }
    throw new Error(`unexpected PostgreSQL fixture query: ${text}`);
  }) as SqlMock;
  sql.json = (value) => value;
  sql.end = vi.fn(async () => undefined);
  sql.begin = vi.fn(async (callback: (transactionSql: SqlMock) => unknown) => {
    const transactionRecords = cloneRecords(records);
    const transactionLocks: string[] = [];
    try {
      const result = await callback(createPostgresFixture(transactionRecords, transactionLocks));
      records.clear();
      for (const [key, value] of transactionRecords) records.set(key, value);
      return result;
    } finally {
      postgresMock.lockGroups.push(transactionLocks);
    }
  });
  return sql;
}

const taskId = "task_pg_lifecycle";
const mediaAccessKey = `media-access:${taskId}`;
const changedAt = "2026-08-13T10:00:00.000Z";
const designerHeaders = {
  "x-access-code": "emke.de",
  "x-actor-name": encodeURIComponent("Hale"),
  "x-actor-role": encodeURIComponent("设计师")
};
let testApi: Awaited<ReturnType<typeof startTestApiServer>>;
let databaseModule: typeof import("../server/db.js");

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  process.env.DATABASE_URL = "postgresql://fixture.invalid/reviews";
  process.env.FINAL_REVIEW_LINK_SECRET = "test-final-review-link-secret-with-more-than-32-characters";
  process.env.AI_REVIEW_DISABLE_BACKGROUND = "1";
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  delete process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH;
  postgresMock.factory.mockImplementation(() => createPostgresFixture(postgresMock.values));
  vi.resetModules();
  databaseModule = await import("../server/db.js");
  const { app } = await import("../server/index.js");
  testApi = await startTestApiServer(app);
});

afterAll(async () => {
  await testApi.close();
  delete process.env.DATABASE_URL;
  delete process.env.FINAL_REVIEW_LINK_SECRET;
  delete process.env.AI_REVIEW_DISABLE_BACKGROUND;
});

beforeEach(async () => {
  postgresMock.values.clear();
  postgresMock.lockGroups.length = 0;
  await databaseModule.mutateDb((database) => {
    Object.assign(database, databaseModule.createEmptyDb());
    database.tasks.push({
      id: taskId,
      title: "Postgres lifecycle rollback",
      contentType: "官网 Banner",
      description: "",
      source: "upload",
      status: "final_review",
      priority: "普通",
      submitterName: "Hale",
      submitterId: "Hale",
      submitterRole: "设计师",
      createdAt: changedAt,
      updatedAt: changedAt,
      submissionRound: 1
    });
    database.frames.push({
      id: "frame_pg_lifecycle",
      taskId,
      submissionRound: 1,
      figmaNodeId: "upload_1",
      pageName: "Uploaded",
      frameName: "hero.png",
      width: 1200,
      height: 800,
      exportedMedia: {
        id: "opaque-pg-lifecycle",
        mimeType: "image/png",
        sha256: "a".repeat(64),
        width: 1200,
        height: 800
      },
      selected: true,
      sortOrder: 0
    });
    database.finalReviewShares.push({
      id: "share_pg_lifecycle",
      taskId,
      submissionRound: 1,
      publicId: "public-pg-lifecycle",
      status: "active",
      createdAt: changedAt,
      expiresAt: "2026-08-20T10:00:00.000Z"
    });
  });
});

describe("review media lifecycle PostgreSQL atomicity", () => {
  it.each(["recycled", "purged"] as const)("rolls back the full share-revocation mutation when media access is already %s", async (state) => {
    const originalAccess = { taskId, state, version: 7, updatedAt: changedAt };
    await databaseModule.writeStoreValue(mediaAccessKey, originalAccess);
    const before = structuredClone(await databaseModule.readDb());
    postgresMock.lockGroups.length = 0;

    const response = await testApi.request
      .post(`/api/reviews/${taskId}/final-share/revoke`)
      .set(designerHeaders)
      .send({ submissionRound: 1, reason: "Retire this share." });

    expect(response.status).toBe(409);
    expect(await databaseModule.readDb()).toEqual(before);
    expect(await databaseModule.readStoreValue(mediaAccessKey)).toEqual(originalAccess);
    expect(postgresMock.lockGroups).toContainEqual(["reviews", mediaAccessKey]);
  });

  it("keeps a successful lifecycle mutation in the same reviews and media-access transaction", async () => {
    const originalAccess = { taskId, state: "active" as const, version: 7, updatedAt: changedAt };
    await databaseModule.writeStoreValue(mediaAccessKey, originalAccess);
    postgresMock.lockGroups.length = 0;

    const response = await testApi.request
      .post(`/api/reviews/${taskId}/final-share/regenerate`)
      .set(designerHeaders)
      .send({ submissionRound: 1 });

    expect(response.status).toBe(200);
    expect((await databaseModule.readDb()).finalReviewShares).toEqual([
      expect.objectContaining({ id: "share_pg_lifecycle", status: "revoked" }),
      expect.objectContaining({ taskId, submissionRound: 1, status: "active" })
    ]);
    expect(await databaseModule.readStoreValue(mediaAccessKey)).toMatchObject({ state: "active", version: 8 });
    expect(postgresMock.lockGroups).toContainEqual(["reviews", mediaAccessKey]);
  });
});
