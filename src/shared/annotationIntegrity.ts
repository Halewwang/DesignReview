export type NormalizedAiAnnotation = {
  type: "point" | "rect";
  xPercent: number;
  yPercent: number;
  widthPercent?: number;
  heightPercent?: number;
  confidence: number;
  source: "ai";
};

export function normalizeAiAnnotation(value: unknown, issue: unknown = undefined): NormalizedAiAnnotation | undefined {
  const annotation = recordValue(value);
  const rawIssue = recordValue(issue);
  if (!annotation || (annotation.type !== "point" && annotation.type !== "rect")) return undefined;

  const confidence = firstFiniteNumber(
    annotation.confidence,
    annotation.annotation_confidence,
    rawIssue?.annotation_confidence,
    rawIssue?.annotationConfidence
  );
  if (confidence === undefined || confidence < 0.8 || confidence > 1) return undefined;

  const rawX = explicitPercent(
    [annotation.x_percent, annotation.xPercent],
    [annotation.x, annotation.left, annotation.cx, annotation.center_x, annotation.centerX]
  );
  const rawY = explicitPercent(
    [annotation.y_percent, annotation.yPercent],
    [annotation.y, annotation.top, annotation.cy, annotation.center_y, annotation.centerY]
  );
  if (rawX === undefined || rawY === undefined) return undefined;

  if (annotation.type === "point") {
    return {
      type: "point",
      xPercent: roundPercent(rawX),
      yPercent: roundPercent(rawY),
      confidence,
      source: "ai"
    };
  }

  const width = explicitSizePercent(
    [annotation.width_percent, annotation.widthPercent],
    [annotation.width, annotation.w]
  );
  const height = explicitSizePercent(
    [annotation.height_percent, annotation.heightPercent],
    [annotation.height, annotation.h]
  );
  if (width === undefined || height === undefined) return undefined;
  if (isKnownGeneratedPlaceholder(rawX, rawY, width, height, confidence)) return undefined;

  const origin = String(annotation.coordinate_origin ?? annotation.coordinateOrigin ?? annotation.origin ?? annotation.anchor ?? "top_left").toLowerCase();
  const isCenter = origin.includes("center") ||
    annotation.cx !== undefined || annotation.cy !== undefined ||
    annotation.center_x !== undefined || annotation.center_y !== undefined ||
    annotation.centerX !== undefined || annotation.centerY !== undefined;
  const left = isCenter ? rawX - width / 2 : rawX;
  const top = isCenter ? rawY - height / 2 : rawY;
  const safeX = roundPercent(clamp(left));
  const safeY = roundPercent(clamp(top));
  const safeWidth = roundPercent(Math.min(width, 100 - safeX));
  const safeHeight = roundPercent(Math.min(height, 100 - safeY));
  if (safeWidth <= 0 || safeHeight <= 0) return undefined;

  return {
    type: "rect",
    xPercent: safeX,
    yPercent: safeY,
    widthPercent: safeWidth,
    heightPercent: safeHeight,
    confidence,
    source: "ai"
  };
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function firstFiniteNumber(...values: unknown[]) {
  const value = values.find((candidate) => typeof candidate === "number" && Number.isFinite(candidate));
  return typeof value === "number" ? value : undefined;
}

function explicitPercent(percentValues: unknown[], ratioCompatibleValues: unknown[]) {
  const percentValue = firstFiniteNumber(...percentValues);
  if (percentValue !== undefined) return percentValue >= 0 && percentValue <= 100 ? percentValue : undefined;
  const value = firstFiniteNumber(...ratioCompatibleValues);
  if (value === undefined) return undefined;
  const percent = value > 0 && value <= 1 ? value * 100 : value;
  return percent >= 0 && percent <= 100 ? percent : undefined;
}

function explicitSizePercent(percentValues: unknown[], ratioCompatibleValues: unknown[]) {
  const percent = explicitPercent(percentValues, ratioCompatibleValues);
  return percent !== undefined && percent > 0 ? percent : undefined;
}

function isKnownGeneratedPlaceholder(x: number, y: number, width: number, height: number, confidence: number) {
  return approximately(x, 50) &&
    approximately(y, 30) &&
    approximately(width, 20) &&
    approximately(height, 12) &&
    confidence <= 0.8;
}

function approximately(value: number, expected: number) {
  return Math.abs(value - expected) < 0.001;
}

function clamp(value: number) {
  return Math.max(0, Math.min(100, value));
}

function roundPercent(value: number) {
  return Math.round(value * 100) / 100;
}
