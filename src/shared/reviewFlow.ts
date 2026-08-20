import type { ClientRole, ReviewStatus } from "./reviewContracts.js";

export type ReviewFlowStatus = ReviewStatus;

export type ReviewFlowTask = {
  status?: string;
  submitterName?: string;
  submitterId?: string;
  aiTotalScore?: number;
};

export type ReviewFlowUser = {
  currentUserId?: string;
  currentUserName?: string;
};

export type ReviewTimelineStageKey = "design_submission" | "ai_review" | "department_review" | "operation_review" | "final_review" | "archived";

export const reviewTimelineLabelKeys: Record<ReviewTimelineStageKey, string> = {
  design_submission: "Design submission",
  ai_review: "AI pre-review",
  department_review: "Department review",
  operation_review: "Operations review",
  final_review: "Final review",
  archived: "Archived"
};

export function reviewRoundNavigation<TFilters extends { frameName?: string }>(selectedRound: number | "latest", issueFilters: TFilters) {
  return {
    selectedRound,
    activeFrameId: "",
    activeIssueId: "",
    issueFilters: { ...issueFilters, frameName: "" }
  };
}

export function filterReviewFramesByRound<TFrame extends { submissionRound?: number }>(frames: TFrame[], selectedRound: number) {
  return frames.filter((frame) => (frame.submissionRound ?? 1) === selectedRound);
}

export function canManageReviewTask({
  role,
  ownsTask,
  selectedRound,
  submissionRound
}: {
  role: ClientRole;
  ownsTask: boolean;
  selectedRound: number;
  submissionRound: number;
}) {
  return role === "设计师" && ownsTask && selectedRound === submissionRound;
}
export type ReviewTimelineStageState = "complete" | "active" | "idle" | "blocked";

export type ReviewTimelineStage = {
  key: ReviewTimelineStageKey;
  state: ReviewTimelineStageState;
  stateLabelKey?: "Waiting for resubmission" | "Queued" | "In progress";
};

export type ReviewTimelineContext = {
  hasCurrentResult?: boolean;
  jobStatus?: string;
  jobStage?: string;
};

export type ReviewAppView = "dashboard" | "new" | "detail" | "vis" | "settings" | "recycle-bin";

export type ReviewNavigationState = {
  view: ReviewAppView;
  activeTaskId: string | null;
};

export type ReviewRoundRecord = {
  submissionRound?: number;
};

export type OperationReviewDraft = {
  focus: string;
  comment: string;
};

const issueSeverityRank: Record<string, number> = { 严重: 0, 中等: 1, 轻微: 2, 建议: 3 };

const actionStatuses = new Set(["draft", "figma_reading", "frame_selection", "figma_read_failed", "ai_review_failed"]);
const liveReviewStatuses = new Set(["ai_reviewing", "resubmitted", "department_review", "operation_review", "final_review"]);
const referenceStatuses = new Set(["approved", "archived", "withdrawn", "voided"]);
const reviewViews = new Set<ReviewAppView>(["dashboard", "new", "detail", "vis", "settings", "recycle-bin"]);

export function canAccessRecycleBin(role: ClientRole) {
  return role === "设计师" || role === "部门负责人" || role === "管理员";
}

export function mobileBackTarget(view: ReviewAppView): ReviewAppView | null {
  return view === "dashboard" ? null : "dashboard";
}

export function dashboardCommandCenter<T extends ReviewFlowTask>(
  tasks: T[],
  currentUser: ReviewFlowUser,
  role: ClientRole = "设计师"
) {
  const normalTasks = tasks.filter((task) => task.status !== "recycled");
  const primaryAction = normalTasks.filter((task) => {
    if (role === "部门负责人") return task.status === "department_review";
    if (role === "运营") return task.status === "operation_review";
    if (role === "管理员") return false;
    if (!isCurrentUserTask(task, currentUser)) return false;
    return task.status === "needs_revision" || task.status === "final_review" || actionStatuses.has(task.status ?? "");
  });
  const liveReview = normalTasks.filter((task) => liveReviewStatuses.has(task.status ?? ""));
  const revisionRisk = role === "设计师"
    ? normalTasks.filter((task) => task.status === "needs_revision" && !isCurrentUserTask(task, currentUser))
    : [];
  const reference = normalTasks.filter((task) => referenceStatuses.has(task.status ?? ""));
  const scoredTasks = normalTasks.filter((task) => typeof task.aiTotalScore === "number");
  const averageScore = Math.round(scoredTasks.reduce((sum, task) => sum + Number(task.aiTotalScore), 0) / Math.max(1, scoredTasks.length));

  return {
    primaryAction,
    liveReview,
    revisionRisk,
    reference,
    metrics: {
      total: normalTasks.length,
      primaryAction: primaryAction.length,
      liveReview: liveReview.length,
      revisionRisk: revisionRisk.length,
      approved: normalTasks.filter((task) => task.status === "approved").length,
      exceptions: normalTasks.filter((task) => task.status === "figma_read_failed" || task.status === "ai_review_failed").length,
      averageScore: Number.isFinite(averageScore) ? averageScore : 0
    }
  };
}

export function reviewTimeline(status: ReviewFlowStatus | string, context: ReviewTimelineContext = {}): ReviewTimelineStage[] {
  const activeIndex = timelineActiveIndex(status);
  return timelineKeys.map((key, index) => {
    if (status === "needs_revision" && context.hasCurrentResult) {
      if (key === "design_submission") return { key, state: "active", stateLabelKey: "Waiting for resubmission" };
      if (key === "ai_review") return { key, state: "complete" };
    }
    const stage: ReviewTimelineStage = {
      key,
      state: timelineStageState(status, activeIndex, index)
    };
    if (key === "ai_review" && stage.state === "active" && ["ai_reviewing", "resubmitted"].includes(status)) {
      const queued = context.jobStatus === "queued" || context.jobStage === "queued" || !context.jobStatus;
      stage.stateLabelKey = queued ? "Queued" : "In progress";
    }
    return stage;
  });
}

export function isCurrentUserTask(task: ReviewFlowTask, currentUser: ReviewFlowUser) {
  const taskUserId = normalize(task.submitterId);
  const taskUserName = normalize(task.submitterName);
  return Boolean(
    (currentUser.currentUserId && taskUserId === normalize(currentUser.currentUserId)) ||
    (currentUser.currentUserName && taskUserName === normalize(currentUser.currentUserName))
  );
}

export function normalizeStoredReviewNavigation(value: unknown, role?: ClientRole): ReviewNavigationState {
  const input = value && typeof value === "object" ? value as Partial<ReviewNavigationState> : {};
  const activeTaskId = typeof input.activeTaskId === "string" && input.activeTaskId.trim() ? input.activeTaskId.trim() : null;
  const legacyFrameView = (input as { view?: unknown }).view === "frames";
  const view = legacyFrameView && activeTaskId
    ? "detail"
    : reviewViews.has(input.view as ReviewAppView) ? input.view as ReviewAppView : "dashboard";
  if (role && role !== "设计师" && view === "new") return { view: "dashboard", activeTaskId: null };
  if (role && view === "recycle-bin" && !canAccessRecycleBin(role)) return { view: "dashboard", activeTaskId: null };
  if (view === "detail" && !activeTaskId) return { view: "dashboard", activeTaskId: null };
  return {
    view,
    activeTaskId: view === "detail" ? activeTaskId : null
  };
}

export function reviewUiPermissions(role: ClientRole) {
  const isAdministrator = role === "管理员";
  return {
    canMutateVis: isAdministrator,
    canMutateSettings: isAdministrator
  };
}

export function selectReviewRoundData<TResult extends ReviewRoundRecord, TIssue extends ReviewRoundRecord>({
  selectedRound,
  taskSubmissionRound,
  availableRounds = [],
  results,
  issues
}: {
  selectedRound: number | "latest";
  taskSubmissionRound?: number;
  availableRounds?: number[];
  results: TResult[];
  issues: TIssue[];
}) {
  const fallbackRound = taskSubmissionRound ?? 1;
  const rounds = Array.from(
    new Set([
      fallbackRound,
      ...availableRounds,
      ...results.map((result) => result.submissionRound ?? fallbackRound),
      ...issues.map((issue) => issue.submissionRound ?? fallbackRound)
    ])
  ).filter((round) => Number.isFinite(round)).sort((a, b) => a - b);
  const currentRound = selectedRound === "latest" ? rounds.at(-1) ?? fallbackRound : selectedRound;
  return {
    rounds,
    currentRound,
    result: results.filter((result) => (result.submissionRound ?? fallbackRound) === currentRound).at(-1),
    issues: issues.filter((issue) => (issue.submissionRound ?? fallbackRound) === currentRound)
  };
}

export function sortIssuesByPriority<T extends { severity?: string; mustFix?: boolean }>(issues: T[]): T[] {
  return issues
    .map((issue, index) => ({ issue, index }))
    .sort((a, b) => Number(Boolean(b.issue.mustFix)) - Number(Boolean(a.issue.mustFix))
      || (issueSeverityRank[a.issue.severity ?? ""] ?? 9) - (issueSeverityRank[b.issue.severity ?? ""] ?? 9)
      || a.index - b.index)
    .map(({ issue }) => issue);
}

export function resolveIssueFrameId(
  issue: { frameName?: string },
  frames: Array<{ id: string; frameName: string }>
) {
  return frames.find((frame) => frame.frameName === issue.frameName)?.id;
}

export function locateReviewIssue({
  issue,
  frames,
  activeFrameId,
  onIssueChange,
  onFrameChange,
  requestFrame,
  findAnnotation
}: {
  issue: { id: string; frameName?: string };
  frames: Array<{ id: string; frameName: string }>;
  activeFrameId?: string;
  onIssueChange: (issueId: string) => void;
  onFrameChange: (frameId: string) => void;
  requestFrame: (callback: () => void) => void;
  findAnnotation: (issueId: string) => Pick<HTMLElement, "focus" | "scrollIntoView"> | null | undefined;
}) {
  onIssueChange(issue.id);
  const issueFrameId = resolveIssueFrameId(issue, frames);
  if (issueFrameId && issueFrameId !== activeFrameId) onFrameChange(issueFrameId);
  requestFrame(() => {
    const annotation = findAnnotation(issue.id);
    annotation?.focus({ preventScroll: true });
    annotation?.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
  });
}

export async function submitOperationReviewDraft({
  draft,
  submissionRound,
  post,
  reload,
  onDraftChange,
  onError,
  onBusyChange,
  messages
}: {
  draft: OperationReviewDraft;
  submissionRound: number;
  post: (payload: OperationReviewDraft & { submissionRound: number }) => Promise<void>;
  reload: () => void;
  onDraftChange: (draft: OperationReviewDraft) => void;
  onError: (message: string) => void;
  onBusyChange: (busy: boolean) => void;
  messages: { emptyComment: string; failed: string };
}) {
  const payload = {
    submissionRound,
    focus: draft.focus.trim(),
    comment: draft.comment.trim()
  };
  if (!payload.comment) {
    onError(messages.emptyComment);
    return;
  }
  onError("");
  onBusyChange(true);
  try {
    await post(payload);
    onDraftChange({ focus: "", comment: "" });
    reload();
  } catch (error) {
    onError(error instanceof Error ? error.message : messages.failed);
  } finally {
    onBusyChange(false);
  }
}

const timelineKeys: ReviewTimelineStageKey[] = ["design_submission", "ai_review", "department_review", "operation_review", "final_review", "archived"];

function timelineActiveIndex(status: string) {
  if (["draft", "frame_selection", "figma_reading", "figma_read_failed", "needs_revision"].includes(status)) return 0;
  if (["ai_reviewing", "resubmitted", "ai_review_failed"].includes(status)) return 1;
  if (status === "department_review") return 2;
  if (status === "operation_review") return 3;
  if (status === "final_review") return 4;
  if (["approved", "archived", "withdrawn", "voided"].includes(status)) return 5;
  return 0;
}

function timelineStageState(status: string, activeIndex: number, index: number): ReviewTimelineStageState {
  if (status === "figma_read_failed" && index === 0) return "blocked";
  if (status === "ai_review_failed" && index === 1) return "blocked";
  if (index < activeIndex) return "complete";
  if (index === activeIndex) return "active";
  return "idle";
}

function normalize(value?: string) {
  return String(value ?? "").trim().toLowerCase();
}
