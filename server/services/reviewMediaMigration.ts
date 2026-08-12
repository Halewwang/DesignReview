import crypto from "node:crypto";
import { mutateDbWithStore, mutateDirectStore, readDb, type DirectStoreTransaction } from "../db.js";
import type { ReviewFrame } from "../types.js";
import { cleanupOrphanedReviewMedia, cleanupReviewMediaIfUnreferenced, putReviewMedia, ReviewMediaConflictError, verifyReviewMedia, withReviewFrameMediaReference, type ReviewMediaReceipt } from "./reviewMedia.js";

export type MediaMigrationReport = {
  scannedFrames: number;
  migratedFrames: number;
  deduplicatedVariants: number;
  skippedFrames: number;
  remainingInlineCharacters: number;
  complete: boolean;
};

export type PreparedInlineFrameMedia = { frame: ReviewFrame; receipts: ReviewMediaReceipt[]; deduplicatedVariants: number };

export class MediaMigrationIncompleteError extends Error {
  code = "MEDIA_MIGRATION_INCOMPLETE";
  constructor() { super("媒体迁移尚未完成，请修正无效历史媒体后重试"); this.name = "MediaMigrationIncompleteError"; }
}

export class MediaCleanupError extends Error {
  code = "MEDIA_CLEANUP_FAILED";
  constructor() { super("媒体清理未完成，请稍后重试"); this.name = "MediaCleanupError"; }
}
export class MediaMigrationBusyError extends Error {
  code = "MEDIA_MIGRATION_BUSY";
  constructor() { super("媒体迁移正在运行，请稍后重试"); this.name = "MediaMigrationBusyError"; }
}

const migrationLeaseKey = "media-migration:lease";
const migrationLeaseMs = 60_000;
const migrationLeaseHeartbeatMs = 20_000;
let beforeCoreCommitForTest: ((frame: ReviewFrame) => void | Promise<void>) | undefined;

export function setMediaMigrationBeforeCoreCommitForTest(observer: ((frame: ReviewFrame) => void | Promise<void>) | undefined) {
  beforeCoreCommitForTest = observer;
}

/** Writes each valid inline URL first and returns a core-safe, reference-only clone. */
export async function prepareInlineFrameMedia(frame: ReviewFrame): Promise<PreparedInlineFrameMedia> {
  let next = { ...frame };
  const receipts: ReviewMediaReceipt[] = [];
  try {
    for (const variant of ["thumbnail", "exported"] as const) {
      const field = variant === "thumbnail" ? "thumbnailUrl" : "exportedImageUrl";
      const dataUrl = next[field];
      if (!isDataUrl(dataUrl)) continue;
      const input = { taskId: frame.taskId, frameId: frame.id, variant, dataUrl, width: positiveDimension(frame.width), height: positiveDimension(frame.height) };
      let receipt: ReviewMediaReceipt;
      try { receipt = await putReviewMedia(input); }
      catch (error) {
        if (!(error instanceof ReviewMediaConflictError)) throw error;
        const currentRecovered = await cleanupOrphanedReviewMedia(frame.taskId, frame.id, variant);
        const peerRecovered = currentRecovered.deleted
          ? currentRecovered
          : await cleanupOrphanedReviewMedia(frame.taskId, frame.id, variant === "thumbnail" ? "exported" : "thumbnail");
        if (!currentRecovered.deleted && !peerRecovered.deleted) throw error;
        receipt = await putReviewMedia(input);
      }
      if (!(await verifyReviewMedia(receipt))) throw new Error("媒体验证失败");
      receipts.push(receipt);
      next = withReviewFrameMediaReference(next, variant, receipt.ref);
    }
    return { frame: next, receipts, deduplicatedVariants: receipts.length === 2 && !receipts[1]!.created ? 1 : 0 };
  } catch (error) {
    try { await cleanupPreparedReceipts(receipts); }
    catch (cleanupError) { throw cleanupError; }
    throw error;
  }
}

/** Runs one bounded, restart-safe batch with lease-fenced core replacement. */
export async function migrateReviewMediaStorage(options: { dryRun: boolean; batchSize: number }): Promise<MediaMigrationReport> {
  if (!Number.isSafeInteger(options.batchSize) || options.batchSize < 1 || options.batchSize > 100) throw new Error("迁移批次必须在 1-100 之间");
  if (options.dryRun) {
    const fresh = await readDb();
    return migrationReport(fresh, fresh.frames.filter(hasInlineMedia).length, 0, 0);
  }
  const leaseToken = await acquireMigrationLease();
  const heartbeat = startMigrationLeaseHeartbeat(leaseToken);
  let migratedFrames = 0;
  let deduplicatedVariants = 0;
  let skippedFrames = 0;
  let scannedFrames = 0;
  try {
    await heartbeat.checkpoint();
    const source = await readDb();
    const sourceTasksById = new Map(source.tasks.map((task) => [task.id, task]));
    const candidates = source.frames.filter(hasInlineMedia).slice(0, options.batchSize);
    scannedFrames += candidates.length;
    for (const frame of candidates) {
        const expectedWriteGeneration = sourceTasksById.get(frame.taskId)?.writeGeneration ?? 1;
        await heartbeat.checkpoint();
        let prepared: PreparedInlineFrameMedia;
        try { prepared = await prepareInlineFrameMedia(frame); }
        catch (error) {
          if (error instanceof MediaCleanupError) throw error;
          throw new MediaMigrationIncompleteError();
        }
        if (prepared.receipts.length === 0) { skippedFrames += 1; continue; }
        try {
          await beforeCoreCommitForTest?.(structuredClone(frame));
          await heartbeat.checkpoint();
          const changed = await mutateDbWithStore([migrationLeaseKey], ({ database, store }) => {
            assertMigrationLease(store, leaseToken);
            const task = new Map(database.tasks.map((candidate) => [candidate.id, candidate])).get(frame.taskId);
            if (!task || task.status === "recycled" || (task.writeGeneration ?? 1) !== expectedWriteGeneration) return false;
            const current = database.frames.find((candidate) => candidate.id === frame.id && candidate.taskId === frame.taskId && candidate.submissionRound === frame.submissionRound);
            if (!current || !sameMediaPreimage(current, frame)) return false;
            applyPreparedMediaFields(current, prepared.frame);
            return true;
          });
          if (!changed) {
            skippedFrames += 1;
            throw new MediaMigrationIncompleteError();
          }
          migratedFrames += 1;
          deduplicatedVariants += prepared.deduplicatedVariants;
        } catch (error) {
          await cleanupPreparedReceipts(prepared.receipts);
          throw error;
        }
    }
    await heartbeat.checkpoint();
    const fresh = await readDb();
    const report = migrationReport(fresh, scannedFrames, migratedFrames, deduplicatedVariants, skippedFrames);
    return report;
  } finally {
    await heartbeat.stop();
    await releaseMigrationLease(leaseToken);
  }
}

function applyPreparedMediaFields(current: ReviewFrame, prepared: ReviewFrame) {
  for (const field of ["thumbnailUrl", "exportedImageUrl", "thumbnailMedia", "exportedMedia"] as const) {
    if (prepared[field] === undefined) delete current[field];
    else Object.assign(current, { [field]: structuredClone(prepared[field]) });
  }
}

function migrationReport(fresh: Awaited<ReturnType<typeof readDb>>, scannedFrames: number, migratedFrames: number, deduplicatedVariants: number, skippedFrames = 0): MediaMigrationReport {
  const remainingInlineCharacters = fresh.frames.reduce((total, frame) => total + inlineCharacters(frame.thumbnailUrl) + inlineCharacters(frame.exportedImageUrl), 0);
  return {
    scannedFrames,
    migratedFrames,
    deduplicatedVariants,
    skippedFrames,
    remainingInlineCharacters,
    complete: remainingInlineCharacters === 0
  };
}

async function acquireMigrationLease() {
  const token = crypto.randomUUID();
  await mutateDirectStore([migrationLeaseKey], (store) => {
    const current = store.read<{ token?: unknown; expiresAt?: unknown }>(migrationLeaseKey);
    if (current && typeof current.expiresAt === "string" && Date.parse(current.expiresAt) > Date.now()) throw new MediaMigrationBusyError();
    store.write(migrationLeaseKey, { token, expiresAt: new Date(Date.now() + migrationLeaseMs).toISOString() });
  });
  return token;
}
async function renewMigrationLease(token: string) {
  await mutateDirectStore([migrationLeaseKey], (store) => {
    const current = store.read<{ token?: unknown }>(migrationLeaseKey);
    if (current?.token !== token) throw new MediaMigrationBusyError();
    store.write(migrationLeaseKey, { token, expiresAt: new Date(Date.now() + migrationLeaseMs).toISOString() });
  });
}

function assertMigrationLease(store: DirectStoreTransaction, token: string) {
  const current = store.read<{ token?: unknown; expiresAt?: unknown }>(migrationLeaseKey);
  if (current?.token !== token || typeof current.expiresAt !== "string" || Date.parse(current.expiresAt) <= Date.now()) throw new MediaMigrationBusyError();
}

function startMigrationLeaseHeartbeat(token: string) {
  let stopped = false;
  let failure: unknown;
  let pending = Promise.resolve();
  const enqueueRenewal = () => {
    pending = pending.then(async () => {
      if (stopped || failure) return;
      try { await renewMigrationLease(token); }
      catch (error) { failure = error; }
    });
    return pending;
  };
  const timer = setInterval(() => { void enqueueRenewal(); }, migrationLeaseHeartbeatMs);
  timer.unref?.();
  return {
    async checkpoint() {
      await enqueueRenewal();
      if (failure) throw failure;
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      await pending;
    }
  };
}
async function releaseMigrationLease(token: string) {
  await mutateDirectStore([migrationLeaseKey], (store) => {
    if (store.read<{ token?: unknown }>(migrationLeaseKey)?.token === token) store.delete(migrationLeaseKey);
  });
}

export async function cleanupPreparedReceipts(receipts: ReviewMediaReceipt[]) {
  const outcomes = await Promise.allSettled(receipts.filter((receipt) => receipt.created).map((receipt) => cleanupReviewMediaIfUnreferenced(receipt)));
  if (outcomes.some((outcome) => outcome.status === "rejected")) throw new MediaCleanupError();
}

export async function hydrateFrameMediaForAi(frame: ReviewFrame) {
  const { getReviewMediaByOpaqueId } = await import("./reviewMedia.js");
  const next = { ...frame };
  for (const variant of ["thumbnail", "exported"] as const) {
    const ref = variant === "thumbnail" ? next.thumbnailMedia : next.exportedMedia;
    if (!ref) continue;
    const record = await getReviewMediaByOpaqueId(ref.id);
    if (!record || record.mimeType !== ref.mimeType || record.sha256 !== ref.sha256 || record.width !== ref.width || record.height !== ref.height) throw new Error("审核媒体不可用，请重新提交");
    const url = `data:${record.mimeType};base64,${record.base64}`;
    if (variant === "thumbnail") next.thumbnailUrl = url;
    else next.exportedImageUrl = url;
  }
  return next;
}

function isDataUrl(value: unknown): value is string { return typeof value === "string" && value.startsWith("data:"); }
function inlineCharacters(value: unknown) { return isDataUrl(value) ? value.length : 0; }
function hasInlineMedia(frame: ReviewFrame) { return isDataUrl(frame.thumbnailUrl) || isDataUrl(frame.exportedImageUrl); }
function positiveDimension(value: number) { return Number.isSafeInteger(value) && value > 0 ? value : undefined; }
function sameMediaPreimage(current: ReviewFrame, before: ReviewFrame) {
  return current.thumbnailUrl === before.thumbnailUrl &&
    current.exportedImageUrl === before.exportedImageUrl &&
    current.thumbnailMedia?.id === before.thumbnailMedia?.id &&
    current.exportedMedia?.id === before.exportedMedia?.id &&
    current.width === before.width &&
    current.height === before.height;
}
