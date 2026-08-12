export type FinalReviewAnnotationShape = {
  type: "point" | "rect";
  xPercent: number;
  yPercent: number;
  widthPercent?: number;
  heightPercent?: number;
  confidence?: number;
  source?: string;
};

export type FinalReviewFrame = {
  id: string;
  frameName?: string;
  width?: number;
  height?: number;
  thumbnailUrl?: string;
  exportedImageUrl?: string;
  sortOrder?: number;
};

export type FinalReviewIssue = {
  id: string;
  frameId?: string;
  submissionRound?: number;
  title?: string;
  type?: string;
  severity?: string;
  frameName?: string;
  locationDescription?: string;
  description?: string;
  suggestion?: string;
  relatedStandardSource?: string;
  relatedStandardSection?: string;
  i18n?: {
    title?: { zh?: string; en?: string };
    locationDescription?: { zh?: string; en?: string };
    description?: { zh?: string; en?: string };
    suggestion?: { zh?: string; en?: string };
    relatedStandardSection?: { zh?: string; en?: string };
  };
  mustFix?: boolean;
  resolutionStatus?: string;
  annotationSuggestion?: FinalReviewAnnotationShape;
  annotationProvenance?: "department_moderation";
  origin?: string;
  authorName?: string;
  authorRole?: string;
  createdAt?: string;
  excluded?: boolean;
};

export type FinalReviewAnnotation = {
  id: string;
  frameId?: string;
  submissionRound?: number;
  kind?: "must_fix" | "supplemental";
  annotation?: FinalReviewAnnotationShape;
  comment?: string;
  suggestion?: string;
  reviewerName?: string;
  status?: string;
  draft?: boolean;
  originalKind?: string;
  reclassificationReason?: string;
  reclassifiedAt?: string;
  createdAt?: string;
  updatedAt?: string;
  submittedAt?: string;
  cancelledAt?: string;
  cancelledReason?: string;
  cancelledByName?: string;
  cancelledByRole?: string;
};

export type FinalReviewShareState = {
  status?: string;
  expiresAt?: string;
  firstOpenedAt?: string;
  reviewerName?: string;
  claimedAt?: string;
  lastActionAt?: string;
  completedAt?: string;
  outcome?: string;
};

export type FinalReviewPayload = {
  state: "active";
  share: FinalReviewShareState;
  project: {
    brand?: string;
    sku?: string;
    contentType?: string;
    designer?: string;
    submittedAt?: string;
    submissionRound?: number;
    version?: string;
  };
  frames: FinalReviewFrame[];
  aiEvidence?: {
    totalScore?: number;
    conclusion?: string;
    dimensionScores?: Record<string, {
      score?: number;
      max_score?: number;
      comment?: string;
      comment_i18n?: { zh?: string; en?: string };
      deduction_items?: string[];
      deduction_items_i18n?: Array<string | { zh?: string; en?: string }>;
    }>;
    createdAt?: string;
  };
  effectiveIssues: FinalReviewIssue[];
  issueModerations: Array<{
    id?: string;
    issueId?: string;
    submissionRound?: number;
    action?: string;
    reason?: string;
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
    actorName?: string;
    actorRole?: string;
    createdAt?: string;
  }>;
  operationReviews: Array<{
    id?: string;
    submissionRound?: number;
    reviewerName?: string;
    comment?: string;
    focus?: string;
    createdAt?: string;
  }>;
  history: Array<{
    submissionRound?: number;
    version?: string;
    submittedAt?: string;
    totalScore?: number;
    conclusion?: string;
    outcome?: string;
    outcomeReason?: string;
    completedAt?: string;
  }>;
  finalAnnotations: FinalReviewAnnotation[];
  finalDecisions: Array<{
    id?: string;
    submissionRound?: number;
    reviewerName?: string;
    decision?: string;
    reason?: string;
    createdAt?: string;
  }>;
};

export type FinalReviewAnnotationInput = {
  reviewerName: string;
  frameId: string;
  kind: "must_fix" | "supplemental";
  annotation: FinalReviewAnnotationShape;
  comment: string;
  suggestion?: string;
};

export type FinalReviewAnnotationUpdate = {
  reviewerName: string;
  kind?: "must_fix" | "supplemental";
  annotation?: FinalReviewAnnotationShape;
  comment?: string;
  suggestion?: string;
  reclassificationReason?: string;
};

type MutationResult = Record<string, unknown> & {
  state?: string;
  outcome?: string;
  completedAt?: string;
  annotations?: FinalReviewAnnotation[];
};

export type FinalReviewApi = {
  load: () => Promise<FinalReviewPayload>;
  claim: (reviewerName: string) => Promise<{ share: FinalReviewShareState }>;
  createAnnotation: (input: FinalReviewAnnotationInput) => Promise<{ annotation: FinalReviewAnnotation }>;
  updateAnnotation: (annotationId: string, input: FinalReviewAnnotationUpdate) => Promise<{ annotation: FinalReviewAnnotation }>;
  submitFeedback: (reviewerName: string, reason?: string) => Promise<MutationResult>;
  requestOperationsSupplement: (reviewerName: string, reason: string) => Promise<MutationResult>;
  approve: (reviewerName: string) => Promise<MutationResult>;
  clearAccess: () => void;
};

export class FinalReviewApiError extends Error {
  readonly status: number;
  readonly state?: string;
  readonly outcome?: string;
  readonly completedAt?: string;

  constructor(message: string, status: number, body: Record<string, unknown>) {
    super(message);
    this.name = "FinalReviewApiError";
    this.status = status;
    this.state = typeof body.state === "string" ? body.state : undefined;
    this.outcome = typeof body.outcome === "string" ? body.outcome : undefined;
    this.completedAt = typeof body.completedAt === "string" ? body.completedAt : undefined;
  }
}

const finalReviewStoragePrefix = "emke-final-review-signature:";
const finalReviewCurrentPublicIdKey = "emke-final-review-current-public-id";
const publicIdPattern = /^[A-Za-z0-9_-]{16,128}$/;
const signaturePattern = /^[A-Za-z0-9_-]{43}$/;

function storageKey(publicId: string) {
  return `${finalReviewStoragePrefix}${publicId}`;
}

function safelyRead(storage: Pick<Storage, "getItem">, key: string) {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safelyWrite(storage: Pick<Storage, "setItem">, key: string, value: string) {
  try {
    storage.setItem(key, value);
  } catch {
    // The current tab can continue through the in-memory API closure.
  }
}

function safelyRemove(storage: Pick<Storage, "removeItem">, key: string) {
  try {
    storage.removeItem(key);
  } catch {
    // The server remains authoritative if browser storage is unavailable.
  }
}

export function clearFinalReviewSignature(publicId: string, storage: Pick<Storage, "getItem" | "removeItem"> = sessionStorage) {
  if (!publicIdPattern.test(publicId)) return;
  safelyRemove(storage, storageKey(publicId));
  if (safelyRead(storage, finalReviewCurrentPublicIdKey) === publicId) {
    safelyRemove(storage, finalReviewCurrentPublicIdKey);
  }
}

export type FinalReviewRouteAccess = {
  isFinalReviewRoute: boolean;
  publicId?: string;
  credentialAvailable: boolean;
  api?: FinalReviewApi;
};

export function resolveFinalReviewRouteAccess(
  currentLocation: Pick<Location, "pathname" | "search" | "hash"> = location,
  currentHistory: Pick<History, "replaceState"> = history,
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = sessionStorage
): FinalReviewRouteAccess {
  const pathname = currentLocation.pathname;
  const isFinalReviewRoute = pathname === "/final-review" || pathname.startsWith("/final-review/");
  if (!isFinalReviewRoute) return { isFinalReviewRoute: false, credentialAvailable: false };

  const match = /^\/final-review\/([A-Za-z0-9_-]{16,128})\/?$/.exec(pathname);
  const publicId = match?.[1];
  const hadFragment = currentLocation.hash.length > 0;
  const fragmentValue = hadFragment ? currentLocation.hash.slice(1) : undefined;

  // A final-review URL never retains query or fragment data in browser history.
  currentHistory.replaceState(null, "", publicId ? `/final-review/${publicId}` : "/final-review");
  const previousPublicId = safelyRead(storage, finalReviewCurrentPublicIdKey);
  if (!publicId) {
    if (previousPublicId && publicIdPattern.test(previousPublicId)) clearFinalReviewSignature(previousPublicId, storage);
    else safelyRemove(storage, finalReviewCurrentPublicIdKey);
    return { isFinalReviewRoute: true, credentialAvailable: false };
  }

  if (previousPublicId && previousPublicId !== publicId && publicIdPattern.test(previousPublicId)) {
    clearFinalReviewSignature(previousPublicId, storage);
  }

  let signature: string | undefined;
  if (hadFragment) {
    clearFinalReviewSignature(publicId, storage);
    if (fragmentValue && signaturePattern.test(fragmentValue)) {
      signature = fragmentValue;
      safelyWrite(storage, storageKey(publicId), signature);
    }
  } else {
    const saved = safelyRead(storage, storageKey(publicId));
    if (saved && signaturePattern.test(saved)) signature = saved;
    else if (saved) clearFinalReviewSignature(publicId, storage);
  }
  safelyWrite(storage, finalReviewCurrentPublicIdKey, publicId);

  if (!signature) return { isFinalReviewRoute: true, publicId, credentialAvailable: false };
  return {
    isFinalReviewRoute: true,
    publicId,
    credentialAvailable: true,
    api: createFinalReviewApi(publicId, signature, () => clearFinalReviewSignature(publicId, storage))
  };
}

export function createFinalReviewApi(publicId: string, signature: string, clearAccess: () => void): FinalReviewApi {
  if (!publicIdPattern.test(publicId) || !signaturePattern.test(signature)) {
    throw new Error("Invalid final-review access data");
  }
  const basePath = `/api/final-review/${encodeURIComponent(publicId)}`;

  async function request<T>(path = "", method = "GET", body?: unknown): Promise<T> {
    const headers: Record<string, string> = { "X-Final-Review-Signature": signature };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(`${basePath}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer"
    });
    if (!response.ok) {
      const value = await response.json().catch(() => ({}));
      const result = value && typeof value === "object" && !Array.isArray(value)
        ? value as Record<string, unknown>
        : {};
      throw new FinalReviewApiError(
        "Final-review request failed",
        response.status,
        result
      );
    }
    return await response.json() as T;
  }

  return {
    load: () => request<FinalReviewPayload>(),
    claim: (reviewerName) => request("/claim", "POST", { reviewerName }),
    createAnnotation: (input) => request("/annotations", "POST", input),
    updateAnnotation: (annotationId, input) => request(`/annotations/${encodeURIComponent(annotationId)}`, "PATCH", input),
    submitFeedback: (reviewerName, reason) => request("/submit-feedback", "POST", { reviewerName, ...(reason ? { reason } : {}) }),
    requestOperationsSupplement: (reviewerName, reason) => request("/request-operations-supplement", "POST", { reviewerName, reason }),
    approve: (reviewerName) => request("/approve", "POST", { reviewerName }),
    clearAccess
  };
}
