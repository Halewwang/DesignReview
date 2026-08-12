import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const temporaryDirectories: string[] = [];

async function loadSessionStore() {
  vi.resetModules();
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "emke-session-store-"));
  temporaryDirectories.push(directory);
  process.env.REVIEWS_DB_PATH = path.join(directory, "reviews.json");
  const sessionStore = await import("../server/services/sessionStore.js");
  const directStore = await import("../server/db.js");
  return { sessionStore, directStore };
}

function sessionInput(accountId = "designer.hale", overrides: Record<string, unknown> = {}) {
  return {
    id: "session-test",
    accountId,
    role: "设计师" as const,
    name: "Hale",
    bootstrap: false,
    createdAt: "2026-08-12T00:00:00.000Z",
    expiresAt: "2099-08-12T12:00:00.000Z",
    ...overrides
  };
}

afterEach(() => {
  delete process.env.REVIEWS_DB_PATH;
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("trusted direct session store", () => {
  it("uses the full sha256 token hash as an independently addressed key", async () => {
    const { sessionStore } = await loadSessionStore();
    const token = "opaque-session-token";
    expect(sessionStore.sessionKey(token)).toBe(`session:${crypto.createHash("sha256").update(token).digest("hex")}`);
    expect(sessionStore.sessionKey(token)).toHaveLength("session:".length + 64);
  });

  it("writes one session record plus an account index without storing the raw token", async () => {
    const { sessionStore, directStore } = await loadSessionStore();
    const token = "raw-token-must-not-persist";
    await sessionStore.createSession(token, sessionInput());

    const key = sessionStore.sessionKey(token);
    const stored = await directStore.readStoreValue(key);
    expect(stored).toMatchObject({ tokenHash: key.slice("session:".length), accountId: "designer.hale", role: "设计师" });
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(await directStore.listStoreKeys("session-account:designer.hale:")).toEqual([
      `session-account:designer.hale:${key.slice("session:".length)}`
    ]);
    expect(await sessionStore.readSession(token)).toMatchObject({ accountId: "designer.hale", name: "Hale" });
  });

  it("rejects expired, malformed, and legacy collection sessions", async () => {
    const { sessionStore, directStore } = await loadSessionStore();
    await sessionStore.createSession("expired-token", sessionInput("designer.hale", { expiresAt: "2020-01-01T00:00:00.000Z" }));
    await directStore.writeStoreValue(sessionStore.sessionKey("malformed-token"), { role: "管理员", expiresAt: "2099-01-01T00:00:00.000Z" });
    await directStore.writeStoreValue("sessions", [{ tokenHash: crypto.createHash("sha256").update("legacy-token").digest("hex"), role: "管理员" }]);

    expect(await sessionStore.readSession("expired-token")).toBeUndefined();
    expect(await sessionStore.readSession("malformed-token")).toBeUndefined();
    expect(await sessionStore.readSession("legacy-token")).toBeUndefined();
  });

  it("preserves bootstrap scope and consumes a token only once while cleaning its index", async () => {
    const { sessionStore, directStore } = await loadSessionStore();
    const token = "bootstrap-token";
    await sessionStore.createSession(token, sessionInput("admin", { role: "管理员", name: "Bootstrap administrator", bootstrap: true }));

    expect(await sessionStore.readSession(token)).toMatchObject({ accountId: "admin", role: "管理员", bootstrap: true });
    expect(await sessionStore.consumeSession(token)).toMatchObject({ accountId: "admin", bootstrap: true });
    expect(await sessionStore.consumeSession(token)).toBeUndefined();
    expect(await directStore.listStoreKeys("session-account:admin:")).toEqual([]);
  });

  it("invalidates every indexed session for one account without loading or deleting another account", async () => {
    const { sessionStore } = await loadSessionStore();
    await sessionStore.createSession("designer-token-1", sessionInput());
    await sessionStore.createSession("designer-token-2", sessionInput("designer.hale", { id: "session-test-2" }));
    await sessionStore.createSession("ops-token", sessionInput("ops.lead", { id: "session-ops", role: "运营", name: "Ops" }));

    expect(await sessionStore.invalidateAccountSessions("designer.hale")).toBe(2);
    expect(await sessionStore.invalidateAccountSessions("designer.hale")).toBe(0);
    expect(await sessionStore.readSession("designer-token-1")).toBeUndefined();
    expect(await sessionStore.readSession("designer-token-2")).toBeUndefined();
    expect(await sessionStore.readSession("ops-token")).toMatchObject({ accountId: "ops.lead" });
  });

  it("deletes the ignored legacy session collection only after trusted initialization", async () => {
    const { sessionStore, directStore } = await loadSessionStore();
    await directStore.writeStoreValue("sessions", [{ id: "legacy" }]);
    expect(await sessionStore.purgeLegacySessionsIfInitialized()).toBe(false);
    expect(await directStore.readStoreValue("sessions")).toEqual([{ id: "legacy" }]);

    await directStore.writeStoreValue("trusted-accounts:initialized", { initializedAt: "2026-08-12T00:00:00.000Z", firstAdministratorId: "admin.one" });
    expect(await sessionStore.purgeLegacySessionsIfInitialized()).toBe(true);
    expect(await directStore.readStoreValue("sessions")).toBeUndefined();
    expect(await sessionStore.purgeLegacySessionsIfInitialized()).toBe(false);
  });
});
