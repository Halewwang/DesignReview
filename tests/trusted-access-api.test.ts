import fs from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hashAccessCode, verifyAccessCode } from "../server/services/accessCodeHash.js";
import { app } from "../server/index.js";
import { createEmptyDb, mutateSessions, readStoreValue } from "../server/db.js";
import { createTrustedAccount, readTrustedAccount } from "../server/services/trustedAccounts.js";
import { startTestApiServer } from "./helpers/testApiServer.js";

let testApi: Awaited<ReturnType<typeof startTestApiServer>>;
const temporaryDirectories: string[] = [];

function request() {
  return testApi.request;
}

async function seedTrustedAccount(overrides: Partial<Parameters<typeof createTrustedAccount>[0]> = {}) {
  const account = {
    id: "mei.lin",
    displayName: "Mei Lin",
    role: "设计师" as const,
    active: true,
    accessCodeHash: await hashAccessCode("test-only-access-code"),
    legacyAliases: ["mei lin"],
    createdById: "bootstrap",
    ...overrides
  };
  return createTrustedAccount(account);
}

beforeAll(async () => {
  testApi = await startTestApiServer(app);
});

afterAll(async () => {
  await testApi.close();
});

beforeEach(async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "emke-trusted-access-"));
  temporaryDirectories.push(directory);
  process.env.REVIEWS_DB_PATH = path.join(directory, "reviews.json");
  process.env.REVIEW_ADMIN_ACCESS_CODE = "test-only-bootstrap-code";
  process.env.REVIEW_ACCESS_CODE = "legacy-code-must-not-authenticate";
  process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "0";
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  await import("../server/db.js").then(({ mutateDb }) => mutateDb((db) => Object.assign(db, createEmptyDb())));
});

afterEach(() => {
  delete process.env.REVIEW_ADMIN_ACCESS_CODE;
  delete process.env.REVIEW_ACCESS_CODE;
  delete process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH;
  delete process.env.REVIEWS_DB_PATH;
  for (const directory of temporaryDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("trusted access-code hashing", () => {
  it("uses distinct salts and verifies only the matching access code", async () => {
    const first = await hashAccessCode("test-only-access-code");
    const second = await hashAccessCode("test-only-access-code");

    expect(first).toMatch(/^scrypt\$v1\$N=16384,r=8,p=1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
    expect(second).toMatch(/^scrypt\$v1\$N=16384,r=8,p=1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
    expect(first).not.toBe(second);
    await expect(verifyAccessCode("test-only-access-code", first)).resolves.toBe(true);
    await expect(verifyAccessCode("incorrect-test-code", first)).resolves.toBe(false);
    expect(JSON.stringify({ accessCodeHash: first })).not.toContain("test-only-access-code");
  });

  it.each([
    "",
    "short",
    "x".repeat(257)
  ])("rejects access codes outside the supported Unicode-code-point length", async (accessCode) => {
    await expect(hashAccessCode(accessCode)).rejects.toThrow(/access code|访问码/i);
  });

  it.each([9, 10, 256, 257])("counts astral Unicode characters as code points at the %i-character boundary", async (length) => {
    const accessCode = "🪷".repeat(length);
    if (length < 10 || length > 256) {
      await expect(hashAccessCode(accessCode)).rejects.toThrow(/access code|访问码/i);
      return;
    }
    await expect(hashAccessCode(accessCode)).resolves.toMatch(/^scrypt\$v1\$/);
  });

  it.each([
    "scrypt$v2$N=16384,r=8,p=1$invalid$invalid",
    "scrypt$v1$N=1,r=8,p=1$invalid$invalid",
    "not-a-hash"
  ])("rejects malformed encoded hashes without treating them as valid", async (encodedHash) => {
    await expect(verifyAccessCode("test-only-access-code", encodedHash)).resolves.toBe(false);
  });

  it("rejects every unsupported parameter, length, and field shape without treating it as valid", async () => {
    const salt = Buffer.alloc(16).toString("base64url");
    const derivedKey = Buffer.alloc(32).toString("base64url");
    const malformedHashes = [
      `scrypt$v1$N=16384,r=1,p=1$${salt}$${derivedKey}`,
      `scrypt$v1$N=16384,r=8,p=2$${salt}$${derivedKey}`,
      `scrypt$v1$N=16384,r=8,p=1$${Buffer.alloc(15).toString("base64url")}$${derivedKey}`,
      `scrypt$v1$N=16384,r=8,p=1$${salt}$${Buffer.alloc(31).toString("base64url")}`,
      `scrypt$v1$N=16384,r=8,p=1$${salt}$${derivedKey}$extra`
    ];

    for (const encodedHash of malformedHashes) {
      await expect(verifyAccessCode("test-only-access-code", encodedHash)).resolves.toBe(false);
    }
  });
});

describe("trusted account access API", () => {
  it("authenticates only the server-owned trusted identity and ignores browser role and name", async () => {
    await seedTrustedAccount();

    const response = await request().post("/api/access").send({
      accountId: "MEI.LIN",
      accessCode: "test-only-access-code",
      role: "管理员",
      name: "Browser supplied identity"
    });

    expect(response.status).toBe(200);
    expect(response.body.session).toMatchObject({
      token: expect.any(String),
      accountId: "mei.lin",
      name: "Mei Lin",
      role: "设计师",
      expiresAt: expect.any(String)
    });
    expect(response.body.session).not.toHaveProperty("accessCode");
    expect(response.body.session).not.toHaveProperty("userId");
  });

  it("returns the same generic failure for unknown, disabled, and wrong-code trusted logins", async () => {
    await seedTrustedAccount({ id: "disabled.user", active: false });
    await seedTrustedAccount({ id: "active.user", displayName: "Active User", legacyAliases: [] });

    const responses = await Promise.all([
      request().post("/api/access").send({ accountId: "unknown.user", accessCode: "test-only-access-code" }),
      request().post("/api/access").send({ accountId: "disabled.user", accessCode: "test-only-access-code" }),
      request().post("/api/access").send({ accountId: "active.user", accessCode: "incorrect-test-code" })
    ]);

    expect(responses.map((response) => ({ status: response.status, body: response.body }))).toEqual([
      { status: 401, body: { error: "账号或访问码错误" } },
      { status: 401, body: { error: "账号或访问码错误" } },
      { status: 401, body: { error: "账号或访问码错误" } }
    ]);
  });

  it("performs one scrypt verification for every failed account or bootstrap login branch", async () => {
    const { setAccessCodeVerificationObserverForTest } = await import("../server/services/accessCodeHash.js");
    let verifications = 0;
    setAccessCodeVerificationObserverForTest(() => { verifications += 1; });
    await seedTrustedAccount({ id: "disabled.user", active: false });
    await seedTrustedAccount({ id: "active.user", displayName: "Active User", legacyAliases: [] });

    try {
      const responses = await Promise.all([
        request().post("/api/access").send({ accountId: "unknown.user", accessCode: "test-only-access-code" }),
        request().post("/api/access").send({ accountId: "disabled.user", accessCode: "test-only-access-code" }),
        request().post("/api/access").send({ accountId: "active.user", accessCode: "incorrect-test-code" }),
        request().post("/api/access").send({ accountId: "admin", accessCode: "incorrect-test-code" })
      ]);

      expect(responses.map((response) => ({ status: response.status, body: response.body }))).toEqual([
        { status: 401, body: { error: "账号或访问码错误" } },
        { status: 401, body: { error: "账号或访问码错误" } },
        { status: 401, body: { error: "账号或访问码错误" } },
        { status: 401, body: { error: "账号或访问码错误" } }
      ]);
      expect(verifications).toBe(4);
    } finally {
      setAccessCodeVerificationObserverForTest(undefined);
    }
  });

  it("performs exactly one real derivation for malformed, missing, and unavailable login inputs", async () => {
    const { setAccessCodeVerificationObserverForTest } = await import("../server/services/accessCodeHash.js");
    let derivations = 0;
    setAccessCodeVerificationObserverForTest(() => { derivations += 1; });
    await seedTrustedAccount({ id: "disabled.user", active: false });
    await seedTrustedAccount({ id: "malformed.user", accessCodeHash: "malformed-stored-hash", legacyAliases: [] });

    try {
      const responses = [];
      responses.push(await request().post("/api/access").send({ accountId: "unknown.user", accessCode: "test-only-access-code" }));
      responses.push(await request().post("/api/access").send({ accountId: "disabled.user", accessCode: "test-only-access-code" }));
      responses.push(await request().post("/api/access").send({ accountId: "malformed.user", accessCode: "test-only-access-code" }));
      responses.push(await request().post("/api/access").send({ accountId: "mei.lin", accessCode: "x".repeat(9) }));
      responses.push(await request().post("/api/access").send({ accountId: "mei.lin", accessCode: "x".repeat(257) }));
      responses.push(await request().post("/api/access").send({ accountId: "mei.lin" }));
      delete process.env.REVIEW_ADMIN_ACCESS_CODE;
      responses.push(await request().post("/api/access").send({ accountId: "admin", accessCode: "test-only-access-code" }));

      expect(responses.map((response) => ({ status: response.status, body: response.body }))).toEqual(Array.from({ length: 7 }, () => ({
        status: 401,
        body: { error: "账号或访问码错误" }
      })));
      expect(derivations).toBe(7);
    } finally {
      setAccessCodeVerificationObserverForTest(undefined);
    }
  });

  it("rejects the legacy role-selection contract even when its access code is supplied", async () => {
    const response = await request().post("/api/access").send({
      role: "设计师",
      name: "Legacy Browser Identity",
      accessCode: "legacy-code-must-not-authenticate"
    });

    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: "账号或访问码错误" });
  });

  it("does not bootstrap without the administrator credential", async () => {
    delete process.env.REVIEW_ADMIN_ACCESS_CODE;

    const response = await request().post("/api/access").send({ accountId: "admin", accessCode: "test-only-bootstrap-code" });

    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: "账号或访问码错误" });
  });

  it("allows a bootstrap session to create exactly the first active trusted administrator", async () => {
    const bootstrapAccess = await request().post("/api/access").send({ accountId: "admin", accessCode: "test-only-bootstrap-code" });
    expect(bootstrapAccess.status).toBe(200);
    expect(bootstrapAccess.body.session).toMatchObject({ accountId: "admin", role: "管理员", name: "Bootstrap administrator" });
    const authorization = { Authorization: `Bearer ${bootstrapAccess.body.session.token}` };

    expect((await request().get("/api/reviews").set(authorization)).status).toBe(403);
    expect((await request().get("/api/settings").set(authorization)).status).toBe(403);
    expect((await request().get("/api/accounts").set(authorization)).status).toBe(403);
    expect((await request().post("/api/accounts").set(authorization).send({
      id: "not.admin",
      displayName: "Not an administrator",
      role: "设计师",
      accessCode: "test-only-access-code",
      legacyAliases: []
    })).status).toBe(403);

    const creation = await request().post("/api/accounts").set(authorization).send({
      id: "first.admin",
      displayName: "First Administrator",
      role: "管理员",
      accessCode: "test-only-access-code",
      legacyAliases: ["first admin"]
    });
    expect(creation.status).toBe(201);
    expect(creation.body.account).toEqual(expect.objectContaining({
      id: "first.admin",
      displayName: "First Administrator",
      role: "管理员",
      active: true
    }));
    expect(JSON.stringify(creation.body)).not.toContain("test-only-access-code");
    expect(await readStoreValue("trusted-accounts:initialized")).toEqual(expect.objectContaining({ initializedAt: expect.any(String), accountId: "first.admin" }));
    expect((await readTrustedAccount("first.admin"))?.accessCodeHash).not.toContain("test-only-access-code");

    expect((await request().get("/api/reviews").set(authorization)).status).toBe(401);
    expect((await request().post("/api/access").send({ accountId: "admin", accessCode: "test-only-bootstrap-code" })).status).toBe(401);
    process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "1";
    expect((await request().get("/api/settings").set({
      "x-access-code": "legacy-code-must-not-authenticate",
      "x-actor-name": encodeURIComponent("Legacy administrator"),
      "x-actor-role": encodeURIComponent("管理员")
    })).status).toBe(401);
  });

  it("permanently denies bootstrap after initialization, including after its only administrator is disabled", async () => {
    const bootstrapAccess = await request().post("/api/access").send({ accountId: "admin", accessCode: "test-only-bootstrap-code" });
    const authorization = { Authorization: `Bearer ${bootstrapAccess.body.session.token}` };
    expect((await request().post("/api/accounts").set(authorization).send({
      id: "first.admin",
      displayName: "First Administrator",
      role: "管理员",
      accessCode: "test-only-access-code",
      legacyAliases: []
    })).status).toBe(201);
    const created = await readTrustedAccount("first.admin");
    expect(created).toBeDefined();
    const { updateTrustedAccount } = await import("../server/services/trustedAccounts.js");
    await updateTrustedAccount("first.admin", { active: false }, created!.updatedAt);

    const response = await request().post("/api/access").send({ accountId: "admin", accessCode: "test-only-bootstrap-code" });
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: "账号或访问码错误" });
    expect(await readStoreValue("trusted-accounts:initialized")).toEqual(expect.objectContaining({ accountId: "first.admin" }));
  });

  it("invalidates every pre-existing self-declared bearer session when initialization completes", async () => {
    const legacyToken = "legacy-self-declared-session-token";
    await mutateSessions((sessions) => {
      sessions.push({
        id: "legacy-session",
        tokenHash: crypto.createHash("sha256").update(legacyToken).digest("hex"),
        role: "设计师",
        name: "Legacy Browser Identity",
        userId: "legacy-browser-identity",
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString()
      });
    });
    const bootstrapAccess = await request().post("/api/access").send({ accountId: "admin", accessCode: "test-only-bootstrap-code" });
    const authorization = { Authorization: `Bearer ${bootstrapAccess.body.session.token}` };
    expect((await request().post("/api/accounts").set(authorization).send({
      id: "first.admin",
      displayName: "First Administrator",
      role: "管理员",
      accessCode: "test-only-access-code",
      legacyAliases: []
    })).status).toBe(201);

    expect((await request().get("/api/reviews").set("Authorization", `Bearer ${legacyToken}`)).status).toBe(401);
  });
});
