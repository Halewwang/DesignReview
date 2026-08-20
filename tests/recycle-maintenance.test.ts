import { describe, expect, it, vi } from "vitest";
import type { ReviewTask } from "../server/types.js";
import { createRecycleMaintenance } from "../server/services/recycleMaintenance.js";

const START = Date.parse("2026-08-20T00:00:00.000Z");

function recycledTask(id: string, purgeAfter: string, updatedAt = new Date(Date.parse(purgeAfter) - 7 * 24 * 60 * 60 * 1000).toISOString()): ReviewTask {
  const deletedAt = new Date(Date.parse(purgeAfter) - 7 * 24 * 60 * 60 * 1000).toISOString();
  return {
    id,
    title: `Private ${id}`,
    contentType: "官网 Banner",
    description: "Private description",
    source: "upload",
    status: "recycled",
    priority: "普通",
    submitterName: "Owner",
    submitterId: "designer.owner",
    ownerMigrationState: "mapped",
    submitterRole: "设计师",
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt,
    submissionRound: 1,
    writeGeneration: 1,
    deletion: {
      deletedAt,
      purgeAfter,
      deletedById: "designer.owner",
      deletedByName: "Owner",
      deletedByRole: "设计师",
      deleteReason: "Private reason",
      deletedFromStatus: "department_review"
    }
  };
}

describe("recycle maintenance", () => {
  it("uses the exact seven-day boundary, processes a bounded sequential batch, and returns counts only", async () => {
    const clock = { now: START };
    const due = "2026-08-20T00:00:00.000Z";
    const tasks = [
      recycledTask("task-before", due),
      recycledTask("task-boundary", due),
      recycledTask("task-after", "2026-08-20T00:00:00.001Z"),
      recycledTask("task-second", due)
    ];
    const callOrder: string[] = [];
    const purgeProject = vi.fn(async (input: { taskId: string }) => {
      callOrder.push(input.taskId);
      return { purged: input.taskId !== "task-second", certificate: {} as never };
    });
    const maintenance = createRecycleMaintenance({
      readDatabase: async () => ({ tasks }),
      purgeProject,
      clock: () => clock.now,
      batchSize: 2,
      log: vi.fn()
    });

    clock.now = START - 1;
    await expect(maintenance.purgeDueRecycledProjects("scheduled")).resolves.toEqual({ purged: 0, skipped: 0, failed: 0 });

    clock.now = START;
    await expect(maintenance.purgeDueRecycledProjects("scheduled")).resolves.toEqual({ purged: 2, skipped: 0, failed: 0 });
    expect(callOrder).toEqual(["task-before", "task-boundary"]);
    expect(callOrder).not.toContain("task-after");
    expect(purgeProject).toHaveBeenLastCalledWith({
      taskId: "task-boundary",
      expectedUpdatedAt: "2026-08-13T00:00:00.000Z",
      purgeType: "scheduled",
      now: "2026-08-20T00:00:00.000Z"
    });

    const afterPurge = vi.fn(async () => ({ purged: true, certificate: {} as never }));
    const afterBoundary = createRecycleMaintenance({
      readDatabase: async () => ({ tasks: [recycledTask("task-after", "2026-08-20T00:00:00.001Z")] }),
      purgeProject: afterPurge,
      clock: () => START + 1,
      log: vi.fn()
    });
    await expect(afterBoundary.purgeDueRecycledProjects("scheduled")).resolves.toEqual({ purged: 1, skipped: 0, failed: 0 });
    expect(afterPurge).toHaveBeenCalledWith(expect.objectContaining({ taskId: "task-after", now: "2026-08-20T00:00:00.001Z" }));
  });

  it("counts failed or already-purged candidates without exposing project content and retries failures after the hourly throttle", async () => {
    const clock = { now: START };
    let attempt = 0;
    const log = vi.fn();
    const purgeProject = vi.fn(async (input: { taskId: string }) => {
      if (input.taskId === "task-fails" && attempt++ === 0) throw new Error("confidential task-fails detail");
      return { purged: input.taskId !== "task-already", certificate: {} as never };
    });
    const maintenance = createRecycleMaintenance({
      readDatabase: async () => ({ tasks: [
        recycledTask("task-fails", "2026-08-20T00:00:00.000Z"),
        recycledTask("task-already", "2026-08-20T00:00:00.000Z")
      ] }),
      purgeProject,
      clock: () => clock.now,
      log
    });

    await expect(maintenance.purgeDueRecycledProjects("scheduled")).resolves.toEqual({ purged: 0, skipped: 1, failed: 1 });
    const first = maintenance.scheduleRecycleCatchUp();
    const overlap = maintenance.scheduleRecycleCatchUp();
    expect(first).toBeInstanceOf(Promise);
    expect(overlap).toBeUndefined();
    await first;
    expect(maintenance.scheduleRecycleCatchUp()).toBeUndefined();

    clock.now += 60 * 60 * 1000;
    await maintenance.scheduleRecycleCatchUp();
    expect(purgeProject.mock.calls.filter(([input]) => input.taskId === "task-fails")).toHaveLength(3);
    expect(log.mock.calls.flat().join(" ")).not.toMatch(/task-fails|confidential/);
    expect(log).toHaveBeenLastCalledWith({ event: "recycle_bin_catch_up", purged: 1, skipped: 1, failed: 0 });
  });

  it("does not start catch-up until an hour has elapsed after a read failure", async () => {
    const clock = { now: START };
    const log = vi.fn();
    const readDatabase = vi.fn(async () => { throw new Error("private storage failure"); });
    const maintenance = createRecycleMaintenance({
      readDatabase,
      purgeProject: vi.fn(),
      clock: () => clock.now,
      log
    });

    await maintenance.scheduleRecycleCatchUp();
    expect(log).toHaveBeenCalledWith({ event: "recycle_bin_catch_up", purged: 0, skipped: 0, failed: 1 });
    expect(maintenance.scheduleRecycleCatchUp()).toBeUndefined();
    clock.now += 60 * 60 * 1000 - 1;
    expect(maintenance.scheduleRecycleCatchUp()).toBeUndefined();
    clock.now += 1;
    await maintenance.scheduleRecycleCatchUp();
    expect(readDatabase).toHaveBeenCalledTimes(2);
  });
});
