import { describe, expect, it } from "vitest";
import { normalizeStoredSession } from "../src/shared/session.js";

describe("stored trusted session", () => {
  const valid = {
    token: "session-token",
    accountId: "designer.hale",
    role: "设计师" as const,
    name: "Hale",
    expiresAt: "2027-08-12T00:00:00.000Z"
  };

  it("keeps only the complete server-owned identity", () => {
    expect(normalizeStoredSession({ ...valid, accessCode: "must-not-survive", userId: "legacy-id" })).toEqual(valid);
  });

  it.each(["设计师", "部门负责人", "运营", "管理员"] as const)("accepts a complete %s session", (role) => {
    expect(normalizeStoredSession({ ...valid, role })).toMatchObject({ accountId: "designer.hale", role, name: "Hale" });
  });

  it("rejects every incomplete or legacy local-session shape", () => {
    expect(normalizeStoredSession({ ...valid, token: "" })).toBeNull();
    expect(normalizeStoredSession({ ...valid, accountId: "" })).toBeNull();
    expect(normalizeStoredSession({ ...valid, name: "" })).toBeNull();
    expect(normalizeStoredSession({ ...valid, expiresAt: "" })).toBeNull();
    expect(normalizeStoredSession({ ...valid, role: "设计总监" })).toBeNull();
    expect(normalizeStoredSession({ accessCode: "legacy", role: "设计师", name: "Hale", userId: "Hale" })).toBeNull();
    expect(normalizeStoredSession("broken")).toBeNull();
  });
});
