import crypto from "node:crypto";
import { DEFAULT_UPLOAD_DATA_URL_CHARACTER_BUDGET } from "../../src/shared/uploads.js";
import { listStoreKeys, mutateDbWithStore, mutateDirectStore, readStoreValue, StoreConflictError, type Database, type DirectStoreTransaction } from "../db.js";
import type { ReviewFrame, ReviewMediaBlob, ReviewMediaLocator, ReviewMediaRecord, ReviewMediaRef, TaskMediaAccess } from "../types.js";

type MediaVariant = "thumbnail" | "exported";
type Dimensions = Pick<ReviewMediaRef, "width" | "height">;

type TaskMediaIndexEntry = {
  recordKey: string;
  locatorKey: string;
  opaqueId: string;
  generation: string;
  blobKey: string;
};

type TaskMediaIndex = { taskId: string; entries: TaskMediaIndexEntry[] };
type MediaBlobIndex = { blobKey: string; entries: TaskMediaIndexEntry[] };

export type TaskMediaPurgePlan = {
  taskId: string;
  keys: string[];
  recordKeys: string[];
  locatorKeys: string[];
  blobIndexKeys: string[];
};

export type PutReviewMediaInput = {
  taskId: string;
  frameId: string;
  variant: MediaVariant;
  dataUrl: string;
  width?: number;
  height?: number;
};

export type ReviewMediaReceipt = {
  taskId: string;
  frameId: string;
  variant: MediaVariant;
  recordKey: string;
  opaqueId: string;
  ref: ReviewMediaRef;
  mimeType: string;
  expectedSha256: string;
  blobKey: string;
  width?: number;
  height?: number;
  generation: string;
  accessVersion: number;
  created: boolean;
  accessCreated: boolean;
};

const mediaIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const opaqueIdPattern = /^media_[A-Za-z0-9_-]{24,128}$/;
const generationPattern = /^[a-f0-9-]{36}$/;
const mediaStates = new Set<TaskMediaAccess["state"]>(["active", "recycled", "purged"]);
let accessRevalidationObserver: (() => void | Promise<void>) | undefined;

export function setReviewMediaAccessRevalidationObserverForTest(observer: (() => void | Promise<void>) | undefined) {
  accessRevalidationObserver = observer;
}

export class ReviewMediaConflictError extends StoreConflictError {
  constructor() {
    super();
    this.message = "媒体记录内容或引用已冲突，请刷新后重试";
    this.name = "ReviewMediaConflictError";
  }
}

export function mediaRecordKey(taskId: string, frameId: string, variant: MediaVariant) {
  return `media:${normalizeMediaId(taskId, "任务")}:${normalizeMediaId(frameId, "画面")}:${normalizeVariant(variant)}`;
}

export function taskMediaAccessKey(taskId: string) {
  return `media-access:${normalizeMediaId(taskId, "任务")}`;
}

export function mediaLocatorKey(opaqueId: string) {
  if (typeof opaqueId !== "string" || !opaqueIdPattern.test(opaqueId)) throw new Error("媒体 ID 格式无效");
  return `media-id:${opaqueId}`;
}

export function mediaBlobKey(mimeType: string, sha256: string) {
  if (!/^image\/(png|jpeg|webp)$/.test(mimeType) || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error("媒体 blob 键格式无效");
  return `media-blob:${mimeType.replace("/", "_")}:${sha256}`;
}

export function mediaBlobIndexKey(blobKey: string) {
  const parsed = parseBlobKey(blobKey);
  return `media-blob-index:${parsed.mimeKey}:${parsed.sha256}`;
}

function taskMediaIndexKey(taskId: string) {
  return `media-index:${normalizeMediaId(taskId, "任务")}`;
}

export function parseDataUrl(dataUrl: string) {
  if (typeof dataUrl !== "string" || dataUrl.length > maximumMediaDataUrlCharacters()) throw new Error("图片数据超过允许限制");
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]*={0,2})$/.exec(dataUrl);
  if (!match) throw new Error("图片数据或 MIME 类型无效");
  const base64 = match[2];
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length === 0 || bytes.toString("base64") !== base64) throw new Error("图片 base64 数据无效");
  return { mimeType: match[1], base64, bytes };
}

export function sha256Media(base64: string) {
  return crypto.createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex");
}

export async function putReviewMedia(input: PutReviewMediaInput): Promise<ReviewMediaReceipt> {
  const taskId = normalizeMediaId(input.taskId, "任务");
  const frameId = normalizeMediaId(input.frameId, "画面");
  const variant = normalizeVariant(input.variant);
  const { mimeType, base64 } = parseDataUrl(input.dataUrl);
  const expectedSha256 = sha256Media(base64);
  const dimensions = normalizeDimensions(input.width, input.height);
  const recordKey = mediaRecordKey(taskId, frameId, variant);
  const peerKey = mediaRecordKey(taskId, frameId, variant === "thumbnail" ? "exported" : "thumbnail");
  const accessKey = taskMediaAccessKey(taskId);
  const indexKey = taskMediaIndexKey(taskId);
  const certificateKey = `deletion-certificate:${taskId}`;
  const opaqueId = newOpaqueMediaId();
  const generation = crypto.randomUUID();
  const locatorKey = mediaLocatorKey(opaqueId);
  const blobKey = mediaBlobKey(mimeType, expectedSha256);
  const blobIndexKey = mediaBlobIndexKey(blobKey);

  return mutateDirectStore([certificateKey, recordKey, peerKey, accessKey, indexKey, locatorKey, blobKey, blobIndexKey], (store) => {
    // The deletion certificate is a permanent tombstone. It is read while
    // holding the same transaction locks as the prospective media records,
    // so a delayed upload cannot recreate media after a purge commits.
    if (store.read(certificateKey) !== undefined) throw new ReviewMediaConflictError();
    const current = normalizeRecord(store.read(recordKey));
    const peer = normalizeRecord(store.read(peerKey));
    const access = readTaskMediaAccessFromStore(store, taskId);
    if (access && access.state !== "active") throw new ReviewMediaConflictError();
    if (current && !sameMediaIdentity(current, mimeType, expectedSha256, dimensions)) throw new ReviewMediaConflictError();
    if (peer && peer.mimeType === mimeType && peer.sha256 === expectedSha256 && !sameDimensions(peer, dimensions)) throw new ReviewMediaConflictError();
    const canonical = current ?? (peer && sameMediaIdentity(peer, mimeType, expectedSha256, dimensions) ? peer : undefined);
    if (canonical) {
      if (!access) throw new ReviewMediaConflictError();
      const canonicalKey = current ? recordKey : peerKey;
      const taskIndex = normalizeTaskMediaIndex(store.read(indexKey), taskId);
      const blob = normalizeBlob(store.read(canonical.blobKey));
      const canonicalEntry = entryFromRecord(canonicalKey, canonical);
      const blobIndex = requireBlobIndex(store.read(mediaBlobIndexKey(canonical.blobKey)), canonical.blobKey);
      if (!blob || !sameBlob(blob, canonical.mimeType, canonical.sha256) || !taskIndex.entries.some((entry) => sameEntry(entry, canonicalEntry)) || !blobIndex.entries.some((entry) => sameEntry(entry, canonicalEntry))) throw new ReviewMediaConflictError();
      return receiptFromRecord(canonical, canonicalKey, access, false, false);
    }

    const nextAccess = access ?? newTaskMediaAccess(taskId);
    const ref = mediaReference(opaqueId, mimeType, expectedSha256, dimensions);
    const record: ReviewMediaRecord = { ...ref, taskId, frameId, variant, blobKey, generation };
    const locator: ReviewMediaLocator = { opaqueId, taskId, frameId, variant, recordKey, mimeType, sha256: expectedSha256, ...dimensions, generation };
    const entry = entryFromRecord(recordKey, record);
    const taskIndex = normalizeTaskMediaIndex(store.read(indexKey), taskId);
    const blobValue = store.read(blobKey);
    const blob = normalizeBlob(blobValue);
    const blobIndexValue = store.read(blobIndexKey);
    const blobIndex = blob ? requireBlobIndex(blobIndexValue, blobKey) : normalizeBlobIndex(blobIndexValue, blobKey);
    if (blob && !sameBlob(blob, mimeType, expectedSha256)) throw new ReviewMediaConflictError();
    if (!blob && blobIndexValue !== undefined) throw new ReviewMediaConflictError();
    store.write(recordKey, record);
    store.write(locatorKey, locator);
    store.write(indexKey, withIndexedEntry(taskIndex, entry));
    if (!blob) store.write(blobKey, { mimeType, sha256: expectedSha256, base64 } satisfies ReviewMediaBlob);
    store.write(blobIndexKey, withIndexedEntry(blobIndex, entry));
    if (!access) store.write(accessKey, nextAccess);
    return receiptFromRecord(record, recordKey, nextAccess, true, !access);
  });
}

export function readTaskMediaAccessFromStore(store: DirectStoreTransaction, taskIdInput: string) {
  const taskId = normalizeMediaId(taskIdInput, "任务");
  return normalizeTaskMediaAccess(store.read(taskMediaAccessKey(taskId)), taskId);
}

export function transitionTaskMediaAccessInStore(
  store: DirectStoreTransaction,
  input: { taskId: string; expectedState?: TaskMediaAccess["state"] | undefined; state: TaskMediaAccess["state"]; now: string }
) {
  const taskId = normalizeMediaId(input.taskId, "任务");
  if (!mediaStates.has(input.state) || !Number.isFinite(Date.parse(input.now))) throw new ReviewMediaConflictError();
  const accessKey = taskMediaAccessKey(taskId);
  const current = readTaskMediaAccessFromStore(store, taskId);
  if (input.expectedState !== undefined && current?.state !== input.expectedState) throw new ReviewMediaConflictError();
  if (current?.state === input.state) return current;
  const next: TaskMediaAccess = { taskId, state: input.state, version: (current?.version ?? 0) + 1, updatedAt: input.now };
  store.write(accessKey, next);
  return next;
}

export function rotateTaskMediaAccessInStore(store: DirectStoreTransaction, input: { taskId: string; now: string }) {
  const taskId = normalizeMediaId(input.taskId, "任务");
  if (!Number.isFinite(Date.parse(input.now))) throw new ReviewMediaConflictError();
  const accessKey = taskMediaAccessKey(taskId);
  const current = readTaskMediaAccessFromStore(store, taskId);
  if (!current) return undefined;
  if (current.state !== "active") throw new ReviewMediaConflictError();
  const next: TaskMediaAccess = { taskId, state: "active", version: current.version + 1, updatedAt: input.now };
  store.write(accessKey, next);
  return next;
}

export function rotateTaskMediaAccessForCoreInStore(database: Pick<Database, "frames">, store: DirectStoreTransaction, taskIdInput: string, changedAt: string) {
  const taskId = normalizeMediaId(taskIdInput, "任务");
  const hasMedia = hasAnyTaskCoreMediaReference(database.frames, taskId);
  const current = readTaskMediaAccessFromStore(store, taskId);
  if (!current) {
    if (hasMedia) throw new ReviewMediaConflictError();
    return undefined;
  }
  if (!hasMedia) return undefined;
  return rotateTaskMediaAccessInStore(store, { taskId, now: changedAt });
}

export async function getTaskMediaAccess(taskId: string) {
  const normalized = normalizeMediaId(taskId, "任务");
  return normalizeTaskMediaAccess(await readStoreValue(taskMediaAccessKey(normalized)), normalized);
}

export async function getReviewMediaLocator(opaqueId: string): Promise<ReviewMediaLocator | undefined> {
  return normalizeLocator(await readStoreValue(mediaLocatorKey(opaqueId)));
}

/** Direct opaque lookup for Task 4: locator -> logical record -> shared blob only. */
export async function getReviewMediaByOpaqueId(opaqueId: string) {
  const locatorKey = mediaLocatorKey(opaqueId);
  const locatorValue = await readStoreValue(locatorKey);
  if (locatorValue === undefined) return undefined;
  const locator = normalizeLocator(locatorValue);
  if (!locator || locator.opaqueId !== opaqueId) throw new ReviewMediaConflictError();
  const recordValue = await readStoreValue(locator.recordKey);
  const record = normalizeRecord(recordValue);
  if (!record || !matchesLocatorRecord(locator, record)) throw new ReviewMediaConflictError();
  const blobValue = await readStoreValue(record.blobKey);
  const blob = normalizeBlob(blobValue);
  if (!blob || !sameBlob(blob, record.mimeType, record.sha256)) throw new ReviewMediaConflictError();
  return { ...record, base64: blob.base64 };
}

/** Revalidates locator, record, blob, and active access in one direct-store transaction. */
export async function getReviewMediaForActiveAccess(input: { opaqueId: string; expectedLocator: ReviewMediaLocator; expectedAccessVersion: number }) {
  if (!Number.isSafeInteger(input.expectedAccessVersion) || input.expectedAccessVersion < 1) throw new ReviewMediaConflictError();
  await accessRevalidationObserver?.();
  const locator = normalizeLocator(input.expectedLocator);
  if (!locator || locator.opaqueId !== input.opaqueId) throw new ReviewMediaConflictError();
  const record = normalizeRecord(await readStoreValue(locator.recordKey));
  if (!record || !matchesLocatorRecord(locator, record)) throw new ReviewMediaConflictError();
  const locatorKey = mediaLocatorKey(input.opaqueId);
  const accessKey = taskMediaAccessKey(locator.taskId);
  return mutateDirectStore([locatorKey, locator.recordKey, record.blobKey, accessKey], (store) => {
    const currentLocator = normalizeLocator(store.read(locatorKey));
    const currentRecord = normalizeRecord(store.read(locator.recordKey));
    const currentBlob = normalizeBlob(store.read(record.blobKey));
    const currentAccess = readTaskMediaAccessFromStore(store, locator.taskId);
    if (!currentLocator || !currentRecord || !currentBlob || !currentAccess ||
      !sameLocator(currentLocator, locator) ||
      !matchesLocatorRecord(currentLocator, currentRecord) ||
      !sameBlob(currentBlob, currentRecord.mimeType, currentRecord.sha256) ||
      currentAccess.state !== "active" || currentAccess.version !== input.expectedAccessVersion) return undefined;
    return { ...currentRecord, base64: currentBlob.base64 };
  });
}

export async function getReviewMedia(receipt: ReviewMediaReceipt) {
  const binding = validateReceipt(receipt);
  const resolved = await getReviewMediaByOpaqueId(binding.opaqueId);
  if (!resolved || !matchesReceiptRecord(resolved, receipt)) throw new ReviewMediaConflictError();
  return resolved;
}

export async function verifyReviewMedia(receipt: ReviewMediaReceipt) {
  const record = await getReviewMedia(receipt);
  return sha256Media(record.base64) === receipt.expectedSha256;
}

export async function planTaskMediaStoreKeys(taskIdInput: string) {
  const taskId = normalizeMediaId(taskIdInput, "任务");
  const indexKey = taskMediaIndexKey(taskId);
  const index = requireTaskMediaIndex(await readStoreValue(indexKey), taskId);
  const keys = new Set<string>([taskMediaAccessKey(taskId), indexKey]);
  for (const entry of index.entries) {
    const locator = normalizeLocator(await readStoreValue(entry.locatorKey));
    const record = normalizeRecord(await readStoreValue(entry.recordKey));
    if (!locator || !record || !matchesEntry(entry, entry.recordKey, record) || !matchesLocatorRecord(locator, record)) throw new ReviewMediaConflictError();
    keys.add(entry.recordKey);
    keys.add(entry.locatorKey);
    keys.add(record.blobKey);
    keys.add(mediaBlobIndexKey(record.blobKey));
  }
  return [...keys].sort();
}

/**
 * The ordinary media plan is intentionally strict for interactive updates.
 * Permanent deletion needs a wider, prefix-validated snapshot so a legacy
 * dangling record, locator, or blob-index entry cannot retain project media.
 */
export async function planTaskMediaPurge(taskIdInput: string): Promise<TaskMediaPurgePlan> {
  const taskId = normalizeMediaId(taskIdInput, "任务");
  const accessKey = taskMediaAccessKey(taskId);
  const indexKey = taskMediaIndexKey(taskId);
  const keys = new Set<string>([accessKey, indexKey]);
  const recordKeys = await listStoreKeys(`media:${taskId}:`);
  for (const recordKey of recordKeys) {
    // A malformed key under the project's own prefix is never safely
    // distinguishable from a legacy record belonging to this project.
    if (parseMediaRecordKey(recordKey).taskId !== taskId) throw new ReviewMediaConflictError();
  }
  const locatorKeys = new Set<string>();
  const blobIndexKeys = new Set<string>();
  const targetRecordKeys = new Set(recordKeys);
  const targetOpaqueIds = new Set<string>();
  const recordsByKey = new Map<string, ReviewMediaRecord>();

  for (const recordKey of targetRecordKeys) {
    const record = normalizeRecord(await readStoreValue(recordKey));
    if (!record || record.taskId !== taskId || recordKey !== mediaRecordKey(record.taskId, record.frameId, record.variant)) throw new ReviewMediaConflictError();
    recordsByKey.set(recordKey, record);
    targetOpaqueIds.add(record.id);
    const locatorKey = mediaLocatorKey(record.id);
    const blobIndexKey = mediaBlobIndexKey(record.blobKey);
    locatorKeys.add(locatorKey);
    blobIndexKeys.add(blobIndexKey);
    keys.add(recordKey);
    keys.add(locatorKey);
    keys.add(record.blobKey);
    keys.add(blobIndexKey);
  }

  const indexValue = await readStoreValue(indexKey);
  const index = indexValue === undefined ? undefined : requireTaskMediaIndex(indexValue, taskId);
  if (index) {
    const indexedRecordKeys = new Set(index.entries.map((entry) => entry.recordKey));
    if (indexedRecordKeys.size !== targetRecordKeys.size || [...targetRecordKeys].some((recordKey) => !indexedRecordKeys.has(recordKey))) throw new ReviewMediaConflictError();
    for (const entry of index.entries) {
      const record = recordsByKey.get(entry.recordKey);
      const locator = normalizeLocator(await readStoreValue(entry.locatorKey));
      if (!record || !locator || !matchesEntry(entry, entry.recordKey, record) || !matchesLocatorRecord(locator, record)) throw new ReviewMediaConflictError();
      locatorKeys.add(entry.locatorKey);
      blobIndexKeys.add(mediaBlobIndexKey(record.blobKey));
      keys.add(entry.locatorKey);
      keys.add(record.blobKey);
      keys.add(mediaBlobIndexKey(record.blobKey));
    }
  }

  for (const locatorKey of await listStoreKeys("media-id:")) {
    const rawLocator = await readStoreValue(locatorKey);
    if (!rawLocatorMayReferenceTarget(rawLocator, locatorKey, taskId, targetRecordKeys, targetOpaqueIds)) continue;
    const locator = normalizeLocator(rawLocator);
    if (!locator || locator.taskId !== taskId) throw new ReviewMediaConflictError();
    const record = recordsByKey.get(locator.recordKey);
    if (!record || !matchesLocatorRecord(locator, record)) throw new ReviewMediaConflictError();
    locatorKeys.add(locatorKey);
    targetOpaqueIds.add(locator.opaqueId);
    keys.add(locatorKey);
    keys.add(mediaBlobKey(locator.mimeType, locator.sha256));
    keys.add(mediaBlobIndexKey(mediaBlobKey(locator.mimeType, locator.sha256)));
  }

  for (const blobIndexKey of await listStoreKeys("media-blob-index:")) {
    const rawIndex = await readStoreValue(blobIndexKey);
    // Do not parse or reject a foreign project's damaged index. We only turn
    // it into a conflict after its raw entries claim a target record or opaque
    // locator, at which point the current purge must prove the whole index.
    if (!rawBlobIndexMayReferenceTarget(rawIndex, targetRecordKeys, targetOpaqueIds)) continue;
    const parsedBlob = parseBlobKey(blobIndexKey.replace("media-blob-index:", "media-blob:"));
    const blobKey = `media-blob:${parsedBlob.mimeKey}:${parsedBlob.sha256}`;
    const indexValue = requireBlobIndex(rawIndex, blobKey);
    const targetEntries = indexValue.entries.filter((entry) => targetRecordKeys.has(entry.recordKey) || targetOpaqueIds.has(entry.opaqueId));
    if (targetEntries.length === 0) throw new ReviewMediaConflictError();
    for (const entry of targetEntries) {
      const record = recordsByKey.get(entry.recordKey);
      if (!record || indexValue.blobKey !== record.blobKey || !matchesEntry(entry, entry.recordKey, record)) throw new ReviewMediaConflictError();
    }
    blobIndexKeys.add(blobIndexKey);
    keys.add(blobIndexKey);
    keys.add(indexValue.blobKey);
  }

  // Every target logical record must be represented exactly in the index for
  // its bytes. This deliberately rejects a missing or merely shape-valid
  // index: deleting the record while leaving such a blob would be a partial
  // purge, and deleting the blob could affect an unrelated project.
  for (const [recordKey, record] of recordsByKey) {
    const blobIndexKey = mediaBlobIndexKey(record.blobKey);
    const blobIndex = requireBlobIndex(await readStoreValue(blobIndexKey), record.blobKey);
    const expected = entryFromRecord(recordKey, record);
    if (!blobIndex.entries.some((entry) => sameEntry(entry, expected))) throw new ReviewMediaConflictError();
    blobIndexKeys.add(blobIndexKey);
    keys.add(blobIndexKey);
    keys.add(record.blobKey);
  }

  if (!index && (targetRecordKeys.size > 0 || locatorKeys.size > 0 || blobIndexKeys.size > 0)) throw new ReviewMediaConflictError();
  if (index && (locatorKeys.size !== index.entries.length || [...locatorKeys].some((locatorKey) => !index.entries.some((entry) => entry.locatorKey === locatorKey)))) throw new ReviewMediaConflictError();
  return {
    taskId,
    keys: [...keys].sort(),
    recordKeys: [...targetRecordKeys].sort(),
    locatorKeys: [...locatorKeys].sort(),
    blobIndexKeys: [...blobIndexKeys].sort()
  };
}

/** Must run inside the purge's already-locked core and direct-store transaction. */
export function purgeTaskMediaInStore(store: DirectStoreTransaction, plan: TaskMediaPurgePlan, changedAt: string) {
  if (!Number.isFinite(Date.parse(changedAt))) throw new ReviewMediaConflictError();
  const accessKey = taskMediaAccessKey(plan.taskId);
  const currentAccess = readTaskMediaAccessFromStore(store, plan.taskId);
  if (currentAccess && currentAccess.state !== "recycled" && currentAccess.state !== "purged") throw new ReviewMediaConflictError();
  if (currentAccess?.state === "recycled") {
    transitionTaskMediaAccessInStore(store, { taskId: plan.taskId, expectedState: "recycled", state: "purged", now: changedAt });
  }

  const targetRecordKeys = new Set(plan.recordKeys);
  const targetOpaqueIds = new Set<string>();
  const recordsByKey = new Map<string, ReviewMediaRecord>();
  for (const recordKey of plan.recordKeys) {
    const record = normalizeRecord(store.read(recordKey));
    if (!record || record.taskId !== plan.taskId || recordKey !== mediaRecordKey(record.taskId, record.frameId, record.variant)) throw new ReviewMediaConflictError();
    recordsByKey.set(recordKey, record);
    targetOpaqueIds.add(record.id);
  }
  const taskIndex = requireTaskMediaIndex(store.read(taskMediaIndexKey(plan.taskId)), plan.taskId);
  if (taskIndex.entries.length !== recordsByKey.size || taskIndex.entries.some((entry) => !recordsByKey.has(entry.recordKey))) throw new ReviewMediaConflictError();
  for (const entry of taskIndex.entries) {
    const record = recordsByKey.get(entry.recordKey)!;
    const locator = normalizeLocator(store.read(entry.locatorKey));
    if (!locator || !matchesEntry(entry, entry.recordKey, record) || !matchesLocatorRecord(locator, record)) throw new ReviewMediaConflictError();
    const blobIndex = requireBlobIndex(store.read(mediaBlobIndexKey(record.blobKey)), record.blobKey);
    if (!blobIndex.entries.some((item) => sameEntry(item, entry))) throw new ReviewMediaConflictError();
  }
  for (const recordKey of plan.recordKeys) {
    store.delete(recordKey);
  }
  for (const locatorKey of plan.locatorKeys) {
    const locator = normalizeLocator(store.read(locatorKey));
    if (locator?.taskId === plan.taskId) targetOpaqueIds.add(locator.opaqueId);
    store.delete(locatorKey);
  }

  for (const blobIndexKey of plan.blobIndexKeys) {
    const blobKey = blobIndexKey.replace("media-blob-index:", "media-blob:");
    const index = requireBlobIndex(store.read(blobIndexKey), blobKey);
    const remaining = index.entries.filter((entry) => !targetRecordKeys.has(entry.recordKey) && !targetOpaqueIds.has(entry.opaqueId));
    if (remaining.length === index.entries.length) continue;
    if (remaining.length === 0) {
      store.delete(blobIndexKey);
      store.delete(blobKey);
    } else store.write(blobIndexKey, { ...index, entries: remaining });
  }

  store.delete(taskMediaIndexKey(plan.taskId));
  // The purged transition invalidates concurrent readers before the access
  // record disappears with the project. A missing access is also unavailable.
  store.delete(accessKey);
}

/** Must be invoked in an outer mutateDbWithStore using planTaskMediaStoreKeys(). */
export function deleteTaskMediaInStore(store: DirectStoreTransaction, taskIdInput: string) {
  const taskId = normalizeMediaId(taskIdInput, "任务");
  const indexKey = taskMediaIndexKey(taskId);
  const taskIndex = requireTaskMediaIndex(store.read(indexKey), taskId);
  for (const entry of taskIndex.entries) {
    const record = normalizeRecord(store.read(entry.recordKey));
    const locator = normalizeLocator(store.read(entry.locatorKey));
    if (!record || !locator || !matchesEntry(entry, entry.recordKey, record) || !matchesLocatorRecord(locator, record)) throw new ReviewMediaConflictError();
    const blobIndexKey = mediaBlobIndexKey(record.blobKey);
    const blobIndex = requireBlobIndex(store.read(blobIndexKey), record.blobKey);
    if (!blobIndex.entries.some((item) => sameEntry(item, entry))) throw new ReviewMediaConflictError();
    const remaining = withoutIndexedEntry(blobIndex, entry.recordKey);
    store.delete(entry.recordKey);
    store.delete(entry.locatorKey);
    if (remaining.entries.length === 0) {
      store.delete(record.blobKey);
      store.delete(blobIndexKey);
    } else store.write(blobIndexKey, remaining);
  }
  store.delete(indexKey);
  return transitionTaskMediaAccessInStore(store, { taskId, state: "purged", now: new Date().toISOString() });
}

/** Public task-level purge: proves no review-core reference before direct cleanup. */
export async function deleteTaskMediaIfUnreferenced(taskIdInput: string) {
  const taskId = normalizeMediaId(taskIdInput, "任务");
  const keys = await planTaskMediaStoreKeys(taskId);
  return mutateDbWithStore(keys, ({ database, store }) => {
    if (hasAnyTaskCoreMediaReference(database.frames, taskId)) throw new ReviewMediaConflictError();
    return deleteTaskMediaInStore(store, taskId);
  });
}

/** Backward-compatible Task 2 public name; retains the core-reference guard. */
export const deleteTaskMedia = deleteTaskMediaIfUnreferenced;

/** The sole Task 3 failure cleanup path. */
export async function cleanupReviewMediaIfUnreferenced(receipt: ReviewMediaReceipt) {
  const binding = validateReceipt(receipt);
  if (!receipt.created) return { deleted: false, accessDeleted: false };
  const accessKey = taskMediaAccessKey(binding.taskId);
  const indexKey = taskMediaIndexKey(binding.taskId);
  const locatorKey = mediaLocatorKey(binding.opaqueId);
  const blobIndexKey = mediaBlobIndexKey(binding.blobKey);
  return mutateDbWithStore([binding.recordKey, locatorKey, indexKey, accessKey, binding.blobKey, blobIndexKey], ({ database, store }) => {
    const record = normalizeRecord(store.read(binding.recordKey));
    const locator = normalizeLocator(store.read(locatorKey));
    const blob = normalizeBlob(store.read(binding.blobKey));
    if (!record || !locator || !blob || !matchesReceiptRecord(record, receipt) || !matchesLocatorRecord(locator, record) || !sameBlob(blob, record.mimeType, record.sha256)) throw new ReviewMediaConflictError();
    if (hasCoreReference(database.frames, receipt)) return { deleted: false, accessDeleted: false };
    const taskIndex = normalizeTaskMediaIndex(store.read(indexKey), binding.taskId);
    const entry = entryFromRecord(binding.recordKey, record);
    if (!taskIndex.entries.some((item) => sameEntry(item, entry))) throw new ReviewMediaConflictError();
    const blobIndex = normalizeBlobIndex(store.read(blobIndexKey), binding.blobKey);
    if (!blobIndex.entries.some((item) => sameEntry(item, entry))) throw new ReviewMediaConflictError();
    store.delete(binding.recordKey);
    store.delete(locatorKey);
    const remainingTask = withoutIndexedEntry(taskIndex, binding.recordKey);
    const remainingBlob = withoutIndexedEntry(blobIndex, binding.recordKey);
    if (remainingTask.entries.length === 0) store.delete(indexKey);
    else store.write(indexKey, remainingTask);
    if (remainingBlob.entries.length === 0) {
      store.delete(binding.blobKey);
      store.delete(blobIndexKey);
    } else store.write(blobIndexKey, remainingBlob);
    const access = readTaskMediaAccessFromStore(store, binding.taskId);
    const accessDeleted = Boolean(access && access.state === "active" && access.version === receipt.accessVersion && remainingTask.entries.length === 0 && !hasAnyTaskCoreMediaReference(database.frames, binding.taskId));
    if (accessDeleted) store.delete(accessKey);
    return { deleted: true, accessDeleted };
  });
}

/** Recovers a media record left between direct-media commit and core-frame CAS. */
export async function cleanupOrphanedReviewMedia(taskIdInput: string, frameIdInput: string, variant: MediaVariant) {
  const taskId = normalizeMediaId(taskIdInput, "任务");
  const frameId = normalizeMediaId(frameIdInput, "画面");
  const recordKey = mediaRecordKey(taskId, frameId, variant);
  const record = normalizeRecord(await readStoreValue(recordKey));
  const access = await getTaskMediaAccess(taskId);
  if (!record || !access || access.state !== "active") return { deleted: false, accessDeleted: false };
  return cleanupReviewMediaIfUnreferenced(receiptFromRecord(record, recordKey, access, true, false));
}

export async function setTaskMediaAccess(taskId: string, state: TaskMediaAccess["state"]) {
  const normalized = normalizeMediaId(taskId, "任务");
  return mutateDirectStore([taskMediaAccessKey(normalized)], (store) => transitionTaskMediaAccessInStore(store, {
    taskId: normalized,
    state,
    now: new Date().toISOString()
  }));
}

export async function rotateTaskMediaAccess(taskId: string) {
  const normalized = normalizeMediaId(taskId, "任务");
  return mutateDirectStore([taskMediaAccessKey(normalized)], (store) => rotateTaskMediaAccessInStore(store, { taskId: normalized, now: new Date().toISOString() }));
}

export function withReviewFrameMediaReference(frame: ReviewFrame, variant: MediaVariant, ref: ReviewMediaRef): ReviewFrame {
  const next = { ...frame };
  if (variant === "thumbnail") {
    next.thumbnailMedia = ref;
    delete next.thumbnailUrl;
  } else {
    next.exportedMedia = ref;
    delete next.exportedImageUrl;
  }
  return next;
}

function maximumMediaDataUrlCharacters() {
  const configured = Number(process.env.MAX_UPLOAD_DATA_URL_CHARACTERS ?? DEFAULT_UPLOAD_DATA_URL_CHARACTER_BUDGET);
  return Number.isSafeInteger(configured) && configured > 0 ? configured : DEFAULT_UPLOAD_DATA_URL_CHARACTER_BUDGET;
}

function normalizeMediaId(value: string, label: string) {
  if (typeof value !== "string" || !mediaIdPattern.test(value)) throw new Error(`${label} ID 格式无效`);
  return value;
}

function normalizeVariant(value: unknown): MediaVariant {
  if (value !== "thumbnail" && value !== "exported") throw new Error("媒体变体无效");
  return value;
}

function normalizeDimensions(width: unknown, height: unknown): Dimensions {
  const dimensions: Dimensions = {};
  if (width !== undefined) {
    if (!Number.isSafeInteger(width) || (width as number) <= 0) throw new Error("媒体宽度无效");
    dimensions.width = width as number;
  }
  if (height !== undefined) {
    if (!Number.isSafeInteger(height) || (height as number) <= 0) throw new Error("媒体高度无效");
    dimensions.height = height as number;
  }
  return dimensions;
}

function newOpaqueMediaId() { return `media_${crypto.randomBytes(24).toString("base64url")}`; }
function mediaReference(id: string, mimeType: string, sha256: string, dimensions: Dimensions): ReviewMediaRef { return { id, mimeType, sha256, ...dimensions }; }

function parseMediaRecordKey(key: string) {
  const match = /^media:([A-Za-z0-9][A-Za-z0-9._-]{0,127}):([A-Za-z0-9][A-Za-z0-9._-]{0,127}):(thumbnail|exported)$/.exec(key);
  if (!match) throw new ReviewMediaConflictError();
  return { taskId: match[1], frameId: match[2], variant: match[3] as MediaVariant };
}

function parseBlobKey(key: string) {
  const match = /^media-blob:(image_png|image_jpeg|image_webp):([a-f0-9]{64})$/.exec(key);
  if (!match) throw new ReviewMediaConflictError();
  return { mimeKey: match[1], mimeType: match[1].replace("_", "/"), sha256: match[2] };
}

function normalizeRecord(value: unknown): ReviewMediaRecord | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Partial<ReviewMediaRecord>;
  if (typeof record.id !== "string" || !opaqueIdPattern.test(record.id) || typeof record.mimeType !== "string" || !/^image\/(png|jpeg|webp)$/.test(record.mimeType) || typeof record.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(record.sha256) || typeof record.blobKey !== "string" || typeof record.generation !== "string" || !generationPattern.test(record.generation) || typeof record.taskId !== "string" || !mediaIdPattern.test(record.taskId) || typeof record.frameId !== "string" || !mediaIdPattern.test(record.frameId) || (record.variant !== "thumbnail" && record.variant !== "exported")) return undefined;
  try {
    const dimensions = normalizeDimensions(record.width, record.height);
    if (mediaBlobKey(record.mimeType, record.sha256) !== record.blobKey) return undefined;
    return { ...record, ...dimensions } as ReviewMediaRecord;
  } catch { return undefined; }
}

function normalizeBlob(value: unknown): ReviewMediaBlob | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const blob = value as Partial<ReviewMediaBlob>;
  if (typeof blob.mimeType !== "string" || !/^image\/(png|jpeg|webp)$/.test(blob.mimeType) || typeof blob.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(blob.sha256) || typeof blob.base64 !== "string" || !blob.base64) return undefined;
  try { return sha256Media(blob.base64) === blob.sha256 ? blob as ReviewMediaBlob : undefined; } catch { return undefined; }
}

function normalizeLocator(value: unknown): ReviewMediaLocator | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const locator = value as Partial<ReviewMediaLocator>;
  if (typeof locator.opaqueId !== "string" || !opaqueIdPattern.test(locator.opaqueId) || typeof locator.taskId !== "string" || !mediaIdPattern.test(locator.taskId) || typeof locator.frameId !== "string" || !mediaIdPattern.test(locator.frameId) || (locator.variant !== "thumbnail" && locator.variant !== "exported") || typeof locator.recordKey !== "string" || typeof locator.mimeType !== "string" || typeof locator.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(locator.sha256) || typeof locator.generation !== "string" || !generationPattern.test(locator.generation)) return undefined;
  try {
    const key = parseMediaRecordKey(locator.recordKey);
    const dimensions = normalizeDimensions(locator.width, locator.height);
    return key.taskId === locator.taskId && key.frameId === locator.frameId && key.variant === locator.variant ? { ...locator, ...dimensions } as ReviewMediaLocator : undefined;
  } catch { return undefined; }
}

function normalizeTaskMediaAccess(value: unknown, taskId: string): TaskMediaAccess | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const access = value as Partial<TaskMediaAccess>;
  return access.taskId === taskId && mediaStates.has(access.state as TaskMediaAccess["state"]) && Number.isSafeInteger(access.version) && (access.version ?? 0) >= 1 && typeof access.updatedAt === "string" && Number.isFinite(Date.parse(access.updatedAt)) ? access as TaskMediaAccess : undefined;
}

function newTaskMediaAccess(taskId: string): TaskMediaAccess { return { taskId, state: "active", version: 1, updatedAt: new Date().toISOString() }; }

function normalizeTaskMediaIndex(value: unknown, taskId: string): TaskMediaIndex {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { taskId, entries: [] };
  const index = value as Partial<TaskMediaIndex>;
  return index.taskId === taskId && Array.isArray(index.entries) ? { taskId, entries: normalizeEntries(index.entries, `media:${taskId}:`) } : { taskId, entries: [] };
}

/** Missing indexes are empty; any present-but-invalid index is a storage conflict. */
function requireTaskMediaIndex(value: unknown, taskId: string): TaskMediaIndex {
  if (value === undefined) return { taskId, entries: [] };
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ReviewMediaConflictError();
  const index = value as Partial<TaskMediaIndex>;
  if (index.taskId !== taskId || !Array.isArray(index.entries)) throw new ReviewMediaConflictError();
  const entries = normalizeEntries(index.entries, `media:${taskId}:`);
  if (entries.length !== index.entries.length) throw new ReviewMediaConflictError();
  return { taskId, entries };
}

function normalizeBlobIndex(value: unknown, blobKey: string): MediaBlobIndex {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { blobKey, entries: [] };
  const index = value as Partial<MediaBlobIndex>;
  return index.blobKey === blobKey && Array.isArray(index.entries) ? { blobKey, entries: normalizeEntries(index.entries) } : { blobKey, entries: [] };
}

function requireBlobIndex(value: unknown, blobKey: string): MediaBlobIndex {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ReviewMediaConflictError();
  const index = value as Partial<MediaBlobIndex>;
  if (index.blobKey !== blobKey || !Array.isArray(index.entries)) throw new ReviewMediaConflictError();
  const entries = normalizeEntries(index.entries);
  if (entries.length !== index.entries.length) throw new ReviewMediaConflictError();
  return { blobKey, entries };
}

function rawBlobIndexMayReferenceTarget(value: unknown, recordKeys: Set<string>, opaqueIds: Set<string>) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = (value as { entries?: unknown }).entries;
  if (!Array.isArray(entries)) return false;
  return entries.some((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const candidate = entry as { recordKey?: unknown; opaqueId?: unknown };
    return (typeof candidate.recordKey === "string" && recordKeys.has(candidate.recordKey)) ||
      (typeof candidate.opaqueId === "string" && opaqueIds.has(candidate.opaqueId));
  });
}

function rawLocatorMayReferenceTarget(value: unknown, locatorKey: string, taskId: string, recordKeys: Set<string>, opaqueIds: Set<string>) {
  const keyOpaqueId = locatorKey.startsWith("media-id:") ? locatorKey.slice("media-id:".length) : undefined;
  if (keyOpaqueId && opaqueIds.has(keyOpaqueId)) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as { taskId?: unknown; recordKey?: unknown; opaqueId?: unknown };
  return candidate.taskId === taskId ||
    (typeof candidate.recordKey === "string" && recordKeys.has(candidate.recordKey)) ||
    (typeof candidate.opaqueId === "string" && opaqueIds.has(candidate.opaqueId));
}

function normalizeEntries(value: unknown[], prefix?: string) {
  const entries = value.filter((entry): entry is TaskMediaIndexEntry => Boolean(entry && typeof entry === "object" && typeof (entry as TaskMediaIndexEntry).recordKey === "string" && typeof (entry as TaskMediaIndexEntry).locatorKey === "string" && typeof (entry as TaskMediaIndexEntry).opaqueId === "string" && typeof (entry as TaskMediaIndexEntry).generation === "string" && typeof (entry as TaskMediaIndexEntry).blobKey === "string"))
    .filter((entry) => (!prefix || entry.recordKey.startsWith(prefix)) && validEntry(entry));
  return [...new Map(entries.map((entry) => [entry.recordKey, entry])).values()].sort((left, right) => left.recordKey.localeCompare(right.recordKey));
}

function validEntry(entry: TaskMediaIndexEntry) {
  try { return mediaLocatorKey(entry.opaqueId) === entry.locatorKey && generationPattern.test(entry.generation) && Boolean(parseMediaRecordKey(entry.recordKey)) && Boolean(parseBlobKey(entry.blobKey)); } catch { return false; }
}

function entryFromRecord(recordKey: string, record: ReviewMediaRecord): TaskMediaIndexEntry { return { recordKey, locatorKey: mediaLocatorKey(record.id), opaqueId: record.id, generation: record.generation, blobKey: record.blobKey }; }
function withIndexedEntry<T extends { entries: TaskMediaIndexEntry[] }>(index: T, entry: TaskMediaIndexEntry): T { return { ...index, entries: [...index.entries.filter((item) => item.recordKey !== entry.recordKey), entry].sort((left, right) => left.recordKey.localeCompare(right.recordKey)) }; }
function withoutIndexedEntry<T extends { entries: TaskMediaIndexEntry[] }>(index: T, recordKey: string): T { return { ...index, entries: index.entries.filter((entry) => entry.recordKey !== recordKey) }; }
function sameEntry(left: TaskMediaIndexEntry, right: TaskMediaIndexEntry) { return left.recordKey === right.recordKey && left.locatorKey === right.locatorKey && left.opaqueId === right.opaqueId && left.generation === right.generation && left.blobKey === right.blobKey; }
function matchesEntry(entry: TaskMediaIndexEntry, recordKey: string, record: ReviewMediaRecord) { return sameEntry(entry, entryFromRecord(recordKey, record)); }
function sameDimensions(value: Dimensions, dimensions: Dimensions) { return value.width === dimensions.width && value.height === dimensions.height; }
function sameMediaIdentity(record: ReviewMediaRecord, mimeType: string, sha256: string, dimensions: Dimensions) { return record.mimeType === mimeType && record.sha256 === sha256 && sameDimensions(record, dimensions); }
function sameBlob(blob: ReviewMediaBlob, mimeType: string, sha256: string) { return blob.mimeType === mimeType && blob.sha256 === sha256; }
function sameLocator(left: ReviewMediaLocator, right: ReviewMediaLocator) { return left.opaqueId === right.opaqueId && left.taskId === right.taskId && left.frameId === right.frameId && left.variant === right.variant && left.recordKey === right.recordKey && left.mimeType === right.mimeType && left.sha256 === right.sha256 && left.generation === right.generation && sameDimensions(left, right); }
function matchesLocatorRecord(locator: ReviewMediaLocator, record: ReviewMediaRecord) { return locator.opaqueId === record.id && locator.taskId === record.taskId && locator.frameId === record.frameId && locator.variant === record.variant && locator.mimeType === record.mimeType && locator.sha256 === record.sha256 && locator.generation === record.generation && sameDimensions(locator, record) && locator.recordKey === mediaRecordKey(record.taskId, record.frameId, record.variant); }

function receiptFromRecord(record: ReviewMediaRecord, recordKey: string, access: TaskMediaAccess, created: boolean, accessCreated: boolean): ReviewMediaReceipt {
  const ref = mediaReference(record.id, record.mimeType, record.sha256, record);
  return { taskId: record.taskId, frameId: record.frameId, variant: record.variant, recordKey, opaqueId: record.id, ref, mimeType: record.mimeType, expectedSha256: record.sha256, blobKey: record.blobKey, ...(record.width === undefined ? {} : { width: record.width }), ...(record.height === undefined ? {} : { height: record.height }), generation: record.generation, accessVersion: access.version, created, accessCreated };
}

function validateReceipt(receipt: ReviewMediaReceipt) {
  if (!receipt || typeof receipt !== "object") throw new ReviewMediaConflictError();
  const taskId = normalizeMediaId(receipt.taskId, "任务");
  const frameId = normalizeMediaId(receipt.frameId, "画面");
  const variant = normalizeVariant(receipt.variant);
  const key = parseMediaRecordKey(receipt.recordKey);
  if (key.taskId !== taskId || key.frameId !== frameId || key.variant !== variant || typeof receipt.opaqueId !== "string" || !opaqueIdPattern.test(receipt.opaqueId) || receipt.ref?.id !== receipt.opaqueId || receipt.mimeType !== receipt.ref?.mimeType || receipt.expectedSha256 !== receipt.ref?.sha256 || typeof receipt.generation !== "string" || !generationPattern.test(receipt.generation) || !Number.isSafeInteger(receipt.accessVersion) || receipt.accessVersion < 1 || mediaBlobKey(receipt.mimeType, receipt.expectedSha256) !== receipt.blobKey) throw new ReviewMediaConflictError();
  const dimensions = normalizeDimensions(receipt.width, receipt.height);
  if (!sameDimensions(receipt.ref, dimensions)) throw new ReviewMediaConflictError();
  return { taskId, opaqueId: receipt.opaqueId, recordKey: receipt.recordKey, blobKey: receipt.blobKey };
}

function matchesReceiptRecord(record: ReviewMediaRecord, receipt: ReviewMediaReceipt) { return record.id === receipt.opaqueId && record.taskId === receipt.taskId && record.frameId === receipt.frameId && record.variant === receipt.variant && record.mimeType === receipt.mimeType && record.sha256 === receipt.expectedSha256 && record.blobKey === receipt.blobKey && record.generation === receipt.generation && sameDimensions(record, receipt); }
function hasCoreReference(frames: ReviewFrame[], receipt: ReviewMediaReceipt) { return frames.some((frame) => frame.taskId === receipt.taskId && (frame.thumbnailMedia?.id === receipt.opaqueId || frame.exportedMedia?.id === receipt.opaqueId)); }
function hasAnyTaskCoreMediaReference(frames: ReviewFrame[], taskId: string) { return frames.some((frame) => frame.taskId === taskId && (Boolean(frame.thumbnailMedia) || Boolean(frame.exportedMedia))); }
