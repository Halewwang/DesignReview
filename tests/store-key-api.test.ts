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
    expect(await store.listStoreKeys("missing:")).toEqual([]);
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

  it("rolls back every local direct key when the second multi-key commit write fails, then permits a safe retry", async () => {
    const store = await loadLocalStore();
    const accountKey = "account:atomic.admin";
    const markerKey = "trusted-accounts:initialized";
    const originalRename = fs.renameSync;
    let directValueWrites = 0;
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((source, target) => {
      if (
        String(target).includes(`${path.sep}store${path.sep}`) &&
        String(target).endsWith(".json") &&
        path.basename(String(target)) !== "direct-store-transaction.json" &&
        ++directValueWrites === 2
      ) {
        throw new Error("simulated second direct-key write failure");
      }
      return originalRename(source, target);
    });

    await expect(store.mutateDirectStore([accountKey, markerKey], (transaction: any) => {
      transaction.write(accountKey, { id: "atomic.admin" });
      transaction.write(markerKey, { accountId: "atomic.admin" });
    })).rejects.toThrow("simulated second direct-key write failure");
    renameSpy.mockRestore();

    expect(await store.readStoreValue(accountKey)).toBeUndefined();
    expect(await store.readStoreValue(markerKey)).toBeUndefined();

    await store.mutateDirectStore([accountKey, markerKey], (transaction: any) => {
      transaction.write(accountKey, { id: "atomic.admin" });
      transaction.write(markerKey, { accountId: "atomic.admin" });
    });
    expect(await store.readStoreValue(accountKey)).toEqual({ id: "atomic.admin" });
    expect(await store.readStoreValue(markerKey)).toEqual({ accountId: "atomic.admin" });
  });

  it("recovers an interrupted prepared journal before returning a direct-store read", async () => {
    const store = await loadLocalStore();
    const accountKey = "account:recovery.admin";
    const storageDirectory = path.join(path.dirname(process.env.REVIEWS_DB_PATH!), "store");
    fs.mkdirSync(storageDirectory, { recursive: true });
    fs.writeFileSync(path.join(storageDirectory, `${Buffer.from(accountKey).toString("base64url")}.json`), JSON.stringify({ id: "recovery.admin" }));
    fs.writeFileSync(path.join(storageDirectory, "direct-store-transaction.json"), JSON.stringify({
      version: 1,
      state: "prepared",
      changes: [{ key: accountKey, beforeExists: false, afterExists: true, after: { id: "recovery.admin" } }]
    }));

    expect(await store.readStoreValue(accountKey)).toBeUndefined();
    expect(fs.existsSync(path.join(storageDirectory, "direct-store-transaction.json"))).toBe(false);
  });
});

const postgresMock = vi.hoisted(() => ({
  factory: vi.fn(),
  values: new Map<string, unknown>(),
  queries: [] as string[],
  keyLockTails: new Map<string, Promise<void>>(),
  failTransactionInsertAt: undefined as number | undefined,
  beginBarrier: undefined as undefined | {
    participants: number;
    arrivals: number;
    promise: Promise<void>;
    release: () => void;
  }
}));

vi.mock("postgres", () => ({ default: postgresMock.factory }));

function queryText(strings: unknown) {
  return Array.isArray(strings) ? strings.join("?").replace(/\s+/g, " ").trim() : String(strings);
}

function armPostgresBeginBarrier(participants: number) {
  let release = () => {};
  const promise = new Promise<void>((resolve) => { release = resolve; });
  postgresMock.beginBarrier = { participants, arrivals: 0, promise, release };
}

async function acquirePostgresKeyLock(key: string) {
  const predecessor = postgresMock.keyLockTails.get(key) ?? Promise.resolve();
  let release = () => {};
  const owned = new Promise<void>((resolve) => { release = resolve; });
  const tail = predecessor.then(() => owned);
  postgresMock.keyLockTails.set(key, tail);
  await predecessor;
  return () => {
    release();
    if (postgresMock.keyLockTails.get(key) === tail) postgresMock.keyLockTails.delete(key);
  };
}

async function loadPostgresStore() {
  postgresMock.values.clear();
  postgresMock.queries.length = 0;
  postgresMock.keyLockTails.clear();
  postgresMock.failTransactionInsertAt = undefined;
  postgresMock.beginBarrier = undefined;
  postgresMock.factory.mockReset();
  postgresMock.factory.mockImplementation(() => {
    type SqlMock = ReturnType<typeof vi.fn> & {
      begin: ReturnType<typeof vi.fn>;
      end: ReturnType<typeof vi.fn>;
      json: (value: unknown) => unknown;
    };
    type TransactionState = { releases: Array<() => void>; values: Map<string, unknown>; insertCount: number; lockCount: number };
    const makeSql = (transaction?: TransactionState): SqlMock => {
      const sql = vi.fn(async (strings: unknown, ...values: unknown[]) => {
        const text = queryText(strings);
        postgresMock.queries.push(text);
        if (text.startsWith("select pg_advisory_xact_lock")) {
          if (!transaction) throw new Error("advisory transaction lock used outside a transaction");
          transaction.releases.push(await acquirePostgresKeyLock(String(values[0])));
          if (transaction.lockCount === 0) transaction.values = new Map(postgresMock.values);
          transaction.lockCount += 1;
          return [];
        }
        if (text.startsWith("select value from emke_design_review_store")) {
          const value = (transaction?.values ?? postgresMock.values).get(values[0] as string);
          return value === undefined ? [] : [{ value }];
        }
        if (text.startsWith("select key from emke_design_review_store")) {
          const prefix = String(values[0]);
          return [...(transaction?.values ?? postgresMock.values).keys()].filter((key) => key.startsWith(prefix)).sort().map((key) => ({ key }));
        }
        if (text.startsWith("delete from emke_design_review_store")) {
          const key = values[0] as string;
          const targetValues = transaction?.values ?? postgresMock.values;
          const value = targetValues.get(key);
          targetValues.delete(key);
          return value === undefined ? [] : [{ value }];
        }
        if (text.startsWith("insert into emke_design_review_store")) {
          if (transaction && postgresMock.failTransactionInsertAt !== undefined && ++transaction.insertCount === postgresMock.failTransactionInsertAt) {
            throw new Error("simulated second Postgres upsert failure");
          }
          (transaction?.values ?? postgresMock.values).set(values[0] as string, values[1]);
          return [];
        }
        return [];
      }) as SqlMock;
      sql.begin = vi.fn();
      sql.end = vi.fn(async () => undefined);
      sql.json = (value) => value;
      return sql;
    };
    const sql = makeSql();
    sql.begin = vi.fn(async (callback: (transaction: SqlMock) => unknown) => {
      const barrier = postgresMock.beginBarrier;
      if (barrier) {
        barrier.arrivals += 1;
        if (barrier.arrivals === barrier.participants) {
          postgresMock.beginBarrier = undefined;
          barrier.release();
        }
        await barrier.promise;
      }
      const transaction: TransactionState = { releases: [], values: new Map(postgresMock.values), insertCount: 0, lockCount: 0 };
      try {
        const result = await callback(makeSql(transaction));
        postgresMock.values.clear();
        for (const [key, value] of transaction.values) postgresMock.values.set(key, value);
        return result;
      } finally {
        for (const release of transaction.releases.reverse()) release();
      }
    });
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
    expect(await store.listStoreKeys("missing:")).toEqual([]);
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

  it("allows exactly one concurrent compare-and-set write for one Postgres key and version", async () => {
    const store = await loadPostgresStore();
    const initial = { value: "initial", updatedAt: "2026-08-12T00:00:00.000Z" };
    const candidates = [
      { value: "left", updatedAt: "2026-08-12T00:01:00.000Z" },
      { value: "right", updatedAt: "2026-08-12T00:02:00.000Z" }
    ];
    await store.writeStoreValue("account:race", initial);
    postgresMock.queries.length = 0;
    armPostgresBeginBarrier(2);

    const outcomes = await Promise.allSettled(candidates.map((candidate) => store.writeStoreValue("account:race", candidate, {
      expectedUpdatedAt: initial.updatedAt
    })));

    const successfulIndexes = outcomes.flatMap((outcome, index) => outcome.status === "fulfilled" ? [index] : []);
    const rejected = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected");
    expect(successfulIndexes).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toMatchObject({ name: "StoreConflictError", code: "STORE_CONFLICT" });
    expect(await store.readStoreValue("account:race")).toEqual(candidates[successfulIndexes[0]]);
    expect(postgresMock.queries.filter((query) => query.startsWith("select pg_advisory_xact_lock"))).toHaveLength(2);
    expect(postgresMock.queries.filter((query) => query.includes("for update"))).toHaveLength(2);
  });

  it("rolls back every direct key when the second Postgres upsert fails", async () => {
    const store = await loadPostgresStore();
    postgresMock.failTransactionInsertAt = 2;

    await expect(store.mutateDirectStore(["account:atomic.admin", "trusted-accounts:initialized"], (transaction: any) => {
      transaction.write("account:atomic.admin", { id: "atomic.admin" });
      transaction.write("trusted-accounts:initialized", { accountId: "atomic.admin" });
    })).rejects.toThrow("simulated second Postgres upsert failure");

    expect(await store.readStoreValue("account:atomic.admin")).toBeUndefined();
    expect(await store.readStoreValue("trusted-accounts:initialized")).toBeUndefined();
  });
});
