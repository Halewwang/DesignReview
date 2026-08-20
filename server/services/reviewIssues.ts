import type { Annotation, IssueModeration, ReviewIssue } from "../types.js";
import { DEPARTMENT_ANNOTATION_PROVENANCE, type AnnotationProvenance } from "../../src/shared/reviewContracts.js";

export type EffectiveReviewIssue = ReviewIssue & {
  origin: "ai" | "department" | "operation" | "final";
  excluded: boolean;
  annotationProvenance?: AnnotationProvenance;
};

export type DepartmentIssueInput = {
  submissionRound: number;
  reason: string;
  frameId?: string;
  title: string;
  type: ReviewIssue["type"];
  severity: ReviewIssue["severity"];
  description: string;
  suggestion: string;
  mustFix: boolean;
  annotationSuggestion?: Annotation;
};

export type IssueModerationInput = {
  submissionRound: number;
  action: IssueModeration["action"];
  reason: string;
  changes?: Partial<Pick<ReviewIssue, "title" | "severity" | "mustFix" | "description" | "suggestion" | "annotationSuggestion">>;
};

const issueTypes: ReviewIssue["type"][] = ["品牌一致性", "排版规范", "电商表达", "交付规范", "设计系统纪律"];
const severities: ReviewIssue["severity"][] = ["严重", "中等", "轻微", "建议"];
const moderationActions: IssueModeration["action"][] = ["exclude", "restore", "update"];
const editableIssueFields = ["title", "severity", "mustFix", "description", "suggestion", "annotationSuggestion"] as const;

export class ReviewIssueRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export function resolveEffectiveIssues(baseIssues: ReviewIssue[], moderations: IssueModeration[]): EffectiveReviewIssue[] {
  const orderedModerations = moderations
    .map((moderation, index) => ({ moderation, index }))
    .sort((left, right) => {
      const timeDifference = moderationTime(left.moderation.createdAt) - moderationTime(right.moderation.createdAt);
      return timeDifference || left.index - right.index;
    })
    .map(({ moderation }) => moderation);

  return baseIssues.map((baseIssue) => {
    const submissionRound = issueSubmissionRound(baseIssue);
    const { annotationProvenance: _annotationProvenance, ...clonedBaseIssue } = cloneIssue(baseIssue) as ReviewIssue & { annotationProvenance?: unknown };
    const effective: EffectiveReviewIssue = {
      ...clonedBaseIssue,
      submissionRound,
      origin: baseIssue.origin ?? "ai",
      excluded: false
    };
    for (const moderation of orderedModerations) {
      if (
        moderation.taskId !== baseIssue.taskId ||
        moderation.issueId !== baseIssue.id ||
        moderation.submissionRound !== submissionRound
      ) continue;
      if (moderation.action === "exclude") effective.excluded = true;
      if (moderation.action === "restore") effective.excluded = false;
      if (moderation.action === "update") {
        applyApprovedChanges(effective, moderation.after);
        if (Object.prototype.hasOwnProperty.call(moderation.after, "annotationSuggestion")) {
          effective.annotationProvenance = DEPARTMENT_ANNOTATION_PROVENANCE;
        }
      }
    }
    return effective;
  });
}

export function activeEffectiveIssues(baseIssues: ReviewIssue[], moderations: IssueModeration[]) {
  return resolveEffectiveIssues(baseIssues, moderations).filter((issue) => !issue.excluded);
}

export function assertCanSubmitDepartmentReview(
  baseIssues: ReviewIssue[],
  moderations: IssueModeration[],
  taskId: string,
  submissionRound: number
) {
  assertNoActiveMustFixIssues(baseIssues, moderations, taskId, submissionRound, "运营审核");
}

export function assertCanSubmitOperationsReview(
  baseIssues: ReviewIssue[],
  moderations: IssueModeration[],
  taskId: string,
  submissionRound: number
) {
  assertNoActiveMustFixIssues(baseIssues, moderations, taskId, submissionRound, "终审");
}

function assertNoActiveMustFixIssues(
  baseIssues: ReviewIssue[],
  moderations: IssueModeration[],
  taskId: string,
  submissionRound: number,
  targetStage: string
) {
  const currentIssues = baseIssues.filter((issue) => (
    issue.taskId === taskId && issueSubmissionRound(issue) === submissionRound
  ));
  if (activeEffectiveIssues(currentIssues, moderations).some((issue) => issue.mustFix)) {
    throw new ReviewIssueRequestError(`仍有有效的必须修改问题，不能提交${targetStage}`, 409);
  }
}

export function issueSubmissionRound(issue: { submissionRound?: unknown }) {
  return Number.isSafeInteger(issue.submissionRound) && Number(issue.submissionRound) > 0
    ? Number(issue.submissionRound)
    : 1;
}

export function parseDepartmentIssueInput(value: unknown): DepartmentIssueInput {
  const body = objectValue(value, "新增问题参数不合法");
  assertExactKeys(body, [
    "submissionRound", "reason", "frameId", "title", "type", "severity", "description", "suggestion", "mustFix", "annotationSuggestion"
  ]);
  const type = body.type;
  if (!issueTypes.includes(type as ReviewIssue["type"])) throw badRequest("问题类型不合法");
  const frameId = body.frameId === undefined ? undefined : boundedRequiredString(body.frameId, "frameId", 200);
  return {
    submissionRound: positiveRound(body.submissionRound),
    reason: moderationReason(body.reason),
    frameId,
    title: boundedString(body.title, "标题", 120),
    type: type as ReviewIssue["type"],
    severity: severity(body.severity),
    description: boundedString(body.description, "说明", 2000),
    suggestion: boundedString(body.suggestion, "建议", 2000),
    mustFix: strictBoolean(body.mustFix),
    annotationSuggestion: body.annotationSuggestion === undefined ? undefined : normalizeAnnotation(body.annotationSuggestion)
  };
}

export function parseIssueModerationInput(value: unknown): IssueModerationInput {
  const body = objectValue(value, "问题调整参数不合法");
  assertExactKeys(body, ["submissionRound", "action", "reason", "changes"]);
  if (!moderationActions.includes(body.action as IssueModeration["action"])) throw badRequest("问题调整 action 不合法");
  const action = body.action as IssueModeration["action"];
  const parsed: IssueModerationInput = {
    submissionRound: positiveRound(body.submissionRound),
    action,
    reason: moderationReason(body.reason)
  };
  if (action !== "update") {
    if (body.changes !== undefined) throw badRequest("exclude/restore 不允许 changes");
    return parsed;
  }
  const changes = objectValue(body.changes, "update 必须提供 changes");
  assertExactKeys(changes, [...editableIssueFields]);
  if (Object.keys(changes).length === 0) throw badRequest("update 必须至少修改一个批准字段");
  parsed.changes = parseApprovedChanges(changes);
  return parsed;
}

export function snapshotApprovedFields(issue: ReviewIssue, fields: readonly string[]) {
  const snapshot: Partial<ReviewIssue> = {};
  for (const field of editableIssueFields) {
    if (!fields.includes(field)) continue;
    const value = issue[field];
    if (value !== undefined) (snapshot as Record<string, unknown>)[field] = cloneValue(value);
  }
  return snapshot;
}

function parseApprovedChanges(changes: Record<string, unknown>): NonNullable<IssueModerationInput["changes"]> {
  const parsed: NonNullable<IssueModerationInput["changes"]> = {};
  if ("title" in changes) parsed.title = boundedString(changes.title, "标题", 120);
  if ("severity" in changes) parsed.severity = severity(changes.severity);
  if ("mustFix" in changes) parsed.mustFix = strictBoolean(changes.mustFix);
  if ("description" in changes) parsed.description = boundedString(changes.description, "说明", 2000);
  if ("suggestion" in changes) parsed.suggestion = boundedString(changes.suggestion, "建议", 2000);
  if ("annotationSuggestion" in changes) parsed.annotationSuggestion = normalizeAnnotation(changes.annotationSuggestion);
  return parsed;
}

function applyApprovedChanges(issue: EffectiveReviewIssue, changes: Partial<ReviewIssue>) {
  for (const field of editableIssueFields) {
    const value = changes[field];
    if (value === undefined) continue;
    (issue as unknown as Record<string, unknown>)[field] = cloneValue(value);
  }
}

function cloneIssue(issue: ReviewIssue): ReviewIssue {
  return cloneValue(issue);
}

function cloneValue<T>(value: T): T {
  return value === undefined ? value : structuredClone(value);
}

function moderationTime(value: string) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeAnnotation(value: unknown): Annotation {
  const annotation = objectValue(value, "标注坐标不合法");
  if (annotation.type === "point") {
    assertExactKeys(annotation, ["type", "xPercent", "yPercent"]);
    return {
      type: "point",
      xPercent: clampPercent(annotation.xPercent, "xPercent"),
      yPercent: clampPercent(annotation.yPercent, "yPercent"),
      source: "manual"
    };
  }
  if (annotation.type === "rect") {
    assertExactKeys(annotation, ["type", "xPercent", "yPercent", "widthPercent", "heightPercent"]);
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

function objectValue(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw badRequest(message);
  return value as Record<string, unknown>;
}

function assertExactKeys(value: Record<string, unknown>, allowed: readonly string[]) {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) throw badRequest(`不允许字段：${unknown.join(", ")}`);
}

function positiveRound(value: unknown) {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) throw badRequest("submissionRound 必须是正的安全整数");
  return Number(value);
}

function moderationReason(value: unknown) {
  const reason = typeof value === "string" ? value.trim() : "";
  if (!reason || reason.length > 500) throw badRequest("调整原因长度必须为 1–500 个字符");
  return reason;
}

function boundedString(value: unknown, label: string, max: number) {
  if (typeof value !== "string" || value.length > max) throw badRequest(`${label}最多 ${max} 个字符`);
  return value;
}

function boundedRequiredString(value: unknown, label: string, max: number) {
  const stringValue = boundedString(value, label, max).trim();
  if (!stringValue) throw badRequest(`${label}不能为空`);
  return stringValue;
}

function severity(value: unknown): ReviewIssue["severity"] {
  if (!severities.includes(value as ReviewIssue["severity"])) throw badRequest("severity 不合法");
  return value as ReviewIssue["severity"];
}

function strictBoolean(value: unknown) {
  if (typeof value !== "boolean") throw badRequest("mustFix 必须是布尔值");
  return value;
}

function clampPercent(value: unknown, label: string) {
  if (typeof value !== "number" || !Number.isFinite(value)) throw badRequest(`${label} 必须是有限数值`);
  return Math.max(0, Math.min(100, value));
}

function positiveFinite(value: unknown, label: string) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw badRequest(`${label} 必须是有限正数`);
  return Math.min(100, value);
}

function badRequest(message: string) {
  return new ReviewIssueRequestError(message, 400);
}
