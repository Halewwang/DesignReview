import type { ReviewSnapshot } from "./reviewSnapshot.js";
import type { ReviewJob, ReviewSession, ReviewTask, ReviewStatus } from "../types.js";
import { canViewTask, normalizeAiOnlyStatus } from "./workflow.js";

export type ReviewStatusPayload = {
  id: string;
  status: ReviewStatus;
  submissionRound: number;
  job?: { stage: string; progress: number };
  updatedAt: string;
  changed: boolean;
};

export type ReviewStatusQuery = Readonly<{ id: string; knownUpdatedAt?: string }>;
export type ReviewStatusUnavailable = { id: string; state: "unavailable" | "missing"; changed: true };

const jobProgress: Record<ReviewJob["stage"], number> = {
  queued: 0,
  preparing: 10,
  exporting: 25,
  analyzing: 60,
  reporting: 90,
  succeeded: 100,
  failed: 100,
  cancelled: 100
};

export function projectReviewStatus(snapshot: ReviewSnapshot, taskId: string, knownUpdatedAt?: string): ReviewStatusPayload | undefined {
  const task = activeTask(snapshot, taskId);
  if (!task) return undefined;
  return statusPayload(snapshot, task, knownUpdatedAt);
}

export function projectVisibleReviewStatuses(snapshot: ReviewSnapshot, session: ReviewSession, queries: readonly ReviewStatusQuery[]) {
  const tasks = new Map(snapshot.database.tasks.map((task) => [task.id, task]));
  return queries.flatMap((query): Array<ReviewStatusPayload | ReviewStatusUnavailable> => {
    const task = tasks.get(query.id);
    if (!task) return [{ id: query.id, state: "missing", changed: true }];
    if (!canViewTask(session.role, task, session.userId || session.name, session.trusted === true)) return [];
    if (task.status === "recycled") return [{ id: task.id, state: "unavailable", changed: true }];
    const payload = statusPayload(snapshot, task, query.knownUpdatedAt);
    return payload.changed ? [payload] : [];
  });
}

export function canSessionViewReviewStatus(session: ReviewSession, task: ReviewTask) {
  return canViewTask(session.role, task, session.userId || session.name, session.trusted === true);
}

function activeTask(snapshot: ReviewSnapshot, taskId: string) {
  const task = snapshot.database.tasks.find((item) => item.id === taskId);
  return task?.status === "recycled" ? undefined : task;
}

function statusPayload(snapshot: ReviewSnapshot, task: ReviewTask, knownUpdatedAt?: string): ReviewStatusPayload {
  const job = latestCurrentJob(snapshot, task);
  const updatedAt = latestTimestamp(task.updatedAt, job?.updatedAt);
  return {
    id: task.id,
    status: normalizeAiOnlyStatus(task.status, task.aiTotalScore),
    submissionRound: task.submissionRound,
    ...(job ? { job: { stage: job.stage, progress: jobProgress[job.stage] } } : {}),
    updatedAt,
    changed: knownUpdatedAt !== updatedAt
  };
}

function latestCurrentJob(snapshot: ReviewSnapshot, task: ReviewTask) {
  return snapshot.database.jobs
    .filter((job) => job.taskId === task.id && job.submissionRound === task.submissionRound)
    .reduce<ReviewJob | undefined>((latest, job) => (
      !latest || Date.parse(job.createdAt) >= Date.parse(latest.createdAt) ? job : latest
    ), undefined);
}

function latestTimestamp(taskUpdatedAt: string, jobUpdatedAt?: string) {
  if (!jobUpdatedAt || !Number.isFinite(Date.parse(jobUpdatedAt))) return taskUpdatedAt;
  if (!Number.isFinite(Date.parse(taskUpdatedAt))) return jobUpdatedAt;
  return Date.parse(jobUpdatedAt) > Date.parse(taskUpdatedAt) ? jobUpdatedAt : taskUpdatedAt;
}
