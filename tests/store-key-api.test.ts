import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const testDirectories: string[] = [];

async function loadLocalStore() {
  vi.resetModules();
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "emke-direct-store-"));
  testDirectories.push(directory);
  process.env.REVIEWS_DB_PATH = path.join(directory, "reviews.json");
  return import("../server/db");
}

describe("direct store keys in local mode", () => {
  beforeEach(() => {
    delete process.env.VERCEL;
  });

  afterEach(() => {
    delete process.env.REVIEWS_DB_PATH;
    delete process.env.DATABASE_URL;
    delete process.env.POSTGRES_URL;
    delete process.env.POSTGRES_PRISMA_URL;
    vi.restoreAllMocks();
    for (const directory of testDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
  });

  it("reads, writes, lists, and deletes independently addressed values", async () => {
    const store = await loadLocalStore();

    expect(await store.readStoreValue("account:mei.lin")).toBeUndefined();
    await store.writeStoreValue("account:mei.lin", { displayName: "Mei Lin" });
    await store.writeStoreValue("session:one", { token: "one" });

    expect(await store.readStoreValue("account:mei.lin")).toEqual({ displayName: "Mei Lin" });
    expect(await store.listStoreKeys("account:")).toEqual(["account:mei.lin"]);
    expect(await store.deleteStoreValue("account:mei.lin")).toEqual({ displayName: "Mei Lin" });
    expect(await store.readStoreValue("account:mei.lin")).toBeUndefined();
  });

  it("rejects invalid keys before resolving a local filename", async () => {
    const store = await loadLocalStore();

    await expect(store.writeStoreValue("../reviews", { unsafe: true })).rejects.toThrow(/key|键/i);
    await expect(store.readStoreValue("account/mei")).rejects.toThrow(/key|键/i);
    await expect(store.listStoreKeys("../")).rejects.toThrow(/key|键/i);
  });

  it("uses compare-and-set timestamps to reject a stale direct write", async () => {
    const store = await loadLocalStore();
    const first = { value: "first", updatedAt: "2026-08-12T00:00:00.000Z" };
    const second = { value: "second", updatedAt: "2026-08-12T00:01:00.000Z" };

    await store.writeStoreValue("account:mei.lin", first);
    await store.writeStoreValue("account:mei.lin", second, { expectedUpdatedAt: first.updatedAt });

    await expect(store.writeStoreValue("account:mei.lin", { value: "stale", updatedAt: "2026-08-12T00:02:00.000Z" }, {
      expectedUpdatedAt: first.updatedAt
    })).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect(await store.readStoreValue("account:mei.lin")).toEqual(second);
  });

  it("serializes concurrent local writes without leaving partial files", async () => {
    const store = await loadLocalStore();
    const values = Array.from({ length: 12 }, (_, index) => ({ index, updatedAt: `2026-08-12T00:00:${String(index).padStart(2, "0")}.000Z` }));

    await Promise.all(values.map((value) => store.writeStoreValue("session:concurrent", value)));

    expect(values).toContainEqual(await store.readStoreValue("session:concurrent"));
    const storageDirectory = path.join(path.dirname(process.env.REVIEWS_DB_PATH!), "store");
    expect(fs.readdirSync(storageDirectory).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});

const postgresMock = vi.hoisted(() => ({
  factory: vi.fn(),
  values: new Map<string, unknown>()
}));

vi.mock("postgres", () => ({ default: postgresMock.factory }));

function queryText(strings: unknown) {
  return Array.isArray(strings) ? strings.join("?").replace(/\s+/g, " ").trim() : String(strings);
}

async function loadPostgresStore() {
  postgresMock.values.clear();
  postgresMock.factory.mockReset();
  postgresMock.factory.mockImplementation(() => {
    const sql = vi.fn(async (strings: unknown, ...values: unknown[]) => {
      const text = queryText(strings);
      if (text.startsWith("select value from emke_design_review_store")) {
        const value = postgresMock.values.get(values[0] as string);
        return value === undefined ? [] : [{ value }];
      }
      if (text.startsWith("select key from emke_design_review_store")) {
        const prefix = String(values[0]).slice(0, -1);
        return [...postgresMock.values.keys()].filter((key) => key.startsWith(prefix)).sort().map((key) => ({ key }));
      }
      if (text.startsWith("delete from emke_design_review_store")) {
        const key = values[0] as string;
        const value = postgresMock.values.get(key);
        postgresMock.values.delete(key);
        return value === undefined ? [] : [{ value }];
      }
      if (text.startsWith("insert into emke_design_review_store")) {
        postgresMock.values.set(values[0] as string, values[1]);
        return [];
      }
      return [];
    }) as ReturnType<typeof vi.fn> & { begin: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn>; json: (value: unknown) => unknown };
    sql.begin = vi.fn(async (callback: (transaction: typeof sql) => unknown) => callback(sql));
    sql.end = vi.fn(async () => undefined);
    sql.json = (value) => value;
    return sql;
  });
  vi.resetModules();
  process.env.DATABASE_URL = "postgresql://example.invalid/reviews";
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  return import("../server/db");
}

describe("direct store keys in Postgres mode", () => {
  afterEach(() => {
    delete process.env.DATABASE_URL;
    delete process.env.POSTGRES_URL;
    delete process.env.POSTGRES_PRISMA_URL;
    vi.restoreAllMocks();
  });

  it("has the same independent read, list, and delete behavior", async () => {
    const store = await loadPostgresStore();

    await store.writeStoreValue("account:mei.lin", { displayName: "Mei Lin" });
    await store.writeStoreValue("session:one", { token: "one" });

    expect(await store.readStoreValue("account:mei.lin")).toEqual({ displayName: "Mei Lin" });
    expect(await store.listStoreKeys("account:")).toEqual(["account:mei.lin"]);
    expect(await store.deleteStoreValue("account:mei.lin")).toEqual({ displayName: "Mei Lin" });
    expect(await store.readStoreValue("account:mei.lin")).toBeUndefined();
  });

  it("uses the same compare-and-set and concurrent-write behavior", async () => {
    const store = await loadPostgresStore();
    const first = { value: "first", updatedAt: "2026-08-12T00:00:00.000Z" };
    const second = { value: "second", updatedAt: "2026-08-12T00:01:00.000Z" };

    await store.writeStoreValue("account:mei.lin", first);
    await store.writeStoreValue("account:mei.lin", second, { expectedUpdatedAt: first.updatedAt });
    await expect(store.writeStoreValue("account:mei.lin", { value: "stale", updatedAt: "2026-08-12T00:02:00.000Z" }, {
      expectedUpdatedAt: first.updatedAt
    })).rejects.toMatchObject({ code: "STORE_CONFLICT" });

    const values = Array.from({ length: 8 }, (_, index) => ({ index, updatedAt: `2026-08-12T00:02:${String(index).padStart(2, "0")}.000Z` }));
    await Promise.all(values.map((value) => store.writeStoreValue("session:concurrent", value)));
    expect(values).toContainEqual(await store.readStoreValue("session:concurrent"));
  });
});
