import type { Database } from "../db.js";
import type { ReviewFrame, ReviewIssue, ReviewJob, ReviewSession, ReviewTask } from "../types.js";
import { issueSubmissionRound, resolveEffectiveIssues } from "./reviewIssues.js";
import { assertTaskViewPermission, canViewTask, normalizeAiOnlyStatus } from "./workflow.js";
import { isSubmittedFinalReviewAnnotation, issueAnnotationForResponse, safeFinalReviewAnnotation } from "./finalReviewShare.js";

export type ReviewSnapshot = Readonly<{
  database: Database;
  readAt: string;
  sourceUpdatedAt?: string;
}>;

export type ReviewListItem = ReviewTask & {
  frameCount: number;
  issueCount: number;
  mustFixCount: number;
};

export type ReviewDetailCore = Record<string, unknown> & { task: ReviewTask };

export function createReviewSnapshot(database: Database, readAt = new Date().toISOString()): ReviewSnapshot {
  return Object.freeze({
    database,
    readAt,
    sourceUpdatedAt: latestDatabaseUpdate(database)
  });
}

export function projectDashboard(snapshot: ReviewSnapshot, session: ReviewSession): ReviewListItem[] {
  const db = snapshot.database;
  return db.tasks
    .filter((task) => task.status !== "recycled" && canViewTask(session.role, task, session.userId || session.name, session.trusted === true))
    .map((task) => {
      const activeIssues = effectiveIssuesForTask(db, task)
        .filter((issue) => issue.submissionRound === task.submissionRound && !issue.excluded);
      return {
        ...projectTaskForBrowser(task),
        frameCount: db.frames.filter((frame) => frame.taskId === task.id && frame.submissionRound === task.submissionRound).length,
        issueCount: activeIssues.length,
        mustFixCount: activeIssues.filter((issue) => issue.mustFix).length
      };
    });
}

export function projectDetail(snapshot: ReviewSnapshot, session: ReviewSession, taskId: string, round?: number): ReviewDetailCore {
  const db = snapshot.database;
  const task = db.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error("任务不存在");
  assertTaskViewPermission(session.role, task, session.userId || session.name, session.trusted === true);
  const baseIssues = baseIssuesForTask(db, task);
  const effectiveIssues = effectiveIssuesForTask(db, task);
  const rounds = reviewRounds(db, task);
  const detailRound = round ?? task.submissionRound;
  const activeRoundIssues = effectiveIssues.filter((issue) => issue.submissionRound === detailRound && !issue.excluded);
  return {
    task: projectTaskForBrowser(task, true),
    submissions: db.submissions.filter((submission) => submission.taskId === task.id).sort((left, right) => left.submissionRound - right.submissionRound),
    frames: db.frames
      .filter((frame) => frame.taskId === task.id && frame.submissionRound === detailRound)
      .sort((left, right) => left.sortOrder - right.sortOrder)
      .map((frame) => safeFrameForResponse(frame, task)),
    results: db.results.filter((result) => result.taskId === task.id),
    baseIssues,
    effectiveIssues,
    issues: effectiveIssues.filter((issue) => !issue.excluded),
    issueModerations: taskIssueModerations(db, task.id),
    issueCount: activeRoundIssues.length,
    mustFixCount: activeRoundIssues.filter((issue) => issue.mustFix).length,
    operationReviews: db.operationReviews.filter((review) => review.taskId === task.id).map((review) => ({ ...review, submissionRound: review.submissionRound ?? task.submissionRound ?? 1 })),
    reviewReturns: db.reviewReturns.filter((reviewReturn) => reviewReturn.taskId === task.id),
    finalReviewShares: db.finalReviewShares.filter((share) => share.taskId === task.id),
    finalReviewAnnotations: db.finalReviewAnnotations
      .filter((annotation) => (
        annotation.taskId === task.id &&
        annotation.submissionRound === detailRound &&
        (annotation.status === "cancelled" || isSubmittedFinalReviewAnnotation(annotation))
      ))
      .map(safeFinalReviewAnnotation),
    directorDecisions: db.directorDecisions.filter((decision) => decision.taskId === task.id).map((decision) => ({ ...decision, submissionRound: decision.submissionRound ?? task.submissionRound ?? 1 })),
    rounds,
    logs: db.logs.filter((item) => item.taskId === task.id),
    job: safeReviewJob(latestReviewJob(db.jobs.filter((job) => job.taskId === task.id && job.submissionRound === task.submissionRound)))
  };
}

export function reviewSnapshotRounds(snapshot: ReviewSnapshot, task: ReviewTask) {
  return reviewRounds(snapshot.database, task);
}

function latestDatabaseUpdate(database: Database) {
  const values = [...database.tasks.map((item) => item.updatedAt), ...database.jobs.map((item) => item.updatedAt)]
    .filter((value) => typeof value === "string" && Number.isFinite(Date.parse(value)))
    .sort();
  return values.at(-1);
}

export function projectTaskForBrowser(task: ReviewTask, includeHistoricalFileName = false): ReviewTask {
  const { figmaUrl: _figmaUrl, figmaFileKey: _figmaFileKey, figmaFileName, ...safe } = task;
  return {
    ...safe,
    ...(includeHistoricalFileName && typeof figmaFileName === "string" ? { figmaFileName } : {}),
    status: normalizeAiOnlyStatus(task.status, task.aiTotalScore)
  };
}

function safeFrameForResponse(frame: ReviewFrame, task: ReviewTask): Omit<ReviewFrame, "figmaNodeId"> {
  const { figmaNodeId: _figmaNodeId, thumbnailUrl, exportedImageUrl, ...safe } = structuredClone(frame);
  const historicalFigma = task.source === "figma";
  return {
    ...safe,
    ...(!historicalFigma && safeExternalUrl(thumbnailUrl) ? { thumbnailUrl } : {}),
    ...(!historicalFigma && safeExternalUrl(exportedImageUrl) ? { exportedImageUrl } : {})
  };
}

function safeExternalUrl(value: unknown): value is string {
  return typeof value === "string" && /^https:\/\//i.test(value);
}

function reviewRounds(db: Database, task: ReviewTask) {
  return Array.from(new Set([
    task.submissionRound,
    ...db.submissions.filter((submission) => submission.taskId === task.id).map((submission) => submission.submissionRound),
    ...db.frames.filter((frame) => frame.taskId === task.id).map((frame) => frame.submissionRound),
    ...db.results.filter((result) => result.taskId === task.id).map((result) => result.submissionRound)
  ])).filter(Boolean).sort((left, right) => left - right);
}

function baseIssuesForTask(db: Database, task: ReviewTask) {
  return db.issues
    .filter((issue) => issue.taskId === task.id)
    .map((issue) => normalizeAnnotationForResponse({
      ...structuredClone(issue),
      submissionRound: issueSubmissionRound(issue),
      origin: issue.origin ?? "ai" as const
    }));
}

function taskIssueModerations(db: Database, taskId: string) {
  return db.issueModerations
    .filter((moderation) => moderation.taskId === taskId)
    .map((moderation, index) => ({ moderation, index }))
    .sort((left, right) => {
      const leftTime = Date.parse(left.moderation.createdAt);
      const rightTime = Date.parse(right.moderation.createdAt);
      const difference = (Number.isFinite(leftTime) ? leftTime : 0) - (Number.isFinite(rightTime) ? rightTime : 0);
      return difference || left.index - right.index;
    })
    .map(({ moderation }) => structuredClone(moderation));
}

function effectiveIssuesForTask(db: Database, task: ReviewTask) {
  return resolveEffectiveIssues(baseIssuesForTask(db, task).map(legacyIssueDisplayBaseline), taskIssueModerations(db, task.id));
}

function legacyIssueDisplayBaseline(issue: ReviewIssue) {
  const issueWithRound = { ...issue, submissionRound: issueSubmissionRound(issue) };
  if (issueWithRound.origin !== "ai") return issueWithRound;
  if (issue.relatedStandardSection === "Design Principles" && issue.locationDescription?.includes("主视觉右侧卖点区域")) {
    return normalizeAnnotationForResponse({
      ...issueWithRound,
      locationDescription: "左侧促销文案与核心卖点区域",
      annotationSuggestion: {
        type: "rect" as const,
        xPercent: 7,
        yPercent: 28,
        widthPercent: 36,
        heightPercent: 30,
        confidence: 0.8,
        source: "migrated" as const
      }
    });
  }
  return normalizeAnnotationForResponse(issueWithRound);
}

const OM03_UPLOAD_FRAME_NAME = "iwEcAqNqcGcDAQTRM6wF0RStBrABj6hVj31bTgnPcqKdlGkAB9IP2gviCAAJomltCgAL0gBZbx8.jpg";
const OM03_TEXT_MODULE_ANNOTATION: NonNullable<ReviewIssue["annotationSuggestion"]> = {
  type: "rect",
  xPercent: 7.14,
  yPercent: 21.97,
  widthPercent: 42.15,
  heightPercent: 10.85,
  confidence: 0.95,
  source: "manual"
};

function normalizeAnnotationForResponse<T extends Partial<ReviewIssue> & { annotationSuggestion?: ReviewIssue["annotationSuggestion"] }>(issue: T): T {
  const { annotationProvenance: _annotationProvenance, ...sanitizedIssue } = issue as T & { annotationProvenance?: unknown };
  const cleanIssue = sanitizedIssue as T;
  if (cleanIssue.origin && cleanIssue.origin !== "ai") return cleanIssue;
  const annotation = cleanIssue.annotationSuggestion;
  if (!annotation) return cleanIssue;
  let normalizedIssue = cleanIssue;
  if (annotation.source !== "manual" && isGenericPlaceholderAnnotation(annotation)) {
    const preciseAnnotation = preciseAnnotationForKnownSeedIssue(cleanIssue);
    if (preciseAnnotation) normalizedIssue = { ...cleanIssue, annotationSuggestion: preciseAnnotation } as T;
    else {
      const { annotationSuggestion: _annotationSuggestion, ...rest } = cleanIssue;
      normalizedIssue = rest as T;
    }
  }
  if (issueAnnotationForResponse(normalizedIssue as ReviewIssue)) return normalizedIssue;
  const { annotationSuggestion: _annotationSuggestion, ...rest } = normalizedIssue;
  return rest as T;
}

function preciseAnnotationForKnownSeedIssue(issue: Partial<ReviewIssue>) {
  if (
    issue.frameName === OM03_UPLOAD_FRAME_NAME &&
    issue.title === "卖点层级与产品证明信息需要加强" &&
    issue.relatedStandardSection === "Amazon PDP / A+ Content Rules"
  ) return OM03_TEXT_MODULE_ANNOTATION;
  return undefined;
}

function isGenericPlaceholderAnnotation(annotation: NonNullable<ReviewIssue["annotationSuggestion"]>) {
  return (
    approximately(annotation.xPercent, 7) &&
    approximately(annotation.yPercent, 28) &&
    approximately(annotation.widthPercent ?? 0, 36) &&
    approximately(annotation.heightPercent ?? 0, 30) &&
    (annotation.confidence ?? 0) <= 0.8
  );
}

function approximately(value: number, expected: number) {
  return Math.abs(value - expected) < 0.001;
}

function latestReviewJob(jobs: ReviewJob[]) {
  return jobs.reduce<ReviewJob | undefined>((latest, job) => (
    !latest || Date.parse(job.createdAt) >= Date.parse(latest.createdAt) ? job : latest
  ), undefined);
}

function safeReviewJob(job: ReviewJob | undefined) {
  if (!job) return undefined;
  const { publicationToken: _publicationToken, requestKey: _requestKey, requestFingerprint: _requestFingerprint, ...safe } = job;
  return safe;
}
