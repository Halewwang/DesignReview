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

  it("fails closed instead of interleaving with a live external direct-store lock", async () => {
    const store = await loadLocalStore();
    const storageDirectory = path.join(path.dirname(process.env.REVIEWS_DB_PATH!), "store");
    fs.mkdirSync(storageDirectory, { recursive: true });
    fs.writeFileSync(path.join(storageDirectory, "direct-store.lock"), JSON.stringify({ pid: process.pid, createdAt: Date.now() }));

    await expect(store.writeStoreValue("account:locked.user", { id: "locked.user" })).rejects.toThrow(/busy|占用/i);
    await expect(store.readStoreValue("account:locked.user")).rejects.toThrow(/busy|占用/i);

    fs.rmSync(path.join(storageDirectory, "direct-store.lock"));
    await expect(store.writeStoreValue("account:locked.user", { id: "locked.user" })).resolves.toBeUndefined();
  });

  it("fails closed for a recent partial lock but recovers an abandoned partial lock after the safety window", async () => {
    const store = await loadLocalStore();
    const storageDirectory = path.join(path.dirname(process.env.REVIEWS_DB_PATH!), "store");
    const lockPath = path.join(storageDirectory, "direct-store.lock");
    fs.mkdirSync(storageDirectory, { recursive: true });
    fs.writeFileSync(lockPath, "partial-lock");

    await expect(store.writeStoreValue("account:partial-lock", { id: "partial-lock" })).rejects.toThrow(/busy|占用/i);

    const abandonedAt = new Date(Date.now() - 6 * 60 * 1000);
    fs.utimesSync(lockPath, abandonedAt, abandonedAt);
    await expect(store.writeStoreValue("account:partial-lock", { id: "partial-lock" })).resolves.toBeUndefined();
    expect(await store.readStoreValue("account:partial-lock")).toEqual({ id: "partial-lock" });
  });

  it("durably replays committed journal changes and rolls back prepared updates", async () => {
    const store = await loadLocalStore();
    const storageDirectory = path.join(path.dirname(process.env.REVIEWS_DB_PATH!), "store");
    const existingKey = "account:existing.user";
    const deletedKey = "account:deleted.user";
    const newKey = "account:new.user";
    const fileFor = (key: string) => path.join(storageDirectory, `${Buffer.from(key).toString("base64url")}.json`);
    fs.mkdirSync(storageDirectory, { recursive: true });
    fs.writeFileSync(fileFor(existingKey), JSON.stringify({ value: "new" }));
    fs.writeFileSync(fileFor(deletedKey), JSON.stringify({ value: "stale" }));
    fs.writeFileSync(path.join(storageDirectory, "direct-store-transaction.json"), JSON.stringify({
      version: 1,
      state: "committed",
      changes: [
        { key: existingKey, beforeExists: true, before: { value: "old" }, afterExists: true, after: { value: "new" } },
        { key: deletedKey, beforeExists: true, before: { value: "stale" }, afterExists: false },
        { key: newKey, beforeExists: false, afterExists: true, after: { value: "created" } }
      ]
    }));

    expect(await store.listStoreKeys("account:")).toEqual([existingKey, newKey]);
    expect(await store.readStoreValue(existingKey)).toEqual({ value: "new" });
    expect(await store.readStoreValue(newKey)).toEqual({ value: "created" });

    fs.writeFileSync(fileFor(existingKey), JSON.stringify({ value: "interrupted" }));
    fs.writeFileSync(path.join(storageDirectory, "direct-store-transaction.json"), JSON.stringify({
      version: 1,
      state: "prepared",
      changes: [{ key: existingKey, beforeExists: true, before: { value: "new" }, afterExists: true, after: { value: "interrupted" } }]
    }));
    expect(await store.readStoreValue(existingKey)).toEqual({ value: "new" });
  });

  it.each([
    ["the prepared journal rename", "journal-prepared"],
    ["the first data rename", "data-first"],
    ["the last data rename", "data-last"],
    ["the committed journal rename", "journal-committed"]
  ])("recovers a prepared transaction after an interruption at %s", async (_label, interruption) => {
    const store = await loadLocalStore();
    const accountKey = "account:journal-recovery";
    const markerKey = "trusted-accounts:initialized";
    const originalRename = fs.renameSync;
    let journalRenames = 0;
    let dataRenames = 0;
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((source, target) => {
      const journalRename = path.basename(String(target)) === "direct-store-transaction.json";
      if (journalRename) journalRenames += 1;
      else if (String(target).endsWith(".json")) dataRenames += 1;
      const shouldFail = interruption === "journal-prepared" && journalRename && journalRenames === 1
        || interruption === "data-first" && !journalRename && dataRenames === 1
        || interruption === "data-last" && !journalRename && dataRenames === 2
        || interruption === "journal-committed" && journalRename && journalRenames === 2;
      if (shouldFail) throw new Error("simulated durable journal interruption");
      return originalRename(source, target);
    });

    await expect(store.mutateDirectStore([accountKey, markerKey], (transaction: any) => {
      transaction.write(accountKey, { id: "journal-recovery" });
      transaction.write(markerKey, { accountId: "journal-recovery" });
    })).rejects.toThrow("simulated durable journal interruption");
    renameSpy.mockRestore();

    expect(await store.readStoreValue(accountKey)).toBeUndefined();
    expect(await store.readStoreValue(markerKey)).toBeUndefined();
    const storageDirectory = path.join(path.dirname(process.env.REVIEWS_DB_PATH!), "store");
    expect(fs.existsSync(path.join(storageDirectory, "direct-store-transaction.json"))).toBe(false);
  });

  it("replays a committed journal when cleanup is interrupted and later recovers from a second interruption", async () => {
    const store = await loadLocalStore();
    const accountKey = "account:committed-replay";
    const markerKey = "trusted-accounts:initialized";
    const storageDirectory = path.join(path.dirname(process.env.REVIEWS_DB_PATH!), "store");
    const journalPath = path.join(storageDirectory, "direct-store-transaction.json");
    const originalRemove = fs.rmSync;
    const cleanupSpy = vi.spyOn(fs, "rmSync").mockImplementation((target, options) => {
      if (path.resolve(String(target)) === path.resolve(journalPath)) throw new Error("simulated committed journal cleanup interruption");
      return originalRemove(target, options);
    });

    await store.mutateDirectStore([accountKey, markerKey], (transaction: any) => {
      transaction.write(accountKey, { id: "committed-replay" });
      transaction.write(markerKey, { accountId: "committed-replay" });
    });
    cleanupSpy.mockRestore();
    expect(fs.existsSync(journalPath)).toBe(true);

    const accountPath = path.join(storageDirectory, `${Buffer.from(accountKey).toString("base64url")}.json`);
    fs.writeFileSync(accountPath, JSON.stringify({ id: "incorrect-interrupted-value" }));
    const originalRename = fs.renameSync;
    let interrupted = true;
    const replaySpy = vi.spyOn(fs, "renameSync").mockImplementation((source, target) => {
      if (interrupted && path.resolve(String(target)) === path.resolve(accountPath)) {
        interrupted = false;
        throw new Error("simulated committed replay interruption");
      }
      return originalRename(source, target);
    });
    await expect(store.readStoreValue(accountKey)).rejects.toThrow("simulated committed replay interruption");
    replaySpy.mockRestore();

    expect(await store.readStoreValue(accountKey)).toEqual({ id: "committed-replay" });
    expect(await store.readStoreValue(markerKey)).toEqual({ accountId: "committed-replay" });
    expect(fs.existsSync(journalPath)).toBe(false);
  });

  it("fsyncs direct files before rename and the directory after rename and unlink", async () => {
    const store = await loadLocalStore();
    const events: string[] = [];
    const originalFsync = fs.fsyncSync;
    const originalRename = fs.renameSync;
    const originalRemove = fs.rmSync;
    vi.spyOn(fs, "fsyncSync").mockImplementation((descriptor) => { events.push("fsync"); return originalFsync(descriptor); });
    vi.spyOn(fs, "renameSync").mockImplementation((source, target) => { events.push("rename"); return originalRename(source, target); });
    vi.spyOn(fs, "rmSync").mockImplementation((target, options) => { events.push("unlink"); return originalRemove(target, options); });

    await store.mutateDirectStore(["account:durable.user", "trusted-accounts:initialized"], (transaction: any) => {
      transaction.write("account:durable.user", { id: "durable.user" });
      transaction.write("trusted-accounts:initialized", { accountId: "durable.user" });
    });

    expect(events.filter((event) => event === "rename").length).toBeGreaterThanOrEqual(4);
    expect(events.filter((event) => event === "fsync").length).toBeGreaterThanOrEqual(8);
    expect(events.lastIndexOf("unlink")).toBeGreaterThan(events.lastIndexOf("rename"));
    expect(events.slice(events.lastIndexOf("unlink") + 1)).toContain("fsync");
  });

  it("does not rename a direct-store journal before its durable file sync completes", async () => {
    const store = await loadLocalStore();
    const originalFsync = fs.fsyncSync;
    const renameSpy = vi.spyOn(fs, "renameSync");
    let fsyncs = 0;
    const fsyncSpy = vi.spyOn(fs, "fsyncSync").mockImplementation((descriptor) => {
      fsyncs += 1;
      if (fsyncs === 2) throw new Error("simulated journal file sync interruption");
      return originalFsync(descriptor);
    });

    await expect(store.writeStoreValue("account:sync-before-rename", { id: "sync-before-rename" })).rejects.toThrow("simulated journal file sync interruption");
    expect(renameSpy).not.toHaveBeenCalled();
    fsyncSpy.mockRestore();
    await expect(store.writeStoreValue("account:sync-before-rename", { id: "sync-before-rename" })).resolves.toBeUndefined();
  });

  it("rolls back both a consumed value and its related index when local cleanup fails", async () => {
    const store = await loadLocalStore();
    const sessionKey = "session:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const indexKey = "session-account:designer.hale:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    await store.writeStoreValue(sessionKey, { accountId: "designer.hale", tokenHash: "a".repeat(64) });
    await store.writeStoreValue(indexKey, { tokenHash: "a".repeat(64) });
    const indexPath = path.join(path.dirname(process.env.REVIEWS_DB_PATH!), "store", `${Buffer.from(indexKey).toString("base64url")}.json`);
    const originalRemove = fs.rmSync;
    let failed = false;
    const removeSpy = vi.spyOn(fs, "rmSync").mockImplementation((target, options) => {
      if (!failed && path.resolve(String(target)) === path.resolve(indexPath)) {
        failed = true;
        throw new Error("simulated related-index cleanup failure");
      }
      return originalRemove(target, options);
    });

    await expect(store.consumeStoreValue(sessionKey, () => [indexKey])).rejects.toThrow("simulated related-index cleanup failure");
    removeSpy.mockRestore();
    expect(await store.readStoreValue(sessionKey)).toMatchObject({ accountId: "designer.hale" });
    expect(await store.readStoreValue(indexKey)).toMatchObject({ tokenHash: "a".repeat(64) });

    await expect(store.consumeStoreValue(sessionKey, () => [indexKey])).resolves.toMatchObject({ accountId: "designer.hale" });
    expect(await store.readStoreValue(sessionKey)).toBeUndefined();
    expect(await store.readStoreValue(indexKey)).toBeUndefined();
  });
});

const postgresMock = vi.hoisted(() => ({
  factory: vi.fn(),
  values: new Map<string, unknown>(),
  queries: [] as string[],
  keyLockTails: new Map<string, Promise<void>>(),
  failTransactionInsertAt: undefined as number | undefined,
  failTransactionDeleteAt: undefined as number | undefined,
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
  postgresMock.failTransactionDeleteAt = undefined;
  postgresMock.beginBarrier = undefined;
  postgresMock.factory.mockReset();
  postgresMock.factory.mockImplementation(() => {
    type SqlMock = ReturnType<typeof vi.fn> & {
      begin: ReturnType<typeof vi.fn>;
      end: ReturnType<typeof vi.fn>;
      json: (value: unknown) => unknown;
    };
    type TransactionState = { releases: Array<() => void>; values: Map<string, unknown>; insertCount: number; deleteCount: number; lockCount: number };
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
          if (transaction && postgresMock.failTransactionDeleteAt !== undefined && ++transaction.deleteCount === postgresMock.failTransactionDeleteAt) {
            throw new Error("simulated related Postgres delete failure");
          }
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
      const transaction: TransactionState = { releases: [], values: new Map(postgresMock.values), insertCount: 0, deleteCount: 0, lockCount: 0 };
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

  it("rolls back a consumed Postgres value when related-index deletion fails", async () => {
    const store = await loadPostgresStore();
    const sessionKey = `session:${"b".repeat(64)}`;
    const indexKey = `session-account:designer.hale:${"b".repeat(64)}`;
    await store.writeStoreValue(sessionKey, { accountId: "designer.hale", tokenHash: "b".repeat(64) });
    await store.writeStoreValue(indexKey, { tokenHash: "b".repeat(64) });
    postgresMock.failTransactionDeleteAt = 2;

    await expect(store.consumeStoreValue(sessionKey, () => [indexKey])).rejects.toThrow("simulated related Postgres delete failure");
    expect(await store.readStoreValue(sessionKey)).toMatchObject({ accountId: "designer.hale" });
    expect(await store.readStoreValue(indexKey)).toMatchObject({ tokenHash: "b".repeat(64) });
  });
});
