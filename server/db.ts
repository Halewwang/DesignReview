import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import postgres from "postgres";
import type { Sql, TransactionSql } from "postgres";
import { isClientRole } from "../src/shared/reviewContracts.js";
import { AuditLog, DeletionCertificate, DirectorDecision, FinalReviewAnnotation, FinalReviewShare, IssueModeration, OperationReview, ReviewFrame, ReviewIssue, ReviewJob, ReviewResult, ReviewReturn, ReviewSession, ReviewSubmission, ReviewTask } from "./types.js";
import { isTransientDatabaseError } from "./services/databaseErrors.js";
import type { RequestMetrics } from "./services/requestMetrics.js";
import { isRecycledTask, restoredStatusFor } from "./services/recycleBin.js";

export type Database = {
  schemaVersion: number;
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

export const CURRENT_DATABASE_SCHEMA_VERSION = 2;
const storeKey = "reviews";
const sessionStoreKey = "sessions";
const directStoreTransactionJournalName = "direct-store-transaction.json";
const directStoreLockName = "direct-store.lock";
const directStoreLockStaleMs = 5 * 60 * 1000;
let schemaReadyForUrl: string | undefined;
let cachedSql: { url: string; sql: Sql } | undefined;
let mutationQueue: Promise<unknown> = Promise.resolve();
let sessionMutationQueue: Promise<unknown> = Promise.resolve();
let directStoreMutationQueue: Promise<unknown> = Promise.resolve();
let reviewStoreReadObserver: (() => void) | undefined;
let directStoreReadObserver: ((key: string) => void) | undefined;
const postgresTimeoutMs = 8000;
const postgresIdleTransactionTimeoutMs = 60_000;

export type StoreWriteOptions = {
  expectedUpdatedAt?: string | undefined;
};

export type DirectStoreTransaction = {
  read<T>(key: string): T | undefined;
  write<T>(key: string, value: T): void;
  delete(key: string): void;
};

export type DatabaseStoreTransaction = {
  database: Database;
  store: DirectStoreTransaction;
};

export type RestoreRecycledProjectInput = {
  taskId: string;
  expectedUpdatedAt: string;
  restoredAt: string;
  mediaAccessKey: string;
  actor: Pick<AuditLog, "actorName" | "actorRole">;
};

type RestorePermit = {
  taskId: string;
  expectedDatabase?: Database;
};

/** A deliberately narrow storage-level permit for removing one recycled project. */
type PurgePermit = {
  taskId: string;
  expectedDatabase?: Database;
};

export type PurgeRecycledProjectResult =
  | { state: "purged"; certificate: DeletionCertificate }
  | { state: "already_purged"; certificate: DeletionCertificate }
  | { state: "missing" };

type DirectStoreJournalChange = {
  key: string;
  beforeExists: boolean;
  before?: unknown;
  afterExists: boolean;
  after?: unknown;
};

type DirectStoreJournal = {
  version: 1;
  state: "prepared" | "committed";
  changes: DirectStoreJournalChange[];
};

export class StoreConflictError extends Error {
  code = "STORE_CONFLICT" as const;

  constructor() {
    super("存储记录已被其他操作更新，请刷新后重试");
    this.name = "StoreConflictError";
  }
}

/** A project that has entered the recycle bin is immutable until a future restore transaction. */
export class RecycledProjectMutationError extends Error {
  code = "RECYCLED_PROJECT" as const;

  constructor() {
    super("项目已移至回收站");
    this.name = "RecycledProjectMutationError";
  }
}

export function setReviewStoreReadObserverForTest(observer: (() => void) | undefined) {
  reviewStoreReadObserver = observer;
}

export function setDirectStoreReadObserverForTest(observer: ((key: string) => void) | undefined) {
  directStoreReadObserver = observer;
}

export const createEmptyDb = (): Database => ({
  schemaVersion: CURRENT_DATABASE_SCHEMA_VERSION,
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

function directStoreDirectory() {
  return path.join(path.dirname(dbPath()), "store");
}

function localMediaDirectory() {
  return path.join(path.dirname(dbPath()), "media");
}

function bundledDbPath() {
  return path.join(dataDir(), "reviews.json");
}

function initialJsonDb(targetPath: string) {
  const seedPath = bundledDbPath();
  if (path.resolve(seedPath) !== path.resolve(targetPath) && fs.existsSync(seedPath)) {
    return migrateDatabaseForStorage(JSON.parse(fs.readFileSync(seedPath, "utf8"))).database;
  }
  return createEmptyDb();
}

async function ensurePostgresSchema(url: string) {
  if (schemaReadyForUrl === url) return;
  await withPostgresClientRecovery(url, (sql) => runPostgresStorageTransaction(sql, async (transactionSql) => {
    await transactionSql`select pg_advisory_xact_lock(hashtext(${"emke_recycled_review_fence_schema_v1"}))`;
    await transactionSql`
      create table if not exists emke_design_review_store (
        key text primary key,
        value jsonb not null,
        updated_at timestamptz not null default now()
      )
    `;
    // The application fence below protects current writers. This trigger is
    // intentionally database-resident so an older deployed binary, which can
    // only replace the reviews JSON row, cannot revive or append to a recycled
    // project after a rolling deployment.
    await transactionSql`
      create or replace function emke_reject_recycled_review_mutation()
      returns trigger language plpgsql as $$
      declare old_task jsonb;
      declare next_task jsonb;
      declare relation_name text;
      declare old_records jsonb;
      declare next_records jsonb;
      begin
        if NEW.key <> 'reviews' then return NEW; end if;
        if exists (
          select 1
          from jsonb_array_elements(coalesce(NEW.value->'tasks', '[]'::jsonb)) as candidate_task(value)
          join emke_design_review_store as certificate
            on certificate.key = 'deletion-certificate:' || (candidate_task.value->>'id')
        ) then
          raise exception 'RECYCLED_PROJECT' using errcode = 'P0001';
        end if;
        if TG_OP <> 'UPDATE' then return NEW; end if;
        for old_task in select value from jsonb_array_elements(coalesce(OLD.value->'tasks', '[]'::jsonb)) loop
          if old_task->>'status' <> 'recycled' then continue; end if;
          select value into next_task from jsonb_array_elements(coalesce(NEW.value->'tasks', '[]'::jsonb)) where value->>'id' = old_task->>'id';
          if next_task is distinct from old_task then
            if current_setting('emke.recycle_purge_task', true) = old_task->>'id'
              and next_task is null then
              null;
            elsif current_setting('emke.recycle_restore_task', true) is distinct from old_task->>'id'
              or next_task->>'status' in ('recycled', 'voided')
              or next_task ? 'deletion'
              or coalesce(old_task->'deletion'->>'deletedFromStatus', '') not in ('draft', 'figma_reading', 'frame_selection', 'ai_reviewing', 'department_review', 'operation_review', 'final_review', 'needs_revision', 'resubmitted', 'approved', 'archived', 'withdrawn', 'figma_read_failed', 'ai_review_failed')
              or btrim(coalesce(old_task->'deletion'->>'deletedByName', '')) = ''
              or old_task->>'updatedAt' is distinct from old_task->'deletion'->>'deletedAt'
              or (next_task - array['status', 'deletion', 'updatedAt', 'writeGeneration']) is distinct from (old_task - array['status', 'deletion', 'updatedAt', 'writeGeneration'])
              or coalesce((next_task->>'writeGeneration')::bigint, 1) <> coalesce((old_task->>'writeGeneration')::bigint, 1) + 1
              or next_task->>'updatedAt' is null
              or next_task->>'status' <> case old_task->'deletion'->>'deletedFromStatus'
                when 'figma_reading' then 'figma_read_failed'
                when 'ai_reviewing' then 'ai_review_failed'
                else old_task->'deletion'->>'deletedFromStatus'
              end then
              raise exception 'RECYCLED_PROJECT' using errcode = 'P0001';
            end if;
          end if;
          foreach relation_name in array array['submissions','frames','results','issues','issueModerations','operationReviews','reviewReturns','finalReviewShares','finalReviewAnnotations','directorDecisions','logs','jobs'] loop
            select coalesce(jsonb_agg(value order by value::text), '[]'::jsonb) into old_records from jsonb_array_elements(coalesce(OLD.value->relation_name, '[]'::jsonb)) where value->>'taskId' = old_task->>'id';
            select coalesce(jsonb_agg(value order by value::text), '[]'::jsonb) into next_records from jsonb_array_elements(coalesce(NEW.value->relation_name, '[]'::jsonb)) where value->>'taskId' = old_task->>'id';
            if current_setting('emke.recycle_purge_task', true) = old_task->>'id'
              and next_task is null then
              if jsonb_array_length(next_records) <> 0 then
                raise exception 'RECYCLED_PROJECT' using errcode = 'P0001';
              end if;
              continue;
            end if;
            if relation_name = 'logs'
              and current_setting('emke.recycle_restore_task', true) = old_task->>'id'
              and jsonb_array_length(next_records) = jsonb_array_length(old_records) + 1
              and next_records @> old_records
              and exists (
                select 1 from jsonb_array_elements(next_records) as value
                where value->>'taskId' = old_task->>'id' and value->>'action' = '从回收站恢复项目'
              ) then
              continue;
            end if;
            if next_records is distinct from old_records then
              raise exception 'RECYCLED_PROJECT' using errcode = 'P0001';
            end if;
          end loop;
        end loop;
        return NEW;
      end $$
    `;
    await transactionSql`drop trigger if exists emke_reject_recycled_review_mutation_trigger on emke_design_review_store`;
    await transactionSql`
      create trigger emke_reject_recycled_review_mutation_trigger
      before insert or update on emke_design_review_store
      for each row execute function emke_reject_recycled_review_mutation()
    `;
  }));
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

function recyclePostgresClient(url: string, sql: Sql) {
  if (cachedSql?.url === url && cachedSql.sql === sql) cachedSql = undefined;
  try {
    void sql.end({ timeout: 0 }).catch(() => undefined);
  } catch {
    // A failed connection must not stay cached even if the driver cannot close it cleanly.
  }
}

async function withPostgresClientRecovery<T>(url: string, operation: (sql: Sql) => Promise<T>): Promise<T> {
  const first = getPostgresClient(url);
  try {
    return await operation(first);
  } catch (error) {
    if (!isTransientDatabaseError(error)) throw error;
    recyclePostgresClient(url, first);
    const second = getPostgresClient(url);
    try {
      return await operation(second);
    } catch (retryError) {
      if (isTransientDatabaseError(retryError)) recyclePostgresClient(url, second);
      throw retryError;
    }
  }
}

async function withPostgresWriteClient<T>(url: string, operation: (sql: Sql) => Promise<T>): Promise<T> {
  const sql = getPostgresClient(url);
  try {
    return await operation(sql);
  } catch (error) {
    if (isTransientDatabaseError(error)) recyclePostgresClient(url, sql);
    throw error;
  }
}

export async function readDb(metrics?: Pick<RequestMetrics, "increment">): Promise<Database> {
  metrics?.increment("reviewReads");
  reviewStoreReadObserver?.();
  const url = databaseUrl();
  if (url) return readPostgresDatabase(url);
  const runRead = () => readJsonDatabase();
  const result = mutationQueue.then(runRead, runRead);
  mutationQueue = result.catch(() => undefined);
  return result;
}

async function readJsonDatabase() {
  const migration = migrateDatabaseForStorage((await readStoreValue(storeKey)) ?? undefined);
  if (migration.changed && isDurableStorage()) {
    await writeStoreValue(storeKey, migration.database);
  }
  return migration.database;
}

export async function writeDb(db: Database) {
  const persisted = migrateDatabaseForStorage(db).database;
  await writeStoreValue(storeKey, persisted);
}

async function readPostgresDatabase(url: string) {
  await ensurePostgresSchema(url);
  return withPostgresClientRecovery(url, async (sql) => {
    const currentRows = await withPostgresTimeout(sql`select value from emke_design_review_store where key = ${storeKey} limit 1`);
    const currentMigration = migrateDatabaseForStorage(currentRows[0]?.value);
    if (!currentMigration.changed) return currentMigration.database;
    const result = await runPostgresStorageTransaction(sql, async (transactionSql) => {
      await transactionSql`select pg_advisory_xact_lock(hashtext(${storeKey}))`;
      const rows = await transactionSql`select value from emke_design_review_store where key = ${storeKey} limit 1 for update`;
      const migration = migrateDatabaseForStorage(rows[0]?.value);
      if (migration.changed) {
        await transactionSql`
          insert into emke_design_review_store (key, value, updated_at)
          values (${storeKey}, ${transactionSql.json(migration.database as postgres.JSONValue)}, now())
          on conflict (key) do update set value = excluded.value, updated_at = now()
        `;
      }
      return migration.database;
    });
    return result as Database;
  });
}

export async function readSessions(): Promise<ReviewSession[]> {
  const url = databaseUrl();
  if (url) {
    await ensurePostgresSchema(url);
    return withPostgresClientRecovery(url, async (sql) => {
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
    });
  }

  const targetPath = sessionsPath();
  if (fs.existsSync(targetPath)) {
    return normalizeSessions(JSON.parse(fs.readFileSync(targetPath, "utf8")));
  }
  return normalizeSessions((await readDb()).sessions);
}

export async function deleteLegacySessionStore(): Promise<boolean> {
  const removedDirectValue = await deleteStoreValue("sessions");
  if (databaseUrl()) return removedDirectValue !== undefined;
  const targetPath = sessionsPath();
  if (!fs.existsSync(targetPath)) return removedDirectValue !== undefined;
  fs.rmSync(targetPath);
  return true;
}

export async function readStoreValue<T>(key: string): Promise<T | undefined> {
  assertStoreKey(key);
  directStoreReadObserver?.(key);
  const url = databaseUrl();
  if (url) {
    await ensurePostgresSchema(url);
    return withPostgresClientRecovery(url, async (sql) => {
      const rows = await withPostgresTimeout(sql`select value from emke_design_review_store where key = ${key} limit 1`);
      return rows[0]?.value as T | undefined;
    });
  }

  if (key === storeKey) return enqueueDirectStoreRead(() => withDirectStoreLock(() => {
    recoverDirectStoreTransaction();
    return readReviewStoreValue<T>();
  }));
  return enqueueDirectStoreRead(() => withDirectStoreLock(() => {
    recoverDirectStoreTransaction();
    return readDirectStoreValue<T>(key);
  }));
}

export async function writeStoreValue<T>(key: string, value: T, options?: StoreWriteOptions): Promise<void> {
  assertStoreKey(key);
  assertDurableMutationStorage();
  const reviewDatabase = key === storeKey ? migrateDatabaseForStorage(value).database : undefined;
  const url = databaseUrl();
  if (url) {
    await ensurePostgresSchema(url);
    await withPostgresWriteClient(url, (sql) => runPostgresStorageTransaction(sql, async (transactionSql) => {
      if (hasExpectedUpdatedAt(options)) {
        await transactionSql`select pg_advisory_xact_lock(hashtext(${key}))`;
        const rows = await transactionSql`select value from emke_design_review_store where key = ${key} limit 1 for update`;
        if (!matchesExpectedUpdatedAt(rows[0]?.value, options.expectedUpdatedAt)) throw new StoreConflictError();
      }
      await transactionSql`
        insert into emke_design_review_store (key, value, updated_at)
        values (${key}, ${transactionSql.json(value as postgres.JSONValue)}, now())
        on conflict (key) do update set value = excluded.value, updated_at = now()
      `;
    }));
    return;
  }

  if (key === storeKey) {
    await enqueueDirectStoreMutation(() => withDirectStoreLock(() => {
      recoverDirectStoreTransaction();
      assertDatabaseDoesNotRevivePurgedProjectsInLocalStore(reviewDatabase!);
      writeJsonFileAtomic(dbPath(), reviewDatabase);
    }));
    return;
  }
  await enqueueDirectStoreMutation(() => withDirectStoreLock(() => {
    recoverDirectStoreTransaction();
    const current = readDirectStoreValue<T>(key);
    if (hasExpectedUpdatedAt(options) && !matchesExpectedUpdatedAt(current, options.expectedUpdatedAt)) {
      throw new StoreConflictError();
    }
    const targetDir = directStoreDirectory();
    if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
    writeDirectStoreFile(directStorePath(key), value);
  }));
}

export async function deleteStoreValue<T>(key: string): Promise<T | undefined> {
  assertStoreKey(key);
  assertDurableMutationStorage();
  const url = databaseUrl();
  if (url) {
    await ensurePostgresSchema(url);
    return withPostgresWriteClient(url, (sql) => runPostgresStorageTransaction(sql, async (transactionSql) => {
      const rows = await transactionSql`delete from emke_design_review_store where key = ${key} returning value`;
      return rows[0]?.value as T | undefined;
    }));
  }
  if (key === storeKey) {
    const targetPath = dbPath();
    if (!fs.existsSync(targetPath)) return undefined;
    const previous = JSON.parse(fs.readFileSync(targetPath, "utf8")) as T;
    fs.rmSync(targetPath);
    return previous;
  }
  return enqueueDirectStoreMutation(() => withDirectStoreLock(() => {
    recoverDirectStoreTransaction();
    const targetPath = directStorePath(key);
    if (!fs.existsSync(targetPath)) return undefined;
    const previous = JSON.parse(fs.readFileSync(targetPath, "utf8")) as T;
    deleteDirectStoreFile(targetPath);
    return previous;
  }));
}

export async function consumeStoreValue<T>(key: string, relatedKeysForValue: (value: T) => string[] = () => []): Promise<T | undefined> {
  assertStoreKey(key);
  assertDurableMutationStorage();
  const url = databaseUrl();
  if (url) {
    await ensurePostgresSchema(url);
    return withPostgresWriteClient(url, (sql) => runPostgresStorageTransaction(sql, async (transactionSql) => {
      await transactionSql`select pg_advisory_xact_lock(hashtext(${key}))`;
      const rows = await transactionSql`delete from emke_design_review_store where key = ${key} returning value`;
      const value = rows[0]?.value as T | undefined;
      if (value === undefined) return undefined;
      const relatedKeys = sortStoreKeys([...new Set(relatedKeysForValue(value))].filter((relatedKey) => relatedKey !== key));
      relatedKeys.forEach((relatedKey) => assertStoreKey(relatedKey));
      for (const relatedKey of relatedKeys) {
        await transactionSql`select pg_advisory_xact_lock(hashtext(${relatedKey}))`;
        await transactionSql`delete from emke_design_review_store where key = ${relatedKey}`;
      }
      return value;
    }));
  }
  return enqueueDirectStoreMutation(() => withDirectStoreLock(() => {
    recoverDirectStoreTransaction();
    const value = readDirectStoreValue<T>(key);
    if (value === undefined) return undefined;
    const relatedKeys = sortStoreKeys([...new Set(relatedKeysForValue(value))].filter((relatedKey) => relatedKey !== key));
    relatedKeys.forEach((relatedKey) => assertStoreKey(relatedKey));
    const normalizedKeys = sortStoreKeys([key, ...relatedKeys]);
    const initialValues = new Map<string, unknown>(normalizedKeys.map((storeValueKey) => [storeValueKey, readDirectStoreValue(storeValueKey)]));
    const values = new Map(initialValues);
    const changed = new Set(normalizedKeys);
    normalizedKeys.forEach((storeValueKey) => values.delete(storeValueKey));
    persistLocalDirectStoreChanges(normalizedKeys, initialValues, values, changed);
    return value;
  }));
}

export async function listStoreKeys(prefix: string): Promise<string[]> {
  assertStoreKey(prefix, true);
  const url = databaseUrl();
  if (url) {
    await ensurePostgresSchema(url);
    return withPostgresClientRecovery(url, async (sql) => {
      const rows = await withPostgresTimeout(sql`
        select key from emke_design_review_store where starts_with(key, ${prefix}) order by key asc
      `);
      return rows.map((row) => String(row.key));
    });
  }
  return enqueueDirectStoreRead(() => withDirectStoreLock(() => {
    recoverDirectStoreTransaction();
    const keys = fs.existsSync(directStoreDirectory())
      ? fs.readdirSync(directStoreDirectory(), { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
        .flatMap((entry) => decodeDirectStoreKey(entry.name))
      : [];
    keys.push(...listLocalMediaKeys());
    if (storeKey.startsWith(prefix) && fs.existsSync(dbPath())) keys.push(storeKey);
    return [...new Set(keys)].filter((key) => key.startsWith(prefix)).sort();
  }));
}

/**
 * Applies a bounded group of direct-key changes as one auth-store operation.
 * Callers must provide every key they intend to read or change; the reviews
 * document is deliberately never involved in this boundary.
 */
export async function mutateDirectStore<T>(keys: string[], mutator: (transaction: DirectStoreTransaction) => T | Promise<T>): Promise<T> {
  const normalizedKeys = sortStoreKeys([...new Set(keys)]);
  if (normalizedKeys.length === 0) throw new Error("直接存储事务至少需要一个键");
  normalizedKeys.forEach((key) => assertStoreKey(key));
  assertDurableMutationStorage();
  const url = databaseUrl();
  if (url) {
    await ensurePostgresSchema(url);
    return withPostgresWriteClient(url, (sql) => runPostgresStorageTransaction(sql, async (transactionSql) => {
      const values = new Map<string, unknown>();
      for (const key of normalizedKeys) {
        await transactionSql`select pg_advisory_xact_lock(hashtext(${key}))`;
        const rows = await transactionSql`select value from emke_design_review_store where key = ${key} limit 1 for update`;
        values.set(key, rows[0]?.value);
      }
      const changed = new Set<string>();
      const transaction = directStoreTransaction(normalizedKeys, values, changed);
      const result = await mutator(transaction);
      for (const key of changed) {
        const value = values.get(key);
        if (value === undefined) {
          await transactionSql`delete from emke_design_review_store where key = ${key}`;
        } else {
          await transactionSql`
            insert into emke_design_review_store (key, value, updated_at)
            values (${key}, ${transactionSql.json(value as postgres.JSONValue)}, now())
            on conflict (key) do update set value = excluded.value, updated_at = now()
          `;
        }
      }
      return result;
    }));
  }
  return enqueueDirectStoreMutation(() => withDirectStoreLock(async () => {
    recoverDirectStoreTransaction();
    const values = new Map<string, unknown>(normalizedKeys.map((key) => [key, readDirectStoreValue(key)]));
    const initialValues = new Map(values);
    const initialValueKeys = new Set(normalizedKeys.filter((key) => initialValues.get(key) !== undefined));
    const changed = new Set<string>();
    const transaction = directStoreTransaction(normalizedKeys, values, changed);
    const result = await mutator(transaction);
    if (changed.size === 0) return result;
    persistLocalDirectStoreChanges(normalizedKeys, initialValues, values, changed, initialValueKeys);
    return result;
  }));
}

/**
 * Applies review-core and direct-key changes as one durable storage operation.
 * This is intentionally reserved for media cleanup paths that must prove a
 * frame no longer references a direct media record before removing it.
 */
export async function mutateDbWithStore<T>(keys: string[], mutator: (transaction: DatabaseStoreTransaction) => T | Promise<T>): Promise<T> {
  return mutateDbWithStoreInternal(keys, mutator);
}

/**
 * The only storage-level escape hatch for the recycled-project freeze. It is
 * deliberately a named restore operation rather than a generic option: the
 * caller receives a transaction only after this helper has constructed the
 * exact allowed core change, and any additional core change rolls back.
 */
export async function restoreRecycledProjectWithStore(input: RestoreRecycledProjectInput): Promise<ReviewTask> {
  if (!input.taskId || !input.expectedUpdatedAt || input.mediaAccessKey !== `media-access:${input.taskId}` || !Number.isFinite(Date.parse(input.restoredAt))) throw new StoreConflictError();
  const permit: RestorePermit = { taskId: input.taskId };
  return mutateDbWithStoreInternal([input.mediaAccessKey], async ({ database, store }) => {
    const task = database.tasks.find((item) => item.id === input.taskId);
    if (!task || !isRecycledTask(task) || task.updatedAt !== input.expectedUpdatedAt) throw new StoreConflictError();
    const access = store.read<unknown>(input.mediaAccessKey);
    if (!isRecycledTaskMediaAccess(access, task.id)) throw new StoreConflictError();
    const restoredStatus = restoredStatusFor(task.deletion.deletedFromStatus);
    const restoredTask = task as ReviewTask;
    restoredTask.status = restoredStatus;
    restoredTask.updatedAt = input.restoredAt;
    restoredTask.writeGeneration = (restoredTask.writeGeneration ?? 1) + 1;
    delete restoredTask.deletion;
    database.logs.unshift({
      id: uid("log"),
      taskId: task.id,
      ...input.actor,
      action: "从回收站恢复项目",
      createdAt: input.restoredAt
    });
    store.write(input.mediaAccessKey, {
      taskId: task.id,
      state: "active",
      version: access.version + 1,
      updatedAt: input.restoredAt
    });
    permit.expectedDatabase = structuredClone(database);
    return task;
  }, permit);
}

/**
 * The only storage-level escape hatch for permanently removing a recycled
 * project. The caller receives a transaction under the core-record lock and
 * must capture the exact resulting database before it can commit. This keeps
 * ordinary writers, restores, and legacy callbacks behind the recycle fence.
 */
export async function purgeRecycledProjectWithStore(input: {
  taskId: string;
  expectedUpdatedAt?: string;
  purgeType: DeletionCertificate["purgeType"];
  purgedAt: string;
  certificateKey: string;
  journalKey: string;
  keys: string[];
  validateCertificate: (value: unknown) => DeletionCertificate | undefined;
  purgeMedia: (store: DirectStoreTransaction) => void;
}): Promise<PurgeRecycledProjectResult> {
  if (!input.taskId || input.certificateKey !== `deletion-certificate:${input.taskId}` || input.journalKey !== `purge-journal:${input.taskId}` || !input.keys.includes(input.certificateKey) || !input.keys.includes(input.journalKey) || !Number.isFinite(Date.parse(input.purgedAt))) throw new StoreConflictError();
  const permit: PurgePermit = { taskId: input.taskId };
  return mutateDbWithStoreInternal(input.keys, async (transaction) => {
    const certificate = input.validateCertificate(transaction.store.read(input.certificateKey));
    const task = transaction.database.tasks.find((item) => item.id === input.taskId);
    if (certificate) {
      if (task) throw new StoreConflictError();
      return { state: "already_purged", certificate };
    }
    if (!task) return { state: "missing" };
    if (!isRecycledTask(task) || (input.expectedUpdatedAt !== undefined && task.updatedAt !== input.expectedUpdatedAt)) throw new StoreConflictError();

    const nextCertificate: DeletionCertificate = {
      projectId: task.id,
      deletedById: task.deletion.deletedById,
      deletedByRole: task.deletion.deletedByRole,
      deletedAt: task.deletion.deletedAt,
      purgedAt: input.purgedAt,
      priorStatus: task.deletion.deletedFromStatus,
      purgeType: input.purgeType
    };
    transaction.store.write(input.journalKey, { version: 1, state: "prepared", taskId: task.id, certificate: nextCertificate });
    input.purgeMedia(transaction.store);
    removePurgedProjectContent(transaction.database, task.id);
    transaction.store.write(input.certificateKey, nextCertificate);
    transaction.store.delete(input.journalKey);
    permit.expectedDatabase = structuredClone(transaction.database);
    return { state: "purged", certificate: nextCertificate };
  }, undefined, permit);
}

async function mutateDbWithStoreInternal<T>(keys: string[], mutator: (transaction: DatabaseStoreTransaction) => T | Promise<T>, restorePermit?: RestorePermit, purgePermit?: PurgePermit): Promise<T> {
  const normalizedKeys = sortStoreKeys([...new Set(keys)]);
  if (normalizedKeys.some((key) => key === storeKey)) throw new Error("核心审核记录由数据库事务管理");
  normalizedKeys.forEach((key) => assertStoreKey(key));
  assertDurableMutationStorage();
  const url = databaseUrl();
  if (url) {
    await ensurePostgresSchema(url);
    return withPostgresWriteClient(url, (sql) => runPostgresStorageTransaction(sql, async (transactionSql) => {
      const lockedKeys = sortStoreKeys([storeKey, ...normalizedKeys]);
      const values = new Map<string, unknown>();
      let database: Database | undefined;
      for (const key of lockedKeys) {
        await transactionSql`select pg_advisory_xact_lock(hashtext(${key}))`;
        const rows = await transactionSql`select value from emke_design_review_store where key = ${key} limit 1 for update`;
        if (key === storeKey) database = migrateDatabaseForStorage(rows[0]?.value).database;
        else values.set(key, rows[0]?.value);
      }
      const currentDatabase = database ?? createEmptyDb();
      const beforeDatabase = structuredClone(currentDatabase);
      if (restorePermit) await transactionSql`select set_config('emke.recycle_restore_task', ${restorePermit.taskId}, true)`;
      if (purgePermit) await transactionSql`select set_config('emke.recycle_purge_task', ${purgePermit.taskId}, true)`;
      const changed = new Set<string>();
      const store = directStoreTransaction(normalizedKeys, values, changed);
      const result = await mutator({ database: currentDatabase, store });
      const persistedDatabase = migrateDatabaseForStorage(currentDatabase).database;
      assertDatabaseMutationIsAllowed(beforeDatabase, persistedDatabase, restorePermit, purgePermit);
      const changedKeys = sortStoreKeys([...changed]);
      const persistDirectKey = async (key: string) => {
        const value = values.get(key);
        if (value === undefined) await transactionSql`delete from emke_design_review_store where key = ${key}`;
        else await transactionSql`
          insert into emke_design_review_store (key, value, updated_at)
          values (${key}, ${transactionSql.json(value as postgres.JSONValue)}, now())
          on conflict (key) do update set value = excluded.value, updated_at = now()
        `;
      };
      // A Postgres trigger uses the certificate as a permanent tombstone for
      // stale full-row writers, so persist it before replacing the reviews row.
      const tombstoneKeys = purgePermit ? changedKeys.filter((key) => key === `deletion-certificate:${purgePermit.taskId}`) : [];
      for (const key of tombstoneKeys) await persistDirectKey(key);
      if (!isDeepStrictEqual(beforeDatabase, persistedDatabase)) {
        await transactionSql`
          insert into emke_design_review_store (key, value, updated_at)
          values (${storeKey}, ${transactionSql.json(persistedDatabase as postgres.JSONValue)}, now())
          on conflict (key) do update set value = excluded.value, updated_at = now()
        `;
      }
      for (const key of changedKeys) if (!tombstoneKeys.includes(key)) await persistDirectKey(key);
      return result;
    }));
  }
  const runMutation = () => enqueueDirectStoreMutation(() => withDirectStoreLock(async () => {
    recoverDirectStoreTransaction();
    const currentMigration = migrateDatabaseForStorage(readReviewStoreValue<Database>());
    const database = currentMigration.database;
    const beforeDatabase = structuredClone(database);
    const values = new Map<string, unknown>(normalizedKeys.map((key) => [key, readDirectStoreValue(key)]));
    const initialValues = new Map(values);
    const initialValueKeys = new Set(normalizedKeys.filter((key) => initialValues.get(key) !== undefined));
    const changed = new Set<string>();
    const store = directStoreTransaction(normalizedKeys, values, changed);
    const result = await mutator({ database, store });
    const persistedDatabase = migrateDatabaseForStorage(database).database;
    assertDatabaseDoesNotRevivePurgedProjectsInLocalStore(persistedDatabase, values);
    assertDatabaseMutationIsAllowed(beforeDatabase, persistedDatabase, restorePermit, purgePermit);
    const allKeys = [storeKey, ...normalizedKeys];
    const allValues = new Map<string, unknown>([[storeKey, persistedDatabase], ...values]);
    const allInitialValues = new Map<string, unknown>([[storeKey, beforeDatabase], ...initialValues]);
    const allInitialValueKeys = new Set<string>([storeKey, ...initialValueKeys]);
    const allChanged = new Set(changed);
    if (currentMigration.changed || !isDeepStrictEqual(beforeDatabase, persistedDatabase)) allChanged.add(storeKey);
    if (allChanged.size > 0) {
      persistLocalDirectStoreChanges(allKeys, allInitialValues, allValues, allChanged, allInitialValueKeys);
    }
    return result;
  }));
  const result = mutationQueue.then(runMutation, runMutation);
  mutationQueue = result.catch(() => undefined);
  return result;
}

function sortStoreKeys(keys: string[]) {
  const priority = (key: string) => key === storeKey ? 0 : key.startsWith("session:") ? 1 : key.startsWith("session-account:") ? 2 : 3;
  return keys.sort((left, right) => priority(left) - priority(right) || left.localeCompare(right));
}

function persistLocalDirectStoreChanges(
  normalizedKeys: string[],
  initialValues: Map<string, unknown>,
  values: Map<string, unknown>,
  changed: Set<string>,
  knownInitialValueKeys?: Set<string>
) {
  const initialValueKeys = knownInitialValueKeys ?? new Set(normalizedKeys.filter((key) => initialValues.get(key) !== undefined));
  const journalChanges: DirectStoreJournalChange[] = [];
  for (const key of normalizedKeys) {
    if (!changed.has(key)) continue;
    journalChanges.push({
      key,
      beforeExists: initialValueKeys.has(key),
      before: initialValues.get(key),
      afterExists: values.has(key),
      after: values.get(key)
    });
  }
  const journal: DirectStoreJournal = { version: 1, state: "prepared", changes: journalChanges };
  writeDirectStoreJournal(journal);
  try {
    applyDirectStoreJournal(journal, "after");
    journal.state = "committed";
    writeDirectStoreJournal(journal);
  } catch (error) {
    try {
      recoverDirectStoreTransaction();
    } catch {
      // The prepared journal is intentionally retained for the next safe recovery attempt.
    }
    throw error;
  }
  try {
    deleteDirectStoreJournal();
  } catch {
    // A committed journal is safe to replay during the next direct-store operation.
  }
}

function directStoreTransaction(keys: string[], values: Map<string, unknown>, changed: Set<string>): DirectStoreTransaction {
  const assertTransactionKey = (key: string) => {
    if (!keys.includes(key)) throw new Error("直接存储事务不能访问未锁定的键");
  };
  return {
    read<T>(key: string) {
      assertTransactionKey(key);
      return values.get(key) as T | undefined;
    },
    write<T>(key: string, value: T) {
      assertTransactionKey(key);
      values.set(key, value);
      changed.add(key);
    },
    delete(key: string) {
      assertTransactionKey(key);
      values.delete(key);
      changed.add(key);
    }
  };
}

function assertStoreKey(key: string, allowEmpty = false) {
  if (typeof key !== "string" || (!allowEmpty && !key) || key.length > 256 || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(key)) {
    throw new Error("存储键格式无效");
  }
}

function directStorePath(key: string) {
  if (key === storeKey) return dbPath();
  const mediaKey = mediaStoreKeySegments(key);
  if (key.startsWith("media:") && !mediaKey) throw new Error("媒体存储键格式无效");
  if (mediaKey) return path.join(localMediaDirectory(), mediaKey.taskId, mediaKey.frameId, `${mediaKey.variant}.json`);
  return path.join(directStoreDirectory(), `${Buffer.from(key).toString("base64url")}.json`);
}

function mediaStoreKeySegments(key: string): { taskId: string; frameId: string; variant: "thumbnail" | "exported" } | undefined {
  const match = /^media:([A-Za-z0-9][A-Za-z0-9._-]{0,127}):([A-Za-z0-9][A-Za-z0-9._-]{0,127}):(thumbnail|exported)$/.exec(key);
  if (!match) return undefined;
  return { taskId: match[1], frameId: match[2], variant: match[3] as "thumbnail" | "exported" };
}

function directStoreTransactionJournalPath() {
  return path.join(directStoreDirectory(), directStoreTransactionJournalName);
}

function directStoreLockPath() {
  return path.join(directStoreDirectory(), directStoreLockName);
}

function recoverDirectStoreTransaction() {
  const journal = readDirectStoreJournal();
  if (!journal) return;
  applyDirectStoreJournal(journal, journal.state === "committed" ? "after" : "before");
  deleteDirectStoreJournal();
}

function readDirectStoreJournal(): DirectStoreJournal | undefined {
  const journalPath = directStoreTransactionJournalPath();
  if (!fs.existsSync(journalPath)) return undefined;
  try {
    const journal = JSON.parse(fs.readFileSync(journalPath, "utf8")) as DirectStoreJournal;
    if (journal.version !== 1 || (journal.state !== "prepared" && journal.state !== "committed") || !Array.isArray(journal.changes) || journal.changes.length === 0) {
      throw new Error("invalid journal");
    }
    for (const change of journal.changes) {
      assertStoreKey(change.key);
      if (typeof change.beforeExists !== "boolean" || typeof change.afterExists !== "boolean") throw new Error("invalid journal");
    }
    return journal;
  } catch {
    throw new Error("直接存储事务恢复失败");
  }
}

function writeDirectStoreJournal(journal: DirectStoreJournal) {
  const targetDir = directStoreDirectory();
  if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
  writeDirectStoreFile(directStoreTransactionJournalPath(), journal);
}

function deleteDirectStoreJournal() {
  const journalPath = directStoreTransactionJournalPath();
  if (fs.existsSync(journalPath)) deleteDirectStoreFile(journalPath);
}

function applyDirectStoreJournal(journal: DirectStoreJournal, valueName: "before" | "after") {
  const targetDir = directStoreDirectory();
  if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
  for (const change of journal.changes) {
    const exists = valueName === "before" ? change.beforeExists : change.afterExists;
    const value = valueName === "before" ? change.before : change.after;
    const targetPath = directStorePath(change.key);
    if (!exists) {
      if (fs.existsSync(targetPath)) deleteDirectStoreFile(targetPath);
      continue;
    }
    writeDirectStoreFile(targetPath, value);
  }
}

async function withDirectStoreLock<T>(operation: () => T | Promise<T>): Promise<T> {
  ensureDirectStoreDirectory();
  const lockPath = directStoreLockPath();
  let fileDescriptor: number | undefined;
  let lockOwned = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fileDescriptor = fs.openSync(lockPath, "wx", 0o600);
      lockOwned = true;
      fs.writeFileSync(fileDescriptor, JSON.stringify({ pid: process.pid, createdAt: Date.now() }));
      fs.fsyncSync(fileDescriptor);
      fs.closeSync(fileDescriptor);
      fileDescriptor = undefined;
      fsyncDirectory(directStoreDirectory());
      break;
    } catch (error) {
      if (fileDescriptor !== undefined) {
        fs.closeSync(fileDescriptor);
        fileDescriptor = undefined;
      }
      if (lockOwned) {
        try {
          if (fs.existsSync(lockPath)) deleteDirectStoreFile(lockPath);
        } finally {
          lockOwned = false;
        }
        throw error;
      }
      if (!isAlreadyExistsError(error) || !recoverStaleDirectStoreLock(lockPath) || attempt === 1) {
        throw new Error("本机直接存储正被其他进程占用，请稍后重试");
      }
    }
  }
  try {
    return await operation();
  } finally {
    if (lockOwned && fs.existsSync(lockPath)) deleteDirectStoreFile(lockPath);
  }
}

function recoverStaleDirectStoreLock(lockPath: string) {
  try {
    const metadata = JSON.parse(fs.readFileSync(lockPath, "utf8")) as { pid?: unknown; createdAt?: unknown };
    const pid = typeof metadata.pid === "number" && Number.isInteger(metadata.pid) && metadata.pid > 0 ? metadata.pid : undefined;
    const createdAt = typeof metadata.createdAt === "number" ? metadata.createdAt : 0;
    if (pid && isProcessAlive(pid)) return false;
    if (!pid && Date.now() - createdAt < directStoreLockStaleMs) return false;
    deleteDirectStoreFile(lockPath);
    return true;
  } catch {
    try {
      const lockAgeMs = Date.now() - fs.statSync(lockPath).mtimeMs;
      if (lockAgeMs < directStoreLockStaleMs) return false;
      deleteDirectStoreFile(lockPath);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
  }
}

function isProcessAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function isAlreadyExistsError(error: unknown) {
  return (error as NodeJS.ErrnoException | undefined)?.code === "EEXIST";
}

function ensureDirectStoreDirectory() {
  const directory = directStoreDirectory();
  if (!fs.existsSync(directory)) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fsyncDirectory(path.dirname(directory));
  }
}

function ensureDirectStoreFileDirectory(targetPath: string) {
  const directory = path.dirname(targetPath);
  const missingDirectories: string[] = [];
  let current = directory;
  while (!fs.existsSync(current)) {
    missingDirectories.unshift(current);
    const parent = path.dirname(current);
    if (parent === current) throw new Error("本机存储目录不可用");
    current = parent;
  }
  for (const missingDirectory of missingDirectories) {
    fs.mkdirSync(missingDirectory, { mode: 0o700 });
    fsyncDirectory(path.dirname(missingDirectory));
    fsyncDirectory(missingDirectory);
  }
}

function writeDirectStoreFile(targetPath: string, value: unknown) {
  ensureDirectStoreDirectory();
  ensureDirectStoreFileDirectory(targetPath);
  const tempPath = `${targetPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  let fileDescriptor: number | undefined;
  try {
    fileDescriptor = fs.openSync(tempPath, "wx", 0o600);
    fs.writeFileSync(fileDescriptor, JSON.stringify(value, null, 2));
    fs.fsyncSync(fileDescriptor);
    fs.closeSync(fileDescriptor);
    fileDescriptor = undefined;
    fs.renameSync(tempPath, targetPath);
    fsyncDirectory(path.dirname(targetPath));
  } finally {
    if (fileDescriptor !== undefined) fs.closeSync(fileDescriptor);
    if (fs.existsSync(tempPath)) {
      fs.rmSync(tempPath);
      fsyncDirectory(path.dirname(tempPath));
    }
  }
}

function deleteDirectStoreFile(targetPath: string) {
  fs.rmSync(targetPath);
  const parentDirectory = path.dirname(targetPath);
  fsyncDirectory(parentDirectory);
  removeEmptyLocalMediaAncestors(parentDirectory);
}

/**
 * A direct media record is nested by task/frame.  After durable file removal,
 * remove only empty frame and task directories, syncing each parent change.
 * The media root itself remains as the stable traversal boundary for recovery.
 */
function removeEmptyLocalMediaAncestors(startDirectory: string) {
  const mediaRoot = path.resolve(localMediaDirectory());
  let directory = path.resolve(startDirectory);
  while (directory !== mediaRoot && path.dirname(directory) !== directory && path.relative(mediaRoot, directory) && !path.relative(mediaRoot, directory).startsWith(`..${path.sep}`) && path.relative(mediaRoot, directory) !== "..") {
    try {
      if (fs.readdirSync(directory).length !== 0) return;
      const parentDirectory = path.dirname(directory);
      fs.rmdirSync(directory);
      fsyncDirectory(parentDirectory);
      directory = parentDirectory;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        directory = path.dirname(directory);
        continue;
      }
      return;
    }
  }
}

function fsyncDirectory(directory: string) {
  const fileDescriptor = fs.openSync(directory, "r");
  try {
    fs.fsyncSync(fileDescriptor);
  } finally {
    fs.closeSync(fileDescriptor);
  }
}

function decodeDirectStoreKey(fileName: string): string[] {
  try {
    const key = Buffer.from(fileName.slice(0, -5), "base64url").toString("utf8");
    assertStoreKey(key);
    return [key];
  } catch {
    return [];
  }
}

function listLocalMediaKeys() {
  const root = localMediaDirectory();
  if (!fs.existsSync(root)) return [];
  const keys: string[] = [];
  for (const taskEntry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!taskEntry.isDirectory() || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(taskEntry.name)) continue;
    const taskDirectory = path.join(root, taskEntry.name);
    for (const frameEntry of fs.readdirSync(taskDirectory, { withFileTypes: true })) {
      if (!frameEntry.isDirectory() || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(frameEntry.name)) continue;
      const frameDirectory = path.join(taskDirectory, frameEntry.name);
      for (const variant of ["thumbnail", "exported"] as const) {
        if (fs.existsSync(path.join(frameDirectory, `${variant}.json`))) {
          keys.push(`media:${taskEntry.name}:${frameEntry.name}:${variant}`);
        }
      }
    }
  }
  return keys;
}

function readReviewStoreValue<T>() {
  const targetPath = dbPath();
  const targetDir = path.dirname(targetPath);
  if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
  if (!fs.existsSync(targetPath)) writeJsonFileAtomic(targetPath, initialJsonDb(targetPath));
  return JSON.parse(fs.readFileSync(targetPath, "utf8")) as T;
}

function readDirectStoreValue<T>(key: string): T | undefined {
  const targetPath = directStorePath(key);
  if (!fs.existsSync(targetPath)) return undefined;
  return JSON.parse(fs.readFileSync(targetPath, "utf8")) as T;
}

function storedUpdatedAt(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const updatedAt = (value as { updatedAt?: unknown }).updatedAt;
  return typeof updatedAt === "string" ? updatedAt : undefined;
}

function matchesExpectedUpdatedAt(value: unknown, expectedUpdatedAt: string | undefined) {
  return expectedUpdatedAt === undefined ? value === undefined : storedUpdatedAt(value) === expectedUpdatedAt;
}

function hasExpectedUpdatedAt(options: StoreWriteOptions | undefined): options is Required<StoreWriteOptions> {
  return options !== undefined && Object.hasOwn(options, "expectedUpdatedAt");
}

function enqueueDirectStoreRead<T>(operation: () => T | Promise<T>): Promise<T> {
  const result = directStoreMutationQueue.then(operation, operation);
  directStoreMutationQueue = result.catch(() => undefined);
  return result;
}

function enqueueDirectStoreMutation<T>(operation: () => T | Promise<T>): Promise<T> {
  return enqueueDirectStoreRead(operation);
}

function writeJsonFileAtomic(targetPath: string, value: unknown, mode?: number) {
  const tempPath = `${targetPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    if (mode === undefined) fs.writeFileSync(tempPath, JSON.stringify(value, null, 2));
    else fs.writeFileSync(tempPath, JSON.stringify(value, null, 2), { mode });
    fs.renameSync(tempPath, targetPath);
  } finally {
    if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
  }
}

type CancelablePostgresPromise<T> = Promise<T> & { cancel?: () => void };

async function withPostgresTimeout<T>(operation: CancelablePostgresPromise<T>): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      let settled = false;
      operation.then(
        (value) => {
          if (settled) return;
          settled = true;
          resolve(value);
        },
        (error) => {
          if (settled) return;
          settled = true;
          reject(error);
        }
      );
      timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          operation.cancel?.();
        } catch {
          // The request still fails closed even if the driver cannot send a cancellation packet.
        }
        reject(new Error("数据库连接超时，请检查 Supabase DATABASE_URL 或连接池状态"));
      }, postgresTimeoutMs);
    });
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export async function runPostgresStorageTransaction<T>(
  sql: Sql,
  operation: (transactionSql: TransactionSql) => T | Promise<T>
): Promise<T> {
  const result = await sql.begin(async (transactionSql) => {
    const timeoutValue = String(postgresTimeoutMs);
    await transactionSql`select set_config('statement_timeout', ${timeoutValue}, true)`;
    await transactionSql`select set_config('lock_timeout', ${timeoutValue}, true)`;
    await transactionSql`select set_config('idle_in_transaction_session_timeout', ${String(postgresIdleTransactionTimeoutMs)}, true)`;
    return operation(transactionSql);
  });
  return result as T;
}

export async function mutateDb<T>(mutator: (db: Database) => T | Promise<T>): Promise<T> {
  assertDurableMutationStorage();
  const url = databaseUrl();
  if (url) {
    await ensurePostgresSchema(url);
    const startedAt = Date.now();
    const timings = { lockMs: 0, readMs: 0, mutateMs: 0, prepareMs: 0, writeMs: 0 };
    let payload = { tasks: 0, frames: 0, imageCharacters: 0 };
    let mutatorStarted = false;
    try {
      let transactionResult: T | undefined;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const sql = getPostgresClient(url);
        try {
          transactionResult = await runPostgresStorageTransaction(sql, async (transactionSql) => {
            let phaseStartedAt = Date.now();
            await transactionSql`select pg_advisory_xact_lock(hashtext(${storeKey}))`;
            timings.lockMs = Date.now() - phaseStartedAt;
            phaseStartedAt = Date.now();
            const rows = await transactionSql`select value from emke_design_review_store where key = ${storeKey} limit 1 for update`;
            timings.readMs = Date.now() - phaseStartedAt;
            const db = migrateDatabaseForStorage(rows[0]?.value).database;
            const beforeDatabase = structuredClone(db);
            phaseStartedAt = Date.now();
            mutatorStarted = true;
            const result = await mutator(db);
            timings.mutateMs = Date.now() - phaseStartedAt;
            phaseStartedAt = Date.now();
            const persisted = migrateDatabaseForStorage(db).database;
            assertRecycledProjectsFrozen(beforeDatabase, persisted);
            payload = databasePayloadSummary(persisted);
            timings.prepareMs = Date.now() - phaseStartedAt;
            phaseStartedAt = Date.now();
            await transactionSql`
              insert into emke_design_review_store (key, value, updated_at)
              values (${storeKey}, ${transactionSql.json(persisted as postgres.JSONValue)}, now())
              on conflict (key) do update set value = excluded.value, updated_at = now()
            `;
            timings.writeMs = Date.now() - phaseStartedAt;
            return result;
          });
          break;
        } catch (error) {
          if (isTransientDatabaseError(error)) recyclePostgresClient(url, sql);
          if (attempt === 0 && isTransientDatabaseError(error) && !mutatorStarted) {
            Object.assign(timings, { lockMs: 0, readMs: 0, mutateMs: 0, prepareMs: 0, writeMs: 0 });
            continue;
          }
          throw error;
        }
      }
      const totalMs = Date.now() - startedAt;
      if (process.env.VERCEL === "1" && totalMs >= 1_000) logDatabaseWrite("review_store_write", totalMs, timings, payload);
      return transactionResult as T;
    } catch (error) {
      logDatabaseWrite("review_store_write_failed", Date.now() - startedAt, timings, payload);
      throw error;
    }
  }
  const runMutation = async () => {
    const db = await readJsonDatabase();
    const beforeDatabase = structuredClone(db);
    const result = await mutator(db);
    assertRecycledProjectsFrozen(beforeDatabase, db);
    await writeDb(db);
    return result;
  };
  const result = mutationQueue.then(runMutation, runMutation);
  mutationQueue = result.catch(() => undefined);
  return result;
}

function databasePayloadSummary(db: Database) {
  return {
    tasks: db.tasks.length,
    frames: db.frames.length,
    imageCharacters: db.frames.reduce((total, frame) => (
      total + (frame.exportedImageUrl?.length ?? 0) + (frame.thumbnailUrl?.length ?? 0)
    ), 0)
  };
}

function isRecycledTaskMediaAccess(value: unknown, taskId: string): value is { taskId: string; state: "recycled"; version: number; updatedAt: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const access = value as { taskId?: unknown; state?: unknown; version?: unknown; updatedAt?: unknown };
  return access.taskId === taskId && access.state === "recycled" && Number.isSafeInteger(access.version) && Number(access.version) >= 1 && typeof access.updatedAt === "string" && Number.isFinite(Date.parse(access.updatedAt));
}

function assertDatabaseMutationIsAllowed(before: Database, after: Database, restorePermit?: RestorePermit, purgePermit?: PurgePermit) {
  if (restorePermit) {
    if (!restorePermit.expectedDatabase || !isDeepStrictEqual(restorePermit.expectedDatabase, after)) {
      throw new RecycledProjectMutationError();
    }
    return;
  }
  if (purgePermit?.expectedDatabase) {
    if (!isDeepStrictEqual(purgePermit.expectedDatabase, after) || !hasCompletePurge(before, after, purgePermit.taskId)) {
      throw new RecycledProjectMutationError();
    }
    return;
  }
  assertRecycledProjectsFrozen(before, after);
}

/**
 * This is the storage-level late-writer fence. It deliberately runs after a
 * legacy callback mutates its in-memory snapshot but before either local or
 * PostgreSQL storage is written, so old deployments cannot revive or append
 * content to a recycled project.
 */
function assertRecycledProjectsFrozen(before: Database, after: Database) {
  const nextTasksById = new Map(after.tasks.map((task) => [task.id, task]));
  for (const task of before.tasks) {
    if (task.status !== "recycled") continue;
    const nextTask = nextTasksById.get(task.id);
    if (!nextTask || !isDeepStrictEqual(task, nextTask) || !isDeepStrictEqual(projectContent(before, task.id), projectContent(after, task.id))) {
      throw new RecycledProjectMutationError();
    }
  }
}

function projectContent(database: Database, taskId: string) {
  return {
    submissions: database.submissions.filter((item) => item.taskId === taskId),
    frames: database.frames.filter((item) => item.taskId === taskId),
    results: database.results.filter((item) => item.taskId === taskId),
    issues: database.issues.filter((item) => item.taskId === taskId),
    issueModerations: database.issueModerations.filter((item) => item.taskId === taskId),
    operationReviews: database.operationReviews.filter((item) => item.taskId === taskId),
    reviewReturns: database.reviewReturns.filter((item) => item.taskId === taskId),
    finalReviewShares: database.finalReviewShares.filter((item) => item.taskId === taskId),
    finalReviewAnnotations: database.finalReviewAnnotations.filter((item) => item.taskId === taskId),
    directorDecisions: database.directorDecisions.filter((item) => item.taskId === taskId),
    logs: database.logs.filter((item) => item.taskId === taskId),
    jobs: database.jobs.filter((item) => item.taskId === taskId)
  };
}

const purgeProjectArrays = [
  "submissions",
  "frames",
  "results",
  "issues",
  "issueModerations",
  "operationReviews",
  "reviewReturns",
  "finalReviewShares",
  "finalReviewAnnotations",
  "directorDecisions",
  "logs",
  "jobs"
] as const;
const purgeReferenceKeys = new Set([
  "taskId",
  "frameId",
  "submissionId",
  "reviewResultId",
  "issueId",
  "finalReviewShareId",
  "shareId",
  "annotationId",
  "operationReviewId",
  "reviewReturnId",
  "directorDecisionId",
  "jobId"
]);

function capturePurgedProjectRecords(database: Database, taskId: string) {
  const owned = new Set<string>([taskId]);
  const selected = new Set<object>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const name of purgeProjectArrays) {
      for (const item of database[name] as Array<Record<string, unknown>>) {
        if (selected.has(item) || !referencesPurgedProject(item, taskId, owned)) continue;
        selected.add(item);
        if (typeof item.id === "string" && !owned.has(item.id)) {
          owned.add(item.id);
          changed = true;
        }
      }
    }
  }
  return { owned, selected };
}

/** The named purge helper owns every core array mutation; callers never receive the database. */
function removePurgedProjectContent(database: Database, taskId: string) {
  const { selected } = capturePurgedProjectRecords(database, taskId);
  database.tasks = database.tasks.filter((task) => task.id !== taskId);
  for (const name of purgeProjectArrays) {
    const rows = database[name] as Array<Record<string, unknown>>;
    (database as unknown as Record<string, unknown>)[name] = rows.filter((item) => !selected.has(item));
  }
}

function hasCompletePurge(before: Database, after: Database, taskId: string) {
  const task = before.tasks.find((item) => item.id === taskId);
  if (!task || task.status !== "recycled" || after.tasks.some((item) => item.id === taskId) || !isDeepStrictEqual(before.sessions, after.sessions)) return false;
  const { owned, selected } = capturePurgedProjectRecords(before, taskId);
  for (const name of purgeProjectArrays) {
    const afterRows = after[name] as Array<Record<string, unknown>>;
    if (afterRows.some((item) => selected.has(item) || referencesPurgedProject(item, taskId, owned))) return false;
  }
  return true;
}

function deletionCertificateStoreKey(taskId: string) {
  return `deletion-certificate:${taskId}`;
}

/**
 * A certificate is a permanent tombstone. This local check is deliberately
 * below the generic review-document writers, rather than only below purge,
 * so a stale in-memory snapshot cannot recreate its task after the purge has
 * committed. The caller holds the direct-store lock whenever an overlay is
 * supplied, which also closes the check/write gap for local storage.
 */
function assertDatabaseDoesNotRevivePurgedProjectsInLocalStore(database: Database, overlay?: Map<string, unknown>) {
  for (const task of database.tasks) {
    const key = deletionCertificateStoreKey(task.id);
    const certificate = overlay?.has(key) ? overlay.get(key) : readDirectStoreValue(key);
    if (certificate !== undefined) throw new RecycledProjectMutationError();
  }
}

function referencesPurgedProject(item: Record<string, unknown>, taskId: string, owned: Set<string>) {
  if (item.taskId === taskId) return true;
  return [...purgeReferenceKeys].some((key) => key !== "taskId" && typeof item[key] === "string" && owned.has(item[key] as string));
}

function logDatabaseWrite(
  event: "review_store_write" | "review_store_write_failed",
  totalMs: number,
  timings: { lockMs: number; readMs: number; mutateMs: number; prepareMs: number; writeMs: number },
  payload: { tasks: number; frames: number; imageCharacters: number }
) {
  console.info(JSON.stringify({ event, totalMs, ...timings, ...payload }));
}

export async function mutateSessions<T>(mutator: (sessions: ReviewSession[]) => T | Promise<T>): Promise<T> {
  assertDurableMutationStorage();
  const url = databaseUrl();
  if (url) {
    await ensurePostgresSchema(url);
    const transactionResult = await withPostgresWriteClient(url, (sql) => runPostgresStorageTransaction(sql, async (transactionSql) => {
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

export function migrateDatabaseForStorage(input: unknown) {
  const leakedSecrets = scanLegacyFinalReviewSecrets(input);
  const sanitized = stripLegacyFinalReviewSecrets(input);
  const database = normalizeDatabase(sanitized.value);
  retireSharesExposedByLegacySecrets(database, leakedSecrets);
  if (sanitized.sensitiveDetected && !database.logs.some((item) => item.id === "log_final_review_secret_rotation_v1")) {
    database.logs.unshift({
      id: "log_final_review_secret_rotation_v1",
      actorName: "系统",
      actorRole: "管理员",
      action: "检测到旧终审凭证资料；需要轮换终审链接签名密钥",
      createdAt: now()
    });
  }
  return {
    database,
    changed: !isDeepStrictEqual(storageComparable(input ?? {}), storageComparable(database)),
    sensitiveDetected: sanitized.sensitiveDetected
  };
}

type LegacyFinalReviewSecretScan = {
  publicIds: Set<string>;
  unmappedSignatureDetected: boolean;
};

function scanLegacyFinalReviewSecrets(input: unknown): LegacyFinalReviewSecretScan {
  const publicIds = new Set<string>();
  const inputRecord = input && typeof input === "object" && !Array.isArray(input)
    ? input as Record<string, unknown>
    : {};
  const inputSchemaVersion = typeof inputRecord.schemaVersion === "number" ? inputRecord.schemaVersion : 0;
  let unmappedSignatureDetected = inputSchemaVersion < CURRENT_DATABASE_SCHEMA_VERSION;
  const credentialPattern = /([A-Za-z0-9_-]{16,128})[.#]([A-Za-z0-9_-]{43})/g;
  const visit = (value: unknown, keyHint = "") => {
    if (typeof value === "string") {
      let foundCredential = false;
      for (const match of value.matchAll(credentialPattern)) {
        foundCredential = true;
        publicIds.add(match[1]);
      }
      if (!foundCredential && /signature/i.test(keyHint) && isCanonicalFinalReviewSignature(value)) {
        unmappedSignatureDetected = true;
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const nested of value) visit(nested, keyHint);
      return;
    }
    if (!value || typeof value !== "object") return;
    for (const [key, nested] of Object.entries(value)) visit(nested, key);
  };
  visit(input);
  return { publicIds, unmappedSignatureDetected };
}

function isCanonicalFinalReviewSignature(value: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) return false;
  const decoded = Buffer.from(value, "base64url");
  return decoded.length === 32 && decoded.toString("base64url") === value;
}

function retireSharesExposedByLegacySecrets(database: Database, scan: LegacyFinalReviewSecretScan) {
  const shares = database.finalReviewShares.filter((share) => (
    (share.status === "active" || share.status === "paused" || share.status === "expired") &&
    (scan.unmappedSignatureDetected || scan.publicIds.has(share.publicId))
  ));
  if (shares.length === 0) return;
  const changedAt = now();
  const pausedTaskRounds = new Set<string>();
  const shareIds = new Set<string>();
  const affectedTaskIds = new Set<string>();
  for (const share of shares) {
    shareIds.add(share.id);
    if (share.taskId) affectedTaskIds.add(share.taskId);
    if (share.status === "paused") pausedTaskRounds.add(`${share.taskId}:${share.submissionRound}`);
  }
  for (const share of shares) {
    share.status = "revoked";
    share.lastActionAt = changedAt;
    share.completedAt = changedAt;
    delete share.outcome;
  }
  for (const annotation of database.finalReviewAnnotations) {
    if (!annotation.draft || !shareIds.has(annotation.shareId)) continue;
    annotation.status = "cancelled";
    annotation.draft = false;
    annotation.updatedAt = changedAt;
    annotation.cancelledAt = changedAt;
    annotation.cancelledReason = "旧终审凭证迁移后安全停用";
    annotation.cancelledByName = "系统";
    annotation.cancelledByRole = "管理员";
  }
  const tasksById = new Map(database.tasks.map((task) => [task.id, task]));
  for (const taskRound of pausedTaskRounds) {
    const separator = taskRound.lastIndexOf(":");
    const taskId = taskRound.slice(0, separator);
    const submissionRound = Number(taskRound.slice(separator + 1));
    for (const reviewReturn of database.reviewReturns) {
      if (
        reviewReturn.taskId === taskId &&
        reviewReturn.submissionRound === submissionRound &&
        reviewReturn.status === "open" &&
        reviewReturn.kind === "review_supplement" &&
        reviewReturn.fromStage === "final_review" &&
        reviewReturn.targetStage === "operation_review" &&
        reviewReturn.resumeStage === "final_review"
      ) {
        reviewReturn.status = "resolved";
        reviewReturn.resolvedAt = changedAt;
      }
    }
    const task = tasksById.get(taskId);
    if (task?.status === "operation_review") {
      task.status = "final_review";
      task.updatedAt = changedAt;
    }
  }
  for (const taskId of affectedTaskIds) {
    const id = `log_final_review_exposed_share_retired_v2:${taskId}`;
    if (database.logs.some((item) => item.id === id)) continue;
    database.logs.unshift({
      id,
      taskId,
      actorName: "系统",
      actorRole: "管理员",
      action: "检测到旧终审凭证；已停用相关终审分享并取消未提交草稿，需要重新生成链接并轮换终审链接签名密钥",
      createdAt: changedAt
    });
  }
}

function storageComparable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(storageComparable);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([, nested]) => nested !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, nested]) => [key, storageComparable(nested)]));
}

function normalizeDatabase(input: unknown): Database {
  const db = (input && typeof input === "object" && !Array.isArray(input) ? input : {}) as Partial<Database>;
  const tasks = (Array.isArray(db.tasks) ? db.tasks : []).map((task) => ({
    ...task,
    writeGeneration: Number.isSafeInteger((task as ReviewTask).writeGeneration) && ((task as ReviewTask).writeGeneration ?? 0) >= 1 ? (task as ReviewTask).writeGeneration : 1,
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
    schemaVersion: CURRENT_DATABASE_SCHEMA_VERSION,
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
    if (share.status === "approved" || share.status === "revision_requested") continue;
    if (share.status === "revoked" || share.status === "expired") {
      delete share.outcome;
      continue;
    }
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

function stripLegacyFinalReviewSecrets(input: unknown): { value: unknown; sensitiveDetected: boolean } {
  let sensitiveDetected = false;
  const finalReviewUrl = /(?:https?:\/\/[^\s"'<>]+)?\/final-review\/[A-Za-z0-9_-]{16,128}[.#][A-Za-z0-9_-]{43}/g;
  const finalReviewCredential = /[A-Za-z0-9_-]{16,128}[.#][A-Za-z0-9_-]{43}/g;
  const visit = (value: unknown): unknown => {
    if (typeof value === "string") {
      const cleaned = value
        .replace(finalReviewUrl, "[已移除旧终审链接]")
        .replace(finalReviewCredential, "[已移除旧终审凭证]");
      if (cleaned !== value) sensitiveDetected = true;
      return cleaned;
    }
    if (Array.isArray(value)) return value.map(visit);
    if (!value || typeof value !== "object") return value;
    const cleaned: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      if (/credential|signature/i.test(key)) {
        sensitiveDetected = true;
        continue;
      }
      cleaned[key] = visit(nested);
    }
    return cleaned;
  };
  return { value: visit(input), sensitiveDetected };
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
