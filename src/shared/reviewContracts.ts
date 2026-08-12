export const CLIENT_ROLES = ["设计师", "部门负责人", "运营", "管理员"] as const;

export type ClientRole = typeof CLIENT_ROLES[number];

export function isClientRole(value: unknown): value is ClientRole {
  return typeof value === "string" && CLIENT_ROLES.some((role) => role === value);
}

export const REVIEW_STATUSES = [
  "draft",
  "figma_reading",
  "frame_selection",
  "ai_reviewing",
  "department_review",
  "operation_review",
  "final_review",
  "needs_revision",
  "resubmitted",
  "approved",
  "archived",
  "withdrawn",
  "voided",
  "recycled",
  "figma_read_failed",
  "ai_review_failed"
] as const;

export type ReviewStatus = typeof REVIEW_STATUSES[number];

export type LegacyReviewStatus = "director_review";

export const DEPARTMENT_ANNOTATION_PROVENANCE = "department_moderation" as const;
export type AnnotationProvenance = typeof DEPARTMENT_ANNOTATION_PROVENANCE;
