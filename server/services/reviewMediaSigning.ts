import crypto from "node:crypto";
import type { ReviewFrame, ReviewMediaLocator, ReviewMediaRef, ReviewTask, TaskMediaAccess } from "../types.js";

export const REVIEW_MEDIA_URL_TTL_MS = 5 * 60 * 1000;
export const DEVELOPMENT_REVIEW_MEDIA_LINK_SECRET = "development-only-review-media-secret-change-me";

type ReviewMediaGrantInput = {
  taskId: string;
  frameId: string;
  ref: ReviewMediaRef;
  accessVersion: number;
  expiresAt: number;
};

export type BrowserReviewFrame = Omit<ReviewFrame, "figmaNodeId" | "thumbnailMedia" | "exportedMedia">;

export class ReviewMediaSigningError extends Error {
  constructor(message = "媒体签名服务不可用") {
    super(message);
    this.name = "ReviewMediaSigningError";
  }
}

export class ReviewMediaGrantError extends Error {
  constructor() {
    super("媒体不可用");
    this.name = "ReviewMediaGrantError";
  }
}

export function signReviewMediaUrl(input: ReviewMediaGrantInput) {
  const expiresAt = normalizeExpiry(input.expiresAt);
  const grant = grantFor({ ...input, expiresAt });
  return `/api/review-media/${encodeURIComponent(input.ref.id)}?expires=${expiresAt}&grant=${grant}`;
}

export function verifyReviewMediaGrant(input: {
  mediaId: string;
  locator: ReviewMediaLocator;
  access: TaskMediaAccess;
  expiresAt: number;
  grant: string;
  now?: number;
}) {
  const currentTime = input.now ?? Date.now();
  const expiresAt = normalizeExpiry(input.expiresAt);
  if (expiresAt * 1000 <= currentTime || expiresAt * 1000 > currentTime + REVIEW_MEDIA_URL_TTL_MS + 1_000) throw new ReviewMediaGrantError();
  if (input.mediaId !== input.locator.opaqueId || input.access.taskId !== input.locator.taskId || input.access.state !== "active") throw new ReviewMediaGrantError();
  if (!/^[A-Za-z0-9_-]{43}$/.test(input.grant)) throw new ReviewMediaGrantError();
  const expected = grantFor({
    taskId: input.locator.taskId,
    frameId: input.locator.frameId,
    ref: {
      id: input.locator.opaqueId,
      mimeType: input.locator.mimeType,
      sha256: input.locator.sha256,
      ...(input.locator.width === undefined ? {} : { width: input.locator.width }),
      ...(input.locator.height === undefined ? {} : { height: input.locator.height })
    },
    accessVersion: input.access.version,
    expiresAt
  });
  const suppliedBytes = Buffer.from(input.grant, "base64url");
  const expectedBytes = Buffer.from(expected, "base64url");
  if (suppliedBytes.length !== 32 || expectedBytes.length !== 32 || !crypto.timingSafeEqual(suppliedBytes, expectedBytes)) throw new ReviewMediaGrantError();
}

export function projectFramesWithSignedMedia(input: {
  task: ReviewTask;
  frames: ReviewFrame[];
  access?: TaskMediaAccess;
  now?: number;
  maximumExpiresAt?: number;
}): BrowserReviewFrame[] {
  const currentTime = input.now ?? Date.now();
  const maximumExpiresAt = input.maximumExpiresAt ?? currentTime + REVIEW_MEDIA_URL_TTL_MS;
  const expiresAt = Math.floor(Math.min(currentTime + REVIEW_MEDIA_URL_TTL_MS, maximumExpiresAt) / 1000);
  return input.frames.map((frame) => {
    const { figmaNodeId: _figmaNodeId, thumbnailMedia, exportedMedia, ...browserFrame } = structuredClone(frame);
    if (!thumbnailMedia && !exportedMedia) return browserFrame;
    if (!input.access || input.access.taskId !== input.task.id || input.access.state !== "active") throw new ReviewMediaSigningError();
    if (expiresAt * 1000 <= currentTime) throw new ReviewMediaSigningError();
    if (thumbnailMedia) browserFrame.thumbnailUrl = signReviewMediaUrl({ taskId: input.task.id, frameId: frame.id, ref: thumbnailMedia, accessVersion: input.access.version, expiresAt });
    if (exportedMedia) browserFrame.exportedImageUrl = signReviewMediaUrl({ taskId: input.task.id, frameId: frame.id, ref: exportedMedia, accessVersion: input.access.version, expiresAt });
    return browserFrame;
  });
}

export function projectFramesWithoutMedia(frames: ReviewFrame[]): BrowserReviewFrame[] {
  return frames.map((frame) => {
    const {
      figmaNodeId: _figmaNodeId,
      thumbnailMedia: _thumbnailMedia,
      exportedMedia: _exportedMedia,
      thumbnailUrl: _thumbnailUrl,
      exportedImageUrl: _exportedImageUrl,
      ...browserFrame
    } = structuredClone(frame);
    return browserFrame;
  });
}

function grantFor(input: ReviewMediaGrantInput) {
  return crypto.createHmac("sha256", reviewMediaSecret()).update(canonicalGrantInput(input)).digest("base64url");
}

function canonicalGrantInput(input: ReviewMediaGrantInput) {
  return [
    "v1",
    input.ref.id,
    input.taskId,
    input.frameId,
    input.ref.mimeType,
    input.ref.sha256,
    input.ref.width ?? "",
    input.ref.height ?? "",
    input.accessVersion,
    normalizeExpiry(input.expiresAt)
  ].join("\n");
}

function normalizeExpiry(value: number) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new ReviewMediaGrantError();
  return value;
}

function reviewMediaSecret() {
  const configured = process.env.REVIEW_MEDIA_LINK_SECRET?.trim();
  const secret = configured || DEVELOPMENT_REVIEW_MEDIA_LINK_SECRET;
  const production = process.env.VERCEL === "1" || process.env.NODE_ENV === "production";
  if (production) {
    if (!configured || !/^[a-f0-9]{64}$/i.test(configured) || configured === DEVELOPMENT_REVIEW_MEDIA_LINK_SECRET || configured === process.env.FINAL_REVIEW_LINK_SECRET || weakRepeatedSecret(configured)) {
      throw new ReviewMediaSigningError();
    }
  }
  if (secret.length < 32) throw new ReviewMediaSigningError();
  return secret;
}

function weakRepeatedSecret(value: string) {
  if (new Set(value.toLowerCase()).size < 8) return true;
  return /^(.{1,16})\1+$/.test(value);
}
