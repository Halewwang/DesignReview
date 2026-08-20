import { purgeRecycledProjectWithStore, StoreConflictError } from "../db.js";
import { planTaskMediaPurge, purgeTaskMediaInStore } from "./reviewMedia.js";
import { REVIEW_STATUSES } from "../../src/shared/reviewContracts.js";
import type { DeletionCertificate, ReviewStatus } from "../types.js";

const purgeTypes = new Set<DeletionCertificate["purgeType"]>(["scheduled", "catch_up", "administrator"]);
const deletionRoles = new Set<DeletionCertificate["deletedByRole"]>(["设计师", "部门负责人", "管理员"]);

export type PurgeProjectInput = {
  taskId: string;
  expectedUpdatedAt?: string;
  purgeType: DeletionCertificate["purgeType"];
  now: string;
};

export type PurgeProjectResult = {
  purged: boolean;
  certificate: DeletionCertificate;
};

export class ProjectPurgeNotFoundError extends Error {
  code = "PROJECT_PURGE_NOT_FOUND" as const;

  constructor() {
    super("回收站项目不存在或已被彻底删除");
    this.name = "ProjectPurgeNotFoundError";
  }
}

export function deletionCertificateKey(taskId: string) {
  return `deletion-certificate:${normalizeTaskId(taskId)}`;
}

export function purgeJournalKey(taskId: string) {
  return `purge-journal:${normalizeTaskId(taskId)}`;
}

/**
 * Permanently removes one recycled project. This service deliberately has no
 * route, scheduler, or side effect outside its storage transaction.
 */
export async function purgeProject(input: PurgeProjectInput): Promise<PurgeProjectResult> {
  const taskId = normalizeTaskId(input.taskId);
  if (!purgeTypes.has(input.purgeType) || !Number.isFinite(Date.parse(input.now))) throw new StoreConflictError();
  if (input.expectedUpdatedAt !== undefined && !Number.isFinite(Date.parse(input.expectedUpdatedAt))) throw new StoreConflictError();

  const mediaPlan = await planTaskMediaPurge(taskId);
  const certificateKey = deletionCertificateKey(taskId);
  const journalKey = purgeJournalKey(taskId);
  const result = await purgeRecycledProjectWithStore({
    taskId,
    expectedUpdatedAt: input.expectedUpdatedAt,
    purgeType: input.purgeType,
    purgedAt: input.now,
    certificateKey,
    journalKey,
    keys: [...new Set([certificateKey, journalKey, ...mediaPlan.keys])],
    validateCertificate: (value) => parseCertificate(value, taskId),
    purgeMedia: (store) => purgeTaskMediaInStore(store, mediaPlan, input.now)
  });
  if (result.state === "missing") throw new ProjectPurgeNotFoundError();
  return { purged: result.state === "purged", certificate: result.certificate };
}

function normalizeTaskId(value: string) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)) throw new StoreConflictError();
  return value;
}

function parseCertificate(value: unknown, taskId: string): DeletionCertificate | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new StoreConflictError();
  const certificate = value as Partial<DeletionCertificate>;
  const keys = Object.keys(certificate).sort();
  const allowed = ["deletedAt", "deletedById", "deletedByRole", "priorStatus", "projectId", "purgeType", "purgedAt"];
  if (keys.length !== allowed.length || keys.some((key, index) => key !== allowed[index])) throw new StoreConflictError();
  if (certificate.projectId !== taskId || typeof certificate.deletedById !== "string" || !certificate.deletedById.trim() || !deletionRoles.has(certificate.deletedByRole as DeletionCertificate["deletedByRole"]) || typeof certificate.deletedAt !== "string" || !Number.isFinite(Date.parse(certificate.deletedAt)) || typeof certificate.purgedAt !== "string" || !Number.isFinite(Date.parse(certificate.purgedAt)) || !purgeTypes.has(certificate.purgeType as DeletionCertificate["purgeType"]) || !isPriorStatus(certificate.priorStatus)) {
    throw new StoreConflictError();
  }
  return certificate as DeletionCertificate;
}

function isPriorStatus(value: unknown): value is Exclude<ReviewStatus, "recycled"> {
  return typeof value === "string" && value !== "recycled" && REVIEW_STATUSES.includes(value as ReviewStatus);
}
