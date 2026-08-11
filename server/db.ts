import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import postgres from "postgres";
import type { Sql } from "postgres";
import { isClientRole } from "../src/shared/reviewContracts.js";
import { AuditLog, DirectorDecision, FinalReviewAnnotation, FinalReviewShare, IssueModeration, OperationReview, ReviewFrame, ReviewIssue, ReviewJob, ReviewResult, ReviewReturn, ReviewSession, ReviewSubmission, ReviewTask } from "./types.js";

export type Database = {
  tasks: ReviewTask[];
  submissions: ReviewSubmission[];
  frames: ReviewFrame[];
  results: ReviewResult[];
  issues: ReviewIssue[];
  issueModerations: IssueModeration[];
  operationReviews: OperationReview[];
  reviewReturns: ReviewReturn[];
  finalReviewShares: FinalReviewShare[];
  finalReviewAnnotations: FinalReviewAnnotation[];
  directorDecisions: DirectorDecision[];
  logs: AuditLog[];
  sessions: ReviewSession[];
  jobs: ReviewJob[];
};

const storeKey = "reviews";
const sessionStoreKey = "sessions";
let schemaReadyForUrl: string | undefined;
let cachedSql: { url: string; sql: Sql } | undefined;
let mutationQueue: Promise<unknown> = Promise.resolve();
let sessionMutationQueue: Promise<unknown> = Promise.resolve();
const postgresTimeoutMs = 8000;

export const createEmptyDb = (): Database => ({
  tasks: [],
  submissions: [],
  frames: [],
  results: [],
  issues: [],
  issueModerations: [],
  operationReviews: [],
  reviewReturns: [],
  finalReviewShares: [],
  finalReviewAnnotations: [],
  directorDecisions: [],
  logs: [],
  sessions: [],
  jobs: []
});

export function uid(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function now() {
  return new Date().toISOString();
}

export function getStorageMode() {
  return databaseUrl() ? "postgres" : "json";
}

export function isDurableStorage() {
  return getStorageMode() === "postgres" || process.env.VERCEL !== "1";
}

function databaseUrl() {
  return configuredUrl(process.env.DATABASE_URL) || configuredUrl(process.env.POSTGRES_URL) || configuredUrl(process.env.POSTGRES_PRISMA_URL);
}

function configuredUrl(value: string | undefined) {
  const normalized = value?.trim();
  if (!normalized || normalized === "\"\"" || normalized === "''") return undefined;
  return normalized;
}

function dataDir() {
  return path.resolve(process.cwd(), "data");
}

function dbPath() {
  if (process.env.REVIEWS_DB_PATH) return process.env.REVIEWS_DB_PATH;
  if (process.env.VERCEL === "1") return path.join(os.tmpdir(), "emke-design-review", "reviews.json");
  return bundledDbPath();
}

function sessionsPath() {
  if (process.env.REVIEWS_SESSIONS_PATH) return process.env.REVIEWS_SESSIONS_PATH;
  return path.join(path.dirname(dbPath()), "sessions.json");
}

function bundledDbPath() {
  return path.join(dataDir(), "reviews.json");
}

function initialJsonDb(targetPath: string) {
  const seedPath = bundledDbPath();
  if (path.resolve(seedPath) !== path.resolve(targetPath) && fs.existsSync(seedPath)) {
    return normalizeDb(JSON.parse(fs.readFileSync(seedPath, "utf8")));
  }
  return createEmptyDb();
}

async function ensurePostgresSchema(url: string) {
  if (schemaReadyForUrl === url) return;
  const sql = getPostgresClient(url);
  await withPostgresTimeout(sql`
    create table if not exists emke_design_review_store (
      key text primary key,
      value jsonb not null,
      updated_at timestamptz not null default now()
    )
  `);
  schemaReadyForUrl = url;
}

function getPostgresClient(url: string) {
  if (cachedSql?.url === url) return cachedSql.sql;
  const sql = postgres(url, {
    max: 1,
    prepare: false,
    fetch_types: false,
    ssl: "require",
    idle_timeout: 5,
    connect_timeout: 4
  });
  cachedSql = { url, sql };
  return sql;
}

export async function readDb(): Promise<Database> {
  return normalizeDb((await readStoreValue(storeKey)) ?? undefined);
}

export async function writeDb(db: Database) {
  await writeStoreValue(storeKey, normalizeDb(db));
}

export async function readSessions(): Promise<ReviewSession[]> {
  const url = databaseUrl();
  if (url) {
    await ensurePostgresSchema(url);
    const sql = getPostgresClient(url);
    const rows = await withPostgresTimeout(sql`
      select value from emke_design_review_store where key = ${sessionStoreKey} limit 1
    `);
    if (rows[0]?.value !== undefined) return normalizeSessions(rows[0].value);

    const legacyRows = await withPostgresTimeout(sql`
      select value -> 'sessions' as sessions
      from emke_design_review_store
      where key = ${storeKey}
      limit 1
    `);
    return normalizeSessions(legacyRows[0]?.sessions);
  }

  const targetPath = sessionsPath();
  if (fs.existsSync(targetPath)) {
    return normalizeSessions(JSON.parse(fs.readFileSync(targetPath, "utf8")));
  }
  return normalizeSessions((await readDb()).sessions);
}

export async function readStoreValue<T>(key: string): Promise<T | undefined> {
  const url = databaseUrl();
  if (url) {
    await ensurePostgresSchema(url);
    const sql = getPostgresClient(url);
    const rows = await withPostgresTimeout(sql`select value from emke_design_review_store where key = ${key} limit 1`);
    return rows[0]?.value as T | undefined;
  }

  const targetPath = dbPath();
  const targetDir = path.dirname(targetPath);
  if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
  if (!fs.existsSync(targetPath)) {
    fs.writeFileSync(targetPath, JSON.stringify(initialJsonDb(targetPath), null, 2));
  }
  if (key !== storeKey) return undefined;
  return JSON.parse(fs.readFileSync(targetPath, "utf8")) as T;
}

export async function writeStoreValue(key: string, value: unknown) {
  assertDurableMutationStorage();
  const url = databaseUrl();
  if (url) {
    await ensurePostgresSchema(url);
    const sql = getPostgresClient(url);
    await withPostgresTimeout(sql`
      insert into emke_design_review_store (key, value, updated_at)
      values (${key}, ${sql.json(value as postgres.JSONValue)}, now())
      on conflict (key) do update set value = excluded.value, updated_at = now()
    `);
    return;
  }

  if (key !== storeKey) return;
  const targetPath = dbPath();
  const targetDir = path.dirname(targetPath);
  if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(targetPath, JSON.stringify(value, null, 2));
}

async function withPostgresTimeout<T>(operation: Promise<T>): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<T>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("数据库连接超时，请检查 Supabase DATABASE_URL 或连接池状态")), postgresTimeoutMs);
      })
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export async function mutateDb<T>(mutator: (db: Database) => T | Promise<T>): Promise<T> {
  assertDurableMutationStorage();
  const url = databaseUrl();
  if (url) {
    await ensurePostgresSchema(url);
    const sql = getPostgresClient(url);
    const transactionResult = await withPostgresTimeout(sql.begin(async (transactionSql) => {
      await transactionSql`select pg_advisory_xact_lock(hashtext(${storeKey}))`;
      const rows = await transactionSql`select value from emke_design_review_store where key = ${storeKey} limit 1 for update`;
      const db = normalizeDb(rows[0]?.value);
      const result = await mutator(db);
      await transactionSql`
        insert into emke_design_review_store (key, value, updated_at)
        values (${storeKey}, ${transactionSql.json(normalizeDb(db) as postgres.JSONValue)}, now())
        on conflict (key) do update set value = excluded.value, updated_at = now()
      `;
      return result;
    }));
    return transactionResult as T;
  }
  const runMutation = async () => {
    const db = await readDb();
    const result = await mutator(db);
    await writeDb(db);
    return result;
  };
  const result = mutationQueue.then(runMutation, runMutation);
  mutationQueue = result.catch(() => undefined);
  return result;
}

export async function mutateSessions<T>(mutator: (sessions: ReviewSession[]) => T | Promise<T>): Promise<T> {
  assertDurableMutationStorage();
  const url = databaseUrl();
  if (url) {
    await ensurePostgresSchema(url);
    const sql = getPostgresClient(url);
    const transactionResult = await withPostgresTimeout(sql.begin(async (transactionSql) => {
      await transactionSql`select pg_advisory_xact_lock(hashtext(${sessionStoreKey}))`;
      const rows = await transactionSql`
        select value from emke_design_review_store where key = ${sessionStoreKey} limit 1 for update
      `;
      let sessions: ReviewSession[];
      if (rows[0]?.value !== undefined) {
        sessions = normalizeSessions(rows[0].value);
      } else {
        sessions = [];
      }
      const result = await mutator(sessions);
      await transactionSql`
        insert into emke_design_review_store (key, value, updated_at)
        values (${sessionStoreKey}, ${transactionSql.json(normalizeSessions(sessions) as postgres.JSONValue)}, now())
        on conflict (key) do update set value = excluded.value, updated_at = now()
      `;
      return result;
    }));
    return transactionResult as T;
  }

  const runMutation = async () => {
    const targetPath = sessionsPath();
    const sessions = fs.existsSync(targetPath)
      ? normalizeSessions(JSON.parse(fs.readFileSync(targetPath, "utf8")))
      : [];
    const result = await mutator(sessions);
    const targetDir = path.dirname(targetPath);
    if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(targetPath, JSON.stringify(normalizeSessions(sessions), null, 2));
    return result;
  };
  const result = sessionMutationQueue.then(runMutation, runMutation);
  sessionMutationQueue = result.catch(() => undefined);
  return result;
}

function assertDurableMutationStorage() {
  if (!isDurableStorage()) {
    throw new Error("生产环境未配置持久数据库，已拒绝写入以避免审核任务丢失");
  }
}

function normalizeDb(input: unknown): Database {
  const db = (input && typeof input === "object" ? input : {}) as Partial<Database>;
  const tasks = (Array.isArray(db.tasks) ? db.tasks : []).map((task) => ({
    ...task,
    status: (task as { status: string }).status === "director_review"
      ? "department_review"
      : task.status
  } as ReviewTask));
  const results = Array.isArray(db.results) ? db.results : [];
  const frames = (Array.isArray(db.frames) ? db.frames : []).map((frame) => {
    const task = tasks.find((item) => item.id === frame.taskId);
    return {
      ...frame,
      submissionRound: positiveRound(frame.submissionRound, task?.submissionRound)
    };
  });
  const normalized: Database = {
    ...createEmptyDb(),
    ...db,
    tasks,
    submissions: Array.isArray(db.submissions) ? db.submissions.map((submission) => ({ ...submission })) : [],
    frames,
    results,
    issues: Array.isArray(db.issues) ? db.issues : [],
    issueModerations: Array.isArray(db.issueModerations) ? db.issueModerations : [],
    operationReviews: Array.isArray(db.operationReviews) ? db.operationReviews : [],
    reviewReturns: Array.isArray(db.reviewReturns) ? db.reviewReturns : [],
    finalReviewShares: Array.isArray(db.finalReviewShares) ? db.finalReviewShares.map(normalizeFinalReviewShare) : [],
    finalReviewAnnotations: Array.isArray(db.finalReviewAnnotations) ? db.finalReviewAnnotations.map(normalizeFinalReviewAnnotation) : [],
    directorDecisions: Array.isArray(db.directorDecisions) ? db.directorDecisions : [],
    logs: Array.isArray(db.logs) ? db.logs : [],
    sessions: normalizeSessions(db.sessions),
    jobs: Array.isArray(db.jobs) ? db.jobs : []
  };
  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  for (const share of normalized.finalReviewShares) {
    const task = tasksById.get(share.taskId);
    if (!task || (task.status !== "withdrawn" && task.status !== "voided")) continue;
    if (share.status !== "active" && share.status !== "paused") continue;
    const retiredAt = validTimestamp(task.updatedAt)
      ? task.updatedAt
      : validTimestamp(share.lastActionAt)
        ? share.lastActionAt
        : validTimestamp(share.createdAt)
          ? share.createdAt
          : undefined;
    share.status = "revoked";
    delete share.outcome;
    if (retiredAt) {
      share.lastActionAt = retiredAt;
      share.completedAt = retiredAt;
    }
  }
  for (const task of tasks) {
    const taskRound = positiveRound(task.submissionRound);
    const recordedRounds = normalized.submissions
      .filter((submission) => submission.taskId === task.id)
      .map((submission) => positiveRound(submission.submissionRound));
    const resultRounds = results
      .filter((result) => result.taskId === task.id)
      .map((result) => positiveRound(result.submissionRound));
    const rounds = new Set([...recordedRounds, ...resultRounds]);
    if (hasStartedSubmission(task, taskRound, resultRounds)) rounds.add(taskRound);
    for (const submissionRound of [...rounds].sort((left, right) => left - right)) {
      ensureReviewSubmission(normalized, task, inferredSubmissionTime(task, submissionRound, results), submissionRound);
    }
  }
  return normalized;
}

function normalizeFinalReviewShare(value: FinalReviewShare): FinalReviewShare {
  return {
    id: value.id,
    taskId: value.taskId,
    submissionRound: value.submissionRound,
    publicId: value.publicId,
    status: value.status,
    reviewerName: value.reviewerName,
    createdAt: value.createdAt,
    expiresAt: value.expiresAt,
    firstOpenedAt: value.firstOpenedAt,
    claimedAt: value.claimedAt,
    lastActionAt: value.lastActionAt,
    completedAt: value.completedAt,
    outcome: value.outcome
  };
}

function normalizeFinalReviewAnnotation(value: FinalReviewAnnotation): FinalReviewAnnotation {
  return {
    id: value.id,
    shareId: value.shareId,
    taskId: value.taskId,
    frameId: value.frameId,
    submissionRound: value.submissionRound,
    kind: value.kind,
    annotation: value.annotation,
    comment: value.comment,
    suggestion: value.suggestion,
    reviewerName: value.reviewerName,
    status: value.status,
    draft: value.draft,
    originalKind: value.originalKind,
    reclassificationReason: value.reclassificationReason,
    reclassifiedAt: value.reclassifiedAt,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    submittedAt: value.submittedAt,
    cancelledAt: value.cancelledAt,
    cancelledReason: value.cancelledReason,
    cancelledByName: value.cancelledByName,
    cancelledByRole: value.cancelledByRole
  };
}

export function ensureReviewSubmission(
  db: Database,
  task: ReviewTask,
  createdAt = now(),
  submissionRound = positiveRound(task.submissionRound)
) {
  const existing = db.submissions.find((submission) => (
    submission.taskId === task.id && positiveRound(submission.submissionRound) === submissionRound
  ));
  if (existing) return existing;
  const submission: ReviewSubmission = {
    id: `submission_${task.id}_${submissionRound}`,
    taskId: task.id,
    submissionRound,
    createdAt
  };
  db.submissions.push(submission);
  return submission;
}

function positiveRound(value: unknown, fallback = 1) {
  const round = Number(value);
  return Number.isInteger(round) && round > 0 ? round : fallback;
}

function hasStartedSubmission(task: ReviewTask, taskRound: number, resultRounds: number[]) {
  if (resultRounds.includes(taskRound)) return true;
  if (task.source === "upload") return true;
  if (taskRound > 1) return true;
  return [
    "ai_reviewing",
    "ai_review_failed",
    "department_review",
    "operation_review",
    "final_review",
    "needs_revision",
    "resubmitted",
    "approved",
    "archived"
  ].includes(task.status);
}

function inferredSubmissionTime(task: ReviewTask, submissionRound: number, results: ReviewResult[]) {
  const resultTime = results.find((result) => (
    result.taskId === task.id && positiveRound(result.submissionRound) === submissionRound && validTimestamp(result.createdAt)
  ))?.createdAt;
  if (resultTime) return resultTime;
  if (submissionRound === positiveRound(task.submissionRound) && validTimestamp(task.updatedAt)) return task.updatedAt;
  if (submissionRound === 1 && validTimestamp(task.createdAt)) return task.createdAt;
  if (validTimestamp(task.updatedAt)) return task.updatedAt;
  if (validTimestamp(task.createdAt)) return task.createdAt;
  return new Date(0).toISOString();
}

function validTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function normalizeSessions(input: unknown): ReviewSession[] {
  if (!Array.isArray(input)) return [];
  return input.filter((value): value is ReviewSession => {
    if (!value || typeof value !== "object") return false;
    const session = value as Partial<Record<keyof ReviewSession, unknown>>;
    if (!isClientRole(session.role)) return false;
    if (![session.id, session.tokenHash, session.name, session.userId, session.createdAt, session.expiresAt]
      .every((field) => typeof field === "string" && field.trim())) return false;
    return Number.isFinite(Date.parse(session.createdAt as string))
      && Number.isFinite(Date.parse(session.expiresAt as string));
  });
}
