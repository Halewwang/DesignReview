import cors from "cors";
import { checkRateLimit } from "@vercel/firewall";
import { DuplicateMessageError, send as sendQueueMessage } from "@vercel/queue";
import crypto from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import dotenv from "dotenv";
import express from "express";
import { deleteStoreValue, ensureReviewSubmission, getStorageMode, isDurableStorage, mutateDb, mutateDbWithStore, now, readDb, readStoreValue, RecycledProjectMutationError, restoreRecycledProjectWithStore, StoreConflictError, uid, writeStoreValue, type Database } from "./db.js";
import { loadBrandStandardAsync, parseMarkdownSections, saveUploadedBrandStandardAsync } from "./services/vis.js";
import { aiReviewExecutionTimeoutMs, getAiProviderConfig, getAiProviderConfigAsync, getDefaultAiModel, resolveAiIssueFrame, runAiReview, runWithDeadline, saveAiProviderConfigAsync, toReviewIssue } from "./services/aiReview.js";
import { ContentType, IssueModeration, ReviewFrame, ReviewIssue, ReviewJob, ReviewSession, ReviewTask, Role } from "./types.js";
import { decodeHeaderValue } from "../src/shared/headerEncoding.js";
import { isClientRole } from "../src/shared/reviewContracts.js";
import { DEFAULT_UPLOAD_DATA_URL_CHARACTER_BUDGET } from "../src/shared/uploads.js";
import { clientDatabaseErrorMessage, isTransientDatabaseError } from "./services/databaseErrors.js";
import { hashAccessCode, verifyAccessCodeWithFallback } from "./services/accessCodeHash.js";
import { createFirstTrustedAdministrator, createManagedTrustedAccount, hasActiveTrustedAdministrator, listTrustedAccounts, publicTrustedAccount, readTrustedAccount, resetTrustedAccountAccessCode, trustedAccountsInitialized, updateManagedTrustedAccount } from "./services/trustedAccounts.js";
import { consumeSession, createSession, purgeLegacySessionsIfInitialized, readSession } from "./services/sessionStore.js";
import { LoginRateLimitError, reserveLoginAttempt, resetLoginAttempts } from "./services/loginRateLimit.js";
import { createRequestMetrics } from "./services/requestMetrics.js";
import { createReviewSnapshot, projectDashboard, projectDetail, projectTaskForBrowser, reviewSnapshotRounds, type ReviewSnapshot } from "./services/reviewSnapshot.js";
import { canSessionViewReviewStatus, projectReviewStatus, projectVisibleReviewStatuses, type ReviewStatusQuery } from "./services/reviewStatus.js";
import { cleanupPreparedReceipts, hydrateFrameMediaForAi, migrateReviewMediaStorage, prepareInlineFrameMedia } from "./services/reviewMediaMigration.js";
import { getReviewMediaForActiveAccess, getReviewMediaLocator, getTaskMediaAccess, readTaskMediaAccessFromStore, rotateTaskMediaAccessForCoreInStore, taskMediaAccessKey, transitionTaskMediaAccessInStore } from "./services/reviewMedia.js";
import { projectFramesWithSignedMedia, projectFramesWithoutMedia, ReviewMediaGrantError, ReviewMediaSigningError, verifyReviewMediaGrant } from "./services/reviewMediaSigning.js";
import { applyOwnershipMigration, OwnershipMigrationStaleError, planOwnershipMigration, type OwnershipMigrationPlan } from "./services/accountOwnershipMigration.js";
import { readHealthProviderFacts, saveAndPublishHealthProviderFacts } from "./services/healthSnapshot.js";
import { assertRole, assertTaskPermission, assertTaskViewPermission, assertTransition, canViewTask, canWithdrawTaskStatus, getPreviousIssueRound, normalizeAiOnlyStatus } from "./services/workflow.js";
import { assertCanRecycleTask, assertCanRestoreTask, assertProjectWritable, listRecycleBinItems, RecycledProjectError, purgeAfterFor } from "./services/recycleBin.js";
import { ProjectPurgeNotFoundError, purgeProject } from "./services/projectPurge.js";
import { purgeDueRecycledProjects, scheduleRecycleCatchUp } from "./services/recycleMaintenance.js";
import { issueSubmissionRound, parseDepartmentIssueInput, parseIssueModerationInput, resolveEffectiveIssues, ReviewIssueRequestError, snapshotApprovedFields } from "./services/reviewIssues.js";
import { assertCanAppendOperationReview, executeWorkflowAction, parseOperationReviewInput, parseWorkflowActionInput, resolveOpenDesignReturn, revokeFinalReviewShares, ReviewLifecycleRequestError } from "./services/reviewLifecycle.js";
import {
  approveFinalReview,
  asFinalReviewError,
  assertFinalReviewCredentialFormat,
  claimFinalReviewShare,
  createFinalReviewAnnotation,
  finalReviewErrorBody,
  FinalReviewRequestError,
  internalFinalReviewShare,
  issueAnnotationForResponse,
  openFinalReviewShare,
  parseSubmissionRound,
  preverifyFinalReviewCredential,
  regenerateFinalReviewShare,
  renewFinalReviewShare,
  requestFinalReviewOperationsSupplement,
  revokeFinalReviewShare,
  submitFinalReviewFeedback,
  updateFinalReviewAnnotation
} from "./services/finalReviewShare.js";

dotenv.config();

export const app = express();
const port = Number(process.env.API_PORT ?? 8787);
type RequestActor = { actorName: string; actorRole: Role; actorId?: string; bootstrap?: boolean; trusted?: boolean };
export type AiReviewQueueMessage = { jobId: string; taskId: string; submissionRound: number };
export const AI_REVIEW_QUEUE_TOPIC = "emke-ai-review";
const requestActors = new WeakMap<express.Request, RequestActor>();
const requestMeasurements = new WeakMap<express.Request, ReturnType<typeof createRequestMetrics>>();
const requestReviewSnapshots = new WeakMap<express.Request, ReviewSnapshot>();

app.use((req, res, next) => {
  const metrics = createRequestMetrics();
  requestMeasurements.set(req, metrics);
  res.setHeader("X-Request-Id", metrics.requestId);
  res.setHeader("Server-Timing", metrics.serverTiming());
  const originalEnd = res.end.bind(res);
  let finalized = false;
  res.json = ((body: unknown) => {
    const serializeStartedAt = performance.now();
    const serialized = serializeResponseJson(body, {
      replacer: res.app.get("json replacer"),
      spaces: res.app.get("json spaces"),
      escape: res.app.get("json escape") === true
    });
    metrics.mark("serialize", performance.now() - serializeStartedAt);
    metrics.setResponseBytes(Buffer.byteLength(serialized ?? ""));
    if (!res.getHeader("Content-Type")) res.type("json");
    return res.send(serialized);
  }) as typeof res.json;
  res.end = ((chunk?: unknown, encoding?: BufferEncoding | (() => void), callback?: () => void) => {
    if (!finalized) {
      finalized = true;
      const current = metrics.summary();
      if (current.responseBytes === 0 && chunk !== undefined && chunk !== null) {
        const bytes = Buffer.isBuffer(chunk)
          ? chunk.byteLength
          : Buffer.byteLength(String(chunk), typeof encoding === "string" ? encoding : undefined);
        metrics.setResponseBytes(bytes);
      }
      if (!res.headersSent) res.setHeader("Server-Timing", metrics.serverTiming());
      logSlowRequest(metrics);
    }
    if (typeof encoding === "function") return originalEnd(chunk as never, encoding);
    if (encoding && callback) return originalEnd(chunk as never, encoding, callback);
    if (encoding) return originalEnd(chunk as never, encoding);
    if (callback) return originalEnd(chunk as never, callback);
    return originalEnd(chunk as never);
  }) as typeof res.end;
  next();
});

async function serveReviewMedia(req: express.Request, res: express.Response) {
  res.setHeader("Cache-Control", "no-store");
  const unavailable = (status = 404) => res.status(status).json({ error: "媒体不可用", code: "REVIEW_MEDIA_UNAVAILABLE" });
  try {
    const mediaId = typeof req.params.mediaId === "string" ? req.params.mediaId : "";
    if (!/^media_[A-Za-z0-9_-]{24,128}$/.test(mediaId)) throw new ReviewMediaGrantError();
    const search = new URL(req.originalUrl, "http://review.invalid").searchParams;
    if ([...search.keys()].some((key) => key !== "expires" && key !== "grant") || search.getAll("expires").length !== 1 || search.getAll("grant").length !== 1) throw new ReviewMediaGrantError();
    const expiresValue = search.get("expires") ?? "";
    const grant = search.get("grant") ?? "";
    if (!/^[1-9][0-9]{0,15}$/.test(expiresValue)) throw new ReviewMediaGrantError();
    const expiresAt = Number(expiresValue);
    if (!Number.isSafeInteger(expiresAt)) throw new ReviewMediaGrantError();
    const locator = await getReviewMediaLocator(mediaId);
    if (!locator) throw new ReviewMediaGrantError();
    const access = await getTaskMediaAccess(locator.taskId);
    if (!access) throw new ReviewMediaGrantError();
    verifyReviewMediaGrant({ mediaId, locator, access, expiresAt, grant });
    const record = await getReviewMediaForActiveAccess({ opaqueId: mediaId, expectedLocator: locator, expectedAccessVersion: access.version });
    if (!record) throw new ReviewMediaGrantError();
    const bytes = Buffer.from(record.base64, "base64");
    const etag = `"${record.sha256}"`;
    const maxAge = Math.max(0, Math.min(300, expiresAt - Math.floor(Date.now() / 1000)));
    res.setHeader("Content-Type", record.mimeType);
    res.setHeader("Content-Length", String(bytes.byteLength));
    res.setHeader("Cache-Control", `private, max-age=${maxAge}, immutable`);
    res.setHeader("ETag", etag);
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (matchesIfNoneMatch(req.header("if-none-match"), etag)) return res.status(304).end();
    if (req.method === "HEAD") return res.status(200).end();
    return res.status(200).send(bytes);
  } catch (error) {
    if (error instanceof ReviewMediaSigningError || isTransientDatabaseError(error)) return unavailable(503);
    return unavailable();
  }
}

function matchesIfNoneMatch(header: string | undefined, etag: string) {
  if (!header) return false;
  if (header.trim() === "*") return true;
  const expected = etag.replace(/^W\//, "");
  return header.split(",").some((candidate) => candidate.trim().replace(/^W\//, "") === expected);
}

function safeProjectedMediaUrl(value: unknown) {
  return typeof value === "string" && (/^https:\/\//i.test(value) || value.startsWith("/api/review-media/")) ? value : undefined;
}
app.use(cors());

function requestMetrics(req: express.Request): ReturnType<typeof createRequestMetrics> {
  const metrics = requestMeasurements.get(req);
  if (!metrics) throw new Error("请求测量尚未初始化");
  return metrics;
}

function logSlowRequest(metrics: ReturnType<typeof createRequestMetrics>) {
  const summary = metrics.summary();
  const configuredThreshold = Number(process.env.REQUEST_METRICS_SLOW_THRESHOLD_MS ?? 1_000);
  const thresholdMs = Number.isFinite(configuredThreshold) && configuredThreshold >= 0 ? configuredThreshold : 1_000;
  if (summary.totalMs < thresholdMs) return;
  console.info(JSON.stringify({
    event: "api_request_slow",
    ...summary
  }));
}

function serializeResponseJson(value: unknown, options: { replacer?: (this: unknown, key: string, value: unknown) => unknown; spaces?: string | number; escape: boolean }) {
  const json = options.replacer || options.spaces
    ? JSON.stringify(value, options.replacer, options.spaces)
    : JSON.stringify(value);
  if (!options.escape || typeof json !== "string") return json;
  return json.replace(/[<>&]/g, (character) => {
    if (character === "<") return "\\u003c";
    if (character === ">") return "\\u003e";
    return "\\u0026";
  });
}

function actor(req: express.Request): RequestActor {
  const sessionActor = requestActors.get(req);
  if (sessionActor) return sessionActor;
  throw new Error("请求身份尚未通过验证");
}

function legacyHeaderActor(req: express.Request): RequestActor | undefined {
  const actorRole = decodeHeaderValue(req.header("x-actor-role"));
  if (!isClientRole(actorRole)) return undefined;
  const actorName = decodeHeaderValue(req.header("x-actor-name"), "未命名");
  return {
    actorName,
    actorRole,
    actorId: decodeHeaderValue(req.header("x-actor-id"), actorName)
  };
}

function assertTaskActorPermission(req: express.Request, task: Pick<ReviewTask, "submitterId" | "submitterName" | "ownerMigrationState" | "status">, action: string) {
  assertProjectWritable(task);
  const requestActor = actor(req);
  assertTaskPermission(requestActor.actorRole, task, requestActor.actorId ?? requestActor.actorName, action, requestActor.trusted === true);
}

function bearerToken(req: express.Request) {
  const authorization = req.header("authorization") ?? "";
  return authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
}

function matchesPlainSecret(provided: string, expected: string) {
  const providedBytes = Buffer.from(provided);
  const expectedBytes = Buffer.from(expected);
  return providedBytes.length === expectedBytes.length && crypto.timingSafeEqual(providedBytes, expectedBytes);
}

/** Hashing normalizes buffer length so the cron comparison has one timing-safe path. */
function matchesCronSecret(provided: string, expected: string) {
  const providedDigest = crypto.createHash("sha256").update(provided).digest();
  const expectedDigest = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

async function legacyHeaderAuthAllowed() {
  if (await trustedAccountsInitialized()) return false;
  if (process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH === "1") return true;
  return process.env.NODE_ENV === "test" && process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH !== "0";
}

function expectedAccessCode(role: Role) {
  const accessCode = process.env.REVIEW_ACCESS_CODE ?? "emke.de";
  if (role !== "管理员") return accessCode;
  const adminAccessCode = process.env.REVIEW_ADMIN_ACCESS_CODE?.trim();
  if (adminAccessCode) return adminAccessCode;
  return process.env.VERCEL === "1" ? undefined : accessCode;
}

async function requireAccess(req: express.Request, res: express.Response, next: express.NextFunction) {
  const metrics = requestMetrics(req);
  const authStartedAt = performance.now();
  let authFinished = false;
  const finishAuth = () => {
    if (authFinished) return;
    authFinished = true;
    metrics.mark("auth", performance.now() - authStartedAt);
  };
  try {
    const disabledMediaMigrationRoute = req.path === "/api/admin/review-media-migration" && process.env.REVIEW_MEDIA_MIGRATION_ENABLED !== "1";
    if (req.path === "/api/access" || req.path === "/api/health" || disabledMediaMigrationRoute || (req.path === "/api/session" && req.method === "DELETE")) {
      finishAuth();
      return next();
    }
    const token = bearerToken(req);
    if (token) {
      metrics.increment("sessionReads");
      const session = await readSession(token);
      if (session && isClientRole(session.role)) {
        if (session.bootstrap && await trustedAccountsInitialized()) {
          finishAuth();
          return res.status(401).json({ error: "会话已失效，请重新登录" });
        }
        requestActors.set(req, { actorName: session.name, actorRole: session.role, actorId: session.accountId, bootstrap: session.bootstrap, trusted: !session.bootstrap });
        if (session.bootstrap && !(req.path === "/api/accounts" && req.method === "POST")) {
          finishAuth();
          return res.status(403).json({ error: "Bootstrap 管理员只能创建首个可信管理员帐户" });
        }
        scheduleRecycleCatchUpAfterResponse(req, res);
        finishAuth();
        return next();
      }
    }
    if (await legacyHeaderAuthAllowed()) {
      const requestActor = legacyHeaderActor(req);
      const roleAccessCode = requestActor ? expectedAccessCode(requestActor.actorRole) : undefined;
      const providedAccessCode = decodeHeaderValue(req.header("x-access-code"));
      if (requestActor && roleAccessCode && providedAccessCode === roleAccessCode) {
        requestActors.set(req, requestActor);
        scheduleRecycleCatchUpAfterResponse(req, res);
        finishAuth();
        return next();
      }
    }
    finishAuth();
    return res.status(401).json({ error: "会话已失效，请重新登录" });
  } finally {
    finishAuth();
  }
}

async function log(taskId: string | undefined, req: express.Request, action: string) {
  await mutateDb((db) => {
    db.logs.unshift({ id: uid("log"), taskId, ...actor(req), action, createdAt: now() });
  });
}

const finalReviewPublicRouter = express.Router();
const finalReviewRateLimits = new Map<string, { count: number; resetAt: number }>();
const finalReviewIpRateLimits = new Map<string, { count: number; resetAt: number }>();
const finalReviewPublicJson = express.json({ limit: "32kb" });
let finalReviewRateLimitConfig = "";
const finalReviewBindings = new WeakMap<express.Request, Readonly<{ taskId: string; submissionRound: number; publicId: string }>>();

function finalReviewPublicIdParam(req: express.Request) {
  return typeof req.params.publicId === "string" ? req.params.publicId : "";
}

function finalReviewCredentialParam(req: express.Request) {
  return `${finalReviewPublicIdParam(req)}.${req.header("x-final-review-signature") ?? ""}`;
}

async function guardFinalReviewPublicRequest(req: express.Request, res: express.Response, next: express.NextFunction) {
  setFinalReviewPrivacyHeaders(res);
  try {
    const sharedSourceLimitError = await finalReviewSharedSourceRateLimit(req);
    if (sharedSourceLimitError) return sendFinalReviewError(res, sharedSourceLimitError);
    const sourceLimitError = finalReviewSourceRateLimit(req);
    if (sourceLimitError) return sendFinalReviewError(res, sourceLimitError);
    assertFinalReviewCredentialFormat(finalReviewCredentialParam(req));
    const sharedCredentialLimitError = await finalReviewSharedCredentialRateLimit(req);
    if (sharedCredentialLimitError) return sendFinalReviewError(res, sharedCredentialLimitError);
    const credentialLimitError = finalReviewCredentialRateLimit(req);
    if (credentialLimitError) return sendFinalReviewError(res, credentialLimitError);
    const db = await readDb();
    finalReviewBindings.set(req, preverifyFinalReviewCredential(db, finalReviewCredentialParam(req)));
    return next();
  } catch (error) {
    return sendFinalReviewError(res, asFinalReviewError(error));
  }
}

async function finalReviewSharedSourceRateLimit(req: express.Request) {
  if (process.env.VERCEL !== "1") return undefined;
  const { sourceRateLimitId } = finalReviewFirewallRateLimitIds();
  try {
    return finalReviewSharedRateLimitResult(await checkRateLimit(sourceRateLimitId, {
      headers: requestHeadersForFirewall(req),
      rateLimitKey: finalReviewSourceHash(req)
    }));
  } catch {
    return new FinalReviewRequestError("终审限流服务暂时不可用", 503);
  }
}

async function finalReviewSharedCredentialRateLimit(req: express.Request) {
  if (process.env.VERCEL !== "1") return undefined;
  const { credentialRateLimitId } = finalReviewFirewallRateLimitIds();
  const sourceHash = finalReviewSourceHash(req);
  const credentialHash = finalReviewCredentialHash(req);
  try {
    return finalReviewSharedRateLimitResult(await checkRateLimit(credentialRateLimitId, {
      headers: requestHeadersForFirewall(req),
      rateLimitKey: `${sourceHash}:${credentialHash}`
    }));
  } catch {
    return new FinalReviewRequestError("终审限流服务暂时不可用", 503);
  }
}

function finalReviewFirewallRateLimitIds() {
  const sourceRateLimitId = process.env.FINAL_REVIEW_SOURCE_RATE_LIMIT_ID?.trim();
  const credentialRateLimitId = process.env.FINAL_REVIEW_CREDENTIAL_RATE_LIMIT_ID?.trim();
  if (!sourceRateLimitId || !credentialRateLimitId || sourceRateLimitId === credentialRateLimitId) {
    throw new FinalReviewRequestError("终审限流服务未配置", 503);
  }
  return { sourceRateLimitId, credentialRateLimitId };
}

function finalReviewSharedRateLimitResult(result: Awaited<ReturnType<typeof checkRateLimit>>) {
  if (result.rateLimited) {
    return new FinalReviewRequestError("终审请求过于频繁，请稍后重试", 429);
  }
  if (result.error) {
    return new FinalReviewRequestError("终审限流服务暂时不可用", 503);
  }
  return undefined;
}

function requestHeadersForFirewall(req: express.Request) {
  const headers = new Headers();
  for (const name of ["host", "x-vercel-forwarded-for", "x-real-ip"]) {
    const value = req.header(name);
    if (value) headers.set(name, value);
  }
  return headers;
}

function finalReviewRateLimitSettings() {
  const max = positiveIntegerSetting(process.env.FINAL_REVIEW_RATE_LIMIT_MAX, 120);
  const ipMax = positiveIntegerSetting(process.env.FINAL_REVIEW_IP_RATE_LIMIT_MAX, 600);
  const windowMs = positiveIntegerSetting(process.env.FINAL_REVIEW_RATE_LIMIT_WINDOW_MS, 60_000);
  const bucketCap = positiveIntegerSetting(process.env.FINAL_REVIEW_RATE_LIMIT_BUCKET_CAP, 10_000);
  const config = `${max}:${ipMax}:${windowMs}:${bucketCap}`;
  if (config !== finalReviewRateLimitConfig) {
    finalReviewRateLimits.clear();
    finalReviewIpRateLimits.clear();
    finalReviewRateLimitConfig = config;
  }
  return { max, ipMax, windowMs, bucketCap };
}

function finalReviewSourceRateLimit(req: express.Request) {
  const { ipMax, windowMs, bucketCap } = finalReviewRateLimitSettings();
  const currentTime = Date.now();
  if (!consumeFinalReviewRateBucket(finalReviewIpRateLimits, finalReviewSourceHash(req), ipMax, windowMs, bucketCap, currentTime)) {
    return new FinalReviewRequestError("终审请求过于频繁，请稍后重试", 429);
  }
  return undefined;
}

function finalReviewCredentialRateLimit(req: express.Request) {
  const { max, windowMs, bucketCap } = finalReviewRateLimitSettings();
  const sourceHash = finalReviewSourceHash(req);
  const credentialHash = finalReviewCredentialHash(req);
  const currentTime = Date.now();
  if (!consumeFinalReviewRateBucket(
    finalReviewRateLimits,
    `${sourceHash}:${credentialHash}`,
    max,
    windowMs,
    bucketCap,
    currentTime
  )) {
    return new FinalReviewRequestError("终审请求过于频繁，请稍后重试", 429);
  }
  return undefined;
}

function finalReviewSourceHash(req: express.Request) {
  const sourceIp = process.env.VERCEL === "1"
    ? req.header("x-vercel-forwarded-for") || req.ip || req.socket.remoteAddress || "unknown"
    : req.ip || req.socket.remoteAddress || "unknown";
  return crypto.createHash("sha256").update(sourceIp).digest("hex");
}

function finalReviewCredentialHash(req: express.Request) {
  return crypto.createHash("sha256").update(finalReviewCredentialParam(req)).digest("hex");
}

function consumeFinalReviewRateBucket(
  buckets: Map<string, { count: number; resetAt: number }>,
  key: string,
  max: number,
  windowMs: number,
  bucketCap: number,
  currentTime: number
) {
  const previous = buckets.get(key);
  const entry = !previous || previous.resetAt <= currentTime
    ? { count: 0, resetAt: currentTime + windowMs }
    : previous;
  if (entry.count >= max) return false;
  entry.count += 1;
  if (!previous || previous.resetAt <= currentTime) {
    if (buckets.size >= bucketCap) {
      for (const [storedKey, storedEntry] of buckets) {
        if (storedEntry.resetAt <= currentTime) buckets.delete(storedKey);
      }
    }
    while (buckets.size >= bucketCap) {
      const oldestKey = buckets.keys().next().value;
      if (typeof oldestKey !== "string") break;
      buckets.delete(oldestKey);
    }
  }
  buckets.set(key, entry);
  return true;
}

export function finalReviewRateLimitBucketCountsForTest() {
  return { credential: finalReviewRateLimits.size, ip: finalReviewIpRateLimits.size };
}

export function resetFinalReviewRateLimitsForTest() {
  finalReviewRateLimits.clear();
  finalReviewIpRateLimits.clear();
  finalReviewRateLimitConfig = "";
}

function positiveIntegerSetting(value: string | undefined, fallback: number) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function resemblesFinalReviewPrefix(originalUrl: string) {
  const rawPath = originalUrl.split("?", 1)[0];
  try {
    return decodeURIComponent(rawPath).toLowerCase().startsWith("/api/final-review");
  } catch {
    return rawPath.toLowerCase().startsWith("/api/final-review");
  }
}

function finalReviewPublicJsonOnly(req: express.Request, res: express.Response, next: express.NextFunction) {
  setFinalReviewPrivacyHeaders(res);
  const contentType = req.header("content-type")?.trim() ?? "";
  const contentEncoding = req.header("content-encoding")?.trim().toLowerCase();
  if (
    !/^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/i.test(contentType) ||
    (contentEncoding && contentEncoding !== "identity")
  ) {
    return res.status(415).json({ error: "终审请求内容类型不支持" });
  }
  return finalReviewPublicJson(req, res, next);
}

finalReviewPublicRouter.get("/:publicId", guardFinalReviewPublicRequest, async (req, res) => {
  try {
    const binding = requiredFinalReviewBinding(req);
    const result = await mutateDbWithStore([taskMediaAccessKey(binding.taskId)], ({ database, store }) => {
      const before = finalReviewMediaCapability(database, binding.taskId);
      const access = readTaskMediaAccessFromStore(store, binding.taskId);
      const opened = openFinalReviewShare(database, finalReviewCredentialParam(req), {
        projectFrames: ({ task, share, frames }) => projectFramesWithSignedMedia({
          task,
          frames,
          access,
          maximumExpiresAt: Date.parse(share.expiresAt)
        }).map((frame) => ({
          id: frame.id,
          frameName: frame.frameName,
          width: frame.width,
          height: frame.height,
          thumbnailUrl: safeProjectedMediaUrl(frame.thumbnailUrl),
          exportedImageUrl: safeProjectedMediaUrl(frame.exportedImageUrl),
          sortOrder: frame.sortOrder
        }))
      });
      rotateMediaIfFinalCapabilityChanged(database, store, binding.taskId, before);
      return opened;
    });
    if (result.error) return sendFinalReviewError(res, result.error);
    return res.json(result.payload);
  } catch (error) {
    return sendFinalReviewError(res, asFinalReviewError(error));
  }
});

finalReviewPublicRouter.post("/:publicId/claim", guardFinalReviewPublicRequest, finalReviewPublicJsonOnly, async (req, res) => {
  return runFinalReviewMutation(req, res, (db) => claimFinalReviewShare(db, finalReviewCredentialParam(req), req.body));
});

finalReviewPublicRouter.post("/:publicId/annotations", guardFinalReviewPublicRequest, finalReviewPublicJsonOnly, async (req, res) => {
  return runFinalReviewMutation(req, res, (db) => createFinalReviewAnnotation(db, finalReviewCredentialParam(req), req.body), 201);
});

finalReviewPublicRouter.patch("/:publicId/annotations/:annotationId", guardFinalReviewPublicRequest, finalReviewPublicJsonOnly, async (req, res) => {
  return runFinalReviewMutation(req, res, (db) => updateFinalReviewAnnotation(
    db,
    finalReviewCredentialParam(req),
    typeof req.params.annotationId === "string" ? req.params.annotationId : "",
    req.body
  ));
});

finalReviewPublicRouter.post("/:publicId/submit-feedback", guardFinalReviewPublicRequest, finalReviewPublicJsonOnly, async (req, res) => {
  return runFinalReviewMutation(req, res, (db) => submitFinalReviewFeedback(db, finalReviewCredentialParam(req), req.body));
});

finalReviewPublicRouter.post("/:publicId/request-operations-supplement", guardFinalReviewPublicRequest, finalReviewPublicJsonOnly, async (req, res) => {
  return runFinalReviewMutation(req, res, (db) => requestFinalReviewOperationsSupplement(db, finalReviewCredentialParam(req), req.body));
});

finalReviewPublicRouter.post("/:publicId/approve", guardFinalReviewPublicRequest, finalReviewPublicJsonOnly, async (req, res) => {
  return runFinalReviewMutation(req, res, (db) => approveFinalReview(db, finalReviewCredentialParam(req), req.body));
});

finalReviewPublicRouter.use(requireAccess);

finalReviewPublicRouter.use((_req, res) => {
  setFinalReviewPrivacyHeaders(res);
  return res.status(404).json({ error: "终审接口不存在" });
});

finalReviewPublicRouter.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const requestError = error as { status?: number; type?: string };
  if (requestError.status === 413 || requestError.type === "entity.too.large") {
    return res.status(413).json({ error: "终审请求内容过大" });
  }
  if (requestError.status === 400 || requestError.type === "entity.parse.failed") {
    return res.status(400).json({ error: "终审请求内容格式不合法" });
  }
  if (requestError.status === 415) {
    return res.status(415).json({ error: "终审请求内容类型不支持" });
  }
  return res.status(500).json({ error: "终审请求失败" });
});

app.use("/api/final-review", finalReviewPublicRouter);
app.use((req, res, next) => {
  if (!resemblesFinalReviewPrefix(req.originalUrl)) return next();
  setFinalReviewPrivacyHeaders(res);
  void requireAccess(req, res, () => {
    res.status(404).json({ error: "终审接口不存在" });
  }).catch(next);
});
app.route("/api/review-media/:mediaId").get(serveReviewMedia).head(serveReviewMedia);
app.use(express.json({ limit: process.env.API_JSON_LIMIT ?? "240mb" }));

app.get("/api/maintenance/recycle-bin-purge", async (req, res) => {
  const configuredSecret = process.env.CRON_SECRET?.trim();
  if (!configuredSecret) {
    // Production must never accept or silently skip a scheduled destructive request without its secret.
    return res.status(503).json({ error: "回收站清理服务未配置" });
  }
  if (!matchesCronSecret(bearerToken(req), configuredSecret)) {
    return res.status(401).json({ error: "回收站清理请求未授权" });
  }
  try {
    return res.json(await purgeDueRecycledProjects("scheduled"));
  } catch {
    console.error(JSON.stringify({ event: "recycle_bin_scheduled_purge_failed" }));
    return res.status(503).json({ error: "回收站清理暂时不可用" });
  }
});

app.all("/api/maintenance/recycle-bin-purge", (_req, res) => {
  return res.status(405).json({ error: "回收站清理仅支持 GET" });
});

app.use(requireAccess);

app.post("/api/access", async (req, res) => {
  const accountId = typeof req.body?.accountId === "string" ? req.body.accountId.trim().toLowerCase() : "";
  const submittedAccessCode = typeof req.body?.accessCode === "string" ? req.body.accessCode : "";
  const networkAddress = req.ip || req.socket.remoteAddress || "unknown";
  const genericFailure = () => res.status(401).json({ error: "账号或访问码错误" });
  try {
    await reserveLoginAttempt(accountId, networkAddress);
  } catch (error) {
    if (error instanceof LoginRateLimitError) {
      res.setHeader("Retry-After", String(error.retryAfterSeconds));
      return res.status(429).json({ error: error.message });
    }
    return res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
  let identity: { accountId: string; name: string; role: Role; bootstrap: boolean } | undefined;
  try {
    if (accountId === "admin") {
      const bootstrapAccessCode = process.env.REVIEW_ADMIN_ACCESS_CODE?.trim();
      const [initialized, hasActiveAdministrator] = await Promise.all([trustedAccountsInitialized(), hasActiveTrustedAdministrator()]);
      await verifyAccessCodeWithFallback(submittedAccessCode);
      if (!bootstrapAccessCode || initialized || hasActiveAdministrator || !matchesPlainSecret(submittedAccessCode, bootstrapAccessCode)) return genericFailure();
      identity = { accountId: "admin", name: "Bootstrap administrator", role: "管理员", bootstrap: true };
    } else {
      const account = await readTrustedAccount(accountId);
      const accessCodeVerified = await verifyAccessCodeWithFallback(submittedAccessCode, account?.accessCodeHash);
      if (!account || !account.active || !accessCodeVerified) return genericFailure();
      identity = { accountId: account.id, name: account.displayName, role: account.role, bootstrap: false };
    }
  } catch {
    return genericFailure();
  }
  if (!identity) return genericFailure();
  try {
    await resetLoginAttempts(accountId, networkAddress);
  } catch (error) {
    return res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
  const token = crypto.randomBytes(32).toString("base64url");
  const createdAt = now();
  const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
  try {
    await createSession(token, {
      id: uid("session"),
      accountId: identity.accountId,
      role: identity.role,
      name: identity.name,
      createdAt,
      expiresAt,
      bootstrap: identity.bootstrap
    });
    res.json({ session: { token, accountId: identity.accountId, name: identity.name, role: identity.role, expiresAt } });
  } catch (error) {
    res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.get("/api/accounts", async (req, res) => {
  const requestActor = actor(req);
  if (requestActor.bootstrap || requestActor.actorRole !== "管理员") return res.status(403).json({ error: "仅可信管理员可管理帐户" });
  const accounts = await listTrustedAccounts();
  return res.json({ accounts: accounts.map(publicTrustedAccount) });
});

type OwnershipMigrationScan = {
  version: 1;
  createdAt: string;
  expiresAt: string;
  plan: OwnershipMigrationPlan;
};

const ownershipMigrationScanTtlMs = 15 * 60 * 1000;

app.post("/api/accounts/ownership-migration/dry-run", async (req, res) => {
  const requestActor = actor(req);
  if (requestActor.bootstrap || requestActor.actorRole !== "管理员") return res.status(403).json({ error: "仅可信管理员可迁移项目归属" });
  try {
    const [db, accounts] = await Promise.all([readDb(), listTrustedAccounts()]);
    const plan = planOwnershipMigration(db.tasks, accounts);
    const scanId = crypto.randomUUID();
    const createdAt = now();
    const expiresAt = new Date(Date.parse(createdAt) + ownershipMigrationScanTtlMs).toISOString();
    await writeStoreValue<OwnershipMigrationScan>(ownershipMigrationScanKey(scanId), { version: 1, createdAt, expiresAt, plan });
    ownershipMigrationAudit(requestActor.actorId, "dry-run", plan.report);
    return res.json({ scanId, expiresAt, report: plan.report });
  } catch (error) {
    return res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.post("/api/accounts/ownership-migration/apply", async (req, res) => {
  const requestActor = actor(req);
  if (requestActor.bootstrap || requestActor.actorRole !== "管理员") return res.status(403).json({ error: "仅可信管理员可迁移项目归属" });
  const scanId = typeof req.body?.scanId === "string" ? req.body.scanId.trim().toLowerCase() : "";
  if (!scanId || !/^[a-f0-9-]{1,64}$/.test(scanId)) return res.status(400).json({ error: "scanId 不合法" });
  const scanKey = ownershipMigrationScanKey(scanId);
  try {
    const scan = await readStoreValue<OwnershipMigrationScan>(scanKey);
    if (!scan) return res.status(404).json({ error: "迁移扫描不存在或已失效" });
    if (Date.parse(scan.expiresAt) <= Date.now()) {
      await deleteStoreValue(scanKey);
      return res.status(404).json({ error: "迁移扫描不存在或已失效" });
    }
    const report = await mutateDb((db) => applyOwnershipMigration(db.tasks, scan.plan, now()));
    await deleteStoreValue(scanKey);
    ownershipMigrationAudit(requestActor.actorId, "apply", report);
    return res.json({ report });
  } catch (error) {
    return res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.post("/api/accounts", async (req, res) => {
  const requestActor = actor(req);
  if (!requestActor.bootstrap && requestActor.actorRole !== "管理员") return res.status(403).json({ error: "仅可信管理员可管理帐户" });
  if (requestActor.bootstrap && req.body?.role !== "管理员") return res.status(403).json({ error: "Bootstrap 管理员只能创建首个可信管理员帐户" });
  try {
    const accessCode = typeof req.body?.accessCode === "string" ? req.body.accessCode : "";
    const input = {
      id: typeof req.body?.id === "string" ? req.body.id : "",
      displayName: typeof req.body?.displayName === "string" ? req.body.displayName : "",
      role: requestActor.bootstrap ? "管理员" as const : req.body?.role as Role,
      active: true,
      accessCodeHash: await hashAccessCode(accessCode),
      legacyAliases: Array.isArray(req.body?.legacyAliases) ? req.body.legacyAliases : [],
      createdById: requestActor.actorId ?? "admin"
    };
    const account = requestActor.bootstrap
      ? await createFirstTrustedAdministrator(input)
      : await createManagedTrustedAccount(input);
    if (requestActor.bootstrap) await purgeLegacySessionsIfInitialized().catch(() => false);
    accountAudit(requestActor.actorId, account.id, "create");
    return res.status(201).json({ account: publicTrustedAccount(account) });
  } catch (error) {
    return res.status(accountErrorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.patch("/api/accounts/:id", async (req, res) => {
  const requestActor = actor(req);
  if (requestActor.bootstrap || requestActor.actorRole !== "管理员") return res.status(403).json({ error: "仅可信管理员可管理帐户" });
  try {
    const expectedUpdatedAt = typeof req.body?.expectedUpdatedAt === "string" ? req.body.expectedUpdatedAt : "";
    if (!expectedUpdatedAt) return res.status(400).json({ error: "expectedUpdatedAt 不能为空" });
    const updates = Object.fromEntries(["displayName", "role", "active", "legacyAliases"]
      .filter((key) => Object.prototype.hasOwnProperty.call(req.body ?? {}, key))
      .map((key) => [key, req.body[key]]));
    const account = await updateManagedTrustedAccount(req.params.id, updates, expectedUpdatedAt);
    accountAudit(requestActor.actorId, account.id, "update");
    return res.json({ account: publicTrustedAccount(account) });
  } catch (error) {
    return res.status(accountErrorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.post("/api/accounts/:id/reset-access-code", async (req, res) => {
  const requestActor = actor(req);
  if (requestActor.bootstrap || requestActor.actorRole !== "管理员") return res.status(403).json({ error: "仅可信管理员可管理帐户" });
  try {
    const expectedUpdatedAt = typeof req.body?.expectedUpdatedAt === "string" ? req.body.expectedUpdatedAt : "";
    const accessCode = typeof req.body?.accessCode === "string" ? req.body.accessCode : "";
    if (!expectedUpdatedAt) return res.status(400).json({ error: "expectedUpdatedAt 不能为空" });
    const account = await resetTrustedAccountAccessCode(req.params.id, await hashAccessCode(accessCode), expectedUpdatedAt);
    accountAudit(requestActor.actorId, account.id, "reset-access-code");
    return res.json({ account: publicTrustedAccount(account) });
  } catch (error) {
    return res.status(accountErrorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.delete("/api/session", async (req, res) => {
  const token = bearerToken(req);
  if (token) await consumeSession(token);
  res.json({ ok: true });
});

app.post("/api/admin/review-media-migration", async (req, res) => {
  if (process.env.REVIEW_MEDIA_MIGRATION_ENABLED !== "1") return res.status(404).json({ error: "媒体迁移维护未启用" });
  const requestActor = actor(req);
  if (!requestActor.trusted || requestActor.bootstrap || requestActor.actorRole !== "管理员") return res.status(403).json({ error: "仅可信管理员可执行媒体维护" });
  if (!req.body || typeof req.body.apply !== "boolean" || !Number.isSafeInteger(req.body.batchSize) || req.body.batchSize < 1 || req.body.batchSize > 100) {
    return res.status(400).json({ error: "必须提供 apply 布尔值和 1-100 的 batchSize" });
  }
  try {
    const report = await migrateReviewMediaStorage({ dryRun: !req.body.apply, batchSize: req.body.batchSize });
    return res.json(report);
  } catch (error) {
    return res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.get("/api/health", async (_req, res) => {
  const providerFacts = await readHealthProviderFacts(getAiProviderConfigAsync);
  res.json({
    ok: true,
    storageMode: getStorageMode(),
    durableStorage: isDurableStorage(),
    sessionReady: isDurableStorage() && (process.env.VERCEL !== "1" || Boolean(process.env.REVIEW_ADMIN_ACCESS_CODE?.trim())),
    ...providerFacts,
    maxUploadImages: maxUploadImagesPerTask(),
    maxUploadDataUrlCharacters: maxUploadDataUrlCharacters()
  });
});

app.get("/api/settings", async (req, res) => {
  try {
    assertRole(actor(req).actorRole, ["管理员"], "查看系统设置");
  } catch (error) {
    return res.status(403).json({ error: errorMessage(error) });
  }
  const aiProvider = await getAiProviderConfigAsync();
  res.json({
    aiProvider: withoutSecret(aiProvider),
    aiKeyConfigured: aiProvider.configured,
    aiModel: aiProvider.model,
    maxUploadImagesPerTask: maxUploadImagesPerTask(),
    brandStandardPath: (await loadBrandStandardAsync()).path,
    storageMode: getStorageMode()
  });
});

app.post("/api/settings/ai-config", async (req, res) => {
  try {
    assertRole(actor(req).actorRole, ["管理员"], "更新 AI 配置");
    const saved = await saveAndPublishHealthProviderFacts(() => saveAiProviderConfigAsync({
      providerName: req.body.providerName,
      apiKey: req.body.apiKey,
      baseURL: req.body.baseURL,
      model: req.body.model
    }));
    res.json({ aiProvider: withoutSecret(saved) });
  } catch (error) {
    res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.get("/api/vis/current", async (_req, res) => {
  try {
    const standard = await loadBrandStandardAsync();
    const sections = parseMarkdownSections(standard.content);
    res.json({ ...standard, sections, content: standard.content });
  } catch (error) {
    res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.post("/api/vis/current", async (req, res) => {
  try {
    assertRole(actor(req).actorRole, ["管理员"], "上传 VIS 标准源");
    const saved = await saveUploadedBrandStandardAsync(String(req.body.content ?? ""), req.body.fileName);
    const sections = parseMarkdownSections(saved.content);
    res.json({ ...saved, sections, content: saved.content });
  } catch (error) {
    res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

async function readRequestReviewSnapshot(req: express.Request) {
  const cached = requestReviewSnapshots.get(req);
  if (cached) return cached;
  const metrics = requestMetrics(req);
  const readStartedAt = performance.now();
  try {
    const snapshot = createReviewSnapshot(await readDb(metrics));
    requestReviewSnapshots.set(req, snapshot);
    return snapshot;
  } finally {
    metrics.mark("reviewRead", performance.now() - readStartedAt);
  }
}

function reviewProjectionSession(req: express.Request): ReviewSession {
  const requestActor = actor(req);
  return {
    id: `request:${requestMetrics(req).requestId}`,
    tokenHash: "request-projection",
    role: requestActor.actorRole,
    name: requestActor.actorName,
    userId: requestActor.actorId ?? requestActor.actorName,
    trusted: requestActor.trusted === true,
    bootstrap: requestActor.bootstrap === true,
    createdAt: new Date().toISOString(),
    expiresAt: new Date().toISOString()
  };
}

function scheduleReviewMaintenance(res: express.Response, maintenance: () => Promise<void>) {
  res.once("finish", () => {
    void maintenance().catch(() => {
      console.error(JSON.stringify({ event: "review_snapshot_maintenance_failed" }));
    });
  });
}

/** Authenticated app requests may catch up after the response; public and health routes never reach this hook. */
function scheduleRecycleCatchUpAfterResponse(req: express.Request, res: express.Response) {
  res.once("finish", () => {
    if (process.env.NODE_ENV === "test" && process.env.RECYCLE_CATCH_UP_TEST_ENABLED !== "1") return;
    const requestSnapshot = req.method === "GET" ? requestReviewSnapshots.get(req) : undefined;
    // Defer one turn beyond response completion so ordinary read budgets are
    // unaffected; the maintenance service itself enforces single-flight work.
    setTimeout(() => {
      void scheduleRecycleCatchUp(requestSnapshot?.database);
    }, 0);
  });
}

app.get("/api/reviews", async (req, res) => {
  const initialSnapshot = await readRequestReviewSnapshot(req);
  const reconcileStartedAt = performance.now();
  const reconciliation = reconcileStaleAiReviews(initialSnapshot);
  requestMetrics(req).mark("reconcile", performance.now() - reconcileStartedAt);
  scheduleReviewMaintenance(res, reconciliation.maintenance);
  res.json(projectDashboard(reconciliation.snapshot, reviewProjectionSession(req)));
});

app.get("/api/reviews/:id/status", async (req, res) => {
  let knownUpdatedAt: string | undefined;
  try {
    knownUpdatedAt = parseKnownReviewStatusTimestamp(req.query.knownUpdatedAt);
  } catch (error) {
    return res.status(400).json({ error: errorMessage(error) });
  }
  const initialSnapshot = await readRequestReviewSnapshot(req);
  const reconciliation = reconcileStaleAiReviews(initialSnapshot);
  const task = reconciliation.snapshot.database.tasks.find((item) => item.id === req.params.id);
  if (!task) return res.status(404).json({ error: "任务不存在" });
  const session = reviewProjectionSession(req);
  if (!canSessionViewReviewStatus(session, task)) return res.status(403).json({ error: "当前身份无权查看他人任务" });
  if (task.status === "recycled") return res.status(410).json({ error: "项目已不可用", state: "unavailable" });
  const payload = projectReviewStatus(reconciliation.snapshot, task.id, knownUpdatedAt);
  scheduleReviewMaintenance(res, reconciliation.maintenance);
  if (!payload) return res.status(410).json({ error: "项目已不可用", state: "unavailable" });
  if (!payload.changed) return res.status(204).end();
  return res.json(payload);
});

app.post("/api/reviews/status", async (req, res) => {
  let queries: ReviewStatusQuery[];
  try {
    queries = parseReviewStatusQueries(req.body);
  } catch (error) {
    return res.status(400).json({ error: errorMessage(error) });
  }
  const initialSnapshot = await readRequestReviewSnapshot(req);
  const reconciliation = reconcileStaleAiReviews(initialSnapshot);
  const payloads = projectVisibleReviewStatuses(reconciliation.snapshot, reviewProjectionSession(req), queries);
  scheduleReviewMaintenance(res, reconciliation.maintenance);
  return res.json(payloads);
});

app.get("/api/reviews/:id", async (req, res) => {
  let requestedRound: number | undefined;
  try {
    requestedRound = parseOptionalReviewRound(req.query.round);
  } catch (error) {
    return res.status(400).json({ error: errorMessage(error) });
  }
  const initialSnapshot = await readRequestReviewSnapshot(req);
  const reconcileStartedAt = performance.now();
  const reconciliation = reconcileStaleAiReviews(initialSnapshot);
  requestMetrics(req).mark("reconcile", performance.now() - reconcileStartedAt);
  const snapshotTask = reconciliation.snapshot.database.tasks.find((item) => item.id === req.params.id);
  if (!snapshotTask) return res.status(404).json({ error: "任务不存在" });
  try {
    const requestActor = actor(req);
    assertTaskViewPermission(requestActor.actorRole, snapshotTask, requestActor.actorId ?? requestActor.actorName, requestActor.trusted === true);
  } catch (error) {
    return res.status(403).json({ error: errorMessage(error) });
  }
  if (snapshotTask.status === "recycled") return res.status(410).json({ error: "项目已不可用", state: "unavailable" });
  const snapshotRounds = reviewSnapshotRounds(reconciliation.snapshot, snapshotTask);
  if (requestedRound !== undefined && !snapshotRounds.includes(requestedRound)) {
    return res.status(404).json({ error: "审核版本不存在" });
  }
  try {
    const detail = projectDetail(reconciliation.snapshot, reviewProjectionSession(req), req.params.id, requestedRound);
    const frames = detail.frames as ReviewFrame[];
    const access = frames.some((frame) => frame.thumbnailMedia || frame.exportedMedia)
      ? await getTaskMediaAccess(snapshotTask.id)
      : undefined;
    detail.frames = projectFramesWithSignedMedia({ task: snapshotTask, frames, access });
    scheduleReviewMaintenance(res, reconciliation.maintenance);
    return res.json(detail);
  } catch (error) {
    if (error instanceof ReviewMediaSigningError || isTransientDatabaseError(error)) return res.status(503).json({ error: "媒体暂时不可用" });
    return res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.get("/api/reviews/:id/final-share", async (req, res) => {
  setFinalReviewPrivacyHeaders(res);
  try {
    assertOnlyKeys(req.query as Record<string, unknown>, ["submissionRound"], "终审分享查询参数不合法");
    const submissionRound = parseSubmissionRound(req.query.submissionRound, "query");
    const currentActor = actor(req);
    assertRole(currentActor.actorRole, ["设计师", "部门负责人", "运营", "管理员"], "查看终审分享");
    const outcome = await mutateReviewWithMediaCapability(req.params.id, (db) => persistFinalReviewStateError(() => {
      const task = db.tasks.find((item) => item.id === req.params.id);
      if (!task) throw new FinalReviewRequestError("任务不存在", 404);
      assertTaskViewPermission(currentActor.actorRole, task, currentActor.actorId ?? currentActor.actorName, currentActor.trusted === true);
      return internalFinalReviewShare(db, task.id, submissionRound);
    }));
    if (!outcome.ok) return sendFinalReviewError(res, outcome.error);
    if (currentActor.actorRole === "设计师" && outcome.result.share.status === "active") {
      return res.json(outcome.result);
    }
    return res.json({ share: outcome.result.share });
  } catch (error) {
    if (error instanceof FinalReviewRequestError) return sendFinalReviewError(res, error);
    return res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.post("/api/reviews/:id/final-share/regenerate", async (req, res) => {
  setFinalReviewPrivacyHeaders(res);
  try {
    assertOnlyKeys(req.body, ["submissionRound"], "终审分享参数不合法");
    const submissionRound = parseSubmissionRound(req.body?.submissionRound, "body");
    const currentActor = actor(req);
    assertRole(currentActor.actorRole, ["设计师"], "重新生成终审分享");
    const outcome = await mutateReviewWithMediaCapability(req.params.id, (db) => persistFinalReviewStateError(() => {
      const task = db.tasks.find((item) => item.id === req.params.id);
      if (!task) throw new FinalReviewRequestError("任务不存在", 404);
      assertTaskPermission(currentActor.actorRole, task, currentActor.actorId ?? currentActor.actorName, "重新生成终审分享", currentActor.trusted === true);
      const regenerated = regenerateFinalReviewShare(db, task.id, submissionRound);
      db.logs.unshift({
        id: uid("log"),
        taskId: task.id,
        ...currentActor,
        action: "重新生成终审分享",
        createdAt: now()
      });
      return regenerated;
    }));
    if (!outcome.ok) return sendFinalReviewError(res, outcome.error);
    return res.json(outcome.result);
  } catch (error) {
    if (error instanceof FinalReviewRequestError) return sendFinalReviewError(res, error);
    return res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.post("/api/reviews/:id/final-share/revoke", async (req, res) => {
  setFinalReviewPrivacyHeaders(res);
  try {
    assertOnlyKeys(req.body, ["submissionRound", "reason"], "终审分享参数不合法");
    const submissionRound = parseSubmissionRound(req.body?.submissionRound, "body");
    const currentActor = actor(req);
    const outcome = await mutateReviewWithMediaCapability(req.params.id, (db) => persistFinalReviewStateError(() => {
      const task = db.tasks.find((item) => item.id === req.params.id);
      if (!task) throw new FinalReviewRequestError("任务不存在", 404);
      if (task.status === "operation_review") {
        assertRole(currentActor.actorRole, ["运营"], "取消暂停的终审运营补充");
      } else {
        assertTaskPermission(currentActor.actorRole, task, currentActor.actorId ?? currentActor.actorName, "停用终审分享", currentActor.trusted === true);
      }
      const revoked = revokeFinalReviewShare(db, task.id, submissionRound, currentActor, req.body?.reason);
      const auditParts = [
        `${revoked.retiredShareCount} 条终审分享`,
        revoked.cancelledDraftCount > 0 ? `取消 ${revoked.cancelledDraftCount} 条草稿` : undefined,
        revoked.resolvedSupplementCount > 0 ? `结束 ${revoked.resolvedSupplementCount} 条运营补充` : undefined
      ].filter((item): item is string => Boolean(item));
      const emergency = revoked.cancelledDraftCount > 0 || revoked.resolvedSupplementCount > 0 || revoked.retiredShareCount > 1;
      db.logs.unshift({
        id: uid("log"),
        taskId: task.id,
        ...currentActor,
        action: `${emergency ? "紧急停用" : "停用"} ${auditParts.join("、")}${revoked.reason ? `：${revoked.reason}` : ""}`,
        createdAt: now()
      });
      return revoked;
    }));
    if (!outcome.ok) return sendFinalReviewError(res, outcome.error);
    return res.json(outcome.result);
  } catch (error) {
    if (error instanceof FinalReviewRequestError) return sendFinalReviewError(res, error);
    return res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.post("/api/reviews/:id/final-share/renew", async (req, res) => {
  setFinalReviewPrivacyHeaders(res);
  try {
    assertOnlyKeys(req.body, ["submissionRound", "reason"], "终审分享参数不合法");
    const submissionRound = parseSubmissionRound(req.body?.submissionRound, "body");
    const currentActor = actor(req);
    assertRole(currentActor.actorRole, ["设计师"], "续期终审分享");
    const outcome = await mutateReviewWithMediaCapability(req.params.id, (db) => persistFinalReviewStateError(() => {
      const task = db.tasks.find((item) => item.id === req.params.id);
      if (!task) throw new FinalReviewRequestError("任务不存在", 404);
      assertTaskPermission(currentActor.actorRole, task, currentActor.actorId ?? currentActor.actorName, "续期终审分享", currentActor.trusted === true);
      const renewed = renewFinalReviewShare(db, task.id, submissionRound, req.body?.reason);
      db.logs.unshift({
        id: uid("log"),
        taskId: task.id,
        ...currentActor,
        action: `续期同一终审分享：${renewed.reason}`,
        createdAt: now()
      });
      return renewed;
    }));
    if (!outcome.ok) return sendFinalReviewError(res, outcome.error);
    return res.json(outcome.result);
  } catch (error) {
    if (error instanceof FinalReviewRequestError) return sendFinalReviewError(res, error);
    return res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.post("/api/reviews/:id/department-issues", async (req, res) => {
  try {
    const requestActor = actor(req);
    assertRole(requestActor.actorRole, ["部门负责人", "运营"], "新增审核问题");
    const issueActorRole = requestActor.actorRole === "运营" ? "运营" : "部门负责人";
    const input = parseDepartmentIssueInput(req.body);
    const issue = await mutateDb((db) => {
      const task = evidenceIssueTask(db, req.params.id, input.submissionRound, issueActorRole);
      const frame = input.frameId
        ? currentSelectedFrame(db, task, input.frameId)
        : undefined;
      if (input.frameId && !frame) throw new ReviewIssueRequestError("当前版本 Frame 不存在", 400);
      if (input.annotationSuggestion && !frame) {
        throw new ReviewIssueRequestError("标注必须绑定当前版本的有效 Frame", 400);
      }
      const createdAt = now();
      const createdIssue: ReviewIssue = {
        id: uid("issue"),
        taskId: task.id,
        frameId: frame?.id,
        reviewResultId: currentResultId(db, task),
        submissionRound: task.submissionRound,
        title: input.title,
        type: input.type,
        severity: input.severity,
        frameName: frame?.frameName,
        description: input.description,
        suggestion: input.suggestion,
        relatedStandardSource: issueActorRole === "运营" ? "运营审核" : "部门审核",
        relatedStandardSection: "",
        mustFix: input.mustFix,
        resolutionStatus: "新增问题",
        annotationSuggestion: input.annotationSuggestion ? {
          ...input.annotationSuggestion,
          issueId: undefined,
          frameId: frame?.id,
          source: "manual"
        } : undefined,
        origin: issueActorRole === "运营" ? "operation" : "department",
        authorName: requestActor.actorName,
        authorRole: issueActorRole,
        createdAt
      };
      if (createdIssue.annotationSuggestion) createdIssue.annotationSuggestion.issueId = createdIssue.id;
      db.issues.push(createdIssue);
      task.updatedAt = createdAt;
      db.logs.unshift({
        id: uid("log"),
        taskId: task.id,
        ...requestActor,
        action: `新增${issueActorRole === "运营" ? "运营" : "部门"}审核问题：${input.reason}`,
        createdAt
      });
      return createdIssue;
    });
    res.status(201).json({ issue });
  } catch (error) {
    res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.post("/api/reviews/:id/issues/:issueId/moderations", async (req, res) => {
  try {
    const requestActor = actor(req);
    assertRole(requestActor.actorRole, ["部门负责人", "运营"], "调整审核问题");
    const issueActorRole = requestActor.actorRole === "运营" ? "运营" : "部门负责人";
    const input = parseIssueModerationInput(req.body);
    const created = await mutateDb((db) => {
      const task = evidenceIssueTask(db, req.params.id, input.submissionRound, issueActorRole);
      const baseIssue = db.issues.find((issue) => (
        issue.id === req.params.issueId && issue.taskId === task.id && issueSubmissionRound(issue) === task.submissionRound
      ));
      if (!baseIssue) throw new ReviewIssueRequestError("当前版本问题不存在", 404);
      const existingModerations = taskIssueModerations(db, task.id);
      const effectiveBefore = resolveEffectiveIssues([baseIssue], existingModerations)[0];
      const changes = input.changes ? withIssueAnnotationIdentity(input.changes, baseIssue) : undefined;
      const changedFields = changes ? Object.keys(changes) : [];
      if (changes?.annotationSuggestion && (!baseIssue.frameId || !currentSelectedFrame(db, task, baseIssue.frameId))) {
        throw new ReviewIssueRequestError("标注必须绑定当前版本的有效 Frame", 400);
      }
      if (input.action === "exclude" && effectiveBefore.excluded) {
        throw new ReviewIssueRequestError("问题已经排除，不能重复排除", 409);
      }
      if (input.action === "restore" && !effectiveBefore.excluded) {
        throw new ReviewIssueRequestError("问题尚未排除，不能恢复", 409);
      }
      const updateBefore = changes ? snapshotApprovedFields(effectiveBefore, changedFields) : {};
      if (changes && changedFields.every((field) => (
        isDeepStrictEqual((updateBefore as Record<string, unknown>)[field], (changes as Record<string, unknown>)[field])
      ))) {
        throw new ReviewIssueRequestError("问题内容没有变化", 409);
      }
      const stateBefore = input.action === "exclude" || input.action === "restore"
        ? { excluded: effectiveBefore.excluded }
        : updateBefore;
      const stateAfter = input.action === "exclude"
        ? { excluded: true }
        : input.action === "restore"
          ? { excluded: false }
          : structuredClone(changes ?? {});
      const moderation: IssueModeration = {
        id: uid("issue-moderation"),
        taskId: task.id,
        issueId: baseIssue.id,
        submissionRound: task.submissionRound,
        action: input.action,
        reason: input.reason,
        before: stateBefore,
        after: stateAfter,
        actorName: requestActor.actorName,
        actorRole: issueActorRole,
        createdAt: now()
      };
      db.issueModerations.push(moderation);
      task.updatedAt = moderation.createdAt;
      db.logs.unshift({
        id: uid("log"),
        taskId: task.id,
        ...requestActor,
        action: `${issueActorRole === "运营" ? "运营" : "部门"}问题调整 ${input.action}：${input.reason}`,
        createdAt: moderation.createdAt
      });
      const effectiveIssue = resolveEffectiveIssues([baseIssue], [...existingModerations, moderation])[0];
      return { moderation, effectiveIssue };
    });
    res.status(201).json(created);
  } catch (error) {
    res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.post("/api/reviews/upload-images", async (req, res) => {
  const requestActor = actor(req);
  try {
    assertRole(requestActor.actorRole, ["设计师"], "创建图片审核任务");
    validateCreateUploadTaskInput(req.body);
    const images = normalizeUploadedImages(req.body.images);
    const requestKey = optionalIdempotencyKey(req);
    const requestFingerprint = requestKey
      ? uploadRequestFingerprint("upload_create", requestActor, req.body, images)
      : undefined;
    if (requestKey && requestFingerprint) {
      const replay = await mutateDb((db) => replayUploadRequest(db, requestKey, requestFingerprint, "upload_create"));
      if (replay) {
        if (replay.shouldDispatch && replay.job.publicationStatus !== "published") await dispatchAiReviewJob(replay.job);
        return res.status(202).json({ accepted: true, task: projectTaskForBrowser(replay.task), frames: projectFramesWithoutMedia(replay.frames) });
      }
    }
    const task: ReviewTask = {
      id: uid("task"),
      title: req.body.title.trim(),
      contentType: req.body.contentType as ContentType,
      description: req.body.description ?? "",
      source: "upload",
      status: "ai_reviewing",
      priority: req.body.priority ?? "普通",
      submitterName: requestActor.actorName,
      submitterId: requestActor.actorId ?? requestActor.actorName,
      ownerMigrationState: requestActor.trusted ? "mapped" : undefined,
      submitterRole: "设计师",
      createdAt: now(),
      updatedAt: now(),
      submissionRound: 1,
      writeGeneration: 1
    };
    const inlineFrames: ReviewFrame[] = images.map((image, index) => ({
      id: uid("frame"),
      taskId: task.id,
      submissionRound: 1,
      figmaNodeId: `upload_${index + 1}`,
      pageName: "上传图片",
      frameName: image.fileName,
      width: 0,
      height: 0,
      exportedImageUrl: image.dataUrl,
      selected: true,
      sortOrder: index
    }));
    const prepared = await prepareUploadFrames(inlineFrames);
    let created: { task: ReviewTask; frames: ReviewFrame[]; job: ReviewJob; replayed: boolean; shouldDispatch: boolean };
    try {
      created = await mutateDb((db) => {
        const replay = requestKey && requestFingerprint
          ? replayUploadRequest(db, requestKey, requestFingerprint, "upload_create")
          : undefined;
        if (replay) return { ...replay, replayed: true };
        db.tasks.unshift(task);
        db.frames.push(...prepared.frames);
        db.logs.unshift({ id: uid("log"), taskId: task.id, ...requestActor, action: `上传 ${prepared.frames.length} 张图片并创建审核任务`, createdAt: now() });
        db.logs.unshift({ id: uid("log"), taskId: task.id, ...requestActor, action: "开始 AI 初审", createdAt: now() });
        const job = enqueueAiReviewJob(db, task, requestActor, requestKey && requestFingerprint
          ? { requestKey, requestFingerprint, requestKind: "upload_create" }
          : undefined);
        return { task, frames: prepared.frames, job, replayed: false, shouldDispatch: true };
      });
    } catch (error) {
      await cleanupPreparedReceipts(prepared.receipts);
      throw error;
    }
    if (created.replayed) await cleanupPreparedReceipts(prepared.receipts);
    if (created.shouldDispatch && created.job.publicationStatus !== "published") await dispatchAiReviewJob(created.job);
    res.status(202).json({ accepted: true, task: projectTaskForBrowser(created.task), frames: projectFramesWithoutMedia(created.frames) });
  } catch (error) {
    res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.patch("/api/reviews/:id", async (req, res) => {
  try {
    assertRole(actor(req).actorRole, ["设计师"], "编辑任务信息");
    const saved = await mutateDb((db) => {
      const task = db.tasks.find((item) => item.id === req.params.id);
      if (!task) throw new Error("任务不存在");
      assertTaskActorPermission(req, task, "编辑");
      if (typeof req.body.title === "string" && req.body.title.trim()) task.title = req.body.title.trim();
      task.updatedAt = now();
      db.logs.unshift({ id: uid("log"), taskId: task.id, ...actor(req), action: "更新任务名称", createdAt: now() });
      return task;
    });
    res.json(projectTaskForBrowser(saved));
  } catch (error) {
    res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.post("/api/reviews/:id/withdraw", async (req, res) => {
  try {
    assertRole(actor(req).actorRole, ["设计师"], "撤回任务");
    const saved = await mutateReviewWithMediaCapability(req.params.id, (db) => {
      const task = db.tasks.find((item) => item.id === req.params.id);
      if (!task) throw new Error("任务不存在");
      assertTaskActorPermission(req, task, "撤回");
      if (!canWithdrawTaskStatus(normalizeAiOnlyStatus(task.status, task.aiTotalScore))) throw new Error("当前状态不允许撤回任务");
      const changedAt = now();
      task.status = "withdrawn";
      task.updatedAt = changedAt;
      cancelActiveReviewJobs(db, task.id);
      revokeFinalReviewShares(db, task.id, changedAt);
      db.logs.unshift({ id: uid("log"), taskId: task.id, ...actor(req), action: "撤回审核任务", createdAt: changedAt });
      return task;
    }, true);
    res.json(projectTaskForBrowser(saved));
  } catch (error) {
    res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.post("/api/reviews/:id/recycle", async (req, res) => {
  try {
    const currentActor = actor(req);
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) throw new Error("回收参数不合法");
    if (Object.keys(req.body).some((key) => key !== "reason" && key !== "expectedUpdatedAt")) throw new Error("回收参数不合法");
    const reason = typeof req.body.reason === "string" ? req.body.reason : "";
    const expectedUpdatedAt = typeof req.body.expectedUpdatedAt === "string" ? req.body.expectedUpdatedAt : "";
    if (!expectedUpdatedAt) throw new Error("expectedUpdatedAt 不能为空");
    const outcome = await mutateDbWithStore([taskMediaAccessKey(req.params.id)], ({ database: db, store }) => {
      const task = db.tasks.find((item) => item.id === req.params.id);
      if (!task) throw new Error("任务不存在");
      assertCanRecycleTask({
        role: currentActor.actorRole,
        accountId: currentActor.actorId ?? "",
        trusted: currentActor.trusted === true
      }, task, reason);
      if (task.status === "recycled") {
        if (!task.deletion) throw new Error("回收项目缺少删除资料");
        return { task, alreadyRecycled: true };
      }
      if (task.status === "voided") throw new Error("旧作废任务不能自动进入回收站");
      if (task.updatedAt !== expectedUpdatedAt) throw new StoreConflictError();
      const changedAt = now();
      const deletedFromStatus = task.status;
      task.status = "recycled";
      task.updatedAt = changedAt;
      task.writeGeneration = (task.writeGeneration ?? 1) + 1;
      task.deletion = {
        deletedAt: changedAt,
        purgeAfter: purgeAfterFor(changedAt),
        deletedById: currentActor.actorId ?? "",
        deletedByName: currentActor.actorName,
        deletedByRole: currentActor.actorRole as "设计师" | "部门负责人" | "管理员",
        deleteReason: reason.trim(),
        deletedFromStatus
      };
      cancelActiveReviewJobs(db, task.id);
      revokeFinalReviewShares(db, task.id, changedAt);
      transitionTaskMediaAccessInStore(store, { taskId: task.id, state: "recycled", now: changedAt });
      db.logs.unshift({ id: uid("log"), taskId: task.id, ...currentActor, action: "移至回收站", createdAt: changedAt });
      return { task, alreadyRecycled: false };
    });
    const deletion = outcome.task.deletion!;
    res.json({ projectId: outcome.task.id, deletedAt: deletion.deletedAt, purgeAfter: deletion.purgeAfter, updatedAt: outcome.task.updatedAt, alreadyRecycled: outcome.alreadyRecycled });
  } catch (error) {
    res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.delete("/api/reviews/:id", (_req, res) => {
  res.status(410).json({ error: "删除操作已改为回收，请刷新后使用回收功能", code: "RECYCLE_REQUIRED" });
});

app.get("/api/recycle-bin", async (req, res) => {
  try {
    const currentActor = actor(req);
    const snapshot = await readRequestReviewSnapshot(req);
    const items = listRecycleBinItems(snapshot.database, {
      role: currentActor.actorRole,
      accountId: currentActor.actorId ?? "",
      trusted: currentActor.trusted === true
    });
    res.json(items);
  } catch (error) {
    res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.post("/api/recycle-bin/:id/restore", async (req, res) => {
  try {
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body) || Object.keys(req.body).some((key) => key !== "expectedUpdatedAt") || typeof req.body.expectedUpdatedAt !== "string" || !req.body.expectedUpdatedAt) {
      throw new Error("恢复参数不合法");
    }
    const currentActor = actor(req);
    const authorizationSnapshot = await readDb();
    const visibleTask = authorizationSnapshot.tasks.find((task) => task.id === req.params.id);
    if (!visibleTask || !canViewTask(currentActor.actorRole, visibleTask, currentActor.actorId ?? "", currentActor.trusted === true)) {
      return res.status(404).json({ error: "任务不存在" });
    }
    const restoreActor = { role: currentActor.actorRole, accountId: currentActor.actorId ?? "", trusted: currentActor.trusted === true } as const;
    assertCanRestoreTask(restoreActor, visibleTask);
    if (visibleTask.status !== "recycled") throw new StoreConflictError();
    const restoredAt = now();
    const restored = await restoreRecycledProjectWithStore({
      taskId: req.params.id,
      expectedUpdatedAt: req.body.expectedUpdatedAt,
      restoredAt,
      mediaAccessKey: taskMediaAccessKey(req.params.id),
      actor: currentActor
    });
    res.json({ id: restored.id, status: restored.status, updatedAt: restored.updatedAt, requiresNewFinalShare: true });
  } catch (error) {
    res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.delete("/api/recycle-bin/:id", async (req, res) => {
  try {
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body) || Object.keys(req.body).length !== 2 || Object.keys(req.body).some((key) => key !== "expectedUpdatedAt" && key !== "confirmationProjectId") || typeof req.body.expectedUpdatedAt !== "string" || !req.body.expectedUpdatedAt || typeof req.body.confirmationProjectId !== "string") {
      throw new Error("彻底删除参数不合法");
    }
    const currentActor = actor(req);
    assertRole(currentActor.actorRole, ["管理员"], "彻底删除回收站项目");
    if (req.body.confirmationProjectId !== req.params.id) throw new Error("确认项目编号不合法");
    const result = await purgeProject({
      taskId: req.params.id,
      expectedUpdatedAt: req.body.expectedUpdatedAt,
      purgeType: "administrator",
      now: now()
    });
    return res.json({ purged: result.purged });
  } catch (error) {
    if (error instanceof ProjectPurgeNotFoundError) return res.status(404).json({ error: "回收站项目不存在或已被彻底删除" });
    return res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.post("/api/reviews/:id/start-ai-review", async (req, res) => {
  const requestActor = actor(req);
  try {
    assertRole(requestActor.actorRole, ["设计师"], "开始 AI 初审");
    const db = await readDb();
    const task = db.tasks.find((item) => item.id === req.params.id);
    if (!task) return res.status(404).json({ error: "任务不存在" });
    assertTaskActorPermission(req, task, "审核");
    assertTransition(task.status, ["ai_review_failed"], "重新 AI 初审");
    const selectedFrames = db.frames.filter((frame) => frame.taskId === task.id && frame.submissionRound === task.submissionRound && frame.selected);
    if (selectedFrames.length === 0) return res.status(400).json({ error: "请先选择需要审核的 Frame" });
    if (selectedFrames.some((frame) => !frame.exportedMedia && !frame.thumbnailMedia)) {
      throw new Error("审核图片缺失，请上传图片后重新提交");
    }

    const current = await mutateDb((currentDb) => {
      const currentTask = currentDb.tasks.find((item) => item.id === task.id);
      if (!currentTask) throw new Error("任务不存在");
      assertProjectWritable(currentTask);
      assertTransition(currentTask.status, ["ai_review_failed"], "重新 AI 初审");
      currentTask.status = "ai_reviewing";
      currentTask.updatedAt = now();
      currentDb.logs.unshift({ id: uid("log"), taskId: currentTask.id, ...requestActor, action: "开始 AI 初审", createdAt: now() });
      const job = enqueueAiReviewJob(currentDb, currentTask, requestActor);
      return { task: currentTask, job };
    });
    await dispatchAiReviewJob(current.job);
    res.status(202).json({ accepted: true, task: projectTaskForBrowser(current.task), frames: projectFramesWithoutMedia(selectedFrames) });
  } catch (error) {
    res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.post("/api/reviews/:id/operation-review", async (req, res) => {
  const currentActor = actor(req);
  try {
    assertRole(currentActor.actorRole, ["运营"], "提交运营补充评价");
    const input = parseOperationReviewInput(req.body);

    const created = await mutateDb((db) => {
      const task = db.tasks.find((item) => item.id === req.params.id);
      if (!task) throw new ReviewLifecycleRequestError("任务不存在", 404);
      assertCanAppendOperationReview(db, task.id, input.submissionRound);
      const review = {
        id: uid("operation-review"),
        taskId: task.id,
        submissionRound: input.submissionRound,
        reviewerName: currentActor.actorName,
        comment: input.comment,
        focus: input.focus,
        createdAt: now()
      };
      db.operationReviews.push(review);
      db.logs.unshift({
        id: uid("log"),
        taskId: task.id,
        ...currentActor,
        action: "提交运营补充评价",
        createdAt: now()
      });
      return review;
    });
    res.status(201).json(created);
  } catch (error) {
    res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.post("/api/reviews/:id/director-decision", (req, res) => {
  res.status(410).json({ error: "设计总监角色已由部门负责人替代，请使用分阶段审核流程" });
});

app.post("/api/reviews/:id/admin-approve", (_req, res) => {
  res.status(410).json({ error: "管理员审批入口已停用，请使用终审分享流程" });
});

app.post("/api/reviews/:id/workflow-actions", async (req, res) => {
  try {
    const currentActor = actor(req);
    const input = parseWorkflowActionInput(req.body);
    const result = await mutateReviewWithMediaCapability(req.params.id, (db) => executeWorkflowAction(db, req.params.id, input, currentActor));
    res.json({ ...result, task: projectTaskForBrowser(result.task) });
  } catch (error) {
    res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.post("/api/reviews/:id/resubmit", async (req, res) => {
  const requestActor = actor(req);
  try {
    assertRole(requestActor.actorRole, ["设计师"], "重新提交");
    const existing = await getTask(req.params.id);
    assertTaskActorPermission(req, existing, "重新提交");
    const images = normalizeUploadedImages(req.body.images);
    const requestKey = optionalIdempotencyKey(req);
    const requestFingerprint = requestKey
      ? uploadRequestFingerprint("upload_resubmit", requestActor, { taskId: existing.id }, images)
      : undefined;
    if (requestKey && requestFingerprint) {
      const replay = await mutateDb((db) => replayUploadRequest(db, requestKey, requestFingerprint, "upload_resubmit", existing.id));
      if (replay) {
        if (replay.shouldDispatch && replay.job.publicationStatus !== "published") await dispatchAiReviewJob(replay.job);
        return res.status(202).json({ accepted: true, task: projectTaskForBrowser(replay.task), frames: projectFramesWithoutMedia(replay.frames) });
      }
    }
    const nextSubmissionRound = existing.submissionRound + 1;
    const prepared = await prepareUploadFrames(images.map((image, index) => ({
      id: uid("frame"), taskId: existing.id, submissionRound: nextSubmissionRound, figmaNodeId: `upload_${index + 1}`,
      pageName: "上传图片", frameName: image.fileName, width: 0, height: 0, exportedImageUrl: image.dataUrl, selected: true, sortOrder: index
    })));
    let created: { task: ReviewTask; frames: ReviewFrame[]; job: ReviewJob; replayed: boolean; shouldDispatch: boolean };
    try {
      created = await mutateDb((db) => {
        const replay = requestKey && requestFingerprint
          ? replayUploadRequest(db, requestKey, requestFingerprint, "upload_resubmit", existing.id)
          : undefined;
        if (replay) return { ...replay, replayed: true };
        const current = db.tasks.find((item) => item.id === existing.id);
        if (!current) throw new Error("任务不存在");
        assertProjectWritable(current);
        const currentStatus = normalizeAiOnlyStatus(current.status);
        const advancesRound = currentStatus === "needs_revision";
        assertTransition(currentStatus, ["needs_revision", "draft", "figma_reading", "figma_read_failed", "frame_selection", "ai_review_failed"], "上传图片继续审核");
        if (advancesRound) resolveOpenDesignReturn(db, current.id, current.submissionRound);
        const targetRound = advancesRound ? nextSubmissionRound : current.submissionRound;
        current.submissionRound = targetRound;
        current.writeGeneration = (current.writeGeneration ?? 1) + 1;
        current.status = "ai_reviewing";
        current.updatedAt = now();
        cancelActiveReviewJobs(db, current.id);
        if (!advancesRound) db.frames = db.frames.filter((frame) => !(frame.taskId === current.id && frame.submissionRound === targetRound));
        prepared.frames.forEach((frame) => { frame.submissionRound = targetRound; });
        db.frames.push(...prepared.frames);
        db.logs.unshift({ id: uid("log"), taskId: current.id, ...requestActor, action: "重新提交", createdAt: now() });
        db.logs.unshift({ id: uid("log"), taskId: current.id, ...requestActor, action: `上传 ${prepared.frames.length} 张图片并重新提交`, createdAt: now() });
        db.logs.unshift({ id: uid("log"), taskId: current.id, ...requestActor, action: "开始 AI 初审", createdAt: now() });
        const job = enqueueAiReviewJob(db, current, requestActor, requestKey && requestFingerprint
          ? { requestKey, requestFingerprint, requestKind: "upload_resubmit" }
          : undefined);
        return { task: current, frames: prepared.frames, job, replayed: false, shouldDispatch: true };
      });
    } catch (error) {
      await cleanupPreparedReceipts(prepared.receipts);
      throw error;
    }
    if (created.replayed) await cleanupPreparedReceipts(prepared.receipts);
    if (created.shouldDispatch && created.job.publicationStatus !== "published") await dispatchAiReviewJob(created.job);
    return res.status(202).json({ accepted: true, task: projectTaskForBrowser(created.task), frames: projectFramesWithoutMedia(created.frames) });
  } catch (error) {
    res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

app.post("/api/reviews/:id/run-ai-review", async (req, res) => {
  const requestActor = actor(req);
  try {
    assertRole(requestActor.actorRole, ["设计师"], "运行 AI 初审");
    const task = await getTask(req.params.id);
    assertTaskActorPermission(req, task, "审核");
    const db = await readDb();
    const job = latestReviewJob(db.jobs.filter((item) => item.taskId === task.id && item.submissionRound === task.submissionRound));
    if (!job) throw new Error("AI 审核作业不存在，请重新发起审核");
    const result = await processAiReviewQueueMessage(queueMessageFor(job));
    res.status(result.claimed ? 200 : 202).json(result);
  } catch (error) {
    res.status(errorStatus(error)).json({ error: clientErrorMessage(error) });
  }
});

type UploadRequestMetadata = Pick<ReviewJob, "requestKey" | "requestFingerprint" | "requestKind">;

function enqueueAiReviewJob(db: Database, task: ReviewTask, requestActor: RequestActor, request?: UploadRequestMetadata) {
  const createdAt = now();
  ensureReviewSubmission(db, task, createdAt);
  db.jobs.forEach((job) => {
    if (job.taskId === task.id && job.submissionRound === task.submissionRound && (job.status === "queued" || job.status === "running")) {
      job.status = "cancelled";
      job.stage = "cancelled";
      job.updatedAt = createdAt;
      job.finishedAt = createdAt;
      delete job.leaseToken;
    }
  });
  const job: ReviewJob = {
    id: uid("job"),
    taskId: task.id,
    submissionRound: task.submissionRound,
    status: "queued",
    stage: "queued",
    attempt: 0,
    actorName: requestActor.actorName,
    actorRole: requestActor.actorRole,
    actorId: requestActor.actorId,
    ...request,
    createdAt,
    updatedAt: createdAt,
    taskWriteGeneration: task.writeGeneration ?? 1
  };
  if (usesVercelAiReviewQueue() && process.env.AI_REVIEW_DISABLE_BACKGROUND !== "1") {
    job.publicationStatus = "publishing";
    job.publicationToken = crypto.randomUUID();
  }
  db.jobs.push(job);
  return job;
}

function queueMessageFor(job: ReviewJob): AiReviewQueueMessage {
  return { jobId: job.id, taskId: job.taskId, submissionRound: job.submissionRound };
}

function usesVercelAiReviewQueue() {
  return process.env.AI_REVIEW_QUEUE_MODE === "vercel" || process.env.VERCEL === "1";
}

async function dispatchAiReviewJob(job: ReviewJob) {
  if (process.env.AI_REVIEW_DISABLE_BACKGROUND === "1") return;
  if (!usesVercelAiReviewQueue()) return;
  try {
    await sendQueueMessage(AI_REVIEW_QUEUE_TOPIC, queueMessageFor(job), {
      idempotencyKey: job.id,
      retentionSeconds: 604_800
    });
  } catch (error) {
    if (error instanceof DuplicateMessageError) {
      await markAiReviewPublished(job.id, job.publicationToken);
      return;
    }
    const message = `AI 后台任务发布失败：${errorMessage(error)}`;
    const requestActor: RequestActor = { actorName: job.actorName, actorRole: job.actorRole, actorId: job.actorId };
    const failedCurrentPublication = await markAiReviewPublicationFailed(job, message, requestActor);
    if (failedCurrentPublication) throw new Error(message);
    return;
  }
  await markAiReviewPublished(job.id, job.publicationToken);
}

async function markAiReviewPublished(jobId: string, publicationToken?: string) {
  await mutateDb((db) => {
    const job = db.jobs.find((item) => item.id === jobId);
    if (!job || job.publicationStatus !== "publishing" || !publicationToken || job.publicationToken !== publicationToken) return;
    const task = db.tasks.find((item) => item.id === job.taskId);
    if (!task || task.status !== "ai_reviewing" || task.submissionRound !== job.submissionRound || (task.writeGeneration ?? 1) !== (job.taskWriteGeneration ?? 1) || job.status !== "queued") return;
    const publishedAt = now();
    job.publicationStatus = "published";
    job.publishedAt = publishedAt;
    if (job.status === "queued") job.updatedAt = publishedAt;
    delete job.publicationToken;
  });
}

async function markAiReviewPublicationFailed(job: ReviewJob, message: string, requestActor: RequestActor) {
  return mutateDb((db) => {
    const currentJob = db.jobs.find((item) => item.id === job.id);
    if (
      !currentJob ||
      currentJob.status !== "queued" ||
      currentJob.publicationStatus !== "publishing" ||
      !job.publicationToken ||
      currentJob.publicationToken !== job.publicationToken ||
      latestReviewJob(db.jobs.filter((item) => item.taskId === job.taskId && item.submissionRound === job.submissionRound))?.id !== job.id
    ) return false;
    const task = db.tasks.find((item) => item.id === job.taskId);
    const failedAt = now();
    if (task && task.status === "ai_reviewing" && task.submissionRound === job.submissionRound) {
      task.status = "ai_review_failed";
      task.updatedAt = failedAt;
      db.logs.unshift({ id: uid("log"), taskId: task.id, ...requestActor, action: `AI 初审失败：${message}`, createdAt: failedAt });
    }
    currentJob.status = "failed";
    currentJob.stage = "failed";
    currentJob.publicationStatus = "failed";
    currentJob.error = message;
    currentJob.updatedAt = failedAt;
    currentJob.finishedAt = failedAt;
    delete currentJob.publicationToken;
    return true;
  });
}

const AI_REVIEW_PUBLICATION_CLAIM_MS = 60_000;

function hasRecoverableAiReviewPublication(job: ReviewJob, recoveryTimeMs: number) {
  if (job.publishedAt || job.publicationStatus === "published") return false;
  if (!job.publicationStatus) return true;
  if (job.publicationStatus !== "publishing") return false;
  const claimTimeMs = Date.parse(job.updatedAt);
  return !Number.isFinite(claimTimeMs) || claimTimeMs <= recoveryTimeMs - AI_REVIEW_PUBLICATION_CLAIM_MS;
}

export async function recoverPersistedAiReviewJobs(snapshotInput?: ReviewSnapshot | Database) {
  if (!usesVercelAiReviewQueue() || process.env.AI_REVIEW_DISABLE_BACKGROUND === "1") {
    return { attempted: 0, published: 0, failed: 0 };
  }
  const recoveryTimeMs = Date.now();
  const snapshot = snapshotInput
    ? "database" in snapshotInput ? snapshotInput.database : snapshotInput
    : await readDb();
  const hasRecoverableJob = snapshot.jobs.some((job) => (
    job.status === "queued" &&
    hasRecoverableAiReviewPublication(job, recoveryTimeMs) &&
    latestReviewJob(snapshot.jobs.filter((candidate) => candidate.taskId === job.taskId && candidate.submissionRound === job.submissionRound))?.id === job.id &&
    snapshot.tasks.some((task) => task.id === job.taskId && task.status === "ai_reviewing" && task.submissionRound === job.submissionRound)
  ));
  if (!hasRecoverableJob) return { attempted: 0, published: 0, failed: 0 };
  const jobs = await mutateDb((db) => {
    const recoverable = db.jobs.filter((job) => (
      job.status === "queued" &&
      hasRecoverableAiReviewPublication(job, recoveryTimeMs) &&
      latestReviewJob(db.jobs.filter((candidate) => candidate.taskId === job.taskId && candidate.submissionRound === job.submissionRound))?.id === job.id &&
      db.tasks.some((task) => task.id === job.taskId && task.status === "ai_reviewing" && task.submissionRound === job.submissionRound)
    ));
    const claimedAt = new Date(recoveryTimeMs).toISOString();
    recoverable.forEach((job) => {
      job.publicationStatus = "publishing";
      job.publicationToken = crypto.randomUUID();
      job.updatedAt = claimedAt;
    });
    return recoverable.map((job) => ({ ...job }));
  });
  const outcomes = await Promise.all(jobs.map(async (job) => {
    try {
      await dispatchAiReviewJob(job);
      return "published" as const;
    } catch {
      return "failed" as const;
    }
  }));
  const published = outcomes.reduce((count, outcome) => count + (outcome === "published" ? 1 : 0), 0);
  const failed = outcomes.length - published;
  return { attempted: jobs.length, published, failed };
}

async function claimAiReviewJob(message: AiReviewQueueMessage) {
  return mutateDb((db) => {
    const job = db.jobs.find((item) => item.id === message.jobId);
    if (!job || job.taskId !== message.taskId || job.submissionRound !== message.submissionRound) {
      return { claimed: false as const, reason: "inactive" as const };
    }
    const task = db.tasks.find((item) => item.id === message.taskId);
    if (!task || task.status !== "ai_reviewing" || task.submissionRound !== message.submissionRound) {
      retireAiReviewJob(job);
      return { claimed: false as const, reason: "inactive" as const, job: { ...job } };
    }
    const currentJob = latestReviewJob(db.jobs.filter((item) => item.taskId === message.taskId && item.submissionRound === message.submissionRound));
    if (currentJob?.id !== job.id) {
      retireAiReviewJob(job);
      return { claimed: false as const, reason: "inactive" as const, job: { ...job } };
    }
    const leaseExpired = job.status === "running" && (!job.leaseExpiresAt || Date.parse(job.leaseExpiresAt) <= Date.now());
    if (job.status === "running" && !leaseExpired) return { claimed: false as const, reason: "busy" as const, job: { ...job } };
    if (job.status !== "queued" && !leaseExpired) return { claimed: false as const, reason: "inactive" as const, job: { ...job } };
    const startedAt = now();
    job.status = "running";
    job.stage = "preparing";
    job.attempt += 1;
    job.startedAt = startedAt;
    job.updatedAt = startedAt;
    job.leaseExpiresAt = new Date(Date.now() + 6 * 60 * 1000).toISOString();
    job.leaseToken = crypto.randomUUID();
    delete job.error;
    return { claimed: true as const, job: { ...job } };
  });
}

export async function drainAiReviewJobsForTest() {
  while (true) {
    const db = await readDb();
    const job = db.jobs.find((item) => item.status === "queued" || (item.status === "running" && (!item.leaseExpiresAt || Date.parse(item.leaseExpiresAt) <= Date.now())));
    if (!job) return;
    await processAiReviewQueueMessage(queueMessageFor(job));
  }
}

export async function processAiReviewQueueMessage(message: AiReviewQueueMessage) {
  const claim = await claimAiReviewJob(message);
  if (!claim.claimed) return claim;
  const job = await runAiReviewJob(claim.job.id, claim.job.leaseToken!);
  return { claimed: true as const, job };
}

export function startLocalAiReviewWorker(options: { intervalMs?: number; force?: boolean } = {}) {
  if ((!options.force && process.env.AI_REVIEW_DISABLE_BACKGROUND === "1") || usesVercelAiReviewQueue()) {
    return { stop() {} };
  }
  const intervalMs = Math.max(5, options.intervalMs ?? Number(process.env.AI_REVIEW_LOCAL_POLL_MS ?? 1_000));
  let stopped = false;
  let running = false;
  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      const db = await readDb();
      const job = db.jobs.find((item) => item.status === "queued" || (item.status === "running" && (!item.leaseExpiresAt || Date.parse(item.leaseExpiresAt) <= Date.now())));
      if (job) await processAiReviewQueueMessage(queueMessageFor(job));
    } catch (error) {
      console.error("AI review worker failed", errorMessage(error));
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  void tick();
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    }
  };
}

async function runAiReviewJob(jobId: string, leaseToken: string) {
  const initialDb = await readDb();
  const job = initialDb.jobs.find((item) => item.id === jobId);
  if (!job) throw new Error("AI 审核作业不存在");
  if (!isCurrentAiReviewExecution(initialDb, jobId, leaseToken)) return job;
  const requestActor: RequestActor = { actorName: job.actorName, actorRole: job.actorRole, actorId: job.actorId };
  try {
    await runWithDeadline(() => completeAiReview(job.taskId, job.submissionRound, requestActor, job.id, leaseToken), aiReviewExecutionTimeoutMs(), "AI 初审执行超时，请重新发起");
  } catch (error) {
    console.error("AI review job failed", errorMessage(error));
    await markAiReviewFailed(job.taskId, job.submissionRound, requestActor, errorMessage(error), job.id, leaseToken);
  }
  return (await readDb()).jobs.find((item) => item.id === jobId);
}

async function completeAiReview(taskId: string, submissionRound: number, requestActor: RequestActor, jobId: string, leaseToken: string) {
  let db = await readDb();
  let task = db.tasks.find((item) => item.id === taskId);
  if (!task || task.status !== "ai_reviewing" || task.submissionRound !== submissionRound || !isCurrentAiReviewExecution(db, jobId, leaseToken)) {
    return;
  }
  const currentTask = task;
  let selectedFrames = db.frames.filter((frame) => frame.taskId === currentTask.id && frame.submissionRound === submissionRound && frame.selected);
  if (selectedFrames.length === 0) throw new Error("请先选择需要审核的 Frame");

  if (selectedFrames.some((frame) => !frame.exportedMedia && !frame.thumbnailMedia)) {
    throw new Error("审核图片缺失，请上传图片后重新提交");
  }
  selectedFrames = await Promise.all(selectedFrames.map(async (frame) => {
    const hydrated = await hydrateFrameMediaForAi(frame);
    return { ...hydrated, exportedImageUrl: hydrated.exportedImageUrl || hydrated.thumbnailUrl };
  }));
  await updateReviewJobStage(jobId, "analyzing", leaseToken);

  db = await readDb();
  if (!isCurrentAiReviewExecution(db, jobId, leaseToken)) return;
  await logWithActor(task.id, requestActor, "AI 正在分析图片并生成报告");
  db = await readDb();
  task = db.tasks.find((item) => item.id === taskId);
  if (!task || task.status !== "ai_reviewing" || task.submissionRound !== submissionRound || !isCurrentAiReviewExecution(db, jobId, leaseToken)) return;
  const previousRound = getPreviousIssueRound(submissionRound, db.issues.filter((issue) => issue.taskId === task.id).map(issueSubmissionRound));
  const previousIssues = previousRound ? db.issues.filter((issue) => issue.taskId === task.id && issueSubmissionRound(issue) === previousRound) : [];
  const standard = await loadBrandStandardAsync();
  const sections = parseMarkdownSections(standard.content);
  const review = await runAiReview({ task, frames: selectedFrames, sections, previousIssues, standardSource: standard });
  const resultId = uid("result");
  await updateReviewJobStage(jobId, "reporting", leaseToken);

  await mutateDb((currentDb) => {
    const currentTask = currentDb.tasks.find((item) => item.id === taskId);
    if (!currentTask || currentTask.status !== "ai_reviewing" || currentTask.submissionRound !== submissionRound || !isCurrentAiReviewExecution(currentDb, jobId, leaseToken)) return;
    currentTask.status = "department_review";
    currentTask.aiTotalScore = review.total_score;
    currentTask.updatedAt = now();
    currentDb.results = currentDb.results.filter((result) => !(result.taskId === taskId && result.submissionRound === submissionRound));
    currentDb.issues = currentDb.issues.filter((issue) => !(issue.taskId === taskId && issueSubmissionRound(issue) === submissionRound));
    const result = {
      id: resultId,
      taskId,
      submissionRound,
      totalScore: review.total_score,
      conclusion: review.conclusion,
      dimensionScores: review.dimension_scores as any,
      rawAiResponse: review,
      createdAt: now()
    };
    currentDb.results.push(result);
    const frames = currentDb.frames.filter((frame) => frame.taskId === taskId && frame.submissionRound === submissionRound && frame.selected);
    const issues = review.issues.map((issue: any) => {
      const frame = resolveAiIssueFrame(issue, frames);
      const savedIssue = {
        ...toReviewIssue(issue, taskId, resultId, frame, submissionRound),
        frameId: frame?.id,
        frameName: frame?.frameName,
        origin: "ai" as const
      };
      if (!frame) delete savedIssue.annotationSuggestion;
      return savedIssue;
    });
    currentDb.issues.push(...issues);
    currentDb.logs.unshift({ id: uid("log"), taskId, ...requestActor, action: "完成 AI 初审", createdAt: now() });
    const currentJob = currentDb.jobs.find((item) => item.id === jobId);
    if (currentJob) {
      const finishedAt = now();
      currentJob.status = "succeeded";
      currentJob.stage = "succeeded";
      currentJob.updatedAt = finishedAt;
      currentJob.finishedAt = finishedAt;
      delete currentJob.leaseExpiresAt;
      delete currentJob.leaseToken;
    }
  });
}

async function markAiReviewFailed(taskId: string, submissionRound: number, requestActor: RequestActor, message: string, jobId: string, leaseToken?: string) {
  await mutateDb((db) => {
    const job = db.jobs.find((item) => item.id === jobId);
    if (!job || latestReviewJob(db.jobs.filter((item) => item.taskId === taskId && item.submissionRound === submissionRound))?.id !== job.id) return;
    const ownsQueuedPublication = !leaseToken && job.status === "queued";
    const ownsRunningExecution = Boolean(leaseToken) && job.status === "running" && job.leaseToken === leaseToken;
    if (!ownsQueuedPublication && !ownsRunningExecution) return;
    const task = db.tasks.find((item) => item.id === taskId);
    if (task && task.status === "ai_reviewing" && task.submissionRound === submissionRound) {
      task.status = "ai_review_failed";
      task.updatedAt = now();
      db.logs.unshift({ id: uid("log"), taskId, ...requestActor, action: `AI 初审失败：${message}`, createdAt: now() });
    }
    const finishedAt = now();
    job.status = "failed";
    job.stage = "failed";
    job.error = message;
    job.updatedAt = finishedAt;
    job.finishedAt = finishedAt;
    delete job.leaseExpiresAt;
    delete job.leaseToken;
  });
}

async function updateReviewJobStage(jobId: string, stage: ReviewJob["stage"], leaseToken: string) {
  await mutateDb((db) => {
    const job = db.jobs.find((item) => item.id === jobId);
    if (!job || job.status !== "running" || job.leaseToken !== leaseToken || latestReviewJob(db.jobs.filter((item) => item.taskId === job.taskId && item.submissionRound === job.submissionRound))?.id !== job.id) return;
    job.stage = stage;
    job.updatedAt = now();
    job.leaseExpiresAt = new Date(Date.now() + 6 * 60 * 1000).toISOString();
  });
}

function latestReviewJob(jobs: ReviewJob[]) {
  return jobs.reduce<ReviewJob | undefined>((latest, job) => (
    !latest || Date.parse(job.createdAt) >= Date.parse(latest.createdAt) ? job : latest
  ), undefined);
}

function safeReviewJob(job: ReviewJob | undefined) {
  if (!job) return undefined;
  const { publicationToken, requestKey, requestFingerprint, ...safe } = job;
  return safe;
}

function isCurrentAiReviewExecution(db: Database, jobId: string, leaseToken: string) {
  const job = db.jobs.find((item) => item.id === jobId);
  if (!job || job.status !== "running" || job.leaseToken !== leaseToken) return false;
  const task = db.tasks.find((item) => item.id === job.taskId);
  return Boolean(task && task.submissionRound === job.submissionRound && (task.writeGeneration ?? 1) === (job.taskWriteGeneration ?? 1) && latestReviewJob(db.jobs.filter((item) => item.taskId === job.taskId && item.submissionRound === job.submissionRound))?.id === job.id);
}

function retireAiReviewJob(job: ReviewJob) {
  if (job.status !== "queued" && job.status !== "running") return;
  const finishedAt = now();
  job.status = "cancelled";
  job.stage = "cancelled";
  job.updatedAt = finishedAt;
  job.finishedAt = finishedAt;
  delete job.leaseExpiresAt;
  delete job.leaseToken;
}

function cancelActiveReviewJobs(db: Database, taskId: string) {
  const finishedAt = now();
  db.jobs.forEach((job) => {
    if (job.taskId !== taskId || (job.status !== "queued" && job.status !== "running")) return;
    job.status = "cancelled";
    job.stage = "cancelled";
    job.updatedAt = finishedAt;
    job.finishedAt = finishedAt;
    delete job.leaseExpiresAt;
    delete job.leaseToken;
  });
}

async function logWithActor(taskId: string | undefined, requestActor: RequestActor, action: string) {
  await mutateDb((db) => {
    const task = taskId ? db.tasks.find((item) => item.id === taskId) : undefined;
    if (task) assertProjectWritable(task);
    db.logs.unshift({ id: uid("log"), taskId, ...requestActor, action, createdAt: now() });
  });
}

function actorFrom(source?: express.Request | RequestActor): RequestActor {
  if (!source) return { actorName: "System", actorRole: "管理员" };
  if (typeof (source as express.Request).header === "function") return actor(source as express.Request);
  return source as RequestActor;
}

async function setTaskStatus(id: string, status: ReviewTask["status"], action?: string, source?: express.Request | RequestActor) {
  return mutateDb((db) => {
    const task = db.tasks.find((item) => item.id === id);
    if (!task) throw new Error("任务不存在");
    assertProjectWritable(task);
    task.status = status;
    task.updatedAt = now();
    if (action) {
      db.logs.unshift({
        id: uid("log"),
        taskId: task.id,
        ...actorFrom(source),
        action,
        createdAt: now()
      });
    }
    return task;
  });
}

function reconcileStaleAiReviews(snapshot: ReviewSnapshot) {
  const database = structuredClone(snapshot.database);
  const recoveryTimeMs = Date.now();
  const staleTasks = database.tasks.filter((task) => (
    isStaleAiReview(task, database.results, database.jobs) &&
    !hasPendingPublicationRecovery(database, task, recoveryTimeMs)
  ));
  const observedVersions = new Map(staleTasks.map((task) => [task.id, task.updatedAt]));
  staleTasks.forEach((task) => applyStaleAiReviewFailure(database, task));
  return {
    snapshot: createReviewSnapshot(database, snapshot.readAt),
    maintenance: async () => {
      await recoverPersistedAiReviewJobs(snapshot);
      if (observedVersions.size === 0) return;
      await mutateDb((currentDb) => {
        currentDb.tasks.forEach((task) => {
          if (task.updatedAt !== observedVersions.get(task.id)) return;
          if (!isStaleAiReview(task, currentDb.results, currentDb.jobs)) return;
          applyStaleAiReviewFailure(currentDb, task);
        });
      });
    }
  };
}

function hasPendingPublicationRecovery(db: Database, task: ReviewTask, recoveryTimeMs: number) {
  if (!usesVercelAiReviewQueue() || process.env.AI_REVIEW_DISABLE_BACKGROUND === "1") return false;
  const latest = latestReviewJob(db.jobs.filter((job) => job.taskId === task.id && job.submissionRound === task.submissionRound));
  return Boolean(latest && latest.status === "queued" && hasRecoverableAiReviewPublication(latest, recoveryTimeMs));
}

function applyStaleAiReviewFailure(db: Database, task: ReviewTask) {
  const failedAt = now();
  task.status = "ai_review_failed";
  task.updatedAt = failedAt;
  const activeJob = latestReviewJob(db.jobs.filter((job) => (
    job.taskId === task.id &&
    job.submissionRound === task.submissionRound &&
    (job.status === "queued" || job.status === "running")
  )));
  if (activeJob) {
    activeJob.status = "failed";
    activeJob.stage = "failed";
    activeJob.error = "AI 初审超时，请重新发起";
    activeJob.updatedAt = failedAt;
    activeJob.finishedAt = failedAt;
    delete activeJob.leaseExpiresAt;
    delete activeJob.leaseToken;
  }
  db.logs.unshift({
    id: uid("log"),
    taskId: task.id,
    actorName: "System",
    actorRole: "管理员",
    action: "AI 初审超时，请刷新后重新发起",
    createdAt: failedAt
  });
}

function isStaleAiReview(task: ReviewTask, results: Array<{ taskId: string; submissionRound: number }>, jobs: ReviewJob[]) {
  if (task.status !== "ai_reviewing") return false;
  if (results.some((result) => result.taskId === task.id && result.submissionRound === task.submissionRound)) return false;
  const activeJob = latestReviewJob(jobs.filter((job) => (
    job.taskId === task.id &&
    job.submissionRound === task.submissionRound &&
    (job.status === "queued" || job.status === "running")
  )));
  if (activeJob) {
    const updatedAt = Date.parse(activeJob.updatedAt || activeJob.createdAt);
    if (!Number.isFinite(updatedAt)) return false;
    const staleMinutes = activeJob.status === "queued"
      ? Number(process.env.AI_REVIEW_QUEUED_STALE_MINUTES ?? 15)
      : Number(process.env.AI_REVIEW_RUNNING_STALE_MINUTES ?? 12);
    return Date.now() - updatedAt > staleMinutes * 60 * 1000;
  }
  const updatedAt = Date.parse(task.updatedAt);
  if (!Number.isFinite(updatedAt)) return false;
  const staleMs = Number(process.env.AI_REVIEW_STALE_MINUTES ?? 6) * 60 * 1000;
  return Date.now() - updatedAt > staleMs;
}

async function getTask(id: string) {
  const task = (await readDb()).tasks.find((item) => item.id === id);
  if (!task) throw new Error("任务不存在");
  return task;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "未知错误";
}

async function runFinalReviewMutation<T>(
  req: express.Request,
  res: express.Response,
  mutation: (db: Database) => T,
  successStatus = 200
) {
  try {
    const binding = requiredFinalReviewBinding(req);
    const outcome = await mutateDbWithStore([taskMediaAccessKey(binding.taskId)], ({ database, store }) => {
      assertFinalReviewTaskWritable(database, binding.taskId);
      const before = finalReviewMediaCapability(database, binding.taskId);
      const result = persistFinalReviewStateError(() => mutation(database));
      rotateMediaIfFinalCapabilityChanged(database, store, binding.taskId, before);
      return result;
    });
    if (!outcome.ok) return sendFinalReviewError(res, outcome.error);
    return res.status(successStatus).json(outcome.result);
  } catch (error) {
    return sendFinalReviewError(res, asFinalReviewError(error));
  }
}

function requiredFinalReviewBinding(req: express.Request) {
  const binding = finalReviewBindings.get(req);
  if (!binding) throw new FinalReviewRequestError("终审链接已失效", 410, "unavailable");
  return binding;
}

function finalReviewMediaCapability(db: Database, taskId: string) {
  return JSON.stringify(db.finalReviewShares
    .filter((share) => share.taskId === taskId)
    .map((share) => ({
      id: share.id,
      publicId: share.publicId,
      submissionRound: share.submissionRound,
      status: share.status,
      expiresAt: share.expiresAt,
      outcome: share.outcome,
      completedAt: share.completedAt
    }))
    .sort((left, right) => left.id.localeCompare(right.id)));
}

function rotateMediaIfFinalCapabilityChanged(database: Database, store: Parameters<typeof readTaskMediaAccessFromStore>[0], taskId: string, before: string) {
  if (finalReviewMediaCapability(database, taskId) === before) return undefined;
  return rotateTaskMediaAccessForCoreInStore(database, store, taskId, now());
}

async function mutateReviewWithMediaCapability<T>(taskId: string, mutation: (database: Database) => T | Promise<T>, forceRotate = false) {
  return mutateDbWithStore([taskMediaAccessKey(taskId)], async ({ database, store }) => {
    assertFinalReviewTaskWritable(database, taskId);
    const before = finalReviewMediaCapability(database, taskId);
    const result = await mutation(database);
    if (forceRotate) rotateTaskMediaAccessForCoreInStore(database, store, taskId, now());
    else rotateMediaIfFinalCapabilityChanged(database, store, taskId, before);
    return result;
  });
}

function assertFinalReviewTaskWritable(database: Database, taskId: string) {
  const task = database.tasks.find((item) => item.id === taskId);
  if (task?.status === "recycled") throw new FinalReviewRequestError("项目已移至回收站", 410, "unavailable");
}

function persistFinalReviewStateError<T>(operation: () => T) {
  try {
    return { ok: true as const, result: operation() };
  } catch (error) {
    if (error instanceof FinalReviewRequestError && (
      error.persistMutation || (error.status === 410 && error.state === "expired")
    )) {
      return { ok: false as const, error };
    }
    throw error;
  }
}

function sendFinalReviewError(res: express.Response, error: FinalReviewRequestError) {
  return res.status(error.status).json(finalReviewErrorBody(error));
}

function setFinalReviewPrivacyHeaders(res: express.Response) {
  res.set("Cache-Control", "no-store, no-cache, max-age=0");
  res.set("Pragma", "no-cache");
  res.set("Referrer-Policy", "no-referrer");
}

function assertOnlyKeys(value: unknown, allowedKeys: readonly string[], message: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new FinalReviewRequestError(message, 400);
  const unknown = Object.keys(value).filter((key) => !allowedKeys.includes(key));
  if (unknown.length > 0) throw new FinalReviewRequestError(`不允许字段：${unknown.join(", ")}`, 400);
}

function validateCreateUploadTaskInput(body: any) {
  if (typeof body?.title !== "string" || !body.title.trim()) throw new Error("任务名称不能为空");
  if (!["电商页面", "Amazon A+ 页面", "官网 Banner"].includes(body.contentType)) throw new Error("内容类型不合法");
  normalizeUploadedImages(body.images);
}

function maxUploadImagesPerTask() {
  return Number(process.env.MAX_UPLOAD_IMAGES_PER_TASK ?? 9);
}

function normalizeUploadedImages(images: any[]) {
  if (!Array.isArray(images) || images.length === 0) throw new Error("请至少上传 1 张图片");
  const maxImages = maxUploadImagesPerTask();
  if (images.length > maxImages) throw new Error(`单个项目最多上传 ${maxImages} 张图片`);
  const normalized = images.map((image, index) => {
    const fileName = typeof image?.fileName === "string" && image.fileName.trim() ? image.fileName.trim() : `图片 ${index + 1}`;
    const mimeType = typeof image?.mimeType === "string" ? image.mimeType : "";
    const dataUrl = typeof image?.dataUrl === "string" ? image.dataUrl : "";
    if (!["image/png", "image/jpeg", "image/webp"].includes(mimeType)) throw new Error("仅支持 PNG、JPG、WebP 图片");
    if (!dataUrl.startsWith(`data:${mimeType};base64,`)) throw new Error("图片数据格式不合法");
    if (dataUrl.length > 28_000_000) throw new Error("单张图片不能超过约 20MB");
    return { fileName, mimeType, dataUrl };
  });
  if (normalized.reduce((total, image) => total + image.dataUrl.length, 0) > maxUploadDataUrlCharacters()) {
    throw new Error("图片总量超过在线提交限制，请减少图片数量后重试");
  }
  return normalized;
}

async function prepareUploadFrames(frames: ReviewFrame[]) {
  const prepared = [] as Awaited<ReturnType<typeof prepareInlineFrameMedia>>[];
  try {
    for (const frame of frames) prepared.push(await prepareInlineFrameMedia(frame));
    return {
      frames: prepared.map((item) => item.frame),
      receipts: prepared.flatMap((item) => item.receipts)
    };
  } catch (error) {
    await cleanupPreparedReceipts(prepared.flatMap((item) => item.receipts));
    throw error;
  }
}

class UploadRequestConflictError extends Error {}

function optionalIdempotencyKey(req: express.Request) {
  const key = req.header("idempotency-key")?.trim();
  if (!key) return undefined;
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(key)) throw new Error("提交标识不合法");
  return key;
}

function uploadRequestFingerprint(
  kind: "upload_create" | "upload_resubmit",
  requestActor: RequestActor,
  input: Record<string, unknown>,
  images: Array<{ fileName: string; mimeType: string; dataUrl: string }>
) {
  const normalizedInput = kind === "upload_create"
    ? {
        title: String(input.title ?? "").trim(),
        contentType: input.contentType,
        description: String(input.description ?? ""),
        priority: input.priority ?? "普通"
      }
    : { taskId: input.taskId };
  return crypto.createHash("sha256").update(JSON.stringify({
    kind,
    actor: requestActor.actorId ?? requestActor.actorName,
    input: normalizedInput,
    images: images.map((image) => ({
      fileName: image.fileName,
      mimeType: image.mimeType,
      digest: crypto.createHash("sha256").update(image.dataUrl).digest("hex")
    }))
  })).digest("hex");
}

function replayUploadRequest(
  db: Database,
  requestKey: string,
  requestFingerprint: string,
  requestKind: "upload_create" | "upload_resubmit",
  expectedTaskId?: string
) {
  const job = db.jobs.find((item) => item.requestKey === requestKey);
  if (!job) return undefined;
  if (
    job.requestFingerprint !== requestFingerprint ||
    job.requestKind !== requestKind ||
    (expectedTaskId && job.taskId !== expectedTaskId)
  ) {
    throw new UploadRequestConflictError("提交内容已变化，请重新提交");
  }
  const task = db.tasks.find((item) => item.id === job.taskId);
  if (!task) throw new Error("任务不存在");
  let shouldDispatch = false;
  if (
    job.publicationStatus === "failed" &&
    job.status === "failed" &&
    task.status === "ai_review_failed" &&
    task.submissionRound === job.submissionRound &&
    latestReviewJob(db.jobs.filter((item) => item.taskId === job.taskId && item.submissionRound === job.submissionRound))?.id === job.id
  ) {
    const retriedAt = now();
    job.status = "queued";
    job.stage = "queued";
    job.publicationStatus = "publishing";
    job.publicationToken = crypto.randomUUID();
    job.updatedAt = retriedAt;
    delete job.finishedAt;
    delete job.error;
    task.status = "ai_reviewing";
    task.updatedAt = retriedAt;
    shouldDispatch = true;
    db.logs.unshift({
      id: uid("log"),
      taskId: task.id,
      actorName: job.actorName,
      actorRole: job.actorRole,
      action: "重新发布 AI 初审后台任务",
      createdAt: retriedAt
    });
  }
  const frames = db.frames.filter((frame) => frame.taskId === job.taskId && frame.submissionRound === job.submissionRound);
  return { task, frames, job, shouldDispatch };
}

function maxUploadDataUrlCharacters() {
  const configured = Number(process.env.MAX_UPLOAD_DATA_URL_CHARACTERS ?? DEFAULT_UPLOAD_DATA_URL_CHARACTER_BUDGET);
  return Number.isSafeInteger(configured) && configured > 0 ? configured : DEFAULT_UPLOAD_DATA_URL_CHARACTER_BUDGET;
}

function normalizeAiOnlyTask(task: ReviewTask): ReviewTask {
  return { ...task, status: normalizeAiOnlyStatus(task.status, task.aiTotalScore) };
}

function parseOptionalReviewRound(value: unknown) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    throw new Error("round 必须是十进制正的安全整数，且只能提供一次");
  }
  const round = Number(value);
  if (!Number.isSafeInteger(round)) {
    throw new Error("round 必须是十进制正的安全整数，且只能提供一次");
  }
  return round;
}

function parseKnownReviewStatusTimestamp(value: unknown) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new Error("knownUpdatedAt 必须是有效的 ISO 时间");
  }
  return value;
}

function parseReviewStatusQueries(value: unknown): ReviewStatusQuery[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("状态查询参数不合法");
  const items = (value as { items?: unknown }).items;
  if (!Array.isArray(items) || items.length > 200) throw new Error("状态查询项目必须是最多 200 项的数组");
  const seen = new Set<string>();
  return items.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("状态查询项目不合法");
    const id = (item as { id?: unknown }).id;
    const knownUpdatedAt = parseKnownReviewStatusTimestamp((item as { knownUpdatedAt?: unknown }).knownUpdatedAt);
    if (typeof id !== "string" || !id.trim() || id.length > 200 || !knownUpdatedAt || seen.has(id)) throw new Error("状态查询项目不合法");
    seen.add(id);
    return { id, knownUpdatedAt };
  });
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
  const issues: ReviewIssue[] = [];
  for (const issue of db.issues) {
    if (issue.taskId !== task.id) continue;
    issues.push(normalizeAnnotationForResponse({
      ...structuredClone(issue),
      submissionRound: issueSubmissionRound(issue),
      origin: issue.origin ?? "ai" as const
    }));
  }
  return issues;
}

function taskIssueModerations(db: Database, taskId: string) {
  return db.issueModerations
    .filter((moderation) => moderation.taskId === taskId)
    .map((moderation, index) => ({ moderation, index }))
    .sort((left, right) => {
      const leftTime = Date.parse(left.moderation.createdAt);
      const rightTime = Date.parse(right.moderation.createdAt);
      const timeDifference = (Number.isFinite(leftTime) ? leftTime : 0) - (Number.isFinite(rightTime) ? rightTime : 0);
      return timeDifference || left.index - right.index;
    })
    .map(({ moderation }) => structuredClone(moderation));
}

function effectiveIssuesForTask(db: Database, task: ReviewTask) {
  const displayBaseline = baseIssuesForTask(db, task).map(legacyIssueDisplayBaseline);
  return resolveEffectiveIssues(displayBaseline, taskIssueModerations(db, task.id));
}

function evidenceIssueTask(db: Database, taskId: string, submissionRound: number, actorRole: Role) {
  const task = db.tasks.find((item) => item.id === taskId);
  if (!task) throw new ReviewIssueRequestError("任务不存在", 404);
  assertProjectWritable(task);
  const expectedStatus = actorRole === "运营" ? "operation_review" : "department_review";
  if (normalizeAiOnlyStatus(task.status, task.aiTotalScore) !== expectedStatus) {
    throw new ReviewIssueRequestError("审核阶段已变化，请刷新后重试", 409);
  }
  if (task.submissionRound !== submissionRound) {
    throw new ReviewIssueRequestError("审核版本已变化，请刷新后重试", 409);
  }
  return task;
}

function currentResultId(db: Database, task: ReviewTask) {
  return db.results.find((result) => result.taskId === task.id && result.submissionRound === task.submissionRound)?.id
    ?? `department_${task.id}_${task.submissionRound}`;
}

function currentSelectedFrame(db: Database, task: ReviewTask, frameId: string) {
  return db.frames.find((frame) => (
    frame.id === frameId &&
    frame.taskId === task.id &&
    frame.submissionRound === task.submissionRound &&
    frame.selected
  ));
}

function withIssueAnnotationIdentity(changes: Partial<ReviewIssue>, issue: ReviewIssue) {
  if (!changes.annotationSuggestion) return structuredClone(changes);
  return {
    ...structuredClone(changes),
    annotationSuggestion: {
      ...structuredClone(changes.annotationSuggestion),
      issueId: issue.id,
      frameId: issue.frameId,
      source: "manual" as const
    }
  };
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
  ) {
    return OM03_TEXT_MODULE_ANNOTATION;
  }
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

function accountAudit(actorId: string | undefined, accountId: string, action: "create" | "update" | "reset-access-code") {
  console.info(JSON.stringify({ event: "trusted_account_change", actorId: actorId ?? "unknown", accountId, action, timestamp: now() }));
}

function ownershipMigrationScanKey(scanId: string) {
  return `ownership-scan:${scanId}`;
}

function ownershipMigrationAudit(actorId: string | undefined, action: "dry-run" | "apply", report: OwnershipMigrationPlan["report"]) {
  console.info(JSON.stringify({
    event: "review_ownership_migration",
    actorId: actorId ?? "unknown",
    action,
    scannedTasks: report.scannedTasks,
    mappedTasks: report.mappedTasks,
    alreadyMappedTasks: report.alreadyMappedTasks,
    unresolvedTasks: report.unresolvedTasks.length,
    timestamp: now()
  }));
}

function accountErrorStatus(error: unknown) {
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  if (code === "ACCOUNT_NOT_FOUND") return 404;
  if (["STORE_CONFLICT", "ACCOUNT_EXISTS", "ACCOUNT_ALIAS_CONFLICT", "LAST_ACTIVE_ADMINISTRATOR"].includes(String(code))) return 409;
  return errorStatus(error) === 500 ? 400 : errorStatus(error);
}

function errorStatus(error: unknown) {
  if (error instanceof RecycledProjectError) return 410;
  if (error instanceof RecycledProjectMutationError) return 410;
  if (error && typeof error === "object" && String((error as { code?: unknown; message?: unknown }).code) === "P0001" && String((error as { message?: unknown }).message) === "RECYCLED_PROJECT") return 410;
  if (error && typeof error === "object" && ["STORE_CONFLICT", "MEDIA_MIGRATION_BUSY", "MEDIA_MIGRATION_INCOMPLETE", "MEDIA_CLEANUP_FAILED"].includes(String((error as { code?: unknown }).code))) return 409;
  if (error instanceof UploadRequestConflictError) return 409;
  if (error instanceof OwnershipMigrationStaleError) return 409;
  if (error instanceof ReviewIssueRequestError) return error.status;
  if (error instanceof ReviewLifecycleRequestError) return error.status;
  if (error instanceof FinalReviewRequestError) return error.status;
  if (isTransientDatabaseError(error)) return 503;
  const message = errorMessage(error);
  if (message.includes("持久数据库")) return 503;
  if (message.includes("AI 后台任务发布失败")) return 503;
  if (message.includes("无权")) return 403;
  if (
    message.includes("不允许") ||
    message.includes("不存在") ||
    message.includes("必须") ||
    message.includes("不能为空") ||
    message.includes("不合法") ||
    message.includes("图片") ||
    message.includes("请输入") ||
    message.includes("最多")
  ) return 400;
  return 500;
}

function clientErrorMessage(error: unknown) {
  return clientDatabaseErrorMessage(error) ?? errorMessage(error);
}

function withoutSecret(config: ReturnType<typeof getAiProviderConfig>) {
  const { apiKey, ...safe } = config;
  return safe;
}

function safeAiProviderConfig() {
  return withoutSecret(getAiProviderConfig());
}

function safeErrorCode(error: unknown) {
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && /^[A-Z0-9_]{1,32}$/i.test(code) ? code : undefined;
}

app.use((error: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = errorStatus(error);
  const message = clientErrorMessage(error);
  console.error(JSON.stringify({
    event: "api_request_failed",
    method: req.method,
    path: req.path,
    status,
    error: message,
    requestId: req.header("x-vercel-id") ?? undefined,
    code: safeErrorCode(error)
  }));
  res.status(status).json({ error: message });
});

if (process.env.NODE_ENV !== "test" && process.env.VERCEL !== "1") {
  app.listen(port, () => {
    startLocalAiReviewWorker();
    console.log(`EMKE Design Review API listening on http://localhost:${port}`);
  });
}

export default app;
