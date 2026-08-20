import type { ClientRole, ReviewStatus as SharedReviewStatus } from "../src/shared/reviewContracts.js";

export type Role = ClientRole;
export type ReviewStatus = SharedReviewStatus;
export type ContentType = "电商页面" | "Amazon A+ 页面" | "官网 Banner";

export type ProjectDeletion = {
  deletedAt: string;
  purgeAfter: string;
  deletedById: string;
  deletedByName: string;
  deletedByRole: "设计师" | "部门负责人" | "管理员";
  deleteReason: string;
  deletedFromStatus: Exclude<ReviewStatus, "recycled">;
};

export type DeletionCertificate = {
  projectId: string;
  deletedById: string;
  deletedByRole: "设计师" | "部门负责人" | "管理员";
  deletedAt: string;
  purgedAt: string;
  priorStatus: Exclude<ReviewStatus, "recycled">;
  purgeType: "scheduled" | "catch_up" | "administrator";
};

export type TrustedAccount = {
  id: string;
  displayName: string;
  role: Role;
  active: boolean;
  accessCodeHash: string;
  legacyAliases: string[];
  createdAt: string;
  updatedAt: string;
  createdById: string;
};

export type PublicTrustedAccount = Omit<TrustedAccount, "accessCodeHash">;

export type ReviewTask = {
  id: string;
  title: string;
  contentType: ContentType;
  description: string;
  figmaUrl?: string;
  figmaFileKey?: string;
  figmaFileName?: string;
  source?: "figma" | "upload";
  status: ReviewStatus;
  priority: "普通" | "加急";
  submitterName: string;
  submitterId?: string;
  ownerMigrationState?: "mapped" | "unresolved";
  submitterRole: "设计师";
  aiTotalScore?: number;
  finalDecision?: "通过" | "退回";
  finalReason?: string;
  createdAt: string;
  updatedAt: string;
  submissionRound: number;
  writeGeneration?: number;
  deletion?: ProjectDeletion;
};

export type ReviewSubmission = {
  id: string;
  taskId: string;
  submissionRound: number;
  createdAt: string;
};

export type ReviewMediaRef = {
  id: string;
  mimeType: string;
  sha256: string;
  width?: number;
  height?: number;
};

export type ReviewMediaRecord = ReviewMediaRef & {
  taskId: string;
  frameId: string;
  variant: "thumbnail" | "exported";
  blobKey: string;
  generation: string;
};

export type ReviewMediaBlob = {
  mimeType: string;
  sha256: string;
  base64: string;
};

export type ReviewMediaLocator = {
  opaqueId: string;
  taskId: string;
  frameId: string;
  variant: "thumbnail" | "exported";
  recordKey: string;
  mimeType: string;
  sha256: string;
  width?: number;
  height?: number;
  generation: string;
};

export type TaskMediaAccess = {
  taskId: string;
  state: "active" | "recycled" | "purged";
  version: number;
  updatedAt: string;
};

export type ReviewFrame = {
  id: string;
  taskId: string;
  submissionRound: number;
  figmaNodeId: string;
  pageName: string;
  frameName: string;
  width: number;
  height: number;
  thumbnailUrl?: string;
  exportedImageUrl?: string;
  thumbnailMedia?: ReviewMediaRef;
  exportedMedia?: ReviewMediaRef;
  selected: boolean;
  sortOrder: number;
};

export type DimensionKey =
  | "brand_consistency"
  | "layout_standard"
  | "ecommerce_expression"
  | "delivery_standard"
  | "design_system_discipline";

export type LocalizedText = {
  zh?: string;
  en?: string;
};

export type ReviewIssueI18n = {
  title?: LocalizedText;
  locationDescription?: LocalizedText;
  description?: LocalizedText;
  suggestion?: LocalizedText;
  relatedStandardSection?: LocalizedText;
};

export type ReviewIssue = {
  id: string;
  taskId: string;
  frameId?: string;
  reviewResultId: string;
  submissionRound: number;
  title: string;
  type: "品牌一致性" | "排版规范" | "电商表达" | "交付规范" | "设计系统纪律";
  severity: "严重" | "中等" | "轻微" | "建议";
  frameName?: string;
  locationDescription?: string;
  description: string;
  suggestion: string;
  relatedStandardSource: string;
  relatedStandardSection: string;
  i18n?: ReviewIssueI18n;
  mustFix: boolean;
  resolutionStatus: "待解决" | "疑似已解决" | "仍未解决" | "新增问题" | "无法判断";
  annotationSuggestion?: Annotation;
  origin?: "ai" | "department" | "operation" | "final";
  authorName?: string;
  authorRole?: Role | "终审人员";
  createdAt: string;
};

export type IssueModeration = {
  id: string;
  taskId: string;
  issueId: string;
  submissionRound: number;
  action: "exclude" | "restore" | "update";
  reason: string;
  before: IssueModerationSnapshot;
  after: IssueModerationSnapshot;
  actorName: string;
  actorRole: "部门负责人" | "运营";
  createdAt: string;
};

export type IssueModerationSnapshot = Partial<ReviewIssue> & {
  excluded?: boolean;
};

export type Annotation = {
  id?: string;
  issueId?: string;
  frameId?: string;
  type: "point" | "rect";
  xPercent: number;
  yPercent: number;
  widthPercent?: number;
  heightPercent?: number;
  comment?: string;
  confidence?: number;
  source?: "ai" | "manual" | "migrated" | "mock";
};

export type ReviewResult = {
  id: string;
  taskId: string;
  submissionRound: number;
  totalScore: number;
  conclusion: string;
  dimensionScores: Record<DimensionKey, { score: number; max_score: number; comment: string; comment_i18n?: LocalizedText; deduction_items?: string[]; deduction_items_i18n?: Array<LocalizedText | string> }>;
  rawAiResponse: unknown;
  createdAt: string;
};

export type OperationReview = {
  id: string;
  taskId: string;
  submissionRound: number;
  reviewerName: string;
  comment: string;
  focus: string;
  createdAt: string;
};

export const WORKFLOW_ACTIONS = [
  "submit_department",
  "submit_operations",
  "request_design_revision",
  "request_review_supplement",
  "complete_review_supplement"
] as const;

export type WorkflowAction = typeof WORKFLOW_ACTIONS[number];

export type ReviewReturn = {
  id: string;
  taskId: string;
  submissionRound: number;
  kind: "design_revision" | "review_supplement";
  fromStage: ReviewStatus;
  targetStage: ReviewStatus | "designer";
  resumeStage?: ReviewStatus;
  reason: string;
  status: "open" | "resolved" | "cancelled";
  actorName: string;
  actorRole: Role | "终审人员";
  finalReviewShareId?: string;
  createdAt: string;
  resolvedAt?: string;
};

export type FinalReviewShare = {
  id: string;
  taskId: string;
  submissionRound: number;
  publicId: string;
  status: "active" | "paused" | "approved" | "revision_requested" | "revoked" | "expired";
  reviewerName?: string;
  createdAt: string;
  expiresAt: string;
  firstOpenedAt?: string;
  claimedAt?: string;
  lastActionAt?: string;
  completedAt?: string;
  outcome?: "approved" | "revision_requested";
};

export type FinalReviewAnnotation = {
  id: string;
  shareId: string;
  taskId: string;
  frameId: string;
  submissionRound: number;
  kind: "must_fix" | "supplemental";
  annotation: Annotation;
  comment: string;
  suggestion?: string;
  reviewerName: string;
  status: "active" | "reclassified" | "cancelled";
  draft: boolean;
  originalKind?: "must_fix";
  reclassificationReason?: string;
  reclassifiedAt?: string;
  createdAt: string;
  updatedAt?: string;
  submittedAt?: string;
  cancelledAt?: string;
  cancelledReason?: string;
  cancelledByName?: string;
  cancelledByRole?: Role;
};

export type DirectorDecision = {
  id: string;
  taskId: string;
  submissionRound: number;
  reviewerName: string;
  decision: "通过" | "退回";
  reason: string;
  createdAt: string;
};

export type AuditLog = {
  id: string;
  taskId?: string;
  actorName: string;
  actorRole: Role | "终审人员";
  action: string;
  createdAt: string;
};

export type ReviewSession = {
  id: string;
  tokenHash: string;
  role: Role;
  name: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
  bootstrap?: boolean;
  trusted?: boolean;
};

export type TrustedReviewSession = {
  id: string;
  tokenHash: string;
  accountId: string;
  role: Role;
  name: string;
  bootstrap: boolean;
  createdAt: string;
  expiresAt: string;
};

export type ReviewJobStage = "queued" | "preparing" | "exporting" | "analyzing" | "reporting" | "succeeded" | "failed" | "cancelled";

export type ReviewJob = {
  id: string;
  taskId: string;
  submissionRound: number;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  stage: ReviewJobStage;
  attempt: number;
  actorName: string;
  actorRole: Role;
  actorId?: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  publicationStatus?: "publishing" | "published" | "failed";
  publicationToken?: string;
  publishedAt?: string;
  requestKey?: string;
  requestFingerprint?: string;
  requestKind?: "upload_create" | "upload_resubmit";
  leaseExpiresAt?: string;
  leaseToken?: string;
  taskWriteGeneration?: number;
  error?: string;
};
