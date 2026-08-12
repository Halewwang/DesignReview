import type { LegacyReviewStatus } from "../../src/shared/reviewContracts.js";
import { ReviewStatus, Role } from "../types.js";

export function assertTransition(current: ReviewStatus, allowed: ReviewStatus[], action: string) {
  if (current === "recycled" || allowed.includes("recycled")) {
    throw new Error("回收项目不能使用普通工作流转换");
  }
  if (!allowed.includes(current)) {
    throw new Error(`当前状态不允许${action}`);
  }
}

export function assertRole(current: Role, allowed: Role[], action: string) {
  if (!allowed.includes(current)) {
    throw new Error(`当前身份无权${action}`);
  }
}

export function getPreviousIssueRound(currentRound: number, issueRounds: number[]) {
  const previousRounds = issueRounds.filter((round) => round < currentRound);
  if (previousRounds.length === 0) return undefined;
  return Math.max(...previousRounds);
}

export function getAiDecisionStatus(totalScore: number, vetoIssues: unknown[]) {
  return totalScore >= 85 && vetoIssues.length === 0 ? "approved" : "needs_revision";
}

export function normalizeAiOnlyStatus(status: ReviewStatus | LegacyReviewStatus, _score?: number): ReviewStatus {
  return status === "director_review" ? "department_review" : status;
}

export function canWithdrawTaskStatus(status: ReviewStatus) {
  return ["frame_selection", "needs_revision", "resubmitted", "figma_read_failed", "ai_review_failed"].includes(status);
}

export function canDeleteTaskStatus(status: ReviewStatus) {
  return ["draft", "figma_reading", "frame_selection", "ai_reviewing", "needs_revision", "resubmitted", "approved", "figma_read_failed", "ai_review_failed", "archived", "withdrawn"].includes(status);
}

type OwnedTask = { submitterId?: string; submitterName?: string; ownerMigrationState?: "mapped" | "unresolved" };

export function assertCanDeleteTask(currentRole: Role, task: OwnedTask, actorName: string, trustedIdentity = false) {
  if (currentRole === "管理员" || currentRole === "部门负责人") return;
  if (currentRole !== "设计师") throw new Error("当前身份无权删除任务");
  const actor = normalizeActor(actorName);
  const stableOwnerId = normalizeActor(task.submitterId);
  if (task.ownerMigrationState === "unresolved") throw new Error("当前身份无权删除他人任务");
  if (task.ownerMigrationState === "mapped" || trustedIdentity) {
    if (!actor || !stableOwnerId || actor !== stableOwnerId) throw new Error("当前身份无权删除他人任务");
    return;
  }
  const ownerIds = [task.submitterId, task.submitterName].map(normalizeActor).filter(Boolean);
  if (!actor || !ownerIds.includes(actor)) throw new Error("当前身份无权删除他人任务");
}

export function canViewTask(
  currentRole: Role,
  task: OwnedTask,
  actorIdentity: string,
  trustedIdentity = false
) {
  if (currentRole === "部门负责人" || currentRole === "运营" || currentRole === "管理员") return true;
  if (currentRole !== "设计师") return false;
  const actor = normalizeActor(actorIdentity);
  const submitterId = normalizeActor(task.submitterId);
  if (task.ownerMigrationState === "unresolved") return false;
  if (task.ownerMigrationState === "mapped" || trustedIdentity) return Boolean(actor && submitterId && submitterId === actor);
  const ownerIdentity = submitterId || normalizeActor(task.submitterName);
  return Boolean(actor && ownerIdentity === actor);
}

export function assertTaskViewPermission(
  currentRole: Role,
  task: OwnedTask,
  actorIdentity: string,
  trustedIdentity = false
) {
  if (!canViewTask(currentRole, task, actorIdentity, trustedIdentity)) {
    throw new Error("当前身份无权查看他人任务");
  }
}

export function assertTaskPermission(currentRole: Role, task: OwnedTask, actorIdentity: string, action: string, trustedIdentity = false) {
  if (currentRole !== "设计师") throw new Error(`当前身份无权${action}任务`);
  const actor = normalizeActor(actorIdentity);
  const stableOwnerId = normalizeActor(task.submitterId);
  if (task.ownerMigrationState === "unresolved") {
    throw new Error(`当前身份无权${action}他人任务`);
  }
  if (task.ownerMigrationState === "mapped" || trustedIdentity) {
    if (!actor || !stableOwnerId || actor !== stableOwnerId) throw new Error(`当前身份无权${action}他人任务`);
    return;
  }
  const ownerIds = [task.submitterId, task.submitterName].map(normalizeActor).filter(Boolean);
  if (!actor || !ownerIds.includes(actor)) {
    throw new Error(`当前身份无权${action}他人任务`);
  }
}

function normalizeActor(value?: string) {
  return String(value ?? "").trim().toLowerCase();
}
