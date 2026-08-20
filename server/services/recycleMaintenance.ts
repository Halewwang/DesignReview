import type { Database } from "../db.js";
import { readDb } from "../db.js";
import { isRecycledTask } from "./recycleBin.js";
import { purgeProject, type PurgeProjectInput, type PurgeProjectResult } from "./projectPurge.js";

export const RECYCLE_CATCH_UP_INTERVAL_MS = 60 * 60 * 1000;
export const RECYCLE_PURGE_BATCH_SIZE = 50;

export type RecyclePurgeType = PurgeProjectInput["purgeType"];
export type RecyclePurgeCounts = {
  purged: number;
  skipped: number;
  failed: number;
};

type RecycleMaintenanceDependencies = {
  readDatabase: () => Promise<Pick<Database, "tasks">>;
  purgeProject: (input: PurgeProjectInput) => Promise<PurgeProjectResult>;
  clock?: () => number;
  batchSize?: number;
  log?: (entry: { event: "recycle_bin_catch_up"; purged: number; skipped: number; failed: number }) => void;
};

export type RecycleMaintenance = {
  purgeDueRecycledProjects: (purgeType: Exclude<RecyclePurgeType, "administrator">, database?: Pick<Database, "tasks">) => Promise<RecyclePurgeCounts>;
  scheduleRecycleCatchUp: (database?: Pick<Database, "tasks">) => Promise<void> | undefined;
  resetForTest: () => void;
};

/**
 * Runs deletion only for projects whose persisted seven-day deadline has
 * already elapsed. Candidate IDs and versions are captured from one snapshot,
 * then the existing purge service performs the actual guarded removal.
 */
export function createRecycleMaintenance(dependencies: RecycleMaintenanceDependencies): RecycleMaintenance {
  const clock = dependencies.clock ?? Date.now;
  const batchSize = positiveInteger(dependencies.batchSize, RECYCLE_PURGE_BATCH_SIZE);
  const log = dependencies.log ?? ((entry) => console.info(JSON.stringify(entry)));
  let inFlight: Promise<void> | undefined;
  let lastScheduledAt: number | undefined;

  async function purgeDueRecycledProjects(purgeType: Exclude<RecyclePurgeType, "administrator">, providedDatabase?: Pick<Database, "tasks">): Promise<RecyclePurgeCounts> {
    const currentTime = clock();
    if (!Number.isFinite(currentTime)) return { purged: 0, skipped: 0, failed: 1 };
    const timestamp = new Date(currentTime).toISOString();
    let database = providedDatabase;
    if (!database) {
      try {
        database = await dependencies.readDatabase();
      } catch {
        return { purged: 0, skipped: 0, failed: 1 };
      }
    }

    const candidates: Array<{ taskId: string; expectedUpdatedAt: string; purgeAfter: string }> = [];
    for (const task of database.tasks) {
      if (!isRecycledTask(task) || Date.parse(task.deletion.purgeAfter) > currentTime) continue;
      candidates.push({ taskId: task.id, expectedUpdatedAt: task.updatedAt, purgeAfter: task.deletion.purgeAfter });
    }
    candidates.sort((left, right) => left.purgeAfter.localeCompare(right.purgeAfter) || left.taskId.localeCompare(right.taskId));
    const counts: RecyclePurgeCounts = { purged: 0, skipped: 0, failed: 0 };

    for (const candidate of candidates.slice(0, batchSize)) {
      try {
        const result = await dependencies.purgeProject({
          taskId: candidate.taskId,
          expectedUpdatedAt: candidate.expectedUpdatedAt,
          purgeType,
          now: timestamp
        });
        if (result.purged) counts.purged += 1;
        else counts.skipped += 1;
      } catch {
        counts.failed += 1;
      }
    }
    return counts;
  }

  function scheduleRecycleCatchUp(database?: Pick<Database, "tasks">): Promise<void> | undefined {
    const currentTime = clock();
    if (!Number.isFinite(currentTime) || inFlight || (lastScheduledAt !== undefined && currentTime - lastScheduledAt < RECYCLE_CATCH_UP_INTERVAL_MS)) return undefined;
    lastScheduledAt = currentTime;
    const completion = purgeDueRecycledProjects("catch_up", database)
      .then((counts) => log({ event: "recycle_bin_catch_up", ...counts }))
      .catch(() => log({ event: "recycle_bin_catch_up", purged: 0, skipped: 0, failed: 1 }));
    const tracked = completion.finally(() => {
      if (inFlight === tracked) inFlight = undefined;
    });
    inFlight = tracked;
    return tracked;
  }

  return {
    purgeDueRecycledProjects,
    scheduleRecycleCatchUp,
    resetForTest() {
      inFlight = undefined;
      lastScheduledAt = undefined;
    }
  };
}

function positiveInteger(value: number | undefined, fallback: number) {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

const processRecycleMaintenance = createRecycleMaintenance({
  readDatabase: readDb,
  purgeProject
});

export const purgeDueRecycledProjects = processRecycleMaintenance.purgeDueRecycledProjects;
export const scheduleRecycleCatchUp = processRecycleMaintenance.scheduleRecycleCatchUp;

export function resetRecycleMaintenanceForTest() {
  processRecycleMaintenance.resetForTest();
}
