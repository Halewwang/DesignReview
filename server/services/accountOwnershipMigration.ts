import type { ReviewTask, TrustedAccount } from "../types.js";

export type OwnershipMigrationReport = {
  scannedTasks: number;
  mappedTasks: number;
  alreadyMappedTasks: number;
  unresolvedTasks: Array<{ taskId: string; legacyOwner: string; reason: "no_match" | "ambiguous" }>;
};

export type OwnershipMigrationPlan = {
  report: OwnershipMigrationReport;
  expectedTasks: Array<{ taskId: string; expectedUpdatedAt: string }>;
  changes: Array<{
    taskId: string;
    expectedUpdatedAt: string;
    accountId?: string;
    state: "mapped" | "unresolved";
  }>;
};

export class OwnershipMigrationStaleError extends Error {
  code = "OWNERSHIP_MIGRATION_STALE" as const;

  constructor() {
    super("项目在迁移扫描后发生变化，请重新扫描");
    this.name = "OwnershipMigrationStaleError";
  }
}

export function planOwnershipMigration(tasks: ReviewTask[], accounts: TrustedAccount[]): OwnershipMigrationPlan {
  const designers = accounts.filter((account) => account.active && account.role === "设计师");
  const byId = new Map(designers.map((account) => [account.id, account]));
  const aliasOwners = new Map<string, Set<string>>();
  for (const account of designers) {
    for (const rawAlias of account.legacyAliases) {
      const alias = normalizeLegacyOwner(rawAlias);
      if (!alias) continue;
      const owners = aliasOwners.get(alias) ?? new Set<string>();
      owners.add(account.id);
      aliasOwners.set(alias, owners);
    }
  }
  const report: OwnershipMigrationReport = { scannedTasks: tasks.length, mappedTasks: 0, alreadyMappedTasks: 0, unresolvedTasks: [] };
  const changes: OwnershipMigrationPlan["changes"] = [];
  for (const task of tasks) {
    const stableId = normalizeStableId(task.submitterId);
    if (stableId && byId.has(stableId)) {
      if (task.ownerMigrationState === "mapped" && task.submitterId === stableId) report.alreadyMappedTasks += 1;
      else {
        report.mappedTasks += 1;
        changes.push({ taskId: task.id, expectedUpdatedAt: task.updatedAt, accountId: stableId, state: "mapped" });
      }
      continue;
    }
    const legacyValues = [task.submitterId, task.submitterName].map(normalizeLegacyOwner).filter(Boolean);
    const candidates = new Set<string>();
    for (const value of legacyValues) for (const owner of aliasOwners.get(value) ?? []) candidates.add(owner);
    if (candidates.size === 1) {
      const accountId = [...candidates][0];
      report.mappedTasks += 1;
      changes.push({ taskId: task.id, expectedUpdatedAt: task.updatedAt, accountId, state: "mapped" });
      continue;
    }
    const legacyOwner = String(task.submitterId ?? "").trim() || String(task.submitterName ?? "").trim();
    const reason = candidates.size === 0 ? "no_match" as const : "ambiguous" as const;
    report.unresolvedTasks.push({ taskId: task.id, legacyOwner, reason });
    if (task.ownerMigrationState !== "unresolved") changes.push({ taskId: task.id, expectedUpdatedAt: task.updatedAt, state: "unresolved" });
  }
  return {
    report,
    expectedTasks: tasks.map((task) => ({ taskId: task.id, expectedUpdatedAt: task.updatedAt })),
    changes
  };
}

export function applyOwnershipMigration(tasks: ReviewTask[], plan: OwnershipMigrationPlan, timestamp = new Date().toISOString()) {
  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  for (const expected of plan.expectedTasks) {
    const task = tasksById.get(expected.taskId);
    if (!task || task.updatedAt !== expected.expectedUpdatedAt) throw new OwnershipMigrationStaleError();
  }
  for (const change of plan.changes) {
    const task = tasksById.get(change.taskId)!;
    if (change.accountId) task.submitterId = change.accountId;
    task.ownerMigrationState = change.state;
    task.updatedAt = monotonicTimestamp(task.updatedAt, timestamp);
  }
  return plan.report;
}

export function normalizeLegacyOwner(value: unknown) {
  return typeof value === "string" ? value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase() : "";
}

function normalizeStableId(value: unknown) {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  return /^[a-z0-9][a-z0-9._-]{2,63}$/.test(normalized) ? normalized : "";
}

function monotonicTimestamp(previous: string, proposed: string) {
  const previousTime = Date.parse(previous);
  const proposedTime = Date.parse(proposed);
  return new Date(Number.isFinite(previousTime) && (!Number.isFinite(proposedTime) || proposedTime <= previousTime) ? previousTime + 1 : proposedTime).toISOString();
}
