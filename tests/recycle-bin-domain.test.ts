import { describe, expect, it } from "vitest";
import { assertCanRecycleTask, assertCanRestoreTask, hasValidRecycleLifecycle, isRecycledTask, purgeAfterFor, restoredStatusFor } from "../server/services/recycleBin.js";
import { assertTransition } from "../server/services/workflow.js";

const deletedAt = "2026-08-12T00:00:00.000Z";
const task = { id: "task_1", submitterId: "designer.one", submitterName: "Designer One", ownerMigrationState: "mapped" as const, status: "department_review" as const, updatedAt: deletedAt };

describe("recycle-bin lifecycle domain contracts", () => {
  it("enforces trusted stable-owner, department-scope, administrator, operations, and final-reviewer recycle permissions", () => {
    expect(() => assertCanRecycleTask({ role: "设计师", accountId: "designer.one", trusted: true }, task)).not.toThrow();
    expect(() => assertCanRecycleTask({ role: "设计师", accountId: "designer.two", trusted: true }, task)).toThrow(/无权/);
    expect(() => assertCanRecycleTask({ role: "部门负责人", accountId: "lead", trusted: true }, task)).not.toThrow();
    expect(() => assertCanRecycleTask({ role: "管理员", accountId: "admin", trusted: true }, task)).not.toThrow();
    expect(() => assertCanRecycleTask({ role: "运营", accountId: "ops", trusted: true }, task)).toThrow(/无权/);
    expect(() => assertCanRecycleTask({ role: "设计师", accountId: "designer.one", trusted: false }, task)).toThrow(/无权/);
    expect(() => assertCanRestoreTask({ role: "部门负责人", accountId: "lead", trusted: true }, task)).not.toThrow();
  });

  it("calculates exactly seven UTC days and validates deletion reason length", () => {
    expect(purgeAfterFor(deletedAt)).toBe("2026-08-19T00:00:00.000Z");
    expect(() => purgeAfterFor("invalid")).toThrow(/时间/);
    expect(() => assertCanRecycleTask({ role: "管理员", accountId: "admin", trusted: true }, task, "")).toThrow(/原因/);
    expect(() => assertCanRecycleTask({ role: "管理员", accountId: "admin", trusted: true }, task, "x".repeat(501))).toThrow(/原因/);
  });

  it("recognizes only fully populated recycled tasks and leaves legacy voided tasks outside automatic purge", () => {
    expect(isRecycledTask({ ...task, status: "recycled", deletion: { deletedAt, purgeAfter: purgeAfterFor(deletedAt), deletedById: "designer.one", deletedByName: "Designer One", deletedByRole: "设计师", deleteReason: "obsolete", deletedFromStatus: "department_review" } })).toBe(true);
    expect(isRecycledTask({ ...task, status: "recycled" })).toBe(false);
    expect(isRecycledTask({ ...task, status: "recycled", deletion: { deletedAt: "invalid", purgeAfter: "invalid", deletedById: "designer.one", deletedByName: "Designer One", deletedByRole: "设计师", deleteReason: "obsolete", deletedFromStatus: "department_review" } })).toBe(false);
    expect(isRecycledTask({ ...task, status: "recycled", deletion: { deletedAt, purgeAfter: purgeAfterFor(deletedAt), deletedById: "designer.one", deletedByName: " ", deletedByRole: "设计师", deleteReason: "obsolete", deletedFromStatus: "department_review" } })).toBe(false);
    expect(isRecycledTask({ ...task, status: "recycled", updatedAt: "2026-08-12T00:00:01.000Z", deletion: { deletedAt, purgeAfter: purgeAfterFor(deletedAt), deletedById: "designer.one", deletedByName: "Designer One", deletedByRole: "设计师", deleteReason: "obsolete", deletedFromStatus: "department_review" } })).toBe(false);
    expect(isRecycledTask({ ...task, status: "recycled", deletion: { deletedAt, purgeAfter: purgeAfterFor(deletedAt), deletedById: "designer.one", deletedByName: "Designer One", deletedByRole: "设计师", deleteReason: "obsolete", deletedFromStatus: "recycled" as never } })).toBe(false);
    expect(isRecycledTask({ ...task, status: "voided" })).toBe(false);
    expect(hasValidRecycleLifecycle({ ...task, deletion: { deletedAt, purgeAfter: purgeAfterFor(deletedAt), deletedById: "designer.one", deletedByName: "Designer One", deletedByRole: "设计师", deleteReason: "obsolete", deletedFromStatus: "department_review" } })).toBe(false);
  });

  it("restores only safe active stages and converts interrupted background stages into failures", () => {
    expect(restoredStatusFor("figma_reading")).toBe("figma_read_failed");
    expect(restoredStatusFor("ai_reviewing")).toBe("ai_review_failed");
    expect(restoredStatusFor("department_review")).toBe("department_review");
    expect(() => restoredStatusFor("voided")).toThrow(/无法恢复/);
    expect(() => restoredStatusFor("recycled")).toThrow(/无法恢复/);
  });

  it("never permits recycled as a normal workflow transition source or target", () => {
    expect(() => assertTransition("recycled", ["department_review"], "提交部门审核")).toThrow(/回收/);
    expect(() => assertTransition("department_review", ["recycled"], "提交部门审核")).toThrow(/回收/);
  });
});
