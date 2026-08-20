import type { Database } from "../db.js";
import { now, uid } from "../db.js";
import type { FinalReviewShare, ReviewReturn, ReviewStatus, Role, WorkflowAction } from "../types.js";
import { WORKFLOW_ACTIONS } from "../types.js";
import { createFinalReviewShareRecord } from "./finalReviewShare.js";
import { assertCanSubmitDepartmentReview, assertCanSubmitOperationsReview } from "./reviewIssues.js";
import { assertProjectWritable } from "./recycleBin.js";

export type WorkflowActor = {
  actorName: string;
  actorRole: Role | "终审人员";
};

export type WorkflowActionInput =
  | { action: Exclude<WorkflowAction, "request_design_revision" | "request_review_supplement">; submissionRound: number }
  | { action: "request_design_revision" | "request_review_supplement"; submissionRound: number; reason: string };

export class ReviewLifecycleRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export function parseOperationReviewInput(value: unknown) {
  const body = objectValue(value);
  const allowedKeys = new Set(["submissionRound", "comment", "focus"]);
  const unknownKey = Object.keys(body).find((key) => !allowedKeys.has(key));
  if (unknownKey) throw badRequest(`运营评价参数不允许 ${unknownKey}`);
  if (typeof body.comment !== "string" || !body.comment.trim()) throw badRequest("请输入运营补充评价");
  if (body.focus !== undefined && typeof body.focus !== "string") throw badRequest("运营评价重点不合法");
  return {
    submissionRound: positiveRound(body.submissionRound),
    comment: body.comment.trim(),
    focus: typeof body.focus === "string" ? body.focus.trim() : ""
  };
}

export function parseWorkflowActionInput(value: unknown): WorkflowActionInput {
  const body = objectValue(value);
  const action = body.action;
  if (!WORKFLOW_ACTIONS.includes(action as WorkflowAction)) {
    throw badRequest("流程 action 不合法");
  }
  const requestAction = action as WorkflowAction;
  const requiresReason = requestAction === "request_design_revision" || requestAction === "request_review_supplement";
  const allowedKeys = new Set(requiresReason
    ? ["action", "submissionRound", "reason"]
    : ["action", "submissionRound"]);
  const unknownKey = Object.keys(body).find((key) => !allowedKeys.has(key));
  if (unknownKey) throw badRequest(`流程参数不允许 ${unknownKey}`);
  if (requiresReason && !("reason" in body)) throw badRequest("退回原因不能为空");
  const submissionRound = positiveRound(body.submissionRound);
  if (requestAction === "request_design_revision" || requestAction === "request_review_supplement") {
    return { action: requestAction, submissionRound, reason: requiredReason(body.reason) };
  }
  return { action: requestAction, submissionRound };
}

export function executeWorkflowAction(
  db: Database,
  taskId: string,
  input: WorkflowActionInput,
  workflowActor: WorkflowActor
) {
  const task = db.tasks.find((item) => item.id === taskId);
  if (!task) throw new ReviewLifecycleRequestError("任务不存在", 404);
  assertProjectWritable(task);
  if (task.submissionRound !== input.submissionRound) {
    throw conflict("审核版本已变化，请刷新后重试");
  }
  const openReturns = currentOpenReturns(db, task.id, task.submissionRound);
  if (openReturns.length > 1) throw conflict("当前版本存在多个未完成退回，请联系管理员处理");
  const openReturn = openReturns[0];
  const changedAt = now();

  switch (input.action) {
    case "submit_department": {
      assertWorkflowRole(workflowActor.actorRole, "部门负责人", "提交部门审核");
      assertStage(task.status, "department_review");
      if (openReturn) throw conflict("请先完成当前审核补充");
      // This check intentionally runs against the same in-memory document that is
      // mutated below, so issue moderation and stage advancement are one serialized decision.
      assertCanSubmitDepartmentReview(db.issues, db.issueModerations, task.id, task.submissionRound);
      task.status = "operation_review";
      task.updatedAt = changedAt;
      addAudit(db, task.id, workflowActor, "提交部门审核，进入运营审核", changedAt);
      return { task };
    }
    case "submit_operations": {
      assertWorkflowRole(workflowActor.actorRole, "运营", "提交运营审核");
      assertStage(task.status, "operation_review");
      if (openReturn) throw conflict("请先完成当前审核补充");
      assertCanSubmitOperationsReview(db.issues, db.issueModerations, task.id, task.submissionRound);
      task.status = "final_review";
      task.updatedAt = changedAt;
      const finalReviewShare = ensureFinalReviewShare(db, task.id, task.submissionRound, changedAt);
      addAudit(db, task.id, workflowActor, "提交运营审核，进入终审", changedAt);
      return { task, finalReviewShare };
    }
    case "request_design_revision": {
      assertDesignReturnActor(workflowActor.actorRole, task.status);
      if (openReturn) throw conflict("当前版本已有未完成退回");
      const reviewReturn: ReviewReturn = {
        id: uid("review-return"),
        taskId: task.id,
        submissionRound: task.submissionRound,
        kind: "design_revision",
        fromStage: task.status,
        targetStage: "designer",
        reason: input.reason,
        status: "open",
        actorName: workflowActor.actorName,
        actorRole: workflowActor.actorRole,
        createdAt: changedAt
      };
      db.reviewReturns.push(reviewReturn);
      task.status = "needs_revision";
      task.updatedAt = changedAt;
      revokeFinalReviewShares(
        db,
        task.id,
        changedAt,
        workflowActor.actorRole === "终审人员" ? "revision_requested" : "revoked"
      );
      addAudit(db, task.id, workflowActor, `退回设计修改：${input.reason}`, changedAt);
      return { task, reviewReturn };
    }
    case "request_review_supplement": {
      if (openReturn) throw conflict("当前版本已有未完成退回");
      const transition = supplementTransition(workflowActor.actorRole, task.status);
      const finalReviewShare = transition.targetStage === "operation_review"
        ? requireUniqueActiveFinalReviewShare(db, task.id, task.submissionRound)
        : undefined;
      const reviewReturn: ReviewReturn = {
        id: uid("review-return"),
        taskId: task.id,
        submissionRound: task.submissionRound,
        kind: "review_supplement",
        fromStage: task.status,
        targetStage: transition.targetStage,
        resumeStage: task.status,
        reason: input.reason,
        status: "open",
        actorName: workflowActor.actorName,
        actorRole: workflowActor.actorRole,
        finalReviewShareId: finalReviewShare?.id,
        createdAt: changedAt
      };
      db.reviewReturns.push(reviewReturn);
      task.status = transition.targetStage;
      task.updatedAt = changedAt;
      if (finalReviewShare) pauseFinalReviewShare(finalReviewShare, changedAt);
      addAudit(db, task.id, workflowActor, `请求审核补充：${input.reason}`, changedAt);
      return { task, reviewReturn };
    }
    case "complete_review_supplement": {
      if (!openReturn || openReturn.kind !== "review_supplement") throw conflict("当前没有待完成的审核补充");
      assertSupplementCompleter(workflowActor.actorRole, task.status, openReturn);
      const resumeStage = openReturn.resumeStage;
      if (!resumeStage) throw conflict("审核补充缺少恢复阶段");
      if (resumeStage === "final_review") {
        assertCanSubmitOperationsReview(db.issues, db.issueModerations, task.id, task.submissionRound);
      }
      const finalReviewShare = resumeStage === "final_review"
        ? requireLinkedPausedFinalReviewShare(db, task.id, task.submissionRound, openReturn)
        : undefined;
      openReturn.status = "resolved";
      openReturn.resolvedAt = changedAt;
      task.status = resumeStage;
      task.updatedAt = changedAt;
      if (finalReviewShare) reactivateFinalReviewShare(finalReviewShare, changedAt);
      addAudit(db, task.id, workflowActor, "完成审核补充", changedAt);
      return { task, reviewReturn: openReturn, finalReviewShare };
    }
  }
}

export function assertCanAppendOperationReview(db: Database, taskId: string, submissionRound: number) {
  const task = db.tasks.find((item) => item.id === taskId);
  if (!task) throw new ReviewLifecycleRequestError("任务不存在", 404);
  assertProjectWritable(task);
  if (task.submissionRound !== submissionRound) throw conflict("审核版本已变化，请刷新后重试");
  if (task.status !== "operation_review") throw conflict("当前阶段不允许提交运营补充评价");
  const openReturns = currentOpenReturns(db, task.id, task.submissionRound);
  if (openReturns.length > 1) throw conflict("当前版本存在多个未完成退回，请联系管理员处理");
  const openReturn = openReturns[0];
  if (openReturn && (openReturn.kind !== "review_supplement" || openReturn.targetStage !== "operation_review")) {
    throw conflict("当前退回不允许提交运营补充评价");
  }
  return task;
}

export function resolveOpenDesignReturn(db: Database, taskId: string, submissionRound: number, resolvedAt = now()) {
  const openReturns = currentOpenReturns(db, taskId, submissionRound);
  if (openReturns.length > 1) throw conflict("当前版本存在多个未完成退回，请联系管理员处理");
  const openReturn = openReturns[0];
  if (!openReturn) return undefined;
  if (openReturn.kind !== "design_revision") throw conflict("当前退回不是设计返修");
  openReturn.status = "resolved";
  openReturn.resolvedAt = resolvedAt;
  return openReturn;
}

export function revokeFinalReviewShares(
  db: Database,
  taskId: string,
  changedAt = now(),
  status: "revoked" | "revision_requested" = "revoked"
) {
  for (const share of db.finalReviewShares) {
    if (share.taskId !== taskId || (share.status !== "active" && share.status !== "paused")) continue;
    share.status = status;
    share.lastActionAt = changedAt;
    share.completedAt = changedAt;
    if (status === "revision_requested") share.outcome = "revision_requested";
    else delete share.outcome;
  }
}

function currentOpenReturns(db: Database, taskId: string, submissionRound: number) {
  return db.reviewReturns.filter((item) => (
    item.taskId === taskId && item.submissionRound === submissionRound && item.status === "open"
  ));
}

function ensureFinalReviewShare(db: Database, taskId: string, submissionRound: number, createdAt: string) {
  const active = db.finalReviewShares.filter((share) => (
    share.taskId === taskId && share.submissionRound === submissionRound && share.status === "active"
  ));
  if (active.length > 0) {
    for (const duplicate of active.slice(1)) {
      duplicate.status = "revoked";
      duplicate.lastActionAt = createdAt;
      duplicate.completedAt = createdAt;
    }
    return active[0];
  }
  const share = createFinalReviewShareRecord(taskId, submissionRound, createdAt);
  db.finalReviewShares.push(share);
  return share;
}

function requireUniqueActiveFinalReviewShare(db: Database, taskId: string, submissionRound: number) {
  const currentShares = liveFinalReviewShares(db, taskId, submissionRound);
  if (currentShares.length !== 1 || currentShares[0].status !== "active") {
    throw conflict("当前版本必须恰好有一条有效终审分享才能请求运营补充");
  }
  return currentShares[0];
}

function requireLinkedPausedFinalReviewShare(
  db: Database,
  taskId: string,
  submissionRound: number,
  reviewReturn: ReviewReturn
) {
  const currentShares = liveFinalReviewShares(db, taskId, submissionRound);
  const share = currentShares[0];
  if (
    currentShares.length !== 1 ||
    share?.status !== "paused" ||
    !reviewReturn.finalReviewShareId ||
    share.id !== reviewReturn.finalReviewShareId
  ) {
    throw conflict("当前运营补充无法恢复唯一的原终审分享");
  }
  return share;
}

function liveFinalReviewShares(db: Database, taskId: string, submissionRound: number) {
  return db.finalReviewShares.filter((share) => (
    share.taskId === taskId &&
    share.submissionRound === submissionRound &&
    (share.status === "active" || share.status === "paused")
  ));
}

function pauseFinalReviewShare(share: FinalReviewShare, changedAt: string) {
  share.status = "paused";
  share.lastActionAt = changedAt;
}

function reactivateFinalReviewShare(share: FinalReviewShare, changedAt: string) {
  share.status = "active";
  share.expiresAt = sevenDaysAfter(changedAt);
  share.lastActionAt = changedAt;
}

function supplementTransition(actorRole: WorkflowActor["actorRole"], currentStage: ReviewStatus) {
  if (actorRole === "运营") {
    assertStage(currentStage, "operation_review");
    return { targetStage: "department_review" as const };
  }
  if (actorRole === "终审人员") {
    assertStage(currentStage, "final_review");
    return { targetStage: "operation_review" as const };
  }
  throw forbidden("当前身份无权请求审核补充");
}

function assertSupplementCompleter(actorRole: WorkflowActor["actorRole"], currentStage: ReviewStatus, reviewReturn: ReviewReturn) {
  if (reviewReturn.targetStage === "department_review") {
    assertWorkflowRole(actorRole, "部门负责人", "完成部门审核补充");
    assertStage(currentStage, "department_review");
    return;
  }
  if (reviewReturn.targetStage === "operation_review") {
    assertWorkflowRole(actorRole, "运营", "完成运营审核补充");
    assertStage(currentStage, "operation_review");
    return;
  }
  throw conflict("审核补充目标阶段不合法");
}

function assertDesignReturnActor(actorRole: WorkflowActor["actorRole"], currentStage: ReviewStatus) {
  if (actorRole === "部门负责人") return assertStage(currentStage, "department_review");
  if (actorRole === "运营") return assertStage(currentStage, "operation_review");
  if (actorRole === "终审人员") return assertStage(currentStage, "final_review");
  throw forbidden("当前身份无权退回设计修改");
}

function assertWorkflowRole(actual: WorkflowActor["actorRole"], expected: WorkflowActor["actorRole"], action: string) {
  if (actual !== expected) throw forbidden(`当前身份无权${action}`);
}

function assertStage(actual: ReviewStatus, expected: ReviewStatus) {
  if (actual !== expected) throw conflict("审核阶段已变化，请刷新后重试");
}

function addAudit(db: Database, taskId: string, workflowActor: WorkflowActor, action: string, createdAt: string) {
  db.logs.unshift({ id: uid("log"), taskId, ...workflowActor, action, createdAt });
}

function objectValue(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw badRequest("流程参数不合法");
  return value as Record<string, unknown>;
}

function positiveRound(value: unknown) {
  if (!Number.isSafeInteger(value) || Number(value) < 1) throw badRequest("submissionRound 必须是正整数");
  return Number(value);
}

function requiredReason(value: unknown) {
  if (typeof value !== "string" || !value.trim()) throw badRequest("退回原因不能为空");
  const reason = value.trim();
  if (reason.length > 2000) throw badRequest("退回原因不能超过 2000 字");
  return reason;
}

function sevenDaysAfter(value: string) {
  return new Date(Date.parse(value) + 7 * 24 * 60 * 60 * 1000).toISOString();
}

function badRequest(message: string) {
  return new ReviewLifecycleRequestError(message, 400);
}

function forbidden(message: string) {
  return new ReviewLifecycleRequestError(message, 403);
}

function conflict(message: string) {
  return new ReviewLifecycleRequestError(message, 409);
}
