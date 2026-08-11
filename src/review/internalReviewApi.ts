import type { WorkflowAction } from "../../server/types";

export type InternalReviewRequestOptions = {
  method?: string;
  body?: unknown;
};

export type InternalReviewRequest = (path: string, options?: InternalReviewRequestOptions) => Promise<unknown>;

export type ManualAnnotationInput = {
  type: "point" | "rect";
  xPercent: number;
  yPercent: number;
  widthPercent?: number;
  heightPercent?: number;
};

export type DepartmentIssueInput = {
  title: string;
  type: "品牌一致性" | "排版规范" | "电商表达" | "交付规范" | "设计系统纪律";
  severity: "严重" | "中等" | "轻微" | "建议";
  description: string;
  suggestion: string;
  mustFix: boolean;
  reason: string;
  frameId?: string;
  annotationSuggestion?: ManualAnnotationInput;
};

export type IssueModerationInput = {
  action: "exclude" | "restore" | "update";
  reason: string;
  changes?: Partial<Pick<DepartmentIssueInput, "title" | "severity" | "description" | "suggestion" | "mustFix" | "annotationSuggestion">>;
};

export type OperationReviewInput = {
  focus: string;
  comment: string;
};

export type ShareStatus = "active" | "paused" | "approved" | "revision_requested" | "revoked" | "expired";

export type InternalFinalShare = {
  id: string;
  publicId: string;
  submissionRound: number;
  status: ShareStatus;
  reviewerName?: string;
  createdAt: string;
  expiresAt: string;
  firstOpenedAt?: string;
  claimedAt?: string;
  lastActionAt?: string;
  completedAt?: string;
  outcome?: "approved" | "revision_requested";
};

export type InternalFinalShareResponse = {
  share: InternalFinalShare;
  relativeUrl?: string;
};

export type InternalReviewActions = ReturnType<typeof createInternalReviewActions>;

export function createInternalReviewActions(
  taskId: string,
  submissionRound: number,
  request: InternalReviewRequest
) {
  const taskPath = `/api/reviews/${encodeURIComponent(taskId)}`;
  return {
    addDepartmentIssue: (input: DepartmentIssueInput) => request(`${taskPath}/department-issues`, {
      method: "POST",
      body: { ...input, submissionRound }
    }),
    moderateIssue: (issueId: string, input: IssueModerationInput) => request(`${taskPath}/issues/${encodeURIComponent(issueId)}/moderations`, {
      method: "POST",
      body: { submissionRound, ...input }
    }),
    appendOperationReview: (input: OperationReviewInput) => request(`${taskPath}/operation-review`, {
      method: "POST",
      body: { submissionRound, focus: input.focus, comment: input.comment }
    }),
    workflowAction: (action: WorkflowAction, reason?: string) => request(`${taskPath}/workflow-actions`, {
      method: "POST",
      body: reason === undefined
        ? { action, submissionRound }
        : { action, submissionRound, reason }
    }),
    getFinalShare: () => request(`${taskPath}/final-share?submissionRound=${submissionRound}`) as Promise<InternalFinalShareResponse>,
    regenerateFinalShare: () => request(`${taskPath}/final-share/regenerate`, {
      method: "POST",
      body: { submissionRound }
    }) as Promise<InternalFinalShareResponse>,
    revokeFinalShare: (reason?: string) => request(`${taskPath}/final-share/revoke`, {
      method: "POST",
      body: reason ? { submissionRound, reason } : { submissionRound }
    }),
    renewFinalShare: (reason: string) => request(`${taskPath}/final-share/renew`, {
      method: "POST",
      body: { submissionRound, reason }
    }) as Promise<InternalFinalShareResponse>
  };
}
