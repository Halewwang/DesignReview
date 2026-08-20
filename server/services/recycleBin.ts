import type { Database } from "../db.js";
import type { ProjectDeletion, ReviewStatus, Role } from "../types.js";
import { REVIEW_STATUSES } from "../../src/shared/reviewContracts.js";
import { canViewTask } from "./workflow.js";

const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
const deletionRoles = new Set<ProjectDeletion["deletedByRole"]>(["设计师", "部门负责人", "管理员"]);
const deletablePriorStatuses = new Set<ReviewStatus>(REVIEW_STATUSES.filter((status): status is Exclude<ReviewStatus, "recycled" | "voided"> => status !== "recycled" && status !== "voided"));

export type RecycleActor = { role: Role; accountId: string; trusted: boolean };
export type RecycleBinItem = {
  id: string;
  title: string;
  deletedAt: string;
  purgeAfter: string;
  deletedByName: string;
  deletedByRole: ProjectDeletion["deletedByRole"];
  previousStatus: ReviewStatus;
  updatedAt: string;
};
export type RecycleTask = {
  status: ReviewStatus;
  updatedAt?: string;
  submitterId?: string;
  submitterName?: string;
  ownerMigrationState?: "mapped" | "unresolved";
  deletion?: ProjectDeletion;
};

export class RecycledProjectError extends Error {
  code = "RECYCLED_PROJECT" as const;

  constructor() {
    super("项目已移至回收站");
    this.name = "RecycledProjectError";
  }
}

export function purgeAfterFor(deletedAt: string) {
  const time = Date.parse(deletedAt);
  if (!Number.isFinite(time)) throw new Error("删除时间无效");
  return new Date(time + sevenDaysMs).toISOString();
}

export function assertCanRecycleTask(actor: RecycleActor, task: RecycleTask, reason?: string) {
  assertTrustedActor(actor);
  if (actor.role === "设计师") {
    const accountId = normalize(actor.accountId);
    if (!accountId || task.ownerMigrationState === "unresolved" || normalize(task.submitterId) !== accountId) throw new Error("当前身份无权删除他人任务");
  } else if (actor.role === "部门负责人") {
    if (!canViewTask(actor.role, task, actor.accountId, true)) throw new Error("当前身份无权删除任务");
  } else if (actor.role !== "管理员") {
    throw new Error("当前身份无权删除任务");
  }
  if (reason !== undefined && (typeof reason !== "string" || reason.trim().length < 1 || reason.trim().length > 500)) throw new Error("删除原因必须为 1-500 个字符");
}

export function assertCanRestoreTask(actor: RecycleActor, task: RecycleTask) {
  assertCanRecycleTask(actor, task);
}

export function listRecycleBinItems(database: Pick<Database, "tasks">, actor: RecycleActor): RecycleBinItem[] {
  assertCanListRecycleBin(actor);
  const items: RecycleBinItem[] = [];
  for (const task of database.tasks) {
    if (!isRecycledTask(task) || !canViewTask(actor.role, task, actor.accountId, true)) continue;
    const deletion = task.deletion;
    items.push({
      id: task.id,
      title: task.title,
      deletedAt: deletion.deletedAt,
      purgeAfter: deletion.purgeAfter,
      deletedByName: deletion.deletedByName,
      deletedByRole: deletion.deletedByRole,
      previousStatus: deletion.deletedFromStatus,
      updatedAt: task.updatedAt
    });
  }
  return items.sort((left, right) => right.deletedAt.localeCompare(left.deletedAt) || right.id.localeCompare(left.id));
}

export function isRecycledTask(task: RecycleTask): task is RecycleTask & { status: "recycled"; deletion: ProjectDeletion } {
  if (task.status !== "recycled" || !task.deletion) return false;
  const deletion = task.deletion;
  return task.updatedAt === deletion.deletedAt && Number.isFinite(Date.parse(deletion.deletedAt)) && deletion.purgeAfter === purgeAfterFor(deletion.deletedAt) && Boolean(normalize(deletion.deletedById)) && deletionRoles.has(deletion.deletedByRole) && Boolean(normalize(deletion.deletedByName)) && deletion.deleteReason.trim().length >= 1 && deletion.deleteReason.trim().length <= 500 && deletablePriorStatuses.has(deletion.deletedFromStatus);
}

/** Recycled records require complete metadata; every other active record forbids it. */
export function hasValidRecycleLifecycle(task: RecycleTask) {
  return task.status === "recycled" ? isRecycledTask(task) : task.deletion === undefined;
}

export function restoredStatusFor(status: ReviewStatus): Exclude<ReviewStatus, "recycled" | "voided"> {
  if (status === "figma_reading") return "figma_read_failed";
  if (status === "ai_reviewing") return "ai_review_failed";
  if (status === "voided" || status === "recycled") throw new Error("作废或回收任务无法恢复");
  return status;
}

/** Guards every project-content mutation against a completed recycle move. */
export function assertProjectWritable(task: Pick<RecycleTask, "status">) {
  if (task.status === "recycled") throw new RecycledProjectError();
}

function assertTrustedActor(actor: RecycleActor) {
  if (!actor.trusted || !normalize(actor.accountId)) throw new Error("当前身份无权删除任务");
}

function assertCanListRecycleBin(actor: RecycleActor) {
  assertTrustedActor(actor);
  if (actor.role !== "设计师" && actor.role !== "部门负责人" && actor.role !== "管理员") {
    throw new Error("当前身份无权查看回收站");
  }
}

function normalize(value: unknown) { return String(value ?? "").trim().toLowerCase(); }
