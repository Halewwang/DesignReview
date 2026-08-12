import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const directories: string[] = [];

async function loadAccounts() {
  vi.resetModules();
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "emke-trusted-accounts-"));
  directories.push(directory);
  process.env.REVIEWS_DB_PATH = path.join(directory, "reviews.json");
  return import("../server/services/trustedAccounts");
}

const accountInput = {
  id: "  MEI.LIN  ",
  displayName: "  Mei   Lin ",
  role: "设计师" as const,
  accessCodeHash: "hash:mei",
  legacyAliases: ["  EMKE-Mei  ", "Mei Lin"],
  createdById: "admin-owner"
};

describe("trusted-account storage", () => {
  beforeEach(() => {
    delete process.env.VERCEL;
  });

  afterEach(() => {
    delete process.env.REVIEWS_DB_PATH;
    vi.restoreAllMocks();
    for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
  });

  it("normalizes a newly created account and stores it under its stable key", async () => {
    const accounts = await loadAccounts();

    const account = await accounts.createTrustedAccount(accountInput);

    expect(account).toMatchObject({
      id: "mei.lin",
      displayName: "Mei Lin",
      role: "设计师",
      active: true,
      accessCodeHash: "hash:mei",
      legacyAliases: ["emke-mei", "mei lin"],
      createdById: "admin-owner"
    });
    expect(account.createdAt).toEqual(expect.any(String));
    expect(account.updatedAt).toBe(account.createdAt);
    expect(await accounts.readTrustedAccount("MEI.LIN")).toEqual(account);
  });

  it("rejects the bootstrap-only admin ID and duplicate stable IDs", async () => {
    const accounts = await loadAccounts();

    await expect(accounts.createTrustedAccount({ ...accountInput, id: " ADMIN " })).rejects.toThrow(/reserved|保留/i);
    await accounts.createTrustedAccount(accountInput);
    await expect(accounts.createTrustedAccount({ ...accountInput, displayName: "Another" })).rejects.toMatchObject({ code: "ACCOUNT_EXISTS" });
  });

  it.each([
    { label: "two characters", id: "ab" },
    { label: "65 characters", id: "a".repeat(65) },
    { label: "a non-alphanumeric first character", id: ".account" },
    { label: "a slash", id: "account/user" },
    { label: "whitespace", id: "account user" },
    { label: "non-ASCII characters", id: "méilin" }
  ])("rejects an account ID with $label", async ({ id }) => {
    const accounts = await loadAccounts();

    expect(() => accounts.normalizeAccountId(id)).toThrow(/ID.*invalid|ID.*无效/i);
  });

  it("returns an empty trusted-account list when no account keys exist", async () => {
    const accounts = await loadAccounts();

    expect(await accounts.listTrustedAccounts()).toEqual([]);
  });

  it("sorts equal normalized display names by stable account ID", async () => {
    const accounts = await loadAccounts();
    await accounts.createTrustedAccount({ ...accountInput, id: "z.same", displayName: " Same   Name ", legacyAliases: [] });
    await accounts.createTrustedAccount({ ...accountInput, id: "a.same", displayName: "Same Name", legacyAliases: [] });

    expect((await accounts.listTrustedAccounts()).map((account: { id: string }) => account.id)).toEqual(["a.same", "z.same"]);
  });

  it("returns the one public representation without its access-code hash", async () => {
    const accounts = await loadAccounts();
    const account = await accounts.createTrustedAccount(accountInput);

    const publicAccount = accounts.publicTrustedAccount(account);

    expect(publicAccount).toEqual(expect.objectContaining({ id: "mei.lin", displayName: "Mei Lin" }));
    expect(publicAccount).not.toHaveProperty("accessCodeHash");
    expect(JSON.stringify(publicAccount)).not.toContain("hash:mei");
  });

  it("preserves inactive accounts and rejects unsupported roles", async () => {
    const accounts = await loadAccounts();

    const inactive = await accounts.createTrustedAccount({ ...accountInput, id: "inactive.user", active: false });
    expect(inactive.active).toBe(false);
    await expect(accounts.createTrustedAccount({ ...accountInput, id: "legacy.user", role: "设计总监" as never })).rejects.toThrow(/role|角色/i);
  });

  it("normalizes aliases and rejects duplicated aliases within one account", async () => {
    const accounts = await loadAccounts();

    await expect(accounts.createTrustedAccount({ ...accountInput, legacyAliases: [" Mei Lin ", "mei   lin"] })).rejects.toThrow(/duplicate|重复/i);
  });

  it("sorts by normalized display name and uses updatedAt compare-and-set updates", async () => {
    const accounts = await loadAccounts();
    const zed = await accounts.createTrustedAccount({ ...accountInput, id: "zed.user", displayName: "Zed User", legacyAliases: [] });
    const amy = await accounts.createTrustedAccount({ ...accountInput, id: "amy.user", displayName: "  amy  user ", legacyAliases: [] });

    expect((await accounts.listTrustedAccounts()).map((account: { id: string }) => account.id)).toEqual(["amy.user", "zed.user"]);
    const updated = await accounts.updateTrustedAccount("zed.user", { displayName: "Zed Updated" }, zed.updatedAt);
    expect(updated).toMatchObject({ id: "zed.user", displayName: "Zed Updated" });
    expect(updated.updatedAt).not.toBe(zed.updatedAt);
    await expect(accounts.updateTrustedAccount("zed.user", { active: false }, zed.updatedAt)).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect(amy.displayName).toBe("amy user");
  });

  it("uses StoreConflictError for both stale prechecks and storage races", async () => {
    const accounts = await loadAccounts();
    const store = await import("../server/db");
    const stale = await accounts.createTrustedAccount({ ...accountInput, id: "stale.user", legacyAliases: [] });
    await accounts.updateTrustedAccount("stale.user", { active: false }, stale.updatedAt);

    await expect(accounts.updateTrustedAccount("stale.user", { active: true }, stale.updatedAt)).rejects.toBeInstanceOf(store.StoreConflictError);

    const racing = await accounts.createTrustedAccount({ ...accountInput, id: "race.user", legacyAliases: [] });
    const outcomes = await Promise.allSettled([
      accounts.updateTrustedAccount("race.user", { displayName: "Race Left" }, racing.updatedAt),
      accounts.updateTrustedAccount("race.user", { displayName: "Race Right" }, racing.updatedAt)
    ]);
    const rejected = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected");
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(store.StoreConflictError);
    expect(rejected[0].reason).toMatchObject({ code: "STORE_CONFLICT" });
  });
});
