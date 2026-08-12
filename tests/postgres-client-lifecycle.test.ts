import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type FakeSql = ReturnType<typeof createFakeSql>;

const postgresMock = vi.hoisted(() => ({
  factory: vi.fn(),
  clients: [] as Array<ReturnType<typeof createFakeSql>>
}));

vi.mock("postgres", () => ({
  default: postgresMock.factory
}));

function queryText(strings: unknown) {
  return Array.isArray(strings) ? strings.join("?").replace(/\s+/g, " ").trim() : String(strings);
}

type FailureMode = "read" | "read_twice" | "before_mutator" | "after_mutator";

function createFakeSql(clientIndex: number, fail: FailureMode | undefined) {
  const sql = vi.fn(async (strings: unknown) => {
    const text = queryText(strings);
    if ((clientIndex === 0 && fail === "read" || clientIndex < 2 && fail === "read_twice") && text.includes("select value from emke_design_review_store")) {
      throw Object.assign(new Error("write CONNECTION_CLOSED database.example:6543"), { code: "CONNECTION_CLOSED" });
    }
    if (clientIndex === 0 && fail === "before_mutator" && text.includes("pg_advisory_xact_lock")) {
      throw Object.assign(new Error("connect ETIMEDOUT database.example:6543"), { code: "ETIMEDOUT" });
    }
    if (clientIndex === 0 && fail === "after_mutator" && text.includes("insert into emke_design_review_store")) {
      throw Object.assign(new Error("write CONNECTION_CLOSED database.example:6543"), { code: "CONNECTION_CLOSED" });
    }
    return [];
  }) as ReturnType<typeof vi.fn> & {
    begin: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
    json: (value: unknown) => unknown;
  };
  sql.begin = vi.fn(async (callback: (transaction: FakeSql) => unknown) => callback(sql));
  sql.end = vi.fn(async () => undefined);
  sql.json = (value) => value;
  return sql;
}

async function loadStorage(fail: FailureMode) {
  postgresMock.clients.length = 0;
  postgresMock.factory.mockReset();
  postgresMock.factory.mockImplementation(() => {
    const client = createFakeSql(postgresMock.clients.length, fail);
    postgresMock.clients.push(client);
    return client;
  });
  vi.resetModules();
  process.env.DATABASE_URL = "postgresql://example.invalid/reviews";
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  return import("../server/db");
}

describe("Postgres client lifecycle", () => {
  beforeEach(() => {
    delete process.env.VERCEL;
  });

  afterEach(() => {
    delete process.env.DATABASE_URL;
    vi.restoreAllMocks();
  });

  it("replaces a closed warm client and retries a read once", async () => {
    const storage = await loadStorage("read");

    const db = await storage.readDb();

    expect(db.tasks).toEqual([]);
    expect(postgresMock.factory).toHaveBeenCalledTimes(2);
    expect(postgresMock.clients[0].end).toHaveBeenCalledOnce();
  });

  it("does not keep the replacement client cached when its retry also disconnects", async () => {
    const storage = await loadStorage("read_twice");

    await expect(storage.readDb()).rejects.toMatchObject({ code: "CONNECTION_CLOSED" });
    expect(postgresMock.clients[1].end).toHaveBeenCalledOnce();
    const recovered = await storage.readDb();

    expect(recovered.tasks).toEqual([]);
    expect(postgresMock.factory).toHaveBeenCalledTimes(3);
    expect(postgresMock.clients[0].end).toHaveBeenCalledOnce();
    expect(postgresMock.clients[1].end).toHaveBeenCalledOnce();
  });

  it("retries a transaction failure only when the business mutator has not run", async () => {
    const storage = await loadStorage("before_mutator");
    const mutator = vi.fn((db: { tasks: unknown[] }) => db.tasks.push({ id: "one" }));

    await storage.mutateDb(mutator as never);

    expect(mutator).toHaveBeenCalledOnce();
    expect(postgresMock.factory).toHaveBeenCalledTimes(2);
    expect(postgresMock.clients[0].end).toHaveBeenCalledOnce();
  });

  it("does not replay a mutator after an ambiguous post-mutation disconnect", async () => {
    const storage = await loadStorage("after_mutator");
    const mutator = vi.fn((db: { tasks: unknown[] }) => db.tasks.push({ id: "one" }));

    await expect(storage.mutateDb(mutator as never)).rejects.toMatchObject({ code: "CONNECTION_CLOSED" });

    expect(mutator).toHaveBeenCalledOnce();
    expect(postgresMock.factory).toHaveBeenCalledTimes(1);
  });

  it("evicts a failed direct write client without replaying the write", async () => {
    const storage = await loadStorage("after_mutator");

    await expect(storage.writeStoreValue("settings", { enabled: true })).rejects.toMatchObject({ code: "CONNECTION_CLOSED" });

    expect(postgresMock.factory).toHaveBeenCalledTimes(1);
    expect(postgresMock.clients[0].end).toHaveBeenCalledOnce();
    expect(await storage.readStoreValue("settings")).toBeUndefined();
    expect(postgresMock.factory).toHaveBeenCalledTimes(2);
  });

  it("evicts a failed session write client without replaying the session mutator", async () => {
    const storage = await loadStorage("after_mutator");
    const mutator = vi.fn((sessions: unknown[]) => sessions.push({ id: "session-one" }));

    await expect(storage.mutateSessions(mutator as never)).rejects.toMatchObject({ code: "CONNECTION_CLOSED" });

    expect(mutator).toHaveBeenCalledOnce();
    expect(postgresMock.factory).toHaveBeenCalledTimes(1);
    expect(postgresMock.clients[0].end).toHaveBeenCalledOnce();
    expect(await storage.readSessions()).toEqual([]);
    expect(postgresMock.factory).toHaveBeenCalledTimes(2);
  });
});
