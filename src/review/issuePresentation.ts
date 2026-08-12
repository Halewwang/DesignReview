import type { Language } from "../shared/i18n";
import { DEPARTMENT_ANNOTATION_PROVENANCE, type AnnotationProvenance } from "../shared/reviewContracts";

const placeholderTitles = new Set([
  "未命名问题",
  "问题",
  "问题点",
  "untitled issue",
  "unnamed issue",
  "issue",
  "review issue",
  "english review text is unavailable for this item"
]);

function cleanText(value: unknown) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function isMeaningfulTitle(value: string) {
  const normalized = value.toLocaleLowerCase().replace(/[。.!?！？；;:：]+$/, "").trim();
  return Boolean(value && value !== "--" && !placeholderTitles.has(normalized));
}

export function resolveIssueTitle(input: { title?: unknown; description?: unknown }, language: Language): string | undefined {
  const title = cleanText(input.title);
  if (isMeaningfulTitle(title) && title.length <= 120) return title;

  const description = cleanText(input.description);
  if (!description) return undefined;
  const sentence = cleanText(description.split(/[。.!?！？；;]/, 1)[0]);
  const maximumLength = language === "zh" ? 44 : 96;
  if (!isMeaningfulTitle(sentence) || sentence.length < 4 || sentence.length > maximumLength) return undefined;
  return sentence;
}

export function issueAccessibleName(index: number, language: Language): string {
  return language === "zh" ? `问题标注 ${index}` : `Issue annotation ${index}`;
}

export function issueLocationLabel(input: {
  annotationIndex?: number;
  language: Language;
  frameName?: unknown;
  locationDescription?: unknown;
}): string {
  if (input.annotationIndex) {
    return input.language === "zh" ? `标注 ${input.annotationIndex}` : `Annotation ${input.annotationIndex}`;
  }
  const parts = [cleanText(input.frameName), cleanText(input.locationDescription)].filter((part) => part && part !== "--");
  if (parts.length) return parts.join(" · ");
  return input.language === "zh" ? "未指定区域" : "Unspecified area";
}

export type ReviewAnnotation = {
  type: "point" | "rect";
  xPercent: number;
  yPercent: number;
  widthPercent?: number;
  heightPercent?: number;
  confidence?: number;
  source?: string;
};

export function visibleAnnotatedIssuesForFrame<Issue extends {
  frameId?: unknown;
  frameName?: unknown;
  origin?: unknown;
  annotationProvenance?: AnnotationProvenance;
  annotationSuggestion?: ReviewAnnotation;
}>(issues: Issue[], frame?: { id: string; frameName?: unknown }): Issue[] {
  if (!frame) return [];
  return issues.filter((issue) => {
    const annotation = issue.annotationSuggestion;
    if (!annotation) return false;
    const boundToFrame = typeof issue.frameId === "string" && issue.frameId
      ? issue.frameId === frame.id
      : typeof issue.frameName === "string" && typeof frame.frameName === "string" && issue.frameName === frame.frameName;
    if (!boundToFrame) return false;
    const aiGenerated = (issue.origin ?? "ai") === "ai";
    return !aiGenerated || issue.annotationProvenance === DEPARTMENT_ANNOTATION_PROVENANCE ||
      (typeof annotation.confidence === "number" && annotation.confidence >= 0.8);
  });
}

export function buildIssueAnnotationIndex(issues: Array<{ id: string; annotationSuggestion?: ReviewAnnotation }>): Map<string, number> {
  const indexes = new Map<string, number>();
  for (const issue of issues) {
    if (!issue.annotationSuggestion || indexes.has(issue.id)) continue;
    indexes.set(issue.id, indexes.size + 1);
  }
  return indexes;
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, Number.isFinite(value) ? value : minimum));
}

export function resolveIssueMarker(annotation: ReviewAnnotation) {
  const left = clamp(annotation.xPercent, 0, 98);
  const top = clamp(annotation.yPercent, 0, 98);
  const width = annotation.type === "rect"
    ? Math.min(100 - left, clamp(annotation.widthPercent ?? 6, 6, 100))
    : 0;
  const height = annotation.type === "rect"
    ? Math.min(100 - top, clamp(annotation.heightPercent ?? 6, 6, 100))
    : 0;
  return {
    type: annotation.type,
    left,
    top,
    width,
    height,
    broad: annotation.type === "rect" && width >= 88 && height >= 88,
    pinX: clamp(left, 2, 98),
    pinY: clamp(top, 2, 98),
    noteX: clamp(left, 2, 72),
    noteY: clamp(top - 9, 2, 92)
  };
}
