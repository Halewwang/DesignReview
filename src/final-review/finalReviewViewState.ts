import type { FinalReviewPayload } from "./finalReviewApi";

export type FinalReviewEndStateKey = "invalid" | "approved" | "revision_requested" | "revoked" | "expired" | "version_mismatch" | "paused" | "completed" | "unavailable";

export type AnnotationDraft = {
  frameId: string;
  kind: "must_fix" | "supplemental";
  type: "point" | "rect";
  xPercent: number;
  yPercent: number;
  widthPercent: number;
  heightPercent: number;
  comment: string;
  suggestion: string;
};

export function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

export function numberValue(value: unknown, fallback: number) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function emptyDraft(frameId = ""): AnnotationDraft {
  return {
    frameId,
    kind: "supplemental",
    type: "point",
    xPercent: 50,
    yPercent: 50,
    widthPercent: 20,
    heightPercent: 16,
    comment: "",
    suggestion: ""
  };
}

export function hasBlockingMustFix(payload: FinalReviewPayload) {
  return payload.effectiveIssues.some((issue) => !issue.excluded && issue.mustFix) ||
    payload.finalAnnotations.some((annotation) => annotation.status !== "cancelled" && annotation.kind === "must_fix");
}
