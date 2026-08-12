import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../server/index";
import { createEmptyDb, listStoreKeys, mutateDb, readStoreValue } from "../server/db";
import { hashAccessCode } from "../server/services/accessCodeHash";
import { createTrustedAccount, listTrustedAccounts, updateManagedTrustedAccount } from "../server/services/trustedAccounts";
import { LoginRateLimitError, loginRateKey, purgeExpiredLoginRateLimits, reserveLoginAttempt, resetLoginAttempts } from "../server/services/loginRateLimit";
import { startTestApiServer } from "./helpers/testApiServer";

let testApi: Awaited<ReturnType<typeof startTestApiServer>>;
const tempDirectories: string[] = [];

function request() {
  return testApi.request;
}

async function seedAccount(input: { id: string; displayName: string; role: "设计师" | "部门负责人" | "运营" | "管理员"; active?: boolean; aliases?: string[] }) {
  return createTrustedAccount({
    id: input.id,
    displayName: input.displayName,
    role: input.role,
    active: input.active ?? true,
    accessCodeHash: await hashAccessCode("test-only-access-code"),
    legacyAliases: input.aliases ?? [],
    createdById: "test-seed"
  });
}

async function login(accountId: string, accessCode = "test-only-access-code") {
  return request().post("/api/access").send({ accountId, accessCode });
}

async function administratorAuthorization() {
  await seedAccount({ id: "admin.one", displayName: "Administrator One", role: "管理员" });
  const response = await login("admin.one");
  expect(response.status).toBe(200);
  return { Authorization: `Bearer ${response.body.session.token}` };
}

beforeAll(async () => {
  testApi = await startTestApiServer(app);
});

afterAll(async () => {
  await testApi.close();
});

beforeEach(async () => {
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "emke-account-admin-"));
  tempDirectories.push(tempDirectory);
  process.env.REVIEWS_DB_PATH = path.join(tempDirectory, "reviews.json");
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "0";
  await mutateDb((db) => Object.assign(db, createEmptyDb()));
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.REVIEWS_DB_PATH;
  delete process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH;
  for (const directory of tempDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("trusted account administration API", () => {
  it("allows an active trusted administrator to list and create public accounts only", async () => {
    const authorization = await administratorAuthorization();
    const created = await request().post("/api/accounts").set(authorization).send({
      id: "designer.hale",
      displayName: "Hale",
      role: "设计师",
      accessCode: "new-designer-access-code",
      legacyAliases: ["EMKE-Hale"]
    });
    expect(created.status).toBe(201);
    expect(created.body.account).toMatchObject({ id: "designer.hale", displayName: "Hale", role: "设计师", active: true });
    expect(JSON.stringify(created.body)).not.toMatch(/accessCode|Hash|new-designer-access-code/i);

    const listed = await request().get("/api/accounts").set(authorization);
    expect(listed.status).toBe(200);
    expect(listed.body.accounts.map((account: { id: string }) => account.id)).toEqual(["admin.one", "designer.hale"]);
    expect(JSON.stringify(listed.body)).not.toMatch(/accessCode|Hash|test-only-access-code/i);
  });

  it("keeps canary credentials, stored hashes, and bearer tokens out of account responses and audit logs", async () => {
    const authorization = await administratorAuthorization();
    const audit = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const canaryAccessCode = "canary-access-code-2026";
    const created = await request().post("/api/accounts").set(authorization).send({
      id: "canary.account",
      displayName: "Canary Account",
      role: "设计师",
      accessCode: canaryAccessCode,
      legacyAliases: []
    });
    expect(created.status).toBe(201);
    const storedHash = (await listTrustedAccounts()).find((account) => account.id === "canary.account")!.accessCodeHash;
    const loginResponse = await login("canary.account", canaryAccessCode);
    expect(loginResponse.status).toBe(200);
    const bearerToken = loginResponse.body.session.token as string;
    const listed = await request().get("/api/accounts").set(authorization);
    const logout = await request().delete("/api/session").set("Authorization", `Bearer ${bearerToken}`);

    const nonSessionBodies = JSON.stringify([created.body, listed.body, logout.body]);
    const auditOutput = JSON.stringify(audit.mock.calls);
    for (const canary of [canaryAccessCode, storedHash, bearerToken]) {
      expect(nonSessionBodies).not.toContain(canary);
      expect(auditOutput).not.toContain(canary);
    }
    expect(JSON.stringify(loginResponse.body)).not.toContain(canaryAccessCode);
    expect(JSON.stringify(loginResponse.body)).not.toContain(storedHash);
    audit.mockRestore();
  });

  it("denies account administration to non-administrators and preserves the reserved admin ID", async () => {
    await seedAccount({ id: "designer.one", displayName: "Designer", role: "设计师" });
    const designer = await login("designer.one");
    const authorization = { Authorization: `Bearer ${designer.body.session.token}` };
    expect((await request().get("/api/accounts").set(authorization)).status).toBe(403);
    expect((await request().post("/api/accounts").set(authorization).send({ id: "other.user" })).status).toBe(403);

    const adminAuthorization = await administratorAuthorization();
    const reserved = await request().post("/api/accounts").set(adminAuthorization).send({
      id: "admin", displayName: "Reserved", role: "管理员", accessCode: "reserved-access-code", legacyAliases: []
    });
    expect(reserved.status).toBe(400);
  });

  it("updates identity fields with compare-and-set, rejects duplicate aliases, and invalidates old sessions", async () => {
    const authorization = await administratorAuthorization();
    const target = await seedAccount({ id: "designer.hale", displayName: "Hale", role: "设计师", aliases: ["hale"] });
    await seedAccount({ id: "designer.mei", displayName: "Mei", role: "设计师", aliases: ["mei"] });
    const oldSession = await login("designer.hale");

    const duplicateAlias = await request().patch("/api/accounts/designer.hale").set(authorization).send({
      legacyAliases: ["MEI"], expectedUpdatedAt: target.updatedAt
    });
    expect(duplicateAlias.status).toBe(409);

    const updated = await request().patch("/api/accounts/designer.hale").set(authorization).send({
      displayName: "Hale Updated", role: "部门负责人", legacyAliases: ["hale"], expectedUpdatedAt: target.updatedAt
    });
    expect(updated.status).toBe(200);
    expect(updated.body.account).toMatchObject({ displayName: "Hale Updated", role: "部门负责人" });
    expect((await request().get("/api/reviews").set("Authorization", `Bearer ${oldSession.body.session.token}`)).status).toBe(401);

    const stale = await request().patch("/api/accounts/designer.hale").set(authorization).send({
      displayName: "Stale", expectedUpdatedAt: target.updatedAt
    });
    expect(stale.status).toBe(409);
    expect((await request().patch("/api/accounts/missing.user").set(authorization).send({ expectedUpdatedAt: target.updatedAt })).status).toBe(404);
  });

  it("prevents removing the final active administrator", async () => {
    const authorization = await administratorAuthorization();
    const accounts = (await request().get("/api/accounts").set(authorization)).body.accounts;
    const current = accounts.find((account: { id: string }) => account.id === "admin.one");
    const response = await request().patch("/api/accounts/admin.one").set(authorization).send({
      active: false,
      expectedUpdatedAt: current.updatedAt
    });
    expect(response.status).toBe(409);
    expect((await login("admin.one")).status).toBe(200);
  });

  it("serializes concurrent administrator removal and alias claims", async () => {
    const first = await seedAccount({ id: "admin.one", displayName: "Administrator One", role: "管理员" });
    const second = await seedAccount({ id: "admin.two", displayName: "Administrator Two", role: "管理员" });
    const removals = await Promise.allSettled([
      updateManagedTrustedAccount(first.id, { active: false }, first.updatedAt),
      updateManagedTrustedAccount(second.id, { active: false }, second.updatedAt)
    ]);
    expect(removals.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(removals.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
    expect((await listTrustedAccounts()).filter((account) => account.active && account.role === "管理员")).toHaveLength(1);

    const authorization = await login((await listTrustedAccounts()).find((account) => account.active && account.role === "管理员")!.id);
    const header = { Authorization: `Bearer ${authorization.body.session.token}` };
    const creations = await Promise.all([
      request().post("/api/accounts").set(header).send({ id: "designer.left", displayName: "Left", role: "设计师", accessCode: "left-access-code", legacyAliases: ["shared alias"] }),
      request().post("/api/accounts").set(header).send({ id: "designer.right", displayName: "Right", role: "设计师", accessCode: "right-access-code", legacyAliases: ["SHARED   ALIAS"] })
    ]);
    expect(creations.map((response) => response.status).sort()).toEqual([201, 409]);
  });

  it("resets an access code without leaking it and invalidates every existing target session", async () => {
    const authorization = await administratorAuthorization();
    const target = await seedAccount({ id: "ops.lead", displayName: "Ops", role: "运营" });
    const firstSession = await login("ops.lead");
    const secondSession = await login("ops.lead");
    const reset = await request().post("/api/accounts/ops.lead/reset-access-code").set(authorization).send({
      accessCode: "replacement-access-code",
      expectedUpdatedAt: target.updatedAt
    });
    expect(reset.status).toBe(200);
    expect(JSON.stringify(reset.body)).not.toMatch(/replacement-access-code|accessCode|Hash/i);
    expect((await request().get("/api/reviews").set("Authorization", `Bearer ${firstSession.body.session.token}`)).status).toBe(401);
    expect((await request().get("/api/reviews").set("Authorization", `Bearer ${secondSession.body.session.token}`)).status).toBe(401);
    expect((await login("ops.lead")).status).toBe(401);
    expect((await login("ops.lead", "replacement-access-code")).status).toBe(200);
  });

  it("limits five failed attempts per hashed account-and-network fingerprint for fifteen minutes", async () => {
    await seedAccount({ id: "designer.hale", displayName: "Hale", role: "设计师" });
    const failures = [];
    for (let attempt = 0; attempt < 5; attempt += 1) failures.push(await login("designer.hale", "incorrect-access-code"));
    expect(failures.every((response) => response.status === 401)).toBe(true);
    const limited = await login("designer.hale", "incorrect-access-code");
    expect(limited.status).toBe(429);
    expect(Number(limited.header["retry-after"])).toBeGreaterThan(0);

    const keys = await listStoreKeys("login-rate:");
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^login-rate:[a-f0-9]{64}$/);
    const stored = await readStoreValue<Record<string, unknown>>(keys[0]);
    expect(stored).toMatchObject({ count: 5 });
    expect(JSON.stringify(stored)).not.toMatch(/designer|hale|incorrect|127\.0\.0\.1/i);
  });

  it("resets the failure counter after successful login and treats unknown accounts the same", async () => {
    await seedAccount({ id: "designer.hale", displayName: "Hale", role: "设计师" });
    for (let attempt = 0; attempt < 4; attempt += 1) expect((await login("designer.hale", "incorrect-access-code")).status).toBe(401);
    expect((await login("designer.hale")).status).toBe(200);
    for (let attempt = 0; attempt < 5; attempt += 1) expect((await login("designer.hale", "incorrect-access-code")).status).toBe(401);
    expect((await login("designer.hale", "incorrect-access-code")).status).toBe(429);

    for (let attempt = 0; attempt < 5; attempt += 1) expect((await login("unknown.user", "incorrect-access-code")).status).toBe(401);
    expect((await login("unknown.user", "incorrect-access-code")).status).toBe(429);
  });

  it("expires rate windows deterministically and removes expired hashed records with a bounded sweep", async () => {
    const startedAt = Date.parse("2026-08-12T00:00:00.000Z");
    for (let attempt = 0; attempt < 5; attempt += 1) await reserveLoginAttempt("clock.user", "192.0.2.44", startedAt);
    await expect(reserveLoginAttempt("clock.user", "192.0.2.44", startedAt)).rejects.toMatchObject({
      name: LoginRateLimitError.name,
      retryAfterSeconds: 900
    });
    await expect(reserveLoginAttempt("clock.user", "192.0.2.44", startedAt + 15 * 60 * 1000 + 1)).resolves.toBeUndefined();
    await resetLoginAttempts("clock.user", "192.0.2.44");
    expect(await readStoreValue(loginRateKey("clock.user", "192.0.2.44"))).toBeUndefined();

    await reserveLoginAttempt("expired.user", "2001:db8::1", startedAt);
    expect(await purgeExpiredLoginRateLimits(startedAt + 15 * 60 * 1000 + 1, 100)).toBeGreaterThanOrEqual(1);
    expect(await readStoreValue(loginRateKey("expired.user", "2001:db8::1"))).toBeUndefined();
  });
});
