import crypto from "node:crypto";
import { now, uid, type Database } from "../db.js";
import type {
  Annotation,
  FinalReviewAnnotation,
  FinalReviewShare,
  IssueModerationSnapshot,
  ReviewIssue,
  ReviewFrame,
  ReviewTask,
  Role
} from "../types.js";
import { DEPARTMENT_ANNOTATION_PROVENANCE, type AnnotationProvenance } from "../../src/shared/reviewContracts.js";
import { issueSubmissionRound, resolveEffectiveIssues } from "./reviewIssues.js";
import { isTransientDatabaseError } from "./databaseErrors.js";

export const DEVELOPMENT_FINAL_REVIEW_LINK_SECRET = "development-only-final-review-secret-change-me";
const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
const terminalTaskStatuses = new Set(["approved", "archived", "withdrawn", "voided", "recycled"]);
const dimensionKeys = [
  "brand_consistency",
  "layout_standard",
  "ecommerce_expression",
  "delivery_standard",
  "design_system_discipline"
] as const;

export class FinalReviewRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly state?: string,
    readonly details: Record<string, unknown> = {},
    readonly persistMutation = false
  ) {
    super(message);
  }
}

export function createFinalReviewShareRecord(
  taskId: string,
  submissionRound: number,
  createdAt = now()
): FinalReviewShare {
  assertShareCreationConfigured();
  return {
    id: uid("final-review-share"),
    taskId,
    submissionRound,
    publicId: crypto.randomBytes(24).toString("base64url"),
    status: "active",
    createdAt,
    expiresAt: sevenDaysAfter(createdAt)
  };
}

export function finalReviewCredential(share: Pick<FinalReviewShare, "publicId" | "taskId" | "submissionRound">) {
  return `${share.publicId}.${finalReviewSignature(share)}`;
}

export function finalReviewSignature(share: Pick<FinalReviewShare, "publicId" | "taskId" | "submissionRound">) {
  return crypto
    .createHmac("sha256", finalReviewSecret())
    .update(signatureInput(share))
    .digest("base64url");
}

export function finalReviewRelativeUrl(share: Pick<FinalReviewShare, "publicId" | "taskId" | "submissionRound">) {
  return `/final-review/${share.publicId}#${finalReviewSignature(share)}`;
}

export function assertFinalReviewCredentialFormat(credential: string) {
  const match = /^([A-Za-z0-9_-]{16,128})\.([A-Za-z0-9_-]{43})$/.exec(credential);
  if (!match) throw invalidLink();
  const supplied = Buffer.from(match[2], "base64url");
  if (supplied.length !== 32 || supplied.toString("base64url") !== match[2]) throw invalidLink();
}

export function preverifyFinalReviewCredential(db: Database, credential: string) {
  const share = verifiedCredentialShare(db, credential);
  return Object.freeze({ taskId: share.taskId, submissionRound: share.submissionRound, publicId: share.publicId });
}

export function internalFinalReviewShare(db: Database, taskId: string, submissionRound: number) {
  const task = db.tasks.find((item) => item.id === taskId);
  if (!task) throw new FinalReviewRequestError("任务不存在", 404);
  if (task.submissionRound !== submissionRound) throw conflict("终审版本已变化，请刷新后重试");
  const expiration = expireActiveSharesForRound(db, task.id, task.submissionRound);
  const liveShares = currentLiveShares(db, task.id, task.submissionRound);
  if (liveShares.length > 1) {
    throw conflict("当前版本存在多个有效终审分享，请联系管理员处理", expiration.changed);
  }
  if (liveShares.length === 0) {
    if (expiration.error || db.finalReviewShares.some((share) => (
      share.taskId === task.id && share.submissionRound === task.submissionRound && share.status === "expired"
    ))) {
      throw expiration.error ?? new FinalReviewRequestError("终审链接已过期", 410, "expired");
    }
    throw new FinalReviewRequestError("当前版本没有有效终审分享", 404);
  }
  const share = liveShares[0];
  const validActive = share.status === "active" && task.status === "final_review";
  const validPaused = share.status === "paused" && validPausedOperationsSupplement(db, task, share);
  if (!validActive && !validPaused) throw conflict("当前终审分享与任务阶段不一致");
  return internalSharePayload(share);
}

export function regenerateFinalReviewShare(db: Database, taskId: string, submissionRound: number) {
  const task = currentFinalReviewTask(db, taskId, submissionRound);
  const expiration = expireActiveSharesForRound(db, task.id, task.submissionRound);
  const liveShares = currentLiveShares(db, task.id, task.submissionRound);
  if (liveShares.length > 1) {
    throw conflict("当前版本存在多个有效终审分享，请联系管理员处理", expiration.changed);
  }
  if (db.finalReviewAnnotations.some((item) => (
    item.taskId === task.id && item.submissionRound === task.submissionRound && item.draft
  ))) {
    throw conflict("当前版本仍有终审批注草稿，不能重新生成分享", expiration.changed);
  }
  const changedAt = now();
  for (const share of liveShares) retireShare(share, "revoked", changedAt);
  const share = createFinalReviewShareRecord(task.id, task.submissionRound, changedAt);
  db.finalReviewShares.push(share);
  return internalSharePayload(share);
}

export function renewFinalReviewShare(
  db: Database,
  taskId: string,
  submissionRound: number,
  reasonValue: unknown
) {
  const task = currentFinalReviewTask(db, taskId, submissionRound);
  const reason = requiredText(reasonValue, "续期原因", 1000);
  const expiration = expireActiveSharesForRound(db, task.id, task.submissionRound);
  if (expiration.changed) {
    throw conflict("终审分享已更新为过期状态，请再次续期", true);
  }
  const liveShares = currentLiveShares(db, task.id, task.submissionRound);
  if (liveShares.length > 1) {
    throw conflict("当前版本存在多个有效终审分享，请联系管理员处理", expiration.changed);
  }
  if (liveShares.length > 0) {
    throw conflict("只有已经过期的终审分享可以续期", expiration.changed);
  }
  const expiredShares = db.finalReviewShares.filter((share) => (
    share.taskId === task.id && share.submissionRound === task.submissionRound && share.status === "expired"
  ));
  const draftShareIds = new Set(db.finalReviewAnnotations
    .filter((item) => item.taskId === task.id && item.submissionRound === task.submissionRound && item.draft)
    .map((item) => item.shareId));
  const expiredDraftShares = expiredShares.filter((share) => draftShareIds.has(share.id));
  if (expiredDraftShares.length > 1) {
    throw conflict("当前版本存在多个带草稿的已过期终审分享，请先紧急停用", expiration.changed);
  }
  const share = expiredDraftShares[0] ?? (expiredShares.length === 1 ? expiredShares[0] : undefined);
  if (!share) {
    if (expiredShares.length > 1) {
      throw conflict("当前版本存在多个已过期终审分享，请联系管理员处理", expiration.changed);
    }
    const roundShares = db.finalReviewShares.filter((item) => (
      item.taskId === task.id && item.submissionRound === task.submissionRound
    ));
    if (roundShares.length > 0) throw conflict("只有已经过期的终审分享可以续期", expiration.changed);
    throw new FinalReviewRequestError("当前版本没有可续期的终审分享", 404);
  }
  const changedAt = now();
  share.status = "active";
  share.expiresAt = sevenDaysAfter(changedAt);
  share.lastActionAt = changedAt;
  delete share.completedAt;
  delete share.outcome;
  return { ...internalSharePayload(share), reason };
}

export function revokeFinalReviewShare(
  db: Database,
  taskId: string,
  submissionRound: number,
  actor: { actorName: string; actorRole: Role },
  reasonValue?: unknown
) {
  const task = revocableFinalReviewTask(db, taskId, submissionRound);
  const expiration = expireActiveSharesForRound(db, task.id, task.submissionRound);
  const drafts = db.finalReviewAnnotations.filter((item) => (
    item.taskId === task.id && item.submissionRound === task.submissionRound && item.draft
  ));
  const draftShareIds = new Set(drafts.map((item) => item.shareId));
  const draftOwningShares = db.finalReviewShares.filter((share) => (
    share.taskId === task.id &&
    share.submissionRound === task.submissionRound &&
    draftShareIds.has(share.id)
  ));
  const currentRevocableShares = db.finalReviewShares.filter((share) => (
    share.taskId === task.id &&
    share.submissionRound === task.submissionRound &&
    (share.status === "active" || share.status === "paused" || share.status === "expired")
  ));
  const sharesToRetire = [...new Map(
    [...currentRevocableShares, ...draftOwningShares].map((share) => [share.id, share])
  ).values()];
  let openSupplementReturns: Database["reviewReturns"] = [];
  if (task.status === "operation_review") {
    const retiredShareIds = new Set(sharesToRetire.map((share) => share.id));
    openSupplementReturns = db.reviewReturns.filter((item) => (
      item.taskId === task.id &&
      item.submissionRound === task.submissionRound &&
      item.status === "open" &&
      item.kind === "review_supplement" &&
      item.fromStage === "final_review" &&
      item.targetStage === "operation_review" &&
      item.resumeStage === "final_review"
    ));
    const linkedReturns = openSupplementReturns.filter((item) => (
      Boolean(item.finalReviewShareId && retiredShareIds.has(item.finalReviewShareId))
    ));
    if (linkedReturns.length === 0) {
      throw conflict("暂停的终审分享与运营补充记录不一致", expiration.changed);
    }
  }
  if (sharesToRetire.length === 0 && drafts.length === 0) {
    if (expiration.error) throw expiration.error;
    throw new FinalReviewRequestError("当前版本没有有效终审分享", 404);
  }
  const reasonRequired = drafts.length > 0 || task.status === "operation_review" || sharesToRetire.length > 1;
  const reason = reasonRequired
    ? requiredText(reasonValue, "紧急停用原因", 1000)
    : optionalText(reasonValue, "停用原因", 1000);
  const changedAt = now();
  for (const annotation of drafts) {
    annotation.status = "cancelled";
    annotation.draft = false;
    annotation.updatedAt = changedAt;
    annotation.cancelledAt = changedAt;
    annotation.cancelledReason = reason;
    annotation.cancelledByName = actor.actorName;
    annotation.cancelledByRole = actor.actorRole;
  }
  for (const share of sharesToRetire) retireShare(share, "revoked", changedAt);
  let resolvedSupplementCount = 0;
  if (task.status === "operation_review") {
    for (const reviewReturn of openSupplementReturns) {
      reviewReturn.status = "resolved";
      reviewReturn.resolvedAt = changedAt;
    }
    resolvedSupplementCount = openSupplementReturns.length;
    task.status = "final_review";
    task.updatedAt = changedAt;
  }
  return {
    share: sharesToRetire[0] ? structuredClone(sharesToRetire[0]) : undefined,
    cancelledDraftCount: drafts.length,
    retiredShareCount: sharesToRetire.length,
    resolvedSupplementCount,
    reason
  };
}

export function openFinalReviewShare(db: Database, credential: string, options: {
  projectFrames?: (input: { task: ReviewTask; share: FinalReviewShare; frames: ReviewFrame[] }) => unknown[];
} = {}) {
  const share = verifiedCredentialShare(db, credential);
  try {
    const expiration = expireActiveSharesForRound(db, share.taskId, share.submissionRound);
    assertUniqueLiveShare(db, share, expiration.changed);
    const expiryError = expiredError(share);
    if (expiryError) return { error: expiryError } as const;
    const task = assertUsableShare(db, share, "read");
    if (!share.firstOpenedAt) share.firstOpenedAt = now();
    return { payload: buildSafePayload(db, task, share, options.projectFrames) } as const;
  } catch (error) {
    return { error: asFinalReviewError(error) } as const;
  }
}

export function claimFinalReviewShare(db: Database, credential: string, inputValue: unknown) {
  const share = activeWriteShare(db, credential);
  const task = taskForShare(db, share);
  assertTaskCurrent(task, share);
  const body = exactObject(inputValue, ["reviewerName"], "终审认领参数不合法");
  const reviewerName = requiredText(body.reviewerName, "终审人员姓名", 100);
  if (share.reviewerName && share.reviewerName !== reviewerName) {
    throw conflict("终审人员姓名已经锁定，不能更改");
  }
  if (!share.reviewerName) {
    const changedAt = now();
    share.reviewerName = reviewerName;
    share.claimedAt = changedAt;
    share.lastActionAt = changedAt;
  }
  return { share: safeShareState(share) };
}

export function createFinalReviewAnnotation(db: Database, credential: string, inputValue: unknown) {
  const share = activeWriteShare(db, credential);
  const task = taskForShare(db, share);
  assertTaskCurrent(task, share);
  const body = exactObject(
    inputValue,
    ["reviewerName", "frameId", "kind", "annotation", "comment", "suggestion"],
    "终审批注参数不合法"
  );
  const reviewerName = claimedReviewer(share, body.reviewerName);
  const frameId = requiredText(body.frameId, "Frame", 200);
  const frame = db.frames.find((item) => (
    item.id === frameId &&
    item.taskId === task.id &&
    item.submissionRound === share.submissionRound &&
    item.selected
  ));
  if (!frame) throw badRequest("当前版本 Frame 不存在");
  const kind = annotationKind(body.kind);
  const comment = requiredText(body.comment, "批注内容", 2000);
  const suggestion = optionalText(body.suggestion, "修改建议", 2000);
  const createdAt = now();
  const annotation: FinalReviewAnnotation = {
    id: uid("final-review-annotation"),
    shareId: share.id,
    taskId: task.id,
    frameId: frame.id,
    submissionRound: share.submissionRound,
    kind,
    annotation: normalizeAnnotation(body.annotation),
    comment,
    suggestion,
    reviewerName,
    status: "active",
    draft: true,
    createdAt
  };
  db.finalReviewAnnotations.push(annotation);
  share.lastActionAt = createdAt;
  return { annotation: safeFinalReviewAnnotation(annotation) };
}

export function updateFinalReviewAnnotation(
  db: Database,
  credential: string,
  annotationId: string,
  inputValue: unknown
) {
  const share = activeWriteShare(db, credential);
  const task = taskForShare(db, share);
  assertTaskCurrent(task, share);
  const body = exactObject(
    inputValue,
    ["reviewerName", "kind", "annotation", "comment", "suggestion", "reclassificationReason"],
    "终审批注参数不合法"
  );
  const reviewerName = claimedReviewer(share, body.reviewerName);
  const annotation = db.finalReviewAnnotations.find((item) => (
    item.id === annotationId &&
    item.shareId === share.id &&
    item.taskId === task.id &&
    item.submissionRound === share.submissionRound &&
    item.reviewerName === reviewerName
  ));
  if (!annotation) throw new FinalReviewRequestError("终审批注不存在", 404);
  if (!annotation.draft || annotation.submittedAt) throw conflict("已提交的终审批注不能修改");
  const changedAt = now();
  if (body.kind !== undefined) {
    const nextKind = annotationKind(body.kind);
    const isMustFixReclassification = annotation.kind === "must_fix" && nextKind === "supplemental";
    if (body.reclassificationReason !== undefined && !isMustFixReclassification) {
      throw badRequest("只有必须修改改为补充意见时才能填写重新分类原因");
    }
    if (isMustFixReclassification) {
      const reason = requiredText(body.reclassificationReason, "重新分类原因", 500);
      annotation.originalKind = "must_fix";
      annotation.reclassificationReason = reason;
      annotation.reclassifiedAt = changedAt;
      annotation.status = "reclassified";
      db.logs.unshift({
        id: uid("log"),
        taskId: task.id,
        actorName: reviewerName,
        actorRole: "终审人员",
        action: `终审必须修改重新分类为补充意见：${reason}`,
        createdAt: changedAt
      });
    } else if (annotation.kind === "supplemental" && nextKind === "must_fix" && annotation.status === "reclassified") {
      annotation.status = "active";
      delete annotation.originalKind;
      delete annotation.reclassificationReason;
      delete annotation.reclassifiedAt;
      db.logs.unshift({
        id: uid("log"),
        taskId: task.id,
        actorName: reviewerName,
        actorRole: "终审人员",
        action: "终审补充意见恢复为必须修改",
        createdAt: changedAt
      });
    }
    annotation.kind = nextKind;
  } else if (body.reclassificationReason !== undefined) {
    throw badRequest("只有必须修改改为补充意见时才能填写重新分类原因");
  }
  if (body.annotation !== undefined) annotation.annotation = normalizeAnnotation(body.annotation);
  if (body.comment !== undefined) annotation.comment = requiredText(body.comment, "批注内容", 2000);
  if (body.suggestion !== undefined) annotation.suggestion = optionalText(body.suggestion, "修改建议", 2000);
  annotation.updatedAt = changedAt;
  share.lastActionAt = changedAt;
  return { annotation: safeFinalReviewAnnotation(annotation) };
}

export function submitFinalReviewFeedback(db: Database, credential: string, inputValue: unknown) {
  const share = activeWriteShare(db, credential);
  const task = taskForShare(db, share);
  assertTaskCurrent(task, share);
  const body = exactObject(inputValue, ["reviewerName", "reason"], "终审反馈参数不合法");
  const reviewerName = claimedReviewer(share, body.reviewerName);
  const drafts = db.finalReviewAnnotations.filter((item) => (
    item.shareId === share.id && item.taskId === task.id && item.submissionRound === share.submissionRound && item.draft
  ));
  if (drafts.length === 0) {
    const alreadySubmitted = db.finalReviewAnnotations.some((item) => (
      item.shareId === share.id &&
      item.taskId === task.id &&
      item.submissionRound === share.submissionRound &&
      isSubmittedFinalReviewAnnotation(item)
    ));
    if (alreadySubmitted) throw conflict("当前终审反馈已经提交");
    throw badRequest("没有待提交的终审反馈");
  }
  const mustFixDrafts = drafts.filter((item) => item.kind === "must_fix");
  const reason = mustFixDrafts.length > 0
    ? requiredText(body.reason, "设计返修原因", 2000)
    : undefined;
  if (mustFixDrafts.length === 0 && body.reason !== undefined) {
    optionalText(body.reason, "反馈说明", 2000);
  }
  const changedAt = now();
  for (const annotation of drafts) {
    annotation.draft = false;
    annotation.submittedAt = changedAt;
    annotation.updatedAt = changedAt;
  }
  share.lastActionAt = changedAt;
  if (mustFixDrafts.length === 0) {
    db.logs.unshift({
      id: uid("log"),
      taskId: task.id,
      actorName: reviewerName,
      actorRole: "终审人员",
      action: "提交终审补充意见",
      createdAt: changedAt
    });
    return { outcome: "supplemental_submitted" as const, annotations: drafts.map(safeFinalReviewAnnotation) };
  }

  assertNoOpenReturn(db, task);
  const reviewReturn = {
    id: uid("review-return"),
    taskId: task.id,
    submissionRound: task.submissionRound,
    kind: "design_revision" as const,
    fromStage: "final_review" as const,
    targetStage: "designer" as const,
    reason: reason!,
    status: "open" as const,
    actorName: reviewerName,
    actorRole: "终审人员" as const,
    createdAt: changedAt
  };
  db.reviewReturns.push(reviewReturn);
  task.status = "needs_revision";
  task.finalDecision = "退回";
  task.finalReason = reason;
  task.updatedAt = changedAt;
  share.status = "revision_requested";
  share.outcome = "revision_requested";
  share.completedAt = changedAt;
  share.lastActionAt = changedAt;
  db.logs.unshift({
    id: uid("log"),
    taskId: task.id,
    actorName: reviewerName,
    actorRole: "终审人员",
    action: `终审退回设计修改：${reason}`,
    createdAt: changedAt
  });
  return {
    state: "revision_requested" as const,
    outcome: "revision_requested" as const,
    completedAt: changedAt,
    annotations: drafts.map(safeFinalReviewAnnotation)
  };
}

export function requestFinalReviewOperationsSupplement(db: Database, credential: string, inputValue: unknown) {
  const share = activeWriteShare(db, credential);
  const task = taskForShare(db, share);
  assertTaskCurrent(task, share);
  const body = exactObject(inputValue, ["reviewerName", "reason"], "运营补充参数不合法");
  const reviewerName = claimedReviewer(share, body.reviewerName);
  const reason = requiredText(body.reason, "运营补充原因", 2000);
  const drafts = db.finalReviewAnnotations.filter((item) => (
    item.taskId === task.id && item.submissionRound === share.submissionRound && item.draft
  ));
  if (drafts.length > 0) throw conflict("请先提交或处理全部终审批注草稿");
  assertNoOpenReturn(db, task);
  const liveShares = currentLiveShares(db, task.id, task.submissionRound);
  if (liveShares.length !== 1 || liveShares[0].id !== share.id || share.status !== "active") {
    throw conflict("当前版本必须恰好有一条有效终审分享才能请求运营补充");
  }
  const changedAt = now();
  const reviewReturn = {
    id: uid("review-return"),
    taskId: task.id,
    submissionRound: task.submissionRound,
    kind: "review_supplement" as const,
    fromStage: "final_review" as const,
    targetStage: "operation_review" as const,
    resumeStage: "final_review" as const,
    reason,
    status: "open" as const,
    actorName: reviewerName,
    actorRole: "终审人员" as const,
    finalReviewShareId: share.id,
    createdAt: changedAt
  };
  db.reviewReturns.push(reviewReturn);
  task.status = "operation_review";
  task.updatedAt = changedAt;
  share.status = "paused";
  share.lastActionAt = changedAt;
  db.logs.unshift({
    id: uid("log"),
    taskId: task.id,
    actorName: reviewerName,
    actorRole: "终审人员",
    action: `请求运营审核补充：${reason}`,
    createdAt: changedAt
  });
  return {
    state: "paused" as const,
    task: { status: task.status },
    share: safeShareState(share),
    request: {
      reason: reviewReturn.reason,
      status: reviewReturn.status,
      createdAt: reviewReturn.createdAt
    }
  };
}

export function approveFinalReview(db: Database, credential: string, inputValue: unknown) {
  const share = activeWriteShare(db, credential);
  const task = taskForShare(db, share);
  assertTaskCurrent(task, share);
  const body = exactObject(inputValue, ["reviewerName"], "终审批准参数不合法");
  const reviewerName = claimedReviewer(share, body.reviewerName);
  assertNoOpenReturn(db, task);
  const baseIssues = db.issues
    .filter((issue) => issue.taskId === task.id && issueSubmissionRound(issue) === task.submissionRound)
    .map((issue) => ({ ...structuredClone(issue), submissionRound: issueSubmissionRound(issue), origin: issue.origin ?? "ai" as const }));
  const moderations = db.issueModerations.filter((item) => (
    item.taskId === task.id && item.submissionRound === task.submissionRound
  ));
  const internalMustFix = resolveEffectiveIssues(baseIssues, moderations)
    .some((issue) => !issue.excluded && issue.mustFix);
  if (internalMustFix) throw conflict("当前版本仍有有效的必须修改问题，不能终审通过");
  const finalAnnotations = db.finalReviewAnnotations.filter((item) => (
    item.taskId === task.id && item.submissionRound === task.submissionRound
  ));
  if (finalAnnotations.some((item) => item.status !== "cancelled" && item.kind === "must_fix")) {
    throw conflict("当前终审仍有必须修改批注，不能批准");
  }
  if (finalAnnotations.some((item) => item.draft && item.shareId !== share.id)) {
    throw conflict("当前版本存在其他终审分享的未处理草稿，不能批准");
  }
  if (db.directorDecisions.some((item) => item.taskId === task.id && item.submissionRound === task.submissionRound)) {
    throw conflict("当前终审已经完成");
  }
  const changedAt = now();
  for (const annotation of finalAnnotations.filter((item) => item.shareId === share.id && item.draft)) {
    annotation.draft = false;
    annotation.submittedAt = changedAt;
    annotation.updatedAt = changedAt;
  }
  db.directorDecisions.push({
    id: uid("final-decision"),
    taskId: task.id,
    submissionRound: task.submissionRound,
    reviewerName,
    decision: "通过",
    reason: "终审通过",
    createdAt: changedAt
  });
  task.finalDecision = "通过";
  task.finalReason = "终审通过";
  task.status = "archived";
  task.updatedAt = changedAt;
  share.status = "approved";
  share.outcome = "approved";
  share.completedAt = changedAt;
  share.lastActionAt = changedAt;
  db.logs.unshift({
    id: uid("log"),
    taskId: task.id,
    actorName: reviewerName,
    actorRole: "终审人员",
    action: "终审通过并归档",
    createdAt: changedAt
  });
  return {
    state: "approved" as const,
    outcome: "approved" as const,
    completedAt: changedAt,
    share: safeShareState(share)
  };
}

export function finalReviewErrorBody(error: FinalReviewRequestError) {
  const state = stringValue(error.state);
  const outcome = stringValue(error.details.outcome);
  const completedAt = stringValue(error.details.completedAt);
  return {
    error: error.message,
    ...(state ? { state } : {}),
    ...(outcome ? { outcome } : {}),
    ...(completedAt ? { completedAt } : {})
  };
}

export function asFinalReviewError(error: unknown) {
  if (error instanceof FinalReviewRequestError) return error;
  if (isTransientDatabaseError(error)) return new FinalReviewRequestError("终审服务暂时不可用，请稍后重试", 503, "unavailable");
  return new FinalReviewRequestError("终审请求失败", 500);
}

export function parseSubmissionRound(value: unknown, source: "query" | "body") {
  const parsed = source === "query" && typeof value === "string" && /^[1-9]\d*$/.test(value)
    ? Number(value)
    : value;
  if (!Number.isSafeInteger(parsed) || Number(parsed) < 1) throw badRequest("submissionRound 必须是正的安全整数");
  return Number(parsed);
}

function finalReviewSecret() {
  const configured = process.env.FINAL_REVIEW_LINK_SECRET?.trim();
  const production = process.env.VERCEL === "1" || process.env.NODE_ENV === "production";
  if (!configured || (production && !isProductionSecret(configured))) {
    throw new FinalReviewRequestError("终审链接服务未配置", 503);
  }
  return configured;
}

function assertShareCreationConfigured() {
  const configured = process.env.FINAL_REVIEW_LINK_SECRET?.trim();
  const production = process.env.VERCEL === "1" || process.env.NODE_ENV === "production";
  if (production && (!configured || !isProductionSecret(configured))) {
    throw new FinalReviewRequestError("终审链接服务未配置", 503);
  }
  if (!production && !configured && process.env.NODE_ENV !== "test") {
    throw new FinalReviewRequestError("终审链接服务未配置", 503);
  }
}

function isProductionSecret(value: string) {
  return value !== DEVELOPMENT_FINAL_REVIEW_LINK_SECRET &&
    /^[a-f0-9]{64}$/i.test(value) &&
    !isRepeatedSecretPlaceholder(value);
}

function isRepeatedSecretPlaceholder(value: string) {
  for (let blockLength = 1; blockLength <= value.length / 2; blockLength += 1) {
    if (value.length % blockLength !== 0) continue;
    const block = value.slice(0, blockLength);
    if (block.repeat(value.length / blockLength) === value) return true;
  }
  return false;
}

function signatureInput(share: Pick<FinalReviewShare, "publicId" | "taskId" | "submissionRound">) {
  return `${share.publicId}:${share.taskId}:${share.submissionRound}`;
}

function verifiedCredentialShare(db: Database, credential: string) {
  const secret = finalReviewSecret();
  assertFinalReviewCredentialFormat(credential);
  const match = /^([A-Za-z0-9_-]{16,128})\.([A-Za-z0-9_-]{43})$/.exec(credential);
  if (!match) throw invalidLink();
  const share = db.finalReviewShares.find((item) => item.publicId === match[1]);
  if (!share) throw invalidLink();
  const supplied = Buffer.from(match[2], "base64url");
  const expected = crypto.createHmac("sha256", secret).update(signatureInput(share)).digest();
  if (!crypto.timingSafeEqual(supplied, expected)) throw invalidLink();
  return share;
}

function activeWriteShare(db: Database, credential: string) {
  const share = verifiedCredentialShare(db, credential);
  const expiration = expireActiveSharesForRound(db, share.taskId, share.submissionRound);
  assertUniqueLiveShare(db, share, expiration.changed);
  const expiryError = expiredError(share);
  if (expiryError) throw expiryError;
  const task = assertUsableShare(db, share, "write");
  assertTaskCurrent(task, share);
  return share;
}

function assertUniqueLiveShare(db: Database, share: FinalReviewShare, persistMutation: boolean) {
  if (share.status !== "active" && share.status !== "paused") return;
  const liveShares = currentLiveShares(db, share.taskId, share.submissionRound);
  if (liveShares.length !== 1 || liveShares[0].id !== share.id) {
    throw conflict("当前版本存在多个有效终审分享，请联系管理员处理", persistMutation);
  }
}

function assertUsableShare(db: Database, share: FinalReviewShare, operation: "read" | "write") {
  if (share.status === "paused") {
    const pausedTask = taskForShare(db, share);
    if (terminalTaskStatuses.has(pausedTask.status)) {
      throw new FinalReviewRequestError("本次终审已经结束", operation === "write" ? 409 : 410, "completed");
    }
    if (pausedTask.submissionRound !== share.submissionRound) {
      throw conflict("终审版本已变化，请刷新后重试");
    }
    if (!validPausedOperationsSupplement(db, pausedTask, share)) {
      throw conflict("暂停的终审分享与运营补充记录不一致");
    }
    throw new FinalReviewRequestError("终审正在等待运营补充", 423, "paused");
  }
  if (share.status !== "active") {
    const completed = share.status === "approved" || share.status === "revision_requested";
    const status = operation === "write" && completed ? 409 : 410;
    throw new FinalReviewRequestError(
      completed ? "本次终审已经完成" : "终审链接已失效",
      status,
      share.status,
      {
        ...(share.outcome ? { outcome: share.outcome } : {}),
        ...(share.completedAt ? { completedAt: share.completedAt } : {})
      }
    );
  }
  const task = taskForShare(db, share);
  if (terminalTaskStatuses.has(task.status)) {
    throw new FinalReviewRequestError("本次终审已经结束", operation === "write" ? 409 : 410, "completed");
  }
  assertTaskCurrent(task, share);
  return task;
}

function validPausedOperationsSupplement(db: Database, task: ReviewTask, share: FinalReviewShare) {
  if (task.status !== "operation_review") return false;
  const openReturns = db.reviewReturns.filter((item) => (
    item.taskId === task.id &&
    item.submissionRound === task.submissionRound &&
    item.status === "open"
  ));
  return openReturns.length === 1 && (
    openReturns[0].kind === "review_supplement" &&
    openReturns[0].fromStage === "final_review" &&
    openReturns[0].targetStage === "operation_review" &&
    openReturns[0].resumeStage === "final_review" &&
    openReturns[0].finalReviewShareId === share.id
  );
}

function expireIfNeeded(share: FinalReviewShare) {
  const error = expiredError(share);
  if (!error || share.status !== "active") return error;
  const changedAt = now();
  share.status = "expired";
  share.lastActionAt = changedAt;
  share.completedAt = changedAt;
  return new FinalReviewRequestError("终审链接已过期", 410, "expired", { completedAt: changedAt });
}

function expireActiveSharesForRound(db: Database, taskId: string, submissionRound: number) {
  let firstError: FinalReviewRequestError | undefined;
  let changed = false;
  for (const share of db.finalReviewShares) {
    if (share.taskId !== taskId || share.submissionRound !== submissionRound || share.status !== "active") continue;
    const error = expireIfNeeded(share);
    if (!error) continue;
    changed = true;
    firstError ??= error;
  }
  return { changed, error: firstError };
}

function expiredError(share: FinalReviewShare) {
  const expiresAt = Date.parse(share.expiresAt);
  if (share.status === "expired" || (share.status === "active" && (!Number.isFinite(expiresAt) || expiresAt <= Date.now()))) {
    return new FinalReviewRequestError("终审链接已过期", 410, "expired");
  }
  return undefined;
}

function taskForShare(db: Database, share: FinalReviewShare) {
  const task = db.tasks.find((item) => item.id === share.taskId);
  if (!task) throw new FinalReviewRequestError("终审链接已失效", 410, "unavailable");
  return task;
}

function assertTaskCurrent(task: ReviewTask, share: FinalReviewShare) {
  if (task.submissionRound !== share.submissionRound) throw conflict("终审版本已变化，请刷新后重试");
  if (task.status !== "final_review") throw conflict("终审阶段已变化，请刷新后重试");
}

function currentFinalReviewTask(db: Database, taskId: string, submissionRound: number) {
  const task = db.tasks.find((item) => item.id === taskId);
  if (!task) throw new FinalReviewRequestError("任务不存在", 404);
  if (task.submissionRound !== submissionRound) throw conflict("终审版本已变化，请刷新后重试");
  if (task.status !== "final_review") throw conflict("当前任务不在终审阶段");
  return task;
}

function revocableFinalReviewTask(db: Database, taskId: string, submissionRound: number) {
  const task = db.tasks.find((item) => item.id === taskId);
  if (!task) throw new FinalReviewRequestError("任务不存在", 404);
  if (task.submissionRound !== submissionRound) throw conflict("终审版本已变化，请刷新后重试");
  if (task.status !== "final_review" && task.status !== "operation_review") {
    throw conflict("当前任务没有可停用的终审分享");
  }
  return task;
}

function currentLiveShares(db: Database, taskId: string, submissionRound: number) {
  return db.finalReviewShares.filter((share) => (
    share.taskId === taskId &&
    share.submissionRound === submissionRound &&
    (share.status === "active" || share.status === "paused")
  ));
}

function internalSharePayload(share: FinalReviewShare) {
  const signature = finalReviewSignature(share);
  return {
    share: structuredClone(share),
    signature,
    relativeUrl: `/final-review/${share.publicId}#${signature}`
  };
}

function retireShare(share: FinalReviewShare, status: "revoked", changedAt: string) {
  share.status = status;
  share.lastActionAt = changedAt;
  share.completedAt = changedAt;
  delete share.outcome;
}

function buildSafePayload(db: Database, task: ReviewTask, share: FinalReviewShare, projectFrames?: (input: { task: ReviewTask; share: FinalReviewShare; frames: ReviewFrame[] }) => unknown[]) {
  const round = share.submissionRound;
  const submission = db.submissions.find((item) => item.taskId === task.id && item.submissionRound === round);
  const result = db.results.find((item) => item.taskId === task.id && item.submissionRound === round);
  const baseIssues = db.issues
    .filter((issue) => issue.taskId === task.id && issueSubmissionRound(issue) === round)
    .map((issue) => ({ ...structuredClone(issue), submissionRound: issueSubmissionRound(issue), origin: issue.origin ?? "ai" as const }));
  const moderations = db.issueModerations.filter((item) => item.taskId === task.id && item.submissionRound === round);
  const effectiveIssues = resolveEffectiveIssues(baseIssues, moderations);
  const priorSubmissions = db.submissions
    .filter((item) => item.taskId === task.id && item.submissionRound < round)
    .sort((left, right) => left.submissionRound - right.submissionRound);
  const frames = db.frames
    .filter((frame) => frame.taskId === task.id && frame.submissionRound === round && frame.selected)
    .sort((left, right) => left.sortOrder - right.sortOrder);
  return {
    state: "active",
    share: safeShareState(share),
    project: {
      brand: "EMKE",
      sku: stringValue(task.title),
      contentType: stringValue(task.contentType),
      designer: stringValue(task.submitterName),
      submittedAt: stringValue(submission?.createdAt) ?? stringValue(task.updatedAt),
      submissionRound: finiteNumber(round),
      version: `V${round}`
    },
    frames: projectFrames ? projectFrames({ task, share, frames }) : frames.map((frame) => ({
        id: stringValue(frame.id),
        frameName: stringValue(frame.frameName),
        width: finiteNumber(frame.width),
        height: finiteNumber(frame.height),
        thumbnailUrl: safePublicFrameUrl(task, frame.thumbnailUrl),
        exportedImageUrl: safePublicFrameUrl(task, frame.exportedImageUrl),
        sortOrder: finiteNumber(frame.sortOrder)
      })),
    aiEvidence: result ? {
      totalScore: finiteNumber(result.totalScore),
      conclusion: stringValue(result.conclusion),
      dimensionScores: safeDimensionScores(result.dimensionScores),
      createdAt: stringValue(result.createdAt)
    } : undefined,
    effectiveIssues: effectiveIssues.map(safeIssue),
    issueModerations: moderations.map((moderation) => ({
      id: stringValue(moderation.id),
      issueId: stringValue(moderation.issueId),
      submissionRound: finiteNumber(moderation.submissionRound),
      action: stringValue(moderation.action),
      reason: stringValue(moderation.reason),
      before: safeModerationSnapshot(moderation.before),
      after: safeModerationSnapshot(moderation.after),
      actorName: stringValue(moderation.actorName),
      actorRole: stringValue(moderation.actorRole),
      createdAt: stringValue(moderation.createdAt)
    })),
    operationReviews: db.operationReviews
      .filter((review) => review.taskId === task.id && review.submissionRound === round)
      .map((review) => ({
        id: stringValue(review.id),
        submissionRound: finiteNumber(review.submissionRound),
        reviewerName: stringValue(review.reviewerName),
        comment: stringValue(review.comment),
        focus: stringValue(review.focus),
        createdAt: stringValue(review.createdAt)
      })),
    history: priorSubmissions.map((item) => {
      const priorResult = db.results.find((resultItem) => (
        resultItem.taskId === task.id && resultItem.submissionRound === item.submissionRound
      ));
      const priorDecision = db.directorDecisions.find((decision) => (
        decision.taskId === task.id && decision.submissionRound === item.submissionRound
      ));
      const priorFinalReturn = db.reviewReturns.find((reviewReturn) => (
        reviewReturn.taskId === task.id &&
        reviewReturn.submissionRound === item.submissionRound &&
        reviewReturn.kind === "design_revision" &&
        reviewReturn.fromStage === "final_review"
      ));
      return {
        submissionRound: finiteNumber(item.submissionRound),
        version: `V${item.submissionRound}`,
        submittedAt: stringValue(item.createdAt),
        totalScore: finiteNumber(priorResult?.totalScore),
        conclusion: stringValue(priorResult?.conclusion),
        outcome: stringValue(priorDecision?.decision) ?? (priorFinalReturn ? "revision_requested" : undefined),
        outcomeReason: stringValue(priorDecision?.reason) ?? stringValue(priorFinalReturn?.reason),
        completedAt: stringValue(priorDecision?.createdAt) ?? stringValue(priorFinalReturn?.createdAt)
      };
    }),
    finalAnnotations: db.finalReviewAnnotations
      .filter((item) => (
        item.taskId === task.id &&
        item.submissionRound === round &&
        ((item.shareId === share.id && item.draft) || isSubmittedFinalReviewAnnotation(item))
      ))
      .map(safeFinalReviewAnnotation),
    finalDecisions: db.directorDecisions
      .filter((item) => item.taskId === task.id && item.submissionRound === round)
      .map((item) => ({
        id: stringValue(item.id),
        submissionRound: finiteNumber(item.submissionRound),
        reviewerName: stringValue(item.reviewerName),
        decision: stringValue(item.decision),
        reason: stringValue(item.reason),
        createdAt: stringValue(item.createdAt)
      }))
  };
}

function safePublicFrameUrl(task: ReviewTask, value: unknown) {
  if (task.source === "figma") return undefined;
  const url = stringValue(value);
  return url && /^https:\/\//i.test(url) ? url : undefined;
}

function safeShareState(share: FinalReviewShare) {
  return {
    status: stringValue(share.status),
    expiresAt: stringValue(share.expiresAt),
    firstOpenedAt: stringValue(share.firstOpenedAt),
    reviewerName: stringValue(share.reviewerName),
    claimedAt: stringValue(share.claimedAt),
    lastActionAt: stringValue(share.lastActionAt),
    completedAt: stringValue(share.completedAt),
    outcome: stringValue(share.outcome)
  };
}

export function issueAnnotationForResponse(issue: Pick<ReviewIssue, "frameId" | "origin" | "annotationSuggestion"> & { annotationProvenance?: AnnotationProvenance }) {
  const annotation = issue.annotationSuggestion;
  if (!annotation) return undefined;
  if ((issue.origin ?? "ai") !== "ai") return annotation;
  const hasConcreteFrame = typeof issue.frameId === "string" && Boolean(issue.frameId.trim());
  if (issue.annotationProvenance === DEPARTMENT_ANNOTATION_PROVENANCE) return hasConcreteFrame ? annotation : undefined;
  return hasConcreteFrame &&
    typeof annotation.confidence === "number" && annotation.confidence >= 0.8
    ? annotation
    : undefined;
}

function safeIssue(issue: ReviewIssue & { excluded?: boolean; annotationProvenance?: AnnotationProvenance }) {
  return {
    id: stringValue(issue.id),
    frameId: stringValue(issue.frameId),
    submissionRound: finiteNumber(issue.submissionRound),
    title: stringValue(issue.title),
    type: stringValue(issue.type),
    severity: stringValue(issue.severity),
    frameName: stringValue(issue.frameName),
    locationDescription: stringValue(issue.locationDescription),
    description: stringValue(issue.description),
    suggestion: stringValue(issue.suggestion),
    relatedStandardSource: stringValue(issue.relatedStandardSource),
    relatedStandardSection: stringValue(issue.relatedStandardSection),
    i18n: safeIssueI18n(issue.i18n),
    mustFix: booleanValue(issue.mustFix),
    resolutionStatus: stringValue(issue.resolutionStatus),
    annotationSuggestion: safeAnnotation(issueAnnotationForResponse(issue)),
    annotationProvenance: issue.annotationProvenance === DEPARTMENT_ANNOTATION_PROVENANCE
      ? DEPARTMENT_ANNOTATION_PROVENANCE
      : undefined,
    origin: stringValue(issue.origin),
    authorName: stringValue(issue.authorName),
    authorRole: stringValue(issue.authorRole),
    createdAt: stringValue(issue.createdAt),
    excluded: Boolean(issue.excluded)
  };
}

function safeModerationSnapshot(snapshot: IssueModerationSnapshot) {
  return {
    title: stringValue(snapshot.title),
    severity: stringValue(snapshot.severity),
    mustFix: booleanValue(snapshot.mustFix),
    description: stringValue(snapshot.description),
    suggestion: stringValue(snapshot.suggestion),
    annotationSuggestion: safeAnnotation(snapshot.annotationSuggestion),
    excluded: booleanValue(snapshot.excluded)
  };
}

export function safeFinalReviewAnnotation(annotation: FinalReviewAnnotation) {
  return {
    id: stringValue(annotation.id),
    frameId: stringValue(annotation.frameId),
    submissionRound: finiteNumber(annotation.submissionRound),
    kind: stringValue(annotation.kind),
    annotation: safeAnnotation(annotation.annotation),
    comment: stringValue(annotation.comment),
    suggestion: stringValue(annotation.suggestion),
    reviewerName: stringValue(annotation.reviewerName),
    status: stringValue(annotation.status),
    draft: booleanValue(annotation.draft),
    originalKind: stringValue(annotation.originalKind),
    reclassificationReason: stringValue(annotation.reclassificationReason),
    reclassifiedAt: stringValue(annotation.reclassifiedAt),
    createdAt: stringValue(annotation.createdAt),
    updatedAt: stringValue(annotation.updatedAt),
    submittedAt: stringValue(annotation.submittedAt),
    cancelledAt: stringValue(annotation.cancelledAt),
    cancelledReason: stringValue(annotation.cancelledReason),
    cancelledByName: stringValue(annotation.cancelledByName),
    cancelledByRole: stringValue(annotation.cancelledByRole)
  };
}

export function isSubmittedFinalReviewAnnotation(annotation: FinalReviewAnnotation) {
  return annotation.draft === false && validTimestampValue(annotation.submittedAt);
}

function safeDimensionScores(value: unknown) {
  const scores = recordValue(value);
  return Object.fromEntries(dimensionKeys.flatMap((key) => {
    const score = recordValue(scores?.[key]);
    if (!score) return [];
    const deductionItems = Array.isArray(score.deduction_items)
      ? score.deduction_items.filter((item): item is string => typeof item === "string")
      : undefined;
    const localizedDeductions = Array.isArray(score.deduction_items_i18n)
      ? score.deduction_items_i18n
        .map((item) => typeof item === "string" ? item : safeLocalizedText(item))
        .filter((item) => item !== undefined)
      : undefined;
    return [[key, {
      score: finiteNumber(score.score),
      max_score: finiteNumber(score.max_score),
      comment: stringValue(score.comment),
      comment_i18n: safeLocalizedText(score.comment_i18n),
      deduction_items: deductionItems,
      deduction_items_i18n: localizedDeductions
    }]];
  }));
}

function safeIssueI18n(value: unknown) {
  const i18n = recordValue(value);
  if (!i18n) return undefined;
  return {
    title: safeLocalizedText(i18n.title),
    locationDescription: safeLocalizedText(i18n.locationDescription),
    description: safeLocalizedText(i18n.description),
    suggestion: safeLocalizedText(i18n.suggestion),
    relatedStandardSection: safeLocalizedText(i18n.relatedStandardSection)
  };
}

function safeLocalizedText(value: unknown) {
  const localized = recordValue(value);
  if (!localized) return undefined;
  const zh = stringValue(localized.zh);
  const en = stringValue(localized.en);
  return zh === undefined && en === undefined ? undefined : { zh, en };
}

function safeAnnotation(value: unknown) {
  const annotation = recordValue(value);
  if (!annotation || (annotation.type !== "point" && annotation.type !== "rect")) return undefined;
  return {
    id: stringValue(annotation.id),
    issueId: stringValue(annotation.issueId),
    frameId: stringValue(annotation.frameId),
    type: annotation.type,
    xPercent: finiteNumber(annotation.xPercent),
    yPercent: finiteNumber(annotation.yPercent),
    widthPercent: finiteNumber(annotation.widthPercent),
    heightPercent: finiteNumber(annotation.heightPercent),
    comment: stringValue(annotation.comment),
    confidence: finiteNumber(annotation.confidence),
    source: stringValue(annotation.source)
  };
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function finiteNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function booleanValue(value: unknown) {
  return typeof value === "boolean" ? value : undefined;
}

function validTimestampValue(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function claimedReviewer(share: FinalReviewShare, value: unknown) {
  const reviewerName = requiredText(value, "终审人员姓名", 100);
  if (!share.reviewerName || !share.claimedAt) throw conflict("请先认领终审链接");
  if (share.reviewerName !== reviewerName) throw conflict("终审人员姓名与已认领姓名不一致");
  return reviewerName;
}

function assertNoOpenReturn(db: Database, task: ReviewTask) {
  const openReturns = db.reviewReturns.filter((item) => (
    item.taskId === task.id && item.submissionRound === task.submissionRound && item.status === "open"
  ));
  if (openReturns.length > 0) throw conflict("当前版本已有未完成退回");
}

function exactObject(value: unknown, allowedKeys: readonly string[], message: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw badRequest(message);
  const body = value as Record<string, unknown>;
  const unknown = Object.keys(body).filter((key) => !allowedKeys.includes(key));
  if (unknown.length > 0) throw badRequest(`不允许字段：${unknown.join(", ")}`);
  return body;
}

function annotationKind(value: unknown) {
  if (value !== "must_fix" && value !== "supplemental") throw badRequest("终审批注类型不合法");
  return value;
}

function normalizeAnnotation(value: unknown): Annotation {
  const annotation = exactObject(value, ["type", "xPercent", "yPercent", "widthPercent", "heightPercent"], "标注坐标不合法");
  if (annotation.type === "point") {
    const extraRectValue = annotation.widthPercent !== undefined || annotation.heightPercent !== undefined;
    if (extraRectValue) throw badRequest("点标注不能包含矩形尺寸");
    return {
      type: "point",
      xPercent: clampPercent(annotation.xPercent, "xPercent"),
      yPercent: clampPercent(annotation.yPercent, "yPercent"),
      source: "manual"
    };
  }
  if (annotation.type === "rect") {
    const xPercent = clampPercent(annotation.xPercent, "xPercent");
    const yPercent = clampPercent(annotation.yPercent, "yPercent");
    const widthPercent = positiveFinite(annotation.widthPercent, "widthPercent");
    const heightPercent = positiveFinite(annotation.heightPercent, "heightPercent");
    const clampedWidth = Math.min(widthPercent, 100 - xPercent);
    const clampedHeight = Math.min(heightPercent, 100 - yPercent);
    if (clampedWidth <= 0 || clampedHeight <= 0) throw badRequest("矩形标注在画面内必须保留有效面积");
    return {
      type: "rect",
      xPercent,
      yPercent,
      widthPercent: clampedWidth,
      heightPercent: clampedHeight,
      source: "manual"
    };
  }
  throw badRequest("标注类型不合法");
}

function clampPercent(value: unknown, field: string) {
  if (typeof value !== "number" || !Number.isFinite(value)) throw badRequest(`${field} 必须是有限数字`);
  return Math.min(100, Math.max(0, value));
}

function positiveFinite(value: unknown, field: string) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw badRequest(`${field} 必须是正的有限数字`);
  return value;
}

function requiredText(value: unknown, field: string, maxLength: number) {
  if (typeof value !== "string" || !value.trim()) throw badRequest(`${field}不能为空`);
  const text = value.trim();
  if (text.length > maxLength) throw badRequest(`${field}不能超过 ${maxLength} 字`);
  return text;
}

function optionalText(value: unknown, field: string, maxLength: number) {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw badRequest(`${field}不合法`);
  const text = value.trim();
  if (text.length > maxLength) throw badRequest(`${field}不能超过 ${maxLength} 字`);
  return text || undefined;
}

function sevenDaysAfter(value: string) {
  return new Date(Date.parse(value) + sevenDaysMs).toISOString();
}

function invalidLink() {
  return new FinalReviewRequestError("终审链接无效", 404);
}

function badRequest(message: string) {
  return new FinalReviewRequestError(message, 400);
}

function conflict(message: string, persistMutation = false) {
  return new FinalReviewRequestError(message, 409, undefined, {}, persistMutation);
}
